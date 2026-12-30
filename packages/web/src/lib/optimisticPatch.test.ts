import { describe, expect, it } from "vitest";
import { revertOptimisticPatch } from "./optimisticPatch";

describe("revertOptimisticPatch", () => {
  it("restores patched keys and leaves the others alone", () => {
    const before = { model: "a", effort: "low", title: "old" };
    const patch = { model: "b" };
    expect(revertOptimisticPatch({ ...before, ...patch, title: "renamed" }, before, patch)).toEqual({
      model: "a",
      effort: "low",
      title: "renamed",
    });
  });

  it("keeps a newer value written while the failed request was in flight", () => {
    const before = { model: "a" };
    expect(revertOptimisticPatch({ model: "c" }, before, { model: "b" })).toEqual({ model: "c" });
  });
});
