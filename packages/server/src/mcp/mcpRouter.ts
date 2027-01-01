import {
  checkToolArgs,
  isLegacyHiddenStudioTool,
  isServerAuthoritativeStudioTool,
  isStudioNavigationTool,
  isStudioRehearsalRequiredTool,
  STUDIO_ALL_CALLABLE_TOOL_NAMES,
  STUDIO_TOOL_DEFINITIONS,
  STUDIO_TOOL_NAMES,
  type McpBridgeStatus,
  type McpInvokeResult,
  type StudioMcpClientWsMessage,
  type StudioMcpServerWsMessage,
  type StudioMcpToolDefinition,
  type ToolRehearsalMode,
} from "@cut/shared";
import type { ServerWebSocket } from "bun";
import { randomUUID } from "node:crypto";
import type { CutWsData } from "../app.js";
import type { HeadlessStudioExecutor } from "./headlessStudioExecutor.js";

const DEFAULT_BROWSER_TIMEOUT_MS = 15_000;
const DEFAULT_REHEARSAL_TIMEOUT_MS = 10 * 60_000;
const VALID_TOOL_SET = new Set<string>(STUDIO_ALL_CALLABLE_TOOL_NAMES);
const DEFINITION_BY_NAME = new Map(STUDIO_TOOL_DEFINITIONS.map((d) => [d.name, d]));

const STUDIO_CLOSED_NOTE =
  "Studio is not open for this project, so the user did not see this. Describe the change in your reply instead.";

/** Tells the agent when nobody is watching, so it doesn't report a playback or selection as seen. */
function withStudioClosedNote(toolName: string, result: unknown): unknown {
  if (!result || typeof result !== "object" || (result as { ok?: unknown }).ok !== true) return result;
  if (isStudioNavigationTool(toolName)) {
    return { ...result, studioOpen: false, note: STUDIO_CLOSED_NOTE };
  }
  return toolName === "studio_look" ? { ...result, studioOpen: false } : result;
}

interface BrowserClient {
  ws: ServerWebSocket<CutWsData>;
  projectId: string;
  tools: string[];
  toolDefinitions: StudioMcpToolDefinition[];
  compositionPath: string | null;
  selection: Record<string, unknown> | null;
  connectedAt: number;
}

interface PendingBrowserCall {
  callId: string;
  projectId: string;
  ws: ServerWebSocket<CutWsData>;
  toolName: string;
  args: Record<string, unknown>;
  startedAt: number;
  rehearsing: boolean;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
  resolve: (res: McpInvokeResult) => void;
}

interface PendingServerMutationGate {
  callId: string;
  projectId: string;
  ws: ServerWebSocket<CutWsData>;
  toolName: string;
  rehearsing: boolean;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
  resolve: (res: ServerMutationGateOutcome) => void;
}

export type ServerMutationGateOutcome =
  | { approved: true; callId: string; origin: "browser" | "headless" }
  | {
      approved: false;
      declined: boolean;
      kind: "declined" | "cancelled" | "timeout" | "needs-approval";
      error: string;
    };

export interface ServerTelemetryPulseInput {
  toolName: string;
  kind: "scan" | "inspect" | "capture";
  label: string;
  time?: number;
  box?: { x: number; y: number; width: number; height: number };
}

export type McpStatusListener = (projectId: string, status: McpBridgeStatus) => void;

export type ExtraMcpToolHandler = (
  projectId: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown> | unknown;

export interface McpRouterOptions {
  headlessExecutor: HeadlessStudioExecutor;
  browserTimeoutMs?: number;
  rehearsalTimeoutMs?: number;
  /** Remembers whether the user confirms each change, for when no Studio tab is open to ask. */
  rehearsalModeStore?: { get(): ToolRehearsalMode; set(mode: ToolRehearsalMode): void };
  /** Optional server-side fallback handlers for custom extension MCP tools. */
  extraToolHandlers?: ReadonlyMap<string, ExtraMcpToolHandler> | Record<string, ExtraMcpToolHandler>;
}

export class McpRouter {
  private readonly headlessExecutor: HeadlessStudioExecutor;
  private readonly browserTimeoutMs: number;
  private readonly rehearsalTimeoutMs: number;
  private readonly rehearsalModeStore: NonNullable<McpRouterOptions["rehearsalModeStore"]>;
  private readonly extraToolHandlers = new Map<string, ExtraMcpToolHandler>();
  private readonly extraToolDefinitions = new Map<string, StudioMcpToolDefinition>();
  private readonly clientsByProject = new Map<string, BrowserClient[]>();
  private readonly pendingCalls = new Map<string, PendingBrowserCall>();
  private readonly pendingMutationGates = new Map<string, PendingServerMutationGate>();
  private readonly lastToolCallByProject = new Map<string, number>();
  private readonly statusListeners = new Set<McpStatusListener>();

  constructor(options: McpRouterOptions) {
    this.headlessExecutor = options.headlessExecutor;
    this.browserTimeoutMs = options.browserTimeoutMs ?? DEFAULT_BROWSER_TIMEOUT_MS;
    this.rehearsalTimeoutMs = options.rehearsalTimeoutMs ?? DEFAULT_REHEARSAL_TIMEOUT_MS;
    let mode: ToolRehearsalMode = "turbo";
    this.rehearsalModeStore = options.rehearsalModeStore ?? {
      get: () => mode,
      set: (next) => {
        mode = next;
      },
    };
    if (options.extraToolHandlers) {
      const entries =
        options.extraToolHandlers instanceof Map
          ? options.extraToolHandlers.entries()
          : Object.entries(options.extraToolHandlers);
      for (const [name, handler] of entries) {
        if (name && typeof handler === "function") {
          this.extraToolHandlers.set(name, handler);
        }
      }
    }
  }

  registerExtraToolHandler(
    toolName: string,
    handler: ExtraMcpToolHandler,
    definition?: Partial<Omit<StudioMcpToolDefinition, "name">>,
  ): void {
    this.extraToolHandlers.set(toolName, handler);
    if (definition) {
      this.extraToolDefinitions.set(toolName, {
        name: toolName,
        title: definition.title ?? toolName,
        description: definition.description ?? `Custom MCP tool "${toolName}"`,
        readOnly: definition.readOnly ?? false,
        inputSchema: definition.inputSchema ?? { type: "object", properties: {} },
      });
    }
  }

  unregisterExtraToolHandler(toolName: string): boolean {
    this.extraToolDefinitions.delete(toolName);
    return this.extraToolHandlers.delete(toolName);
  }

  listTools(projectId: string): StudioMcpToolDefinition[] {
    const byName = new Map<string, StudioMcpToolDefinition>();
    for (const def of STUDIO_TOOL_DEFINITIONS) {
      byName.set(def.name, def);
    }
    for (const name of this.extraToolHandlers.keys()) {
      if (byName.has(name)) continue;
      byName.set(
        name,
        this.extraToolDefinitions.get(name) ?? {
          name,
          title: name,
          description: `Custom Cut Studio MCP tool "${name}"`,
          readOnly: false,
          inputSchema: { type: "object", properties: {} },
        },
      );
    }
    for (const client of this.getOpenClients(projectId)) {
      for (const def of client.toolDefinitions) {
        if (isLegacyHiddenStudioTool(def.name)) continue;
        if (!byName.has(def.name)) {
          byName.set(def.name, def);
        }
      }
      for (const name of client.tools) {
        if (isLegacyHiddenStudioTool(name)) continue;
        if (!byName.has(name)) {
          byName.set(name, {
            name,
            title: name,
            description: `Custom Cut Studio WebMCP tool "${name}"`,
            readOnly: false,
            inputSchema: { type: "object", properties: {} },
          });
        }
      }
    }
    return Array.from(byName.values());
  }

  broadcastTelemetryPulse(projectId: string, pulse: ServerTelemetryPulseInput): void {
    const clients = this.getOpenClients(projectId);
    for (const client of clients) {
      this.sendWs(client.ws, {
        type: "server_telemetry_pulse",
        toolName: pulse.toolName,
        kind: pulse.kind,
        label: pulse.label,
        ...(pulse.time !== undefined ? { time: pulse.time } : {}),
        ...(pulse.box !== undefined ? { box: pulse.box } : {}),
      });
    }
  }

  /** With no Studio tab to ask in, a change the user wants to confirm is refused, never applied silently. */
  private missingApproval(toolName: string, args: Record<string, unknown>): string | null {
    if (!VALID_TOOL_SET.has(toolName) || !isStudioRehearsalRequiredTool(toolName, args)) return null;
    if (this.rehearsalModeStore.get() !== "approve") return null;
    return `The user confirms each '${toolName}' change in Studio, and Studio is not open for this project. Ask the user to open the project, then try again.`;
  }

  /**
   * Unicast Rehearsal gate for server-authoritative mutating tools (e.g. studio_timeline_markers
   * writes, studio_export start). Routes strictly to the single primary active Studio tab;
   * with no tab connected (headless mode) it approves, unless the user confirms each change.
   */
  async gateServerMutation(
    projectId: string,
    toolName: string,
    args: Record<string, unknown>,
    summary?: string,
    signal?: AbortSignal,
  ): Promise<ServerMutationGateOutcome> {
    if (signal?.aborted) {
      return { approved: false, declined: false, kind: "cancelled", error: "Operation cancelled" };
    }
    const activeClient = this.pickActiveClient(projectId);
    if (!activeClient) return this.decideWithoutStudio(toolName, args);
    const callId = randomUUID();
    return new Promise<ServerMutationGateOutcome>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingMutationGates.get(callId);
        if (!pending) return;
        pending.cleanupAbort?.();
        this.pendingMutationGates.delete(callId);
        this.sendWs(pending.ws, {
          type: "tool_cancel",
          callId,
          reason: "Rehearsal confirmation timed out",
        });
        resolve({
          approved: false,
          declined: false,
          kind: "timeout",
          error: `Studio confirmation for '${toolName}' timed out`,
        });
      }, this.browserTimeoutMs);

      let cleanupAbort: (() => void) | undefined;
      if (signal) {
        const onAbort = () => {
          const pending = this.pendingMutationGates.get(callId);
          if (!pending) return;
          clearTimeout(pending.timer);
          this.pendingMutationGates.delete(callId);
          this.sendWs(pending.ws, {
            type: "tool_cancel",
            callId,
            reason: "Turn cancelled",
          });
          resolve({
            approved: false,
            declined: false,
            kind: "cancelled",
            error: "Operation cancelled",
          });
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }

      this.pendingMutationGates.set(callId, {
        callId,
        projectId,
        ws: activeClient.ws,
        toolName,
        rehearsing: false,
        timer,
        cleanupAbort,
        resolve,
      });

      const sent = this.sendWs(activeClient.ws, {
        type: "server_mutation_gate",
        callId,
        toolName,
        args,
        ...(summary ? { summary } : {}),
      });
      if (!sent) {
        clearTimeout(timer);
        cleanupAbort?.();
        this.pendingMutationGates.delete(callId);
        resolve(this.decideWithoutStudio(toolName, args));
      }
    });
  }

  private decideWithoutStudio(
    toolName: string,
    args: Record<string, unknown>,
  ): ServerMutationGateOutcome {
    const error = this.missingApproval(toolName, args);
    return error
      ? { approved: false, declined: false, kind: "needs-approval", error }
      : { approved: true, callId: randomUUID(), origin: "headless" };
  }

  notifyServerMutationFinished(
    projectId: string,
    callId: string,
    outcome: "applied" | "declined" | "error",
  ): void {
    const clients = this.getOpenClients(projectId);
    for (const client of clients) {
      this.sendWs(client.ws, {
        type: "server_mutation_finished",
        callId,
        outcome,
      });
    }
  }

  private async invokeHeadlessOrExtra(
    projectId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const extraHandler = this.extraToolHandlers.get(toolName);
    if (extraHandler) {
      return await extraHandler(projectId, args, signal);
    }
    if (!VALID_TOOL_SET.has(toolName)) {
      return {
        ok: false,
        kind: "unavailable",
        error: `Custom tool '${toolName}' has no active browser client or headless fallback handler`,
      };
    }
    if (!isServerAuthoritativeStudioTool(toolName)) {
      const error = this.missingApproval(toolName, args);
      if (error) return { ok: false, kind: "needs-approval", error };
    }
    const result = await this.headlessExecutor.invoke(projectId, toolName, args, signal);
    return withStudioClosedNote(toolName, result);
  }

  onStatusChange(listener: McpStatusListener): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private emitStatusChange(projectId: string): void {
    const status = this.getStatus(projectId);
    for (const listener of this.statusListeners) {
      try {
        listener(projectId, status);
      } catch {
        // ignore listener errors
      }
    }
  }

  private sendWs(ws: ServerWebSocket<CutWsData>, msg: StudioMcpServerWsMessage): boolean {
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private getOpenClients(projectId: string): BrowserClient[] {
    const list = this.clientsByProject.get(projectId);
    if (!list || list.length === 0) return [];
    const alive = list.filter((c) => c.ws.readyState === 1);
    if (alive.length !== list.length) {
      if (alive.length === 0) this.clientsByProject.delete(projectId);
      else this.clientsByProject.set(projectId, alive);
    }
    return alive;
  }

  private pickActiveClient(projectId: string, toolName?: string): BrowserClient | null {
    const clients = this.getOpenClients(projectId);
    if (clients.length === 0) return null;
    // Prefer newest tab that explicitly registered the requested tool, else newest open tab
    if (toolName) {
      for (let i = clients.length - 1; i >= 0; i--) {
        const c = clients[i]!;
        if (c.tools.includes(toolName)) return c;
      }
    }
    return clients[clients.length - 1] ?? null;
  }

  registerClient(projectId: string, ws: ServerWebSocket<CutWsData>): void {
    const list = this.clientsByProject.get(projectId) ?? [];
    const existingIdx = list.findIndex((c) => c.ws === ws);
    if (existingIdx !== -1) {
      list.splice(existingIdx, 1);
    }
    list.push({
      ws,
      projectId,
      tools: [],
      toolDefinitions: [],
      compositionPath: null,
      selection: null,
      connectedAt: Date.now(),
    });
    this.clientsByProject.set(projectId, list);
    this.emitStatusChange(projectId);
  }

  unregisterClient(projectId: string, ws: ServerWebSocket<CutWsData>): void {
    const list = this.clientsByProject.get(projectId);
    if (list) {
      const remaining = list.filter((c) => c.ws !== ws);
      if (remaining.length === 0) this.clientsByProject.delete(projectId);
      else this.clientsByProject.set(projectId, remaining);
    }

    // Cancel any server mutation gates awaiting confirmation on the disconnected tab
    for (const [callId, gate] of this.pendingMutationGates.entries()) {
      if (gate.ws !== ws) continue;
      clearTimeout(gate.timer);
      gate.cleanupAbort?.();
      this.pendingMutationGates.delete(callId);
      gate.resolve({
        approved: false,
        declined: true,
        kind: "cancelled",
        error: "Studio tab disconnected while operation was awaiting rehearsal confirmation",
      });
    }

    // In-flight calls targeting the disconnected tab:
    // - If already awaiting human rehearsal confirmation, DO NOT silently execute headlessly; cancel safely.
    // - Otherwise fall through to headless offline mode.
    for (const [callId, pending] of this.pendingCalls.entries()) {
      if (pending.ws !== ws) continue;
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      this.pendingCalls.delete(callId);
      if (pending.rehearsing) {
        pending.resolve({
          origin: "browser",
          result: {
            ok: false,
            kind: "cancelled",
            declined: true,
            error: "Studio tab disconnected while operation was awaiting rehearsal confirmation",
          },
          durationMs: Date.now() - pending.startedAt,
        });
        continue;
      }
      void this.invokeHeadlessOrExtra(pending.projectId, pending.toolName, pending.args)
        .then((result) => {
          pending.resolve({
            origin: "headless",
            result,
            durationMs: Date.now() - pending.startedAt,
          });
        })
        .catch((err) => {
          pending.resolve({
            origin: "headless",
            result: {
              ok: false,
              kind: "failed",
              error: err instanceof Error ? err.message : String(err),
            },
            durationMs: Date.now() - pending.startedAt,
          });
        });
    }

    this.emitStatusChange(projectId);
  }

  handleClientMessage(
    projectId: string,
    ws: ServerWebSocket<CutWsData>,
    raw: string | Buffer,
  ): void {
    let parsed: StudioMcpClientWsMessage;
    try {
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      parsed = JSON.parse(text) as StudioMcpClientWsMessage;
    } catch {
      return;
    }

    if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") {
      return;
    }

    if (parsed.type === "ping") {
      this.sendWs(ws, { type: "pong", ts: typeof parsed.ts === "number" ? parsed.ts : Date.now() });
      return;
    }

    const clients = this.clientsByProject.get(projectId) ?? [];
    const client = clients.find((c) => c.ws === ws);

    if (parsed.type === "register_tools") {
      const tools = Array.isArray(parsed.tools)
        ? parsed.tools.filter((t): t is string => typeof t === "string")
        : [];
      const defs = Array.isArray(parsed.toolDefinitions)
        ? parsed.toolDefinitions.filter(
            (d): d is StudioMcpToolDefinition =>
              Boolean(d && typeof d === "object" && typeof d.name === "string" && d.name.trim()),
          )
        : [];
      if (client) {
        client.tools = tools;
        client.toolDefinitions = defs;
        client.compositionPath =
          typeof parsed.compositionPath === "string" ? parsed.compositionPath : null;
      }
      if (parsed.rehearsalMode === "approve" || parsed.rehearsalMode === "turbo") {
        this.rehearsalModeStore.set(parsed.rehearsalMode);
      }
      this.sendWs(ws, {
        type: "registered",
        projectId,
        mode: "browser",
        toolCount: tools.length,
      });
      this.emitStatusChange(projectId);
      return;
    }

    if (parsed.type === "selection_snapshot") {
      if (client) {
        client.selection = parsed.selection ?? null;
      }
      return;
    }

    if (parsed.type === "tool_rehearsing") {
      const pending = this.pendingCalls.get(parsed.callId);
      if (pending && pending.ws === ws) {
        pending.rehearsing = true;
        clearTimeout(pending.timer);
        pending.timer = setTimeout(() => {
          const current = this.pendingCalls.get(parsed.callId);
          if (!current) return;
          current.cleanupAbort?.();
          this.pendingCalls.delete(parsed.callId);
          this.sendWs(current.ws, {
            type: "tool_cancel",
            callId: parsed.callId,
            reason: "Rehearsal confirmation timed out",
          });
          current.resolve({
            origin: "browser",
            result: {
              ok: false,
              kind: "timeout",
              error: `Rehearsal confirmation for '${current.toolName}' timed out after ${this.rehearsalTimeoutMs}ms`,
            },
            durationMs: Date.now() - current.startedAt,
          });
        }, this.rehearsalTimeoutMs);
        return;
      }

      const gate = this.pendingMutationGates.get(parsed.callId);
      if (gate && gate.ws === ws) {
        gate.rehearsing = true;
        clearTimeout(gate.timer);
        gate.timer = setTimeout(() => {
          const current = this.pendingMutationGates.get(parsed.callId);
          if (!current) return;
          current.cleanupAbort?.();
          this.pendingMutationGates.delete(parsed.callId);
          this.sendWs(current.ws, {
            type: "tool_cancel",
            callId: parsed.callId,
            reason: "Rehearsal confirmation timed out",
          });
          current.resolve({
            approved: false,
            declined: false,
            kind: "timeout",
            error: `Rehearsal confirmation for '${current.toolName}' timed out after ${this.rehearsalTimeoutMs}ms`,
          });
        }, this.rehearsalTimeoutMs);
      }
      return;
    }

    if (parsed.type === "server_mutation_decision") {
      const gate = this.pendingMutationGates.get(parsed.callId);
      if (!gate || gate.ws !== ws) return;
      clearTimeout(gate.timer);
      gate.cleanupAbort?.();
      this.pendingMutationGates.delete(parsed.callId);
      if (parsed.decision === "accept") {
        gate.resolve({ approved: true, callId: gate.callId, origin: "browser" });
      } else if (parsed.decision === "decline") {
        gate.resolve({
          approved: false,
          declined: true,
          kind: "declined",
          error: `Operation '${gate.toolName}' was declined by user during rehearsal preview.`,
        });
      } else {
        gate.resolve({
          approved: false,
          declined: false,
          kind: "cancelled",
          error: "Operation cancelled",
        });
      }
      return;
    }

    if (parsed.type === "tool_result") {
      const pending = this.pendingCalls.get(parsed.callId);
      if (!pending || pending.ws !== ws) return;
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      this.pendingCalls.delete(parsed.callId);

      let result: unknown;
      if (parsed.ok) {
        result = parsed.result ?? { ok: true };
      } else if (
        parsed.result &&
        typeof parsed.result === "object" &&
        !Array.isArray(parsed.result)
      ) {
        result = { ok: false, ...(parsed.result as Record<string, unknown>) };
      } else {
        result = {
          ok: false,
          error: parsed.error ?? "Browser tool execution failed",
        };
      }

      pending.resolve({
        origin: "browser",
        result,
        durationMs: Date.now() - pending.startedAt,
      });
    }
  }

  getStatus(projectId: string): McpBridgeStatus {
    const clients = this.getOpenClients(projectId);
    const active = clients[clients.length - 1];
    const baseTools =
      clients.length > 0
        ? active && active.tools.length > 0
          ? [...active.tools]
          : [...STUDIO_TOOL_NAMES]
        : [...STUDIO_TOOL_NAMES];
    const registeredTools = Array.from(
      new Set([...baseTools, ...this.extraToolHandlers.keys()]),
    );

    return {
      projectId,
      mode: clients.length > 0 ? "browser" : "headless",
      connectedClients: clients.length,
      registeredTools,
      lastToolCallAt: this.lastToolCallByProject.get(projectId),
    };
  }

  cancelProjectCalls(projectId: string, reason = "Cancelled"): void {
    for (const [callId, pending] of this.pendingCalls.entries()) {
      if (pending.projectId !== projectId) continue;
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      this.pendingCalls.delete(callId);
      this.sendWs(pending.ws, { type: "tool_cancel", callId, reason });
      pending.resolve({
        origin: "browser",
        result: { ok: false, kind: "cancelled", error: reason },
        durationMs: Date.now() - pending.startedAt,
      });
    }
    for (const [callId, gate] of this.pendingMutationGates.entries()) {
      if (gate.projectId !== projectId) continue;
      clearTimeout(gate.timer);
      gate.cleanupAbort?.();
      this.pendingMutationGates.delete(callId);
      this.sendWs(gate.ws, { type: "tool_cancel", callId, reason });
      gate.resolve({ approved: false, declined: false, kind: "cancelled", error: reason });
    }
    const clients = this.getOpenClients(projectId);
    for (const client of clients) {
      this.sendWs(client.ws, { type: "tool_cancel", reason });
    }
  }

  async invoke(
    projectId: string,
    toolName: string,
    rawArgs: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<McpInvokeResult> {
    const startedAt = Date.now();
    this.lastToolCallByProject.set(projectId, startedAt);

    if (signal?.aborted) {
      return {
        origin: "browser",
        result: { ok: false, kind: "cancelled", error: "Operation cancelled" },
        durationMs: 0,
      };
    }

    const definition = DEFINITION_BY_NAME.get(toolName);
    const checked = definition
      ? checkToolArgs(definition, rawArgs)
      : { ok: true as const, args: rawArgs };
    if (!checked.ok) {
      return {
        origin: "headless",
        result: { ok: false, kind: "invalid", error: checked.error },
        durationMs: Date.now() - startedAt,
      };
    }
    const { args } = checked;

    const isServerAuthoritative = isServerAuthoritativeStudioTool(toolName);
    const activeClient = isServerAuthoritative ? null : this.pickActiveClient(projectId, toolName);
    const isBuiltinTool = VALID_TOOL_SET.has(toolName);
    const isClientRegisteredTool = Boolean(activeClient?.tools.includes(toolName));
    const hasExtraHandler = this.extraToolHandlers.has(toolName);

    if (!isBuiltinTool && !isClientRegisteredTool && !hasExtraHandler) {
      return {
        origin: "headless",
        result: { ok: false, kind: "invalid", error: `Unknown tool: ${toolName}` },
        durationMs: Date.now() - startedAt,
      };
    }

    if (!isServerAuthoritative && activeClient && (isClientRegisteredTool || isBuiltinTool)) {
      const callId = randomUUID();
      return new Promise<McpInvokeResult>((resolve) => {
        const timer = setTimeout(() => {
          const pending = this.pendingCalls.get(callId);
          if (!pending) return;
          pending.cleanupAbort?.();
          this.pendingCalls.delete(callId);
          this.sendWs(pending.ws, {
            type: "tool_cancel",
            callId,
            reason: "Browser tool timed out",
          });
          resolve({
            origin: "browser",
            result: {
              ok: false,
              kind: "timeout",
              error: `Browser tool '${toolName}' timed out after ${this.browserTimeoutMs}ms`,
            },
            durationMs: Date.now() - startedAt,
          });
        }, this.browserTimeoutMs);

        let cleanupAbort: (() => void) | undefined;
        if (signal) {
          const onAbort = () => {
            const pending = this.pendingCalls.get(callId);
            if (!pending) return;
            clearTimeout(pending.timer);
            this.pendingCalls.delete(callId);
            this.sendWs(pending.ws, {
              type: "tool_cancel",
              callId,
              reason: "Turn cancelled",
            });
            resolve({
              origin: "browser",
              result: { ok: false, kind: "cancelled", error: "Turn cancelled" },
              durationMs: Date.now() - startedAt,
            });
          };
          signal.addEventListener("abort", onAbort, { once: true });
          cleanupAbort = () => signal.removeEventListener("abort", onAbort);
        }

        this.pendingCalls.set(callId, {
          callId,
          projectId,
          ws: activeClient.ws,
          toolName,
          args,
          startedAt,
          rehearsing: false,
          timer,
          cleanupAbort,
          resolve,
        });

        const sent = this.sendWs(activeClient.ws, {
          type: "tool_invoke",
          callId,
          toolName,
          args,
        });

        if (!sent) {
          clearTimeout(timer);
          cleanupAbort?.();
          this.pendingCalls.delete(callId);
          void this.invokeHeadlessOrExtra(projectId, toolName, args, signal)
            .then((result) =>
              resolve({
                origin: "headless",
                result,
                durationMs: Date.now() - startedAt,
              }),
            )
            .catch((err) =>
              resolve({
                origin: "headless",
                result: {
                  ok: false,
                  kind: "failed",
                  error: err instanceof Error ? err.message : String(err),
                },
                durationMs: Date.now() - startedAt,
              }),
            );
        }
      });
    }

    try {
      const result = await this.invokeHeadlessOrExtra(projectId, toolName, args, signal);
      return {
        origin: "headless",
        result,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      return {
        origin: "headless",
        result: {
          ok: false,
          kind: "failed",
          error: err instanceof Error ? err.message : String(err),
        },
        durationMs: Date.now() - startedAt,
      };
    }
  }

  shutdown(): void {
    for (const [callId, pending] of this.pendingCalls.entries()) {
      clearTimeout(pending.timer);
      pending.cleanupAbort?.();
      this.pendingCalls.delete(callId);
      pending.resolve({
        origin: "browser",
        result: { ok: false, kind: "cancelled", error: "Server shutting down" },
        durationMs: Date.now() - pending.startedAt,
      });
    }
    for (const [callId, gate] of this.pendingMutationGates.entries()) {
      clearTimeout(gate.timer);
      gate.cleanupAbort?.();
      this.pendingMutationGates.delete(callId);
      gate.resolve({
        approved: false,
        declined: false,
        kind: "cancelled",
        error: "Server shutting down",
      });
    }
    this.clientsByProject.clear();
    this.statusListeners.clear();
  }
}
