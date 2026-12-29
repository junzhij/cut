import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { sanitizeStreamEventPayload } from "@cut/agent-bridge";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const CHROMIUM_PATH = "/usr/bin/chromium";
const SCREENSHOT_DIR = process.env.CUT_APP_MCP_SCREENSHOTS || "";
const MCP_CLI_DIST = resolve(import.meta.dir, "../../../mcp-studio/dist/cli.js");

function makeSyntheticMp4(
  outPath: string,
  sourceExpr = "testsrc=duration=2:size=360x640:rate=24",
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

async function maybeScreenshot(page: Page, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  await page.screenshot({ path: join(SCREENSHOT_DIR, filename) });
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function runExternalAppMcpSession(
  env: Record<string, string>,
  calls: Array<{ id: number; method: string; params?: Record<string, unknown> }>,
): Promise<Map<number, JsonRpcResponse>> {
  return await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [MCP_CLI_DIST, "--scope=app"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? homedir(),
        ...env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses = new Map<number, JsonRpcResponse>();
    let stdoutBuf = "";
    let stderrBuf = "";
    const expectedIds = new Set(calls.map((c) => c.id));

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(
        new Error(
          `Timed out waiting for MCP stdio responses. Got ${responses.size}/${expectedIds.size}. stderr=${stderrBuf}`,
        ),
      );
    }, 25_000);

    child.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      let newlineIdx = stdoutBuf.indexOf("\n");
      while (newlineIdx >= 0) {
        const line = stdoutBuf.slice(0, newlineIdx).trim();
        stdoutBuf = stdoutBuf.slice(newlineIdx + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line) as JsonRpcResponse;
            if (typeof parsed.id === "number") {
              responses.set(parsed.id, parsed);
            }
          } catch {
            // ignore non-JSON lines if any
          }
        }
        newlineIdx = stdoutBuf.indexOf("\n");
      }

      if (responses.size >= expectedIds.size) {
        clearTimeout(timer);
        child.stdin.end();
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });

    child.on("close", () => {
      clearTimeout(timer);
      if (responses.size < expectedIds.size) {
        rejectPromise(
          new Error(
            `MCP child exited early (${responses.size}/${expectedIds.size}). stderr=${stderrBuf}`,
          ),
        );
        return;
      }
      resolvePromise(responses);
    });

    for (const req of calls) {
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          method: req.method,
          ...(req.params ? { params: req.params } : {}),
        })}\n`,
      );
    }
  });
}

describe("Application-Level MCP (cut_app) Settings Connection Center & Live SSE Sync E2E (Real Chromium)", () => {
  let rootDir = "";
  let tokenFilePath = "";
  let verticalVideoPath = "";
  let server: CutRunningServer | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let baseUrl = "";
  let prevFsRoots: string | undefined;
  const token = "app-level-mcp-e2e-master-token";

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server5xx: string[] = [];

  beforeAll(async () => {
    if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true });
    rootDir = mkdtempSync(join(tmpdir(), "cut-app-mcp-e2e-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = [homedir(), rootDir].join(delimiter);

    tokenFilePath = join(rootDir, "auth.token");
    writeFileSync(tokenFilePath, `${token}\n`, { mode: 0o600 });
    verticalVideoPath = join(rootDir, "mcp-vertical-hero.mp4");
    makeSyntheticMp4(verticalVideoPath);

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
    "renders cut_app External MCP Connection Center across Dark/Paper/Mobile and syncs external stdio MCP project creation live via SSE without route hijacking",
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

      // ── 1. Unlock Home ─────────────────────────────────────────────────────
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#cut-auth-token", { timeout: 20_000 });
      await page.type("#cut-auth-token", token);
      await clickButtonByText(page, "解锁工作台");
      await waitForText(page, "开始新的视频工程");

      // ── 2. Open Settings Modal -> Verify cut_app Connection Center (Dark 1440)
      await page.click('button[aria-label="设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="settings-app-mcp-section"]', { timeout: 10_000 });

      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="settings-app-mcp-section"]');
        el?.scrollIntoView({ block: "end" });
      });

      await waitForText(page, "应用级 MCP 外部接入（cut_app）");
      await waitForText(page, "22 个应用级工具");
      await waitForText(page, `本机免重启自动读取 ${tokenFilePath}`);
      const tokenBadgeText = await page.$eval(
        '[data-testid="settings-app-mcp-token-badge"]',
        (el) => el.textContent ?? "",
      );
      expect(tokenBadgeText).toContain(tokenFilePath);
      expect(tokenBadgeText).not.toContain("~/.cut/auth.token");

      // Verify all 4 external client snippet tabs render valid cut_app --scope=app configs
      for (const tabId of ["claude_cli", "codex_toml", "desktop_json", "antigravity"] as const) {
        await page.click(`[data-testid="settings-mcp-tab-${tabId}"]`);
        const codeText = await page.$eval(
          '[data-testid="settings-app-mcp-code"]',
          (el) => el.textContent ?? "",
        );
        expect(codeText).toContain("cut_app");
        expect(codeText).toContain("--scope=app");
      }

      // Switch back to Claude Code CLI tab and click Copy Config
      await page.click('[data-testid="settings-mcp-tab-claude_cli"]');
      await page.click('[data-testid="settings-copy-app-mcp"]');
      await waitForText(page, "已复制");
      await maybeScreenshot(page, "app-mcp-01-settings-dark-1440.png");

      // ── 3. Paper Theme Verification (1440×900) ─────────────────────────────
      await page.click('button[aria-label="关闭设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', {
        hidden: true,
        timeout: 10_000,
      });

      await page.click('button[aria-label="切换主题"]');
      await page.click('button[aria-label="设置"]');
      await page.waitForSelector('[data-testid="settings-app-mcp-section"]', { timeout: 10_000 });
      await page.click('[data-testid="settings-mcp-tab-antigravity"]');
      const paperTabContrast = await page.evaluate(() => {
        const active = document.querySelector<HTMLElement>(
          '[data-testid="settings-mcp-tab-antigravity"]',
        );
        const inactive = document.querySelector<HTMLElement>(
          '[data-testid="settings-mcp-tab-claude_cli"]',
        );
        return {
          activeAttr: active?.getAttribute("data-active"),
          ariaSelected: active?.getAttribute("aria-selected"),
          activeBg: active ? getComputedStyle(active).backgroundColor : "",
          inactiveBg: inactive ? getComputedStyle(inactive).backgroundColor : "",
        };
      });
      expect(paperTabContrast.activeAttr).toBe("true");
      expect(paperTabContrast.ariaSelected).toBe("true");
      expect(paperTabContrast.activeBg).not.toBe(paperTabContrast.inactiveBg);
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="settings-app-mcp-section"]');
        el?.scrollIntoView({ block: "end" });
      });
      await maybeScreenshot(page, "app-mcp-02-settings-paper-1440.png");

      // ── 4. Mobile 390×844 Responsive Verification (Zero Horizontal Overflow)
      await page.click('button[aria-label="关闭设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', {
        hidden: true,
        timeout: 10_000,
      });
      // Switch back to dark studio theme
      await page.click('button[aria-label="切换主题"]');

      await page.setViewport({ width: 390, height: 844 });
      await page.click('button[aria-label="设置"]');
      await page.waitForSelector('[data-testid="settings-app-mcp-section"]', { timeout: 10_000 });
      await page.click('[data-testid="settings-mcp-tab-desktop_json"]');
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="settings-app-mcp-section"]');
        el?.scrollIntoView({ block: "end" });
      });
      const mobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(mobileOverflow).toBeLessThanOrEqual(0);
      await maybeScreenshot(page, "app-mcp-03-mobile-390x844.png");

      // ── 5. Live External MCP Stdio -> Home SSE Sync (No Route Hijacking!) ──
      await page.click('button[aria-label="关闭设置"]');
      await page.waitForSelector('[data-testid="settings-modal"]', {
        hidden: true,
        timeout: 10_000,
      });
      await page.setViewport({ width: 1440, height: 900 });
      await waitForText(page, "开始新的视频工程");

      const initialPathname = new URL(page.url()).pathname;
      expect(initialPathname).toBe("/");

      // Spawn external `cli.js --scope=app` WITHOUT CUT_MCP_SECRET or CUT_AUTH_TOKEN,
      // relying purely on loopback CUT_AUTH_TOKEN_FILE auto-discovery!
      const step1Responses = await runExternalAppMcpSession(
        {
          CUT_MCP_SERVER_URL: baseUrl,
          CUT_AUTH_TOKEN_FILE: tokenFilePath,
          CUT_MCP_SECRET: "",
          CUT_AUTH_TOKEN: "",
        },
        [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "e2e-external-client", version: "1.0.0" },
            },
          },
          { id: 2, method: "tools/list" },
          {
            id: 3,
            method: "tools/call",
            params: {
              name: "brand_upsert_kit",
              arguments: {
                name: "赛博矩阵品牌",
                tagline: "未来感高对比度视觉语言",
              },
            },
          },
          {
            id: 4,
            method: "tools/call",
            params: {
              name: "library_ingest_files",
              arguments: {
                paths: [verticalVideoPath],
                tags: ["竖屏", "主视觉"],
                defaultRoleTag: "镜头运动",
              },
            },
          },
        ],
      );

      const toolsList = step1Responses.get(2)?.result as { tools?: Array<{ name: string }> };
      expect(toolsList?.tools?.length).toBe(22);

      const brandPayload = JSON.parse(
        ((step1Responses.get(3)?.result as { content: Array<{ text: string }> }).content[0]?.text) ??
          "{}",
      ) as { ok: boolean; brandKit: { id: string } };
      expect(brandPayload.ok).toBe(true);

      const ingestPayload = JSON.parse(
        ((step1Responses.get(4)?.result as { content: Array<{ text: string }> }).content[0]?.text) ??
          "{}",
      ) as { ok: boolean; items: Array<{ id: string }> };
      expect(ingestPayload.ok).toBe(true);
      const heroItemId = ingestPayload.items[0]!.id;

      // Now invoke project_manage(create) from external MCP client while browser sits on Home!
      const step2Responses = await runExternalAppMcpSession(
        {
          CUT_MCP_SERVER_URL: baseUrl,
          CUT_AUTH_TOKEN_FILE: tokenFilePath,
          CUT_MCP_SECRET: "",
          CUT_AUTH_TOKEN: "",
        },
        [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "e2e-external-client", version: "1.0.0" },
            },
          },
          {
            id: 2,
            method: "tools/call",
            params: {
              name: "project_manage",
              arguments: {
                action: "create",
                name: "MCP远程创建竖屏短片",
                description: "外部 Agent 通过 cut_app 一键创建的 9:16 竖屏工程",
                aspectRatio: "9:16",
                duration: 15,
                brandKitId: brandPayload.brandKit.id,
                importLibraryItemIds: [heroItemId],
                referenceLibraryItemIds: [heroItemId],
              },
            },
          },
        ],
      );

      const createPayload = JSON.parse(
        ((step2Responses.get(2)?.result as { content: Array<{ text: string }> }).content[0]?.text) ??
          "{}",
      ) as {
        ok: boolean;
        project: { id: string; name: string };
        importedAssets: string[];
        importedReferences: Array<{ relativePath: string }>;
      };
      expect(createPayload.ok).toBe(true);
      expect(createPayload.importedAssets.length).toBe(1);
      expect(createPayload.importedReferences.length).toBe(1);

      // Verify Home gallery live-updates via `projects-change` SSE WITHOUT reloading or hijacking route!
      await waitForText(page, "MCP远程创建竖屏短片", 15_000);
      expect(new URL(page.url()).pathname).toBe("/");

      // Open Global Library Studio Modal on Home -> verify cut_app subtitle, Health Audit, Batch Organize & Mobile 390x844 3-pane responsiveness!
      await page.click('[data-testid="home-global-library-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await waitForText(page, "配套 cut_app 应用级 MCP");
      const modalText = await page.$eval(
        '[data-testid="global-library-modal"]',
        (el) => (el as HTMLElement).innerText ?? "",
      );
      expect(modalText).not.toContain("cut_library");

      // Open Health Audit banner -> filter Uncategorized -> Batch Organize with tags!
      await page.waitForSelector('[data-testid="library-health-btn"]', { timeout: 10_000 });
      await page.click('[data-testid="library-health-btn"]');
      await page.waitForSelector('[data-testid="library-audit-banner"]', { timeout: 10_000 });
      await waitForText(page, "未归类 1");

      await page.click('[data-testid="library-audit-filter-uncategorized"]');
      await waitForText(page, "进入批量整理");
      await waitForText(page, "多选整理");
      await page.click('[data-testid="library-audit-start-batch"]');
      await page.waitForSelector('[data-testid="library-batch-bar"]', { timeout: 10_000 });
      await page.click('[data-testid="library-batch-select-all"]');
      await waitForText(page, "退出批量模式（已选 1 项）");
      await waitForText(page, "多选已开启 (1)");
      await page.type('[data-testid="library-batch-tags-input"]', "E2E已体检");
      await page.click('[data-testid="library-batch-apply-btn"]');
      await waitForText(page, "已批量整理 1 项素材");
      const postBatchCard = await page.evaluate((id: string) => {
        const card = document.querySelector<HTMLElement>(`[data-testid="library-item-card-${id}"]`);
        const overflow = card?.querySelector<HTMLElement>(
          '[data-testid="library-card-tag-overflow"]',
        );
        const auditBtn = document.querySelector<HTMLElement>(
          '[data-testid="library-audit-start-batch"]',
        );
        const gridBtn = document.querySelector<HTMLElement>(
          '[data-testid="library-grid-batch-btn"]',
        );
        return {
          cardText: card?.innerText ?? "",
          overflowText: overflow?.innerText?.trim() ?? "",
          auditPressed: auditBtn?.getAttribute("aria-pressed"),
          gridPressed: gridBtn?.getAttribute("aria-pressed"),
        };
      }, heroItemId);
      expect(postBatchCard.cardText).toContain("#竖屏");
      expect(postBatchCard.cardText).toContain("#主视觉");
      expect(postBatchCard.overflowText).toBe("+1");
      expect(postBatchCard.auditPressed).toBe("false");
      expect(postBatchCard.gridPressed).toBe("false");
      await maybeScreenshot(page, "app-mcp-05-library-health-batch-dark-1440.png");

      // Verify Mobile 390x844 responsiveness inside Global Library Studio WITH an item selected AND mobile library-health-btn toggle reachability!
      await page.setViewport({ width: 390, height: 844 });
      await page.waitForSelector('[data-testid="library-mobile-tabs"]', { timeout: 10_000 });
      // Toggle health audit banner off and back on at 390x844 mobile viewport to confirm mobile reachability
      await page.waitForSelector('[data-testid="library-health-btn"]', { visible: true, timeout: 10_000 });
      await page.click('[data-testid="library-health-btn"]');
      await page.waitForSelector('[data-testid="library-audit-banner"]', { hidden: true, timeout: 5_000 });
      await page.click('[data-testid="library-health-btn"]');
      await page.waitForSelector('[data-testid="library-audit-banner"]', { visible: true, timeout: 5_000 });

      // Confirm asset card badge uses localized Chinese ("视频") rather than raw English ("VIDEO")
      const cardTextZh = await page.$eval(
        `[data-testid="library-item-card-${heroItemId}"]`,
        (el) => (el as HTMLElement).innerText ?? "",
      );
      expect(cardTextZh).toContain("视频");
      expect(cardTextZh).not.toContain("VIDEO");

      await page.click(`[data-testid="library-item-card-${heroItemId}"]`);
      await page.waitForSelector('[data-testid="library-mobile-back-to-grid"]', {
        timeout: 10_000,
      });
      const libMobileOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(libMobileOverflow).toBeLessThanOrEqual(0);
      await maybeScreenshot(page, "app-mcp-06-library-mobile-inspector-390x844.png");

      // Return to mobile asset grid via back button, then close modal & return to 1440x900
      await page.click('[data-testid="library-mobile-back-to-grid"]');
      await page.click('[data-testid="library-close-btn"]');
      await page.waitForSelector('[data-testid="global-library-modal"]', {
        hidden: true,
        timeout: 10_000,
      });
      await page.setViewport({ width: 1440, height: 900 });

      // Scroll project card into view for screenshot
      await page.evaluate(() => {
        const card = document.querySelector(`[data-project-card]`);
        card?.scrollIntoView({ block: "nearest" });
      });
      await maybeScreenshot(page, "app-mcp-04-live-home-sse-sync-1440.png");

      // ── 6. Real stdio library_preview + second project creation -> Live Chat ToolCallCapsule E2E
      const step3Responses = await runExternalAppMcpSession(
        {
          CUT_MCP_SERVER_URL: baseUrl,
          CUT_AUTH_TOKEN_FILE: tokenFilePath,
          CUT_MCP_SECRET: "",
          CUT_AUTH_TOKEN: "",
        },
        [
          {
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2024-11-05",
              capabilities: {},
              clientInfo: { name: "e2e-external-client", version: "1.0.0" },
            },
          },
          {
            id: 2,
            method: "tools/call",
            params: {
              name: "library_preview",
              arguments: { itemId: heroItemId, mode: "contact_sheet", frames: 4 },
            },
          },
          {
            id: 3,
            method: "tools/call",
            params: {
              name: "project_manage",
              arguments: {
                action: "create",
                name: "MCP联动跳转工程",
                aspectRatio: "16:9",
                duration: 8,
              },
            },
          },
        ],
      );

      const rawPreviewResult = step3Responses.get(2)?.result as {
        content: Array<Record<string, unknown>>;
      };
      expect(Array.isArray(rawPreviewResult?.content)).toBe(true);
      const rawSecondProjResult = step3Responses.get(3)?.result as {
        content: Array<{ type: string; text: string }>;
      };
      const secondProjPayload = JSON.parse(rawSecondProjResult.content[0]?.text ?? "{}") as {
        ok: boolean;
        project: { id: string; name: string };
      };
      expect(secondProjPayload.ok).toBe(true);
      const secondProjectId = secondProjPayload.project.id;

      // Seed a session on createPayload.project.id with real sanitized MCP tool_call_result envelopes:
      // - Claude Code array content blocks (`block.content`)
      // - Stringified `{ content: [...] }` MCP envelope (Codex / Antigravity)
      // - Failed tool call (`ok: false`) verifying broken entity chips are suppressed
      const { sessionsRepo } = server!.appHandle.context;
      const seededSession = sessionsRepo.create({
        projectId: createPayload.project.id,
        title: "cut_app 胶囊联动验证会话",
        agentId: "claude",
        model: "default",
        permissionMode: "auto",
        thinkingEffort: "medium",
        activeSkills: [],
      });
      const turnId = "turn_cut_app_capsules_e2e";
      sessionsRepo.createTurn({
        id: turnId,
        sessionId: seededSession.id,
        seqStart: 1,
        prompt: "预览全局库素材、检查品牌规范并创建联动工程",
        pendingEdits: [],
        mentions: [],
        preSnapshotOid: null,
        agentId: "claude",
        model: "default",
      });
      const emitSeeded = (type: Parameters<typeof sessionsRepo.appendStreamEvent>[2], payload: Record<string, unknown>) =>
        sessionsRepo.appendStreamEvent(
          seededSession.id,
          turnId,
          type,
          sanitizeStreamEventPayload(type, payload),
        );

      emitSeeded("turn_started", { turnId, prompt: "预览全局库素材、检查品牌规范并创建联动工程" });
      // (a) library_preview with real stdio content array (text + base64 JPEG block)
      emitSeeded("tool_call_start", {
        callId: "call_preview_1",
        toolName: "mcp__cut_app__library_preview",
        args: { itemId: heroItemId, mode: "contact_sheet" },
      });
      emitSeeded("tool_call_result", {
        callId: "call_preview_1",
        toolName: "mcp__cut_app__library_preview",
        ok: true,
        result: rawPreviewResult.content,
      });
      // (b) brand_upsert_kit with Claude Code array block.content (no kitId in args -> must unwrap array output!)
      emitSeeded("tool_call_start", {
        callId: "call_brand_1",
        toolName: "mcp__cut_app__brand_upsert_kit",
        args: { name: "赛博矩阵品牌" },
      });
      emitSeeded("tool_call_result", {
        callId: "call_brand_1",
        toolName: "mcp__cut_app__brand_upsert_kit",
        ok: true,
        result: (step1Responses.get(3)?.result as { content: unknown[] }).content,
      });
      // (c) project_manage(create) with stringified { content: [...] } envelope
      emitSeeded("tool_call_start", {
        callId: "call_proj_1",
        toolName: "mcp__cut_app__project_manage",
        args: { action: "create", name: "MCP联动跳转工程" },
      });
      emitSeeded("tool_call_result", {
        callId: "call_proj_1",
        toolName: "mcp__cut_app__project_manage",
        ok: true,
        result: JSON.stringify(rawSecondProjResult),
      });
      // (d) Failed brand_get_kit -> must NOT render a broken brand chip for bk_ghost_missing
      emitSeeded("tool_call_start", {
        callId: "call_brand_err",
        toolName: "mcp__cut_app__brand_get_kit",
        args: { kitId: "bk_ghost_missing" },
      });
      const lastEv = emitSeeded("tool_call_result", {
        callId: "call_brand_err",
        toolName: "mcp__cut_app__brand_get_kit",
        ok: false,
        result: [{ type: "text", text: JSON.stringify({ ok: false, code: "BRAND_KIT_NOT_FOUND" }) }],
      });
      const doneEv = emitSeeded("turn_completed", { turnId, status: "completed" });
      sessionsRepo.finishTurn(turnId, {
        status: "completed",
        seqEnd: doneEv.seq ?? lastEv.seq,
      });

      // Click into the project to verify its 9:16 Studio workspace AND live ToolCallCapsule chips
      await page.click(`[data-project-card="${createPayload.project.id}"]`);
      await page.waitForFunction(
        (pid: string) =>
          window.location.hash.includes(`project/${pid}`) ||
          window.location.pathname.includes(`/project/${pid}`),
        { timeout: 20_000 },
        createPayload.project.id,
      );
      await waitForText(page, "MCP远程创建竖屏短片");

      // Verify inline library_preview contact-sheet image rendered and loaded cleanly
      await page.waitForSelector('[data-tool-media-previews="library_preview"] img', {
        timeout: 15_000,
      });
      await page.waitForFunction(
        () => {
          const img = document.querySelector<HTMLImageElement>(
            '[data-tool-media-previews="library_preview"] img',
          );
          return Boolean(img && img.complete && img.naturalWidth > 0);
        },
        { timeout: 15_000 },
      );

      // Verify failed brand_get_kit did NOT emit a broken chip
      const ghostChip = await page.$('[data-tool-brand-chip="bk_ghost_missing"]');
      expect(ghostChip).toBeNull();

      // Wait for the 9:16 (1080x1920, 15s) Studio composition preview, transport & starter timeline clips to load!
      await waitForText(page, "00:00/00:15", 20_000);
      await waitForText(page, "HyperFrames Studio", 20_000);
      await page
        .waitForFunction(
          () => {
            const thumb = document.querySelector<HTMLImageElement>(
              '[data-composition-list] img, [aria-label^="打开合成"] img, [aria-label^="Open composition"] img',
            );
            return Boolean(thumb && thumb.complete && thumb.naturalWidth > 0);
          },
          { timeout: 10_000 },
        )
        .catch(() => undefined);

      const studio916State = await page.evaluate(() => {
        const panSurface = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
        const playerEl =
          panSurface?.querySelector<HTMLElement>("hyperframes-player") ??
          panSurface?.querySelector<HTMLElement>("iframe");
        const rect = playerEl?.getBoundingClientRect();
        const rightTabsStrip = Array.from(
          document.querySelectorAll<HTMLElement>(".hf-dock .dv-tabs-container"),
        ).find((strip) => strip.innerText.includes("设计"));
        return {
          bodyText: document.body.innerText ?? "",
          stageWidth: rect?.width ?? 0,
          stageHeight: rect?.height ?? 0,
          rightStripClipped: rightTabsStrip?.hasAttribute("data-clipped") ?? false,
          rightStripText: rightTabsStrip?.innerText ?? "",
        };
      });
      expect(studio916State.stageWidth).toBeGreaterThan(80);
      expect(studio916State.stageHeight).toBeGreaterThan(studio916State.stageWidth * 1.5);
      expect(studio916State.bodyText).not.toContain(
        "Drop media here or describe your video to start",
      );
      expect(studio916State.rightStripText).toContain("模糊");
      expect(studio916State.rightStripClipped).toBe(false);

      // Verify starter #title and #subtitle inside the live preview iframe are both visible & strictly non-overlapping!
      const previewFrame916 = page
        .frames()
        .find((f) => f !== page.mainFrame() && f.url().includes("/preview"));
      expect(previewFrame916).toBeDefined();
      const stageTextBoxes = await previewFrame916!.evaluate(() => {
        const title = document.getElementById("title")?.getBoundingClientRect();
        const subtitle = document.getElementById("subtitle")?.getBoundingClientRect();
        return {
          titleHeight: title?.height ?? 0,
          titleBottom: title?.bottom ?? 0,
          subtitleHeight: subtitle?.height ?? 0,
          subtitleTop: subtitle?.top ?? 0,
        };
      });
      expect(stageTextBoxes.titleHeight).toBeGreaterThan(30);
      expect(stageTextBoxes.subtitleHeight).toBeGreaterThan(15);
      expect(stageTextBoxes.subtitleTop).toBeGreaterThan(stageTextBoxes.titleBottom + 10);

      await maybeScreenshot(page, "app-mcp-07-chat-tool-capsules-dark-1440.png");

      // 1) Click data-tool-library-chip -> opens Global Library Modal focused on heroItemId; then Ctrl+K closes it and opens Command Palette!
      await page.waitForSelector(`[data-tool-library-chip="${heroItemId}"]`, { timeout: 10_000 });
      await page.click(`[data-tool-library-chip="${heroItemId}"]`);
      await page.waitForSelector('[data-testid="global-library-modal"]', { timeout: 10_000 });
      await page.waitForSelector('[data-testid="library-item-title-input"]', { timeout: 10_000 });

      await page.keyboard.down("Control");
      await page.keyboard.press("k");
      await page.keyboard.up("Control");
      await page.waitForSelector('[data-testid="global-library-modal"]', {
        hidden: true,
        timeout: 10_000,
      });
      await page.waitForSelector('[data-testid="command-palette-modal"]', { timeout: 10_000 });
      await page.keyboard.press("Escape");
      await page.waitForSelector('[data-testid="command-palette-modal"]', {
        hidden: true,
        timeout: 10_000,
      });

      // 2) Click data-tool-brand-chip -> opens Global Brand Kit Studio Modal showing "赛博矩阵品牌"
      await page.waitForSelector(`[data-tool-brand-chip="${brandPayload.brandKit.id}"]`, {
        timeout: 10_000,
      });
      await page.click(`[data-tool-brand-chip="${brandPayload.brandKit.id}"]`);
      await waitForText(page, "赛博矩阵品牌", 10_000);
      await page.keyboard.press("Escape");

      // 3) Start playback on 9:16 project, then click data-tool-project-chip -> switches cleanly to 16:9 (8s) #project/<secondProjectId> with zero stale stage aspect ratio!
      const playBtn = await page.$('button[aria-label="播放"], button[aria-label="Play"]');
      if (playBtn) {
        await playBtn.click();
        await new Promise((r) => setTimeout(r, 120));
      }
      await page.waitForSelector(`[data-tool-project-chip="${secondProjectId}"]`, {
        timeout: 10_000,
      });
      await page.click(`[data-tool-project-chip="${secondProjectId}"]`);
      await page.waitForFunction(
        (pid: string) => window.location.hash.includes(`project/${pid}`),
        { timeout: 15_000 },
        secondProjectId,
      );
      await waitForText(page, "MCP联动跳转工程", 15_000);
      await waitForText(page, "00:00/00:08", 20_000);
      const studio169State = await page.evaluate(() => {
        const panSurface = document.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
        const playerEl =
          panSurface?.querySelector<HTMLElement>("hyperframes-player") ??
          panSurface?.querySelector<HTMLElement>("iframe");
        const rect = playerEl?.getBoundingClientRect();
        return {
          stageWidth: rect?.width ?? 0,
          stageHeight: rect?.height ?? 0,
        };
      });
      expect(studio169State.stageHeight).toBeGreaterThan(80);
      expect(studio169State.stageWidth).toBeGreaterThan(studio169State.stageHeight * 1.5);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(server5xx).toEqual([]);
      await page.close();
    },
    120_000,
  );
});
