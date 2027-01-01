import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DesktopLocalEngineStatus } from "@cut/shared";
import { loadLoginShellEnvironment, type LoginShellLoadOptions } from "./loginShell.js";

const MAX_LOG_LINES = 200;
const DEFAULT_HEALTH_PROBE_INTERVAL_MS = 10_000;
const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_STARTUP_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_GRACE_MS = 3_000;
const DEFAULT_CRASH_WINDOW_MS = 60_000;
const DEFAULT_MAX_CRASHES_IN_WINDOW = 5;
const DEFAULT_BACKOFF_BASE_MS = 1_000;

const LISTENING_LINE_RE = /\[cut\]\s+Server listening at\s+(https?:\/\/[^\s]+)/;

export function computeWatchdogBackoffMs(attempt: number, baseMs = DEFAULT_BACKOFF_BASE_MS): number {
  const clamped = Math.max(0, Math.min(4, Math.floor(attempt)));
  return baseMs * 2 ** clamped;
}

export interface LocalEngineOptions {
  userDataDir: string;
  cutHomeDir?: string;
  repoRoot?: string;
  resourcesPath?: string;
  isPackaged?: boolean;
  loginShellOptions?: LoginShellLoadOptions;
  startupTimeoutMs?: number;
  healthProbeIntervalMs?: number;
  healthProbeTimeoutMs?: number;
  stopGraceMs?: number;
  crashWindowMs?: number;
  maxCrashesInWindow?: number;
  backoffBaseMs?: number;
  /** Optional command override [executable, ...args] for tests. */
  commandOverride?: {
    command: string;
    args: string[];
    cwd?: string;
  };
  onStatusChange?: (status: DesktopLocalEngineStatus) => void;
  /** Every engine log line, with tokens already removed. */
  onLogLine?: (line: string) => void;
  onUnexpectedExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onHealthFailed?: (error: string) => void;
}

function findRepoRoot(startDir: string): string {
  let cur = resolve(startDir);
  for (let i = 0; i < 8; i++) {
    if (
      existsSync(join(cur, "packages", "server", "src", "index.ts")) &&
      existsSync(join(cur, "package.json"))
    ) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return resolve(startDir);
}

const LOG_STATUS_INTERVAL_MS = 1000;

export class LocalEngineManager {
  readonly cutHomeDir: string;
  readonly historyRoot: string;
  readonly authTokenPath: string;

  private child: ChildProcess | null = null;
  private desiredRunning = false;
  private stopping = false;
  private preferredPort = 0;

  private status: DesktopLocalEngineStatus["status"] = "stopped";
  private pid: number | null = null;
  private port: number | null = null;
  private origin: string | null = null;
  private restartCount = 0;
  private error: string | null = null;
  private loginShellLoaded = false;
  private resolvedBinaries: Record<string, string | null> = {};
  private logTail: string[] = [];
  private logStatusTimer: ReturnType<typeof setTimeout> | null = null;
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private expectNextLineAuthToken = false;

  private crashTimestamps: number[] = [];
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private healthProbeTimer: ReturnType<typeof setInterval> | null = null;
  private consecutiveHealthFailures = 0;
  private startPromise: Promise<DesktopLocalEngineStatus> | null = null;

  private readonly startupTimeoutMs: number;
  private readonly healthProbeIntervalMs: number;
  private readonly healthProbeTimeoutMs: number;
  private readonly stopGraceMs: number;
  private readonly crashWindowMs: number;
  private readonly maxCrashesInWindow: number;
  private readonly backoffBaseMs: number;

  constructor(private readonly options: LocalEngineOptions) {
    this.cutHomeDir =
      options.cutHomeDir ??
      process.env.CUT_DESKTOP_HOME_DIR ??
      join(options.userDataDir, "cut-home");
    this.historyRoot = join(this.cutHomeDir, "studio-history");
    this.authTokenPath = join(this.cutHomeDir, "auth.token");

    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    this.healthProbeIntervalMs = options.healthProbeIntervalMs ?? DEFAULT_HEALTH_PROBE_INTERVAL_MS;
    this.healthProbeTimeoutMs = options.healthProbeTimeoutMs ?? DEFAULT_HEALTH_PROBE_TIMEOUT_MS;
    this.stopGraceMs = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.crashWindowMs = options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    this.maxCrashesInWindow = options.maxCrashesInWindow ?? DEFAULT_MAX_CRASHES_IN_WINDOW;
    this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
  }

  getStatus(): DesktopLocalEngineStatus {
    return {
      status: this.status,
      pid: this.pid,
      port: this.port,
      origin: this.origin,
      restartCount: this.restartCount,
      error: this.error,
      loginShellLoaded: this.loginShellLoaded,
      resolvedBinaries: { ...this.resolvedBinaries },
      lastLogTail: [...this.logTail],
    };
  }

  getAuthToken(): string | null {
    try {
      if (!existsSync(this.authTokenPath)) return null;
      const token = readFileSync(this.authTokenPath, "utf8").trim();
      return token || null;
    } catch {
      return null;
    }
  }

  private emitStatus(): void {
    if (this.logStatusTimer) {
      clearTimeout(this.logStatusTimer);
      this.logStatusTimer = null;
    }
    this.options.onStatusChange?.(this.getStatus());
  }

  /**
   * New log lines only. A status carries the whole log tail to every window, so a busy engine would
   * otherwise flood the app; once a second is enough to read along.
   */
  private emitLogStatus(): void {
    if (this.logStatusTimer) return;
    this.logStatusTimer = setTimeout(() => this.emitStatus(), LOG_STATUS_INTERVAL_MS);
    this.logStatusTimer.unref?.();
  }

  private redactLogLine(rawLine: string): string {
    let line = rawLine;

    if (this.expectNextLineAuthToken) {
      this.expectNextLineAuthToken = false;
      if (/^\[cut\]\s+\S+/i.test(line)) {
        return "[cut]   [REDACTED]";
      }
      if (/^\s*[a-zA-Z0-9._-]{16,}\s*$/.test(line)) {
        return "  [REDACTED]";
      }
    }

    if (/Generated auth token\b/i.test(line)) {
      this.expectNextLineAuthToken = true;
      return line;
    }

    // Redact long hex tokens logged by Cut server or Bearer headers
    line = line.replace(/(Bearer\s+)[^\s"']+/gi, "$1[REDACTED]");
    line = line.replace(/(CUT_AUTH_TOKEN=)[^\s"']+/g, "$1[REDACTED]");
    line = line.replace(/^(\[cut\]\s+)[0-9a-f]{32,}$/i, "$1[REDACTED]");

    const activeToken = this.getAuthToken();
    if (activeToken && activeToken.length >= 12 && line.includes(activeToken)) {
      line = line.split(activeToken).join("[REDACTED]");
    }

    return line;
  }

  private appendLogLine(rawLine: string, onLine?: (line: string) => void): void {
    const trimmed = rawLine.replace(/\r$/, "").trimEnd();
    if (!trimmed) return;
    const redacted = this.redactLogLine(trimmed);
    this.logTail.push(redacted);
    this.options.onLogLine?.(redacted);
    if (this.logTail.length > MAX_LOG_LINES) {
      this.logTail.splice(0, this.logTail.length - MAX_LOG_LINES);
    }
    onLine?.(trimmed);
  }

  private processStreamChunk(
    stream: "stdout" | "stderr",
    chunk: string,
    onLine?: (line: string) => void,
  ): void {
    const combined = (stream === "stdout" ? this.stdoutBuffer : this.stderrBuffer) + chunk;
    const parts = combined.split("\n");
    const remainder = parts.pop() ?? "";
    if (stream === "stdout") {
      this.stdoutBuffer = remainder;
    } else {
      this.stderrBuffer = remainder;
    }
    for (const part of parts) {
      this.appendLogLine(part, onLine);
    }
  }

  private flushStreamBuffers(onLine?: (line: string) => void): void {
    if (this.stdoutBuffer) {
      const rem = this.stdoutBuffer;
      this.stdoutBuffer = "";
      this.appendLogLine(rem, onLine);
    }
    if (this.stderrBuffer) {
      const rem = this.stderrBuffer;
      this.stderrBuffer = "";
      this.appendLogLine(rem, onLine);
    }
  }

  private appendLogs(line: string): void {
    for (const part of line.split(/\r?\n/)) {
      this.appendLogLine(part);
    }
  }

  private clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.healthProbeTimer) {
      clearInterval(this.healthProbeTimer);
      this.healthProbeTimer = null;
    }
  }

  private resolveEngineLayout(): {
    entryPath: string;
    cwd: string;
    webDistDir?: string;
    skillsDir?: string;
    registryDir?: string;
    isPackaged: boolean;
  } {
    const resourcesPath =
      this.options.resourcesPath ??
      (typeof (process as unknown as { resourcesPath?: unknown }).resourcesPath === "string"
        ? (process as unknown as { resourcesPath: string }).resourcesPath
        : undefined);
    const isPackaged =
      this.options.isPackaged ??
      Boolean(resourcesPath && existsSync(join(resourcesPath, "engine", "packages", "server", "src", "index.ts")));

    if (isPackaged && resourcesPath) {
      const engineRoot = join(resourcesPath, "engine");
      const entryPath = join(engineRoot, "packages", "server", "src", "index.ts");
      const cwd = join(engineRoot, "packages", "server");
      const webDistDir = join(resourcesPath, "web-dist");
      const skillsDir = join(resourcesPath, "skills");
      const registryDir = join(resourcesPath, "registry");
      return {
        entryPath,
        cwd,
        webDistDir: existsSync(webDistDir) ? webDistDir : undefined,
        skillsDir: existsSync(skillsDir) ? skillsDir : undefined,
        registryDir: existsSync(registryDir) ? registryDir : undefined,
        isPackaged: true,
      };
    }

    const repoRoot = this.options.repoRoot ?? findRepoRoot(process.cwd());
    const entryPath = join(repoRoot, "packages", "server", "src", "index.ts");
    const cwd = join(repoRoot, "packages", "server");
    const webDistDir = join(repoRoot, "packages", "web", "dist");
    const skillsDir = join(repoRoot, ".agents", "skills");
    const registryDir = join(repoRoot, "registry");
    return {
      entryPath,
      cwd,
      webDistDir: existsSync(webDistDir) ? webDistDir : undefined,
      skillsDir: existsSync(skillsDir) ? skillsDir : undefined,
      registryDir: existsSync(registryDir) ? registryDir : undefined,
      isPackaged: false,
    };
  }

  private async verifyHealth(origin: string): Promise<boolean> {
    try {
      const res = await fetch(`${origin}/api/health`, {
        signal: AbortSignal.timeout(this.healthProbeTimeoutMs),
      });
      if (!res.ok) return false;
      const body = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      return Boolean(body?.ok);
    } catch {
      return false;
    }
  }

  private startHealthProbeLoop(): void {
    if (this.healthProbeTimer) {
      clearInterval(this.healthProbeTimer);
    }
    this.consecutiveHealthFailures = 0;
    this.healthProbeTimer = setInterval(() => {
      void this.runPeriodicHealthCheck();
    }, this.healthProbeIntervalMs);
  }

  private async runPeriodicHealthCheck(): Promise<void> {
    if (!this.desiredRunning || this.stopping || this.status !== "running" || !this.origin) {
      return;
    }
    const ok = await this.verifyHealth(this.origin);
    if (ok) {
      this.consecutiveHealthFailures = 0;
      return;
    }

    this.consecutiveHealthFailures += 1;
    this.appendLogs(
      `[desktop-watchdog] 本机引擎健康检查失败 (${this.consecutiveHealthFailures}/3)`,
    );
    if (this.consecutiveHealthFailures < 3) {
      return;
    }

    const msg = "本机引擎连续 3 次健康检查无响应，正在强制重启";
    this.appendLogs(`[desktop-watchdog] ${msg}`);
    this.options.onHealthFailed?.(msg);
    this.consecutiveHealthFailures = 0;

    if (this.healthProbeTimer) {
      clearInterval(this.healthProbeTimer);
      this.healthProbeTimer = null;
    }
    await this.killChildProcess();
  }

  private async killChildProcess(): Promise<void> {
    const proc = this.child;
    if (!proc) return;
    if (proc.exitCode !== null || proc.killed) {
      this.child = null;
      return;
    }

    await new Promise<void>((resolveStop) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        resolveStop();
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
    this.child = null;
  }

  async start(preferredPort = 0): Promise<DesktopLocalEngineStatus> {
    this.preferredPort = preferredPort;
    if (this.status === "running" && this.child && this.origin) {
      return this.getStatus();
    }
    if (this.startPromise) {
      return this.startPromise;
    }

    this.desiredRunning = true;
    this.stopping = false;
    this.clearTimers();

    this.startPromise = this.spawnOnce().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async restart(preferredPort = this.preferredPort): Promise<DesktopLocalEngineStatus> {
    await this.stop();
    this.crashTimestamps = [];
    this.restartCount = 0;
    this.error = null;
    return this.start(preferredPort);
  }

  async stop(): Promise<void> {
    this.desiredRunning = false;
    this.stopping = true;
    this.clearTimers();
    await this.killChildProcess();
    if (this.startPromise) {
      await this.startPromise.catch(() => {});
    }
    this.pid = null;
    this.port = null;
    this.origin = null;
    this.status = "stopped";
    this.stopping = false;
    this.stdoutBuffer = "";
    this.stderrBuffer = "";
    this.expectNextLineAuthToken = false;
    this.emitStatus();
  }

  private scheduleWatchdogRestart(reason: string): void {
    if (!this.desiredRunning || this.stopping) return;

    const now = Date.now();
    this.crashTimestamps = this.crashTimestamps.filter((ts) => now - ts <= this.crashWindowMs);
    this.crashTimestamps.push(now);

    if (this.crashTimestamps.length >= this.maxCrashesInWindow) {
      this.status = "crashed";
      this.pid = null;
      this.port = null;
      this.origin = null;
      this.error = `本机引擎在 ${Math.round(this.crashWindowMs / 1000)} 秒内连续崩溃 ${this.crashTimestamps.length} 次，已停止自动重启 (${reason})`;
      this.appendLogs(`[desktop-watchdog] ${this.error}`);
      this.emitStatus();
      return;
    }

    const attempt = this.crashTimestamps.length - 1;
    const delayMs = computeWatchdogBackoffMs(attempt, this.backoffBaseMs);
    this.restartCount += 1;
    this.status = "starting";
    this.pid = null;
    this.port = null;
    this.origin = null;
    this.error = `${reason}，${Math.round(delayMs)}ms 后尝试第 ${this.restartCount} 次重启`;
    this.appendLogs(`[desktop-watchdog] ${this.error}`);
    this.emitStatus();

    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.desiredRunning || this.stopping) return;
      void this.spawnOnce().catch(() => {
        // spawnOnce updates status & schedules next retry if needed
      });
    }, delayMs);
  }

  private async spawnOnce(): Promise<DesktopLocalEngineStatus> {
    mkdirSync(this.cutHomeDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.historyRoot, { recursive: true, mode: 0o700 });

    this.status = "starting";
    this.error = null;
    this.pid = null;
    this.port = null;
    this.origin = null;
    this.stdoutBuffer = "";
    this.stderrBuffer = "";
    this.expectNextLineAuthToken = false;
    this.emitStatus();

    const shellRes = await loadLoginShellEnvironment({
      resourcesPath: this.options.resourcesPath,
      ...this.options.loginShellOptions,
    });
    if (!this.desiredRunning || this.stopping) {
      this.status = "stopped";
      this.pid = null;
      this.port = null;
      this.origin = null;
      this.emitStatus();
      throw new Error("本机引擎启动已取消");
    }
    this.loginShellLoaded = shellRes.loginShellLoaded;
    this.resolvedBinaries = shellRes.resolvedBinaries;

    const layout = this.resolveEngineLayout();
    const bunPath = shellRes.resolvedBinaries.bun;

    let command: string;
    let args: string[];
    let cwd: string;

    if (this.options.commandOverride) {
      command = this.options.commandOverride.command;
      args = this.options.commandOverride.args;
      cwd = this.options.commandOverride.cwd ?? layout.cwd;
    } else {
      if (!bunPath) {
        this.status = "crashed";
        this.error = "未找到可用的 Bun 运行时，请检查本机环境或安装 Bun";
        this.emitStatus();
        throw new Error(this.error);
      }
      if (!existsSync(layout.entryPath)) {
        this.status = "crashed";
        this.error = `未找到本机引擎入口文件: ${layout.entryPath}`;
        this.emitStatus();
        throw new Error(this.error);
      }
      command = bunPath;
      args = [layout.entryPath];
      cwd = layout.cwd;
    }

    const childEnv: Record<string, string> = {
      ...shellRes.env,
      CUT_HOME_DIR: this.cutHomeDir,
      HYPERFRAMES_HISTORY_ROOT: this.historyRoot,
      CUT_HOST: "127.0.0.1",
      CUT_PORT: String(this.preferredPort ?? 0),
      NODE_ENV: layout.isPackaged ? "production" : (shellRes.env.NODE_ENV || "development"),
    };

    if (bunPath) childEnv.CUT_BUN_PATH = bunPath;
    if (layout.webDistDir) childEnv.CUT_WEB_DIST_DIR = layout.webDistDir;
    if (layout.skillsDir) childEnv.CUT_SKILLS_DIR = layout.skillsDir;
    if (layout.registryDir) childEnv.CUT_REGISTRY_DIR = layout.registryDir;
    if (shellRes.resolvedBinaries.ffmpeg) {
      childEnv.CUT_FFMPEG = shellRes.resolvedBinaries.ffmpeg;
      childEnv.HYPERFRAMES_FFMPEG_PATH = shellRes.resolvedBinaries.ffmpeg;
    }
    if (shellRes.resolvedBinaries.ffprobe) {
      childEnv.HYPERFRAMES_FFPROBE_PATH = shellRes.resolvedBinaries.ffprobe;
    }
    if (shellRes.resolvedBinaries.chromium) {
      childEnv.CUT_CHROMIUM_PATH = shellRes.resolvedBinaries.chromium;
    }

    return new Promise<DesktopLocalEngineStatus>((resolveStart, rejectStart) => {
      let settled = false;
      let startupTimedOut = false;

      let proc: ChildProcess;
      try {
        proc = spawn(command, args, {
          cwd,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.status = "crashed";
        this.error = `启动本机引擎失败: ${msg}`;
        this.emitStatus();
        rejectStart(new Error(this.error));
        return;
      }

      this.child = proc;
      this.pid = proc.pid ?? null;
      this.emitStatus();

      const startupTimer = setTimeout(() => {
        if (settled) return;
        startupTimedOut = true;
        settled = true;
        const msg = `本机引擎启动超时 (${this.startupTimeoutMs}ms)`;
        this.appendLogs(`[desktop-watchdog] ${msg}`);
        void this.killChildProcess().then(() => {
          this.scheduleWatchdogRestart(msg);
          rejectStart(new Error(msg));
        });
      }, this.startupTimeoutMs);

      const handleListeningLine = async (originUrl: string) => {
        if (settled || startupTimedOut) return;
        const healthy = await this.verifyHealth(originUrl);
        if (settled || startupTimedOut) return;
        if (!healthy) return;

        settled = true;
        clearTimeout(startupTimer);
        let parsedPort: number | null = null;
        try {
          parsedPort = Number(new URL(originUrl).port) || null;
        } catch {
          parsedPort = null;
        }
        this.origin = originUrl;
        this.port = parsedPort;
        this.status = "running";
        this.error = null;
        this.startHealthProbeLoop();
        this.emitStatus();
        resolveStart(this.getStatus());
      };

      const checkCompleteLine = (line: string) => {
        if (!settled) {
          const m = LISTENING_LINE_RE.exec(line);
          if (m?.[1]) {
            void handleListeningLine(m[1].trim());
          }
        }
      };

      proc.stdout?.on("data", (buf: Buffer) => {
        this.processStreamChunk("stdout", buf.toString("utf8"), checkCompleteLine);
        this.emitLogStatus();
      });
      proc.stderr?.on("data", (buf: Buffer) => {
        this.processStreamChunk("stderr", buf.toString("utf8"), checkCompleteLine);
        this.emitLogStatus();
      });

      proc.on("error", (err) => {
        this.appendLogs(`[desktop-watchdog] 进程错误: ${err.message}`);
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          this.child = null;
          this.scheduleWatchdogRestart(`进程错误: ${err.message}`);
          rejectStart(err);
        }
      });

      proc.on("exit", (code, signal) => {
        this.flushStreamBuffers(checkCompleteLine);
        if (this.child === proc) {
          this.child = null;
        }
        if (this.healthProbeTimer) {
          clearInterval(this.healthProbeTimer);
          this.healthProbeTimer = null;
        }

        const reason = `进程意外退出 (code=${String(code)}, signal=${String(signal)})`;
        this.appendLogs(`[desktop-watchdog] ${reason}`);

        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          if (this.desiredRunning && !this.stopping && !startupTimedOut) {
            this.scheduleWatchdogRestart(reason);
          }
          rejectStart(new Error(reason));
          return;
        }

        if (this.desiredRunning && !this.stopping) {
          this.options.onUnexpectedExit?.(code, signal);
          this.scheduleWatchdogRestart(reason);
        }
      });
    });
  }
}
