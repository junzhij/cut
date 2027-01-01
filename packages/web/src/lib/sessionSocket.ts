import type { AgentStreamEvent, SessionServerWsMessage } from "@cut/shared";
import { buildAuthenticatedWsUrl } from "./ws";

export interface SessionSocketCallbacks {
  getLastSeq: () => number;
  onConnectionChange: (connected: boolean) => void;
  /** Agent events in arrival order, grouped so a fast stream does not redraw the page per word. */
  onEvents: (sessionId: string, events: AgentStreamEvent[]) => void;
  onMessage: (sessionId: string, msg: Exclude<SessionServerWsMessage, { type: "event" }>) => void;
}

/** How long agent events are collected before they are handed over together. */
export const EVENT_BATCH_MS = 50;

const RECONNECT_BASE_MS = 1500;
const RECONNECT_MAX_MS = 15_000;

/** Exponential backoff so an unreachable server is not hammered with ticket requests. */
export function reconnectDelayMs(failedAttempts: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(Math.max(0, failedAttempts), 6));
}

/**
 * Isolated per-store WebSocket connection manager so `useAppSessionStore` (global Producer)
 * and `useSessionStore` (active Project Director) run concurrently without singleton conflicts.
 */
export class SessionSocketConnection {
  private ws: WebSocket | null = null;
  private activeSessionId: string | null = null;
  private nonce = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private failedAttempts = 0;
  private pendingEvents: AgentStreamEvent[] = [];
  private flushTimer: number | null = null;

  constructor(private readonly callbacks: SessionSocketCallbacks) {}

  private flushEvents(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const sessionId = this.activeSessionId;
    const events = this.pendingEvents;
    if (events.length === 0) return;
    this.pendingEvents = [];
    if (sessionId) this.callbacks.onEvents(sessionId, events);
  }

  private queueEvent(event: AgentStreamEvent): void {
    this.pendingEvents.push(event);
    if (this.flushTimer !== null) return;
    this.flushTimer = window.setTimeout(() => {
      this.flushTimer = null;
      this.flushEvents();
    }, EVENT_BATCH_MS);
  }

  teardown(): void {
    this.nonce += 1;
    // Undelivered events were never counted in `getLastSeq`, so a later connect replays them.
    this.pendingEvents = [];
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.failedAttempts = 0;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000);
      } catch {
        // ignore
      }
      this.ws = null;
      // The closed socket's own `onclose` arrives later and is ignored as stale, so report it here.
      this.callbacks.onConnectionChange(false);
    }
    this.activeSessionId = null;
  }

  connect(sessionId: string, initialAfterSeq: number): void {
    this.teardown();
    this.activeSessionId = sessionId;
    const expectedNonce = ++this.nonce;
    void this.openSocket(sessionId, initialAfterSeq, expectedNonce);
  }

  private scheduleReconnect(sessionId: string, expectedNonce: number): void {
    if (this.nonce !== expectedNonce || this.activeSessionId !== sessionId) return;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    const delay = reconnectDelayMs(this.failedAttempts);
    this.failedAttempts += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.nonce !== expectedNonce || this.activeSessionId !== sessionId) return;
      void this.openSocket(sessionId, this.callbacks.getLastSeq(), expectedNonce);
    }, delay);
  }

  private async openSocket(
    sessionId: string,
    afterSeq: number,
    expectedNonce: number,
  ): Promise<void> {
    try {
      const url = await buildAuthenticatedWsUrl(`/ws/session/${encodeURIComponent(sessionId)}`, {
        afterSeq,
      });
      if (this.nonce !== expectedNonce || this.activeSessionId !== sessionId) return;

      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.nonce !== expectedNonce || this.activeSessionId !== sessionId) {
          ws.close(1000);
          return;
        }
        this.failedAttempts = 0;
        this.callbacks.onConnectionChange(true);
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
        }
        this.pingTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          }
        }, 20_000);
      };

      ws.onmessage = (raw) => {
        if (this.nonce !== expectedNonce || this.activeSessionId !== sessionId) return;
        let msg: SessionServerWsMessage | null = null;
        try {
          msg = JSON.parse(String(raw.data)) as SessionServerWsMessage;
        } catch {
          return;
        }
        if (!msg) return;
        if (msg.type === "event") {
          this.queueEvent(msg.event);
          return;
        }
        // Keep the order: whatever came before this message is applied before it.
        this.flushEvents();
        this.callbacks.onMessage(sessionId, msg);
      };

      ws.onclose = () => {
        // A replaced socket closes asynchronously; it must not touch its successor's state.
        if (this.nonce !== expectedNonce || this.ws !== ws) return;
        this.flushEvents();
        if (this.nonce !== expectedNonce) return;
        this.ws = null;
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.callbacks.onConnectionChange(false);
        this.scheduleReconnect(sessionId, expectedNonce);
      };
    } catch {
      this.scheduleReconnect(sessionId, expectedNonce);
    }
  }
}
