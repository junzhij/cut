import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const FFMPEG = "/mnt/data/home/junzhi/.local/bin/ffmpeg";
const FFPROBE = "/mnt/data/home/junzhi/.local/bin/ffprobe";
const WORKSPACE_SKILLS_DIR = "/mnt/data/home/junzhi/cut/.agents/skills";
const CHROMIUM_PATH = "/usr/bin/chromium";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const SCREENSHOT_DIR =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/8343a000-3be4-4c97-b32d-9d9facc7cc42/scratch/zh_boost_screenshots";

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

async function clickDockTab(page: Page, label: string): Promise<void> {
  const box = await page.evaluate((targetLabel: string) => {
    const labels = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock-tab-label"));
    const match = labels.find((el) => el.textContent?.trim() === targetLabel);
    const tab = match?.closest<HTMLElement>(".dv-tab") ?? match;
    if (!tab) return null;
    const rect = tab.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, label);
  if (!box) throw new Error(`Dock tab not found: ${label}`);
  await page.mouse.click(box.x, box.y);
}

describe("Full Chinese Interface & Boost E2E (Real Chromium)", () => {
  let rootDir = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let browserExternal = false;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  let token = "";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    process.env.PATH = `/mnt/data/home/junzhi/.local/bin:${process.env.PATH ?? ""}`;
    if (existsSync(FFMPEG)) process.env.CUT_FFMPEG = FFMPEG;
    if (existsSync(FFPROBE)) process.env.CUT_FFPROBE = FFPROBE;

    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-zh-boost-e2e-"));

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "zh-boost-e2e-token",
      internalMcpSecret: "zh-boost-mcp-secret",
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath: join(rootDir, "auth.token"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      historyRoot: join(rootDir, "history"),
      skillsDir: WORKSPACE_SKILLS_DIR,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    token = "zh-boost-e2e-token";

    const launched = await connectOrLaunchBrowser();
    browser = launched.browser;
    browserExternal = launched.external;
    context = await browser.createBrowserContext();
  }, 60_000);

  afterAll(async () => {
    if (context) {
      try {
        await context.close();
      } catch {
        // ignore
      }
    }
    if (browser) {
      if (browserExternal) browser.disconnect();
      else await browser.close();
    }
    if (server) {
      await server.stop();
    }
    if (rootDir && existsSync(rootDir)) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it(
    "persists locale via settings API and defaults to zh-CN",
    async () => {
      const res1 = await fetch(`${baseUrl}/api/settings`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res1.status).toBe(200);
      const data1 = (await res1.json()) as { locale?: string };
      expect(data1.locale).toBe("zh-CN");

      const res2 = await fetch(`${baseUrl}/api/settings`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ locale: "en" }),
      });
      expect(res2.status).toBe(200);
      const data2 = (await res2.json()) as { locale?: string };
      expect(data2.locale).toBe("en");

      const res3 = await fetch(`${baseUrl}/api/settings`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ locale: "zh-CN" }),
      });
      expect(res3.status).toBe(200);
      const data3 = (await res3.json()) as { locale?: string };
      expect(data3.locale).toBe("zh-CN");
    },
    15_000,
  );

  it(
    "delivers complete zh-CN interface across Cut Web + @cut/studio, Boost Command Palette, live bilingual toggle & pop-out sync",
    async () => {
      const page = await context!.newPage();
      await page.setViewport({ width: 1440, height: 900 });

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const text = msg.text();
          if (!text.includes("401 (Unauthorized)")) {
            consoleErrors.push(text);
          }
        }
      });
      page.on("pageerror", (err) => {
        pageErrors.push(String(err));
      });
      page.on("response", (res) => {
        if (res.status() >= 500) {
          server5xx.push(`${res.status()} ${res.url()}`);
        }
      });

      // 1. Login screen defaults to zh-CN
      await page.goto(baseUrl, { waitUntil: "networkidle2" });
      await waitForText(page, "解锁工作台");

      const initialHtmlMeta = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        dataLocale: document.documentElement.getAttribute("data-locale"),
        title: document.title,
      }));
      expect(initialHtmlMeta.lang).toBe("zh-CN");
      expect(initialHtmlMeta.dataLocale).toBe("zh-CN");
      expect(initialHtmlMeta.title).toContain("视频工作台");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "01_login_zh.png") });

      // Wrong token shows localized Chinese error
      await page.type("#cut-auth-token", "wrong-token");
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "访问令牌无效");

      // Toggle EN -> ZH on Login screen
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Unlock Studio");
      expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "解锁工作台");
      expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");

      // Log in with valid token
      await page.click("#cut-auth-token", { count: 3 });
      await page.keyboard.press("Backspace");
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");

      // 2. Home Workspace in zh-CN + Boost Quick-Start Templates + Import Modal
      await waitForText(page, "创意生成");
      await waitForText(page, "参考复刻");
      await waitForText(page, "脚本成片");
      await waitForText(page, "产品发布片");
      await waitForText(page, "竖屏口播爆款");
      await waitForText(page, "数据动效科普");
      await waitForText(page, "品牌片头 Logo");

      // Click a starter template and check prompt populated
      await clickButtonByText(page, "产品发布片");
      const populatedPrompt = await page.evaluate(() => {
        const ta = document.querySelector<HTMLTextAreaElement>("textarea");
        return ta?.value ?? "";
      });
      expect(populatedPrompt).toContain("产品发布片");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "02_home_zh.png") });

      // Check Import Directory modal in Chinese
      await clickButtonByText(page, "导入本地目录");
      await waitForText(page, "导入本地项目目录");
      await clickButtonByText(page, "取消", true);

      // Create a Blank Project -> enters Studio Workspace
      await clickButtonByText(page, "新建空白项目");
      await waitForText(page, "合成");
      await waitForText(page, "组件库");
      await waitForText(page, "未选择任何元素");

      // Give StudioLocaleBridge a tick to settle all mounted Studio panels
      await new Promise((r) => setTimeout(r, 600));

      // 3. Verify 40px single-row header & zero overflow
      const headerCheck = await page.evaluate(() => {
        const header = document.querySelector("header");
        if (!header) return { height: 0, overflow: true, headerText: "" };
        const rect = header.getBoundingClientRect();
        return {
          height: rect.height,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
          headerText: header.innerText,
        };
      });
      expect(headerCheck.height).toBeLessThanOrEqual(42);
      expect(headerCheck.overflow).toBe(false);
      expect(headerCheck.headerText).toContain("项目");
      expect(headerCheck.headerText).toContain("脚本");
      expect(headerCheck.headerText).toContain("品牌");
      expect(headerCheck.headerText).toContain("参考");
      expect(headerCheck.headerText).toContain("截帧");
      expect(headerCheck.headerText).toContain("属性");
      expect(headerCheck.headerText).toContain("导出");
      expect(headerCheck.headerText).toContain("视图");

      // Verify embedded @cut/studio Dock tabs are ALL Chinese
      const dockTabsZh = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".hf-dock-tab-label")).map((el) =>
          (el.textContent ?? "").trim(),
        ),
      );
      expect(dockTabsZh).toContain("预览");
      expect(dockTabsZh).toContain("时间轴");
      expect(dockTabsZh).toContain("合成");
      expect(dockTabsZh).toContain("素材");
      expect(dockTabsZh).toContain("代码");
      expect(dockTabsZh).toContain("组件库");
      expect(dockTabsZh).toContain("设计");
      expect(dockTabsZh).toContain("图层");
      expect(dockTabsZh).toContain("渲染");
      expect(dockTabsZh).toContain("变量");

      // Verify Agent sidebar quick-action starter chips in Chinese
      await waitForText(page, "优化首屏排版与入场动效");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "03_studio_zh_dark_main.png") });

      // Click Catalog ("组件库") tab inside embedded Studio
      await clickDockTab(page, "组件库");
      await new Promise((r) => setTimeout(r, 400));
      await page.screenshot({ path: join(SCREENSHOT_DIR, "04_studio_zh_catalog.png") });

      // Click Renders ("渲染") tab and verify localized empty state
      await clickDockTab(page, "渲染");
      await waitForText(page, "暂无渲染记录");

      // Click back to Design ("设计") tab
      await clickDockTab(page, "设计");
      await waitForText(page, "未选择任何元素");

      // Audit Studio DOM for unexpected English labels (log diagnostics for review)
      const studioTexts = await page.evaluate(() => {
        const root = document.querySelector('[data-studio-locale-root="true"]');
        if (!root) return [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const set = new Set<string>();
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const parent = node.parentElement;
          if (!parent) continue;
          if (parent.closest("code, pre, script, style, .cm-editor, .xterm, [data-cut-web-ui='true']")) {
            continue;
          }
          const t = (node.nodeValue ?? "").trim();
          if (t && /[A-Za-z]{3,}/.test(t) && !/^[\d.a-z/:_-]+$/i.test(t)) {
            set.add(t);
          }
        }
        return Array.from(set);
      });
      console.log("[Studio zh-CN residual English text audit]:", JSON.stringify(studioTexts));

      // 4. Right Creative Panels: Script -> Brand Kit -> Reference
      await page.click('button[data-creative-tab="script"]');
      await waitForText(page, "像改文档一样剪辑视频");
      await clickButtonByText(page, "导入", true);
      await clickButtonByText(page, "填入示例", true);
      await clickButtonByText(page, "载入文稿", true);
      await waitForText(page, "处建议删剪的语气词");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "05_script_panel_zh.png") });

      await page.click('button[data-creative-tab="brand_kit"]');
      await waitForText(page, "当前项目未绑定品牌");
      await waitForText(page, "黑曜石工作室");
      await page.click('[data-mount-preset="obsidian-studio"]');
      await waitForText(page, "应用到视频");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "06_brand_kit_zh.png") });

      await page.click('button[data-creative-tab="reference"]');
      await waitForText(page, "尚未上传参考视频");
      // Close Reference panel
      await page.click('button[data-creative-tab="reference"]');

      // 5. Settings Modal: Language Selector + Warm Paper Theme + Media Health Center
      await page.click('button[title="工作台设置"]');
      await waitForText(page, "工作台设置");
      await waitForText(page, "界面语言");
      await waitForText(page, "媒体流水线健康中心");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "07_settings_zh.png") });

      // Switch to Warm Paper theme and capture screenshot
      await clickButtonByText(page, "暖白纸张");
      await page.click('button[aria-label="关闭设置"]');
      await new Promise((r) => setTimeout(r, 200));
      await page.screenshot({ path: join(SCREENSHOT_DIR, "08_studio_zh_paper.png") });

      // Restore Dark Studio theme
      await page.click('button[title="工作台设置"]');
      await clickButtonByText(page, "深色工作台");
      await page.click('button[aria-label="关闭设置"]');

      // 6. Boost Global Ctrl+K Command Palette (Chinese + English fuzzy search)
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]');
      await waitForText(page, "↑↓ 选择 · Enter 执行 · Esc 关闭");

      // Search in English while in Chinese locale ("clean") -> finds Chinese label "纯净预览"
      await page.type('[data-testid="command-palette-input"]', "clean");
      await waitForText(page, "纯净预览");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "09_command_palette_zh.png") });

      // Search in Chinese ("技能") and press Enter -> opens Skill Studio modal
      await page.click('[data-testid="command-palette-input"]', { count: 3 });
      await page.keyboard.press("Backspace");
      await page.type('[data-testid="command-palette-input"]', "技能");
      await waitForText(page, "技能工作坊");
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-testid="skill-studio-modal"]');
      await waitForText(page, "Cut 技能工作坊");
      await waitForText(page, "新建自定义技能");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "10_skill_studio_zh.png") });
      await page.keyboard.press("Escape");

      // 7. Cross-window Pop-out sync + live bilingual toggle (zh-CN -> en -> zh-CN)
      const currentHash = await page.evaluate(() => window.location.hash);
      const projectBaseHash = currentHash.split("?")[0]!;
      const popoutPage = await context!.newPage();
      await popoutPage.setViewport({ width: 460, height: 700 });
      await popoutPage.goto(`${baseUrl}/${projectBaseHash}?standalone=chat`, { waitUntil: "domcontentloaded" });
      await waitForText(popoutPage, "编码智能体");

      // Toggle main Studio window to English -> BOTH main Studio & pop-out update live!
      await page.bringToFront();
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Nothing selected");
      const dockTabsEn = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".hf-dock-tab-label")).map((el) =>
          (el.textContent ?? "").trim(),
        ),
      );
      expect(dockTabsEn).toContain("Preview");
      expect(dockTabsEn).toContain("Timeline");
      expect(dockTabsEn).toContain("Compositions");
      expect(dockTabsEn).toContain("Catalog");
      expect(dockTabsEn).toContain("Design");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "11_studio_en_toggled.png") });

      // Verify pop-out window synced live to English via BroadcastChannel
      await waitForText(popoutPage, "Coding Agent");

      // Reload main page -> English persists via localStorage + SQLite
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForText(page, "Nothing selected");
      expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");

      // Toggle back to zh-CN -> lossless restoration on BOTH windows
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "未选择任何元素");
      await waitForText(popoutPage, "编码智能体");
      const dockTabsRestored = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".hf-dock-tab-label")).map((el) =>
          (el.textContent ?? "").trim(),
        ),
      );
      expect(dockTabsRestored).toContain("预览");
      expect(dockTabsRestored).toContain("组件库");
      expect(dockTabsRestored).toContain("设计");
      await popoutPage.close();

      // 8. Responsive viewports (1024x600 & 390x844) in zh-CN with zero overflow
      await page.setViewport({ width: 1024, height: 600 });
      await new Promise((r) => setTimeout(r, 300));
      const compactCheck = await page.evaluate(() => ({
        headerHeight: document.querySelector("header")?.getBoundingClientRect().height ?? 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
      }));
      expect(compactCheck.headerHeight).toBeLessThanOrEqual(42);
      expect(compactCheck.overflow).toBe(false);
      await page.screenshot({ path: join(SCREENSHOT_DIR, "12_studio_zh_1024x600.png") });

      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 300));
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(mobileOverflow).toBe(false);
      await page.screenshot({ path: join(SCREENSHOT_DIR, "13_studio_zh_390x844.png") });

      // ?lang=en URL override check
      await page.setViewport({ width: 1440, height: 900 });
      await page.goto(`${baseUrl}/?lang=en${projectBaseHash}`, { waitUntil: "domcontentloaded" });
      await waitForText(page, "Nothing selected");
      expect(await page.evaluate(() => document.documentElement.lang)).toBe("en");

      await page.close();

      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
    120_000,
  );

  it(
    "verifies deep @cut/studio inspector/modals, live AI Rehearsal HUD, Canvas Draw non-overlap, BrandKit unsaved-edit survival, Pinyin Command Palette & IME safety",
    async () => {
      const freshContext = await browser!.createBrowserContext();
      const page = await freshContext.newPage();
      const localPageErrors: string[] = [];
      page.on("pageerror", (err) => localPageErrors.push(String(err)));

      try {
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await page.goto(baseUrl, { waitUntil: "networkidle2" });
        await page.waitForSelector("#cut-auth-token", { timeout: 15_000 });
        await page.type("#cut-auth-token", token);
        await page.click('button[type="submit"]');
        await page.waitForSelector('[data-testid="home-blank-project"]', { timeout: 15_000 });
        expect(await page.evaluate(() => document.documentElement.lang)).toBe("zh-CN");

      await page.click('[data-testid="home-blank-project"]');
      await waitForText(page, "MCP：实时画布", 25_000);
      await new Promise((r) => setTimeout(r, 900));

      const projectId = await page.evaluate(() =>
        decodeURIComponent(window.location.hash.replace(/^#project\//, "").split("?")[0] ?? ""),
      );
      expect(projectId).toBeTruthy();

      const invokeMcp = async (toolName: string, args: Record<string, unknown>) => {
        const res = await fetch(`${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/invoke`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Cut-Mcp-Secret": "zh-boost-mcp-secret",
          },
          body: JSON.stringify({ toolName, args }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as { origin: string; result: Record<string, unknown> };
      };

      // 1. Live AI Rehearsal HUD & Inline Card in zh-CN (zero English leaks!)
      await page.click('[data-rehearsal-mode-btn="approve"]');
      const look = await invokeMcp("studio_look", { limit: 20 });
      const elements = (look.result.elements ?? []) as Array<{ handle: string; tag: string }>;
      const h1 = elements.find((e) => e.tag.toLowerCase() === "h1") ?? elements[0]!;
      expect(h1).toBeDefined();

      // Navigation tools (studio_select, studio_seek) execute instantly without blocking Rehearsal
      const selRes = await invokeMcp("studio_select", { handle: h1.handle });
      expect(selRes.result.ok).toBe(true);
      const seekRes = await invokeMcp("studio_seek", { time: 2.5 });
      expect(seekRes.result.ok).toBe(true);

      // Mutating tools enter live AI Rehearsal HUD & Inline Card in zh-CN (zero English leaks!)
      const textPromise = invokeMcp("studio_set_text", {
        handle: h1.handle,
        text: "中文预演标题",
      });
      await page.waitForSelector('[data-rehearsal-hud="true"]', { timeout: 8_000 });
      const textHudText = await page.$eval(
        '[data-rehearsal-hud="true"]',
        (el) => (el.textContent ?? "").trim(),
      );
      const textCardText = await page.$eval(
        '[data-thread-rehearsal-card="true"]',
        (el) => (el.textContent ?? "").trim(),
      );
      expect(textHudText).toContain("待审批");
      expect(textHudText).not.toContain("Set Text");
      expect(textCardText).toContain("修改文字");
      expect(textCardText).toContain("文本");
      expect(textCardText).not.toContain("Set Text");
      await page.click('[data-rehearsal-decline="true"]');
      await textPromise;
      await new Promise((r) => setTimeout(r, 400));

      // 2. Selected #title Deep Design Inspector (Text, Layout/3D Transform, Motion/AnimationCard)
      await waitForText(page, "◇ 变量");
      await waitForText(page, "已设填充");
      await waitForText(page, "1 个动效");
      await waitForText(page, "700 · 粗体");

      const clickRightAccordion = async (prefix: string) => {
        const clicked = await page.evaluate((p: string) => {
          const btns = Array.from(
            document.querySelectorAll<HTMLElement>('[data-studio-locale-root="true"] button'),
          );
          const hit = btns.find((b) => {
            const r = b.getBoundingClientRect();
            return r.left > 950 && r.width > 0 && (b.textContent ?? "").trim().startsWith(p);
          });
          if (!hit) return false;
          hit.click();
          return true;
        }, prefix);
        expect(clicked).toBe(true);
        await new Promise((r) => setTimeout(r, 350));
      };

      await clickRightAccordion("布局");
      await waitForText(page, "层叠顺序");
      await waitForText(page, "3D 变换");

      await clickRightAccordion("动效");
      await waitForText(page, "起止过渡");
      await waitForText(page, "时长");
      await waitForText(page, "缓动曲线");
      await page.screenshot({ path: join(SCREENSHOT_DIR, "14_deep_design_motion_zh.png") });

      // 3. Layers ("共 2 个图层"), Code ("文件"), Variables, Slideshow, Lint, Shortcuts
      await clickDockTab(page, "图层");
      await waitForText(page, "共 2 个图层");

      await clickDockTab(page, "代码");
      await waitForText(page, "文件");

      // Ensure Variables & Slideshow tabs are open via View menu
      await page.click('[data-testid="view-layout-trigger"]');
      for (const pid of ["variables", "slideshow"]) {
        const sel = `[data-testid="dock-panel-toggle-${pid}"]`;
        await page.waitForSelector(sel, { timeout: 5_000 });
        const pressed = await page.$eval(sel, (el) => el.getAttribute("aria-pressed"));
        if (pressed !== "true") {
          await page.click(sel);
        }
      }
      await page.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 350));

      await clickDockTab(page, "变量");
      await waitForText(page, "尚未声明任何变量。变量可让合成内容动态参数化");

      await clickDockTab(page, "演示文稿");
      await waitForText(page, "幻灯片 (0)");
      await waitForText(page, "分支 (0)");

      // Lint modal
      await clickButtonByText(page, "规范检查");
      await waitForText(page, "所有检查已通过");
      await waitForText(page, "HyperFrames 规范检查结果");
      await page.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 250));

      // Shortcuts popover
      await page.evaluate(() => {
        const hit = Array.from(document.querySelectorAll("button")).find(
          (b) =>
            (b.getAttribute("aria-label") ?? "").includes("快捷键") ||
            (b.getAttribute("title") ?? "").includes("快捷键"),
        );
        hit?.click();
      });
      await waitForText(page, "跳转");
      await waitForText(page, "未设置");
      await page.keyboard.press("Escape");
      await new Promise((r) => setTimeout(r, 250));

      // 4. Canvas Draw Toolbar ZERO collision with Studio's top-right SnapToolbar
      await page.click('[data-overlay-tool="draw"]');
      await page.waitForSelector('[data-annotation-draw-toolbar="true"]', { timeout: 5_000 });
      const drawNoCollision = await page.evaluate(() => {
        const drawBar = document.querySelector<HTMLElement>('[data-annotation-draw-toolbar="true"]');
        const snapBtn = document.querySelector<HTMLElement>('[aria-label="切换网格"]');
        if (!drawBar || !snapBtn) return { ok: false, reason: "missing element" };
        const a = drawBar.getBoundingClientRect();
        const b = snapBtn.getBoundingClientRect();
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return { ok: overlapX <= 0 || overlapY <= 0, a: { top: a.top, bottom: a.bottom }, b: { top: b.top, bottom: b.bottom } };
      });
      expect(drawNoCollision.ok).toBe(true);
      await page.screenshot({ path: join(SCREENSHOT_DIR, "15_draw_toolbar_no_collision_zh.png") });
      await page.click('[data-overlay-tool="select"]');

      // 5. BrandKit unsaved-edit preservation across live locale toggle (regression test!)
      await page.click('button[data-creative-tab="brand_kit"]');
      await page.waitForSelector(
        '[data-testid="brandkit-create-custom"], input[placeholder*="添加规则"]',
        { timeout: 5_000 },
      );
      const unboundCreateBtn = await page.$('[data-testid="brandkit-create-custom"]');
      if (unboundCreateBtn) {
        await unboundCreateBtn.click();
      }
      await page.waitForSelector('input[placeholder*="添加规则"]', { timeout: 5_000 });
      await page.type('input[placeholder*="添加规则"]', "保留未保存规则-回归验证");
      await clickButtonByText(page, "添加", true);
      await waitForText(page, "保留未保存规则-回归验证");

      // Toggle zh-CN -> en -> zh-CN and verify unsaved rule is STILL intact!
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Apply to Video");
      expect(await page.evaluate(() => document.body.innerText.includes("保留未保存规则-回归验证"))).toBe(true);
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "应用到视频");
      expect(await page.evaluate(() => document.body.innerText.includes("保留未保存规则-回归验证"))).toBe(true);

      // 6. Command Palette Pinyin search ("daochu") closes docked Brand Kit & opens Renders + IME Enter safety
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]');
      await page.type('[data-testid="command-palette-input"]', "daochu");
      await waitForText(page, "渲染并导出视频");

      // Dispatch composing Enter (keyCode 229) -> modal MUST remain open!
      await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]');
        input?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }),
        );
      });
      expect(await page.$('[data-testid="command-palette-modal"]')).not.toBeNull();

      // Now press real Enter -> closes docked Brand Kit so Renders panel is visible!
      await page.keyboard.press("Enter");
      await new Promise((r) => setTimeout(r, 400));
      expect(await page.$('[data-testid="command-palette-modal"]')).toBeNull();
      expect(await page.$('[data-panel-dock="creative"]')).toBeNull();

      await page.close();
      expect(localPageErrors).toEqual([]);
      } finally {
        await freshContext.close().catch(() => {});
      }
    },
    120_000,
  );

  it(
    "localizes model picker descriptions, guards custom-model IME Enter, and translates real MP4/WAV media-clip Studio sub-panels (Color Grading, Audio FX, Crop) in zh-CN",
    async () => {
      // Ensure zh-CN locale
      await fetch(`${baseUrl}/api/settings`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ locale: "zh-CN" }),
      });

      // Generate real short MP4 & WAV via local ffmpeg
      const mediaTmp = mkdtempSync(join(tmpdir(), "cut-zh-media-e2e-"));
      const mp4Path = join(mediaTmp, "clip.mp4");
      const wavPath = join(mediaTmp, "music.wav");
      const cubePath = join(mediaTmp, "warm-test.cube");
      writeFileSync(
        cubePath,
        [
          'TITLE "Warm Test"',
          "LUT_3D_SIZE 2",
          "0.0 0.0 0.0",
          "1.0 0.0 0.0",
          "0.0 1.0 0.0",
          "1.0 1.0 0.0",
          "0.0 0.0 1.0",
          "1.0 0.0 1.0",
          "0.0 1.0 1.0",
          "1.0 1.0 1.0",
        ].join("\n"),
        "utf-8",
      );
      const ffmpegBin = existsSync(FFMPEG) ? FFMPEG : "ffmpeg";
      execFileSync(
        ffmpegBin,
        [
          "-y",
          "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=2",
          "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
          "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
          mp4Path,
        ],
        { stdio: "ignore" },
      );
      execFileSync(
        ffmpegBin,
        ["-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=2", wavPath],
        { stdio: "ignore" },
      );

      const freshContext = await browser!.createBrowserContext();
      try {
        // Create project via API and upload real MP4 & WAV
        const createRes = await fetch(`${baseUrl}/api/cut/projects`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name: "Media Subpanels ZH" }),
        });
        expect(createRes.status).toBe(201);
        const created = (await createRes.json()) as {
          project: { id: string; workDir?: string; rootDir?: string };
        };
        const projectId = created.project.id;
        const projectsBase = join(rootDir, "projects");
        const projectDir =
          created.project.workDir ??
          created.project.rootDir ??
          join(projectsBase, readdirSync(projectsBase).find((d) => d.includes("media-subpanels"))!);

        const uploadMedia = async (filePath: string, mime: string) => {
          const form = new FormData();
          form.append("file", new Blob([readFileSync(filePath)], { type: mime }), filePath.split("/").pop()!);
          const upRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/media-upload`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: form,
          });
          expect(upRes.status).toBe(201);
          const upJson = (await upRes.json()) as { asset: { relativePath: string } };
          return upJson.asset.relativePath;
        };

        const mp4Rel = await uploadMedia(mp4Path, "video/mp4");
        const wavRel = await uploadMedia(wavPath, "audio/wav");

        const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1920px; height: 1080px; overflow: hidden; background: #0a0a0a; }
      #root { position: relative; width: 1920px; height: 1080px; }
      #clip-video { position: absolute; left: 240px; top: 135px; width: 1440px; height: 810px; object-fit: cover; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="2" data-width="1920" data-height="1080">
      <video id="clip-video" class="clip" data-start="0" data-duration="2" data-track-index="0" src="./${mp4Rel}" muted playsinline></video>
      <audio id="bg-music" class="clip" data-start="0" data-duration="2" data-track-index="1" src="./${wavRel}"></audio>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      tl.to("#clip-video", { opacity: 1, duration: 2 }, 0);
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>`;
        writeFileSync(join(projectDir, "index.html"), html, "utf-8");

        const page = await freshContext.newPage();
        await page.setViewport({ width: 1440, height: 900 });
        const localPageErrors: string[] = [];
        page.on("pageerror", (err) => localPageErrors.push(String(err)));

        // Log in and open project
        await page.goto(baseUrl, { waitUntil: "networkidle2" });
        await page.waitForSelector("#cut-auth-token");
        await page.type("#cut-auth-token", token);
        await clickButtonByText(page, "解锁工作台");
        await waitForText(page, "Media Subpanels ZH");

        // 0. Home validation error live zh-CN -> en -> zh-CN toggle
        await page.click('[data-testid="home-create-open"]');
        await waitForText(page, "请描述想要生成的视频内容");
        await page.click('[data-testid="locale-toggle"]');
        await waitForText(page, "Describe the video you want to create");
        await page.click('[data-testid="locale-toggle"]');
        await waitForText(page, "请描述想要生成的视频内容");

        await page.evaluate(() => {
          const hit = Array.from(document.querySelectorAll<HTMLElement>("button, div, h3, span")).find(
            (n) => (n.textContent ?? "").trim() === "Media Subpanels ZH",
          );
          (hit?.closest("button") ?? hit)?.click();
        });
        await waitForText(page, "Clip Video", 25_000);

        // 0b. Simulated HTTP 500 on session message -> session-error-banner translates live zh-CN <-> en
        const intercept500 = (req: import("puppeteer-core").HTTPRequest) => {
          if (req.url().includes("/messages") && req.method() === "POST") {
            void req.respond({ status: 500, contentType: "application/json", body: "{}" });
          } else {
            void req.continue();
          }
        };
        await page.setRequestInterception(true);
        page.on("request", intercept500);
        await page.evaluate(() => {
          const ta = document.querySelector<HTMLTextAreaElement>("textarea");
          if (ta) {
            const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
            setter?.call(ta, "trigger 500 check");
            ta.dispatchEvent(new Event("input", { bubbles: true }));
          }
        });
        await clickButtonByText(page, "发送");
        await page.waitForSelector('[data-testid="session-error-banner"]', { timeout: 5_000 });
        expect(
          await page.$eval('[data-testid="session-error-banner"]', (el) => el.textContent ?? ""),
        ).toContain("请求失败（HTTP 500）");
        await page.click('[data-testid="locale-toggle"]');
        await page.waitForFunction(
          () =>
            (document.querySelector('[data-testid="session-error-banner"]')?.textContent ?? "").includes(
              "Request failed (500)",
            ),
          { timeout: 5_000 },
        );
        await page.click('[data-testid="locale-toggle"]');
        await page.waitForFunction(
          () =>
            (document.querySelector('[data-testid="session-error-banner"]')?.textContent ?? "").includes(
              "请求失败（HTTP 500）",
            ),
          { timeout: 5_000 },
        );
        await page.click('[data-testid="session-error-banner"] button');
        page.off("request", intercept500);
        await page.setRequestInterception(false);

        // 1. Model picker descriptions localized in zh-CN + custom-model IME Enter guard + Escape dismiss
        await page.click('[data-model-picker-trigger="true"]');
        await page.waitForSelector('[data-model-picker-popover="true"]', { timeout: 5_000 });
        await page.waitForSelector('[data-testid="custom-model-input"]', { timeout: 5_000 });
        const modelMenuText = await page.evaluate(
          () => document.querySelector('[data-model-picker-popover="true"]')?.textContent ?? "",
        );
        expect(modelMenuText).toContain("模型列表");
        expect(modelMenuText).not.toContain("Use Antigravity's");
        expect(modelMenuText).not.toContain("Use Claude Code's");
        expect(modelMenuText).not.toContain("Use Codex CLI's");
        expect(modelMenuText).not.toContain("Configured in ~/");

        // Typing into custom model input and pressing IME composing Enter (keyCode 229) must NOT submit/close popover
        await page.type('[data-testid="custom-model-input"]', "my-custom-model");
        await page.evaluate(() => {
          const input = document.querySelector<HTMLInputElement>('[data-testid="custom-model-input"]');
          input?.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
          input?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }),
          );
        });
        expect(await page.$('[data-testid="custom-model-input"]')).not.toBeNull();
        // End composition then close model popover via Escape
        await page.evaluate(() => {
          const input = document.querySelector<HTMLInputElement>('[data-testid="custom-model-input"]');
          input?.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
        });
        await new Promise((r) => setTimeout(r, 80));
        await page.keyboard.press("Escape");
        await new Promise((r) => setTimeout(r, 200));
        expect(await page.$('[data-model-picker-popover="true"]')).toBeNull();

        // Helper to click timeline clip by localized aria-label prefix
        const clickClip = async (prefix: string, button: "left" | "right" = "left") => {
          const pt = await page.evaluate((pfx) => {
            const el = document.querySelector<HTMLElement>(`[aria-label^="${pfx}"]`);
            if (!el) return null;
            el.scrollIntoView({ block: "nearest" });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }, prefix);
          if (!pt) throw new Error(`Missing timeline clip: ${prefix}`);
          await page.mouse.click(pt.x, pt.y, { button });
        };

        // Select Clip Video (retry briefly while preview iframe finishes hydrating)
        let videoSelected = false;
        for (let attempt = 0; attempt < 15; attempt++) {
          await new Promise((r) => setTimeout(r, 600));
          await clickClip("Clip Video", "left");
          await new Promise((r) => setTimeout(r, 400));
          videoSelected = await page.evaluate(() =>
            (document.querySelector('[data-flat-panel-body="true"]')?.parentElement?.innerText ?? "").includes(
              "#clip-video",
            ),
          );
          if (videoSelected) break;
        }
        expect(videoSelected).toBe(true);

        // 2. Color Grading sub-panel (Scopes + Curves + Custom LUT + Finish) in zh-CN with zero overflow
        await page.evaluate(() => {
          const btn = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-flat-panel-body="true"] button'),
          ).find((b) => (b.innerText ?? "").trim().startsWith("调色"));
          btn?.click();
        });
        await new Promise((r) => setTimeout(r, 450));
        // Open Scopes & Custom LUT
        await page.evaluate(() => {
          const btns = Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-flat-panel-body="true"] button'),
          );
          btns.find((b) => (b.innerText ?? "").includes("示波器"))?.click();
          btns.find((b) => (b.innerText ?? "").trim().startsWith("自定义 LUT"))?.click();
        });
        await new Promise((r) => setTimeout(r, 450));
        // Upload a real .cube LUT file and verify LUT select + LUT strength slider localize cleanly
        const lutFileInput = await page.$('input[type="file"][accept=".cube"]');
        expect(lutFileInput).not.toBeNull();
        await lutFileInput!.uploadFile(cubePath);
        await new Promise((r) => setTimeout(r, 800));
        const gradeAudit = await page.evaluate(() => {
          const body = document.querySelector<HTMLElement>('[data-flat-panel-body="true"]');
          const curveSvg = document.querySelector<SVGElement>('svg[role="application"]');
          const masterTab = document.querySelector<HTMLElement>('[data-color-curve-tab="master"]');
          const lutOptions = Array.from(
            document.querySelectorAll<HTMLOptionElement>('[data-flat-grade-lut-select="true"] option'),
          ).map((o) => o.textContent?.trim());
          return {
            text: body?.innerText ?? "",
            overflow: body ? body.scrollWidth - body.clientWidth : -1,
            curveAria: curveSvg?.getAttribute("aria-label") ?? "",
            masterTabText: masterTab?.textContent?.trim() ?? "",
            lutOptions,
          };
        });
        expect(gradeAudit.overflow).toBe(0);
        expect(gradeAudit.text).toContain("示波器");
        expect(gradeAudit.text).toContain("波形图");
        expect(gradeAudit.text).toContain("自定义 LUT");
        expect(gradeAudit.text).toContain("LUT 强度");
        expect(gradeAudit.text).toContain("成片润色");
        expect(gradeAudit.masterTabText).toBe("主通道");
        expect(gradeAudit.curveAria).toBe("主曲线");
        expect(gradeAudit.lutOptions).toContain("warm-test.cube");

        // 2b. Visual Effects contextual disambiguation: Blur -> 模糊 (not 动态模糊) and Radius -> 半径 (not 圆角)
        await page.evaluate(() => {
          Array.from(
            document.querySelectorAll<HTMLButtonElement>('[data-flat-panel-body="true"] button'),
          )
            .find((b) => (b.innerText ?? "").trim().startsWith("滤镜特效"))
            ?.click();
        });
        await new Promise((r) => setTimeout(r, 350));
        await page.click('[data-flat-effect-option="blur"]');
        await new Promise((r) => setTimeout(r, 400));
        const vfxBlurText = await page.evaluate(
          () => document.querySelector('[data-flat-effects-section="true"]')?.textContent ?? "",
        );
        expect(vfxBlurText).toContain("模糊");
        expect(vfxBlurText).toContain("半径");
        expect(vfxBlurText).not.toContain("动态模糊");
        expect(vfxBlurText).not.toContain("圆角");

        // 3. Crop context menu + CropPresetBar single-row layout + Crop handles in zh-CN
        await clickClip("Clip Video", "right");
        await new Promise((r) => setTimeout(r, 350));
        const clipMenuText = await page.evaluate(() =>
          Array.from(document.querySelectorAll('[role="menu"]')).map((m) => m.textContent ?? "").join(" "),
        );
        expect(clipMenuText).toContain("分割（请先将播放头移至片段内）");
        expect(clipMenuText).toContain("裁剪");
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find((i) => (i.textContent ?? "").trim() === "裁剪")
            ?.click();
        });
        await page.waitForSelector('[data-dom-edit-crop-bar="true"]', { timeout: 5_000 });
        const cropBarCheck = await page.evaluate(() => {
          const bar = document.querySelector<HTMLElement>('[data-dom-edit-crop-bar="true"]');
          const rect = bar?.getBoundingClientRect();
          const buttons = bar ? Array.from(bar.querySelectorAll("button")).map((b) => b.textContent?.trim()) : [];
          return {
            aria: bar?.getAttribute("aria-label") ?? "",
            height: rect?.height ?? 999,
            buttons,
          };
        });
        expect(cropBarCheck.aria).toBe("裁剪预设");
        expect(cropBarCheck.buttons).toEqual(["自由", "16:9", "9:16", "1:1", "4:5", "重置", "完成"]);
        // Single horizontal row — verifies whitespace-nowrap fix prevents CJK 2-line wrap!
        expect(cropBarCheck.height).toBeLessThanOrEqual(36);

        // Apply 1:1 crop preset and verify reposition handle is translated
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>('[data-dom-edit-crop-bar="true"] button'))
            .find((b) => (b.textContent ?? "").trim() === "1:1")
            ?.click();
        });
        await page.waitForSelector(
          '[data-dom-edit-crop-frame="true"] [aria-label="调整裁剪区域位置"]',
          { timeout: 6_000 },
        );
        const cropHandleArias = await page.evaluate(() =>
          Array.from(document.querySelectorAll('[data-dom-edit-crop-frame="true"] [aria-label]')).map((el) =>
            el.getAttribute("aria-label"),
          ),
        );
        expect(cropHandleArias).toContain("调整裁剪区域位置");
        expect(cropHandleArias).toContain("裁剪顶部");
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>('[data-dom-edit-crop-bar="true"] button'))
            .find((b) => (b.textContent ?? "").trim() === "完成")
            ?.click();
        });

        // 4. Audio FX rack & Audio Gain dialog on real WAV clip in zh-CN
        let musicSelected = false;
        for (let attempt = 0; attempt < 10; attempt++) {
          await clickClip("Bg Music", "left");
          await new Promise((r) => setTimeout(r, 400));
          musicSelected = await page.evaluate(() =>
            (document.querySelector('[data-flat-panel-body="true"]')?.parentElement?.innerText ?? "").includes(
              "#bg-music",
            ),
          );
          if (musicSelected) break;
        }
        expect(musicSelected).toBe(true);
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>('[data-flat-panel-body="true"] button'))
            .find((b) => (b.innerText ?? "").trim().startsWith("音频效果"))
            ?.click();
        });
        await page.waitForSelector(".hf-fx-add", { timeout: 6_000 });
        // Verify Audio FX signal path & + 添加效果 contextual labels (输入/输出, 音色, 模拟暖声, Tone EQ & Saturate Details)
        await page.click(".hf-fx-add");
        await new Promise((r) => setTimeout(r, 300));
        const fxShelfText = await page.evaluate(
          () => document.querySelector(".hf-fx-section")?.textContent ?? "",
        );
        expect(fxShelfText).toContain("输入");
        expect(fxShelfText).toContain("输出");
        expect(fxShelfText).toContain("音色");
        expect(fxShelfText).toContain("模拟暖声");
        expect(fxShelfText).not.toContain("入点");
        expect(fxShelfText).not.toContain("色调");
        expect(fxShelfText).not.toContain("色温");

        // Add Tone (EQ), verify open faders (低音/中音/高音), adjust Bass fader, collapse & verify localized summary
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>(".hf-fx-add-menu button"))
            .find((b) => (b.textContent ?? "").includes("音色均衡"))
            ?.click();
        });
        await page.waitForSelector(".hf-fx-eq-module .hf-fx-eq-fader", { timeout: 6_000 });
        await new Promise((r) => setTimeout(r, 150));
        const eqOpenText = await page.evaluate(
          () => document.querySelector(".hf-fx-eq-module")?.textContent ?? "",
        );
        expect(eqOpenText).toContain("音色均衡");
        expect(eqOpenText).toContain("低音");
        expect(eqOpenText).not.toContain("低音增强");
        expect(eqOpenText).not.toContain("色调");
        await new Promise((r) => setTimeout(r, 450));
        await page.focus(".hf-fx-eq-fader");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(
          () => (document.querySelector(".hf-fx-eq-value")?.textContent ?? "").trim().startsWith("+"),
          { timeout: 5_000 },
        );
        await new Promise((r) => setTimeout(r, 500));
        await page.click(".hf-fx-eq-module .hf-fx-node-name");
        await page.waitForSelector(".hf-fx-eq-module .hf-fx-eq-summary", { timeout: 5_000 });
        await page.waitForFunction(
          () =>
            (document.querySelector(".hf-fx-eq-module .hf-fx-eq-summary")?.textContent ?? "").includes(
              "低音 +",
            ),
          { timeout: 5_000 },
        );
        const eqClosedText = await page.evaluate(
          () => document.querySelector(".hf-fx-eq-module")?.textContent ?? "",
        );
        expect(eqClosedText).toContain("低音 +");
        expect(eqClosedText).not.toContain("Bass +");

        // Add Saturate (模拟暖声) and verify Details enum options localize cleanly
        await page.click(".hf-fx-add");
        await page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".hf-fx-add-menu button")).some(
              (b) => (b.textContent ?? "").trim() === "模拟暖声",
            ),
          { timeout: 5_000 },
        );
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>(".hf-fx-add-menu button"))
            .find((b) => (b.textContent ?? "").trim() === "模拟暖声")
            ?.click();
        });
        await page.waitForSelector(".hf-fx-node-details", { timeout: 6_000 });
        await page.evaluate(() => {
          document.querySelector<HTMLButtonElement>(".hf-fx-node-details")?.click();
        });
        await page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".hf-fx-select option")).some(
              (o) => (o.textContent ?? "").trim() === "双曲正切 (Tanh)",
            ),
          { timeout: 5_000 },
        );
        const satOptions = await page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLOptionElement>(".hf-fx-select option")).map((o) =>
            (o.textContent ?? "").trim(),
          ),
        );
        expect(satOptions).toContain("双曲正切 (Tanh)");
        expect(satOptions).toContain("硬削波");

        await page.click(".hf-fx-preset");
        await page.waitForFunction(
          () =>
            Array.from(document.querySelectorAll(".hf-fx-preset-menu button")).some((b) =>
              (b.textContent ?? "").includes("切除低频隆隆声"),
            ),
          { timeout: 5_000 },
        );
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLElement>(".hf-fx-preset-menu button"))
            .find((b) => (b.textContent ?? "").includes("切除低频隆隆声"))
            ?.click();
        });
        await page.waitForFunction(
          () => (document.querySelector(".hf-fx-ruler-label")?.textContent ?? "").includes("厚重度"),
          { timeout: 6_000 },
        );
        const audioFxAudit = await page.evaluate(() => {
          const body = document.querySelector<HTMLElement>('[data-flat-panel-body="true"]');
          const ruler = document.querySelector<HTMLElement>(".hf-fx-ruler-label");
          return {
            text: body?.innerText ?? "",
            overflow: body ? body.scrollWidth - body.clientWidth : -1,
            rulerText: ruler?.textContent?.trim() ?? "",
          };
        });
        expect(audioFxAudit.overflow).toBe(0);
        expect(audioFxAudit.text).toContain("切除低频隆隆声");
        expect(audioFxAudit.text).toContain("高级参数：高通滤波");
        expect(audioFxAudit.rulerText).toContain("厚重度");

        // Audio Gain dialog via Bg Music right-click
        await clickClip("Bg Music", "right");
        await new Promise((r) => setTimeout(r, 350));
        await page.evaluate(() => {
          Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find((i) => (i.textContent ?? "").includes("音频增益"))
            ?.click();
        });
        await page.waitForSelector('[role="dialog"]', { timeout: 5_000 });
        const gainText = await page.evaluate(() => document.querySelector('[role="dialog"]')?.textContent ?? "");
        expect(gainText).toContain("音频增益");
        expect(gainText).toContain("峰值电平：");
        expect(gainText).toContain("确定");
        expect(gainText).not.toContain("Peak Amplitude");

        await page.close();
        expect(localPageErrors).toEqual([]);
      } finally {
        await freshContext.close().catch(() => {});
        rmSync(mediaTmp, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
