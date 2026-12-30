import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";

const FFMPEG = "/mnt/data/home/junzhi/.local/bin/ffmpeg";
const SCREENSHOT_DIR =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/913f92e7-01e7-4a7b-8209-e239b62fb704/scratch/phase4_screenshots";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const CHROMIUM_FALLBACK_PATH = "/usr/bin/chromium";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
      target.scrollIntoView({ block: "nearest" });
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

describe("Phase 4 Browser E2E & Visual Aesthetic Verification", () => {
  let workDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let browser: Browser;
  let external = false;
  let context: BrowserContext;
  let page: Page;
  let sampleVideoPath: string;
  let sampleLogoPath: string;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server500s: string[] = [];

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    workDir = mkdtempSync(join(tmpdir(), "cut-p4-browser-"));

    sampleVideoPath = join(workDir, "speaker.mp4");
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

    sampleLogoPath = join(workDir, "logo.png");
    await Bun.write(sampleLogoPath, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "p4-e2e-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir: join(workDir, "projects"),
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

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
        if (!text.includes("401 (Unauthorized)") && !text.includes("422 (Unprocessable")) {
          consoleErrors.push(text);
        }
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

  it("completes full Phase 4 workflow in real Chromium across Dark Studio, Warm Paper, and Mobile", async () => {
    await page.goto(`${baseUrl}/?lang=en`, { waitUntil: "networkidle2" });
    await page.waitForSelector('input[type="password"]');
    await page.type('input[type="password"]', "p4-e2e-token");
    await clickButtonByText(page, "Unlock Studio");
    await waitForText(page, "Projects");

    // 1. Settings modal -> Media Pipeline Health Center
    await clickButtonByText(page, "Settings");
    await waitForText(page, "Media Pipeline Health Center");
    await waitForText(page, "Whisper ASR");
    await waitForText(page, "Kokoro TTS");
    await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const scrollables = dialog ? Array.from(dialog.querySelectorAll("div")) : [];
      const scroller = scrollables.find((d) => d.scrollHeight > d.clientHeight + 20);
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await new Promise((r) => setTimeout(r, 150));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-01-settings-media.png") });
    await page.keyboard.press("Escape");

    // 2. Home -> Select Biennale template from compact Brand Mount dropdown & create Blank Project
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-00-home-presets.png") });
    await page.click('[data-testid="home-brand-dropdown-trigger"]');
    await page.waitForSelector('[data-brand-option="preset:biennale-yellow"]', { timeout: 10_000 });
    await page.click('[data-brand-option="preset:biennale-yellow"]');
    await clickButtonByText(page, "Blank Project");
    await waitForText(page, "MCP: Browser", 20_000);

    // 3. Open Script panel -> upload video -> import sample with fillers -> cut all fillers
    await clickButtonByText(page, "Script", true);
    await waitForText(page, "Edit video like a document");
    await clickButtonByText(page, "Import", true);
    await clickButtonByText(page, "Sample", true);
    await clickButtonByText(page, "Load Script", true);
    await waitForText(page, "filler cuts suggested");
    await clickButtonByText(page, "Cut all");
    await waitForText(page, "Script Cut");
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-02-script-panel-dark.png") });

    // 4. Open Brand Kit panel -> switch to Electric Cobalt -> upload logo & apply to video
    await clickButtonByText(page, "Brand", true);
    await page.waitForSelector('[data-testid="brandkit-switch-btn"]', { timeout: 15_000 });
    await page.click('[data-testid="brandkit-switch-btn"]');
    await page.waitForSelector('[data-mount-preset="electric-cobalt"]', { timeout: 10_000 });
    await page.click('[data-mount-preset="electric-cobalt"]');
    await waitForText(page, "Electric Cobalt");
    const logoInput = await page.$('input[type="file"][accept*="image/png"]');
    if (logoInput) {
      await logoInput.uploadFile(sampleLogoPath);
      await waitForText(page, "logo");
    }
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-03-brand-kit-dark.png") });
    await clickButtonByText(page, "Apply to Video");
    await waitForText(page, "completed", 25_000);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-04-agent-applied-dark.png") });

    // 5. Open Reference panel -> upload video -> verify ffmpeg keyframes extracted
    await clickButtonByText(page, "Ref", true);
    await waitForText(page, "No reference videos yet");
    const refInput = await page.$('input[type="file"][accept*="video/*"]');
    if (refInput) {
      await refInput.uploadFile(sampleVideoPath);
      await waitForText(page, "Keyframe Strip", 25_000);
      await page.waitForSelector('img[alt^="Keyframe at"]');
    }
    await new Promise((r) => setTimeout(r, 300));

    // Switch to Warm Paper theme and capture Reference + Script
    await page.click('button[aria-label="Toggle theme"]');
    await new Promise((r) => setTimeout(r, 350));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-05-reference-paper.png") });

    await clickButtonByText(page, "Script", true);
    await waitForText(page, "Click word to seek");
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-06-script-paper.png") });

    // Check desktop overflow
    const desktopOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(desktopOverflow).toBe(false);

    // 6. Mobile 390x844 drawer test
    await page.setViewport({ width: 390, height: 844 });
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "p4-07-mobile-script.png") });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(mobileOverflow).toBe(false);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server500s).toEqual([]);
  }, 120_000);
});
