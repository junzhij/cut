import { parseCss } from "@cut/parsers/postcss";
import { mapStartTagsAndStyles } from "./htmlDocument.js";

function clearBackdropRules(css: string): string {
  let sheet;
  try {
    sheet = parseCss(css);
  } catch (error) {
    if (error instanceof Error && error.name === "CssSyntaxError") return css;
    throw error;
  }
  let changed = false;
  sheet.walkDecls(/^(?:background|--hf-component-background)$/, (decl) => {
    if (decl.parent?.type !== "rule" || decl.parent.selector !== "#root") return;
    if (!/^(?:#(?:0a0a0a|000000|000|0a0805)|rgba?\([^)]*\))$/.test(decl.value)) return;
    decl.value = "transparent";
    changed = true;
  });
  return changed ? sheet.toString() : css;
}

/** Components carry a dark backdrop for their catalog preview; on a timeline it would hide the scene below. */
export function clearComponentBackdrop(html: string): string {
  return mapStartTagsAndStyles(html, { tag: (tag) => tag, style: clearBackdropRules });
}
