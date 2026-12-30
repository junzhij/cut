import type { AgentStreamEvent, ChatSession, PermissionRequestPayload } from "@cut/shared";
import { afterEach, describe, expect, it } from "vitest";
import { api, ApiError } from "../lib/api";
import { mergeStreamEvents, revertPermissionDecision, useSessionStore } from "./sessionStore";

const ev = (seq: number, text = ""): AgentStreamEvent =>
  ({ seq, type: "text_delta", payload: { text } }) as unknown as AgentStreamEvent;

describe("mergeStreamEvents", () => {
  it("appends a newer event, and still de-duplicates and orders late ones", () => {
    const base = [ev(1), ev(3)];
    expect(mergeStreamEvents(base, [ev(4)]).events.map((e) => e.seq)).toEqual([1, 3, 4]);
    const late = mergeStreamEvents(base, [ev(2)]);
    expect(late.events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(late.lastSeq).toBe(3);
    expect(mergeStreamEvents(base, [ev(3, "x")]).events).toHaveLength(2);
  });
});

describe("revertPermissionDecision", () => {
  const before = { requestId: "r1", status: "pending" } as PermissionRequestPayload;
  const optimistic = [{ ...before, status: "allow_once" } as PermissionRequestPayload];

  it("puts the request back after a failure so it can be answered again", () => {
    expect(revertPermissionDecision(optimistic, before, "allow_once", new Error("offline"))).toEqual([before]);
  });

  it("drops a request the server no longer knows", () => {
    const gone = new ApiError(404, "not found");
    expect(revertPermissionDecision(optimistic, before, "allow_once", gone)).toEqual([]);
  });
});

describe("sendMessage", () => {
  const originalSend = api.sendMessage;
  const initial = useSessionStore.getState();
  afterEach(() => {
    api.sendMessage = originalSend;
    useSessionStore.setState(initial, true);
  });

  it("reports failure so the composer can restore the text, and refuses a double send", async () => {
    let reject!: (err: Error) => void;
    let calls = 0;
    api.sendMessage = (() => {
      calls += 1;
      return new Promise((_, rej) => {
        reject = rej;
      });
    }) as typeof api.sendMessage;
    useSessionStore.setState({
      projectId: "p1",
      activeSessionId: "s1",
      sessions: [{ id: "s1", isRunning: false } as ChatSession],
    });

    const first = useSessionStore.getState().sendMessage("hello");
    expect(await useSessionStore.getState().sendMessage("hello")).toBe(false);
    expect(calls).toBe(1);

    reject(new Error("offline"));
    expect(await first).toBe(false);
    expect(useSessionStore.getState().sending).toBe(false);
    expect(useSessionStore.getState().error).toBeTruthy();
  });
});
