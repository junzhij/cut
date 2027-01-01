import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";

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

/** Record what the app itself can see of a freeze: a stuck page, a lost page, a stuck main process. */
export function watchForFreezes(app: Electron.App, log: DesktopLog): void {
  app.on("web-contents-created", (_event, contents) => {
    const name = `${contents.getType()}#${contents.id}`;
    let stuckSince = 0;
    contents.on("unresponsive", () => {
      stuckSince = Date.now();
      log.write("app", `${name} 页面卡住，没有响应`);
    });
    contents.on("responsive", () => {
      const secs = stuckSince ? Math.round((Date.now() - stuckSince) / 1000) : 0;
      stuckSince = 0;
      log.write("app", `${name} 页面恢复响应（约 ${secs} 秒）`);
    });
    contents.on("render-process-gone", (_e, details) => {
      log.write("app", `${name} 页面进程退出: ${details.reason} (code=${details.exitCode})`);
    });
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
}
