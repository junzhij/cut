import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanStack, describePage, DesktopLog } from "../main/desktopLog.js";

const dirs: string[] = [];
const makeDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "cut-log-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("DesktopLog", () => {
  test("keeps lines from before a restart", async () => {
    const dir = makeDir();
    const first = new DesktopLog(dir);
    first.write("engine", "one");
    await first.flush();
    const second = new DesktopLog(dir);
    second.write("app", "two");
    second.flushSync();
    const text = readFileSync(second.filePath, "utf8");
    expect(text).toMatch(/\[engine\] one\n.*\[app\] two\n$/);
  });

  test("stays within two files of limited size", async () => {
    const log = new DesktopLog(makeDir(), 500);
    for (let i = 0; i < 40; i++) {
      log.write("engine", `line ${i}`);
      await log.flush();
    }
    expect(readdirSync(log.dir).sort()).toEqual(["cut.log", "cut.old.log"]);
    const current = readFileSync(log.filePath, "utf8");
    expect(current.length).toBeLessThanOrEqual(500);
    expect(current).toContain("line 39\n");
  });

  test("does not throw when the folder cannot be used", async () => {
    const log = new DesktopLog("/dev/null/nowhere");
    log.write("app", "x");
    await log.flush();
    log.write("app", "y");
    log.flushSync();
  });
});

describe("freeze details", () => {
  test("stack lines keep the place in the code and drop query strings", () => {
    expect(
      cleanStack(
        "\n    at RegExp.test (<anonymous>)\n    at f (http://127.0.0.1:1/assets/a.js:1:41)\n" +
          "    at g (http://127.0.0.1:1/p.html?token=secret#project/x:2:18)\n    at http://127.0.0.1:1/q?t=secret:3:4",
      ),
    ).toEqual([
      "at RegExp.test (<anonymous>)",
      "at f (http://127.0.0.1:1/assets/a.js:1:41)",
      "at g (http://127.0.0.1:1/p.html:2:18)",
      "at http://127.0.0.1:1/q:3:4",
    ]);
  });

  test("names the view without the project's id", () => {
    expect(describePage("http://127.0.0.1:1/#project/my-film")).toBe("项目");
    expect(describePage("http://127.0.0.1:1/#project/my-film?standalone=chat")).toBe("独立窗口 chat");
    expect(describePage("http://127.0.0.1:1/")).toBe("首页");
    expect(describePage("file:///app/shell.html")).toBe("启动页");
  });
});
