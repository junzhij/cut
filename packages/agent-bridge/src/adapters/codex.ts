import { readFileSync } from "node:fs";
import {
  CUT_VERSION,
  getSessionScope,
  type AgentStatusInfo,
  type PermissionMode,
  type SessionScope,
  type TurnUsage,
} from "@cut/shared";
import { evaluateAgentToolBoundary, sanitizeSpawnEnv } from "../appSecurity.js";
import { probeCodexStatus, resolveBinaryPath } from "../probe.js";
import type {
  AgentExecutionContext,
  AgentTurnResult,
  CodingAgentAdapter,
  ProbeAgentOptions,
} from "../types.js";

export interface McpServerConfigEntry {
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readCutMcpEntries(mcpConfigPath: string): Record<string, McpServerConfigEntry> {
  const out: Record<string, McpServerConfigEntry> = {};
  try {
    const raw = JSON.parse(readFileSync(mcpConfigPath, "utf8")) as {
      mcpServers?: Record<string, McpServerConfigEntry>;
    };
    const servers = raw?.mcpServers;
    if (servers && typeof servers === "object") {
      for (const [name, entry] of Object.entries(servers)) {
        if (entry && typeof entry.command === "string" && entry.command.trim()) {
          out[name] = entry;
        }
      }
    }
  } catch {
    // ignore missing/invalid config file
  }
  return out;
}

export function readCutStudioMcpEntry(mcpConfigPath: string): McpServerConfigEntry | null {
  return readCutMcpEntries(mcpConfigPath).cut_studio ?? null;
}

export function mapCodexPermissionArgs(
  permissionMode: PermissionMode,
  scope: SessionScope = "project",
): string[] {
  if (scope === "app") {
    return permissionMode === "ask"
      ? ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"]
      : ["--sandbox", "workspace-write"];
  }
  switch (permissionMode) {
    case "full_access":
      return ["--sandbox", "danger-full-access"];
    case "ask":
      return ["--sandbox", "workspace-write", "--ask-for-approval", "on-request"];
    case "auto":
    default:
      return ["--sandbox", "workspace-write"];
  }
}

function buildMcpOverrideFlagsForEntries(entries: Record<string, McpServerConfigEntry>): string[] {
  const flags: string[] = [];
  for (const [serverName, entry] of Object.entries(entries)) {
    flags.push("-c", `mcp_servers.${serverName}.command=${JSON.stringify(entry.command)}`);
    if (Array.isArray(entry.args) && entry.args.length > 0) {
      flags.push("-c", `mcp_servers.${serverName}.args=${JSON.stringify(entry.args)}`);
    }
    if (entry.env && Object.keys(entry.env).length > 0) {
      const envParts = Object.entries(entry.env)
        .map(([k, v]) => `${JSON.stringify(k)} = ${JSON.stringify(v)}`)
        .join(", ");
      flags.push("-c", `mcp_servers.${serverName}.env={ ${envParts} }`);
    }
  }
  return flags;
}

export function isValidCodexSessionId(id: string | null | undefined): id is string {
  if (typeof id !== "string") return false;
  const trimmed = id.trim();
  return trimmed.length > 0 && !trimmed.startsWith("sandbox-");
}

export function buildCodexExecArgs(
  ctx: AgentExecutionContext,
  mcpEntry?: McpServerConfigEntry | Record<string, McpServerConfigEntry> | null,
): string[] {
  const scope = getSessionScope(ctx.session);
  const permissionArgs = mapCodexPermissionArgs(ctx.session.permissionMode, scope);
  let entries: Record<string, McpServerConfigEntry>;
  if (mcpEntry === undefined) {
    entries = readCutMcpEntries(ctx.mcpConfigPath);
  } else if (mcpEntry === null) {
    entries = {};
  } else if ("command" in mcpEntry && typeof mcpEntry.command === "string") {
    entries = { cut_studio: mcpEntry as McpServerConfigEntry };
  } else {
    entries = mcpEntry as Record<string, McpServerConfigEntry>;
  }
  const mcpFlags = buildMcpOverrideFlagsForEntries(entries);
  const modelFlags =
    ctx.session.model && ctx.session.model !== "default" ? ["--model", ctx.session.model] : [];

  if (isValidCodexSessionId(ctx.session.cliSessionId)) {
    return [
      "exec",
      "resume",
      ctx.session.cliSessionId.trim(),
      "--json",
      ...permissionArgs,
      ...modelFlags,
      ...mcpFlags,
      "-",
    ];
  }

  return [
    "exec",
    "--json",
    ...permissionArgs,
    ...modelFlags,
    ...mcpFlags,
    "-",
  ];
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

async function runCodexAppServer(
  binary: string,
  ctx: AgentExecutionContext,
  mcpEntries: Record<string, McpServerConfigEntry>,
): Promise<AgentTurnResult | "fallback"> {
  const mcpFlags = buildMcpOverrideFlagsForEntries(mcpEntries);
  const proc = Bun.spawn([binary, "app-server", ...mcpFlags], {
    cwd: ctx.projectDir,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      ...(ctx.envOverrides ?? {}),
      ...sanitizeSpawnEnv(ctx.mcpEnv),
    },
  });

  const onAbort = () => terminateProcessGracefully(proc);
  ctx.abortSignal.addEventListener("abort", onAbort, { once: true });

  const writeRpc = (msg: unknown) => {
    if (!proc.stdin || typeof proc.stdin === "number") return;
    proc.stdin.write(`${JSON.stringify(msg)}\n`);
  };

  let nextId = 1;
  const pendingRpc = new Map<
    number,
    { resolve: (res: unknown) => void; reject: (err: Error) => void }
  >();

  const sendRpc = (method: string, params: unknown): Promise<unknown> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pendingRpc.set(id, { resolve, reject });
      writeRpc({ jsonrpc: "2.0", id, method, params });
    });
  };

  let threadId = isValidCodexSessionId(ctx.session.cliSessionId)
    ? ctx.session.cliSessionId.trim()
    : null;
  let usage: TurnUsage | null = null;
  let turnDoneResolve!: () => void;
  let turnDoneReject!: (err: Error) => void;
  const turnDone = new Promise<void>((resolve, reject) => {
    turnDoneResolve = resolve;
    turnDoneReject = reject;
  });

  const stderrTextChunks: string[] = [];
  const stderrReader = (async () => {
    if (!proc.stderr || typeof proc.stderr === "number") return;
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      stderrTextChunks.push(decoder.decode(value, { stream: true }));
    }
  })();

  const stdoutReader = (async () => {
    if (!proc.stdout || typeof proc.stdout === "number") return;
    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const processMsg = (msg: Record<string, unknown>) => {
      // Response to our RPC request
      if (typeof msg.id === "number" && !msg.method && pendingRpc.has(msg.id)) {
        const entry = pendingRpc.get(msg.id)!;
        pendingRpc.delete(msg.id);
        if (isRecord(msg.error)) {
          entry.reject(new Error(String(msg.error.message ?? "Codex app-server error")));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      const method = typeof msg.method === "string" ? msg.method : "";
      const params = isRecord(msg.params) ? msg.params : {};

      // Server-initiated approval request
      if (
        msg.id !== undefined &&
        (method === "item/commandExecution/requestApproval" ||
          method === "item/fileChange/requestApproval")
      ) {
        const reqId = msg.id;
        const command = typeof params.command === "string" ? params.command : undefined;
        const filePath = typeof params.path === "string" ? params.path : undefined;
        const boundary = evaluateAgentToolBoundary({
          session: ctx.session,
          workspaceDir: ctx.projectDir,
          toolName: method.includes("command") ? "Bash" : "Edit",
          args: params,
          filePath,
          command,
        });
        if (!boundary.allowed) {
          writeRpc({
            jsonrpc: "2.0",
            id: reqId,
            result: { decision: "decline" },
          });
          return;
        }
        void ctx
          .requestPermission({
            toolName: method.includes("command") ? "Bash" : "Edit",
            command,
            filePath,
            description:
              typeof params.reason === "string"
                ? params.reason
                : `Allow Codex ${method.includes("command") ? "command" : "file change"}`,
            riskLevel: command && /\b(rm|curl|sudo|render|delete)\b/i.test(command) ? "high" : "medium",
          })
          .then((decision) => {
            writeRpc({
              jsonrpc: "2.0",
              id: reqId,
              result: { decision: decision === "deny" ? "decline" : "accept" },
            });
          })
          .catch(() => {
            writeRpc({
              jsonrpc: "2.0",
              id: reqId,
              result: { decision: "decline" },
            });
          });
        return;
      }

      if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
        ctx.emit("text_delta", { text: params.delta });
      } else if (method === "item/reasoning/delta" && typeof params.delta === "string") {
        ctx.emit("thinking_delta", { text: params.delta });
      } else if (method === "item/started" && isRecord(params.item)) {
        const item = params.item;
        if (item.type === "mcpToolCall" || item.type === "commandExecution") {
          ctx.emit("tool_call_start", {
            callId: typeof item.id === "string" ? item.id : crypto.randomUUID(),
            toolName: typeof item.tool === "string" ? item.tool : String(item.type),
            args: isRecord(item.arguments) ? item.arguments : { command: item.command },
          });
        }
      } else if (method === "item/completed" && isRecord(params.item)) {
        const item = params.item;
        if (item.type === "mcpToolCall" || item.type === "commandExecution") {
          ctx.emit("tool_call_result", {
            callId: typeof item.id === "string" ? item.id : "",
            ok: item.status !== "failed",
            result: item.result ?? item.aggregatedOutput,
          });
        }
      } else if (method === "turn/completed") {
        if (isRecord(params.usage)) {
          usage = {
            inputTokens:
              typeof params.usage.input_tokens === "number" ? params.usage.input_tokens : undefined,
            outputTokens:
              typeof params.usage.output_tokens === "number" ? params.usage.output_tokens : undefined,
          };
        }
        turnDoneResolve();
      } else if (method === "turn/failed" || method === "error") {
        turnDoneReject(new Error(typeof params.message === "string" ? params.message : "Codex turn failed"));
      }
    };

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
            if (isRecord(parsed)) processMsg(parsed);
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
        if (isRecord(parsed)) processMsg(parsed);
      } catch {
        // ignore
      }
    }
  })();

  try {
    await sendRpc("initialize", {
      clientInfo: { name: "cut-studio", version: CUT_VERSION },
    });
    writeRpc({ jsonrpc: "2.0", method: "initialized", params: {} });

    if (threadId) {
      await sendRpc("thread/resume", {
        threadId,
        cwd: ctx.projectDir,
        approvalPolicy: ctx.session.permissionMode === "ask" ? "on-request" : "never",
      });
    } else {
      const threadRes = await sendRpc("thread/start", {
        cwd: ctx.projectDir,
        model: ctx.session.model !== "default" ? ctx.session.model : undefined,
        approvalPolicy: ctx.session.permissionMode === "ask" ? "on-request" : "never",
        sandbox:
          ctx.session.permissionMode === "full_access" && getSessionScope(ctx.session) !== "app"
            ? "danger-full-access"
            : "workspace-write",
      });
      if (isRecord(threadRes) && isRecord(threadRes.thread) && typeof threadRes.thread.id === "string") {
        threadId = threadRes.thread.id;
        ctx.onCliSessionId?.(threadId);
      } else if (isRecord(threadRes) && typeof threadRes.threadId === "string") {
        threadId = threadRes.threadId;
        ctx.onCliSessionId?.(threadId);
      }
    }

    await sendRpc("turn/start", {
      threadId,
      input: [{ type: "text", text: ctx.prompt }],
    });

    await Promise.race([
      turnDone,
      proc.exited.then(async (code) => {
        await Promise.allSettled([stdoutReader, stderrReader]);
        if (code !== 0) {
          throw new Error(stderrTextChunks.join("").trim() || `codex app-server exited ${code}`);
        }
      }),
    ]);

    return { cliSessionId: threadId, usage };
  } catch (err) {
    const exitCode = await Promise.race([
      proc.exited,
      new Promise<number | null>((resolve) => setTimeout(() => resolve(null), 200)),
    ]);
    const stderrOut = stderrTextChunks.join("");
    if (exitCode !== null && /unrecognized|unknown subcommand|app-server/i.test(stderrOut)) {
      return "fallback";
    }
    if (ctx.abortSignal.aborted) {
      throw new DOMException("Turn aborted", "AbortError");
    }
    throw err;
  } finally {
    ctx.abortSignal.removeEventListener("abort", onAbort);
    terminateProcessGracefully(proc);
    await Promise.allSettled([stdoutReader, stderrReader]);
  }
}

export class CodexAdapter implements CodingAgentAdapter {
  readonly id = "codex" as const;

  async probeStatus(options?: ProbeAgentOptions): Promise<AgentStatusInfo> {
    return probeCodexStatus(options);
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    const binary = resolveBinaryPath("codex");
    if (!binary) {
      throw new Error(
        "Codex CLI ('codex') is not installed on this host. Install via: npm install -g @openai/codex",
      );
    }

    if (ctx.abortSignal.aborted) {
      throw new DOMException("Turn aborted", "AbortError");
    }

    const mcpEntries = readCutMcpEntries(ctx.mcpConfigPath);

    if (ctx.session.permissionMode === "ask") {
      const appServerResult = await runCodexAppServer(binary, ctx, mcpEntries);
      if (appServerResult !== "fallback") {
        return appServerResult;
      }
    }

    const args = buildCodexExecArgs(ctx, mcpEntries);
    const proc = Bun.spawn([binary, ...args], {
      cwd: ctx.projectDir,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        ...(ctx.envOverrides ?? {}),
        ...sanitizeSpawnEnv(ctx.mcpEnv),
      },
    });

    const onAbort = () => terminateProcessGracefully(proc);
    ctx.abortSignal.addEventListener("abort", onAbort, { once: true });

    if (proc.stdin && typeof proc.stdin !== "number") {
      proc.stdin.write(ctx.prompt);
      proc.stdin.end();
    }

    let cliSessionId: string | null | undefined = isValidCodexSessionId(ctx.session.cliSessionId)
      ? ctx.session.cliSessionId.trim()
      : null;
    let usage: TurnUsage | null = null;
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
      const type = typeof ev.type === "string" ? ev.type : "";
      if (type === "thread.started" && typeof ev.thread_id === "string") {
        const nextId = ev.thread_id.trim();
        if (nextId && nextId !== cliSessionId) {
          cliSessionId = nextId;
          ctx.onCliSessionId?.(nextId);
        }
        return;
      }

      if (type === "item.started" && isRecord(ev.item)) {
        const item = ev.item;
        if (item.type === "command_execution" || item.type === "mcp_tool_call") {
          ctx.emit("tool_call_start", {
            callId: typeof item.id === "string" ? item.id : crypto.randomUUID(),
            toolName: typeof item.tool === "string" ? item.tool : String(item.type),
            args: isRecord(item.arguments) ? item.arguments : { command: item.command },
          });
        }
        return;
      }

      if (type === "item.completed" && isRecord(ev.item)) {
        const item = ev.item;
        if (item.type === "agent_message" && typeof item.text === "string") {
          ctx.emit("text_delta", { text: item.text });
        } else if (item.type === "reasoning" && typeof item.text === "string") {
          ctx.emit("thinking_delta", { text: item.text });
        } else if (item.type === "command_execution" || item.type === "mcp_tool_call") {
          ctx.emit("tool_call_result", {
            callId: typeof item.id === "string" ? item.id : "",
            ok: item.status !== "failed" && item.exit_code !== 1,
            result: item.aggregated_output ?? item.result,
          });
        }
        return;
      }

      if (type === "turn.completed" && isRecord(ev.usage)) {
        usage = {
          inputTokens: typeof ev.usage.input_tokens === "number" ? ev.usage.input_tokens : undefined,
          outputTokens:
            typeof ev.usage.output_tokens === "number" ? ev.usage.output_tokens : undefined,
        };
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
      if (exitCode !== 0) {
        throw new Error(stderrChunks.join("").trim() || `Codex exited with code ${exitCode}`);
      }

      return { cliSessionId, usage };
    } finally {
      ctx.abortSignal.removeEventListener("abort", onAbort);
    }
  }
}
