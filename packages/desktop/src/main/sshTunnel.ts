import { type ChildProcess, spawn } from "node:child_process";
import net from "node:net";
import {
  DEFAULT_REMOTE_HOST,
  validateSshConfig,
  type DesktopSshTunnelConfig,
  type DesktopSshTunnelStatus,
} from "@cut/shared";

const DEFAULT_TUNNEL_TIMEOUT_MS = 10_000;
const DEFAULT_STOP_GRACE_MS = 2_000;

export async function allocateFreeLoopbackPort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to allocate loopback port")));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function buildSshTunnelArgs(
  rawConfig: DesktopSshTunnelConfig,
  localPort: number,
): string[] {
  const checked = validateSshConfig(rawConfig);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const cfg = checked.config;
  const remoteHost = cfg.remoteHost || DEFAULT_REMOTE_HOST;
  const args: string[] = [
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
    String(cfg.port),
  ];

  if (cfg.identityFile) {
    args.push("-i", cfg.identityFile);
  }
  if (cfg.extraArgs && cfg.extraArgs.length > 0) {
    args.push(...cfg.extraArgs);
  }

  args.push("-L", `127.0.0.1:${localPort}:${remoteHost}:${cfg.remotePort}`);
  args.push(`${cfg.user}@${cfg.host}`);
  return args;
}

async function waitForTcpReady(
  port: number,
  timeoutMs: number,
  isAborted: () => string | null,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const abortedReason = isAborted();
    if (abortedReason) {
      throw new Error(abortedReason);
    }

    const connected = await new Promise<boolean>((resolve) => {
      const socket = net.createConnection({ host: "127.0.0.1", port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 300);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.end();
        resolve(true);
      });
      socket.once("error", () => {
        clearTimeout(timer);
        socket.destroy();
        resolve(false);
      });
    });

    if (connected) return;
    await new Promise((r) => setTimeout(r, 100));
  }

  const abortedReason = isAborted();
  throw new Error(abortedReason ?? `SSH 隧道连接超时 (${timeoutMs}ms)`);
}

export interface SshTunnelManagerOptions {
  sshBinary?: string;
  connectTimeoutMs?: number;
  stopGraceMs?: number;
  onStatusChange?: (status: DesktopSshTunnelStatus) => void;
  onUnexpectedExit?: (error: string) => void;
}

export class SshTunnelManager {
  private child: ChildProcess | null = null;
  private stopping = false;
  private status: DesktopSshTunnelStatus = {
    status: "idle",
    pid: null,
    localPort: null,
    targetSummary: null,
    error: null,
  };

  private readonly sshBinary: string;
  private readonly connectTimeoutMs: number;
  private readonly stopGraceMs: number;

  constructor(private readonly options: SshTunnelManagerOptions = {}) {
    this.sshBinary = options.sshBinary ?? "ssh";
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_TUNNEL_TIMEOUT_MS;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
  }

  getStatus(): DesktopSshTunnelStatus {
    return { ...this.status };
  }

  getOrigin(): string | null {
    if (this.status.status !== "connected" || !this.status.localPort) {
      return null;
    }
    return `http://127.0.0.1:${this.status.localPort}`;
  }

  private updateStatus(next: DesktopSshTunnelStatus): void {
    this.status = next;
    this.options.onStatusChange?.({ ...next });
  }

  private async killProcess(proc: ChildProcess | null): Promise<void> {
    if (!proc) return;
    if (proc.exitCode !== null || proc.killed) return;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolve();
      };
      const killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish();
      }, this.stopGraceMs);

      proc.once("exit", () => finish());
      try {
        proc.kill("SIGTERM");
      } catch {
        finish();
      }
    });
  }

  async connect(rawConfig: DesktopSshTunnelConfig): Promise<{ origin: string; localPort: number }> {
    await this.disconnect();

    const checked = validateSshConfig(rawConfig);
    if (!checked.ok) {
      this.updateStatus({
        status: "error",
        pid: null,
        localPort: null,
        targetSummary: null,
        error: checked.error,
      });
      throw new Error(checked.error);
    }
    const cfg = checked.config;
    const targetSummary = `${cfg.user}@${cfg.host}:${cfg.port} → ${cfg.remoteHost ?? DEFAULT_REMOTE_HOST}:${cfg.remotePort}`;
    const localPort = await allocateFreeLoopbackPort();
    const args = buildSshTunnelArgs(cfg, localPort);

    this.stopping = false;
    let stderrTail = "";
    let earlyExitError: string | null = null;

    const proc = spawn(this.sshBinary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    this.child = proc;

    this.updateStatus({
      status: "connecting",
      pid: proc.pid ?? null,
      localPort,
      targetSummary,
      error: null,
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
    });

    proc.on("error", (err) => {
      earlyExitError = `SSH 进程启动失败: ${err.message}`;
    });

    proc.on("exit", (code, signal) => {
      const msg = stderrTail.trim() || `SSH 隧道已断开 (code=${String(code)}, signal=${String(signal)})`;
      earlyExitError = msg;
      if (this.child === proc) {
        this.child = null;
      }
      if (!this.stopping && this.status.status === "connected") {
        this.updateStatus({
          status: "error",
          pid: null,
          localPort: null,
          targetSummary,
          error: msg,
        });
        this.options.onUnexpectedExit?.(msg);
      }
    });

    try {
      await waitForTcpReady(localPort, this.connectTimeoutMs, () => earlyExitError);
      this.updateStatus({
        status: "connected",
        pid: proc.pid ?? null,
        localPort,
        targetSummary,
        error: null,
      });
      return {
        origin: `http://127.0.0.1:${localPort}`,
        localPort,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.stopping = true;
      await this.killProcess(proc);
      if (this.child === proc) this.child = null;
      this.stopping = false;
      this.updateStatus({
        status: "error",
        pid: null,
        localPort: null,
        targetSummary,
        error: msg,
      });
      throw new Error(msg);
    }
  }

  async disconnect(): Promise<void> {
    const proc = this.child;
    this.stopping = true;
    this.child = null;
    await this.killProcess(proc);
    this.stopping = false;
    this.updateStatus({
      status: "idle",
      pid: null,
      localPort: null,
      targetSummary: null,
      error: null,
    });
  }

  async withEphemeralTunnel<T>(
    rawConfig: DesktopSshTunnelConfig,
    fn: (origin: string) => Promise<T>,
  ): Promise<T> {
    const checked = validateSshConfig(rawConfig);
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    const cfg = checked.config;
    const localPort = await allocateFreeLoopbackPort();
    const args = buildSshTunnelArgs(cfg, localPort);

    let stderrTail = "";
    let earlyExitError: string | null = null;

    const proc = spawn(this.sshBinary, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-2000);
    });
    proc.on("error", (err) => {
      earlyExitError = `SSH 探测失败: ${err.message}`;
    });
    proc.on("exit", (code, signal) => {
      earlyExitError =
        stderrTail.trim() || `SSH 隧道退出 (code=${String(code)}, signal=${String(signal)})`;
    });

    try {
      await waitForTcpReady(localPort, this.connectTimeoutMs, () => earlyExitError);
      return await fn(`http://127.0.0.1:${localPort}`);
    } finally {
      await this.killProcess(proc);
    }
  }
}
