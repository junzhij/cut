import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconnectDelayMs, SessionSocketConnection } from "./sessionSocket";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(): void {}
  /** Like the real thing, `onclose` is not fired synchronously. */
  close(): void {}
}

const globals = globalThis as unknown as Record<string, unknown>;
const original: Record<string, unknown> = {};

async function socketCount(n: number): Promise<FakeSocket> {
  for (let i = 0; i < 50 && FakeSocket.all.length < n; i++) {
    await new Promise((r) => setTimeout(r, 1));
  }
  expect(FakeSocket.all).toHaveLength(n);
  return FakeSocket.all[n - 1]!;
}

describe("SessionSocketConnection", () => {
  beforeEach(() => {
    FakeSocket.all = [];
    for (const key of ["window", "WebSocket", "fetch"]) original[key] = globals[key];
    globals.window = {
      location: { protocol: "http:", host: "cut.test", origin: "http://cut.test", href: "http://cut.test/" },
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    };
    globals.WebSocket = FakeSocket;
    globals.fetch = vi.fn(async () => Response.json({ ticket: "t" }));
  });
  afterEach(() => {
    for (const key of Object.keys(original)) globals[key] = original[key];
  });

  it("ignores the late close of a socket that was already replaced", async () => {
    const states: boolean[] = [];
    const conn = new SessionSocketConnection({
      getLastSeq: () => 0,
      onConnectionChange: (c) => states.push(c),
      onMessage: () => {},
    });
    conn.connect("s1", 0);
    const first = await socketCount(1);
    first.onopen?.();
    conn.connect("s2", 0);
    const second = await socketCount(2);
    second.onopen?.();
    expect(states).toEqual([true, false, true]);

    first.onclose?.();
    expect(states).toEqual([true, false, true]);

    conn.teardown();
    expect(states).toEqual([true, false, true, false]);
  });

  it("backs off exponentially up to a limit", () => {
    expect([0, 1, 2, 3, 4, 50].map(reconnectDelayMs)).toEqual([1500, 3000, 6000, 12000, 15000, 15000]);
  });
});
