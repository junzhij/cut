import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { computeWatchdogBackoffMs, LocalEngineManager } from "../main/localEngine.js";

const tempDirs: string[] = [];
const managers: LocalEngineManager[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-engine-"));
  tempDirs.push(dir);
  return dir;
}

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out waiting after ${timeoutMs}ms`);
}

afterEach(async () => {
  while (managers.length > 0) {
    const m = managers.pop()!;
    await m.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("LocalEngineManager", () => {
  test("computes exponential watchdog backoff 1s..16s", () => {
    expect(computeWatchdogBackoffMs(0)).toBe(1000);
    expect(computeWatchdogBackoffMs(1)).toBe(2000);
    expect(computeWatchdogBackoffMs(2)).toBe(4000);
    expect(computeWatchdogBackoffMs(3)).toBe(8000);
    expect(computeWatchdogBackoffMs(4)).toBe(16000);
    expect(computeWatchdogBackoffMs(10)).toBe(16000);
  });

  test("spawns real Cut server on port 0 with isolated CUT_HOME_DIR and reads auth token", async () => {
    const tmp = makeTempDir();
    const userDataDir = join(tmp, "userData");
    const cutHomeDir = join(tmp, "isolated-cut-home");
    const repoRoot = resolve(import.meta.dir, "..", "..", "..", "..");

    const engine = new LocalEngineManager({
      userDataDir,
      cutHomeDir,
      repoRoot,
      startupTimeoutMs: 25_000,
      stopGraceMs: 2_000,
      loginShellOptions: { forceShellProbe: false },
    });
    managers.push(engine);

    const status = await engine.start(0);
    expect(status.status).toBe("running");
    expect(status.pid).toBeGreaterThan(0);
    expect(status.port).toBeGreaterThan(0);
    expect(status.port).not.toBe(20106);
    expect(status.origin).toBe(`http://127.0.0.1:${status.port}`);
    expect(status.lastLogTail.some((l) => l.includes("[cut] Server listening at"))).toBe(true);

    const token = engine.getAuthToken();
    expect(token).toBeTruthy();

    // Verify generated auth token is redacted from lastLogTail
    const joinedLogs = status.lastLogTail.join("\n");
    expect(joinedLogs).not.toContain(token!);
    expect(joinedLogs).toContain("[REDACTED]");

    const healthRes = await fetch(`${status.origin}/api/health`);
    expect(healthRes.ok).toBe(true);

    const loginRes = await fetch(`${status.origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(loginRes.ok).toBe(true);

    await engine.stop();
    expect(engine.getStatus().status).toBe("stopped");
  }, 30_000);

  test("watchdog restarts killed server, caps at 5 rapid crashes, and manual restart recovers", async () => {
    const tmp = makeTempDir();
    const flagFile = join(tmp, "mode.txt");
    writeFileSync(flagFile, "serve");

    const scriptPath = join(tmp, "mock-engine.ts");
    writeFileSync(
      scriptPath,
      `
      import { readFileSync } from "node:fs";
      const mode = readFileSync(${JSON.stringify(flagFile)}, "utf8").trim();
      if (mode === "crash") {
        console.error("simulated rapid crash");
        process.exit(1);
      }
      const srv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === "/api/health") {
            return Response.json({ ok: true, version: "test" });
          }
          return new Response("ok");
        },
      });
      console.log("[cut] Server listening at http://127.0.0.1:" + srv.port);
      `,
    );

    const bunBin = Bun.which("bun")!;
    const engine = new LocalEngineManager({
      userDataDir: join(tmp, "ud"),
      cutHomeDir: join(tmp, "ch"),
      backoffBaseMs: 30,
      crashWindowMs: 10_000,
      maxCrashesInWindow: 5,
      stopGraceMs: 500,
      healthProbeIntervalMs: 60_000,
      loginShellOptions: { forceShellProbe: false },
      commandOverride: {
        command: bunBin,
        args: [scriptPath],
        cwd: tmp,
      },
    });
    managers.push(engine);

    const s1 = await engine.start(0);
    expect(s1.status).toBe("running");
    const firstPid = s1.pid!;

    // Kill running child -> watchdog restarts automatically
    process.kill(firstPid, "SIGKILL");
    await waitFor(
      () => engine.getStatus().status === "running" && engine.getStatus().pid !== firstPid,
    );
    expect(engine.getStatus().restartCount).toBe(1);

    // Switch mock script to immediate crash -> hits crash cap -> "crashed"
    writeFileSync(flagFile, "crash");
    process.kill(engine.getStatus().pid!, "SIGKILL");
    await waitFor(() => engine.getStatus().status === "crashed");

    // Manual restart resets crash window and recovers
    writeFileSync(flagFile, "serve");
    const recovered = await engine.restart(0);
    expect(recovered.status).toBe("running");
    expect(recovered.restartCount).toBe(0);
  }, 15_000);

  test("kills hung engine after 3 consecutive health check failures and restarts", async () => {
    const tmp = makeTempDir();
    const failHealthFile = join(tmp, "fail-health.txt");
    writeFileSync(failHealthFile, "0");

    const scriptPath = join(tmp, "hung-engine.ts");
    writeFileSync(
      scriptPath,
      `
      import { readFileSync } from "node:fs";
      const srv = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          if (new URL(req.url).pathname === "/api/health") {
            const shouldFail = readFileSync(${JSON.stringify(failHealthFile)}, "utf8").trim() === "1";
            if (shouldFail) return new Response("unhealthy", { status: 503 });
            return Response.json({ ok: true, version: "test" });
          }
          return new Response("ok");
        },
      });
      console.log("[cut] Server listening at http://127.0.0.1:" + srv.port);
      `,
    );

    const bunBin = Bun.which("bun")!;
    const engine = new LocalEngineManager({
      userDataDir: join(tmp, "ud"),
      cutHomeDir: join(tmp, "ch"),
      backoffBaseMs: 30,
      healthProbeIntervalMs: 60,
      healthProbeTimeoutMs: 500,
      stopGraceMs: 400,
      loginShellOptions: { forceShellProbe: false },
      commandOverride: {
        command: bunBin,
        args: [scriptPath],
        cwd: tmp,
      },
    });
    managers.push(engine);

    const s1 = await engine.start(0);
    const oldPid = s1.pid!;

    // Cause 3 consecutive health failures -> engine killed and restarted
    writeFileSync(failHealthFile, "1");
    await waitFor(() => engine.getStatus().restartCount >= 1);
    writeFileSync(failHealthFile, "0");
    await waitFor(
      () => engine.getStatus().status === "running" && engine.getStatus().pid !== oldPid,
    );
    expect(engine.getStatus().restartCount).toBeGreaterThanOrEqual(1);
  }, 15_000);
});
