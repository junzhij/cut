import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";
const SCREENSHOT_DIR = process.env.CUT_APP_AGENT_SCREENSHOTS || "";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

function makeSyntheticMp4(
  outPath: string,
  sourceExpr = "testsrc=duration=1.5:size=360x640:rate=24",
): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      sourceExpr,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      outPath,
    ],
    { stdio: "pipe" },
  );
  if (res.status !== 0 || !existsSync(outPath)) {
    throw new Error(`ffmpeg failed for ${outPath}: ${res.stderr?.toString("utf8")}`);
  }
}

async function waitForText(page: Page, text: string, timeout = 25_000): Promise<void> {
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

async function assertNoHorizontalOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
  }));
  expect(
    metrics.docScrollWidth <= metrics.innerWidth + 1,
    `[${label}] documentElement.scrollWidth (${metrics.docScrollWidth}) exceeded innerWidth (${metrics.innerWidth})`,
  ).toBe(true);
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
}

describe("Application-Level Producer Agent Full-Site Fusion E2E (Real Chromium across Dark / Paper / Mobile 390×844)", () => {
  let rootDir = "";
  let tokenFilePath = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  let prevFsRoots: string | undefined;
  let prevEnableSandbox: string | undefined;
  const token = "app-agent-fusion-e2e-master-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-app-agent-fusion-e2e-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    prevEnableSandbox = process.env.CUT_ENABLE_SANDBOX;
    process.env.CUT_FS_ROOTS = [homedir(), rootDir].join(delimiter);
    process.env.CUT_ENABLE_SANDBOX = "1";

    tokenFilePath = join(rootDir, "auth.token");
    writeFileSync(tokenFilePath, `${token}\n`, { mode: 0o600 });

    const stagingDir = join(rootDir, "seed-media");
    mkdirSync(stagingDir, { recursive: true });
    const seedVideo1 = join(stagingDir, "hero-neon-grid.mp4");
    const seedVideo2 = join(stagingDir, "vertical-transition.mp4");
    const seedImage3 = join(stagingDir, "keynote-backdrop.png");
    makeSyntheticMp4(seedVideo1, "testsrc=duration=1.5:size=640x360:rate=24");
    makeSyntheticMp4(seedVideo2, "testsrc=duration=1.5:size=360x640:rate=24");
    writeFileSync(seedImage3, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: join(rootDir, "cut.db"),
      tokenFilePath,
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      brandKitsDir: join(rootDir, "brand-kits"),
      libraryDir: join(rootDir, "global-library"),
      historyRoot: join(rootDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
      webDistDir: "/mnt/data/home/junzhi/cut/packages/web/dist",
    });
    baseUrl = server.origin;

    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // Seed deterministic Sandbox App Producer Session + 1 baseline project + 1 library folder + 3 uncategorized assets + 1 brand kit
    await fetch(`${baseUrl}/api/cut/app/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        title: "总制片会话",
        agentId: "sandbox",
      }),
    });

    await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "既有品牌宣传片",
        mode: "blank",
        aspectRatio: "16:9",
        duration: 10,
      }),
    });

    await fetch(`${baseUrl}/api/brand-kits`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        source: "blank",
        name: "极光视觉规范",
        locale: "zh-CN",
      }),
    });

    await fetch(`${baseUrl}/internal/mcp/app/invoke`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        toolName: "library_manage_folder",
        args: {
          action: "create",
          name: "产品镜头素材",
          description: "跨项目可复用的核心镜头组",
        },
      }),
    });

    await fetch(`${baseUrl}/internal/mcp/app/invoke`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        toolName: "library_ingest_files",
        args: {
          paths: [seedVideo1, seedVideo2, seedImage3],
        },
      }),
    });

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
  }, 90_000);

  afterAll(async () => {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    if (prevFsRoots === undefined) delete process.env.CUT_FS_ROOTS;
    else process.env.CUT_FS_ROOTS = prevFsRoots;
    if (prevEnableSandbox === undefined) delete process.env.CUT_ENABLE_SANDBOX;
    else process.env.CUT_ENABLE_SANDBOX = prevEnableSandbox;
    if (rootDir && existsSync(rootDir)) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it(
    "fuses App Producer Agent seamlessly across Home, Global Library Modal (with live SSE + Turn Undo), Brand Kit Modal, Studio Workspace dual-WS switcher, Dark/Paper themes, and Mobile 390×844",
    async () => {
      await context!.overridePermissions(baseUrl, ["clipboard-read", "clipboard-write"]);
      const page = await context!.newPage();
      await page.setViewport({ width: 1440, height: 900 });

      page.on("console", (msg) => {
        if (msg.type() === "error") {
          const txt = msg.text();
          if (!txt.includes("401 (Unauthorized)")) {
            consoleErrors.push(txt);
          }
        }
      });
      page.on("pageerror", (err) => pageErrors.push(String(err)));
      page.on("response", (res) => {
        if (res.status() >= 500) server5xx.push(`${res.status()} ${res.url()}`);
      });

      // ── 1. Unlock Home (zh-CN Dark 1440×900) & Verify Right Producer Sidebar ──
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "开始新的视频工程");

      // Toggle dockable right Producer sidebar while quick-form Creation Deck remains active
      await page.waitForSelector('[data-testid="home-producer-toggle-btn"]', { timeout: 10_000 });
      await page.click('[data-testid="home-producer-toggle-btn"]');
      await page.waitForSelector('[data-testid="home-producer-sidebar"]', { timeout: 10_000 });
      await waitForText(page, "物理零删除");
      await maybeScreenshot(page, "01_home_producer_sidebar_dark.png");

      // Switch Creation Deck to 4th tab: 总制片对话
      await page.click('[data-testid="home-mode-producer"]');
      await page.waitForSelector('[data-testid="home-producer-deck"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="home-producer-starters"]', { timeout: 10_000 });

      // ── 2. Verify Global `@` Entity Autocomplete (Projects / Folders / Assets / Brands) & `#` Workflows ──
      const deckTextareaSel = '[data-testid="home-producer-deck-pane"] textarea';
      await page.waitForSelector(deckTextareaSel, { timeout: 10_000 });
      await page.click(deckTextareaSel);
      await page.type(deckTextareaSel, "@");
      await page.waitForSelector('[data-testid="composer-autocomplete"]', { timeout: 10_000 });
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="composer-autocomplete"]');
          const txt = el?.textContent ?? "";
          return txt.includes("产品镜头素材") && txt.includes("hero-neon-grid");
        },
        { timeout: 10_000 },
      );

      const atPopupText = await page.$eval(
        '[data-testid="composer-autocomplete"]',
        (el) => el.textContent ?? "",
      );
      expect(atPopupText).toContain("既有品牌宣传片");
      expect(atPopupText).toContain("产品镜头素材");
      expect(atPopupText).toContain("hero-neon-grid");
      expect(atPopupText).toContain("极光视觉规范");
      await maybeScreenshot(page, "02_home_producer_global_at_menu_dark.png");

      // Clear `@` and test `#` app workflow tools autocomplete
      await page.keyboard.press("Backspace");
      await page.type(deckTextareaSel, "#");
      await page.waitForSelector('[data-testid="composer-autocomplete"]', { timeout: 10_000 });
      const hashPopupText = await page.$eval(
        '[data-testid="composer-autocomplete"]',
        (el) => el.textContent ?? "",
      );
      expect(hashPopupText).toContain("matrix-suite");
      expect(hashPopupText).toContain("library-curate");
      await page.keyboard.press("Backspace");

      // ── 3. Execute 1→N Multi-Aspect Deliverable Suite (16:9 + 9:16) & Verify Matrix Cards + Live SSE Grid ──
      await page.click('[data-producer-starter="matrix-suite"]');
      await page.waitForFunction(
        (sel: string) => {
          const el = document.querySelector<HTMLTextAreaElement>(sel);
          return Boolean(el && el.value.includes("16:9") && el.value.includes("9:16"));
        },
        { timeout: 10_000 },
        deckTextareaSel,
      );
      await page.click(
        '[data-testid="home-producer-deck-pane"] [data-testid="composer-send-btn"]',
      );

      await page.waitForSelector('[data-testid="matrix-deliverable-group"]', {
        timeout: 30_000,
      });
      await page.waitForSelector('[data-testid="app-turn-summary-card"]', {
        timeout: 30_000,
      });

      // Wait until both 16:9 & 9:16 dispatched child project tasks finish ("已完成")
      await page.waitForFunction(
        () => {
          const group = document.querySelector('[data-testid="matrix-deliverable-group"]');
          if (!group) return false;
          const txt = group.textContent ?? "";
          return txt.includes("16:9") && txt.includes("9:16") && txt.includes("已完成 2/2");
        },
        { timeout: 35_000 },
      );

      // Verify Home project count updated live via SSE from 1 -> 3!
      await page.waitForFunction(
        () => {
          const badge = document.querySelector('[data-testid="home-projects-count"]');
          return (badge?.textContent ?? "").trim() === "3";
        },
        { timeout: 15_000 },
      );
      // Scroll matrix-deliverable-group into view inside the Producer thread so both 16:9 & 9:16 cards are framed cleanly
      await page.evaluate(() => {
        document
          .querySelector('[data-testid="matrix-deliverable-group"]')
          ?.scrollIntoView({ block: "start" });
      });
      await new Promise((r) => setTimeout(r, 120));
      await maybeScreenshot(page, "03_home_producer_matrix_suite_dark.png");

      // Switch to Warm Paper theme (1440×900) and wait for 150ms CSS color transitions to settle
      await page.click('button[aria-label="切换主题"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
      );
      await new Promise((r) => setTimeout(r, 240));
      await maybeScreenshot(page, "04_home_producer_matrix_suite_paper.png");

      // Switch back to Dark theme
      await page.click('button[aria-label="切换主题"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") !== "paper",
      );
      await new Promise((r) => setTimeout(r, 200));

      // ── 4. Global Asset Library Modal: Multi-Select -> One-Click AI Organize -> Live SSE Grid -> One-Click Turn Undo ──
      await page.click('[data-testid="home-global-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 15_000 });

      // Expand Library Health banner & verify AI quick action buttons exist
      await page.waitForSelector('[data-testid="library-health-btn"]', { timeout: 10_000 });
      await page.click('[data-testid="library-health-btn"]');
      await page.waitForSelector('[data-testid="library-ai-curate-uncategorized"]', {
        timeout: 10_000,
      });
      await page.waitForSelector('[data-testid="library-ai-enrich-descriptions"]', {
        timeout: 10_000,
      });

      // Multi-select 2 uncategorized assets and click `AI 智能整理选中项 (2)`
      await page.click('[data-testid="library-grid-batch-btn"]');
      await page.waitForSelector('[data-testid="library-batch-bar"]', { timeout: 10_000 });

      const selectedTwoIds = await page.evaluate(() => {
        const cards = Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid^="library-item-card-"]'),
        ).slice(0, 2);
        const ids: string[] = [];
        for (const c of cards) {
          const attr = c.getAttribute("data-testid") ?? "";
          ids.push(attr.replace("library-item-card-", ""));
          c.click();
        }
        return ids;
      });
      expect(selectedTwoIds).toHaveLength(2);

      await page.waitForSelector('[data-testid="library-batch-ai-organize-btn"]', {
        timeout: 10_000,
      });
      await page.click('[data-testid="library-batch-ai-organize-btn"]');

      // Embedded AI companion sidebar expands automatically with Active View Context pill
      await page.waitForSelector('[data-testid="library-ai-sidebar"]', { timeout: 10_000 });
      await page.waitForSelector(
        '[data-testid="library-ai-sidebar"] [data-testid="app-view-context-pill"]',
        { timeout: 10_000 },
      );

      // Wait for live SSE gallery refresh showing `#AI整理` tags AND `[回退此轮操作]` button in companion thread
      await page.waitForFunction(
        () => {
          const modal = document.querySelector('[data-testid="global-library-modal"]');
          const sidebar = document.querySelector('[data-testid="library-ai-sidebar"]');
          if (!modal || !sidebar) return false;
          const undoBtns = sidebar.querySelectorAll('[data-testid="app-turn-undo-btn"]');
          const tagEls = modal.querySelectorAll('[data-testid="library-card-tags"]');
          const hasAiTag = Array.from(tagEls).some((el) =>
            (el.textContent ?? "").includes("#AI整理"),
          );
          return undoBtns.length > 0 && hasAiTag;
        },
        { timeout: 30_000 },
      );
      await maybeScreenshot(page, "05_library_ai_companion_curated_dark.png");

      // Check Warm Paper theme inside Library Modal with AI Companion open (wait 240ms for 150ms CSS transitions)
      await page.evaluate(() => {
        document.documentElement.setAttribute("data-theme", "paper");
      });
      await new Promise((r) => setTimeout(r, 240));
      await maybeScreenshot(page, "06_library_ai_companion_paper.png");
      await page.evaluate(() => {
        document.documentElement.removeAttribute("data-theme");
      });
      await new Promise((r) => setTimeout(r, 200));

      // Click `↩ 回退此轮操作` inside the embedded AI Companion sidebar and verify live SSE gallery rollback!
      await page.evaluate(() => {
        const sidebar = document.querySelector('[data-testid="library-ai-sidebar"]');
        const undoBtns = sidebar?.querySelectorAll<HTMLButtonElement>(
          '[data-testid="app-turn-undo-btn"]',
        );
        const latestUndo = undoBtns ? undoBtns[undoBtns.length - 1] : null;
        if (!latestUndo) throw new Error("app-turn-undo-btn not found");
        latestUndo.click();
      });

      await page.waitForFunction(
        () => {
          const modal = document.querySelector('[data-testid="global-library-modal"]');
          const sidebar = document.querySelector('[data-testid="library-ai-sidebar"]');
          if (!modal || !sidebar) return false;
          const rolledBackVisible = (sidebar.textContent ?? "").includes("已回退此轮可逆变更");
          const tagEls = modal.querySelectorAll('[data-testid="library-card-tags"]');
          const stillHasAiTag = Array.from(tagEls).some((el) =>
            (el.textContent ?? "").includes("#AI整理"),
          );
          return rolledBackVisible && !stillHasAiTag;
        },
        { timeout: 25_000 },
      );
      await maybeScreenshot(page, "07_library_ai_companion_undone_dark.png");

      // Close Library Modal
      await page.click('[data-testid="library-close-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', {
        hidden: true,
        timeout: 10_000,
      });

      // ── 5. Brand Kit Studio Modal: Embedded AI Companion & Live Specimen Sync ──
      await page.click('[data-testid="home-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 15_000 });
      await page.waitForSelector('[data-testid="brand-ai-generate-btn"]', { timeout: 10_000 });
      await page.click('[data-testid="brand-ai-generate-btn"]');
      await page.waitForSelector('[data-testid="brand-ai-sidebar"]', { timeout: 10_000 });

      const brandTextareaSel = '[data-testid="brand-ai-sidebar"] textarea';
      await page.waitForSelector(brandTextareaSel, { timeout: 10_000 });
      await page.waitForFunction(
        (sel: string) => {
          const el = document.querySelector<HTMLTextAreaElement>(sel);
          return Boolean(el && el.value.length > 0);
        },
        { timeout: 10_000 },
        brandTextareaSel,
      );
      await page.click(brandTextareaSel);
      await page.type(brandTextareaSel, " 将强调色改为琥珀橙 #f59e0b");
      await page.click('[data-testid="brand-ai-sidebar"] [data-testid="composer-send-btn"]');

      // Wait for live SSE specimen update to v2 with #f59e0b
      await page.waitForFunction(
        () => {
          const modal = document.querySelector('[data-testid="brand-kit-studio-modal"]');
          const ver = document.querySelector('[data-testid="brand-studio-version-badge"]');
          if (!modal || !ver) return false;
          return (
            (ver.textContent ?? "").trim() === "v2" &&
            (modal.textContent ?? "").toLowerCase().includes("#f59e0b")
          );
        },
        { timeout: 25_000 },
      );
      await maybeScreenshot(page, "08_brand_studio_ai_companion_dark.png");

      await page.click('button[aria-label="关闭品牌库工作坊"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', {
        hidden: true,
        timeout: 10_000,
      });

      // ── 6. Navigate into Project Studio Workspace (`#project/:id`): Dual-Session Keep-Alive & `[🎬 当前项目 | 🌐 全局统筹]` + `⌘J` ──
      await page.evaluate(() => {
        const openBtn = document.querySelector<HTMLButtonElement>(
          '[data-testid^="dispatched-open-project-"]',
        );
        if (!openBtn) throw new Error("Dispatched project open button not found");
        openBtn.click();
      });

      await page.waitForSelector('[data-cut-workspace="true"]', { timeout: 25_000 });
      await page.waitForSelector('[data-testid="studio-chat-scope-switcher"]', {
        timeout: 15_000,
      });

      // Confirm there is strictly ONE chat dock (zero second chat column clutter)
      const chatDockCount = await page.$$eval('[data-panel-dock="chat"]', (els) => els.length);
      expect(chatDockCount).toBe(1);

      // Press Ctrl+J to toggle from `当前项目` to `全局统筹` in-place
      await page.keyboard.down("Control");
      await page.keyboard.press("KeyJ");
      await page.keyboard.up("Control");

      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="studio-scope-tab-app"]')
            ?.getAttribute("data-active") === "true",
        { timeout: 10_000 },
      );

      // Verify full App Producer history (MatrixDeliverableGroup + Turn Summary + Active Project View Context pill) stayed alive!
      await page.waitForSelector('[data-testid="matrix-deliverable-group"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="app-view-context-pill"]', { timeout: 10_000 });
      const studioPillText = await page.$eval(
        '[data-testid="app-view-context-pill"]',
        (el) => el.textContent ?? "",
      );
      expect(studioPillText).toContain("所处工程");
      await maybeScreenshot(page, "09_studio_workspace_global_scope_dark.png");

      // Verify Warm Paper theme in Studio Workspace Global Scope
      await page.click('button[aria-label="切换主题"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
      );
      await new Promise((r) => setTimeout(r, 240));
      await maybeScreenshot(page, "10_studio_workspace_global_scope_paper.png");
      await page.click('button[aria-label="切换主题"]');
      await page.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") !== "paper",
      );
      await new Promise((r) => setTimeout(r, 200));

      // ── 6b. Mention-only `#workspace-audit` submission (empty textarea + attached workflow pill) ──
      const studioTextareaSel = '[data-panel-dock="chat"] textarea';
      await page.click(studioTextareaSel);
      await page.type(studioTextareaSel, "#workspace-audit");
      await page.waitForSelector('[data-testid="composer-autocomplete"]', { timeout: 10_000 });
      await page.keyboard.press("Enter"); // picks #workspace-audit into mentions, leaving textarea === ""
      await page.waitForFunction(
        () => {
          const sendBtn = document.querySelector<HTMLButtonElement>(
            '[data-panel-dock="chat"] [data-testid="composer-send-btn"]',
          );
          return Boolean(sendBtn && !sendBtn.disabled);
        },
        { timeout: 5_000 },
      );
      await page.click('[data-panel-dock="chat"] [data-testid="composer-send-btn"]');
      await waitForText(page, "全站工程盘点", 25_000);

      // ── 6c. Child Subtask `waiting_permission` Inline Approval directly inside DispatchedTaskCard (`StudioWorkspace` -> `全局统筹`) ──
      // Put App Producer session into `ask` permission mode via API so newly dispatched child session inherits `ask` mode,
      // while triggers with `render` or `ask` pause inline inside DispatchedTaskCard
      const appSessionsListRes = await fetch(`${baseUrl}/api/cut/app/sessions`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const appSessionsJson = (await appSessionsListRes.json()) as {
        sessions: Array<{ id: string }>;
      };
      const activeAppSessId = appSessionsJson.sessions[0]!.id;

      // Trigger a single project creation + dispatch whose prompt contains `render` so the child project session pauses in `waiting_permission`
      await page.click(studioTextareaSel);
      await page.type(
        studioTextareaSel,
        "新建一个 16:9 项目「权限审批联调片」并派发制作（包含 render 预检确认）",
      );
      await page.click('[data-panel-dock="chat"] [data-testid="composer-send-btn"]');

      // First approve the App Producer's own high-risk prompt permission card (`允许本次`)
      await clickButtonByText(page, "允许本次");

      // Wait for the child DispatchedTaskCard to enter `waiting_permission` with localized Chinese prompt
      await page.waitForSelector('[data-testid^="subtask-permission-banner-"]', {
        timeout: 25_000,
      });
      const permBannerText = await page.$eval(
        '[data-testid^="subtask-permission-banner-"]',
        (el) => el.textContent ?? "",
      );
      expect(permBannerText).toContain("子项目请求执行");
      expect(permBannerText).toContain("确认执行提示词请求的高风险操作");
      await page.evaluate(() => {
        document
          .querySelector('[data-testid^="subtask-permission-banner-"]')
          ?.closest('[data-testid^="dispatched-subtask-card-"]')
          ?.scrollIntoView({ block: "center" });
      });
      await new Promise((r) => setTimeout(r, 100));
      await maybeScreenshot(page, "15_studio_subtask_inline_permission_dark.png");

      // Click `允许本次` directly inside DispatchedTaskCard and wait for child card to reach `制作完成`
      await page.click('[data-testid="subtask-perm-allow-once"]');
      await page.waitForFunction(
        () => {
          const banners = document.querySelectorAll('[data-testid^="subtask-permission-banner-"]');
          if (banners.length > 0) return false;
          const cards = Array.from(
            document.querySelectorAll('[data-testid^="dispatched-subtask-card-"]'),
          );
          return cards.some(
            (c) =>
              (c.textContent ?? "").includes("权限审批联调片") &&
              c.getAttribute("data-subtask-status") === "completed",
          );
        },
        { timeout: 25_000 },
      );
      void activeAppSessId;

      // ── 6d. Verify Pop-out Standalone Chat Window (`?standalone=chat`) supports `[当前项目 | 全局统筹]` Switcher ──
      const baseProjectHash = await page.evaluate(() => window.location.hash.split("?")[0] ?? "");
      const standalonePage = await context!.newPage();
      await standalonePage.setViewport({ width: 440, height: 720 });
      await standalonePage.goto(`${baseUrl}/${baseProjectHash}?standalone=chat`, {
        waitUntil: "domcontentloaded",
      });
      await standalonePage.waitForSelector('[data-testid="standalone-chat-scope-switcher"]', {
        timeout: 15_000,
      });
      await standalonePage.click('[data-testid="standalone-scope-tab-app"]');
      await standalonePage.waitForSelector('[data-testid="matrix-deliverable-group"]', {
        timeout: 15_000,
      });
      await assertNoHorizontalOverflow(standalonePage, "Standalone Pop-out Chat Global Scope");
      await standalonePage.close();

      // Switch back to `当前项目` and verify project director thread is intact
      await page.click('[data-testid="studio-scope-tab-project"]');
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="studio-scope-tab-project"]')
            ?.getAttribute("data-active") === "true",
        { timeout: 10_000 },
      );

      // ── 7. Mobile 390×844 Zero Horizontal Overflow Verification across All 4 Surfaces ──
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 250));

      // 7a. Studio Workspace Mobile Drawer + Global App Scope
      await page.click('[data-testid="workspace-toggle-sidebar-btn"]');
      await page.waitForSelector('[data-testid="studio-chat-scope-switcher"]', {
        timeout: 10_000,
      });
      await page.click('[data-testid="studio-scope-tab-app"]');
      await assertNoHorizontalOverflow(page, "Mobile 390x844 Studio Workspace Global Scope");
      await maybeScreenshot(page, "14_mobile_studio_global_scope_390x844.png");

      // Navigate back to Home on 390×844
      await page.click('button[title="返回首页"]');
      await waitForText(page, "开始新的视频工程");
      await page.waitForSelector('[data-testid="home-producer-deck"]', { timeout: 10_000 });
      await assertNoHorizontalOverflow(page, "Mobile 390x844 Home Producer Mode");
      await maybeScreenshot(page, "11_mobile_home_producer_390x844.png");

      // 7b. Library Modal Mobile AI Tab on 390×844
      await page.click('[data-testid="home-global-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await page.click('[data-testid="library-mobile-tab-ai"]');
      await page.waitForSelector('[data-testid="library-ai-sidebar"]', { timeout: 10_000 });
      await assertNoHorizontalOverflow(page, "Mobile 390x844 Library Modal AI Tab");
      await maybeScreenshot(page, "12_mobile_library_ai_tab_390x844.png");
      await page.click('[data-testid="library-close-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', {
        hidden: true,
        timeout: 10_000,
      });

      // 7c. Brand Kit Modal Mobile AI Tab on 390×844
      await page.click('[data-testid="home-brand-library-btn"]');
      await page.waitForSelector('[data-testid="brand-kit-studio-modal"]', { timeout: 10_000 });
      await page.click('[data-testid="brand-mobile-tab-ai"]');
      await page.waitForSelector('[data-testid="brand-ai-sidebar"]', { timeout: 10_000 });
      await assertNoHorizontalOverflow(page, "Mobile 390x844 Brand Modal AI Tab");
      await maybeScreenshot(page, "13_mobile_brand_ai_tab_390x844.png");
      await page.click('button[aria-label="关闭品牌库工作坊"]');

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);

      await page.close();
    },
    180_000,
  );
});
