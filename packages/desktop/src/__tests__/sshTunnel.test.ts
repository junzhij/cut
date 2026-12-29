import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  allocateFreeLoopbackPort,
  buildSshTunnelArgs,
  SshTunnelManager,
} from "../main/sshTunnel.js";

const tempDirs: string[] = [];
const tunnels: SshTunnelManager[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-ssh-"));
  tempDirs.push(dir);
  return dir;
}

function createFakeSshBinary(dir: string): { binPath: string; argsLogPath: string } {
  const argsLogPath = join(dir, "ssh-args.json");
  const scriptPath = join(dir, "fake-ssh.ts");
  const binPath = join(dir, "fake-ssh");

  writeFileSync(
    scriptPath,
    `
    import { writeFileSync } from "node:fs";
    const args = process.argv.slice(2);
    writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(args));
    const lIdx = args.indexOf("-L");
    const spec = lIdx >= 0 ? args[lIdx + 1] : "";
    const parts = spec.split(":");
    const localPort = Number(parts[1]);
    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: localPort,
      fetch(req) {
        if (new URL(req.url).pathname === "/api/health") {
          return Response.json({ ok: true, version: "ssh-test" });
        }
        return new Response("ok");
      },
    });
    process.on("SIGTERM", () => {
      srv.stop(true);
      process.exit(0);
    });
    `,
  );

  const bunBin = Bun.which("bun")!;
  writeFileSync(binPath, `#!/bin/sh\nexec "${bunBin}" "${scriptPath}" "$@"\n`);
  chmodSync(binPath, 0o755);
  return { binPath, argsLogPath };
}

afterEach(async () => {
  while (tunnels.length > 0) {
    const t = tunnels.pop()!;
    await t.disconnect();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("SshTunnelManager", () => {
  test("constructs safe ssh tunnel arguments and rejects injection", () => {
    const args = buildSshTunnelArgs(
      {
        host: "gpu.studio.internal",
        port: 2222,
        user: "cutuser",
        remoteHost: "127.0.0.1",
        remotePort: 4310,
        identityFile: "/Users/me/.ssh/id_ed25519",
        extraArgs: ["-oCompression=yes"],
      },
      51234,
    );

    expect(args).toEqual([
      "-N",
      "-T",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=15",
      "-o",
      "ServerAliveCountMax=3",
      "-o",
      "BatchMode=yes",
      "-p",
      "2222",
      "-i",
      "/Users/me/.ssh/id_ed25519",
      "-oCompression=yes",
      "-L",
      "127.0.0.1:51234:127.0.0.1:4310",
      "cutuser@gpu.studio.internal",
    ]);

    expect(() =>
      buildSshTunnelArgs(
        {
          host: "gpu.studio.internal",
          port: 22,
          user: "cutuser",
          remotePort: 4310,
          extraArgs: ["-o", "ProxyCommand=touch /tmp/pwn"],
        },
        51234,
      ),
    ).toThrow();
  });

  test("allocates free loopback port, connects, detects unexpected exit, and disconnects cleanly", async () => {
    const port = await allocateFreeLoopbackPort();
    expect(port).toBeGreaterThan(0);

    const dir = makeTempDir();
    const { binPath, argsLogPath } = createFakeSshBinary(dir);

    let unexpectedErr: string | null = null;
    const manager = new SshTunnelManager({
      sshBinary: binPath,
      connectTimeoutMs: 5_000,
      stopGraceMs: 500,
      onUnexpectedExit: (msg) => {
        unexpectedErr = msg;
      },
    });
    tunnels.push(manager);

    const conn = await manager.connect({
      host: "10.0.0.8",
      port: 22,
      user: "render",
      remotePort: 4310,
    });
    expect(conn.origin).toBe(`http://127.0.0.1:${conn.localPort}`);
    expect(manager.getStatus().status).toBe("connected");
    expect(existsSync(argsLogPath)).toBe(true);

    const health = await fetch(`${conn.origin}/api/health`);
    expect(health.ok).toBe(true);

    // Simulate unexpected tunnel death
    const pid = manager.getStatus().pid!;
    process.kill(pid, "SIGKILL");
    await new Promise((r) => setTimeout(r, 150));
    expect(unexpectedErr).toBeTruthy();
    expect(manager.getStatus().status).toBe("error");

    // Reconnect and verify clean SIGTERM disconnect
    const conn2 = await manager.connect({
      host: "10.0.0.8",
      port: 22,
      user: "render",
      remotePort: 4310,
    });
    expect(conn2.localPort).toBeGreaterThan(0);
    await manager.disconnect();
    expect(manager.getStatus().status).toBe("idle");
    expect(manager.getOrigin()).toBeNull();
  });

  test("ephemeral probe tunnel always cleans up in finally even when probe throws", async () => {
    const dir = makeTempDir();
    const { binPath } = createFakeSshBinary(dir);
    const manager = new SshTunnelManager({
      sshBinary: binPath,
      connectTimeoutMs: 5_000,
      stopGraceMs: 400,
    });
    tunnels.push(manager);

    let probedOrigin = "";
    const result = await manager.withEphemeralTunnel(
      { host: "10.0.0.9", port: 22, user: "render", remotePort: 4310 },
      async (origin) => {
        probedOrigin = origin;
        const res = await fetch(`${origin}/api/health`);
        return res.json();
      },
    );
    expect(result).toEqual({ ok: true, version: "ssh-test" });

    // Port should no longer be listening after ephemeral probe teardown
    await expect(fetch(`${probedOrigin}/api/health`)).rejects.toThrow();

    // And if callback throws, tunnel is still torn down
    let failedOrigin = "";
    await expect(
      manager.withEphemeralTunnel(
        { host: "10.0.0.9", port: 22, user: "render", remotePort: 4310 },
        async (origin) => {
          failedOrigin = origin;
          throw new Error("probe boom");
        },
      ),
    ).rejects.toThrow("probe boom");
    await expect(fetch(`${failedOrigin}/api/health`)).rejects.toThrow();

    // Check args file recorded -N -T
    const logged = JSON.parse(readFileSync(join(dir, "ssh-args.json"), "utf8")) as string[];
    expect(logged).toContain("-N");
    expect(logged).toContain("-T");
  });
});
