import { describe, expect, it } from "vitest";
import {
  computeNextFocusIndex,
  isBlockingModalOpen,
  isTopActiveModalTrap,
  pushActiveModalTrap,
  removeActiveModalTrap,
} from "./useModalFocusTrap";

describe("useModalFocusTrap helpers", () => {
  it("computes wrap-around Tab / Shift+Tab indices cleanly", () => {
    expect(computeNextFocusIndex(0, 0, false)).toBe(-1);
    expect(computeNextFocusIndex(-1, 3, false)).toBe(0);
    expect(computeNextFocusIndex(-1, 3, true)).toBe(2);
    expect(computeNextFocusIndex(0, 3, false)).toBe(1);
    expect(computeNextFocusIndex(2, 3, false)).toBe(0);
    expect(computeNextFocusIndex(0, 3, true)).toBe(2);
    expect(computeNextFocusIndex(2, 3, true)).toBe(1);
    expect(computeNextFocusIndex(0, 1, false)).toBe(0);
    expect(computeNextFocusIndex(0, 1, true)).toBe(0);
  });

  it("tracks stacked modal traps so only the topmost active modal owns Tab", () => {
    const outer = Symbol("outer");
    const inner = Symbol("inner");
    pushActiveModalTrap(outer);
    expect(isTopActiveModalTrap(outer)).toBe(true);

    pushActiveModalTrap(inner);
    expect(isTopActiveModalTrap(outer)).toBe(false);
    expect(isTopActiveModalTrap(inner)).toBe(true);

    removeActiveModalTrap(inner);
    expect(isTopActiveModalTrap(outer)).toBe(true);
    expect(isTopActiveModalTrap(inner)).toBe(false);

    removeActiveModalTrap(outer);
    expect(isTopActiveModalTrap(outer)).toBe(false);
  });

  it("detects both aria-modal dialogs and native <dialog open> in DOM environments", () => {
    expect(isBlockingModalOpen()).toBe(false);
    const prevDoc = (globalThis as { document?: unknown }).document;
    try {
      (globalThis as { document?: unknown }).document = {
        querySelector: (sel: string) => (sel === "dialog[open]" ? {} : null),
      };
      expect(isBlockingModalOpen()).toBe(true);

      (globalThis as { document?: unknown }).document = {
        querySelector: (sel: string) =>
          sel === '[role="dialog"][aria-modal="true"]' ? {} : null,
      };
      expect(isBlockingModalOpen()).toBe(true);

      (globalThis as { document?: unknown }).document = {
        querySelector: () => null,
      };
      expect(isBlockingModalOpen()).toBe(false);
    } finally {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
    }
  });
});
