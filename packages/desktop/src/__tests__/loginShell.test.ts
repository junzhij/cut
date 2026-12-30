import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadLoginShellEnvironment, mergePathEntries } from "../main/loginShell.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-shell-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("loginShell", () => {
  test("merges macOS homebrew and user binary dirs without duplication", () => {
    const merged = mergePathEntries("/usr/bin:/opt/homebrew/bin", [
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/custom/bin",
    ]);
    expect(merged.split(":")).toEqual([
      "/opt/homebrew/sbin",
      "/custom/bin",
      "/usr/bin",
      "/opt/homebrew/bin",
    ]);
  });

  test("parses login shell null-delimited env and prioritizes bundled bun", async () => {
    const tmp = makeTempDir();
    const resourcesDir = join(tmp, "resources");
    const bundledBinDir = join(resourcesDir, "bin");
    mkdirSync(bundledBinDir, { recursive: true });
    const bundledBun = join(bundledBinDir, "bun");
    writeFileSync(bundledBun, "#!/bin/sh\nexit 0\n");
    chmodSync(bundledBun, 0o755);

    const fakeShellBinDir = join(tmp, "fake-shell-bin");
    mkdirSync(fakeShellBinDir, { recursive: true });
    const fakeClaude = join(fakeShellBinDir, "claude");
    writeFileSync(fakeClaude, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeClaude, 0o755);

    const res = await loadLoginShellEnvironment({
      platform: "darwin",
      forceShellProbe: true,
      shellPath: "/bin/sh",
      homeDir: tmp,
      resourcesPath: resourcesDir,
      baseEnv: { PATH: "/usr/bin:/bin", HOME: tmp },
      shellCommandOverride: [
        "-c",
        `printf "__CUT_ENV_START__\\0"; printf "PATH=${fakeShellBinDir}:/usr/bin\\0ANTHROPIC_API_KEY=sk-ant-test\\0"; printf "__CUT_ENV_END__\\0"`,
      ],
    });

    expect(res.loginShellLoaded).toBe(true);
    expect(res.env.ANTHROPIC_API_KEY).toBe("sk-ant-test");
    expect(res.env.PATH).toContain("/opt/homebrew/bin");
    expect(res.env.PATH).toContain(fakeShellBinDir);
    expect(res.resolvedBinaries.bun).toBe(bundledBun);
    expect(res.resolvedBinaries.claude).toBe(fakeClaude);
  });

  test("prefers CUT_BUN_PATH over resourcesPath and PATH", async () => {
    const tmp = makeTempDir();
    const customBun = join(tmp, "custom-bun");
    writeFileSync(customBun, "#!/bin/sh\nexit 0\n");
    chmodSync(customBun, 0o755);

    const res = await loadLoginShellEnvironment({
      platform: "linux",
      forceShellProbe: false,
      homeDir: tmp,
      baseEnv: { PATH: "/usr/bin", HOME: tmp, CUT_BUN_PATH: customBun },
    });

    expect(res.loginShellLoaded).toBe(false);
    expect(res.resolvedBinaries.bun).toBe(customBun);
  });

  test("handles login shell timeout gracefully while keeping standard PATH dirs", async () => {
    const tmp = makeTempDir();
    const res = await loadLoginShellEnvironment({
      platform: "darwin",
      forceShellProbe: true,
      shellPath: "/bin/sh",
      homeDir: tmp,
      timeoutMs: 120,
      baseEnv: { PATH: "/usr/bin:/bin", HOME: tmp },
      shellCommandOverride: ["-c", "sleep 2"],
    });

    expect(res.loginShellLoaded).toBe(false);
    expect(res.error).toContain("timed out");
    expect(res.env.PATH).toContain("/opt/homebrew/bin");
  });
});
