import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DesktopLog } from "../main/desktopLog.js";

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
