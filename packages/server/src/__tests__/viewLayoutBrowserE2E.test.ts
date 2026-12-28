import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const SCREENSHOT_DIR =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/913f92e7-01e7-4a7b-8209-e239b62fb704/scratch/view_layout_screenshots";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const CHROMIUM_FALLBACK_PATH = "/usr/bin/chromium";

async function connectOrLaunchBrowser(): Promise<{ browser: Browser; external: boolean }> {
  if (existsSync(DEVTOOLS_ACTIVE_PORT_PATH)) {
    try {
      const port = Number(
        readFileSync(DEVTOOLS_ACTIVE_PORT_PATH, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)[0],
      );
      if (Number.isFinite(port) && port > 0) {
        const browser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${port}`,
          defaultViewport: null,
        });
        return { browser, external: true };
      }
    } catch {
      // fallback
    }
  }
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_FALLBACK_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
  return { browser, external: false };
}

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

async function dragBy(page: Page, selector: string, dx: number, dy: number): Promise<void> {
  const el = await page.waitForSelector(selector, { timeout: 10_000 });
  if (!el) throw new Error(`Element not found for drag: ${selector}`);
  const box = await el.boundingBox();
  if (!box) throw new Error(`No bounding box for drag: ${selector}`);
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 150));
}

describe("Workspace View Optimization, Separation, Resizing & Small-px Bottom Compaction", () => {
  let workDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let browser: Browser;
  let external = false;
  let context: BrowserContext;
  let page: Page;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server500s: string[] = [];

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    workDir = mkdtempSync(join(tmpdir(), "cut-view-layout-"));

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "vl-e2e-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir: join(workDir, "projects"),
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const conn = await connectOrLaunchBrowser();
    browser = conn.browser;
    external = conn.external;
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
    if (browser) {
      if (external) browser.disconnect();
      else await browser.close();
    }
    if (server) await server.stop();
    rmSync(workDir, { recursive: true, force: true });
  });

  it("verifies docked split resize, floating detach/drag/resize, View presets, pop-out route, and small-px bottom compaction", async () => {
    await page.goto(`${baseUrl}/?lang=en`, { waitUntil: "networkidle2" });
    await page.waitForSelector('input[type="password"]');
    await page.type('input[type="password"]', "vl-e2e-token");
    await clickButtonByText(page, "Unlock Studio");
    await waitForText(page, "Projects");

    // Create a clean workspace project
    await clickButtonByText(page, "Blank Project");
    await waitForText(page, "MCP: Browser", 25_000);
    await new Promise((r) => setTimeout(r, 400));

    // Extract projectId from hash
    const projectId = await page.evaluate(() => {
      const m = /^#project\/([^?]+)/.exec(window.location.hash);
      return m ? decodeURIComponent(m[1]!) : "";
    });
    expect(projectId).toBeTruthy();

    // 0. Regression guard: no overflow:hidden ancestor between .dv-shell and #root, and
    //    programmatic scrollTop / scrollIntoView() cannot shift the workspace shell.
    await page.waitForSelector(".dv-shell");
    const overflowAudit = await page.evaluate(() => {
      const shell = document.querySelector<HTMLElement>(".dv-shell");
      if (!shell) return { found: false, hiddenAncestors: [] as string[], clippedChecked: 0, scrolledAncestors: [] as string[] };

      const ancestors: HTMLElement[] = [];
      let cur: HTMLElement | null = shell;
      while (cur) {
        ancestors.push(cur);
        if (cur.id === "root") break;
        cur = cur.parentElement;
      }

      const hiddenAncestors: string[] = [];
      let clippedChecked = 0;
      for (const el of ancestors) {
        const oy = getComputedStyle(el).overflowY;
        if (oy === "hidden") {
          hiddenAncestors.push(`${el.tagName}#${el.id}.${el.className}`);
        } else if (oy === "clip") {
          clippedChecked += 1;
        }
      }

      const probe = document.createElement("div");
      probe.style.position = "absolute";
      probe.style.top = "1400px";
      probe.style.left = "0";
      probe.style.width = "10px";
      probe.style.height = "50px";
      probe.style.visibility = "hidden";
      shell.appendChild(probe);

      const scrolledAncestors: string[] = [];
      try {
        for (const el of ancestors) {
          el.scrollTop = 123;
        }
        const hiddenOverlay = document.querySelector<HTMLElement>('.dv-render-overlay[style*="visibility: hidden"]');
        (hiddenOverlay ?? probe).scrollIntoView({ block: "end" });
        probe.scrollIntoView({ block: "end" });
        for (const el of ancestors) {
          if (el.scrollTop !== 0) {
            scrolledAncestors.push(`${el.tagName}#${el.id}.${el.className}=${el.scrollTop}`);
          }
        }
      } finally {
        probe.remove();
      }

      return { found: true, hiddenAncestors, clippedChecked, scrolledAncestors };
    });
    expect(overflowAudit.found).toBe(true);
    expect(overflowAudit.hiddenAncestors).toEqual([]);
    expect(overflowAudit.clippedChecked).toBeGreaterThanOrEqual(4);
    expect(overflowAudit.scrolledAncestors).toEqual([]);

    // 1. Docked Split & Vertical Splitter Drag Resizing + localStorage persistence + double-click reset
    const beforeLeft = await page.$eval('[data-panel-dock="chat"]', (el) => el.getBoundingClientRect().width);
    await dragBy(page, '[data-testid="splitter-left-chat"]', 90, 0);
    const afterLeft = await page.$eval('[data-panel-dock="chat"]', (el) => el.getBoundingClientRect().width);
    expect(afterLeft).toBeGreaterThan(beforeLeft + 60);

    const savedLayout = await page.evaluate(() => localStorage.getItem("cut.layout.v2") ?? "");
    expect(savedLayout).toContain('"leftSidebarWidth"');

    // Double-click splitter to reset back to 360px
    const leftSplitter = await page.$('[data-testid="splitter-left-chat"]');
    const lBox = await leftSplitter!.boundingBox();
    await page.mouse.click(lBox!.x + lBox!.width / 2, lBox!.y + lBox!.height / 2, { count: 2 });
    await new Promise((r) => setTimeout(r, 150));
    const resetLeft = await page.$eval('[data-panel-dock="chat"]', (el) => el.getBoundingClientRect().width);
    expect(Math.abs(resetLeft - 360)).toBeLessThan(8);

    // Open docked Script panel (Studio right dock cleanly hides so no overlap)
    await clickButtonByText(page, "Script", true);
    await waitForText(page, "Edit video like a document");
    await dragBy(page, '[data-testid="splitter-right-creative"]', -40, 0);
    const rightWidth = await page.$eval('[data-panel-dock="creative"]', (el) => el.getBoundingClientRect().width);
    expect(rightWidth).toBeGreaterThan(380);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-01-docked-split-1440.png") });

    // Load sample transcript + cut filler to seed a Pending Edit for small-px compaction check later
    await clickButtonByText(page, "Import", true);
    await clickButtonByText(page, "Sample", true);
    await clickButtonByText(page, "Load Script", true);
    await waitForText(page, "filler cuts suggested");
    await clickButtonByText(page, "Cut all");
    await waitForText(page, "Script Cut");

    // 2. Detach Script panel + Terminal drawer into Floating Windows, drag & resize SE handle
    await page.click('button[aria-label="Float Script panel"]');
    await page.waitForSelector('[data-floating-panel="creative"]');

    await clickButtonByText(page, "Terminal", true);
    await page.waitForSelector('[data-terminal-drawer="true"]');
    await page.click('button[aria-label="Float Terminal"]');
    await page.waitForSelector('[data-floating-panel="terminal"]');

    const beforeFloat = await page.$eval('[data-floating-panel="creative"]', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await dragBy(page, '[data-floating-drag-handle="creative"]', -100, 12);
    await dragBy(page, '[data-floating-resize-se="creative"]', 40, -40);
    const afterFloat = await page.$eval('[data-floating-panel="creative"]', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    expect(afterFloat.x).toBeLessThan(beforeFloat.x - 60);
    expect(afterFloat.w).toBeGreaterThan(beforeFloat.w + 20);
    expect(afterFloat.h).toBeLessThan(beforeFloat.h - 20);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-02-floating-detached-1440.png") });

    // Dock Script first, then Terminal back
    await page.click('button[aria-label="Dock Script"]');
    await page.waitForSelector('[data-panel-dock="creative"]');
    await page.click('button[aria-label="Dock Terminal"]');
    await page.waitForSelector('[data-terminal-drawer="true"]');

    // 3. View Presets -> Focus Canvas & Standalone Pop-out Window Route
    await page.click('button[aria-label="View layout menu"]');
    await waitForText(page, "Layout Presets");
    await clickButtonByText(page, "Focus Canvas");
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-03-focus-canvas-1440.png") });

    // Restore Studio Balanced preset
    await page.click('button[aria-label="View layout menu"]');
    await clickButtonByText(page, "Studio Balanced");
    await new Promise((r) => setTimeout(r, 250));

    // Pop-out Standalone Script window test on second tab
    const popoutPage = await context.newPage();
    await popoutPage.setViewport({ width: 460, height: 700 });
    await popoutPage.goto(`${baseUrl}/?lang=en#project/${encodeURIComponent(projectId)}?standalone=script`, {
      waitUntil: "networkidle2",
    });
    await popoutPage.waitForSelector('[data-standalone-panel="script"]');
    await waitForText(popoutPage, "Click word to seek");
    await popoutPage.screenshot({ path: join(SCREENSHOT_DIR, "vl-04-popout-standalone-script.png") });
    await popoutPage.close();

    // 4. Small-px Bottom Reduction Verification (1024x600 and 820x560)
    // Open Terminal docked (default height 220px on 900px viewport)
    await clickButtonByText(page, "Terminal", true);
    await page.waitForSelector('[data-terminal-drawer="true"]');
    await page.setViewport({ width: 1024, height: 600 });
    await new Promise((r) => setTimeout(r, 350));

    const compactMetrics = await page.evaluate(() => {
      const ws = document.querySelector('[data-cut-workspace="true"]');
      const term = document.querySelector('[data-terminal-drawer="true"]') as HTMLElement | null;
      const composer = document.querySelector('[data-composer-density]');
      const tray = document.querySelector('[data-pending-tray="true"]');
      const pill = document.querySelector('[data-pill-density]');
      return {
        tinyHeight: ws?.getAttribute("data-tiny-height"),
        termHeight: term ? Math.round(term.getBoundingClientRect().height) : 0,
        termStyleHeight: term?.style.height ?? "",
        termComputedHeight: term ? getComputedStyle(term).height : "",
        termInsideFloating: Boolean(term?.closest('[data-floating-panel]')),
        composerDensity: composer?.getAttribute("data-composer-density"),
        trayCollapsed: tray?.getAttribute("data-tray-collapsed"),
        pillDensity: pill?.getAttribute("data-pill-density"),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    expect(compactMetrics.termInsideFloating).toBe(false);
    expect(compactMetrics.tinyHeight).toBe("true");
    expect(compactMetrics.termHeight).toBeLessThanOrEqual(152);
    expect(compactMetrics.termHeight).toBeGreaterThanOrEqual(90);
    expect(compactMetrics.composerDensity).toBe("tiny");
    expect(compactMetrics.horizontalOverflow).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-05-compact-bottom-1024x600.png") });

    // Minimize Terminal to 28px live status strip + test 820x560
    await page.click('button[aria-label="Minimize terminal"]');
    await page.setViewport({ width: 820, height: 560 });
    await new Promise((r) => setTimeout(r, 350));
    const minMetrics = await page.evaluate(() => {
      const term = document.querySelector('[data-terminal-drawer="true"]');
      return {
        minimized: term?.getAttribute("data-terminal-minimized"),
        termHeight: term ? Math.round(term.getBoundingClientRect().height) : 0,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    expect(minMetrics.minimized).toBe("true");
    expect(minMetrics.termHeight).toBeLessThanOrEqual(32);
    expect(minMetrics.horizontalOverflow).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-06-terminal-minimized-820x560.png") });

    // 5. Mobile 390x844 & Warm Paper Desktop Split
    await page.setViewport({ width: 390, height: 844 });
    await new Promise((r) => setTimeout(r, 300));
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(mobileOverflow).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-07-mobile-390x844.png") });

    await page.setViewport({ width: 1440, height: 900 });
    await page.click('button[aria-label="Expand terminal"]');
    await page.click('button[aria-label="Toggle theme"]');
    await clickButtonByText(page, "Script", true);
    await new Promise((r) => setTimeout(r, 350));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "vl-08-warm-paper-split.png") });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server500s).toEqual([]);
  }, 120_000);
});
