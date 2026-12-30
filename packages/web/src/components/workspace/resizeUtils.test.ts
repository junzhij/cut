import { describe, expect, it } from "vitest";
import { limitSize, stepSize } from "./resizeUtils";

describe("resizeUtils", () => {
  const limits = { min: 200, max: 400 };

  it("reports only the pixels that were applied", () => {
    expect(stepSize(380, 50, limits)).toEqual({ size: 400, applied: 20 });
    expect(stepSize(400, 10, limits)).toEqual({ size: 400, applied: 0 });
  });

  it("steps from the size on screen when the viewport caps a larger preference", () => {
    expect(stepSize(900, -10, limits)).toEqual({ size: 390, applied: -10 });
  });

  it("keeps the minimum when the viewport allows less than that", () => {
    expect(limitSize(300, { min: 200, max: 120 })).toBe(200);
  });
});
