import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const SCREENSHOT_DIR =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/e7d71b63-c09a-46bc-9c8a-9429831e7754/scratch/browser_e2e_screenshots";

const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";

const CHROMIUM_FALLBACK_PATH = "/usr/bin/chromium";

interface LayoutGeometryReport {
  scrollWidth: number;
  innerWidth: number;
  scrollHeight: number;
  innerHeight: number;
  horizontalOverflow: boolean;
  headerVisible: boolean;
  headerButtonsCount: number;
  composerVisible: boolean;
  composerNotClipped: boolean;
  previewSurfaceRect: { left: number; top: number; width: number; height: number } | null;
  overlayRect: { left: number; top: number; width: number; height: number } | null;
}

async function connectOrLaunchBrowser(): Promise<{
  browser: Browser;
  connectedExternal: boolean;
}> {
  if (existsSync(DEVTOOLS_ACTIVE_PORT_PATH)) {
    try {
      const lines = readFileSync(DEVTOOLS_ACTIVE_PORT_PATH, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const port = Number(lines[0]);
      if (Number.isFinite(port) && port > 0) {
        const browser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${port}`,
          defaultViewport: null,
        });
        return { browser, connectedExternal: true };
      }
    } catch {
      // fall back to launching headless chromium
    }
  }

  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_FALLBACK_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
  return { browser, connectedExternal: false };
}

async function clickButtonByText(
  page: Page,
  needle: string,
  options: { exact?: boolean; rootSelector?: string } = {},
): Promise<void> {
  const { exact = false, rootSelector } = options;
  await page.waitForFunction(
    (txt: string, isExact: boolean, rootSel?: string) => {
      const root = rootSel ? document.querySelector(rootSel) : document;
      if (!root) return false;
      const buttons = Array.from(root.querySelectorAll("button"));
      return buttons.some((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const rect = b.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const content = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? content === txt : content.includes(txt);
      });
    },
    { timeout: 15_000 },
    needle,
    exact,
    rootSelector,
  );

  const clicked = await page.evaluate(
    (txt: string, isExact: boolean, rootSel?: string) => {
      const root = rootSel ? document.querySelector(rootSel) : document;
      if (!root) return false;
      const buttons = Array.from(root.querySelectorAll("button"));
      const target = buttons.find((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const rect = b.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const content = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? content === txt : content.includes(txt);
      });
      if (!target) return false;
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
      (target as HTMLButtonElement).click();
      return true;
    },
    needle,
    exact,
    rootSelector,
  );

  if (!clicked) {
    throw new Error(`Failed to click button matching "${needle}"`);
  }
}

async function waitForText(page: Page, needle: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (txt: string) => (document.body.innerText ?? "").includes(txt),
    { timeout },
    needle,
  );
}

async function inspectLayoutGeometry(page: Page, expectComposer: boolean): Promise<LayoutGeometryReport> {
  return page.evaluate((checkComposer: boolean) => {
    const doc = document.documentElement;
    const scrollWidth = doc.scrollWidth;
    const innerWidth = window.innerWidth;
    const scrollHeight = doc.scrollHeight;
    const innerHeight = window.innerHeight;

    const header = document.querySelector("header");
    const headerRect = header?.getBoundingClientRect();
    const headerButtons = header ? Array.from(header.querySelectorAll("button")) : [];
    const visibleHeaderButtons = headerButtons.filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.right <= innerWidth + 2 && r.bottom <= innerHeight;
    });

    const composerTa = document.querySelector(
      'textarea[placeholder*="Describe edits"], textarea[placeholder*="Agent is running"]',
    );
    const composerRect = composerTa?.getBoundingClientRect();

    const surface = document.querySelector('[data-preview-pan-surface="true"]');
    const surfaceRect = surface?.getBoundingClientRect() ?? null;
    const overlay = surface?.querySelector(":scope > div.z-40");
    const overlayRect = overlay?.getBoundingClientRect() ?? null;

    return {
      scrollWidth,
      innerWidth,
      scrollHeight,
      innerHeight,
      horizontalOverflow: scrollWidth > innerWidth + 1,
      headerVisible: Boolean(headerRect && headerRect.height > 0 && headerRect.width > 0),
      headerButtonsCount: visibleHeaderButtons.length,
      composerVisible: !checkComposer || Boolean(composerRect && composerRect.height > 0 && composerRect.width > 0),
      composerNotClipped:
        !checkComposer ||
        Boolean(
          composerRect &&
            composerRect.left >= 0 &&
            composerRect.right <= innerWidth + 2 &&
            composerRect.bottom <= innerHeight + 2,
        ),
      previewSurfaceRect: surfaceRect
        ? {
            left: Math.round(surfaceRect.left),
            top: Math.round(surfaceRect.top),
            width: Math.round(surfaceRect.width),
            height: Math.round(surfaceRect.height),
          }
        : null,
      overlayRect: overlayRect
        ? {
            left: Math.round(overlayRect.left),
            top: Math.round(overlayRect.top),
            width: Math.round(overlayRect.width),
            height: Math.round(overlayRect.height),
          }
        : null,
    };
  }, expectComposer);
}

describe("Browser E2E Acceptance (Headless Chromium CDP)", () => {
  let tmpRoot: string;
  let allowedRoot: string;
  let sampleHostDir: string;
  let projectsDir: string;
  let snapshotsDir: string;
  let dbPath: string;
  let tokenFilePath: string;
  let settingsKeyFile: string;
  let historyRoot: string;
  let savedFsRoots: string | undefined;
  let srv: CutRunningServer;
  let internalSecret: string;

  let browser: Browser | null = null;
  let connectedExternal = false;
  let browserContext: BrowserContext | null = null;

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });

    tmpRoot = mkdtempSync(join(tmpdir(), "cut-browser-e2e-"));
    allowedRoot = join(tmpRoot, "allowed");
    sampleHostDir = join(allowedRoot, "sample-host-film");
    projectsDir = join(allowedRoot, "projects");
    snapshotsDir = join(tmpRoot, "snapshots");
    dbPath = join(tmpRoot, "cut.db");
    tokenFilePath = join(tmpRoot, "auth.token");
    settingsKeyFile = join(tmpRoot, "settings.key");
    historyRoot = join(tmpRoot, "history");

    mkdirSync(sampleHostDir, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(snapshotsDir, { recursive: true });
    mkdirSync(historyRoot, { recursive: true });

    writeFileSync(
      join(sampleHostDir, "index.html"),
      `<!doctype html><html><body><div data-composition-id="main" data-width="1920" data-height="1080" data-duration="5"><h1>Sample</h1></div></body></html>`,
      "utf8",
    );
    writeFileSync(join(sampleHostDir, "hyperframes.json"), "{}", "utf8");

    savedFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = `${allowedRoot}:${projectsDir}`;

    srv = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      dbPath,
      tokenFilePath,
      settingsKeyFile,
      projectsDir,
      snapshotsDir,
      historyRoot,
      authToken: "e2e-secret-token",
    });

    internalSecret = srv.appHandle.context.tokenStore.internalMcpSecret;
    const conn = await connectOrLaunchBrowser();
    browser = conn.browser;
    connectedExternal = conn.connectedExternal;
  });

  afterAll(async () => {
    if (browserContext) {
      await browserContext.close().catch(() => undefined);
      browserContext = null;
    }
    if (browser) {
      if (connectedExternal) {
        await browser.disconnect().catch(() => undefined);
      } else {
        await browser.close().catch(() => undefined);
      }
      browser = null;
    }
    if (savedFsRoots === undefined) {
      delete process.env.CUT_FS_ROOTS;
    } else {
      process.env.CUT_FS_ROOTS = savedFsRoots;
    }
    await srv.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("completes the full P1+P2+P3 Cut studio user journey and headless fallback", async () => {
    expect(browser).not.toBeNull();
    browserContext = await browser!.createBrowserContext();
    const page = await browserContext.newPage();

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const server500s: Array<{ url: string; status: number }> = [];
    let allowExpected401ConsoleError = true;

    page.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (allowExpected401ConsoleError && text.includes("401")) {
          return;
        }
        consoleErrors.push(text);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        server500s.push({ url: res.url(), status: res.status() });
      }
    });

    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });

    // 1. Login screen: wrong token error, then valid login + reload persistence
    await page.goto(`${srv.origin}/?lang=en`, { waitUntil: "networkidle0" });
    await page.waitForSelector("#cut-auth-token", { timeout: 15_000 });
    await page.screenshot({ path: join(SCREENSHOT_DIR, "01-login.png") });

    await page.type("#cut-auth-token", "wrong-token");
    await clickButtonByText(page, "Unlock Studio");
    await page.waitForSelector('[role="alert"]', { timeout: 10_000 });
    const alertText = await page.$eval('[role="alert"]', (el) => el.textContent ?? "");
    expect(alertText.length).toBeGreaterThan(3);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "01b-login-error.png") });

    // Replace with valid token
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>("#cut-auth-token");
      if (input) input.focus();
    });
    await page.keyboard.down("Control");
    await page.keyboard.press("KeyA");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
    await page.type("#cut-auth-token", "e2e-secret-token");
    allowExpected401ConsoleError = false;
    await clickButtonByText(page, "Unlock Studio");

    await waitForText(page, "Blank Project");
    await waitForText(page, "Import Directory");

    // Verify cut_session cookie persists across reload
    const cookies = await page.cookies();
    const sessionCookie = cookies.find((c) => c.name === "cut_session");
    expect(sessionCookie).toBeDefined();
    expect(sessionCookie?.httpOnly).toBe(true);

    await page.reload({ waitUntil: "networkidle0" });
    await waitForText(page, "Blank Project");

    // 2. Home workspace: Make / Reference / Script tabs, Import Host Directory modal, Blank project
    await clickButtonByText(page, "Reference", { exact: true });
    await waitForText(page, "Drop a reference video here");
    await clickButtonByText(page, "Script", { exact: true });
    await page.waitForSelector('textarea[placeholder*="voiceover script"]', { timeout: 5_000 });
    await clickButtonByText(page, "Make", { exact: true });
    await page.screenshot({ path: join(SCREENSHOT_DIR, "02-home-dark.png") });

    await clickButtonByText(page, "Import Directory");
    await page.waitForSelector('[role="dialog"][aria-label="Import Host Directory"]', {
      timeout: 10_000,
    });
    await waitForText(page, "sample-host-film");
    await page.screenshot({ path: join(SCREENSHOT_DIR, "02b-import-modal.png") });
    await clickButtonByText(page, "Cancel", {
      rootSelector: '[role="dialog"][aria-label="Import Host Directory"]',
    });

    const homeGeom = await inspectLayoutGeometry(page, false);
    expect(homeGeom.horizontalOverflow).toBe(false);
    expect(homeGeom.headerVisible).toBe(true);

    // Create Blank Project
    await page.type('input[placeholder*="Project title"]', "E2E Demo Film");
    await clickButtonByText(page, "Blank Project");

    // 3. Studio Workspace: #project/<id>, <StudioApp> mounts, preview iframe, MCP: Browser active
    await page.waitForFunction(
      () => window.location.hash.startsWith("#project/"),
      { timeout: 15_000 },
    );
    const projectId = await page.evaluate(() =>
      decodeURIComponent(window.location.hash.slice("#project/".length).split("?")[0] ?? ""),
    );
    expect(projectId.length).toBeGreaterThan(3);

    await page.waitForSelector('[data-preview-pan-surface="true"]', { timeout: 25_000 });
    await page.waitForFunction(
      () => {
        const player = document.querySelector(
          '[data-preview-pan-surface="true"] hyperframes-player',
        );
        const iframe =
          player?.shadowRoot?.querySelector("iframe") ??
          document.querySelector('[data-preview-pan-surface="true"] iframe');
        if (!iframe) return false;
        const r = iframe.getBoundingClientRect();
        return r.width > 100 && r.height > 100;
      },
      { timeout: 25_000 },
    );
    await waitForText(page, "MCP: Browser", 25_000);

    // Verify StudioSplash cleared (timeline loading overlay gone and timeline clips loaded)
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-testid="timeline-loading-disabled-overlay"]') &&
        document.querySelectorAll("[data-clip]").length > 0,
      { timeout: 20_000 },
    );

    const mcpStatusRes = await page.evaluate(async (pid: string) => {
      const r = await fetch(`/api/projects/${encodeURIComponent(pid)}/mcp-status`);
      return r.json() as Promise<{ mode: string; connectedClients: number; registeredTools: string[] }>;
    }, projectId);
    expect(mcpStatusRes.mode).toBe("browser");
    expect(mcpStatusRes.connectedClients).toBeGreaterThanOrEqual(1);
    expect(mcpStatusRes.registeredTools.length).toBeGreaterThanOrEqual(13);
    expect(mcpStatusRes.registeredTools).toContain("studio_playback");

    const studioGeom = await inspectLayoutGeometry(page, true);
    expect(studioGeom.horizontalOverflow).toBe(false);
    expect(studioGeom.headerVisible).toBe(true);
    expect(studioGeom.headerButtonsCount).toBeGreaterThanOrEqual(4);
    expect(studioGeom.composerVisible).toBe(true);
    expect(studioGeom.composerNotClipped).toBe(true);
    expect(studioGeom.previewSurfaceRect).not.toBeNull();
    expect(studioGeom.previewSurfaceRect!.width).toBeGreaterThan(200);
    expect(studioGeom.previewSurfaceRect!.height).toBeGreaterThan(150);
    expect(studioGeom.overlayRect).toEqual(studioGeom.previewSurfaceRect);

    // Verify bottom-center CanvasAnnotationOverlay pill buttons fit inside [data-preview-pan-surface="true"] with zero clipping
    const pillButtonChecks = await page.evaluate(() => {
      const surf = document.querySelector('[data-preview-pan-surface="true"]');
      if (!surf) return [];
      const surfRect = surf.getBoundingClientRect();
      const overlay = surf.querySelector(":scope > div.z-40");
      if (!overlay) return [];
      const buttons = Array.from(overlay.querySelectorAll("button"));
      const expectedLabels = ["Select", "Draw", "Comment", "Range", "+ Pin"];
      return expectedLabels.map((label) => {
        const btn = buttons.find((b) => (b.textContent ?? "").includes(label));
        if (!btn) {
          return { label, found: false, fitsInsideSurface: false, textNotClipped: false };
        }
        const r = btn.getBoundingClientRect();
        const fitsInsideSurface =
          r.width > 0 &&
          r.height > 0 &&
          r.left >= surfRect.left - 1 &&
          r.right <= surfRect.right + 1 &&
          r.top >= surfRect.top - 1 &&
          r.bottom <= surfRect.bottom + 1;
        const textNotClipped =
          btn.scrollWidth <= btn.clientWidth + 2 && btn.scrollHeight <= btn.clientHeight + 2;
        return {
          label,
          found: true,
          fitsInsideSurface,
          textNotClipped,
          btnRect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
          surfRect: { left: surfRect.left, right: surfRect.right, top: surfRect.top, bottom: surfRect.bottom },
        };
      });
    });
    expect(pillButtonChecks).toHaveLength(5);
    for (const check of pillButtonChecks) {
      expect(check.found).toBe(true);
      expect(check.fitsInsideSurface).toBe(true);
      expect(check.textNotClipped).toBe(true);
    }

    await page.screenshot({ path: join(SCREENSHOT_DIR, "03-studio-workspace.png") });

    // 4. Draw (D) -> Comment (C) -> Range (R) -> + Pin Selected (V) -> Pending Video Edits tray
    const surfaceBox = await page.$eval('[data-preview-pan-surface="true"]', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const cx = surfaceBox.x + surfaceBox.width * 0.5;
    const drawY = surfaceBox.y + surfaceBox.height * 0.74;

    // 4a. Draw (D) - draw in lower half below the floating Draw toolbar
    await clickButtonByText(page, "Draw");
    await page.waitForSelector('input[placeholder="Sketch note…"]', { timeout: 5_000 });
    await page.mouse.move(cx - 50, drawY - 12);
    await page.mouse.down();
    await page.mouse.move(cx + 50, drawY + 12, { steps: 8 });
    await page.mouse.up();
    await page.type('input[placeholder="Sketch note…"]', "Make headline gold #f5c542");

    const annotationPostPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/cut/projects/${encodeURIComponent(projectId)}/annotations`) &&
        res.request().method() === "POST",
    );
    await clickButtonByText(page, "Save", {
      exact: true,
      rootSelector: '[data-preview-pan-surface="true"] > div.z-40',
    });
    const annotationRes = await annotationPostPromise;
    expect([200, 201]).toContain(annotationRes.status());

    await waitForText(page, "Pending Video Edits");
    await page.waitForFunction(
      () => {
        const img = document.querySelector<HTMLImageElement>('img[alt^="Annotation"]');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      },
      { timeout: 10_000 },
    );

    // 4b. Comment (C)
    await clickButtonByText(page, "Comment");
    await page.mouse.click(cx + 25, surfaceBox.y + surfaceBox.height * 0.45);
    await page.waitForSelector('input[placeholder="What should change here?"]', { timeout: 5_000 });
    await page.type('input[placeholder="What should change here?"]', 'Set text to "E2E Updated"');
    await clickButtonByText(page, "Add Pin");
    await waitForText(page, "#2 Comment");

    // 4c. Range (R)
    await clickButtonByText(page, "Range");
    await page.waitForSelector('input[placeholder="Instruction for this time interval…"]', {
      timeout: 5_000,
    });
    await page.type(
      'input[placeholder="Instruction for this time interval…"]',
      "Keep intro timing tight",
    );
    await clickButtonByText(page, "Add Range");
    await waitForText(page, "#3 Range");

    // 4d. Select clip in timeline + click "+ Pin Selected"
    await clickButtonByText(page, "Select");
    const clipClicked = await page.evaluate(() => {
      const clips = Array.from(document.querySelectorAll<HTMLElement>("[data-clip]"));
      const target = clips.find((c) => (c.textContent ?? "").includes("title")) ?? clips[0];
      if (!target) return false;
      target.click();
      return true;
    });
    expect(clipClicked).toBe(true);
    await clickButtonByText(page, "+ Pin", {
      rootSelector: '[data-preview-pan-surface="true"] > div.z-40',
    });
    await waitForText(page, "Send 4 edits", 10_000);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "04-draw-comment-pending.png") });

    // 5. Autocomplete menus (@, #, /) + keyboard selection adds context chips
    const composerSelector =
      'textarea[placeholder*="Describe edits"], textarea[placeholder*="Agent is running"]';
    await page.focus(composerSelector);
    await page.type(composerSelector, "@");
    await waitForText(page, "Reference context (layers, assets, playhead, projects)");
    await page.screenshot({ path: join(SCREENSHOT_DIR, "05-autocomplete-menus.png") });
    await page.keyboard.press("Enter");
    await waitForText(page, "Playhead (");

    await page.type(composerSelector, "#");
    await waitForText(page, "Workflow tools");
    await page.keyboard.press("Enter");

    await page.type(composerSelector, "/");
    await waitForText(page, "Commands & HyperFrames skills");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");

    // Verify at least 3 mention chips rendered
    const chipsCount = await page.evaluate(() => {
      return document.querySelectorAll('button[aria-label^="Remove "]').length;
    });
    expect(chipsCount).toBeGreaterThanOrEqual(3);

    // 6. Send Pending Edits to Sandbox agent -> live streaming + MCP tools + Turn Diff + preview update
    await clickButtonByText(page, "Send 4 edits");

    await page.waitForFunction(
      () => {
        const text = document.body.innerText ?? "";
        return (
          text.includes("completed") &&
          text.includes("studio_look") &&
          text.includes("studio_seek") &&
          text.includes("studio_frame") &&
          text.includes("studio_set_text") &&
          text.includes("studio_set_style")
        );
      },
      { timeout: 30_000 },
    );

    // Verify Turn Diff summary renders and index.html updated
    await waitForText(page, "file changed", 10_000);
    const indexAfterTurn = readFileSync(join(projectsDir, "e2e-demo-film", "index.html"), "utf8");
    expect(indexAfterTurn).toContain("E2E Updated");
    expect(indexAfterTurn).toContain("#f5c542");

    await page.screenshot({ path: join(SCREENSHOT_DIR, "06-agent-turn-complete.png") });

    // 7. Undo Turn -> reverts index.html and marks turn rolled_back
    await clickButtonByText(page, "Undo Turn");
    await waitForText(page, "rolled_back", 15_000);
    const indexAfterUndo = readFileSync(join(projectsDir, "e2e-demo-film", "index.html"), "utf8");
    expect(indexAfterUndo).toContain("E2E Demo Film");
    expect(indexAfterUndo).not.toContain("E2E Updated");
    await waitForText(page, "E2E Demo Film", 10_000);
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "07-undo-turn.png") });

    // 8. Switch Permission Mode to Ask -> prompt triggers permission_request -> Allow Once -> completes
    await page.select('select[aria-label="Permission mode"]', "ask");
    await page.type(composerSelector, "Make headline color #3b82f6");
    await clickButtonByText(page, "Send", { exact: true });

    await waitForText(page, "Permission Required", 15_000);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "08-permission-ask.png") });
    await clickButtonByText(page, "Allow Once");

    await page.waitForFunction(
      () => {
        const text = (document.body.innerText ?? "").toLowerCase();
        const completedMatches = text.match(/\bcompleted\b/g) ?? [];
        return text.includes("allow once") && completedMatches.length >= 1;
      },
      { timeout: 25_000 },
    );

    // 9. Reload browser page -> afterSeq WS replay restores full conversation turns/events
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-preview-pan-surface="true"]', { timeout: 20_000 });
    await waitForText(page, "rolled_back", 15_000);
    await waitForText(page, "Make headline color #3b82f6", 15_000);
    await waitForText(page, "studio_set_style", 15_000);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "09-afterseq-reload.png") });

    // 10a. Web PTY Terminal drawer (xterm) -> run echo CUT_PTY_OK & verify output
    await clickButtonByText(page, "Terminal");
    await page.waitForSelector(".xterm-helper-textarea", { timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const hdr = Array.from(document.querySelectorAll("div")).find((d) =>
          (d.textContent ?? "").includes("Terminal"),
        );
        return Boolean(hdr);
      },
      { timeout: 10_000 },
    );
    await new Promise((r) => setTimeout(r, 400));
    await page.click(".xterm-screen");
    await page.keyboard.type("echo CUT_PTY_OK");
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => {
        const rows = document.querySelector(".xterm-rows");
        return Boolean(rows && (rows.textContent ?? "").includes("CUT_PTY_OK"));
      },
      { timeout: 15_000 },
    );
    await page.screenshot({ path: join(SCREENSHOT_DIR, "10-terminal-settings-paper.png") });

    // 10b. Settings modal
    await clickButtonByText(page, "Settings");
    await page.waitForSelector('[role="dialog"][aria-label="Studio Settings"]', {
      timeout: 10_000,
    });
    await page.screenshot({ path: join(SCREENSHOT_DIR, "10b-settings.png") });

    // 10c. Toggle paper light theme
    await clickButtonByText(page, "Warm Paper", {
      rootSelector: '[role="dialog"][aria-label="Studio Settings"]',
    });
    const activeTheme = await page.evaluate(() =>
      document.documentElement.getAttribute("data-theme"),
    );
    expect(activeTheme).toBe("paper");
    await page.click('button[aria-label="Close settings"]');
    await page.screenshot({ path: join(SCREENSHOT_DIR, "10c-paper-theme.png") });

    // Close terminal for clean mobile studio check
    await page.click('button[aria-label="Close terminal"]');

    // 10d. Mobile 390x844 Studio & Home layout checks
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await new Promise((r) => setTimeout(r, 250));
    const mobileStudioGeom = await inspectLayoutGeometry(page, false);
    expect(mobileStudioGeom.horizontalOverflow).toBe(false);
    expect(mobileStudioGeom.headerVisible).toBe(true);

    // Resizing from desktop to 390px must collapse or overlay the sidebar without crushing Studio
    const mobileStudioPane = await page.evaluate(() => {
      const aside = document.querySelector("aside");
      const asideStyle = aside ? getComputedStyle(aside) : null;
      const asideCollapsedOrOverlay =
        !aside ||
        aside.getBoundingClientRect().width === 0 ||
        asideStyle?.position === "fixed" ||
        asideStyle?.position === "absolute";
      const surface = document.querySelector('[data-preview-pan-surface="true"]');
      const surfaceRect = surface?.getBoundingClientRect() ?? null;
      const studioContainer =
        surface?.closest(".flex-1.min-w-0.min-h-0.flex.flex-col") ??
        document.querySelector('[data-studio-fullscreen-target]')?.parentElement;
      const containerRect = studioContainer?.getBoundingClientRect() ?? null;
      return {
        asideCollapsedOrOverlay,
        containerWidth: containerRect?.width ?? 0,
        surfaceWidth: surfaceRect?.width ?? 0,
      };
    });
    expect(mobileStudioPane.asideCollapsedOrOverlay).toBe(true);
    expect(mobileStudioPane.containerWidth).toBeGreaterThanOrEqual(300);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "11b-mobile-studio.png") });

    await page.click('button[title="Back to Home"]');
    await waitForText(page, "Blank Project", 15_000);
    await new Promise((r) => setTimeout(r, 200));
    const mobileHomeGeom = await inspectLayoutGeometry(page, false);
    expect(mobileHomeGeom.horizontalOverflow).toBe(false);
    expect(mobileHomeGeom.headerVisible).toBe(true);

    // On Mobile 390x844 Home, "Create & Open Studio" button must not clip its text
    const createBtnCheck = await page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) =>
        (b.textContent ?? "").includes("Create & Open Studio"),
      );
      if (!btn) return null;
      const r = btn.getBoundingClientRect();
      return {
        width: r.width,
        height: r.height,
        right: r.right,
        innerWidth: window.innerWidth,
        scrollHeight: btn.scrollHeight,
        clientHeight: btn.clientHeight,
        scrollWidth: btn.scrollWidth,
        clientWidth: btn.clientWidth,
        noVerticalClip: btn.scrollHeight <= btn.clientHeight + 2,
        noHorizontalClip: btn.scrollWidth <= btn.clientWidth + 2,
        withinViewport: r.left >= 0 && r.right <= window.innerWidth + 1,
      };
    });
    expect(createBtnCheck).not.toBeNull();
    expect(createBtnCheck!.noVerticalClip).toBe(true);
    expect(createBtnCheck!.noHorizontalClip).toBe(true);
    expect(createBtnCheck!.withinViewport).toBe(true);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "11-mobile-home.png") });

    // 11. Close browser page/context -> verify Headless Offline Fallback
    await page.close();
    await browserContext.close();
    browserContext = null;

    let headlessMode = false;
    for (let i = 0; i < 30; i += 1) {
      const stRes = await fetch(`${srv.origin}/api/projects/${encodeURIComponent(projectId)}/mcp-status`, {
        headers: { Authorization: `Bearer e2e-secret-token` },
      });
      const stJson = (await stRes.json()) as { mode: string; connectedClients: number };
      if (stJson.connectedClients === 0 && stJson.mode === "headless") {
        headlessMode = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(headlessMode).toBe(true);

    const lookFallback = await fetch(
      `${srv.origin}/internal/mcp/${encodeURIComponent(projectId)}/invoke`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Cut-Mcp-Secret": internalSecret,
        },
        body: JSON.stringify({ toolName: "studio_look", args: { limit: 20 } }),
      },
    );
    expect(lookFallback.status).toBe(200);
    const lookJson = (await lookFallback.json()) as {
      origin: string;
      result: { ok: boolean; elements?: unknown[] };
    };
    expect(lookJson.origin).toBe("headless");
    expect(lookJson.result.ok).toBe(true);
    expect(Array.isArray(lookJson.result.elements)).toBe(true);

    const frameFallback = await fetch(
      `${srv.origin}/internal/mcp/${encodeURIComponent(projectId)}/invoke`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Cut-Mcp-Secret": internalSecret,
        },
        body: JSON.stringify({ toolName: "studio_frame", args: { time: 0.5, settleMs: 10 } }),
      },
    );
    expect(frameFallback.status).toBe(200);
    const frameJson = (await frameFallback.json()) as {
      origin: string;
      result: { ok: boolean; url?: string };
    };
    expect(frameJson.origin).toBe("headless");
    expect(frameJson.result.ok).toBe(true);
    expect(String(frameJson.result.url)).toContain(`/api/projects/${projectId}/thumbnail/`);

    // Verify zero runtime errors or 500 responses across the full journey
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    expect(server500s).toEqual([]);
  }, 120_000);
});
