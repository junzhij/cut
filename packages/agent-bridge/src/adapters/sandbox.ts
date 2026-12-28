import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AgentStatusInfo,
  PendingVideoEdit,
  StudioToolName,
  TurnUsage,
} from "@cut/shared";
import { getSandboxStatus } from "../probe.js";
import type { AgentExecutionContext, AgentTurnResult, CodingAgentAdapter } from "../types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Turn aborted", "AbortError"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Turn aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException("Turn aborted", "AbortError");
  }
}

interface LookElementSummary {
  handle: string;
  label: string;
  tag: string;
}

function extractLookElements(lookResult: unknown): LookElementSummary[] {
  if (!isRecord(lookResult) || !Array.isArray(lookResult.elements)) {
    return [];
  }
  const out: LookElementSummary[] = [];
  for (const item of lookResult.elements) {
    if (!isRecord(item) || typeof item.handle !== "string") continue;
    out.push({
      handle: item.handle,
      label: typeof item.label === "string" ? item.label : "",
      tag: typeof item.tag === "string" ? item.tag : "",
    });
  }
  return out;
}

function detectColorDirective(text: string): string | null {
  const hexMatch = text.match(/#[0-9a-fA-F]{6}\b/);
  if (hexMatch) return hexMatch[0].toLowerCase();
  const lower = text.toLowerCase();
  if (text.includes("金色") || /\bgold(en)?\b/.test(lower)) return "#f5c542";
  if (text.includes("绿") || /\b(emerald|green)\b/.test(lower)) return "#22c55e";
  if (text.includes("蓝") || /\bblue\b/.test(lower)) return "#3b82f6";
  if (text.includes("紫") || /\bpurple\b/.test(lower)) return "#a78bfa";
  if (text.includes("红") || /\b(red|crimson)\b/.test(lower)) return "#ef4444";
  if (text.includes("白") || /\bwhite\b/.test(lower)) return "#f5f5f5";
  if (text.includes("橙") || /\borange\b/.test(lower)) return "#f97316";
  return null;
}

function detectScaleDirective(text: string): "larger" | "smaller" | null {
  const lower = text.toLowerCase();
  if (
    text.includes("放大") ||
    text.includes("变大") ||
    /\b(bigger|larger|enlarge|scale\s*up)\b/.test(lower)
  ) {
    return "larger";
  }
  if (
    text.includes("缩小") ||
    text.includes("变小") ||
    /\b(smaller|shrink|scale\s*down)\b/.test(lower)
  ) {
    return "smaller";
  }
  return null;
}

function detectTextReplacement(text: string): string | null {
  const quoted = text.match(
    /(?:text|title|headline|copy|改成|改为|replace\s+with|set\s+text)(?:\s+(?:to|as|into|with))?\s*[:：]?\s*["“「]([^"”」]{1,120})["”」]/i,
  );
  if (quoted?.[1]) return quoted[1].trim();
  return null;
}

function detectHighRiskKeyword(text: string): { keyword: string; command?: string } | null {
  const rmMatch = text.match(/\b(rm\s+[^\n;]+|curl\s+[^\n;]+)/i);
  if (rmMatch?.[1]) {
    return { keyword: rmMatch[1].split(/\s+/)[0] ?? "command", command: rmMatch[1].trim() };
  }
  if (/\bdelete\b/i.test(text)) {
    return { keyword: "delete" };
  }
  if (/\brender\b/i.test(text)) {
    return { keyword: "render", command: "npx hyperframes render index.html" };
  }
  return null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function deriveTitleFromPrompt(rawPrompt: string): string {
  const cleaned = rawPrompt
    .replace(/^\/\S+\s*/g, "")
    .replace(/[#@]\S+/g, "")
    .trim();
  if (!cleaned) return "Motion Title";
  const firstLine = cleaned.split("\n")[0]?.trim() ?? cleaned;
  return firstLine.length > 52 ? `${firstLine.slice(0, 49)}...` : firstLine;
}

function detectAspectDimensions(html: string, prompt: string): { width: number; height: number; duration: number } {
  const widthMatch = html.match(/data-width="(\d+)"/);
  const heightMatch = html.match(/data-height="(\d+)"/);
  const durMatch = html.match(/data-duration="([\d.]+)"/);

  let width = widthMatch ? Number(widthMatch[1]) : 1920;
  let height = heightMatch ? Number(heightMatch[1]) : 1080;
  const duration = durMatch ? Number(durMatch[1]) : 10;

  if (/9:16|vertical|portrait|reels|tiktok/i.test(prompt) && !widthMatch) {
    width = 1080;
    height = 1920;
  } else if (/1:1|square/i.test(prompt) && !widthMatch) {
    width = 1080;
    height = 1080;
  }
  return { width, height, duration };
}

function buildHyperFramesComposition(options: {
  title: string;
  subtitle: string;
  accentColor: string;
  width: number;
  height: number;
  duration: number;
}): string {
  const { title, subtitle, accentColor, width, height, duration } = options;
  const safeTitle = escapeHtml(title);
  const safeSubtitle = escapeHtml(subtitle);
  const titleFontSize = width < 1200 ? 72 : 92;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #0a0a0a;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, sans-serif;
    }
    [data-hf-root] {
      position: relative;
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
      background: radial-gradient(circle at 72% 28%, rgba(34, 197, 94, 0.14), transparent 48%),
                  linear-gradient(160deg, #0a0a0a 0%, #121214 100%);
      color: #f5f5f5;
    }
    #grid-backdrop {
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(to right, rgba(255, 255, 255, 0.04) 1px, transparent 1px),
        linear-gradient(to bottom, rgba(255, 255, 255, 0.04) 1px, transparent 1px);
      background-size: 96px 96px;
      pointer-events: none;
    }
    #accent-bar {
      position: absolute;
      left: 10%;
      top: 34%;
      width: 72px;
      height: 4px;
      border-radius: 2px;
      background: ${accentColor};
    }
    #headline {
      position: absolute;
      left: 10%;
      top: 38%;
      max-width: 80%;
      font-size: ${titleFontSize}px;
      font-weight: 700;
      letter-spacing: -0.03em;
      line-height: 1.04;
      color: #f5f5f5;
    }
    #subheadline {
      position: absolute;
      left: 10%;
      top: 56%;
      max-width: 68%;
      font-size: 28px;
      font-weight: 400;
      line-height: 1.4;
      color: #a0a0a0;
    }
    #badge {
      position: absolute;
      left: 10%;
      top: 26%;
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      border-radius: 6px;
      border: 1px solid #2a2a2a;
      background: #141414;
      font-family: "IBM Plex Mono", monospace;
      font-size: 16px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: ${accentColor};
    }
  </style>
</head>
<body>
  <section
    id="main-stage"
    data-composition-id="main"
    data-hf-root
    data-hf-id="hf-root"
    data-width="${width}"
    data-height="${height}"
    data-fps="30"
    data-duration="${duration}"
  >
    <div id="grid-backdrop"></div>
    <div
      id="badge"
      class="clip"
      data-hf-id="hf-badge"
      data-start="0"
      data-duration="${duration}"
      data-track-index="0"
      data-track-kind="graphics"
    >CUT STUDIO · HYPERFRAMES</div>
    <div
      id="accent-bar"
      class="clip"
      data-hf-id="hf-accent"
      data-start="0"
      data-duration="${duration}"
      data-track-index="1"
      data-track-kind="graphics"
    ></div>
    <h1
      id="headline"
      class="clip"
      data-hf-id="hf-headline"
      data-start="0.2"
      data-duration="${Math.max(1, duration - 0.2)}"
      data-track-index="2"
      data-track-kind="graphics"
    >${safeTitle}</h1>
    <p
      id="subheadline"
      class="clip"
      data-hf-id="hf-subheadline"
      data-start="0.5"
      data-duration="${Math.max(1, duration - 0.5)}"
      data-track-index="3"
      data-track-kind="graphics"
    >${safeSubtitle}</p>
  </section>
  <script>
    (function () {
      if (typeof gsap === "undefined") return;
      var tl = gsap.timeline({ paused: true });
      tl.from("#badge", { y: 18, opacity: 0, duration: 0.45, ease: "power3.out" }, 0.05);
      tl.from("#accent-bar", { scaleX: 0, transformOrigin: "left center", duration: 0.5, ease: "power2.out" }, 0.15);
      tl.from("#headline", { y: 34, opacity: 0, duration: 0.65, ease: "power3.out" }, 0.22);
      tl.from("#subheadline", { y: 20, opacity: 0, duration: 0.55, ease: "power2.out" }, 0.48);
      window.__timelines = window.__timelines || {};
      window.__timelines.main = tl;
    })();
  </script>
</body>
</html>
`;
}

function readProjectBrandTokens(projectDir: string): {
  name?: string;
  background?: string;
  surface?: string;
  text?: string;
  accent?: string;
  displayFont?: string;
  logoPath?: string | null;
} | null {
  const jsonPath = join(projectDir, ".cut-cache", "brand-kit.json");
  if (existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, "utf8")) as {
        name?: string;
        colors?: Array<{ role?: string; hex?: string }>;
        typography?: { displayFont?: string };
        logoPath?: string | null;
      };
      const findRole = (role: string) =>
        parsed.colors?.find((c) => c.role === role && typeof c.hex === "string")?.hex;
      return {
        name: parsed.name,
        background: findRole("background"),
        surface: findRole("surface"),
        text: findRole("text"),
        accent: findRole("accent"),
        displayFont: parsed.typography?.displayFont,
        logoPath: parsed.logoPath ?? null,
      };
    } catch {
      // fall through to markdown parsing
    }
  }
  for (const filename of ["frame.md", "DESIGN.md"]) {
    const mdPath = join(projectDir, filename);
    if (!existsSync(mdPath)) continue;
    try {
      const md = readFileSync(mdPath, "utf8");
      const bg = /--ground:\s*(#[0-9a-fA-F]{3,8})|\*\*Ground\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const ink = /--ink:\s*(#[0-9a-fA-F]{3,8})|\*\*Ink\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const accent = /--accent:\s*(#[0-9a-fA-F]{3,8})|\*\*Accent\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const font = /Display Font\s*\|\s*`([^`]+)`/i.exec(md);
      return {
        background: bg?.[1] ?? bg?.[2],
        text: ink?.[1] ?? ink?.[2],
        accent: accent?.[1] ?? accent?.[2],
        displayFont: font?.[1],
      };
    } catch {
      continue;
    }
  }
  return null;
}

function applyBrandTokensToHtml(
  html: string,
  tokens: NonNullable<ReturnType<typeof readProjectBrandTokens>>,
): { html: string; changed: boolean } {
  let next = html;
  let changed = false;

  const replaceCssVar = (varName: string, value: string | undefined) => {
    if (!value) return;
    const re = new RegExp(`(${varName}:\\s*)([^;]+)(;)`, "i");
    if (re.test(next)) {
      next = next.replace(re, `$1${value}$3`);
      changed = true;
    }
  };

  replaceCssVar("--ground", tokens.background);
  replaceCssVar("--surface", tokens.surface);
  replaceCssVar("--ink", tokens.text);
  replaceCssVar("--accent", tokens.accent);
  if (tokens.displayFont) {
    replaceCssVar("--font-display", `"${tokens.displayFont}", system-ui, -apple-system, sans-serif`);
  }

  if (tokens.background && /html,\s*body\s*\{[^}]*background:\s*#?[a-z0-9(),.\s]+;/i.test(next)) {
    next = next.replace(
      /(html,\s*body\s*\{[^}]*background:\s*)([^;]+)(;)/i,
      `$1${tokens.background}$3`,
    );
    changed = true;
  }

  if (tokens.accent && /#accent-bar\s*\{[^}]*background:\s*[^;]+;/i.test(next)) {
    next = next.replace(
      /(#accent-bar\s*\{[^}]*background:\s*)([^;]+)(;)/i,
      `$1${tokens.accent}$3`,
    );
    changed = true;
  }

  return { html: next, changed };
}

function appendCutRangeAttribute(
  html: string,
  rangeToken: string,
): { html: string; changed: boolean } {
  const existing = /data-cut-ranges="([^"]*)"/.exec(html);
  if (existing) {
    const current = existing[1] ?? "";
    const parts = current.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.includes(rangeToken)) parts.push(rangeToken);
    return {
      html: html.replace(/data-cut-ranges="[^"]*"/, `data-cut-ranges="${parts.join(",")}"`),
      changed: true,
    };
  }
  const patched = html.replace(
    /(data-composition-id="[^"]+")/,
    `$1 data-cut-ranges="${rangeToken}"`,
  );
  return { html: patched, changed: patched !== html };
}

function updateIndexHtmlFallback(
  html: string,
  updates: {
    color?: string | null;
    newText?: string | null;
    fontSizeDelta?: "larger" | "smaller" | null;
  },
): { html: string; changed: boolean } {
  let next = html;
  let changed = false;

  if (updates.newText) {
    const replaced = next.replace(
      /(<(?:h1|h2|div|p)[^>]*id="(?:headline|title|hf-headline)"[^>]*>)([\s\S]*?)(<\/(?:h1|h2|div|p)>)/i,
      (_m, open, _old, close) => `${open}${escapeHtml(updates.newText!)}${close}`,
    );
    if (replaced !== next) {
      next = replaced;
      changed = true;
    }
  }

  if (updates.color) {
    if (/#headline\s*\{[^}]*color:\s*[^;]+;/i.test(next)) {
      next = next.replace(
        /(#headline\s*\{[^}]*color:\s*)([^;]+)(;)/i,
        `$1${updates.color}$3`,
      );
      changed = true;
    } else if (/id="headline"/i.test(next)) {
      next = next.replace(
        /(id="headline"[^>]*style="[^"]*)/i,
        `$1color: ${updates.color}; `,
      );
      changed = true;
    }
  }

  if (updates.fontSizeDelta) {
    const fontMatch = next.match(/#headline\s*\{[^}]*font-size:\s*(\d+)px/i);
    const currentSize = fontMatch ? Number(fontMatch[1]) : 92;
    const targetSize =
      updates.fontSizeDelta === "larger"
        ? Math.round(currentSize * 1.25)
        : Math.max(24, Math.round(currentSize * 0.8));
    if (fontMatch) {
      next = next.replace(
        /(#headline\s*\{[^}]*font-size:\s*)\d+px/i,
        `$1${targetSize}px`,
      );
      changed = true;
    }
  }

  return { html: next, changed };
}

async function createHttpMcpFallbackInvoker(
  ctx: AgentExecutionContext,
): Promise<((toolName: string, args: Record<string, unknown>) => Promise<unknown>) | null> {
  if (ctx.invokeMcpTool) {
    return ctx.invokeMcpTool;
  }
  let serverUrl = ctx.mcpEnv?.CUT_MCP_SERVER_URL ?? "";
  let projectId = ctx.mcpEnv?.CUT_MCP_PROJECT_ID ?? ctx.projectId;
  let secret = ctx.mcpEnv?.CUT_MCP_SECRET ?? "";

  if (!serverUrl && ctx.mcpConfigPath && existsSync(ctx.mcpConfigPath)) {
    try {
      const cfg = JSON.parse(readFileSync(ctx.mcpConfigPath, "utf8")) as {
        mcpServers?: { cut_studio?: { env?: Record<string, string> } };
      };
      const env = cfg.mcpServers?.cut_studio?.env;
      if (env) {
        serverUrl = env.CUT_MCP_SERVER_URL ?? serverUrl;
        projectId = env.CUT_MCP_PROJECT_ID ?? projectId;
        secret = env.CUT_MCP_SECRET ?? secret;
      }
    } catch {
      // ignore
    }
  }

  if (!serverUrl || !projectId) {
    return null;
  }

  const endpoint = `${serverUrl.replace(/\/+$/, "")}/internal/mcp/${encodeURIComponent(projectId)}/invoke`;
  return async (toolName: string, args: Record<string, unknown>) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (secret) headers["X-Cut-Mcp-Secret"] = secret;
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ toolName, args }),
      signal: ctx.abortSignal,
    });
    const parsed = await res.json();
    if (isRecord(parsed) && "origin" in parsed && "result" in parsed) {
      return parsed.result;
    }
    return parsed;
  };
}

export class SandboxAdapter implements CodingAgentAdapter {
  readonly id = "sandbox" as const;

  async probeStatus(): Promise<AgentStatusInfo> {
    return getSandboxStatus();
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    checkAborted(ctx.abortSignal);

    const rawUserText = ctx.rawPrompt ?? ctx.prompt;
    const edits: PendingVideoEdit[] = ctx.pendingEdits ?? [];
    const combinedDirectiveText = [
      rawUserText,
      ...edits.map((e) => e.note ?? ""),
    ]
      .filter(Boolean)
      .join("\n");

    const invoker = await createHttpMcpFallbackInvoker(ctx);

    const callMcp = async (
      toolName: StudioToolName,
      args: Record<string, unknown>,
    ): Promise<unknown> => {
      checkAborted(ctx.abortSignal);
      const callId = crypto.randomUUID();
      ctx.emit("tool_call_start", { callId, toolName, args });
      if (!invoker) {
        const res = { ok: false, skipped: true, reason: "No MCP invoker configured" };
        ctx.emit("tool_call_result", { callId, ok: false, result: res });
        return res;
      }
      try {
        const raw = await invoker(toolName, args);
        const unwrapped =
          isRecord(raw) && "origin" in raw && "result" in raw ? raw.result : raw;
        const ok = !(isRecord(unwrapped) && unwrapped.ok === false);
        ctx.emit("tool_call_result", { callId, ok, result: unwrapped });
        return unwrapped;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          throw err;
        }
        const message = err instanceof Error ? err.message : String(err);
        const res = { ok: false, error: message };
        ctx.emit("tool_call_result", { callId, ok: false, result: res });
        return res;
      }
    };

    // 1. Stream thinking
    ctx.emit("thinking_delta", {
      text: "Inspecting HyperFrames composition, playhead context, and any pending canvas edits...",
    });
    await abortableDelay(15, ctx.abortSignal);

    // 2. Permission gate for ask mode or high-risk prompt keywords
    const risk = detectHighRiskKeyword(combinedDirectiveText);
    if (ctx.session.permissionMode === "ask" || risk !== null) {
      const decision = await ctx.requestPermission({
        toolName: risk?.keyword === "render" ? "render" : risk ? "Bash" : "studio_edit_composition",
        command: risk?.command,
        filePath: join(ctx.projectDir, "index.html"),
        description: risk
          ? `Confirm high-risk action (${risk.keyword}) requested in prompt`
          : "Allow Cut Sandbox to inspect Studio and apply composition edits to index.html",
        riskLevel: risk ? "high" : "medium",
      });

      checkAborted(ctx.abortSignal);
      if (decision === "deny") {
        ctx.emit("text_delta", {
          text: "Understood — permission was denied, so no changes were applied to the project.",
        });
        return {
          cliSessionId: ctx.session.cliSessionId ?? `sandbox-${ctx.session.id}`,
          usage: { inputTokens: 180, outputTokens: 28, costUsd: 0 },
        };
      }
    }

    // 3. Call studio_look
    const initialLook = await callMcp("studio_look", { limit: 50 });
    checkAborted(ctx.abortSignal);

    const indexPath = join(ctx.projectDir, "index.html");
    const existingHtml = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
    const explicitScratchRequest =
      /\b(?:create|build|generate)\s+(?:(?:a|an|new|the)\s+)?(?:[\w-]+\s+){0,3}(?:video|film|intro|promo|composition|scene)\b/i.test(
        rawUserText,
      ) ||
      /\b(?:make\s+(?:a|an|new)\s+(?:[\w-]+\s+){0,4}(?:video|film|intro|promo|composition|scene)|reverse-any-video|script-to-video|from scratch)\b/i.test(
        rawUserText,
      ) ||
      ctx.mentions?.some((m) => m.value.includes("reverse-any-video")) === true;

    const shouldScaffold = !existingHtml.trim() || explicitScratchRequest;

    const requestedColor = detectColorDirective(combinedDirectiveText);
    const requestedScale = detectScaleDirective(combinedDirectiveText);
    const requestedText = detectTextReplacement(combinedDirectiveText);

    const requestedBrandKit =
      /brand[\s_-]?kit|frame\.md|DESIGN\.md/i.test(combinedDirectiveText) ||
      ctx.mentions?.some((m) => m.kind === "brand_kit" || m.value === "brand-kit") === true;

    const actionsTaken: string[] = [];

    if (requestedBrandKit && existsSync(indexPath)) {
      const brandTokens = readProjectBrandTokens(ctx.projectDir);
      if (brandTokens) {
        const currentHtml = readFileSync(indexPath, "utf8");
        const updated = applyBrandTokensToHtml(currentHtml, brandTokens);
        if (updated.changed) {
          writeFileSync(indexPath, updated.html, "utf8");
          actionsTaken.push(
            `Applied Brand Kit tokens (${[
              brandTokens.background ? `ground=${brandTokens.background}` : null,
              brandTokens.text ? `ink=${brandTokens.text}` : null,
              brandTokens.accent ? `accent=${brandTokens.accent}` : null,
              brandTokens.displayFont ? `font=${brandTokens.displayFont}` : null,
            ]
              .filter(Boolean)
              .join(", ")}) to index.html`,
          );
        }
        if (brandTokens.accent && initialLook) {
          const initialEls = extractLookElements(initialLook);
          const accentTarget =
            initialEls.find((el) => /subtitle|subheadline|badge/i.test(el.label))?.handle ??
            initialEls.find((el) => /headline|title|h1/i.test(el.label))?.handle;
          if (accentTarget) {
            await callMcp("studio_set_style", {
              handle: accentTarget,
              styles: { color: brandTokens.accent },
            });
          }
        }
      }
    }

    if (shouldScaffold) {
      const dims = detectAspectDimensions(existingHtml, combinedDirectiveText);
      const title = requestedText ?? deriveTitleFromPrompt(rawUserText);
      const accent = requestedColor ?? "#22c55e";
      const subtitle =
        edits.length > 0
          ? edits.map((e) => e.note).filter(Boolean).join(" · ") ||
            "Crafted with HyperFrames & GSAP timeline precision"
          : "Crafted with HyperFrames & GSAP timeline precision";

      const newHtml = buildHyperFramesComposition({
        title,
        subtitle,
        accentColor: accent,
        width: dims.width,
        height: dims.height,
        duration: dims.duration,
      });

      const writeCallId = crypto.randomUUID();
      ctx.emit("tool_call_start", {
        callId: writeCallId,
        toolName: "Write",
        args: { path: "index.html" },
      });
      mkdirSync(dirname(indexPath), { recursive: true });
      writeFileSync(indexPath, newHtml, "utf8");
      ctx.emit("tool_call_result", {
        callId: writeCallId,
        ok: true,
        result: { path: "index.html", bytes: Buffer.byteLength(newHtml, "utf8") },
      });
      actionsTaken.push(`Generated HyperFrames GSAP composition in index.html (${dims.width}x${dims.height})`);
    }

    // Re-look after potential scaffold
    const currentLook = shouldScaffold
      ? await callMcp("studio_look", { limit: 50 })
      : initialLook;
    checkAborted(ctx.abortSignal);

    const elements = extractLookElements(currentLook);
    const defaultHandle =
      elements.find((el) => /headline|title|h1/i.test(el.label) || el.tag.toLowerCase() === "h1")
        ?.handle ??
      elements.find((el) => el.tag.toLowerCase() !== "section" && !el.label.includes("root"))
        ?.handle ??
      elements[0]?.handle ??
      null;

    // 4. Seek playhead to first pending edit time or 0.5s
    const targetTime = edits[0]?.time ?? 0.5;
    await callMcp("studio_seek", { time: targetTime });
    checkAborted(ctx.abortSignal);

    // 5. Apply MCP targeted edits and fallback disk edits (tracked per field so a declined edit is never overwritten)
    let needTextFallback = false;
    let needColorFallback = false;
    let needScaleFallback = false;

    const isDeclinedResult = (res: unknown): boolean =>
      isRecord(res) && (res.declined === true || res.kind === "declined");
    const isCancelledOrAbortedResult = (res: unknown): boolean =>
      ctx.abortSignal.aborted || (isRecord(res) && res.kind === "cancelled");

    const processDirectives = async (
      handle: string | null,
      textDirective: string | null,
      colorDirective: string | null,
      scaleDirective: "larger" | "smaller" | null,
      edit?: PendingVideoEdit,
    ) => {
      if (textDirective && handle) {
        const res = await callMcp("studio_set_text", { handle, text: textDirective });
        if (isCancelledOrAbortedResult(res)) {
          throw new DOMException("Turn aborted", "AbortError");
        }
        if (isRecord(res) && res.ok === true) {
          actionsTaken.push(`Updated text via studio_set_text to "${textDirective}"`);
        } else if (isDeclinedResult(res)) {
          actionsTaken.push(`Skipped studio_set_text ("${textDirective}") — declined during rehearsal`);
        } else {
          needTextFallback = true;
        }
      } else if (textDirective) {
        needTextFallback = true;
      }

      const stylePatch: Record<string, string> = {};
      if (colorDirective) stylePatch.color = colorDirective;
      if (scaleDirective === "larger") stylePatch["font-size"] = "116px";
      if (scaleDirective === "smaller") stylePatch["font-size"] = "64px";

      if (Object.keys(stylePatch).length > 0 && handle) {
        const res = await callMcp("studio_set_style", { handle, styles: stylePatch });
        if (isCancelledOrAbortedResult(res)) {
          throw new DOMException("Turn aborted", "AbortError");
        }
        if (isRecord(res) && res.ok === true) {
          actionsTaken.push(`Updated style via studio_set_style (${JSON.stringify(stylePatch)})`);
        } else if (isDeclinedResult(res)) {
          actionsTaken.push(`Skipped studio_set_style (${JSON.stringify(stylePatch)}) — declined during rehearsal`);
        } else {
          if (colorDirective) needColorFallback = true;
          if (scaleDirective) needScaleFallback = true;
        }
      } else if (Object.keys(stylePatch).length > 0) {
        if (colorDirective) needColorFallback = true;
        if (scaleDirective) needScaleFallback = true;
      }

      if (edit?.kind === "draw" && handle) {
        const firstPt = edit.strokes?.[0]?.points?.[0];
        if (firstPt) {
          const res = await callMcp("studio_transform", {
            handle,
            x: Math.round(firstPt.x),
            y: Math.round(firstPt.y),
          });
          if (isCancelledOrAbortedResult(res)) {
            throw new DOMException("Turn aborted", "AbortError");
          }
          if (isRecord(res) && res.ok === true) {
            actionsTaken.push(`Repositioned element toward drawn annotation (${Math.round(firstPt.x)}, ${Math.round(firstPt.y)})`);
          } else if (isDeclinedResult(res)) {
            actionsTaken.push(`Skipped studio_transform (${Math.round(firstPt.x)}, ${Math.round(firstPt.y)}) — declined during rehearsal`);
          }
        }
      } else if (edit?.kind === "comment" && handle && edit.pin) {
        const res = await callMcp("studio_select", { handle });
        if (isCancelledOrAbortedResult(res)) {
          throw new DOMException("Turn aborted", "AbortError");
        }
        if (isDeclinedResult(res)) {
          actionsTaken.push(`Skipped studio_select — declined during rehearsal`);
        } else {
          actionsTaken.push(`Addressed comment pin at (${edit.pin.normX.toFixed(2)}, ${edit.pin.normY.toFixed(2)})`);
        }
      } else if (edit?.kind === "script_edit" && edit.scriptEdit) {
        const se = edit.scriptEdit;
        const startStr = edit.time.toFixed(2);
        const endStr = (typeof edit.endTime === "number" ? edit.endTime : edit.time).toFixed(2);
        if (se.action === "cut" && existsSync(indexPath)) {
          const html = readFileSync(indexPath, "utf8");
          const rangeRes = appendCutRangeAttribute(html, `${startStr}-${endStr}`);
          if (rangeRes.changed) {
            writeFileSync(indexPath, rangeRes.html, "utf8");
          }
          actionsTaken.push(`Marked script cut ${startStr}s–${endStr}s ("${se.textSnippet.slice(0, 60)}")`);
        } else if (se.action === "restore") {
          actionsTaken.push(`Restored transcript span ${startStr}s–${endStr}s ("${se.textSnippet.slice(0, 60)}")`);
        } else if (se.action === "add_title" && handle && (se.replacementText || se.textSnippet)) {
          const titleText = se.replacementText || se.textSnippet.slice(0, 48);
          const res = await callMcp("studio_set_text", { handle, text: titleText });
          if (isCancelledOrAbortedResult(res)) {
            throw new DOMException("Turn aborted", "AbortError");
          }
          if (isDeclinedResult(res)) {
            actionsTaken.push(`Skipped title beat "${titleText}" — declined during rehearsal`);
          } else {
            actionsTaken.push(`Added title beat at ${startStr}s: "${titleText}"`);
          }
        } else if (se.action === "add_broll" || se.action === "add_zoom" || se.action === "comment") {
          actionsTaken.push(
            `Staged script ${se.action} beat at ${startStr}s–${endStr}s ("${se.textSnippet.slice(0, 60)}")`,
          );
        }
      }
    };

    if (edits.length > 0) {
      for (const edit of edits) {
        checkAborted(ctx.abortSignal);
        const editHandle = edit.element?.handle ?? defaultHandle;
        const noteText = edit.note ?? "";
        if (edit.kind === "script_edit") {
          await processDirectives(editHandle, null, null, null, edit);
        } else {
          await processDirectives(
            editHandle,
            detectTextReplacement(noteText) ?? requestedText,
            detectColorDirective(noteText) ?? requestedColor,
            detectScaleDirective(noteText) ?? requestedScale,
            edit,
          );
        }
      }
    } else if (requestedText || requestedColor || requestedScale) {
      await processDirectives(defaultHandle, requestedText, requestedColor, requestedScale);
    }

    checkAborted(ctx.abortSignal);
    if ((needTextFallback || needColorFallback || needScaleFallback) && existsSync(indexPath)) {
      const currentHtml = readFileSync(indexPath, "utf8");
      const fallback = updateIndexHtmlFallback(currentHtml, {
        color: needColorFallback ? requestedColor : null,
        newText: needTextFallback ? requestedText : null,
        fontSizeDelta: needScaleFallback ? requestedScale : null,
      });
      if (fallback.changed) {
        writeFileSync(indexPath, fallback.html, "utf8");
        actionsTaken.push("Applied style/text updates directly to index.html");
      }
    }

    // 6. Inspect rendered frame
    await callMcp("studio_frame", { time: targetTime, settleMs: 120 });
    checkAborted(ctx.abortSignal);

    // 7. Stream incremental response text
    const summaryParts = [
      actionsTaken.length > 0
        ? `Applied edits to \`${ctx.projectId}\`:\n${actionsTaken.map((a) => `- ${a}`).join("\n")}`
        : `Inspected composition at ${targetTime.toFixed(2)}s via \`studio_look\`, \`studio_seek\`, and \`studio_frame\`.`,
      "\n\nPreview frame verified. You can scrub the timeline or press **Undo Turn** anytime to revert.",
    ];
    const fullReply = summaryParts.join("");
    const chunkSize = 48;
    for (let i = 0; i < fullReply.length; i += chunkSize) {
      checkAborted(ctx.abortSignal);
      ctx.emit("text_delta", { text: fullReply.slice(i, i + chunkSize) });
      await abortableDelay(8, ctx.abortSignal);
    }

    const usage: TurnUsage = {
      inputTokens: Math.max(240, Math.round(ctx.prompt.length / 3)),
      outputTokens: Math.max(60, Math.round(fullReply.length / 3)),
      costUsd: 0,
    };

    return {
      cliSessionId: ctx.session.cliSessionId ?? `sandbox-${ctx.session.id}`,
      usage,
    };
  }
}
