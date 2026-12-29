import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { sanitizeStreamEventPayload } from "@cut/agent-bridge";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";

async function clickButtonByText(page: Page, needle: string, exact = false): Promise<void> {
  await page.waitForFunction(
    (txt: string, isExact: boolean) =>
      Array.from(document.querySelectorAll("button")).some((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const c = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? c === txt : c.includes(txt);
      }),
    { timeout: 15_000 },
    needle,
    exact,
  );
  await page.evaluate(
    (txt: string, isExact: boolean) => {
      const target = Array.from(document.querySelectorAll("button")).find((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const c = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? c === txt : c.includes(txt);
      });
      if (!target) throw new Error(`Missing button: ${txt}`);
      (target as HTMLButtonElement).click();
    },
    needle,
    exact,
  );
}

async function waitForText(page: Page, needle: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (txt: string) => (document.body.innerText ?? "").toLowerCase().includes(txt.toLowerCase()),
    { timeout },
    needle,
  );
}

describe("MCP Cursor 4-Round /boost — Real Built Studio Chromium E2E", () => {
  let workDir: string;
  let projectsDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let masterToken: string;
  let internalSecret: string;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server500s: string[] = [];

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "cut-mcp-boost-e2e-"));
    projectsDir = join(workDir, "projects");
    mkdirSync(projectsDir, { recursive: true });

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "mcp-boost-e2e-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir,
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    masterToken = server.appHandle.context.tokenStore.masterToken;
    internalSecret = server.appHandle.context.tokenStore.internalMcpSecret;

    browser = await puppeteer.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    });
    context = await browser.createBrowserContext();
    page = await context.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    page.on("pageerror", (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("401 (Unauthorized)")) consoleErrors.push(text);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500) server500s.push(`${res.status()} ${res.url()}`);
    });
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await server?.stop();
    rmSync(workDir, { recursive: true, force: true });
  });

  async function invokeMcp(projectId: string, toolName: string, args: Record<string, unknown> = {}) {
    const res = await fetch(`${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/invoke`, {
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

  it("verifies 0ms non-blocking nav/playback, zero-playhead-steal server perception, CSS rule writeback, unicast Rehearsal gate + TimelineRuler flags, and inline chat contact-sheet preview", async () => {
    await page.goto(`${baseUrl}/?lang=en`, { waitUntil: "networkidle2" });
    await page.waitForSelector('input[type="password"]');
    await page.type('input[type="password"]', "mcp-boost-e2e-token");
    await clickButtonByText(page, "Unlock Studio");
    await waitForText(page, "Projects");

    // Create Blank Project & wait for WebMCP browser bridge AND Studio scene tree ready
    await clickButtonByText(page, "Blank Project");
    await waitForText(page, "MCP: Browser", 25_000);
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid="timeline-loading-disabled-overlay"]') &&
        document.querySelectorAll("[data-clip]").length > 0,
      { timeout: 20_000 },
    );
    await new Promise((r) => setTimeout(r, 300));

    const projectId = await page.evaluate(() => {
      const m = /^#project\/([^?]+)/.exec(window.location.hash);
      return m ? decodeURIComponent(m[1]!) : "";
    });
    expect(projectId).toBeTruthy();

    const projectDir = await page.evaluate(async (pid: string) => {
      const r = await fetch("/api/cut/projects", { credentials: "same-origin" });
      const d = (await r.json()) as { projects: Array<{ id: string; dir: string }> };
      return d.projects.find((p) => p.id === pid)?.dir ?? "";
    }, projectId);
    expect(projectDir).toBeTruthy();
    const indexPath = join(projectDir, "index.html");

    // Switch to Approve mode so ANY Rehearsal-gated call MUST pause & display HUD
    await page.waitForSelector('[data-rehearsal-mode-btn="approve"]');
    await page.click('[data-rehearsal-mode-btn="approve"]');

    // Find headline handle via studio_look
    const look0 = await invokeMcp(projectId, "studio_look", { limit: 40 });
    expect(look0.origin).toBe("browser");
    const elements = (look0.result.elements ?? []) as Array<{ handle: string; tag: string; label: string }>;
    const h1 = elements.find((e) => e.tag.toLowerCase() === "h1") ?? elements[0]!;
    expect(h1).toBeDefined();

    // 1. Slice 1 & 4: studio_seek, studio_select, and studio_playback run INSTANTLY (0ms, zero Rehearsal blocking even in Approve mode!)
    const navStart = performance.now();
    const seekRes = await invokeMcp(projectId, "studio_seek", { time: 3.2 });
    const selRes = await invokeMcp(projectId, "studio_select", { handle: h1.handle });
    const pbLoopRes = await invokeMcp(projectId, "studio_playback", {
      action: "loop_range",
      inPoint: 1.0,
      outPoint: 3.8,
    });
    const pbPauseRes = await invokeMcp(projectId, "studio_playback", { action: "pause" });
    expect(seekRes.result.ok).toBe(true);
    expect(selRes.result.ok).toBe(true);
    expect(pbLoopRes.origin).toBe("browser");
    expect(pbLoopRes.result.ok).toBe(true);
    expect(pbPauseRes.result.ok).toBe(true);
    expect(performance.now() - navStart).toBeLessThan(2000);
    expect(await page.$('[data-rehearsal-hud="true"]')).toBeNull();

    // Ensure playhead is parked at 3.2s
    await invokeMcp(projectId, "studio_seek", { time: 3.2 });

    // 2. Slice 2: Server-authoritative P0 tools run via PerceptionPagePool WITHOUT stealing live playhead!
    const framesRes = await invokeMcp(projectId, "studio_frames", { times: [0.5, 1.5], width: 480 });
    expect(framesRes.result.ok).toBe(true);
    const contactSheet = framesRes.result.contactSheet as { streamUrl: string; path: string };
    expect(contactSheet?.streamUrl).toContain("/media-stream/.cut-cache/frames/");
    expect(existsSync(contactSheet.path)).toBe(true);

    const diagRes = await invokeMcp(projectId, "studio_diagnose", { time: 1.0 });
    expect(diagRes.result.ok).toBe(true);
    expect((diagRes.result.fonts as { hasTofu: boolean }).hasTofu).toBe(false);

    const snapRes = await invokeMcp(projectId, "studio_layout_snapshot", { time: 1.0 });
    expect(snapRes.result.ok).toBe(true);
    expect(Array.isArray(snapRes.result.elements)).toBe(true);

    // Live Studio playhead MUST still be ~3.2s (untouched by 0.5s/1.0s/1.5s captures!)
    const lookAfterPerception = await invokeMcp(projectId, "studio_look", {});
    expect(Math.abs(Number(lookAfterPerception.result.playhead) - 3.2)).toBeLessThan(0.2);

    // 3. Slice 1: CSS Rule Writeback (`target: "rule"`) through live Browser Rehearsal Approve
    const ruleStyleP = invokeMcp(projectId, "studio_set_style", {
      handle: h1.handle,
      styles: { color: "#f5c542", "letter-spacing": "3px" },
      target: "rule",
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 10_000 });
    await page.keyboard.press("a");
    const ruleStyleRes = await ruleStyleP;
    expect(ruleStyleRes.origin).toBe("browser");
    expect(ruleStyleRes.result.ok).toBe(true);
    expect(ruleStyleRes.result.appliedVia).toBe("rule");
    const htmlAfterRule = readFileSync(indexPath, "utf8");
    expect(htmlAfterRule).toContain("#f5c542");
    expect(htmlAfterRule).toContain("3px");

    // 4. Slice 4: studio_timeline_markers (`set` chapters) goes through unicast Rehearsal gate AND renders clickable flags on TimelineRuler!
    const setMarkersP = invokeMcp(projectId, "studio_timeline_markers", {
      action: "set",
      markers: [
        { time: 1.0, label: "Act 1 Hook", kind: "chapter" },
        { time: 3.0, label: "Beat Drop", kind: "cue" },
      ],
    });
    await page.waitForSelector('[data-rehearsal-hud="true"]', { timeout: 10_000 });
    await page.keyboard.press("a");
    const setMarkersRes = await setMarkersP;
    expect(setMarkersRes.result.ok).toBe(true);
    expect(existsSync(join(projectDir, "markers.json"))).toBe(true);

    // Live SSE hot-refresh MUST render [data-timeline-marker-id] flags on TimelineRuler without page reload!
    await page.waitForSelector('[data-timeline-marker-id]', { timeout: 10_000 });
    const markerCount = await page.$$eval("[data-timeline-marker-id]", (els) => els.length);
    expect(markerCount).toBe(2);

    // Declining `clear` via unicast Rehearsal gate leaves markers & TimelineRuler flags intact!
    const clearDeclineP = invokeMcp(projectId, "studio_timeline_markers", { action: "clear" });
    await page.waitForSelector('[data-rehearsal-hud="true"]', { timeout: 10_000 });
    await page.keyboard.press("d");
    const clearDeclineRes = await clearDeclineP;
    expect(clearDeclineRes.result.declined).toBe(true);
    expect(await page.$$eval("[data-timeline-marker-id]", (els) => els.length)).toBe(2);

    // 5. Slice 2: ConversationThread unwraps CLI tool names & renders inline <img> contact-sheet preview
    const sessionsList = await page.evaluate(async (pid: string) => {
      const r = await fetch(`/api/projects/${encodeURIComponent(pid)}/sessions`, {
        credentials: "same-origin",
      });
      return r.json() as Promise<{ sessions: Array<{ id: string }> }>;
    }, projectId);
    const activeSessionId = sessionsList.sessions[0]?.id;
    expect(activeSessionId).toBeTruthy();

    // Persist a realistic Antigravity/Claude wrapped MCP call + sanitized result with contact sheet preview
    const repo = server.appHandle.context.sessionsRepo;
    const turnId = `turn_sheet_e2e`;
    const evStart = repo.appendStreamEvent(activeSessionId!, turnId, "turn_started", {
      prompt: "Inspect contact sheet",
    });
    const turn = repo.createTurn({
      id: turnId,
      sessionId: activeSessionId!,
      seqStart: evStart.seq,
      prompt: "Inspect contact sheet",
      agentId: "sandbox",
    });
    repo.appendStreamEvent(activeSessionId!, turn.id, "tool_call_start", {
      toolCallId: "tc-sheet-1",
      toolName: "mcp__cut_studio__studio_contact_sheet",
      args: { start: 0.5, end: 1.5, count: 2 },
    });
    const sanitizedPayload = sanitizeStreamEventPayload("tool_call_result", {
      toolCallId: "tc-sheet-1",
      toolName: "mcp__cut_studio__studio_contact_sheet",
      isError: false,
      result: {
        ok: true,
        contactSheet: {
          streamUrl: contactSheet.streamUrl,
          width: 480,
          height: 270,
        },
        _mcpImages: [{ mimeType: "image/jpeg", data: "A".repeat(2048) }],
      },
    });
    repo.appendStreamEvent(activeSessionId!, turn.id, "tool_call_result", sanitizedPayload);
    const evDone = repo.appendStreamEvent(activeSessionId!, turn.id, "turn_completed", {});
    repo.finishTurn(turn.id, { status: "completed", seqEnd: evDone.seq });

    // Reload to replay the sanitized turn into ConversationThread
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-preview-pan-surface="true"]', { timeout: 20_000 });
    await waitForText(page, "studio_contact_sheet", 15_000);

    // Verify ToolCallCapsule unwrapped the CLI prefix (shows `studio_contact_sheet` cleanly)
    // AND rendered an inline <img> preview loaded from `.cut-cache/frames/` with naturalWidth > 0!
    await page.waitForFunction(
      () => {
        const imgs = Array.from(document.querySelectorAll<HTMLImageElement>("img"));
        return imgs.some(
          (img) =>
            img.src.includes("/media-stream/.cut-cache/frames/") &&
            img.complete &&
            img.naturalWidth > 0,
        );
      },
      { timeout: 15_000 },
    );

    const threadAudit = await page.evaluate(() => {
      const bodyText = document.body.innerText ?? "";
      const inlineImg = Array.from(document.querySelectorAll<HTMLImageElement>("img")).find((img) =>
        img.src.includes("/media-stream/.cut-cache/frames/"),
      );
      return {
        hasUnwrappedName: bodyText.includes("studio_contact_sheet"),
        leaksMcpPrefix: bodyText.includes("mcp__cut_studio__studio_contact_sheet"),
        imgLoaded: Boolean(inlineImg && inlineImg.complete && inlineImg.naturalWidth > 0),
        imgWidth: inlineImg?.naturalWidth ?? 0,
      };
    });
    expect(threadAudit.hasUnwrappedName).toBe(true);
    expect(threadAudit.leaksMcpPrefix).toBe(false);
    expect(threadAudit.imgLoaded).toBe(true);
    expect(threadAudit.imgWidth).toBeGreaterThan(100);

    // 6. Deep Browser E2E for multi-timeline studio_transform fallback, unselected studio_inspect animations,
    // live CSS rule writeback clearing conflicting inline styles, BeatStrip SSE hot-refresh, and inline <video> playback
    const wavPath = join(projectDir, "assets", "bgm.wav");
    mkdirSync(join(projectDir, "assets"), { recursive: true });
    {
      const sr = 22050, dur = 6.0, n = sr * dur, dataBytes = n * 2;
      const buf = Buffer.alloc(44 + dataBytes);
      buf.write("RIFF", 0); buf.writeUInt32LE(36 + dataBytes, 4); buf.write("WAVE", 8);
      buf.write("fmt ", 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
      buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
      buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36);
      buf.writeUInt32LE(dataBytes, 40);
      let seed = 12345;
      const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed / 0xffffffff) * 2 - 1; };
      for (let i = 0; i < n; i++) {
        const t = i / sr;
        const phase = t % 0.5;
        const sample = 0.85 * (Math.sin(2 * Math.PI * (60 + 120 * Math.exp(-35 * phase)) * phase) * Math.exp(-18 * phase) + rand() * Math.exp(-90 * phase) * 0.35);
        buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + i * 2);
      }
      writeFileSync(wavPath, buf);
    }

    writeFileSync(
      join(projectDir, "index.html"),
      `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    html, body { margin: 0; width: 1920px; height: 1080px; background: #0b0f19; color: #fff; font-family: "Noto Sans SC", sans-serif; }
    #root { width: 1920px; height: 1080px; position: relative; }
    #hero-title { position: absolute; left: 120px; top: 180px; font-size: 64px; color: #38bdf8; }
    #card-box { position: absolute; left: 120px; top: 360px; width: 320px; height: 120px; background: #1e293b; color: #e2e8f0; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="main" data-width="1920" data-height="1080" data-fps="30" data-duration="6">
    <h1 id="hero-title" class="clip" data-start="0" data-duration="6" style="color: #ef4444;">多时间轴测试标题</h1>
    <div id="card-box" class="clip" data-start="0" data-duration="6">卡片内容</div>
    <audio id="bgm" class="clip" src="./assets/bgm.wav" data-role="music" data-start="0" data-duration="6"></audio>
  </div>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
  <script>
    window.__timelines = window.__timelines || {};
    const tl1 = gsap.timeline({ paused: true });
    tl1.to("#hero-title", { y: 40, duration: 2 }, 0);
    const tl2 = gsap.timeline({ paused: true });
    tl2.to("#card-box", { x: 80, duration: 2 }, 0.5);
    window.__timelines.main = tl1;
    window.__timelines.scene2 = tl2;
  </script>
</body>
</html>`,
      "utf8",
    );
    server.appHandle.context.studioHandle.invalidateProjectSignature(projectDir);
    server.appHandle.context.studioHandle.emitFileChange(projectId, "index.html");
    await new Promise((r) => setTimeout(r, 1200));
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid="timeline-loading-disabled-overlay"]') &&
        document.querySelectorAll("[data-clip]").length >= 3,
      { timeout: 25_000 },
    );

    const lookMulti = await invokeMcp(projectId, "studio_look", {});
    const multiEls = (lookMulti.result.elements ?? []) as Array<{ handle: string; label: string; tag: string }>;
    const heroEl = multiEls.find((e) => e.tag === "h1");
    const cardEl = multiEls.find((e) => e.tag === "div" && e.label.toLowerCase().includes("card"));
    expect(heroEl).toBeDefined();
    expect(cardEl).toBeDefined();

    // 6a. Unselected-handle studio_inspect returns GSAP animations without prior studio_select
    const unselectedInspect = await invokeMcp(projectId, "studio_inspect", { handle: heroEl!.handle });
    expect(unselectedInspect.result.ok).toBe(true);
    expect(unselectedInspect.result.isCurrentSelection).toBe(false);
    expect((unselectedInspect.result.animations as unknown[]).length).toBeGreaterThanOrEqual(1);

    // 6b. Multi-timeline studio_transform MOVE + RESIZE both succeed via fallback (no "computed at runtime" failure!)
    const multiMoveP = invokeMcp(projectId, "studio_transform", {
      handle: cardEl!.handle,
      x: 45,
      y: -20,
    });
    const moveAccept = await page.waitForSelector('[data-rehearsal-accept="true"]', { timeout: 4_000 }).catch(() => null);
    if (moveAccept) await moveAccept.click();
    const multiMoveRes = await multiMoveP;
    if (!multiMoveRes.result.ok) {
      throw new Error(`multiMoveRes failed: ${JSON.stringify(multiMoveRes.result)}`);
    }
    expect(multiMoveRes.result.ok).toBe(true);
    expect((multiMoveRes.result.applied as string[]) ?? []).toContain("move");

    const multiResizeP = invokeMcp(projectId, "studio_transform", {
      handle: cardEl!.handle,
      width: 420,
      height: 170,
    });
    const resizeAccept = await page.waitForSelector('[data-rehearsal-accept="true"]', { timeout: 4_000 }).catch(() => null);
    if (resizeAccept) await resizeAccept.click();
    const multiResizeRes = await multiResizeP;
    expect(multiResizeRes.result.ok).toBe(true);
    expect((multiResizeRes.result.applied as string[]) ?? []).toContain("resize");

    // 6c. Live studio_set_style(target: "rule") strips conflicting inline style="color: #ef4444" on #hero-title!
    const ruleFixP = invokeMcp(projectId, "studio_set_style", {
      handle: heroEl!.handle,
      styles: { color: "#22c55e" },
      target: "rule",
    });
    const ruleAccept = await page.waitForSelector('[data-rehearsal-accept="true"]', { timeout: 4_000 }).catch(() => null);
    if (ruleAccept) await ruleAccept.click();
    const ruleFixRes = await ruleFixP;
    expect(ruleFixRes.result.ok).toBe(true);
    expect(ruleFixRes.result.appliedVia).toBe("rule");
    const updatedHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(updatedHtml).toContain("#22c55e");
    expect(updatedHtml).not.toContain("#ef4444");

    // 6d. BeatStrip SSE hot-refresh after studio_timeline_markers({ action: "sync_beats" })
    const beatFetchUrls: string[] = [];
    const onBeatReq = (req: import("puppeteer-core").HTTPRequest) => {
      if (req.url().includes("beats%2Fassets%2Fbgm.wav.json") || req.url().includes("beats/assets/bgm.wav.json")) {
        beatFetchUrls.push(req.url());
      }
    };
    page.on("request", onBeatReq);
    const syncBeatsP = invokeMcp(projectId, "studio_timeline_markers", {
      action: "sync_beats",
      audioPath: "assets/bgm.wav",
    });
    const syncAccept = await page.waitForSelector('[data-rehearsal-accept="true"]', { timeout: 4_000 }).catch(() => null);
    if (syncAccept) await syncAccept.click();
    const syncBeatsRes = await syncBeatsP;
    expect(syncBeatsRes.result.ok).toBe(true);
    expect(Number(syncBeatsRes.result.beatCount)).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 1000));
    page.off("request", onBeatReq);
    expect(beatFetchUrls.length).toBeGreaterThanOrEqual(1);

    // 6e. Inline <video controls> playback inside ConversationThread ToolCallCapsule via HTTP 206!
    const previewRes = await invokeMcp(projectId, "studio_render_preview", {
      start: 0,
      end: 0.8,
      fps: 8,
      resolution: "480p",
    });
    expect(previewRes.result.ok).toBe(true);
    const previewVideo = previewRes.result.video as { streamUrl: string };
    const previewSheet = previewRes.result.contactSheet as { streamUrl: string };
    expect(previewVideo.streamUrl).toContain("/media-stream/.cut-cache/previews/");

    const turnVidId = `turn_video_preview_e2e`;
    const evVidStart = repo.appendStreamEvent(activeSessionId!, turnVidId, "turn_started", {
      prompt: "Render sub-range motion preview",
    });
    const turnVid = repo.createTurn({
      id: turnVidId,
      sessionId: activeSessionId!,
      seqStart: evVidStart.seq,
      prompt: "Render sub-range motion preview",
      agentId: "sandbox",
    });
    repo.appendStreamEvent(activeSessionId!, turnVid.id, "tool_call_start", {
      toolCallId: "tc-vid-1",
      toolName: "call_mcp_tool",
      args: { ServerName: "cut_studio", ToolName: "studio_render_preview", Arguments: { start: 0, end: 0.8 } },
    });
    const sanitizedVid = sanitizeStreamEventPayload("tool_call_result", {
      toolCallId: "tc-vid-1",
      toolName: "call_mcp_tool",
      isError: false,
      result: {
        ok: true,
        start: 0,
        end: 0.8,
        video: { streamUrl: previewVideo.streamUrl },
        contactSheet: { streamUrl: previewSheet.streamUrl },
        _mcpImages: [{ mimeType: "image/jpeg", data: "B".repeat(2048) }],
      },
    });
    repo.appendStreamEvent(activeSessionId!, turnVid.id, "tool_call_result", sanitizedVid);
    const evVidDone = repo.appendStreamEvent(activeSessionId!, turnVid.id, "turn_completed", {});
    repo.finishTurn(turnVid.id, { status: "completed", seqEnd: evVidDone.seq });

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-preview-pan-surface="true"]', { timeout: 20_000 });
    await waitForText(page, "studio_render_preview", 15_000);
    await page.waitForFunction(
      () => {
        const videos = Array.from(document.querySelectorAll<HTMLVideoElement>("video"));
        return videos.some(
          (v) =>
            v.src.includes("/media-stream/.cut-cache/previews/") &&
            v.readyState >= 1 &&
            v.videoWidth > 0,
        );
      },
      { timeout: 15_000 },
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server500s).toEqual([]);
  }, 180_000);
});
