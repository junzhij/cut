import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { DesktopPageActivity } from "@cut/shared";

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const FLUSH_MS = 500;
const LAG_CHECK_MS = 1000;
const LAG_REPORT_MS = 2000;

/**
 * Log file that survives an engine restart and a quit, so a freeze can be looked into afterwards.
 * `cut.log` is current; when it is full it becomes `cut.old.log`. Logging never throws.
 */
export class DesktopLog {
  readonly dir: string;
  readonly filePath: string;
  private readonly oldPath: string;
  private buffer = "";
  private size = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    userDataDir: string,
    private readonly maxBytes = DEFAULT_MAX_BYTES,
  ) {
    this.dir = join(userDataDir, "logs");
    this.filePath = join(this.dir, "cut.log");
    this.oldPath = join(this.dir, "cut.old.log");
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      this.size = statSync(this.filePath, { throwIfNoEntry: false })?.size ?? 0;
    } catch {
      // Without a usable folder the writes below fail quietly
    }
  }

  write(source: "app" | "engine", line: string): void {
    this.buffer += `${new Date().toISOString()} [${source}] ${line}\n`;
    if (this.timer) return;
    this.timer = setTimeout(() => void this.flush(), FLUSH_MS);
    this.timer.unref?.();
  }

  private take(): string {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const text = this.buffer;
    this.buffer = "";
    if (text && this.size > 0 && this.size + Buffer.byteLength(text) > this.maxBytes) {
      try {
        renameSync(this.filePath, this.oldPath);
        this.size = 0;
      } catch {
        // Keep appending to the current file
      }
    }
    this.size += Buffer.byteLength(text);
    return text;
  }

  flush(): Promise<void> {
    this.writing = this.writing.then(async () => {
      const text = this.take();
      if (text) await appendFile(this.filePath, text, { mode: 0o600 }).catch(() => undefined);
    });
    return this.writing;
  }

  /** For the moment before the process ends. */
  flushSync(): void {
    const text = this.take();
    if (!text) return;
    try {
      appendFileSync(this.filePath, text, { mode: 0o600 });
    } catch {
      // ignore
    }
  }
}

/** Lets a page answer with its running JavaScript; the server must also send `Document-Policy`. */
export const FREEZE_STACK_FEATURE = "DocumentPolicyIncludeJSCallStacksInCrashReports";
const STACK_WAIT_MS = 3000;
const MAX_STACKS_PER_FREEZE = 3;
const MAX_STACK_LINES = 30;

/** One line per frame, without the query strings and fragments that can hold tokens or names. */
export function cleanStack(stack: string): string[] {
  return stack
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_STACK_LINES)
    .map((line) => line.replace(/[?#][^\s)]*?(?=(?::\d+){0,2}(?:\)|\s|$))/g, ""));
}

/** Which view a window shows, without the project's id. */
export function describePage(url: string): string {
  const hash = /#(.*)$/.exec(url)?.[1] ?? "";
  const panel = /[?&]standalone=([a-z_]+)/i.exec(hash)?.[1];
  if (panel) return `独立窗口 ${panel}`;
  if (hash.startsWith("project/")) return "项目";
  return url.startsWith("file:") ? "启动页" : "首页";
}

function describeActivity(activity: DesktopPageActivity | undefined): string {
  if (!activity) return "对话未知";
  const part = (name: string, turns: number, running: boolean) =>
    `${name} ${turns} 轮${running ? "（正在回复）" : ""}`;
  return [
    part("项目对话", activity.projectTurns, activity.projectRunning),
    part("Producer 对话", activity.appTurns, activity.appRunning),
  ].join("，");
}

/** The running JavaScript of each frame that answers in time; a frame that runs none never answers. */
async function runningStacks(contents: Electron.WebContents): Promise<string[]> {
  const stacks = await Promise.all(
    contents.mainFrame.framesInSubtree.map(async (frame, index) => {
      const timeout = new Promise<undefined>((done) => setTimeout(done, STACK_WAIT_MS));
      const stack = await Promise.race([
        frame.collectJavaScriptCallStack().catch(() => undefined),
        timeout,
      ]);
      if (typeof stack !== "string" || !stack.trim()) return [];
      return [index === 0 ? "主页面:" : `内嵌页面 ${index}:`, ...cleanStack(stack)];
    }),
  );
  return stacks.flat();
}

/** Record a freeze and its cause: the page's running JavaScript, its load, and what it showed. */
export function watchForFreezes(
  app: Electron.App,
  log: DesktopLog,
): { notePageActivity: (contentsId: number, activity: DesktopPageActivity) => void } {
  const activities = new Map<number, DesktopPageActivity>();

  const logCause = async (contents: Electron.WebContents, name: string): Promise<void> => {
    const pid = contents.getOSProcessId();
    const metric = () => app.getAppMetrics().find((m) => m.pid === pid);
    const cpuBefore = metric()?.cpu.cumulativeCPUUsage;
    const started = Date.now();
    const windows = app.getAppMetrics().filter((m) => m.type === "Tab").length;
    const [stacks] = await Promise.all([
      runningStacks(contents),
      new Promise((done) => setTimeout(done, 1000)),
    ]);
    const after = metric();
    const cpuAfter = after?.cpu.cumulativeCPUUsage;
    const cpu =
      cpuBefore === undefined || cpuAfter === undefined
        ? "未知"
        : `${Math.round(((cpuAfter - cpuBefore) * 100_000) / (Date.now() - started))}%`;
    const memory = after ? `${Math.round(after.memory.workingSetSize / 1024)} MB` : "未知";
    const view = contents.isDestroyed() ? "已关闭" : describePage(contents.getURL());
    log.write(
      "app",
      `${name} 现场: 进程 ${pid}，CPU ${cpu}，内存 ${memory}，页面进程 ${windows} 个，${view}，` +
        describeActivity(activities.get(contents.id)),
    );
    log.write(
      "app",
      stacks.length > 0
        ? `${name} 正在运行的 JavaScript:\n    ${stacks.join("\n    ")}`
        : `${name} 没有取到正在运行的 JavaScript`,
    );
  };

  app.on("web-contents-created", (_event, contents) => {
    const name = `${contents.getType()}#${contents.id}`;
    const id = contents.id;
    let stuckSince = 0;
    let stacksTaken = 0;
    const clear = () => {
      stuckSince = 0;
      stacksTaken = 0;
    };
    contents.on("unresponsive", () => {
      // Repeats about every 15 to 20 seconds for as long as the page stays stuck
      const secs = stuckSince ? Math.round((Date.now() - stuckSince) / 1000) : 0;
      if (!stuckSince) stuckSince = Date.now();
      log.write("app", `${name} 页面卡住，没有响应${secs ? `（已 ${secs} 秒）` : ""}`);
      if (stacksTaken >= MAX_STACKS_PER_FREEZE) return;
      stacksTaken += 1;
      void logCause(contents, name).catch((err) => {
        log.write("app", `${name} 记录现场失败: ${err instanceof Error ? err.message : String(err)}`);
      });
    });
    contents.on("responsive", () => {
      const secs = stuckSince ? Math.round((Date.now() - stuckSince) / 1000) : 0;
      clear();
      log.write("app", `${name} 页面恢复响应（约 ${secs} 秒）`);
    });
    contents.on("render-process-gone", (_e, details) => {
      clear();
      log.write("app", `${name} 页面进程退出: ${details.reason} (code=${details.exitCode})`);
    });
    contents.on("destroyed", () => activities.delete(id));
  });
  app.on("child-process-gone", (_event, details) => {
    log.write("app", `子进程退出: ${details.type} ${details.reason} (code=${details.exitCode})`);
  });

  let last = Date.now();
  setInterval(() => {
    const lag = Date.now() - last - LAG_CHECK_MS;
    last = Date.now();
    if (lag > LAG_REPORT_MS) {
      log.write("app", `主进程停顿约 ${Math.round(lag / 1000)} 秒（电脑睡眠后也会出现）`);
    }
  }, LAG_CHECK_MS).unref?.();

  return { notePageActivity: (contentsId, activity) => void activities.set(contentsId, activity) };
}
