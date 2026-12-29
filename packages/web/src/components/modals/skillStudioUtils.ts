import type { SkillDetail, SkillReferenceFile } from "@cut/shared";

export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SAFE_REF_FILENAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function sanitizeSkillSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-{2,}/g, "-");
}

export function validateSkillSlug(raw: string): { valid: boolean; reason?: "empty" | "format" } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: false, reason: "empty" };
  if (!SKILL_NAME_RE.test(trimmed)) return { valid: false, reason: "format" };
  return { valid: true };
}

/**
 * Picks a non-colliding default slug when starting a new custom skill,
 * preferring `script-designer` when available.
 */
export function pickDefaultNewSkillSlug(existingNames: readonly string[]): string {
  const used = new Set(existingNames);
  if (!used.has("script-designer")) return "script-designer";
  if (!used.has("custom-skill")) return "custom-skill";
  for (let i = 2; i < 1000; i++) {
    const candidate = `custom-skill-${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return "custom-skill";
}

/**
 * Updates the `name:` field strictly inside the leading YAML frontmatter block
 * without substring-matching previous slugs or corrupting body lines.
 */
export function syncSkillFrontmatterName(content: string, slug: string): string {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/.exec(content);
  if (!match) return content;
  const openFence = match[1]!;
  const frontmatter = match[2]!;
  const closeFence = match[3]!;
  const rest = content.slice(match[0].length);
  const nextFrontmatter = /^name:\s*.*$/m.test(frontmatter)
    ? frontmatter.replace(/^name:\s*.*$/m, `name: ${slug}`)
    : `name: ${slug}\n${frontmatter}`;
  return `${openFence}${nextFrontmatter}${closeFence}${rest}`;
}

export function normalizeReferenceFilename(
  raw: string,
): { ok: true; filename: string } | { ok: false; reason: "empty" | "invalid" } {
  const trimmed = raw.trim().replace(/^references\//i, "");
  if (!trimmed) return { ok: false, reason: "empty" };
  if (trimmed.includes("..") || trimmed.includes("/") || trimmed.includes("\\")) {
    return { ok: false, reason: "invalid" };
  }
  const filename = trimmed.toLowerCase().endsWith(".md") ? trimmed : `${trimmed}.md`;
  if (!SAFE_REF_FILENAME_RE.test(filename)) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, filename };
}

export function isSkillDraftDirty(params: {
  isCreatingNew: boolean;
  detail: Pick<SkillDetail, "content" | "references"> | null;
  draftContent: string;
  draftRefs: readonly SkillReferenceFile[];
}): boolean {
  if (params.isCreatingNew) {
    return params.draftContent.trim().length > 0 || params.draftRefs.length > 0;
  }
  if (!params.detail) return false;
  if (params.draftContent !== params.detail.content) return true;
  if (params.draftRefs.length !== params.detail.references.length) return true;
  for (let i = 0; i < params.draftRefs.length; i++) {
    const a = params.draftRefs[i]!;
    const b = params.detail.references[i]!;
    if (a.path !== b.path || a.content !== b.content) return true;
  }
  return false;
}

export function computeTextMetrics(text: string): { lines: number; words: number; chars: number } {
  if (!text) return { lines: 0, words: 0, chars: 0 };
  const lines = text.split(/\r?\n/).length;
  const cjkCount = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? []).length;
  const latinWords = text
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return {
    lines,
    words: cjkCount + latinWords,
    chars: text.length,
  };
}
