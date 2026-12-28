import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentProviderId, AgentStatusInfo } from "@cut/shared";

export function resolveBinaryPath(name: string): string | undefined {
  const fromPath = Bun.which(name);
  if (fromPath) return fromPath;

  const home = homedir();
  const candidates = [
    join(home, ".local", "bin", name),
    join("/usr", "local", "bin", name),
    join("/usr", "bin", name),
    join(home, ".npm-global", "bin", name),
    join(home, ".bun", "bin", name),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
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

export async function probeClaudeStatus(): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("claude");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `claude login` or set ANTHROPIC_API_KEY"
    : "Claude Code CLI not found on host";

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (process.env.ANTHROPIC_API_KEY) {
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

  return {
    id: "claude",
    name: "Claude Code",
    tagline: "Anthropic agentic coding & HyperFrames CLI with native MCP support",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: [
      { id: "default", label: "Default (Claude Sonnet)", recommended: true },
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-1", label: "Claude Opus 4.1" },
      { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
    ],
    installCommand: "npm install -g @anthropic-ai/claude-code",
    loginCommand: "claude login",
  };
}

export async function probeCodexStatus(): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("codex");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `codex login` or set OPENAI_API_KEY"
    : "Codex CLI not found on host";

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (process.env.OPENAI_API_KEY) {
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

  return {
    id: "codex",
    name: "Codex CLI",
    tagline: "OpenAI coding agent with sandboxed execution & MCP",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: [
      { id: "default", label: "Default (GPT-5 Codex)", recommended: true },
      { id: "gpt-5.4", label: "GPT-5.4" },
      { id: "gpt-5-codex", label: "GPT-5 Codex" },
      { id: "o4-mini", label: "o4-mini" },
    ],
    installCommand: "npm install -g @openai/codex",
    loginCommand: "codex login",
  };
}

export async function probeOpenCodeStatus(): Promise<AgentStatusInfo> {
  const binaryPath = resolveBinaryPath("opencode");
  const installed = Boolean(binaryPath);
  let version: string | undefined;
  let authenticated = false;
  let authDetail = installed
    ? "Not authenticated — run `opencode auth login` or set provider API key"
    : "OpenCode CLI not found on host";

  if (binaryPath) {
    const verRes = await execQuick([binaryPath, "--version"]);
    if (verRes && verRes.exitCode === 0 && verRes.stdout) {
      version = verRes.stdout.split("\n")[0]?.trim();
    }

    if (
      process.env.ANTHROPIC_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.GEMINI_API_KEY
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

  return {
    id: "opencode",
    name: "OpenCode",
    tagline: "Multi-provider terminal coding agent with OPENCODE_CONFIG MCP",
    installed,
    binaryPath,
    version,
    authenticated,
    authDetail,
    models: [
      { id: "default", label: "Default (Configured Provider)", recommended: true },
      { id: "anthropic/claude-sonnet-4-5", label: "Anthropic Claude Sonnet 4.5" },
      { id: "openai/gpt-5", label: "OpenAI GPT-5" },
      { id: "google/gemini-2.5-pro", label: "Google Gemini 2.5 Pro" },
    ],
    installCommand: "npm install -g opencode-ai",
    loginCommand: "opencode auth login",
  };
}

export function getSandboxStatus(): AgentStatusInfo {
  return {
    id: "sandbox",
    name: "Cut Sandbox (Built-in)",
    tagline: "Deterministic built-in HyperFrames agent with real MCP & HTML/GSAP editing",
    installed: true,
    version: "0.1.0",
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

export async function probeAgentStatus(agentId: AgentProviderId): Promise<AgentStatusInfo> {
  switch (agentId) {
    case "claude":
      return probeClaudeStatus();
    case "codex":
      return probeCodexStatus();
    case "opencode":
      return probeOpenCodeStatus();
    case "sandbox":
      return getSandboxStatus();
  }
}

export async function probeAllAgents(): Promise<AgentStatusInfo[]> {
  const [sandbox, claude, codex, opencode] = await Promise.all([
    Promise.resolve(getSandboxStatus()),
    probeClaudeStatus(),
    probeCodexStatus(),
    probeOpenCodeStatus(),
  ]);
  return [sandbox, claude, codex, opencode];
}
