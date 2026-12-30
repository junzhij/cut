import { findStartTags } from "@cut/core/compiler/html-document";
import { STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR } from "@cut/core/studio-preview-mark";
import { parseHTML } from "@cut/parsers/linkedom";

/**
 * Maximum number of `<video>` elements allowed to keep an eager `src` attribute in initial
 * live Studio preview HTML before the runtime decoder budget takes over.
 *
 * Compositions with `<= MAX_INITIAL_PREVIEW_VIDEOS` videos pass through byte-for-byte unchanged.
 * Final headless export (`capture: true`) never calls this transform.
 */
export const MAX_INITIAL_PREVIEW_VIDEOS = 6;

function resolveAuthoredStartSeconds(el: Element): number {
  let total = 0;
  let sawNumeric = false;
  for (let node: Element | null = el; node; node = node.parentElement) {
    const raw = node.getAttribute("data-start");
    if (raw === null) continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      total += n;
      sawNumeric = true;
    }
  }
  return sawNumeric ? total : 0;
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let i = start; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

const SRC_ATTR_RE = /(\s)src(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))/i;
const PRELOAD_ATTR_RE = /(\s)preload(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))/i;

function rewriteVideoStartTag(tag: string): string {
  let next = tag;
  if (SRC_ATTR_RE.test(next) && !next.includes(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR)) {
    next = next.replace(SRC_ATTR_RE, `$1${STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR}$2`);
  }
  if (PRELOAD_ATTR_RE.test(next)) {
    next = next.replace(PRELOAD_ATTR_RE, '$1preload="none"');
  } else if (next.endsWith("/>")) {
    next = `${next.slice(0, -2)} preload="none"/>`;
  } else if (next.endsWith(">")) {
    next = `${next.slice(0, -1)} preload="none">`;
  }
  return next;
}

function rewriteChildSources(innerHtml: string): string {
  return innerHtml.replace(/<source\b[^>]*>/gi, (sourceTag) => {
    if (!SRC_ATTR_RE.test(sourceTag) || sourceTag.includes(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR)) {
      return sourceTag;
    }
    return sourceTag.replace(SRC_ATTR_RE, `$1${STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR}$2`);
  });
}

function findMatchingVideoClose(html: string, afterStartTag: number): number {
  const lower = html.toLowerCase();
  const closeIdx = lower.indexOf("</video", afterStartTag);
  if (closeIdx < 0) return -1;
  const closeEnd = html.indexOf(">", closeIdx);
  return closeEnd >= 0 ? closeEnd + 1 : -1;
}

/**
 * Preview-only HTML safety guard: when a composition contains more than `maxActive` `<video>`
 * elements (e.g., an accidental 36-clip review wall or a long multi-clip sequence), moves `src`
 * to `data-hf-deferred-src` and stamps `preload="none"` on videos beyond the initial budget so
 * Chromium / macOS VideoToolbox (`VTDecoderXPCService`) never opens dozens of hardware decoders
 * simultaneously before the runtime playhead scheduler runs.
 */
export function capPreviewVideos(
  html: string,
  maxActive = MAX_INITIAL_PREVIEW_VIDEOS,
): string {
  if (!/<!doctype|<html[\s>]/i.test(html)) return html;
  const cap = Math.max(1, Math.floor(maxActive));
  const tags = findStartTags(html, "video");
  if (tags.length <= cap) return html;

  const parsedVideos = [...parseHTML(html).document.querySelectorAll("video")];
  if (tags.length !== parsedVideos.length) {
    // Fallback: keep first `cap` tags in document order if parser count diverges
    const keepIndices = new Set<number>();
    for (let i = 0; i < cap; i++) keepIndices.add(i);
    return rewriteOverflowVideos(html, tags, keepIndices);
  }

  // Prioritize videos active at t=0 (or nearest start time), breaking ties by document order.
  const ranked = parsedVideos
    .map((el, index) => ({
      index,
      start: resolveAuthoredStartSeconds(el),
      hasSrc:
        el.hasAttribute("src") ||
        el.querySelector("source[src]") !== null,
    }))
    .filter((entry) => entry.hasSrc);

  if (ranked.length <= cap) return html;

  ranked.sort((a, b) => a.start - b.start || a.index - b.index);
  const keepIndices = new Set<number>(ranked.slice(0, cap).map((r) => r.index));
  return rewriteOverflowVideos(html, tags, keepIndices);
}

function rewriteOverflowVideos(
  html: string,
  tags: number[],
  keepIndices: Set<number>,
): string {
  const parts: string[] = [];
  let cursor = 0;

  for (let i = 0; i < tags.length; i++) {
    if (keepIndices.has(i)) continue;
    const tagStart = tags[i]!;
    if (tagStart < cursor) continue;
    const tagEnd = findTagEnd(html, tagStart);
    if (tagEnd < 0) continue;

    const rawStartTag = html.slice(tagStart, tagEnd + 1);
    const rewrittenStart = rewriteVideoStartTag(rawStartTag);
    const isSelfClosing = rawStartTag.endsWith("/>");
    const closeEnd = isSelfClosing ? tagEnd + 1 : findMatchingVideoClose(html, tagEnd + 1);

    parts.push(html.slice(cursor, tagStart), rewrittenStart);

    if (!isSelfClosing && closeEnd > tagEnd + 1) {
      const inner = html.slice(tagEnd + 1, closeEnd);
      parts.push(rewriteChildSources(inner));
      cursor = closeEnd;
    } else {
      cursor = tagEnd + 1;
    }
  }

  parts.push(html.slice(cursor));
  return parts.join("");
}
