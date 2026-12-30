import type { ContextMention } from "@cut/shared";
import { create } from "zustand";

export interface ComposerDraft {
  prompt: string;
  mentions: ContextMention[];
}

type Updater<T> = T | ((prev: T) => T);

interface ComposerDraftState {
  drafts: Record<string, ComposerDraft>;
  setPrompt: (key: string, next: Updater<string>) => void;
  setMentions: (key: string, next: Updater<ContextMention[]>) => void;
  /** Put a message that could not be sent back in the composer, keeping anything typed since. */
  restore: (key: string, failed: ComposerDraft) => void;
}

const EMPTY_MENTIONS: ContextMention[] = [];
export const EMPTY_DRAFT: ComposerDraft = { prompt: "", mentions: EMPTY_MENTIONS };

/** Drafts are kept per scope so project text never leaks into the App Producer composer. */
export function composerDraftKey(scope: "project" | "app", projectId: string | null): string {
  return scope === "app" ? "app" : `project:${projectId ?? ""}`;
}

export function mergeMentions(
  existing: ContextMention[],
  incoming: readonly ContextMention[],
): ContextMention[] {
  const next = [...existing];
  for (const m of incoming) {
    if (!next.some((x) => x.kind === m.kind && x.value === m.value)) next.push(m);
  }
  return next.length === existing.length ? existing : next;
}

function resolve<T>(next: Updater<T>, prev: T): T {
  return typeof next === "function" ? (next as (prev: T) => T)(prev) : next;
}

/**
 * Lives outside the composer component so collapsing the sidebar, docking or floating the chat,
 * or switching scope does not discard what the user has typed.
 */
export const useComposerDraftStore = create<ComposerDraftState>((set) => {
  const update = (key: string, fn: (draft: ComposerDraft) => ComposerDraft) =>
    set((s) => ({ drafts: { ...s.drafts, [key]: fn(s.drafts[key] ?? EMPTY_DRAFT) } }));

  return {
    drafts: {},
    setPrompt: (key, next) => update(key, (d) => ({ ...d, prompt: resolve(next, d.prompt) })),
    setMentions: (key, next) =>
      update(key, (d) => ({ ...d, mentions: resolve(next, d.mentions) })),
    restore: (key, failed) =>
      update(key, (d) => ({
        prompt:
          failed.prompt && d.prompt.trim()
            ? `${failed.prompt}\n\n${d.prompt}`
            : failed.prompt || d.prompt,
        mentions: mergeMentions(failed.mentions, d.mentions),
      })),
  };
});
