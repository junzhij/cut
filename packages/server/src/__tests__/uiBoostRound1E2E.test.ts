import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const WORKSPACE_SKILLS_DIR = "/mnt/data/home/junzhi/cut/.agents/skills";
const CHROMIUM_PATH = "/usr/bin/chromium";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const SCREENSHOT_DIR = process.env.CUT_BOOST_R1_SCREENSHOT_DIR || null;

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
}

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
      // fall through to headless launch
    }
  }
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
  return { browser, external: false };
}

async function waitForText(page: Page, needle: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (txt: string) => (document.body.innerText ?? "").includes(txt),
    { timeout },
    needle,
  );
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
      if (!target) throw new Error(`Missing clickable button: ${txt}`);
      target.scrollIntoView({ block: "nearest" });
      (target as HTMLButtonElement).click();
    },
    needle,
    exact,
  );
}

interface ScrubberAudit {
  deckFound: boolean;
  deckWidth: number;
  overlaps: string[];
  clippedOutsideDeck: string[];
}

async function auditPlayerScrubber(page: Page): Promise<ScrubberAudit> {
  return page.evaluate(() => {
    const deck = document.querySelector<HTMLElement>('[data-testid="player-console-deck"]');
    if (!deck) {
      return { deckFound: false, deckWidth: 0, overlaps: [], clippedOutsideDeck: [] };
    }
    const deckRect = deck.getBoundingClientRect();
    const bar = deck.querySelector<HTMLElement>(".hf-scrubber-bar");
    if (!bar) {
      return {
        deckFound: true,
        deckWidth: Math.round(deckRect.width),
        overlaps: ["missing .hf-scrubber-bar"],
        clippedOutsideDeck: [],
      };
    }

    const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>("button")).filter((btn) => {
      const style = getComputedStyle(btn);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const r = btn.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    });

    const overlaps: string[] = [];
    const clippedOutsideDeck: string[] = [];

    for (let i = 0; i < buttons.length; i++) {
      const a = buttons[i]!;
      const ra = a.getBoundingClientRect();
      const labelA = a.getAttribute("aria-label") || a.textContent?.trim() || `btn-${i}`;
      if (ra.left < deckRect.left - 2 || ra.right > deckRect.right + 2) {
        clippedOutsideDeck.push(`${labelA} (${Math.round(ra.left)}..${Math.round(ra.right)} vs ${Math.round(deckRect.left)}..${Math.round(deckRect.right)})`);
      }
      for (let j = i + 1; j < buttons.length; j++) {
        const b = buttons[j]!;
        const rb = b.getBoundingClientRect();
        const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (overlapX > 1 && overlapY > 1) {
          const labelB = b.getAttribute("aria-label") || b.textContent?.trim() || `btn-${j}`;
          overlaps.push(`${labelA} overlaps ${labelB} by ${Math.round(overlapX)}x${Math.round(overlapY)}px`);
        }
      }
    }

    return {
      deckFound: true,
      deckWidth: Math.round(deckRect.width),
      overlaps,
      clippedOutsideDeck,
    };
  });
}

describe("Boost Round 1: Unified Graphite/Paper Aesthetics, Dock Proportions, Scrubber & Responsive Logic", () => {
  let rootDir = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let browserExternal = false;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  const token = "boost-r1-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    process.env.PATH = `/mnt/data/home/junzhi/.local/bin:${process.env.PATH ?? ""}`;
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-boost-r1-"));

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath: join(rootDir, "auth.token"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      historyRoot: join(rootDir, "history"),
      skillsDir: WORKSPACE_SKILLS_DIR,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    const launched = await connectOrLaunchBrowser();
    browser = launched.browser;
    browserExternal = launched.external;
    context = await browser.createBrowserContext();
  }, 60_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    if (browser) {
      if (browserExternal) browser.disconnect();
      else await browser.close();
    }
    if (server) await server.stop();
    if (rootDir && existsSync(rootDir)) rmSync(rootDir, { recursive: true, force: true });
  });

  it(
    "verifies proportional Dockview sizing, zero scrubber collisions across 1440/1024/390, single-row AgentControlsBar, mobile auto-dock hiding, and Warm Graphite/Paper screenshots",
    async () => {
      const page = await context!.newPage();
      await page.setViewport({ width: 1440, height: 900 });

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          if (!text.includes("401 (Unauthorized)")) consoleErrors.push(text);
        }
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));
      page.on("response", (res) => {
        if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
      });

      // 1. Login -> Home -> New Blank Project
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await waitForText(page, "解锁工作台");
      await maybeScreenshot(page, "r1-01-login-dark.png");

      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "创意生成");
      await maybeScreenshot(page, "r1-02-home-dark.png");

      await clickButtonByText(page, "新建空白项目");
      await waitForText(page, "MCP：实时画布", 30_000);
      await waitForText(page, "未选择任何元素", 20_000);
      await page.waitForSelector('[data-testid="player-console-deck"] .hf-scrubber-bar', {
        timeout: 15_000,
      });
      await new Promise((r) => setTimeout(r, 350));

      // 2. Desktop 1440x900 checks:
      // 2a. Embedded Dockview uses true container width -> spacious Preview (>= 420px)
      const desktopLayout = await page.evaluate(() => {
        const previewSurface = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
        const chatAside = document.querySelector<HTMLElement>('[data-panel-dock="chat"]');
        const modelBtn = document.querySelector<HTMLElement>('[data-model-picker-trigger="true"]');
        const permSelect = document.querySelector<HTMLElement>('select[aria-label="权限模式"]');
        const skillsBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => (b.textContent ?? "").includes("技能") && b.closest('[data-panel-dock="chat"]'),
        );
        const header = document.querySelector("header");
        const bgSurface = getComputedStyle(document.documentElement).getPropertyValue("--cut-surface").trim();
        const dockGroups = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock .dv-groupview")).map((g) => ({
          w: Math.round(g.getBoundingClientRect().width),
          text: g.textContent?.slice(0, 20) ?? "",
        }));
        return {
          previewW: previewSurface ? Math.round(previewSurface.getBoundingClientRect().width) : 0,
          chatW: chatAside ? Math.round(chatAside.getBoundingClientRect().width) : 0,
          headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
          modelY: modelBtn ? Math.round(modelBtn.getBoundingClientRect().top) : -1,
          permY: permSelect ? Math.round(permSelect.getBoundingClientRect().top) : -1,
          skillsY: skillsBtn ? Math.round(skillsBtn.getBoundingClientRect().top) : -1,
          bgSurface,
          dockGroups,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(desktopLayout.overflow).toBe(false);
      expect(desktopLayout.headerH).toBeLessThanOrEqual(42);
      expect(desktopLayout.previewW).toBeGreaterThanOrEqual(420);
      expect(desktopLayout.bgSurface).toBe("#1e1d1b");
      // Single-row Row 2 check (Model, Permission, Skills all aligned on same Y row!)
      expect(desktopLayout.modelY).toBeGreaterThan(0);
      expect(Math.abs(desktopLayout.modelY - desktopLayout.permY)).toBeLessThanOrEqual(6);
      expect(Math.abs(desktopLayout.modelY - desktopLayout.skillsY)).toBeLessThanOrEqual(6);

      // 2b. Zero scrubber button collisions at 1440x900
      const scrub1440 = await auditPlayerScrubber(page);
      expect(scrub1440.deckFound).toBe(true);
      expect(scrub1440.overlaps).toEqual([]);
      expect(scrub1440.clippedOutsideDeck).toEqual([]);

      await maybeScreenshot(page, "r1-03-studio-dark-1440.png");

      // 2c. Open View Layout Menu (verify schematic icons & popover)
      await page.click('[data-testid="view-layout-trigger"]');
      await waitForText(page, "布局预设");
      await maybeScreenshot(page, "r1-04-view-menu-dark.png");
      await page.keyboard.press("Escape");

      // 2d. Stage a Script Cut edit so PendingEditsTray appears, verify non-truncation + composer focus
      await page.click('button[data-creative-tab="script"]');
      await waitForText(page, "像改文档一样剪辑视频");
      await clickButtonByText(page, "导入", true);
      await clickButtonByText(page, "填入示例", true);
      await clickButtonByText(page, "载入文稿", true);
      await waitForText(page, "一键删剪");
      await clickButtonByText(page, "一键删剪");
      await waitForText(page, "待发视频编辑");
      await page.click('textarea');
      await new Promise((r) => setTimeout(r, 200));

      const trayCheck = await page.evaluate(() => {
        const tray = document.querySelector<HTMLElement>('[data-pending-tray="true"]');
        const titleSpan = tray?.querySelector<HTMLElement>("button span.truncate");
        return {
          found: Boolean(tray),
          truncated: titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : true,
        };
      });
      expect(trayCheck.found).toBe(true);
      expect(trayCheck.truncated).toBe(false);
      await maybeScreenshot(page, "r1-05-dark-script-tray-1440.png");

      // Close Script panel & check Warm Paper theme at 1440x900
      await page.click('button[data-creative-tab="script"]');
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 250));
      await maybeScreenshot(page, "r1-06-studio-paper-1440.png");

      // Switch back to Dark Studio for responsive checks
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 200));

      // 3. Compact desktop 1024x600: zero scrubber collisions, portaled SpeedMenu uncrushed,
      //    0.25x speed non-colliding, Volume hover safe, Shortcuts keycap intact, View Menu scrollable
      await page.setViewport({ width: 1024, height: 600 });
      await page.waitForFunction(() => window.innerWidth === 1024, { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 300));
      const scrub1024 = await auditPlayerScrubber(page);
      expect(scrub1024.overlaps).toEqual([]);
      expect(scrub1024.clippedOutsideDeck).toEqual([]);

      // 3a. SpeedMenu at <= 335px deck: portaled above annotation pill, items full-width, 0.25x non-colliding
      const speedTrigger = await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('.hf-scrubber-tools button[aria-haspopup="menu"]');
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      expect(speedTrigger).not.toBeNull();
      await page.mouse.click(speedTrigger!.x, speedTrigger!.y);
      await page.waitForSelector('[role="menu"][aria-label] [role="menuitemradio"]', {
        timeout: 8_000,
      });

      const speedMenu1024 = await page.evaluate(() => {
        const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label]');
        const items = menu ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')) : [];
        return {
          found: Boolean(menu),
          portaledOutsideDeck: Boolean(menu && !menu.closest('[data-testid="player-console-deck"]')),
          minItemWidth: items.length > 0 ? Math.min(...items.map((b) => Math.round(b.getBoundingClientRect().width))) : 0,
          anyItemTruncated: items.some((b) => b.scrollWidth > b.clientWidth + 1),
        };
      });
      expect(speedMenu1024.found).toBe(true);
      expect(speedMenu1024.portaledOutsideDeck).toBe(true);
      expect(speedMenu1024.minItemWidth).toBeGreaterThanOrEqual(52);
      expect(speedMenu1024.anyItemTruncated).toBe(false);

      // Select 0.25x and verify zero collision with Loop button
      await page.evaluate(() => {
        const opt = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find(
          (b) => b.textContent?.trim() === "0.25x",
        );
        opt?.click();
      });
      await new Promise((r) => setTimeout(r, 150));
      const scrub1024Speed025 = await auditPlayerScrubber(page);
      expect(scrub1024Speed025.overlaps).toEqual([]);
      expect(scrub1024Speed025.clippedOutsideDeck).toEqual([]);

      // 3b. Volume hover/focus at 1024x600 stays collision-free
      await page.evaluate(() => {
        const range = document.querySelector<HTMLInputElement>('.hf-scrubber-volume input[type="range"]');
        range?.focus();
      });
      await new Promise((r) => setTimeout(r, 200));
      const scrub1024Vol = await auditPlayerScrubber(page);
      expect(scrub1024Vol.overlaps).toEqual([]);
      expect(scrub1024Vol.clippedOutsideDeck).toEqual([]);

      // 3c. ShortcutsPanel localizes Space keycap as "空格" (never mistranslated "空间混响")
      const shortcutsBtn = await page.evaluate(() => {
        const btns = Array.from(document.querySelectorAll<HTMLButtonElement>(".hf-scrubber-tools button"));
        const last = btns[btns.length - 1];
        if (!last) return null;
        const r = last.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (shortcutsBtn) {
        await page.mouse.click(shortcutsBtn.x, shortcutsBtn.y);
        await new Promise((r) => setTimeout(r, 180));
        const spaceKbdOk = await page.evaluate(() => {
          const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
          if (!dialog) return false;
          const kbds = Array.from(dialog.querySelectorAll("kbd")).map((k) => k.textContent?.trim());
          return kbds.includes("空格") && !(dialog.textContent ?? "").includes("空间混响");
        });
        expect(spaceKbdOk).toBe(true);
        await page.keyboard.press("Escape");
        await new Promise((r) => setTimeout(r, 120));
      }

      // 3d. View Menu at 1024x600 stays inside viewport with internal scroll
      await page.click('[data-testid="view-layout-trigger"]');
      await new Promise((r) => setTimeout(r, 150));
      const viewMenu1024 = await page.evaluate(() => {
        const trigger = document.querySelector<HTMLElement>('[data-testid="view-layout-trigger"]');
        const pop = trigger?.parentElement?.querySelector<HTMLElement>(".cut-popover");
        const pr = pop?.getBoundingClientRect();
        return {
          found: Boolean(pop),
          bottom: pr ? Math.round(pr.bottom) : 9999,
          vh: window.innerHeight,
          overflowY: pop ? getComputedStyle(pop).overflowY : "",
        };
      });
      expect(viewMenu1024.found).toBe(true);
      expect(viewMenu1024.bottom).toBeLessThanOrEqual(viewMenu1024.vh);
      expect(viewMenu1024.overflowY).toBe("auto");
      await page.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 120));

      const compact1024 = await page.evaluate(() => {
        const modelBtn = document.querySelector<HTMLElement>('[data-model-picker-trigger="true"]');
        const skillsBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => (b.textContent ?? "").includes("技能") && b.closest('[data-panel-dock="chat"]'),
        );
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          headerH: document.querySelector("header")?.getBoundingClientRect().height ?? 0,
          row2DeltaY:
            modelBtn && skillsBtn
              ? Math.abs(Math.round(modelBtn.getBoundingClientRect().top) - Math.round(skillsBtn.getBoundingClientRect().top))
              : 99,
        };
      });
      expect(compact1024.overflow).toBe(false);
      expect(compact1024.headerH).toBeLessThanOrEqual(42);
      expect(compact1024.row2DeltaY).toBeLessThanOrEqual(6);
      await maybeScreenshot(page, "r1-07-studio-dark-1024x600.png");

      // 4. Mobile 390x844: left/right docks auto-hide -> full-width Preview, truthful View Menu,
      //    mobile side-dock opens full-width without right clipping + one-tap Back to Preview
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction(
        () => {
          const s = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
          return window.innerWidth === 390 && Boolean(s && s.getBoundingClientRect().width >= 340);
        },
        { timeout: 10_000 },
      );
      await new Promise((r) => setTimeout(r, 200));
      const mobileAudit = await page.evaluate(() => {
        const previewSurface = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
        const pill = document.querySelector<HTMLElement>("[data-pill-density]");
        const header = document.querySelector("header");
        const titleEl = header?.querySelector<HTMLElement>("span.font-semibold, select[aria-label]");
        const pillRect = pill?.getBoundingClientRect();
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          headerH: header ? Math.round(header.getBoundingClientRect().height) : 0,
          previewW: previewSurface ? Math.round(previewSurface.getBoundingClientRect().width) : 0,
          titleW: titleEl ? Math.round(titleEl.getBoundingClientRect().width) : 0,
          pillLeft: pillRect ? Math.round(pillRect.left) : -1,
          pillRight: pillRect ? Math.round(pillRect.right) : 999,
        };
      });
      expect(mobileAudit.overflow).toBe(false);
      expect(mobileAudit.headerH).toBeLessThanOrEqual(42);
      expect(mobileAudit.previewW).toBeGreaterThanOrEqual(340);
      expect(mobileAudit.titleW).toBeGreaterThanOrEqual(44);
      expect(mobileAudit.pillLeft).toBeGreaterThanOrEqual(0);
      expect(mobileAudit.pillRight).toBeLessThanOrEqual(390);

      const scrub390 = await auditPlayerScrubber(page);
      expect(scrub390.overlaps).toEqual([]);
      expect(scrub390.clippedOutsideDeck).toEqual([]);
      await maybeScreenshot(page, "r1-08-studio-dark-390x844.png");

      // 4b. Mobile View menu truthfully shows Studio left/right unchecked, and toggling right dock
      //     opens it full-width inside 390px with one-tap return to Preview!
      await page.click('[data-testid="view-layout-trigger"]');
      await new Promise((r) => setTimeout(r, 150));
      const mobileMenuTruth = await page.evaluate(() => {
        const trigger = document.querySelector<HTMLElement>('[data-testid="view-layout-trigger"]');
        const pop = trigger?.parentElement?.querySelector<HTMLElement>(".cut-popover");
        const btns = Array.from(pop?.querySelectorAll<HTMLButtonElement>("button") ?? []);
        const leftBtn = btns.find((b) => (b.textContent ?? "").includes("Studio 左侧栏"));
        const rightBtn = btns.find((b) => (b.textContent ?? "").includes("Studio 右侧栏"));
        return {
          leftChecked: Boolean(leftBtn?.querySelector("svg")),
          rightChecked: Boolean(rightBtn?.querySelector("svg")),
        };
      });
      expect(mobileMenuTruth.leftChecked).toBe(false);
      expect(mobileMenuTruth.rightChecked).toBe(false);

      // Click Studio 右侧栏 -> should expand to full mobile width (no right-edge clipping)
      await clickButtonByText(page, "Studio 右侧栏");
      await page.keyboard.press("Escape");
      await page.waitForSelector('[data-testid="mobile-back-to-preview"]', { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 150));
      const mobileRightDock = await page.evaluate(() => {
        const backBtn = document.querySelector<HTMLElement>('[data-testid="mobile-back-to-preview"]');
        const rightGroup = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock .dv-groupview")).find((g) => {
          const r = g.getBoundingClientRect();
          return r.width > 50 && (g.textContent ?? "").includes("设计");
        });
        const rr = rightGroup?.getBoundingClientRect();
        return {
          hasBackToPreview: Boolean(backBtn),
          dockWidth: rr ? Math.round(rr.width) : 0,
          dockRight: rr ? Math.round(rr.right) : 999,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(mobileRightDock.hasBackToPreview).toBe(true);
      expect(mobileRightDock.dockWidth).toBeGreaterThanOrEqual(340);
      expect(mobileRightDock.dockRight).toBeLessThanOrEqual(392);
      expect(mobileRightDock.overflow).toBe(false);

      // Tap back to Preview
      await page.click('[data-testid="mobile-back-to-preview"]');
      await page.waitForFunction(
        () => {
          const s = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
          return Boolean(s && s.getBoundingClientRect().width >= 340);
        },
        { timeout: 10_000 },
      );
      const mobileBackPreview = await page.evaluate(() => {
        const previewSurface = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
        return previewSurface ? Math.round(previewSurface.getBoundingClientRect().width) : 0;
      });
      expect(mobileBackPreview).toBeGreaterThanOrEqual(340);

      // 5. Restore Desktop 1440x900 & verify docks restore to healthy desktop proportions (>= 240px!),
      //    English single-row AgentControlsBar, unclipped Full permission, and 260px narrow sidebar safety
      await page.setViewport({ width: 1440, height: 900 });
      await waitForText(page, "合成", 15_000);
      await waitForText(page, "设计", 15_000);
      await page.waitForFunction(
        () => {
          const groups = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock .dv-groupview"));
          const w = (label: string) => {
            const g = groups.find((el) => (el.textContent ?? "").includes(label));
            return g ? g.getBoundingClientRect().width : 0;
          };
          return w("合成") >= 240 && w("设计") >= 260 && w("预览") >= 420;
        },
        { timeout: 10_000 },
      );

      const restoredDocks = await page.evaluate(() => {
        const groups = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock .dv-groupview"));
        const findW = (label: string) => {
          const g = groups.find((el) => (el.textContent ?? "").includes(label));
          return g ? Math.round(g.getBoundingClientRect().width) : 0;
        };
        return {
          leftW: findW("合成"),
          rightW: findW("设计"),
          previewW: findW("预览"),
        };
      });
      expect(restoredDocks.leftW).toBeGreaterThanOrEqual(240);
      expect(restoredDocks.rightW).toBeGreaterThanOrEqual(260);
      expect(restoredDocks.previewW).toBeGreaterThanOrEqual(420);

      // Permission full_access concise label in zh-CN & en
      await page.select('select[aria-label="权限模式"]', "full_access");
      await new Promise((r) => setTimeout(r, 250));
      const permZhText = await page.$eval(
        'select[aria-label="权限模式"]',
        (el) => (el as HTMLSelectElement).selectedOptions[0]?.text ?? "",
      );
      expect(permZhText).toBe("全权");

      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Pending Video Edits");
      await new Promise((r) => setTimeout(r, 250));

      const enRow2Check = await page.evaluate(() => {
        const modelBtn = document.querySelector<HTMLElement>('[data-model-picker-trigger="true"]');
        const permSelect = document.querySelector<HTMLSelectElement>('select[aria-label="Permission mode"]');
        const skillsBtn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => (b.textContent ?? "").includes("Skills") && b.closest('[data-panel-dock="chat"]'),
        );
        const tray = document.querySelector<HTMLElement>('[data-pending-tray="true"]');
        const titleSpan = tray?.querySelector<HTMLElement>("button span.truncate");
        return {
          modelY: modelBtn ? Math.round(modelBtn.getBoundingClientRect().top) : -1,
          permY: permSelect ? Math.round(permSelect.getBoundingClientRect().top) : -1,
          permText: permSelect?.selectedOptions[0]?.text ?? "",
          skillsY: skillsBtn ? Math.round(skillsBtn.getBoundingClientRect().top) : -1,
          enTrayTruncated: titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : true,
        };
      });
      expect(enRow2Check.permText).toBe("Full");
      expect(Math.abs(enRow2Check.modelY - enRow2Check.permY)).toBeLessThanOrEqual(6);
      expect(Math.abs(enRow2Check.modelY - enRow2Check.skillsY)).toBeLessThanOrEqual(6);
      expect(enRow2Check.enTrayTruncated).toBe(false);
      await maybeScreenshot(page, "r1-09-studio-en-1440.png");

      // 6. Drag left Agent sidebar down to minimum 260px width: Session stays readable & Delay popover stays on-screen
      const splitter = await page.evaluate(() => {
        const s = document.querySelector<HTMLElement>('[data-testid="splitter-left-chat"]');
        if (!s) return null;
        const r = s.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      expect(splitter).not.toBeNull();
      await page.mouse.move(splitter!.x, splitter!.y);
      await page.mouse.down();
      await page.mouse.move(splitter!.x - 140, splitter!.y, { steps: 10 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 250));

      await page.click('[data-rehearsal-delay-trigger="true"]');
      await new Promise((r) => setTimeout(r, 150));
      const narrowChat = await page.evaluate(() => {
        const sessionSel = document.querySelector<HTMLElement>('select[aria-label="Chat session"]');
        const delayPop = document.querySelector<HTMLElement>('[data-rehearsal-delay-popover="true"]');
        return {
          sessionW: sessionSel ? Math.round(sessionSel.getBoundingClientRect().width) : 0,
          delayPopLeft: delayPop ? Math.round(delayPop.getBoundingClientRect().left) : -999,
        };
      });
      expect(narrowChat.sessionW).toBeGreaterThanOrEqual(90);
      expect(narrowChat.delayPopLeft).toBeGreaterThanOrEqual(0);
      await page.keyboard.press("Escape");
      await maybeScreenshot(page, "r1-10-sidebar-260px.png");

      await page.close();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
    },
    90_000,
  );
});
