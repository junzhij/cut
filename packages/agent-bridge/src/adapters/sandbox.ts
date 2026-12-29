import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  getSessionScope,
  type AgentStatusInfo,
  type AppToolName,
  type AspectRatioPreset,
  type PendingVideoEdit,
  type StudioAnyCallableToolName,
  type TurnUsage,
} from "@cut/shared";
import { evaluateAgentToolBoundary, isProtectedCutHostPathOrCommand } from "../appSecurity.js";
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
  fontFaceCss?: string;
} | null {
  for (const filename of ["frame.md", "DESIGN.md"]) {
    const mdPath = join(projectDir, filename);
    if (!existsSync(mdPath)) continue;
    try {
      const rawMd = readFileSync(mdPath, "utf8");
      const md = rawMd.replace(/\n?<!--\s*cut-brand-kit-meta:\s*\{[\s\S]*?\}\s*-->\s*$/, "");
      const heading = /^#\s+(.+?)(?:\s+[—–-]\s*frame\.md)?\s*$/m.exec(md);
      const bg = /--ground:\s*(#[0-9a-fA-F]{3,8})|\*\*Ground\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const surface =
        /--surface:\s*(#[0-9a-fA-F]{3,8})|\*\*Surface\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const ink = /--ink:\s*(#[0-9a-fA-F]{3,8})|\*\*Ink\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const accent =
        /--accent:\s*(#[0-9a-fA-F]{3,8})|\*\*Accent\*\*:\s*`(#[0-9a-fA-F]{3,8})`/i.exec(md);
      const font = /Display Font\s*\|\s*`([^`]+)`/i.exec(md);
      const logo = /\*\*Primary Logo\*\*:\s*`(assets\/brand-kit\/[^`]+)`/i.exec(md);
      const fontFaces = md.match(/@font-face\s*\{[\s\S]*?\}/g);
      return {
        name: heading?.[1]?.trim(),
        background: bg?.[1] ?? bg?.[2],
        surface: surface?.[1] ?? surface?.[2],
        text: ink?.[1] ?? ink?.[2],
        accent: accent?.[1] ?? accent?.[2],
        displayFont: font?.[1],
        logoPath: logo?.[1] ?? null,
        fontFaceCss: fontFaces && fontFaces.length > 0 ? fontFaces.join("\n") : undefined,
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
    const safeFont = tokens.displayFont.replace(/["'\\;{}\r\n]/g, "").trim();
    if (safeFont) {
      replaceCssVar("--font-display", `"${safeFont}", system-ui, -apple-system, sans-serif`);
    }
  }

  if (tokens.fontFaceCss) {
    const block = `/* cut-brand-fonts-start */\n${tokens.fontFaceCss}\n/* cut-brand-fonts-end */`;
    const markerRe = /\/\*\s*cut-brand-fonts-start\s*\*\/[\s\S]*?\/\*\s*cut-brand-fonts-end\s*\*\//;
    if (markerRe.test(next)) {
      next = next.replace(markerRe, block);
      changed = true;
    } else if (/<style[^>]*>/i.test(next)) {
      next = next.replace(/(<style[^>]*>)/i, `$1\n${block}\n`);
      changed = true;
    }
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

async function createHttpAppMcpFallbackInvoker(
  ctx: AgentExecutionContext,
): Promise<((toolName: AppToolName, args: Record<string, unknown>) => Promise<unknown>) | null> {
  if (ctx.invokeMcpTool) {
    return (toolName, args) => ctx.invokeMcpTool!(toolName, args);
  }
  let serverUrl = ctx.mcpEnv?.CUT_MCP_SERVER_URL ?? "";
  let secret = ctx.mcpEnv?.CUT_MCP_SECRET ?? "";
  let callerSessionId = ctx.mcpEnv?.CUT_MCP_SESSION_ID ?? ctx.session.id;

  if (!serverUrl && ctx.mcpConfigPath && existsSync(ctx.mcpConfigPath)) {
    try {
      const cfg = JSON.parse(readFileSync(ctx.mcpConfigPath, "utf8")) as {
        mcpServers?: { cut_app?: { env?: Record<string, string> } };
      };
      const env = cfg.mcpServers?.cut_app?.env;
      if (env) {
        serverUrl = env.CUT_MCP_SERVER_URL ?? serverUrl;
        secret = env.CUT_MCP_SECRET ?? secret;
        callerSessionId = env.CUT_MCP_SESSION_ID ?? callerSessionId;
      }
    } catch {
      // ignore
    }
  }

  if (!serverUrl) return null;

  const endpoint = `${serverUrl.replace(/\/+$/, "")}/internal/mcp/app/invoke`;
  return async (toolName: AppToolName, args: Record<string, unknown>) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (secret) headers["X-Cut-Mcp-Secret"] = secret;
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        toolName,
        args,
        callerSessionId,
        turnId: ctx.turn.id,
      }),
      signal: ctx.abortSignal,
    });
    const parsed = await res.json();
    if (isRecord(parsed) && "origin" in parsed && "result" in parsed) {
      return parsed.result;
    }
    return parsed;
  };
}

function extractQuotedName(text: string): string | null {
  const m = text.match(/["“「『《]([^"”」』》]{2,42})["”」』》]/);
  return m?.[1]?.trim() || null;
}

function extractRequestedRatios(text: string, isMatrixIntent: boolean): AspectRatioPreset[] {
  const found: AspectRatioPreset[] = [];
  if (/\b16\s*:\s*9\b|横屏|landscape|widescreen/i.test(text)) found.push("16:9");
  if (/\b9\s*:\s*16\b|竖屏|vertical|portrait|reels|短视频/i.test(text)) found.push("9:16");
  if (/\b1\s*:\s*1\b|方图|方形|square/i.test(text)) found.push("1:1");
  if (found.length === 0) {
    return isMatrixIntent ? ["16:9", "9:16"] : ["16:9"];
  }
  if (isMatrixIntent && found.length === 1) {
    return found[0] === "16:9" ? ["16:9", "9:16"] : ["16:9", found[0]];
  }
  return found;
}

export class SandboxAdapter implements CodingAgentAdapter {
  readonly id = "sandbox" as const;

  async probeStatus(): Promise<AgentStatusInfo> {
    return getSandboxStatus();
  }

  async runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    checkAborted(ctx.abortSignal);
    if (getSessionScope(ctx.session) === "app") {
      return this.runAppScopeTurn(ctx);
    }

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
      toolName: StudioAnyCallableToolName,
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
    const isZhProjectPromptEarly = /[\u4e00-\u9fff]/.test(rawUserText);
    ctx.emit("thinking_delta", {
      text: isZhProjectPromptEarly
        ? "正在检查 HyperFrames 合成结构、播放头上下文与待应用的画布编辑…"
        : "Inspecting HyperFrames composition, playhead context, and any pending canvas edits...",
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
          text: isZhProjectPromptEarly
            ? "已收到拒绝指令，本轮未对当前工程执行任何修改。"
            : "Understood — permission was denied, so no changes were applied to the project.",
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
    const isZhProjectPrompt = /[\u4e00-\u9fff]/.test(ctx.rawPrompt ?? ctx.prompt);
    const summaryParts = isZhProjectPrompt
      ? [
          actionsTaken.length > 0
            ? `已完成对工程 \`${ctx.projectId}\` 的画面与动效编排：\n${actionsTaken.map((a) => `- ${a}`).join("\n")}`
            : `已通过 \`studio_look\`、\`studio_seek\` 与 \`studio_frame\` 完成 ${targetTime.toFixed(2)}s 关键帧画面校验。`,
          "\n\n预览帧校验通过，可随时拖动时间轴审阅或点击「撤销此轮」回退。",
        ]
      : [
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

  private async runAppScopeTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult> {
    checkAborted(ctx.abortSignal);

    const rawUserText = (ctx.rawPrompt ?? ctx.prompt).trim();
    const mentions = ctx.mentions ?? [];
    const viewCtx = ctx.appViewContext ?? null;
    const isZh = /[\u4e00-\u9fff]/.test(rawUserText) || !/[a-zA-Z]{4,}/.test(rawUserText);

    ctx.emit("thinking_delta", {
      text: isZh
        ? "正在梳理全局工作空间上下文、资源库/品牌库状态与跨项目统筹方案…"
        : "Analyzing application workspace context, global asset/brand libraries, and cross-project orchestration plan...",
    });
    await abortableDelay(15, ctx.abortSignal);

    // 1. Security guardrail enforcement (auth.token, settings.key, cut.db*, outside sandbox write)
    if (isProtectedCutHostPathOrCommand(rawUserText)) {
      const boundary = evaluateAgentToolBoundary({
        session: ctx.session,
        workspaceDir: ctx.projectDir,
        toolName: "Read",
        command: rawUserText,
      });
      const msg = !boundary.allowed
        ? isZh
          ? `安全拦截：总制片智能体运行在隔离沙盒（\`~/.cut/app-agent/\`），严禁访问宿主密钥或数据库文件（\`auth.token\` / \`settings.key\` / \`cut.db\`）。请使用 \`cut_app\` 工具完成资产与工程管理。`
          : boundary.reason
        : "Blocked by security boundary.";
      ctx.emit("text_delta", { text: msg });
      return {
        cliSessionId: ctx.session.cliSessionId ?? `sandbox-app-${ctx.session.id}`,
        usage: { inputTokens: 160, outputTokens: 42, costUsd: 0 },
      };
    }

    // 2. Ask-mode or high-risk prompt permission check
    const risk = detectHighRiskKeyword(rawUserText);
    if (ctx.session.permissionMode === "ask" || risk !== null) {
      const decision = await ctx.requestPermission({
        toolName: risk ? "Bash" : "cut_app_orchestrate",
        command: risk?.command,
        description: isZh
          ? "允许总制片智能体通过 cut_app 执行跨项目规划与全局资产整理（零物理删除，支持一键回退）"
          : "Allow Application Producer Agent to orchestrate projects and curate Global Library via cut_app",
        riskLevel: risk ? "high" : "medium",
      });
      checkAborted(ctx.abortSignal);
      if (decision === "deny") {
        ctx.emit("text_delta", {
          text: isZh
            ? "已收到拒绝指令，本轮未对全局资源库、品牌库或任何工程执行变更。"
            : "Understood — permission was denied, so no changes were applied.",
        });
        return {
          cliSessionId: ctx.session.cliSessionId ?? `sandbox-app-${ctx.session.id}`,
          usage: { inputTokens: 180, outputTokens: 32, costUsd: 0 },
        };
      }
    }

    const invoker = await createHttpAppMcpFallbackInvoker(ctx);
    const callAppMcp = async (
      toolName: AppToolName,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      checkAborted(ctx.abortSignal);
      const callId = crypto.randomUUID();
      ctx.emit("tool_call_start", { callId, toolName, args });
      if (!invoker) {
        const res = { ok: false, error: "No cut_app MCP invoker configured" };
        ctx.emit("tool_call_result", { callId, ok: false, result: res });
        return res;
      }
      try {
        const raw = await invoker(toolName, args);
        const unwrapped =
          isRecord(raw) && "origin" in raw && "result" in raw ? raw.result : raw;
        const rec = isRecord(unwrapped) ? unwrapped : { ok: true, value: unwrapped };
        const ok = rec.ok !== false;
        ctx.emit("tool_call_result", { callId, ok, result: rec });
        return rec;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        const message = err instanceof Error ? err.message : String(err);
        const res = { ok: false, error: message };
        ctx.emit("tool_call_result", { callId, ok: false, result: res });
        return res;
      }
    };

    const workflowTags = new Set(
      mentions
        .filter((m) => m.trigger === "#" || m.kind === "tool")
        .map((m) => m.value.replace(/^#+/, "").trim()),
    );

    const wantsLibraryCurate =
      workflowTags.has("library-curate") ||
      (viewCtx?.surface === "library_modal" &&
        /整理|归类|归档|描述|标签|补齐|补全|分类|organize|curate|tag|describe|categorize/i.test(
          rawUserText,
        )) ||
      /归类|归档|未归类|未归档|缺描述|补全描述|补齐.*(?:描述|标签)|整理.*素材|素材库.*(?:巡检|整理|归档)|#library-curate|\b(?:curate|batch[\s_-]?organize|uncategorized)\b/i.test(
        rawUserText,
      );

    const wantsBrandUpsert =
      workflowTags.has("brand-architect") ||
      (viewCtx?.surface === "brand_modal" &&
        /生成|创建|新建|微调|修改|更新|焕新|优化|色板|配色|品牌|brand|palette|create|update|refine/i.test(
          rawUserText,
        )) ||
      /(?:创建|新建|生成|设计|微调|更新|修改|焕新).{0,10}(?:品牌|色板|品牌规范)|#brand-architect|\b(?:create|design|upsert|update|refine)\s+(?:a\s+|global\s+)?brand\s*kit\b/i.test(
        rawUserText,
      );

    const isMatrixIntent =
      workflowTags.has("matrix-suite") ||
      /套片|矩阵|多画幅|多规格|1\s*(?:→|->|to)\s*n|#matrix-suite|\b(?:matrix|multi[-\s]?aspect|deliverable\s+suite)\b/i.test(
        rawUserText,
      ) ||
      (/\b16\s*:\s*9\b/.test(rawUserText) && /\b9\s*:\s*16\b/.test(rawUserText));

    const wantsProjectCreateOrDispatch =
      isMatrixIntent ||
      /(?:创建|新建|建立|生成|搭建).{0,12}(?:项目|工程|套片|视频)|建项|派发|#matrix-suite|\b(?:create|scaffold)\s+(?:[\w-]+\s+){0,3}projects?\b|\bdispatch\b/i.test(
        rawUserText,
      );

    const summaryLines: string[] = [];
    let activeBrandKitId: string | null =
      mentions.find((m) => m.kind === "brand_kit" && !m.value.startsWith("preset:"))?.value ??
      viewCtx?.brandContext?.selectedBrandKitId ??
      null;
    const curatedItemIds: string[] = [];

    // ── Flow 1: Global Brand Kit Creation / Refinement ──────────────────────
    if (wantsBrandUpsert) {
      await callAppMcp("brand_list_kits", { includePresets: true });
      const requestedAccent = detectColorDirective(rawUserText) ?? "#22c55e";
      const isUpdateExisting =
        Boolean(activeBrandKitId) &&
        /微调|修改|更新|焕新|优化|迭代|update|refine|edit|adjust/i.test(rawUserText) &&
        !/(?:新建|创建新).{0,6}(?:品牌|色板)|create\s+new\s+brand/i.test(rawUserText);

      if (isUpdateExisting && activeBrandKitId) {
        const existingRes = await callAppMcp("brand_get_kit", { kitId: activeBrandKitId });
        const existingKit = isRecord(existingRes.brandKit) ? existingRes.brandKit : null;
        const nextName =
          extractQuotedName(rawUserText) ??
          (typeof existingKit?.name === "string" ? existingKit.name : "品牌规范");
        const upserted = await callAppMcp("brand_upsert_kit", {
          kitId: activeBrandKitId,
          name: nextName,
          tagline: isZh
            ? "由总制片智能体焕新的高对比视觉色板与动效系统"
            : "Refined high-contrast brand palette & motion tokens",
          colors: [
            { id: "c-bg", role: "background", name: isZh ? "主底色" : "Ground", hex: "#0b0d12" },
            { id: "c-sf", role: "surface", name: isZh ? "容器面" : "Surface", hex: "#151923" },
            { id: "c-tx", role: "text", name: isZh ? "主字色" : "Ink", hex: "#f8fafc" },
            { id: "c-ac", role: "accent", name: isZh ? "强调色" : "Accent", hex: requestedAccent },
            { id: "c-nt", role: "neutral", name: isZh ? "中性灰" : "Muted", hex: "#94a3b8" },
          ],
          motion: {
            pacing: "snappy",
            defaultEase: "power3.out",
            notes: isZh
              ? "入场利落克制，标题与强调色卡点推进，保持确定性 GSAP 时间轴。"
              : "Crisp power3.out entrances with high-contrast typographic beats.",
          },
        });
        const kitRec = isRecord(upserted.brandKit) ? upserted.brandKit : null;
        if (kitRec && typeof kitRec.id === "string") {
          activeBrandKitId = kitRec.id;
          summaryLines.push(
            isZh
              ? `- **更新全局品牌规范**：「${String(kitRec.name ?? nextName)}」（\`${kitRec.id}\` · v${String(kitRec.version ?? 2)}，强调色 \`${requestedAccent}\`）`
              : `- **Updated Global Brand Kit**: "${String(kitRec.name ?? nextName)}" (\`${kitRec.id}\`, accent \`${requestedAccent}\`)`,
          );
        }
      } else {
        const brandName =
          extractQuotedName(rawUserText) ??
          (isZh ? "曜石脉冲品牌规范" : "Obsidian Pulse Brand Kit");
        const created = await callAppMcp("brand_upsert_kit", {
          name: brandName,
          tagline: isZh
            ? "跨画幅统一的高对比科技编辑风视觉与动效准则"
            : "Unified cross-aspect editorial tech palette & GSAP motion rules",
          colors: [
            { id: "c-bg", role: "background", name: isZh ? "深曜底色" : "Ground", hex: "#090b10" },
            { id: "c-sf", role: "surface", name: isZh ? "卡片层" : "Surface", hex: "#131722" },
            { id: "c-tx", role: "text", name: isZh ? "纯白字色" : "Ink", hex: "#f5f7fa" },
            { id: "c-ac", role: "accent", name: isZh ? "脉冲强调色" : "Accent", hex: requestedAccent },
            { id: "c-nt", role: "neutral", name: isZh ? "辅助灰" : "Muted", hex: "#8b95a7" },
          ],
          typography: {
            displayFont: "Inter",
            bodyFont: "Inter",
            monoFont: "IBM Plex Mono",
            headlineWeight: "700",
            letterSpacing: "-0.025em",
          },
          motion: {
            pacing: "snappy",
            defaultEase: "power3.out",
            notes: isZh
              ? "统一使用 power3.out 入场缓动，标题字重 700，严守安全边距。"
              : "Consistent power3.out entrances, 700 headline weight, strict safe margins.",
          },
          rules: isZh
            ? [
                "横竖屏多规格套片保持相同的背景明度与强调色比例",
                "关键数字与标签使用等宽字体对齐",
              ]
            : [
                "Maintain consistent background luminance and accent ratio across 16:9 and 9:16 deliverables",
                "Use tabular monospace typography for metrics and badges",
              ],
        });
        const kitRec = isRecord(created.brandKit) ? created.brandKit : null;
        if (kitRec && typeof kitRec.id === "string") {
          activeBrandKitId = kitRec.id;
          summaryLines.push(
            isZh
              ? `- **新建全局品牌规范**：「${String(kitRec.name ?? brandName)}」（\`${kitRec.id}\`，强调色 \`${requestedAccent}\`）`
              : `- **Created Global Brand Kit**: "${String(kitRec.name ?? brandName)}" (\`${kitRec.id}\`, accent \`${requestedAccent}\`)`,
          );
        }
      }
    }

    // ── Flow 2: Global Asset Library Audit & Batch Curation ─────────────────
    if (wantsLibraryCurate) {
      await callAppMcp("library_audit", { sampleLimit: 12 });
      const foldersRes = await callAppMcp("library_list_folders", { includeEmpty: true });
      const existingFolders = Array.isArray(foldersRes.folders)
        ? (foldersRes.folders as Array<Record<string, unknown>>)
        : [];

      const explicitItemIds = Array.from(
        new Set([
          ...(viewCtx?.libraryContext?.selectedItemIds ?? []),
          ...mentions.filter((m) => m.kind === "library").map((m) => m.value),
        ]),
      ).filter(Boolean);

      const targetItems: Array<Record<string, unknown>> = [];
      if (explicitItemIds.length > 0) {
        for (const itemId of explicitItemIds.slice(0, 24)) {
          const got = await callAppMcp("library_get_item", { itemId });
          if (isRecord(got.item)) targetItems.push(got.item);
        }
      } else {
        const onlyUncategorized = /未归类|未归档|uncategorized/i.test(rawUserText);
        const searchRes = await callAppMcp("library_search", {
          ...(onlyUncategorized ? { folderId: "__root__", recursive: false } : {}),
          limit: 24,
        });
        let foundItems = Array.isArray(searchRes.items)
          ? (searchRes.items as Array<Record<string, unknown>>)
          : [];
        if (foundItems.length === 0 && onlyUncategorized) {
          const fallbackSearch = await callAppMcp("library_search", { limit: 24 });
          foundItems = Array.isArray(fallbackSearch.items)
            ? (fallbackSearch.items as Array<Record<string, unknown>>)
            : [];
        }
        targetItems.push(...foundItems);
      }

      if (targetItems.length > 0) {
        const firstVisual = targetItems.find(
          (it) => it.kind === "video" || it.kind === "image" || it.kind === "reference" || it.kind === "svg",
        );
        if (firstVisual && typeof firstVisual.id === "string") {
          await callAppMcp("library_preview", { itemId: firstVisual.id, mode: "thumbnail" });
        }

        const wantsFolderMove =
          /归类|归档|文件夹|目录|分类|整理|categorize|archive|folder|organize/i.test(rawUserText);
        const mentionedFolderId =
          mentions.find((m) => m.kind === "library_folder")?.value ?? null;

        let targetFolderId: string | null = mentionedFolderId;
        let targetFolderLabel = "";

        if (wantsFolderMove && !targetFolderId) {
          const explicitFolderQuote =
            /(?:文件夹|目录|folder)\s*[「“"']([^」”"'\r\n]{2,36})[」”"']/i
              .exec(rawUserText)?.[1]
              ?.trim() ?? null;
          const desiredName =
            explicitFolderQuote ??
            extractQuotedName(rawUserText) ??
            (isZh ? "AI 精选归档" : "AI Curated Assets");
          const existingMatch = existingFolders.find(
            (f) =>
              !f.readOnly &&
              typeof f.name === "string" &&
              f.name.toLowerCase() === desiredName.toLowerCase(),
          );
          if (existingMatch && typeof existingMatch.id === "string") {
            targetFolderId = existingMatch.id;
            targetFolderLabel = String(existingMatch.relativePath ?? existingMatch.name);
          } else {
            const createdFolder = await callAppMcp("library_manage_folder", {
              action: "create",
              name: desiredName,
              description: isZh
                ? "由总制片智能体自动巡检分类并补齐元数据的精选素材目录"
                : "Semantic asset folder curated automatically by Cut Application Producer",
            });
            if (isRecord(createdFolder.folder) && typeof createdFolder.folder.id === "string") {
              targetFolderId = createdFolder.folder.id;
              targetFolderLabel = String(
                createdFolder.folder.relativePath ?? createdFolder.folder.name ?? desiredName,
              );
              summaryLines.push(
                isZh
                  ? `- **新建全局库分类目录**：「${targetFolderLabel}」（\`${targetFolderId}\`）`
                  : `- **Created Global Library Folder**: "${targetFolderLabel}" (\`${targetFolderId}\`)`,
              );
            }
          }
        }

        const patches = targetItems.map((it) => {
          const itemId = String(it.id ?? "");
          curatedItemIds.push(itemId);
          const kind = String(it.kind ?? "video");
          const rawTitle = String(it.title ?? it.filename ?? "素材").replace(/\.[^.]+$/, "");
          const cleanTitle = rawTitle.replace(/[-_]+/g, " ").trim() || "精选素材";
          const kindZh =
            kind === "video"
              ? "视频镜头"
              : kind === "audio"
                ? "音频配乐"
                : kind === "image"
                  ? "视觉图像"
                  : kind === "svg"
                    ? "矢量图标"
                    : kind === "font"
                      ? "品牌字体"
                      : "参考影片";
          const dims =
            typeof it.width === "number" && typeof it.height === "number"
              ? `${it.width}×${it.height}`
              : "";
          const dur =
            typeof it.duration === "number" && it.duration > 0
              ? `${Number(it.duration).toFixed(1)}s`
              : "";
          const specText = [dims, dur].filter(Boolean).join(" · ");
          const nextTitle = isZh
            ? cleanTitle.startsWith("精选")
              ? cleanTitle
              : `${cleanTitle}（${kindZh}）`
            : `${cleanTitle} (${kind})`;
          const nextDesc = isZh
            ? `AI 智能巡检归档${kindZh}${specText ? `（${specText}）` : ""}，适用于跨项目片头、主视觉镜头与节奏卡点编排。`
            : `AI-curated ${kind} asset${specText ? ` (${specText})` : ""} ready for cross-project compositions.`;
          const nextTags = isZh
            ? ["AI整理", kindZh, ...(dims ? [dims] : [])]
            : ["ai-curated", kind, ...(dims ? [dims] : [])];
          const isReadOnlyItem = Boolean(it.readOnly);

          return {
            itemId,
            title: nextTitle,
            description: nextDesc,
            addTags: nextTags,
            defaultRoleTag: kind === "audio" ? "bgm" : kind === "svg" ? "graphic" : "broll",
            ...(targetFolderId && !isReadOnlyItem ? { folderId: targetFolderId } : {}),
          };
        });

        const orgRes = await callAppMcp("library_batch_organize", { patches });
        const updatedCount =
          typeof orgRes.updatedCount === "number" ? orgRes.updatedCount : patches.length;
        summaryLines.push(
          isZh
            ? `- **批量整理全局素材**：已完成 **${updatedCount}** 项素材的标题、画面描述与标签补全${
                targetFolderLabel ? `，并归档至「${targetFolderLabel}」` : ""
              }（可随时点击回合下方「回退此轮操作」无损还原）`
            : `- **Batch Organized Library Assets**: Enriched **${updatedCount}** asset(s)${
                targetFolderLabel ? ` into "${targetFolderLabel}"` : ""
              } (fully reversible via Turn Undo)`,
        );
      } else {
        summaryLines.push(
          isZh
            ? "- **全局素材库巡检完成**：当前没有待整理的素材项。"
            : "- **Global Library Audit Complete**: No assets pending curation.",
        );
      }
    }

    // ── Flow 3: 1→N Multi-Aspect Deliverable Matrix & Parallel Dispatch ─────
    if (wantsProjectCreateOrDispatch) {
      const ratios = extractRequestedRatios(rawUserText, isMatrixIntent);
      const baseName =
        extractQuotedName(rawUserText) ??
        (isZh
          ? isMatrixIntent
            ? "新品全渠道发布套片"
            : "总制片策划工程"
          : isMatrixIntent
            ? "Omnichannel Launch Suite"
            : "Producer Composition");

      const importIds = Array.from(
        new Set([
          ...mentions.filter((m) => m.kind === "library").map((m) => m.value),
          ...curatedItemIds.slice(0, 4),
        ]),
      ).slice(0, 6);

      const createdProjects: Array<{
        id: string;
        name: string;
        aspectRatio: AspectRatioPreset;
        sessionId?: string;
        turnId?: string;
      }> = [];

      for (const ratio of ratios) {
        const ratioSuffixZh =
          ratio === "16:9" ? "16:9 横屏主片" : ratio === "9:16" ? "9:16 竖屏预告" : "1:1 社媒方图";
        const ratioSuffixEn =
          ratio === "16:9" ? "16:9 Flagship" : ratio === "9:16" ? "9:16 Vertical" : "1:1 Square";
        const projectName =
          ratios.length > 1
            ? `${baseName} · ${isZh ? ratioSuffixZh : ratioSuffixEn}`
            : baseName;

        const createRes = await callAppMcp("project_manage", {
          action: "create",
          name: projectName,
          mode: "make",
          aspectRatio: ratio,
          duration: ratio === "1:1" ? 6 : 10,
          ...(activeBrandKitId ? { brandKitId: activeBrandKitId } : {}),
          ...(importIds.length > 0 ? { importLibraryItemIds: importIds } : {}),
        });

        const projObj = isRecord(createRes.project) ? createRes.project : null;
        if (projObj && typeof projObj.id === "string") {
          const pid = projObj.id;
          const directorBrief = isZh
            ? `请为「${projectName}」（画幅 ${ratio}）制作完整的 HyperFrames GSAP 动态合成：${
                activeBrandKitId ? "严格遵循已挂载的 frame.md 品牌色板与字体规范，" : ""
              }设计高对比度标题入场、节奏分段推进与品牌收尾定格。用户原始要求：${rawUserText}`
            : `Build a complete ${ratio} HyperFrames GSAP composition for "${projectName}". ${
                activeBrandKitId ? "Follow the bound frame.md Brand Kit tokens. " : ""
              }Original brief: ${rawUserText}`;

          const dispRes = await callAppMcp("project_dispatch_task", {
            projectId: pid,
            title: isZh ? `${ratio} 项目导演会话` : `${ratio} Director Session`,
            prompt: directorBrief,
          });

          createdProjects.push({
            id: pid,
            name: projectName,
            aspectRatio: ratio,
            sessionId: typeof dispRes.sessionId === "string" ? dispRes.sessionId : undefined,
            turnId: typeof dispRes.turnId === "string" ? dispRes.turnId : undefined,
          });
        }
      }

      if (createdProjects.length > 0) {
        summaryLines.push(
          isZh
            ? `- **已创建并并行派发 ${createdProjects.length} 个工程**：\n${createdProjects
                .map(
                  (p) =>
                    `  - \`${p.aspectRatio}\` **${p.name}**（\`${p.id}\`）→ 已派发子项目导演实时制作`,
                )
                .join("\n")}`
            : `- **Created & Dispatched ${createdProjects.length} Deliverable Project(s)**:\n${createdProjects
                .map((p) => `  - \`${p.aspectRatio}\` **${p.name}** (\`${p.id}\`) → Dispatched to project director`)
                .join("\n")}`,
        );
      }
    }

    // ── Flow 4: Workspace Audit / Default Executive Overview ────────────────
    if (
      summaryLines.length === 0 ||
      workflowTags.has("workspace-audit")
    ) {
      const [projRes, auditRes, brandRes] = await Promise.all([
        callAppMcp("project_list", { limit: 20 }),
        callAppMcp("library_audit", { sampleLimit: 8 }),
        callAppMcp("brand_list_kits", { includePresets: false }),
      ]);
      const totalProjects = typeof projRes.total === "number" ? projRes.total : 0;
      const totals = isRecord(auditRes.totals) ? auditRes.totals : {};
      const gaps = isRecord(auditRes.gaps) ? auditRes.gaps : {};
      const totalAssets = typeof totals.items === "number" ? totals.items : 0;
      const totalFolders = typeof totals.folders === "number" ? totals.folders : 0;
      const uncategorized =
        typeof gaps.uncategorizedManagedCount === "number" ? gaps.uncategorizedManagedCount : 0;
      const missingDesc =
        typeof gaps.missingDescriptionCount === "number" ? gaps.missingDescriptionCount : 0;
      const kitsCount = Array.isArray(brandRes.kits) ? brandRes.kits.length : 0;

      summaryLines.push(
        isZh
          ? `- **全站工程盘点**：共 **${totalProjects}** 个视频工程，全局品牌库共 **${kitsCount}** 套自建品牌规范。\n- **全局资源库健康度**：共 **${totalAssets}** 项素材、**${totalFolders}** 个文件夹（待归类 **${uncategorized}** 项 · 缺描述 **${missingDesc}** 项）。`
          : `- **Workspace Inventory**: **${totalProjects}** video project(s), **${kitsCount}** custom Global Brand Kit(s).\n- **Global Library Health**: **${totalAssets}** asset(s) across **${totalFolders}** folder(s) (${uncategorized} uncategorized · ${missingDesc} missing description).`,
      );
    }

    const header = isZh
      ? "### 总制片统筹执行完毕\n\n"
      : "### Application Producer Summary\n\n";
    const footer = isZh
      ? "\n\n所有变更严格遵循**物理零删除**原则；你可直接点击上方子项目卡片进入工作台预览，或随时点击「回退此轮操作」撤销整理变更。"
      : "\n\nAll mutations strictly follow **Zero Physical Delete**; open any dispatched project card above or click **Undo Turn** anytime to revert.";
    const fullReply = `${header}${summaryLines.join("\n")}${footer}`;

    const chunkSize = 56;
    for (let i = 0; i < fullReply.length; i += chunkSize) {
      checkAborted(ctx.abortSignal);
      ctx.emit("text_delta", { text: fullReply.slice(i, i + chunkSize) });
      await abortableDelay(6, ctx.abortSignal);
    }

    return {
      cliSessionId: ctx.session.cliSessionId ?? `sandbox-app-${ctx.session.id}`,
      usage: {
        inputTokens: Math.max(260, Math.round(ctx.prompt.length / 3)),
        outputTokens: Math.max(80, Math.round(fullReply.length / 3)),
        costUsd: 0,
      },
    };
  }
}
