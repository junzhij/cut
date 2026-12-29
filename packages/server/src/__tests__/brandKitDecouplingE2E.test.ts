import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";
const SCREENSHOT_DIR = process.env.CUT_BRAND_E2E_SCREENSHOTS || "";
const REAL_WOFF2_FONT_SOURCE =
  "/mnt/data/home/junzhi/cut/packages/producer/tests/heygen-promo-preview-assets/src/ABCSolarDisplay-Bold.woff2";

const SAMPLE_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" rx="14" fill="#3b82f6"/>
  <path d="M18 44L32 16L46 44H37.5L32 32.5L26.5 44H18Z" fill="#ffffff"/>
</svg>`;

async function waitForText(page: Page, text: string, timeout = 15_000): Promise<void> {
  await page.waitForFunction(
    (needle: string) =>
      (document.body.innerText ?? "").toLowerCase().includes(needle.toLowerCase()),
    { timeout },
    text,
  );
}

async function clickButtonByText(page: Page, text: string, exact = false): Promise<void> {
  await page.waitForFunction(
    (needle: string, isExact: boolean) => {
      const btns = Array.from(document.querySelectorAll<HTMLElement>("button"));
      return btns.some((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const rect = b.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        const t = (b.innerText ?? "").trim();
        return isExact ? t === needle : t.includes(needle);
      });
    },
    { timeout: 15_000 },
    text,
    exact,
  );
  await page.evaluate(
    (needle: string, isExact: boolean) => {
      const btns = Array.from(document.querySelectorAll<HTMLElement>("button"));
      const target = btns.find((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const rect = b.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        const t = (b.innerText ?? "").trim();
        return isExact ? t === needle : t.includes(needle);
      });
      if (!target) throw new Error(`Button not found: ${needle}`);
      target.click();
    },
    text,
    exact,
  );
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
}

describe("Decoupled Brand Kit Studio & Lifecycle E2E (Real Chromium)", () => {
  let rootDir = "";
  let brandKitsDir = "";
  let sampleLogoPath = "";
  let sampleFontPath = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  const token = "brand-e2e-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-brand-e2e-"));
    brandKitsDir = join(rootDir, "brand-kits");
    sampleLogoPath = join(rootDir, "acme-logo.svg");
    sampleFontPath = join(rootDir, "AcmeDisplay-Bold.woff2");
    writeFileSync(sampleLogoPath, SAMPLE_LOGO_SVG, "utf8");
    copyFileSync(REAL_WOFF2_FONT_SOURCE, sampleFontPath);

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath: join(rootDir, "auth.token"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      brandKitsDir,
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
    if (rootDir && existsSync(rootDir)) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it(
    "verifies all 6 Brand Kit decoupling decisions end-to-end across Dark/Paper, zh-CN/en & Desktop/Mobile",
    async () => {
      const page = await context!.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const txt = msg.text();
          // Real binary WOFF2 font is uploaded — NO font decode / OTS errors are allowed!
          if (!txt.includes("401 (Unauthorized)")) {
            consoleErrors.push(txt);
          }
        }
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));
      page.on("response", (res) => {
        if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
      });

      // 1. Login -> Home
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "开始新的视频工程");

      // Decision 3: Default is "不绑定品牌（自由创作）" and NO 4 forced preset pills exist on Home
      const homeInitialAudit = await page.evaluate(() => ({
        triggerText: document.querySelector('[data-testid="home-brand-dropdown-trigger"]')?.textContent ?? "",
        oldPresetPills: document.querySelectorAll("[data-brand-preset]").length,
        hasTopBarBrandBtn: Boolean(document.querySelector('[data-testid="home-brand-library-btn"]')),
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }));
      expect(homeInitialAudit.triggerText).toContain("不绑定品牌");
      expect(homeInitialAudit.oldPresetPills).toBe(0);
      expect(homeInitialAudit.hasTopBarBrandBtn).toBe(true);
      expect(homeInitialAudit.overflow).toBe(false);

      // Click official Starter template -> MUST preserve Unbound brand choice (never secretly inject a preset!)
      await clickButtonByText(page, "产品发布片");
      const brandAfterStarter = await page.$eval(
        '[data-testid="home-brand-dropdown-trigger"]',
        (el) => el.textContent ?? "",
      );
      expect(brandAfterStarter).toContain("不绑定品牌");
      await maybeScreenshot(page, "bk-01-home-unbound-dark-1440.png");

      // Open compact dropdown & verify Unbound + 4 Official Templates + "管理品牌库…" footer
      await page.click('[data-testid="home-brand-dropdown-trigger"]');
      await page.waitForSelector('[data-testid="home-brand-dropdown-menu"]');
      await waitForText(page, "管理品牌库…");
      await maybeScreenshot(page, "bk-02-home-brand-dropdown-dark-1440.png");

      // Close via clicking outside, then open Global Brand Kit Studio from Home Top Bar (Decision 2)
      await page.click('[data-testid="home-brand-dropdown-manage"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      await waitForText(page, "全局品牌库工作坊");

      // Decision 5: Starting point #1 — Create from Blank Neutral Skeleton
      await page.click('[data-testid="brand-studio-new-blank"]');
      await page.waitForSelector('[data-testid="brand-studio-name-input"]', { timeout: 10_000 });
      await page.click('[data-testid="brand-studio-name-input"]', { count: 3 });
      await page.keyboard.type("极光视觉品牌");

      // Upload Logo + Custom Font (.woff2) inside Global Brand Kit Studio
      const studioLogoInput = await page.$('input[data-testid="brand-studio-logo-input"]');
      expect(studioLogoInput).not.toBeNull();
      await studioLogoInput!.uploadFile(sampleLogoPath);
      await waitForText(page, "Logo 已上传");

      const studioFontInput = await page.$('input[data-testid="brand-studio-font-input"]');
      expect(studioFontInput).not.toBeNull();
      await studioFontInput!.uploadFile(sampleFontPath);
      await page.waitForSelector('[data-testid="brand-studio-font-card"]', { timeout: 10_000 });

      // Verify dynamic @font-face style tag injected AND real binary WOFF2 actually decoded by Chromium!
      const fontAudit = await page.evaluate(async () => {
        const s = document.head.querySelector('style[data-cut-brand-fonts^="brand-studio-"]');
        const css = s?.textContent ?? "";
        const loadedFaces = await document.fonts.load('16px "AcmeDisplay Bold"');
        const logoImg = document.querySelector<HTMLImageElement>(
          '[data-testid="brand-studio-specimen"] img',
        );
        return {
          css,
          loadedStatuses: loadedFaces.map((f) => f.status),
          checked: document.fonts.check('16px "AcmeDisplay Bold"'),
          logoLoaded: Boolean(logoImg && logoImg.complete && logoImg.naturalWidth > 0),
        };
      });
      expect(fontAudit.css).toContain("@font-face");
      expect(fontAudit.css).toContain("AcmeDisplay Bold");
      expect(fontAudit.loadedStatuses).toContain("loaded");
      expect(fontAudit.checked).toBe(true);
      expect(fontAudit.logoLoaded).toBe(true);

      // Save edits to global library
      await page.click('[data-testid="brand-studio-save-btn"]');
      await waitForText(page, "已保存至全局品牌库");
      await maybeScreenshot(page, "bk-03-global-studio-editor-dark-1440.png");

      // Decision 5: Starting point #2 — Fork from Official Template
      await page.click('[data-official-preset-item="biennale-yellow"]');
      await page.waitForSelector('[data-testid="brand-studio-fork-preset"]', { timeout: 10_000 });
      await page.click('[data-testid="brand-studio-fork-preset"]');
      await waitForText(page, "已从官方模板派生");

      // Close modal via Escape
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brand-kit-studio-modal"]'),
        { timeout: 8_000 },
      );

      // Verify custom brand appears in Home dropdown & selecting another Starter preserves it!
      await page.click('[data-testid="home-brand-dropdown-trigger"]');
      await waitForText(page, "极光视觉品牌");
      await clickButtonByText(page, "极光视觉品牌");
      await clickButtonByText(page, "竖屏口播爆款");
      const preservedBrandText = await page.$eval(
        '[data-testid="home-brand-dropdown-trigger"]',
        (el) => el.textContent ?? "",
      );
      expect(preservedBrandText).toContain("极光视觉品牌");

      // Reset to Unbound and create a Blank Project -> verify project starts UNBOUND!
      await page.click('[data-testid="home-brand-dropdown-trigger"]');
      await page.click('[data-brand-option="none"]');
      await page.click('[data-testid="home-blank-project"]');
      await waitForText(page, "MCP：实时画布", 30_000);
      await new Promise((r) => setTimeout(r, 350));

      // Decision 4: Open in-project BrandKitPanel -> verify crisp Unbound Empty State
      await page.click('button[data-creative-tab="brand_kit"]');
      await page.waitForSelector('[data-testid="brandkit-unbound-state"]', { timeout: 10_000 });
      await waitForText(page, "当前项目未绑定品牌");
      await waitForText(page, "极光视觉品牌");
      await maybeScreenshot(page, "bk-04-panel-unbound-dark-1440.png");

      // Mount our global custom brand ("极光视觉品牌") directly from Unbound Empty State!
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll<HTMLElement>("[data-mount-global-kit]")).find(
          (el) => (el.textContent ?? "").includes("极光视觉品牌"),
        );
        if (!btn) throw new Error("Global brand button not found in mount picker");
        btn.click();
      });
      await page.waitForSelector('[data-testid="brandkit-name-input"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="brandkit-font-item"]', { timeout: 10_000 });

      // Toggle MD preview and verify @font-face & Logo were materialized into frame.md!
      await page.click('[data-testid="brandkit-md-toggle"]');
      await page.waitForSelector('[data-testid="brandkit-md-preview"]', { timeout: 10_000 });
      const projectMd = await page.$eval(
        '[data-testid="brandkit-md-preview"]',
        (el) => el.textContent ?? "",
      );
      expect(projectMd).toContain("@font-face {");
      expect(projectMd).toContain("assets/brand-kit/AcmeDisplay-Bold.woff2");
      expect(projectMd).toContain("assets/brand-kit/acme-logo.svg");
      await page.click('[data-testid="brandkit-md-toggle"]');

      // Verify project-level real binary WOFF2 font also decodes cleanly in BrandKitPanel!
      const panelFontLoaded = await page.evaluate(async () => {
        const faces = await document.fonts.load('14px "AcmeDisplay Bold"');
        return faces.some((f) => f.status === "loaded");
      });
      expect(panelFontLoaded).toBe(true);

      // Edit project locally first to test TRUE DIVERGENCE (local modified + global updated)!
      await page.click('[data-testid="brandkit-tagline-input"]', { count: 3 });
      await page.keyboard.type("项目本地先行修改");
      await page.click('[data-testid="brandkit-save-local"]');
      await waitForText(page, "已保存至本项目");

      // Open a REAL popped-out ?standalone=brand_kit window to verify cross-tab live drift sync!
      const projectIdFromHash = await page.evaluate(() =>
        window.location.hash.slice("#project/".length).split("?")[0],
      );
      const standalonePage = await context!.newPage();
      await standalonePage.setViewport({ width: 440, height: 760 });
      await standalonePage.goto(
        `${baseUrl}/#project/${projectIdFromHash}?standalone=brand_kit`,
        { waitUntil: "domcontentloaded" },
      );
      await standalonePage.waitForSelector('[data-testid="brandkit-name-input"]', { timeout: 15_000 });
      await page.bringToFront();

      // Decision 2 & 4: Open Global Brand Kit Studio from WORKSPACE TOP BAR, bump version -> verify drift banner appears in BOTH windows!
      await page.click('[data-testid="workspace-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      // Select "极光视觉品牌" and update tagline
      await page.evaluate(() => {
        const item = Array.from(document.querySelectorAll<HTMLElement>("[data-brand-kit-item]")).find(
          (el) => (el.textContent ?? "").includes("极光视觉品牌"),
        );
        item?.click();
      });
      await page.waitForSelector('[data-testid="brand-studio-tagline-input"]', { timeout: 10_000 });
      await page.click('[data-testid="brand-studio-tagline-input"]', { count: 3 });
      await page.keyboard.type("全新升级版视觉体系 vNext");
      await page.click('[data-testid="brand-studio-save-btn"]');
      await waitForText(page, "已保存至全局品牌库");
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brand-kit-studio-modal"]'),
        { timeout: 8_000 },
      );

      // Drift banner MUST appear immediately in BOTH main tab (with local-edit conflict warning) AND popped-out ?standalone=brand_kit window!
      await page.waitForSelector('[data-testid="brandkit-update-banner"]', { timeout: 10_000 });
      await waitForText(page, "全局品牌库已更新 · 本地亦有修改");
      await waitForText(page, "一键拉取同步");
      await standalonePage.bringToFront();
      await standalonePage.waitForSelector('[data-testid="brandkit-update-banner"]', { timeout: 10_000 });
      await standalonePage.close();
      await page.bringToFront();

      // Verify push-overwrite conflict confirmation triggers when global library is ahead
      await page.click('[data-testid="brandkit-push-update"]');
      await page.waitForSelector('[data-testid="brandkit-push-conflict-confirm"]', { timeout: 8_000 });
      await clickButtonByText(page, "取消", true);
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brandkit-push-conflict-confirm"]'),
        { timeout: 8_000 },
      );

      // Verify BrandKitPanel header title "品牌规范" is NOT truncated
      const panelTitleTruncated = await page.evaluate(() => {
        const header = document.querySelector<HTMLElement>('[data-panel-dock="creative"] .h-10');
        const titleSpan = header?.querySelector<HTMLElement>("span.font-semibold");
        return titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : true;
      });
      expect(panelTitleTruncated).toBe(false);
      await maybeScreenshot(page, "bk-05-panel-drift-banner-dark-1440.png");

      // Click "一键拉取同步" -> banner clears, updated tagline loads, AND "撤销拉取" (Undo Pull) banner appears!
      await page.click('[data-testid="brandkit-pull-update"]');
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brandkit-update-banner"]'),
        { timeout: 10_000 },
      );
      const syncedTagline = await page.$eval(
        '[data-testid="brandkit-tagline-input"]',
        (el) => (el as HTMLInputElement).value,
      );
      expect(syncedTagline).toBe("全新升级版视觉体系 vNext");
      await page.waitForSelector('[data-testid="brandkit-undo-pull"]', { timeout: 8_000 });

      // Test ShadowGit Undo Pull -> restores "项目本地先行修改", then Pull again cleanly!
      await page.click('[data-testid="brandkit-undo-pull"]');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLInputElement>('[data-testid="brandkit-tagline-input"]')?.value ?? "") ===
          "项目本地先行修改",
        { timeout: 10_000 },
      );
      await page.click('[data-testid="brandkit-pull-update"]');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLInputElement>('[data-testid="brandkit-tagline-input"]')?.value ?? "") ===
          "全新升级版视觉体系 vNext",
        { timeout: 10_000 },
      );

      // Test in-project edit -> "仅保存本项目", "同步更新回全局库", "另存为新品牌"
      await page.click('[data-testid="brandkit-tagline-input"]', { count: 3 });
      await page.keyboard.type("项目内微调口号");
      await page.click('[data-testid="brandkit-save-local"]');
      await waitForText(page, "已保存至本项目");

      await page.click('[data-testid="brandkit-push-update"]');
      await waitForText(page, "已同步回全局库");

      await page.click('[data-testid="brandkit-save-as-new"]');
      await page.waitForSelector('[data-testid="brandkit-save-as-new-input"]', { timeout: 8_000 });
      await page.click('[data-testid="brandkit-save-as-new-input"]', { count: 3 });
      await page.keyboard.type("极光衍生子品牌");
      await page.click('[data-testid="brandkit-save-as-new-confirm"]');
      await waitForText(page, "已另存为新品牌");

      // Regression check: mounting a different brand from BrandKitStudioModal while BrandKitPanel is DIRTY must replace panel draft cleanly!
      await page.click('[data-testid="brandkit-name-input"]', { count: 3 });
      await page.keyboard.type("未保存的脏草稿");
      await page.waitForSelector('[data-testid="brandkit-unsaved-badge"]', { timeout: 8_000 });
      await page.click('[data-testid="workspace-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      await page.evaluate(() => {
        const item = Array.from(document.querySelectorAll<HTMLElement>("[data-brand-kit-item]")).find(
          (el) => (el.textContent ?? "").includes("双年展明黄"),
        );
        item?.click();
      });
      await page.click('[data-testid="brand-studio-mount-project-btn"]');
      await waitForText(page, "挂载到当前项目");
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brand-kit-studio-modal"]'),
        { timeout: 8_000 },
      );
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLInputElement>('[data-testid="brandkit-name-input"]')?.value ?? "").includes(
            "双年展明黄",
          ),
        { timeout: 10_000 },
      );

      // Switch back to 极光衍生子品牌 before testing Detach + panel close/reopen persistence of Undo Detach
      await page.click('[data-testid="brandkit-switch-btn"]');
      await page.waitForSelector('[data-testid="brandkit-switch-picker"]', { timeout: 8_000 });
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll<HTMLElement>("[data-mount-global-kit]")).find(
          (el) => (el.textContent ?? "").includes("极光衍生子品牌"),
        );
        btn?.click();
      });
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLInputElement>('[data-testid="brandkit-name-input"]')?.value ?? "") ===
          "极光衍生子品牌",
        { timeout: 10_000 },
      );

      // Decision 4: Detach -> close & reopen BrandKitPanel -> Undo Detach banner STILL persists!
      await page.click('[data-testid="brandkit-detach-btn"]');
      await page.waitForSelector('[data-testid="brandkit-confirm-detach"]', { timeout: 8_000 });
      await page.click('[data-testid="brandkit-confirm-detach"]');
      await page.waitForSelector('[data-testid="brandkit-unbound-state"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="brandkit-undo-detach"]', { timeout: 10_000 });

      // Close and reopen BrandKitPanel — Undo Detach must survive!
      await page.click('button[data-creative-tab="brand_kit"]');
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brandkit-unbound-state"]'),
        { timeout: 8_000 },
      );
      await page.click('button[data-creative-tab="brand_kit"]');
      await page.waitForSelector('[data-testid="brandkit-undo-detach"]', { timeout: 10_000 });

      await page.click('[data-testid="brandkit-undo-detach"]');
      await page.waitForSelector('[data-testid="brandkit-name-input"]', { timeout: 10_000 });
      const restoredName = await page.$eval(
        '[data-testid="brandkit-name-input"]',
        (el) => (el as HTMLInputElement).value,
      );
      expect(restoredName).toBe("极光衍生子品牌");

      // Decision 2 & 5: Open Global Brand Kit Studio via Ctrl+K ("pinpaiku") + test Import from Project (#3)
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]', { timeout: 8_000 });
      await page.type('[data-testid="command-palette-input"]', "pinpaiku");
      await waitForText(page, "打开全局品牌库工作坊");
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });

      // Import from existing bound project
      await page.click('[data-testid="brand-studio-import-project-btn"]');
      await page.waitForSelector('[data-testid="brand-studio-import-picker"]', { timeout: 8_000 });
      await page.waitForFunction(
        () => {
          const btns = Array.from(
            document.querySelectorAll<HTMLButtonElement>("[data-import-project-id]"),
          );
          return btns.some((b) => !b.disabled);
        },
        { timeout: 10_000 },
      );
      await page.evaluate(() => {
        const btn = Array.from(
          document.querySelectorAll<HTMLButtonElement>("[data-import-project-id]"),
        ).find((b) => !b.disabled);
        btn?.click();
      });
      await waitForText(page, "已从项目导入");

      // Switch to Warm Paper theme + capture Brand Kit Studio modal screenshot
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brand-kit-studio-modal"]'),
        { timeout: 8_000 },
      );
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 250));
      await maybeScreenshot(page, "bk-06-panel-bound-paper-1440.png");

      await page.click('[data-testid="workspace-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 220));
      await maybeScreenshot(page, "bk-07-global-studio-paper-1440.png");

      // Test English locale inside Global Brand Kit Studio + Mobile 390x844 responsive pane switcher
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="brand-kit-studio-modal"]'),
        { timeout: 8_000 },
      );
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Brand Kit");
      await page.click('[data-testid="workspace-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      await waitForText(page, "My Brand Library");
      await waitForText(page, "Official Templates");

      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 250));
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(mobileOverflow).toBe(false);
      await maybeScreenshot(page, "bk-08-global-studio-mobile-390-en.png");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);

      await page.close();
    },
    90_000,
  );
});
