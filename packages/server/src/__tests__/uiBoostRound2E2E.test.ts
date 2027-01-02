import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const WORKSPACE_SKILLS_DIR = "/mnt/data/home/junzhi/cut/.agents/skills";
const CHROMIUM_PATH = "/usr/bin/chromium";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const SCREENSHOT_DIR = process.env.CUT_BOOST_R2_SCREENSHOT_DIR || null;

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

async function clickButtonByText(
  page: Page,
  needle: string,
  options?: { exact?: boolean; rootSelector?: string },
): Promise<void> {
  const exact = options?.exact ?? false;
  const rootSelector = options?.rootSelector ?? null;
  await page.waitForFunction(
    (txt: string, isExact: boolean, rootSel: string | null) => {
      const root = rootSel ? document.querySelector(rootSel) : document;
      if (!root) return false;
      return Array.from(root.querySelectorAll("button")).some((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const c = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? c === txt : c.includes(txt);
      });
    },
    { timeout: 15_000 },
    needle,
    exact,
    rootSelector,
  );
  await page.evaluate(
    (txt: string, isExact: boolean, rootSel: string | null) => {
      const root = rootSel ? document.querySelector(rootSel) : document;
      if (!root) throw new Error(`Missing root selector: ${rootSel}`);
      const target = Array.from(root.querySelectorAll("button")).find((b) => {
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
    rootSelector,
  );
}

describe("Boost Round 2: LoginScreen, HomeWorkspace & ImportDirectoryModal Aesthetics + Logic", () => {
  let rootDir = "";
  let hostRoot = "";
  let sampleReadyDir = "";
  let prevFsRoots: string | undefined;
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let browserExternal = false;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  const token = "boost-r2-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    process.env.PATH = `/mnt/data/home/junzhi/.local/bin:${process.env.PATH ?? ""}`;
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-boost-r2-"));
    hostRoot = join(rootDir, "host-workspace");
    sampleReadyDir = join(hostRoot, "hyper-reel-demo");
    const hfOnlyDir = join(hostRoot, "hf-config-only");
    const emptyFolder = join(hostRoot, "plain-notes");
    const nestedFolder = join(hostRoot, "client-work", "launch-2026");

    mkdirSync(sampleReadyDir, { recursive: true });
    mkdirSync(hfOnlyDir, { recursive: true });
    mkdirSync(emptyFolder, { recursive: true });
    mkdirSync(nestedFolder, { recursive: true });

    writeFileSync(
      join(sampleReadyDir, "index.html"),
      '<!doctype html><html><body><div id="root" data-composition-id="main" data-width="1920" data-height="1080" data-fps="30" data-duration="8"></div></body></html>',
    );
    writeFileSync(
      join(sampleReadyDir, "hyperframes.json"),
      JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 8 }),
    );
    writeFileSync(
      join(hfOnlyDir, "hyperframes.json"),
      JSON.stringify({ width: 1920, height: 1080, fps: 30, duration: 10 }),
    );
    writeFileSync(join(nestedFolder, "index.html"), "<!doctype html><html><body>Nested</body></html>");

    const projectsDir = join(rootDir, "projects");
    mkdirSync(projectsDir, { recursive: true });

    prevFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = `${hostRoot}:${projectsDir}`;

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath: join(rootDir, "auth.token"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir,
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
    if (prevFsRoots === undefined) delete process.env.CUT_FS_ROOTS;
    else process.env.CUT_FS_ROOTS = prevFsRoots;

    await context?.close().catch(() => {});
    if (browser) {
      if (browserExternal) browser.disconnect();
      else await browser.close();
    }
    if (server) await server.stop();
    if (rootDir && existsSync(rootDir)) rmSync(rootDir, { recursive: true, force: true });
  });

  it(
    "verifies LoginScreen (themes, clear-token, env readiness), HomeWorkspace (templates, script meter, search/filter/sort, rename, grid/list, mobile layout), and ImportDirectoryModal (breadcrumbs, filter, ready-only) across Dark/Paper & zh-CN/en",
    async () => {
      const page = await context!.newPage();
      await page.setViewport({ width: 1440, height: 900 });

      let expectingIntentional404 = false;
      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          if (text.includes("401 (Unauthorized)")) return;
          if (expectingIntentional404 && text.includes("404 (Not Found)")) return;
          consoleErrors.push(text);
        }
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));
      page.on("response", (res) => {
        if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
      });

      // 1. LoginScreen: Dark Studio 1440, Warm Paper 1440, Mobile 390, clear button, wrong token -> valid login
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await waitForText(page, "解锁工作台");
      await waitForText(page, "FFprobe");
      await waitForText(page, "4/4 就绪");
      await maybeScreenshot(page, "r2-01-login-dark-1440.png");

      // Toggle Warm Paper directly on LoginScreen
      await page.click('[data-testid="login-theme-toggle"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
        { timeout: 8_000 },
      );
      const paperAttr = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
      expect(paperAttr).toBe("paper");
      await maybeScreenshot(page, "r2-02-login-paper-1440.png");

      // Mobile Login check (Paper -> Dark)
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 150));
      const loginMobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(loginMobileOverflow).toBe(false);
      await page.click('[data-testid="login-theme-toggle"]');
      await new Promise((r) => setTimeout(r, 150));
      await maybeScreenshot(page, "r2-03-login-dark-390.png");

      // Return to Desktop 1440, test wrong token + one-click clear button + valid token
      await page.setViewport({ width: 1440, height: 900 });
      await page.type("#cut-auth-token", "wrong-token");
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "访问令牌无效");

      // Clear button clears input and error
      await page.click('button[aria-label="清空令牌"]');
      const afterClear = await page.evaluate(() => ({
        val: (document.querySelector<HTMLInputElement>("#cut-auth-token")?.value ?? ""),
        hasAlert: Boolean(document.querySelector('[role="alert"]')),
      }));
      expect(afterClear.val).toBe("");
      expect(afterClear.hasAlert).toBe(false);

      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "开始新的视频工程");
      await maybeScreenshot(page, "r2-04-home-empty-dark-1440.png");

      // 2. Test Starter Templates auto-title switching & custom-title preservation
      await clickButtonByText(page, "产品发布片");
      let titleVal = await page.$eval('input[placeholder*="项目标题"]', (el) => (el as HTMLInputElement).value);
      expect(titleVal).toBe("产品发布片");

      // Switching to second starter updates auto-named title (previously broken!)
      await clickButtonByText(page, "竖屏口播爆款");
      titleVal = await page.$eval('input[placeholder*="项目标题"]', (el) => (el as HTMLInputElement).value);
      expect(titleVal).toBe("竖屏口播爆款");

      // Custom manual title is preserved when picking another starter
      await page.click('input[placeholder*="项目标题"]', { count: 3 });
      await page.keyboard.type("我的自定义片名");
      await clickButtonByText(page, "品牌片头 Logo");
      titleVal = await page.$eval('input[placeholder*="项目标题"]', (el) => (el as HTMLInputElement).value);
      expect(titleVal).toBe("我的自定义片名");

      // Test Script mode live duration meter (~15s matching beats) & sample script button
      await page.click('button[data-home-mode="script"]');
      await clickButtonByText(page, "填入示例脚本");
      await waitForText(page, "预计口播约");
      const sampleScriptSeconds = await page.evaluate(() => {
        const text = document.body.innerText ?? "";
        const m = /预计口播约\s*(\d+)s/.exec(text);
        return m ? Number(m[1]) : 0;
      });
      expect(sampleScriptSeconds).toBeGreaterThanOrEqual(13);
      expect(sampleScriptSeconds).toBeLessThanOrEqual(16);

      // Test Reference mode client-side non-video & >512MB validation + live bilingual error switch
      await page.click('button[data-home-mode="reference"]');
      await page.evaluate(() => {
        const dz = document.querySelector(".cut-dropzone");
        if (!dz) throw new Error("Missing reference dropzone");
        const badFile = new File(["hello"], "notes.txt", { type: "text/plain" });
        const dt = new DataTransfer();
        dt.items.add(badFile);
        dz.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      await waitForText(page, "不支持的参考文件格式");

      // Simulate >512MB video file drop (using custom size property)
      await page.evaluate(() => {
        const dz = document.querySelector(".cut-dropzone");
        if (!dz) throw new Error("Missing reference dropzone");
        const fakeLarge = new File(["x"], "huge-clip.mp4", { type: "video/mp4" });
        Object.defineProperty(fakeLarge, "size", { value: 600 * 1024 * 1024 });
        const ev = new Event("drop", { bubbles: true, cancelable: true }) as Event & {
          dataTransfer?: { files: File[] };
        };
        Object.defineProperty(ev, "dataTransfer", { value: { files: [fakeLarge] } });
        dz.dispatchEvent(ev);
      });
      await waitForText(page, "参考视频超出 512 MB");
      // Live locale toggle translates client-side error into English!
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Reference video exceeds the 512 MB limit");
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "参考视频超出 512 MB");

      await page.click('button[data-home-mode="make"]');

      // 3. Seed 3 managed projects via API + test ImportDirectoryModal (breadcrumbs, filter, ready-only, import!)
      const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
      await fetch(`${baseUrl}/api/cut/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Q4 产品发布片",
          mode: "make",
          prompt: "科技产品发布",
          aspectRatio: "16:9",
          duration: 10,
          brandPresetId: "obsidian-studio",
        }),
      });
      await fetch(`${baseUrl}/api/cut/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "抖音竖屏爆款口播",
          mode: "script",
          script: "三秒抓住观众注意力",
          aspectRatio: "9:16",
          duration: 30,
          brandPresetId: "biennale-yellow",
        }),
      });
      await fetch(`${baseUrl}/api/cut/projects`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "品牌方形片头 Logo",
          mode: "blank",
          aspectRatio: "1:1",
          duration: 5,
          brandPresetId: "warm-paper",
        }),
      });

      // Open ImportDirectoryModal and verify filter + ready-only + bad-path recovery + in-folder readiness + breadcrumb + import
      await page.click('[data-testid="home-import-dir"]');
      await waitForText(page, "导入本地项目目录");
      await waitForText(page, "hyper-reel-demo");
      await waitForText(page, "plain-notes");
      await new Promise((r) => setTimeout(r, 220));
      await maybeScreenshot(page, "r2-05-import-dark-1440.png");

      // Typing a bad path + Enter shows error; clicking a valid row clears stale error alert!
      expectingIntentional404 = true;
      await page.click("#cut-import-selected-dir", { count: 3 });
      await page.keyboard.type("/nonexistent/cut-probe-path");
      await page.keyboard.press("Enter");
      await page.waitForSelector('[role="dialog"] [role="alert"]', { timeout: 10_000 });
      expectingIntentional404 = false;
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('[role="dialog"] .cut-dir-row')).find((el) =>
          (el.textContent ?? "").includes("hyper-reel-demo"),
        ) as HTMLElement | undefined;
        row?.click();
      });
      await page.waitForFunction(
        () => !document.querySelector('[role="dialog"] [role="alert"]'),
        { timeout: 8_000 },
      );
      const staleAlertAfterClick = await page.$('[role="dialog"] [role="alert"]');
      expect(staleAlertAfterClick).toBeNull();

      // Navigating INTO hyper-reel-demo preserves the project readiness indicator in footer
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('[role="dialog"] .cut-dir-row')).find((el) =>
          (el.textContent ?? "").includes("hyper-reel-demo"),
        );
        row?.querySelector("button")?.click();
      });
      await page.waitForSelector('[data-testid="import-selected-readiness"]', { timeout: 10_000 });
      const insideBadge = await page.$eval(
        '[data-testid="import-selected-readiness"]',
        (el) => el.textContent?.trim(),
      );
      expect(insideBadge).toBe("视频工程");
      await clickButtonByText(page, "上级", { rootSelector: '[role="dialog"]' });
      await waitForText(page, "plain-notes");

      // Ready-only toggle hides plain-notes and keeps hyper-reel-demo & hf-config-only
      await page.click('[data-testid="import-ready-only"]');
      await new Promise((r) => setTimeout(r, 120));
      const readyOnlyCheck = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const text = dialog?.textContent ?? "";
        return {
          hasReady: text.includes("hyper-reel-demo") && text.includes("hf-config-only"),
          hasPlain: text.includes("plain-notes"),
        };
      });
      expect(readyOnlyCheck.hasReady).toBe(true);
      expect(readyOnlyCheck.hasPlain).toBe(false);

      // Turn off ready-only, filter by "client", open nested folder, then click root breadcrumb back
      await page.click('[data-testid="import-ready-only"]');
      await page.type('[data-testid="import-dir-filter"]', "client");
      await new Promise((r) => setTimeout(r, 120));
      await waitForText(page, "client-work");
      await clickButtonByText(page, "进入", { rootSelector: '[role="dialog"]' });
      await waitForText(page, "launch-2026");

      // Click breadcrumb root to navigate back up
      await clickButtonByText(page, "host-workspace", {
        exact: true,
        rootSelector: '[role="dialog"] nav',
      });
      await waitForText(page, "hyper-reel-demo");

      // Select hyper-reel-demo and import via API so we stay on Home (or import and click Back to Home!)
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('[role="dialog"] .cut-dir-row')).find((el) =>
          (el.textContent ?? "").includes("hyper-reel-demo"),
        ) as HTMLElement | undefined;
        row?.click();
      });
      await page.type("#cut-import-project-name", "外部挂载 Hyper 样片");
      await clickButtonByText(page, "导入目录", { rootSelector: '[role="dialog"]' });
      await page.waitForFunction(() => window.location.hash.startsWith("#project/"), { timeout: 15_000 });

      // Return to Home workspace — now all 4 diverse projects exist!
      await page.evaluate(() => {
        window.location.hash = "#/";
      });
      await page.waitForSelector('[data-testid="home-project-search"]', { timeout: 15_000 });
      await waitForText(page, "外部挂载 Hyper 样片");
      await waitForText(page, "Q4 产品发布片");
      await waitForText(page, "抖音竖屏爆款口播");
      await waitForText(page, "品牌方形片头 Logo");
      await new Promise((r) => setTimeout(r, 250));
      await maybeScreenshot(page, "r2-06-home-populated-dark-1440.png");

      // 4. Test Search (including localized Chinese badge "本地挂载"), Source filter, Aspect filter, Sort, and Empty-filter Reset
      await page.type('[data-testid="home-project-search"]', "本地挂载");
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 1,
        { timeout: 8_000 },
      );
      let visibleCards = await page.$$eval('[data-project-card]', (els) => els.length);
      expect(visibleCards).toBe(1);
      await page.click('[data-testid="home-project-search-clear"]');

      // Search by Chinese title
      await page.type('[data-testid="home-project-search"]', "竖屏");
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 1,
        { timeout: 8_000 },
      );
      visibleCards = await page.$$eval('[data-project-card]', (els) => els.length);
      expect(visibleCards).toBe(1);
      const countBadge = await page.$eval('[data-testid="home-projects-count"]', (el) => el.textContent?.trim());
      expect(countBadge).toBe("1 / 4");

      // Empty filter state + Reset button
      await page.type('[data-testid="home-project-search"]', "不存在的关键词");
      await waitForText(page, "没有符合筛选条件的项目");
      await page.click('[data-testid="home-reset-filters"]');
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 4,
        { timeout: 8_000 },
      );
      visibleCards = await page.$$eval('[data-project-card]', (els) => els.length);
      expect(visibleCards).toBe(4);

      // Source filter: imported only -> 1 project
      await page.click('[data-testid="home-filter-source"] button[data-filter-value="imported"]');
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 1,
        { timeout: 8_000 },
      );
      visibleCards = await page.$$eval('[data-project-card]', (els) => els.length);
      expect(visibleCards).toBe(1);
      await page.click('[data-testid="home-filter-source"] button[data-filter-value="all"]');

      // Aspect filter: 1:1 -> 1 project
      await page.click('[data-testid="home-filter-aspect"] button[data-filter-value="1:1"]');
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 1,
        { timeout: 8_000 },
      );
      visibleCards = await page.$$eval('[data-project-card]', (els) => els.length);
      expect(visibleCards).toBe(1);
      await page.click('[data-testid="home-filter-aspect"] button[data-filter-value="all"]');

      // Sort by longest duration -> 30s ("抖音竖屏爆款口播") comes first!
      await page.select('[data-testid="home-project-sort"]', "duration_desc");
      await page.waitForFunction(
        () => document.querySelector("[data-project-card] h3")?.textContent?.trim() === "抖音竖屏爆款口播",
        { timeout: 8_000 },
      );
      const firstCardTitle = await page.$eval('[data-project-card] h3', (el) => el.textContent?.trim());
      expect(firstCardTitle).toBe("抖音竖屏爆款口播");

      // 5. Edit project details + persistence across reload
      await page.click('[data-project-card] [data-testid="project-edit-btn"]');
      await page.waitForSelector('[data-testid="edit-project-modal"]');
      await page.click('[data-testid="edit-project-name"]', { count: 3 });
      await page.type('[data-testid="edit-project-name"]', "抖音爆款口播（已精修）");
      await page.type('[data-testid="edit-project-description"]', "给新客看的爆款口播");
      await page.click('[data-testid="edit-project-duration"]', { count: 3 });
      await page.type('[data-testid="edit-project-duration"]', "32.5");
      await page.waitForSelector('[data-testid="edit-project-note"]');
      await maybeScreenshot(page, "r2-06b-edit-project-dark-1440.png");
      await page.click('[data-testid="edit-project-save"]');
      await page.waitForSelector('[data-testid="edit-project-modal"]', { hidden: true });
      await waitForText(page, "给新客看的爆款口播");
      await waitForText(page, "32.5s");
      await waitForText(page, "抖音爆款口播（已精修）");

      // Switch to List View + verify persistence across reload
      await page.click('[data-testid="home-view-mode"] button[data-view="list"]');
      await page.waitForSelector('[data-testid="home-projects-list"]');
      await maybeScreenshot(page, "r2-07-home-list-dark-1440.png");

      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForText(page, "抖音爆款口播（已精修）", 20_000);
      await page.waitForSelector('[data-testid="home-projects-list"]', { timeout: 15_000 });

      // Switch back to Grid View + Warm Paper theme screenshot + Import modal in Warm Paper
      await page.click('[data-testid="home-view-mode"] button[data-view="grid"]');
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 250));
      await maybeScreenshot(page, "r2-08-home-populated-paper-1440.png");

      await page.click('[data-testid="home-import-dir"]');
      await waitForText(page, "导入本地项目目录");
      await new Promise((r) => setTimeout(r, 250));
      await maybeScreenshot(page, "r2-09-import-paper-1440.png");
      await page.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 150));

      // 6. English bilingual parity check (Dark Studio 1440)
      await page.click('button[aria-label="切换主题"]');
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Start a new composition");
      await waitForText(page, "Quick-Start Templates");
      await waitForText(page, "Projects");
      await new Promise((r) => setTimeout(r, 200));
      await maybeScreenshot(page, "r2-10-home-en-dark-1440.png");

      // Toggle back to zh-CN for Mobile checks
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "开始新的视频工程");

      // 7. Mobile 390x844 geometry audit (Dark & Paper): zero overflow, non-stretched aspect/duration tracks, no stray divider
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 300));
      const mobileHomeAudit = await page.evaluate(() => {
        const aspect = document.querySelector<HTMLElement>('[data-testid="home-aspect-group"]');
        const duration = document.querySelector<HTMLElement>('[data-testid="home-duration-group"]');
        const header = document.querySelector("header");
        const visibleDividers = Array.from(header?.querySelectorAll<HTMLElement>("span.w-px") ?? []).filter(
          (el) => getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0,
        );
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          aspectW: aspect ? Math.round(aspect.getBoundingClientRect().width) : 0,
          durationW: duration ? Math.round(duration.getBoundingClientRect().width) : 0,
          visibleHeaderDividers: visibleDividers.length,
        };
      });
      expect(mobileHomeAudit.overflow).toBe(false);
      expect(mobileHomeAudit.visibleHeaderDividers).toBe(0);
      // Aspect & Duration groups should stay compact (not stretched to ~326px full card width!)
      expect(mobileHomeAudit.aspectW).toBeLessThan(260);
      expect(mobileHomeAudit.durationW).toBeLessThan(220);
      await maybeScreenshot(page, "r2-11-home-dark-390.png");

      // Mobile Warm Paper + Mobile List View readability & edit modal (390px & 320px) + Mobile Import Modal (hf.json badge visible!)
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 200));
      await maybeScreenshot(page, "r2-12-home-paper-390.png");

      // Verify List View on 390px & 320px never crushes titles
      await page.click('[data-testid="home-view-mode"] button[data-view="list"]');
      await page.waitForSelector('[data-testid="home-projects-list"]');
      await page.evaluate(() => {
        document.querySelector('[data-testid="home-projects-toolbar"]')?.scrollIntoView({ block: "start" });
      });
      await new Promise((r) => setTimeout(r, 150));
      const mobileListTitle390 = await page.$eval('[data-testid="home-projects-list"] h3', (el) => ({
        titleW: Math.round(el.getBoundingClientRect().width),
        containerW: Math.round(el.parentElement?.getBoundingClientRect().width ?? 0),
        truncated: el.scrollWidth > el.clientWidth + 1,
      }));
      expect(mobileListTitle390.containerW).toBeGreaterThanOrEqual(220);
      expect(mobileListTitle390.truncated).toBe(false);
      await maybeScreenshot(page, "r2-14-home-list-paper-390.png");

      await page.click('[data-project-card] [data-testid="project-edit-btn"]');
      await page.waitForSelector('[data-testid="edit-project-modal"]');
      const mobileModal = await page.$eval('[data-testid="edit-project-modal"]', (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, bottom: r.bottom };
      });
      expect(mobileModal.left).toBeGreaterThanOrEqual(0);
      expect(mobileModal.right).toBeLessThanOrEqual(390);
      expect(mobileModal.bottom).toBeLessThanOrEqual(844);
      await page.keyboard.press("Escape");
      await page.waitForSelector('[data-testid="edit-project-modal"]', { hidden: true });

      // Ultra-narrow 320px List View title check (zero overflow & title container generous, not crushed!)
      await page.setViewport({ width: 320, height: 568 });
      await new Promise((r) => setTimeout(r, 150));
      const mobile320Audit = await page.evaluate(() => {
        const h3 = document.querySelector('[data-testid="home-projects-list"] h3');
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          containerW: Math.round(h3?.parentElement?.getBoundingClientRect().width ?? 0),
          truncated: h3 ? h3.scrollWidth > h3.clientWidth + 1 : true,
        };
      });
      expect(mobile320Audit.overflow).toBe(false);
      expect(mobile320Audit.containerW).toBeGreaterThanOrEqual(180);
      expect(mobile320Audit.truncated).toBe(false);

      // Restore 390px + Grid view before Mobile Import Modal check
      await page.setViewport({ width: 390, height: 844 });
      await page.click('[data-testid="home-view-mode"] button[data-view="grid"]');
      await page.evaluate(() => window.scrollTo(0, 0));

      await page.click('[data-testid="home-import-dir"]');
      await waitForText(page, "导入本地项目目录");
      await page.click('[data-testid="import-ready-only"]');
      await new Promise((r) => setTimeout(r, 250));
      const mobileModalAudit = await page.evaluate(() => {
        const dialog = document.querySelector('[role="dialog"]');
        const hfRow = Array.from(dialog?.querySelectorAll(".cut-dir-row") ?? []).find((el) =>
          (el.textContent ?? "").includes("hf-config-only"),
        );
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          hfOnlyHasVisibleBadge: Boolean(hfRow && (hfRow.textContent ?? "").includes("视频工程")),
        };
      });
      expect(mobileModalAudit.overflow).toBe(false);
      expect(mobileModalAudit.hfOnlyHasVisibleBadge).toBe(true);
      await maybeScreenshot(page, "r2-13-import-paper-390.png");
      await page.keyboard.press("Escape");

      // 8. Delete confirmation outside-click dismissal, Escape cancel & actual unlink of imported project
      await page.setViewport({ width: 1440, height: 900 });
      await page.click('[data-testid="home-filter-source"] button[data-filter-value="imported"]');
      await page.waitForFunction(
        () => document.querySelectorAll("[data-project-card]").length === 1,
        { timeout: 8_000 },
      );
      await page.click('[data-project-card] [data-testid="project-delete-btn"]');
      await page.waitForSelector('[data-testid="project-confirm-delete"]');
      // Clicking outside card dismisses delete confirmation cleanly
      await page.click("header");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="project-confirm-delete"]'),
        { timeout: 8_000 },
      );
      let confirmGone = await page.$('[data-testid="project-confirm-delete"]');
      expect(confirmGone).toBeNull();

      await page.click('[data-project-card] [data-testid="project-delete-btn"]');
      await page.waitForSelector('[data-testid="project-confirm-delete"]');
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="project-confirm-delete"]'),
        { timeout: 8_000 },
      );
      confirmGone = await page.$('[data-testid="project-confirm-delete"]');
      expect(confirmGone).toBeNull();

      await page.click('[data-project-card] [data-testid="project-delete-btn"]');
      await page.click('[data-testid="project-confirm-delete"]');
      await waitForText(page, "没有符合筛选条件的项目");

      await page.close();

      // 9. Fault-injection test: LoginScreen unreachable host Retry preserves typed token & renders partial missing tools
      const faultPage = await context!.newPage();
      await faultPage.setViewport({ width: 1440, height: 900 });
      await faultPage.setRequestInterception(true);
      let authMode: "fail" | "partial" = "fail";
      faultPage.on("request", (req) => {
        if (req.url().endsWith("/api/auth/status")) {
          if (authMode === "fail") {
            void req.abort("failed");
            return;
          }
          void req.respond({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              authenticated: false,
              host: "127.0.0.1",
              port: server!.port,
              version: "0.1.0",
              tokenFileHint: "/home/user/.cut/auth.token",
              environment: { ffmpeg: false, ffprobe: true, chromium: false, git: true },
            }),
          });
          return;
        }
        void req.continue();
      });
      await faultPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await faultPage.waitForSelector('[data-testid="login-retry-btn"]', { timeout: 15_000 });
      await faultPage.type("#cut-auth-token", "keep-my-typed-token");
      authMode = "partial";
      await faultPage.click('[data-testid="login-retry-btn"]');
      await waitForText(faultPage, "2/4 就绪");
      const preservedToken = await faultPage.$eval(
        "#cut-auth-token",
        (el) => (el as HTMLInputElement).value,
      );
      expect(preservedToken).toBe("keep-my-typed-token");
      await maybeScreenshot(faultPage, "r2-15-login-partial-1440.png");
      await faultPage.close();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
    },
    90_000,
  );
});
