import { afterEach, describe, expect, it } from "bun:test";
import {
  buildRehearsalDescriptor,
  extractShortHandleLabel,
  parseInspectTargetSnapshot,
  type RehearsalDescriptor,
} from "../../../web/src/lib/rehearsalDescriptor.js";
import {
  handleRehearsalKeyDown,
  isTypingTarget,
} from "../../../web/src/lib/rehearsalShortcuts.js";
import {
  __setWindowSyncChannelForTests,
  broadcastRehearsalCommand,
  broadcastRehearsalConfig,
  broadcastRehearsalQuery,
  broadcastRehearsalState,
  subscribeRehearsalSync,
  type RehearsalCommandMessage,
  type RehearsalConfigSyncMessage,
  type RehearsalQueryMessage,
  type RehearsalStateSyncMessage,
  type RehearsalSyncSnapshot,
  type SyncChannelLike,
} from "../../../web/src/lib/windowSync.js";
import {
  attachRehearsalWindowSync,
  clampRehearsalDelaySec,
  REHEARSAL_DEFAULT_DELAY_SEC,
  REHEARSAL_MAX_DELAY_SEC,
  REHEARSAL_MIN_DELAY_SEC,
  useRehearsalStore,
} from "../../../web/src/stores/rehearsalStore.js";

class FakeSyncChannel implements SyncChannelLike {
  readonly posted: unknown[] = [];
  private readonly listeners = new Set<(ev: MessageEvent) => void>();

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  addEventListener(_type: "message", listener: (ev: MessageEvent) => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: "message", listener: (ev: MessageEvent) => void): void {
    this.listeners.delete(listener);
  }

  dispatchIncoming(data: unknown): void {
    const ev = { data } as MessageEvent;
    for (const listener of this.listeners) {
      listener(ev);
    }
  }
}

function makeMockElement(opts: {
  tag: string;
  type?: string;
  attrs?: Record<string, string>;
  classes?: string[];
  isContentEditable?: boolean;
  parent?: ReturnType<typeof makeMockElement> | null;
}) {
  const tagLower = opts.tag.toLowerCase();
  const attrs = opts.attrs ?? {};
  const classSet = new Set(opts.classes ?? []);
  const el: {
    tagName: string;
    type?: string;
    isContentEditable?: boolean;
    classSet: Set<string>;
    parentElement: ReturnType<typeof makeMockElement> | null;
    getAttribute: (name: string) => string | null;
    closest: (selector: string) => typeof el | null;
  } = {
    tagName: opts.tag.toUpperCase(),
    type: opts.type,
    isContentEditable: opts.isContentEditable,
    classSet,
    parentElement: opts.parent ?? null,
    getAttribute: (name: string) => {
      if (name === "type" && opts.type !== undefined) return opts.type;
      return attrs[name] ?? null;
    },
    closest: (selector: string) => {
      const parts = selector.split(",").map((s) => s.trim());
      let curr: typeof el | null = el;
      while (curr) {
        const currTag = curr.tagName.toLowerCase();
        for (const part of parts) {
          if (part === currTag) return curr;
          if (part.startsWith(".") && curr.classSet.has(part.slice(1))) return curr;
          if (part === "[contenteditable]:not([contenteditable='false'])") {
            const ce = curr.getAttribute("contenteditable");
            if (ce !== null && ce !== "false") return curr;
          }
        }
        curr = curr.parentElement;
      }
      return null;
    },
  };
  if (tagLower === "input" && opts.type === undefined && attrs.type !== undefined) {
    el.type = attrs.type;
  }
  return el;
}

function makeKeyEvent(
  key: string,
  target: unknown,
  overrides: Partial<{
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    repeat: boolean;
    isComposing: boolean;
    defaultPrevented: boolean;
  }> = {},
) {
  let prevented = false;
  let stopped = false;
  return {
    event: {
      key,
      metaKey: overrides.metaKey ?? false,
      ctrlKey: overrides.ctrlKey ?? false,
      altKey: overrides.altKey ?? false,
      repeat: overrides.repeat ?? false,
      isComposing: overrides.isComposing ?? false,
      defaultPrevented: overrides.defaultPrevented ?? false,
      target: target as EventTarget | null,
      preventDefault: () => {
        prevented = true;
      },
      stopImmediatePropagation: () => {
        stopped = true;
      },
    },
    wasPrevented: () => prevented,
    wasStopped: () => stopped,
  };
}

describe("rehearsalDescriptor", () => {
  const sampleTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:hf-headline", {
    ok: true,
    label: "#headline",
    tagName: "h1",
    box: { x: 192, y: 410, width: 880, height: 112 },
    text: "Initial Title",
    styles: { color: "#ffffff", fontSize: "92px" },
    inlineStyles: { color: "#ffffff" },
  });

  it("extracts readable short labels from v2 handles", () => {
    expect(extractShortHandleLabel("hf:v2:proj:index.html:index.html:hf-headline")).toBe(
      "hf-headline",
    );
    expect(extractShortHandleLabel("")).toBe("element");
    expect(extractShortHandleLabel(undefined)).toBe("element");
  });

  it("builds rich descriptors for set_text, set_style, transform, seek, select, and animations", () => {
    const textDesc = buildRehearsalDescriptor(
      "studio_set_text",
      { handle: "hf:v2:proj:index.html:index.html:hf-headline", text: "Launch 2026" },
      sampleTarget,
    );
    expect(textDesc.verb).toBe("Set Text");
    expect(textDesc.nextText).toBe("Launch 2026");
    expect(textDesc.chips[0]?.before).toContain("Initial Title");
    expect(textDesc.chips[0]?.after).toContain("Launch 2026");

    const styleDesc = buildRehearsalDescriptor(
      "studio_set_style",
      {
        handle: "hf:v2:proj:index.html:index.html:hf-headline",
        styles: { color: "#f5c542", "font-size": "116px" },
      },
      sampleTarget,
    );
    expect(styleDesc.verb).toBe("Set Style");
    expect(styleDesc.chips.find((c) => c.label === "color")?.swatch).toBe("#f5c542");
    expect(styleDesc.chips.find((c) => c.label === "font-size")?.after).toBe("116px");

    const transformDesc = buildRehearsalDescriptor(
      "studio_transform",
      {
        handle: "hf:v2:proj:index.html:index.html:hf-headline",
        x: 320,
        y: 260,
        width: 960,
        height: 140,
        rotate: -8,
      },
      sampleTarget,
    );
    expect(transformDesc.transform?.hasMove).toBe(true);
    expect(transformDesc.transform?.hasResize).toBe(true);
    expect(transformDesc.transform?.hasRotate).toBe(true);
    // Plain-CSS element at (192, 410) with no prior translate: offset (+320, +260) lands at (512, 670)
    expect(transformDesc.transform?.after).toEqual({ x: 512, y: 670, width: 960, height: 140 });
    expect(transformDesc.transform?.rotate).toBe(-8);

    // Plain-CSS element with existing translate(120px, 80px) moved to (50, -40) -> delta (-70, -120)
    const plainMovedTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:box1", {
      ok: true,
      label: "#box1",
      tagName: "h1",
      box: { x: 520, y: 380, width: 320, height: 90 },
      text: "Plain Box",
      styles: { translate: "120px 80px" },
      inlineStyles: { translate: "120px 80px" },
    });
    const plainReMoveDesc = buildRehearsalDescriptor(
      "studio_transform",
      { handle: "hf:v2:proj:index.html:index.html:box1", x: 50, y: -40 },
      plainMovedTarget,
    );
    expect(plainReMoveDesc.transform?.after).toEqual({ x: 450, y: 260, width: 320, height: 90 });

    // GSAP-animated rotated element: extracts rotationDeg from matrix and applies center-anchored resize + delta move
    const gsapTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:title", {
      ok: true,
      label: "Title",
      tagName: "h1",
      box: { x: 688, y: 506, width: 544, height: 84 },
      text: "Composition 1",
      styles: {
        "text-align": "center",
        transform: "matrix(0.979604, -0.102961, 0.102961, 0.979604, 0, 8)",
      },
      inlineStyles: { transform: "translate(0px, 8px) rotate(-6deg) scale(0.985, 0.985)" },
    });
    expect(gsapTarget?.isGsapPositioned).toBe(true);
    expect(gsapTarget?.rotationDeg).toBeCloseTo(-6, 1);
    const gsapMoveDesc = buildRehearsalDescriptor(
      "studio_transform",
      { handle: "hf:v2:proj:index.html:index.html:title", x: 260, y: 180, width: 780, height: 140 },
      gsapTarget,
    );
    // Center before = (960, 548); after delta (+260, +180) -> center (1220, 728) -> top-left (830, 658)
    expect(gsapMoveDesc.transform?.after).toEqual({ x: 830, y: 658, width: 780, height: 140 });
    expect(gsapMoveDesc.transform?.rotate).toBeCloseTo(-6, 1);

    const seekDesc = buildRehearsalDescriptor(
      "studio_seek",
      { time: 99 },
      null,
      { currentTime: 0.5, duration: 10 },
    );
    expect(seekDesc.seek?.fromTime).toBe(0.5);
    expect(seekDesc.seek?.toTime).toBe(10);

    const animDesc = buildRehearsalDescriptor(
      "studio_delete_animation",
      { handle: "hf:v2:proj:index.html:index.html:hf-headline", animationId: "anim-1" },
      sampleTarget,
    );
    expect(animDesc.tone).toBe("red");
    expect(animDesc.animation?.kind).toBe("delete");
  });
});

describe("rehearsalStore state machine", () => {
  afterEach(() => {
    const store = useRehearsalStore.getState();
    store.resetAll();
    store.setActiveProjectId(null);
    store.setMode("turbo");
    store.setTurboDelaySec(REHEARSAL_DEFAULT_DELAY_SEC);
    __setWindowSyncChannelForTests(null);
  });

  it("clamps controllable Turbo delay seconds cleanly", () => {
    expect(clampRehearsalDelaySec(-5)).toBe(REHEARSAL_MIN_DELAY_SEC);
    expect(clampRehearsalDelaySec(999)).toBe(REHEARSAL_MAX_DELAY_SEC);
    expect(clampRehearsalDelaySec(Number.NaN)).toBe(REHEARSAL_DEFAULT_DELAY_SEC);
    expect(clampRehearsalDelaySec(2.54)).toBe(2.5);
  });

  it("auto-accepts in Turbo mode after configured delay, and allows quick Decline before expiry", async () => {
    const store = useRehearsalStore.getState();
    store.setMode("turbo");
    store.setTurboDelaySec(0.5);

    const desc1 = buildRehearsalDescriptor("studio_seek", { time: 1.0 }, null, {
      currentTime: 0,
      duration: 8,
    });

    const t0 = Date.now();
    const p1 = store.enqueueRehearsal({
      callId: "c-auto",
      toolName: "studio_seek",
      args: { time: 1.0 },
      descriptor: desc1,
    });
    expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");

    const d1 = await p1;
    const elapsed = Date.now() - t0;
    expect(d1).toBe("accept");
    expect(elapsed).toBeGreaterThanOrEqual(420);
    useRehearsalStore.getState().finishActive("c-auto", "applied");

    useRehearsalStore.getState().setTurboDelaySec(5.0);
    const p2 = useRehearsalStore.getState().enqueueRehearsal({
      callId: "c-decline",
      toolName: "studio_seek",
      args: { time: 2.0 },
      descriptor: desc1,
    });
    expect(useRehearsalStore.getState().queue[0]?.callId).toBe("c-decline");
    useRehearsalStore.getState().declineActive();
    expect(await p2).toBe("decline");
    useRehearsalStore.getState().finishActive("c-decline", "declined");
    expect(useRehearsalStore.getState().recentFeedback?.outcome).toBe("declined");
  });

  it("waits indefinitely in Approval mode until acceptActive / declineActive, and supports FIFO queueing & live mode switching", async () => {
    const store = useRehearsalStore.getState();
    store.setMode("approve");

    const descA = buildRehearsalDescriptor("studio_seek", { time: 1.2 }, null, {
      currentTime: 0,
      duration: 10,
    });
    const descB = buildRehearsalDescriptor("studio_seek", { time: 2.4 }, null, {
      currentTime: 1.2,
      duration: 10,
    });

    let resolvedA: string | null = null;
    const pA = store
      .enqueueRehearsal({
        callId: "q-1",
        toolName: "studio_seek",
        args: { time: 1.2 },
        descriptor: descA,
      })
      .then((res) => {
        resolvedA = res;
        return res;
      });

    let refreshedB = false;
    const pB = useRehearsalStore.getState().enqueueRehearsal({
      callId: "q-2",
      toolName: "studio_seek",
      args: { time: 2.4 },
      descriptor: descB,
      refreshDescriptor: async () => {
        refreshedB = true;
        return descB;
      },
    });

    await new Promise((r) => setTimeout(r, 300));
    expect(resolvedA).toBeNull();
    expect(useRehearsalStore.getState().queue).toHaveLength(2);
    expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");
    expect(useRehearsalStore.getState().queue[1]?.status).toBe("queued");

    useRehearsalStore.getState().acceptActive();
    expect(await pA).toBe("accept");
    useRehearsalStore.getState().finishActive("q-1", "applied");

    expect(useRehearsalStore.getState().queue[0]?.callId).toBe("q-2");
    expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");
    expect(refreshedB).toBe(true);

    useRehearsalStore.getState().setTurboDelaySec(0.5);
    useRehearsalStore.getState().setMode("turbo");
    expect(await pB).toBe("accept");
    useRehearsalStore.getState().finishActive("q-2", "applied");
    expect(useRehearsalStore.getState().queue).toHaveLength(0);
  });

  it("supports Pause/Resume in Turbo mode and clean cancelCall", async () => {
    const store = useRehearsalStore.getState();
    store.setMode("turbo");
    store.setTurboDelaySec(0.5);

    const desc = buildRehearsalDescriptor("studio_seek", { time: 3 }, null, {
      currentTime: 0,
      duration: 10,
    });
    let decided: string | null = null;
    const p = store
      .enqueueRehearsal({
        callId: "c-pause",
        toolName: "studio_seek",
        args: { time: 3 },
        descriptor: desc,
      })
      .then((d) => {
        decided = d;
        return d;
      });

    await new Promise((r) => setTimeout(r, 120));
    useRehearsalStore.getState().togglePause();
    expect(useRehearsalStore.getState().paused).toBe(true);

    await new Promise((r) => setTimeout(r, 520));
    expect(decided).toBeNull();

    useRehearsalStore.getState().cancelCall("c-pause");
    expect(await p).toBe("cancel");
    expect(useRehearsalStore.getState().queue).toHaveLength(0);
  });

  it("republishes refreshed descriptor to BroadcastChannel once refreshDescriptor resolves (only if still head)", async () => {
    const channel = new FakeSyncChannel();
    __setWindowSyncChannelForTests(channel);
    const detach = attachRehearsalWindowSync();

    try {
      const store = useRehearsalStore.getState();
      store.setActiveProjectId("proj-refresh");
      store.setMode("approve");

      const desc1 = buildRehearsalDescriptor("studio_seek", { time: 1.0 }, null, {
        currentTime: 0,
        duration: 10,
      });
      const staleTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:title", {
        ok: true,
        label: "#title",
        tagName: "h1",
        box: { x: 100, y: 100, width: 400, height: 80 },
        text: "Before Refresh",
      });
      const freshTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:title", {
        ok: true,
        label: "#title",
        tagName: "h1",
        box: { x: 260, y: 220, width: 400, height: 80 },
        text: "After Refresh",
      });
      const staleDesc = buildRehearsalDescriptor(
        "studio_set_style",
        { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        staleTarget,
      );
      const freshDesc = buildRehearsalDescriptor(
        "studio_set_style",
        { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        freshTarget,
      );

      let resolveRefresh!: (d: RehearsalDescriptor | null) => void;
      const refreshPromise = new Promise<RehearsalDescriptor | null>((resolve) => {
        resolveRefresh = resolve;
      });

      const p1 = store.enqueueRehearsal({
        callId: "r-1",
        toolName: "studio_seek",
        args: { time: 1.0 },
        descriptor: desc1,
      });
      const p2 = useRehearsalStore.getState().enqueueRehearsal({
        callId: "r-2",
        toolName: "studio_set_style",
        args: { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        descriptor: staleDesc,
        refreshDescriptor: () => refreshPromise,
      });

      channel.posted.length = 0;

      // Accept & finish r-1 -> promotes r-2
      useRehearsalStore.getState().acceptActive();
      expect(await p1).toBe("accept");
      useRehearsalStore.getState().finishActive("r-1", "applied");

      const stateMsgsBeforeRefresh = channel.posted.filter(
        (m): m is RehearsalStateSyncMessage =>
          Boolean(m && typeof m === "object" && (m as { type?: string }).type === "rehearsal_state"),
      );
      const initialPromotedMsg = stateMsgsBeforeRefresh[stateMsgsBeforeRefresh.length - 1];
      expect(initialPromotedMsg?.projectId).toBe("proj-refresh");
      expect(initialPromotedMsg?.snapshot.activeItem?.callId).toBe("r-2");
      expect(initialPromotedMsg?.snapshot.activeItem?.descriptor.target?.text).toBe("Before Refresh");

      // Now resolve refreshDescriptor while r-2 is still head -> must republish fresh descriptor!
      const countBefore = channel.posted.length;
      resolveRefresh(freshDesc);
      await new Promise((r) => setTimeout(r, 15));

      expect(useRehearsalStore.getState().queue[0]?.descriptor.target?.text).toBe("After Refresh");
      const republished = channel.posted
        .slice(countBefore)
        .filter(
          (m): m is RehearsalStateSyncMessage =>
            Boolean(m && typeof m === "object" && (m as { type?: string }).type === "rehearsal_state"),
        );
      expect(republished.length).toBe(1);
      expect(republished[0]?.projectId).toBe("proj-refresh");
      expect(republished[0]?.snapshot.activeItem?.callId).toBe("r-2");
      expect(republished[0]?.snapshot.activeItem?.descriptor.target?.text).toBe("After Refresh");
      expect(republished[0]?.snapshot.activeItem?.descriptor.target?.box).toEqual({
        x: 260,
        y: 220,
        width: 400,
        height: 80,
      });

      // Clean up r-2 and verify stale refresh does NOT republish if item is no longer head
      let resolveStale!: (d: RehearsalDescriptor | null) => void;
      const staleRefreshPromise = new Promise<RehearsalDescriptor | null>((resolve) => {
        resolveStale = resolve;
      });
      const p3 = useRehearsalStore.getState().enqueueRehearsal({
        callId: "r-3",
        toolName: "studio_set_style",
        args: { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#38bdf8" } },
        descriptor: staleDesc,
        refreshDescriptor: () => staleRefreshPromise,
      });
      const p4 = useRehearsalStore.getState().enqueueRehearsal({
        callId: "r-4",
        toolName: "studio_seek",
        args: { time: 4.5 },
        descriptor: desc1,
      });

      // Finish r-2 -> promotes r-3, then immediately decline & finish r-3 BEFORE refresh resolves
      useRehearsalStore.getState().acceptActive();
      expect(await p2).toBe("accept");
      useRehearsalStore.getState().finishActive("r-2", "applied");
      expect(useRehearsalStore.getState().queue[0]?.callId).toBe("r-3");

      useRehearsalStore.getState().declineActive();
      expect(await p3).toBe("decline");
      useRehearsalStore.getState().finishActive("r-3", "declined");
      expect(useRehearsalStore.getState().queue[0]?.callId).toBe("r-4");

      const countAfterDecline = channel.posted.length;
      resolveStale(freshDesc);
      await new Promise((r) => setTimeout(r, 15));

      expect(channel.posted.length).toBe(countAfterDecline);
      expect(useRehearsalStore.getState().queue[0]?.callId).toBe("r-4");

      useRehearsalStore.getState().cancelCall("r-4");
      expect(await p4).toBe("cancel");
    } finally {
      detach();
    }
  });

  it("ignores late refreshDescriptor after item enters applying status and publishes accurate Turbo remainingMs", async () => {
    const channel = new FakeSyncChannel();
    __setWindowSyncChannelForTests(channel);
    const detach = attachRehearsalWindowSync();

    try {
      const store = useRehearsalStore.getState();
      store.setActiveProjectId("proj-refresh-race");
      store.setMode("turbo");
      store.setTurboDelaySec(3.0);

      const desc1 = buildRehearsalDescriptor("studio_seek", { time: 1.0 }, null, {
        currentTime: 0,
        duration: 10,
      });
      const staleTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:title", {
        ok: true,
        label: "#title",
        tagName: "h1",
        box: { x: 100, y: 100, width: 400, height: 80 },
        text: "Original",
      });
      const freshTarget = parseInspectTargetSnapshot("hf:v2:proj:index.html:index.html:title", {
        ok: true,
        label: "#title",
        tagName: "h1",
        box: { x: 300, y: 240, width: 400, height: 80 },
        text: "Refreshed",
      });
      const staleDesc = buildRehearsalDescriptor(
        "studio_set_style",
        { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        staleTarget,
      );
      const freshDesc = buildRehearsalDescriptor(
        "studio_set_style",
        { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        freshTarget,
      );

      // 1. Turbo refreshDescriptor publishes accurate remainingMs (< 3000ms after waiting)
      let resolveTurboRefresh!: (d: RehearsalDescriptor | null) => void;
      const p1 = store.enqueueRehearsal({
        callId: "tr-1",
        toolName: "studio_seek",
        args: { time: 1.0 },
        descriptor: desc1,
      });
      const p2 = useRehearsalStore.getState().enqueueRehearsal({
        callId: "tr-2",
        toolName: "studio_set_style",
        args: { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#22c55e" } },
        descriptor: staleDesc,
        refreshDescriptor: () =>
          new Promise<RehearsalDescriptor | null>((resolve) => {
            resolveTurboRefresh = resolve;
          }),
      });

      useRehearsalStore.getState().acceptActive();
      expect(await p1).toBe("accept");
      useRehearsalStore.getState().finishActive("tr-1", "applied");

      await new Promise((r) => setTimeout(r, 120));
      channel.posted.length = 0;
      resolveTurboRefresh(freshDesc);
      await new Promise((r) => setTimeout(r, 15));

      const turboRepub = channel.posted.find(
        (m): m is RehearsalStateSyncMessage =>
          Boolean(m && typeof m === "object" && (m as { type?: string }).type === "rehearsal_state"),
      );
      expect(turboRepub?.snapshot.activeItem?.descriptor.target?.text).toBe("Refreshed");
      expect(turboRepub!.snapshot.remainingMs).toBeLessThan(2950);
      expect(turboRepub!.snapshot.remainingMs).toBeGreaterThan(2000);

      // 2. Late refreshDescriptor resolving AFTER acceptActive() moved item to "applying" is ignored
      let resolveApplyingRefresh!: (d: RehearsalDescriptor | null) => void;
      const p3 = useRehearsalStore.getState().enqueueRehearsal({
        callId: "tr-3",
        toolName: "studio_set_style",
        args: { handle: "hf:v2:proj:index.html:index.html:title", styles: { color: "#38bdf8" } },
        descriptor: staleDesc,
        refreshDescriptor: () =>
          new Promise<RehearsalDescriptor | null>((resolve) => {
            resolveApplyingRefresh = resolve;
          }),
      });

      useRehearsalStore.getState().acceptActive();
      expect(await p2).toBe("accept");
      useRehearsalStore.getState().finishActive("tr-2", "applied");
      expect(useRehearsalStore.getState().queue[0]?.callId).toBe("tr-3");

      // Immediately accept tr-3 -> status becomes "applying" before refresh resolves
      useRehearsalStore.getState().acceptActive();
      expect(await p3).toBe("accept");
      expect(useRehearsalStore.getState().queue[0]?.status).toBe("applying");

      const countBeforeLate = channel.posted.length;
      resolveApplyingRefresh(freshDesc);
      await new Promise((r) => setTimeout(r, 15));

      expect(channel.posted.length).toBe(countBeforeLate);
      expect(useRehearsalStore.getState().queue[0]?.descriptor.target?.text).toBe("Original");
      useRehearsalStore.getState().finishActive("tr-3", "applied");
    } finally {
      detach();
    }
  });
});

describe("cross-window rehearsal sync projectId scoping", () => {
  afterEach(() => {
    const store = useRehearsalStore.getState();
    store.resetAll();
    store.setActiveProjectId(null);
    store.setMode("turbo");
    store.setTurboDelaySec(REHEARSAL_DEFAULT_DELAY_SEC);
    __setWindowSyncChannelForTests(null);
  });

  it("scopes rehearsal_state, rehearsal_cmd, and rehearsal_query strictly by projectId in windowSync", () => {
    const channel = new FakeSyncChannel();
    __setWindowSyncChannelForTests(channel);

    const states: RehearsalSyncSnapshot[] = [];
    const commands: Array<{ command: string; callId?: string }> = [];
    const configs: Array<{ mode: string; turboDelaySec: number }> = [];
    let queries = 0;

    const unsub = subscribeRehearsalSync("proj-a", {
      onState: (s) => states.push(s),
      onCommand: (command, callId) => commands.push({ command, callId }),
      onConfig: (mode, turboDelaySec) => configs.push({ mode, turboDelaySec }),
      onQuery: () => {
        queries += 1;
      },
    });

    const sampleDesc = buildRehearsalDescriptor("studio_seek", { time: 2.0 }, null, {
      currentTime: 0,
      duration: 10,
    });
    const sampleSnapshot: RehearsalSyncSnapshot = {
      activeItem: {
        callId: "call-1",
        toolName: "studio_seek",
        args: { time: 2.0 },
        descriptor: sampleDesc,
        status: "previewing",
        enqueuedAt: Date.now(),
      },
      queuedCount: 0,
      mode: "approve",
      turboDelaySec: 1.5,
      paused: false,
      remainingMs: 0,
      totalDelayMs: 0,
      countdownDeadline: 0,
    };

    // Empty projectId broadcasts are ignored
    broadcastRehearsalState("", sampleSnapshot);
    broadcastRehearsalCommand("", "accept", "call-1");
    broadcastRehearsalQuery("");
    broadcastRehearsalConfig("", "approve", 2.0);
    broadcastRehearsalConfig("proj-a", "approve", Number.NaN);
    expect(channel.posted).toHaveLength(0);

    // Valid projectId broadcasts carry projectId
    broadcastRehearsalState("proj-a", sampleSnapshot);
    broadcastRehearsalCommand("proj-a", "accept", "call-1");
    broadcastRehearsalQuery("proj-a");
    broadcastRehearsalConfig("proj-a", "approve", 2.5);
    expect(channel.posted).toHaveLength(4);
    expect((channel.posted[0] as RehearsalStateSyncMessage).projectId).toBe("proj-a");
    expect((channel.posted[1] as RehearsalCommandMessage).projectId).toBe("proj-a");
    expect((channel.posted[2] as RehearsalQueryMessage).projectId).toBe("proj-a");
    expect((channel.posted[3] as RehearsalConfigSyncMessage).projectId).toBe("proj-a");

    // Different projectId & missing projectId incoming messages are dropped
    channel.dispatchIncoming({
      type: "rehearsal_state",
      projectId: "proj-b",
      senderId: "remote-tab",
      snapshot: sampleSnapshot,
    });
    channel.dispatchIncoming({
      type: "rehearsal_state",
      senderId: "remote-tab",
      snapshot: sampleSnapshot,
    });
    channel.dispatchIncoming({
      type: "rehearsal_cmd",
      projectId: "proj-b",
      senderId: "remote-tab",
      command: "accept",
      callId: "call-1",
    });
    channel.dispatchIncoming({
      type: "rehearsal_query",
      projectId: "proj-b",
      senderId: "remote-tab",
    });
    channel.dispatchIncoming({
      type: "rehearsal_config",
      projectId: "proj-b",
      senderId: "remote-tab",
      mode: "turbo",
      turboDelaySec: 0.5,
    });
    expect(states).toHaveLength(0);
    expect(commands).toHaveLength(0);
    expect(configs).toHaveLength(0);
    expect(queries).toBe(0);

    // Matching projectId incoming messages are delivered
    channel.dispatchIncoming({
      type: "rehearsal_state",
      projectId: "proj-a",
      senderId: "remote-tab",
      snapshot: sampleSnapshot,
    });
    channel.dispatchIncoming({
      type: "rehearsal_cmd",
      projectId: "proj-a",
      senderId: "remote-tab",
      command: "toggle_pause",
      callId: "call-1",
    });
    channel.dispatchIncoming({
      type: "rehearsal_query",
      projectId: "proj-a",
      senderId: "remote-tab",
    });
    channel.dispatchIncoming({
      type: "rehearsal_config",
      projectId: "proj-a",
      senderId: "remote-tab",
      mode: "approve",
      turboDelaySec: 4.0,
    });
    expect(states).toHaveLength(1);
    expect(commands).toEqual([{ command: "toggle_pause", callId: "call-1" }]);
    expect(configs).toEqual([{ mode: "approve", turboDelaySec: 4.0 }]);
    expect(queries).toBe(1);

    unsub();
  });

  it("isolates rehearsalStore mirrored previews and commands across projects", async () => {
    const channel = new FakeSyncChannel();
    __setWindowSyncChannelForTests(channel);
    const detach = attachRehearsalWindowSync();

    try {
      const descA = buildRehearsalDescriptor("studio_seek", { time: 1.5 }, null, {
        currentTime: 0,
        duration: 10,
      });
      const snapshotA: RehearsalSyncSnapshot = {
        activeItem: {
          callId: "proj-a-call",
          toolName: "studio_seek",
          args: { time: 1.5 },
          descriptor: descA,
          status: "previewing",
          enqueuedAt: Date.now(),
        },
        queuedCount: 0,
        mode: "turbo",
        turboDelaySec: 3.0,
        paused: false,
        remainingMs: 2400,
        totalDelayMs: 3000,
        countdownDeadline: Date.now() + 2400,
      };

      // Tab 2 open on Project B must NOT receive Project A's preview
      useRehearsalStore.getState().setActiveProjectId("proj-b");
      channel.dispatchIncoming({
        type: "rehearsal_state",
        projectId: "proj-a",
        senderId: "tab-proj-a",
        snapshot: snapshotA,
      });
      expect(useRehearsalStore.getState().queue).toHaveLength(0);

      // Standalone window for Project A mirrors Project A and tags remote commands with proj-a
      useRehearsalStore.getState().setActiveProjectId("proj-a");
      channel.dispatchIncoming({
        type: "rehearsal_state",
        projectId: "proj-a",
        senderId: "tab-proj-a",
        snapshot: snapshotA,
      });
      expect(useRehearsalStore.getState().queue).toHaveLength(1);
      expect(useRehearsalStore.getState().queue[0]?.isRemote).toBe(true);
      expect(useRehearsalStore.getState().queue[0]?.callId).toBe("proj-a-call");

      channel.posted.length = 0;
      useRehearsalStore.getState().togglePause();
      useRehearsalStore.getState().acceptActive();
      useRehearsalStore.getState().declineActive();
      const sentCmds = channel.posted as RehearsalCommandMessage[];
      expect(sentCmds.map((m) => [m.type, m.projectId, m.command, m.callId])).toEqual([
        ["rehearsal_cmd", "proj-a", "toggle_pause", "proj-a-call"],
        ["rehearsal_cmd", "proj-a", "accept", "proj-a-call"],
        ["rehearsal_cmd", "proj-a", "decline", "proj-a-call"],
      ]);

      // Switching away from proj-a immediately clears mirrored remote items
      useRehearsalStore.getState().setActiveProjectId("proj-b");
      expect(useRehearsalStore.getState().queue).toHaveLength(0);

      // Local rehearsal in Project A ignores commands & queries from Project B, accepts Project A's
      useRehearsalStore.getState().setActiveProjectId("proj-a");
      useRehearsalStore.getState().setMode("approve");
      let resolved: string | null = null;
      const p = useRehearsalStore
        .getState()
        .enqueueRehearsal({
          callId: "local-a",
          toolName: "studio_seek",
          args: { time: 1.5 },
          descriptor: descA,
        })
        .then((d) => {
          resolved = d;
          return d;
        });

      channel.posted.length = 0;
      channel.dispatchIncoming({
        type: "rehearsal_query",
        projectId: "proj-b",
        senderId: "tab-proj-b",
      });
      channel.dispatchIncoming({
        type: "rehearsal_cmd",
        projectId: "proj-b",
        senderId: "tab-proj-b",
        command: "accept",
        callId: "local-a",
      });
      expect(channel.posted).toHaveLength(0);
      expect(resolved).toBeNull();
      expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");

      // Query from Project A receives snapshot tagged with proj-a
      channel.dispatchIncoming({
        type: "rehearsal_query",
        projectId: "proj-a",
        senderId: "standalone-proj-a",
      });
      expect(channel.posted).toHaveLength(1);
      expect((channel.posted[0] as RehearsalStateSyncMessage).projectId).toBe("proj-a");

      // Command from Project A resolves local-a
      channel.dispatchIncoming({
        type: "rehearsal_cmd",
        projectId: "proj-a",
        senderId: "standalone-proj-a",
        command: "accept",
        callId: "local-a",
      });
      expect(await p).toBe("accept");

      // Project A now has an "applying" item (resolver already removed) + telemetryPulse:
      // switching activeProjectId to proj-b MUST clear applying item, pulse, and broadcast clear under proj-a!
      useRehearsalStore.getState().pushTelemetryPulse({
        toolName: "studio_look",
        kind: "scan",
        label: "Scanning",
      });
      expect(useRehearsalStore.getState().queue[0]?.status).toBe("applying");
      expect(useRehearsalStore.getState().telemetryPulse).not.toBeNull();

      channel.posted.length = 0;
      useRehearsalStore.getState().setActiveProjectId("proj-b");
      expect(useRehearsalStore.getState().queue).toHaveLength(0);
      expect(useRehearsalStore.getState().telemetryPulse).toBeNull();
      expect(useRehearsalStore.getState().recentFeedback).toBeNull();
      const clearMsg = channel.posted.find(
        (m): m is RehearsalStateSyncMessage =>
          Boolean(m && typeof m === "object" && (m as { type?: string }).type === "rehearsal_state"),
      );
      expect(clearMsg?.projectId).toBe("proj-a");
      expect(clearMsg?.snapshot.activeItem).toBeNull();

      // Companion window switching mode/delay broadcasts rehearsal_config ONLY (never wipes activeItem: null)
      useRehearsalStore.getState().setActiveProjectId("proj-a", { role: "companion" });
      channel.posted.length = 0;
      useRehearsalStore.getState().setMode("turbo");
      useRehearsalStore.getState().setTurboDelaySec(4.0);
      expect(channel.posted.every((m) => (m as { type?: string }).type === "rehearsal_config")).toBe(true);
      expect(channel.posted.every((m) => (m as { projectId?: string }).projectId === "proj-a")).toBe(true);

      // Companion switching away from proj-a does NOT broadcast activeItem: null
      channel.posted.length = 0;
      useRehearsalStore.getState().setActiveProjectId("proj-b", { role: "companion" });
      expect(channel.posted).toHaveLength(0);

      // Host paused in Approve on proj-a ignores rehearsal_config from proj-b, accepts rehearsal_config from proj-a
      useRehearsalStore.getState().setActiveProjectId("proj-a", { role: "host" });
      useRehearsalStore.getState().setMode("approve");
      let approvedFromConfig: string | null = null;
      const pCfg = useRehearsalStore
        .getState()
        .enqueueRehearsal({
          callId: "cfg-a",
          toolName: "studio_seek",
          args: { time: 1.5 },
          descriptor: descA,
        })
        .then((d) => {
          approvedFromConfig = d;
          return d;
        });

      channel.dispatchIncoming({
        type: "rehearsal_config",
        projectId: "proj-b",
        senderId: "tab-proj-b",
        mode: "turbo",
        turboDelaySec: 0.5,
      });
      await new Promise((r) => setTimeout(r, 120));
      expect(useRehearsalStore.getState().mode).toBe("approve");
      expect(approvedFromConfig).toBeNull();

      // Same-project rehearsal_config switches proj-a to Turbo 0.5s and auto-accepts
      channel.dispatchIncoming({
        type: "rehearsal_config",
        projectId: "proj-a",
        senderId: "standalone-proj-a",
        mode: "turbo",
        turboDelaySec: 0.5,
      });
      expect(useRehearsalStore.getState().mode).toBe("turbo");
      expect(await pCfg).toBe("accept");
      useRehearsalStore.getState().finishActive("cfg-a", "applied");

      // Idle host responds to same-project rehearsal_query with its current rehearsal_config
      channel.posted.length = 0;
      channel.dispatchIncoming({
        type: "rehearsal_query",
        projectId: "proj-a",
        senderId: "standalone-proj-a",
      });
      expect(channel.posted).toHaveLength(1);
      expect((channel.posted[0] as RehearsalConfigSyncMessage).type).toBe("rehearsal_config");
      expect((channel.posted[0] as RehearsalConfigSyncMessage).projectId).toBe("proj-a");
    } finally {
      detach();
    }
  });
});

describe("rehearsalShortcuts (isTypingTarget & handleRehearsalKeyDown)", () => {
  afterEach(() => {
    const store = useRehearsalStore.getState();
    store.resetAll();
    store.setMode("turbo");
    store.setTurboDelaySec(REHEARSAL_DEFAULT_DELAY_SEC);
  });

  it("allows non-text inputs (range, checkbox, radio, button) while blocking text inputs, textarea, select, contenteditable, cm-editor, and xterm", () => {
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "range" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "RANGE" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "checkbox" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "radio" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "button" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "button" }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "div", attrs: { contenteditable: "false" } }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "div", attrs: { contenteditable: "FALSE" } }) as unknown as EventTarget)).toBe(false);
    expect(
      isTypingTarget(
        makeMockElement({
          tag: "span",
          isContentEditable: false,
          parent: makeMockElement({ tag: "div", attrs: { contenteditable: "true" }, isContentEditable: true }),
        }) as unknown as EventTarget,
      ),
    ).toBe(false);
    expect(isTypingTarget(makeMockElement({ tag: "div", isContentEditable: true }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(null)).toBe(false);

    expect(isTypingTarget(makeMockElement({ tag: "input", type: "text" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "input" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "password" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "input", type: "search" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "textarea" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "select" }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "div", attrs: { contenteditable: "true" } }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "div", classes: ["cm-editor"] }) as unknown as EventTarget)).toBe(true);
    expect(
      isTypingTarget(
        makeMockElement({
          tag: "span",
          parent: makeMockElement({ tag: "div", classes: ["cm-editor"] }),
        }) as unknown as EventTarget,
      ),
    ).toBe(true);
    expect(isTypingTarget(makeMockElement({ tag: "div", classes: ["xterm"] }) as unknown as EventTarget)).toBe(true);
  });

  it("handles A/D/Esc/P when <input type='range'> is focused and blocks them inside <input type='text'> and <textarea>", async () => {
    const desc = buildRehearsalDescriptor("studio_seek", { time: 2.0 }, null, {
      currentTime: 0,
      duration: 10,
    });
    const rangeInput = makeMockElement({ tag: "input", type: "range" });
    const textInput = makeMockElement({ tag: "input", type: "text" });
    const textArea = makeMockElement({ tag: "textarea" });

    // 1. Turbo mode: P pauses/resumes and Esc declines from range slider, but text/textarea are blocked
    useRehearsalStore.getState().setMode("turbo");
    useRehearsalStore.getState().setTurboDelaySec(5.0);
    const p1 = useRehearsalStore.getState().enqueueRehearsal({
      callId: "kb-1",
      toolName: "studio_seek",
      args: { time: 2.0 },
      descriptor: desc,
    });

    for (const target of [textInput, textArea]) {
      for (const key of ["a", "d", "Escape", "p"]) {
        const k = makeKeyEvent(key, target);
        expect(handleRehearsalKeyDown(k.event)).toBe(false);
        expect(k.wasPrevented()).toBe(false);
      }
    }
    expect(useRehearsalStore.getState().paused).toBe(false);
    expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");

    // Modifier keys, repeated keys, IME composition, and already-prevented events should not fire
    expect(handleRehearsalKeyDown(makeKeyEvent("a", rangeInput, { ctrlKey: true }).event)).toBe(false);
    expect(handleRehearsalKeyDown(makeKeyEvent("a", rangeInput, { repeat: true }).event)).toBe(false);
    expect(handleRehearsalKeyDown(makeKeyEvent("a", rangeInput, { isComposing: true }).event)).toBe(false);
    expect(handleRehearsalKeyDown(makeKeyEvent("a", rangeInput, { defaultPrevented: true }).event)).toBe(false);

    // P from range input toggles pause/resume
    const pauseEv = makeKeyEvent("p", rangeInput);
    expect(handleRehearsalKeyDown(pauseEv.event)).toBe(true);
    expect(pauseEv.wasPrevented()).toBe(true);
    expect(pauseEv.wasStopped()).toBe(true);
    expect(useRehearsalStore.getState().paused).toBe(true);

    const resumeEv = makeKeyEvent("P", rangeInput);
    expect(handleRehearsalKeyDown(resumeEv.event)).toBe(true);
    expect(useRehearsalStore.getState().paused).toBe(false);

    // Escape from range input declines immediately
    const escEv = makeKeyEvent("Escape", rangeInput);
    expect(handleRehearsalKeyDown(escEv.event)).toBe(true);
    expect(await p1).toBe("decline");
    useRehearsalStore.getState().finishActive("kb-1", "declined");

    // 2. Approval mode: A accepts and D declines from range input (P is ignored in approve mode)
    useRehearsalStore.getState().setMode("approve");
    const p2 = useRehearsalStore.getState().enqueueRehearsal({
      callId: "kb-2",
      toolName: "studio_seek",
      args: { time: 2.0 },
      descriptor: desc,
    });
    expect(handleRehearsalKeyDown(makeKeyEvent("p", rangeInput).event)).toBe(false);
    expect(handleRehearsalKeyDown(makeKeyEvent("a", rangeInput).event)).toBe(true);
    expect(await p2).toBe("accept");
    useRehearsalStore.getState().finishActive("kb-2", "applied");

    const p3 = useRehearsalStore.getState().enqueueRehearsal({
      callId: "kb-3",
      toolName: "studio_seek",
      args: { time: 2.0 },
      descriptor: desc,
    });
    expect(handleRehearsalKeyDown(makeKeyEvent("d", rangeInput).event)).toBe(true);
    expect(await p3).toBe("decline");
    useRehearsalStore.getState().finishActive("kb-3", "declined");
  });

  it("yields A/D/P/Escape when a blocking modal dialog is open", async () => {
    const desc = buildRehearsalDescriptor("studio_seek", { time: 2.0 }, null, {
      currentTime: 0,
      duration: 10,
    });
    useRehearsalStore.getState().setMode("approve");
    const p = useRehearsalStore.getState().enqueueRehearsal({
      callId: "kb-modal",
      toolName: "studio_seek",
      args: { time: 2.0 },
      descriptor: desc,
    });

    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (sel: string) =>
        sel === '[role="dialog"][aria-modal="true"]' ? { role: "dialog" } : null,
    };
    try {
      const btn = makeMockElement({ tag: "button" });
      for (const key of ["a", "d", "Escape", "p"]) {
        const k = makeKeyEvent(key, btn);
        expect(handleRehearsalKeyDown(k.event)).toBe(false);
        expect(k.wasPrevented()).toBe(false);
      }
      expect(useRehearsalStore.getState().queue[0]?.status).toBe("previewing");
    } finally {
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    }

    // Once modal is gone, pressing A works immediately
    expect(handleRehearsalKeyDown(makeKeyEvent("a", makeMockElement({ tag: "button" })).event)).toBe(
      true,
    );
    expect(await p).toBe("accept");
    useRehearsalStore.getState().finishActive("kb-modal", "applied");
  });
});
