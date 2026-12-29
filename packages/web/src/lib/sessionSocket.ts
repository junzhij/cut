import type { SessionServerWsMessage } from "@cut/shared";
import { buildAuthenticatedWsUrl } from "./ws";

export interface SessionSocketCallbacks {
  getLastSeq: () => number;
  onConnectionChange: (connected: boolean) => void;
  onMessage: (sessionId: string, msg: SessionServerWsMessage) => void;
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

  constructor(private readonly callbacks: SessionSocketCallbacks) {}

  teardown(): void {
    this.nonce += 1;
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
    }
    this.activeSessionId = null;
  }

  connect(sessionId: string, initialAfterSeq: number): void {
    this.teardown();
    this.activeSessionId = sessionId;
    const expectedNonce = ++this.nonce;
    void this.openSocket(sessionId, initialAfterSeq, expectedNonce);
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
        this.callbacks.onMessage(sessionId, msg);
      };

      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        if (this.pingTimer !== null) {
          window.clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.callbacks.onConnectionChange(false);

        if (this.nonce === expectedNonce && this.activeSessionId === sessionId) {
          this.reconnectTimer = window.setTimeout(() => {
            if (this.nonce === expectedNonce && this.activeSessionId === sessionId) {
              const seq = this.callbacks.getLastSeq();
              void this.openSocket(sessionId, seq, expectedNonce);
            }
          }, 1500);
        }
      };
    } catch {
      if (this.nonce === expectedNonce && this.activeSessionId === sessionId) {
        this.reconnectTimer = window.setTimeout(() => {
          if (this.nonce === expectedNonce && this.activeSessionId === sessionId) {
            const seq = this.callbacks.getLastSeq();
            void this.openSocket(sessionId, seq, expectedNonce);
          }
        }, 2500);
      }
    }
  }
}
