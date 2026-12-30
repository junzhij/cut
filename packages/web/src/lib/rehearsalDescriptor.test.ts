import { describe, expect, it } from "vitest";
import { buildRehearsalDescriptor, parseInspectTargetSnapshot } from "./rehearsalDescriptor";

describe("studio_transform ghost", () => {
  it("uses the measured centre shift instead of assuming a resize keeps the centre", () => {
    // `left: 9%; width: 82%; bottom: ...` title: a resize keeps the left and bottom edges
    const target = parseInspectTargetSnapshot("hf:v2:p:index.html:index.html:title", {
      ok: true,
      box: { x: 173, y: 417, width: 1574, height: 115 },
      styles: { "text-align": "center" },
      inlineStyles: { transform: "translate(0px, 8px)" },
    })!;
    target.resizeCenterShift = { x: -397, y: -12.5 };
    const desc = buildRehearsalDescriptor(
      "studio_transform",
      { x: 180, y: -140, width: 780, height: 140 },
      target,
    );
    expect(desc.transform?.after).toEqual({ x: 353, y: 252, width: 780, height: 140 });
  });
});
