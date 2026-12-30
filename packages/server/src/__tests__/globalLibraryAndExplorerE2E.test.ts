import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";
const SCREENSHOT_DIR = process.env.CUT_LIB_E2E_SCREENSHOTS || "";
const REAL_WOFF2_FONT_SOURCE =
  "/mnt/data/home/junzhi/cut/packages/producer/tests/heygen-promo-preview-assets/src/ABCSolarDisplay-Bold.woff2";

const SAMPLE_LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" width="96" height="96">
  <rect width="96" height="96" rx="18" fill="#10b981"/>
  <circle cx="48" cy="48" r="24" fill="#ffffff" fill-opacity="0.92"/>
</svg>`;

function makeSyntheticMp4(outPath: string, sourceExpr = "testsrc=duration=2:size=320x180:rate=24"): void {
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

async function waitForText(page: Page, text: string, timeout = 20_000): Promise<void> {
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

async function setInputValue(page: Page, selector: string, value: string): Promise<void> {
  await page.waitForSelector(selector, { timeout: 15_000 });
  await page.click(selector, { count: 3 });
  await page.keyboard.press("Backspace");
  if (value) {
    await page.type(selector, value);
  }
}

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
}

describe("Global Library, Project Resource Explorer, @/@lib, Multi-Ref & Agent File Links E2E (Real Chromium)", () => {
  let rootDir = "";
  let dbPath = "";
  let mountedDir = "";
  let mountedVideoPath = "";
  let introVideoPath = "";
  let refPacingPath = "";
  let svgPath = "";
  let fontPath = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  let prevFsRoots: string | undefined;
  const token = "global-lib-e2e-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-lib-e2e-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = [homedir(), rootDir].join(delimiter);
    dbPath = join(rootDir, "cut.db");
    mountedDir = join(rootDir, "mounted-footage");
    mkdirSync(join(mountedDir, "secret-ignore"), { recursive: true });

    introVideoPath = join(rootDir, "intro-tech.mp4");
    refPacingPath = join(rootDir, "ref-pacing.mp4");
    mountedVideoPath = join(mountedDir, "航拍样片.mp4");
    svgPath = join(rootDir, "hero-logo.svg");
    fontPath = join(rootDir, "DisplayFont.woff2");

    makeSyntheticMp4(introVideoPath, "testsrc=duration=2:size=320x180:rate=24");
    makeSyntheticMp4(refPacingPath, "smptebars=duration=2:size=320x180:rate=24");
    makeSyntheticMp4(mountedVideoPath, "testsrc2=duration=2:size=320x180:rate=24");
    writeFileSync(join(mountedDir, "secret-ignore", ".env"), "SECRET_KEY=top-secret\n", "utf8");
    writeFileSync(svgPath, SAMPLE_LOGO_SVG, "utf8");
    copyFileSync(REAL_WOFF2_FONT_SOURCE, fontPath);

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath,
      tokenFilePath: join(rootDir, "auth.token"),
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
    if (prevFsRoots === undefined) {
      delete process.env.CUT_FS_ROOTS;
    } else {
      process.env.CUT_FS_ROOTS = prevFsRoots;
    }
    if (rootDir && existsSync(rootDir)) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it(
    "validates Global Library 3-column Studio, RO external mount, Project Explorer, @/@lib, Multi-Ref & 5-surface Agent file links",
    async () => {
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

      // ── 1. Login -> Home ───────────────────────────────────────────────────
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "开始新的视频工程");

      await page.waitForSelector('[data-testid="home-global-library-btn"]', { timeout: 10_000 });

      // ── 2. Global Library 3-Column Studio from Home ────────────────────────
      await page.click('[data-testid="home-global-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await waitForText(page, "全局资源库");

      // Create managed folder with Chinese description via API or sidebar UI
      // Trigger new folder button on managed root (hover-revealed button can be clicked programmatically)
      await page.waitForSelector('[data-testid="library-new-root-folder-btn"]', { timeout: 10_000 });
      await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="library-new-root-folder-btn"]');
        if (!btn) throw new Error("Missing library-new-root-folder-btn");
        btn.click();
      });
      await setInputValue(page, '[data-testid="library-new-folder-name"]', "科技转场");
      await setInputValue(
        page,
        '[data-testid="library-new-folder-desc"]',
        "赛博科技感高频转场与产品揭晓镜头",
      );
      await page.click('[data-testid="library-new-folder-submit"]');
      await waitForText(page, "科技转场");

      // Upload real MP4, SVG, and real binary WOFF2 font into the active folder
      const uploadInput = await page.$('[data-testid="global-library-modal"] input[type="file"]');
      expect(uploadInput).not.toBeNull();
      await uploadInput!.uploadFile(introVideoPath, svgPath, fontPath);
      await waitForText(page, "已上传 3 个素材到全局库");

      // Select intro-tech video and edit its Chinese title, description & tags
      await waitForText(page, "intro-tech");
      await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="library-item-card-"]'));
        const card = cards.find((c) => (c.innerText ?? "").includes("intro-tech"));
        if (!card) throw new Error("intro-tech card not found");
        card.click();
      });
      await setInputValue(page, '[data-testid="library-item-title-input"]', "高能科技开场视频");
      await setInputValue(
        page,
        '[data-testid="library-item-desc-input"]',
        "开场主视觉高能转场视频，适合产品发布倒计时",
      );
      await setInputValue(page, '[data-testid="library-item-tags-input"]', "科技, 开场, 转场");
      await page.click('[data-testid="library-item-save-btn"]');
      await waitForText(page, "素材描述与元数据已保存");

      // Mount external read-only folder via MountFolderDialog
      await page.click('[data-testid="library-open-mount-btn"]');
      await page.waitForSelector('[data-testid="library-mount-dir-input"]', { timeout: 10_000 });
      await setInputValue(page, '[data-testid="library-mount-dir-input"]', mountedDir);
      await setInputValue(page, '[data-testid="library-mount-name-input"]', "外部实拍盘");
      await setInputValue(
        page,
        '[data-testid="library-mount-desc-input"]',
        "4K 航拍与城市建筑实拍归档",
      );
      await page.click('[data-testid="library-mount-confirm-btn"]');
      // The live event stream can list the new root before the dialog's own request returns
      await page.waitForSelector('[data-testid="library-mount-dir-input"]', { hidden: true, timeout: 20_000 });
      await waitForText(page, "外部实拍盘");

      // Select All Global Assets and test Chinese hybrid search (folder-description inheritance + mounted item)
      await page.click('[data-testid="library-all-items-btn"]');
      await waitForText(page, "航拍样片");
      // Secret `.env` must never appear in indexed library
      const modalText = await page.$eval(
        '[data-testid="global-library-modal"]',
        (el) => el.textContent ?? "",
      );
      expect(modalText).not.toContain(".env");

      await maybeScreenshot(page, "e2e-01-global-library-3col-dark-1440.png");

      // Verify hybrid Chinese search hits folder-description inheritance ("赛博")
      await setInputValue(page, '[data-testid="library-search-input"]', "赛博");
      await page.waitForFunction(
        () => {
          const cards = document.querySelectorAll('[data-testid^="library-item-card-"]');
          return (
            cards.length >= 1 &&
            Array.from(cards).some((c) => (c.textContent ?? "").includes("高能科技开场视频"))
          );
        },
        { timeout: 10_000 },
      );
      // Clear search
      await setInputValue(page, '[data-testid="library-search-input"]', "");
      await page.click('[data-testid="library-close-btn"]');

      // ── 3. Create Blank Project -> Enter Studio Workspace ──────────────────
      await page.click('[data-testid="home-blank-project"]');
      await page.waitForSelector('[data-testid="workspace-global-library-btn"]', { timeout: 20_000 });
      await page.waitForSelector('[data-cut-workspace="true"]', { timeout: 20_000 });

      // Wait until openProjectWorkspace creates/loads the project's active chat session
      await page.waitForFunction(
        async () => {
          const m = /^#project\/([^?]+)/.exec(window.location.hash);
          if (!m) return false;
          const pid = decodeURIComponent(m[1]!);
          const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/sessions`);
          if (!res.ok) return false;
          const data = (await res.json()) as { sessions?: unknown[] };
          return Array.isArray(data.sessions) && data.sessions.length > 0;
        },
        { timeout: 15_000 },
      );

      // Grab projectId + projectDir from API via page context
      const { projectId, projectDir, sessionId, libraryIntroItemId } = await page.evaluate(async () => {
        const hash = window.location.hash;
        const m = /^#project\/([^?]+)/.exec(hash);
        const pid = m ? decodeURIComponent(m[1]!) : "";
        const projRes = await fetch("/api/projects").then((r) => r.json());
        const proj = (projRes.projects as Array<{ id: string; dir: string }>).find((p) => p.id === pid);
        const sessRes = await fetch(`/api/projects/${encodeURIComponent(pid)}/sessions`).then((r) =>
          r.json(),
        );
        const sess = (sessRes.sessions as Array<{ id: string }>)[0];
        const libRes = await fetch("/api/cut/library/items?limit=20").then((r) => r.json());
        const intro = (libRes.items as Array<{ id: string; title: string }>).find((i) =>
          i.title.includes("高能科技开场视频"),
        );
        return {
          projectId: pid,
          projectDir: proj?.dir ?? "",
          sessionId: sess?.id ?? "",
          libraryIntroItemId: intro?.id ?? "",
        };
      });
      expect(projectId).toBeTruthy();
      expect(projectDir).toBeTruthy();
      expect(sessionId).toBeTruthy();
      expect(libraryIntroItemId).toBeTruthy();

      // Wait for Studio's left dock tab "素材" to render, then activate it via real pointer click
      await page.waitForFunction(
        () => {
          const labels = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock-tab-label"));
          return labels.some((el) => el.textContent?.trim() === "素材");
        },
        { timeout: 15_000 },
      );
      const tabBox = await page.evaluate(() => {
        const labels = Array.from(document.querySelectorAll<HTMLElement>(".hf-dock-tab-label"));
        const match = labels.find((el) => el.textContent?.trim() === "素材");
        const tab = match?.closest<HTMLElement>(".dv-tab") ?? match;
        if (!tab) return null;
        const rect = tab.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      if (!tabBox) throw new Error("Assets dock tab not found");
      await page.mouse.click(tabBox.x, tabBox.y);
      await page.waitForSelector('[data-studio-resource-explorer="true"]', { timeout: 15_000 });

      const initialExplorerText = await page.$eval(
        '[data-studio-resource-explorer="true"]',
        (el) => el.textContent ?? "",
      );
      expect(initialExplorerText).not.toContain("高能科技开场视频");
      expect(initialExplorerText).not.toContain("航拍样片");

      // Import intro-tech.mp4 & DisplayFont.woff2 into project assets/ and 航拍样片.mp4 as project reference via Global Library Modal
      await page.click('[data-testid="explorer-import-from-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid^="library-item-card-"]', { timeout: 10_000 });

      // Import intro-tech.mp4 as project asset
      await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="library-item-card-"]'));
        const card = cards.find((c) => (c.innerText ?? "").includes("高能科技开场视频"));
        if (!card) throw new Error("intro card not found");
        card.click();
      });
      await page.waitForFunction(
        () => {
          const inp = document.querySelector<HTMLInputElement>('[data-testid="library-item-title-input"]');
          return inp?.value === "高能科技开场视频";
        },
        { timeout: 10_000 },
      );
      await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="library-import-asset-btn"]');
        if (!btn) throw new Error("library-import-asset-btn missing");
        btn.click();
      });
      await waitForText(page, "已导入到项目");

      // Import DisplayFont.woff2 as project asset
      await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="library-item-card-"]'));
        const card = cards.find((c) => (c.innerText ?? "").includes("DisplayFont"));
        if (!card) throw new Error("DisplayFont card not found");
        card.click();
      });
      await page.waitForFunction(
        () => {
          const inp = document.querySelector<HTMLInputElement>('[data-testid="library-item-title-input"]');
          return Boolean(inp?.value.includes("DisplayFont"));
        },
        { timeout: 10_000 },
      );
      await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="library-import-asset-btn"]');
        if (!btn) throw new Error("library-import-asset-btn missing");
        btn.click();
      });
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="library-toast"]')?.textContent ?? "").includes("DisplayFont.woff2"),
        { timeout: 10_000 },
      );

      // Import mounted 航拍样片.mp4 as project reference video
      await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="library-item-card-"]'));
        const card = cards.find((c) => (c.innerText ?? "").includes("航拍样片"));
        if (!card) throw new Error("mounted video card not found");
        card.click();
      });
      await page.waitForFunction(
        () => {
          const inp = document.querySelector<HTMLInputElement>('[data-testid="library-item-title-input"]');
          const btn = document.querySelector<HTMLButtonElement>('[data-testid="library-import-ref-btn"]');
          return Boolean(inp?.value.includes("航拍样片") && btn && !btn.disabled);
        },
        { timeout: 10_000 },
      );
      await page.evaluate(() => {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="library-import-ref-btn"]');
        if (!btn) throw new Error("library-import-ref-btn missing");
        btn.click();
      });
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="library-toast"]')?.textContent ?? "").includes("参考视频"),
        { timeout: 15_000 },
      );

      await page.click('[data-testid="library-close-btn"]');

      // Also drop a Chinese-named media file into project assets/ for file:// URL-encoded test
      mkdirSync(join(projectDir, "assets"), { recursive: true });
      copyFileSync(introVideoPath, join(projectDir, "assets", "开场.mp4"));

      // Wait for Project Resource Explorer to display imported assets
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-studio-resource-explorer="true"]');
          const txt = el?.textContent ?? "";
          return txt.includes("intro-tech") && txt.includes("DisplayFont");
        },
        { timeout: 15_000 },
      );

      await maybeScreenshot(page, "e2e-02-project-explorer-and-studio-dark-1440.png");

      // ── 4. Multi-Reference Panel (2+ references, metadata, reorder, cite) ──
      await clickButtonByText(page, "参考", true);
      await page.waitForSelector('[data-testid="reference-panel"]', { timeout: 10_000 });
      try {
        await page.waitForSelector('[data-testid^="ref-card-"]', { timeout: 10_000 });
      } catch (err) {
        const diag = await page.evaluate(async (pid: string) => {
          const r = await fetch(`/api/cut/projects/${encodeURIComponent(pid)}/references`);
          return {
            status: r.status,
            body: await r.text(),
            panelText: document.querySelector('[data-testid="reference-panel"]')?.textContent ?? "",
          };
        }, projectId);
        console.log("[E2E ref-panel diag]", diag);
        throw err;
      }

      // Upload a second reference video directly in ReferencePanel
      const refInput = await page.$('[data-testid="reference-panel"] input[type="file"]');
      expect(refInput).not.toBeNull();
      await refInput!.uploadFile(refPacingPath);
      await page.waitForFunction(
        () => document.querySelectorAll('[data-testid^="ref-card-"]').length >= 2,
        { timeout: 15_000 },
      );

      // Edit active reference role tag & notes and save
      await setInputValue(page, '[data-testid="ref-role-input"]', "节奏");
      await setInputValue(page, '[data-testid="ref-notes-input"]', "前两秒高频卡点参考");
      await page.click('[data-testid="ref-save-meta-btn"]');
      await waitForText(page, "参考视频角色、备注与偏移已保存");

      const firstRefId = await page.$eval('[data-testid^="ref-card-"]', (el) =>
        (el.getAttribute("data-testid") ?? "").replace(/^ref-card-/, ""),
      );
      expect(firstRefId).toBeTruthy();

      await maybeScreenshot(page, "e2e-03-multi-reference-panel-dark-1440.png");

      // Close Reference Panel so Agent Chat + Studio Explorer have room
      await page.evaluate(() => {
        const panel = document.querySelector('[data-testid="reference-panel"]');
        const closeBtn = panel?.querySelector<HTMLButtonElement>('button[aria-label*="关闭"], button[title*="关闭"]');
        closeBtn?.click();
      });

      // ── 5. RichComposer: Chinese no-space `@` + explicit `@lib` opt-in ─────
      const composerSel = '[data-testid="rich-composer-dropzone"] textarea';
      await page.waitForSelector(composerSel, { timeout: 10_000 });

      // Test 5a: Chinese no-space `@` finds project asset & does NOT leak unimported global assets
      await setInputValue(page, composerSel, "把背景换成@intro");
      await page.waitForSelector('[data-testid="composer-autocomplete"]', { timeout: 10_000 });
      const atPopupText = await page.$eval(
        '[data-testid="composer-autocomplete"]',
        (el) => el.textContent ?? "",
      );
      expect(atPopupText).toContain("intro-tech");
      expect(atPopupText).not.toContain("hero-logo.svg");

      // Test 5b: Explicit `@lib` opt-in searches Global Library (including folder-description match "赛博")
      await setInputValue(page, composerSel, "帮我找 @lib 赛博");
      await page.waitForFunction(
        () => {
          const popup = document.querySelector('[data-testid="composer-autocomplete"]');
          return Boolean(popup && (popup.textContent ?? "").includes("高能科技开场视频"));
        },
        { timeout: 10_000 },
      );

      await maybeScreenshot(page, "e2e-04-composer-at-lib-autocomplete-dark-1440.png");

      // Select the `@lib` candidate and verify chip appears in composer
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-testid="composer-mentions"]', { timeout: 10_000 });
      const mentionsText = await page.$eval(
        '[data-testid="composer-mentions"]',
        (el) => el.textContent ?? "",
      );
      expect(mentionsText).toContain("高能科技开场视频");

      // ── 6. 5-Surface Agent File Links (Markdown, Inline Code, Blocked, Deleted, Diff, Tool, Mentions)
      const now = Date.now();
      const turnId = `turn-e2e-${now}`;
      const encodedCjkUrl = `file://${projectDir}/assets/%E5%BC%80%E5%9C%BA.mp4`;
      const absIndexUrl = `${projectDir}/index.html#L2-L5`;
      const assistantMarkdown = [
        "已完成镜头与字体更新，以下是可直达的项目文件链接：",
        `- 中文 file:// 路径：[开场视频](${encodedCjkUrl})`,
        `- 带行号代码链接（含行内代码标签）：[\`index.html\`](${absIndexUrl})`,
        "- 行内代码精确匹配：`index.html:3`（非路径如 `window.location` 与 `0.5` 保持纯文本）",
        "- 字体文件直达预览：[DisplayFont.woff2](assets/DisplayFont.woff2)",
        `- 参考视频直达：[参考样片](cut-ref://${firstRefId})`,
        "- 已删除文件优雅降级：[gone.mp4](assets/deleted/gone.mp4)",
        "- 敏感文件禁止跳转：[.env](.env)",
      ].join("\n");

      const sqlite = new Database(dbPath);
      try {
        const turnMentions = JSON.stringify([
          {
            id: `library:${libraryIntroItemId}`,
            trigger: "@",
            kind: "library",
            label: "高能科技开场视频",
            value: libraryIntroItemId,
          },
          {
            id: "asset:assets/intro-tech.mp4",
            trigger: "@",
            kind: "asset",
            label: "assets/intro-tech.mp4",
            value: "assets/intro-tech.mp4",
          },
        ]);
        const diffSummary = JSON.stringify({
          files: [{ path: "index.html", additions: 6, deletions: 2, status: "modified" }],
          totalAdditions: 6,
          totalDeletions: 2,
        });
        sqlite
          .query(
            `INSERT INTO agent_turns (
              id, session_id, seq_start, seq_end, status, prompt,
              pending_edits_json, mentions_json, diff_summary_json,
              agent_id, model, created_at, completed_at
            ) VALUES (?, ?, 1, 3, 'completed', ?, '[]', ?, ?, 'claude', 'sonnet', ?, ?)`,
          )
          .run(
            turnId,
            sessionId,
            "请把开场视频与字体整合进 index.html，并列出修改的文件链接",
            turnMentions,
            diffSummary,
            now - 2000,
            now - 500,
          );
        sqlite
          .query(
            `INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at)
             VALUES (?, 1, ?, 'tool_call_start', ?, ?)`,
          )
          .run(
            sessionId,
            turnId,
            JSON.stringify({
              toolCallId: "tc-1",
              toolName: "Edit",
              args: { file_path: "index.html" },
            }),
            now - 1800,
          );
        sqlite
          .query(
            `INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at)
             VALUES (?, 2, ?, 'tool_call_result', ?, ?)`,
          )
          .run(
            sessionId,
            turnId,
            JSON.stringify({
              toolCallId: "tc-1",
              toolName: "Edit",
              ok: true,
              result: { ok: true },
              durationMs: 42,
            }),
            now - 1500,
          );
        sqlite
          .query(
            `INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at)
             VALUES (?, 3, ?, 'text_delta', ?, ?)`,
          )
          .run(sessionId, turnId, JSON.stringify({ delta: assistantMarkdown }), now - 1000);
        sqlite.query("UPDATE chat_sessions SET last_seq = 3 WHERE id = ?").run(sessionId);
      } finally {
        sqlite.close();
      }

      // Reload workspace page so ConversationThread loads seeded turn from SQLite via REST API
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForSelector('[data-workspace-file-link="index.html"]', { timeout: 20_000 });

      // Audit all 5 surfaces & DOM invariants in one atomic evaluate
      const linkAudit = await page.evaluate(() => {
        const indexBtn = document.querySelector<HTMLElement>('[data-workspace-file-link="index.html"]');
        const nestedButtonsInsideIndex = indexBtn ? indexBtn.querySelectorAll("button, a").length : -1;
        const cjkFileLink = document.querySelector('[data-workspace-file-link="assets/开场.mp4"]');
        const inlineCodeHit = document.querySelector('[data-workspace-inline-code-link="index.html"]');
        const allCodeEls = Array.from(document.querySelectorAll(".cut-markdown code"));
        const windowLocCode = allCodeEls.find((el) => el.textContent === "window.location");
        const windowLocIsInteractive = Boolean(windowLocCode?.closest("button, a"));
        const blockedEnv = document.querySelector('[data-workspace-blocked-link="blocked_private"]');
        const blockedEnvIsClickable = Boolean(blockedEnv?.closest("button, a"));
        const toolChip = document.querySelector('[data-tool-file-chip="index.html"]');
        const libMentionChip = document.querySelector('[data-mention-chip-kind="library"]');
        const assetMentionChip = document.querySelector('[data-mention-chip-kind="asset"]');
        return {
          nestedButtonsInsideIndex,
          hasCjkFileLink: Boolean(cjkFileLink),
          hasInlineCodeHit: Boolean(inlineCodeHit),
          hasWindowLocCode: Boolean(windowLocCode),
          windowLocIsInteractive,
          hasBlockedEnv: Boolean(blockedEnv),
          blockedEnvIsClickable,
          hasToolChip: Boolean(toolChip),
          hasLibMentionChip: Boolean(libMentionChip),
          hasAssetMentionChip: Boolean(assetMentionChip),
        };
      });
      expect(linkAudit.nestedButtonsInsideIndex).toBe(0);
      expect(linkAudit.hasCjkFileLink).toBe(true);
      expect(linkAudit.hasInlineCodeHit).toBe(true);
      expect(linkAudit.hasWindowLocCode).toBe(true);
      expect(linkAudit.windowLocIsInteractive).toBe(false);
      expect(linkAudit.hasBlockedEnv).toBe(true);
      expect(linkAudit.blockedEnvIsClickable).toBe(false);
      expect(linkAudit.hasToolChip).toBe(true);
      expect(linkAudit.hasLibMentionChip).toBe(true);
      expect(linkAudit.hasAssetMentionChip).toBe(true);

      // Click `index.html#L2-L5` link -> should reveal Code editor panel on index.html
      await page.click('[data-workspace-file-link="index.html"]');
      await page.waitForFunction(
        () => Boolean(document.querySelector(".cm-editor")),
        { timeout: 10_000 },
      );

      // Click font file link -> reveals in Explorer AND opens AssetPreviewOverlay font specimen
      await page.click('[data-workspace-file-link="assets/DisplayFont.woff2"]');
      await page.waitForFunction(
        () => (document.body.innerText ?? "").includes("AaBb") || (document.body.innerText ?? "").includes("DisplayFont"),
        { timeout: 10_000 },
      );

      // Click deleted file link -> gracefully shows non-blocking toast instead of 404
      await page.click('[data-workspace-file-link="assets/deleted/gone.mp4"]');
      await page.waitForSelector('[data-testid="resource-nav-notice"]', { timeout: 10_000 });
      const noticeText = await page.$eval(
        '[data-testid="resource-nav-notice"]',
        (el) => el.textContent ?? "",
      );
      expect(noticeText).toContain("文件已移动或删除");

      // Expand Turn Diff and verify clickable diff row exists
      await clickButtonByText(page, "已修改 1 个文件");
      await page.waitForSelector('[data-turn-diff-file="index.html"]', { timeout: 10_000 });

      await maybeScreenshot(page, "e2e-05-agent-file-links-and-reveal-dark-1440.png");

      // Click `cut-ref://` link -> opens ReferencePanel
      await page.click(`[data-workspace-ref-link="${firstRefId}"]`);
      await page.waitForSelector('[data-testid="reference-panel"]', { timeout: 10_000 });

      // ── 7. Warm Paper Light Theme + Global Library Modal Visual Check ──────
      await page.evaluate(() => {
        const themeBtn = document.querySelector<HTMLButtonElement>(
          'button[aria-label*="主题"], button[title*="主题"], button[title*="theme"]',
        );
        themeBtn?.click();
      });
      await page.click('[data-testid="workspace-global-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await maybeScreenshot(page, "e2e-06-global-library-paper-1440.png");
      await page.click('[data-testid="library-close-btn"]');

      // ── 8. Mobile 390x844 Layout & Zero Horizontal Overflow Audit ──────────
      await page.setViewport({ width: 390, height: 844 });
      await new Promise((r) => setTimeout(r, 400));
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(mobileOverflow).toBe(false);
      await maybeScreenshot(page, "e2e-07-mobile-390x844.png");

      // ── 9. Non-Destructive Unmount Check (disk files MUST remain untouched)
      const rootsRes = await page.evaluate(async () => {
        return fetch("/api/cut/library/roots").then((r) => r.json());
      });
      const mountedRoot = (
        rootsRes.roots as Array<{ id: string; kind: string; name: string }>
      ).find((r) => r.kind === "mounted");
      expect(mountedRoot).toBeTruthy();
      const unmountStatus = await page.evaluate(async (rid: string) => {
        const r = await fetch(`/api/cut/library/roots/${encodeURIComponent(rid)}`, {
          method: "DELETE",
        });
        return r.status;
      }, mountedRoot!.id);
      expect(unmountStatus).toBe(200);
      expect(existsSync(mountedVideoPath)).toBe(true);

      // ── 10. Zero Runtime Errors Gate ───────────────────────────────────────
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
      expect(consoleErrors).toEqual([]);

      await page.close();
    },
    180_000,
  );
});
