import { getSessionScope, type AgentStatusInfo, type TurnUsage } from "@cut/shared";
import { sanitizeSpawnEnv } from "../appSecurity.js";
import { probeOpenCodeStatus, resolveBinaryPath } from "../probe.js";
import type {
  AgentExecutionContext,
  AgentTurnResult,
  CodingAgentAdapter,
  ProbeAgentOptions,
} from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getOpenCodeConfigPath(mcpConfigPath: string): string {
  if (mcpConfigPath.endsWith(".opencode.json")) {
    return mcpConfigPath;
  }
  if (mcpConfigPath.endsWith(".json")) {
    return mcpConfigPath.slice(0, -5) + ".opencode.json";
  }
  return `${mcpConfigPath}.opencode.json`;
}

export function isValidOpenCodeSessionId(id: string | null | undefined): id is string {
  if (typeof id !== "string") return false;
  const trimmed = id.trim();
  return trimmed.length > 0 && !trimmed.startsWith("sandbox-");
}

export function buildOpenCodeArgs(ctx: AgentExecutionContext): string[] {
  const args = ["run", "--format", "json"];
  if (isValidOpenCodeSessionId(ctx.session.cliSessionId)) {
    args.push("--session", ctx.session.cliSessionId.trim());
  }
  if (ctx.session.model && ctx.session.model !== "default") {
    args.push("--model", ctx.session.model);
  }
  args.push(ctx.prompt);
  return args;
}

function terminateProcessGracefully(proc: ReturnType<typeof Bun.spawn>): void {
  try {
    proc.kill("SIGINT");
  } catch {
    return;
  }
  const t1 = setTimeout(() => {
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }, 1500);
  const t2 = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 3500);
  void proc.exited.finally(() => {
    clearTimeout(t1);
    clearTimeout(t2);
  });
}

export class OpenCodeAdapter implements CodingAgentAdapter {
  readonly id = "opencode" as const;

  async probeStatus(options?: ProbeAgentOptions): Promise<AgentStatusInfo> {
    return probeOpenCodeStatus(options);
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    const binary = resolveBinaryPath("opencode");
    if (!binary) {
      throw new Error(
        "OpenCode CLI ('opencode') is not installed on this host. Install via: npm install -g opencode-ai",
      );
    }

    if (ctx.abortSignal.aborted) {
      throw new DOMException("Turn aborted", "AbortError");
    }

    if (ctx.session.permissionMode === "ask") {
      const isApp = getSessionScope(ctx.session) === "app";
      const decision = await ctx.requestPermission({
        toolName: "opencode_run",
        description: isApp
          ? "Allow OpenCode to execute this turn via cut_app in the isolated producer sandbox"
          : "Allow OpenCode to execute this turn and edit files in the project workspace",
        riskLevel: "medium",
      });
      if (decision === "deny") {
        ctx.emit("text_delta", {
          text: "OpenCode turn cancelled because permission was denied.",
        });
        return { cliSessionId: ctx.session.cliSessionId, usage: null };
      }
    }

    const opencodeConfigPath = getOpenCodeConfigPath(ctx.mcpConfigPath);
    const args = buildOpenCodeArgs(ctx);

    const proc = Bun.spawn([binary, ...args], {
      cwd: ctx.projectDir,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        ...(ctx.envOverrides ?? {}),
        ...sanitizeSpawnEnv(ctx.mcpEnv),
        OPENCODE_CONFIG: opencodeConfigPath,
      },
    });

    const onAbort = () => terminateProcessGracefully(proc);
    ctx.abortSignal.addEventListener("abort", onAbort, { once: true });

    let cliSessionId: string | null | undefined = isValidOpenCodeSessionId(ctx.session.cliSessionId)
      ? ctx.session.cliSessionId.trim()
      : null;
    let usage: TurnUsage | null = null;
    let streamError: string | null = null;
    const stderrChunks: string[] = [];

    const stderrPromise = (async () => {
      if (!proc.stderr || typeof proc.stderr === "number") return;
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        stderrChunks.push(decoder.decode(value, { stream: true }));
      }
    })();

    const handleEvent = (ev: Record<string, unknown>) => {
      const rawSid =
        typeof ev.sessionID === "string" && ev.sessionID
          ? ev.sessionID
          : typeof ev.sessionId === "string" && ev.sessionId
            ? ev.sessionId
            : null;
      if (rawSid) {
        const nextId = rawSid.trim();
        if (nextId && nextId !== cliSessionId) {
          cliSessionId = nextId;
          ctx.onCliSessionId?.(nextId);
        }
      }

      const type = typeof ev.type === "string" ? ev.type : "";
      const part = isRecord(ev.part) ? ev.part : ev;

      if (type === "text" && typeof part.text === "string") {
        ctx.emit("text_delta", { text: part.text });
        return;
      }

      if ((type === "reasoning" || type === "thinking") && typeof part.text === "string") {
        ctx.emit("thinking_delta", { text: part.text });
        return;
      }

      if (type === "tool_use") {
        const callId = typeof part.callID === "string" ? part.callID : crypto.randomUUID();
        const toolName = typeof part.tool === "string" ? part.tool : "tool";
        const state = isRecord(part.state) ? part.state : {};
        ctx.emit("tool_call_start", {
          callId,
          toolName,
          args: isRecord(state.input) ? state.input : {},
        });
        if (state.status === "completed" || state.status === "error") {
          ctx.emit("tool_call_result", {
            callId,
            ok: state.status === "completed",
            result: state.output ?? state.error,
          });
        }
        return;
      }

      if (type === "step_finish") {
        const tokens = isRecord(part.tokens) ? part.tokens : null;
        if (tokens) {
          const input = typeof tokens.input === "number" ? tokens.input : 0;
          const output = typeof tokens.output === "number" ? tokens.output : 0;
          const cost = typeof part.cost === "number" ? part.cost : undefined;
          usage = {
            inputTokens: (usage?.inputTokens ?? 0) + input,
            outputTokens: (usage?.outputTokens ?? 0) + output,
            costUsd:
              cost !== undefined ? (usage?.costUsd ?? 0) + cost : usage?.costUsd,
          };
        }
        return;
      }

      if (type === "error") {
        streamError =
          typeof ev.error === "string"
            ? ev.error
            : isRecord(ev.error) && typeof ev.error.message === "string"
              ? ev.error.message
              : "OpenCode error";
      }
    };

    try {
      if (proc.stdout && typeof proc.stdout !== "number") {
        const reader = proc.stdout.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line) {
              try {
                const parsed = JSON.parse(line);
                if (isRecord(parsed)) handleEvent(parsed);
              } catch {
                // ignore
              }
            }
            nl = buffer.indexOf("\n");
          }
        }
        if (buffer.trim()) {
          try {
            const parsed = JSON.parse(buffer.trim());
            if (isRecord(parsed)) handleEvent(parsed);
          } catch {
            // ignore
          }
        }
      }

      const [exitCode] = await Promise.all([proc.exited, stderrPromise]);
      if (ctx.abortSignal.aborted) {
        throw new DOMException("Turn aborted", "AbortError");
      }
      if (streamError) {
        throw new Error(streamError);
      }
      if (exitCode !== 0) {
        throw new Error(stderrChunks.join("").trim() || `OpenCode exited with code ${exitCode}`);
      }

      return { cliSessionId, usage };
    } finally {
      ctx.abortSignal.removeEventListener("abort", onAbort);
    }
  }
}
