import { describe, expect, it } from "vitest";
import { BRAND_KIT_PRESETS, type BrandKitDocument, type TranscriptWord } from "@cut/shared";
import {
  buildBrandKitMarkdownPreview,
  computeTranscriptStats,
  deriveFontFamilyFromFilename,
  detectMatchingBrandPresetId,
  extractCutAppEntityLinks,
  findInvalidBrandColors,
  findNearestKeyframeIndex,
  getBrandTriSwatchFromColors,
  hexLuminance,
  isValidHexColor,
  MAX_REFERENCE_VIDEO_BYTES,
  normalizeHex6,
  parseToolObject,
  sanitizeFontFamilyName,
  summarizeToolCallArgs,
  validateReferenceVideoFile,
} from "./panelUtils";

describe("panelUtils", () => {
  it("validates reference video files for format and size boundaries", () => {
    expect(validateReferenceVideoFile({ name: "clip.mp4", type: "video/mp4", size: 1024 })).toBeNull();
    expect(validateReferenceVideoFile({ name: "clip.MOV", type: "", size: 1024 })).toBeNull();
    expect(
      validateReferenceVideoFile({
        name: "exact.mp4",
        type: "video/mp4",
        size: MAX_REFERENCE_VIDEO_BYTES,
      }),
    ).toBeNull();
    expect(
      validateReferenceVideoFile({
        name: "notes.txt",
        type: "text/plain",
        size: 128,
      }),
    ).toBe("unsupported_type");
    expect(
      validateReferenceVideoFile({
        name: "huge.mp4",
        type: "video/mp4",
        size: MAX_REFERENCE_VIDEO_BYTES + 1,
      }),
    ).toBe("file_too_large");
  });

  it("validates, normalizes, and computes luminance for hex colors", () => {
    expect(isValidHexColor("#fff")).toBe(true);
    expect(isValidHexColor("#3ce6ac")).toBe(true);
    expect(isValidHexColor("#12345")).toBe(false);
    expect(isValidHexColor("red")).toBe(false);

    expect(normalizeHex6("#abc")).toBe("#aabbcc");
    expect(normalizeHex6("#3CE6AC")).toBe("#3ce6ac");
    expect(normalizeHex6("bad", "#000000")).toBe("#000000");

    expect(hexLuminance("#ffffff")).toBeGreaterThan(0.95);
    expect(hexLuminance("#0a0a0a")).toBeLessThan(0.05);

    expect(
      findInvalidBrandColors([
        { id: "1", name: "Ground", role: "background", hex: "#0a0a0a" },
        { id: "2", name: "Broken", role: "accent", hex: "#12345" },
        { id: "3", name: "MissingHash", role: "text", hex: "ffffff" },
      ]).map((c) => c.id),
    ).toEqual(["2", "3"]);

    expect(sanitizeFontFamilyName(' "Space Grotesk" ')).toBe("Space Grotesk");
    expect(sanitizeFontFamilyName('Inter"; color:red')).toBe("Inter color:red");
    expect(sanitizeFontFamilyName("   ")).toBe("");
  });

  it("detects matching brand preset and generates live frame.md preview matching server format", () => {
    const preset = BRAND_KIT_PRESETS[0]!;
    const kit: BrandKitDocument = {
      filePath: "frame.md",
      updatedAt: Date.now(),
      name: "Cut Studio",
      tagline: "Editorial motion system",
      colors: preset.colors.map((c) => ({ ...c })),
      typography: { ...preset.typography },
      motion: { ...preset.motion },
      logoPath: "assets/brand-kit/logo.png",
      rules: ["Never drop shadow"],
      assets: [],
      rawMarkdown: "",
    };

    expect(detectMatchingBrandPresetId(kit, BRAND_KIT_PRESETS)).toBe(preset.id);
    const md = buildBrandKitMarkdownPreview(kit);
    expect(md).toContain("# Cut Studio — frame.md");
    expect(md).toContain("## Color Tokens");
    expect(md).toContain("--ground: #0a0a0a;");
    expect(md).toContain("## Typography");
    expect(md).toContain("## Logo");
    expect(md).toContain("assets/brand-kit/logo.png");
    expect(md).toContain("## Motion & Pacing");
    expect(md).toContain("- Never drop shadow");

    // Font assets emit @font-face CSS and Custom Font Assets section matching server
    expect(deriveFontFamilyFromFilename("SpaceGrotesk-Bold.woff2")).toBe("SpaceGrotesk Bold");
    expect(deriveFontFamilyFromFilename("acme_mono.ttf")).toBe("acme mono");
    expect(getBrandTriSwatchFromColors([])).toEqual(["#121212", "#f5f5f5", "#3b82f6"]);

    const kitWithFonts: BrandKitDocument = {
      ...kit,
      assets: [
        {
          name: "SpaceGrotesk-Bold.woff2",
          relativePath: "assets/brand-kit/SpaceGrotesk-Bold.woff2",
          kind: "font",
          size: 2048,
          url: "/api/brand-kits/bk_1/assets/SpaceGrotesk-Bold.woff2",
          fontFamily: "SpaceGrotesk Bold",
        },
      ],
    };
    const mdWithFonts = buildBrandKitMarkdownPreview(kitWithFonts);
    expect(mdWithFonts).toContain("@font-face {");
    expect(mdWithFonts).toContain('font-family: "SpaceGrotesk Bold";');
    expect(mdWithFonts).toContain(
      'src: url("assets/brand-kit/SpaceGrotesk-Bold.woff2") format("woff2");',
    );
    expect(mdWithFonts).toContain("### Custom Font Assets");
  });

  it("finds nearest keyframe and computes transcript stats accurately", () => {
    expect(findNearestKeyframeIndex([], 1)).toBe(-1);
    expect(
      findNearestKeyframeIndex([{ time: 0.5 }, { time: 2.0 }, { time: 4.5 }], 1.8),
    ).toBe(1);
    expect(
      findNearestKeyframeIndex([{ time: 0.5 }, { time: 2.0 }, { time: 4.5 }], 9.0),
    ).toBe(2);

    const words: TranscriptWord[] = [
      { id: "w1", text: "Hello", start: 0, end: 0.5, cut: false, filler: false },
      { id: "w2", text: "um", start: 0.5, end: 0.9, cut: true, filler: true },
      { id: "w3", text: "world", start: 0.9, end: 1.6, cut: false, filler: false },
    ];
    const stats = computeTranscriptStats(words);
    expect(stats.totalWords).toBe(3);
    expect(stats.keptWords).toBe(2);
    expect(stats.cutWords).toBe(1);
    expect(stats.keptDurationSec).toBeCloseTo(1.2, 5);
    expect(stats.cutDurationSec).toBeCloseTo(0.4, 5);
  });

  it("summarizes tool call args concisely", () => {
    expect(summarizeToolCallArgs(null)).toBeNull();
    expect(summarizeToolCallArgs({ filePath: "scenes/hero.html" })).toBe("scenes/hero.html");
    expect(summarizeToolCallArgs({ time: 3.25 })).toBe("@ 3.25s");
    expect(summarizeToolCallArgs({ handle: "title-1", extra: 42 })).toBe("title-1");
    expect(summarizeToolCallArgs("  hello   world  ")).toBe("hello world");
  });

  it("unwraps cut_app MCP tool outputs across Claude array blocks, { content } envelopes, and stringified JSON, while suppressing error links", () => {
    // 1. Claude Code array content blocks (including leading image block)
    const claudeArray = [
      { type: "image", mimeType: "image/jpeg", stripped: true },
      { type: "text", text: JSON.stringify({ ok: true, brandKit: { id: "bk_claude_1" } }) },
    ];
    expect(parseToolObject(claudeArray)).toEqual({ ok: true, brandKit: { id: "bk_claude_1" } });
    expect(extractCutAppEntityLinks("brand_upsert_kit", {}, claudeArray, "proj_active")).toEqual({
      libraryItemId: null,
      brandKitId: "bk_claude_1",
      targetProject: null,
    });

    // 2. Stringified MCP { content: [{ type: "text", text: "..." }] } envelope (Codex / Antigravity)
    const stringifiedEnvelope = JSON.stringify({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ok: true,
            action: "create",
            project: { id: "proj_new_916", name: "竖屏新品短片" },
          }),
        },
      ],
    });
    expect(
      extractCutAppEntityLinks("project_manage", { action: "create" }, stringifiedEnvelope, "proj_active"),
    ).toEqual({
      libraryItemId: null,
      brandKitId: null,
      targetProject: { id: "proj_new_916", name: "竖屏新品短片" },
    });

    // 3. Single-item library_ingest_files + cross-domain project_configure(brand_kit & references)
    expect(
      extractCutAppEntityLinks(
        "library_ingest_files",
        { paths: ["/tmp/a.mp4"] },
        [{ type: "text", text: JSON.stringify({ ok: true, items: [{ id: "lib-ingested-1" }] }) }],
        "proj_active",
      ).libraryItemId,
    ).toBe("lib-ingested-1");

    expect(
      extractCutAppEntityLinks(
        "project_configure",
        { target: "brand_kit", action: "push_to_global" },
        { ok: true, target: "brand_kit", savedGlobalKit: { id: "bk_promoted_9" } },
        "proj_active",
      ).brandKitId,
    ).toBe("bk_promoted_9");

    expect(
      extractCutAppEntityLinks(
        "project_configure",
        { target: "references", action: "add_from_library", libraryItemId: "lib-ref-7" },
        { ok: true, target: "references", imported: { libraryItemId: "lib-ref-7" } },
        "proj_active",
      ).libraryItemId,
    ).toBe("lib-ref-7");

    // 4. Failed or declined calls MUST NOT emit broken entity jump chips from input args
    expect(
      extractCutAppEntityLinks(
        "brand_get_kit",
        { kitId: "bk_missing" },
        { ok: false, code: "BRAND_KIT_NOT_FOUND" },
        "proj_active",
        "error",
      ),
    ).toEqual({ libraryItemId: null, brandKitId: null, targetProject: null });

    expect(
      extractCutAppEntityLinks(
        "library_get_item",
        { itemId: "lib_missing" },
        [{ type: "text", text: JSON.stringify({ ok: false, code: "ITEM_NOT_FOUND" }) }],
        "proj_active",
        "done",
      ),
    ).toEqual({ libraryItemId: null, brandKitId: null, targetProject: null });
  });
});
