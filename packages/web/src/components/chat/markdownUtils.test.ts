import { describe, expect, it } from "vitest";
import {
  isExternalHref,
  parseMarkdownBlocks,
  sanitizeMarkdownHref,
  tokenizeInlineMarkdown,
} from "./markdownUtils";

describe("markdownUtils", () => {
  it("reads unfinished links and bold text without freezing the page", () => {
    const unfinished = [
      `[final.mp4](/Users/me/${"renders/".repeat(40)}final.mp4`,
      `[final.mp4](/Users/me/Library/Application Support/${"renders/".repeat(40)}final.mp4)`,
      `![frame](/Users/me/${"renders/".repeat(40)}frame.png`,
      `**done ${"`a.mp4` ".repeat(200)}`,
    ];
    const started = performance.now();
    for (const text of unfinished) tokenizeInlineMarkdown(text);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("keeps code and a lone backtick inside bold text", () => {
    expect(tokenizeInlineMarkdown("**see `a*b` now**")).toEqual([
      { type: "bold", value: "see `a*b` now" },
    ]);
    expect(tokenizeInlineMarkdown("**a ` b**")).toEqual([{ type: "bold", value: "a ` b" }]);
  });

  it("sanitizes unsafe and protocol-relative URLs while allowing safe protocols and relative paths", () => {
    expect(sanitizeMarkdownHref("https://example.com/a")).toBe("https://example.com/a");
    expect(sanitizeMarkdownHref("http://localhost:3000")).toBe("http://localhost:3000");
    expect(sanitizeMarkdownHref("mailto:hi@cut.studio")).toBe("mailto:hi@cut.studio");
    expect(sanitizeMarkdownHref("/docs/guide")).toBe("/docs/guide");
    expect(sanitizeMarkdownHref("#section")).toBe("#section");
    expect(sanitizeMarkdownHref("//evil.com/phish")).toBe("#");
    expect(sanitizeMarkdownHref("javascript:alert(1)")).toBe("#");
    expect(sanitizeMarkdownHref("  JaVaScRiPt:alert(1)  ")).toBe("#");
    expect(sanitizeMarkdownHref("data:text/html,<script>alert(1)</script>")).toBe("#");
    expect(sanitizeMarkdownHref("")).toBe("#");

    expect(isExternalHref("https://example.com")).toBe(true);
    expect(isExternalHref("mailto:hi@cut.studio")).toBe(true);
    expect(isExternalHref("#")).toBe(false);
    expect(isExternalHref("/docs/guide")).toBe(false);
  });

  it("tokenizes inline code, bold, italic, bold-italic, strikethrough, and links without false positives", () => {
    const tokens = tokenizeInlineMarkdown(
      "Use `studio_look`, **bold with `code`**, *italic*, ***both***, ~~old~~, and [Wiki](https://en.wikipedia.org/wiki/Easing_(animation)).",
    );
    expect(tokens.some((t) => t.type === "code" && t.value === "studio_look")).toBe(true);
    expect(tokens.some((t) => t.type === "bold" && t.value === "bold with `code`")).toBe(true);
    expect(tokens.some((t) => t.type === "italic" && t.value === "italic")).toBe(true);
    expect(tokens.some((t) => t.type === "bold_italic" && t.value === "both")).toBe(true);
    expect(tokens.some((t) => t.type === "strike" && t.value === "old")).toBe(true);
    expect(
      tokens.some(
        (t) =>
          t.type === "link" &&
          t.label === "Wiki" &&
          t.href === "https://en.wikipedia.org/wiki/Easing_(animation)",
      ),
    ).toBe(true);

    // Math multiplication with spaces around `*` must NOT become italic
    const mathTokens = tokenizeInlineMarkdown("Resolution 1920 * 1080 * 2 pixels");
    expect(mathTokens).toEqual([{ type: "text", value: "Resolution 1920 * 1080 * 2 pixels" }]);
  });

  it("parses GFM tables with short separators, alignments, escaped pipes, and pipes in inline code", () => {
    const md = [
      "| Scene | Time | Notes |",
      "| :- | :-: | -: |",
      "| Hero | 0.0s | A \\| B |",
      "| Outro | 8.0s | `x | y` |",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({
      type: "table",
      headers: ["Scene", "Time", "Notes"],
      alignments: ["left", "center", "right"],
      rows: [
        ["Hero", "0.0s", "A | B"],
        ["Outro", "8.0s", "`x | y`"],
      ],
    });
  });

  it("parses H1-H6, horizontal rules, indented/task lists, multi-paragraph blockquotes, and unclosed code fences", () => {
    const md = [
      "# Title",
      "##### Subheading",
      "",
      "---",
      "",
      "- [x] First shot",
      "  - [ ] Nested detail",
      "- Regular bullet",
      "",
      "> Quote line 1",
      ">",
      "> Quote line 2",
      "",
      "```ts",
      "const fps = 30;",
    ].join("\n");

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(["heading", "heading", "hr", "ul", "blockquote", "code"]);
    expect(blocks[1]).toEqual({ type: "heading", level: 4, text: "Subheading" });
    const ul = blocks[3];
    expect(ul?.type === "ul" ? ul.items : []).toEqual([
      { checked: true, text: "First shot", indent: 0 },
      { checked: false, text: "Nested detail", indent: 1 },
      { checked: null, text: "Regular bullet", indent: 0 },
    ]);
    expect(blocks[4]).toEqual({
      type: "blockquote",
      lines: ["Quote line 1", "", "Quote line 2"],
    });
    const code = blocks[5];
    expect(code).toEqual({
      type: "code",
      lang: "ts",
      code: "const fps = 30;",
      streaming: true,
    });
  });

  it("handles empty content and CRLF line endings cleanly", () => {
    expect(parseMarkdownBlocks("")).toEqual([]);
    const blocks = parseMarkdownBlocks("Line 1\r\nLine 2\r\n\r\n1. One\r\n  2. Two");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ type: "paragraph", lines: ["Line 1", "Line 2"] });
    expect(blocks[1]).toEqual({
      type: "ol",
      items: [
        { text: "One", indent: 0 },
        { text: "Two", indent: 1 },
      ],
    });
  });
});
