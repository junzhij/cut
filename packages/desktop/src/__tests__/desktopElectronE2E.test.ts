import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..", "..");
const DESKTOP_MAIN_CJS = join(REPO_ROOT, "packages", "desktop", "dist", "main.cjs");
const SERVER_PKG_JSON = join(REPO_ROOT, "packages", "server", "package.json");
const SERVER_ENTRY_TS = join(REPO_ROOT, "packages", "server", "src", "index.ts");
const CHROMIUM_BIN = "/usr/bin/chromium";
const FFMPEG_BIN = existsSync("/mnt/data/home/junzhi/.local/bin/ffmpeg")
  ? "/mnt/data/home/junzhi/.local/bin/ffmpeg"
  : (Bun.which("ffmpeg") ?? "ffmpeg");

const DEFAULT_TEAMWORK_SCREENSHOTS =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/4db01c41-988b-4136-89c2-e3f205ae339f/scratch/.agents/teamwork/test_writer/screenshots";

interface CdpPageLike {
  url(): string;
  isClosed(): boolean;
  setViewport(opts: { width: number; height: number; deviceScaleFactor?: number }): Promise<void>;
  waitForSelector(selector: string, opts?: { timeout?: number }): Promise<unknown>;
  waitForFunction(
    fn: string | ((...args: never[]) => unknown),
    opts?: { timeout?: number },
    ...args: unknown[]
  ): Promise<unknown>;
  $(selector: string): Promise<{ click(): Promise<void> } | null>;
  $eval<R>(selector: string, fn: (el: Element) => R): Promise<R>;
  evaluate<R, A extends unknown[]>(
    fn: ((...args: A) => R) | string,
    ...args: A
  ): Promise<R>;
  click(selector: string): Promise<void>;
  type(selector: string, text: string): Promise<void>;
  screenshot(opts?: { path?: string; fullPage?: boolean }): Promise<Uint8Array>;
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  on(event: "console", fn: (msg: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", fn: (err: Error) => void): void;
  on(event: "close", fn: () => void): void;
}

interface CdpBrowserLike {
  pages(): Promise<CdpPageLike[]>;
  newPage(): Promise<CdpPageLike>;
  disconnect(): Promise<void>;
  close(): Promise<void>;
  on(event: "targetcreated", fn: (target: { page(): Promise<CdpPageLike | null> }) => void): void;
}

interface PuppeteerLike {
  connect(opts: { browserWSEndpoint: string; defaultViewport: null }): Promise<CdpBrowserLike>;
  launch(opts: {
    executablePath: string;
    headless: boolean;
    args: string[];
  }): Promise<CdpBrowserLike>;
}

interface EphemeralCutServer {
  port: number;
  origin: string;
  stop: () => Promise<void>;
}

function resolveElectronExecutable(): string {
  const req = createRequire(join(REPO_ROOT, "packages", "desktop", "package.json"));
  return req("electron") as string;
}

function loadPuppeteer(): PuppeteerLike {
  const req = createRequire(SERVER_PKG_JSON);
  return req("puppeteer-core") as PuppeteerLike;
}

async function allocateDeadPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(port);
      });
    });
    srv.on("error", rejectPort);
  });
}

async function waitFor<T>(
  fn: () => Promise<T | null | false | undefined> | T | null | false | undefined,
  timeoutMs = 20_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  const extra = lastErr instanceof Error ? ` (${lastErr.message})` : "";
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${extra}`);
}

async function terminateProcess(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  await new Promise<void>((resolveExit) => {
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolveExit();
    }, 4000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolveExit();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolveExit();
    }
  });
}

async function setReactInputValue(
  page: CdpPageLike,
  selector: string,
  value: string,
): Promise<void> {
  await page.waitForSelector(selector, { timeout: 10_000 });
  await page.evaluate(
    (sel: string, nextVal: string) => {
      const el = document.querySelector<HTMLInputElement>(sel);
      if (!el) throw new Error(`Missing input: ${sel}`);
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(el, nextVal);
      else el.value = nextVal;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    },
    selector,
    value,
  );
}

describe.skipIf(process.env.CUT_DESKTOP_SKIP_ELECTRON_E2E === "1")(
  "Headless Electron & Chromium Desktop E2E Acceptance Suite",
  () => {
  let rootTempDir = "";
  let screenshotDir = "";
  let shouldCleanupScreenshots = false;
  let electronProc: ChildProcess | null = null;
  let electronBrowser: CdpBrowserLike | null = null;
  let mainPage: CdpPageLike | null = null;
  let exportsDir = "";
  let cutHomeDir = "";
  let mediaDir = "";
  let samplePngPath = "";
  let sampleMp4Path = "";
  let localOrigin = "";
  let remoteServer: EphemeralCutServer | null = null;
  let remoteToken = "remote-e2e-token-9f3a";
  let remoteProfileId = "";
  let createdProjectId = "";
  let createdProjectDir = "";

  const observedPages = new WeakSet<object>();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  const attachErrorListeners = (page: CdpPageLike, tag: string) => {
    if (observedPages.has(page)) return;
    observedPages.add(page);
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(`[${tag}] ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(`[${tag}] ${err.message}`);
    });
  };

  const saveShot = async (page: CdpPageLike, filename: string): Promise<string> => {
    const outPath = join(screenshotDir, filename);
    await page.screenshot({ path: outPath });
    expect(existsSync(outPath)).toBe(true);
    return outPath;
  };

  const findMainPage = async (): Promise<CdpPageLike> => {
    if (!electronBrowser) throw new Error("Electron browser not connected");
    const pages = await electronBrowser.pages();
    const target =
      pages.find((p) => !p.isClosed() && !p.url().includes("standalone=")) ?? pages[0];
    if (!target) throw new Error("No Electron page found");
    attachErrorListeners(target, "electron-main");
    mainPage = target;
    return target;
  };

  beforeAll(async () => {
    expect(existsSync(DESKTOP_MAIN_CJS)).toBe(true);
    rootTempDir = mkdtempSync(join(tmpdir(), "cut-desktop-e2e-"));
    const userDataDir = join(rootTempDir, "electron-user-data");
    const chromeUserDataDir = join(rootTempDir, "chrome-user-data");
    cutHomeDir = join(rootTempDir, "cut-home");
    exportsDir = join(rootTempDir, "exports");
    mediaDir = join(rootTempDir, "media");
    mkdirSync(userDataDir, { recursive: true });
    mkdirSync(chromeUserDataDir, { recursive: true });
    mkdirSync(cutHomeDir, { recursive: true });
    mkdirSync(exportsDir, { recursive: true });
    mkdirSync(mediaDir, { recursive: true });

    if (process.env.CUT_E2E_SCREENSHOT_DIR?.trim()) {
      screenshotDir = process.env.CUT_E2E_SCREENSHOT_DIR.trim();
      mkdirSync(screenshotDir, { recursive: true });
    } else if (existsSync(dirname(dirname(DEFAULT_TEAMWORK_SCREENSHOTS)))) {
      screenshotDir = DEFAULT_TEAMWORK_SCREENSHOTS;
      mkdirSync(screenshotDir, { recursive: true });
    } else {
      screenshotDir = join(rootTempDir, "screenshots");
      mkdirSync(screenshotDir, { recursive: true });
      shouldCleanupScreenshots = true;
    }

    // Generate valid real sample PNG & MP4 fixtures via ffmpeg
    samplePngPath = join(mediaDir, "sample-still.png");
    sampleMp4Path = join(mediaDir, "sample-clip.mp4");
    execFileSync(
      FFMPEG_BIN,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=#3ce6ac:s=320x180:d=0.2",
        "-frames:v",
        "1",
        samplePngPath,
      ],
      { stdio: "ignore" },
    );
    execFileSync(
      FFMPEG_BIN,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=1:size=320x180:rate=12",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        sampleMp4Path,
      ],
      { stdio: "ignore" },
    );

    const electronBin = resolveElectronExecutable();
    const puppeteer = loadPuppeteer();

    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      CUT_DESKTOP_USER_DATA_DIR: userDataDir,
      CUT_DESKTOP_HOME_DIR: cutHomeDir,
      CUT_DESKTOP_DOWNLOADS_DIR: exportsDir,
      CUT_DESKTOP_HEADLESS: "1",
      CUT_DESKTOP_ALLOW_MULTI_INSTANCE: "1",
    };

    electronProc = spawn(
      electronBin,
      [
        DESKTOP_MAIN_CJS,
        "--ozone-platform=headless",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--remote-debugging-port=0",
        `--user-data-dir=${chromeUserDataDir}`,
      ],
      {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let cdpLogs = "";
    const wsUrl = await new Promise<string>((resolveWs, rejectWs) => {
      const timer = setTimeout(() => {
        rejectWs(new Error(`Electron DevTools timeout. Output:\n${cdpLogs}`));
      }, 20_000);
      const onChunk = (buf: Buffer) => {
        cdpLogs += buf.toString("utf8");
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(cdpLogs);
        if (m?.[1]) {
          clearTimeout(timer);
          resolveWs(m[1]);
        }
      };
      electronProc!.stdout?.on("data", onChunk);
      electronProc!.stderr?.on("data", onChunk);
      electronProc!.once("exit", (code, sig) => {
        clearTimeout(timer);
        rejectWs(
          new Error(`Electron exited early (code=${String(code)}, sig=${String(sig)})\n${cdpLogs}`),
        );
      });
    });

    electronBrowser = await puppeteer.connect({
      browserWSEndpoint: wsUrl,
      defaultViewport: null,
    });

    electronBrowser.on("targetcreated", (target) => {
      void target
        .page()
        .then((p) => {
          if (p) attachErrorListeners(p, "electron-child");
        })
        .catch(() => {});
    });

    // Wait for local Cut engine to start and mainWindow to auto-auth into HomeWorkspace
    const appPage = await waitFor(async () => {
      const pages = await electronBrowser!.pages();
      const found = pages.find((p) => p.url().startsWith("http://127.0.0.1:"));
      if (!found) return null;
      attachErrorListeners(found, "electron-main");
      return found;
    }, 30_000, "Electron navigation to local Cut origin");

    mainPage = appPage;
    localOrigin = new URL(appPage.url()).origin;
    expect(new URL(localOrigin).port).not.toBe("20106");

    await appPage.setViewport({ width: 1440, height: 900 });
    await appPage.waitForSelector('[data-testid="workstation-status-pill"]', { timeout: 20_000 });
  }, 60_000);

  afterAll(async () => {
    if (electronBrowser) {
      try {
        await electronBrowser.disconnect();
      } catch {
        // ignore
      }
      electronBrowser = null;
    }
    await terminateProcess(electronProc);
    electronProc = null;

    if (remoteServer) {
      await remoteServer.stop().catch(() => {});
      remoteServer = null;
    }

    if (rootTempDir) {
      if (!shouldCleanupScreenshots) {
        // Keep screenshots in DEFAULT_TEAMWORK_SCREENSHOTS / CUT_E2E_SCREENSHOT_DIR
        rmSync(rootTempDir, { recursive: true, force: true });
      } else {
        rmSync(rootTempDir, { recursive: true, force: true });
      }
    }
  }, 30_000);

  test("Round 1: Local engine zero-flash auto-auth, Chinese UI, WorkstationCenterModal & Dark/Paper theme sync", async () => {
    const page = await findMainPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Zero-flash auto-auth directly into Chinese HomeWorkspace (no LoginScreen)
    const loginInput = await page.$("#cut-auth-token");
    expect(loginInput).toBeNull();

    const localeAttr = await page.evaluate(() => document.documentElement.getAttribute("data-locale"));
    expect(localeAttr).toBe("zh-CN");

    const homeText = await page.evaluate(() => document.body.innerText);
    expect(homeText).toContain("开始新的视频工程");
    expect(homeText).toContain("总制片");
    expect(homeText).toContain("资源库");

    const pillText = await page.$eval('[data-testid="workstation-status-pill"]', (el) =>
      (el.textContent ?? "").trim(),
    );
    expect(pillText).toContain("本机引擎");

    // Dark theme baseline (#171615 => rgb(23, 22, 21))
    const darkThemeInfo = await page.evaluate(() => ({
      dataTheme: document.documentElement.getAttribute("data-theme"),
      bodyBg: getComputedStyle(document.body).backgroundColor,
    }));
    expect(darkThemeInfo.dataTheme).toBeNull();
    expect(darkThemeInfo.bodyBg).toBe("rgb(23, 22, 21)");

    await saveShot(page, "01-home-dark-1440x900.png");

    // Open WorkstationCenterModal & inspect Chinese copy, binaries & log tail
    await page.click('[data-testid="workstation-status-pill"]');
    await page.waitForSelector('[data-testid="workstation-center-modal"]', { timeout: 10_000 });

    const modalInfo = await page.evaluate(() => {
      const modal = document.querySelector('[data-testid="workstation-center-modal"]');
      const bins = document.querySelector('[data-testid="workstation-resolved-binaries"]');
      const logs = document.querySelector('[data-testid="workstation-log-tail"]');
      return {
        modalText: modal?.textContent ?? "",
        binsText: bins?.textContent ?? "",
        logsText: logs?.textContent ?? "",
      };
    });
    expect(modalInfo.modalText).toContain("工作站连接中心");
    expect(modalInfo.modalText).toContain("本地引擎与环境诊断");
    expect(modalInfo.modalText).toContain("最近导出文件");
    for (const bin of ["Bun", "FFmpeg", "FFprobe", "Chromium", "Git"]) {
      expect(modalInfo.binsText).toContain(bin);
    }
    expect(modalInfo.logsText).toContain("[cut] Server listening at");
    const rawLocalToken = readFileSync(join(cutHomeDir, "auth.token"), "utf8").trim();
    expect(rawLocalToken.length).toBeGreaterThanOrEqual(16);
    expect(modalInfo.logsText).not.toContain(rawLocalToken);

    // The same lines are in the log file, which outlives an engine restart
    const logFile = readFileSync(join(rootTempDir, "electron-user-data", "logs", "cut.log"), "utf8");
    expect(logFile).toContain("[engine] [cut] Server listening at");
    expect(logFile).not.toContain(rawLocalToken);

    await saveShot(page, "02-workstation-modal-dark.png");
    await page.click('[data-testid="workstation-close-btn"]');
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="workstation-center-modal"]'),
      { timeout: 5_000 },
    );

    // Switch to Warm Paper (#f3f1ec => rgb(243, 241, 236))
    await page.click('button[aria-label="切换主题"]');
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === "paper",
      { timeout: 5_000 },
    );
    const paperBodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(paperBodyBg).toBe("rgb(243, 241, 236)");

    const desktopThemeAfterToggle = await page.evaluate(async () => {
      const st = await window.cutDesktop?.getState();
      return st?.theme ?? null;
    });
    expect(desktopThemeAfterToggle).toBe("paper");

    await saveShot(page, "03-home-paper-1440x900.png");

    // Open WorkstationCenterModal in Warm Paper theme
    await page.click('[data-testid="workstation-status-pill"]');
    await page.waitForSelector('[data-testid="workstation-center-modal"]', { timeout: 10_000 });
    await saveShot(page, "04-workstation-modal-paper.png");
    await page.click('[data-testid="workstation-close-btn"]');

    // Check zero overflow / clipping at 1280x800 and 1440x900 on HomeWorkspace
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewport(vp);
      const layout = await page.evaluate(() => {
        const header = document.querySelector("header");
        const headerRect = header?.getBoundingClientRect();
        const overflowX =
          document.documentElement.scrollWidth > document.documentElement.clientWidth;
        const buttons = header ? Array.from(header.querySelectorAll("button")) : [];
        const clippedBtns = buttons
          .map((b) => {
            const r = b.getBoundingClientRect();
            return {
              label: (b.textContent ?? b.getAttribute("aria-label") ?? "").trim(),
              right: r.right,
              left: r.left,
              width: r.width,
            };
          })
          .filter((b) => b.width > 0 && (b.left < 0 || b.right > window.innerWidth + 1));
        return {
          overflowX,
          headerHeight: headerRect?.height ?? 0,
          clippedBtns,
        };
      });
      expect(layout.overflowX).toBe(false);
      expect(layout.clippedBtns).toEqual([]);
      expect(layout.headerHeight).toBeLessThanOrEqual(52);
    }

    // Create a project via authenticated session and verify WorkspaceHeader at 1280x800
    const createdProj = await page.evaluate(async () => {
      const res = await fetch("/api/cut/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "桌面端测试成片",
          mode: "blank",
          aspectRatio: "16:9",
          duration: 5,
        }),
      });
      const json = (await res.json()) as { project: { id: string; dir: string } };
      return json.project;
    });
    createdProjectId = createdProj.id;
    createdProjectDir = createdProj.dir;

    await page.setViewport({ width: 1280, height: 800 });
    await page.evaluate((pid: string) => {
      window.location.hash = `#project/${encodeURIComponent(pid)}`;
    }, createdProjectId);
    await page.waitForSelector('[data-testid="mcp-status-pill"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="workstation-status-pill"]', { timeout: 10_000 });
    await page.waitForSelector('[data-testid="header-export"]', { timeout: 20_000 });

    const studioLayout = await page.evaluate(() => {
      const header = document.querySelector("header");
      const buttons = header ? Array.from(header.querySelectorAll("button, a")) : [];
      const clipped = buttons
        .map((b) => {
          const r = b.getBoundingClientRect();
          return {
            text: (b.textContent ?? b.getAttribute("aria-label") ?? "").trim(),
            left: r.left,
            right: r.right,
            width: r.width,
          };
        })
        .filter((b) => b.width > 0 && (b.left < 0 || b.right > window.innerWidth + 1));
      return {
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        clipped,
      };
    });
    expect(studioLayout.overflowX).toBe(false);
    expect(studioLayout.clipped).toEqual([]);
    await saveShot(page, "05-studio-workspace-paper-1280x800.png");

    // Return to Dark theme + HomeWorkspace for Round 2
    await page.click('button[title="返回首页"]');
    await page.waitForFunction(
      () => (document.body.innerText ?? "").includes("开始新的视频工程"),
      { timeout: 20_000 },
    );
    await page.setViewport({ width: 1440, height: 900 });
    await page.click('button[aria-label="切换主题"]');
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === null,
      { timeout: 5_000 },
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 45_000);

  test("Round 2: Remote workstation probing, encrypted token switching, and shell.html offline recovery", async () => {
    const page = await findMainPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Start a second isolated ephemeral Cut server on port 0
    const remoteDir = join(rootTempDir, "remote-cut-server");
    mkdirSync(remoteDir, { recursive: true });
    const serverMod = (await import(pathToFileURL(SERVER_ENTRY_TS).href)) as {
      startCutServer: (opts: Record<string, unknown>) => Promise<EphemeralCutServer>;
    };
    remoteServer = await serverMod.startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: remoteToken,
      internalMcpSecret: "remote-e2e-mcp-secret",
      dbPath: join(remoteDir, "cut.db"),
      tokenFilePath: join(remoteDir, "auth.token"),
      settingsKeyFile: join(remoteDir, "settings.key"),
      projectsDir: join(remoteDir, "projects"),
      snapshotsDir: join(remoteDir, "snapshots"),
      historyRoot: join(remoteDir, "history"),
      skillsDir: join(REPO_ROOT, ".agents", "skills"),
    });
    expect(remoteServer.port).toBeGreaterThan(0);
    expect(remoteServer.port).not.toBe(20106);

    // Open WorkstationCenterModal, add remote workstation, probe & save+connect
    await page.click('[data-testid="workstation-status-pill"]');
    await page.waitForSelector('[data-testid="workstation-center-modal"]', { timeout: 10_000 });
    await page.click('[data-testid="workstation-new-btn"]');

    await setReactInputValue(page, '[data-testid="workstation-name-input"]', "远程测试工作站");
    await page.click('[data-testid="workstation-mode-remote"]');
    await setReactInputValue(page, '[data-testid="workstation-url-input"]', remoteServer.origin);
    await setReactInputValue(page, '[data-testid="workstation-token-input"]', remoteToken);

    await page.click('[data-testid="workstation-probe-btn"]');
    await page.waitForSelector('[data-testid="workstation-probe-result"]', { timeout: 10_000 });
    const probeText = await page.$eval(
      '[data-testid="workstation-probe-result"]',
      (el) => el.textContent ?? "",
    );
    expect(probeText).toContain("探测成功");
    expect(probeText).toContain("ms");
    expect(probeText).toContain("已鉴权");

    await page.click('[data-testid="workstation-save-connect-btn"]');

    // Wait for page to navigate to remote origin and auto-authenticate cleanly
    const expectedRemoteOrigin = remoteServer.origin;
    await waitFor(async () => {
      const curUrl = page.url();
      if (!curUrl.startsWith(expectedRemoteOrigin)) return false;
      const hasPill = await page.$('[data-testid="workstation-status-pill"]');
      return Boolean(hasPill);
    }, 20_000, "remote workstation navigation and auto-auth");

    const loginInputOnRemote = await page.$("#cut-auth-token");
    expect(loginInputOnRemote).toBeNull();

    const remotePill = await page.$eval(
      '[data-testid="workstation-status-pill"]',
      (el) => el.textContent ?? "",
    );
    expect(remotePill).toContain("远程测试工作站");

    remoteProfileId = await page.evaluate(async () => {
      const st = await window.cutDesktop?.getState();
      return st?.activeProfileId ?? "";
    });
    expect(remoteProfileId).toBeTruthy();
    expect(remoteProfileId).not.toBe("local-default");

    await saveShot(page, "06-remote-connected.png");

    // Test shell.html offline recovery view via a dead remote port
    const deadPort = await allocateDeadPort();
    await page.evaluate(async (port: number) => {
      await window.cutDesktop?.saveProfile({
        id: "dead-remote-e2e",
        name: "离线故障工作站",
        mode: "remote",
        remoteUrl: `http://127.0.0.1:${port}`,
        autoDownloadRenders: true,
      });
    }, deadPort);
    await page.evaluate(() => {
      void window.cutDesktop?.connectProfile("dead-remote-e2e");
    });

    await waitFor(async () => {
      const u = page.url();
      if (!u.startsWith("file://") || !u.includes("shell.html")) return false;
      const errVisible = await page.evaluate(() =>
        document.getElementById("error-banner")?.classList.contains("visible"),
      );
      return Boolean(errVisible);
    }, 15_000, "shell.html error recovery view");

    const shellSummary = await page.evaluate(() => ({
      heroTitle: document.getElementById("hero-title")?.textContent ?? "",
      errorBanner: document.getElementById("error-banner")?.textContent ?? "",
      profiles: Array.from(document.querySelectorAll("#profile-list .profile-item")).map(
        (el) => el.textContent ?? "",
      ),
      switchLocalDisabled: (document.getElementById("btn-switch-local") as HTMLButtonElement | null)
        ?.disabled,
      quickEditVisible: getComputedStyle(document.getElementById("quick-edit-box")!).display,
    }));

    expect(shellSummary.heroTitle).toContain("离线故障工作站");
    expect(shellSummary.errorBanner.length).toBeGreaterThan(0);
    expect(shellSummary.profiles.some((p) => p.includes("本机引擎"))).toBe(true);
    expect(shellSummary.profiles.some((p) => p.includes("远程测试工作站"))).toBe(true);
    expect(shellSummary.switchLocalDisabled).toBe(false);
    expect(shellSummary.quickEditVisible).toBe("block");

    await saveShot(page, "07-recovery-shell.png");

    // Click "切换为本机引擎" to recover back to local mode
    await page.click("#btn-switch-local");
    await waitFor(async () => {
      const u = page.url();
      if (!u.startsWith("http://127.0.0.1:")) return false;
      const pill = await page.$('[data-testid="workstation-status-pill"]');
      if (!pill) return false;
      const txt = await page.$eval('[data-testid="workstation-status-pill"]', (e) => e.textContent ?? "");
      return txt.includes("本机引擎");
    }, 25_000, "recovery back to local engine");

    localOrigin = new URL(page.url()).origin;
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 60_000);

  test("Round 3: Asset ingest, render auto-download closed loop, multi-window lifecycle & Chromium browser mode", async () => {
    const page = await findMainPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Re-ensure our project exists on current local engine (in case local engine restarted cleanly)
    const projCheck = await page.evaluate(async (pid: string) => {
      const res = await fetch("/api/cut/projects");
      const json = (await res.json()) as { projects: Array<{ id: string; dir: string }> };
      return json.projects.find((p) => p.id === pid) ?? null;
    }, createdProjectId);
    expect(projCheck).not.toBeNull();
    createdProjectDir = projCheck!.dir;

    // 1) Test ingestLocalFiles across all 3 scopes with real temp media files
    const ingestResults = await page.evaluate(
      async (pngPath: string, mp4Path: string, pid: string) => {
        const bridge = window.cutDesktop!;
        const libRes = await bridge.ingestLocalFiles([pngPath], { scope: "library" });
        const assetRes = await bridge.ingestLocalFiles([pngPath], {
          scope: "project_asset",
          projectId: pid,
        });
        const refRes = await bridge.ingestLocalFiles([mp4Path], {
          scope: "project_reference",
          projectId: pid,
        });

        const [libItemsRes, mediaAssetsRes, refsRes] = await Promise.all([
          fetch("/api/cut/library/items").then((r) => r.json()),
          fetch(`/api/cut/projects/${encodeURIComponent(pid)}/media-assets`).then((r) => r.json()),
          fetch(`/api/cut/projects/${encodeURIComponent(pid)}/references`).then((r) => r.json()),
        ]);

        return {
          libRes,
          assetRes,
          refRes,
          libCount: (libItemsRes as { items?: unknown[] }).items?.length ?? 0,
          assetCount: (mediaAssetsRes as { assets?: unknown[] }).assets?.length ?? 0,
          refCount: (refsRes as { references?: unknown[] }).references?.length ?? 0,
        };
      },
      samplePngPath,
      sampleMp4Path,
      createdProjectId,
    );

    expect(ingestResults.libRes).toEqual({ ok: true, uploadedCount: 1 });
    expect(ingestResults.assetRes).toEqual({ ok: true, uploadedCount: 1 });
    expect(ingestResults.refRes).toEqual({ ok: true, uploadedCount: 1 });
    expect(ingestResults.libCount).toBeGreaterThanOrEqual(1);
    expect(ingestResults.assetCount).toBeGreaterThanOrEqual(1);
    expect(ingestResults.refCount).toBeGreaterThanOrEqual(1);

    // 2) Render completion -> downloadRenderToMac -> atomic export + toast + recentDownloads
    const rendersDir = join(createdProjectDir, "renders");
    mkdirSync(rendersDir, { recursive: true });
    const renderFilename = "e2e-final-render.mp4";
    const renderSourcePath = join(rendersDir, renderFilename);
    const mp4Bytes = readFileSync(sampleMp4Path);
    writeFileSync(renderSourcePath, mp4Bytes);

    await page.evaluate(
      (pid: string, fname: string) => {
        window.dispatchEvent(
          new CustomEvent("cut:render-complete", {
            detail: {
              projectId: pid,
              jobId: "e2e-render-job-1",
              filename: fname,
              url: `/api/projects/${encodeURIComponent(pid)}/renders/file/${encodeURIComponent(fname)}`,
            },
          }),
        );
      },
      createdProjectId,
      renderFilename,
    );

    await page.waitForSelector('[data-testid="desktop-render-toast"]', { timeout: 15_000 });
    const toastText = await page.$eval(
      '[data-testid="desktop-render-toast"]',
      (el) => el.textContent ?? "",
    );
    expect(toastText).toContain(renderFilename);
    expect(toastText).toContain("在访达中显示");

    const exportedPath = join(exportsDir, renderFilename);
    expect(existsSync(exportedPath)).toBe(true);
    expect(readFileSync(exportedPath).equals(mp4Bytes)).toBe(true);
    expect(readdirSync(exportsDir).some((f) => f.endsWith(".part") || f.includes(".part."))).toBe(
      false,
    );

    // Open WorkstationCenterModal and verify recentDownloads lists the exported render
    await page.click('[data-testid="workstation-status-pill"]');
    await page.waitForSelector('[data-testid="workstation-recent-exports"]', { timeout: 10_000 });
    await page.evaluate(() => {
      document.querySelector('[data-testid="workstation-recent-exports"]')?.scrollIntoView({
        block: "end",
      });
    });
    const recentText = await page.$eval(
      '[data-testid="workstation-recent-exports"]',
      (el) => el.textContent ?? "",
    );
    expect(recentText).toContain(renderFilename);
    expect(recentText).toContain("在访达中显示");
    await saveShot(page, "08-recent-exports-modal.png");
    await page.click('[data-testid="workstation-close-btn"]');

    // 3) Multi-window lifecycle: open secondary pop-out, verify theme sync & profile-switch cleanup
    await page.evaluate((pid: string) => {
      window.open(`#project/${encodeURIComponent(pid)}?standalone=chat`, "_blank");
    }, createdProjectId);

    const popoutPage = await waitFor(async () => {
      const pages = await electronBrowser!.pages();
      return (
        pages.find(
          (p) => !p.isClosed() && p.url().includes(`#project/${createdProjectId}?standalone=chat`),
        ) ?? null
      );
    }, 15_000, "secondary standalone=chat pop-out window");
    attachErrorListeners(popoutPage, "electron-popout");

    await popoutPage.waitForFunction(
      () => Boolean(document.querySelector('[data-cut-web-ui="true"]')),
      { timeout: 15_000 },
    );
    const popoutBridgeOk = await popoutPage.evaluate(() => Boolean(window.cutDesktop?.isDesktop));
    expect(popoutBridgeOk).toBe(true);

    // Toggle theme in main window -> verify secondary window syncs via desktop state / theme
    await page.click('button[aria-label="切换主题"]');
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === "paper",
      { timeout: 5_000 },
    );
    await popoutPage.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === "paper",
      { timeout: 5_000 },
    );
    const popoutBgBeforeClose = await popoutPage.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(popoutBgBeforeClose).toBe("rgb(243, 241, 236)");
    await saveShot(popoutPage, "09-popout-standalone-chat.png");

    // Switching profile closes secondary pop-out windows cleanly without crashing main window
    await page.evaluate((rid: string) => {
      void window.cutDesktop?.connectProfile(rid);
    }, remoteProfileId);

    await waitFor(
      () => popoutPage.isClosed() && page.url().startsWith(remoteServer!.origin),
      20_000,
      "secondary popout closed on profile switch",
    );
    await page.waitForSelector('[data-testid="workstation-status-pill"]', { timeout: 15_000 });

    // Switch back to local-default cleanly
    await page.evaluate(() => {
      void window.cutDesktop?.connectProfile("local-default");
    });
    await waitFor(
      async () => {
        if (!page.url().startsWith("http://127.0.0.1:")) return false;
        const txt = await page
          .$eval('[data-testid="workstation-status-pill"]', (e) => e.textContent ?? "")
          .catch(() => "");
        return txt.includes("本机引擎");
      },
      25_000,
      "switch back to local-default after popout test",
    );

    // 4) Real /usr/bin/chromium browser-mode verification (no window.cutDesktop)
    const puppeteer = loadPuppeteer();
    const chromiumBrowser = await puppeteer.launch({
      executablePath: CHROMIUM_BIN,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
    });
    try {
      const browserPage = await chromiumBrowser.newPage();
      attachErrorListeners(browserPage, "chromium-browser");
      await browserPage.setViewport({ width: 1280, height: 800 });
      await browserPage.goto(remoteServer!.origin, { waitUntil: "domcontentloaded", timeout: 20_000 });
      await browserPage.waitForSelector("#cut-auth-token", { timeout: 15_000 });

      const hasDesktopBridge = await browserPage.evaluate(() =>
        typeof (window as unknown as { cutDesktop?: unknown }).cutDesktop !== "undefined",
      );
      expect(hasDesktopBridge).toBe(false);

      await setReactInputValue(browserPage, "#cut-auth-token", remoteToken);
      await browserPage.click('button[type="submit"]');
      await browserPage.waitForFunction(
        () => (document.body.innerText ?? "").includes("开始新的视频工程"),
        { timeout: 15_000 },
      );

      const browserHasPill = await browserPage.$('[data-testid="workstation-status-pill"]');
      expect(browserHasPill).toBeNull();
      await saveShot(browserPage, "10-chromium-browser-mode.png");
    } finally {
      await chromiumBrowser.close();
    }

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  }, 90_000);
});

