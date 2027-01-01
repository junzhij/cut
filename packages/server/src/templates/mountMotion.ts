import type { RegistryItem } from "@cut/core/registry";
import { parseHTML } from "@cut/parsers/linkedom";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../projects/projectStatePaths.js";
import { TemplateMarketError } from "./errors.js";
import { escapeHtml, type MotionValue } from "./motionValues.js";

const PAGE = "index.html";
const ROOT_TAG_RE = /<[a-z][^>]*\bdata-composition-id\s*=[^>]*>/i;
const DURATION_RE = /(\bdata-duration\s*=\s*)(["'])([^"']*)\2/i;

/** What an insertion changed in the page, so that it alone can be taken back. */
export interface MotionInsertion {
  hfId: string;
  durationBefore: string | null;
  durationAfter: string | null;
}

export interface MountedMotion {
  hostHtml: string;
  start: number;
  duration: number;
  track: number;
  videoDuration: number | null;
  insertion: MotionInsertion;
}

interface ProjectPage {
  source: string;
  document: Document;
  root: Element;
  rootTag: RegExpExecArray;
}

const round = (value: number) => Number(value.toFixed(2));
const numberOf = (el: Element, name: string) => Number.parseFloat(el.getAttribute(name) ?? "");

function readPage(projectDir: string): ProjectPage {
  const path = join(projectDir, PAGE);
  const source = existsSync(path) ? readFileSync(path, "utf8") : "";
  // Comments keep their length, so positions in the copy are positions in the source
  const visible = source.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
  const rootTag = ROOT_TAG_RE.exec(visible);
  const { document } = parseHTML(source);
  const root = document.querySelector("[data-composition-id]");
  if (!rootTag || !root) {
    throw new TemplateMarketError(
      "invalid_request",
      "The project's index.html has no root element with data-composition-id",
      409,
    );
  }
  return { source, document, root, rootTag };
}

const canvasOf = (root: Element) => ({
  width: numberOf(root, "data-width") || 1920,
  height: numberOf(root, "data-height") || 1080,
});

/** What a motion needs to know of the project's page, or an error when the page can't take one. */
export function readMotionTarget(projectDir: string): {
  canvas: { width: number; height: number };
  freeId: (name: string) => string;
} {
  const { document, root } = readPage(projectDir);
  const ids = new Set(
    [...document.querySelectorAll("[id], [data-composition-id]")].flatMap((el) => [
      el.getAttribute("id"),
      el.getAttribute("data-composition-id"),
    ]),
  );
  return {
    canvas: canvasOf(root),
    freeId: (name) => {
      let id = name;
      for (let i = 2; ids.has(id); i++) id = `${name}_${i}`;
      return id;
    },
  };
}

/**
 * Gives a page's composition another id. Scripts and styles reach their scene through this id, so two
 * scenes from one motion need two ids, or both scripts drive the same scene.
 */
export function renameComposition(html: string, id: string): string {
  const own = /\bdata-composition-id\s*=\s*(["'])([^"']+)\1/.exec(html)?.[2];
  return own && own !== id ? html.replaceAll(`"${own}"`, `"${id}"`).replaceAll(`'${own}'`, `'${id}'`) : html;
}

function firstFreeTrack(clips: Element[], start: number, end: number): number {
  const taken = new Set(
    clips
      .filter((clip) => {
        const from = numberOf(clip, "data-start");
        const length = numberOf(clip, "data-duration");
        // A start or length that depends on something else may overlap
        return !(from >= end || from + length <= start);
      })
      .map((clip) => numberOf(clip, "data-track-index") || 0),
  );
  let track = 0;
  while (taken.has(track)) track++;
  return track;
}

/** Places a motion on the project's timeline, above what is there. With `write: false` only the host is made. */
export function mountMotion(opts: {
  projectDir: string;
  item: RegistryItem;
  compositionFile: string;
  elementId: string;
  start: number;
  duration?: number;
  track?: number;
  variables: Record<string, MotionValue>;
  write: boolean;
}): MountedMotion {
  const { source, document, root, rootTag } = readPage(opts.projectDir);
  const { width, height } = canvasOf(root);
  const { elementId } = opts;
  const videoDuration = numberOf(root, "data-duration");
  const start = round(opts.start);
  const rest = videoDuration - start;
  const duration = round(opts.duration ?? opts.item.duration ?? (rest > 0 ? rest : 5));
  const end = round(start + duration);

  const clips = [...root.querySelectorAll("[data-start]")];
  const track = opts.track ?? firstFreeTrack(clips, start, end);
  const styles = [...document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  const inline = [...document.querySelectorAll("[style]")].map((el) => el.getAttribute("style")).join("\n");
  const cssPath = join(opts.projectDir, "styles.css");
  const css = existsSync(cssPath) ? readFileSync(cssPath, "utf8") : "";
  const zIndex =
    1 +
    Math.max(
      0,
      ...[...`${styles}\n${inline}\n${css}`.matchAll(/z-index\s*:\s*(\d{1,6})\b/gi)].map((m) => Number(m[1])),
    );

  const hfId = `hf-${randomUUID()}`;
  const hostHtml = [
    `<div`,
    `  id="${elementId}"`,
    `  data-hf-id="${hfId}"`,
    `  data-composition-id="${elementId}"`,
    `  data-composition-src="${escapeHtml(opts.compositionFile)}"`,
    `  data-start="${start}"`,
    `  data-duration="${duration}"`,
    `  data-track-index="${track}"`,
    `  data-width="${width}"`,
    `  data-height="${height}"`,
    ...(Object.keys(opts.variables).length > 0
      ? [`  data-variable-values="${escapeHtml(JSON.stringify(opts.variables))}"`]
      : []),
    `  style="position: absolute; left: 0px; top: 0px; width: ${width}px; height: ${height}px; z-index: ${zIndex}"`,
    `></div>`,
  ].join("\n");

  const durationBefore = root.getAttribute("data-duration");
  const grows = opts.write && end > videoDuration;
  if (opts.write) {
    const indent = `${/[^\n]*$/.exec(source.slice(0, rootTag.index))![0].match(/^\s*/)![0]}  `;
    const openTag = grows
      ? rootTag[0].replace(DURATION_RE, (_all, name: string, quote: string) => `${name}${quote}${end}${quote}`)
      : rootTag[0];
    atomicWriteFileSync(
      join(opts.projectDir, PAGE),
      source.slice(0, rootTag.index) +
        openTag +
        `\n${indent}${hostHtml.replace(/\n/g, `\n${indent}`)}` +
        source.slice(rootTag.index + rootTag[0].length),
    );
  }
  return {
    hostHtml,
    start,
    duration,
    track,
    videoDuration: grows ? end : videoDuration || null,
    insertion: { hfId, durationBefore, durationAfter: grows ? String(end) : durationBefore },
  };
}

/** Takes one insertion out of the page and leaves every later edit alone. Copied files stay. */
export function unmountMotion(projectDir: string, insertion: MotionInsertion): void {
  const path = join(projectDir, PAGE);
  if (!existsSync(path)) return;
  const source = readFileSync(path, "utf8");
  const host = new RegExp(`\\s*<div\\b[^>]*\\bdata-hf-id="${insertion.hfId}"[^>]*>\\s*</div>`);
  if (!host.test(source)) return;
  let page = source.replace(host, "");
  const { durationBefore, durationAfter } = insertion;
  if (durationBefore !== null && durationBefore !== durationAfter) {
    page = page.replace(ROOT_TAG_RE, (tag) =>
      tag.replace(DURATION_RE, (all, name: string, quote: string, value: string) =>
        value === durationAfter ? `${name}${quote}${durationBefore}${quote}` : all,
      ),
    );
  }
  atomicWriteFileSync(path, page);
}
