import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CUT_VERSION, type AgentProviderId, type AgentStatusInfo } from "@cut/shared";
import {
  resolveAntigravityModels,
  resolveClaudeModels,
  resolveCodexModels,
  resolveOpenCodeModels,
} from "./modelCatalog.js";
import type { ProbeAgentOptions } from "./types.js";

function isExecutableFile(candidate: string | undefined): candidate is string {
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

export function resolveBinaryPath(name: string): string | undefined {
  if (name === "bun" && isExecutableFile(process.env.CUT_BUN_PATH)) {
    return process.env.CUT_BUN_PATH;
  }

  const fromPath = Bun.which(name);
  if (fromPath && isExecutableFile(fromPath)) return fromPath;

  const home = homedir();
  const candidates = [
    join("/opt", "homebrew", "bin", name),
    join("/opt", "homebrew", "sbin", name),
    join(home, ".bun", "bin", name),
    join(home, ".local", "bin", name),
    join("/usr", "local", "bin", name),
    join("/usr", "bin", name),
    join(home, ".npm-global", "bin", name),
  ];

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function execQuick(
  cmd: string[],
  timeoutMs = 2500,
): Promise<{ exitCode: number; stdout: string; stderr: string } | null> {
  try {
    const proc = Bun.spawn(cmd, {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
    }, timeoutMs);

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    clearTimeout(timer);

    if (timedOut) return null;
    return {
      exitCode,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    };
  } catch {
    return null;
  }
}

function fileNonEmpty(path: string): boolean {
  try {
    if (!existsSync(path)) return false;
    const raw = readFileSync(path, "utf8").trim();
    return raw.length > 2;
  } catch {
    return false;
  }
}

export async function probeAntigravityStatus(
  options: ProbeAgentOptions = {},
): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("agy");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `agy login` or set GEMINI_API_KEY"
    : "Antigravity CLI ('agy') not found on host";

  const shouldQueryModels =
    Boolean(binaryPath) && (process.env.NODE_ENV !== "test" || Boolean(options.forceRefresh));

  const modelsPromise = resolveAntigravityModels({
    forceRefresh: options.forceRefresh,
    envOverrides: options.envOverrides,
    binaryPath: shouldQueryModels ? binaryPath : undefined,
    execCmd: shouldQueryModels ? execQuick : undefined,
  });

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    const geminiKey = options.envOverrides?.GEMINI_API_KEY || process.env.GEMINI_API_KEY;
    const googleKey = options.envOverrides?.GOOGLE_API_KEY || process.env.GOOGLE_API_KEY;
    const appCreds =
      options.envOverrides?.GOOGLE_APPLICATION_CREDENTIALS ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const home = homedir();
    const cliTokenPath = join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified");
    const appTokenPath = join(home, ".gemini", "antigravity", "antigravity-oauth-token-unified");

    if (geminiKey || googleKey) {
      authenticated = true;
      authDetail = geminiKey
        ? "Authenticated via GEMINI_API_KEY"
        : "Authenticated via GOOGLE_API_KEY";
    } else if (fileNonEmpty(cliTokenPath)) {
      authenticated = true;
      authDetail = "Authenticated via ~/.gemini/antigravity-cli/antigravity-oauth-token-unified";
    } else if (fileNonEmpty(appTokenPath)) {
      authenticated = true;
      authDetail = "Authenticated via ~/.gemini/antigravity/antigravity-oauth-token-unified";
    } else if (appCreds && fileNonEmpty(appCreds)) {
      authenticated = true;
      authDetail = "Authenticated via GOOGLE_APPLICATION_CREDENTIALS";
    } else {
      // On macOS the sign-in is in the Keychain and leaves no file, so ask agy itself
      const statusRes = await execQuick([binaryPath, "login", "--status"], 6000);
      if (statusRes?.exitCode === 0) {
        authenticated = true;
        authDetail = "Authenticated via agy login";
      }
    }
  }

  const catalog = await modelsPromise;

  return {
    id: "antigravity",
    name: "Antigravity (ACP)",
    tagline: "Google Antigravity coding agent over ACP stdio with native MCP support",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: catalog.models,
    modelSource: catalog.source,
    modelsUpdatedAt: catalog.updatedAt,
    installCommand: "Install Google Antigravity CLI (agy)",
    loginCommand: "agy login",
  };
}

export async function probeClaudeStatus(
  options: ProbeAgentOptions = {},
): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("claude");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `claude login` or set ANTHROPIC_API_KEY"
    : "Claude Code CLI not found on host";

  const modelsPromise = resolveClaudeModels({
    forceRefresh: options.forceRefresh,
    envOverrides: options.envOverrides,
    binaryPath,
  });

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (process.env.ANTHROPIC_API_KEY || options.envOverrides?.ANTHROPIC_API_KEY) {
      authenticated = true;
      authDetail = "Authenticated via ANTHROPIC_API_KEY";
    } else {
      const home = homedir();
      const credPath = join(home, ".claude", ".credentials.json");
      const claudeJson = join(home, ".claude.json");
      if (fileNonEmpty(credPath)) {
        authenticated = true;
        authDetail = "Authenticated via ~/.claude/.credentials.json";
      } else {
        const statusRes = await execQuick([binaryPath, "auth", "status", "--json"]);
        if (statusRes && statusRes.exitCode === 0) {
          try {
            const parsed = JSON.parse(statusRes.stdout) as { loggedIn?: boolean; authMethod?: string };
            if (parsed.loggedIn) {
              authenticated = true;
              authDetail = `Authenticated (${parsed.authMethod ?? "oauth"})`;
            }
          } catch {
            // fallback to file check
          }
        }
        if (!authenticated && fileNonEmpty(claudeJson)) {
          try {
            const parsed = JSON.parse(readFileSync(claudeJson, "utf8")) as {
              oauthAccount?: unknown;
              primaryApiKey?: string;
            };
            if (parsed.oauthAccount || parsed.primaryApiKey) {
              authenticated = true;
              authDetail = "Authenticated via ~/.claude.json";
            }
          } catch {
            // ignore
          }
        }
      }
    }
  }

  const catalog = await modelsPromise;

  return {
    id: "claude",
    name: "Claude Code",
    tagline: "Anthropic agentic coding with native MCP support",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: catalog.models,
    modelSource: catalog.source,
    modelsUpdatedAt: catalog.updatedAt,
    installCommand: "npm install -g @anthropic-ai/claude-code",
    loginCommand: "claude login",
  };
}

export async function probeCodexStatus(
  options: ProbeAgentOptions = {},
): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("codex");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `codex login` or set OPENAI_API_KEY"
    : "Codex CLI not found on host";

  const modelsPromise = resolveCodexModels({
    forceRefresh: options.forceRefresh,
    envOverrides: options.envOverrides,
    binaryPath,
  });

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (process.env.OPENAI_API_KEY || options.envOverrides?.OPENAI_API_KEY) {
      authenticated = true;
      authDetail = "Authenticated via OPENAI_API_KEY";
    } else {
      const home = homedir();
      const authPath = join(home, ".codex", "auth.json");
      if (fileNonEmpty(authPath)) {
        authenticated = true;
        authDetail = "Authenticated via ~/.codex/auth.json";
      } else {
        const loginRes = await execQuick([binaryPath, "login", "status"]);
        if (loginRes && loginRes.exitCode === 0) {
          authenticated = true;
          authDetail = loginRes.stdout || "Authenticated";
        }
      }
    }
  }

  const catalog = await modelsPromise;

  return {
    id: "codex",
    name: "Codex CLI",
    tagline: "OpenAI coding agent with sandboxed execution & MCP",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: catalog.models,
    modelSource: catalog.source,
    modelsUpdatedAt: catalog.updatedAt,
    installCommand: "npm install -g @openai/codex",
    loginCommand: "codex login",
  };
}

export async function probeOpenCodeStatus(
  options: ProbeAgentOptions = {},
): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("opencode");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `opencode auth login` or set provider API key"
    : "OpenCode CLI not found on host";

  const modelsPromise = resolveOpenCodeModels({
    forceRefresh: options.forceRefresh,
    envOverrides: options.envOverrides,
    binaryPath,
    execCmd: execQuick,
  });

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (
      process.env.ANTHROPIC_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.GEMINI_API_KEY ||
      options.envOverrides?.ANTHROPIC_API_KEY ||
      options.envOverrides?.OPENAI_API_KEY ||
      options.envOverrides?.GEMINI_API_KEY
    ) {
      authenticated = true;
      authDetail = "Authenticated via provider API key environment variable";
    } else {
      const home = homedir();
      const authPath = join(home, ".local", "share", "opencode", "auth.json");
      if (fileNonEmpty(authPath)) {
        authenticated = true;
        authDetail = "Authenticated via ~/.local/share/opencode/auth.json";
      } else {
        const listRes = await execQuick([binaryPath, "auth", "list"]);
        if (listRes && listRes.exitCode === 0 && /@|token|oauth|api/i.test(listRes.stdout)) {
          authenticated = true;
          authDetail = "Authenticated via opencode auth";
        }
      }
    }
  }

  const catalog = await modelsPromise;

  return {
    id: "opencode",
    name: "OpenCode",
    tagline: "Multi-provider terminal coding agent with OPENCODE_CONFIG MCP",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: catalog.models,
    modelSource: catalog.source,
    modelsUpdatedAt: catalog.updatedAt,
    installCommand: "npm install -g opencode-ai",
    loginCommand: "opencode auth login",
  };
}

export function getSandboxStatus(): AgentStatusInfo {
  return {
    id: "sandbox",
    name: "Cut Sandbox (Built-in)",
    tagline: "Deterministic built-in agent with real MCP & HTML/GSAP editing",
    installed: true,
    version: CUT_VERSION,
    authenticated: true,
    authDetail: "Built-in ready (zero external keys required)",
    models: [
      { id: "default", label: "Cut Sandbox Deterministic", recommended: true },
      { id: "sandbox-motion-pro", label: "Cut Sandbox Motion Pro" },
    ],
    installCommand: "Built-in",
    loginCommand: "No login required",
    isBuiltInDemo: true,
  };
}

export async function probeAgentStatus(
  agentId: AgentProviderId,
  options: ProbeAgentOptions = {},
): Promise<AgentStatusInfo> {
  switch (agentId) {
    case "antigravity":
      return probeAntigravityStatus(options);
    case "claude":
      return probeClaudeStatus(options);
    case "codex":
      return probeCodexStatus(options);
    case "opencode":
      return probeOpenCodeStatus(options);
    case "sandbox":
      return getSandboxStatus();
  }
}

export function isSandboxEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const override = env.CUT_ENABLE_SANDBOX?.trim().toLowerCase();
  if (override === "1" || override === "true") return true;
  if (override === "0" || override === "false") return false;
  return (
    env.NODE_ENV === "development" ||
    env.NODE_ENV === "test" ||
    env.CUT_ENV === "development"
  );
}

export function resolveDefaultAgentId(
  agents: readonly AgentStatusInfo[],
  options: { sandboxEnabled?: boolean; preferSandboxInTest?: boolean } = {},
): AgentProviderId {
  const sandboxEnabled = options.sandboxEnabled ?? isSandboxEnabled();
  const preferSandboxInTest =
    options.preferSandboxInTest ?? (process.env.NODE_ENV === "test" && sandboxEnabled);

  if (preferSandboxInTest && agents.some((a) => a.id === "sandbox")) {
    return "sandbox";
  }

  const realAgents = agents.filter((a) => a.id !== "sandbox");
  const authed = realAgents.find((a) => a.authenticated);
  if (authed) return authed.id;

  const installed = realAgents.find((a) => a.installed);
  if (installed) return installed.id;

  if (sandboxEnabled && agents.some((a) => a.id === "sandbox")) {
    return "sandbox";
  }

  return "claude";
}

export async function probeAllAgents(
  options: ProbeAgentOptions & { includeSandbox?: boolean } = {},
): Promise<AgentStatusInfo[]> {
  const includeSandbox = options.includeSandbox ?? isSandboxEnabled();
  const probeOpts: ProbeAgentOptions = {
    forceRefresh: options.forceRefresh,
    envOverrides: options.envOverrides,
  };
  const [antigravity, claude, codex, opencode] = await Promise.all([
    probeAntigravityStatus(probeOpts),
    probeClaudeStatus(probeOpts),
    probeCodexStatus(probeOpts),
    probeOpenCodeStatus(probeOpts),
  ]);
  if (includeSandbox) {
    return [getSandboxStatus(), antigravity, claude, codex, opencode];
  }
  return [antigravity, claude, codex, opencode];
}
