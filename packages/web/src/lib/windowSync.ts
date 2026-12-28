import type { CutLocale, ToolRehearsalMode } from "@cut/shared";
import type { RehearsalDescriptor } from "./rehearsalDescriptor";

const CHANNEL_NAME = "cut-studio-sync";

interface PlayheadSyncMessage {
  type: "seek";
  projectId: string;
  time: number;
  senderId: string;
}

interface LocaleSyncMessage {
  type: "locale";
  locale: CutLocale;
  senderId: string;
}

export interface RehearsalSyncSnapshot {
  activeItem: {
    callId: string;
    toolName: string;
    args: Record<string, unknown>;
    descriptor: RehearsalDescriptor;
    status: "queued" | "previewing" | "applying";
    enqueuedAt: number;
  } | null;
  queuedCount: number;
  mode: ToolRehearsalMode;
  turboDelaySec: number;
  paused: boolean;
  remainingMs: number;
  totalDelayMs: number;
  countdownDeadline: number;
}

export interface SyncChannelLike {
  postMessage: (message: unknown) => void;
  addEventListener: (type: "message", listener: (ev: MessageEvent) => void) => void;
  removeEventListener: (type: "message", listener: (ev: MessageEvent) => void) => void;
}

export interface RehearsalStateSyncMessage {
  type: "rehearsal_state";
  projectId: string;
  senderId: string;
  snapshot: RehearsalSyncSnapshot;
}

export type RehearsalRemoteCommand = "accept" | "decline" | "toggle_pause";

export interface RehearsalCommandMessage {
  type: "rehearsal_cmd";
  projectId: string;
  senderId: string;
  command: RehearsalRemoteCommand;
  callId?: string;
}

export interface RehearsalQueryMessage {
  type: "rehearsal_query";
  projectId: string;
  senderId: string;
}

export interface RehearsalConfigSyncMessage {
  type: "rehearsal_config";
  projectId: string;
  senderId: string;
  mode: ToolRehearsalMode;
  turboDelaySec: number;
}

export interface RehearsalSyncHandlers {
  onState?: (snapshot: RehearsalSyncSnapshot) => void;
  onCommand?: (command: RehearsalRemoteCommand, callId?: string) => void;
  onQuery?: () => void;
  onConfig?: (mode: ToolRehearsalMode, turboDelaySec: number) => void;
}

const SENDER_ID =
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `win-${Math.random().toString(36).slice(2)}`;

let sharedChannel: SyncChannelLike | null = null;
let testChannelOverride: SyncChannelLike | null = null;

export function __setWindowSyncChannelForTests(channel: SyncChannelLike | null): void {
  testChannelOverride = channel;
}

function getChannel(): SyncChannelLike | null {
  if (testChannelOverride) return testChannelOverride;
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
    return null;
  }
  if (!sharedChannel) {
    try {
      sharedChannel = new BroadcastChannel(CHANNEL_NAME);
    } catch {
      return null;
    }
  }
  return sharedChannel;
}

export function broadcastLocaleChange(locale: CutLocale): void {
  const ch = getChannel();
  if (!ch) return;
  const msg: LocaleSyncMessage = {
    type: "locale",
    locale,
    senderId: SENDER_ID,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore channel errors
  }
}

export function subscribeLocaleSync(onLocale: (locale: CutLocale) => void): () => void {
  const ch = getChannel();
  if (!ch) return () => {};
  const handler = (ev: MessageEvent) => {
    const data = ev.data as Partial<LocaleSyncMessage> | null;
    if (!data || data.type !== "locale" || data.senderId === SENDER_ID) return;
    if (data.locale === "zh-CN" || data.locale === "en") {
      onLocale(data.locale);
    }
  };
  ch.addEventListener("message", handler);
  return () => ch.removeEventListener("message", handler);
}

export function broadcastPlayheadSeek(projectId: string, time: number): void {
  if (!projectId || !Number.isFinite(time)) return;
  const ch = getChannel();
  if (!ch) return;
  const msg: PlayheadSyncMessage = {
    type: "seek",
    projectId,
    time,
    senderId: SENDER_ID,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore cross-origin/closed channel errors
  }
}

export function subscribePlayheadSync(
  projectId: string,
  onSeek: (time: number) => void,
): () => void {
  const ch = getChannel();
  if (!ch) return () => {};
  const handler = (ev: MessageEvent) => {
    const data = ev.data as Partial<PlayheadSyncMessage> | null;
    if (!data || data.type !== "seek") return;
    if (data.senderId === SENDER_ID) return;
    if (data.projectId !== projectId) return;
    if (typeof data.time === "number" && Number.isFinite(data.time)) {
      onSeek(data.time);
    }
  };
  ch.addEventListener("message", handler);
  return () => ch.removeEventListener("message", handler);
}

export function broadcastRehearsalState(
  projectId: string,
  snapshot: RehearsalSyncSnapshot,
): void {
  if (!projectId) return;
  const ch = getChannel();
  if (!ch) return;
  const msg: RehearsalStateSyncMessage = {
    type: "rehearsal_state",
    projectId,
    senderId: SENDER_ID,
    snapshot,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore channel errors
  }
}

export function broadcastRehearsalCommand(
  projectId: string,
  command: RehearsalRemoteCommand,
  callId?: string,
): void {
  if (!projectId) return;
  const ch = getChannel();
  if (!ch) return;
  const msg: RehearsalCommandMessage = {
    type: "rehearsal_cmd",
    projectId,
    senderId: SENDER_ID,
    command,
    callId,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore channel errors
  }
}

export function broadcastRehearsalQuery(projectId: string): void {
  if (!projectId) return;
  const ch = getChannel();
  if (!ch) return;
  const msg: RehearsalQueryMessage = {
    type: "rehearsal_query",
    projectId,
    senderId: SENDER_ID,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore channel errors
  }
}

export function broadcastRehearsalConfig(
  projectId: string,
  mode: ToolRehearsalMode,
  turboDelaySec: number,
): void {
  if (!projectId || !Number.isFinite(turboDelaySec)) return;
  const ch = getChannel();
  if (!ch) return;
  const msg: RehearsalConfigSyncMessage = {
    type: "rehearsal_config",
    projectId,
    senderId: SENDER_ID,
    mode,
    turboDelaySec,
  };
  try {
    ch.postMessage(msg);
  } catch {
    // ignore channel errors
  }
}

export function subscribeRehearsalSync(
  projectId: string | (() => string | null),
  handlers: RehearsalSyncHandlers,
): () => void {
  const ch = getChannel();
  if (!ch) return () => {};
  const listener = (ev: MessageEvent) => {
    const data = ev.data as
      | Partial<RehearsalStateSyncMessage>
      | Partial<RehearsalCommandMessage>
      | Partial<RehearsalQueryMessage>
      | Partial<RehearsalConfigSyncMessage>
      | null;
    if (!data || data.senderId === SENDER_ID) return;
    const expectedProjectId = typeof projectId === "function" ? projectId() : projectId;
    if (
      !expectedProjectId ||
      typeof data.projectId !== "string" ||
      data.projectId !== expectedProjectId
    ) {
      return;
    }
    if (data.type === "rehearsal_state" && data.snapshot) {
      handlers.onState?.(data.snapshot);
    } else if (data.type === "rehearsal_cmd" && data.command) {
      handlers.onCommand?.(data.command, data.callId);
    } else if (data.type === "rehearsal_query") {
      handlers.onQuery?.();
    } else if (
      data.type === "rehearsal_config" &&
      (data.mode === "turbo" || data.mode === "approve") &&
      typeof data.turboDelaySec === "number" &&
      Number.isFinite(data.turboDelaySec)
    ) {
      handlers.onConfig?.(data.mode, data.turboDelaySec);
    }
  };
  ch.addEventListener("message", listener);
  return () => ch.removeEventListener("message", listener);
}
