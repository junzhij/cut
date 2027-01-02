import type { AspectRatioPreset } from "@cut/shared";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectsRepo } from "../db/projectsRepo.js";

export interface CompositionSpecs {
  width: number;
  height: number;
  fps: number;
  duration: number;
}

export const SPEC_KEYS = ["width", "height", "fps", "duration"] as const;

const ROOT_TAG = /<[a-zA-Z0-9:-]+\b[^>]*\bdata-composition-id=["'][^"']+["'][^>]*>/;

export function inferAspectRatio(width: number, height: number): AspectRatioPreset {
  if (width === height) return "1:1";
  if (height > width) return "9:16";
  return "16:9";
}

/** The specs the root element states. What it leaves out is missing from the result. */
export function readRootSpecs(html: string): Partial<CompositionSpecs> {
  const tag = ROOT_TAG.exec(html)?.[0];
  const specs: Partial<CompositionSpecs> = {};
  if (!tag) return specs;
  for (const key of SPEC_KEYS) {
    const raw = new RegExp(`\\bdata-${key}=["']\\s*(\\d+(?:\\.\\d+)?)\\s*["']`).exec(tag)?.[1];
    const value = Number(raw);
    if (raw && value > 0) specs[key] = key === "duration" ? value : Math.round(value);
  }
  return specs;
}

/** Writes the specs to the root element, and a new size to the viewport and page box too. */
export function writeRootSpecs(html: string, next: CompositionSpecs, addFps: boolean): string {
  const match = ROOT_TAG.exec(html);
  if (!match) return html;
  const before = readRootSpecs(html);

  let tag = match[0];
  for (const key of SPEC_KEYS) {
    const attr = new RegExp(`(\\bdata-${key}=["'])[^"']*(["'])`);
    if (attr.test(tag)) {
      tag = tag.replace(attr, (_all, open: string, close: string) => `${open}${next[key]}${close}`);
    } else if (key !== "fps" || addFps) {
      tag = tag.replace(/(\s*\/?)>$/, ` data-${key}="${next[key]}"$1>`);
    }
  }
  let out = html.slice(0, match.index) + tag + html.slice(match.index + match[0].length);

  const { width, height } = before;
  if (width && height && (width !== next.width || height !== next.height)) {
    out = out.replace(
      new RegExp(
        `(<meta\\b[^>]*\\bname=["']viewport["'][^>]*\\bcontent=["'][^"']*?)\\bwidth=${width}\\s*,\\s*height=${height}\\b`,
        "i",
      ),
      (_all, head: string) => `${head}width=${next.width}, height=${next.height}`,
    );
    out = out.replace(
      new RegExp(
        `(html\\s*,\\s*body\\s*\\{[^}]*?\\bwidth\\s*:\\s*)${width}px(\\s*;[^}]*?\\bheight\\s*:\\s*)${height}px(\\s*;)`,
        "i",
      ),
      (_all, a: string, b: string, c: string) => `${a}${next.width}px${b}${next.height}px${c}`,
    );
  }
  return out;
}

/**
 * Takes over the size, duration and frame rate that index.html states, because agents and the
 * editor change them there. Returns whether the record was out of date.
 */
export function syncProjectSpecsFromIndex(projectsRepo: ProjectsRepo, projectId: string): boolean {
  const project = projectsRepo.getById(projectId);
  if (!project) return false;
  let html: string;
  try {
    html = readFileSync(join(project.dir, "index.html"), "utf8");
  } catch {
    return false;
  }
  const { width, height, fps, duration } = { ...project, ...readRootSpecs(html) };
  const specs: CompositionSpecs = { width, height, fps, duration };
  if (SPEC_KEYS.every((key) => specs[key] === project[key])) return false;
  const resized = width !== project.width || height !== project.height;
  projectsRepo.setSpecs(projectId, {
    ...specs,
    aspectRatio: resized ? inferAspectRatio(width, height) : project.aspectRatio,
  });
  return true;
}
