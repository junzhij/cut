import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";

export const LOCAL_CJK_FONT_STYLESHEET_URL = "/api/vendor/fonts/noto-sans-sc/combined.css";
export const LOCAL_CJK_FONT_LINK_ATTR = 'data-cut-local-cjk-fonts="1"';

const COMBINED_WEIGHTS = [
  { file: "400", range: "100 500" },
  { file: "700", range: "600 900" },
] as const;
const CJK_ALIAS_FAMILIES = [
  "PingFang SC",
  "Hiragino Sans GB",
  "Microsoft YaHei",
  "Source Han Sans SC",
  "思源黑体",
  "微软雅黑",
] as const;

interface LocalNotoSlice {
  weightRange: string;
  file: string;
  unicodeRange: string;
  ranges: Array<[number, number]>;
}

let cachedNotoScDir: string | null | undefined;
let cachedCombinedCss: string | null = null;
let cachedSlices: LocalNotoSlice[] | null = null;
let cachedFontConfigPath: string | null = null;

function parseUnicodeRangeHeader(header: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const rawPart of header.split(",")) {
    const part = rawPart.trim().replace(/^U\+/i, "");
    if (!part) continue;
    if (part.includes("-")) {
      const [loHex, hiHex] = part.split("-");
      const lo = Number.parseInt(loHex ?? "", 16);
      const hi = Number.parseInt(hiHex ?? "", 16);
      if (Number.isFinite(lo) && Number.isFinite(hi)) ranges.push([lo, hi]);
    } else if (part.includes("?")) {
      const lo = Number.parseInt(part.replace(/\?/g, "0"), 16);
      const hi = Number.parseInt(part.replace(/\?/g, "F"), 16);
      if (Number.isFinite(lo) && Number.isFinite(hi)) ranges.push([lo, hi]);
    } else {
      const cp = Number.parseInt(part, 16);
      if (Number.isFinite(cp)) ranges.push([cp, cp]);
    }
  }
  return ranges;
}

function getLocalNotoScSlices(): LocalNotoSlice[] {
  if (cachedSlices !== null) return cachedSlices;
  const dir = resolveNotoSansScDir();
  if (!dir) {
    cachedSlices = [];
    return cachedSlices;
  }
  const out: LocalNotoSlice[] = [];
  for (const { file, range } of COMBINED_WEIGHTS) {
    const cssPath = join(dir, `${file}.css`);
    if (!existsSync(cssPath)) continue;
    let raw = "";
    try {
      raw = readFileSync(cssPath, "utf8");
    } catch {
      continue;
    }
    const blockRe = /@font-face\s*\{([\s\S]*?)\}/gi;
    let m: RegExpExecArray | null;
    while ((m = blockRe.exec(raw)) !== null) {
      const body = m[1] ?? "";
      const fileMatch = /url\(\s*['"]?\.\/files\/([^'")\s]+\.woff2)['"]?\s*\)/i.exec(body);
      const rangeMatch = /unicode-range\s*:\s*([^;]+)/i.exec(body);
      if (!fileMatch?.[1] || !rangeMatch?.[1]) continue;
      const unicodeRange = rangeMatch[1].trim();
      out.push({
        weightRange: range,
        file: fileMatch[1],
        unicodeRange,
        ranges: parseUnicodeRangeHeader(unicodeRange),
      });
    }
  }
  cachedSlices = out;
  return out;
}

export function resolveNotoSansScDir(): string | null {
  if (cachedNotoScDir !== undefined) return cachedNotoScDir;
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve("@fontsource/noto-sans-sc/package.json");
    const dir = dirname(pkgPath);
    if (existsSync(join(dir, "400.css"))) {
      cachedNotoScDir = dir;
      return dir;
    }
  } catch {
    // fallback via @cut/core
  }
  try {
    const corePkg = createRequire(import.meta.url).resolve("@cut/core/package.json");
    const pkgPath = createRequire(corePkg).resolve("@fontsource/noto-sans-sc/package.json");
    const dir = dirname(pkgPath);
    if (existsSync(join(dir, "400.css"))) {
      cachedNotoScDir = dir;
      return dir;
    }
  } catch {
    // not installed
  }
  cachedNotoScDir = null;
  return null;
}

function rewriteFontsourceCssToLocal(
  rawCss: string,
  opts?: { familyOverride?: string; weightRange?: string },
): string {
  // Rewrite `./files/...woff2` to `/api/vendor/fonts/noto-sans-sc/files/...woff2`, drop legacy `.woff`,
  // and minify comments/whitespace so preview pages parse local CJK @font-face declarations quickly.
  let out = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(
      /src:\s*url\(\.\/(files\/[^)]+\.woff2)\)\s*format\(['"]woff2['"]\)(?:,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\(['"]woff['"]\))?;/gi,
      "src:url(/api/vendor/fonts/noto-sans-sc/$1) format('woff2');",
    );
  if (opts?.weightRange) {
    out = out.replace(/font-weight:\s*\d+\s*;/g, `font-weight:${opts.weightRange};`);
  }
  if (opts?.familyOverride) {
    out = out.replace(/font-family:\s*'Noto Sans SC';/g, `font-family:'${opts.familyOverride}';`);
  }
  return out.replace(/\s*\n\s*/g, "").trim();
}

/**
 * Builds the complete offline 101-chunk Noto Sans SC stylesheet (covering weights 100–900 via
 * 400/700 slices) plus CJK alias family mappings so compositions specifying PingFang SC,
 * Microsoft YaHei, Hiragino Sans GB, or Noto Sans SC all render with 0 tofu offline.
 */
export function getNotoSansScCombinedCss(): string | null {
  if (cachedCombinedCss !== null) return cachedCombinedCss;
  const dir = resolveNotoSansScDir();
  if (!dir) return null;

  const chunks: string[] = [];
  const weightCssByWeight = new Map<string, string>();
  for (const { file, range } of COMBINED_WEIGHTS) {
    const cssPath = join(dir, `${file}.css`);
    if (!existsSync(cssPath)) continue;
    try {
      const raw = readFileSync(cssPath, "utf8");
      weightCssByWeight.set(file, raw);
      chunks.push(rewriteFontsourceCssToLocal(raw, { weightRange: range }));
    } catch {
      // skip unreadable weight
    }
  }

  // Emit single-range 100..900 aliases for common CJK platform font names
  const raw400 = weightCssByWeight.get("400");
  if (raw400) {
    for (const alias of CJK_ALIAS_FAMILIES) {
      chunks.push(
        rewriteFontsourceCssToLocal(raw400, { familyOverride: alias, weightRange: "100 900" }),
      );
    }
  }

  // Default fallback stack rule (lowest specificity) so even unstyled body/sans-serif CJK text resolves cleanly.
  chunks.push(
    `:where(html, body) { font-family: Inter, "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif; }`,
  );

  cachedCombinedCss = chunks.join("\n");
  return cachedCombinedCss;
}

export function readNotoSansScFontFile(filename: string): Buffer | null {
  if (!filename || filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    return null;
  }
  if (!/^[a-zA-Z0-9._-]+\.(?:woff2|woff)$/.test(filename)) {
    return null;
  }
  const dir = resolveNotoSansScDir();
  if (!dir) return null;
  const target = join(dir, "files", filename);
  if (!existsSync(target)) return null;
  try {
    return readFileSync(target);
  } catch {
    return null;
  }
}

/**
 * Generates a deterministic local Fontconfig XML file under ~/.cut/fontconfig/fonts.conf
 * and configures process.env.FONTCONFIG_FILE when unset so headless Chromium and @cut/producer
 * always boot with a valid fontconfig environment and discover local user fonts.
 */
export function ensureLocalFontConfigFile(): string | null {
  if (process.env.FONTCONFIG_FILE && existsSync(process.env.FONTCONFIG_FILE)) {
    return process.env.FONTCONFIG_FILE;
  }
  if (cachedFontConfigPath && existsSync(cachedFontConfigPath)) {
    process.env.FONTCONFIG_FILE = cachedFontConfigPath;
    return cachedFontConfigPath;
  }

  try {
    const fcDir = join(defaultCutHomeDir(), "fontconfig");
    mkdirSync(fcDir, { recursive: true, mode: 0o700 });
    const confPath = join(fcDir, "fonts.conf");
    const cacheDir = join(fcDir, "cache");
    mkdirSync(cacheDir, { recursive: true, mode: 0o700 });

    const dirs = [
      "/usr/share/fonts",
      "/usr/local/share/fonts",
      join(process.env.HOME ?? "", ".local/share/fonts"),
      join(process.env.HOME ?? "", ".fonts"),
      join(defaultCutHomeDir(), "fonts"),
    ].filter((d) => d && existsSync(d));

    const dirEntries = dirs.map((d) => `  <dir>${d}</dir>`).join("\n");
    const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
${dirEntries}
  <cachedir>${cacheDir}</cachedir>
  <alias>
    <family>sans-serif</family>
    <prefer>
      <family>Noto Sans SC</family>
      <family>Noto Sans CJK SC</family>
      <family>Liberation Sans</family>
      <family>DejaVu Sans</family>
    </prefer>
  </alias>
</fontconfig>
`;
    writeFileSync(confPath, xml, "utf8");
    cachedFontConfigPath = confPath;
    process.env.FONTCONFIG_FILE = confPath;
    return confPath;
  } catch {
    return null;
  }
}

const LOCAL_COVERED_GFONT_FAMILIES = new Set(["inter", "noto sans sc"]);

function stripLocallyServedGoogleFontsLinks(html: string): string {
  const withoutCoveredStylesheets = html.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*(?:"stylesheet"|'stylesheet'|stylesheet)/i.test(tag)) return tag;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
    if (!/^https?:\/\/fonts\.googleapis\.com\/css2?\?/i.test(href)) {
      return tag;
    }
    try {
      const url = new URL(href.replace(/&amp;/gi, "&"));
      const families = url.searchParams
        .getAll("family")
        .map((f) => f.split(":")[0]?.replace(/\+/g, " ").trim().toLowerCase() ?? "")
        .filter(Boolean);
      if (families.length > 0 && families.every((f) => LOCAL_COVERED_GFONT_FAMILIES.has(f))) {
        return "";
      }
    } catch {
      // keep malformed URL untouched
    }
    return tag;
  });

  // If no external Google Fonts stylesheet remains, also drop unused Google Fonts preconnect hints
  // so offline/firewalled Chromium instances never open dangling background sockets.
  if (!/https?:\/\/fonts\.googleapis\.com\/css2?\?/i.test(withoutCoveredStylesheets)) {
    return withoutCoveredStylesheets.replace(/<link\b[^>]*>/gi, (tag) => {
      if (!/\brel\s*=\s*(?:"preconnect"|'preconnect'|preconnect)/i.test(tag)) return tag;
      const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
      const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
      if (/^https?:\/\/fonts\.(?:googleapis|gstatic)\.com(?:\/|$)/i.test(href)) {
        return "";
      }
      return tag;
    });
  }

  return withoutCoveredStylesheets;
}

function buildInlineCjkStyleForHtml(html: string): string {
  const seen = new Set<number>();
  const codepoints: number[] = [];
  for (const ch of html) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp > 0x024f && !seen.has(cp)) {
      seen.add(cp);
      codepoints.push(cp);
    }
  }

  const rules: string[] = [];
  if (codepoints.length > 0) {
    const slices = getLocalNotoScSlices();
    const matched = slices.filter((slice) => {
      for (const cp of codepoints) {
        for (const [lo, hi] of slice.ranges) {
          if (cp >= lo && cp <= hi) return true;
        }
      }
      return false;
    });

    for (const s of matched) {
      rules.push(
        `@font-face{font-family:'Noto Sans SC';font-style:normal;font-display:swap;font-weight:${s.weightRange};src:url(/api/vendor/fonts/noto-sans-sc/files/${s.file}) format('woff2');unicode-range:${s.unicodeRange};}`,
      );
      if (s.weightRange === "100 500") {
        // Emit CJK alias families for the matched slices (reusing the same cached .woff2 URLs)
        // so external stylesheets referencing PingFang SC / Microsoft YaHei also render with 0 tofu.
        for (const alias of CJK_ALIAS_FAMILIES) {
          rules.push(
            `@font-face{font-family:'${alias}';font-style:normal;font-display:swap;font-weight:100 900;src:url(/api/vendor/fonts/noto-sans-sc/files/${s.file}) format('woff2');unicode-range:${s.unicodeRange};}`,
          );
        }
      }
    }
  }

  rules.push(
    `:where(html,body){font-family:Inter,"Noto Sans SC","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,-apple-system,sans-serif;}`,
  );
  return `<style ${LOCAL_CJK_FONT_LINK_ATTR}>${rules.join("")}</style>`;
}

/**
 * Injects ONLY the matching offline `@fontsource/noto-sans-sc` unicode-range slices into preview HTML.
 * Because HyperFrames runtime `afterFonts.ts` eagerly calls `face.load()` on every declared `@font-face`,
 * subset-matching per HTML avoids downloading 200+ unused `.woff2` slices on every preview boot while
 * guaranteeing 0 CJK tofu offline.
 */
export function injectLocalCjkFontsIntoHtml(html: string): string {
  if (!resolveNotoSansScDir()) return html;
  const cleaned = stripLocallyServedGoogleFontsLinks(html);
  if (cleaned.includes(LOCAL_CJK_FONT_LINK_ATTR)) return cleaned;

  const styleTag = buildInlineCjkStyleForHtml(cleaned);
  const headCloseIdx = cleaned.search(/<\/head>/i);
  if (headCloseIdx !== -1) {
    return `${cleaned.slice(0, headCloseIdx)}${styleTag}\n${cleaned.slice(headCloseIdx)}`;
  }
  const headOpenMatch = /<head\b[^>]*>/i.exec(cleaned);
  if (headOpenMatch) {
    const pos = headOpenMatch.index + headOpenMatch[0].length;
    return `${cleaned.slice(0, pos)}\n${styleTag}${cleaned.slice(pos)}`;
  }
  return `${styleTag}\n${cleaned}`;
}
