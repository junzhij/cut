import { describe, expect, it } from "vitest";
import type { AgentStreamEvent, AgentTurn } from "@cut/shared";
import { groupEventsByTurn } from "./turnEvents";

const turn = (id: string, seqStart: number, seqEnd: number | null): AgentTurn =>
  ({ id, seqStart, seqEnd }) as AgentTurn;
const ev = (seq: number, turnId: string | null): AgentStreamEvent =>
  ({ seq, turnId, type: "text_delta", payload: {} }) as unknown as AgentStreamEvent;

describe("groupEventsByTurn", () => {
  const turns = [turn("a", 1, 3), turn("b", 4, null)];
  const events = [ev(1, "a"), ev(2, null), ev(4, "b"), ev(5, null), ev(6, "gone")];

  it("assigns by turn id, and by position when an event names no turn", () => {
    const groups = groupEventsByTurn(turns, events, new Map());
    expect(groups.get("a")!.map((e) => e.seq)).toEqual([1, 2]);
    expect(groups.get("b")!.map((e) => e.seq)).toEqual([4, 5]);
  });

  it("keeps the array of every turn that did not change", () => {
    const before = groupEventsByTurn(turns, events, new Map());
    const after = groupEventsByTurn(turns, [...events, ev(7, "b")], before);
    expect(after.get("a")).toBe(before.get("a"));
    expect(after.get("b")).not.toBe(before.get("b"));
    expect(after.get("b")!.map((e) => e.seq)).toEqual([4, 5, 7]);
  });
});
