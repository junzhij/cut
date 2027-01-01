import type { RegistryItem } from "@cut/core/registry";
import { parseCompositionVariables } from "@cut/parsers/composition";
import { parseHTML } from "@cut/parsers/linkedom";
import { TemplateMarketError } from "./errors.js";

export type MotionValue = string | number | boolean;

export interface MotionParam {
  key: string;
  label: string;
  type: "text" | "number" | "color" | "boolean" | "select" | "font" | "image";
  default: unknown;
  description?: string;
  options?: { label: string; value: string }[];
  min?: number;
  max?: number;
  step?: number;
  /** False when the value has to be changed by editing the composition file. */
  settable: boolean;
}

interface BoundParam extends MotionParam {
  /** A declared variable is set on the host element; a literal is replaced in the page. */
  literalAt: number | null;
}

const VARIABLE_TYPES = { string: "text", enum: "select" } as const;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where a default stands in the page, if exactly once: Cut's own parameter panel uses the same rule. */
function findLiteral(html: string, literal: string): number | null {
  if (!literal.trim()) return null;
  const found = [...html.matchAll(new RegExp(`(?<![-\\w#])${escapeRegExp(literal)}(?![-\\w])`, "g"))];
  return found.length === 1 ? found[0]!.index : null;
}

function bindParams(item: RegistryItem, html: string): BoundParam[] {
  const { document } = parseHTML(html);
  const declarer = document.querySelector("[data-composition-variables]");
  const declared: BoundParam[] = (declarer ? parseCompositionVariables(declarer) : []).map((v) => {
    const extra = v as unknown as Record<string, unknown>;
    return {
      key: v.id,
      label: v.label,
      type: VARIABLE_TYPES[v.type as keyof typeof VARIABLE_TYPES] ?? (v.type as MotionParam["type"]),
      default: v.default,
      ...(typeof extra.description === "string" ? { description: extra.description } : {}),
      ...(Array.isArray(extra.options)
        ? { options: extra.options as MotionParam["options"] }
        : {}),
      ...(typeof extra.min === "number" ? { min: extra.min } : {}),
      ...(typeof extra.max === "number" ? { max: extra.max } : {}),
      ...(typeof extra.step === "number" ? { step: extra.step } : {}),
      settable: true,
      literalAt: null,
    };
  });
  const seen = new Set(declared.map((param) => param.key));
  const listed = (item.type === "hyperframes:block" ? (item.params ?? []) : [])
    .filter((param) => !seen.has(param.key))
    .map((param): BoundParam => {
      const literalAt = findLiteral(html, String(param.default ?? ""));
      return { ...param, settable: literalAt !== null, literalAt };
    });
  return [...declared, ...listed];
}

export function readMotionParams(item: RegistryItem, html: string): MotionParam[] {
  return bindParams(item, html).map(({ literalAt: _literalAt, ...param }) => param);
}

function invalid(message: string): TemplateMarketError {
  return new TemplateMarketError("invalid_request", message);
}

function checkValue(param: MotionParam, value: MotionValue): void {
  const fail = (expected: string) => invalid(`values.${param.key} must be ${expected}`);
  switch (param.type) {
    case "number": {
      const number = typeof value === "boolean" || value === "" ? NaN : Number(value);
      if (!Number.isFinite(number)) throw fail("a number");
      if (param.min !== undefined && number < param.min) throw fail(`at least ${param.min}`);
      if (param.max !== undefined && number > param.max) throw fail(`at most ${param.max}`);
      return;
    }
    case "boolean":
      if (typeof value !== "boolean") throw fail("true or false");
      return;
    case "select": {
      const options = (param.options ?? []).map((option) => option.value);
      if (options.length > 0 && !options.includes(String(value))) {
        throw fail(`one of ${options.join(", ")}`);
      }
      return;
    }
    case "color":
      if (typeof value !== "string" || !/^[#\w\s(),.%/-]+$/.test(value)) throw fail("a CSS color");
      return;
    default:
      if (typeof value !== "string") throw fail("text");
  }
}

const scriptEscape = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => HTML_ENTITIES[char]!);

/** Writes a value so that it stays a value in the place it goes to. */
function encodeFor(html: string, at: number, key: string, value: string): string {
  const before = html.slice(0, at);
  const inside = (tag: string) =>
    before.search(new RegExp(`<${tag}\\b(?![\\s\\S]*</${tag}\\s*>)`, "i")) !== -1;
  if (inside("script")) return JSON.stringify(value).slice(1, -1).replace(/['`<$]/g, scriptEscape);
  if (inside("style")) {
    if (/[{}<>;"'\\]/.test(value)) {
      throw invalid(`values.${key} goes into a stylesheet and may not contain {}<>;"'\\`);
    }
    return value;
  }
  return escapeHtml(value);
}

/**
 * Applies values to a motion: literals are replaced in the page, declared variables are returned
 * for the host element. Nothing is applied when any key or value is wrong.
 */
export function applyMotionValues(
  item: RegistryItem,
  html: string,
  values: Record<string, MotionValue>,
): { html: string; variables: Record<string, MotionValue> } {
  const params = new Map(bindParams(item, html).map((param) => [param.key, param]));
  const variables: Record<string, MotionValue> = {};
  const edits: { at: number; length: number; text: string }[] = [];
  for (const [key, value] of Object.entries(values)) {
    const param = params.get(key);
    if (!param) {
      throw invalid(`Unknown parameter "${key}". Available: ${[...params.keys()].join(", ") || "none"}`);
    }
    if (!param.settable) {
      throw invalid(
        `"${key}" can't be set here. Insert the motion without it, then edit the composition file`,
      );
    }
    checkValue(param, value);
    if (param.literalAt === null) {
      variables[key] = param.type === "number" ? Number(value) : value;
    } else {
      edits.push({
        at: param.literalAt,
        length: String(param.default).length,
        text: encodeFor(html, param.literalAt, key, String(value)),
      });
    }
  }
  // From the end, so that earlier positions stay right
  const changed = edits
    .sort((a, b) => b.at - a.at)
    .reduce((page, edit) => page.slice(0, edit.at) + edit.text + page.slice(edit.at + edit.length), html);
  return { html: changed, variables };
}
