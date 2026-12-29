import type {
  AgentProviderId,
  AgentStatusInfo,
  AgentStreamEvent,
  AgentTurn,
  ChatSession,
  ContextMention,
  McpBridgeStatus,
  PendingVideoEdit,
  PermissionDecision,
  PermissionMode,
  PermissionRequestPayload,
  QueuedTurnItem,
  SessionServerWsMessage,
  SnapshotDiffSummary,
  ThinkingEffort,
  TurnUsage,
} from "@cut/shared";
import { create } from "zustand";
import { api, type CreatePendingEditInput } from "../lib/api";
import { getLocale, L, localizePermissionDescription, localizeServerError } from "../lib/i18n";
import { SessionSocketConnection } from "../lib/sessionSocket";
import { useProjectStore } from "./projectStore";

const pendingNoteTimers = new Map<string, ReturnType<typeof setTimeout>>();

function cancelPendingNoteTimer(editId: string): void {
  const timer = pendingNoteTimers.get(editId);
  if (timer) {
    clearTimeout(timer);
    pendingNoteTimers.delete(editId);
  }
}

function clearAllPendingNoteTimers(): void {
  for (const timer of pendingNoteTimers.values()) {
    clearTimeout(timer);
  }
  pendingNoteTimers.clear();
}

interface SessionState {
  projectId: string | null;
  agents: AgentStatusInfo[];
  loadingAgents: boolean;
  sessions: ChatSession[];
  activeSessionId: string | null;
  turns: AgentTurn[];
  events: AgentStreamEvent[];
  lastSeq: number;
  queue: QueuedTurnItem[];
  pendingPermissions: PermissionRequestPayload[];
  pendingEdits: PendingVideoEdit[];
  mcpStatus: McpBridgeStatus | null;
  wsConnected: boolean;
  loadingHistory: boolean;
  sending: boolean;
  error: string | null;

  // Actions
  loadAgentsStatus: (refresh?: boolean) => Promise<AgentStatusInfo[]>;
  openProjectWorkspace: (projectId: string) => Promise<void>;
  refreshProjectSessions: (targetProjectId?: string) => Promise<void>;
  closeProjectWorkspace: () => void;
  selectSession: (sessionId: string) => Promise<void>;
  createNewSession: () => Promise<ChatSession | null>;
  updateActiveSessionConfig: (
    patch: Partial<{
      agentId: AgentProviderId;
      model: string;
      permissionMode: PermissionMode;
      thinkingEffort: ThinkingEffort;
      activeSkills: string[];
      title: string;
    }>,
  ) => Promise<void>;
  sendMessage: (
    prompt: string,
    options?: {
      mode?: "send" | "steer" | "queue";
      mentions?: ContextMention[];
      includePendingEdits?: boolean;
    },
  ) => Promise<void>;
  cancelActiveTurn: () => Promise<void>;
  undoTurn: (turnId: string) => Promise<void>;
  resolvePermission: (requestId: string, decision: PermissionDecision) => Promise<void>;

  // Pending video edits
  loadPendingEdits: (projectId: string) => Promise<void>;
  addPendingEdit: (input: CreatePendingEditInput) => Promise<PendingVideoEdit | null>;
  updatePendingEditNote: (editId: string, note: string) => Promise<void>;
  flushPendingEditNote: (editId: string) => Promise<void>;
  removePendingEdit: (editId: string) => Promise<void>;
  clearPendingEdits: () => Promise<void>;

  // Local slash commands
  clearThreadView: () => void;
  clearError: () => void;
}

export function mergeStreamEvents(
  existing: AgentStreamEvent[],
  incoming: AgentStreamEvent[],
): { events: AgentStreamEvent[]; lastSeq: number } {
  if (incoming.length === 0) {
    const lastSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0;
    return { events: existing, lastSeq };
  }
  const map = new Map<number, AgentStreamEvent>();
  for (const ev of existing) map.set(ev.seq, ev);
  for (const ev of incoming) map.set(ev.seq, ev);
  const merged = Array.from(map.values()).sort((a, b) => a.seq - b.seq);
  const lastSeq = merged.length > 0 ? merged[merged.length - 1]!.seq : 0;
  return { events: merged, lastSeq };
}

function applyStreamEventToState(state: SessionState, event: AgentStreamEvent): Partial<SessionState> {
  const { events, lastSeq } = mergeStreamEvents(state.events, [event]);
  let turns = state.turns;
  let sessions = state.sessions;
  let queue = state.queue;
  let pendingPermissions = state.pendingPermissions;
  const sessionId = state.activeSessionId;

  const setSessionRunning = (isRunning: boolean) => {
    if (!sessionId) return;
    sessions = sessions.map((s) => (s.id === sessionId ? { ...s, isRunning } : s));
  };

  switch (event.type) {
    case "turn_started": {
      setSessionRunning(true);
      const turnId = event.turnId ?? (event.payload.turnId as string | undefined);
      if (turnId && !turns.some((t) => t.id === turnId)) {
        const prompt = typeof event.payload.prompt === "string" ? event.payload.prompt : "";
        const agentId =
          (event.payload.agentId as AgentProviderId | undefined) ??
          state.sessions.find((s) => s.id === state.activeSessionId)?.agentId ??
          state.agents[0]?.id ??
          "claude";
        const model = typeof event.payload.model === "string" ? event.payload.model : null;
        const pendingEdits = Array.isArray(event.payload.pendingEdits)
          ? (event.payload.pendingEdits as PendingVideoEdit[])
          : [];
        const mentions = Array.isArray(event.payload.mentions)
          ? (event.payload.mentions as ContextMention[])
          : [];
        const newTurn: AgentTurn = {
          id: turnId,
          sessionId: event.sessionId,
          seqStart: event.seq,
          seqEnd: null,
          status: "running",
          prompt,
          pendingEdits,
          mentions,
          agentId,
          model,
          createdAt: event.createdAt,
        };
        turns = [...turns, newTurn];
      }
      break;
    }

    case "turn_diff": {
      const turnId = event.turnId;
      const diff = (event.payload.diffSummary ?? event.payload) as SnapshotDiffSummary | undefined;
      if (turnId && diff && Array.isArray(diff.files)) {
        turns = turns.map((t) => (t.id === turnId ? { ...t, diffSummary: diff } : t));
      }
      break;
    }

    case "usage": {
      const turnId = event.turnId;
      const usage = (event.payload.usage ?? event.payload) as TurnUsage | undefined;
      if (turnId && usage) {
        turns = turns.map((t) => (t.id === turnId ? { ...t, usage } : t));
      }
      break;
    }

    case "turn_completed": {
      setSessionRunning(false);
      const turnId = event.turnId;
      if (turnId) {
        turns = turns.map((t) =>
          t.id === turnId
            ? {
                ...t,
                status: "completed",
                seqEnd: event.seq,
                completedAt: event.createdAt,
                preSnapshotOid:
                  typeof event.payload.preSnapshotOid === "string"
                    ? event.payload.preSnapshotOid
                    : t.preSnapshotOid,
                postSnapshotOid:
                  typeof event.payload.postSnapshotOid === "string"
                    ? event.payload.postSnapshotOid
                    : t.postSnapshotOid,
                diffSummary:
                  (event.payload.diffSummary as SnapshotDiffSummary | undefined) ?? t.diffSummary,
                usage: (event.payload.usage as TurnUsage | undefined) ?? t.usage,
              }
            : t,
        );
      }
      break;
    }

    case "turn_failed": {
      setSessionRunning(false);
      const turnId = event.turnId;
      const loc = getLocale();
      const errMsg =
        typeof event.payload.error === "string" && event.payload.error.trim()
          ? localizeServerError(event.payload.error, loc)
          : L(loc, "本轮执行失败", "Turn failed");
      if (turnId) {
        turns = turns.map((t) =>
          t.id === turnId
            ? { ...t, status: "failed", error: errMsg, seqEnd: event.seq, completedAt: event.createdAt }
            : t,
        );
      }
      break;
    }

    case "turn_cancelled": {
      setSessionRunning(false);
      const turnId = event.turnId;
      if (turnId) {
        turns = turns.map((t) =>
          t.id === turnId
            ? { ...t, status: "cancelled", seqEnd: event.seq, completedAt: event.createdAt }
            : t,
        );
      }
      break;
    }

    case "turn_rolled_back": {
      const ids = Array.isArray(event.payload.rolledBackTurnIds)
        ? new Set(event.payload.rolledBackTurnIds as string[])
        : event.turnId
          ? new Set([event.turnId])
          : new Set<string>();
      turns = turns.map((t) => (ids.has(t.id) ? { ...t, status: "rolled_back" } : t));
      break;
    }

    case "permission_request": {
      const req: PermissionRequestPayload = {
        requestId: String(event.payload.requestId ?? ""),
        turnId: event.turnId ?? String(event.payload.turnId ?? ""),
        toolName: String(event.payload.toolName ?? "tool"),
        command: typeof event.payload.command === "string" ? event.payload.command : undefined,
        filePath: typeof event.payload.filePath === "string" ? event.payload.filePath : undefined,
        description: localizePermissionDescription(
          typeof event.payload.description === "string" ? event.payload.description : undefined,
          getLocale(),
        ),
        riskLevel: event.payload.riskLevel === "high" ? "high" : "medium",
        status: "pending",
      };
      if (req.requestId && !pendingPermissions.some((p) => p.requestId === req.requestId)) {
        pendingPermissions = [...pendingPermissions, req];
      }
      break;
    }

    case "permission_resolved": {
      const requestId = String(event.payload.requestId ?? "");
      const decision = event.payload.decision as PermissionDecision | undefined;
      if (requestId && decision) {
        pendingPermissions = pendingPermissions.map((p) =>
          p.requestId === requestId ? { ...p, status: decision, resolvedAt: event.createdAt } : p,
        );
      }
      break;
    }

    case "queue_updated": {
      if (Array.isArray(event.payload.queue)) {
        queue = event.payload.queue as QueuedTurnItem[];
      }
      break;
    }
  }

  return { events, lastSeq, turns, sessions, queue, pendingPermissions };
}

const projectSessionSocket = new SessionSocketConnection({
  getLastSeq: () => useSessionStore.getState().lastSeq,
  onConnectionChange: (wsConnected) => useSessionStore.setState({ wsConnected }),
  onMessage: (sessionId, msg) => {
    if (msg.type === "event") {
      useSessionStore.setState((s) => applyStreamEventToState(s, msg.event));
      if (
        msg.event.type === "turn_completed" ||
        msg.event.type === "turn_failed" ||
        msg.event.type === "turn_cancelled"
      ) {
        void useProjectStore.getState().loadSkills();
        void api
          .getSessionHistory(sessionId, Math.max(0, useSessionStore.getState().lastSeq - 20))
          .then((hist) => {
            if (useSessionStore.getState().activeSessionId !== sessionId) return;
            useSessionStore.setState((s) => ({
              turns: hist.turns,
              queue: hist.queue,
              sessions: s.sessions.map((sess) =>
                sess.id === hist.session.id ? hist.session : sess,
              ),
            }));
          })
          .catch(() => undefined);
      }
    } else if (msg.type === "replay_end") {
      useSessionStore.setState((s) => ({
        queue: msg.queue,
        sessions: s.sessions.map((sess) =>
          sess.id === sessionId ? { ...sess, isRunning: msg.isRunning } : sess,
        ),
      }));
    } else if (msg.type === "mcp_status") {
      useSessionStore.setState({ mcpStatus: msg.status });
    }
  },
});

function teardownSessionSocket(): void {
  projectSessionSocket.teardown();
}

export const useSessionStore = create<SessionState>((set, get) => ({
  projectId: null,
  agents: [],
  loadingAgents: false,
  sessions: [],
  activeSessionId: null,
  turns: [],
  events: [],
  lastSeq: 0,
  queue: [],
  pendingPermissions: [],
  pendingEdits: [],
  mcpStatus: null,
  wsConnected: false,
  loadingHistory: false,
  sending: false,
  error: null,

  loadAgentsStatus: async (refresh = false) => {
    set({ loadingAgents: true });
    try {
      const { agents } = await api.getAgentsStatus(refresh);
      set({ agents, loadingAgents: false });
      return agents;
    } catch {
      set({ loadingAgents: false });
      return [];
    }
  },

  openProjectWorkspace: async (projectId: string) => {
    teardownSessionSocket();
    set({
      projectId,
      sessions: [],
      activeSessionId: null,
      turns: [],
      events: [],
      lastSeq: 0,
      queue: [],
      pendingPermissions: [],
      pendingEdits: [],
      mcpStatus: null,
      wsConnected: false,
      loadingHistory: true,
      error: null,
    });

    try {
      const [sessionsRes, editsRes, mcpRes] = await Promise.all([
        api.listProjectSessions(projectId),
        api.listPendingEdits(projectId).catch(() => ({ edits: [] })),
        api.getMcpStatus(projectId),
      ]);

      if (get().projectId !== projectId) return;

      let sessions = sessionsRes.sessions;
      if (sessions.length === 0) {
        const created = await api.createSession(projectId, { title: "Studio Session" });
        sessions = [created.session];
      }

      if (get().projectId !== projectId) return;

      const active = sessions[0]!;
      set({
        sessions,
        pendingEdits: editsRes.edits,
        mcpStatus: mcpRes,
      });

      await get().selectSession(active.id);
    } catch (err) {
      if (get().projectId === projectId) {
        const loc = getLocale();
        set({
          loadingHistory: false,
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "初始化对话会话失败", "Failed to initialize session"),
        });
      }
    }
  },

  refreshProjectSessions: async (targetProjectId?: string) => {
    const pid = targetProjectId ?? get().projectId;
    if (!pid || get().projectId !== pid) return;
    try {
      const { sessions } = await api.listProjectSessions(pid);
      if (get().projectId !== pid) return;
      set({ sessions });
    } catch {
      // ignore transient network errors
    }
  },

  closeProjectWorkspace: () => {
    clearAllPendingNoteTimers();
    teardownSessionSocket();
    set({
      projectId: null,
      sessions: [],
      activeSessionId: null,
      turns: [],
      events: [],
      lastSeq: 0,
      queue: [],
      pendingPermissions: [],
      pendingEdits: [],
      mcpStatus: null,
      wsConnected: false,
      loadingHistory: false,
    });
  },

  selectSession: async (sessionId: string) => {
    teardownSessionSocket();
    set({
      activeSessionId: sessionId,
      turns: [],
      events: [],
      lastSeq: 0,
      queue: [],
      pendingPermissions: [],
      loadingHistory: true,
      error: null,
    });

    try {
      const hist = await api.getSessionHistory(sessionId, 0);
      if (get().activeSessionId !== sessionId) return;

      const { events, lastSeq } = mergeStreamEvents([], hist.events);
      set((s) => ({
        turns: hist.turns,
        events,
        lastSeq,
        queue: hist.queue,
        pendingPermissions: hist.pendingPermissions,
        sessions: s.sessions.map((sess) => (sess.id === hist.session.id ? hist.session : sess)),
        loadingHistory: false,
      }));

      projectSessionSocket.connect(sessionId, lastSeq);
    } catch (err) {
      if (get().activeSessionId === sessionId) {
        const loc = getLocale();
        set({
          loadingHistory: false,
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "加载会话历史记录失败", "Failed to load session history"),
        });
      }
    }
  },

  createNewSession: async () => {
    const projectId = get().projectId;
    if (!projectId) return null;
    const current = get().sessions.find((s) => s.id === get().activeSessionId);
    const { session } = await api.createSession(projectId, {
      title: `Session ${get().sessions.length + 1}`,
      agentId: current?.agentId,
      model: current?.model,
      permissionMode: current?.permissionMode,
      thinkingEffort: current?.thinkingEffort,
      activeSkills: current?.activeSkills,
    });
    set((s) => ({ sessions: [session, ...s.sessions] }));
    await get().selectSession(session.id);
    return session;
  },

  updateActiveSessionConfig: async (patch) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    // Optimistically apply update
    set((s) => ({
      sessions: s.sessions.map((sess) => (sess.id === sessionId ? { ...sess, ...patch } : sess)),
    }));
    try {
      const { session } = await api.updateSession(sessionId, patch);
      set((s) => ({
        sessions: s.sessions.map((sess) => (sess.id === session.id ? session : sess)),
      }));
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "更新会话配置失败", "Failed to update session settings"),
      });
    }
  },

  sendMessage: async (prompt, options) => {
    const sessionId = get().activeSessionId;
    const projectId = get().projectId;
    if (!sessionId || !projectId) return;

    const activeSess = get().sessions.find((s) => s.id === sessionId);
    const pendingEdits = options?.includePendingEdits !== false ? get().pendingEdits : [];
    const pendingEditIds = pendingEdits.map((e) => e.id);
    const cancelledDirtyIds: string[] = [];
    if (pendingEditIds.length > 0) {
      for (const id of pendingEditIds) {
        if (pendingNoteTimers.has(id)) {
          cancelledDirtyIds.push(id);
          cancelPendingNoteTimer(id);
        }
      }
    }
    const mode = options?.mode ?? (activeSess?.isRunning ? "steer" : "send");

    set({ sending: true, error: null });
    try {
      if (mode === "steer") {
        await api.steerSession(sessionId, {
          prompt,
          mode: "steer",
          pendingEditIds,
          pendingEdits,
          mentions: options?.mentions,
          agentId: activeSess?.agentId,
          model: activeSess?.model,
          permissionMode: activeSess?.permissionMode,
          thinkingEffort: activeSess?.thinkingEffort,
          activeSkills: activeSess?.activeSkills,
        });
      } else {
        const res = await api.sendMessage(sessionId, {
          prompt,
          mode,
          pendingEditIds,
          pendingEdits,
          mentions: options?.mentions,
          agentId: activeSess?.agentId,
          model: activeSess?.model,
          permissionMode: activeSess?.permissionMode,
          thinkingEffort: activeSess?.thinkingEffort,
          activeSkills: activeSess?.activeSkills,
        });
        if (res.queue) {
          set({ queue: res.queue });
        }
        if (res.turn) {
          set((s) => ({
            turns: s.turns.some((t) => t.id === res.turn!.id) ? s.turns : [...s.turns, res.turn!],
          }));
        }
      }

      if (pendingEditIds.length > 0) {
        set((s) => ({
          pendingEdits: s.pendingEdits.filter((e) => !pendingEditIds.includes(e.id)),
        }));
      }
      set({ sending: false });
    } catch (err) {
      // If send failed after cancelling debounced PATCH timers, persist edited notes so nothing is lost on refresh
      for (const id of cancelledDirtyIds) {
        const latest = get().pendingEdits.find((e) => e.id === id);
        if (latest) {
          void api.updatePendingEdit(id, { note: latest.note }).catch(() => {});
        }
      }
      const loc = getLocale();
      set({
        sending: false,
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "发送消息失败", "Failed to send message"),
      });
    }
  },

  cancelActiveTurn: async () => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      await api.cancelSession(sessionId);
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "取消当前执行轮次失败", "Failed to cancel turn"),
      });
    }
  },

  undoTurn: async (turnId: string) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const res = await api.undoTurn(sessionId, turnId);
      if (res.turns) {
        set({ turns: res.turns });
      } else if (res.rolledBackTurnIds) {
        const ids = new Set(res.rolledBackTurnIds);
        set((s) => ({
          turns: s.turns.map((t) => (ids.has(t.id) ? { ...t, status: "rolled_back" } : t)),
        }));
      } else {
        const hist = await api.getSessionHistory(sessionId, 0);
        set({ turns: hist.turns });
      }
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "撤销本轮修改失败", "Undo failed"),
      });
    }
  },

  resolvePermission: async (requestId: string, decision: PermissionDecision) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    set((s) => ({
      pendingPermissions: s.pendingPermissions.map((p) =>
        p.requestId === requestId ? { ...p, status: decision, resolvedAt: Date.now() } : p,
      ),
    }));
    try {
      await api.resolvePermission(sessionId, requestId, decision);
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "提交权限审批结果失败", "Failed to submit permission decision"),
      });
    }
  },

  loadPendingEdits: async (projectId: string) => {
    try {
      const { edits } = await api.listPendingEdits(projectId);
      if (get().projectId === projectId) {
        set({ pendingEdits: edits });
      }
    } catch {
      // ignore
    }
  },

  addPendingEdit: async (input: CreatePendingEditInput) => {
    const projectId = get().projectId;
    if (!projectId) return null;
    try {
      const { edit } = await api.createPendingEdit(projectId, {
        ...input,
        sessionId: get().activeSessionId,
      });
      set((s) => ({ pendingEdits: [...s.pendingEdits, edit] }));
      return edit;
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "保存待发送编辑失败", "Failed to save pending edit"),
      });
      return null;
    }
  },

  updatePendingEditNote: async (editId: string, note: string) => {
    set((s) => ({
      pendingEdits: s.pendingEdits.map((e) => (e.id === editId ? { ...e, note } : e)),
    }));
    cancelPendingNoteTimer(editId);
    const timer = setTimeout(() => {
      pendingNoteTimers.delete(editId);
      const latest = get().pendingEdits.find((e) => e.id === editId);
      if (!latest) return;
      void api.updatePendingEdit(editId, { note: latest.note }).catch(() => {
        // ignore transient persistence failure
      });
    }, 220);
    pendingNoteTimers.set(editId, timer);
  },

  flushPendingEditNote: async (editId: string) => {
    if (!pendingNoteTimers.has(editId)) return;
    cancelPendingNoteTimer(editId);
    const latest = get().pendingEdits.find((e) => e.id === editId);
    if (!latest) return;
    try {
      await api.updatePendingEdit(editId, { note: latest.note });
    } catch {
      // ignore transient persistence failure
    }
  },

  removePendingEdit: async (editId: string) => {
    cancelPendingNoteTimer(editId);
    set((s) => ({
      pendingEdits: s.pendingEdits.filter((e) => e.id !== editId),
    }));
    try {
      await api.deletePendingEdit(editId);
    } catch {
      // ignore
    }
  },

  clearPendingEdits: async () => {
    const projectId = get().projectId;
    if (!projectId) return;
    clearAllPendingNoteTimers();
    set({ pendingEdits: [] });
    try {
      await api.clearPendingEdits(projectId);
    } catch {
      // ignore
    }
  },

  clearThreadView: () => {
    // Starts a fresh session so history remains safe in DB while giving a clean slate
    void get().createNewSession();
  },

  clearError: () => set({ error: null }),
}));
