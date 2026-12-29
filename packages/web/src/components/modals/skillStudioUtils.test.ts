import { describe, expect, it } from "vitest";
import {
  computeTextMetrics,
  isSkillDraftDirty,
  normalizeReferenceFilename,
  pickDefaultNewSkillSlug,
  sanitizeSkillSlug,
  syncSkillFrontmatterName,
  validateSkillSlug,
} from "./skillStudioUtils";

describe("skillStudioUtils", () => {
  it("sanitizes and validates kebab-case skill slugs", () => {
    expect(sanitizeSkillSlug("Script Designer!")).toBe("script-designer-");
    expect(sanitizeSkillSlug("a___b")).toBe("a-b");
    expect(validateSkillSlug("script-designer")).toEqual({ valid: true });
    expect(validateSkillSlug("v2-brand")).toEqual({ valid: true });
    expect(validateSkillSlug("")).toEqual({ valid: false, reason: "empty" });
    expect(validateSkillSlug("-leading")).toEqual({ valid: false, reason: "format" });
    expect(validateSkillSlug("trailing-")).toEqual({ valid: false, reason: "format" });
    expect(validateSkillSlug("Bad_Name")).toEqual({ valid: false, reason: "format" });
  });

  it("normalizes safe reference filenames and blocks path traversal", () => {
    expect(normalizeReferenceFilename("schema")).toEqual({ ok: true, filename: "schema.md" });
    expect(normalizeReferenceFilename("references/checklist.md")).toEqual({
      ok: true,
      filename: "checklist.md",
    });
    expect(normalizeReferenceFilename("   ")).toEqual({ ok: false, reason: "empty" });
    expect(normalizeReferenceFilename("../escape.md")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeReferenceFilename("nested/file.md")).toEqual({ ok: false, reason: "invalid" });
    expect(normalizeReferenceFilename("has spaces.md")).toEqual({ ok: false, reason: "invalid" });
  });

  it("detects dirty state for content and references accurately", () => {
    const detail = {
      content: "# demo",
      references: [{ path: "a.md", content: "ref a" }],
    };
    expect(
      isSkillDraftDirty({
        isCreatingNew: false,
        detail,
        draftContent: "# demo",
        draftRefs: [{ path: "a.md", content: "ref a" }],
      }),
    ).toBe(false);
    expect(
      isSkillDraftDirty({
        isCreatingNew: false,
        detail,
        draftContent: "# demo updated",
        draftRefs: [{ path: "a.md", content: "ref a" }],
      }),
    ).toBe(true);
    expect(
      isSkillDraftDirty({
        isCreatingNew: false,
        detail,
        draftContent: "# demo",
        draftRefs: [{ path: "a.md", content: "ref changed" }],
      }),
    ).toBe(true);
    expect(
      isSkillDraftDirty({
        isCreatingNew: true,
        detail: null,
        draftContent: "draft",
        draftRefs: [],
      }),
    ).toBe(true);
  });

  it("computes mixed CJK and Latin text metrics accurately", () => {
    expect(computeTextMetrics("")).toEqual({ lines: 0, words: 0, chars: 0 });
    expect(computeTextMetrics("Cut 工作台\nLine two")).toEqual({
      lines: 2,
      words: 6, // "Cut" + 3 CJK chars + "Line" + "two"
      chars: 16,
    });
  });

  it("syncs frontmatter name cleanly across repeated edits/backspaces without touching body", () => {
    let doc = "---\nname: my-brand\ndescription: Demo\n---\n\n# Body\nname: keep-this-body-line\n";
    // Simulate typing & backspacing: my-brand -> my-b -> my
    doc = syncSkillFrontmatterName(doc, "my-b");
    expect(doc).toContain("name: my-b\n");
    doc = syncSkillFrontmatterName(doc, "my");
    expect(doc).toContain("name: my\n");
    expect(doc).not.toContain("name: myb");
    expect(doc).toContain("name: keep-this-body-line");
  });

  it("picks a non-colliding default slug for new custom skills", () => {
    expect(pickDefaultNewSkillSlug(["hyperframes", "skill-creator"])).toBe("script-designer");
    expect(pickDefaultNewSkillSlug(["script-designer"])).toBe("custom-skill");
    expect(pickDefaultNewSkillSlug(["script-designer", "custom-skill"])).toBe("custom-skill-2");
  });
});
