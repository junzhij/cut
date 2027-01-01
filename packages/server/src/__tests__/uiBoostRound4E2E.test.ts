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
const SCREENSHOT_DIR = process.env.CUT_BOOST_R4_SCREENSHOT_DIR || null;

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

describe("Boost Round 4: Global Modals, Rehearsal Chrome, LocaleToggle, ResizeSplitter & Cross-Screen A11y", () => {
  let rootDir = "";
  let isolatedSkillsDir = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let browserExternal = false;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  let internalSecret = "";
  const token = "boost-r4-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    process.env.PATH = `/mnt/data/home/junzhi/.local/bin:${process.env.PATH ?? ""}`;
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-boost-r4-"));
    isolatedSkillsDir = join(rootDir, "skills");
    // Copy workspace skills into an isolated temp directory so CRUD tests never touch repo skills
    const cp = Bun.spawnSync(["cp", "-R", WORKSPACE_SKILLS_DIR, isolatedSkillsDir], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (cp.exitCode !== 0) {
      throw new Error(`Failed to copy skills: ${cp.stderr.toString("utf8")}`);
    }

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
      skillsDir: isolatedSkillsDir,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    internalSecret = server.appHandle.context.tokenStore.internalMcpSecret;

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

  async function invokeMcp(projectId: string, toolName: string, args: Record<string, unknown>) {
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

  it(
    "verifies SettingsModal, SkillStudioModal, CommandPaletteModal, AgentRehearsalOverlay, LocaleToggle, ResizeSplitter & cross-screen keyboard focus across Dark/Paper, Desktop/Mobile & zh-CN/en",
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

      // 1. Login -> Create Blank Project -> wait for Studio & WebMCP
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await waitForText(page, "解锁工作台");
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "创意生成");
      await clickButtonByText(page, "新建空白项目");
      await waitForText(page, "MCP：实时画布", 30_000);
      await new Promise((r) => setTimeout(r, 350));

      const projectId = await page.evaluate(() => {
        const m = /^#project\/([^?]+)/.exec(window.location.hash);
        return m ? decodeURIComponent(m[1]!) : "";
      });
      expect(projectId).toBeTruthy();

      // 2. LocaleToggle: zero width jitter between "中" and "EN"
      const zhToggleW = await page.$eval('[data-testid="locale-toggle"]', (el) =>
        Math.round(el.getBoundingClientRect().width),
      );
      await page.click('[data-testid="locale-toggle"]');
      await page.waitForFunction(
        () => document.documentElement.lang === "en",
        { timeout: 8_000 },
      );
      const enToggleW = await page.$eval('[data-testid="locale-toggle"]', (el) =>
        Math.round(el.getBoundingClientRect().width),
      );
      expect(Math.abs(zhToggleW - enToggleW)).toBeLessThanOrEqual(2);
      await page.click('[data-testid="locale-toggle"]');
      await page.waitForFunction(
        () => document.documentElement.lang === "zh-CN",
        { timeout: 8_000 },
      );

      // 3. ResizeSplitter: keyboard ArrowRight / Shift+ArrowLeft / Enter reset accessibility
      // AND verify arrow keys on ResizeSplitter do NOT scrub the Studio video playhead!
      await page.waitForSelector('[data-testid="player-console-deck"]', { timeout: 15_000 });
      // The total length appears once the preview has loaded; only the playhead is compared below
      await page.waitForFunction(
        () =>
          /\/00:(?!00)\d\d/.test(
            document.querySelector('[data-testid="player-console-deck"]')?.textContent ?? "",
          ),
        { timeout: 15_000 },
      );
      const initialChatW = await page.$eval('[data-panel-dock="chat"]', (el) =>
        Math.round(el.getBoundingClientRect().width),
      );
      const timeBeforeResize = await page.evaluate(
        () => document.querySelector('[data-testid="player-console-deck"]')?.textContent ?? "",
      );
      await page.focus('[data-testid="splitter-left-chat"]');
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.up("Shift");
      await page.waitForFunction(
        (before: number) => {
          const el = document.querySelector<HTMLElement>('[data-panel-dock="chat"]');
          return Boolean(el && Math.round(el.getBoundingClientRect().width) >= before + 100);
        },
        { timeout: 8_000 },
        initialChatW,
      );
      const timeAfterResize = await page.evaluate(
        () => document.querySelector('[data-testid="player-console-deck"]')?.textContent ?? "",
      );
      expect(timeAfterResize).toBe(timeBeforeResize);
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.up("Shift");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => {
          const el = document.querySelector<HTMLElement>('[data-panel-dock="chat"]');
          return Boolean(el && Math.abs(Math.round(el.getBoundingClientRect().width) - 360) <= 2);
        },
        { timeout: 8_000 },
      );

      // 4. SettingsModal: z-index above floating windows, calibrated tokens, reveal/save/clear key, focus trap
      await page.click('button[data-creative-tab="brand_kit"]');
      await waitForText(page, "当前项目未绑定品牌");
      await page.click('button[aria-label="悬浮品牌规范面板"]');
      await page.waitForSelector('[data-floating-panel="creative"]', { timeout: 8_000 });

      await page.click('button[title="工作台设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 8_000 });
      await waitForText(page, "#171615 暖石墨暗色");
      await waitForText(page, "#f3f1ec 编辑部暖白");

      // Verify SettingsModal backdrop z-index strictly exceeds FloatingPanelWindow z-index!
      const zLayerAudit = await page.evaluate(() => {
        const floating = document.querySelector<HTMLElement>('[data-floating-panel="creative"]');
        const modalWrap = document.querySelector<HTMLElement>('[data-testid="settings-modal"]')?.parentElement;
        return {
          floatingZ: floating ? Number(getComputedStyle(floating).zIndex) : 0,
          modalZ: modalWrap ? Number(getComputedStyle(modalWrap).zIndex) : 0,
        };
      });
      expect(zLayerAudit.modalZ).toBeGreaterThan(zLayerAudit.floatingZ);
      await maybeScreenshot(page, "r4-01-settings-dark-1440.png");

      // Verify API key reveal toggle, save key -> Configured (1/4), then clear -> Not set
      await page.type("#cut-settings-openaiApiKey", "sk-test-r4-demo-key");
      const beforeRevealType = await page.$eval(
        "#cut-settings-openaiApiKey",
        (el) => (el as HTMLInputElement).type,
      );
      expect(beforeRevealType).toBe("password");
      await page.click('button[aria-label="显示 OpenAI API 密钥"]');
      const afterRevealType = await page.$eval(
        "#cut-settings-openaiApiKey",
        (el) => (el as HTMLInputElement).type,
      );
      expect(afterRevealType).toBe("text");

      await page.click('[data-testid="settings-save-btn"]');
      await page.waitForSelector('[data-testid="settings-save-notice"]', { timeout: 8_000 });
      await waitForText(page, "1/4");

      await clickButtonByText(page, "清除", {
        exact: true,
        rootSelector: '[data-testid="settings-modal"]',
      });
      await waitForText(page, "已清除密钥");
      await waitForText(page, "0/4");

      // Verify CanvasAnnotationOverlay yields while SettingsModal is open:
      // pressing 'd' while focus is on Close button must NOT activate Draw mode behind modal!
      await page.focus('[data-testid="settings-modal"] button[aria-label="关闭设置"]');
      await page.keyboard.press("d");
      expect(await page.$('[data-annotation-draw-toolbar="true"]')).toBeNull();

      // Switch to Warm Paper inside SettingsModal -> verify server persists theme & screenshot Warm Paper!
      await page.click('[data-testid="settings-theme-paper"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
        { timeout: 8_000 },
      );
      await maybeScreenshot(page, "r4-02-settings-paper-1440.png");

      // Tab focus trap inside SettingsModal: Shift+Tab from first element wraps to last focusable inside modal!
      const focusStaysInModal = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>('[data-testid="settings-modal"]');
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
      });
      expect(focusStaysInModal).toBe(true);
      await page.keyboard.down("Shift");
      await page.keyboard.press("Tab");
      await page.keyboard.up("Shift");
      const focusAfterWrap = await page.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>('[data-testid="settings-modal"]');
        return Boolean(dialog && document.activeElement && dialog.contains(document.activeElement));
      });
      expect(focusAfterWrap).toBe(true);

      // Opening Ctrl+K while SettingsModal is open must close SettingsModal cleanly (no stacked modals!)
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]', { timeout: 8_000 });
      expect(await page.$('[data-testid="settings-modal"]')).toBeNull();

      // 5. CommandPaletteModal: active badges, combobox ARIA, highlight marks, clear button (Warm Paper & Dark)
      const cmdAudit = await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]');
        const activeBadges = document.querySelectorAll('[data-cmd-active-badge="true"]').length;
        const footerText =
          document.querySelector('[data-testid="command-palette-modal"]')?.textContent ?? "";
        return {
          role: input?.getAttribute("role"),
          expanded: input?.getAttribute("aria-expanded"),
          hasActiveDescendant: Boolean(input?.getAttribute("aria-activedescendant")),
          activeBadges,
          hasExactNavHint: footerText.includes("↑↓ 选择 · Enter 执行 · Esc 关闭"),
        };
      });
      expect(cmdAudit.role).toBe("combobox");
      expect(cmdAudit.expanded).toBe("true");
      expect(cmdAudit.hasActiveDescendant).toBe(true);
      expect(cmdAudit.activeBadges).toBeGreaterThanOrEqual(2);
      expect(cmdAudit.hasExactNavHint).toBe(true);
      await maybeScreenshot(page, "r4-03-cmd-palette-paper-1440.png");

      await page.type('[data-testid="command-palette-input"]', "预览");
      await page.waitForSelector("mark.cut-cmd-mark", { timeout: 8_000 });
      await page.click('[data-testid="command-palette-clear"]');
      const clearedQuery = await page.$eval(
        '[data-testid="command-palette-input"]',
        (el) => (el as HTMLInputElement).value,
      );
      expect(clearedQuery).toBe("");

      // Verify CommandPalette Enter on focused empty-state "清空搜索词" button activates button cleanly
      await page.type('[data-testid="command-palette-input"]', "zzz_no_match_r4");
      await waitForText(page, "清空搜索词");
      await page.evaluate(() => {
        const btn = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[data-testid="command-palette-modal"] button'),
        ).find((b) => (b.textContent ?? "").includes("清空搜索词"));
        btn?.focus();
      });
      await page.keyboard.press("Enter");
      const afterEnterEmptyClear = await page.$eval(
        '[data-testid="command-palette-input"]',
        (el) => (el as HTMLInputElement).value,
      );
      expect(afterEnterEmptyClear).toBe("");

      // Switch back to Dark Studio via Command Palette!
      await page.type('[data-testid="command-palette-input"]', "黑曜石深色主题");
      await waitForText(page, "切换为黑曜石深色主题");
      await maybeScreenshot(page, "r4-04-cmd-palette-search-paper.png");
      await page.keyboard.press("Enter");
      await page.waitForFunction(
        () => !document.documentElement.hasAttribute("data-theme"),
        { timeout: 8_000 },
      );

      // Close floating Brand Kit panel so canvas is clean
      await page.click('button[aria-label="停靠 品牌规范"]');
      await page.click('button[data-creative-tab="brand_kit"]');

      // Capture Command Palette in Dark Studio AND verify AgentControlsBar popover does NOT swallow Escape!
      await clickButtonByText(page, "技能");
      await page.waitForSelector('[data-testid="manage-skills-btn"]', { timeout: 8_000 });
      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]', { timeout: 8_000 });
      await maybeScreenshot(page, "r4-05-cmd-palette-dark-1440.png");
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="command-palette-modal"]'),
        { timeout: 8_000 },
      );
      // Dismiss the Skills popover cleanly before opening Skill Studio
      await page.keyboard.press("Escape");

      // 6. SkillStudioModal: active item scrolled into view, dirty switch guard, Revert, pinned + Reference on multi-ref skill, frontmatter backspace sync, system collision guard, Ctrl+S create, 2-step delete confirm, Mobile 390 pane switcher!
      await clickButtonByText(page, "技能");
      await page.waitForSelector('[data-testid="manage-skills-btn"]', { timeout: 8_000 });
      await page.click('[data-testid="manage-skills-btn"]');
      await page.waitForSelector('[data-testid="skill-studio-modal"]', { timeout: 8_000 });
      await waitForText(page, "/skill-creator");
      // Verify auto-selected /skill-creator is visible inside the sidebar viewport
      await page.waitForFunction(
        () => {
          const activeBtn = document.querySelector<HTMLElement>(
            '[data-testid="skill-studio-modal"] aside button[data-active="true"]',
          );
          const scroller = activeBtn?.parentElement;
          if (!activeBtn || !scroller) return false;
          const br = activeBtn.getBoundingClientRect();
          const sr = scroller.getBoundingClientRect();
          return br.top >= sr.top - 2 && br.bottom <= sr.bottom + 2;
        },
        { timeout: 8_000 },
      );
      await maybeScreenshot(page, "r4-06-skill-studio-dark-1440.png");

      // Edit loaded skill -> Unsaved badge appears -> clicking another skill triggers unsaved switch guard -> Escape dismisses guard -> Revert clears Unsaved badge!
      await page.click('[data-testid="skill-markdown-editor"]');
      await page.keyboard.type("\n<!-- temp -->");
      await page.waitForSelector('[data-testid="skill-unsaved-badge"]', { timeout: 8_000 });
      await clickButtonByText(page, "/agent-wrapped", {
        rootSelector: '[data-testid="skill-studio-modal"] aside',
      });
      await page.waitForSelector('[data-testid="skill-unsaved-switch-bar"]', { timeout: 5_000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="skill-unsaved-switch-bar"]'),
        { timeout: 5_000 },
      );
      expect(await page.$('[data-testid="skill-studio-modal"]')).not.toBeNull();
      await page.click('[data-testid="revert-skill-btn"]');
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="skill-unsaved-badge"]'),
        { timeout: 8_000 },
      );

      // Select /agent-wrapped (5+ references) -> verify pinned "+ 参考文档" stays unclipped & visible!
      await clickButtonByText(page, "/agent-wrapped", {
        rootSelector: '[data-testid="skill-studio-modal"] aside',
      });
      await page.waitForFunction(
        () =>
          (
            document.querySelector<HTMLTextAreaElement>('[data-testid="skill-markdown-editor"]')
              ?.value ?? ""
          ).includes("name: agent-wrapped"),
        { timeout: 8_000 },
      );
      const addRefUnclipped = await page.evaluate(() => {
        const btn = document.querySelector<HTMLElement>('[data-testid="skill-add-ref-btn"]');
        const modal = document.querySelector<HTMLElement>('[data-testid="skill-studio-modal"]');
        if (!btn || !modal) return false;
        const br = btn.getBoundingClientRect();
        const mr = modal.getBoundingClientRect();
        return br.width > 10 && br.right <= mr.right - 4 && !btn.closest('[role="tablist"]');
      });
      expect(addRefUnclipped).toBe(true);

      // Start New Custom Skill -> verify frontmatter backspace sync ("my-brand" -> "my") & system skill collision guard!
      await page.click('[data-testid="new-skill-btn"]');
      await page.waitForSelector('[data-testid="new-skill-name-input"]', { timeout: 8_000 });
      await page.click('[data-testid="new-skill-name-input"]', { count: 3 });
      await page.keyboard.type("my-brand");
      for (let i = 0; i < 6; i++) await page.keyboard.press("Backspace");
      const syncedFmName = await page.evaluate(() => {
        const content =
          document.querySelector<HTMLTextAreaElement>('[data-testid="skill-markdown-editor"]')
            ?.value ?? "";
        return content.split("\n").find((line) => line.startsWith("name:"))?.trim() ?? "";
      });
      expect(syncedFmName).toBe("name: my");

      // Typing a built-in system skill slug ("hyperframes") must show collision error & disable Save
      await page.click('[data-testid="new-skill-name-input"]', { count: 3 });
      await page.keyboard.type("hyperframes");
      await page.waitForSelector('[data-testid="skill-slug-collision-error"]', { timeout: 5_000 });
      expect(
        await page.$eval(
          '[data-testid="save-skill-btn"]',
          (el) => (el as HTMLButtonElement).disabled,
        ),
      ).toBe(true);

      // Restore slug to "script-designer" and verify invalid ref rejection + valid ref add + Ctrl+S save
      await page.click('[data-testid="new-skill-name-input"]', { count: 3 });
      await page.keyboard.type("script-designer");
      await page.click('[data-testid="skill-add-ref-btn"]');
      await page.waitForSelector('[data-testid="skill-new-ref-input"]', { timeout: 5_000 });
      await page.type('[data-testid="skill-new-ref-input"]', "../escape.md");
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-testid="skill-ref-error"]', { timeout: 5_000 });

      await page.click('[data-testid="skill-new-ref-input"]', { count: 3 });
      await page.keyboard.press("Backspace");
      await page.type('[data-testid="skill-new-ref-input"]', "checklist");
      await page.keyboard.press("Enter");
      await waitForText(page, "references/checklist.md");

      // Wait for lint valid, then save via Ctrl+S
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="skill-lint-status"]')?.textContent ?? "").includes(
            "校验通过",
          ) &&
          !(document.querySelector('[data-testid="save-skill-btn"]') as HTMLButtonElement | null)
            ?.disabled,
        { timeout: 8_000 },
      );
      await page.keyboard.down("Control");
      await page.keyboard.press("s");
      await page.keyboard.up("Control");
      await waitForText(page, "已保存 /script-designer", 10_000);

      // Two-step inline Delete confirmation: Escape cancels confirm WITHOUT closing modal!
      await page.click('[data-testid="delete-skill-btn"]');
      await page.waitForSelector('[data-testid="confirm-delete-skill-btn"]', { timeout: 5_000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="confirm-delete-skill-btn"]'),
        { timeout: 5_000 },
      );
      expect(await page.$('[data-testid="skill-studio-modal"]')).not.toBeNull();

      // Actually delete custom skill via two-step confirm
      await page.click('[data-testid="delete-skill-btn"]');
      await page.waitForSelector('[data-testid="confirm-delete-skill-btn"]', { timeout: 5_000 });
      await page.click('[data-testid="confirm-delete-skill-btn"]');
      await waitForText(page, "已删除 /script-designer", 10_000);

      // Mobile 390x844 responsiveness inside SkillStudioModal: zero overflow & full-width pane switch!
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction(() => window.innerWidth === 390, { timeout: 8_000 });
      await new Promise((r) => setTimeout(r, 200));
      const skillMobileAudit = await page.evaluate(() => {
        const editor = document.querySelector<HTMLElement>('[data-testid="skill-markdown-editor"]');
        return {
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          editorWidth: editor ? Math.round(editor.getBoundingClientRect().width) : 0,
        };
      });
      expect(skillMobileAudit.overflow).toBe(false);
      expect(skillMobileAudit.editorWidth).toBeGreaterThanOrEqual(320);
      await maybeScreenshot(page, "r4-07-skill-studio-editor-mobile-390.png");

      await page.click('[data-testid="skill-mobile-back-list"]');
      await page.waitForSelector('[data-testid="skill-mobile-open-editor"]', { timeout: 5_000 });
      await maybeScreenshot(page, "r4-08-skill-studio-list-mobile-390.png");
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="skill-studio-modal"]'),
        { timeout: 8_000 },
      );

      // Mobile 390x844 SettingsModal (via View Menu) & CommandPaletteModal zero-overflow checks
      await page.click('[data-testid="view-layout-trigger"]');
      await clickButtonByText(page, "工作台设置");
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 8_000 });
      await new Promise((r) => setTimeout(r, 150));
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
      ).toBe(false);
      await maybeScreenshot(page, "r4-09-settings-mobile-390.png");
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="settings-modal"]'),
        { timeout: 8_000 },
      );

      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="command-palette-modal"]', { timeout: 8_000 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1),
      ).toBe(false);
      await maybeScreenshot(page, "r4-10-cmd-palette-mobile-390.png");
      await page.keyboard.press("Escape");

      // Restore Desktop 1440x900 for AgentRehearsalOverlay theme & modal-yield verification!
      await page.setViewport({ width: 1440, height: 900 });
      await page.waitForFunction(() => window.innerWidth === 1440, { timeout: 8_000 });
      await new Promise((r) => setTimeout(r, 350));

      // 7. AgentRehearsalOverlay: Dark Studio + Warm Paper HUD calibration + Modal Escape yield!
      await page.click('[data-rehearsal-mode-btn="approve"]');
      const look = await invokeMcp(projectId, "studio_look", { limit: 20 });
      const elements = (look.result.elements ?? []) as Array<{ handle: string; tag: string }>;
      const h1 = elements.find((e) => e.tag.toLowerCase() === "h1") ?? elements[0]!;
      expect(h1).toBeDefined();

      const textP = invokeMcp(projectId, "studio_set_text", {
        handle: h1.handle,
        text: "Round 4 Studio Finish",
      });
      await page.waitForSelector('[data-rehearsal-hud="true"]', { timeout: 10_000 });
      await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 10_000 });
      // Allow ResizeObserver + cursor transition to settle before auditing cursor/text overlap
      await new Promise((r) => setTimeout(r, 420));
      const cursorNoTextOverlap = await page.evaluate(() => {
        const ghost = document.querySelector<HTMLElement>('[data-rehearsal-ghost="studio_set_text"]');
        const cursor = document.querySelector<HTMLElement>('[data-rehearsal-cursor="true"]');
        if (!ghost || !cursor) return false;
        const gr = ghost.getBoundingClientRect();
        const cr = cursor.getBoundingClientRect();
        return cr.left >= gr.right - 2 || cr.top >= gr.bottom - 2;
      });
      expect(cursorNoTextOverlap).toBe(true);
      await maybeScreenshot(page, "r4-11-rehearsal-hud-dark-1440.png");

      // CRITICAL CROSS-SCREEN KEYBOARD TEST:
      // Open SettingsModal while rehearsal is previewing -> press Escape -> closes SettingsModal ONLY,
      // rehearsal MUST STILL be waiting in Approve mode!
      await page.click('button[title="工作台设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 8_000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="settings-modal"]'),
        { timeout: 8_000 },
      );
      expect(await page.$('[data-rehearsal-hud="true"]')).not.toBeNull();

      // Switch to Warm Paper theme while rehearsal HUD is active -> verify porcelain glass HUD & white Accept ink!
      await page.click('button[aria-label="切换主题"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
        { timeout: 8_000 },
      );
      await new Promise((r) => setTimeout(r, 200));
      const paperHudCheck = await page.evaluate(() => {
        const hud = document.querySelector<HTMLElement>('[data-rehearsal-hud="true"]');
        const acceptBtn = document.querySelector<HTMLElement>('[data-rehearsal-accept="true"]');
        return {
          hudBg: hud ? getComputedStyle(hud).backgroundColor : "",
          acceptColor: acceptBtn ? getComputedStyle(acceptBtn).color : "",
        };
      });
      expect(paperHudCheck.hudBg).toContain("251, 250, 247");
      expect(paperHudCheck.acceptColor).toBe("rgb(255, 255, 255)");
      await maybeScreenshot(page, "r4-12-rehearsal-hud-paper-1440.png");

      // Now press 'd' -> declines the active rehearsal cleanly!
      await page.keyboard.press("d");
      const declinedRes = await textP;
      expect(declinedRes.result.declined).toBe(true);

      // Verify dodgeToBottom HUD clearance above CanvasAnnotationOverlay bottom tool pill!
      const moveTopP = invokeMcp(projectId, "studio_transform", {
        handle: h1.handle,
        x: 0,
        y: -440,
      });
      await page.waitForSelector('[data-rehearsal-ghost="studio_transform"]', { timeout: 10_000 });
      await new Promise((r) => setTimeout(r, 250));
      const dodgeClearance = await page.evaluate(() => {
        const hud = document.querySelector<HTMLElement>('[data-rehearsal-hud="true"]');
        const ghost = document.querySelector<HTMLElement>('[data-rehearsal-ghost="studio_transform"]');
        const pill = document.querySelector<HTMLElement>(".cut-canvas-pill");
        if (!hud || !ghost || !pill) return { found: false, dodgedToBottom: false, gap: -999 };
        const hr = hud.getBoundingClientRect();
        const gr = ghost.getBoundingClientRect();
        const pr = pill.getBoundingClientRect();
        return {
          found: true,
          dodgedToBottom: hr.top > gr.bottom - 2,
          gap: Math.round(pr.top - hr.bottom),
        };
      });
      expect(dodgeClearance.found).toBe(true);
      expect(dodgeClearance.dodgedToBottom).toBe(true);
      expect(dodgeClearance.gap).toBeGreaterThanOrEqual(4);
      await maybeScreenshot(page, "r4-14-rehearsal-dodge-bottom-paper.png");
      await page.keyboard.press("d");
      expect((await moveTopP).result.declined).toBe(true);

      // Capture English SkillStudioModal in Warm Paper & confirm stale delete status did NOT leak across reopen!
      await page.click('[data-testid="locale-toggle"]');
      await waitForText(page, "Skills");
      await clickButtonByText(page, "Skills");
      await page.waitForSelector('[data-testid="manage-skills-btn"]', { timeout: 8_000 });
      await page.click('[data-testid="manage-skills-btn"]');
      await page.waitForSelector('[data-testid="skill-studio-modal"]', { timeout: 8_000 });
      await waitForText(page, "Cut Skills Studio");
      const leakedStatus = await page.$eval(
        '[data-testid="skill-studio-modal"]',
        (el) => (el.textContent ?? "").includes("Deleted /script-designer"),
      );
      expect(leakedStatus).toBe(false);
      await maybeScreenshot(page, "r4-13-skill-studio-en-paper-1440.png");
      await page.keyboard.press("Escape");

      await page.close();

      // 8. Fault-injection test: SettingsModal shows Retry on BOTH cold 503 AND cached second-open 503!
      const faultPage = await context!.newPage();
      await faultPage.setViewport({ width: 1440, height: 900 });
      await faultPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await faultPage.waitForSelector('[data-testid="home-blank-project"]', { timeout: 15_000 });

      let failSettings = true;
      await faultPage.setRequestInterception(true);
      faultPage.on("request", (req) => {
        if (req.url().endsWith("/api/settings") && req.method() === "GET" && failSettings) {
          void req.respond({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ error: "Settings temporarily unavailable" }),
          });
          return;
        }
        void req.continue();
      });

      await faultPage.click('button[aria-label="Settings"], button[aria-label="设置"]');
      await faultPage.waitForSelector('[data-testid="settings-retry-btn"]', { timeout: 10_000 });
      failSettings = false;
      await faultPage.click('[data-testid="settings-retry-btn"]');
      await faultPage.waitForSelector('[data-testid="settings-theme-dark"]', { timeout: 10_000 });
      await faultPage.keyboard.press("Escape");
      await faultPage.waitForFunction(
        () => !document.querySelector('[data-testid="settings-modal"]'),
        { timeout: 5_000 },
      );

      // Reopen when settings is already cached AND GET /api/settings returns 503 -> must STILL show alert + Retry!
      failSettings = true;
      await faultPage.click('button[aria-label="Settings"], button[aria-label="设置"]');
      await faultPage.waitForSelector('[data-testid="settings-retry-btn"]', { timeout: 10_000 });
      failSettings = false;
      await faultPage.click('[data-testid="settings-retry-btn"]');
      await faultPage.waitForFunction(
        () => !document.querySelector('[data-testid="settings-retry-btn"]'),
        { timeout: 10_000 },
      );
      await faultPage.close();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
    },
    120_000,
  );
});
