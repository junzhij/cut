import { RUNTIME_BOOTSTRAP_ATTR } from "@cut/core/compiler";
import { findStartTags } from "@cut/core/compiler/html-document";
import { isGsapCoreUrl } from "./gsapCoreScript.js";
import { IMPORT_MAP_TYPE } from "./rootImportMap.js";

export const TIMELINE_REGISTRY_SCRIPT =
  "<script>window.__timelines=window.__timelines||{};</script>";

const HANDLER_FRAME_TEMPLATE_OR_CHILD_COMPOSITION =
  /\son[a-z]+\s*=|<(iframe|frame|object|embed|template)\b|\sdata-composition-src\s*=/i;
const SCRIPT_SRC = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

function isStudioOwnScript(html: string, start: number): boolean {
  if (html.startsWith(TIMELINE_REGISTRY_SCRIPT, start)) return true;
  const tag = html.slice(start, html.indexOf(">", start) + 1);
  if (tag.includes(RUNTIME_BOOTSTRAP_ATTR) || IMPORT_MAP_TYPE.test(tag)) return true;
  const src = SCRIPT_SRC.exec(tag);
  return src !== null && isGsapCoreUrl((src[1] ?? src[2] ?? src[3] ?? "").replace(/&amp;/gi, "&"));
}

// Benign non-script async stylesheet swap injected by older starter templates
// (e.g. `<link rel="stylesheet" media="print" onload="this.media='all'">`)
// never registers a GSAP timeline and must not stall thumbnail captures for 5000ms.
const BENIGN_STYLESHEET_MEDIA_SWAP =
  /(<link\b[^>]*\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet)[^>]*?)\s+onload\s*=\s*(?:"this\.media\s*=\s*'all'\s*;?"|'this\.media\s*=\s*"all"\s*;?')/gi;

// Code that could still register a timeline. Whatever is not known to be Studio's own counts, so unsure means held.
export function hasAuthoredCode(html: string): boolean {
  const sanitized = html.replace(BENIGN_STYLESHEET_MEDIA_SWAP, "$1");
  if (HANDLER_FRAME_TEMPLATE_OR_CHILD_COMPOSITION.test(sanitized)) return true;
  return findStartTags(sanitized, "script").some((start) => !isStudioOwnScript(sanitized, start));
}
