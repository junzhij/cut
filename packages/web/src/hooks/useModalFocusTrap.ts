import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable]:not([contenteditable='false'])",
].join(", ");

/**
 * Returns true when any blocking modal dialog (`role="dialog" aria-modal="true"`
 * or native `<dialog open>`) is currently mounted in the document. Used by global
 * shortcut listeners so background canvas/workspace hotkeys never hijack keys
 * meant for an open modal.
 */
export function isBlockingModalOpen(): boolean {
  if (typeof document === "undefined" || typeof document.querySelector !== "function") {
    return false;
  }
  return Boolean(
    document.querySelector('[role="dialog"][aria-modal="true"]') ||
      document.querySelector("dialog[open]"),
  );
}

// Tracks stacked modal focus traps so if nested blocking modals ever mount
// simultaneously, only the topmost active modal handles Tab trapping.
const activeTrapStack: symbol[] = [];

export function isTopActiveModalTrap(trapId: symbol): boolean {
  return activeTrapStack.length > 0 && activeTrapStack[activeTrapStack.length - 1] === trapId;
}

export function pushActiveModalTrap(trapId: symbol): void {
  activeTrapStack.push(trapId);
}

export function removeActiveModalTrap(trapId: symbol): void {
  const idx = activeTrapStack.lastIndexOf(trapId);
  if (idx >= 0) activeTrapStack.splice(idx, 1);
}

export function isElementVisibleForFocus(el: HTMLElement): boolean {
  if (
    el.getAttribute("aria-hidden") === "true" ||
    el.closest('[aria-hidden="true"]') ||
    el.closest("[inert]")
  ) {
    return false;
  }
  if (typeof getComputedStyle === "function") {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }
  // In real browsers, off-layout elements have 0x0 client rects (skip check in JSDOM/happy-dom where rects are always 0)
  if (typeof el.getClientRects === "function" && typeof window !== "undefined") {
    const rect = el.getBoundingClientRect();
    if (
      rect.width === 0 &&
      rect.height === 0 &&
      el.offsetParent === null &&
      el.tagName !== "BODY"
    ) {
      return false;
    }
  }
  return true;
}

export function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  const raw = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return raw.filter((el) => {
    if ((el as HTMLButtonElement).disabled) return false;
    if (el.tabIndex < 0) return false;
    return isElementVisibleForFocus(el);
  });
}

/**
 * Computes the next focusable index when cycling Tab / Shift+Tab inside a modal.
 * Returns -1 when there are no focusable elements.
 */
export function computeNextFocusIndex(
  currentIndex: number,
  total: number,
  shiftKey: boolean,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return shiftKey ? total - 1 : 0;
  }
  if (shiftKey) {
    return currentIndex === 0 ? total - 1 : currentIndex - 1;
  }
  return currentIndex === total - 1 ? 0 : currentIndex + 1;
}

interface UseModalFocusTrapOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Optional mutable ref; set `.current = false` right before closing a modal
   * when an action intentionally moves focus elsewhere (e.g., launching another
   * modal from CommandPaletteModal). Defaults to restoring focus.
   */
  shouldRestoreFocusRef?: RefObject<boolean>;
}

/**
 * Traps Tab/Shift+Tab focus within an open modal dialog, moves initial focus
 * into the dialog on open, and restores focus to the triggering element on close.
 */
export function useModalFocusTrap({
  open,
  containerRef,
  initialFocusRef,
  shouldRestoreFocusRef,
}: UseModalFocusTrapOptions): void {
  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    const trapId = Symbol("cut-modal-focus-trap");
    pushActiveModalTrap(trapId);

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (shouldRestoreFocusRef) {
      shouldRestoreFocusRef.current = true;
    }

    const focusRaf = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const target = initialFocusRef?.current;
      if (
        target &&
        container.contains(target) &&
        !(target as HTMLButtonElement).disabled &&
        isElementVisibleForFocus(target)
      ) {
        target.focus({ preventScroll: true });
        return;
      }
      if (document.activeElement && container.contains(document.activeElement)) {
        return;
      }
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0]!.focus({ preventScroll: true });
      } else {
        container.focus({ preventScroll: true });
      }
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !isTopActiveModalTrap(trapId)) return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const currentIndex = active ? focusables.indexOf(active) : -1;

      if (currentIndex === -1) {
        e.preventDefault();
        const target = e.shiftKey ? focusables[focusables.length - 1]! : focusables[0]!;
        target.focus();
        return;
      }

      if (e.shiftKey && currentIndex === 0) {
        e.preventDefault();
        focusables[focusables.length - 1]!.focus();
      } else if (!e.shiftKey && currentIndex === focusables.length - 1) {
        e.preventDefault();
        focusables[0]!.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      removeActiveModalTrap(trapId);
      window.cancelAnimationFrame(focusRaf);
      window.removeEventListener("keydown", onKeyDown);
      const restoreAllowed = shouldRestoreFocusRef ? shouldRestoreFocusRef.current : true;
      if (restoreAllowed && previouslyFocused && previouslyFocused.isConnected) {
        window.requestAnimationFrame(() => {
          if (previouslyFocused.isConnected && !isBlockingModalOpen()) {
            previouslyFocused.focus({ preventScroll: true });
          }
        });
      }
    };
  }, [open, containerRef, initialFocusRef, shouldRestoreFocusRef]);
}
