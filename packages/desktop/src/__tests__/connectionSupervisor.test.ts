import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DesktopLocalEngineStatus, DesktopRuntimeState, DesktopSshTunnelStatus } from "@cut/shared";
import {
  ConnectionSupervisor,
  MAX_RECONNECT_ATTEMPTS,
  RECONNECT_BACKOFF_SCHEDULE_MS,
  STEADY_PROBE_INTERVAL_MS,
  type WindowBridgeForSupervisor,
} from "../main/connectionSupervisor.js";
import type { LocalEngineManager } from "../main/localEngine.js";
import { ProfileStore } from "../main/profileStore.js";
import type { SshTunnelManager } from "../main/sshTunnel.js";
import { TokenVault } from "../main/tokenVault.js";

const tempDirs: string[] = [];
const supervisors: ConnectionSupervisor[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-sup-"));
  tempDirs.push(dir);
  return dir;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

afterEach(async () => {
  while (supervisors.length > 0) {
    const s = supervisors.pop()!;
    await s.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ConnectionSupervisor", () => {
  test("exports canonical probe cadence and backoff schedule", () => {
    expect(STEADY_PROBE_INTERVAL_MS).toBe(10_000);
    expect(RECONNECT_BACKOFF_SCHEDULE_MS).toEqual([2000, 4000, 8000, 16000, 30000]);
    expect(MAX_RECONNECT_ATTEMPTS).toBe(5);
  });

  test("pre-authenticates before loading app origin and closes secondary windows on switch", async () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    const profiles = new ProfileStore(dir, vault);
    const remote = profiles.saveProfile({
      name: "Remote Box",
      mode: "remote",
      remoteUrl: "http://127.0.0.1:49999",
      authToken: "remote-tok-123",
    });

    const events: string[] = [];
    let secondaryClosed = 0;
    let shellLoaded = 0;

    const mockLocalEngine = {
      getStatus: (): DesktopLocalEngineStatus => ({
        status: "stopped",
        pid: null,
        port: null,
        origin: null,
        restartCount: 0,
        error: null,
        loginShellLoaded: false,
        resolvedBinaries: {},
        lastLogTail: [],
      }),
      getAuthToken: () => "local-tok",
      start: async () => {
        throw new Error("should not start local");
      },
      stop: async () => {
        events.push("local.stop");
      },
      restart: async () => mockLocalEngine.getStatus(),
    } as unknown as LocalEngineManager;

    const mockSsh = {
      getStatus: (): DesktopSshTunnelStatus => ({
        status: "idle",
        pid: null,
        localPort: null,
        targetSummary: null,
        error: null,
      }),
      getOrigin: () => null,
      connect: async () => ({ origin: "http://127.0.0.1:50000", localPort: 50000 }),
      disconnect: async () => {},
      withEphemeralTunnel: async () => ({ ok: true, latencyMs: 1 }),
    } as unknown as SshTunnelManager;

    const mockFetch = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.endsWith("/api/health")) {
        return Response.json({ ok: true, version: "1.2.3" });
      }
      if (url.endsWith("/api/auth/login")) {
        events.push(`preauth:${init?.body}`);
        return Response.json({ ok: true });
      }
      return new Response("not found", { status: 404 });
    };

    const windowBridge: WindowBridgeForSupervisor = {
      closeSecondaryWindows: () => {
        secondaryClosed += 1;
        events.push("closeSecondaryWindows");
      },
      loadShell: async () => {
        shellLoaded += 1;
        events.push("loadShell");
      },
      loadAppOrigin: async (origin) => {
        events.push(`loadAppOrigin:${origin}`);
      },
      getSessionFetch: () => mockFetch as typeof fetch,
      getPrefs: () => ({ theme: "dark", locale: "zh-CN" }),
      isMainFullScreen: () => false,
      getTrafficLightInsetPx: () => 0,
      broadcastState: () => {},
    };

    const sup = new ConnectionSupervisor({
      appVersion: "0.1.0",
      platform: "linux",
      arch: "arm64",
      defaultDownloadsDir: join(dir, "exports"),
      profileStore: profiles,
      tokenVault: vault,
      localEngine: mockLocalEngine,
      sshTunnel: mockSsh,
      windowBridge,
      getRecentDownloads: () => [],
      fetchFn: mockFetch,
      probeIntervalMs: 60_000,
    });
    supervisors.push(sup);

    const state = await sup.connectProfile(remote.id);
    expect(state.connectionStatus).toBe("connected");
    expect(state.activeOrigin).toBe("http://127.0.0.1:49999");
    expect(state.serverVersion).toBe("1.2.3");
    expect(secondaryClosed).toBe(1);
    expect(shellLoaded).toBe(0);

    const preauthIdx = events.findIndex((e) => e.startsWith("preauth:"));
    const loadIdx = events.findIndex((e) => e.startsWith("loadAppOrigin:"));
    expect(preauthIdx).toBeGreaterThan(-1);
    expect(loadIdx).toBeGreaterThan(preauthIdx);

    // Switching away from an already-loaded profile navigates to shell before stopping transport
    events.length = 0;
    const remote2 = profiles.saveProfile({
      name: "Remote Box 2",
      mode: "remote",
      remoteUrl: "http://127.0.0.1:49999",
    });
    await sup.connectProfile(remote2.id);
    const shellBeforeStopIdx = events.indexOf("loadShell");
    const stopIdx = events.indexOf("local.stop");
    expect(shellBeforeStopIdx).toBeGreaterThan(-1);
    expect(stopIdx).toBeGreaterThan(shellBeforeStopIdx);
  });

  test("2-failure threshold triggers reconnecting, recovers on health ok, and errors after 5 failed attempts", async () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    const profiles = new ProfileStore(dir, vault);
    const remote = profiles.saveProfile({
      name: "Remote Probe",
      mode: "remote",
      remoteUrl: "http://127.0.0.1:49998",
    });

    let healthy = true;
    const states: DesktopRuntimeState["connectionStatus"][] = [];

    const mockFetch = async (url: string): Promise<Response> => {
      if (url.endsWith("/api/health")) {
        if (!healthy) return new Response("down", { status: 503 });
        return Response.json({ ok: true, version: "1.0.0" });
      }
      return Response.json({ ok: true });
    };

    const mockLocalEngine = {
      getStatus: (): DesktopLocalEngineStatus => ({
        status: "stopped",
        pid: null,
        port: null,
        origin: null,
        restartCount: 0,
        error: null,
        loginShellLoaded: false,
        resolvedBinaries: {},
        lastLogTail: [],
      }),
      getAuthToken: () => null,
      stop: async () => {},
    } as unknown as LocalEngineManager;

    const mockSsh = {
      getStatus: (): DesktopSshTunnelStatus => ({
        status: "idle",
        pid: null,
        localPort: null,
        targetSummary: null,
        error: null,
      }),
      getOrigin: () => null,
      disconnect: async () => {},
    } as unknown as SshTunnelManager;

    const windowBridge: WindowBridgeForSupervisor = {
      closeSecondaryWindows: () => {},
      loadShell: async () => {},
      loadAppOrigin: async () => {},
      getSessionFetch: () => mockFetch as typeof fetch,
      getPrefs: () => ({ theme: "dark", locale: "zh-CN" }),
      isMainFullScreen: () => false,
      getTrafficLightInsetPx: () => 0,
      broadcastState: () => {},
    };

    const sup = new ConnectionSupervisor({
      appVersion: "0.1.0",
      platform: "linux",
      arch: "arm64",
      defaultDownloadsDir: join(dir, "exports"),
      profileStore: profiles,
      tokenVault: vault,
      localEngine: mockLocalEngine,
      sshTunnel: mockSsh,
      windowBridge,
      getRecentDownloads: () => [],
      fetchFn: mockFetch,
      probeIntervalMs: 60_000,
      reconnectBackoffMs: [20, 20, 20, 20, 20],
      maxReconnectAttempts: 5,
      onStateChange: (s) => states.push(s.connectionStatus),
    });
    supervisors.push(sup);

    await sup.connectProfile(remote.id);
    expect(sup.getState().connectionStatus).toBe("connected");

    // 1 single failure stays connected
    healthy = false;
    await sup.runSteadyStateProbe();
    expect(sup.getState().connectionStatus).toBe("connected");

    // 2nd consecutive failure -> reconnecting
    await sup.runSteadyStateProbe();
    expect(sup.getState().connectionStatus).toBe("reconnecting");

    // Heal before 5 retries exhaust -> returns to connected
    healthy = true;
    await waitFor(() => sup.getState().connectionStatus === "connected");

    // Now stay down through all 5 reconnect attempts -> transitions to "error"
    healthy = false;
    await sup.runSteadyStateProbe();
    await sup.runSteadyStateProbe();
    expect(sup.getState().connectionStatus).toBe("reconnecting");
    await waitFor(() => sup.getState().connectionStatus === "error");
    expect(states).toContain("reconnecting");
    expect(states[states.length - 1]).toBe("error");
  });

  test("loads shell.html on unreachable startup and auto-reconnects unexpected SSH exit", async () => {
    const dir = makeTempDir();
    const vault = new TokenVault(dir, { safeStorage: null });
    const profiles = new ProfileStore(dir, vault);
    const deadRemote = profiles.saveProfile({
      name: "Dead Remote",
      mode: "remote",
      remoteUrl: "http://127.0.0.1:49997",
    });
    const sshProfile = profiles.saveProfile({
      name: "SSH Box",
      mode: "ssh",
      ssh: { host: "gpu.local", port: 22, user: "cut", remotePort: 4310 },
    });

    let shellLoads = 0;
    let sshConnectCount = 0;
    let sshConnected = false;

    const mockFetch = async (url: string): Promise<Response> => {
      if (url.includes(":49997")) {
        throw new Error("ECONNREFUSED");
      }
      if (url.endsWith("/api/health")) {
        return Response.json({ ok: true, version: "1.0.0" });
      }
      return Response.json({ ok: true });
    };

    const mockLocalEngine = {
      getStatus: (): DesktopLocalEngineStatus => ({
        status: "stopped",
        pid: null,
        port: null,
        origin: null,
        restartCount: 0,
        error: null,
        loginShellLoaded: false,
        resolvedBinaries: {},
        lastLogTail: [],
      }),
      getAuthToken: () => null,
      stop: async () => {},
    } as unknown as LocalEngineManager;

    const mockSsh = {
      getStatus: (): DesktopSshTunnelStatus => ({
        status: sshConnected ? "connected" : "error",
        pid: sshConnected ? 999 : null,
        localPort: sshConnected ? 50123 : null,
        targetSummary: "cut@gpu.local:22 → 127.0.0.1:4310",
        error: null,
      }),
      getOrigin: () => (sshConnected ? "http://127.0.0.1:50123" : null),
      connect: async () => {
        sshConnectCount += 1;
        sshConnected = true;
        return { origin: "http://127.0.0.1:50123", localPort: 50123 };
      },
      disconnect: async () => {
        sshConnected = false;
      },
    } as unknown as SshTunnelManager;

    const windowBridge: WindowBridgeForSupervisor = {
      closeSecondaryWindows: () => {},
      loadShell: async () => {
        shellLoads += 1;
      },
      loadAppOrigin: async () => {},
      getSessionFetch: () => mockFetch as typeof fetch,
      getPrefs: () => ({ theme: "dark", locale: "zh-CN" }),
      isMainFullScreen: () => false,
      getTrafficLightInsetPx: () => 0,
      broadcastState: () => {},
    };

    const sup = new ConnectionSupervisor({
      appVersion: "0.1.0",
      platform: "linux",
      arch: "arm64",
      defaultDownloadsDir: join(dir, "exports"),
      profileStore: profiles,
      tokenVault: vault,
      localEngine: mockLocalEngine,
      sshTunnel: mockSsh,
      windowBridge,
      getRecentDownloads: () => [],
      fetchFn: mockFetch,
      probeIntervalMs: 60_000,
      reconnectBackoffMs: [20, 20, 20, 20, 20],
    });
    supervisors.push(sup);

    // Unreachable startup -> loads shell.html
    const deadState = await sup.connectProfile(deadRemote.id);
    expect(deadState.connectionStatus).toBe("error");
    expect(shellLoads).toBe(1);

    // Connect SSH -> simulate unexpected exit -> auto re-establishes tunnel
    const sshState = await sup.connectProfile(sshProfile.id);
    expect(sshState.connectionStatus).toBe("connected");
    expect(sshConnectCount).toBe(1);

    sshConnected = false;
    sup.handleSshTunnelUnexpectedExit("broken pipe");
    expect(sup.getState().connectionStatus).toBe("reconnecting");
    await waitFor(() => sup.getState().connectionStatus === "connected");
    expect(sshConnectCount).toBe(2);
  });
});
