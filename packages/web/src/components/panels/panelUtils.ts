import type {
  BrandColorRole,
  BrandColorToken,
  BrandKitDocument,
  BrandKitPreset,
  TranscriptWord,
} from "@cut/shared";

export const MAX_REFERENCE_VIDEO_BYTES = 512 * 1024 * 1024;

const ALLOWED_VIDEO_EXTENSIONS = /\.(mp4|mov|webm|mkv|m4v)$/i;

export type ReferenceFileValidationError = "unsupported_type" | "file_too_large" | null;

export function validateReferenceVideoFile(file: {
  name: string;
  type: string;
  size: number;
}): ReferenceFileValidationError {
  const isVideoMime = file.type.startsWith("video/");
  const isVideoExt = ALLOWED_VIDEO_EXTENSIONS.test(file.name);
  if (!isVideoMime && !isVideoExt) return "unsupported_type";
  if (file.size > MAX_REFERENCE_VIDEO_BYTES) return "file_too_large";
  return null;
}

export function isValidHexColor(hex: string): boolean {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex.trim());
}

export function findInvalidBrandColors(colors: readonly BrandColorToken[]): BrandColorToken[] {
  return colors.filter((c) => !isValidHexColor(c.hex));
}

export function sanitizeFontFamilyName(raw: string): string {
  return raw.trim().replace(/^["']+|["']+$/g, "").replace(/["'\\;{}\r\n]/g, "").trim();
}

export function deriveFontFamilyFromFilename(filename: string): string {
  const dot = filename.lastIndexOf(".");
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const cleaned = stem
    .replace(/[-_]+/g, " ")
    .replace(/["'\\;{}<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "CustomFont";
}

function fontFormatFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".woff2")) return "woff2";
  if (lower.endsWith(".woff")) return "woff";
  if (lower.endsWith(".otf")) return "opentype";
  return "truetype";
}

export function getBrandTriSwatchFromColors(
  colors: readonly BrandColorToken[] | undefined,
): [string, string, string] {
  if (!colors || colors.length === 0) return ["#121212", "#f5f5f5", "#3b82f6"];
  const bg = normalizeHex6(
    colors.find((c) => c.role === "background")?.hex ?? colors[0]?.hex ?? "",
    "#121212",
  );
  const ink = normalizeHex6(
    colors.find((c) => c.role === "text")?.hex ?? "#f5f5f5",
    "#f5f5f5",
  );
  const accent = normalizeHex6(
    colors.find((c) => c.role === "accent")?.hex ??
      colors.find((c) => c.role === "main")?.hex ??
      "#3ce6ac",
    "#3ce6ac",
  );
  return [bg, ink, accent];
}

export function normalizeHex6(hex: string, fallback = "#22c55e"): string {
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

/** Relative luminance in [0, 1] for adaptive contrast decisions on Brand Specimen cards. */
export function hexLuminance(hex: string): number {
  const norm = normalizeHex6(hex, "#141414");
  const r = Number.parseInt(norm.slice(1, 3), 16) / 255;
  const g = Number.parseInt(norm.slice(3, 5), 16) / 255;
  const b = Number.parseInt(norm.slice(5, 7), 16) / 255;
  const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

/** Detect which Brand Kit preset currently matches the edited palette & pacing. */
export function detectMatchingBrandPresetId(
  kit: Pick<BrandKitDocument, "colors" | "typography" | "motion"> | null,
  presets: readonly BrandKitPreset[],
): string | null {
  if (!kit) return null;
  const roleHex = (colors: BrandKitDocument["colors"], role: string) =>
    normalizeHex6(colors.find((c) => c.role === role)?.hex ?? "", "");

  const bg = roleHex(kit.colors, "background");
  const text = roleHex(kit.colors, "text");
  const accent = roleHex(kit.colors, "accent");

  for (const preset of presets) {
    if (
      roleHex(preset.colors, "background") === bg &&
      roleHex(preset.colors, "text") === text &&
      roleHex(preset.colors, "accent") === accent &&
      preset.motion.pacing === kit.motion.pacing
    ) {
      return preset.id;
    }
  }
  return null;
}

function roleToCssVar(role: BrandColorRole, index: number): string {
  switch (role) {
    case "background":
      return "--ground";
    case "surface":
      return "--surface";
    case "text":
      return "--ink";
    case "accent":
      return "--accent";
    case "neutral":
      return "--muted";
    case "main":
      return "--brand-main";
    case "secondary":
      return "--brand-secondary";
    default:
      return `--brand-color-${index + 1}`;
  }
}

/** Generate an accurate client-side frame.md preview matching server generateBrandMarkdown 1:1. */
export function buildBrandKitMarkdownPreview(
  kit: Pick<
    BrandKitDocument,
    "name" | "tagline" | "colors" | "typography" | "motion" | "logoPath" | "rules" | "assets"
  >,
): string {
  const colorRows = kit.colors
    .map(
      (c, i) =>
        `| ${c.role} | ${c.name} | \`${c.hex.trim().toLowerCase()}\` | \`${roleToCssVar(c.role, i)}\` |`,
    )
    .join("\n");

  const cssVars = kit.colors
    .map((c, i) => `  ${roleToCssVar(c.role, i)}: ${c.hex.trim().toLowerCase()};`)
    .join("\n");

  const fontAssets = (kit.assets ?? []).filter((a) => a.kind === "font");
  const fontFaceCss =
    fontAssets.length > 0
      ? fontAssets
          .map((f) => {
            const fam =
              sanitizeFontFamilyName(f.fontFamily || deriveFontFamilyFromFilename(f.name)) ||
              "CustomFont";
            const fmt = fontFormatFromName(f.name);
            return `@font-face {\n  font-family: "${fam}";\n  src: url("${f.relativePath}") format("${fmt}");\n  font-display: swap;\n}`;
          })
          .join("\n\n") + "\n\n"
      : "";

  const customFontsList =
    fontAssets.length > 0
      ? `\n### Custom Font Assets\n\n${fontAssets
          .map((f) => {
            const fam = f.fontFamily || deriveFontFamilyFromFilename(f.name);
            return `- **${fam}**: \`${f.relativePath}\``;
          })
          .join("\n")}\n`
      : "";

  const rulesBlock =
    kit.rules.length > 0
      ? kit.rules.map((r) => `- ${r}`).join("\n")
      : "- Keep compositions crisp, flat, and deterministic.";

  const logoSection = kit.logoPath
    ? `## Logo\n\n- **Primary Logo**: \`${kit.logoPath}\`\n`
    : `## Logo\n\n- No logo uploaded yet (add via Cut Brand Kit panel to \`assets/brand-kit/\`).\n`;

  const displayFont = sanitizeFontFamilyName(kit.typography.displayFont) || "Inter";
  const bodyFont = sanitizeFontFamilyName(kit.typography.bodyFont) || "Inter";
  const monoFont = sanitizeFontFamilyName(kit.typography.monoFont ?? "") || "IBM Plex Mono";

  return `# ${kit.name.trim() || "Brand Kit"} — frame.md

> ${kit.tagline.trim() || "Brand design system and motion tokens for video compositions."}

## Color Tokens

| Role | Name | Hex | CSS Variable |
| --- | --- | --- | --- |
${colorRows}

\`\`\`css
${fontFaceCss}:root {
${cssVars}
  --font-display: "${displayFont}", system-ui, -apple-system, sans-serif;
  --font-body: "${bodyFont}", system-ui, -apple-system, sans-serif;
  --font-mono: "${monoFont}", monospace;
}
\`\`\`

## Typography

| Token | Value |
| --- | --- |
| Display Font | \`${displayFont}\` |
| Body Font | \`${bodyFont}\` |
| Mono Font | \`${monoFont}\` |
| Headline Weight | \`${kit.typography.headlineWeight}\` |
| Letter Spacing | \`${kit.typography.letterSpacing}\` |
${customFontsList}
${logoSection}
## Motion & Pacing

- **Pacing**: \`${kit.motion.pacing}\`
- **Default Ease**: \`${kit.motion.defaultEase}\`
- **Notes**: ${kit.motion.notes.trim() || "Deterministic GSAP timelines registered on window.__timelines."}

## Brand Rules

${rulesBlock}
`;
}

/** Find index of the keyframe closest to current playhead time. */
export function findNearestKeyframeIndex(
  keyframes: ReadonlyArray<{ time: number }>,
  currentTime: number,
): number {
  if (keyframes.length === 0) return -1;
  let bestIdx = 0;
  let bestDist = Math.abs(keyframes[0]!.time - currentTime);
  for (let i = 1; i < keyframes.length; i++) {
    const dist = Math.abs(keyframes[i]!.time - currentTime);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Compute active spoken duration and kept/cut counts from a word-level transcript. */
export function computeTranscriptStats(words: readonly TranscriptWord[]): {
  totalWords: number;
  keptWords: number;
  cutWords: number;
  keptDurationSec: number;
  cutDurationSec: number;
} {
  let keptWords = 0;
  let cutWords = 0;
  let keptDurationSec = 0;
  let cutDurationSec = 0;

  for (const w of words) {
    const span = Math.max(0, w.end - w.start);
    if (w.cut) {
      cutWords += 1;
      cutDurationSec += span;
    } else {
      keptWords += 1;
      keptDurationSec += span;
    }
  }

  return {
    totalWords: words.length,
    keptWords,
    cutWords,
    keptDurationSec,
    cutDurationSec,
  };
}

/** Summarize primary argument of an agent tool call for compact collapsed display. */
export function summarizeToolCallArgs(args: unknown): string | null {
  if (args == null) return null;
  if (typeof args === "string") {
    const trimmed = args.replace(/\s+/g, " ").trim();
    return trimmed ? trimmed.slice(0, 64) : null;
  }
  if (typeof args !== "object" || Array.isArray(args)) return null;
  const rec = args as Record<string, unknown>;
  const priorityKeys = [
    "filePath",
    "path",
    "target",
    "handle",
    "selector",
    "command",
    "cmd",
    "query",
    "url",
    "name",
    "compositionPath",
    "action",
    "name",
    "time",
  ];
  for (const key of priorityKeys) {
    const val = rec[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim().slice(0, 64);
    }
    if (typeof val === "number" && Number.isFinite(val)) {
      return key === "time" ? `@ ${val.toFixed(2)}s` : `${key}=${val}`;
    }
  }
  for (const val of Object.values(rec)) {
    if (typeof val === "string" && val.trim()) {
      return val.trim().slice(0, 48);
    }
  }
  return null;
}

/**
 * Unwraps structured JSON tool payloads across raw objects, Claude Code MCP content-block arrays
 * (`[{ type: "text", text: "{...}" }]`), `{ content: [...] }` envelopes, and stringified JSON envelopes.
 */
export function parseToolObject(val: unknown, depth = 0): Record<string, unknown> | null {
  if (!val || depth > 4) return null;
  if (Array.isArray(val)) {
    for (const entry of val) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const block = entry as Record<string, unknown>;
        if (typeof block.text === "string") {
          const parsed = parseToolObject(block.text, depth + 1);
          if (parsed) return parsed;
        }
      }
    }
    return null;
  }
  if (typeof val === "object") {
    const rec = val as Record<string, unknown>;
    if (Array.isArray(rec.content) && rec.content.length > 0) {
      const unwrapped = parseToolObject(rec.content, depth + 1);
      if (unwrapped) return unwrapped;
    }
    return rec;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        return parseToolObject(parsed, depth + 1);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Extracts 1-click entity jump targets (`libraryItemId`, `brandKitId`, `targetProject`)
 * from `cut_app` / `cut_library` tool calls while suppressing broken links on failed/declined calls.
 */
export function extractCutAppEntityLinks(
  toolName: string,
  args: unknown,
  output: unknown,
  activeProjectId: string | null,
  status: "running" | "done" | "error" | "declined" = "done",
): {
  libraryItemId: string | null;
  brandKitId: string | null;
  targetProject: { id: string; name?: string } | null;
} {
  if (status === "error" || status === "declined") {
    return { libraryItemId: null, brandKitId: null, targetProject: null };
  }
  const argObj = parseToolObject(args);
  const outObj = parseToolObject(output);
  if (outObj?.ok === false) {
    return { libraryItemId: null, brandKitId: null, targetProject: null };
  }

  let libraryItemId: string | null = null;
  let brandKitId: string | null = null;
  let targetProject: { id: string; name?: string } | null = null;

  if (toolName.startsWith("library_")) {
    const outItem =
      outObj && typeof outObj.item === "object" && outObj.item !== null
        ? (outObj.item as Record<string, unknown>)
        : null;
    const singleIngestedItem =
      outObj &&
      Array.isArray(outObj.items) &&
      outObj.items.length === 1 &&
      outObj.items[0] &&
      typeof outObj.items[0] === "object"
        ? (outObj.items[0] as Record<string, unknown>)
        : null;
    const candidate =
      (typeof outObj?.itemId === "string" && outObj.itemId) ||
      (typeof outObj?.libraryItemId === "string" && outObj.libraryItemId) ||
      (typeof outItem?.id === "string" && outItem.id) ||
      (typeof singleIngestedItem?.id === "string" && singleIngestedItem.id) ||
      (typeof argObj?.itemId === "string" && argObj.itemId) ||
      null;
    if (candidate && candidate.trim()) libraryItemId = candidate.trim();
  }

  if (toolName.startsWith("brand_")) {
    const outKit =
      outObj && typeof outObj.brandKit === "object" && outObj.brandKit !== null
        ? (outObj.brandKit as Record<string, unknown>)
        : null;
    const candidate =
      (typeof outKit?.id === "string" && outKit.id) ||
      (typeof argObj?.kitId === "string" && argObj.kitId) ||
      null;
    if (candidate && candidate.trim()) brandKitId = candidate.trim();
  }

  // The result of each of these names its target; project_configure is their name in older sessions
  if (/^project_(?:references|brand|script|configure)$/.test(toolName)) {
    const target =
      (typeof outObj?.target === "string" && outObj.target) ||
      (typeof argObj?.target === "string" && argObj.target) ||
      "";
    if (target === "brand_kit") {
      const savedKit =
        outObj && typeof outObj.savedGlobalKit === "object" && outObj.savedGlobalKit !== null
          ? (outObj.savedGlobalKit as Record<string, unknown>)
          : null;
      const globalKit =
        outObj && typeof outObj.globalBrandKit === "object" && outObj.globalBrandKit !== null
          ? (outObj.globalBrandKit as Record<string, unknown>)
          : null;
      const candidate =
        (typeof savedKit?.id === "string" && savedKit.id) ||
        (typeof globalKit?.id === "string" && globalKit.id) ||
        (typeof argObj?.brandKitId === "string" && argObj.brandKitId) ||
        null;
      if (candidate && candidate.trim()) brandKitId = candidate.trim();
    } else if (target === "references") {
      const imported =
        outObj && typeof outObj.imported === "object" && outObj.imported !== null
          ? (outObj.imported as Record<string, unknown>)
          : null;
      const candidate =
        (typeof imported?.libraryItemId === "string" && imported.libraryItemId) ||
        (typeof argObj?.libraryItemId === "string" && argObj.libraryItemId) ||
        null;
      if (candidate && candidate.trim()) libraryItemId = candidate.trim();
    }
  }

  if (toolName.startsWith("project_")) {
    const outProj =
      outObj && typeof outObj.project === "object" && outObj.project !== null
        ? (outObj.project as Record<string, unknown>)
        : null;
    const pid =
      (typeof outProj?.id === "string" && outProj.id) ||
      (typeof outObj?.projectId === "string" && outObj.projectId) ||
      null;
    if (pid && pid.trim() && pid.trim() !== activeProjectId && outObj?.action !== "unregister") {
      targetProject = {
        id: pid.trim(),
        name: typeof outProj?.name === "string" ? outProj.name : undefined,
      };
    }
  }

  return { libraryItemId, brandKitId, targetProject };
}
