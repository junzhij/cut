import { afterEach, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDefaultLocalProfile,
  normalizeRemoteUrl,
  validateSshConfig,
} from "@cut/shared";
import { ConnectionSupervisor } from "../main/connectionSupervisor.js";
import { FileIngestor } from "../main/fileIngest.js";
import { isIpcOriginAllowed } from "../main/ipc.js";
import { LocalEngineManager } from "../main/localEngine.js";
import { ProfileStore } from "../main/profileStore.js";
import { RenderDownloader } from "../main/renderDownloader.js";
import { TokenVault } from "../main/tokenVault.js";

const SHELL_URL = "file:///app/dist/renderer/shell.html";
const ACTIVE_ORIGIN = "http://127.0.0.1:45123";

const tempDirs: string[] = [];
const engines: LocalEngineManager[] = [];

function makeTempDir(prefix = "cut-challenger-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (engines.length > 0) {
    await engines.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Challenger Security & Origin Isolation Regressions", () => {
  test("rejects file:// URLs with non-empty spoofed hostname in isIpcOriginAllowed", () => {
    expect(
      isIpcOriginAllowed(
        "file://evilhost/app/dist/renderer/shell.html",
        ACTIVE_ORIGIN,
        SHELL_URL,
        false,
      ),
    ).toBe(false);
    expect(
      isIpcOriginAllowed(`${SHELL_URL}?x=1#y`, ACTIVE_ORIGIN, SHELL_URL, false),
    ).toBe(true);
    expect(
      isIpcOriginAllowed(`${SHELL_URL}?x=1#y`, ACTIVE_ORIGIN, SHELL_URL, true),
    ).toBe(false);
    expect(
      isIpcOriginAllowed(`blob:${ACTIVE_ORIGIN}/uuid`, ACTIVE_ORIGIN, SHELL_URL, false),
    ).toBe(false);
  });

  test("rejects SSH extraArgs config-file / library-loading injection and dangling option flags", () => {
    // -F / -oInclude can specify arbitrary ssh_config containing ProxyCommand/LocalCommand
    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
        extraArgs: ["-F", "/tmp/evil_ssh_config"],
      }).ok,
    ).toBe(false);

    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
        extraArgs: ["-oInclude=/tmp/evil_ssh_config"],
      }).ok,
    ).toBe(false);

    // PKCS11Provider / SecurityKeyProvider load arbitrary shared objects
    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
        extraArgs: ["-o", "PKCS11Provider=/tmp/evil.so"],
      }).ok,
    ).toBe(false);

    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
        extraArgs: ["-oSecurityKeyProvider=/tmp/evil.so"],
      }).ok,
    ).toBe(false);

    // Dangling -o consumes the subsequent -L flag in buildSshTunnelArgs
    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
        extraArgs: ["-o"],
      }).ok,
    ).toBe(false);

    // Colons in remoteHost or '@' in host corrupt -L or user@host
    expect(
      validateSshConfig({
        host: "example.com",
        port: 22,
        user: "ubuntu",
        remoteHost: "127.0.0.1:22:evil.com",
        remotePort: 4310,
      }).ok,
    ).toBe(false);

    expect(
      validateSshConfig({
        host: "victim@evil.com",
        port: 22,
        user: "ubuntu",
        remotePort: 4310,
      }).ok,
    ).toBe(false);
  });

  test("rejects javascript:123 scheme in normalizeRemoteUrl", () => {
    expect(normalizeRemoteUrl("javascript:123").ok).toBe(false);
  });
});

describe("Challenger RenderDownloader & FileIngestor Regressions", () => {
  test("handles malformed percent-encoding in download URL without throwing URIError", async () => {
    const tmp = makeTempDir();
    const exportsDir = join(tmp, "exports");
    mkdirSync(exportsDir, { recursive: true });

    const downloader = new RenderDownloader({
      userDataDir: join(tmp, "ud"),
      defaultDownloadsDir: exportsDir,
      getActiveOrigin: () => ACTIVE_ORIGIN,
      getActiveProfile: () => ({ ...createDefaultLocalProfile(), rendersDownloadDir: exportsDir }),
      getAuthToken: () => null,
      getFetchFn: () => async () => new Response("VIDEO_BYTES", { status: 200 }),
    });

    const artifact = await downloader.downloadRenderToMac({
      url: "/api/cut/projects/p1/renders/file/bad%ZZ.mp4",
    });
    expect(existsSync(artifact.savedPath)).toBe(true);
    expect(artifact.savedPath.startsWith(exportsDir)).toBe(true);
  });

  test("does not overwrite concurrent render downloads sharing the same filename", async () => {
    const tmp = makeTempDir();
    const exportsDir = join(tmp, "exports");
    mkdirSync(exportsDir, { recursive: true });

    let seq = 0;
    const downloader = new RenderDownloader({
      userDataDir: join(tmp, "ud"),
      defaultDownloadsDir: exportsDir,
      getActiveOrigin: () => ACTIVE_ORIGIN,
      getActiveProfile: () => ({ ...createDefaultLocalProfile(), rendersDownloadDir: exportsDir }),
      getAuthToken: () => null,
      getFetchFn: () => async () => {
        seq += 1;
        const id = seq;
        const stream = new ReadableStream({
          async start(controller) {
            await new Promise((r) => setTimeout(r, id === 1 ? 60 : 20));
            controller.enqueue(new TextEncoder().encode(`PAYLOAD_${id}`));
            controller.close();
          },
        });
        return new Response(stream, { status: 200 });
      },
    });

    const [a, b] = await Promise.all([
      downloader.downloadRenderToMac({ url: "/api/render/1/download", filename: "same.mp4" }),
      downloader.downloadRenderToMac({ url: "/api/render/2/download", filename: "same.mp4" }),
    ]);

    expect(a.savedPath).not.toBe(b.savedPath);
    const contents = [readFileSync(a.savedPath, "utf8"), readFileSync(b.savedPath, "utf8")].sort();
    expect(contents).toEqual(["PAYLOAD_1", "PAYLOAD_2"]);
  });

  test("protects symlink targets and blocks path traversal in filename", async () => {
    const tmp = makeTempDir();
    const exportsDir = join(tmp, "exports");
    const outsideDir = join(tmp, "outside");
    mkdirSync(exportsDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const precious = join(outsideDir, "precious.mp4");
    writeFileSync(precious, "DO_NOT_TOUCH");
    symlinkSync(precious, join(exportsDir, "clip.mp4"));

    const downloader = new RenderDownloader({
      userDataDir: join(tmp, "ud"),
      defaultDownloadsDir: exportsDir,
      getActiveOrigin: () => ACTIVE_ORIGIN,
      getActiveProfile: () => ({ ...createDefaultLocalProfile(), rendersDownloadDir: exportsDir }),
      getAuthToken: () => null,
      getFetchFn: () => async () => new Response("SAFE_RENDER", { status: 200 }),
    });

    const res1 = await downloader.downloadRenderToMac({
      url: "/api/render/1/download",
      filename: "clip.mp4",
    });
    expect(res1.filename).toBe("clip (2).mp4");
    expect(readFileSync(precious, "utf8")).toBe("DO_NOT_TOUCH");

    const res2 = await downloader.downloadRenderToMac({
      url: "/api/render/2/download",
      filename: "../../etc/passwd",
    });
    expect(res2.savedPath.startsWith(exportsDir)).toBe(true);
    expect(res2.filename).toBe("passwd");
  });

  test("FileIngestor rejects directories, missing files, and empty lists cleanly", async () => {
    const tmp = makeTempDir();
    const ingestor = new FileIngestor({
      getActiveOrigin: () => ACTIVE_ORIGIN,
      getAuthToken: () => null,
      getFetchFn: () => async () => new Response("ok", { status: 200 }),
    });

    expect((await ingestor.ingestLocalFiles([tmp], { scope: "library" })).ok).toBe(false);
    expect((await ingestor.ingestLocalFiles([join(tmp, "missing.mp4")], { scope: "library" })).ok).toBe(false);
    expect((await ingestor.ingestLocalFiles([], { scope: "library" })).ok).toBe(false);
  });
});

describe("Challenger LocalEngine, Supervisor & State/Concurrency Regressions", () => {
  test("buffers split stdout chunks so listening URL and split auth token redaction succeed", async () => {
    const tmp = makeTempDir();
    const script = join(tmp, "split-engine.ts");
    const tokenVal = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";
    writeFileSync(
      script,
      `
      const srv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === "/api/health") return Response.json({ ok: true });
          return new Response("ok");
        },
      });
      const portStr = String(srv.port);
      const splitAt = Math.max(1, Math.floor(portStr.length / 2));
      process.stdout.write("[cut] Generated auth token (saved to /tmp/x):\\n");
      process.stdout.write("[cut]   ${tokenVal.slice(0, 16)}");
      await Bun.sleep(30);
      process.stdout.write("${tokenVal.slice(16)}\\n");
      await Bun.sleep(30);
      process.stdout.write("[cut] Server listening at http://127.0.0.1:" + portStr.slice(0, splitAt));
      await Bun.sleep(30);
      process.stdout.write(portStr.slice(splitAt) + "\\n");
      `,
    );

    const engine = new LocalEngineManager({
      userDataDir: join(tmp, "ud"),
      cutHomeDir: join(tmp, "ch"),
      startupTimeoutMs: 3_000,
      stopGraceMs: 300,
      backoffBaseMs: 50,
      maxCrashesInWindow: 2,
      loginShellOptions: { forceShellProbe: false },
      commandOverride: { command: Bun.which("bun")!, args: [script], cwd: tmp },
    });
    engines.push(engine);

    const status = await engine.start(0);
    expect(status.status).toBe("running");
    expect(status.port).toBeGreaterThan(0);

    const joined = status.lastLogTail.join("\n");
    expect(joined).not.toContain(tokenVal.slice(0, 16));
    expect(joined).not.toContain(tokenVal.slice(16));
  }, 10_000);

  test("stop() called while start() is awaiting loginShell probe does not leak an orphan process", async () => {
    const tmp = makeTempDir();
    const script = join(tmp, "normal-engine.ts");
    writeFileSync(
      script,
      `
      const srv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === "/api/health") return Response.json({ ok: true });
          return new Response("ok");
        },
      });
      console.log("[cut] Server listening at http://127.0.0.1:" + srv.port);
      `,
    );

    const engine = new LocalEngineManager({
      userDataDir: join(tmp, "ud"),
      cutHomeDir: join(tmp, "ch"),
      startupTimeoutMs: 5_000,
      stopGraceMs: 300,
      loginShellOptions: {
        forceShellProbe: true,
        shellPath: Bun.which("sh")!,
        shellCommandOverride: [
          "-c",
          'sleep 0.15; printf "__CUT_ENV_START__\\0PATH=/usr/bin\\0__CUT_ENV_END__\\0"',
        ],
      },
      commandOverride: { command: Bun.which("bun")!, args: [script], cwd: tmp },
    });
    engines.push(engine);

    const startPromise = engine.start(0).catch((e) => e);
    await Bun.sleep(30);
    await engine.stop();
    await Bun.sleep(300);

    expect(engine.getStatus().status).toBe("stopped");
    expect(engine.getStatus().pid).toBeNull();
    await startPromise;
  }, 10_000);

  test("ConnectionSupervisor reloads app origin when localEngine watchdog restarts on a new ephemeral port", async () => {
    const tmp = makeTempDir();
    const vault = new TokenVault(tmp, { safeStorage: null });
    const profileStore = new ProfileStore(tmp, vault);
    const loadedOrigins: string[] = [];

    let currentOrigin = "http://127.0.0.1:41001";
    const supervisor = new ConnectionSupervisor({
      appVersion: "1.0.0",
      platform: "linux",
      arch: "arm64",
      defaultDownloadsDir: tmp,
      profileStore,
      tokenVault: vault,
      localEngine: {
        start: async () => ({
          status: "running",
          pid: 1001,
          port: 41001,
          origin: currentOrigin,
          restartCount: 0,
          error: null,
          loginShellLoaded: true,
          resolvedBinaries: {},
          lastLogTail: [],
        }),
        stop: async () => {},
        restart: async () => ({} as any),
        getStatus: () => ({
          status: "running",
          pid: 1001,
          port: Number(new URL(currentOrigin).port),
          origin: currentOrigin,
          restartCount: 0,
          error: null,
          loginShellLoaded: true,
          resolvedBinaries: {},
          lastLogTail: [],
        }),
        getAuthToken: () => "tok1",
      } as any,
      sshTunnel: {
        connect: async () => ({ origin: "", localPort: 0 }),
        disconnect: async () => {},
        getStatus: () => ({
          status: "idle",
          pid: null,
          localPort: null,
          targetSummary: null,
          error: null,
        }),
        getOrigin: () => null,
      } as any,
      windowBridge: {
        closeSecondaryWindows: () => {},
        loadShell: async () => {
          loadedOrigins.push("SHELL");
        },
        loadAppOrigin: async (o) => {
          loadedOrigins.push(o);
        },
        getSessionFetch: () => (async () => Response.json({ ok: true })) as any,
        getPrefs: () => ({ theme: "dark", locale: "zh-CN" }),
        isMainFullScreen: () => false,
        getTrafficLightInsetPx: () => 0,
        broadcastState: () => {},
      },
      getRecentDownloads: () => [],
      fetchFn: async () => Response.json({ ok: true, version: "1.0" }),
    });

    await supervisor.connectActiveProfile();
    expect(loadedOrigins).toEqual(["http://127.0.0.1:41001"]);

    supervisor.handleLocalEngineStatusUpdate({
      status: "starting",
      pid: null,
      port: null,
      origin: null,
      restartCount: 1,
      error: "crashed",
      loginShellLoaded: true,
      resolvedBinaries: {},
      lastLogTail: [],
    });

    currentOrigin = "http://127.0.0.1:41002";
    supervisor.handleLocalEngineStatusUpdate({
      status: "running",
      pid: 1002,
      port: 41002,
      origin: currentOrigin,
      restartCount: 1,
      error: null,
      loginShellLoaded: true,
      resolvedBinaries: {},
      lastLogTail: [],
    });

    // Wait a microtask in case loadAppOrigin is triggered asynchronously
    await new Promise((r) => setTimeout(r, 20));
    expect(loadedOrigins).toContain("http://127.0.0.1:41002");

    await supervisor.dispose();
  });

  test("TokenVault rejects tampered authTag and missing .vault.key", () => {
    const tmp = makeTempDir();
    writeFileSync(join(tmp, "tokens.vault.json"), "{corrupt-json");
    const v1 = new TokenVault(tmp, { safeStorage: null });
    expect(v1.hasToken("x")).toBe(false);

    v1.setToken("p1", "secret-token-1");
    const raw = JSON.parse(readFileSync(v1.vaultPath, "utf8"));
    const inner = JSON.parse(raw.tokens.p1.data);
    const tagBuf = Buffer.from(inner.tag, "base64");
    tagBuf[0] ^= 0xff;
    inner.tag = tagBuf.toString("base64");
    raw.tokens.p1.data = JSON.stringify(inner);
    writeFileSync(v1.vaultPath, JSON.stringify(raw));

    const v2 = new TokenVault(tmp, { safeStorage: null });
    expect(() => v2.getToken("p1")).toThrow();
    expect(v2.getTokenSafe("p1")).toBeNull();

    rmSync(v2.fallbackKeyPath);
    expect(() => v2.getToken("p1")).toThrow("Vault fallback key missing");
  });
});
