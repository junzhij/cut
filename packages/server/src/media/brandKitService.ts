import {
  BRAND_KIT_PRESETS,
  NEUTRAL_BRAND_KIT_SKELETON,
  type BrandColorRole,
  type BrandColorToken,
  type BrandKitAsset,
  type BrandKitDocument,
  type BrandKitSyncStatus,
  type CreateGlobalBrandKitRequest,
  type GlobalBrandKitRecord,
  type GlobalBrandKitSummary,
  type MountProjectBrandKitRequest,
  type ProjectBrandKitResponse,
  type PushProjectBrandKitRequest,
  type UpdateBrandKitRequest,
  type UpdateGlobalBrandKitRequest,
} from "@cut/shared";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import { buildMediaStreamUrl, MediaRouteError } from "./transcriptService.js";

const MAX_BRAND_ASSET_BYTES = 50 * 1024 * 1024;
const LOGO_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".avif", ".gif", ".ico"]);
const FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg"]);
const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;
const KIT_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const META_COMMENT_RE = /\n?<!--\s*cut-brand-kit-meta:\s*(\{[\s\S]*?\})\s*-->\s*$/;

interface StoredProjectBrandKit {
  name: string;
  tagline: string;
  colors: BrandColorToken[];
  typography: BrandKitDocument["typography"];
  motion: BrandKitDocument["motion"];
  logoPath: string | null;
  rules: string[];
  filePath: "frame.md" | "DESIGN.md";
  updatedAt: number;
  sourceBrandKitId: string | null;
  sourceVersion: number | null;
  sourcePresetId: string | null;
  localModified: boolean;
}

interface StoredGlobalBrandKit {
  id: string;
  name: string;
  tagline: string;
  colors: BrandColorToken[];
  typography: BrandKitDocument["typography"];
  motion: BrandKitDocument["motion"];
  logoPath: string | null;
  rules: string[];
  version: number;
  createdAt: number;
  updatedAt: number;
}

export function resolveBrandKitsDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_BRAND_KITS_DIR) return resolve(process.env.CUT_BRAND_KITS_DIR);
  return join(defaultCutHomeDir(), "brand-kits");
}

export function deriveFontFamilyFromFilename(filename: string): string {
  const ext = extname(filename);
  const stem = filename.slice(0, ext ? filename.length - ext.length : filename.length);
  const cleaned = stem
    .replace(/[-_]+/g, " ")
    .replace(/["'\\;{}<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || "CustomFont";
}

function fontFormatFromExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case ".woff2":
      return "woff2";
    case ".woff":
      return "woff";
    case ".otf":
      return "opentype";
    default:
      return "truetype";
  }
}

function sanitizeFontNameForCss(raw: string): string {
  return raw
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/["'\\;{}\r\n]/g, "")
    .trim();
}

function brandKitJsonPath(projectDir: string): string {
  return join(projectDir, ".cut-cache", "brand-kit.json");
}

function frameMdPath(projectDir: string): string {
  return join(projectDir, "frame.md");
}

const COLOR_ROLE_ALIASES: Record<string, BrandColorRole> = {
  background: "background",
  surface: "surface",
  main: "main",
  secondary: "secondary",
  accent: "accent",
  text: "text",
  neutral: "neutral",
  ground: "background",
  ink: "text",
  muted: "neutral",
  accent2: "secondary",
  custom: "main",
};

function normalizeColorRole(raw: unknown): BrandColorRole {
  if (typeof raw === "string") {
    const mapped = COLOR_ROLE_ALIASES[raw.trim().toLowerCase()];
    if (mapped) return mapped;
  }
  return "accent";
}

function normalizeColors(input: BrandColorToken[] | undefined): BrandColorToken[] {
  const colors: BrandColorToken[] = (input ?? [])
    .filter((c) => c && typeof c.hex === "string" && HEX_RE.test(c.hex.trim()))
    .map((c, idx) => {
      const role = normalizeColorRole(c.role);
      return {
        id: (typeof c.id === "string" ? c.id.trim() : "") || `c-${idx}`,
        name: (typeof c.name === "string" ? c.name.trim() : "") || role,
        role,
        hex: c.hex.trim().toLowerCase(),
      };
    });
  if (colors.length === 0) {
    throw new MediaRouteError(400, "INVALID_COLORS", "At least one valid hex color is required");
  }
  return colors;
}

function normalizeTypography(
  input: Partial<BrandKitDocument["typography"]> | undefined,
): BrandKitDocument["typography"] {
  const rawWeight = (input as { headlineWeight?: unknown } | undefined)?.headlineWeight;
  const weightStr =
    typeof rawWeight === "number" && Number.isFinite(rawWeight)
      ? String(Math.round(rawWeight))
      : typeof rawWeight === "string"
        ? rawWeight.trim()
        : "";
  return {
    displayFont: (typeof input?.displayFont === "string" ? input.displayFont.trim() : "") || "Inter",
    bodyFont: (typeof input?.bodyFont === "string" ? input.bodyFont.trim() : "") || "Inter",
    monoFont: (typeof input?.monoFont === "string" ? input.monoFont.trim() : "") || "IBM Plex Mono",
    headlineWeight: weightStr || "700",
    letterSpacing:
      (typeof input?.letterSpacing === "string" ? input.letterSpacing.trim() : "") || "-0.02em",
  };
}

function normalizeMotion(
  input: Partial<BrandKitDocument["motion"]> | undefined,
): BrandKitDocument["motion"] {
  const raw = input as
    | (Partial<BrandKitDocument["motion"]> & { tempo?: unknown; primaryEase?: unknown })
    | undefined;
  const tempoAliasMap: Record<string, BrandKitDocument["motion"]["pacing"]> = {
    snappy: "snappy",
    kinetic: "snappy",
    editorial: "editorial",
    balanced: "editorial",
    cinematic: "cinematic",
    calm: "cinematic",
    playful: "playful",
  };
  const candidatePacing =
    typeof raw?.pacing === "string"
      ? raw.pacing.trim().toLowerCase()
      : typeof raw?.tempo === "string"
        ? raw.tempo.trim().toLowerCase()
        : "";
  const pacing = tempoAliasMap[candidatePacing] ?? "editorial";
  const easeCandidate =
    typeof raw?.defaultEase === "string" && raw.defaultEase.trim()
      ? raw.defaultEase.trim()
      : typeof raw?.primaryEase === "string" && raw.primaryEase.trim()
        ? raw.primaryEase.trim()
        : "power2.out";
  return {
    pacing,
    defaultEase: easeCandidate,
    notes: typeof raw?.notes === "string" ? raw.notes.trim() : "",
  };
}

function normalizeRules(input: string[] | undefined): string[] {
  return Array.isArray(input) ? input.map((r) => String(r).trim()).filter(Boolean) : [];
}

const DEFAULT_TAGLINE_FALLBACK =
  "Brand design system and motion tokens for HyperFrames compositions.";
const DEFAULT_MOTION_NOTES_FALLBACK =
  "Deterministic GSAP timelines registered on window.__timelines.";
const DEFAULT_RULE_FALLBACK = "Keep compositions crisp, flat, and deterministic.";

function buildBlankColors(isZh: boolean): BrandColorToken[] {
  const zhNames: Record<string, string> = {
    Ground: "主底色",
    Surface: "容器面",
    Ink: "主字色",
    Muted: "中性灰",
    Accent: "强调色",
  };
  return NEUTRAL_BRAND_KIT_SKELETON.colors.map((c) => ({
    ...c,
    name: isZh ? (zhNames[c.name] ?? c.name) : c.name,
  }));
}

function listAssetsInDirectory(
  dir: string,
  buildUrl: (filename: string, relPath: string, versionTag: string) => string,
): BrandKitAsset[] {
  if (!existsSync(dir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  const assets: BrandKitAsset[] = [];
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const ext = extname(name).toLowerCase();
    let kind: BrandKitAsset["kind"] = "media";
    let fontFamily: string | undefined;
    if (FONT_EXTS.has(ext)) {
      kind = "font";
      fontFamily = deriveFontFamilyFromFilename(name);
    } else if (LOGO_EXTS.has(ext) && /logo|mark|icon|brand/i.test(name)) {
      kind = "logo";
    } else if (LOGO_EXTS.has(ext)) {
      kind = "media";
    } else if (!AUDIO_EXTS.has(ext)) {
      continue;
    }

    const rel = `assets/brand-kit/${name}`;
    const versionTag = `${Math.floor(st.mtimeMs)}-${st.size}`;
    assets.push({
      name,
      relativePath: rel,
      kind,
      size: st.size,
      url: buildUrl(name, rel, versionTag),
      ...(fontFamily ? { fontFamily } : {}),
    });
  }
  return assets.sort((a, b) => a.name.localeCompare(b.name));
}

function listProjectBrandAssets(projectId: string, projectDir: string): BrandKitAsset[] {
  return listAssetsInDirectory(join(projectDir, "assets", "brand-kit"), (_name, rel, versionTag) =>
    `${buildMediaStreamUrl(projectId, rel)}?v=${versionTag}`,
  );
}

function removePreviousPrimaryLogo(
  assetsDir: string,
  previousLogoPath: string | null | undefined,
  newFilename: string,
): void {
  if (!previousLogoPath || !previousLogoPath.startsWith("assets/brand-kit/")) return;
  const prevName = previousLogoPath.slice("assets/brand-kit/".length);
  if (
    !prevName ||
    prevName === newFilename ||
    prevName.includes("/") ||
    prevName.includes("\\") ||
    prevName.includes("..")
  ) {
    return;
  }
  const target = resolve(assetsDir, prevName);
  if (target.startsWith(resolve(assetsDir) + sep)) {
    rmSync(target, { force: true });
  }
}

function isSupportedBrandAssetFilename(name: string): boolean {
  if (!name || name.startsWith(".")) return false;
  const ext = extname(name).toLowerCase();
  return LOGO_EXTS.has(ext) || FONT_EXTS.has(ext) || AUDIO_EXTS.has(ext);
}

function syncBrandAssetFiles(srcDir: string, dstDir: string): string[] {
  const copiedNames: string[] = [];
  const srcFiles = new Set<string>();

  if (existsSync(srcDir)) {
    let entries: string[] = [];
    try {
      entries = readdirSync(srcDir);
    } catch {
      entries = [];
    }
    for (const name of entries) {
      if (!isSupportedBrandAssetFilename(name)) continue;
      const full = join(srcDir, name);
      try {
        const lst = lstatSync(full);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
      } catch {
        continue;
      }
      srcFiles.add(name);
    }
  }

  if (srcFiles.size > 0) {
    mkdirSync(dstDir, { recursive: true });
    for (const name of srcFiles) {
      copyFileSync(join(srcDir, name), join(dstDir, name));
      copiedNames.push(name);
    }
  }

  // Remove stale brand-kit files in destination that are no longer in source
  if (existsSync(dstDir)) {
    let existing: string[] = [];
    try {
      existing = readdirSync(dstDir);
    } catch {
      existing = [];
    }
    for (const name of existing) {
      if (!isSupportedBrandAssetFilename(name)) continue;
      if (!srcFiles.has(name)) {
        rmSync(join(dstDir, name), { force: true });
      }
    }
  }

  return copiedNames;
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

export function generateBrandMarkdown(
  kit: {
    name: string;
    tagline: string;
    colors: BrandColorToken[];
    typography: BrandKitDocument["typography"];
    motion: BrandKitDocument["motion"];
    logoPath: string | null;
    rules: string[];
  },
  assets: readonly BrandKitAsset[] = [],
): string {
  const colorRows = kit.colors
    .map(
      (c, i) =>
        `| ${c.role} | ${c.name} | \`${c.hex}\` | \`${roleToCssVar(c.role, i)}\` |`,
    )
    .join("\n");

  const cssVars = kit.colors
    .map((c, i) => `  ${roleToCssVar(c.role, i)}: ${c.hex};`)
    .join("\n");

  const fontAssets = assets.filter((a) => a.kind === "font");
  const fontFaceCss =
    fontAssets.length > 0
      ? fontAssets
          .map((f) => {
            const fam = sanitizeFontNameForCss(
              f.fontFamily || deriveFontFamilyFromFilename(f.name),
            );
            const fmt = fontFormatFromExt(extname(f.name));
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

  const displayFont = sanitizeFontNameForCss(kit.typography.displayFont) || "Inter";
  const bodyFont = sanitizeFontNameForCss(kit.typography.bodyFont) || "Inter";
  const monoFont = sanitizeFontNameForCss(kit.typography.monoFont) || "IBM Plex Mono";

  return `# ${kit.name} — frame.md

> ${kit.tagline || "Brand design system and motion tokens for HyperFrames compositions."}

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
- **Notes**: ${kit.motion.notes || "Deterministic GSAP timelines registered on window.__timelines."}

## Brand Rules

${rulesBlock}
`;
}

function serializeFrameMdWithMeta(
  stored: StoredProjectBrandKit,
  assets: readonly BrandKitAsset[],
): string {
  const cleanMd = generateBrandMarkdown(stored, assets);
  const metaJson = JSON.stringify({
    schemaVersion: 1,
    sourceBrandKitId: stored.sourceBrandKitId,
    sourceVersion: stored.sourceVersion,
    sourcePresetId: stored.sourcePresetId,
    localModified: stored.localModified,
    name: stored.name,
    tagline: stored.tagline,
    colors: stored.colors,
    typography: stored.typography,
    motion: stored.motion,
    logoPath: stored.logoPath,
    rules: stored.rules,
    updatedAt: stored.updatedAt,
  })
    .replace(/-->/g, "--\\u003e")
    .replace(/<!--/g, "\\u003c!--");
  return `${cleanMd}\n<!-- cut-brand-kit-meta: ${metaJson} -->\n`;
}

function parseFrameMdMeta(rawContent: string): StoredProjectBrandKit | null {
  const match = META_COMMENT_RE.exec(rawContent);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as Partial<StoredProjectBrandKit>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.colors) || parsed.colors.length === 0) {
      return null;
    }
    return {
      name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : "Brand Kit",
      tagline: typeof parsed.tagline === "string" ? parsed.tagline : "",
      colors: normalizeColors(parsed.colors),
      typography: normalizeTypography(parsed.typography),
      motion: normalizeMotion(parsed.motion),
      logoPath: typeof parsed.logoPath === "string" && parsed.logoPath.trim() ? parsed.logoPath.trim() : null,
      rules: normalizeRules(parsed.rules),
      filePath: "frame.md",
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
      sourceBrandKitId:
        typeof parsed.sourceBrandKitId === "string" && parsed.sourceBrandKitId.trim()
          ? parsed.sourceBrandKitId.trim()
          : null,
      sourceVersion:
        typeof parsed.sourceVersion === "number" && Number.isFinite(parsed.sourceVersion)
          ? parsed.sourceVersion
          : null,
      sourcePresetId:
        typeof parsed.sourcePresetId === "string" && parsed.sourcePresetId.trim()
          ? parsed.sourcePresetId.trim()
          : null,
      localModified: Boolean(parsed.localModified),
    };
  } catch {
    return null;
  }
}

function parseMarkdownFallback(
  projectName: string,
  md: string,
  filePath: "frame.md" | "DESIGN.md",
): StoredProjectBrandKit {
  const skeleton = NEUTRAL_BRAND_KIT_SKELETON;
  const tableColors: BrandColorToken[] = [];
  const validRoles = new Set<BrandColorRole>([
    "background",
    "surface",
    "main",
    "secondary",
    "accent",
    "text",
    "neutral",
  ]);

  const tableRowRe =
    /^\|\s*([a-z]+)\s*\|\s*([^|]+?)\s*\|\s*`(#[0-9a-fA-F]{3,8})`\s*\|/gm;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = tableRowRe.exec(md)) !== null) {
    const role = rowMatch[1]?.trim() as BrandColorRole;
    const name = rowMatch[2]?.trim();
    const hex = rowMatch[3]?.trim().toLowerCase();
    if (role && validRoles.has(role) && name && hex && HEX_RE.test(hex)) {
      tableColors.push({
        id: `c-${tableColors.length}`,
        role,
        name,
        hex,
      });
    }
  }

  let colors: BrandColorToken[];
  if (tableColors.length > 0) {
    colors = tableColors;
  } else {
    colors = skeleton.colors.map((c) => ({ ...c }));
    const assignHex = (role: BrandColorRole, regex: RegExp) => {
      const m = regex.exec(md);
      const val = m?.[1] ?? m?.[2];
      if (val && HEX_RE.test(val)) {
        const target = colors.find((c) => c.role === role);
        if (target) target.hex = val.toLowerCase();
      }
    };
    assignHex("background", /--ground:\s*(#[0-9a-fA-F]{3,8})|\*\*Ground\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
    assignHex("surface", /--surface:\s*(#[0-9a-fA-F]{3,8})|\*\*Surface\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
    assignHex("text", /--ink:\s*(#[0-9a-fA-F]{3,8})|\*\*Ink\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
    assignHex("neutral", /--muted:\s*(#[0-9a-fA-F]{3,8})|\*\*Muted(?:\s+Ink)?\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
    assignHex("accent", /--accent:\s*(#[0-9a-fA-F]{3,8})|\*\*Accent\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
  }

  const headingMatch = /^#\s+(.+?)(?:\s+[—–-]\s*frame\.md)?\s*$/m.exec(md);
  const title = headingMatch?.[1]?.trim() || projectName;
  const taglineMatch = /^>\s+(.+)$/m.exec(md);
  const tagline = taglineMatch?.[1]?.trim() || "";

  const displayFont = /\|\s*Display Font\s*\|\s*`([^`]+)`\s*\|/i.exec(md)?.[1] ?? skeleton.typography.displayFont;
  const bodyFont = /\|\s*Body Font\s*\|\s*`([^`]+)`\s*\|/i.exec(md)?.[1] ?? skeleton.typography.bodyFont;
  const monoFont = /\|\s*Mono Font\s*\|\s*`([^`]+)`\s*\|/i.exec(md)?.[1] ?? skeleton.typography.monoFont;
  const headlineWeight =
    /\|\s*Headline Weight\s*\|\s*`([^`]+)`\s*\|/i.exec(md)?.[1] ?? skeleton.typography.headlineWeight;
  const letterSpacing =
    /\|\s*Letter Spacing\s*\|\s*`([^`]+)`\s*\|/i.exec(md)?.[1] ?? skeleton.typography.letterSpacing;

  const pacingRaw = /\*\*Pacing\*\*:\s*`([^`]+)`/i.exec(md)?.[1];
  const defaultEase = /\*\*Default Ease\*\*:\s*`([^`]+)`/i.exec(md)?.[1] ?? skeleton.motion.defaultEase;
  const notes = /\*\*Notes\*\*:\s*(.+)$/m.exec(md)?.[1]?.trim() ?? skeleton.motion.notes;

  const logoMatch = /\*\*Primary Logo\*\*:\s*`(assets\/brand-kit\/[^`]+)`/i.exec(md);

  const rulesSectionMatch = /##\s+Brand Rules\s*\n([\s\S]*?)(?:\n##\s+|\n<!--|$)/i.exec(md);
  const rules = rulesSectionMatch?.[1]
    ? rulesSectionMatch[1]
        .split("\n")
        .map((line) => line.replace(/^\s*[-*]\s+/, "").trim())
        .filter(Boolean)
    : [];

  return {
    name: title,
    tagline,
    colors,
    typography: normalizeTypography({
      displayFont,
      bodyFont,
      monoFont,
      headlineWeight,
      letterSpacing,
    }),
    motion: normalizeMotion({
      pacing: pacingRaw as BrandKitDocument["motion"]["pacing"] | undefined,
      defaultEase,
      notes,
    }),
    logoPath: logoMatch?.[1] ?? null,
    rules,
    filePath,
    updatedAt: Date.now(),
    sourceBrandKitId: null,
    sourceVersion: null,
    sourcePresetId: null,
    localModified: false,
  };
}

function brandTokensEqual(a: StoredProjectBrandKit, b: StoredProjectBrandKit): boolean {
  if (
    a.name !== b.name ||
    a.tagline !== b.tagline ||
    a.logoPath !== b.logoPath ||
    a.colors.length !== b.colors.length ||
    a.rules.length !== b.rules.length
  ) {
    return false;
  }
  for (let i = 0; i < a.colors.length; i++) {
    const ca = a.colors[i]!;
    const cb = b.colors[i]!;
    if (ca.role !== cb.role || ca.name !== cb.name || ca.hex !== cb.hex) return false;
  }
  if (
    a.typography.displayFont !== b.typography.displayFont ||
    a.typography.bodyFont !== b.typography.bodyFont ||
    a.typography.monoFont !== b.typography.monoFont ||
    a.typography.headlineWeight !== b.typography.headlineWeight ||
    a.typography.letterSpacing !== b.typography.letterSpacing
  ) {
    return false;
  }
  if (
    a.motion.pacing !== b.motion.pacing ||
    a.motion.defaultEase !== b.motion.defaultEase ||
    a.motion.notes !== b.motion.notes
  ) {
    return false;
  }
  for (let i = 0; i < a.rules.length; i++) {
    if (a.rules[i] !== b.rules[i]) return false;
  }
  return true;
}

function readBoundProjectBrandKit(
  projectName: string,
  projectDir: string,
): StoredProjectBrandKit | null {
  const fPath = frameMdPath(projectDir);
  if (!existsSync(fPath)) {
    return null;
  }
  const diskContent = readFileSync(fPath, "utf8");
  const fromMeta = parseFrameMdMeta(diskContent);
  if (fromMeta) {
    // Reconcile direct hand/Agent edits to visible markdown above the metadata comment
    const visibleMd = diskContent.replace(META_COMMENT_RE, "").replace(/\r\n/g, "\n").trim();
    const diskAssets = listAssetsInDirectory(
      join(projectDir, "assets", "brand-kit"),
      (_name, rel) => rel,
    );
    const expectedMd = generateBrandMarkdown(fromMeta, diskAssets).replace(/\r\n/g, "\n").trim();
    if (visibleMd === expectedMd) {
      return fromMeta;
    }

    const parsed = parseMarkdownFallback(projectName, visibleMd, "frame.md");
    const reconciledTagline =
      parsed.tagline === DEFAULT_TAGLINE_FALLBACK && fromMeta.tagline === ""
        ? ""
        : parsed.tagline;
    const reconciledNotes =
      parsed.motion.notes === DEFAULT_MOTION_NOTES_FALLBACK && fromMeta.motion.notes === ""
        ? ""
        : parsed.motion.notes;
    const reconciledRules =
      parsed.rules.length === 1 &&
      parsed.rules[0] === DEFAULT_RULE_FALLBACK &&
      fromMeta.rules.length === 0
        ? []
        : parsed.rules;
    const reconciledColors = parsed.colors.map((c, idx) => ({
      ...c,
      id: fromMeta.colors[idx]?.role === c.role ? fromMeta.colors[idx]!.id : c.id,
    }));

    const reconciled: StoredProjectBrandKit = {
      ...parsed,
      tagline: reconciledTagline,
      colors: reconciledColors,
      motion: { ...parsed.motion, notes: reconciledNotes },
      rules: reconciledRules,
      updatedAt: fromMeta.updatedAt,
      sourceBrandKitId: fromMeta.sourceBrandKitId,
      sourceVersion: fromMeta.sourceVersion,
      sourcePresetId: fromMeta.sourcePresetId,
      localModified: fromMeta.localModified,
    };

    if (brandTokensEqual(fromMeta, reconciled)) {
      return fromMeta;
    }

    return {
      ...reconciled,
      localModified: fromMeta.sourceBrandKitId ? true : fromMeta.localModified,
      updatedAt: statSync(fPath).mtimeMs,
    };
  }

  // Fallback for legacy/hand-written frame.md without embedded meta comment
  return parseMarkdownFallback(projectName, diskContent, "frame.md");
}

function writeBoundProjectBrandKit(
  projectDir: string,
  stored: StoredProjectBrandKit,
  assets: readonly BrandKitAsset[],
): void {
  const cacheDir = join(projectDir, ".cut-cache");
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(brandKitJsonPath(projectDir), JSON.stringify(stored, null, 2) + "\n", "utf8");
  const markdownWithMeta = serializeFrameMdWithMeta(stored, assets);
  writeFileSync(frameMdPath(projectDir), markdownWithMeta, "utf8");
}

/**
 * Fast synchronous check for Coding Agent Studio Context linkage (Decision 6).
 * Returns `{ name, filePath: "frame.md" }` ONLY when the project has an active bound Brand Kit (`frame.md`).
 * Returns `null` when unbound so ZERO brand constraints are injected into the Agent prompt.
 */
export function getBoundProjectBrandKitPointer(
  projectDir: string,
): { name: string; filePath: "frame.md" } | null {
  const fPath = frameMdPath(projectDir);
  if (!existsSync(fPath)) return null;
  try {
    const content = readFileSync(fPath, "utf8");
    const visible = content.replace(META_COMMENT_RE, "");
    const heading = /^#\s+(.+?)(?:\s+[—–-]\s*frame\.md)?\s*$/m.exec(visible);
    if (heading?.[1]?.trim()) {
      return { name: heading[1].trim(), filePath: "frame.md" };
    }
    const meta = parseFrameMdMeta(content);
    if (meta?.name) {
      return { name: meta.name, filePath: "frame.md" };
    }
    return {
      name: "Brand Kit",
      filePath: "frame.md",
    };
  } catch {
    return null;
  }
}

function validateAssetUpload(
  file: File,
  role: "logo" | "font" | "media",
): { filename: string; ext: string } {
  if (file.size > MAX_BRAND_ASSET_BYTES) {
    throw new MediaRouteError(413, "FILE_TOO_LARGE", "Brand asset exceeds 50 MiB limit");
  }
  const rawName = file.name || "asset";
  if (
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\") ||
    rawName.includes("\0")
  ) {
    throw new MediaRouteError(400, "INVALID_FILENAME", "Invalid brand asset filename");
  }
  const ext = extname(rawName).toLowerCase();
  const allowed =
    role === "font"
      ? FONT_EXTS
      : role === "logo"
        ? LOGO_EXTS
        : new Set([...LOGO_EXTS, ...FONT_EXTS, ...AUDIO_EXTS]);

  if (!allowed.has(ext)) {
    throw new MediaRouteError(400, "UNSUPPORTED_EXTENSION", `Unsupported file extension: ${ext}`);
  }

  const baseSlug =
    rawName
      .slice(0, rawName.length - ext.length)
      .replace(/[^\p{L}\p{N}_-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "asset";
  const filename =
    role === "logo" && !/logo/i.test(baseSlug)
      ? `logo-${baseSlug.toLowerCase()}${ext}`
      : role === "font"
        ? `${baseSlug}${ext}`
        : `${baseSlug.toLowerCase()}${ext}`;

  return { filename, ext };
}

function validateSafeFilename(filename: string): string {
  const clean = filename.trim();
  if (
    !clean ||
    clean.startsWith(".") ||
    clean.includes("..") ||
    clean.includes("/") ||
    clean.includes("\\") ||
    clean.includes("\0")
  ) {
    throw new MediaRouteError(400, "INVALID_FILENAME", "Invalid brand asset filename");
  }
  return clean;
}

// ── Global Brand Kit Library Service (~/.cut/brand-kits/) ────────────────────

export class GlobalBrandKitService {
  private readonly rootDir: string;

  constructor(brandKitsDir?: string) {
    this.rootDir = resolveBrandKitsDir(brandKitsDir);
  }

  getRootDir(): string {
    return this.rootDir;
  }

  private assertValidKitId(kitId: string): string {
    const clean = kitId.trim();
    if (!KIT_ID_RE.test(clean)) {
      throw new MediaRouteError(400, "INVALID_BRAND_KIT_ID", "Invalid brand kit ID");
    }
    return clean;
  }

  private getKitDir(kitId: string): string {
    const clean = this.assertValidKitId(kitId);
    const dir = resolve(this.rootDir, clean);
    const base = resolve(this.rootDir);
    if (!dir.startsWith(base + sep)) {
      throw new MediaRouteError(403, "ACCESS_DENIED", "Brand kit path traversal denied");
    }
    return dir;
  }

  private getKitAssetsDir(kitId: string): string {
    return join(this.getKitDir(kitId), "assets");
  }

  private getKitJsonPath(kitId: string): string {
    return join(this.getKitDir(kitId), "brand-kit.json");
  }

  private buildAssetUrl(kitId: string, filename: string, versionTag?: string): string {
    const base = `/api/brand-kits/${encodeURIComponent(kitId)}/assets/${encodeURIComponent(filename)}`;
    return versionTag ? `${base}?v=${versionTag}` : base;
  }

  private hydrateRecord(stored: StoredGlobalBrandKit): GlobalBrandKitRecord {
    const assets = listAssetsInDirectory(
      this.getKitAssetsDir(stored.id),
      (filename, _rel, versionTag) => this.buildAssetUrl(stored.id, filename, versionTag),
    );
    const logoPath =
      stored.logoPath &&
      (!stored.logoPath.startsWith("assets/brand-kit/") ||
        assets.some((a) => a.relativePath === stored.logoPath))
        ? stored.logoPath
        : null;
    const hydrated: GlobalBrandKitRecord = {
      id: stored.id,
      name: stored.name,
      tagline: stored.tagline,
      colors: stored.colors,
      typography: stored.typography,
      motion: stored.motion,
      logoPath,
      rules: stored.rules,
      version: stored.version,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
      assets,
      rawMarkdown: "",
    };
    hydrated.rawMarkdown = generateBrandMarkdown(hydrated, assets);
    return hydrated;
  }

  private readStored(kitId: string): StoredGlobalBrandKit | null {
    const jsonPath = this.getKitJsonPath(kitId);
    if (!existsSync(jsonPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, "utf8")) as StoredGlobalBrandKit;
      if (!parsed || typeof parsed !== "object" || !parsed.id) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  private writeStored(stored: StoredGlobalBrandKit): GlobalBrandKitRecord {
    const dir = this.getKitDir(stored.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(this.getKitJsonPath(stored.id), JSON.stringify(stored, null, 2) + "\n", "utf8");
    return this.hydrateRecord(stored);
  }

  private allocateKitId(name: string): string {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24);
    const suffix = randomUUID().replace(/-/g, "").slice(0, 8);
    return slug ? `bk_${slug}_${suffix}` : `bk_${suffix}`;
  }

  listBrandKits(): GlobalBrandKitRecord[] {
    if (!existsSync(this.rootDir)) return [];
    let entries: string[];
    try {
      entries = readdirSync(this.rootDir);
    } catch {
      return [];
    }
    const records: GlobalBrandKitRecord[] = [];
    for (const entry of entries) {
      if (!KIT_ID_RE.test(entry)) continue;
      const stored = this.readStored(entry);
      if (stored) {
        records.push(this.hydrateRecord(stored));
      }
    }
    return records.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getBrandKit(kitId: string): GlobalBrandKitRecord | null {
    if (!KIT_ID_RE.test(kitId.trim())) return null;
    const stored = this.readStored(kitId.trim());
    return stored ? this.hydrateRecord(stored) : null;
  }

  getSummary(kitId: string): GlobalBrandKitSummary | null {
    const stored = KIT_ID_RE.test(kitId.trim()) ? this.readStored(kitId.trim()) : null;
    if (!stored) return null;
    return {
      id: stored.id,
      name: stored.name,
      version: stored.version,
      updatedAt: stored.updatedAt,
    };
  }

  createBrandKit(
    req: CreateGlobalBrandKitRequest,
    projectLookup?: (projectId: string) => { name: string; dir: string } | null,
  ): GlobalBrandKitRecord {
    const now = Date.now();
    const source = req.source ?? (req.presetId ? "preset" : req.projectId ? "project" : req.colors?.length ? "custom" : "blank");

    let name: string;
    let tagline: string;
    let colors: BrandColorToken[];
    let typography: BrandKitDocument["typography"];
    let motion: BrandKitDocument["motion"];
    let logoPath: string | null = null;
    let rules: string[];
    let copyAssetsFromDir: string | null = null;

    if (source === "preset") {
      const preset = BRAND_KIT_PRESETS.find((p) => p.id === req.presetId);
      if (!preset) {
        throw new MediaRouteError(404, "PRESET_NOT_FOUND", `Official brand template not found: ${req.presetId ?? ""}`);
      }
      name = req.name?.trim() || preset.name;
      tagline = req.tagline?.trim() ?? preset.description;
      colors = normalizeColors(req.colors?.length ? req.colors : preset.colors.map((c) => ({ ...c })));
      typography = normalizeTypography(req.typography ?? preset.typography);
      motion = normalizeMotion(req.motion ?? preset.motion);
      rules = normalizeRules(req.rules ?? preset.rules);
    } else if (source === "project") {
      if (!req.projectId || !projectLookup) {
        throw new MediaRouteError(400, "PROJECT_REQUIRED", "projectId is required when importing from a project");
      }
      const proj = projectLookup(req.projectId);
      if (!proj) {
        throw new MediaRouteError(404, "PROJECT_NOT_FOUND", `Project not found: ${req.projectId}`);
      }
      const bound = readBoundProjectBrandKit(proj.name, proj.dir);
      if (!bound) {
        throw new MediaRouteError(
          400,
          "PROJECT_HAS_NO_BRAND_KIT",
          "Selected project does not have a bound Brand Kit (frame.md)",
        );
      }
      name = req.name?.trim() || bound.name || proj.name;
      tagline = req.tagline?.trim() ?? bound.tagline;
      colors = normalizeColors(req.colors?.length ? req.colors : bound.colors);
      typography = normalizeTypography(req.typography ?? bound.typography);
      motion = normalizeMotion(req.motion ?? bound.motion);
      logoPath = req.logoPath !== undefined ? req.logoPath : bound.logoPath;
      rules = normalizeRules(req.rules ?? bound.rules);
      copyAssetsFromDir = join(proj.dir, "assets", "brand-kit");
    } else if (source === "custom") {
      name = req.name?.trim() || NEUTRAL_BRAND_KIT_SKELETON.name;
      tagline = req.tagline?.trim() ?? "";
      colors = normalizeColors(req.colors?.length ? req.colors : NEUTRAL_BRAND_KIT_SKELETON.colors);
      typography = normalizeTypography(req.typography ?? NEUTRAL_BRAND_KIT_SKELETON.typography);
      motion = normalizeMotion(req.motion ?? NEUTRAL_BRAND_KIT_SKELETON.motion);
      logoPath = req.logoPath ? req.logoPath.trim() : null;
      rules = normalizeRules(req.rules);
      if (req.copyAssetsFromProjectId && projectLookup) {
        const proj = projectLookup(req.copyAssetsFromProjectId);
        if (proj) {
          copyAssetsFromDir = join(proj.dir, "assets", "brand-kit");
        }
      }
    } else {
      // "blank" neutral skeleton
      const isZh = req.locale === "zh-CN";
      name = req.name?.trim() || (isZh ? "未命名品牌" : NEUTRAL_BRAND_KIT_SKELETON.name);
      tagline =
        req.tagline?.trim() ??
        (isZh
          ? "中性空白品牌骨架 — 自由定制色板、字体、Logo 与创作规范。"
          : NEUTRAL_BRAND_KIT_SKELETON.description);
      colors = normalizeColors(
        req.colors?.length ? req.colors : buildBlankColors(isZh),
      );
      typography = normalizeTypography(req.typography ?? NEUTRAL_BRAND_KIT_SKELETON.typography);
      motion = normalizeMotion(req.motion ?? NEUTRAL_BRAND_KIT_SKELETON.motion);
      rules = normalizeRules(req.rules ?? NEUTRAL_BRAND_KIT_SKELETON.rules);
    }

    const id = this.allocateKitId(name);
    if (copyAssetsFromDir && existsSync(copyAssetsFromDir)) {
      syncBrandAssetFiles(copyAssetsFromDir, this.getKitAssetsDir(id));
    }

    const stored: StoredGlobalBrandKit = {
      id,
      name,
      tagline,
      colors,
      typography,
      motion,
      logoPath,
      rules,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    return this.writeStored(stored);
  }

  updateBrandKit(
    kitId: string,
    input: UpdateGlobalBrandKitRequest,
    copyAssetsFromDir?: string,
  ): GlobalBrandKitRecord {
    const cleanId = this.assertValidKitId(kitId);
    const existing = this.readStored(cleanId);
    if (!existing) {
      throw new MediaRouteError(404, "BRAND_KIT_NOT_FOUND", `Brand kit not found: ${cleanId}`);
    }

    if (copyAssetsFromDir !== undefined) {
      syncBrandAssetFiles(copyAssetsFromDir, this.getKitAssetsDir(cleanId));
    }

    const updated: StoredGlobalBrandKit = {
      ...existing,
      name: input.name?.trim() || existing.name,
      tagline: input.tagline?.trim() ?? "",
      colors: normalizeColors(input.colors),
      typography: normalizeTypography(input.typography),
      motion: normalizeMotion(input.motion),
      logoPath: input.logoPath ? input.logoPath.trim() : null,
      rules: normalizeRules(input.rules),
      version: existing.version + 1,
      updatedAt: Date.now(),
    };

    return this.writeStored(updated);
  }

  deleteBrandKit(kitId: string): boolean {
    const cleanId = this.assertValidKitId(kitId);
    const dir = this.getKitDir(cleanId);
    if (!existsSync(dir)) return false;
    const realRoot = realpathSync(this.rootDir);
    const realDir = realpathSync(dir);
    if (!realDir.startsWith(realRoot + sep)) {
      throw new MediaRouteError(403, "ACCESS_DENIED", "Brand kit delete path escape denied");
    }
    rmSync(realDir, { recursive: true, force: true });
    return true;
  }

  async uploadAsset(
    kitId: string,
    file: File,
    role: "logo" | "font" | "media",
  ): Promise<{ asset: BrandKitAsset; brandKit: GlobalBrandKitRecord }> {
    const cleanId = this.assertValidKitId(kitId);
    const existing = this.readStored(cleanId);
    if (!existing) {
      throw new MediaRouteError(404, "BRAND_KIT_NOT_FOUND", `Brand kit not found: ${cleanId}`);
    }

    const { filename } = validateAssetUpload(file, role);
    const assetsDir = this.getKitAssetsDir(cleanId);
    mkdirSync(assetsDir, { recursive: true });
    if (role === "logo") {
      removePreviousPrimaryLogo(assetsDir, existing.logoPath, filename);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    writeFileSync(join(assetsDir, filename), bytes);

    const relPath = `assets/brand-kit/${filename}`;
    const updated: StoredGlobalBrandKit = {
      ...existing,
      logoPath: role === "logo" ? relPath : existing.logoPath,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    const record = this.writeStored(updated);
    const asset =
      record.assets.find((a) => a.relativePath === relPath) ?? {
        name: filename,
        relativePath: relPath,
        kind: role,
        size: bytes.length,
        url: this.buildAssetUrl(cleanId, filename),
        ...(role === "font" ? { fontFamily: deriveFontFamilyFromFilename(filename) } : {}),
      };

    return { asset, brandKit: record };
  }

  deleteAsset(kitId: string, filename: string): GlobalBrandKitRecord {
    const cleanId = this.assertValidKitId(kitId);
    const existing = this.readStored(cleanId);
    if (!existing) {
      throw new MediaRouteError(404, "BRAND_KIT_NOT_FOUND", `Brand kit not found: ${cleanId}`);
    }
    const safeName = validateSafeFilename(filename);
    const assetsDir = this.getKitAssetsDir(cleanId);
    const target = resolve(assetsDir, safeName);
    if (!target.startsWith(resolve(assetsDir) + sep)) {
      throw new MediaRouteError(403, "ACCESS_DENIED", "Asset path traversal denied");
    }
    if (!existsSync(target)) {
      throw new MediaRouteError(404, "ASSET_NOT_FOUND", `Asset not found: ${safeName}`);
    }
    rmSync(target, { force: true });

    const removedRel = `assets/brand-kit/${safeName}`;
    const updated: StoredGlobalBrandKit = {
      ...existing,
      logoPath: existing.logoPath === removedRel ? null : existing.logoPath,
      version: existing.version + 1,
      updatedAt: Date.now(),
    };
    return this.writeStored(updated);
  }

  resolveAssetFile(kitId: string, filename: string): string | null {
    const cleanId = this.assertValidKitId(kitId);
    const safeName = validateSafeFilename(filename);
    const assetsDir = this.getKitAssetsDir(cleanId);
    if (!existsSync(assetsDir)) return null;
    const candidate = resolve(assetsDir, safeName);
    if (!candidate.startsWith(resolve(assetsDir) + sep) || !existsSync(candidate)) {
      return null;
    }
    const realBase = realpathSync(assetsDir);
    const realTarget = realpathSync(candidate);
    if (!realTarget.startsWith(realBase + sep)) {
      throw new MediaRouteError(403, "ACCESS_DENIED", "Asset symlink escape denied");
    }
    return realTarget;
  }

  copyAssetsIntoProject(kitId: string, projectDir: string): string[] {
    const srcDir = this.getKitAssetsDir(kitId);
    const dstDir = join(projectDir, "assets", "brand-kit");
    return syncBrandAssetFiles(srcDir, dstDir);
  }
}

// ── Project-Level Brand Kit Materialization & Sync ───────────────────────────

function computeProjectBrandKitResponse(
  projectId: string,
  projectName: string,
  projectDir: string,
  globalService?: GlobalBrandKitService,
): ProjectBrandKitResponse {
  const stored = readBoundProjectBrandKit(projectName, projectDir);
  if (!stored) {
    return {
      bound: false,
      brandKit: null,
      syncStatus: "unbound",
      globalBrandKit: null,
    };
  }

  const assets = listProjectBrandAssets(projectId, projectDir);
  const rawMarkdown = generateBrandMarkdown(stored, assets);

  let syncStatus: BrandKitSyncStatus = "local_only";
  let globalBrandKit: GlobalBrandKitSummary | null = null;

  if (stored.sourceBrandKitId) {
    const summary = globalService?.getSummary(stored.sourceBrandKitId) ?? null;
    if (!summary) {
      syncStatus = "source_deleted";
    } else {
      globalBrandKit = summary;
      if (summary.version > (stored.sourceVersion ?? 0)) {
        syncStatus = "update_available";
      } else if (stored.localModified) {
        syncStatus = "diverged";
      } else {
        syncStatus = "synced";
      }
    }
  }

  const brandKit: BrandKitDocument = {
    name: stored.name,
    tagline: stored.tagline,
    colors: stored.colors,
    typography: stored.typography,
    motion: stored.motion,
    logoPath: stored.logoPath,
    rules: stored.rules,
    filePath: stored.filePath,
    updatedAt: stored.updatedAt,
    rawMarkdown,
    assets,
    sourceBrandKitId: stored.sourceBrandKitId,
    sourceVersion: stored.sourceVersion,
    sourcePresetId: stored.sourcePresetId,
    localModified: stored.localModified,
  };

  return {
    bound: true,
    brandKit,
    syncStatus,
    globalBrandKit,
  };
}

export function getProjectBrandKitState(
  projectId: string,
  projectName: string,
  projectDir: string,
  globalService?: GlobalBrandKitService,
): ProjectBrandKitResponse {
  return computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService);
}

export function mountProjectBrandKit(
  projectId: string,
  projectName: string,
  projectDir: string,
  req: MountProjectBrandKitRequest,
  globalService: GlobalBrandKitService,
): { state: ProjectBrandKitResponse; mutatedPaths: string[] } {
  const mutatedPaths: string[] = ["frame.md"];

  if (req.brandKitId) {
    const globalKit = globalService.getBrandKit(req.brandKitId);
    if (!globalKit) {
      throw new MediaRouteError(404, "BRAND_KIT_NOT_FOUND", `Brand kit not found: ${req.brandKitId}`);
    }
    const copied = globalService.copyAssetsIntoProject(globalKit.id, projectDir);
    for (const f of copied) mutatedPaths.push(`assets/brand-kit/${f}`);

    const assets = listProjectBrandAssets(projectId, projectDir);
    const stored: StoredProjectBrandKit = {
      name: globalKit.name,
      tagline: globalKit.tagline,
      colors: globalKit.colors.map((c) => ({ ...c })),
      typography: { ...globalKit.typography },
      motion: { ...globalKit.motion },
      logoPath: globalKit.logoPath,
      rules: [...globalKit.rules],
      filePath: "frame.md",
      updatedAt: Date.now(),
      sourceBrandKitId: globalKit.id,
      sourceVersion: globalKit.version,
      sourcePresetId: null,
      localModified: false,
    };
    writeBoundProjectBrandKit(projectDir, stored, assets);
    return {
      state: computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService),
      mutatedPaths,
    };
  }

  if (req.presetId) {
    const preset = BRAND_KIT_PRESETS.find((p) => p.id === req.presetId);
    if (!preset) {
      throw new MediaRouteError(404, "PRESET_NOT_FOUND", `Official brand template not found: ${req.presetId}`);
    }
    // Clear stale assets from any prior mounted global kit
    syncBrandAssetFiles("", join(projectDir, "assets", "brand-kit"));
    const assets = listProjectBrandAssets(projectId, projectDir);
    const stored: StoredProjectBrandKit = {
      name: req.name?.trim() || preset.name,
      tagline: preset.description,
      colors: preset.colors.map((c) => ({ ...c })),
      typography: { ...preset.typography },
      motion: { ...preset.motion },
      logoPath: null,
      rules: [...preset.rules],
      filePath: "frame.md",
      updatedAt: Date.now(),
      sourceBrandKitId: null,
      sourceVersion: null,
      sourcePresetId: preset.id,
      localModified: false,
    };
    writeBoundProjectBrandKit(projectDir, stored, assets);
    return {
      state: computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService),
      mutatedPaths,
    };
  }

  // Blank custom brand for this project — clear any stale assets left behind by a previously detached brand
  const isZh = req.locale === "zh-CN";
  syncBrandAssetFiles("", join(projectDir, "assets", "brand-kit"));
  const assets = listProjectBrandAssets(projectId, projectDir);
  const stored: StoredProjectBrandKit = {
    name: req.name?.trim() || projectName || (isZh ? "项目品牌规范" : "Project Brand"),
    tagline: isZh
      ? "项目专属视觉规范 — 随时可另存至全局品牌库。"
      : "Project-local visual identity — save to your Global Brand Library anytime.",
    colors: buildBlankColors(isZh),
    typography: { ...NEUTRAL_BRAND_KIT_SKELETON.typography },
    motion: { ...NEUTRAL_BRAND_KIT_SKELETON.motion },
    logoPath: null,
    rules: [],
    filePath: "frame.md",
    updatedAt: Date.now(),
    sourceBrandKitId: null,
    sourceVersion: null,
    sourcePresetId: null,
    localModified: false,
  };
  writeBoundProjectBrandKit(projectDir, stored, assets);
  return {
    state: computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService),
    mutatedPaths,
  };
}

export function saveProjectBrandKit(
  projectId: string,
  projectName: string,
  projectDir: string,
  input: UpdateBrandKitRequest,
  globalService?: GlobalBrandKitService,
): ProjectBrandKitResponse {
  const existing = readBoundProjectBrandKit(projectName, projectDir);
  const colors = normalizeColors(input.colors);
  const assets = listProjectBrandAssets(projectId, projectDir);

  const stored: StoredProjectBrandKit = {
    name: input.name?.trim() || projectName,
    tagline: input.tagline?.trim() ?? "",
    colors,
    typography: normalizeTypography(input.typography),
    motion: normalizeMotion(input.motion),
    logoPath: input.logoPath ? input.logoPath.trim() : null,
    rules: normalizeRules(input.rules),
    filePath: input.filePath === "DESIGN.md" ? "DESIGN.md" : "frame.md",
    updatedAt: Date.now(),
    sourceBrandKitId: existing?.sourceBrandKitId ?? null,
    sourceVersion: existing?.sourceVersion ?? null,
    sourcePresetId: existing?.sourcePresetId ?? null,
    localModified: existing?.sourceBrandKitId ? true : false,
  };

  writeBoundProjectBrandKit(projectDir, stored, assets);
  return computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService);
}

export function pullProjectBrandKitFromGlobal(
  projectId: string,
  projectName: string,
  projectDir: string,
  globalService: GlobalBrandKitService,
): { state: ProjectBrandKitResponse; mutatedPaths: string[] } {
  const existing = readBoundProjectBrandKit(projectName, projectDir);
  if (!existing || !existing.sourceBrandKitId) {
    throw new MediaRouteError(
      400,
      "NOT_LINKED_TO_GLOBAL",
      "Project Brand Kit is not linked to a global Brand Kit",
    );
  }
  return mountProjectBrandKit(
    projectId,
    projectName,
    projectDir,
    { brandKitId: existing.sourceBrandKitId },
    globalService,
  );
}

export function pushProjectBrandKitToGlobal(
  projectId: string,
  projectName: string,
  projectDir: string,
  req: PushProjectBrandKitRequest,
  globalService: GlobalBrandKitService,
): { state: ProjectBrandKitResponse; savedGlobalKit: GlobalBrandKitRecord } {
  if (req.brandKit) {
    saveProjectBrandKit(projectId, projectName, projectDir, req.brandKit, globalService);
  }

  const current = readBoundProjectBrandKit(projectName, projectDir);
  if (!current) {
    throw new MediaRouteError(
      400,
      "PROJECT_HAS_NO_BRAND_KIT",
      "Project has no bound Brand Kit to sync",
    );
  }

  const projectAssetsDir = join(projectDir, "assets", "brand-kit");

  if (req.mode === "update_source") {
    const targetKitId = req.targetBrandKitId?.trim() || current.sourceBrandKitId;
    if (!targetKitId) {
      throw new MediaRouteError(
        400,
        "NOT_LINKED_TO_GLOBAL",
        "Project Brand Kit is not linked to a global Brand Kit; use Save as New Brand instead",
      );
    }
    const savedGlobalKit = globalService.updateBrandKit(
      targetKitId,
      {
        name: current.name,
        tagline: current.tagline,
        colors: current.colors,
        typography: current.typography,
        motion: current.motion,
        logoPath: current.logoPath,
        rules: current.rules,
      },
      projectAssetsDir,
    );

    const assets = listProjectBrandAssets(projectId, projectDir);
    const updatedProject: StoredProjectBrandKit = {
      ...current,
      sourceBrandKitId: savedGlobalKit.id,
      sourceVersion: savedGlobalKit.version,
      sourcePresetId: null,
      localModified: false,
      updatedAt: Date.now(),
    };
    writeBoundProjectBrandKit(projectDir, updatedProject, assets);

    return {
      state: computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService),
      savedGlobalKit,
    };
  }

  // save_as_new
  const newName = req.newName?.trim() || current.name || projectName;
  const savedGlobalKit = globalService.createBrandKit(
    {
      source: "custom",
      name: newName,
      tagline: current.tagline,
      colors: current.colors,
      typography: current.typography,
      motion: current.motion,
      logoPath: current.logoPath,
      rules: current.rules,
      copyAssetsFromProjectId: projectId,
    },
    (pid) => (pid === projectId ? { name: projectName, dir: projectDir } : null),
  );

  const assets = listProjectBrandAssets(projectId, projectDir);
  const relinkedProject: StoredProjectBrandKit = {
    ...current,
    name: savedGlobalKit.name,
    sourceBrandKitId: savedGlobalKit.id,
    sourceVersion: savedGlobalKit.version,
    sourcePresetId: null,
    localModified: false,
    updatedAt: Date.now(),
  };
  writeBoundProjectBrandKit(projectDir, relinkedProject, assets);

  return {
    state: computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService),
    savedGlobalKit,
  };
}

export function detachProjectBrandKit(projectDir: string): boolean {
  let removed = false;
  const fPath = frameMdPath(projectDir);
  if (existsSync(fPath)) {
    rmSync(fPath, { force: true });
    removed = true;
  }
  const cachePath = brandKitJsonPath(projectDir);
  if (existsSync(cachePath)) {
    rmSync(cachePath, { force: true });
    removed = true;
  }
  return removed;
}

export function syncCacheFromRestoredFrameMd(projectName: string, projectDir: string): void {
  const restored = readBoundProjectBrandKit(projectName, projectDir);
  if (restored) {
    const cacheDir = join(projectDir, ".cut-cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(brandKitJsonPath(projectDir), JSON.stringify(restored, null, 2) + "\n", "utf8");
  } else {
    rmSync(brandKitJsonPath(projectDir), { force: true });
  }
}

export async function uploadProjectBrandAsset(
  projectId: string,
  projectName: string,
  projectDir: string,
  file: File,
  role: "logo" | "font" | "media",
  globalService?: GlobalBrandKitService,
): Promise<{ asset: BrandKitAsset; brandKit: BrandKitDocument; state: ProjectBrandKitResponse }> {
  const { filename } = validateAssetUpload(file, role);

  const dir = join(projectDir, "assets", "brand-kit");
  mkdirSync(dir, { recursive: true });
  const existing = readBoundProjectBrandKit(projectName, projectDir);
  if (role === "logo") {
    removePreviousPrimaryLogo(dir, existing?.logoPath, filename);
  }
  const dest = join(dir, filename);
  const bytes = Buffer.from(await file.arrayBuffer());
  writeFileSync(dest, bytes);

  const relPath = `assets/brand-kit/${filename}`;

  // If project was unbound when uploading an asset directly, initialize a local Brand Kit cleanly
  const base: StoredProjectBrandKit = existing ?? {
    name: projectName,
    tagline: NEUTRAL_BRAND_KIT_SKELETON.description,
    colors: NEUTRAL_BRAND_KIT_SKELETON.colors.map((c) => ({ ...c })),
    typography: { ...NEUTRAL_BRAND_KIT_SKELETON.typography },
    motion: { ...NEUTRAL_BRAND_KIT_SKELETON.motion },
    logoPath: null,
    rules: [],
    filePath: "frame.md",
    updatedAt: Date.now(),
    sourceBrandKitId: null,
    sourceVersion: null,
    sourcePresetId: null,
    localModified: false,
  };

  const assets = listProjectBrandAssets(projectId, projectDir);
  const updated: StoredProjectBrandKit = {
    ...base,
    logoPath: role === "logo" ? relPath : base.logoPath,
    localModified: base.sourceBrandKitId ? true : false,
    updatedAt: Date.now(),
  };

  // Always update frame.md when uploading logo OR font so @font-face & logo path are immediately reflected
  if (role === "logo" || role === "font" || !existing) {
    writeBoundProjectBrandKit(projectDir, updated, assets);
  }

  const state = computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService);
  const brandKit = state.brandKit!;
  const asset: BrandKitAsset =
    brandKit.assets.find((a) => a.relativePath === relPath) ?? {
      name: filename,
      relativePath: relPath,
      kind: role,
      size: bytes.length,
      url: buildMediaStreamUrl(projectId, relPath),
      ...(role === "font" ? { fontFamily: deriveFontFamilyFromFilename(filename) } : {}),
    };

  return { asset, brandKit, state };
}

export function deleteProjectBrandAsset(
  projectId: string,
  projectName: string,
  projectDir: string,
  filename: string,
  globalService?: GlobalBrandKitService,
): ProjectBrandKitResponse {
  const safeName = validateSafeFilename(filename);
  const dir = join(projectDir, "assets", "brand-kit");
  const target = resolve(dir, safeName);
  if (!target.startsWith(resolve(dir) + sep)) {
    throw new MediaRouteError(403, "ACCESS_DENIED", "Asset path traversal denied");
  }
  if (!existsSync(target)) {
    throw new MediaRouteError(404, "ASSET_NOT_FOUND", `Asset not found: ${safeName}`);
  }
  rmSync(target, { force: true });

  const existing = readBoundProjectBrandKit(projectName, projectDir);
  if (existing) {
    const removedRel = `assets/brand-kit/${safeName}`;
    const assets = listProjectBrandAssets(projectId, projectDir);
    const updated: StoredProjectBrandKit = {
      ...existing,
      logoPath: existing.logoPath === removedRel ? null : existing.logoPath,
      localModified: existing.sourceBrandKitId ? true : false,
      updatedAt: Date.now(),
    };
    writeBoundProjectBrandKit(projectDir, updated, assets);
  }

  return computeProjectBrandKitResponse(projectId, projectName, projectDir, globalService);
}

export function seedBrandKitFromPreset(
  projectId: string,
  projectName: string,
  projectDir: string,
  presetId: string,
): BrandKitDocument | null {
  const preset = BRAND_KIT_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  const assets = listProjectBrandAssets(projectId, projectDir);
  const stored: StoredProjectBrandKit = {
    name: projectName,
    tagline: preset.description,
    colors: preset.colors.map((c) => ({ ...c })),
    typography: { ...preset.typography },
    motion: { ...preset.motion },
    logoPath: null,
    rules: [...preset.rules],
    filePath: "frame.md",
    updatedAt: Date.now(),
    sourceBrandKitId: null,
    sourceVersion: null,
    sourcePresetId: preset.id,
    localModified: false,
  };
  writeBoundProjectBrandKit(projectDir, stored, assets);
  return computeProjectBrandKitResponse(projectId, projectName, projectDir).brandKit;
}
