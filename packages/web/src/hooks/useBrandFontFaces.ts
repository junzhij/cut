import { useEffect } from "react";
import type { BrandKitAsset } from "@cut/shared";
import { deriveFontFamilyFromFilename, sanitizeFontFamilyName } from "../components/panels/panelUtils";

function fontFormatFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".woff2")) return "woff2";
  if (lower.endsWith(".woff")) return "woff";
  if (lower.endsWith(".otf")) return "opentype";
  return "truetype";
}

function escapeCssUrl(url: string): string {
  return url.replace(/["'\\\r\n()]/g, (ch) => `\\${ch}`);
}

/**
 * Dynamically injects `@font-face` rules for uploaded Brand Kit font assets (`.woff2`/`.woff`/`.ttf`/`.otf`)
 * so both live Brand Specimen previews and custom font cards render in the real uploaded typeface.
 */
export function useBrandFontFaces(scopeKey: string, assets: readonly BrandKitAsset[] | undefined): void {
  const fontAssets = (assets ?? []).filter((a) => a.kind === "font");
  const signature = fontAssets.map((f) => `${f.fontFamily ?? f.name}|${f.url}|${f.size}`).join(";");

  useEffect(() => {
    if (typeof document === "undefined") return;
    const attrName = "data-cut-brand-fonts";
    const existing = document.head.querySelector<HTMLStyleElement>(
      `style[${attrName}="${CSS.escape(scopeKey)}"]`,
    );

    if (fontAssets.length === 0) {
      existing?.remove();
      return;
    }

    const css = fontAssets
      .map((f) => {
        const family = sanitizeFontFamilyName(
          f.fontFamily || deriveFontFamilyFromFilename(f.name),
        );
        if (!family) return "";
        const format = fontFormatFromName(f.name);
        return `@font-face {\n  font-family: "${family}";\n  src: url("${escapeCssUrl(f.url)}") format("${format}");\n  font-display: swap;\n}`;
      })
      .filter(Boolean)
      .join("\n");

    const styleEl = existing ?? document.createElement("style");
    styleEl.setAttribute(attrName, scopeKey);
    styleEl.textContent = css;
    if (!existing) {
      document.head.appendChild(styleEl);
    }

    return () => {
      styleEl.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, signature]);
}
