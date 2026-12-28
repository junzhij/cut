import type { AgentStatusInfo, TurnUsage } from "@cut/shared";
import { probeClaudeStatus, resolveBinaryPath } from "../probe.js";
import type { AgentExecutionContext, AgentTurnResult, CodingAgentAdapter } from "../types.js";

const AUTO_ALLOWED_TOOLS = [
  "Read",
  "Edit",
  "Write",
  "MultiEdit",
  "Glob",
  "Grep",
  "LS",
  "mcp__cut_studio__*",
  "Bash(npx hyperframes:*)",
  "Bash(node:*)",
  "Bash(bun:*)",
  "Bash(ls:*)",
].join(",");

export function buildClaudeArgs(ctx: AgentExecutionContext): string[] {
  const args = [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--mcp-config",
    ctx.mcpConfigPath,
  ];

  if (ctx.session.cliSessionId) {
    args.push("--resume", ctx.session.cliSessionId);
  }
  if (ctx.session.model && ctx.session.model !== "default") {
    args.push("--model", ctx.session.model);
  }

  if (ctx.session.permissionMode === "full_access") {
    args.push("--dangerously-skip-permissions");
  } else if (ctx.session.permissionMode === "auto") {
    args.push("--allowedTools", AUTO_ALLOWED_TOOLS);
  } else if (ctx.session.permissionMode === "ask") {
    args.push("--permission-prompt-tool", "stdio");
  }

  return args;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function classifyToolRisk(toolName: string, input: Record<string, unknown>): "medium" | "high" {
  const cmd = typeof input.command === "string" ? input.command : "";
  if (
    toolName.toLowerCase().includes("bash") &&
    /\b(rm|curl|wget|sudo|chmod|chown|mkfs|dd|kill|render)\b/i.test(cmd)
  ) {
    return "high";
  }
  if (toolName.includes("delete") || toolName.includes("remove")) {
    return "high";
  }
  return "medium";
}

function terminateProcessGracefully(proc: ReturnType<typeof Bun.spawn>): void {
  try {
    proc.kill("SIGINT");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }, 1500);
  const killTimer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 3500);
  void proc.exited.finally(() => {
    clearTimeout(timer);
    clearTimeout(killTimer);
  });
}

export class ClaudeAdapter implements CodingAgentAdapter {
  readonly id = "claude" as const;

  async probeStatus(): Promise<AgentStatusInfo> {
    return probeClaudeStatus();
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    const binary = resolveBinaryPath("claude");
    if (!binary) {
      throw new Error(
        "Claude Code CLI ('claude') is not installed on this host. Install via: npm install -g @anthropic-ai/claude-code",
      );
    }

    if (ctx.abortSignal.aborted) {
      throw new DOMException("Turn aborted", "AbortError");
    }

    const args = buildClaudeArgs(ctx);
    const proc = Bun.spawn([binary, ...args], {
      cwd: ctx.projectDir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        ...(ctx.envOverrides ?? {}),
        ...(ctx.mcpEnv ?? {}),
      },
    });

    const onAbort = () => {
      terminateProcessGracefully(proc);
    };
    ctx.abortSignal.addEventListener("abort", onAbort, { once: true });

    let cliSessionId: string | null | undefined = ctx.session.cliSessionId;
    let usage: TurnUsage | null = null;
    let resultError: string | null = null;
    let sawStreamDeltas = false;
    const stderrChunks: string[] = [];

    const stderrPromise = (async () => {
      if (!proc.stderr || typeof proc.stderr === "number") return;
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (text) stderrChunks.push(text);
      }
    })();

    const writeStdinJson = (payload: unknown) => {
      if (!proc.stdin || typeof proc.stdin === "number") return;
      proc.stdin.write(`${JSON.stringify(payload)}\n`);
    };

    // Send initial user message in stream-json format
    writeStdinJson({
      type: "user",
      message: {
        role: "user",
        content: ctx.prompt,
      },
    });

    const pendingControlTasks = new Set<Promise<void>>();

    const handleJsonEvent = (event: Record<string, unknown>) => {
      const eventType = typeof event.type === "string" ? event.type : "";

      if (typeof event.session_id === "string" && event.session_id) {
        cliSessionId = event.session_id;
      }

      if (eventType === "stream_event" && isRecord(event.event)) {
        const inner = event.event;
        if (inner.type === "content_block_delta" && isRecord(inner.delta)) {
          const deltaType = inner.delta.type;
          if (deltaType === "thinking_delta" && typeof inner.delta.thinking === "string") {
            sawStreamDeltas = true;
            ctx.emit("thinking_delta", { text: inner.delta.thinking });
          } else if (deltaType === "text_delta" && typeof inner.delta.text === "string") {
            sawStreamDeltas = true;
            ctx.emit("text_delta", { text: inner.delta.text });
          }
        }
        return;
      }

      if (eventType === "assistant" && isRecord(event.message)) {
        const content = event.message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!isRecord(block)) continue;
            if (block.type === "thinking" && typeof block.thinking === "string" && !sawStreamDeltas) {
              ctx.emit("thinking_delta", { text: block.thinking });
            } else if (block.type === "text" && typeof block.text === "string" && !sawStreamDeltas) {
              ctx.emit("text_delta", { text: block.text });
            } else if (block.type === "tool_use") {
              const callId = typeof block.id === "string" ? block.id : crypto.randomUUID();
              const toolName = typeof block.name === "string" ? block.name : "tool";
              const input = isRecord(block.input) ? block.input : {};
              ctx.emit("tool_call_start", { callId, toolName, args: input });
            }
          }
        }
        return;
      }

      if (eventType === "user" && isRecord(event.message)) {
        const content = event.message.content;
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!isRecord(block)) continue;
            if (block.type === "tool_result") {
              const callId = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
              const isError = block.is_error === true;
              ctx.emit("tool_call_result", {
                callId,
                ok: !isError,
                result: block.content,
              });
            }
          }
        }
        return;
      }

      if (eventType === "control_request" && isRecord(event.request)) {
        const reqId = typeof event.request_id === "string" ? event.request_id : crypto.randomUUID();
        const request = event.request;
        if (request.subtype === "can_use_tool") {
          const toolName = typeof request.tool_name === "string" ? request.tool_name : "tool";
          const input = isRecord(request.input) ? request.input : {};
          const task = (async () => {
            try {
              const decision = await ctx.requestPermission({
                toolName,
                command: typeof input.command === "string" ? input.command : undefined,
                filePath: typeof input.file_path === "string" ? input.file_path : undefined,
                description: `Allow Claude Code to run ${toolName}`,
                riskLevel: classifyToolRisk(toolName, input),
              });
              if (decision === "deny") {
                writeStdinJson({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    request_id: reqId,
                    response: { behavior: "deny", message: "Denied by user in Cut Studio" },
                  },
                });
              } else {
                writeStdinJson({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    request_id: reqId,
                    response: { behavior: "allow", updatedInput: input },
                  },
                });
              }
            } catch {
              writeStdinJson({
                type: "control_response",
                response: {
                  subtype: "success",
                  request_id: reqId,
                  response: { behavior: "deny", message: "Permission prompt cancelled" },
                },
              });
            }
          })().finally(() => {
            pendingControlTasks.delete(task);
          });
          pendingControlTasks.add(task);
        }
        return;
      }

      if (eventType === "result") {
        if (isRecord(event.usage)) {
          const inputTokens =
            typeof event.usage.input_tokens === "number" ? event.usage.input_tokens : undefined;
          const outputTokens =
            typeof event.usage.output_tokens === "number" ? event.usage.output_tokens : undefined;
          const costUsd =
            typeof event.total_cost_usd === "number" ? event.total_cost_usd : undefined;
          usage = { inputTokens, outputTokens, costUsd };
        }
        if (event.is_error === true) {
          resultError =
            typeof event.result === "string" ? event.result : "Claude Code execution failed";
        }
        // Close stdin once final result arrives so process exits cleanly
        try {
          if (proc.stdin && typeof proc.stdin !== "number") {
            proc.stdin.end();
          }
        } catch {
          // ignore
        }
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
          let newlineIdx = buffer.indexOf("\n");
          while (newlineIdx !== -1) {
            const line = buffer.slice(0, newlineIdx).trim();
            buffer = buffer.slice(newlineIdx + 1);
            if (line) {
              try {
                const parsed = JSON.parse(line);
                if (isRecord(parsed)) handleJsonEvent(parsed);
              } catch {
                // ignore non-JSON diagnostic line
              }
            }
            newlineIdx = buffer.indexOf("\n");
          }
        }
        if (buffer.trim()) {
          try {
            const parsed = JSON.parse(buffer.trim());
            if (isRecord(parsed)) handleJsonEvent(parsed);
          } catch {
            // ignore
          }
        }
      }

      if (pendingControlTasks.size > 0) {
        await Promise.allSettled(Array.from(pendingControlTasks));
      }

      const [exitCode] = await Promise.all([proc.exited, stderrPromise]);
      if (ctx.abortSignal.aborted) {
        throw new DOMException("Turn aborted", "AbortError");
      }
      if (resultError) {
        throw new Error(resultError);
      }
      if (exitCode !== 0) {
        const stderrText = stderrChunks.join("").trim();
        throw new Error(stderrText || `Claude Code exited with code ${exitCode}`);
      }

      return { cliSessionId, usage };
    } finally {
      ctx.abortSignal.removeEventListener("abort", onAbort);
    }
  }
}
