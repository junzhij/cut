import { parseStrictFiniteTimingNumber, readMediaStart } from "./playbackRate";
import {
  authoredSrcOf,
  holdsWhenIdle,
  isHeldUntilDue,
  noteNewAddress,
  parkedSourceChildren,
  recordOpenedAtInPoint,
  unproxiedSrc,
  heldForCopy,
} from "./proxySrc";
import { createRuntimeStartTimeResolver } from "./startResolver";
import { readMediaRenderId } from "./renderFrameSibling";
import { defersMedia } from "./timedClipHide";
import {
  capturePageIn,
  inPlayerFrame,
  servedToStudio,
  STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR,
  STUDIO_PREVIEW_VIDEO_CAP_MESSAGE,
} from "../studioPreviewMark";
import { postRuntimeMessage } from "./bridge";
import { swallow } from "./diagnostics";
import { runtimeLoad } from "./runtimeLoad";
import { isChromium, isWebKit, seekMediaElement, browserReadyState } from "./mediaClock";
import { setRuntimePreload } from "./runtimeAttributes";

const MEDIA_EDGE_SECONDS = 0.1;

/**
 * Hard ceiling on simultaneous `<video>` elements allowed to keep an active decoder (`src`/`<source>`)
 * in live Studio / player preview. Prevents macOS `VTDecoderXPCService` and GPU `SharedImageStub`
 * from spiking into multi-GB OOM when a composition contains dozens of 4K `<video>` elements.
 */
export const DEFAULT_MAX_ACTIVE_PREVIEW_VIDEOS = 6;

type VideoCapWindow = Window & {
  __HF_MAX_PREVIEW_VIDEOS?: number;
  __hfMediaDeferral?: MutationObserver;
  __hfVideoCapNoticeKey?: string;
};

export function getMaxActivePreviewVideos(): number {
  if (typeof window !== "undefined") {
    const override = (window as VideoCapWindow).__HF_MAX_PREVIEW_VIDEOS;
    if (typeof override === "number" && Number.isFinite(override) && override >= 1) {
      return Math.floor(override);
    }
  }
  return DEFAULT_MAX_ACTIVE_PREVIEW_VIDEOS;
}

export function isPreviewVideoCapActive(): boolean {
  if (typeof document === "undefined") return false;
  return defersMedia() && !capturePageIn(document);
}

export function hasActiveVideoSource(
  media: Pick<Element, "hasAttribute" | "querySelector">,
): boolean {
  return media.hasAttribute("src") || media.querySelector("source[src]") !== null;
}

type PreloadableMedia = Pick<
  HTMLMediaElement,
  | "id"
  | "tagName"
  | "getAttribute"
  | "querySelectorAll"
  | "preload"
  | "readyState"
  | "networkState"
  | "error"
  | "load"
>;

type Loaded = { list: string; preload: "auto" | "metadata" };
const loadedFor = new WeakMap<object, Loaded>();
const sourceList = (media: PreloadableMedia) =>
  [
    media.getAttribute("src"),
    ...[...media.querySelectorAll("source")].map((el) => el.getAttribute("src")),
  ].join(" ");

function loadOncePerList(media: PreloadableMedia, preload: Loaded["preload"]): void {
  const list = sourceList(media);
  const last = loadedFor.get(media);
  const ended = media.error !== null || media.networkState === 3;
  const covered = last?.list === list && (last.preload === "auto" || preload === "metadata");
  if (covered && !ended) return;
  loadedFor.set(media, { list, preload });
  runtimeLoad(media);
}

export function isRenderFrameVideo(
  media: Pick<Element, "getAttribute" | "id" | "tagName">,
): boolean {
  const ids = (window as Window & { __HF_RENDER_FRAME_VIDEO_IDS?: readonly string[] })
    .__HF_RENDER_FRAME_VIDEO_IDS;
  return media.tagName === "VIDEO" && ids?.includes(readMediaRenderId(media) ?? "") === true;
}

export function preloadMedia(media: PreloadableMedia): void {
  if (isRenderFrameVideo(media)) return;
  if (media.tagName === "VIDEO" && isHeldUntilDue(media as unknown as Element)) return;
  if (media.preload !== "auto") setRuntimePreload(media, "auto");
  // load() resets an in-flight video fetch, discarding its selected resource and buffered data.
  const videoAlreadyLoading = media.tagName === "VIDEO" && media.networkState === 2;
  if (browserReadyState(media) < 3 && !videoAlreadyLoading) loadOncePerList(media, "auto");
}

export function prefetchMedia(media: PreloadableMedia): void {
  if (!isChromium()) return preloadMedia(media);
  if (isRenderFrameVideo(media)) return;
  if (media.tagName === "VIDEO" && isHeldUntilDue(media as unknown as Element)) return;
  if (media.preload !== "metadata") setRuntimePreload(media, "metadata");
  if (browserReadyState(media) === 0 && media.networkState !== 2)
    loadOncePerList(media, "metadata");
}

const pendingPlaybackStart = new WeakMap<HTMLMediaElement, () => void>();

function cancelPlaybackStart(media: HTMLMediaElement): void {
  pendingPlaybackStart.get(media)?.();
}

export const hidingNotPainted = new WeakMap<HTMLMediaElement, object>();

export function waitsForHidingToPaint(media: HTMLMediaElement): boolean {
  const nothingIsPainted = document.visibilityState === "hidden";
  return !nothingIsPainted && hidingNotPainted.has(media);
}

export function prepareUpcomingMedia(media: HTMLMediaElement, isUpcoming: () => boolean): void {
  cancelPlaybackStart(media);
  if (isRenderFrameVideo(media)) return;
  const prepare = () => {
    if (!media.isConnected || !media.paused || media.seeking || !isUpcoming()) return;
    const start = readMediaStart(media);
    if (Math.abs(media.currentTime - start) <= 0.02) return;
    try {
      seekMediaElement(media, start);
    } catch (error) {
      swallow("runtime.preload.playbackStart", error);
    }
  };
  if (browserReadyState(media) > 0) {
    prepare();
    return;
  }
  const cancel = () => {
    media.removeEventListener("loadedmetadata", loaded);
    media.removeEventListener("error", cancel);
    media.removeEventListener("abort", cancel);
    pendingPlaybackStart.delete(media);
  };
  const loaded = () => {
    cancel();
    prepare();
  };
  pendingPlaybackStart.set(media, cancel);
  media.addEventListener("loadedmetadata", loaded);
  media.addEventListener("error", cancel);
  if (isWebKit()) media.addEventListener("abort", cancel);
}

/** Ends a fetch in flight for good, which preload none alone does not. */
export function stopMediaDownload(media: HTMLMediaElement): void {
  cancelPlaybackStart(media);
  loadedFor.delete(media);
  for (const source of media.querySelectorAll("source")) source.remove();
  media.removeAttribute("src");
  runtimeLoad(media);
}

export function wholeFileBuffered(media: HTMLMediaElement): boolean {
  const { buffered, duration } = media;
  return (
    Number.isFinite(duration) &&
    duration > 0 &&
    buffered.length === 1 &&
    buffered.start(0) <= MEDIA_EDGE_SECONDS &&
    buffered.end(0) >= duration - MEDIA_EDGE_SECONDS
  );
}

export function releaseMedia(media: HTMLMediaElement, whenBuffered = false): void {
  if (
    media.tagName === "VIDEO" &&
    isPreviewVideoCapActive() &&
    whenBuffered &&
    (holdsWhenIdle(media) ||
      document.querySelectorAll("video").length > getMaxActivePreviewVideos())
  ) {
    parkVideoElement(media);
    return;
  }
  if (media.querySelector("source") || (!whenBuffered && wholeFileBuffered(media))) return;
  if (holdsWhenIdle(media)) return holdUntilDue(media);
  const src = media.getAttribute("src");
  if (src === null || servedToStudio(document)) {
    stopMediaDownload(media);
    if (src !== null) media.setAttribute("src", src);
    return;
  }
  cancelPlaybackStart(media);
  loadedFor.delete(media);
  media.removeAttribute("src");
  media.setAttribute("src", src);
}

const COMPOSITION_HOST = "[data-composition-src], [data-composition-id], [data-composition-file]";

export function silentVideoSection(element: Element): Element | null {
  if (isWebKit()) return null;
  if (element.localName !== "video" || !element.hasAttribute("muted")) return null;
  if (!element.hasAttribute("data-hf-auto-start") || element.getAttribute("data-start") !== "0")
    return null;
  const section = element.parentElement?.closest(`[data-start], ${COMPOSITION_HOST}`);
  return section &&
    !section.matches(COMPOSITION_HOST) &&
    (parseStrictFiniteTimingNumber(section.getAttribute("data-duration")) ?? 0) > 0
    ? section
    : null;
}

export function lengthIsAuthored(media: Element): boolean {
  return (parseStrictFiniteTimingNumber(media.getAttribute("data-duration")) ?? 0) > 0;
}

const LONG_SOURCE_BYTES = 32 * 1024 * 1024;
const sourceBytes = new Map<string, Promise<number | null>>();

const knownBytes = new Map<string, number>();

export function isLongSource(el: Element): boolean {
  const src = unproxiedSrc(el);
  if (!src) return false;
  try {
    return (knownBytes.get(new URL(src, document.baseURI).href) ?? 0) >= LONG_SOURCE_BYTES;
  } catch {
    return false;
  }
}

export function bytesOfSource(src: string): Promise<number | null> {
  let url: string;
  try {
    url = new URL(src, document.baseURI).href;
  } catch {
    return Promise.resolve(null);
  }
  const known = sourceBytes.get(url);
  if (known) return known;
  const asked = (async () => {
    const abort = new AbortController();
    try {
      const response = await fetch(url, { headers: { Range: "bytes=0-0" }, signal: abort.signal });
      const total =
        /\/(\d+)$/.exec(response.headers.get("content-range") ?? "")?.[1] ??
        (response.status === 200 ? response.headers.get("content-length") : null);
      if (total === null) return null;
      knownBytes.set(url, Number(total));
      return Number(total);
    } catch {
      return null;
    } finally {
      abort.abort();
    }
  })();
  sourceBytes.set(url, asked);
  return asked;
}

function openAtInPoint(el: HTMLMediaElement): void {
  const src = el.getAttribute("src");
  const start = readMediaStart(el);
  // Only the player: Studio copies and saves what it reads from the page, and must never see the fragment.
  if (!inPlayerFrame(document) || !src || src.includes("#") || el.loop) return;
  if (el.querySelector("source")) return;
  if (!(start > 0)) return;
  const written = `${src}#t=${start}`;
  recordOpenedAtInPoint(el, src, written);
  el.setAttribute("src", written);
}

/** Absorbs server-stamped `data-hf-deferred-src` into runtime hold records without opening a decoder. */
export function hydrateDeferredVideo(el: HTMLMediaElement): boolean {
  if (el.tagName !== "VIDEO") return false;
  let hydrated = false;
  const deferredSrc = el.getAttribute(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR);
  if (deferredSrc !== null) {
    el.removeAttribute(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR);
    if (!el.hasAttribute("src")) {
      recordOpenedAtInPoint(el, deferredSrc, null, true);
      setRuntimePreload(el, "none");
    }
    hydrated = true;
  }
  const deferredSources = Array.from(
    el.querySelectorAll(`source[${STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR}]`),
  );
  if (deferredSources.length > 0) {
    const snapshots: Array<Array<[string, string]>> = [];
    for (const s of Array.from(el.querySelectorAll("source"))) {
      const attrs: Array<[string, string]> = [];
      for (const a of Array.from(s.attributes)) {
        if (a.name === STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR) {
          attrs.push(["src", a.value]);
        } else {
          attrs.push([a.name, a.value]);
        }
      }
      snapshots.push(attrs);
      s.remove();
    }
    if (snapshots.length > 0) {
      parkedSourceChildren.set(el, snapshots);
      setRuntimePreload(el, "none");
      hydrated = true;
    }
  }
  return hydrated;
}

/**
 * Truly evicts a `<video>` element's hardware decoder by pausing it, removing `src` / `<source>`
 * children, setting `preload="none"`, and calling `load()` WITHOUT re-setting `src`.
 * Original authored `src` / `<source>` metadata stays preserved in WeakMaps so Studio edits
 * and playhead scrubs restore it seamlessly.
 */
export function parkVideoElement(el: HTMLMediaElement): boolean {
  if (el.tagName !== "VIDEO" || isRenderFrameVideo(el)) return false;
  hydrateDeferredVideo(el);
  if (!hasActiveVideoSource(el) && isHeldUntilDue(el)) {
    return false;
  }

  try {
    if (!el.paused) el.pause();
  } catch {
    // ignore pause errors in mock DOMs
  }

  const sources = Array.from(el.querySelectorAll("source"));
  if (sources.length > 0) {
    const snapshots = sources.map((s) =>
      Array.from(s.attributes).map((a): [string, string] => [
        a.name === STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR ? "src" : a.name,
        a.value,
      ]),
    );
    parkedSourceChildren.set(el, snapshots);
    setRuntimePreload(el, "none");
    stopMediaDownload(el);
    return true;
  }

  const authored = unproxiedSrc(el) ?? el.getAttribute("src");
  if (authored === null) return false;
  setRuntimePreload(el, "none");
  recordOpenedAtInPoint(el, authored, null, true);
  stopMediaDownload(el);
  return true;
}

// WebKit opens the file for any clip that has a src, whatever its preload: a later clip of a long file has none.
function holdUntilDue(el: HTMLMediaElement): void {
  const authored = unproxiedSrc(el);
  if (authored === null) return;
  recordOpenedAtInPoint(el, authored, null, true);
  stopMediaDownload(el);
}

export const comesBackWhenDue = (el: HTMLMediaElement): boolean =>
  isHeldUntilDue(el) && !heldForCopy.has(el);

export function giveBackWhenDue(el: HTMLMediaElement): void {
  hydrateDeferredVideo(el);
  if (!comesBackWhenDue(el)) return;
  const parkedSources = parkedSourceChildren.get(el);
  if (parkedSources && parkedSources.length > 0) {
    parkedSourceChildren.delete(el);
    const doc = el.ownerDocument ?? document;
    for (const attrs of parkedSources) {
      const source = doc.createElement("source");
      for (const [k, v] of attrs) source.setAttribute(k, v);
      el.appendChild(source);
    }
    noteNewAddress(el);
    return;
  }
  const authored = authoredSrcOf(el);
  if (authored === null) return;
  const start = readMediaStart(el);
  const useMediaFragment = isWebKit() && inPlayerFrame(document) && start > 0;
  const written = useMediaFragment ? `${authored}#t=${start}` : authored;
  recordOpenedAtInPoint(el, authored, written, true);
  noteNewAddress(el);
  el.setAttribute("src", written);
}

/**
 * Enforces a hard concurrent active `<video>` decoder cap across the preview document.
 * Evicts excess `<video>` elements FIRST (releasing hardware decoders before opening new ones),
 * then optionally restores the top `cap` highest-priority videos near the playhead.
 */
export function enforcePreviewVideoBudget(
  prioritizedVideos: readonly HTMLVideoElement[] = [],
  options: { restoreAllowed?: boolean } = {},
): { totalVideos: number; activeCount: number; parkedCount: number; cap: number } {
  const cap = getMaxActivePreviewVideos();
  if (!isPreviewVideoCapActive()) {
    return { totalVideos: 0, activeCount: 0, parkedCount: 0, cap };
  }

  const allVideos = Array.from(document.querySelectorAll("video")).filter(
    (v) => v.isConnected && !isRenderFrameVideo(v),
  );
  for (const v of allVideos) hydrateDeferredVideo(v);

  if (allVideos.length <= cap) {
    return {
      totalVideos: allVideos.length,
      activeCount: allVideos.filter((v) => hasActiveVideoSource(v)).length,
      parkedCount: allVideos.filter((v) => !hasActiveVideoSource(v)).length,
      cap,
    };
  }

  const ordered: HTMLVideoElement[] = [];
  const seen = new Set<HTMLVideoElement>();
  for (const v of prioritizedVideos) {
    if (v && v.isConnected && !isRenderFrameVideo(v) && !seen.has(v)) {
      seen.add(v);
      ordered.push(v);
    }
  }
  for (const v of allVideos) {
    if (!seen.has(v)) {
      seen.add(v);
      ordered.push(v);
    }
  }

  const allowed = new Set<HTMLVideoElement>(ordered.slice(0, cap));

  // Evict FIRST so peak concurrent VideoToolbox/GPU decoders never transiently exceeds `cap`.
  for (const v of allVideos) {
    if (!allowed.has(v) && (hasActiveVideoSource(v) || browserReadyState(v) > 0)) {
      parkVideoElement(v);
    }
  }

  if (options.restoreAllowed !== false) {
    for (const v of allowed) {
      if (comesBackWhenDue(v)) giveBackWhenDue(v);
    }
  }

  let activeCount = 0;
  let parkedCount = 0;
  for (const v of allVideos) {
    if (hasActiveVideoSource(v)) activeCount += 1;
    else parkedCount += 1;
  }

  if (parkedCount > 0 && typeof window !== "undefined") {
    const noticeKey = `${allVideos.length}:${cap}:${parkedCount}`;
    const win = window as VideoCapWindow;
    if (win.__hfVideoCapNoticeKey !== noticeKey) {
      win.__hfVideoCapNoticeKey = noticeKey;
      try {
        postRuntimeMessage({
          source: "hf-preview",
          type: STUDIO_PREVIEW_VIDEO_CAP_MESSAGE,
          totalVideos: allVideos.length,
          activeCap: cap,
          parkedCount,
        });
      } catch {
        // ignore if bridge unavailable
      }
      console.warn(
        `[hyperframes] Preview video decoder cap active: keeping ${activeCount}/${allVideos.length} <video> elements decoded (cap=${cap}, parked=${parkedCount}) to prevent hardware decoder OOM.`,
      );
    }
  }

  return { totalVideos: allVideos.length, activeCount, parkedCount, cap };
}

// One WebKit began reading at parse opens at its in-point instead: its metadata then costs little.
const holdable = (el: HTMLMediaElement, src: string) =>
  el.preload === "none" &&
  el.networkState !== 2 &&
  !src.includes("#") &&
  !el.loop &&
  !el.querySelector("source");

function openLongSourceAtInPoint(
  el: HTMLMediaElement,
  later: boolean,
  opened: () => void,
  notLong?: () => void,
): void {
  const src = el.getAttribute("src");
  if (!isWebKit() || !inPlayerFrame(document) || !src) return notLong?.();
  void bytesOfSource(src).then((bytes) => {
    if (bytes === null || bytes < LONG_SOURCE_BYTES) return notLong?.();
    if (el.getAttribute("src") !== src || !el.paused || el.seeking) return;
    if (later && holdable(el, src)) return holdUntilDue(el);
    openAtInPoint(el);
    opened();
  });
}

function waitsForSection(el: Element): boolean {
  return servedToStudio(document) && silentVideoSection(el) !== null;
}

function canDeferMedia(el: Element, section: boolean): boolean {
  return section || lengthIsAuthored(el) || capturePageIn(document);
}

type DeferralWindow = VideoCapWindow;

/** Preview only: later clips parse at preload none, as Chromium ignores a none set mid-fetch.
 * Also enforces the hard concurrent `<video>` decoder budget across both Chromium/Electron and WebKit.
 * One watcher per page: a runtime evaluated again replaces the last one's. */
export function deferMediaUntilDue(): void {
  const win = window as DeferralWindow;
  win.__hfMediaDeferral?.disconnect();
  win.__hfMediaDeferral = undefined;
  win.__hfVideoCapNoticeKey = undefined;
  if (!defersMedia()) return;

  const capActive = isPreviewVideoCapActive();
  const defer = (el: Element, startInFilm: (el: Element) => number, parsedEarly = false) => {
    const media = el as HTMLMediaElement;
    if (media.tagName === "VIDEO") hydrateDeferredVideo(media);
    const start = parseStrictFiniteTimingNumber(el.getAttribute("data-start"));
    const section = waitsForSection(el);
    if (start == null || !canDeferMedia(el, section)) return;
    const authoredPreload = media.preload;
    const later = section || startInFilm(el) > 0;
    if (later) setRuntimePreload(media, "none");
    const restore = () => setRuntimePreload(media, authoredPreload);
    openLongSourceAtInPoint(media, later, restore, later && parsedEarly ? restore : undefined);
  };

  const enforceInitialCapIfOverBudget = (startInFilm: (el: Element) => number) => {
    if (!capActive) return;
    const videos = Array.from(document.querySelectorAll("video")).filter(
      (v) => v.isConnected && !isRenderFrameVideo(v),
    );
    if (videos.length <= getMaxActivePreviewVideos()) return;
    const ranked = videos
      .map((v, idx) => ({ v, start: startInFilm(v), idx }))
      .sort((a, b) => a.start - b.start || a.idx - b.idx)
      .map((entry) => entry.v);
    enforcePreviewVideoBudget(ranked, { restoreAllowed: false });
  };

  win.__hfMediaDeferral = new MutationObserver((records) => {
    const startInFilm = createRuntimeStartTimeResolver({}).resolveMediaStartForElement;
    let sawVideo = false;
    for (const record of records)
      for (const node of record.addedNodes) {
        if (node.nodeType !== 1) continue;
        const el = node as Element;
        if (el.matches("video, audio")) {
          if (el.tagName === "VIDEO") sawVideo = true;
          defer(el, startInFilm);
        }
        for (const media of el.querySelectorAll("video, audio")) {
          if (media.tagName === "VIDEO") sawVideo = true;
          defer(media, startInFilm);
        }
      }
    if (sawVideo) enforceInitialCapIfOverBudget(startInFilm);
  });
  win.__hfMediaDeferral.observe(document.documentElement, { childList: true, subtree: true });

  const startInFilm = createRuntimeStartTimeResolver({}).resolveMediaStartForElement;
  if (isWebKit()) {
    for (const media of document.querySelectorAll("video, audio")) defer(media, startInFilm, true);
  } else {
    for (const video of document.querySelectorAll("video")) hydrateDeferredVideo(video);
  }
  enforceInitialCapIfOverBudget(startInFilm);
}
