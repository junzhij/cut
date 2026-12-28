import {
  BRAND_KIT_PRESETS,
  type BrandColorRole,
  type BrandColorToken,
  type BrandKitAsset,
  type BrandKitDocument,
  type UpdateBrandKitRequest,
} from "@cut/shared";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { buildMediaStreamUrl, MediaRouteError } from "./transcriptService.js";

const MAX_BRAND_ASSET_BYTES = 50 * 1024 * 1024;
const LOGO_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".svg", ".avif", ".gif", ".ico"]);
const FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg"]);
const HEX_RE = /^#[0-9a-fA-F]{3,8}$/;

interface StoredBrandKitJson {
  name: string;
  tagline: string;
  colors: BrandColorToken[];
  typography: BrandKitDocument["typography"];
  motion: BrandKitDocument["motion"];
  logoPath: string | null;
  rules: string[];
  filePath: "frame.md" | "DESIGN.md";
  updatedAt: number;
}

function brandKitJsonPath(projectDir: string): string {
  return join(projectDir, ".cut-cache", "brand-kit.json");
}

function listBrandAssets(projectId: string, projectDir: string): BrandKitAsset[] {
  const dir = join(projectDir, "assets", "brand-kit");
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
    if (FONT_EXTS.has(ext)) kind = "font";
    else if (LOGO_EXTS.has(ext) && /logo|mark|icon|brand/i.test(name)) kind = "logo";
    else if (LOGO_EXTS.has(ext)) kind = "media";
    else if (!AUDIO_EXTS.has(ext)) continue;

    const rel = `assets/brand-kit/${name}`;
    assets.push({
      name,
      relativePath: rel,
      kind,
      size: st.size,
      url: buildMediaStreamUrl(projectId, rel),
    });
  }
  return assets.sort((a, b) => a.name.localeCompare(b.name));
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

export function generateBrandMarkdown(kit: Omit<StoredBrandKitJson, "updatedAt">): string {
  const colorRows = kit.colors
    .map(
      (c, i) =>
        `| ${c.role} | ${c.name} | \`${c.hex}\` | \`${roleToCssVar(c.role, i)}\` |`,
    )
    .join("\n");

  const cssVars = kit.colors
    .map((c, i) => `  ${roleToCssVar(c.role, i)}: ${c.hex};`)
    .join("\n");

  const rulesBlock =
    kit.rules.length > 0
      ? kit.rules.map((r) => `- ${r}`).join("\n")
      : "- Keep compositions crisp, flat, and deterministic.";

  const logoSection = kit.logoPath
    ? `## Logo\n\n- **Primary Logo**: \`${kit.logoPath}\`\n`
    : `## Logo\n\n- No logo uploaded yet (add via Cut Brand Kit panel to \`assets/brand-kit/\`).\n`;

  return `# ${kit.name} — frame.md

> ${kit.tagline || "Brand design system and motion tokens for HyperFrames compositions."}

## Color Tokens

| Role | Name | Hex | CSS Variable |
| --- | --- | --- | --- |
${colorRows}

\`\`\`css
:root {
${cssVars}
  --font-display: "${kit.typography.displayFont}", system-ui, -apple-system, sans-serif;
  --font-body: "${kit.typography.bodyFont}", system-ui, -apple-system, sans-serif;
  --font-mono: "${kit.typography.monoFont}", monospace;
}
\`\`\`

## Typography

| Token | Value |
| --- | --- |
| Display Font | \`${kit.typography.displayFont}\` |
| Body Font | \`${kit.typography.bodyFont}\` |
| Mono Font | \`${kit.typography.monoFont}\` |
| Headline Weight | \`${kit.typography.headlineWeight}\` |
| Letter Spacing | \`${kit.typography.letterSpacing}\` |

${logoSection}
## Motion & Pacing

- **Pacing**: \`${kit.motion.pacing}\`
- **Default Ease**: \`${kit.motion.defaultEase}\`
- **Notes**: ${kit.motion.notes || "Deterministic GSAP timelines registered on window.__timelines."}

## Brand Rules

${rulesBlock}
`;
}

function parseMarkdownFallback(projectName: string, md: string, filePath: "frame.md" | "DESIGN.md"): StoredBrandKitJson {
  const defaultPreset = BRAND_KIT_PRESETS[0]!;
  const colors: BrandColorToken[] = defaultPreset.colors.map((c) => ({ ...c }));

  const assignHex = (role: BrandColorRole, regex: RegExp) => {
    const m = regex.exec(md);
    if (m?.[1] && HEX_RE.test(m[1])) {
      const target = colors.find((c) => c.role === role);
      if (target) target.hex = m[1].toLowerCase();
    }
  };

  assignHex("background", /\*\*Ground\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
  assignHex("surface", /\*\*Surface\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
  assignHex("text", /\*\*Ink\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
  assignHex("neutral", /\*\*Muted(?:\s+Ink)?\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);
  assignHex("accent", /\*\*Accent\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i);

  const headingMatch = /^#\s+([^\n—–-]+)/m.exec(md);
  const title = headingMatch?.[1]?.trim() || projectName;

  const logoMatch = /assets\/brand-kit\/[^\s`)]+/i.exec(md);

  return {
    name: title,
    tagline: "Visual identity & deterministic motion specification.",
    colors,
    typography: { ...defaultPreset.typography },
    motion: { ...defaultPreset.motion },
    logoPath: logoMatch ? logoMatch[0] : null,
    rules: [...defaultPreset.rules],
    filePath,
    updatedAt: Date.now(),
  };
}

export function getBrandKit(
  projectId: string,
  projectName: string,
  projectDir: string,
): BrandKitDocument {
  const assets = listBrandAssets(projectId, projectDir);
  const jsonPath = brandKitJsonPath(projectDir);
  const framePath = join(projectDir, "frame.md");
  const designPath = join(projectDir, "DESIGN.md");

  let stored: StoredBrandKitJson | null = null;
  if (existsSync(jsonPath)) {
    try {
      stored = JSON.parse(readFileSync(jsonPath, "utf8")) as StoredBrandKitJson;
    } catch {
      stored = null;
    }
  }

  if (!stored) {
    if (existsSync(framePath)) {
      stored = parseMarkdownFallback(projectName, readFileSync(framePath, "utf8"), "frame.md");
    } else if (existsSync(designPath)) {
      stored = parseMarkdownFallback(projectName, readFileSync(designPath, "utf8"), "DESIGN.md");
    } else {
      const preset = BRAND_KIT_PRESETS[0]!;
      stored = {
        name: projectName,
        tagline: "Visual identity & deterministic motion specification.",
        colors: preset.colors.map((c) => ({ ...c })),
        typography: { ...preset.typography },
        motion: { ...preset.motion },
        logoPath: assets.find((a) => a.kind === "logo")?.relativePath ?? null,
        rules: [...preset.rules],
        filePath: "frame.md",
        updatedAt: Date.now(),
      };
    }
  }

  const rawMarkdown = generateBrandMarkdown(stored);
  return {
    ...stored,
    rawMarkdown,
    assets,
  };
}

export function saveBrandKit(
  projectId: string,
  projectName: string,
  projectDir: string,
  input: UpdateBrandKitRequest,
): BrandKitDocument {
  const colors: BrandColorToken[] = (input.colors ?? [])
    .filter((c) => c && typeof c.hex === "string" && HEX_RE.test(c.hex.trim()))
    .map((c, idx) => ({
      id: c.id?.trim() || `c-${idx}`,
      name: c.name?.trim() || c.role,
      role: c.role,
      hex: c.hex.trim().toLowerCase(),
    }));

  if (colors.length === 0) {
    throw new MediaRouteError(400, "INVALID_COLORS", "At least one valid hex color is required");
  }

  const filePath: "frame.md" | "DESIGN.md" =
    input.filePath === "DESIGN.md" ? "DESIGN.md" : "frame.md";

  const stored: StoredBrandKitJson = {
    name: input.name?.trim() || projectName,
    tagline: input.tagline?.trim() ?? "",
    colors,
    typography: {
      displayFont: input.typography?.displayFont?.trim() || "Inter",
      bodyFont: input.typography?.bodyFont?.trim() || "Inter",
      monoFont: input.typography?.monoFont?.trim() || "IBM Plex Mono",
      headlineWeight: input.typography?.headlineWeight?.trim() || "700",
      letterSpacing: input.typography?.letterSpacing?.trim() || "-0.03em",
    },
    motion: {
      pacing: input.motion?.pacing || "snappy",
      defaultEase: input.motion?.defaultEase?.trim() || "power3.out",
      notes: input.motion?.notes?.trim() ?? "",
    },
    logoPath: input.logoPath ? input.logoPath.trim() : null,
    rules: Array.isArray(input.rules)
      ? input.rules.map((r) => r.trim()).filter(Boolean)
      : [],
    filePath,
    updatedAt: Date.now(),
  };

  const cacheDir = join(projectDir, ".cut-cache");
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(brandKitJsonPath(projectDir), JSON.stringify(stored, null, 2) + "\n", "utf8");

  const markdown = generateBrandMarkdown(stored);
  writeFileSync(join(projectDir, "frame.md"), markdown, "utf8");
  writeFileSync(join(projectDir, "DESIGN.md"), markdown, "utf8");

  return getBrandKit(projectId, projectName, projectDir);
}

export async function uploadBrandAsset(
  projectId: string,
  projectName: string,
  projectDir: string,
  file: File,
  role: "logo" | "font" | "media",
): Promise<{ asset: BrandKitAsset; brandKit: BrandKitDocument }> {
  if (file.size > MAX_BRAND_ASSET_BYTES) {
    throw new MediaRouteError(413, "FILE_TOO_LARGE", "Brand asset exceeds 50 MiB limit");
  }
  const rawName = file.name || "asset";
  if (rawName.includes("..") || rawName.includes("/") || rawName.includes("\\") || rawName.includes("\0")) {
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

  const baseSlug = rawName
    .slice(0, rawName.length - ext.length)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "asset";
  const filename = role === "logo" && !baseSlug.includes("logo") ? `logo-${baseSlug}${ext}` : `${baseSlug}${ext}`;

  const dir = join(projectDir, "assets", "brand-kit");
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, filename);
  const bytes = Buffer.from(await file.arrayBuffer());
  writeFileSync(dest, bytes);

  const relPath = `assets/brand-kit/${filename}`;
  const current = getBrandKit(projectId, projectName, projectDir);
  if (role === "logo") {
    saveBrandKit(projectId, projectName, projectDir, {
      name: current.name,
      tagline: current.tagline,
      colors: current.colors,
      typography: current.typography,
      motion: current.motion,
      logoPath: relPath,
      rules: current.rules,
      filePath: current.filePath,
    });
  }

  const updated = getBrandKit(projectId, projectName, projectDir);
  const asset: BrandKitAsset =
    updated.assets.find((a) => a.relativePath === relPath) ?? {
      name: filename,
      relativePath: relPath,
      kind: role,
      size: bytes.length,
      url: buildMediaStreamUrl(projectId, relPath),
    };

  return { asset, brandKit: updated };
}

export function seedBrandKitFromPreset(
  projectId: string,
  projectName: string,
  projectDir: string,
  presetId: string,
): BrandKitDocument | null {
  const preset = BRAND_KIT_PRESETS.find((p) => p.id === presetId);
  if (!preset) return null;
  return saveBrandKit(projectId, projectName, projectDir, {
    name: projectName,
    tagline: preset.description,
    colors: preset.colors.map((c) => ({ ...c })),
    typography: { ...preset.typography },
    motion: { ...preset.motion },
    logoPath: null,
    rules: [...preset.rules],
    filePath: "frame.md",
  });
}
