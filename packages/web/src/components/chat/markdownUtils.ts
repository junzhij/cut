export type MarkdownInlineToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold_italic"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "strike"; value: string }
  | { type: "image"; alt: string; src: string; rawSrc: string }
  | { type: "link"; label: string; href: string; rawHref: string };

export type TableAlign = "left" | "center" | "right";

export type MarkdownBlock =
  | { type: "code"; lang: string; code: string; streaming?: boolean }
  | { type: "heading"; level: 1 | 2 | 3 | 4; text: string }
  | { type: "hr" }
  | { type: "blockquote"; lines: string[] }
  | { type: "ul"; items: Array<{ text: string; checked: boolean | null; indent: number }> }
  | { type: "ol"; items: Array<{ text: string; indent: number }> }
  | { type: "table"; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: "paragraph"; lines: string[] };

const SAFE_URL_PROTOCOLS = ["http://", "https://", "mailto:"];

export function sanitizeMarkdownHref(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (!trimmed) return "#";
  // Reject protocol-relative URLs (e.g. //evil.com) while allowing site-relative /path and #hash
  if (trimmed.startsWith("//")) return "#";
  const lower = trimmed.toLowerCase();
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    SAFE_URL_PROTOCOLS.some((p) => lower.startsWith(p))
  ) {
    return trimmed;
  }
  return "#";
}

export function isExternalHref(href: string): boolean {
  const lower = href.trim().toLowerCase();
  return lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("mailto:");
}

export function tokenizeInlineMarkdown(text: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  // Matches:
  // - `inline code`
  // - ***bold italic*** (non-space bounded)
  // - **bold** (non-space bounded, allows nested inline code)
  // - ~~strike~~ (non-space bounded)
  // - *italic* (non-space bounded so `a * b * c` stays plain text)
  // - ![alt](<dest> | dest) image syntax BEFORE link syntax so `!` is never left behind
  // - [label](<dest> | dest) supporting CommonMark <...> destinations with spaces/parens
  // Inside each repeated group a character may match in one way only. Two ways double the work per
  // character when the closing mark is missing, as it is while a reply streams in, and freeze the page.
  const destPattern = String.raw`(?:<[^<>\n]+>|(?:[^()\s]|\([^()\s]*\))+)`;
  const regex = new RegExp(
    "(`[^`\\n]+`|" +
      "\\*\\*\\*(?!\\s)(?:[^*\\n]|(?<!\\s)\\*(?!\\*\\*))+(?<!\\s)\\*\\*\\*|" +
      "\\*\\*(?!\\s)(?:[^*`\\n]|`[^`\\n]*`|`(?![^`\\n]*`)|\\*(?!\\*))+(?<!\\s)\\*\\*|" +
      "~~(?!\\s)[^~\\n]+(?<!\\s)~~|" +
      "\\*(?!\\s)(?:[^*\\n])+(?<!\\s)\\*|" +
      `!\\[[^\\]]*\\]\\(${destPattern}(?:\\s+"[^"]*")?\\)|` +
      `\\[[^\\]]+\\]\\(${destPattern}(?:\\s+"[^"]*")?\\))`,
    "g",
  );
  const imgRegex = new RegExp(`^!\\[([^\\]]*)\\]\\((${destPattern})(?:\\s+"[^"]*")?\\)$`);
  const linkRegex = new RegExp(`^\\[([^\\]]+)\\]\\((${destPattern})(?:\\s+"[^"]*")?\\)$`);
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ type: "text", value: text.slice(lastIdx, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", value: raw.slice(1, -1) });
    } else if (raw.startsWith("***") && raw.endsWith("***") && raw.length > 6) {
      tokens.push({ type: "bold_italic", value: raw.slice(3, -3) });
    } else if (raw.startsWith("**") && raw.endsWith("**") && raw.length > 4) {
      tokens.push({ type: "bold", value: raw.slice(2, -2) });
    } else if (raw.startsWith("~~") && raw.endsWith("~~") && raw.length > 4) {
      tokens.push({ type: "strike", value: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*") && raw.length > 2) {
      tokens.push({ type: "italic", value: raw.slice(1, -1) });
    } else if (raw.startsWith("![")) {
      const imgMatch = imgRegex.exec(raw);
      if (imgMatch) {
        const rawSrc = imgMatch[2]!;
        const unwrapped =
          rawSrc.startsWith("<") && rawSrc.endsWith(">") ? rawSrc.slice(1, -1) : rawSrc;
        tokens.push({
          type: "image",
          alt: imgMatch[1] ?? "",
          src: sanitizeMarkdownHref(unwrapped),
          rawSrc,
        });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    } else if (raw.startsWith("[")) {
      const linkMatch = linkRegex.exec(raw);
      if (linkMatch) {
        const rawHref = linkMatch[2]!;
        const unwrapped =
          rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1) : rawHref;
        tokens.push({
          type: "link",
          label: linkMatch[1]!,
          href: sanitizeMarkdownHref(unwrapped),
          rawHref,
        });
      } else {
        tokens.push({ type: "text", value: raw });
      }
    }
    lastIdx = regex.lastIndex;
  }

  if (lastIdx < text.length) {
    tokens.push({ type: "text", value: text.slice(lastIdx) });
  }
  return tokens;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  // Split on unescaped pipe outside inline code backticks
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "`") {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (!inCode && ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (!inCode && ch === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  if (!line.includes("|")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) alignments.push("center");
    else if (cell.endsWith(":")) alignments.push("right");
    else alignments.push("left");
  }
  return alignments;
}

function isHorizontalRule(line: string): boolean {
  return /^\s*(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})\s*$/.test(line);
}

function isBlockquoteLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed === ">" || trimmed.startsWith("> ");
}

function stripBlockquotePrefix(line: string): string {
  const trimmed = line.trimStart();
  if (trimmed === ">") return "";
  return trimmed.startsWith("> ") ? trimmed.slice(2) : trimmed;
}

function computeIndentLevel(line: string): number {
  const match = /^(\s*)/.exec(line);
  const spaces = (match?.[1] ?? "").replace(/\t/g, "  ").length;
  return Math.min(3, Math.floor(spaces / 2));
}

function isBlockStart(lines: string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  if (!line.trim()) return true;
  if (line.trimStart().startsWith("```")) return true;
  if (/^(#{1,6})\s+/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (isBlockquoteLine(line)) return true;
  if (/^\s*[-*]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  if (
    line.includes("|") &&
    idx + 1 < lines.length &&
    parseTableSeparator(lines[idx + 1]!) !== null
  ) {
    return true;
  }
  return false;
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block
    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      let closed = false;
      while (i < lines.length) {
        if (lines[i]!.trimStart().startsWith("```")) {
          closed = true;
          i += 1;
          break;
        }
        codeLines.push(lines[i]!);
        i += 1;
      }
      blocks.push({
        type: "code",
        lang,
        code: codeLines.join("\n"),
        streaming: !closed,
      });
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Headings (H1–H6, clamping H5/H6 to level 4 display hierarchy)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = Math.min(4, headingMatch[1]!.length) as 1 | 2 | 3 | 4;
      blocks.push({ type: "heading", level, text: headingMatch[2]! });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      blocks.push({ type: "hr" });
      i += 1;
      continue;
    }

    // GFM Table
    if (line.includes("|") && i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1]!);
      if (alignments) {
        const headers = splitTableRow(line);
        const colCount = Math.max(headers.length, alignments.length);
        const normalizedHeaders = Array.from({ length: colCount }, (_, idx) => headers[idx] ?? "");
        const normalizedAligns: TableAlign[] = Array.from(
          { length: colCount },
          (_, idx) => alignments[idx] ?? "left",
        );
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
          const cells = splitTableRow(lines[i]!);
          rows.push(Array.from({ length: colCount }, (_, idx) => cells[idx] ?? ""));
          i += 1;
        }
        blocks.push({
          type: "table",
          headers: normalizedHeaders,
          alignments: normalizedAligns,
          rows,
        });
        continue;
      }
    }

    // Blockquote (supports bare `>` separator lines)
    if (isBlockquoteLine(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquoteLine(lines[i]!)) {
        quoteLines.push(stripBlockquotePrefix(lines[i]!));
        i += 1;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Unordered / task list
    if (/^\s*[-*]\s+/.test(line)) {
      const items: Array<{ text: string; checked: boolean | null; indent: number }> = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        const indent = computeIndentLevel(lines[i]!);
        const rawItem = lines[i]!.replace(/^\s*[-*]\s+/, "");
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(rawItem);
        if (taskMatch) {
          items.push({
            checked: taskMatch[1]!.toLowerCase() === "x",
            text: taskMatch[2]!,
            indent,
          });
        } else {
          items.push({ checked: null, text: rawItem, indent });
        }
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: Array<{ text: string; indent: number }> = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push({
          indent: computeIndentLevel(lines[i]!),
          text: lines[i]!.replace(/^\s*\d+\.\s+/, ""),
        });
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: "paragraph", lines: paraLines });
    } else {
      // Safety fallback against infinite loop
      blocks.push({ type: "paragraph", lines: [line] });
      i += 1;
    }
  }

  return blocks;
}
