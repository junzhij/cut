import {
  isKnownStudioTool,
  isStudioReadOnlyTool,
  isStudioRehearsalRequiredTool,
  type StudioMcpClientWsMessage,
  type StudioMcpServerWsMessage,
  type StudioMcpToolDefinition,
} from "@cut/shared";
import {
  readResizeCenterShift,
  usePlayerStore,
  usePreviewIframeStore,
  type ModelContextTool,
} from "@cut/studio";
import { useRehearsalStore } from "../stores/rehearsalStore";
import {
  buildRehearsalDescriptor,
  parseInspectTargetSnapshot,
  type RehearsalDescriptor,
} from "./rehearsalDescriptor";
import { buildAuthenticatedWsUrl } from "./ws";

export interface WebMcpBridgeSnapshot {
  installed: boolean;
  projectId: string | null;
  compositionPath: string | null;
  connected: boolean;
  registeredTools: string[];
  lastToolCallAt: number | null;
  lastToolName: string | null;
}

type Listener = () => void;

const registeredTools = new Map<string, ModelContextTool>();
const abortListeners = new Map<string, { signal: AbortSignal; fn: () => void }>();
const listeners = new Set<Listener>();
const cancelledCallIds = new Set<string>();

let installed = false;
let currentProjectId: string | null = null;
let currentCompositionPath: string | null = "index.html";
let activeWs: WebSocket | null = null;
let reconnectTimer: number | null = null;
let pingTimer: number | null = null;
let connectNonce = 0;
let cancelGeneration = 0;
let wsConnected = false;
let lastToolCallAt: number | null = null;
let lastToolName: string | null = null;

let cachedSnapshot: WebMcpBridgeSnapshot = {
  installed: false,
  projectId: null,
  compositionPath: "index.html",
  connected: false,
  registeredTools: [],
  lastToolCallAt: null,
  lastToolName: null,
};

function emitChange(): void {
  cachedSnapshot = {
    installed,
    projectId: currentProjectId,
    compositionPath: currentCompositionPath,
    connected: wsConnected,
    registeredTools: Array.from(registeredTools.keys()),
    lastToolCallAt,
    lastToolName,
  };
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore listener failures
    }
  }
}

export function subscribeWebMcpBridge(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getWebMcpBridgeSnapshot(): WebMcpBridgeSnapshot {
  return cachedSnapshot;
}

function sendMessage(msg: StudioMcpClientWsMessage): void {
  if (activeWs && activeWs.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify(msg));
  }
}

function syncRegisteredToolsToServer(): void {
  if (!currentProjectId) return;
  const toolDefinitions: StudioMcpToolDefinition[] = [];
  for (const [name, tool] of registeredTools.entries()) {
    if (isKnownStudioTool(name)) continue;
    toolDefinitions.push({
      name,
      title: tool.title ?? name,
      description: tool.description ?? `Custom Studio tool "${name}"`,
      readOnly: tool.annotations?.readOnlyHint === true,
      inputSchema:
        tool.inputSchema && typeof tool.inputSchema === "object"
          ? (tool.inputSchema as Record<string, unknown>)
          : { type: "object", properties: {} },
    });
  }
  sendMessage({
    type: "register_tools",
    projectId: currentProjectId,
    tools: Array.from(registeredTools.keys()),
    ...(toolDefinitions.length > 0 ? { toolDefinitions } : {}),
    compositionPath: currentCompositionPath,
    rehearsalMode: useRehearsalStore.getState().mode,
  });
}

useRehearsalStore.subscribe((state, previous) => {
  if (state.mode !== previous.mode) syncRegisteredToolsToServer();
});

function unregisterTool(name: string): void {
  const entry = abortListeners.get(name);
  if (entry) {
    entry.signal.removeEventListener("abort", entry.fn);
    abortListeners.delete(name);
  }
  if (registeredTools.delete(name)) {
    syncRegisteredToolsToServer();
    emitChange();
  }
}

function clearTimers(): void {
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer !== null) {
    window.clearInterval(pingTimer);
    pingTimer = null;
  }
}

function closeSocket(): void {
  connectNonce += 1;
  cancelGeneration += 1;
  clearTimers();
  cancelledCallIds.clear();
  useRehearsalStore.getState().resetAll();
  if (activeWs) {
    try {
      activeWs.close(1000, "Project switched");
    } catch {
      // ignore
    }
    activeWs = null;
  }
  if (wsConnected) {
    wsConnected = false;
    emitChange();
  }
}

async function connectSocket(projectId: string, expectedNonce: number): Promise<void> {
  try {
    const url = await buildAuthenticatedWsUrl(`/ws/studio-mcp/${encodeURIComponent(projectId)}`);
    if (connectNonce !== expectedNonce || currentProjectId !== projectId) return;

    const ws = new WebSocket(url);
    activeWs = ws;

    ws.onopen = () => {
      if (connectNonce !== expectedNonce || currentProjectId !== projectId) {
        ws.close(1000);
        return;
      }
      wsConnected = true;
      syncRegisteredToolsToServer();
      emitChange();

      pingTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          sendMessage({ type: "ping", ts: Date.now() });
        }
      }, 20_000);
    };

    ws.onmessage = (event) => {
      if (connectNonce !== expectedNonce) return;
      let msg: StudioMcpServerWsMessage | null = null;
      try {
        msg = JSON.parse(String(event.data)) as StudioMcpServerWsMessage;
      } catch {
        return;
      }
      if (!msg) return;

      if (msg.type === "tool_invoke") {
        void handleToolInvoke(msg.callId, msg.toolName, msg.args ?? {});
      } else if (msg.type === "server_telemetry_pulse") {
        useRehearsalStore.getState().pushTelemetryPulse({
          toolName: msg.toolName,
          kind: msg.kind,
          label: msg.label,
          time: msg.time,
          box: msg.box,
        });
      } else if (msg.type === "server_mutation_gate") {
        void handleServerMutationGate(msg.callId, msg.toolName, msg.args ?? {});
      } else if (msg.type === "server_mutation_finished") {
        useRehearsalStore.getState().finishActive(msg.callId, msg.outcome);
      } else if (msg.type === "tool_cancel") {
        if (msg.callId) {
          cancelledCallIds.add(msg.callId);
          window.setTimeout(() => cancelledCallIds.delete(msg.callId!), 10_000);
        } else {
          cancelGeneration += 1;
        }
        useRehearsalStore.getState().cancelCall(msg.callId);
      }
    };

    ws.onclose = () => {
      if (activeWs === ws) {
        activeWs = null;
      }
      clearTimers();
      // Server cancels any rehearsing browser calls on disconnect; clear local rehearsal overlays immediately
      // so the user can never accept an orphaned call after the server already aborted it.
      cancelGeneration += 1;
      cancelledCallIds.clear();
      useRehearsalStore.getState().resetAll();
      const wasConnected = wsConnected;
      wsConnected = false;
      if (wasConnected) emitChange();

      if (connectNonce === expectedNonce && currentProjectId === projectId) {
        reconnectTimer = window.setTimeout(() => {
          if (connectNonce === expectedNonce && currentProjectId === projectId) {
            void connectSocket(projectId, expectedNonce);
          }
        }, 1800);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  } catch {
    if (connectNonce === expectedNonce && currentProjectId === projectId) {
      reconnectTimer = window.setTimeout(() => {
        if (connectNonce === expectedNonce && currentProjectId === projectId) {
          void connectSocket(projectId, expectedNonce);
        }
      }, 2500);
    }
  }
}

async function inspectHandleSilently(handle: string): Promise<unknown> {
  const inspectTool = registeredTools.get("studio_inspect");
  if (!inspectTool) return null;
  const ac = new AbortController();
  try {
    return await inspectTool.execute({ handle }, { signal: ac.signal });
  } catch {
    return null;
  }
}

async function buildLiveDescriptor(
  toolName: string,
  args: Record<string, unknown>,
): Promise<RehearsalDescriptor> {
  let target = null;
  if (typeof args.handle === "string" && args.handle.trim()) {
    const inspected = await inspectHandleSilently(args.handle);
    target = parseInspectTargetSnapshot(args.handle, inspected);
    const { width, height } = args;
    if (
      target &&
      toolName === "studio_transform" &&
      typeof width === "number" &&
      typeof height === "number"
    ) {
      const shift = await readResizeCenterShift(
        usePreviewIframeStore.getState().iframe,
        args.handle,
        { width, height },
      ).catch(() => null);
      if (shift) target.resizeCenterShift = shift;
    }
  }
  const player = usePlayerStore.getState();
  return buildRehearsalDescriptor(toolName, args, target, {
    currentTime: player.currentTime,
    duration: player.duration || 10,
  });
}

async function handleServerMutationGate(
  callId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  lastToolCallAt = Date.now();
  lastToolName = toolName;
  emitChange();

  const rehearsalStore = useRehearsalStore.getState();
  sendMessage({
    type: "tool_rehearsing",
    callId,
    mode: rehearsalStore.mode,
    delayMs:
      rehearsalStore.mode === "turbo"
        ? Math.round(rehearsalStore.turboDelaySec * 1000)
        : undefined,
  });

  const myCancelGen = cancelGeneration;
  const descriptor = await buildLiveDescriptor(toolName, args);

  if (cancelledCallIds.has(callId) || cancelGeneration !== myCancelGen) {
    cancelledCallIds.delete(callId);
    sendMessage({ type: "server_mutation_decision", callId, decision: "cancel" });
    return;
  }

  const decision = await useRehearsalStore.getState().enqueueRehearsal({
    callId,
    toolName,
    args,
    descriptor,
    refreshDescriptor: async () => {
      if (cancelGeneration !== myCancelGen) return null;
      return buildLiveDescriptor(toolName, args);
    },
  });

  if (decision === "cancel") {
    sendMessage({ type: "server_mutation_decision", callId, decision: "cancel" });
    return;
  }
  if (decision === "decline") {
    useRehearsalStore.getState().finishActive(callId, "declined");
    sendMessage({ type: "server_mutation_decision", callId, decision: "decline" });
    return;
  }

  useRehearsalStore.getState().markActiveApplying(callId);
  sendMessage({ type: "server_mutation_decision", callId, decision: "accept" });
}

async function handleToolInvoke(
  callId: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<void> {
  const tool = registeredTools.get(toolName);
  if (!tool) {
    sendMessage({
      type: "tool_result",
      callId,
      ok: false,
      error: `Tool "${toolName}" is not registered in this Studio tab.`,
    });
    return;
  }

  lastToolCallAt = Date.now();
  lastToolName = toolName;
  emitChange();

  // Read-only inspection tools AND zero-write navigation/playback tools (studio_seek,
  // studio_select, studio_playback) execute at 0ms immediately with a non-blocking AI cursor pulse.
  const bypassRehearsal =
    isStudioReadOnlyTool(toolName) ||
    !isStudioRehearsalRequiredTool(toolName, args) ||
    tool.annotations?.readOnlyHint === true;

  if (bypassRehearsal) {
    const ac = new AbortController();
    try {
      const result = await tool.execute(args, { signal: ac.signal });
      const rehearsal = useRehearsalStore.getState();
      if (toolName === "studio_look") {
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "scan",
          label: "Scanning composition",
        });
      } else if (toolName === "studio_inspect") {
        const snap =
          typeof args.handle === "string" ? parseInspectTargetSnapshot(args.handle, result) : null;
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "inspect",
          label: snap ? `Inspecting ${snap.label}` : "Inspecting selection",
          box: snap?.box,
        });
      } else if (toolName === "studio_frame") {
        const t =
          typeof args.time === "number" && Number.isFinite(args.time)
            ? args.time
            : usePlayerStore.getState().currentTime;
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "capture",
          label: `Capturing frame @ ${t.toFixed(2)}s`,
          time: t,
        });
      } else if (toolName === "studio_seek") {
        const t =
          typeof args.time === "number" && Number.isFinite(args.time)
            ? args.time
            : usePlayerStore.getState().currentTime;
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "scan",
          label: `Seeking to ${t.toFixed(2)}s`,
          time: t,
        });
      } else if (toolName === "studio_select") {
        const rec =
          result && typeof result === "object" && !Array.isArray(result)
            ? (result as Record<string, unknown>)
            : null;
        const rawBox = rec && typeof rec.box === "object" && rec.box !== null
          ? (rec.box as { x?: number; y?: number; width?: number; height?: number })
          : null;
        const box =
          rawBox &&
          typeof rawBox.x === "number" &&
          typeof rawBox.y === "number" &&
          typeof rawBox.width === "number" &&
          typeof rawBox.height === "number"
            ? { x: rawBox.x, y: rawBox.y, width: rawBox.width, height: rawBox.height }
            : undefined;
        const label = typeof rec?.label === "string" ? rec.label : "element";
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "inspect",
          label: `Selected ${label}`,
          box,
        });
      } else if (toolName === "studio_playback") {
        const action = typeof args.action === "string" ? args.action : "play";
        rehearsal.pushTelemetryPulse({
          toolName,
          kind: "scan",
          label:
            action === "loop_range" && typeof args.inPoint === "number" && typeof args.outPoint === "number"
              ? `Playback: loop ${args.inPoint.toFixed(1)}s–${args.outPoint.toFixed(1)}s`
              : `Playback: ${action}`,
          time: typeof args.inPoint === "number" ? args.inPoint : usePlayerStore.getState().currentTime,
        });
      }
      sendMessage({
        type: "tool_result",
        callId,
        ok: true,
        result,
      });
    } catch (err) {
      sendMessage({
        type: "tool_result",
        callId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  // Mutating / interactive Studio tools enter the Rehearsal Preview Gate
  const rehearsalStore = useRehearsalStore.getState();
  sendMessage({
    type: "tool_rehearsing",
    callId,
    mode: rehearsalStore.mode,
    delayMs:
      rehearsalStore.mode === "turbo"
        ? Math.round(rehearsalStore.turboDelaySec * 1000)
        : undefined,
  });

  const myCancelGen = cancelGeneration;
  const descriptor = await buildLiveDescriptor(toolName, args);

  if (cancelledCallIds.has(callId) || cancelGeneration !== myCancelGen) {
    cancelledCallIds.delete(callId);
    sendMessage({
      type: "tool_result",
      callId,
      ok: false,
      result: { ok: false, kind: "cancelled", error: "Operation cancelled" },
      error: "Operation cancelled",
    });
    return;
  }

  const decision = await useRehearsalStore.getState().enqueueRehearsal({
    callId,
    toolName,
    args,
    descriptor,
    refreshDescriptor: async () => {
      if (cancelGeneration !== myCancelGen) return null;
      return buildLiveDescriptor(toolName, args);
    },
  });

  if (decision === "cancel") {
    sendMessage({
      type: "tool_result",
      callId,
      ok: false,
      result: { ok: false, kind: "cancelled", error: "Operation cancelled" },
      error: "Operation cancelled",
    });
    return;
  }

  if (decision === "decline") {
    useRehearsalStore.getState().finishActive(callId, "declined");
    const reason = `Operation '${toolName}' was declined by user during rehearsal preview.`;
    sendMessage({
      type: "tool_result",
      callId,
      ok: false,
      result: {
        ok: false,
        kind: "declined",
        declined: true,
        toolName,
        error: reason,
      },
      error: reason,
    });
    return;
  }

  useRehearsalStore.getState().markActiveApplying(callId);
  const ac = new AbortController();
  try {
    const result = await tool.execute(args, { signal: ac.signal });
    if (cancelGeneration !== myCancelGen) return;
    const toolOk = !(
      result &&
      typeof result === "object" &&
      !Array.isArray(result) &&
      (result as Record<string, unknown>).ok === false
    );
    useRehearsalStore.getState().finishActive(callId, toolOk ? "applied" : "error");
    sendMessage({
      type: "tool_result",
      callId,
      ok: true,
      result,
    });
  } catch (err) {
    if (cancelGeneration !== myCancelGen) return;
    useRehearsalStore.getState().finishActive(callId, "error");
    sendMessage({
      type: "tool_result",
      callId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Installs `document.modelContext` BEFORE `<StudioApp>` mounts so
 * `<StudioAgentTools />` registers all 12 `studio_*` tools with our bridge.
 */
export function installWebMcpShim(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;

  const modelContext = {
    async registerTool(
      tool: ModelContextTool,
      options?: { exposedTo?: string[]; signal?: AbortSignal },
    ): Promise<void> {
      if (options?.signal?.aborted) {
        throw new DOMException("Tool registration aborted", "AbortError");
      }
      if (registeredTools.has(tool.name)) {
        throw new DOMException(`Tool "${tool.name}" is already registered`, "InvalidStateError");
      }

      registeredTools.set(tool.name, tool);
      if (options?.signal) {
        const onAbort = () => unregisterTool(tool.name);
        options.signal.addEventListener("abort", onAbort, { once: true });
        abortListeners.set(tool.name, { signal: options.signal, fn: onAbort });
      }
      syncRegisteredToolsToServer();
      emitChange();
    },
  };

  try {
    Object.defineProperty(document, "modelContext", {
      value: modelContext,
      configurable: true,
      writable: true,
    });
  } catch {
    Reflect.set(document, "modelContext", modelContext);
  }

  emitChange();
}

export function setWebMcpProjectId(projectId: string | null): void {
  if (currentProjectId === projectId) return;
  closeSocket();
  currentProjectId = projectId;
  emitChange();

  if (projectId) {
    const nonce = ++connectNonce;
    void connectSocket(projectId, nonce);
  }
}

export function setWebMcpCompositionPath(compPath: string | null): void {
  if (currentCompositionPath === compPath) return;
  currentCompositionPath = compPath;
  syncRegisteredToolsToServer();
  emitChange();
}

/**
 * Executes a registered Studio WebMCP tool directly inside the browser tab
 * (used by `@` autocomplete and `+ Pin Selected Element`).
 */
export async function callLocalStudioTool<T = unknown>(
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<T | null> {
  const tool = registeredTools.get(toolName);
  if (!tool) return null;
  const ac = new AbortController();
  try {
    const res = await tool.execute(args, { signal: ac.signal });
    return res as T;
  } catch {
    return null;
  }
}
