import {
  CUT_VERSION,
  getSessionScope,
  isKnownAppTool,
  isKnownLibraryTool,
  isKnownStudioTool,
  isReadOnlyAppTool,
  isReadOnlyLibraryTool,
  type AgentStatusInfo,
  type PermissionDecision,
  type PermissionMode,
  type SessionScope,
  type TurnUsage,
} from "@cut/shared";
import { evaluateAgentToolBoundary, sanitizeSpawnEnv } from "../appSecurity.js";
import { probeAntigravityStatus, resolveBinaryPath } from "../probe.js";
import type {
  AgentExecutionContext,
  AgentTurnResult,
  CodingAgentAdapter,
  ProbeAgentOptions,
} from "../types.js";
import { readCutMcpEntries, type McpServerConfigEntry } from "./codex.js";

const ANTIGRAVITY_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh)$/i;
const HANDSHAKE_TIMEOUT_MS = 20_000;
const SHUTDOWN_GRACE_MS = 350;

export interface AcpEnvVar {
  name: string;
  value: string;
}

export interface AcpMcpServerEntry {
  name: string;
  command: string;
  args: string[];
  env: AcpEnvVar[];
}

export interface AcpPermissionOption {
  optionId?: string;
  id?: string;
  kind?: string;
  name?: string;
}

export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AntigravityAcpAdapterOptions {
  binaryPath?: string;
  extraArgs?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidAntigravitySessionId(
  id: string | null | undefined,
): id is string {
  return typeof id === "string" && ANTIGRAVITY_UUID_RE.test(id.trim());
}

export function mapAntigravityPermissionMode(
  permissionMode: PermissionMode,
): "default" | "auto" {
  return permissionMode === "ask" ? "default" : "auto";
}

export function buildAntigravityAcpArgs(
  permissionMode: PermissionMode,
  extraArgs: string[] = [],
  scope: SessionScope = "project",
): string[] {
  const args = ["acp", "--disable-telemetry"];
  if (permissionMode === "full_access" && scope !== "app") {
    args.push("--dangerously-skip-permissions");
  }
  if (extraArgs.length > 0) {
    args.push(...extraArgs);
  }
  return args;
}

export function buildAcpMcpServers(
  mcpEntry: McpServerConfigEntry | Record<string, McpServerConfigEntry> | null,
  extraEnv?: Record<string, string | null | undefined>,
): AcpMcpServerEntry[] {
  if (!mcpEntry) return [];
  const entries: Array<[string, McpServerConfigEntry]> =
    "command" in mcpEntry && typeof mcpEntry.command === "string"
      ? [["cut_studio", mcpEntry as McpServerConfigEntry]]
      : Object.entries(mcpEntry as Record<string, McpServerConfigEntry>);

  const servers: AcpMcpServerEntry[] = [];
  for (const [name, entry] of entries) {
    if (!entry || typeof entry.command !== "string") continue;
    const command =
      entry.command === "bun"
        ? (resolveBinaryPath("bun") ?? "bun")
        : entry.command;
    const mergedEnv: Record<string, string | null | undefined> = {
      ...(entry.env ?? {}),
      ...(extraEnv ?? {}),
    };
    const env: AcpEnvVar[] = Object.entries(mergedEnv)
      .filter((pair): pair is [string, string] => typeof pair[1] === "string")
      .map(([k, v]) => ({ name: k, value: v }));
    servers.push({
      name,
      command,
      args: Array.isArray(entry.args) ? [...entry.args] : [],
      env,
    });
  }
  return servers;
}

function getOptionId(opt: AcpPermissionOption): string | null {
  if (typeof opt.optionId === "string" && opt.optionId.trim()) {
    return opt.optionId.trim();
  }
  if (typeof opt.id === "string" && opt.id.trim()) {
    return opt.id.trim();
  }
  return null;
}

export function pickAcpPermissionOption(
  options: readonly AcpPermissionOption[] | undefined,
  decision: PermissionDecision,
): AcpPermissionOutcome {
  if (!Array.isArray(options) || options.length === 0) {
    return { outcome: "cancelled" };
  }

  const normalized = options
    .map((opt) => ({
      optionId: getOptionId(opt),
      kind: (opt.kind ?? "").toLowerCase(),
      label: (opt.name ?? "").toLowerCase(),
    }))
    .filter((o): o is { optionId: string; kind: string; label: string } => Boolean(o.optionId));

  if (normalized.length === 0) {
    return { outcome: "cancelled" };
  }

  const findBy = (pred: (o: { optionId: string; kind: string; label: string }) => boolean) =>
    normalized.find(pred);

  if (decision === "deny") {
    const pick =
      findBy((o) => o.kind === "reject_always") ??
      findBy((o) => o.kind === "reject_once") ??
      findBy((o) => /reject|deny|cancel/.test(`${o.kind} ${o.optionId} ${o.label}`));
    return pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" };
  }

  const isReject = (o: { optionId: string; kind: string; label: string }) =>
    /reject|deny|cancel/.test(`${o.kind} ${o.optionId} ${o.label}`);

  if (decision === "allow_session") {
    const pick =
      findBy((o) => o.kind === "allow_always") ??
      findBy((o) => /allow.*always|always|session/.test(`${o.kind} ${o.optionId} ${o.label}`) && !isReject(o)) ??
      findBy((o) => o.kind === "allow_once") ??
      findBy((o) => /allow/.test(`${o.kind} ${o.optionId} ${o.label}`) && !isReject(o)) ??
      findBy((o) => !isReject(o));
    return pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" };
  }

  // allow_once
  const pick =
    findBy((o) => o.kind === "allow_once") ??
    findBy((o) => /allow.*once|once/.test(`${o.kind} ${o.optionId} ${o.label}`) && !isReject(o)) ??
    findBy((o) => o.kind === "allow_always") ??
    findBy((o) => /allow/.test(`${o.kind} ${o.optionId} ${o.label}`) && !isReject(o)) ??
    findBy((o) => !isReject(o));
  return pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" };
}

export function extractAcpTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(extractAcpTextContent).join("");
  }
  if (isRecord(content)) {
    if (typeof content.text === "string") return content.text;
    if ("content" in content) return extractAcpTextContent(content.content);
  }
  return "";
}

function mergeUsage(target: TurnUsage | null, raw: unknown): TurnUsage | null {
  if (!isRecord(raw)) return target;
  const next: TurnUsage = { ...(target ?? {}) };
  let changed = false;

  if (typeof raw.inputTokens === "number" && Number.isFinite(raw.inputTokens)) {
    next.inputTokens = raw.inputTokens;
    changed = true;
  }
  if (typeof raw.outputTokens === "number" && Number.isFinite(raw.outputTokens)) {
    next.outputTokens = raw.outputTokens;
    changed = true;
  }
  if (typeof raw.costUsd === "number" && Number.isFinite(raw.costUsd)) {
    next.costUsd = raw.costUsd;
    changed = true;
  }
  return changed ? next : target;
}

function extractToolArgs(source: Record<string, unknown>): Record<string, unknown> {
  if (isRecord(source.args)) return source.args;
  if (isRecord(source.rawInput)) return source.rawInput;
  if (typeof source.rawInput === "string" && source.rawInput.trim()) {
    try {
      const parsed = JSON.parse(source.rawInput);
      if (isRecord(parsed)) return parsed;
    } catch {
      return { input: source.rawInput };
    }
  }
  return {};
}

function extractToolFilePath(source: Record<string, unknown>): string | undefined {
  const args = extractToolArgs(source);
  for (const key of ["path", "filePath", "file_path", "target"]) {
    if (typeof args[key] === "string" && args[key].trim()) {
      return args[key].trim();
    }
  }
  if (Array.isArray(source.locations)) {
    const first = source.locations[0];
    if (isRecord(first) && typeof first.path === "string" && first.path.trim()) {
      return first.path.trim();
    }
  }
  return undefined;
}

const CUT_STUDIO_TOOL_PREFIX_RE = /^(?:mcp__cut_studio__|cut_studio[:_/.]|studio_)/i;

export function isCutStudioMcpToolCall(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): boolean {
  const normalizedName = toolName.trim();
  if (CUT_STUDIO_TOOL_PREFIX_RE.test(normalizedName)) {
    return true;
  }

  for (const key of ["ServerName", "serverName", "server", "mcpServer"]) {
    const val = toolArgs[key];
    if (typeof val === "string" && val.trim().toLowerCase() === "cut_studio") {
      return true;
    }
  }

  const meta = isRecord(toolCall._meta) ? toolCall._meta : null;
  if (meta) {
    for (const key of ["mcpServer", "serverName", "server"]) {
      const val = meta[key];
      if (typeof val === "string" && val.trim().toLowerCase() === "cut_studio") {
        return true;
      }
    }
  }

  const kind = typeof toolCall.kind === "string" ? toolCall.kind.toLowerCase() : "";
  const title = typeof toolCall.title === "string" ? toolCall.title.trim() : "";
  if (kind === "mcp" && /(?:^|\b)cut_studio(?:\b|$)/i.test(title)) {
    return true;
  }
  if (/^cut_studio\s*[:/.-]\s*studio_/i.test(title)) {
    return true;
  }

  // Real Antigravity ACP `session/request_permission` emits `name: "call_mcp_tool"` with
  // `title: "MCP Tool studio_set_style"` (sometimes omitting `rawInput` on the permission packet).
  const mcpTitleMatch = /^MCP\s+Tool\s+(studio_[a-z0-9_]+)$/i.exec(title);
  if (mcpTitleMatch?.[1] && isKnownStudioTool(mcpTitleMatch[1])) {
    return true;
  }

  const rawToolName =
    typeof toolArgs.ToolName === "string"
      ? toolArgs.ToolName.trim()
      : typeof toolArgs.toolName === "string"
        ? toolArgs.toolName.trim()
        : "";
  const explicitServer =
    typeof toolArgs.ServerName === "string"
      ? toolArgs.ServerName.trim().toLowerCase()
      : typeof toolArgs.serverName === "string"
        ? toolArgs.serverName.trim().toLowerCase()
        : "";
  if (
    rawToolName &&
    isKnownStudioTool(rawToolName) &&
    (!explicitServer || explicitServer === "cut_studio")
  ) {
    return true;
  }

  return false;
}

const CUT_LIBRARY_TOOL_PREFIX_RE = /^(?:mcp__cut_library__|cut_library[:_/.]|library_)/i;
const CUT_APP_TOOL_PREFIX_RE =
  /^(?:mcp__cut_(?:app|library)__|cut_(?:app|library)[:_/.]|(?:library|brand|project)_)/i;

function extractCutAppOrLibraryToolName(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): string | null {
  const normalizedName = toolName.trim();
  const stripped = normalizedName.replace(/^(?:mcp__cut_(?:app|library)__|cut_(?:app|library)[:_/.])/i, "");
  if (isKnownAppTool(stripped) || isKnownLibraryTool(stripped)) return stripped;

  const title = typeof toolCall.title === "string" ? toolCall.title.trim() : "";
  const mcpTitleMatch = /^MCP\s+Tool\s+((?:library|brand|project)_[a-z0-9_]+)$/i.exec(title);
  if (
    mcpTitleMatch?.[1] &&
    (isKnownAppTool(mcpTitleMatch[1]) || isKnownLibraryTool(mcpTitleMatch[1]))
  ) {
    return mcpTitleMatch[1];
  }
  const titleMatch =
    /^cut_(?:app|library)\s*[:/.-]\s*((?:library|brand|project)_[a-z0-9_]+)$/i.exec(title);
  if (
    titleMatch?.[1] &&
    (isKnownAppTool(titleMatch[1]) || isKnownLibraryTool(titleMatch[1]))
  ) {
    return titleMatch[1];
  }

  const rawToolName =
    typeof toolArgs.ToolName === "string"
      ? toolArgs.ToolName.trim()
      : typeof toolArgs.toolName === "string"
        ? toolArgs.toolName.trim()
        : "";
  const explicitServer =
    typeof toolArgs.ServerName === "string"
      ? toolArgs.ServerName.trim().toLowerCase()
      : typeof toolArgs.serverName === "string"
        ? toolArgs.serverName.trim().toLowerCase()
        : "";
  if (
    rawToolName &&
    (isKnownAppTool(rawToolName) || isKnownLibraryTool(rawToolName)) &&
    (!explicitServer || explicitServer === "cut_app" || explicitServer === "cut_library")
  ) {
    return rawToolName;
  }

  return null;
}

export function isCutAppMcpToolCall(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): boolean {
  if (extractCutAppOrLibraryToolName(toolCall, toolName, toolArgs)) return true;
  if (CUT_APP_TOOL_PREFIX_RE.test(toolName.trim())) return true;
  for (const key of ["ServerName", "serverName", "server", "mcpServer"]) {
    const val = toolArgs[key];
    if (typeof val === "string") {
      const lower = val.trim().toLowerCase();
      if (lower === "cut_app" || lower === "cut_library") return true;
    }
  }
  const meta = isRecord(toolCall._meta) ? toolCall._meta : null;
  if (meta) {
    for (const key of ["mcpServer", "serverName", "server"]) {
      const val = meta[key];
      if (typeof val === "string") {
        const lower = val.trim().toLowerCase();
        if (lower === "cut_app" || lower === "cut_library") return true;
      }
    }
  }
  return false;
}

export function isCutAppReadOnlyMcpToolCall(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): boolean {
  const name = extractCutAppOrLibraryToolName(toolCall, toolName, toolArgs);
  return Boolean(name && (isReadOnlyAppTool(name) || isReadOnlyLibraryTool(name)));
}

export function isCutLibraryMcpToolCall(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): boolean {
  const name = extractCutAppOrLibraryToolName(toolCall, toolName, toolArgs);
  if (name && isKnownLibraryTool(name)) return true;
  if (CUT_LIBRARY_TOOL_PREFIX_RE.test(toolName.trim())) return true;
  for (const key of ["ServerName", "serverName", "server", "mcpServer"]) {
    const val = toolArgs[key];
    if (typeof val === "string" && val.trim().toLowerCase() === "cut_library") {
      return true;
    }
  }
  const meta = isRecord(toolCall._meta) ? toolCall._meta : null;
  if (meta) {
    for (const key of ["mcpServer", "serverName", "server"]) {
      const val = meta[key];
      if (typeof val === "string" && val.trim().toLowerCase() === "cut_library") {
        return true;
      }
    }
  }
  return false;
}

export function isCutLibraryReadOnlyMcpToolCall(
  toolCall: Record<string, unknown>,
  toolName: string,
  toolArgs: Record<string, unknown>,
): boolean {
  const name = extractCutAppOrLibraryToolName(toolCall, toolName, toolArgs);
  return Boolean(name && isReadOnlyLibraryTool(name));
}

function extractToolName(source: Record<string, unknown>): string {
  for (const key of ["name", "title", "kind"]) {
    if (typeof source[key] === "string" && source[key].trim()) {
      return source[key].trim();
    }
  }
  return "tool";
}

function terminateProcessWithGrace(proc: ReturnType<typeof Bun.spawn>): void {
  const safeKill = (sig: NodeJS.Signals) => {
    try {
      proc.kill(sig);
    } catch {
      // ignore
    }
  };
  const t0 = setTimeout(() => safeKill("SIGINT"), SHUTDOWN_GRACE_MS);
  const t1 = setTimeout(() => safeKill("SIGTERM"), SHUTDOWN_GRACE_MS + 1000);
  const t2 = setTimeout(() => safeKill("SIGKILL"), SHUTDOWN_GRACE_MS + 2500);
  void proc.exited.finally(() => {
    clearTimeout(t0);
    clearTimeout(t1);
    clearTimeout(t2);
  });
}

function makeAbortError(message = "Turn aborted"): DOMException {
  return new DOMException(message, "AbortError");
}

function safeCloseStdin(proc: ReturnType<typeof Bun.spawn>): void {
  try {
    if (proc.stdin && typeof proc.stdin !== "number") {
      proc.stdin.end();
    }
  } catch {
    // ignore closed pipe
  }
}

export class AntigravityAcpAdapter implements CodingAgentAdapter {
  readonly id = "antigravity" as const;
  private readonly binaryPathOverride?: string;
  private readonly extraArgs: string[];

  constructor(options: AntigravityAcpAdapterOptions = {}) {
    this.binaryPathOverride = options.binaryPath;
    this.extraArgs = options.extraArgs ?? [];
  }

  async probeStatus(options?: ProbeAgentOptions): Promise<AgentStatusInfo> {
    return probeAntigravityStatus(options);
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    const binary = this.binaryPathOverride ?? resolveBinaryPath("agy");
    if (!binary) {
      throw new Error(
        "Antigravity CLI ('agy') is not installed on this host. Install the Google Antigravity CLI and run `agy login`.",
      );
    }

    if (ctx.abortSignal.aborted) {
      throw makeAbortError();
    }

    const scope = getSessionScope(ctx.session);
    const args = buildAntigravityAcpArgs(ctx.session.permissionMode, this.extraArgs, scope);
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

    let processExited = false;
    let exitCode: number | null = null;
    const stderrChunks: string[] = [];

    const writeRpc = (msg: Record<string, unknown>): void => {
      if (!proc.stdin || typeof proc.stdin === "number") return;
      try {
        proc.stdin.write(`${JSON.stringify(msg)}\n`);
      } catch {
        // ignore broken pipe during shutdown
      }
    };

    interface PendingRpc {
      resolve: (res: unknown) => void;
      reject: (err: Error) => void;
      timer?: ReturnType<typeof setTimeout>;
    }

    let nextId = 1;
    const pendingRpc = new Map<number, PendingRpc>();

    const rejectAllPending = (err: Error) => {
      for (const [id, entry] of pendingRpc.entries()) {
        pendingRpc.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        entry.reject(err);
      }
    };

    const sendRpc = (
      method: string,
      params: unknown,
      timeoutMs: number = HANDSHAKE_TIMEOUT_MS,
    ): Promise<unknown> => {
      if (ctx.abortSignal.aborted) {
        return Promise.reject(makeAbortError());
      }
      if (processExited) {
        const stderrDetail = stderrChunks.join("").trim();
        return Promise.reject(
          new Error(
            stderrDetail || `Antigravity ACP server exited unexpectedly (code ${exitCode ?? "?"})`,
          ),
        );
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const entry: PendingRpc = { resolve, reject };
        if (timeoutMs > 0) {
          entry.timer = setTimeout(() => {
            if (pendingRpc.delete(id)) {
              reject(new Error(`Antigravity ACP RPC '${method}' timed out after ${timeoutMs}ms`));
            }
          }, timeoutMs);
        }
        pendingRpc.set(id, entry);
        writeRpc({ jsonrpc: "2.0", id, method, params });
      });
    };

    let activeSessionId: string | null = null;
    let usage: TurnUsage | null = null;
    const startedToolCalls = new Set<string>();
    const finishedToolCalls = new Set<string>();
    const toolCallMetaById = new Map<string, { toolName: string; args: Record<string, unknown> }>();
    const pendingPermissionTasks = new Set<Promise<void>>();
    let abortShutdownScheduled = false;

    const onAbort = () => {
      if (activeSessionId) {
        writeRpc({
          jsonrpc: "2.0",
          method: "session/cancel",
          params: { sessionId: activeSessionId },
        });
      }
      rejectAllPending(makeAbortError());
      if (!abortShutdownScheduled) {
        abortShutdownScheduled = true;
        terminateProcessWithGrace(proc);
      }
    };
    ctx.abortSignal.addEventListener("abort", onAbort, { once: true });

    const stderrReader = (async () => {
      if (!proc.stderr || typeof proc.stderr === "number") return;
      const reader = proc.stderr.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        stderrChunks.push(decoder.decode(value, { stream: true }));
      }
    })();

    const exitWatcher = proc.exited.then(async (code) => {
      processExited = true;
      exitCode = code;
      await Promise.allSettled([stderrReader]);
      if (ctx.abortSignal.aborted) {
        rejectAllPending(makeAbortError());
      } else {
        const detail = stderrChunks.join("").trim();
        rejectAllPending(
          new Error(
            detail || `Antigravity ACP server exited unexpectedly with code ${code}`,
          ),
        );
      }
    });

    const handleSessionUpdate = (update: Record<string, unknown>) => {
      const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";

      if (kind === "agent_message_chunk") {
        const text = extractAcpTextContent(update.content);
        if (text) {
          ctx.emit("text_delta", { text });
        }
        return;
      }

      if (kind === "agent_thought_chunk") {
        const text = extractAcpTextContent(update.content);
        if (text) {
          ctx.emit("thinking_delta", { text });
        }
        return;
      }

      if (kind === "tool_call" || kind === "tool_call_update") {
        const callId =
          typeof update.toolCallId === "string" && update.toolCallId.trim()
            ? update.toolCallId.trim()
            : kind === "tool_call"
              ? crypto.randomUUID()
              : "";
        if (!callId) return;

        const hasStartInfo =
          kind === "tool_call" ||
          typeof update.name === "string" ||
          typeof update.title === "string" ||
          isRecord(update.args) ||
          isRecord(update.rawInput);

        const extractedArgs = extractToolArgs(update);
        const extractedName = extractToolName(update);
        const prevMeta = toolCallMetaById.get(callId);
        toolCallMetaById.set(callId, {
          toolName: extractedName !== "tool" ? extractedName : (prevMeta?.toolName ?? extractedName),
          args: { ...(prevMeta?.args ?? {}), ...extractedArgs },
        });

        if (hasStartInfo && !startedToolCalls.has(callId)) {
          startedToolCalls.add(callId);
          ctx.emit("tool_call_start", {
            callId,
            toolName: extractedName,
            args: extractedArgs,
          });
        }

        const status = typeof update.status === "string" ? update.status.toLowerCase() : "";
        if (
          (status === "completed" || status === "failed" || status === "cancelled") &&
          !finishedToolCalls.has(callId)
        ) {
          finishedToolCalls.add(callId);
          const resultText = extractAcpTextContent(update.content);
          ctx.emit("tool_call_result", {
            callId,
            ok: status === "completed",
            result: update.rawOutput ?? (resultText || undefined),
          });
        }
        return;
      }

      if (kind === "usage_update") {
        const meta = isRecord(update._meta) ? update._meta : null;
        const agMeta = meta && isRecord(meta.antigravity) ? meta.antigravity : null;
        const rawUsage = agMeta?.turnUsage ?? update.usage;
        usage = mergeUsage(usage, rawUsage);
        return;
      }

      // Safely ignore available_commands_update, config_option_update, session_info_update, etc.
    };

    const handlePermissionRequest = (msgId: unknown, params: Record<string, unknown>) => {
      const options = Array.isArray(params.options)
        ? (params.options as AcpPermissionOption[])
        : [];
      const toolCall = isRecord(params.toolCall) ? params.toolCall : {};
      const permCallId =
        typeof toolCall.toolCallId === "string" && toolCall.toolCallId.trim()
          ? toolCall.toolCallId.trim()
          : "";
      const cachedMeta = permCallId ? toolCallMetaById.get(permCallId) : undefined;
      const toolName = extractToolName(toolCall);
      const rawToolArgs = extractToolArgs(toolCall);
      const toolArgs = cachedMeta ? { ...cachedMeta.args, ...rawToolArgs } : rawToolArgs;
      const command =
        typeof toolArgs.command === "string"
          ? toolArgs.command
          : typeof toolArgs.CommandLine === "string"
            ? toolArgs.CommandLine
            : undefined;
      const filePath = extractToolFilePath(toolCall);
      const description =
        typeof toolCall.title === "string" && toolCall.title.trim()
          ? toolCall.title.trim()
          : `Allow Antigravity tool '${toolName}'`;
      const riskLevel: "medium" | "high" =
        command && /\b(rm|curl|wget|sudo|mkfs|dd|shutdown|reboot|chmod|chown)\b/i.test(command)
          ? "high"
          : "medium";

      const boundary = evaluateAgentToolBoundary({
        session: ctx.session,
        workspaceDir: ctx.projectDir,
        toolName,
        args: toolArgs,
        filePath,
        command,
      });
      if (!boundary.allowed) {
        writeRpc({
          jsonrpc: "2.0",
          id: msgId,
          result: { outcome: pickAcpPermissionOption(options, "deny") },
        });
        return;
      }

      if (
        (ctx.session.permissionMode !== "ask" && scope !== "app") ||
        isCutAppReadOnlyMcpToolCall(toolCall, toolName, toolArgs) ||
        (ctx.session.permissionMode !== "ask" && isCutAppMcpToolCall(toolCall, toolName, toolArgs))
      ) {
        writeRpc({
          jsonrpc: "2.0",
          id: msgId,
          result: {
            outcome: pickAcpPermissionOption(
              options,
              // A session-wide answer to any other tool would let later calls skip the boundary check above
              isCutAppMcpToolCall(toolCall, toolName, toolArgs) ||
                isCutStudioMcpToolCall(toolCall, toolName, toolArgs)
                ? "allow_session"
                : "allow_once",
            ),
          },
        });
        return;
      }

      const task = (async () => {
        try {
          const decision = await ctx.requestPermission({
            toolName,
            command,
            filePath,
            description,
            riskLevel,
          });
          writeRpc({
            jsonrpc: "2.0",
            id: msgId,
            result: { outcome: pickAcpPermissionOption(options, decision) },
          });
        } catch {
          writeRpc({
            jsonrpc: "2.0",
            id: msgId,
            result: { outcome: { outcome: "cancelled" } },
          });
        }
      })();
      pendingPermissionTasks.add(task);
      void task.finally(() => pendingPermissionTasks.delete(task));
    };

    const handleMessage = (msg: Record<string, unknown>) => {
      // Response to one of our outgoing RPC calls
      if (typeof msg.id === "number" && !msg.method && pendingRpc.has(msg.id)) {
        const entry = pendingRpc.get(msg.id)!;
        pendingRpc.delete(msg.id);
        if (entry.timer) clearTimeout(entry.timer);
        if (isRecord(msg.error)) {
          entry.reject(
            new Error(String(msg.error.message ?? "Antigravity ACP RPC error")),
          );
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      const method = typeof msg.method === "string" ? msg.method : "";
      const params = isRecord(msg.params) ? msg.params : {};

      if (msg.id !== undefined && method === "session/request_permission") {
        handlePermissionRequest(msg.id, params);
        return;
      }

      if (method === "session/update" && isRecord(params.update)) {
        handleSessionUpdate(params.update);
        return;
      }

      // Unknown server-initiated request: reply with method-not-found so the server never stalls
      if (msg.id !== undefined && method) {
        writeRpc({
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    };

    const stdoutReader = (async () => {
      if (!proc.stdout || typeof proc.stdout === "number") return;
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
              if (isRecord(parsed)) handleMessage(parsed);
            } catch {
              // ignore non-JSON diagnostic lines
            }
          }
          nl = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) {
        try {
          const parsed = JSON.parse(buffer.trim());
          if (isRecord(parsed)) handleMessage(parsed);
        } catch {
          // ignore
        }
      }
    })();

    try {
      const initRes = await sendRpc("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "cut-studio", version: CUT_VERSION },
      });

      const agentCaps =
        isRecord(initRes) && isRecord(initRes.agentCapabilities)
          ? initRes.agentCapabilities
          : {};
      const sessionCaps = isRecord(agentCaps.sessionCapabilities)
        ? agentCaps.sessionCapabilities
        : {};
      const canResume = "resume" in sessionCaps;
      const canLoad = Boolean(
        agentCaps.loadSession || agentCaps.load_session || "load" in sessionCaps,
      );

      const mcpServers = buildAcpMcpServers(
        readCutMcpEntries(ctx.mcpConfigPath),
        ctx.mcpEnv,
      );

      const candidateSessionId = isValidAntigravitySessionId(ctx.session.cliSessionId)
        ? ctx.session.cliSessionId.trim()
        : null;

      if (candidateSessionId && (canResume || canLoad)) {
        const method = canResume ? "session/resume" : "session/load";
        try {
          const resumeRes = await sendRpc(method, {
            sessionId: candidateSessionId,
            cwd: ctx.projectDir,
            mcpServers,
          });
          if (isRecord(resumeRes) && typeof resumeRes.sessionId === "string" && resumeRes.sessionId.trim()) {
            activeSessionId = resumeRes.sessionId.trim();
          } else {
            activeSessionId = candidateSessionId;
          }
        } catch {
          if (ctx.abortSignal.aborted) throw makeAbortError();
          activeSessionId = null;
        }
      }

      if (!activeSessionId) {
        const newRes = await sendRpc("session/new", {
          cwd: ctx.projectDir,
          mcpServers,
        });
        if (!isRecord(newRes) || typeof newRes.sessionId !== "string" || !newRes.sessionId.trim()) {
          throw new Error("Antigravity ACP session/new did not return a valid sessionId");
        }
        activeSessionId = newRes.sessionId.trim();
      }

      ctx.onCliSessionId?.(activeSessionId);

      // Non-fatal mode / model / thought_level configuration
      try {
        await sendRpc("session/set_mode", {
          sessionId: activeSessionId,
          modeId: mapAntigravityPermissionMode(ctx.session.permissionMode),
        });
      } catch {
        // non-fatal
      }

      const requestedModel = ctx.session.model?.trim();
      const hasExplicitModel = Boolean(requestedModel && requestedModel !== "default");
      if (hasExplicitModel && requestedModel) {
        try {
          await sendRpc("session/set_model", {
            sessionId: activeSessionId,
            modelId: requestedModel,
          });
        } catch {
          try {
            await sendRpc("session/set_config_option", {
              sessionId: activeSessionId,
              configId: "model",
              value: requestedModel,
            });
          } catch {
            // non-fatal
          }
        }
      }

      if (!hasExplicitModel || !MODEL_EFFORT_SUFFIX_RE.test(requestedModel ?? "")) {
        try {
          await sendRpc("session/set_config_option", {
            sessionId: activeSessionId,
            configId: "thought_level",
            value: ctx.session.thinkingEffort,
          });
        } catch {
          // non-fatal
        }
      }

      // No fixed timeout on session/prompt: Approval-mode Rehearsal previews may stay open for minutes.
      const promptRes = await sendRpc(
        "session/prompt",
        {
          sessionId: activeSessionId,
          prompt: [{ type: "text", text: ctx.prompt }],
        },
        0,
      );

      if (pendingPermissionTasks.size > 0) {
        await Promise.allSettled([...pendingPermissionTasks]);
      }

      if (isRecord(promptRes)) {
        usage = mergeUsage(usage, promptRes.usage);
        if (promptRes.stopReason === "cancelled") {
          throw makeAbortError("Turn cancelled by Antigravity");
        }
      }

      if (ctx.abortSignal.aborted) {
        throw makeAbortError();
      }

      return { cliSessionId: activeSessionId, usage };
    } catch (err) {
      if (ctx.abortSignal.aborted) {
        throw makeAbortError();
      }
      throw err;
    } finally {
      ctx.abortSignal.removeEventListener("abort", onAbort);
      rejectAllPending(makeAbortError("Turn ended"));
      safeCloseStdin(proc);
      if (!processExited && !abortShutdownScheduled) {
        terminateProcessWithGrace(proc);
      }
      await Promise.allSettled([stdoutReader, stderrReader, exitWatcher]);
    }
  }
}
