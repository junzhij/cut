import { isBlockingModalOpen } from "../hooks/useModalFocusTrap";
import { useRehearsalStore } from "../stores/rehearsalStore";

const NON_TEXT_INPUT_TYPES = new Set([
  "range",
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "color",
  "file",
  "image",
]);

const TYPING_NON_CONTENTEDITABLE_SELECTOR = "textarea, select, .cm-editor, .xterm";
const CONTENTEDITABLE_SELECTOR = "[contenteditable]:not([contenteditable='false'])";

interface ElementLike {
  closest: (selector: string) => ElementLike | null;
  getAttribute?: (name: string) => string | null;
  type?: string;
  isContentEditable?: boolean;
}

function isElementLike(value: unknown): value is ElementLike {
  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as ElementLike).closest === "function",
  );
}

function resolveCandidateElement(target: EventTarget | null): ElementLike | null {
  if (isElementLike(target)) return target;
  if (target && typeof target === "object" && "parentElement" in target) {
    const parent = (target as { parentElement?: unknown }).parentElement;
    if (isElementLike(parent)) return parent;
  }
  if (typeof document !== "undefined" && isElementLike(document.activeElement)) {
    return document.activeElement;
  }
  return null;
}

/**
 * Returns true when keyboard events should stay inside a text-entry control
 * (`<input type="text">`, `<textarea>`, `<select>`, contenteditable, CodeMirror, xterm).
 * Non-text inputs such as `<input type="range">` (Turbo delay slider), checkboxes,
 * radios, and buttons do NOT swallow rehearsal hotkeys (`A`/`D`/`Esc`/`P`).
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = resolveCandidateElement(target);
  if (!el) return false;

  if (el.closest(TYPING_NON_CONTENTEDITABLE_SELECTOR)) {
    return true;
  }

  if (typeof el.isContentEditable === "boolean") {
    if (el.isContentEditable) return true;
  } else {
    const ceEl = el.closest(CONTENTEDITABLE_SELECTOR);
    if (ceEl) {
      const ceAttr = ceEl.getAttribute?.("contenteditable")?.trim().toLowerCase();
      if (ceAttr !== "false") return true;
    }
  }

  const inputEl = el.closest("input");
  if (inputEl) {
    const rawType = (inputEl.type || inputEl.getAttribute?.("type") || "text")
      .trim()
      .toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(rawType || "text");
  }

  return false;
}

export type RehearsalShortcutEvent = Pick<
  KeyboardEvent,
  | "key"
  | "metaKey"
  | "ctrlKey"
  | "altKey"
  | "target"
  | "preventDefault"
  | "stopImmediatePropagation"
> & {
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
};

/**
 * Handles priority rehearsal hotkeys while an operation is actively previewing:
 * - `A`: Accept / Apply immediately
 * - `D` or `Escape`: Quick Decline
 * - `P`: Pause / Resume countdown (Turbo mode only)
 */
export function handleRehearsalKeyDown(e: RehearsalShortcutEvent): boolean {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.repeat) {
    return false;
  }
  if (isBlockingModalOpen()) return false;
  if (isTypingTarget(e.target)) return false;

  const state = useRehearsalStore.getState();
  const head = state.queue[0];
  if (!head || head.status !== "previewing") return false;

  const key = e.key.toLowerCase();
  if (key === "a") {
    e.preventDefault();
    e.stopImmediatePropagation();
    state.acceptActive();
    return true;
  }
  if (key === "d" || key === "escape") {
    e.preventDefault();
    e.stopImmediatePropagation();
    state.declineActive();
    return true;
  }
  if (key === "p" && state.mode === "turbo") {
    e.preventDefault();
    e.stopImmediatePropagation();
    state.togglePause();
    return true;
  }

  return false;
}

export function registerRehearsalShortcuts(): () => void {
  if (typeof window === "undefined") return () => {};
  const onKeyDown = (e: KeyboardEvent) => {
    handleRehearsalKeyDown(e);
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
