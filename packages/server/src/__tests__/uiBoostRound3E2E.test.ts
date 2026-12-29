import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const FFMPEG = "/mnt/data/home/junzhi/.local/bin/ffmpeg";
const WORKSPACE_SKILLS_DIR = "/mnt/data/home/junzhi/cut/.agents/skills";
const CHROMIUM_PATH = "/usr/bin/chromium";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const SCREENSHOT_DIR = process.env.CUT_BOOST_R3_SCREENSHOT_DIR || null;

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
  await new Promise((r) => setTimeout(r, 180));
}

function seedRichConversation(dbPath: string, projectId: string): void {
  const db = new Database(dbPath);
  const now = Date.now();
  const sess = db
    .query<{ id: string }, [string]>(
      "SELECT id FROM chat_sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1",
    )
    .get(projectId);
  if (!sess) {
    db.close();
    throw new Error(`No session found for project ${projectId}`);
  }
  const sessionId = sess.id;

  const turn1Id = "turn-r3-1";
  const turn2Id = "turn-r3-2";

  const markdownRich = [
    "### 已完成首屏排版与时间轴节奏精修",
    "",
    "- [x] 调整主标题字距与入场缓动曲线 (`power3.out`)",
    "- [x] 对齐品牌色板与 Warm Graphite 容器层级",
    "- [ ] 下一步可补充片尾 CTA 收尾卡",
    "",
    "| 片段 | 时间 | 动效说明 |",
    "| :--- | :---: | ---: |",
    "| Hero 入场 | 0.00s–2.40s | 弹性字距拉开 |",
    "| 核心卖点卡 | 2.40s–6.00s | 三栏错峰浮现 |",
    "| 收尾定格 | 6.00s–8.00s | 品牌标志淡入 |",
    "",
    "---",
    "",
    "已移除旧版 ~~线性生硬过渡~~，更新了核心缓动定义：",
    "",
    "```js",
    'gsap.from(".hero-title", { y: 36, opacity: 0, duration: 0.72, ease: "power3.out" });',
    "```",
  ].join("\n");

  const diffJson = JSON.stringify({
    files: [
      { path: "index.html", additions: 18, deletions: 6 },
      { path: "styles/hero.css", additions: 12, deletions: 3 },
    ],
    totalAdditions: 30,
    totalDeletions: 9,
  });

  db.query(
    `INSERT INTO agent_turns (
      id, session_id, seq_start, seq_end, status, prompt, pending_edits_json, mentions_json,
      pre_snapshot_oid, post_snapshot_oid, diff_summary_json, agent_id, model, usage_json, error,
      created_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    turn1Id,
    sessionId,
    1,
    6,
    "completed",
    "先检查当前首屏布局，然后优化标题入场动效并输出分镜时间表。",
    "[]",
    JSON.stringify([
      {
        id: "m1",
        trigger: "@",
        kind: "brand_kit",
        label: "品牌规范 (frame.md)",
        value: "frame.md",
      },
    ]),
    "snap-pre-1",
    "snap-post-1",
    diffJson,
    "claude",
    "claude-sonnet-4",
    JSON.stringify({ inputTokens: 1280, outputTokens: 460, costUsd: 0.0142 }),
    null,
    now - 45_000,
    now - 38_000,
  );

  const insertEv = db.query(
    "INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );

  insertEv.run(
    sessionId,
    1,
    turn1Id,
    "thinking_delta",
    JSON.stringify({ delta: "先调用 studio_look 获取当前首屏元素边界盒，再根据 frame.md 调整字距与 GSAP 缓动曲线。" }),
    now - 44_000,
  );
  insertEv.run(
    sessionId,
    2,
    turn1Id,
    "tool_call_start",
    JSON.stringify({
      toolCallId: "tc-1",
      toolName: "studio_look",
      args: { compositionPath: "index.html", limit: 20 },
    }),
    now - 43_000,
  );
  insertEv.run(
    sessionId,
    3,
    turn1Id,
    "tool_call_result",
    JSON.stringify({
      toolCallId: "tc-1",
      toolName: "studio_look",
      ok: true,
      durationMs: 42,
      result: { elements: 4, compositionPath: "index.html" },
    }),
    now - 42_500,
  );
  insertEv.run(
    sessionId,
    4,
    turn1Id,
    "tool_call_start",
    JSON.stringify({
      toolCallId: "tc-2",
      toolName: "studio_transform",
      args: { handle: "hero-title", y: 0, opacity: 1 },
    }),
    now - 41_000,
  );
  insertEv.run(
    sessionId,
    5,
    turn1Id,
    "tool_call_result",
    JSON.stringify({
      toolCallId: "tc-2",
      toolName: "studio_transform",
      ok: true,
      durationMs: 85,
      result: { updated: true },
    }),
    now - 40_000,
  );
  insertEv.run(
    sessionId,
    6,
    turn1Id,
    "text_delta",
    JSON.stringify({ delta: markdownRich }),
    now - 39_000,
  );

  // Second turn so thread is tall enough to verify smart sticky scroll & Jump-to-latest pill
  db.query(
    `INSERT INTO agent_turns (
      id, session_id, seq_start, seq_end, status, prompt, pending_edits_json, mentions_json,
      pre_snapshot_oid, post_snapshot_oid, diff_summary_json, agent_id, model, usage_json, error,
      created_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    turn2Id,
    sessionId,
    7,
    8,
    "completed",
    "把第二屏核心卡片的入场错峰间隔微调至 0.14s，并确保在暖白纸张主题下对比度充足。",
    "[]",
    "[]",
    "snap-pre-2",
    "snap-post-2",
    null,
    "claude",
    "claude-sonnet-4",
    JSON.stringify({ inputTokens: 820, outputTokens: 210, costUsd: 0.0085 }),
    null,
    now - 20_000,
    now - 16_000,
  );

  insertEv.run(
    sessionId,
    7,
    turn2Id,
    "text_delta",
    JSON.stringify({
      delta:
        "已将三栏卡片的 `stagger` 间隔更新为 `0.14s`，并将边框与文字对比度校准至 **AA+ 标准**。\n\n> 提示：你随时可以点击下方「撤销本轮」回滚项目文件快照。",
    }),
    now - 17_000,
  );

  db.query("UPDATE chat_sessions SET last_seq = 8, updated_at = ? WHERE id = ?").run(now, sessionId);
  db.close();
}

describe("Boost Round 3: Agent Conversation, Creative Panels, Terminal, Floating/Standalone & Canvas Overlay", () => {
  let rootDir = "";
  let dbPath = "";
  let sampleVideoPath = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let browserExternal = false;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  const token = "boost-r3-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    process.env.PATH = `/mnt/data/home/junzhi/.local/bin:${process.env.PATH ?? ""}`;
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-boost-r3-"));
    dbPath = join(rootDir, "cut.db");
    sampleVideoPath = join(rootDir, "ref-sample.mp4");

    const gen = Bun.spawnSync(
      [
        FFMPEG,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=640x360:rate=24:duration=4",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=320:duration=4",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        sampleVideoPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    if (gen.exitCode !== 0) {
      throw new Error(`ffmpeg failed: ${gen.stderr.toString("utf8")}`);
    }

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: token,
      dbPath,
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
    "verifies all 11 Round 3 components across Dark Studio, Warm Paper, Desktop/260px/Mobile/Standalone, and zh-CN/en",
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

      // 1. Login -> Create Blank Project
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

      // 2. Seed rich multi-turn conversation & reload to test ConversationThread + MarkdownView
      seedRichConversation(dbPath, projectId);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForText(page, "已完成首屏排版与时间轴节奏精修", 25_000);
      await page.waitForSelector('[data-testid="markdown-table"]', { timeout: 15_000 });
      await new Promise((r) => setTimeout(r, 250));

      const threadAudit = await page.evaluate(() => {
        const table = document.querySelector('[data-testid="markdown-table"]');
        const codeBlock = document.querySelector('[data-testid="markdown-code-block"]');
        const chatAside = document.querySelector<HTMLElement>('[data-panel-dock="chat"]');
        const text = chatAside?.textContent ?? "";
        return {
          hasTable: Boolean(table),
          hasCodeBlock: Boolean(codeBlock),
          hasArgPreview: text.includes("index.html") && text.includes("hero-title"),
          hasDiffSummary: text.includes("已修改 2 个文件"),
          hasRail: Boolean(chatAside?.querySelector(".cut-thread-rail")),
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(threadAudit.hasTable).toBe(true);
      expect(threadAudit.hasCodeBlock).toBe(true);
      expect(threadAudit.hasArgPreview).toBe(true);
      expect(threadAudit.hasDiffSummary).toBe(true);
      expect(threadAudit.hasRail).toBe(true);
      expect(threadAudit.overflow).toBe(false);
      await maybeScreenshot(page, "r3-01-thread-markdown-dark-1440.png");

      // Scroll thread to top -> verify floating Jump-to-latest pill appears and works!
      const scrollCheck = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(
          '[data-panel-dock="chat"] .overflow-y-auto.cut-scroll',
        );
        if (!scroller) return { scrollable: false, sh: 0, ch: 0 };
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event("scroll"));
        return {
          scrollable: scroller.scrollHeight > scroller.clientHeight + 80,
          sh: scroller.scrollHeight,
          ch: scroller.clientHeight,
        };
      });
      if (scrollCheck.scrollable) {
        await page.waitForSelector('[data-testid="thread-scroll-bottom"]', { timeout: 8_000 });
        await page.click('[data-testid="thread-scroll-bottom"]');
        await new Promise((r) => setTimeout(r, 250));
      }

      // 3. RichComposer: smart trigger toggle (@ opens, @ -> # swaps cleanly without "@ #", # toggles off), autocomplete listbox, empty-match hint
      await page.click('[data-composer-trigger="@"]');
      await page.waitForSelector('[data-testid="composer-autocomplete"]');
      await maybeScreenshot(page, "r3-02-composer-autocomplete-dark.png");
      // Clicking `#` while `@` is open swaps cleanly in-place to `#` (never "@ #")
      await page.click('[data-composer-trigger="#"]');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLTextAreaElement>('[data-panel-dock="chat"] textarea')?.value ??
            "") === "#",
        { timeout: 8_000 },
      );
      const composerAfterSwap = await page.$eval(
        '[data-panel-dock="chat"] textarea',
        (el) => (el as HTMLTextAreaElement).value,
      );
      expect(composerAfterSwap).toBe("#");
      // Clicking `#` again toggles off cleanly
      await page.click('[data-composer-trigger="#"]');
      await page.waitForFunction(
        () =>
          (document.querySelector<HTMLTextAreaElement>('[data-panel-dock="chat"] textarea')?.value ??
            "x") === "",
        { timeout: 8_000 },
      );
      const composerAfterToggle = await page.$eval(
        '[data-panel-dock="chat"] textarea',
        (el) => (el as HTMLTextAreaElement).value,
      );
      expect(composerAfterToggle).toBe("");

      // Type non-matching query -> shows empty-match feedback instead of silent disappearance
      await page.click('[data-panel-dock="chat"] textarea');
      await page.keyboard.type("/zzzz-no-such-skill");
      await waitForText(page, "没有匹配");
      await page.keyboard.press("Escape");
      await page.click('[data-panel-dock="chat"] textarea', { count: 3 });
      await page.keyboard.press("Backspace");

      // Open `/` menu, arrow down & Enter to insert mention chip
      await page.click('[data-composer-trigger="/"]');
      await page.waitForSelector('[data-testid="composer-autocomplete"] [role="option"]');
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.waitForSelector('[data-testid="composer-mentions"]');

      // 4. ScriptPanel: Import sample, Warm Paper amber button contrast check, Cut fillers, Search, Hide Cuts, Mobile-friendly X deselect
      await page.click('button[data-creative-tab="script"]');
      await waitForText(page, "像改文档一样剪辑视频");
      await clickButtonByText(page, "导入", { exact: true });
      await clickButtonByText(page, "填入示例", { exact: true });
      await clickButtonByText(page, "载入文稿", { exact: true });
      await waitForText(page, "一键删剪");

      // Switch briefly to Warm Paper to check amber Cut-all contrast + Thread Warm Paper screenshot
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 220));
      const paperAmberContrast = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
          (b) => (b.textContent ?? "").trim() === "一键删剪",
        );
        if (!btn) return { found: false, color: "", bg: "" };
        const st = getComputedStyle(btn);
        return { found: true, color: st.color, bg: st.backgroundColor };
      });
      expect(paperAmberContrast.found).toBe(true);
      expect(paperAmberContrast.color).toBe("rgb(255, 255, 255)");
      await maybeScreenshot(page, "r3-03-thread-script-paper-1440.png");

      // Switch back to Dark Studio for Script interactive checks
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 180));

      await clickButtonByText(page, "一键删剪");
      await waitForText(page, "待发视频编辑");

      // Test Script Search + Hide Cuts toggle + Word Selection X clear button
      await page.type('[data-testid="script-word-search"]', "Cut");
      await new Promise((r) => setTimeout(r, 120));
      const searchHits = await page.$$eval('[data-word-match="true"]', (els) => els.length);
      expect(searchHits).toBeGreaterThanOrEqual(1);
      await page.click('button[aria-label="清空检索"]');

      const cutWordsBefore = await page.$$eval('[data-word-cut="true"]', (els) => els.length);
      expect(cutWordsBefore).toBeGreaterThan(0);
      await page.click('[data-testid="script-toggle-hide-cuts"]');
      await new Promise((r) => setTimeout(r, 100));
      const cutWordsHidden = await page.$$eval('[data-word-cut="true"]', (els) => els.length);
      expect(cutWordsHidden).toBe(0);

      // Shift+Click across hidden cut words must ONLY select the visible kept words (10, not 11)
      const visibleWords = await page.$$('[data-panel-dock="creative"] button[data-word-cut="false"]');
      await visibleWords[0]!.click();
      await page.keyboard.down("Shift");
      await visibleWords[9]!.click();
      await page.keyboard.up("Shift");
      await new Promise((r) => setTimeout(r, 100));
      const visibleRangeCount = await page.evaluate(() => {
        const m = /已选中 (\d+) 个词/.exec(
          document.querySelector('[data-panel-dock="creative"]')?.textContent ?? "",
        );
        return m ? Number(m[1]) : 0;
      });
      expect(visibleRangeCount).toBe(10);
      await page.click('[data-panel-dock="creative"] button[aria-label="取消选择"]');
      await page.click('[data-testid="script-toggle-hide-cuts"]');

      // Narrow 280px ScriptPanel header check: zero overlap & full 15px TextAa icon
      await dragBy(page, '[data-testid="splitter-right-creative"]', 120, 0);
      await new Promise((r) => setTimeout(r, 180));
      const script280Header = await page.evaluate(() => {
        const hdr = document.querySelector<HTMLElement>('[data-testid="script-panel-header"]');
        const icon = hdr?.querySelector<SVGElement>("svg");
        return {
          overflows: hdr ? hdr.scrollWidth > hdr.clientWidth + 1 : true,
          iconW: icon ? Math.round(icon.getBoundingClientRect().width) : 0,
        };
      });
      expect(script280Header.overflows).toBe(false);
      expect(script280Header.iconW).toBeGreaterThanOrEqual(14);
      // Reset right creative width via double-click
      const rightSplitterReset = await page.$('[data-testid="splitter-right-creative"]');
      const rsBox = await rightSplitterReset!.boundingBox();
      await page.mouse.click(rsBox!.x + rsBox!.width / 2, rsBox!.y + rsBox!.height / 2, { count: 2 });
      await new Promise((r) => setTimeout(r, 150));

      // Click first word -> selection bar opens -> click Fix -> click X clear button
      await page.click('[data-panel-dock="creative"] button[data-word-cut="false"]');
      await waitForText(page, "已选中 1 个词");
      await clickButtonByText(page, "改词", { rootSelector: '[data-panel-dock="creative"]' });
      await page.click('[data-panel-dock="creative"] button[aria-label="取消选择"]');
      await new Promise((r) => setTimeout(r, 100));
      const selectionCleared = await page.evaluate(
        () => !(document.querySelector('[data-panel-dock="creative"]')?.textContent ?? "").includes("已选中 1 个词"),
      );
      expect(selectionCleared).toBe(true);
      await maybeScreenshot(page, "r3-04-script-dark-1440.png");

      // 5. PendingEditsTray at 260px Narrow Sidebar (fixes Round 1 Known Issue!) in zh-CN & en
      await dragBy(page, '[data-testid="splitter-left-chat"]', -140, 0);
      await new Promise((r) => setTimeout(r, 250));

      const tray260Zh = await page.evaluate(() => {
        const tray = document.querySelector<HTMLElement>('[data-pending-tray="true"]');
        const titleSpan = tray?.querySelector<HTMLElement>("button span.truncate");
        const chatAside = document.querySelector<HTMLElement>('[data-panel-dock="chat"]');
        return {
          chatW: chatAside ? Math.round(chatAside.getBoundingClientRect().width) : 0,
          compactAttr: tray?.getAttribute("data-tray-compact"),
          titleText: titleSpan?.textContent?.trim() ?? "",
          truncated: titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : true,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(tray260Zh.chatW).toBeLessThanOrEqual(268);
      expect(tray260Zh.compactAttr).toBe("true");
      expect(tray260Zh.titleText).toBe("待发编辑");
      expect(tray260Zh.truncated).toBe(false);
      expect(tray260Zh.overflow).toBe(false);
      await maybeScreenshot(page, "r3-05-narrow-260px-zh-dark.png");

      // Switch to English at 260px -> verify "Pending" + "Send 1" + "#1 Cut" zero truncation!
      await page.click('[data-testid="locale-toggle"]');
      await new Promise((r) => setTimeout(r, 220));
      const tray260En = await page.evaluate(() => {
        const tray = document.querySelector<HTMLElement>('[data-pending-tray="true"]');
        const titleSpan = tray?.querySelector<HTMLElement>("button span.truncate");
        const itemLabel = tray?.querySelector<HTMLElement>('[data-pending-edit-label="true"]');
        return {
          titleText: titleSpan?.textContent?.trim() ?? "",
          truncated: titleSpan ? titleSpan.scrollWidth > titleSpan.clientWidth + 1 : true,
          itemLabelText: itemLabel?.textContent?.trim() ?? "",
          itemLabelTruncated: itemLabel ? itemLabel.scrollWidth > itemLabel.clientWidth + 1 : true,
          overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        };
      });
      expect(tray260En.titleText).toBe("Pending");
      expect(tray260En.truncated).toBe(false);
      expect(tray260En.itemLabelText).toBe("#1 Cut");
      expect(tray260En.itemLabelTruncated).toBe(false);
      expect(tray260En.overflow).toBe(false);
      await maybeScreenshot(page, "r3-06-narrow-260px-en-dark.png");

      // Switch back to zh-CN and reset left sidebar width via double-click
      await page.click('[data-testid="locale-toggle"]');
      const leftSplitter = await page.$('[data-testid="splitter-left-chat"]');
      const lBox = await leftSplitter!.boundingBox();
      await page.mouse.click(lBox!.x + lBox!.width / 2, lBox!.y + lBox!.height / 2, { count: 2 });
      await new Promise((r) => setTimeout(r, 200));

      // 6. BrandKitPanel: Unbound empty state -> Create custom -> Identity editing, live unsaved MD preview, 2-row color cards, invalid hex check
      await page.click('button[data-creative-tab="brand_kit"]');
      await waitForText(page, "当前项目未绑定品牌");
      await page.click('[data-testid="brandkit-create-custom"]');
      await waitForText(page, "品牌标识");
      await page.click('[data-testid="brandkit-name-input"]', { count: 3 });
      await page.keyboard.type("Cut 旗舰视觉");
      await page.waitForSelector('[data-testid="brandkit-unsaved-badge"]');

      // Live MD preview reflects unsaved Brand Name immediately in the exact server frame.md format!
      await page.click('[data-testid="brandkit-md-toggle"]');
      await page.waitForSelector('[data-testid="brandkit-md-preview"]');
      const mdLiveText = await page.$eval(
        '[data-testid="brandkit-md-preview"]',
        (el) => el.textContent ?? "",
      );
      expect(mdLiveText).toContain("# Cut 旗舰视觉 — frame.md");
      expect(mdLiveText).toContain("## Color Tokens");
      expect(mdLiveText).toContain("--ground:");
      await page.click('[data-testid="brandkit-md-toggle"]');

      // Invalid hex guard: entering invalid hex and clicking Save must block save & NEVER delete the color token!
      const colorCountBefore = await page.$$eval('[data-testid="brandkit-color-card"]', (els) => els.length);
      const firstHexSel = '[data-testid="brandkit-color-card"] input[aria-label="十六进制色值"]';
      const origFirstHex = await page.$eval(firstHexSel, (el) => (el as HTMLInputElement).value);
      await page.click(firstHexSel, { count: 3 });
      await page.keyboard.type("nothex");
      await page.click('[data-testid="brandkit-save-local"]');
      await page.waitForSelector('[data-testid="brandkit-validation-error"]');
      const colorCountAfterInvalid = await page.$$eval('[data-testid="brandkit-color-card"]', (els) => els.length);
      expect(colorCountAfterInvalid).toBe(colorCountBefore);
      // Restore valid hex
      await page.click(firstHexSel, { count: 3 });
      await page.keyboard.type(origFirstHex);

      // Verify 2-row swatch cards give generous name input width even when panel is dragged narrow (280px)
      await dragBy(page, '[data-testid="splitter-right-creative"]', 120, 0);
      await new Promise((r) => setTimeout(r, 180));
      const swatchAudit = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>('[data-panel-dock="creative"]');
        const nameInput = panel?.querySelector<HTMLElement>(
          '[data-testid="brandkit-color-card"] input[aria-label="颜色名称"]',
        );
        const paletteIcon = panel?.querySelector<SVGElement>("svg");
        return {
          nameW: nameInput ? Math.round(nameInput.getBoundingClientRect().width) : 0,
          iconW: paletteIcon ? Math.round(paletteIcon.getBoundingClientRect().width) : 0,
        };
      });
      expect(swatchAudit.nameW).toBeGreaterThanOrEqual(140);
      expect(swatchAudit.iconW).toBeGreaterThanOrEqual(14);
      await maybeScreenshot(page, "r3-07-brandkit-dark-1440.png");

      // Save brand kit -> unsaved badge disappears
      await page.click('[data-testid="brandkit-save-local"]');
      await waitForText(page, "已保存");

      // 7. ReferencePanel: drag-drop invalid file validation + valid video upload + active keyframe + note confirmation
      await page.click('button[data-creative-tab="reference"]');
      await waitForText(page, "尚未上传参考视频");
      await page.evaluate(() => {
        const dz = document.querySelector('[data-testid="reference-dropzone"]');
        if (!dz) throw new Error("Missing reference dropzone");
        const bad = new File(["abc"], "notes.txt", { type: "text/plain" });
        const dt = new DataTransfer();
        dt.items.add(bad);
        dz.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      await waitForText(page, "不支持的参考文件格式");

      const refInput = await page.$('[data-panel-dock="creative"] input[type="file"][accept*="video/*"]');
      expect(refInput).not.toBeNull();
      await refInput!.uploadFile(sampleVideoPath);
      await waitForText(page, "关键帧抽帧条", 25_000);
      await page.waitForSelector('[data-active-keyframe="true"]', { timeout: 10_000 });
      await clickButtonByText(page, "加入待发批注", { rootSelector: '[data-panel-dock="creative"]' });
      await waitForText(page, "已加入待发批注");
      await maybeScreenshot(page, "r3-08-reference-dark-1440.png");

      // Close right creative panel for Canvas Overlay checks
      await page.click('button[data-creative-tab="reference"]');
      await new Promise((r) => setTimeout(r, 200));

      // 8. CanvasAnnotationOverlay: Draw (stroke width + Ctrl+Z undo) & Range validation (inverted error -> valid Δ duration) in Dark & Warm Paper
      await page.click('[data-overlay-tool="draw"]');
      await page.waitForSelector('[data-annotation-draw-toolbar="true"]');
      const surfaceBox = await page.$eval('[data-preview-pan-surface="true"]', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width * 0.4, y: r.top + r.height * 0.45 };
      });
      await page.mouse.move(surfaceBox.x, surfaceBox.y);
      await page.mouse.down();
      await page.mouse.move(surfaceBox.x + 80, surfaceBox.y + 35, { steps: 6 });
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 150));
      await maybeScreenshot(page, "r3-09-canvas-draw-dark-1440.png");

      // Verify stroke count badge (1) on toolbar, then Ctrl+Z undoes it cleanly WITHOUT leaking into Studio undo!
      const strokeCountBefore = await page.$eval(
        "[data-annotation-stroke-count]",
        (el) => el.getAttribute("data-annotation-stroke-count"),
      );
      expect(strokeCountBefore).toBe("1");
      await page.keyboard.down("Control");
      await page.keyboard.press("z");
      await page.keyboard.up("Control");
      await new Promise((r) => setTimeout(r, 150));
      const drawAfterUndo = await page.evaluate(() => ({
        hasStrokeBadge: Boolean(document.querySelector("[data-annotation-stroke-count]")),
        leakedStudioUndo: (document.body.innerText ?? "").includes("Undid:"),
      }));
      expect(drawAfterUndo.hasStrokeBadge).toBe(false);
      expect(drawAfterUndo.leakedStudioUndo).toBe(false);
      await page.click('button[aria-label="退出涂鸦模式"]');

      // Switch to Warm Paper -> verify frosted porcelain Canvas Pill + Range Popover validation + Δ duration!
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 250));
      const paperPillBg = await page.$eval(
        ".cut-canvas-pill",
        (el) => getComputedStyle(el).backgroundColor,
      );
      expect(paperPillBg).toContain("251, 250, 247");

      await page.click('[data-overlay-tool="range"]');
      await page.waitForSelector('[data-testid="annotation-range-popover"]');
      await page.click('input[aria-label="开始时间（秒）"]', { count: 3 });
      await page.keyboard.type("4.00");
      await page.click('input[aria-label="结束时间（秒）"]', { count: 3 });
      await page.keyboard.type("2.00");
      await waitForText(page, "结束时间必须大于开始时间");

      await page.click('input[aria-label="结束时间（秒）"]', { count: 3 });
      await page.keyboard.type("6.50");
      await page.waitForSelector('[data-testid="annotation-range-duration"]');
      const deltaText = await page.$eval(
        '[data-testid="annotation-range-duration"]',
        (el) => el.textContent?.trim() ?? "",
      );
      expect(deltaText).toBe("Δ 2.50s");
      await maybeScreenshot(page, "r3-10-canvas-range-paper-1440.png");
      await clickButtonByText(page, "添加时间段", {
        rootSelector: '[data-testid="annotation-range-popover"]',
      });

      // 9. TerminalDrawer (Warm Paper + PTY exit -> closed -> inline Reconnect recovery) + FloatingPanelWindow
      await clickButtonByText(page, "终端", { exact: true });
      await page.waitForSelector('[data-terminal-drawer="true"]', { timeout: 15_000 });
      await page.waitForSelector('[data-terminal-status="ready"]', { timeout: 15_000 });
      await maybeScreenshot(page, "r3-11-terminal-paper-1440.png");

      // Trigger PTY exit -> verify closed badge + inline "重连" button recovers cleanly to ready
      await page.click(".cut-xterm-host");
      await page.keyboard.type("exit\r");
      await page.waitForSelector('[data-terminal-status="closed"]', { timeout: 15_000 });
      await clickButtonByText(page, "重连", { rootSelector: '[data-terminal-drawer="true"]' });
      await page.waitForSelector('[data-terminal-status="ready"]', { timeout: 15_000 });

      // Switch back to Dark Studio, Float Terminal + Float Brand Kit -> verify active top-most focus, promotion on close & detached MD toggle!
      await page.click('button[aria-label="切换主题"]');
      await new Promise((r) => setTimeout(r, 200));
      await page.click('button[aria-label="悬浮终端"]');
      await page.waitForSelector('[data-floating-panel="terminal"]');

      await page.click('button[data-creative-tab="brand_kit"]');
      await waitForText(page, "品牌标识");
      await page.click('button[aria-label="悬浮品牌规范面板"]');
      await page.waitForSelector('[data-floating-panel="creative"]');

      const floatingCheck = await page.evaluate(() => {
        const creative = document.querySelector<HTMLElement>('[data-floating-panel="creative"]');
        const term = document.querySelector<HTMLElement>('[data-floating-panel="terminal"]');
        return {
          creativeTop: creative?.getAttribute("data-active-top"),
          termTop: term?.getAttribute("data-active-top"),
          hasDetachedMdToggle: Boolean(
            creative?.querySelector('[data-testid="brandkit-md-toggle"]'),
          ),
        };
      });
      expect(floatingCheck.creativeTop).toBe("true");
      expect(floatingCheck.termTop).toBe("false");
      expect(floatingCheck.hasDetachedMdToggle).toBe(true);
      await maybeScreenshot(page, "r3-12-floating-windows-dark-1440.png");

      // Dock Brand Kit -> Terminal (sole remaining floating window) must immediately become data-active-top="true"!
      await page.click('button[aria-label="停靠 品牌规范"]');
      await page.waitForFunction(
        () =>
          document.querySelector('[data-floating-panel="terminal"]')?.getAttribute("data-active-top") ===
          "true",
        { timeout: 8_000 },
      );
      const termPromotedTop = await page.$eval(
        '[data-floating-panel="terminal"]',
        (el) => el.getAttribute("data-active-top"),
      );
      expect(termPromotedTop).toBe("true");
      await page.click('button[aria-label="停靠 终端"]');

      // 10. Mobile 390x844 audit: Brand Kit & Script drawer zero overflow
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForFunction(() => window.innerWidth === 390, { timeout: 8_000 });
      await new Promise((r) => setTimeout(r, 200));
      const mobileOverflowBrand = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(mobileOverflowBrand).toBe(false);
      await maybeScreenshot(page, "r3-13-mobile-brandkit-dark-390.png");

      // 11. StandalonePanelView: narrow 260x640 chat + 440x700 script in Warm Paper (with SRT/VTT & Open Studio link)
      const standaloneChat = await context!.newPage();
      await standaloneChat.setViewport({ width: 260, height: 640 });
      await standaloneChat.goto(
        `${baseUrl}/#project/${encodeURIComponent(projectId)}?standalone=chat`,
        { waitUntil: "domcontentloaded" },
      );
      await standaloneChat.waitForSelector('[data-standalone-panel="chat"]', { timeout: 15_000 });
      await waitForText(standaloneChat, "已完成首屏排版与时间轴节奏精修", 20_000);
      const standalone260Audit = await standaloneChat.evaluate(() => ({
        hasOpenStudio: Boolean(document.querySelector('[data-testid="standalone-open-studio"]')),
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      }));
      expect(standalone260Audit.hasOpenStudio).toBe(true);
      expect(standalone260Audit.overflow).toBe(false);
      await maybeScreenshot(standaloneChat, "r3-14-standalone-chat-260.png");
      await standaloneChat.close();

      const standaloneScript = await context!.newPage();
      await standaloneScript.setViewport({ width: 440, height: 700 });
      await standaloneScript.goto(
        `${baseUrl}/#project/${encodeURIComponent(projectId)}?standalone=script`,
        { waitUntil: "domcontentloaded" },
      );
      await standaloneScript.waitForSelector('[data-standalone-panel="script"]', { timeout: 15_000 });
      await waitForText(standaloneScript, "SRT", 15_000);
      await standaloneScript.click('button[aria-label="切换主题"]');
      await standaloneScript.waitForFunction(
        () => document.documentElement.getAttribute("data-theme") === "paper",
        { timeout: 8_000 },
      );
      await maybeScreenshot(standaloneScript, "r3-15-standalone-script-paper-440.png");
      await standaloneScript.close();

      // Verify Standalone Terminal has zero duplicate "终端" header label
      const standaloneTerm = await context!.newPage();
      await standaloneTerm.setViewport({ width: 560, height: 380 });
      await standaloneTerm.goto(
        `${baseUrl}/#project/${encodeURIComponent(projectId)}?standalone=terminal`,
        { waitUntil: "domcontentloaded" },
      );
      await standaloneTerm.waitForSelector('[data-terminal-status="ready"]', { timeout: 15_000 });
      const standaloneTermCount = await standaloneTerm.evaluate(
        () => (document.body.innerText.match(/终端/g) ?? []).length,
      );
      expect(standaloneTermCount).toBe(1);
      await standaloneTerm.close();

      await page.close();

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
    },
    120_000,
  );
});
