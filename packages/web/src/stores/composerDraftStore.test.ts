import type { ContextMention } from "@cut/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { composerDraftKey, useComposerDraftStore } from "./composerDraftStore";

const mention = (value: string): ContextMention => ({ kind: "file", value, label: value }) as ContextMention;

describe("composerDraftStore", () => {
  beforeEach(() => useComposerDraftStore.setState({ drafts: {} }));

  it("keeps drafts apart per project and for the app scope", () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(composerDraftKey("project", "p1"), "one");
    store.setPrompt(composerDraftKey("project", "p2"), "two");
    store.setPrompt(composerDraftKey("app", "p1"), "app");
    const { drafts } = useComposerDraftStore.getState();
    expect([drafts["project:p1"]?.prompt, drafts["project:p2"]?.prompt, drafts.app?.prompt]).toEqual([
      "one",
      "two",
      "app",
    ]);
  });

  it("restores a failed message without losing text typed since", () => {
    const store = useComposerDraftStore.getState();
    store.restore("app", { prompt: "failed", mentions: [mention("a")] });
    expect(useComposerDraftStore.getState().drafts.app?.prompt).toBe("failed");

    store.setPrompt("app", "newer");
    store.restore("app", { prompt: "failed", mentions: [mention("a"), mention("b")] });
    const draft = useComposerDraftStore.getState().drafts.app!;
    expect(draft.prompt).toBe("failed\n\nnewer");
    expect(draft.mentions.map((m) => m.value)).toEqual(["a", "b"]);
  });
});
