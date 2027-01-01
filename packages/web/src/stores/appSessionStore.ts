import { useMemo } from "react";
import type {
  ActiveAppViewContext,
  AgentProviderId,
  AgentStreamEvent,
  AgentTurn,
  AppTurnActionSummary,
  ChatSession,
  ContextMention,
  DispatchedSubtaskTelemetry,
  PermissionDecision,
  PermissionMode,
  PermissionRequestPayload,
  QueuedTurnItem,
  ThinkingEffort,
  TurnUsage,
} from "@cut/shared";
import { create } from "zustand";
import { api } from "../lib/api";
import { getLocale, L, localizePermissionDescription, localizeServerError } from "../lib/i18n";
import { revertOptimisticPatch } from "../lib/optimisticPatch";
import { SessionSocketConnection } from "../lib/sessionSocket";
import { useBrandKitStore } from "./brandKitStore";
import { useLibraryStore } from "./libraryStore";
import { useProjectStore } from "./projectStore";
import { hasTurnEnd, mergeStreamEvents, revertPermissionDecision } from "./sessionStore";

export interface AppSessionState {
  initialized: boolean;
  initializing: boolean;
  sessions: ChatSession[];
  activeSessionId: string | null;
  turns: AgentTurn[];
  events: AgentStreamEvent[];
  lastSeq: number;
  queue: QueuedTurnItem[];
  pendingPermissions: PermissionRequestPayload[];
  liveSubtasks: Record<string, DispatchedSubtaskTelemetry>;
  wsConnected: boolean;
  loadingHistory: boolean;
  sending: boolean;
  error: string | null;
  composerDraftInsert: string | null;
  pendingComposerMentions: ContextMention[];

  ensureInitialized: () => Promise<void>;
  refreshAppSessions: () => Promise<void>;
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
      appViewContext?: ActiveAppViewContext | null;
    },
    /** Resolves to false when the message was not accepted, so callers can keep the text. */
  ) => Promise<boolean>;
  cancelActiveTurn: () => Promise<void>;
  undoTurn: (turnId: string) => Promise<void>;
  resolvePermission: (requestId: string, decision: PermissionDecision) => Promise<void>;
  resolveChildSubtaskPermission: (
    childSessionId: string,
    requestId: string,
    decision: PermissionDecision,
  ) => Promise<void>;
  requestComposerDraftInsert: (text: string) => void;
  consumeComposerDraftInsert: () => void;
  queueComposerMentions: (mentions: ContextMention[]) => void;
  consumeComposerMentions: () => ContextMention[];
  clearThreadView: () => void;
  clearError: () => void;
  teardownOnLogout: () => void;
}

function subtaskKey(
  t: Pick<DispatchedSubtaskTelemetry, "dispatchId" | "childTurnId" | "childSessionId" | "projectId">,
): string {
  if (t.dispatchId) {
    return `disp:${t.dispatchId}`;
  }
  return `${t.childSessionId}:${t.projectId}:${t.childTurnId.startsWith("pending_") ? "head" : t.childTurnId}`;
}

function extractSubtasksFromEvents(
  events: readonly AgentStreamEvent[],
): Record<string, DispatchedSubtaskTelemetry> {
  const map: Record<string, DispatchedSubtaskTelemetry> = {};
  for (const ev of events) {
    if (ev.type !== "subtask_progress") continue;
    const p = ev.payload as unknown as DispatchedSubtaskTelemetry;
    if (!p || typeof p.projectId !== "string" || typeof p.childSessionId !== "string") continue;
    if (!p.dispatchId) {
      const pendingKey = `${p.childSessionId}:${p.projectId}:head`;
      if (!String(p.childTurnId ?? "").startsWith("pending_") && pendingKey in map) {
        delete map[pendingKey];
      }
    }
    map[subtaskKey(p)] = p;
  }
  return map;
}

function refreshGlobalStoresAfterAppMutation(): void {
  void useProjectStore.getState().loadProjects();
  void useBrandKitStore.getState().loadGlobalKits();
  void useLibraryStore.getState().refreshAll();
}

export function applyAppStreamEvents(
  state: AppSessionState,
  incoming: AgentStreamEvent[],
): Partial<AppSessionState> {
  const { events, lastSeq } = mergeStreamEvents(state.events, incoming);
  let turns = state.turns;
  let sessions = state.sessions;
  let queue = state.queue;
  let pendingPermissions = state.pendingPermissions;
  let liveSubtasks = state.liveSubtasks;
  const sessionId = state.activeSessionId;

  const setSessionRunning = (isRunning: boolean) => {
    if (!sessionId) return;
    sessions = sessions.map((s) => (s.id === sessionId ? { ...s, isRunning } : s));
  };

  for (const event of incoming) {
    switch (event.type) {
      case "turn_started": {
        setSessionRunning(true);
        const turnId = event.turnId ?? (event.payload.turnId as string | undefined);
        if (turnId && !turns.some((t) => t.id === turnId)) {
          const prompt = typeof event.payload.prompt === "string" ? event.payload.prompt : "";
          const agentId =
            (event.payload.agentId as AgentProviderId | undefined) ??
            state.sessions.find((s) => s.id === state.activeSessionId)?.agentId ??
            "sandbox";
          const model = typeof event.payload.model === "string" ? event.payload.model : null;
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
            pendingEdits: [],
            mentions,
            agentId,
            model,
            createdAt: event.createdAt,
          };
          turns = [...turns, newTurn];
        }
        break;
      }

      case "app_turn_summary": {
        const turnId = event.turnId ?? (event.payload.turnId as string | undefined);
        const summary = (event.payload.summary ?? event.payload) as AppTurnActionSummary | undefined;
        if (turnId && summary && typeof summary.totalActions === "number") {
          turns = turns.map((t) => (t.id === turnId ? { ...t, appSummary: summary } : t));
        }
        break;
      }

      case "subtask_progress": {
        const p = event.payload as unknown as DispatchedSubtaskTelemetry;
        if (p && typeof p.projectId === "string" && typeof p.childSessionId === "string") {
          const next = { ...liveSubtasks };
          if (!p.dispatchId) {
            const pendingKey = `${p.childSessionId}:${p.projectId}:head`;
            if (!String(p.childTurnId ?? "").startsWith("pending_") && pendingKey in next) {
              delete next[pendingKey];
            }
          }
          next[subtaskKey(p)] = p;
          liveSubtasks = next;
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
                  appSummary:
                    (event.payload.appSummary as AppTurnActionSummary | undefined) ?? t.appSummary,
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
              ? {
                  ...t,
                  status: "failed",
                  error: errMsg,
                  seqEnd: event.seq,
                  completedAt: event.createdAt,
                  appSummary:
                    (event.payload.appSummary as AppTurnActionSummary | undefined) ?? t.appSummary,
                }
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
              ? {
                  ...t,
                  status: "cancelled",
                  seqEnd: event.seq,
                  completedAt: event.createdAt,
                  appSummary:
                    (event.payload.appSummary as AppTurnActionSummary | undefined) ?? t.appSummary,
                }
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
        const updatedSummary = event.payload.summary as AppTurnActionSummary | undefined;
        turns = turns.map((t) =>
          ids.has(t.id)
            ? {
                ...t,
                status: "rolled_back",
                appSummary: updatedSummary ?? (t.appSummary ? { ...t.appSummary, rolledBack: true } : null),
              }
            : t,
        );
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
  }

  return { events, lastSeq, turns, sessions, queue, pendingPermissions, liveSubtasks };
}

let initInFlight: Promise<void> | null = null;
let createSessionInFlight: Promise<ChatSession | null> | null = null;
// Bumped on logout so requests started before it cannot repopulate the store or reopen the socket.
let authEpoch = 0;
// Identifies the send that owns `sending`, so one left behind by a session switch cannot clear it.
let sendToken = 0;

const appSessionSocket = new SessionSocketConnection({
  getLastSeq: () => useAppSessionStore.getState().lastSeq,
  onConnectionChange: (wsConnected) => useAppSessionStore.setState({ wsConnected }),
  onEvents: (sessionId, events) => {
    useAppSessionStore.setState((s) => applyAppStreamEvents(s, events));
    if (hasTurnEnd(events) || events.some((e) => e.type === "turn_rolled_back")) {
      refreshGlobalStoresAfterAppMutation();
      void useProjectStore.getState().loadSkills();
      void api
        .getSessionHistory(sessionId, Math.max(0, useAppSessionStore.getState().lastSeq - 30))
        .then((hist) => {
          if (useAppSessionStore.getState().activeSessionId !== sessionId) return;
          useAppSessionStore.setState((s) => ({
            turns: hist.turns,
            queue: hist.queue,
            sessions: s.sessions.map((sess) =>
              sess.id === hist.session.id ? hist.session : sess,
            ),
          }));
        })
        .catch(() => undefined);
    } else if (
      events.some((e) => e.type === "subtask_progress" && e.payload.status === "completed")
    ) {
      void useProjectStore.getState().loadProjects();
    }
  },
  onMessage: (sessionId, msg) => {
    if (msg.type === "replay_end") {
      useAppSessionStore.setState((s) => ({
        queue: msg.queue,
        sessions: s.sessions.map((sess) =>
          sess.id === sessionId ? { ...sess, isRunning: msg.isRunning } : sess,
        ),
      }));
    }
  },
});

export const useAppSessionStore = create<AppSessionState>((set, get) => ({
  initialized: false,
  initializing: false,
  sessions: [],
  activeSessionId: null,
  turns: [],
  events: [],
  lastSeq: 0,
  queue: [],
  pendingPermissions: [],
  liveSubtasks: {},
  wsConnected: false,
  loadingHistory: false,
  sending: false,
  error: null,
  composerDraftInsert: null,
  pendingComposerMentions: [],

  ensureInitialized: async () => {
    if (get().initialized && get().activeSessionId) return;
    if (initInFlight) return initInFlight;

    const epoch = authEpoch;
    const run = (async () => {
      set({ initializing: true, error: null });
      try {
        const { sessions } = await api.listAppSessions(true);
        if (epoch !== authEpoch) return;
        const active = sessions[0] ?? null;
        set({
          sessions,
          initialized: true,
          initializing: false,
        });
        if (active) {
          await get().selectSession(active.id);
        }
      } catch (err) {
        if (epoch !== authEpoch) return;
        const loc = getLocale();
        set({
          initializing: false,
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "初始化总制片会话失败", "Failed to initialize App Producer session"),
        });
      } finally {
        if (epoch === authEpoch) initInFlight = null;
      }
    })();
    initInFlight = run;

    return run;
  },

  refreshAppSessions: async () => {
    const epoch = authEpoch;
    try {
      const { sessions } = await api.listAppSessions(false);
      if (epoch !== authEpoch) return;
      set({ sessions });
    } catch {
      // ignore transient network errors
    }
  },

  selectSession: async (sessionId: string) => {
    appSessionSocket.teardown();
    sendToken += 1;
    set({
      activeSessionId: sessionId,
      turns: [],
      events: [],
      lastSeq: 0,
      queue: [],
      pendingPermissions: [],
      liveSubtasks: {},
      wsConnected: false,
      loadingHistory: true,
      sending: false,
      error: null,
    });

    try {
      const hist = await api.getSessionHistory(sessionId, 0);
      if (get().activeSessionId !== sessionId) return;

      const { events, lastSeq } = mergeStreamEvents([], hist.events);
      const liveSubtasks = extractSubtasksFromEvents(events);
      set((s) => ({
        turns: hist.turns,
        events,
        lastSeq,
        queue: hist.queue,
        pendingPermissions: hist.pendingPermissions,
        liveSubtasks,
        sessions: s.sessions.some((sess) => sess.id === hist.session.id)
          ? s.sessions.map((sess) => (sess.id === hist.session.id ? hist.session : sess))
          : [hist.session, ...s.sessions],
        loadingHistory: false,
      }));

      appSessionSocket.connect(sessionId, lastSeq);
    } catch (err) {
      if (get().activeSessionId === sessionId) {
        const loc = getLocale();
        set({
          loadingHistory: false,
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "加载总制片历史记录失败", "Failed to load App Producer history"),
        });
      }
    }
  },

  createNewSession: async () => {
    // A double click must not create two sessions
    if (createSessionInFlight) return createSessionInFlight;

    const epoch = authEpoch;
    const run = (async (): Promise<ChatSession | null> => {
      const current = get().sessions.find((s) => s.id === get().activeSessionId);
      try {
        const { session } = await api.createAppSession({
          title: `总制片会话 ${get().sessions.length + 1}`,
          agentId: current?.agentId,
          model: current?.model,
          permissionMode: current?.permissionMode,
          thinkingEffort: current?.thinkingEffort,
          activeSkills: current?.activeSkills,
        });
        if (epoch !== authEpoch) return null;
        set((s) => ({ sessions: [session, ...s.sessions.filter((x) => x.id !== session.id)] }));
        await get().selectSession(session.id);
        return session;
      } catch (err) {
        if (epoch !== authEpoch) return null;
        const loc = getLocale();
        set({
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "新建总制片会话失败", "Failed to create App Producer session"),
        });
        return null;
      }
    })();
    createSessionInFlight = run;
    try {
      return await run;
    } finally {
      if (createSessionInFlight === run) createSessionInFlight = null;
    }
  },

  updateActiveSessionConfig: async (patch) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    const before = get().sessions.find((s) => s.id === sessionId);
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
      set((s) => ({
        sessions: before
          ? s.sessions.map((sess) =>
              sess.id === sessionId ? revertOptimisticPatch(sess, before, patch) : sess,
            )
          : s.sessions,
        ...(s.activeSessionId === sessionId
          ? {
              error:
                err instanceof Error
                  ? localizeServerError(err.message, loc)
                  : L(loc, "更新总制片配置失败", "Failed to update App Producer settings"),
            }
          : {}),
      }));
    }
  },

  sendMessage: async (prompt, options) => {
    if (!get().activeSessionId) {
      await get().ensureInitialized();
    }
    const sessionId = get().activeSessionId;
    if (!sessionId || get().sending) return false;

    const activeSess = get().sessions.find((s) => s.id === sessionId);
    const mode = options?.mode ?? (activeSess?.isRunning ? "steer" : "send");

    const token = ++sendToken;
    set({ sending: true, error: null });
    try {
      if (mode === "steer") {
        await api.steerSession(sessionId, {
          prompt,
          mode: "steer",
          mentions: options?.mentions,
          appViewContext: options?.appViewContext ?? null,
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
          mentions: options?.mentions,
          appViewContext: options?.appViewContext ?? null,
          agentId: activeSess?.agentId,
          model: activeSess?.model,
          permissionMode: activeSess?.permissionMode,
          thinkingEffort: activeSess?.thinkingEffort,
          activeSkills: activeSess?.activeSkills,
        });
        const stillActive = get().activeSessionId === sessionId;
        if (stillActive && res.queue) {
          set({ queue: res.queue });
        }
        if (stillActive && res.turn) {
          set((s) => ({
            turns: s.turns.some((t) => t.id === res.turn!.id) ? s.turns : [...s.turns, res.turn!],
          }));
        }
      }
      if (token === sendToken) set({ sending: false });
      return true;
    } catch (err) {
      const loc = getLocale();
      if (token === sendToken) {
        set({
          sending: false,
          error:
            err instanceof Error
              ? localizeServerError(err.message, loc)
              : L(loc, "发送总制片指令失败", "Failed to send App Producer message"),
        });
      }
      return false;
    }
  },

  cancelActiveTurn: async () => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      await api.cancelSession(sessionId);
    } catch (err) {
      if (get().activeSessionId !== sessionId) return;
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "取消总制片轮次失败", "Failed to cancel App Producer turn"),
      });
    }
  },

  undoTurn: async (turnId: string) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    try {
      const res = await api.undoTurn(sessionId, turnId);
      refreshGlobalStoresAfterAppMutation();
      if (get().activeSessionId !== sessionId) return;
      if (res.turns) {
        set({ turns: res.turns });
      } else {
        const hist = await api.getSessionHistory(sessionId, 0);
        if (get().activeSessionId !== sessionId) return;
        set({ turns: hist.turns });
      }
    } catch (err) {
      if (get().activeSessionId !== sessionId) return;
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "回退此轮操作失败", "Failed to undo turn actions"),
      });
    }
  },

  resolvePermission: async (requestId: string, decision: PermissionDecision) => {
    const sessionId = get().activeSessionId;
    if (!sessionId) return;
    const before = get().pendingPermissions.find((p) => p.requestId === requestId);
    set((s) => ({
      pendingPermissions: s.pendingPermissions.map((p) =>
        p.requestId === requestId ? { ...p, status: decision, resolvedAt: Date.now() } : p,
      ),
    }));
    try {
      await api.resolvePermission(sessionId, requestId, decision);
    } catch (err) {
      if (get().activeSessionId !== sessionId) return;
      const loc = getLocale();
      set((s) => ({
        pendingPermissions: revertPermissionDecision(s.pendingPermissions, before, decision, err),
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "提交权限审批失败", "Failed to submit permission decision"),
      }));
    }
  },

  resolveChildSubtaskPermission: async (
    childSessionId: string,
    requestId: string,
    decision: PermissionDecision,
  ) => {
    try {
      await api.resolvePermission(childSessionId, requestId, decision);
    } catch (err) {
      const loc = getLocale();
      set({
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "提交子项目权限审批失败", "Failed to resolve child project permission"),
      });
    }
  },

  requestComposerDraftInsert: (text) => set({ composerDraftInsert: text }),
  consumeComposerDraftInsert: () => set({ composerDraftInsert: null }),
  queueComposerMentions: (mentions) =>
    set((s) => ({
      pendingComposerMentions: [...s.pendingComposerMentions, ...mentions],
    })),
  consumeComposerMentions: () => {
    const items = get().pendingComposerMentions;
    if (items.length > 0) set({ pendingComposerMentions: [] });
    return items;
  },

  clearThreadView: () => {
    void get().createNewSession();
  },

  clearError: () => set({ error: null }),

  teardownOnLogout: () => {
    authEpoch += 1;
    sendToken += 1;
    appSessionSocket.teardown();
    initInFlight = null;
    createSessionInFlight = null;
    set({
      initialized: false,
      initializing: false,
      sessions: [],
      activeSessionId: null,
      turns: [],
      events: [],
      lastSeq: 0,
      queue: [],
      pendingPermissions: [],
      liveSubtasks: {},
      wsConnected: false,
      loadingHistory: false,
      sending: false,
      error: null,
    });
  },
}));

export function useAppAgentActivity() {
  const sessions = useAppSessionStore((s) => s.sessions);
  const activeSessionId = useAppSessionStore((s) => s.activeSessionId);
  const pendingPermissions = useAppSessionStore((s) => s.pendingPermissions);
  const liveSubtasks = useAppSessionStore((s) => s.liveSubtasks);

  return useMemo(() => {
    const activeSess = sessions.find((s) => s.id === activeSessionId) ?? null;
    const isRunning = activeSess?.isRunning ?? false;
    let runningSubtaskCount = 0;
    let subtaskWaitingPermissionCount = 0;
    for (const sub of Object.values(liveSubtasks)) {
      if (
        sub.status === "running" ||
        sub.status === "queued" ||
        sub.status === "waiting_permission"
      ) {
        runningSubtaskCount += 1;
      }
      if (sub.status === "waiting_permission") {
        subtaskWaitingPermissionCount += 1;
      }
    }
    const appPendingPermCount = pendingPermissions.filter((p) => p.status === "pending").length;
    const waitingPermissionCount = appPendingPermCount + subtaskWaitingPermissionCount;
    const totalActiveCount = (isRunning ? 1 : 0) + runningSubtaskCount;

    return {
      isRunning,
      runningSubtaskCount,
      waitingPermissionCount,
      totalActiveCount,
      isBusy: isRunning || runningSubtaskCount > 0,
      needsApproval: waitingPermissionCount > 0,
    };
  }, [sessions, activeSessionId, pendingPermissions, liveSubtasks]);
}
