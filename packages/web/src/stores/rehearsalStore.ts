import type { ToolRehearsalMode } from "@cut/shared";
import { create } from "zustand";
import type { RehearsalDescriptor, RehearsalTargetBox } from "../lib/rehearsalDescriptor";
import {
  broadcastRehearsalCommand,
  broadcastRehearsalConfig,
  broadcastRehearsalState,
  subscribeRehearsalSync,
  type RehearsalSyncSnapshot,
} from "../lib/windowSync";

export type RehearsalDecision = "accept" | "decline" | "cancel";

export interface RehearsalItem {
  callId: string;
  toolName: string;
  args: Record<string, unknown>;
  descriptor: RehearsalDescriptor;
  status: "queued" | "previewing" | "applying";
  enqueuedAt: number;
  isRemote?: boolean;
  refreshDescriptor?: () => Promise<RehearsalDescriptor | null>;
}

export interface RehearsalFeedback {
  id: string;
  callId: string;
  toolName: string;
  outcome: "applied" | "declined" | "error";
  descriptor: RehearsalDescriptor;
  at: number;
}

export interface CursorTelemetryPulse {
  id: string;
  toolName: string;
  kind: "scan" | "inspect" | "capture";
  label: string;
  box?: RehearsalTargetBox;
  time?: number;
  at: number;
}

export const REHEARSAL_MIN_DELAY_SEC = 0.5;
export const REHEARSAL_MAX_DELAY_SEC = 10.0;
export const REHEARSAL_DEFAULT_DELAY_SEC = 1.5;
export const REHEARSAL_DELAY_PRESETS = [0.5, 1.5, 3.0, 5.0, 8.0] as const;

const STORAGE_KEY = "cut.rehearsal.v1";

interface PersistedRehearsalConfig {
  mode: ToolRehearsalMode;
  turboDelaySec: number;
}

export function clampRehearsalDelaySec(sec: number): number {
  if (!Number.isFinite(sec)) return REHEARSAL_DEFAULT_DELAY_SEC;
  const clamped = Math.max(REHEARSAL_MIN_DELAY_SEC, Math.min(REHEARSAL_MAX_DELAY_SEC, sec));
  return Math.round(clamped * 10) / 10;
}

function readPersistedConfig(): PersistedRehearsalConfig {
  try {
    if (typeof localStorage === "undefined") {
      return { mode: "turbo", turboDelaySec: REHEARSAL_DEFAULT_DELAY_SEC };
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { mode: "turbo", turboDelaySec: REHEARSAL_DEFAULT_DELAY_SEC };
    const parsed = JSON.parse(raw) as Partial<PersistedRehearsalConfig>;
    return {
      mode: parsed.mode === "approve" ? "approve" : "turbo",
      turboDelaySec: clampRehearsalDelaySec(
        typeof parsed.turboDelaySec === "number"
          ? parsed.turboDelaySec
          : REHEARSAL_DEFAULT_DELAY_SEC,
      ),
    };
  } catch {
    return { mode: "turbo", turboDelaySec: REHEARSAL_DEFAULT_DELAY_SEC };
  }
}

function persistConfig(cfg: PersistedRehearsalConfig): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage failures
  }
}

export type RehearsalWindowRole = "host" | "companion";

interface RehearsalState {
  activeProjectId: string | null;
  windowRole: RehearsalWindowRole;
  mode: ToolRehearsalMode;
  turboDelaySec: number;
  queue: RehearsalItem[];
  remoteQueuedCount: number;
  paused: boolean;
  remainingMs: number;
  totalDelayMs: number;
  recentFeedback: RehearsalFeedback | null;
  telemetryPulse: CursorTelemetryPulse | null;

  setActiveProjectId: (projectId: string | null, options?: { role?: RehearsalWindowRole }) => void;
  setMode: (mode: ToolRehearsalMode) => void;
  setTurboDelaySec: (sec: number) => void;
  stepTurboDelay: (deltaSec: number) => void;
  enqueueRehearsal: (input: {
    callId: string;
    toolName: string;
    args: Record<string, unknown>;
    descriptor: RehearsalDescriptor;
    refreshDescriptor?: () => Promise<RehearsalDescriptor | null>;
  }) => Promise<RehearsalDecision>;
  acceptActive: () => void;
  declineActive: () => void;
  togglePause: () => void;
  markActiveApplying: (callId: string) => void;
  finishActive: (callId: string, outcome: "applied" | "declined" | "error") => void;
  cancelCall: (callId?: string) => void;
  pushTelemetryPulse: (pulse: Omit<CursorTelemetryPulse, "id" | "at">) => void;
  resetAll: () => void;
}

// Module-level timers & resolvers kept outside Zustand reactive snapshots
const resolversByCallId = new Map<string, (decision: RehearsalDecision) => void>();
let autoAcceptTimer: ReturnType<typeof setTimeout> | null = null;
let rafId: number | null = null;
let countdownCallId: string | null = null;
let countdownDeadline = 0;
let feedbackTimer: ReturnType<typeof setTimeout> | null = null;
let pulseTimer: ReturnType<typeof setTimeout> | null = null;
let remoteRafId: number | null = null;

function stopRemoteRaf(): void {
  if (remoteRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(remoteRafId);
    remoteRafId = null;
  }
}

function publishLocalStateSnapshot(): void {
  const s = useRehearsalStore.getState();
  if (!s.activeProjectId || s.windowRole === "companion") return;
  const head = s.queue[0];
  if (head?.isRemote) return;
  const effectiveRemainingMs =
    s.mode === "turbo" && !s.paused && countdownDeadline > 0
      ? Math.max(0, countdownDeadline - Date.now())
      : s.remainingMs;
  const snapshot: RehearsalSyncSnapshot = {
    activeItem: head
      ? {
          callId: head.callId,
          toolName: head.toolName,
          args: head.args,
          descriptor: head.descriptor,
          status: head.status,
          enqueuedAt: head.enqueuedAt,
        }
      : null,
    queuedCount: Math.max(0, s.queue.length - 1),
    mode: s.mode,
    turboDelaySec: s.turboDelaySec,
    paused: s.paused,
    remainingMs: effectiveRemainingMs,
    totalDelayMs: s.totalDelayMs,
    countdownDeadline,
  };
  broadcastRehearsalState(s.activeProjectId, snapshot);
}

function applyExternalConfig(nextMode: ToolRehearsalMode, nextDelaySec: number): void {
  const prev = useRehearsalStore.getState();
  const clamped = clampRehearsalDelaySec(nextDelaySec);
  const modeChanged = prev.mode !== nextMode;
  const delayChanged = Math.abs(prev.turboDelaySec - clamped) > 0.01;
  if (!modeChanged && !delayChanged) return;

  useRehearsalStore.setState({ mode: nextMode, turboDelaySec: clamped });

  const head = useRehearsalStore.getState().queue[0];
  if (!head || head.isRemote || head.status !== "previewing") return;

  if (nextMode === "approve") {
    stopCountdownTimers();
    useRehearsalStore.setState({ paused: false, remainingMs: 0, totalDelayMs: 0 });
  } else {
    const nextMs = clamped * 1000;
    if (useRehearsalStore.getState().paused && !modeChanged) {
      useRehearsalStore.setState({ remainingMs: nextMs, totalDelayMs: nextMs });
    } else {
      startCountdown(head.callId, nextMs);
    }
  }
  publishLocalStateSnapshot();
}

function stopCountdownTimers(): void {
  if (autoAcceptTimer !== null) {
    clearTimeout(autoAcceptTimer);
    autoAcceptTimer = null;
  }
  if (rafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  countdownCallId = null;
  countdownDeadline = 0;
}

function startCountdown(callId: string, durationMs: number, totalMs?: number): void {
  stopCountdownTimers();
  const safeMs = Math.max(50, Math.round(durationMs));
  const safeTotal = Math.max(safeMs, Math.round(totalMs ?? safeMs));
  countdownCallId = callId;
  countdownDeadline = Date.now() + safeMs;

  useRehearsalStore.setState({
    paused: false,
    remainingMs: safeMs,
    totalDelayMs: safeTotal,
  });

  // Authoritative auto-accept timer (fires reliably even if rAF is throttled in background/headless)
  autoAcceptTimer = setTimeout(() => {
    if (countdownCallId !== callId) return;
    const head = useRehearsalStore.getState().queue[0];
    if (!head || head.callId !== callId || head.status !== "previewing") return;
    useRehearsalStore.getState().acceptActive();
  }, safeMs);

  // Smooth 60fps progress bar updates when running in browser
  if (typeof requestAnimationFrame === "function") {
    const tick = () => {
      if (countdownCallId !== callId) return;
      const left = Math.max(0, countdownDeadline - Date.now());
      useRehearsalStore.setState({ remainingMs: left });
      if (left > 0) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  }
}

function activateHeadIfReady(wasQueued: boolean): void {
  const state = useRehearsalStore.getState();
  const head = state.queue[0];
  if (!head) {
    stopCountdownTimers();
    useRehearsalStore.setState({ paused: false, remainingMs: 0, totalDelayMs: 0 });
    return;
  }
  if (head.status !== "queued") return;

  const promotedId = head.callId;
  const expectedProjectId = state.activeProjectId;
  useRehearsalStore.setState((s) => ({
    queue: s.queue.map((item, idx) =>
      idx === 0 && item.callId === promotedId ? { ...item, status: "previewing" } : item,
    ),
    paused: false,
  }));

  // If this item waited behind an earlier operation, refresh its inspected DOM snapshot
  if (wasQueued && head.refreshDescriptor) {
    void head
      .refreshDescriptor()
      .then((fresh) => {
        if (!fresh) return;
        const current = useRehearsalStore.getState();
        const currentHead = current.queue[0];
        if (
          !currentHead ||
          currentHead.callId !== promotedId ||
          currentHead.isRemote ||
          currentHead.status !== "previewing" ||
          current.activeProjectId !== expectedProjectId
        ) {
          return;
        }
        useRehearsalStore.setState((s) => ({
          queue: s.queue.map((item, idx) =>
            idx === 0 && item.callId === promotedId ? { ...item, descriptor: fresh } : item,
          ),
        }));
        publishLocalStateSnapshot();
      })
      .catch(() => undefined);
  }

  const latest = useRehearsalStore.getState();
  if (latest.mode === "turbo") {
    startCountdown(promotedId, latest.turboDelaySec * 1000);
  } else {
    stopCountdownTimers();
    useRehearsalStore.setState({ remainingMs: 0, totalDelayMs: 0 });
  }
  publishLocalStateSnapshot();
}

const initialConfig = readPersistedConfig();

export const useRehearsalStore = create<RehearsalState>((set, get) => ({
  activeProjectId: null,
  windowRole: "host",
  mode: initialConfig.mode,
  turboDelaySec: initialConfig.turboDelaySec,
  queue: [],
  remoteQueuedCount: 0,
  paused: false,
  remainingMs: 0,
  totalDelayMs: 0,
  recentFeedback: null,
  telemetryPulse: null,

  setActiveProjectId: (projectId, options) => {
    const prev = get();
    const nextRole: RehearsalWindowRole = projectId ? (options?.role ?? "host") : "host";
    if (prev.activeProjectId === projectId && prev.windowRole === nextRole) return;

    if (prev.activeProjectId !== null && prev.activeProjectId !== projectId) {
      const ownsLocalItems =
        resolversByCallId.size > 0 || prev.queue.some((item) => !item.isRemote);
      if (ownsLocalItems) {
        get().resetAll();
      } else {
        stopRemoteRaf();
        if (feedbackTimer !== null) {
          clearTimeout(feedbackTimer);
          feedbackTimer = null;
        }
        if (pulseTimer !== null) {
          clearTimeout(pulseTimer);
          pulseTimer = null;
        }
        set({
          queue: [],
          remoteQueuedCount: 0,
          paused: false,
          remainingMs: 0,
          totalDelayMs: 0,
          recentFeedback: null,
          telemetryPulse: null,
        });
      }
    }

    set({ activeProjectId: projectId, windowRole: nextRole });
  },

  setMode: (mode) => {
    const prev = get();
    persistConfig({ mode, turboDelaySec: prev.turboDelaySec });
    set({ mode });

    const state = get();
    if (state.activeProjectId) {
      broadcastRehearsalConfig(state.activeProjectId, mode, state.turboDelaySec);
    }

    const head = state.queue[0];
    if (!head || head.isRemote || head.status !== "previewing") {
      return;
    }

    if (mode === "approve") {
      stopCountdownTimers();
      set({ paused: false, remainingMs: 0, totalDelayMs: 0 });
    } else {
      startCountdown(head.callId, get().turboDelaySec * 1000);
    }
    publishLocalStateSnapshot();
  },

  setTurboDelaySec: (sec) => {
    const clamped = clampRehearsalDelaySec(sec);
    persistConfig({ mode: get().mode, turboDelaySec: clamped });
    set({ turboDelaySec: clamped });

    const state = get();
    if (state.activeProjectId) {
      broadcastRehearsalConfig(state.activeProjectId, state.mode, clamped);
    }

    const head = state.queue[0];
    if (state.mode === "turbo" && head && !head.isRemote && head.status === "previewing") {
      const nextMs = clamped * 1000;
      if (state.paused) {
        set({ remainingMs: nextMs, totalDelayMs: nextMs });
      } else {
        startCountdown(head.callId, nextMs);
      }
      publishLocalStateSnapshot();
    }
  },

  stepTurboDelay: (deltaSec) => {
    get().setTurboDelaySec(get().turboDelaySec + deltaSec);
  },

  enqueueRehearsal: ({ callId, toolName, args, descriptor, refreshDescriptor }) => {
    return new Promise<RehearsalDecision>((resolve) => {
      stopRemoteRaf();
      resolversByCallId.set(callId, resolve);

      const currentLocal = get().queue.filter((item) => !item.isRemote);
      const wasEmpty = currentLocal.length === 0;
      const item: RehearsalItem = {
        callId,
        toolName,
        args,
        descriptor,
        status: "queued",
        enqueuedAt: Date.now(),
        refreshDescriptor,
      };

      set({
        queue: [...currentLocal, item],
        remoteQueuedCount: 0,
      });

      if (wasEmpty) {
        activateHeadIfReady(false);
      } else {
        publishLocalStateSnapshot();
      }
    });
  },

  acceptActive: () => {
    const head = get().queue[0];
    if (!head || head.status !== "previewing") return;
    if (head.isRemote) {
      const projectId = get().activeProjectId;
      if (projectId) {
        broadcastRehearsalCommand(projectId, "accept", head.callId);
      }
      return;
    }

    stopCountdownTimers();
    set((s) => ({
      paused: false,
      remainingMs: 0,
      queue: s.queue.map((item, idx) =>
        idx === 0 && item.callId === head.callId ? { ...item, status: "applying" } : item,
      ),
    }));
    publishLocalStateSnapshot();

    const resolver = resolversByCallId.get(head.callId);
    if (resolver) {
      resolversByCallId.delete(head.callId);
      resolver("accept");
    }
  },

  declineActive: () => {
    const head = get().queue[0];
    if (!head || head.status !== "previewing") return;
    if (head.isRemote) {
      const projectId = get().activeProjectId;
      if (projectId) {
        broadcastRehearsalCommand(projectId, "decline", head.callId);
      }
      return;
    }

    stopCountdownTimers();
    set({ paused: false, remainingMs: 0 });
    publishLocalStateSnapshot();

    const resolver = resolversByCallId.get(head.callId);
    if (resolver) {
      resolversByCallId.delete(head.callId);
      resolver("decline");
    } else {
      get().finishActive(head.callId, "declined");
    }
  },

  togglePause: () => {
    const state = get();
    const head = state.queue[0];
    if (state.mode !== "turbo" || !head || head.status !== "previewing") return;
    if (head.isRemote) {
      if (state.activeProjectId) {
        broadcastRehearsalCommand(state.activeProjectId, "toggle_pause", head.callId);
      }
      return;
    }

    if (!state.paused) {
      const left = Math.max(100, countdownDeadline ? countdownDeadline - Date.now() : state.remainingMs);
      stopCountdownTimers();
      set({ paused: true, remainingMs: left });
    } else {
      const resumeMs = Math.max(150, state.remainingMs || state.turboDelaySec * 1000);
      startCountdown(head.callId, resumeMs, state.totalDelayMs || state.turboDelaySec * 1000);
    }
    publishLocalStateSnapshot();
  },

  markActiveApplying: (callId) => {
    const head = get().queue[0];
    if (!head || head.callId !== callId) return;
    stopCountdownTimers();
    set((s) => ({
      paused: false,
      remainingMs: 0,
      queue: s.queue.map((item) =>
        item.callId === callId ? { ...item, status: "applying" } : item,
      ),
    }));
    publishLocalStateSnapshot();
  },

  finishActive: (callId, outcome) => {
    const state = get();
    const target = state.queue.find((item) => item.callId === callId);
    const wasHead = state.queue[0]?.callId === callId;

    if (wasHead) {
      stopCountdownTimers();
    }

    const nextQueue = state.queue.filter((item) => item.callId !== callId);

    if (target) {
      const feedback: RehearsalFeedback = {
        id: `${callId}-${Date.now()}`,
        callId,
        toolName: target.toolName,
        outcome,
        descriptor: target.descriptor,
        at: Date.now(),
      };
      if (feedbackTimer !== null) clearTimeout(feedbackTimer);
      set({
        queue: nextQueue,
        recentFeedback: feedback,
        paused: false,
        remainingMs: 0,
      });
      feedbackTimer = setTimeout(() => {
        if (useRehearsalStore.getState().recentFeedback?.id === feedback.id) {
          useRehearsalStore.setState({ recentFeedback: null });
        }
      }, 480);
    } else {
      set({ queue: nextQueue });
    }

    if (wasHead && nextQueue.length > 0) {
      activateHeadIfReady(true);
    } else {
      publishLocalStateSnapshot();
    }
  },

  cancelCall: (callId) => {
    if (!callId) {
      stopCountdownTimers();
      stopRemoteRaf();
      const pending = Array.from(resolversByCallId.values());
      resolversByCallId.clear();
      set({ queue: [], remoteQueuedCount: 0, paused: false, remainingMs: 0, totalDelayMs: 0 });
      publishLocalStateSnapshot();
      for (const resolve of pending) resolve("cancel");
      return;
    }

    const state = get();
    const wasHead = state.queue[0]?.callId === callId;
    if (wasHead) {
      stopCountdownTimers();
    }
    const nextQueue = state.queue.filter((item) => item.callId !== callId);
    set({
      queue: nextQueue,
      ...(wasHead ? { paused: false, remainingMs: 0, totalDelayMs: 0 } : {}),
    });

    const resolver = resolversByCallId.get(callId);
    if (resolver) {
      resolversByCallId.delete(callId);
      resolver("cancel");
    }

    if (wasHead && nextQueue.length > 0) {
      activateHeadIfReady(true);
    } else {
      publishLocalStateSnapshot();
    }
  },

  pushTelemetryPulse: (pulse) => {
    const entry: CursorTelemetryPulse = {
      ...pulse,
      id: `pulse-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: Date.now(),
    };
    if (pulseTimer !== null) clearTimeout(pulseTimer);
    set({ telemetryPulse: entry });
    pulseTimer = setTimeout(() => {
      if (useRehearsalStore.getState().telemetryPulse?.id === entry.id) {
        useRehearsalStore.setState({ telemetryPulse: null });
      }
    }, 620);
  },

  resetAll: () => {
    const state = get();
    const ownsLocal =
      resolversByCallId.size > 0 || state.queue.some((item) => !item.isRemote);
    stopCountdownTimers();
    stopRemoteRaf();
    if (feedbackTimer !== null) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
    if (pulseTimer !== null) {
      clearTimeout(pulseTimer);
      pulseTimer = null;
    }
    const pending = Array.from(resolversByCallId.values());
    resolversByCallId.clear();
    set({
      queue: [],
      remoteQueuedCount: 0,
      paused: false,
      remainingMs: 0,
      totalDelayMs: 0,
      recentFeedback: null,
      telemetryPulse: null,
    });
    if (ownsLocal) {
      publishLocalStateSnapshot();
    }
    for (const resolve of pending) resolve("cancel");
  },
}));

export function attachRehearsalWindowSync(): () => void {
  return subscribeRehearsalSync(
    () => useRehearsalStore.getState().activeProjectId,
    {
      onState: (snapshot) => {
        applyExternalConfig(snapshot.mode, snapshot.turboDelaySec);
        // Only mirror remote queue items in windows that do not own active local calls (e.g. ?standalone=chat)
        if (resolversByCallId.size > 0) return;

        stopRemoteRaf();
        if (!snapshot.activeItem) {
          useRehearsalStore.setState({
            queue: [],
            remoteQueuedCount: 0,
            paused: false,
            remainingMs: 0,
            totalDelayMs: 0,
          });
          return;
        }

        const remoteItem: RehearsalItem = {
          ...snapshot.activeItem,
          isRemote: true,
        };
        const initialLeft =
          snapshot.mode === "turbo" && !snapshot.paused && snapshot.countdownDeadline > 0
            ? Math.max(0, snapshot.countdownDeadline - Date.now())
            : snapshot.remainingMs;

        useRehearsalStore.setState({
          queue: [remoteItem],
          remoteQueuedCount: snapshot.queuedCount,
          paused: snapshot.paused,
          remainingMs: initialLeft,
          totalDelayMs: snapshot.totalDelayMs,
        });

        if (
          snapshot.mode === "turbo" &&
          !snapshot.paused &&
          remoteItem.status === "previewing" &&
          snapshot.countdownDeadline > 0 &&
          typeof requestAnimationFrame === "function"
        ) {
          const callId = remoteItem.callId;
          const deadline = snapshot.countdownDeadline;
          const tick = () => {
            const head = useRehearsalStore.getState().queue[0];
            if (!head || !head.isRemote || head.callId !== callId) return;
            const left = Math.max(0, deadline - Date.now());
            useRehearsalStore.setState({ remainingMs: left });
            if (left > 0) {
              remoteRafId = requestAnimationFrame(tick);
            }
          };
          remoteRafId = requestAnimationFrame(tick);
        }
      },
      onCommand: (command, callId) => {
        const state = useRehearsalStore.getState();
        const head = state.queue[0];
        if (!head || head.isRemote) return;
        if (callId && head.callId !== callId) return;
        if (command === "accept") state.acceptActive();
        else if (command === "decline") state.declineActive();
        else if (command === "toggle_pause") state.togglePause();
      },
      onConfig: (mode, turboDelaySec) => {
        applyExternalConfig(mode, turboDelaySec);
      },
      onQuery: () => {
        const state = useRehearsalStore.getState();
        if (!state.activeProjectId) return;
        const head = state.queue[0];
        if (head && !head.isRemote) {
          publishLocalStateSnapshot();
        } else if (state.windowRole === "host" && !head) {
          broadcastRehearsalConfig(state.activeProjectId, state.mode, state.turboDelaySec);
        }
      },
    },
  );
}

// Keep Rehearsal mode, delay, and active preview cards synchronized across windows of the SAME project
if (typeof window !== "undefined") {
  attachRehearsalWindowSync();

  window.addEventListener("pagehide", () => {
    const state = useRehearsalStore.getState();
    const ownsLocalItems =
      resolversByCallId.size > 0 || state.queue.some((item) => !item.isRemote);
    if (state.activeProjectId && state.windowRole === "host" && ownsLocalItems) {
      state.resetAll();
    }
  });
}
