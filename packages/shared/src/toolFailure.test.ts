import { describe, expect, test } from "bun:test";
import { normalizeToolFailure } from "./toolFailure.js";

describe("normalizeToolFailure", () => {
  test("gives every failure a kind and an error, and keeps the rest", () => {
    expect(normalizeToolFailure({ ok: false, reason: "no such element", hint: "look again" })).toEqual({
      ok: false,
      kind: "failed",
      error: "no such element",
      hint: "look again",
    });
    expect(normalizeToolFailure({ ok: false, code: "FOLDER_NOT_FOUND", error: "x" })).toMatchObject({
      kind: "not-found",
    });
    expect(normalizeToolFailure({ ok: false, status: 403, error: "x" })).toMatchObject({ kind: "blocked" });
    expect(normalizeToolFailure({ ok: false, kind: "needs-approval", error: "x" })).toMatchObject({
      kind: "needs-approval",
    });
  });

  test("leaves successes alone", () => {
    const ok = { ok: true, reason: "kept" };
    expect(normalizeToolFailure(ok)).toBe(ok);
  });
});
