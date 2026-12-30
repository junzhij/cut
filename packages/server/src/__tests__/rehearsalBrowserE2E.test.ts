import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const SCREENSHOT_DIR =
  process.env.CUT_REHEARSAL_SCREENSHOT_DIR ?? join(tmpdir(), "cut-rehearsal-screenshots");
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

describe("AI Tool Calling Rehearsal Mode — Real Chromium Browser E2E", () => {
  let workDir: string;
  let projectsDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let internalSecret: string;
  let browser: Browser;
  let external = false;
  let context: BrowserContext;
  let page: Page;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server500s: string[] = [];

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    workDir = mkdtempSync(join(tmpdir(), "cut-rehearsal-e2e-"));
    projectsDir = join(workDir, "projects");

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "rehearsal-e2e-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir,
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    internalSecret = server.appHandle.context.tokenStore.internalMcpSecret;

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

  it("verifies translucent ghost previews, gliding AI cursor, Turbo controllable delay + quick Decline, Approval A/D stepping, typing safety, and Dark/Paper visuals", async () => {
    await page.goto(`${baseUrl}/?lang=en`, { waitUntil: "networkidle2" });
    await page.waitForSelector('input[type="password"]');
    await page.type('input[type="password"]', "rehearsal-e2e-token");
    await clickButtonByText(page, "Unlock Studio");
    await waitForText(page, "Projects");

    // Create a Blank Project and wait for browser WebMCP bridge
    await clickButtonByText(page, "Blank Project");
    await waitForText(page, "MCP: Browser", 25_000);
    await new Promise((r) => setTimeout(r, 500));

    const projectId = await page.evaluate(() => {
      const m = /^#project\/([^?]+)/.exec(window.location.hash);
      return m ? decodeURIComponent(m[1]!) : "";
    });
    expect(projectId).toBeTruthy();

    // Locate project index.html path from projects API
    const projectDir = await page.evaluate(async (pid: string) => {
      const r = await fetch("/api/cut/projects", { credentials: "same-origin" });
      const d = (await r.json()) as { projects: Array<{ id: string; dir: string }> };
      return d.projects.find((p) => p.id === pid)?.dir ?? "";
    }, projectId);
    expect(projectDir).toBeTruthy();
    const indexPath = join(projectDir, "index.html");

    // 1. Verify Rehearsal Controls Bar + Configurable Delay Seconds
    await page.waitForSelector('[data-rehearsal-controls="true"]');
    const initialMode = await page.$eval(
      '[data-rehearsal-mode-btn="turbo"]',
      (el) => el.getAttribute("aria-checked"),
    );
    expect(initialMode).toBe("true");

    // Open delay popover, verify Escape closes it when no rehearsal is previewing, then choose 3.0s
    await page.click('[data-rehearsal-delay-trigger="true"]');
    await page.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await page.focus('input[aria-label="Turbo preview delay slider"]');
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => !document.querySelector('[data-rehearsal-delay-popover="true"]'),
      { timeout: 4_000 },
    );

    await page.click('[data-rehearsal-delay-trigger="true"]');
    await page.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await clickButtonByText(page, "3s", true);
    const delayLabel = await page.$eval(
      '[data-rehearsal-delay-trigger="true"]',
      (el) => (el.textContent ?? "").trim(),
    );
    expect(delayLabel).toContain("3.0s");

    const savedCfg = await page.evaluate(() => localStorage.getItem("cut.rehearsal.v1") ?? "");
    expect(savedCfg).toContain('"turboDelaySec":3');

    // Find headline element handle via read-only studio_look
    let lookRes = await invokeMcp(projectId, "studio_look", { limit: 40 });
    for (let i = 0; i < 50 && lookRes.result.sceneStatus === "loading"; i++) {
      await new Promise((r) => setTimeout(r, 100));
      lookRes = await invokeMcp(projectId, "studio_look", { limit: 40 });
    }
    expect(lookRes.origin).toBe("browser");
    const elements = (lookRes.result.elements ?? []) as Array<{
      handle: string;
      label: string;
      tag: string;
    }>;
    const targetEl =
      elements.find((e) => e.tag.toLowerCase() === "h1" || /title|headline/i.test(e.label)) ??
      elements.find((e) => e.tag.toLowerCase() !== "section" && !e.label.includes("root")) ??
      elements[0];
    expect(targetEl).toBeDefined();
    const targetHandle = targetEl!.handle;

    // 2. TURBO MODE (3.0s) + Translucent Ghost Preview + AI Cursor + Quick Decline via 'D' key
    const htmlBeforeDecline = readFileSync(indexPath, "utf8");
    const setTextDeclinePromise = invokeMcp(projectId, "studio_set_text", {
      handle: targetHandle,
      text: "Declined Draft Headline",
    });

    await page.waitForSelector('[data-rehearsal-hud="true"]', { timeout: 8_000 });
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 8_000 });
    await page.waitForSelector('[data-rehearsal-cursor="true"]', { timeout: 8_000 });
    // Even with NO running chat turn (external MCP call), fallback InlineRehearsalCard + Turbo Pause button must appear!
    await page.waitForSelector('[data-thread-rehearsal-fallback="true"] [data-thread-rehearsal-card="true"]', {
      timeout: 6_000,
    });
    await page.waitForSelector('[data-thread-rehearsal-pause="true"]', { timeout: 6_000 });

    // Click inline Turbo Pause button -> pauses countdown, click again -> resumes
    await page.click('[data-thread-rehearsal-pause="true"]');
    await page.waitForFunction(
      () => (document.querySelector('[data-rehearsal-hud="true"]')?.textContent ?? "").includes("Paused"),
      { timeout: 4_000 },
    );
    await page.click('[data-thread-rehearsal-pause="true"]');
    await page.waitForFunction(
      () => (document.querySelector('[data-rehearsal-hud="true"]')?.textContent ?? "").includes("Turbo"),
      { timeout: 4_000 },
    );

    const ghostInspection = await page.evaluate(() => {
      const surf = document.querySelector('[data-preview-pan-surface="true"]');
      const surfRect = surf?.getBoundingClientRect();
      const ghost = document.querySelector('[data-rehearsal-ghost="studio_set_text"] > div');
      const cursor = document.querySelector('[data-rehearsal-cursor="true"]');
      const cursorPill = document.querySelector('[data-rehearsal-cursor-pill="true"]');
      const cursorPillRect = cursorPill?.getBoundingClientRect();
      const hud = document.querySelector('[data-rehearsal-hud="true"]');
      const hudRect = hud?.getBoundingClientRect();
      const acceptBtn = document.querySelector('[data-rehearsal-accept="true"]');
      const declineBtn = document.querySelector('[data-rehearsal-decline="true"]');
      const acceptRect = acceptBtn?.getBoundingClientRect();
      const declineRect = declineBtn?.getBoundingClientRect();
      const progress = document.querySelector('[data-rehearsal-progress="true"]');
      return {
        ghostOpacity: ghost ? Number.parseFloat(getComputedStyle(ghost).opacity) : 1,
        ghostText: ghost?.textContent ?? "",
        cursorVisible: Boolean(cursor && cursor.getBoundingClientRect().width > 0),
        cursorPillInsideSurface: Boolean(
          surfRect &&
            cursorPillRect &&
            cursorPillRect.left >= surfRect.left - 1 &&
            cursorPillRect.right <= surfRect.right + 1,
        ),
        hudText: hud?.textContent ?? "",
        hasProgress: Boolean(progress),
        hudInsideSurface: Boolean(
          surfRect &&
            hudRect &&
            hudRect.left >= surfRect.left - 1 &&
            hudRect.right <= surfRect.right + 1 &&
            hudRect.top >= surfRect.top + 38,
        ),
        buttonsInsideSurface: Boolean(
          surfRect &&
            acceptRect &&
            declineRect &&
            acceptRect.right <= surfRect.right + 1 &&
            declineRect.right <= surfRect.right + 1 &&
            declineRect.left >= acceptRect.right - 1,
        ),
      };
    });
    expect(ghostInspection.ghostOpacity).toBeGreaterThan(0.35);
    expect(ghostInspection.ghostOpacity).toBeLessThan(0.85);
    expect(ghostInspection.ghostText).toContain("Declined Draft Headline");
    expect(ghostInspection.cursorVisible).toBe(true);
    expect(ghostInspection.cursorPillInsideSurface).toBe(true);
    expect(ghostInspection.hasProgress).toBe(true);
    expect(ghostInspection.hudInsideSurface).toBe(true);
    expect(ghostInspection.buttonsInsideSurface).toBe(true);

    // Crucial: while counting down, disk HTML has NOT changed yet!
    expect(readFileSync(indexPath, "utf8")).toBe(htmlBeforeDecline);

    await page.screenshot({ path: join(SCREENSHOT_DIR, "01-turbo-ghost-set-text.png") });

    // Focus the Turbo delay <input type="range"> slider and verify P (pause) and D (decline) are NOT trapped!
    await page.click('[data-rehearsal-delay-trigger="true"]');
    await page.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await page.focus('input[aria-label="Turbo preview delay slider"]');
    await page.keyboard.press("p");
    await page.waitForFunction(
      () => (document.querySelector('[data-rehearsal-hud="true"]')?.textContent ?? "").includes("Paused"),
      { timeout: 4_000 },
    );

    // Press 'd' while <input type="range"> is STILL focused -> must quickly decline immediately!
    await page.keyboard.press("d");
    const declinedOut = await setTextDeclinePromise;
    expect(declinedOut.result.ok).toBe(false);
    expect(declinedOut.result.declined).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toBe(htmlBeforeDecline);

    // Also verify Escape while delay popover is open AND rehearsal IS previewing declines the rehearsal
    // without closing the popover, and a second Escape closes the popover cleanly!
    const escPopoverPromise = invokeMcp(projectId, "studio_set_text", {
      handle: targetHandle,
      text: "Esc Popover Draft",
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 8_000 });
    await page.focus('input[aria-label="Turbo preview delay slider"]');
    await page.keyboard.press("Escape");
    const escPopoverOut = await escPopoverPromise;
    expect(escPopoverOut.result.declined).toBe(true);
    expect(await page.$('[data-rehearsal-delay-popover="true"]')).not.toBeNull();

    // Now no rehearsal is previewing -> Escape closes the open delay popover cleanly
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => !document.querySelector('[data-rehearsal-delay-popover="true"]'),
      { timeout: 4_000 },
    );

    // Verify switching Turbo -> Approve closes an open delay popover (doesn't reopen on Turbo)
    await page.click('[data-rehearsal-delay-trigger="true"]');
    await page.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await page.click('[data-rehearsal-mode-btn="approve"]');
    await page.click('[data-rehearsal-mode-btn="turbo"]');
    expect(await page.$('[data-rehearsal-delay-popover="true"]')).toBeNull();

    // Pressing 'd' during rehearsal MUST NOT have switched canvas into Draw mode!
    const drawInputPresent = await page.$('input[placeholder="Sketch note…"]');
    expect(drawInputPresent).toBeNull();

    // 3. TURBO MODE (1.5s) Auto-Execution after Countdown -> studio_set_style
    await page.click('[data-rehearsal-delay-trigger="true"]');
    await page.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await clickButtonByText(page, "1.5s", true);

    const setStylePromise = invokeMcp(projectId, "studio_set_style", {
      handle: targetHandle,
      styles: { color: "#f5c542", "font-size": "96px" },
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "02-turbo-ghost-set-style.png") });

    // Let 1.5s countdown complete automatically
    const styleOut = await setStylePromise;
    expect(styleOut.result.ok).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toContain("#f5c542");

    // 4. APPROVAL MODE (step-by-step 'A' accept) -> studio_transform + Typing Safety Check
    await page.click('[data-rehearsal-mode-btn="approve"]');
    const approveChecked = await page.$eval(
      '[data-rehearsal-mode-btn="approve"]',
      (el) => el.getAttribute("aria-checked"),
    );
    expect(approveChecked).toBe("true");

    let transformResolved = false;
    const transformPromise = invokeMcp(projectId, "studio_transform", {
      handle: targetHandle,
      x: 180,
      y: -140,
      width: 780,
      height: 140,
      rotate: -6,
    }).then((r) => {
      transformResolved = true;
      return r;
    });

    await page.waitForSelector('[data-rehearsal-ghost="studio_transform"]', { timeout: 8_000 });
    // Wait 1.2s — Approval mode MUST stay paused indefinitely!
    await new Promise((r) => setTimeout(r, 1200));
    expect(transformResolved).toBe(false);

    // Measure where the ghost preview sits on screen BEFORE accepting, to prove it matches actual landing spot!
    const ghostTransformRect = await page.evaluate(() => {
      const el = document.querySelector('[data-rehearsal-ghost="studio_transform"]');
      const r = el?.getBoundingClientRect();
      const origin = el?.closest("[data-rehearsal-surface]")?.getBoundingClientRect();
      return r && origin
        ? {
            cx: ((r.left + r.width / 2 - origin.left) / origin.width) * 1920,
            cy: ((r.top + r.height / 2 - origin.top) / origin.height) * 1080,
          }
        : null;
    });
    expect(ghostTransformRect).not.toBeNull();
    await page.screenshot({ path: join(SCREENSHOT_DIR, "03-approve-ghost-transform.png") });

    // Typing safety check: typing 'a' or 'd' inside the composer MUST NOT trigger Accept/Decline
    const composerSel = 'textarea[placeholder*="Describe edits"]';
    await page.focus(composerSel);
    await page.type(composerSel, "ad");
    await new Promise((r) => setTimeout(r, 200));
    expect(transformResolved).toBe(false);
    // Clear and blur composer
    await page.evaluate((sel: string) => {
      const ta = document.querySelector<HTMLTextAreaElement>(sel);
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        setter?.call(ta, "");
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        ta.blur();
      }
    }, composerSel);

    // Now press 'a' outside input -> Accept immediately!
    await page.keyboard.press("a");
    const transformOut = await transformPromise;
    expect(transformOut.origin).toBe("browser");
    expect(transformOut.result.ok).toBe(true);
    const landedBox = transformOut.result.box as { x: number; y: number; width: number; height: number } | undefined;
    expect(landedBox).toBeDefined();
    // The approved ghost must sit where the element really lands (tolerance: ~2 screen px at this zoom)
    const landedCx = landedBox!.x + landedBox!.width / 2;
    const landedCy = landedBox!.y + landedBox!.height / 2;
    expect(Math.abs(ghostTransformRect!.cx - landedCx)).toBeLessThan(10);
    expect(Math.abs(ghostTransformRect!.cy - landedCy)).toBeLessThan(10);
    expect(landedCy).toBeLessThan(480);

    // 5. APPROVAL MODE -> studio_seek & studio_select are zero-friction 0ms navigation tools (no blocking Rehearsal!)
    const seekT0 = performance.now();
    const seekOut = await invokeMcp(projectId, "studio_seek", { time: 3.5 });
    expect(seekOut.result.ok).toBe(true);
    expect(performance.now() - seekT0).toBeLessThan(1500);
    expect(await page.$('[data-rehearsal-hud="true"]')).toBeNull();

    // 6. FULL SANDBOX AGENT TURN in Approval Mode: studio_seek runs instantly, Accept text ('a'), Decline style ('d')
    await page.focus(composerSel);
    await page.type(composerSel, 'Set text to "Approved Cinema" and make color #a78bfa');
    await page.evaluate((sel: string) => {
      document.querySelector<HTMLTextAreaElement>(sel)?.blur();
    }, composerSel);
    await clickButtonByText(page, "Send", true);

    // Operation 1 (first mutating op): studio_set_text -> verify both Canvas HUD & Inline Chat Card -> press 'a'
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 12_000 });
    await page.waitForSelector('[data-thread-rehearsal-card="true"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "05-approve-thread-and-canvas.png") });
    await page.keyboard.press("a");

    // Operation 2: studio_set_style (#a78bfa) -> press 'd' to DECLINE!
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 12_000 });
    await page.keyboard.press("d");

    // Wait for agent turn to complete cleanly
    await page.waitForFunction(
      () => (document.body.innerText ?? "").includes("completed"),
      { timeout: 15_000 },
    );

    const htmlAfterMixedTurn = readFileSync(indexPath, "utf8");
    expect(htmlAfterMixedTurn).toContain("Approved Cinema");
    expect(htmlAfterMixedTurn).not.toContain("#a78bfa");
    await waitForText(page, "declined", 5_000);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "06-turn-mixed-accept-decline.png") });

    // 7. CONCURRENT MULTI-CALL BURST (+1 queue badge, FIFO order, refreshed post-transform box)
    const burstMoveP = invokeMcp(projectId, "studio_transform", {
      handle: targetHandle,
      x: -140,
      y: 120,
    });
    const burstStyleP = invokeMcp(projectId, "studio_set_style", {
      handle: targetHandle,
      styles: { color: "#38bdf8" },
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_transform"]', { timeout: 8_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-rehearsal-hud="true"]')?.textContent ?? "").includes("+1"),
      { timeout: 5_000 },
    );
    await page.keyboard.press("a"); // accept transform -> promotes style
    const burstMoveOut = await burstMoveP;
    expect(burstMoveOut.result.ok).toBe(true);
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 8_000 });
    await page.keyboard.press("a"); // accept style
    const burstStyleOut = await burstStyleP;
    expect(burstStyleOut.result.ok).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toContain("#38bdf8");

    // 8. GSAP ANIMATION GHOSTS (studio_select runs instantly without blocking; legacy animation writes still rehearse)
    const selOut = await invokeMcp(projectId, "studio_select", { handle: targetHandle });
    expect(selOut.result.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 200));

    const inspectForAnim = await invokeMcp(projectId, "studio_inspect", { handle: targetHandle });
    const existingAnims = (inspectForAnim.result.animations ?? []) as Array<{ animationId: string }>;
    const firstAnimId = existingAnims[0]?.animationId ?? "anim-demo-0";

    const kfPromise = invokeMcp(projectId, "studio_add_keyframe", {
      handle: targetHandle,
      animationId: firstAnimId,
      percent: 50,
      properties: { x: 140, y: -90, scale: 1.12, rotation: 8, opacity: 0.7 },
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_add_keyframe"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "08-gsap-keyframe-ghost.png") });
    await page.keyboard.press("d"); // decline keyframe cleanly
    const kfOut = await kfPromise;
    expect(kfOut.result.declined).toBe(true);

    const delAnimPromise = invokeMcp(projectId, "studio_delete_animation", {
      handle: targetHandle,
      animationId: firstAnimId,
    });
    await page.waitForSelector('[data-rehearsal-ghost="studio_delete_animation"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 200));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "09-gsap-delete-ghost.png") });
    await page.keyboard.press("d");
    expect((await delAnimPromise).result.declined).toBe(true);

    // 9. LIVE STOP & STEER DURING ACTIVE APPROVAL + studio_transform DURING ACTIVE RUNNING TURN
    await page.focus(composerSel);
    await page.type(composerSel, 'Set text to "Running Turn Title" and make color #ef4444');
    await page.evaluate((sel: string) => {
      document.querySelector<HTMLTextAreaElement>(sel)?.blur();
    }, composerSel);
    await clickButtonByText(page, "Send", true);

    // Pause on studio_set_text during active turn -> ALSO test studio_transform works WHILE isRunning === true!
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 12_000 });
    const runningTransformP = invokeMcp(projectId, "studio_transform", {
      handle: targetHandle,
      x: 40,
      y: -30,
    });
    await page.keyboard.press("a"); // accept set_text -> promotes runningTransformP while turn is STILL running
    await page.waitForSelector('[data-rehearsal-ghost="studio_transform"]', { timeout: 10_000 });
    await page.keyboard.press("a"); // accept transform during running turn!
    const runningTransformOut = await runningTransformP;
    expect(runningTransformOut.result.ok).toBe(true);
    expect((runningTransformOut.result.applied as string[]) ?? []).toContain("move");

    // Now pause on studio_set_style (#ef4444) -> click Stop -> ghost MUST clear immediately!
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 12_000 });
    await clickButtonByText(page, "Stop", true);
    await page.waitForFunction(
      () => !document.querySelector('[data-rehearsal-hud="true"]'),
      { timeout: 6_000 },
    );
    await waitForText(page, "cancelled", 8_000);
    expect(readFileSync(indexPath, "utf8")).not.toContain("#ef4444");

    // Live Steer during active approval: start turn -> pause on studio_set_text -> submit Steer prompt!
    await page.focus(composerSel);
    await page.type(composerSel, 'Set text to "Old Steered Away"');
    await page.evaluate((sel: string) => {
      document.querySelector<HTMLTextAreaElement>(sel)?.blur();
    }, composerSel);
    await clickButtonByText(page, "Send", true);
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 12_000 });
    const oldTextCallId = await page.$eval(
      '[data-rehearsal-hud="true"]',
      (el) => el.getAttribute("data-rehearsal-call-id") ?? "",
    );
    expect(oldTextCallId).toBeTruthy();

    const steerSel = 'textarea[placeholder*="Enter to steer"]';
    await page.focus(steerSel);
    await page.type(steerSel, 'Set text to "Steered Final"');
    await page.evaluate((sel: string) => {
      document.querySelector<HTMLTextAreaElement>(sel)?.blur();
    }, steerSel);
    await clickButtonByText(page, "Steer", true);

    // Wait for old call to be cancelled and NEW steered turn's studio_set_text to appear with a distinct callId
    await page.waitForFunction(
      (prevId: string) => {
        const hud = document.querySelector('[data-rehearsal-hud="true"]');
        const ghost = document.querySelector('[data-rehearsal-ghost="studio_set_text"]');
        const nextId = hud?.getAttribute("data-rehearsal-call-id") ?? "";
        return Boolean(ghost && nextId && nextId !== prevId);
      },
      { timeout: 12_000 },
      oldTextCallId,
    );
    const steeredGhostText = await page.$eval(
      '[data-rehearsal-ghost="studio_set_text"]',
      (el) => el.textContent ?? "",
    );
    expect(steeredGhostText).toContain("Steered Final");
    await page.keyboard.press("a");
    await page.waitForFunction(
      () => !document.querySelector('[data-rehearsal-hud="true"]'),
      { timeout: 10_000 },
    );
    await new Promise((r) => setTimeout(r, 400));
    expect(readFileSync(indexPath, "utf8")).toContain("Steered Final");
    expect(readFileSync(indexPath, "utf8")).not.toContain("Old Steered Away");

    // 10. DUAL-STUDIO CONCURRENT REHEARSAL + ?standalone=chat ISOLATION + LIVE refreshDescriptor + REMOTE PAUSE
    const otherProjectMeta = await page.evaluate(async () => {
      const r = await fetch("/api/cut/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ name: "Project B Isolation", mode: "blank" }),
      });
      const d = (await r.json()) as { project?: { id: string; dir: string } };
      return { id: d.project?.id ?? "", dir: d.project?.dir ?? "" };
    });
    const otherProjectId = otherProjectMeta.id;
    const otherIndexPath = join(otherProjectMeta.dir, "index.html");
    expect(otherProjectId).toBeTruthy();
    expect(otherProjectId).not.toBe(projectId);

    // Open a SECOND FULL StudioWorkspace tab for Project B + popped-out ?standalone=chat for both projects
    const projectBStudioPage = await context.newPage();
    await projectBStudioPage.setViewport({ width: 1280, height: 800 });
    await projectBStudioPage.goto(
      `${baseUrl}/?lang=en#project/${encodeURIComponent(otherProjectId)}`,
      { waitUntil: "networkidle2" },
    );
    await waitForText(projectBStudioPage, "MCP: Browser", 25_000);
    await projectBStudioPage.waitForSelector('[data-rehearsal-controls="true"]', {
      timeout: 15_000,
    });

    const otherProjectStandalonePage = await context.newPage();
    await otherProjectStandalonePage.setViewport({ width: 440, height: 760 });
    await otherProjectStandalonePage.goto(
      `${baseUrl}/?lang=en#project/${encodeURIComponent(otherProjectId)}?standalone=chat`,
      { waitUntil: "networkidle2" },
    );
    await otherProjectStandalonePage.waitForSelector('[data-rehearsal-controls="true"]', {
      timeout: 15_000,
    });

    const standalonePage = await context.newPage();
    await standalonePage.setViewport({ width: 440, height: 760 });
    await standalonePage.goto(
      `${baseUrl}/?lang=en#project/${encodeURIComponent(projectId)}?standalone=chat`,
      { waitUntil: "networkidle2" },
    );
    await standalonePage.waitForSelector('[data-rehearsal-controls="true"]', { timeout: 15_000 });

    // Record BroadcastChannel rehearsal_state snapshots arriving at Project A's ?standalone=chat
    await standalonePage.evaluate(() => {
      const log: Array<{ callId: string | null; targetText: string | null; paused: boolean }> = [];
      (window as unknown as Record<string, unknown>).__rehearsalSyncLog = log;
      const ch = new BroadcastChannel("cut-studio-sync");
      ch.addEventListener("message", (ev) => {
        const d = ev.data as {
          type?: string;
          projectId?: string;
          snapshot?: {
            paused?: boolean;
            activeItem?: { callId?: string; descriptor?: { target?: { text?: string | null } } } | null;
          };
        };
        if (d?.type === "rehearsal_state") {
          log.push({
            callId: d.snapshot?.activeItem?.callId ?? null,
            targetText: d.snapshot?.activeItem?.descriptor?.target?.text ?? null,
            paused: Boolean(d.snapshot?.paused),
          });
        }
      });
    });

    // Find Project B's target handle
    const lookBRes = await invokeMcp(otherProjectId, "studio_look", { limit: 40 });
    expect(lookBRes.origin).toBe("browser");
    const elementsB = (lookBRes.result.elements ?? []) as Array<{
      handle: string;
      label: string;
      tag: string;
    }>;
    const targetHandleB =
      (
        elementsB.find((e) => e.tag.toLowerCase() === "h1" || /title|headline/i.test(e.label)) ??
        elementsB[0]
      )!.handle;

    // Project A (in Approve mode) starts a queued 2-call burst: set_text -> set_style
    await page.bringToFront();
    let projABurst1Resolved = false;
    const projABurst1P = invokeMcp(projectId, "studio_set_text", {
      handle: targetHandle,
      text: "Popout Accepted",
    }).then((res) => {
      projABurst1Resolved = true;
      return res;
    });
    const projABurst2P = invokeMcp(projectId, "studio_set_style", {
      handle: targetHandle,
      styles: { color: "#10b981" },
    });

    await page.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', { timeout: 10_000 });
    await page.waitForFunction(
      () => (document.querySelector('[data-rehearsal-hud="true"]')?.textContent ?? "").includes("+1"),
      { timeout: 6_000 },
    );

    // Now switch Project B's FULL Studio tab to Turbo (0.5s) and run a concurrent mutation on Project B!
    // Project A's paused Approval operation MUST NOT be hijacked or leaked into Project B!
    await projectBStudioPage.bringToFront();
    expect(await projectBStudioPage.$('[data-rehearsal-hud="true"]')).toBeNull();
    await projectBStudioPage.click('[data-rehearsal-mode-btn="turbo"]');
    await projectBStudioPage.click('[data-rehearsal-delay-trigger="true"]');
    await projectBStudioPage.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await clickButtonByText(projectBStudioPage, "0.5s", true);

    const projBTextP = invokeMcp(otherProjectId, "studio_set_text", {
      handle: targetHandleB,
      text: "Project B Independent",
    });
    await projectBStudioPage.waitForSelector('[data-rehearsal-ghost="studio_set_text"]', {
      timeout: 8_000,
    });
    // Project B's ?standalone=chat shows ONLY Project B's text, never Project A's!
    await otherProjectStandalonePage.bringToFront();
    await otherProjectStandalonePage.waitForFunction(
      () =>
        (document.querySelector('[data-thread-rehearsal-card="true"]')?.textContent ?? "").includes(
          "Project B Independent",
        ),
      { timeout: 6_000 },
    );
    await projectBStudioPage.bringToFront();
    const projBOut = await projBTextP;
    expect(projBOut.result.ok).toBe(true);
    expect(readFileSync(otherIndexPath, "utf8")).toContain("Project B Independent");
    expect(readFileSync(otherIndexPath, "utf8")).not.toContain("Popout Accepted");

    // Verify Project B's ?standalone=chat is now empty and pressing D/A there cannot touch Project A!
    await otherProjectStandalonePage.bringToFront();
    await otherProjectStandalonePage.waitForFunction(
      () => !document.querySelector('[data-thread-rehearsal-card="true"]'),
      { timeout: 6_000 },
    );
    await otherProjectStandalonePage.keyboard.press("d");
    await otherProjectStandalonePage.keyboard.press("a");
    await new Promise((r) => setTimeout(r, 200));

    // Confirm Project A's first queued op is STILL waiting in Approve mode (zero hijack!)
    expect(projABurst1Resolved).toBe(false);
    expect(readFileSync(indexPath, "utf8")).not.toContain("Popout Accepted");

    // In Project A's popped-out ?standalone=chat, press 'a' to accept burst #1 (studio_set_text) ->
    // promotes burst #2 (studio_set_style) and republishes its refreshed descriptor ("Popout Accepted")!
    await standalonePage.bringToFront();
    await standalonePage.waitForSelector('[data-thread-rehearsal-card="true"]', { timeout: 10_000 });
    await standalonePage.keyboard.press("a");
    await page.bringToFront();
    const projABurst1Out = await projABurst1P;
    expect(projABurst1Out.result.ok).toBe(true);
    expect(readFileSync(indexPath, "utf8")).toContain("Popout Accepted");

    // Wait for promoted burst #2 in ?standalone=chat AND verify refreshed descriptor text arrived!
    await standalonePage.bringToFront();
    await standalonePage.waitForFunction(
      () =>
        (document.querySelector('[data-thread-rehearsal-card="true"]')?.textContent ?? "").includes(
          "Set Style",
        ),
      { timeout: 10_000 },
    );
    await standalonePage.waitForFunction(
      () => {
        const log =
          ((window as unknown as Record<string, unknown>).__rehearsalSyncLog as Array<{
            targetText: string | null;
          }>) ?? [];
        return log.some((entry) => entry.targetText === "Popout Accepted");
      },
      { timeout: 8_000 },
    );

    // From inside Project A's ?standalone=chat, switch Project A to Turbo (5s) via remote rehearsal_config,
    // click [data-thread-rehearsal-pause="true"] to pause remotely, verify Warm Paper narrow 260px zero overflow!
    await standalonePage.click('[data-rehearsal-mode-btn="turbo"]');
    await standalonePage.click('[data-rehearsal-delay-trigger="true"]');
    await standalonePage.waitForSelector('[data-rehearsal-delay-popover="true"]');
    await clickButtonByText(standalonePage, "5s", true);
    await standalonePage.waitForSelector('[data-thread-rehearsal-pause="true"]', { timeout: 6_000 });
    await standalonePage.click('[data-thread-rehearsal-pause="true"]');
    await standalonePage.waitForFunction(
      () =>
        (document.querySelector('[data-thread-rehearsal-card="true"]')?.textContent ?? "").includes(
          "Paused",
        ),
      { timeout: 6_000 },
    );

    // Check narrow 260px sidebar width in Dark Studio and Warm Paper while paused (zero overflow/overlap + screenshot)
    await standalonePage.setViewport({ width: 260, height: 640 });
    await new Promise((r) => setTimeout(r, 150));
    const narrowDarkCheck = await standalonePage.evaluate(() => {
      const card = document.querySelector('[data-thread-rehearsal-card="true"]');
      card?.scrollIntoView({ block: "end" });
      const approveRect = document
        .querySelector('[data-rehearsal-mode-btn="approve"]')
        ?.getBoundingClientRect();
      const minusRect = document
        .querySelector('[aria-label="Decrease turbo rehearsal delay"]')
        ?.getBoundingClientRect();
      const controlsNoOverlap = Boolean(
        approveRect &&
          minusRect &&
          (approveRect.right <= minusRect.left + 1 || minusRect.top >= approveRect.bottom - 1),
      );
      const cardRect = card?.getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        controlsNoOverlap,
        cardFitsWidth: Boolean(cardRect && cardRect.right <= window.innerWidth + 1),
      };
    });
    expect(narrowDarkCheck.overflow).toBe(false);
    expect(narrowDarkCheck.controlsNoOverlap).toBe(true);
    expect(narrowDarkCheck.cardFitsWidth).toBe(true);

    await standalonePage.click('button[aria-label="Toggle theme"]');
    await new Promise((r) => setTimeout(r, 200));
    const narrowPaperOverflow = await standalonePage.evaluate(() => {
      document.querySelector('[data-thread-rehearsal-card="true"]')?.scrollIntoView({ block: "end" });
      return document.documentElement.scrollWidth > window.innerWidth + 1;
    });
    expect(narrowPaperOverflow).toBe(false);
    await standalonePage.screenshot({
      path: join(SCREENSHOT_DIR, "10-standalone-narrow-paper-paused.png"),
    });

    // Confirm Studio (Project A) is ALSO paused, then resume & decline cleanly from ?standalone=chat
    await page.bringToFront();
    const studioPausedText = await page.$eval(
      '[data-rehearsal-hud="true"]',
      (el) => el.textContent ?? "",
    );
    expect(studioPausedText).toContain("Paused");

    await standalonePage.bringToFront();
    await standalonePage.click('[data-thread-rehearsal-pause="true"]');
    await standalonePage.waitForFunction(
      () =>
        (document.querySelector('[data-thread-rehearsal-card="true"]')?.textContent ?? "").includes(
          "Turbo",
        ),
      { timeout: 6_000 },
    );
    await standalonePage.keyboard.press("d");
    await page.bringToFront();
    const projABurst2Out = await projABurst2P;
    expect(projABurst2Out.result.declined).toBe(true);
    expect(readFileSync(indexPath, "utf8")).not.toContain("#10b981");

    // Restore Approve mode on Project A for Section 11 (Warm Paper Approval screenshot)
    await page.click('[data-rehearsal-mode-btn="approve"]');
    await projectBStudioPage.close();
    await otherProjectStandalonePage.close();
    await standalonePage.close();

    // 11. Warm Paper Theme (with live InlineRehearsalCard + Canvas Ghost) + Esc Quick Decline + Responsive Zero-Overflow
    await page.waitForSelector(composerSel, { timeout: 10_000 });
    await page.click('button[aria-label="Toggle theme"]');
    await new Promise((r) => setTimeout(r, 250));
    await page.focus(composerSel);
    await page.type(composerSel, "Make color #2563eb");
    await page.evaluate((sel: string) => {
      document.querySelector<HTMLTextAreaElement>(sel)?.blur();
    }, composerSel);
    await clickButtonByText(page, "Send", true);
    await page.waitForSelector('[data-rehearsal-ghost="studio_set_style"]', { timeout: 12_000 });
    await page.waitForSelector('[data-thread-rehearsal-card="true"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 250));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "07-warm-paper-rehearsal.png") });
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => !document.querySelector('[data-rehearsal-hud="true"]'),
      { timeout: 8_000 },
    );
    expect(readFileSync(indexPath, "utf8")).not.toContain("#2563eb");

    // Check compact desktop (1024x600) and mobile (390x844) overflow
    for (const vp of [
      { width: 1024, height: 600 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewport(vp);
      await new Promise((r) => setTimeout(r, 250));
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      );
      expect(overflow).toBe(false);
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server500s).toEqual([]);
  }, 180_000);
});
