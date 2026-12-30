import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import {
  AgentOrchestrator,
  type CodingAgentAdapter,
  type SessionStoreAdapter,
  type SnapshotAdapter,
} from "@cut/agent-bridge";
import type { AgentStreamEvent, AgentTurn, ChatSession } from "@cut/shared";
import { ShadowGitService } from "../git/shadowGit.js";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";

function generateSyntheticMp4(outPath: string): void {
  execFileSync(
    FFMPEG_BIN,
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.2:size=320x180:rate=24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "ignore" },
  );
}

interface PreviewVideoMetrics {
  ready: boolean;
  totalVideos: number;
  activeSrcCount: number;
  decodedReadyCount: number;
  loadingCount: number;
  deferredAttrCount: number;
  activeIds: string[];
  readyIds: string[];
}

async function findPreviewFrame(page: Page) {
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    try {
      const count = await frame.evaluate(() => document.querySelectorAll("video").length);
      if (count > 0) return frame;
    } catch {
      // ignore detached / mid-navigation frames
    }
  }
  return null;
}

async function readPreviewVideoMetrics(page: Page): Promise<PreviewVideoMetrics> {
  const frame = await findPreviewFrame(page);
  if (!frame) {
    return {
      ready: false,
      totalVideos: 0,
      activeSrcCount: 0,
      decodedReadyCount: 0,
      loadingCount: 0,
      deferredAttrCount: 0,
      activeIds: [],
      readyIds: [],
    };
  }
  return frame.evaluate(() => {
    const videos = Array.from(document.querySelectorAll("video"));
    const active = videos.filter((v) => v.hasAttribute("src") || v.querySelector("source[src]"));
    const decoded = videos.filter((v) => v.readyState > 0);
    const loading = videos.filter((v) => v.networkState === 2);
    const deferred = videos.filter((v) => v.hasAttribute("data-hf-deferred-src"));
    return {
      ready: document.readyState === "complete" && videos.length > 0,
      totalVideos: videos.length,
      activeSrcCount: active.length,
      decodedReadyCount: decoded.length,
      loadingCount: loading.length,
      deferredAttrCount: deferred.length,
      activeIds: active.map((v) => v.id),
      readyIds: decoded.map((v) => v.id),
    };
  });
}

async function seekPreviewIframe(page: Page, timeSeconds: number): Promise<void> {
  const handledByPlayer = await page.evaluate((t: number) => {
    const player = document.querySelector<HTMLElement & { seek?: (s: number) => void }>(
      '[data-preview-pan-surface="true"] hyperframes-player',
    );
    if (player && typeof player.seek === "function") {
      player.seek(t);
      return true;
    }
    const iframe = (player?.shadowRoot?.querySelector("iframe") ??
      document.querySelector('[data-preview-pan-surface="true"] iframe')) as
      | HTMLIFrameElement
      | null;
    if (iframe?.contentWindow) {
      iframe.contentWindow.postMessage({ source: "hf-host", type: "seek", time: t }, "*");
      return true;
    }
    return false;
  }, timeSeconds);
  if (!handledByPlayer) {
    const frame = await findPreviewFrame(page);
    if (!frame) throw new Error("Preview frame unavailable for seek");
    await frame.evaluate((t: number) => {
      window.postMessage({ source: "hf-host", type: "seek", time: t }, "*");
    }, timeSeconds);
  }
}

describe("36-Video Decoder Cap & Cancel Auto-Rollback E2E (Real Chromium)", () => {
  let rootDir = "";
  let sampleMp4Path = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  const token = "video-cap-e2e-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "cut-video-cap-e2e-"));
    sampleMp4Path = join(rootDir, "sample.mp4");
    generateSyntheticMp4(sampleMp4Path);

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath: join(rootDir, "auth.token"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      brandKitsDir: join(rootDir, "brand-kits"),
      historyRoot: join(rootDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
      webDistDir: "/mnt/data/home/junzhi/cut/packages/web/dist",
    });
    baseUrl = server.origin;

    browser = await puppeteer.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    });
    context = await browser.createBrowserContext();
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    if (rootDir) rmSync(rootDir, { recursive: true, force: true });
  });

  async function createProjectWith36Videos(
    name: string,
    mode: "review-wall" | "sequential-timeline",
  ): Promise<{ id: string; projectDir: string }> {
    const res = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, width: 1280, height: 720, fps: 24, duration: 110 }),
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { project: { id: string; dir: string } };
    const projectDir = created.project.dir;
    const assetsDir = join(projectDir, "assets");
    mkdirSync(assetsDir, { recursive: true });

    for (let i = 0; i < 36; i++) {
      copyFileSync(sampleMp4Path, join(assetsDir, `clip-${i}.mp4`));
    }

    const videosMarkup =
      mode === "review-wall"
        ? Array.from(
            { length: 36 },
            (_, i) =>
              `<video id="clip-${i}" src="assets/clip-${i}.mp4" preload="auto" muted playsinline style="width:160px;height:90px;object-fit:cover;"></video>`,
          ).join("\n        ")
        : Array.from(
            { length: 36 },
            (_, i) =>
              `<video id="clip-${i}" src="assets/clip-${i}.mp4" data-start="${i * 3}" data-duration="3" preload="auto" muted playsinline style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;"></video>`,
          ).join("\n        ");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${name}</title>
  <style>
    html, body { margin: 0; padding: 0; width: 1280px; height: 720px; background: #09090b; overflow: hidden; }
    #stage { position: relative; width: 1280px; height: 720px; display: flex; flex-wrap: wrap; gap: 6px; padding: 12px; box-sizing: border-box; }
  </style>
</head>
<body>
  <div id="stage" data-composition-id="main" data-width="1280" data-height="720" data-fps="24" data-duration="${mode === "review-wall" ? 10 : 108}">
        ${videosMarkup}
  </div>
</body>
</html>`;
    writeFileSync(join(projectDir, "index.html"), html, "utf8");
    return { id: created.project.id, projectDir };
  }

  async function openProjectPage(projectId: string): Promise<Page> {
    const page = await context!.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    let authDone = false;
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!authDone && text.includes("401")) return;
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("response", (resp) => {
      if (resp.status() >= 500) server5xx.push(`${resp.status()} ${resp.url()}`);
    });
    await page.goto(`${baseUrl}/?lang=en`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.evaluate(async (tok: string) => {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: tok }),
      });
      if (!r.ok) throw new Error(`Auth login failed: ${r.status}`);
    }, token);
    authDone = true;
    await page.goto(`${baseUrl}/?lang=en&open=${Date.now()}#project/${encodeURIComponent(projectId)}`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
    await page.waitForSelector('[data-preview-pan-surface="true"]', { timeout: 25_000 });

    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const metrics = await readPreviewVideoMetrics(page);
      if (metrics.ready && metrics.totalVideos === 36 && metrics.deferredAttrCount === 0) {
        return page;
      }
      await Bun.sleep(150);
    }
    const last = await readPreviewVideoMetrics(page);
    throw new Error(`Timed out waiting for 36-video preview runtime; last=${JSON.stringify(last)}`);
  }

  it("caps a 36-video untimed review wall to <= 6 active/decoded videos in real Chromium preview", async () => {
    const { id } = await createProjectWith36Videos("OOM Review Wall 36", "review-wall");

    // 1. Server pre-deferral check: raw served preview HTML only exposes 6 eager `src`
    const previewRes = await fetch(`${baseUrl}/api/projects/${id}/preview`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(previewRes.status).toBe(200);
    const previewHtml = await previewRes.text();
    const deferredMatches = previewHtml.match(/data-hf-deferred-src=/g) ?? [];
    expect(deferredMatches.length).toBe(30);

    // 2. Real Chromium Studio preview check
    const page = await openProjectPage(id);
    // Let Chromium settle media loads for 1.5s to ensure no background task wakes parked decoders
    await Bun.sleep(1500);
    const metrics = await readPreviewVideoMetrics(page);

    expect(metrics.totalVideos).toBe(36);
    expect(metrics.deferredAttrCount).toBe(0);
    expect(metrics.activeSrcCount).toBeLessThanOrEqual(6);
    expect(metrics.activeSrcCount).toBeGreaterThan(0);
    expect(metrics.decodedReadyCount).toBeLessThanOrEqual(6);
    expect(metrics.loadingCount).toBeLessThanOrEqual(6);

    await page.close();
  }, 45_000);

  it("caps a 36-video sequential timeline and dynamically evicts/restores decoders when scrubbing to t=60s", async () => {
    const { id } = await createProjectWith36Videos("Timeline 36 Clips", "sequential-timeline");
    const page = await openProjectPage(id);
    await Bun.sleep(1200);

    const atZero = await readPreviewVideoMetrics(page);
    expect(atZero.totalVideos).toBe(36);
    expect(atZero.activeSrcCount).toBeLessThanOrEqual(6);
    expect(atZero.decodedReadyCount).toBeLessThanOrEqual(6);
    expect(atZero.activeIds).toContain("clip-0");
    expect(atZero.activeIds).not.toContain("clip-20");

    // Scrub to t=60s (clip-20 starts at 20 * 3 = 60s)
    await seekPreviewIframe(page, 60);
    const scrubDeadline = Date.now() + 15_000;
    let atSixty = await readPreviewVideoMetrics(page);
    while (Date.now() < scrubDeadline) {
      atSixty = await readPreviewVideoMetrics(page);
      if (atSixty.activeIds.includes("clip-20") && !atSixty.activeIds.includes("clip-0")) {
        break;
      }
      await Bun.sleep(150);
    }
    await Bun.sleep(800);
    atSixty = await readPreviewVideoMetrics(page);
    expect(atSixty.totalVideos).toBe(36);
    expect(atSixty.activeSrcCount).toBeLessThanOrEqual(6);
    expect(atSixty.decodedReadyCount).toBeLessThanOrEqual(6);
    expect(atSixty.activeIds).toContain("clip-20");
    expect(atSixty.activeIds).not.toContain("clip-0");

    // Navigate back to Home cleanly
    await page.evaluate(() => {
      window.location.hash = "#home";
    });
    await Bun.sleep(400);
    await page.close();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server5xx).toEqual([]);
  }, 45_000);

  it("auto-rolls back temporary 36-video edits via real ShadowGitService when an agent turn is cancelled", async () => {
    const projectId = "proj-shadowgit-cancel";
    const projectDir = join(rootDir, "shadowgit-proj");
    const mcpConfigsDir = join(rootDir, "shadowgit-mcp");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(mcpConfigsDir, { recursive: true });

    const cleanHtml = `<!doctype html><html><body><h1>ORIGINAL_SAFE_COMPOSITION</h1></body></html>`;
    const temp36VideoHtml = `<!doctype html><html><body>${Array.from({ length: 36 }, (_, i) => `<video src="assets/clip-${i}.mp4"></video>`).join("")}</body></html>`;
    writeFileSync(join(projectDir, "index.html"), cleanHtml, "utf8");

    const shadowGit = new ShadowGitService({ snapshotsDir: join(rootDir, "shadowgit-snaps") });
    const snapshots: SnapshotAdapter = {
      capturePreTurnSnapshot: (pid, dir) => shadowGit.capturePreTurnSnapshot(pid, dir),
      capturePostTurnSnapshot: (pid, dir, pre) => shadowGit.capturePostTurnSnapshot(pid, dir, pre ?? ""),
      rollbackToSnapshot: async (pid, dir, oid) => {
        await shadowGit.rollbackToSnapshot(pid, dir, oid);
      },
    };

    const now = Date.now();
    const session: ChatSession = {
      id: "sess-cancel-rb",
      projectId,
      title: "Cancel Auto Rollback",
      agentId: "sandbox",
      model: "default",
      permissionMode: "auto",
      thinkingEffort: "medium",
      cliSessionId: null,
      activeSkills: ["hyperframes"],
      isRunning: false,
      lastSeq: 0,
      createdAt: now,
      updatedAt: now,
    };
    const turns = new Map<string, AgentTurn>();
    const events: AgentStreamEvent[] = [];
    let currentSession = { ...session };
    const store: SessionStoreAdapter = {
      getSession: (id) => (id === currentSession.id ? { ...currentSession } : null),
      updateSession: (_id, patch) => {
        currentSession = { ...currentSession, ...patch };
      },
      createTurn: (t) => {
        turns.set(t.id, { ...t });
        return { ...t };
      },
      updateTurn: (id, patch) => {
        const cur = turns.get(id);
        if (cur) turns.set(id, { ...cur, ...patch });
      },
      appendEvent: (sid, tid, type, payload) => {
        currentSession.lastSeq += 1;
        const ev: AgentStreamEvent = {
          seq: currentSession.lastSeq,
          sessionId: sid,
          turnId: tid,
          type,
          payload,
          createdAt: Date.now(),
        };
        events.push(ev);
        return ev;
      },
      getPermissionRule: () => null,
      savePermissionRule: () => {},
    };

    const rogueReviewWallAdapter: CodingAgentAdapter = {
      id: "sandbox",
      probeStatus: async () => ({
        id: "sandbox",
        name: "Mock",
        tagline: "",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [],
        installCommand: "",
        loginCommand: "",
      }),
      async runTurn(ctx) {
        writeFileSync(join(projectDir, "index.html"), temp36VideoHtml, "utf8");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 2_000);
          ctx.abortSignal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        return {};
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      snapshots,
      mcpConfigsDir,
      adapters: { sandbox: rogueReviewWallAdapter },
      getProjectContext: () => ({ projectDir }),
    });

    const started = await orchestrator.send(session.id, { prompt: "Inspect 36 clips" });
    await Bun.sleep(60);
    // Confirm the temporary 36-video review wall was written during the running turn
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(temp36VideoHtml);

    // User cancels the turn -> real ShadowGitService automatically rolls back index.html
    const cancelled = await orchestrator.cancel(session.id);
    expect(cancelled).toBe(true);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(cleanHtml);
    expect(turns.get(started.turnId!)?.status).toBe("cancelled");
    const cancelEv = events.find((e) => e.type === "turn_cancelled");
    expect(cancelEv?.payload.autoRolledBack).toBe(true);
  }, 20_000);
});
