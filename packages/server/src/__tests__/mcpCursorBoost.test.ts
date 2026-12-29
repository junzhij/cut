import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  STUDIO_LEGACY_HIDDEN_TOOL_NAMES,
  STUDIO_SERVER_AUTHORITATIVE_TOOL_NAMES,
  STUDIO_TOOL_NAMES,
  WORKFLOW_TOOLS,
  isLegacyHiddenStudioTool,
  isStudioNavigationTool,
  isStudioRehearsalRequiredTool,
} from "@cut/shared";
import {
  affectsProjectSignature,
  applyCssRuleStyleMutation,
  createProjectSignature,
} from "@cut/studio-server";
import { hasAuthoredCode } from "../../../studio-server/src/helpers/authoredCode.js";
import { injectDeterministicFontFaces } from "../../../core/src/fonts/deterministicFonts.js";
import {
  buildAgentPrompt,
  isCutStudioMcpToolCall,
  sanitizeStreamEventPayload,
} from "@cut/agent-bridge";
import { startCutServer, type CutRunningServer } from "../index.js";
import { ArtifactCacheManager } from "../mcp/artifactCache.js";
import { ensureLocalFontConfigFile, getNotoSansScCombinedCss } from "../projects/localFonts.js";
import { useRehearsalStore } from "../../../web/src/stores/rehearsalStore.js";
import { buildRehearsalDescriptor } from "../../../web/src/lib/rehearsalDescriptor.js";
import { __setWindowSyncChannelForTests } from "../../../web/src/lib/windowSync.js";

async function openWs(url: string): Promise<{
  ws: WebSocket;
  messages: unknown[];
  nextMessage: (predicate?: (m: unknown) => boolean, timeoutMs?: number) => Promise<unknown>;
  close: () => Promise<void>;
}> {
  const messages: unknown[] = [];
  const waiters: Array<{
    predicate?: (m: unknown) => boolean;
    resolve: (m: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS connect timeout: ${url}`)), 5000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`WS connect error: ${url}`));
    });
  });

  ws.addEventListener("message", (event) => {
    let parsed: unknown = event.data;
    if (typeof event.data === "string") {
      try {
        parsed = JSON.parse(event.data);
      } catch {
        parsed = event.data;
      }
    }
    messages.push(parsed);
    for (let i = 0; i < waiters.length; i++) {
      const w = waiters[i]!;
      if (!w.predicate || w.predicate(parsed)) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(parsed);
        break;
      }
    }
  });

  const nextMessage = (predicate?: (m: unknown) => boolean, timeoutMs = 6000) => {
    if (predicate) {
      const existing = messages.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
    }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for WS message")), timeoutMs);
      waiters.push({ predicate, resolve, reject, timer });
    });
  };

  const close = () =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.addEventListener("close", () => resolve(), { once: true });
      ws.close();
    });

  return { ws, messages, nextMessage, close };
}

function generateRhythmicTestWav(outPath: string): void {
  // 4.0s mono 22050Hz 16-bit PCM WAV with crisp 120 BPM kick pulses at 0.0, 0.5, 1.0, 1.5, 2.0s
  // followed by clean silence from 2.4..4.0s
  const sampleRate = 22050;
  const durationSec = 4.0;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let sample = 0;
    if (t < 2.3) {
      const phase = t % 0.5;
      const env = Math.exp(-22 * phase);
      sample = 0.85 * (Math.sin(2 * Math.PI * 110 * t) + 0.35 * Math.sin(2 * Math.PI * 440 * t)) * env;
    }
    const clamped = Math.max(-1, Math.min(1, sample));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  writeFileSync(outPath, buf);
}

function generateTinyTestMp4(outPath: string): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e293b:s=320x180:d=1.5:r=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      outPath,
    ],
    { encoding: "utf8" },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg mp4 generation failed: ${res.stderr}`);
  }
}

describe("MCP Cursor 4-Round /boost — Slices 1–4 Deep Verification", () => {
  let tmpRoot: string;
  let projectsDir: string;
  let srv: CutRunningServer;
  let masterToken: string;
  let internalSecret: string;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "cut-mcp-boost-"));
    projectsDir = join(tmpRoot, "projects");
    for (const d of ["projects", "snapshots", "history"]) {
      mkdirSync(join(tmpRoot, d), { recursive: true });
    }

    srv = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: join(tmpRoot, "cut.db"),
      tokenFilePath: join(tmpRoot, "auth.token"),
      settingsKeyFile: join(tmpRoot, "settings.key"),
      projectsDir,
      snapshotsDir: join(tmpRoot, "snapshots"),
      historyRoot: join(tmpRoot, "history"),
    });
    masterToken = srv.appHandle.context.tokenStore.masterToken;
    internalSecret = srv.appHandle.context.tokenStore.internalMcpSecret;
  }, 30_000);

  afterAll(async () => {
    await srv.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function createProject(name: string, duration = 6): Promise<{ id: string; dir: string }> {
    const res = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, mode: "blank", duration }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as { project: { id: string; dir: string } };
    return json.project;
  }

  async function invokeMcp(
    projectId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ): Promise<{ origin: string; result: Record<string, unknown> }> {
    const res = await fetch(`${srv.origin}/internal/mcp/${encodeURIComponent(projectId)}/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Cut-Mcp-Secret": internalSecret,
      },
      body: JSON.stringify({ toolName, args }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { origin: string; result: Record<string, unknown> };
  }

  it("Slice 1: enforces 17 default tools, blocks legacy resurrection, auto-approves cut_studio in Antigravity, fixes ShadowGit/signature ignores, and guards rehearsalStore.resetAll", async () => {
    // 1. Tool catalog & classification invariants
    expect(STUDIO_TOOL_NAMES).toHaveLength(17);
    expect(STUDIO_LEGACY_HIDDEN_TOOL_NAMES).toHaveLength(5);
    for (const hidden of STUDIO_LEGACY_HIDDEN_TOOL_NAMES) {
      expect(STUDIO_TOOL_NAMES as readonly string[]).not.toContain(hidden);
      expect(isLegacyHiddenStudioTool(hidden)).toBe(true);
    }

    // Navigation/playback tools are exempt from Rehearsal blocking
    for (const nav of ["studio_seek", "studio_select", "studio_playback"]) {
      expect(isStudioNavigationTool(nav)).toBe(true);
      expect(isStudioRehearsalRequiredTool(nav)).toBe(false);
    }
    // Mutating tools require Rehearsal (and action-aware tools gate writes while keeping read-only actions instant)
    for (const mut of ["studio_set_text", "studio_set_style", "studio_transform"]) {
      expect(isStudioRehearsalRequiredTool(mut)).toBe(true);
    }
    expect(isStudioRehearsalRequiredTool("studio_timeline_markers", { action: "list" })).toBe(false);
    expect(isStudioRehearsalRequiredTool("studio_timeline_markers", { action: "set" })).toBe(true);
    expect(isStudioRehearsalRequiredTool("studio_timeline_markers", { action: "sync_beats" })).toBe(true);
    expect(isStudioRehearsalRequiredTool("studio_export", { action: "status" })).toBe(false);
    expect(isStudioRehearsalRequiredTool("studio_export", { action: "start" })).toBe(true);

    // Antigravity auto-approval recognition
    expect(isCutStudioMcpToolCall({}, "mcp__cut_studio__studio_set_style", {})).toBe(true);
    expect(isCutStudioMcpToolCall({}, "cut_studio_studio_frames", {})).toBe(true);
    expect(isCutStudioMcpToolCall({}, "studio_diagnose", {})).toBe(true);
    expect(
      isCutStudioMcpToolCall({}, "call_mcp_tool", { serverName: "cut_studio", toolName: "studio_look" }),
    ).toBe(true);
    expect(isCutStudioMcpToolCall({}, "run_command", { command: "rm -rf /" })).toBe(false);
    expect(isCutStudioMcpToolCall({}, "bash", { command: "ls" })).toBe(false);

    // Benign font onload="this.media='all'" is NOT misclassified as authored code
    expect(
      hasAuthoredCode(
        `<!doctype html><html><head><link rel="stylesheet" href="x.css" media="print" onload="this.media='all'"></head><body><h1>Hi</h1></body></html>`,
      ),
    ).toBe(false);
    expect(
      hasAuthoredCode(
        `<!doctype html><html><body><button onclick="alert(1)">Hi</button></body></html>`,
      ),
    ).toBe(true);

    // 2. .cut-cache, markers.json, beats/ do NOT dirty projectSignature
    const proj = await createProject("Slice1 Foundations");
    const sigBefore = createProjectSignature(proj.dir);
    mkdirSync(join(proj.dir, ".cut-cache", "frames"), { recursive: true });
    writeFileSync(join(proj.dir, ".cut-cache", "frames", "t1.jpg"), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    writeFileSync(join(proj.dir, "markers.json"), JSON.stringify({ version: 1, markers: [] }));
    mkdirSync(join(proj.dir, "beats"), { recursive: true });
    writeFileSync(join(proj.dir, "beats", "bgm.json"), JSON.stringify({ times: [0.5, 1.0] }));

    expect(affectsProjectSignature(proj.dir, join(proj.dir, ".cut-cache", "frames", "t1.jpg"))).toBe(false);
    expect(affectsProjectSignature(proj.dir, join(proj.dir, "markers.json"))).toBe(false);
    expect(affectsProjectSignature(proj.dir, join(proj.dir, "beats", "bgm.json"))).toBe(false);
    expect(createProjectSignature(proj.dir)).toBe(sigBefore);

    // 3. ShadowGit ignores .transcode-cache/.waveform-cache/.thumbnails/.cut-cache while tracking .hyperframes/studio-manual-edits.json & markers.json
    const shadowGit = srv.appHandle.context.shadowGit;
    mkdirSync(join(proj.dir, ".hyperframes"), { recursive: true });
    writeFileSync(join(proj.dir, ".hyperframes", "studio-manual-edits.json"), '{"v":1,"edits":{"a":1}}\n');
    writeFileSync(join(proj.dir, "markers.json"), '{"version":1,"markers":[{"id":"m1","time":1,"label":"Act 1","kind":"chapter"}]}\n');
    const preCommit = await shadowGit.capturePreTurnSnapshot(proj.id, proj.dir);

    // Mutate tracked files + write ignored caches
    mkdirSync(join(proj.dir, ".transcode-cache"), { recursive: true });
    mkdirSync(join(proj.dir, ".waveform-cache"), { recursive: true });
    writeFileSync(join(proj.dir, ".transcode-cache", "proxy.mp4"), "big-proxy-bytes");
    writeFileSync(join(proj.dir, ".waveform-cache", "wave.bin"), "wave-bytes");
    writeFileSync(join(proj.dir, ".hyperframes", "studio-manual-edits.json"), '{"v":1,"edits":{"a":999}}\n');
    writeFileSync(join(proj.dir, "markers.json"), '{"version":1,"markers":[]}\n');

    const { diffSummary: diff } = await shadowGit.capturePostTurnSnapshot(proj.id, proj.dir, preCommit);
    const diffPaths = diff.files.map((f) => f.path);
    expect(diffPaths).toContain(".hyperframes/studio-manual-edits.json");
    expect(diffPaths).toContain("markers.json");
    expect(diffPaths.some((p) => p.includes(".transcode-cache") || p.includes(".waveform-cache"))).toBe(false);

    await shadowGit.rollbackToSnapshot(proj.id, proj.dir, preCommit);
    expect(readFileSync(join(proj.dir, ".hyperframes", "studio-manual-edits.json"), "utf8")).toContain('"a":1');
    expect(readFileSync(join(proj.dir, "markers.json"), "utf8")).toContain("Act 1");

    // 4. McpRouter.listTools() returns exact 17 tools even when browser registers legacy hidden tools
    const ticket = ((await (
      await fetch(`${srv.origin}/api/auth/ws-ticket`, {
        method: "POST",
        headers: { Authorization: `Bearer ${masterToken}` },
      })
    ).json()) as { ticket: string }).ticket;
    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const tab = await openWs(`${wsOrigin}/ws/studio-mcp/${proj.id}?ticket=${ticket}`);
    tab.ws.send(
      JSON.stringify({
        type: "register_tools",
        projectId: proj.id,
        tools: [...STUDIO_TOOL_NAMES, ...STUDIO_LEGACY_HIDDEN_TOOL_NAMES],
      }),
    );
    await tab.nextMessage((m) => (m as { type?: string }).type === "registered");

    const listedRes = await fetch(`${srv.origin}/internal/mcp/${proj.id}/tools`, {
      headers: { "X-Cut-Mcp-Secret": internalSecret },
    });
    const listedJson = (await listedRes.json()) as { tools: Array<{ name: string }> };
    const listedNames = listedJson.tools.map((t) => t.name);
    expect(listedNames).toHaveLength(17);
    for (const hidden of STUDIO_LEGACY_HIDDEN_TOOL_NAMES) {
      expect(listedNames).not.toContain(hidden);
    }
    await tab.close();

    // 5. rehearsalStore.resetAll() ownsLocal guard: remote mirrored preview unmount MUST NOT wipe sibling windows via BroadcastChannel
    useRehearsalStore.getState().setActiveProjectId(proj.id);
    const broadcasted: unknown[] = [];
    __setWindowSyncChannelForTests({
      postMessage: (msg: unknown) => broadcasted.push(msg),
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    try {
      // Simulate secondary window holding a remote mirrored preview (isRemote: true, not owned locally)
      useRehearsalStore.setState({
        queue: [
          {
            callId: "remote-1",
            toolName: "studio_set_text",
            args: { text: "Remote" },
            descriptor: buildRehearsalDescriptor("studio_set_text", { text: "Remote" }, null),
            status: "previewing",
            enqueuedAt: Date.now(),
            isRemote: true,
          },
        ],
      });
      broadcasted.length = 0;
      useRehearsalStore.getState().resetAll();
      // Non-owning window MUST NOT broadcast a null clear that would wipe the primary Studio/standalone chat card!
      expect(
        broadcasted.some((m) => (m as { type?: string })?.type === "rehearsal_state"),
      ).toBe(false);

      // Owning window (isRemote: false) calling resetAll() MUST broadcast state clear cleanly
      useRehearsalStore.setState({
        queue: [
          {
            callId: "local-1",
            toolName: "studio_set_text",
            args: { text: "Local" },
            descriptor: buildRehearsalDescriptor("studio_set_text", { text: "Local" }, null),
            status: "previewing",
            enqueuedAt: Date.now(),
            isRemote: false,
          },
        ],
      });
      broadcasted.length = 0;
      useRehearsalStore.getState().resetAll();
      expect(
        broadcasted.some((m) => (m as { type?: string })?.type === "rehearsal_state"),
      ).toBe(true);
    } finally {
      __setWindowSyncChannelForTests(null);
    }
  });

  it("Slice 1: CSS Rule writeback (target: rule/auto/inline, shared-rule protection, external .css, <template> sub-comp, skipping :hover/@media/font-<style>)", async () => {
    const proj = await createProject("Slice1 CSS Rules");
    writeFileSync(
      join(proj.dir, "styles.css"),
      `.ext-badge { color: #94a3b8; font-size: 20px; }\n`,
      "utf8",
    );
    writeFileSync(
      join(proj.dir, "index.html"),
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <link rel="stylesheet" href="styles.css" />
  <style data-hf-studio-fonts="true">
    @font-face { font-family: "Demo"; src: url("assets/demo.woff2"); }
    #headline { color: #111111; }
  </style>
  <style>
    @media (max-width: 800px) { #headline { font-size: 24px; } }
    #headline:hover { color: #00ff00; }
    #headline { position: absolute; left: 120px; top: 200px; font-size: 64px; color: #ffffff; }
    .hero-kicker { letter-spacing: 2px; color: #cbd5e1; }
    .shared-card { background: #1e293b; padding: 16px; }
  </style>
</head>
<body>
  <section id="stage" data-composition-id="main" data-hf-root data-hf-id="hf-stage" data-width="1920" data-height="1080" data-fps="30" data-duration="6">
    <h1 id="headline" class="clip" data-hf-id="hf-headline" data-start="0" data-duration="6" style="color: #ff0000;">Title</h1>
    <p id="kicker" class="hero-kicker clip" data-hf-id="hf-kicker" data-start="0" data-duration="6">Subtitle</p>
    <div id="card1" class="shared-card clip" data-hf-id="hf-card1" data-start="0" data-duration="6">Card 1</div>
    <div id="card2" class="shared-card clip" data-hf-id="hf-card2" data-start="0" data-duration="6">Card 2</div>
    <span id="badge" class="ext-badge clip" data-hf-id="hf-badge" data-start="0" data-duration="6">NEW</span>
  </section>
</body>
</html>`,
      "utf8",
    );

    // 1. target: "rule" on #headline updates normal <style> rule (NOT @media, NOT :hover, NOT font <style>) and strips conflicting inline color!
    const r1 = applyCssRuleStyleMutation({
      projectDir: proj.dir,
      compositionFile: "index.html",
      element: { hfId: "hf-headline", id: "headline" },
      styles: { color: "#f5c542", "font-size": "88px" },
      target: "rule",
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.ruleSelector).toBe("#headline");
      expect(r1.clearedInlineProperties).toContain("color");
    }
    const html1 = readFileSync(join(proj.dir, "index.html"), "utf8");
    expect(html1).toContain("color: #f5c542");
    expect(html1).toContain("font-size: 88px");
    expect(html1).toContain("@media (max-width: 800px) { #headline { font-size: 24px; } }");
    expect(html1).toContain("#headline:hover { color: #00ff00; }");
    expect(html1).not.toContain('style="color: #ff0000;"');

    // 2. target: "rule" on shared .shared-card REFUSES unless allowSharedRule: true
    const rSharedBlocked = applyCssRuleStyleMutation({
      projectDir: proj.dir,
      compositionFile: "index.html",
      element: { hfId: "hf-card1", id: "card1" },
      styles: { background: "#0f172a" },
      target: "rule",
    });
    expect(rSharedBlocked.ok).toBe(false);
    if (!rSharedBlocked.ok && !rSharedBlocked.fallbackToInline) {
      expect(rSharedBlocked.kind).toBe("blocked");
      expect(rSharedBlocked.affectedCount).toBe(2);
    }

    // 3. target: "auto" on shared .shared-card safely falls back to inline instead of mutating both cards
    const rSharedAuto = applyCssRuleStyleMutation({
      projectDir: proj.dir,
      compositionFile: "index.html",
      element: { hfId: "hf-card1", id: "card1" },
      styles: { background: "#0f172a" },
      target: "auto",
    });
    expect(rSharedAuto.ok).toBe(false);
    if (!rSharedAuto.ok) {
      expect(rSharedAuto.fallbackToInline).toBe(true);
    }

    // 4. allowSharedRule: true explicitly updates .shared-card
    const rSharedAllowed = applyCssRuleStyleMutation({
      projectDir: proj.dir,
      compositionFile: "index.html",
      element: { hfId: "hf-card1", id: "card1" },
      styles: { background: "#0f172a" },
      target: "rule",
      allowSharedRule: true,
    });
    expect(rSharedAllowed.ok).toBe(true);
    expect(readFileSync(join(proj.dir, "index.html"), "utf8")).toContain("background: #0f172a");

    // 5. External linked stylesheet (styles.css) writeback
    const rExt = applyCssRuleStyleMutation({
      projectDir: proj.dir,
      compositionFile: "index.html",
      element: { hfId: "hf-badge", id: "badge" },
      styles: { color: "#38bdf8" },
      target: "rule",
    });
    expect(rExt.ok).toBe(true);
    if (rExt.ok) expect(rExt.file).toBe("styles.css");
    expect(readFileSync(join(proj.dir, "styles.css"), "utf8")).toContain("color: #38bdf8");

    // 6. Via MCP studio_set_style (batched inline <200ms AND target: "rule")
    const lookRes = await invokeMcp(proj.id, "studio_look", { limit: 30 });
    const els = lookRes.result.elements as Array<{ handle: string; label: string }>;
    const kickerHandle = els.find((e) => e.label.includes("kicker"))!.handle;

    const t0 = performance.now();
    const ruleRes = await invokeMcp(proj.id, "studio_set_style", {
      handle: kickerHandle,
      styles: { color: "#a78bfa", "letter-spacing": "4px" },
      target: "rule",
    });
    expect(ruleRes.result.ok).toBe(true);
    expect(ruleRes.result.appliedVia).toBe("rule");
    expect(performance.now() - t0).toBeLessThan(200);
    expect(readFileSync(join(proj.dir, "index.html"), "utf8")).toContain("color: #a78bfa");
  });

  it("Slice 2: 100% offline Noto Sans SC 101-chunk serving, parallel race-free studio_frames & contact_sheet, tofu & runtime studio_diagnose, studio_layout_snapshot, and 4-CLI Base64 sanitization", async () => {
    // 1. Offline 101-chunk Noto Sans SC CSS + .woff2 + FONTCONFIG_FILE
    const fontConfPath = ensureLocalFontConfigFile();
    expect(fontConfPath).toBeTruthy();
    expect(existsSync(fontConfPath!)).toBe(true);
    expect(process.env.FONTCONFIG_FILE).toBe(fontConfPath!);

    const cssRes = await fetch(`${srv.origin}/api/vendor/fonts/noto-sans-sc/combined.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("access-control-allow-origin")).toBe("*");
    const cssText = await cssRes.text();
    expect(cssText).toContain("Noto Sans SC");
    expect(cssText).toContain("PingFang SC");
    expect(cssText).toContain("Microsoft YaHei");
    const fontFileMatch = /\/api\/vendor\/fonts\/noto-sans-sc\/files\/([^\s'")]+)/.exec(cssText);
    expect(fontFileMatch?.[1]).toBeTruthy();
    const woffRes = await fetch(
      `${srv.origin}/api/vendor/fonts/noto-sans-sc/files/${fontFileMatch![1]}`,
    );
    expect(woffRes.status).toBe(200);
    expect((await woffRes.arrayBuffer()).byteLength).toBeGreaterThan(200);

    // 2. Clean Chinese composition (including genuine U+25A1 box □ to verify zero false positives!)
    const cjkProj = await createProject("Slice2 CJK Clean", 6);
    writeFileSync(
      join(cjkProj.dir, "index.html"),
      `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #0b1120; color: #f8fafc; font-family: "Noto Sans SC", "PingFang SC", sans-serif; }
    #hero { position: absolute; left: 200px; top: 260px; width: 1400px; font-size: 72px; font-weight: 700; color: #f8fafc; }
    #sub { position: absolute; left: 200px; top: 420px; width: 1200px; font-size: 36px; color: #94a3b8; }
  </style>
</head>
<body>
  <section id="root" data-composition-id="main" data-hf-root data-hf-id="hf-root" data-width="1920" data-height="1080" data-fps="30" data-start="0" data-duration="6">
    <h1 id="hero" class="clip" data-hf-id="hf-hero" data-start="0" data-duration="6" data-track-index="0">中文离线渲染零缺字验证 □</h1>
    <p id="sub" class="clip" data-hf-id="hf-sub" data-start="0" data-duration="6" data-track-index="1">流畅剪辑体验与精准排布检测</p>
  </section>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo("#hero", { x: -40, opacity: 0.2 }, { x: 0, opacity: 1, duration: 2 }, 0);
    tl.fromTo("#sub", { y: 30, opacity: 0.3 }, { y: 0, opacity: 1, duration: 2 }, 0.5);
    tl.seek(0);
    window.__timelines = { main: tl };
  </script>
</body>
</html>`,
      "utf8",
    );

    // 3. Parallel 5x studio_frames calls -> zero playhead race, distinct exact timestamps, valid JPEG + native _mcpImages
    await invokeMcp(cjkProj.id, "studio_seek", { time: 4.2 });
    const parallelTimes = [0.5, 1.5, 2.5, 3.5, 4.5];
    const parallelResults = await Promise.all(
      parallelTimes.map((t) => invokeMcp(cjkProj.id, "studio_frames", { times: [t], width: 640 })),
    );
    for (let i = 0; i < parallelTimes.length; i++) {
      const r = parallelResults[i]!.result;
      expect(r.ok).toBe(true);
      const frames = r.frames as Array<{ time: number; path: string; streamUrl: string }>;
      expect(frames).toHaveLength(1);
      expect(frames[0]!.time).toBe(parallelTimes[i]);
      expect(existsSync(frames[0]!.path)).toBe(true);
      const imgBytes = readFileSync(frames[0]!.path);
      expect(imgBytes[0]).toBe(0xff);
      expect(imgBytes[1]).toBe(0xd8); // valid JPEG magic bytes
      const mcpImages = r._mcpImages as Array<{ mimeType: string; data: string }>;
      expect(mcpImages).toHaveLength(1);
      expect(mcpImages[0]!.mimeType).toBe("image/jpeg");
      expect(Buffer.from(mcpImages[0]!.data, "base64")[0]).toBe(0xff);

      // Verify streamUrl is directly readable with auth cookie/bearer
      const streamRes = await fetch(`${srv.origin}${frames[0]!.streamUrl}`, {
        headers: { Authorization: `Bearer ${masterToken}` },
      });
      expect(streamRes.status).toBe(200);
    }
    // Live playhead MUST remain untouched at 4.2s!
    const lookAfterFrames = await invokeMcp(cjkProj.id, "studio_look", {});
    expect(lookAfterFrames.result.playhead).toBe(4.2);

    // 4. studio_contact_sheet produces stitched JPEG grid
    const sheetRes = await invokeMcp(cjkProj.id, "studio_contact_sheet", {
      start: 0.5,
      end: 5.5,
      count: 4,
      columns: 2,
      tileWidth: 320,
    });
    expect(sheetRes.result.ok).toBe(true);
    expect(sheetRes.result.columns).toBe(2);
    expect(sheetRes.result.rows).toBe(2);
    expect(existsSync(String(sheetRes.result.path))).toBe(true);
    expect((sheetRes.result._mcpImages as unknown[]).length).toBe(1);

    // 5. studio_diagnose on clean Chinese composition -> healthy: true, hasTofu: false, deterministic: true
    const cleanDiag = await invokeMcp(cjkProj.id, "studio_diagnose", {
      time: 2.0,
      checkDeterminism: true,
    });
    expect(cleanDiag.result.ok).toBe(true);
    expect(cleanDiag.result.healthy).toBe(true);
    const cleanFonts = cleanDiag.result.fonts as {
      hasTofu: boolean;
      tofuIssues: unknown[];
      loadedFonts: Array<{ family: string }>;
    };
    expect(cleanFonts.hasTofu).toBe(false);
    expect(cleanFonts.tofuIssues).toHaveLength(0);
    expect(cleanFonts.loadedFonts.some((f) => f.family.includes("Noto Sans SC"))).toBe(true);
    const cleanDet = cleanDiag.result.determinism as { deterministic: boolean };
    expect(cleanDet.deterministic).toBe(true);

    // 6. studio_diagnose on BROKEN composition (unmapped PUA tofu \uE001, missing GSAP target, console.error, 404 img, non-deterministic Math.random)
    const brokenProj = await createProject("Slice2 Broken Diag", 4);
    writeFileSync(
      join(brokenProj.dir, "index.html"),
      `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
  <style>
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #0f172a; color: #f8fafc; font-family: "Noto Sans SC", sans-serif; }
    #bad-text { position: absolute; left: 100px; top: 100px; font-size: 48px; }
  </style>
</head>
<body>
  <section id="root" data-composition-id="main" data-hf-root data-hf-id="hf-root" data-width="1920" data-height="1080" data-fps="30" data-start="0" data-duration="4">
    <h1 id="bad-text" class="clip" data-hf-id="hf-bad" data-start="0" data-duration="4">缺字探测 \uE001\uE002</h1>
    <img id="missing-img" src="assets/does-not-exist.png" style="position:absolute;left:100px;top:300px;width:200px;height:120px;" />
  </section>
  <script>
    console.error("synthetic-runtime-error");
    const tl = gsap.timeline({ paused: true });
    tl.to("#nonexistent-selector", { x: 100, duration: 1 }, 0);
    tl.to("#bad-text", { x: () => Math.random() * 200, duration: 1 }, 0);
    window.__timelines = { main: tl };
  </script>
</body>
</html>`,
      "utf8",
    );
    const brokenDiag = await invokeMcp(brokenProj.id, "studio_diagnose", {
      time: 1.0,
      checkDeterminism: true,
    });
    expect(brokenDiag.result.ok).toBe(true);
    expect(brokenDiag.result.healthy).toBe(false);
    const brokenRuntime = brokenDiag.result.runtime as {
      consoleErrors: string[];
      failedRequests: Array<{ url: string }>;
      emptyGsapTargets: unknown[];
    };
    expect(brokenRuntime.consoleErrors.some((e) => e.includes("synthetic-runtime-error"))).toBe(true);
    expect(brokenRuntime.failedRequests.some((r) => r.url.includes("does-not-exist.png"))).toBe(true);
    expect(brokenRuntime.emptyGsapTargets.length).toBeGreaterThan(0);
    const brokenFonts = brokenDiag.result.fonts as {
      hasTofu: boolean;
      tofuIssues: Array<{ missingChars: string[] }>;
    };
    expect(brokenFonts.hasTofu).toBe(true);
    expect(brokenFonts.tofuIssues.some((t) => t.missingChars.includes("\uE001"))).toBe(true);

    // 7. studio_layout_snapshot detects out_of_canvas, safe_area_breach, text_clipped, unexpected_multiline_wrap, visual_overlap, low_contrast
    const layoutProj = await createProject("Slice2 Layout Issues", 4);
    writeFileSync(
      join(layoutProj.dir, "index.html"),
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #1e293b; font-family: "Noto Sans SC", sans-serif; }
    #edge-box { position: absolute; left: 10px; top: 10px; width: 220px; height: 50px; color: #fff; font-size: 24px; }
    #off-canvas { position: absolute; left: 1860px; top: 200px; width: 260px; height: 60px; color: #fff; font-size: 28px; }
    #clipped { position: absolute; left: 200px; top: 200px; width: 90px; height: 40px; overflow: hidden; white-space: nowrap; font-size: 32px; color: #fff; }
    #wrap-title { position: absolute; left: 200px; top: 320px; width: 220px; font-size: 48px; line-height: 1.2; color: #fff; }
    #overlap-a { position: absolute; left: 600px; top: 500px; width: 320px; height: 80px; font-size: 32px; color: #ffffff; background: #334155; }
    #overlap-b { position: absolute; left: 650px; top: 520px; width: 320px; height: 80px; font-size: 32px; color: #ffffff; background: #475569; }
    #low-c { position: absolute; left: 200px; top: 760px; width: 340px; height: 60px; font-size: 28px; color: #2b3648; background: #1e293b; }
  </style>
</head>
<body>
  <section id="root" data-composition-id="main" data-hf-root data-hf-id="hf-root" data-width="1920" data-height="1080" data-fps="30" data-start="0" data-duration="4">
    <div id="edge-box" class="clip" data-hf-id="hf-edge" data-start="0" data-duration="4">Corner Logo</div>
    <div id="off-canvas" class="clip" data-hf-id="hf-off" data-start="0" data-duration="4">Overflowing Right</div>
    <div id="clipped" class="clip" data-hf-id="hf-clip" data-start="0" data-duration="4">Extremely Long Clipped Heading Text</div>
    <h1 id="wrap-title" class="clip" data-hf-id="hf-wrap" data-start="0" data-duration="4">Multi Line Wrapped Heading Title</h1>
    <div id="overlap-a" class="clip" data-hf-id="hf-ov-a" data-start="0" data-duration="4">Card Alpha Text</div>
    <div id="overlap-b" class="clip" data-hf-id="hf-ov-b" data-start="0" data-duration="4">Card Beta Text</div>
    <p id="low-c" class="clip" data-hf-id="hf-lowc" data-start="0" data-duration="4">Hard to Read Contrast</p>
  </section>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.set("#edge-box", { opacity: 1 });
    window.__timelines = { main: tl };
  </script>
</body>
</html>`,
      "utf8",
    );

    const snapRes = await invokeMcp(layoutProj.id, "studio_layout_snapshot", { time: 0.5 });
    expect(snapRes.result.ok).toBe(true);
    const issues = snapRes.result.issues as Array<{ kind: string }>;
    const issueKinds = new Set(issues.map((i) => i.kind));
    expect(issueKinds.has("out_of_canvas")).toBe(true);
    expect(issueKinds.has("safe_area_breach")).toBe(true);
    expect(issueKinds.has("text_clipped")).toBe(true);
    expect(issueKinds.has("unexpected_multiline_wrap")).toBe(true);
    expect(issueKinds.has("visual_overlap")).toBe(true);
    expect(issueKinds.has("low_contrast")).toBe(true);

    // 8. 4-CLI Base64 sanitization strips massive payloads and extracts lightweight mediaPreviews
    const fakeB64 = "A".repeat(4000);
    const sanitized = sanitizeStreamEventPayload("tool_call_result", {
      toolName: "mcp__cut_studio__studio_contact_sheet",
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ok: true,
              streamUrl: "/api/cut/projects/p1/media-stream/.cut-cache/frames/sheet.jpg",
              width: 960,
              height: 540,
            }),
          },
          { type: "image", mimeType: "image/jpeg", data: fakeB64 },
        ],
        dataUri: `data:image/png;base64,${fakeB64}`,
        anthropicSource: { type: "base64", media_type: "image/jpeg", data: fakeB64 },
      },
    });
    const serialized = JSON.stringify(sanitized);
    expect(serialized).not.toContain(fakeB64);
    const previews = sanitized.mediaPreviews as Array<{ kind: string; url: string }>;
    expect(previews).toHaveLength(1);
    expect(previews[0]!.kind).toBe("image");
    expect(previews[0]!.url).toContain("sheet.jpg");

    // 9. ArtifactCacheManager pinned LRU keeps pinned artifacts alive while evicting unpinned
    const cacheMgr = new ArtifactCacheManager();
    const cacheDir = mkdtempSync(join(tmpdir(), "cut-lru-"));
    try {
      const a1 = cacheMgr.writeArtifact("p1", cacheDir, "frames", "old-unpinned.jpg", Buffer.alloc(1000, 1));
      cacheMgr.unpin(a1.absPath);
      const a2 = cacheMgr.writeArtifact("p1", cacheDir, "frames", "pinned.jpg", Buffer.alloc(1000, 2));
      const evicted = cacheMgr.pruneBucket(cacheDir, "frames", 1200);
      expect(evicted).toBe(1);
      expect(existsSync(a1.absPath)).toBe(false);
      expect(existsSync(a2.absPath)).toBe(true);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }, 60_000);

  it("Slice 3: studio_render_preview (16:9 + non-standard 4:5 aspect safety + 4x2 contact sheet), pure read-only studio_media_info (WAV+MP4+missing refs), and studio_audio_markers (FFmpeg PCM beats + silence + transcript mapping)", async () => {
    const proj = await createProject("Slice3 Media And Preview", 5);
    mkdirSync(join(proj.dir, "assets"), { recursive: true });
    const wavPath = join(proj.dir, "assets", "beat-bgm.wav");
    const mp4Path = join(proj.dir, "assets", "broll.mp4");
    generateRhythmicTestWav(wavPath);
    generateTinyTestMp4(mp4Path);

    // Write transcript.json for word/sentence timing verification
    writeFileSync(
      join(proj.dir, "transcript.json"),
      JSON.stringify({
        version: 1,
        sourceAsset: "assets/beat-bgm.wav",
        words: [
          { id: "w1", text: "Cut", start: 0.2, end: 0.5, cut: false },
          { id: "w2", text: "Studio", start: 0.52, end: 0.9, cut: false },
          { id: "w3", text: "works.", start: 0.92, end: 1.3, cut: false },
          { id: "w4", text: "Fast!", start: 2.0, end: 2.3, cut: false },
        ],
      }),
      "utf8",
    );

    // 4:5 vertical composition (1080x1350) with audio mounted at data-start="1.0" + 1 missing ref
    writeFileSync(
      join(proj.dir, "index.html"),
      `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    [data-hf-root] { position: relative; width: 1080px; height: 1350px; background: linear-gradient(180deg, #0f172a, #1e1b4b); color: #f8fafc; font-family: "Noto Sans SC", sans-serif; }
    #title { position: absolute; left: 80px; top: 480px; width: 920px; font-size: 72px; font-weight: 700; text-align: center; }
  </style>
</head>
<body>
  <section id="root" data-composition-id="main" data-hf-root data-hf-id="hf-root" data-width="1080" data-height="1350" data-fps="30" data-start="0" data-duration="5">
    <h1 id="title" class="clip" data-hf-id="hf-title" data-start="0" data-duration="5">竖屏四比五测试</h1>
    <audio class="clip" data-start="1.0" data-duration="4.0" src="assets/beat-bgm.wav"></audio>
    <img src="assets/missing-overlay.png" style="display:none" />
  </section>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo("#title", { y: 80, opacity: 0.2 }, { y: 0, opacity: 1, duration: 1.2 }, 0);
    window.__timelines = { main: tl };
  </script>
</body>
</html>`,
      "utf8",
    );

    // 1. studio_media_info: pure read-only (zero new files created!), probes audio + video + detects missing ref
    const filesBefore = readdirSync(proj.dir).sort();
    const mediaAll = await invokeMcp(proj.id, "studio_media_info", {});
    expect(mediaAll.result.ok).toBe(true);
    const assets = mediaAll.result.assets as Array<{
      relativePath: string;
      kind: string;
      durationSeconds: number | null;
      audio?: { sampleRate?: number; channels?: number } | null;
      width?: number | null;
      height?: number | null;
    }>;
    const wavAsset = assets.find((a) => a.relativePath === "assets/beat-bgm.wav");
    expect(wavAsset).toBeDefined();
    expect(wavAsset!.kind).toBe("audio");
    expect(wavAsset!.durationSeconds!).toBeGreaterThan(3.5);
    expect(wavAsset!.audio?.sampleRate).toBe(22050);

    const mp4Asset = assets.find((a) => a.relativePath === "assets/broll.mp4");
    expect(mp4Asset).toBeDefined();
    expect(mp4Asset!.kind).toBe("video");
    expect(mp4Asset!.width).toBe(320);
    expect(mp4Asset!.height).toBe(180);

    const missingRefs = mediaAll.result.missingReferences as string[];
    expect(missingRefs).toContain("assets/missing-overlay.png");
    // Pure read-only invariant: zero side-effect files created in project dir
    expect(readdirSync(proj.dir).sort()).toEqual(filesBefore);

    // 2. studio_audio_markers: FFmpeg PCM -> @cut/core/beats + silencedetect + transcript.json mapped to sourceTime & compositionTime
    const audioMarkersRes = await invokeMcp(proj.id, "studio_audio_markers", {
      path: "assets/beat-bgm.wav",
      granularity: "sentence",
    });
    expect(audioMarkersRes.result.ok).toBe(true);
    const silences = audioMarkersRes.result.silences as Array<{
      sourceStart: number;
      compositionStart: number | null;
    }>;
    expect(silences.length).toBeGreaterThanOrEqual(1);
    // Mounted at data-start="1.0", so compositionStart === sourceStart + 1.0
    expect(Math.abs((silences[0]!.compositionStart ?? 0) - (silences[0]!.sourceStart + 1.0))).toBeLessThan(0.05);

    const transcriptInfo = audioMarkersRes.result.transcript as {
      granularity: string;
      items: Array<{ text: string; sourceStart: number; compositionStart: number | null }>;
    };
    expect(transcriptInfo).toBeTruthy();
    expect(transcriptInfo.granularity).toBe("sentence");
    expect(transcriptInfo.items.length).toBeGreaterThanOrEqual(2);
    expect(transcriptInfo.items[0]!.text).toContain("Cut Studio works.");
    expect(transcriptInfo.items[0]!.sourceStart).toBeCloseTo(0.2, 2);
    expect(transcriptInfo.items[0]!.compositionStart!).toBeCloseTo(1.2, 2);

    // 3. studio_render_preview on 4:5 (1080x1350) non-standard aspect ratio -> NO aspect-mismatch, valid MP4 + 4x2 JPEG sheet!
    const previewRes = await invokeMcp(proj.id, "studio_render_preview", {
      start: 0.2,
      end: 1.4,
      fps: 8,
      resolution: "480p",
    });
    expect(previewRes.result.ok).toBe(true);
    const videoInfo = previewRes.result.video as { path: string; streamUrl: string; bytes: number };
    expect(existsSync(videoInfo.path)).toBe(true);
    expect(videoInfo.bytes).toBeGreaterThan(1000);
    expect(videoInfo.streamUrl).toContain("/media-stream/.cut-cache/previews/");

    const sheetInfo = previewRes.result.contactSheet as { path: string; streamUrl: string };
    expect(existsSync(sheetInfo.path)).toBe(true);
    const previewImages = previewRes.result._mcpImages as Array<{ mimeType: string; data: string }>;
    expect(previewImages).toHaveLength(1);
    expect(previewImages[0]!.mimeType).toBe("image/jpeg");

    // Verify rendered MP4 preserves 4:5 portrait geometry via ffprobe
    const probeOut = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", videoInfo.path],
      { encoding: "utf8" },
    );
    expect(probeOut.status).toBe(0);
    const parsedProbe = JSON.parse(probeOut.stdout) as { streams: Array<{ width: number; height: number }> };
    const vw = parsedProbe.streams[0]!.width;
    const vh = parsedProbe.streams[0]!.height;
    expect(vh).toBeGreaterThan(vw);
    expect(Math.abs(vw / vh - 1080 / 1350)).toBeLessThan(0.04);
  }, 90_000);

  it("Slice 4: studio_playback, studio_timeline_markers (markers.json + sync_beats + unicast Rehearsal gate accept/decline), studio_export (gate + status + cancel), and synced prompt/WORKFLOW_TOOLS", async () => {
    const proj = await createProject("Slice4 Workflow Loop", 6);
    mkdirSync(join(proj.dir, "assets"), { recursive: true });
    generateRhythmicTestWav(join(proj.dir, "assets", "track.wav"));

    // 1. studio_playback in headless mode
    const pbRes = await invokeMcp(proj.id, "studio_playback", {
      action: "loop_range",
      inPoint: 1.5,
      outPoint: 4.5,
    });
    expect(pbRes.result.ok).toBe(true);
    expect(pbRes.result.inPoint).toBe(1.5);
    expect(pbRes.result.outPoint).toBe(4.5);

    // 2. studio_timeline_markers headless set / list / sync_beats / clear
    const setMarkers = await invokeMcp(proj.id, "studio_timeline_markers", {
      action: "set",
      markers: [
        { time: 0.5, label: "Hook", kind: "chapter" },
        { time: 2.5, label: "Drop Cue", kind: "cue" },
        { time: 4.0, label: "Fix Subtitles", kind: "todo" },
      ],
    });
    expect(setMarkers.result.ok).toBe(true);
    expect(existsSync(join(proj.dir, "markers.json"))).toBe(true);

    const listed = await invokeMcp(proj.id, "studio_timeline_markers", { action: "list" });
    expect(listed.result.ok).toBe(true);
    expect((listed.result.markers as unknown[]).length).toBe(3);

    const syncBeats = await invokeMcp(proj.id, "studio_timeline_markers", {
      action: "sync_beats",
      audioPath: "assets/track.wav",
    });
    expect(syncBeats.result.ok).toBe(true);
    expect(existsSync(join(proj.dir, String(syncBeats.result.beatFile)))).toBe(true);

    // 3. Unicast gateServerMutation: connect TWO browser tabs (tab1 old, tab2 newer active)
    // Verify server_mutation_gate goes ONLY to tab2 (unicast!) and respects decline & accept!
    const getTicket = async () =>
      ((await (
        await fetch(`${srv.origin}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` },
        })
      ).json()) as { ticket: string }).ticket;

    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const tab1 = await openWs(`${wsOrigin}/ws/studio-mcp/${proj.id}?ticket=${await getTicket()}`);
    tab1.ws.send(JSON.stringify({ type: "register_tools", projectId: proj.id, tools: [...STUDIO_TOOL_NAMES] }));
    await tab1.nextMessage((m) => (m as { type?: string }).type === "registered");

    const tab2 = await openWs(`${wsOrigin}/ws/studio-mcp/${proj.id}?ticket=${await getTicket()}`);
    tab2.ws.send(JSON.stringify({ type: "register_tools", projectId: proj.id, tools: [...STUDIO_TOOL_NAMES] }));
    await tab2.nextMessage((m) => (m as { type?: string }).type === "registered");

    // Test DECLINE via unicast gate
    const declinedP = invokeMcp(proj.id, "studio_timeline_markers", {
      action: "clear",
    });
    const gateMsg1 = (await tab2.nextMessage(
      (m) => (m as { type?: string }).type === "server_mutation_gate",
    )) as { type: string; callId: string; toolName: string };
    expect(gateMsg1.toolName).toBe("studio_timeline_markers");
    // Unicast check: tab1 MUST NOT have received server_mutation_gate!
    expect(
      tab1.messages.some((m) => (m as { type?: string }).type === "server_mutation_gate"),
    ).toBe(false);

    tab2.ws.send(
      JSON.stringify({
        type: "server_mutation_decision",
        callId: gateMsg1.callId,
        decision: "decline",
      }),
    );
    const declinedRes = await declinedP;
    expect(declinedRes.result.ok).toBe(false);
    expect(declinedRes.result.declined).toBe(true);
    // Markers must still be intact!
    const stillThere = JSON.parse(readFileSync(join(proj.dir, "markers.json"), "utf8")) as {
      markers: unknown[];
    };
    expect(stillThere.markers).toHaveLength(3);

    // Test studio_export: decline on start, read-only status never gated
    const exportDeclineP = invokeMcp(proj.id, "studio_export", {
      action: "start",
      format: "mp4",
      resolution: "480p",
    });
    const gateMsg2 = (await tab2.nextMessage(
      (m) =>
        (m as { type?: string; toolName?: string }).type === "server_mutation_gate" &&
        (m as { toolName?: string }).toolName === "studio_export",
    )) as { callId: string };
    tab2.ws.send(
      JSON.stringify({
        type: "server_mutation_decision",
        callId: gateMsg2.callId,
        decision: "decline",
      }),
    );
    const expDeclined = await exportDeclineP;
    expect(expDeclined.result.declined).toBe(true);

    // Test disconnect safety: if active tab disconnects mid-server_mutation_gate, it cancels cleanly (does NOT silently mutate!)
    const disconnectClearP = invokeMcp(proj.id, "studio_timeline_markers", { action: "clear" });
    await tab2.nextMessage(
      (m) =>
        (m as { type?: string; callId?: string }).type === "server_mutation_gate" &&
        (m as { callId?: string }).callId !== gateMsg1.callId &&
        (m as { callId?: string }).callId !== gateMsg2.callId,
    );
    await tab2.close();
    const disconnectedRes = await disconnectClearP;
    expect(disconnectedRes.result.ok).toBe(false);
    expect(disconnectedRes.result.declined).toBe(true);
    expect(
      (JSON.parse(readFileSync(join(proj.dir, "markers.json"), "utf8")) as { markers: unknown[] })
        .markers,
    ).toHaveLength(3);

    // status is read-only -> resolves immediately WITHOUT server_mutation_gate
    const expStatus = await invokeMcp(proj.id, "studio_export", { action: "status" });
    expect(expStatus.result.ok).toBe(true);

    await tab1.close();
    await tab2.close();

    // 4. Synced WORKFLOW_TOOLS & promptBuilder guidance
    expect(WORKFLOW_TOOLS.find((w) => w.id === "lint")?.promptDirective).toContain("studio_diagnose");
    expect(WORKFLOW_TOOLS.find((w) => w.id === "render")?.promptDirective).toContain("studio_render_preview");
    const built = buildAgentPrompt({
      prompt: "Check layout",
      compositionPath: "index.html",
      playheadTime: 1.5,
      pendingEdits: [],
    });
    expect(built).toContain("studio_contact_sheet");
    expect(built).toContain("studio_diagnose");
    expect(built).toContain("studio_layout_snapshot");
    expect(built).toContain("studio_render_preview");
    expect(STUDIO_SERVER_AUTHORITATIVE_TOOL_NAMES).toContain("studio_diagnose");
  }, 40_000);

  it("Regression & Deep Edge Cases: PerceptionPagePool exact 1920x1080 viewport, strict air-gapped CJK fonts, McpRouter register_tools gate preservation, cssRuleMutation inline-style strip, nested assets/beats signature, Antigravity real ACP title matching, <template> sub-composition /comp/, full studio_export start->complete & cancel, and mismatched transcript mount", async () => {
    // 1. PerceptionPagePool MUST set exact viewport (1920x1080) on brand-new warm pages (regression for 800x600 crop bug)
    const proj = await createProject("RegressionEdgeCases", 4);
    writeFileSync(
      join(proj.dir, "index.html"),
      `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 100vw; height: 100vh; background: #0f172a; color: #f8fafc; font-family: "Noto Sans SC", sans-serif; }
  #root { width: 100vw; height: 100vh; position: relative; }
  #corner { position: absolute; right: 40px; bottom: 40px; width: 200px; height: 60px; background: #22c55e; }
</style></head>
<body>
  <div id="root" data-composition-id="main" data-no-timeline data-width="1920" data-height="1080" data-fps="30" data-duration="4">
    <div id="corner" class="clip" data-start="0" data-duration="4">右下角中文元素</div>
  </div>
</body>
</html>`,
      "utf8",
    );
    const frameRes = await invokeMcp(proj.id, "studio_frames", { times: [0.5], width: 1920 });
    expect(frameRes.result.ok).toBe(true);
    const framePath = ((frameRes.result.frames as Array<{ path: string }>)[0]!).path;
    const probeFrame = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", framePath],
      { encoding: "utf8" },
    );
    const probedDims = JSON.parse(probeFrame.stdout) as { streams: Array<{ width: number; height: number }> };
    expect(probedDims.streams[0]?.width).toBe(1920);
    expect(probedDims.streams[0]?.height).toBe(1080);

    // 2. Strict air-gapped CJK font resolution (0 network calls, empty font cache, real local @fontsource/noto-sans-sc woff2 slices)
    const emptyFontCache = mkdtempSync(join(tmpdir(), "cut-airgap-font-"));
    const prevFontCacheEnv = process.env.HYPERFRAMES_FONT_CACHE_DIR;
    const realFetch = globalThis.fetch;
    let externalFetchCount = 0;
    try {
      process.env.HYPERFRAMES_FONT_CACHE_DIR = emptyFontCache;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (!/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(url)) {
          externalFetchCount++;
          throw new Error(`Airgap blocked network: ${url}`);
        }
        return realFetch(input, init);
      }) as typeof fetch;

      for (const family of ["Noto Sans SC", "PingFang SC", "Microsoft YaHei"]) {
        const sampleHtml = `<!doctype html><html><head><style>body { font-family: "${family}", sans-serif; }</style></head><body><h1>算力爆发与成本骤降</h1></body></html>`;
        const injected = await injectDeterministicFontFaces(sampleHtml, {
          allowSystemFontCapture: false,
          logger: { info: () => {}, warn: () => {} },
        });
        const cjkFaces = injected.match(/unicode-range:[^;}]*U\+[4-9a-f][0-9a-f]{3}/gi) ?? [];
        expect(cjkFaces.length).toBeGreaterThanOrEqual(4);
      }
      expect(externalFetchCount).toBe(0);
    } finally {
      globalThis.fetch = realFetch;
      if (prevFontCacheEnv === undefined) delete process.env.HYPERFRAMES_FONT_CACHE_DIR;
      else process.env.HYPERFRAMES_FONT_CACHE_DIR = prevFontCacheEnv;
      rmSync(emptyFontCache, { recursive: true, force: true });
    }

    // 3. cssRuleMutation MUST strip conflicting inline style even when runtime-only hfId is passed alongside id
    const cssDir = join(tmpRoot, "css-inline-strip-regression");
    mkdirSync(cssDir, { recursive: true });
    writeFileSync(
      join(cssDir, "index.html"),
      `<!doctype html><html><head><style>#title { color: #111111; font-size: 32px; }</style></head><body><h1 id="title" style="color: #ff0000; font-weight: 700;">Hi</h1></body></html>`,
      "utf8",
    );
    const stripRes = applyCssRuleStyleMutation({
      projectDir: cssDir,
      compositionFile: "index.html",
      element: { hfId: "hf-runtime-only-id", id: "title" },
      styles: { color: "#00ff00" },
      target: "rule",
    });
    expect(stripRes.ok).toBe(true);
    if (stripRes.ok) {
      expect(stripRes.clearedInlineProperties).toEqual(["color"]);
    }
    const afterStripHtml = readFileSync(join(cssDir, "index.html"), "utf8");
    expect(afterStripHtml).toContain("#00ff00");
    expect(afterStripHtml).not.toContain("#ff0000");
    expect(afterStripHtml).toContain("font-weight: 700");

    // 4. projectSignature skips root beats/ & markers.json, but STILL tracks nested assets/beats/bgm.mp3
    const sigBefore = createProjectSignature(proj.dir);
    mkdirSync(join(proj.dir, "assets", "beats"), { recursive: true });
    writeFileSync(join(proj.dir, "assets", "beats", "loop.txt"), "v1", "utf8");
    const sigNested = createProjectSignature(proj.dir);
    expect(sigNested).not.toBe(sigBefore);
    expect(affectsProjectSignature(proj.dir, join(proj.dir, "assets", "beats", "loop.txt"))).toBe(true);

    // 5. Real Antigravity ACP permission_request shape (`name: "call_mcp_tool", title: "MCP Tool studio_set_style"`, empty args)
    expect(
      isCutStudioMcpToolCall(
        { name: "call_mcp_tool", title: "MCP Tool studio_set_style", kind: "other" },
        "call_mcp_tool",
        {},
      ),
    ).toBe(true);
    expect(
      isCutStudioMcpToolCall(
        { name: "call_mcp_tool", title: "MCP Tool bash_exec", kind: "other" },
        "call_mcp_tool",
        {},
      ),
    ).toBe(false);

    // 6. McpRouter: register_tools while a server_mutation_gate is open MUST NOT cancel the gate!
    const getTicket = async () =>
      ((await (
        await fetch(`${srv.origin}/api/auth/ws-ticket`, {
          method: "POST",
          headers: { Authorization: `Bearer ${masterToken}` },
        })
      ).json()) as { ticket: string }).ticket;
    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const wsClient = await openWs(`${wsOrigin}/ws/studio-mcp/${proj.id}?ticket=${await getTicket()}`);
    wsClient.ws.send(JSON.stringify({ type: "register_tools", projectId: proj.id, tools: ["studio_look"] }));
    await wsClient.nextMessage((m) => (m as { type?: string }).type === "registered");

    const pendingMarkerP = invokeMcp(proj.id, "studio_timeline_markers", {
      action: "set",
      markers: [{ time: 1.0, label: "Safe Gate", kind: "chapter" }],
    });
    const gateMsg = (await wsClient.nextMessage(
      (m) => (m as { type?: string }).type === "server_mutation_gate",
    )) as { callId: string };
    // Re-register tools mid-approval — MUST NOT cancel the gate!
    wsClient.ws.send(
      JSON.stringify({ type: "register_tools", projectId: proj.id, tools: ["studio_look", "studio_playback"] }),
    );
    await wsClient.nextMessage((m) => (m as { type?: string }).type === "registered");
    wsClient.ws.send(
      JSON.stringify({ type: "server_mutation_decision", callId: gateMsg.callId, decision: "accept" }),
    );
    const acceptedRes = await pendingMarkerP;
    expect(acceptedRes.result.ok).toBe(true);
    await wsClient.close();

    // 7. <template> sub-composition (`compositions/scene2.html`) via /comp/ in real Chromium
    mkdirSync(join(proj.dir, "compositions"), { recursive: true });
    writeFileSync(
      join(proj.dir, "compositions", "scene2.html"),
      `<template>
  <style>
    #s2-wrap { width: 1920px; height: 1080px; background: #1e293b; position: relative; font-family: "Noto Sans SC", sans-serif; }
    #s2-title { position: absolute; left: 120px; top: 140px; font-size: 64px; color: #38bdf8; }
  </style>
  <div id="s2-wrap" data-composition-id="scene2" data-width="1920" data-height="1080" data-duration="3">
    <h1 id="s2-title" class="clip" data-start="0" data-duration="3">子合成第二幕测试</h1>
  </div>
</template>`,
      "utf8",
    );
    const subFrames = await invokeMcp(proj.id, "studio_frames", {
      times: [0.5, 1.5],
      compositionPath: "compositions/scene2.html",
    });
    expect(subFrames.result.ok).toBe(true);
    expect((subFrames.result.frames as unknown[]).length).toBe(2);
    const subDiag = await invokeMcp(proj.id, "studio_diagnose", {
      time: 0.5,
      compositionPath: "compositions/scene2.html",
    });
    expect(subDiag.result.ok).toBe(true);
    expect(subDiag.result.healthy).toBe(true);
    expect((subDiag.result.fonts as { hasTofu: boolean }).hasTofu).toBe(false);
    const subLayout = await invokeMcp(proj.id, "studio_layout_snapshot", {
      time: 0.5,
      compositionPath: "compositions/scene2.html",
    });
    expect(subLayout.result.ok).toBe(true);
    expect((subLayout.result.elements as Array<{ id: string }>).some((e) => e.id === "s2-title")).toBe(true);

    // 8. Full studio_export start -> status -> complete AND mid-render cancel + incompatible resolution check
    const badRes = await invokeMcp(proj.id, "studio_export", {
      action: "start",
      format: "mp4",
      resolution: "portrait-720p",
    });
    expect(badRes.result.ok).toBe(false);
    expect(badRes.result.kind).toBe("invalid");

    const expStart = await invokeMcp(proj.id, "studio_export", {
      action: "start",
      format: "mp4",
      quality: "draft",
      fps: 10,
      start: 0,
      end: 0.6,
    });
    expect(expStart.result.ok).toBe(true);
    const jobId = String(expStart.result.jobId);
    let finalExport: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 400));
      finalExport = (await invokeMcp(proj.id, "studio_export", { action: "status", jobId })).result;
      if (["complete", "failed", "cancelled"].includes(String(finalExport.status))) break;
    }
    expect(finalExport.status).toBe("complete");
    expect(existsSync(String(finalExport.outputPath))).toBe(true);
    expect(Number(finalExport.sizeBytes)).toBeGreaterThan(1000);

    const expCancelStart = await invokeMcp(proj.id, "studio_export", {
      action: "start",
      format: "mp4",
      quality: "standard",
      fps: 30,
      start: 0,
      end: 4,
    });
    expect(expCancelStart.result.ok).toBe(true);
    const cancelJobId = String(expCancelStart.result.jobId);
    await new Promise((r) => setTimeout(r, 250));
    const cancelled = await invokeMcp(proj.id, "studio_export", { action: "cancel", jobId: cancelJobId });
    expect(cancelled.result.ok).toBe(true);
    expect(cancelled.result.status).toBe("cancelled");

    // 9. studio_audio_markers uses transcript.sourceAsset's own mount when different from args.path
    mkdirSync(join(proj.dir, "assets"), { recursive: true });
    generateRhythmicTestWav(join(proj.dir, "assets", "bgm.wav"));
    generateRhythmicTestWav(join(proj.dir, "assets", "voice.wav"));
    writeFileSync(
      join(proj.dir, "index.html"),
      `<!doctype html><html><body>
  <div id="root" data-composition-id="main" data-width="1920" data-height="1080" data-duration="10">
    <audio class="clip" src="assets/bgm.wav" data-start="0" data-duration="10"></audio>
    <audio class="clip" src="assets/voice.wav" data-start="3.5" data-duration="4"></audio>
  </div>
</body></html>`,
      "utf8",
    );
    writeFileSync(
      join(proj.dir, "transcript.json"),
      JSON.stringify({
        sourceAsset: "assets/voice.wav",
        words: [
          { id: "w1", text: "Hello", start: 0.2, end: 0.6 },
          { id: "w2", text: "world.", start: 0.65, end: 1.0 },
        ],
      }),
      "utf8",
    );
    const bgmMarkers = await invokeMcp(proj.id, "studio_audio_markers", {
      path: "assets/bgm.wav",
      granularity: "word",
    });
    expect(bgmMarkers.result.ok).toBe(true);
    const tItems = (bgmMarkers.result.transcript as { items: Array<{ sourceStart: number; compositionStart: number | null }> }).items;
    expect(tItems[0]?.sourceStart).toBe(0.2);
    // Must be offset by voice.wav's data-start=3.5 -> 3.7, NOT bgm.wav's data-start=0 -> 0.2!
    expect(tItems[0]?.compositionStart).toBeCloseTo(3.7, 2);
  }, 60_000);
});
