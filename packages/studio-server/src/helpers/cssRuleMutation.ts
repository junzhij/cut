import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import postcss, { type Root, type Rule } from "postcss";
import selectorParser from "postcss-selector-parser";
import { parseHTML } from "@cut/parsers/linkedom";
import { replaceFileAtomically } from "@cut/core/atomic-file";
import { resolveWithinProject } from "./safePath.js";
import { isStudioFontFaceCss } from "./studioFontFace.js";
import { parseStyleDecls, patchStyleAttrString } from "./sourceStyleMutation.js";

export type CssStyleWriteTarget = "auto" | "rule" | "inline";

export interface CssRuleWriteTargetElement {
  hfId?: string | null;
  id?: string | null;
  selector?: string | null;
  selectorIndex?: number;
}

export interface CssRuleMutationRequest {
  projectDir: string;
  compositionFile: string;
  element: CssRuleWriteTargetElement;
  styles: Record<string, string>;
  target: CssStyleWriteTarget;
  ruleSelector?: string;
  allowSharedRule?: boolean;
}

export interface CssRuleMutationApplied {
  ok: true;
  appliedVia: "rule";
  file: string;
  ruleSelector: string;
  affectedCount: number;
  applied: Record<string, string>;
  clearedInlineProperties: string[];
  changed: boolean;
}

export interface CssRuleMutationFallbackInline {
  ok: false;
  fallbackToInline: true;
  reason: string;
  affectedCount?: number;
  ruleSelector?: string;
}

export interface CssRuleMutationRefused {
  ok: false;
  fallbackToInline: false;
  kind: "blocked" | "invalid" | "not-found";
  reason: string;
  hint?: string;
  ruleSelector?: string;
  affectedCount?: number;
  matchedLabels?: string[];
}

export type CssRuleMutationResult =
  | CssRuleMutationApplied
  | CssRuleMutationFallbackInline
  | CssRuleMutationRefused;

const SKIPPED_AT_RULES = new Set([
  "media",
  "keyframes",
  "-webkit-keyframes",
  "-moz-keyframes",
  "supports",
  "container",
  "page",
  "font-face",
  "layer",
]);

const IGNORED_UTILITY_CLASSES = new Set(["clip"]);

function toKebabCssProperty(prop: string): string {
  const trimmed = prop.trim();
  if (!trimmed || trimmed.startsWith("--")) return trimmed;
  return trimmed.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function isNestedInSkippedAtRule(rule: Rule): boolean {
  let curr: { type?: string; name?: string; parent?: unknown } | undefined = rule.parent as
    | { type?: string; name?: string; parent?: unknown }
    | undefined;
  while (curr) {
    if (curr.type === "atrule" && typeof curr.name === "string") {
      if (SKIPPED_AT_RULES.has(curr.name.toLowerCase())) return true;
    }
    curr = curr.parent as { type?: string; name?: string; parent?: unknown } | undefined;
  }
  return false;
}

function selectorHasPseudo(selector: string): boolean {
  let hasPseudo = false;
  try {
    selectorParser((root) => {
      root.walkPseudos(() => {
        hasPseudo = true;
      });
    }).processSync(selector);
  } catch {
    return true;
  }
  return hasPseudo;
}

function isFontOnlyStyleSheet(root: Root, rawCss: string): boolean {
  if (isStudioFontFaceCss(rawCss)) return true;
  let hasNonFontRule = false;
  root.each((node) => {
    if (node.type === "comment") return;
    if (node.type === "atrule") {
      const name = node.name.toLowerCase();
      if (name === "font-face" || name === "import" || name === "charset") return;
    }
    hasNonFontRule = true;
  });
  return !hasNonFontRule;
}

interface StyleBlockSpan {
  index: number;
  openTag: string;
  contentStart: number;
  contentEnd: number;
  css: string;
}

function extractInlineStyleBlocks(html: string): StyleBlockSpan[] {
  const blocks: StyleBlockSpan[] = [];
  const re = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = re.exec(html)) !== null) {
    const openTag = match[1] ?? "";
    const css = match[2] ?? "";
    if (
      /data-studio-font-face|data-cut-local-cjk-fonts|data-hf-font/i.test(openTag)
    ) {
      idx += 1;
      continue;
    }
    const contentStart = match.index + openTag.length;
    const contentEnd = contentStart + css.length;
    blocks.push({ index: idx, openTag, contentStart, contentEnd, css });
    idx += 1;
  }
  return blocks;
}

function extractLocalStylesheetHrefs(html: string): string[] {
  const hrefs: string[] = [];
  const linkRe = /<link\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet["']?/i.test(tag)) continue;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    if (!href) continue;
    if (/^(?:https?:|data:|\/\/|\/api\/)/i.test(href)) continue;
    hrefs.push(href.split(/[?#]/)[0] ?? "");
  }
  return hrefs;
}

function extractQueryableHtml(html: string): string {
  // If this file is a <template> sub-composition, unwrap template content so linkedom can querySelectorAll its DOM.
  const tplMatch = /<template\b[^>]*>([\s\S]*?)<\/template>/i.exec(html);
  if (tplMatch && !/<body\b[^>]*>[\s\S]*\S[\s\S]*<\/body>/i.test(html.replace(tplMatch[0], ""))) {
    return `<!doctype html><html><body>${tplMatch[1]}</body></html>`;
  }
  return html;
}

function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const id = el.getAttribute("id");
  if (id) return `#${id}`;
  const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).filter(Boolean)[0];
  if (cls) return `${tag}.${cls}`;
  return tag;
}

function resolveTargetElementInDoc(
  doc: Document,
  target: CssRuleWriteTargetElement,
): Element | null {
  if (target.hfId) {
    const exact = doc.querySelector(`[data-hf-id="${target.hfId.replace(/"/g, '\\"')}"]`);
    if (exact) return exact;
    const lastSeg = target.hfId.split("/").pop();
    if (lastSeg && lastSeg !== target.hfId) {
      const bySuffix = doc.querySelector(`[data-hf-id="${lastSeg.replace(/"/g, '\\"')}"]`);
      if (bySuffix) return bySuffix;
    }
  }
  if (target.id) {
    const byId = doc.getElementById(target.id);
    if (byId) return byId;
  }
  if (target.selector) {
    try {
      const matches = Array.from(doc.querySelectorAll(target.selector));
      const idx =
        typeof target.selectorIndex === "number" && target.selectorIndex >= 0
          ? target.selectorIndex
          : 0;
      if (matches[idx]) return matches[idx]!;
    } catch {
      // ignore invalid selector
    }
  }
  return null;
}

interface CandidateRule {
  sourceKind: "inline-style-tag" | "external-css";
  relFile: string;
  absFile: string;
  styleBlock?: StyleBlockSpan;
  root: Root;
  rule: Rule;
  selector: string;
  priority: number; // higher = better match (explicit=3, #id=2, .class=1)
  order: number;
  matchedElements: Element[];
}

function selectorMatchesTargetIntent(
  selector: string,
  targetId: string | null,
  targetClasses: string[],
  explicitSelector?: string,
): number {
  const normSel = selector.trim();
  if (explicitSelector) {
    return normSel === explicitSelector.trim() ? 3 : 0;
  }
  let score = 0;
  try {
    selectorParser((root) => {
      root.each((sel) => {
        // Inspect the rightmost compound selector (subject of the rule)
        const nodes = sel.nodes;
        let lastCombinatorIdx = -1;
        for (let i = 0; i < nodes.length; i++) {
          if (nodes[i]?.type === "combinator") lastCombinatorIdx = i;
        }
        const subjectNodes = nodes.slice(lastCombinatorIdx + 1);
        for (const node of subjectNodes) {
          if (node.type === "id" && targetId && node.value === targetId) {
            score = Math.max(score, 2);
          } else if (
            node.type === "class" &&
            !IGNORED_UTILITY_CLASSES.has(node.value) &&
            targetClasses.includes(node.value)
          ) {
            score = Math.max(score, 1);
          }
        }
      });
    }).processSync(normSel);
  } catch {
    return 0;
  }
  return score;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clearConflictingInlineStylesInHtml(
  html: string,
  target: CssRuleWriteTargetElement,
  kebabProps: string[],
  exclusiveClasses: readonly string[] = [],
): { html: string; cleared: string[] } {
  const cleared: string[] = [];
  if (kebabProps.length === 0) return { html, cleared };

  const matchers: RegExp[] = [];
  if (target.hfId) {
    matchers.push(
      new RegExp(
        `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bdata-hf-id\\s*=\\s*["']${escapeRegexLiteral(target.hfId)}["'][^>]*>`,
      ),
    );
    const lastSeg = target.hfId.split("/").pop();
    if (lastSeg && lastSeg !== target.hfId) {
      matchers.push(
        new RegExp(
          `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bdata-hf-id\\s*=\\s*["']${escapeRegexLiteral(lastSeg)}["'][^>]*>`,
        ),
      );
    }
  }
  if (target.id) {
    matchers.push(
      new RegExp(
        `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bid\\s*=\\s*["']${escapeRegexLiteral(target.id)}["'][^>]*>`,
      ),
    );
  }
  for (const cls of exclusiveClasses) {
    matchers.push(
      new RegExp(
        `<([a-zA-Z][a-zA-Z0-9-]*)\\b[^>]*\\bclass\\s*=\\s*["'](?:[^"']*\\s)?${escapeRegexLiteral(cls)}(?:\\s[^"']*)?["'][^>]*>`,
      ),
    );
  }

  let m: RegExpExecArray | null = null;
  for (const re of matchers) {
    m = re.exec(html);
    if (m) break;
  }
  if (!m) return { html, cleared };
  const openTag = m[0];
  const styleAttrRe = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
  const sm = styleAttrRe.exec(openTag);
  if (!sm) return { html, cleared };

  const rawStyle = sm[1] ?? sm[2] ?? "";
  const quote = sm[1] !== undefined ? '"' : "'";
  const parsed = parseStyleDecls(rawStyle);
  let nextStyle = rawStyle;
  for (const prop of kebabProps) {
    if (parsed.props.has(prop)) {
      nextStyle = patchStyleAttrString(nextStyle, prop, null);
      cleared.push(prop);
    }
  }
  if (cleared.length === 0) return { html, cleared };

  const replacementAttr = nextStyle.trim()
    ? `style=${quote}${nextStyle}${quote}`
    : "";
  let nextOpenTag =
    openTag.slice(0, sm.index) + replacementAttr + openTag.slice(sm.index + sm[0].length);
  nextOpenTag = nextOpenTag.replace(/\s{2,}/g, " ").replace(/\s+>/g, ">");

  const nextHtml = html.slice(0, m.index) + nextOpenTag + html.slice(m.index + openTag.length);
  return { html: nextHtml, cleared };
}

export function applyCssRuleStyleMutation(req: CssRuleMutationRequest): CssRuleMutationResult {
  const absHtmlPath = resolveWithinProject(req.projectDir, req.compositionFile);
  if (!absHtmlPath || !existsSync(absHtmlPath)) {
    return {
      ok: false,
      fallbackToInline: false,
      kind: "not-found",
      reason: `Composition file not found: ${req.compositionFile}`,
    };
  }

  const normalizedStyles: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.styles)) {
    if (typeof v !== "string") continue;
    const kebab = toKebabCssProperty(k);
    if (!kebab) continue;
    normalizedStyles[kebab] = v;
  }
  const styleEntries = Object.entries(normalizedStyles);
  if (styleEntries.length === 0) {
    return {
      ok: false,
      fallbackToInline: false,
      kind: "invalid",
      reason: "styles must contain at least one valid CSS property",
    };
  }

  const html = readFileSync(absHtmlPath, "utf8");
  const { document } = parseHTML(extractQueryableHtml(html));
  const targetEl = resolveTargetElementInDoc(document, req.element);
  if (!targetEl) {
    return {
      ok: false,
      fallbackToInline: false,
      kind: "not-found",
      reason: "Target element could not be resolved in composition source",
    };
  }

  const targetId = targetEl.getAttribute("id")?.trim() || req.element.id || null;
  const targetClasses = (targetEl.getAttribute("class") ?? "")
    .trim()
    .split(/\s+/)
    .filter((c) => c && !IGNORED_UTILITY_CLASSES.has(c));

  const candidates: CandidateRule[] = [];
  let orderCounter = 0;

  const collectFromCss = (
    sourceKind: CandidateRule["sourceKind"],
    relFile: string,
    absFile: string,
    css: string,
    styleBlock?: StyleBlockSpan,
  ) => {
    let root: Root;
    try {
      root = postcss.parse(css);
    } catch {
      return;
    }
    if (isFontOnlyStyleSheet(root, css)) return;

    root.walkRules((rule) => {
      if (isNestedInSkippedAtRule(rule)) return;
      const sel = rule.selector.trim();
      if (!sel || selectorHasPseudo(sel)) return;
      const priority = selectorMatchesTargetIntent(sel, targetId, targetClasses, req.ruleSelector);
      if (priority <= 0) return;

      let matchedElements: Element[];
      try {
        matchedElements = Array.from(document.querySelectorAll(sel));
      } catch {
        return;
      }
      if (!matchedElements.includes(targetEl)) return;

      candidates.push({
        sourceKind,
        relFile,
        absFile,
        styleBlock,
        root,
        rule,
        selector: sel,
        priority,
        order: orderCounter++,
        matchedElements,
      });
    });
  };

  // 1. External local stylesheets (evaluated first in cascade order)
  const compDir = dirname(absHtmlPath);
  for (const href of extractLocalStylesheetHrefs(html)) {
    const relFromProject = relative(resolve(req.projectDir), resolve(compDir, href))
      .split("\\")
      .join("/");
    const absCss = resolveWithinProject(req.projectDir, relFromProject);
    if (!absCss || !existsSync(absCss)) continue;
    try {
      const cssContent = readFileSync(absCss, "utf8");
      collectFromCss("external-css", relFromProject, absCss, cssContent);
    } catch {
      // ignore unreadable stylesheet
    }
  }

  // 2. Inline <style> blocks (including inside <template>)
  const relHtmlFile = relative(resolve(req.projectDir), absHtmlPath).split("\\").join("/");
  for (const block of extractInlineStyleBlocks(html)) {
    collectFromCss("inline-style-tag", relHtmlFile, absHtmlPath, block.css, block);
  }

  if (candidates.length === 0) {
    if (req.target === "auto") {
      return {
        ok: false,
        fallbackToInline: true,
        reason: "no-matching-rule",
      };
    }
    return {
      ok: false,
      fallbackToInline: false,
      kind: "not-found",
      reason: req.ruleSelector
        ? `No editable CSS rule matching "${req.ruleSelector}" was found for this element (rules inside @media/@keyframes or with pseudo-classes like :hover are skipped).`
        : "No matching #id or .class CSS rule was found for this element.",
      hint: 'Pass target: "inline" to set inline styles, or pass an explicit ruleSelector.',
    };
  }

  // Sort by highest priority (explicit > #id > .class), then exclusive over shared, then latest in cascade order
  const exclusiveCandidates = candidates.filter((c) => c.matchedElements.length === 1);
  const pickBest = (list: CandidateRule[]): CandidateRule =>
    [...list].sort((a, b) => b.priority - a.priority || b.order - a.order)[0]!;

  let chosen: CandidateRule;
  if (exclusiveCandidates.length > 0 && !req.ruleSelector) {
    chosen = pickBest(exclusiveCandidates);
  } else {
    chosen = pickBest(candidates);
  }

  if (chosen.matchedElements.length > 1 && req.allowSharedRule !== true) {
    if (req.target === "auto") {
      return {
        ok: false,
        fallbackToInline: true,
        reason: "shared-rule",
        ruleSelector: chosen.selector,
        affectedCount: chosen.matchedElements.length,
      };
    }
    const matchedLabels = chosen.matchedElements.slice(0, 8).map(describeElement);
    return {
      ok: false,
      fallbackToInline: false,
      kind: "blocked",
      reason: `CSS rule "${chosen.selector}" matches ${chosen.matchedElements.length} elements (${matchedLabels.join(", ")}). Refusing to modify a shared rule without allowSharedRule: true.`,
      hint: 'Pass allowSharedRule: true to update all matching elements, or target: "inline" to style only this element.',
      ruleSelector: chosen.selector,
      affectedCount: chosen.matchedElements.length,
      matchedLabels,
    };
  }

  // Mutate PostCSS rule declarations cleanly
  let changed = false;
  for (const [prop, value] of styleEntries) {
    let existingDecl: import("postcss").Declaration | null = null;
    chosen.rule.walkDecls((decl) => {
      if (decl.prop.toLowerCase() === prop.toLowerCase()) {
        existingDecl = decl;
      }
    });
    if (existingDecl) {
      const decl = existingDecl as import("postcss").Declaration;
      if (decl.value.trim() !== value.trim()) {
        decl.value = value;
        changed = true;
      }
    } else {
      chosen.rule.append({ prop, value });
      changed = true;
    }
  }

  const nextCss = chosen.root.toString();
  let clearedInlineProperties: string[] = [];
  const exclusiveClasses = targetClasses.filter((cls) => {
    try {
      return document.querySelectorAll(`.${cls}`).length === 1;
    } catch {
      return false;
    }
  });

  if (chosen.sourceKind === "inline-style-tag" && chosen.styleBlock) {
    let nextHtml =
      html.slice(0, chosen.styleBlock.contentStart) +
      nextCss +
      html.slice(chosen.styleBlock.contentEnd);
    const cleaned = clearConflictingInlineStylesInHtml(
      nextHtml,
      { ...req.element, id: targetId },
      Object.keys(normalizedStyles),
      exclusiveClasses,
    );
    nextHtml = cleaned.html;
    clearedInlineProperties = cleaned.cleared;
    if (clearedInlineProperties.length > 0) changed = true;
    if (changed) {
      replaceFileAtomically(absHtmlPath, nextHtml);
    }
  } else {
    if (changed) {
      replaceFileAtomically(chosen.absFile, nextCss);
    }
    const cleaned = clearConflictingInlineStylesInHtml(
      html,
      { ...req.element, id: targetId },
      Object.keys(normalizedStyles),
      exclusiveClasses,
    );
    clearedInlineProperties = cleaned.cleared;
    if (clearedInlineProperties.length > 0) {
      changed = true;
      replaceFileAtomically(absHtmlPath, cleaned.html);
    }
  }

  return {
    ok: true,
    appliedVia: "rule",
    file: chosen.relFile,
    ruleSelector: chosen.selector,
    affectedCount: chosen.matchedElements.length,
    applied: normalizedStyles,
    clearedInlineProperties,
    changed,
  };
}
