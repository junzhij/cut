import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export const LOGIN_SHELL_TIMEOUT_MS = 3000;

const ENV_START_MARKER = "__CUT_ENV_START__\0";
const ENV_END_MARKER = "__CUT_ENV_END__\0";

const EXTRACTED_ENV_KEYS = new Set([
  "PATH",
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "HEYGEN_API_KEY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "HOME",
  "LANG",
  "LC_ALL",
]);

export interface LoginShellLoadOptions {
  platform?: NodeJS.Platform;
  shellPath?: string;
  homeDir?: string;
  baseEnv?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  timeoutMs?: number;
  /** When true, always runs the login shell probe even on Linux (used in unit tests). */
  forceShellProbe?: boolean;
  /** Override shell command args (used for testing timeouts or custom output). */
  shellCommandOverride?: string[];
}

export interface LoginShellResult {
  env: Record<string, string>;
  loginShellLoaded: boolean;
  resolvedBinaries: Record<string, string | null>;
  error?: string;
}

function isExecutableFile(candidate: string | undefined | null): candidate is string {
  if (!candidate) return false;
  try {
    if (!existsSync(candidate)) return false;
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function mergePathEntries(currentPath: string | undefined, extraDirs: string[]): string {
  const existing = (currentPath ?? "")
    .split(delimiter)
    .map((p) => p.trim())
    .filter(Boolean);
  const seen = new Set(existing);
  const prepended: string[] = [];
  for (const dir of extraDirs) {
    if (dir && !seen.has(dir)) {
      seen.add(dir);
      prepended.push(dir);
    }
  }
  return [...prepended, ...existing].join(delimiter);
}

export function getStandardBinDirs(homeDir: string): string[] {
  return [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    join(homeDir, ".bun", "bin"),
    join(homeDir, ".local", "bin"),
    "/usr/local/bin",
    join(homeDir, ".npm-global", "bin"),
  ];
}

export function resolveExecutableFromEnv(
  name: string,
  env: Record<string, string | undefined>,
  options: {
    homeDir?: string;
    resourcesPath?: string;
    extraCandidates?: string[];
  } = {},
): string | null {
  const home = options.homeDir ?? env.HOME ?? homedir();

  if (name === "bun") {
    if (isExecutableFile(env.CUT_BUN_PATH)) {
      return env.CUT_BUN_PATH;
    }
    if (options.resourcesPath) {
      const bundledBun = join(options.resourcesPath, "bin", process.platform === "win32" ? "bun.exe" : "bun");
      if (isExecutableFile(bundledBun)) {
        return bundledBun;
      }
    }
  }

  const pathDirs = (env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  const fallbackDirs = [
    ...getStandardBinDirs(home),
    "/usr/bin",
    "/bin",
  ];
  for (const dir of fallbackDirs) {
    const candidate = join(dir, name);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  if (options.extraCandidates) {
    for (const candidate of options.extraCandidates) {
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

export function resolveChromiumBinary(
  env: Record<string, string | undefined>,
  homeDir: string,
): string | null {
  if (isExecutableFile(env.CUT_CHROMIUM_PATH)) {
    return env.CUT_CHROMIUM_PATH;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return (
    resolveExecutableFromEnv("chromium", env, { homeDir }) ??
    resolveExecutableFromEnv("chromium-browser", env, { homeDir }) ??
    resolveExecutableFromEnv("google-chrome", env, { homeDir })
  );
}

export function parseLoginShellNullOutput(rawBuffer: Buffer): Record<string, string> | null {
  const raw = rawBuffer.toString("utf8");
  const startIdx = raw.indexOf(ENV_START_MARKER);
  if (startIdx < 0) return null;
  const afterStart = raw.slice(startIdx + ENV_START_MARKER.length);
  const endIdx = afterStart.indexOf(ENV_END_MARKER);
  const block = endIdx >= 0 ? afterStart.slice(0, endIdx) : afterStart;

  const extracted: Record<string, string> = {};
  for (const entry of block.split("\0")) {
    if (!entry) continue;
    const eqIdx = entry.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = entry.slice(0, eqIdx);
    const val = entry.slice(eqIdx + 1);
    if (EXTRACTED_ENV_KEYS.has(key)) {
      extracted[key] = val;
    }
  }
  return extracted;
}

async function runLoginShellProbe(
  shellPath: string,
  baseEnv: Record<string, string>,
  timeoutMs: number,
  shellCommandOverride?: string[],
): Promise<{ ok: true; env: Record<string, string> } | { ok: false; error: string }> {
  return new Promise((resolve) => {
    const args = shellCommandOverride ?? [
      "-lic",
      'printf "__CUT_ENV_START__\\0"; env -0; printf "__CUT_ENV_END__\\0"',
    ];

    let settled = false;
    const finish = (res: { ok: true; env: Record<string, string> } | { ok: false; error: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };

    let child;
    try {
      child = spawn(shellPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: baseEnv,
      });
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    child.stdout?.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      finish({ ok: false, error: `Login shell probe timed out after ${timeoutMs}ms` });
    }, timeoutMs);

    child.on("error", (err) => {
      finish({ ok: false, error: err.message });
    });

    child.on("close", (code) => {
      if (settled) return;
      const outBuf = Buffer.concat(stdoutChunks);
      const parsed = parseLoginShellNullOutput(outBuf);
      if (parsed) {
        finish({ ok: true, env: parsed });
        return;
      }
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      finish({
        ok: false,
        error: stderrText || `Login shell exited with code ${String(code)} without env markers`,
      });
    });
  });
}

export async function loadLoginShellEnvironment(
  options: LoginShellLoadOptions = {},
): Promise<LoginShellResult> {
  const platform = options.platform ?? process.platform;
  const baseSource = options.baseEnv ?? process.env;
  const baseEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseSource)) {
    if (typeof v === "string") baseEnv[k] = v;
  }

  const homeDir = options.homeDir ?? baseEnv.HOME ?? homedir();
  const timeoutMs = options.timeoutMs ?? LOGIN_SHELL_TIMEOUT_MS;
  const shellPath =
    options.shellPath ??
    baseEnv.SHELL ??
    (platform === "darwin" ? "/bin/zsh" : "/bin/sh");

  let loginShellLoaded = false;
  let error: string | undefined;

  const shouldProbe =
    options.forceShellProbe === true ||
    (platform === "darwin" && options.forceShellProbe !== false);

  if (shouldProbe) {
    const probe = await runLoginShellProbe(
      shellPath,
      baseEnv,
      timeoutMs,
      options.shellCommandOverride,
    );
    if (probe.ok) {
      loginShellLoaded = true;
      for (const [k, v] of Object.entries(probe.env)) {
        if (k === "PATH") {
          baseEnv.PATH = mergePathEntries(v, baseEnv.PATH ? baseEnv.PATH.split(delimiter) : []);
        } else if (!(k in baseEnv) || !baseEnv[k]) {
          baseEnv[k] = v;
        }
      }
    } else {
      error = probe.error;
    }
  }

  baseEnv.PATH = mergePathEntries(baseEnv.PATH, getStandardBinDirs(homeDir));

  const resourcesPath =
    options.resourcesPath ??
    (typeof (process as unknown as { resourcesPath?: unknown }).resourcesPath === "string"
      ? (process as unknown as { resourcesPath: string }).resourcesPath
      : undefined);

  const resolvedBinaries: Record<string, string | null> = {
    bun: resolveExecutableFromEnv("bun", baseEnv, { homeDir, resourcesPath }),
    claude: resolveExecutableFromEnv("claude", baseEnv, { homeDir }),
    codex: resolveExecutableFromEnv("codex", baseEnv, { homeDir }),
    ffmpeg:
      (isExecutableFile(baseEnv.CUT_FFMPEG) ? baseEnv.CUT_FFMPEG : null) ??
      (isExecutableFile(baseEnv.HYPERFRAMES_FFMPEG_PATH) ? baseEnv.HYPERFRAMES_FFMPEG_PATH : null) ??
      resolveExecutableFromEnv("ffmpeg", baseEnv, { homeDir }),
    ffprobe:
      (isExecutableFile(baseEnv.HYPERFRAMES_FFPROBE_PATH) ? baseEnv.HYPERFRAMES_FFPROBE_PATH : null) ??
      resolveExecutableFromEnv("ffprobe", baseEnv, { homeDir }),
    chromium: resolveChromiumBinary(baseEnv, homeDir),
    git: resolveExecutableFromEnv("git", baseEnv, { homeDir }),
  };

  return {
    env: baseEnv,
    loginShellLoaded,
    resolvedBinaries,
    ...(error ? { error } : {}),
  };
}
