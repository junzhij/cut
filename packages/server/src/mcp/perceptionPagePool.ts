import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createStudioManualEditsRenderBodyScript,
  grantCaptureLoads,
  STUDIO_MANUAL_EDITS_PATH,
  STUDIO_MOTION_PATH,
  thumbnailLoadLimitMs,
  thumbnailSeekReadyInBrowser,
} from "@cut/studio-server";
import type { Browser, CDPSession, Page } from "puppeteer-core";
import {
  resolveChromiumExecutablePath,
  type CutStudioAdapterHandle,
} from "../projects/studioAdapter.js";
import { ensureLocalFontConfigFile } from "../projects/localFonts.js";

const MAX_WARM_PAGES = 2;
const FONT_READY_TIMEOUT_MS = 3500;
const SEEK_SETTLE_TIMEOUT_MS = 2500;

export interface PageDiagnosticsBucket {
  consoleErrors: string[];
  consoleWarnings: string[];
  pageErrors: string[];
  unhandledRejections: string[];
  failedRequests: Array<{
    url: string;
    status?: number;
    resourceType?: string;
    failureText?: string;
  }>;
}

export function createEmptyDiagnosticsBucket(): PageDiagnosticsBucket {
  return {
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    unhandledRejections: [],
    failedRequests: [],
  };
}

export interface WarmPageLease {
  page: Page;
  previewUrl: string;
  projectSignature: string;
  compPath: string;
  width: number;
  height: number;
  bootDiagnostics: PageDiagnosticsBucket;
  seek: (timeSeconds: number) => Promise<PageDiagnosticsBucket>;
  screenshot: (options?: { type?: "jpeg" | "png"; quality?: number }) => Promise<Buffer>;
}

interface WarmPageSlot {
  page: Page;
  cdp: CDPSession | null;
  projectId: string;
  projectDir: string;
  compPath: string;
  signature: string;
  width: number;
  height: number;
  previewUrl: string;
  inUse: boolean;
  lastUsedAt: number;
  bootDiagnostics: PageDiagnosticsBucket;
  activeDiagnostics: PageDiagnosticsBucket;
}

export interface AcquireWarmPageOptions {
  projectId: string;
  projectDir: string;
  compPath: string;
  width: number;
  height: number;
  freshReload?: boolean;
  signal?: AbortSignal;
}

export interface PerceptionPagePoolOptions {
  studioHandle: CutStudioAdapterHandle;
  getServerOrigin: () => string | undefined;
  maxPages?: number;
}

function hashOptionalFile(absPath: string): string {
  if (!existsSync(absPath)) return "";
  try {
    return createHash("sha1").update(readFileSync(absPath)).digest("hex").slice(0, 12);
  } catch {
    return "";
  }
}

function readManualEditsManifest(projectDir: string): string {
  const manifestPath = join(projectDir, STUDIO_MANUAL_EDITS_PATH);
  if (!existsSync(manifestPath)) return "";
  try {
    return readFileSync(manifestPath, "utf8");
  } catch {
    return "";
  }
}

function buildPerceptionSeekScript(): (timeSeconds: number) => Promise<void> {
  return async (t: number) => {
    const safe = Math.max(0, Number(t) || 0);
    const win = window as unknown as Record<string, unknown>;
    const player = win.__player as Record<string, unknown> | undefined;
    const hf = win.__hf as Record<string, unknown> | undefined;
    const gsapObj = win.gsap as Record<string, unknown> | undefined;

    if (player && typeof player.renderSeek === "function") {
      (player.renderSeek as (time: number) => void)(safe);
    } else if (hf && typeof hf.seek === "function") {
      (hf.seek as (time: number) => void)(safe);
    } else if (player && typeof player.seek === "function") {
      (player.seek as (time: number) => void)(safe);
    } else {
      const timelines = win.__timelines;
      if (typeof timelines === "object" && timelines !== null) {
        for (const key of Object.keys(timelines)) {
          const tl = Reflect.get(timelines, key) as
            | { pause?: () => void; seek?: (v: number) => void }
            | undefined;
          tl?.pause?.();
          tl?.seek?.(safe);
        }
      }
    }

    const waitFn = win.__hfWaitForSeekCompletion as (() => Promise<void>) | undefined;
    if (typeof waitFn === "function") {
      await Promise.race([
        Promise.resolve(waitFn()).catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    }

    const reapplyFn = win.__hfReapplyManualEdits as (() => void) | undefined;
    if (typeof reapplyFn === "function") {
      try {
        reapplyFn();
      } catch {
        // ignore reapply error
      }
    }

    const ticker = gsapObj?.ticker as { tick?: () => void } | undefined;
    ticker?.tick?.();

    const body = document.body;
    if (body && getComputedStyle(body).backgroundColor === "rgba(0, 0, 0, 0)") {
      body.style.backgroundColor = "#0a0a0a";
    }

    const fontsReady = document.fonts?.ready ?? Promise.resolve();
    await Promise.race([
      fontsReady.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 3500)),
    ]);

    // Force synchronous layout flush and allow up to 2 animation frames (capped at 40ms
    // so concurrent background tabs never stall waiting for throttled rAF ticks).
    void document.body?.offsetHeight;
    await Promise.race([
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 40)),
    ]);
  };
}

export class PerceptionPagePool {
  private readonly studioHandle: CutStudioAdapterHandle;
  private readonly getServerOrigin: () => string | undefined;
  private readonly maxPages: number;
  private browser: Browser | null = null;
  private browserInitPromise: Promise<Browser> | null = null;
  private slots: WarmPageSlot[] = [];
  private pendingAllocations = 0;
  private waiters: Array<() => void> = [];
  private screenshotQueue: Promise<void> = Promise.resolve();
  private shuttingDown = false;

  constructor(options: PerceptionPagePoolOptions) {
    this.studioHandle = options.studioHandle;
    this.getServerOrigin = options.getServerOrigin;
    this.maxPages = Math.max(1, options.maxPages ?? MAX_WARM_PAGES);
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.shuttingDown) {
      throw new Error("PerceptionPagePool is shutting down");
    }
    if (this.browser?.connected) return this.browser;
    if (this.browserInitPromise) return this.browserInitPromise;

    this.browserInitPromise = (async () => {
      ensureLocalFontConfigFile();
      const executablePath = resolveChromiumExecutablePath();
      if (!executablePath) {
        throw new Error(
          "Chromium executable not found. Install Chromium or set CUT_CHROMIUM_PATH.",
        );
      }
      const puppeteer = await import("puppeteer-core");
      const browser = await puppeteer.default.launch({
        headless: true,
        executablePath,
        env: { ...process.env },
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--enable-unsafe-swiftshader",
          "--disable-background-timer-throttling",
          "--disable-renderer-backgrounding",
          "--autoplay-policy=no-user-gesture-required",
        ],
      });
      browser.on("disconnected", () => {
        if (this.browser === browser) {
          this.browser = null;
          this.browserInitPromise = null;
          this.slots = [];
        }
      });
      this.browser = browser;
      return browser;
    })().catch((err) => {
      this.browserInitPromise = null;
      throw err;
    });

    return this.browserInitPromise;
  }

  private computeCompositeSignature(projectDir: string): string {
    const baseSig = this.studioHandle.adapter.getProjectSignature?.(projectDir) ?? String(Date.now());
    const manualHash = hashOptionalFile(join(projectDir, STUDIO_MANUAL_EDITS_PATH));
    const motionHash = hashOptionalFile(join(projectDir, STUDIO_MOTION_PATH));
    return `${baseSig}:${manualHash}:${motionHash}`;
  }

  private buildPreviewUrl(projectId: string, compPath: string): string {
    const origin = this.getServerOrigin();
    if (!origin) {
      throw new Error("Server origin is not available for PerceptionPagePool");
    }
    const encodedId = encodeURIComponent(projectId);
    const token = this.studioHandle.getFrameToken(projectId);
    const previewSeg = token ? `preview/~${token}` : "preview";
    const cleanComp = compPath.replace(/^\/+/, "") || "index.html";
    if (cleanComp === "index.html") {
      return `${origin}/api/projects/${encodedId}/${previewSeg}?hf-capture=1`;
    }
    const encodedComp = cleanComp.split("/").map(encodeURIComponent).join("/");
    return `${origin}/api/projects/${encodedId}/${previewSeg}/comp/${encodedComp}?hf-capture=1`;
  }

  private notifyWaiters(): void {
    const next = this.waiters.shift();
    if (next) next();
  }

  private async closeSlot(slot: WarmPageSlot): Promise<void> {
    this.slots = this.slots.filter((s) => s !== slot);
    try {
      await slot.cdp?.detach();
    } catch {
      // ignore
    }
    try {
      if (!slot.page.isClosed()) {
        await slot.page.close();
      }
    } catch {
      // ignore
    }
  }

  private attachDiagnosticsListeners(page: Page, getBucket: () => PageDiagnosticsBucket): void {
    page.on("console", (msg) => {
      const bucket = getBucket();
      const type = msg.type();
      const text = msg.text();
      if (type === "error") {
        if (bucket.consoleErrors.length < 64) bucket.consoleErrors.push(text);
      } else if (type === "warn") {
        if (bucket.consoleWarnings.length < 64) bucket.consoleWarnings.push(text);
      }
    });

    page.on("pageerror", (err) => {
      const bucket = getBucket();
      const msg = err instanceof Error ? err.message : String(err);
      if (bucket.pageErrors.length < 64) bucket.pageErrors.push(msg);
    });

    const isIgnoredDiagnosticUrl = (url: string): boolean => {
      if (/fonts\.(?:googleapis|gstatic)\.com/i.test(url)) return true;
      try {
        if (new URL(url).pathname === "/favicon.ico") return true;
      } catch {
        // ignore invalid URL
      }
      return false;
    };

    page.on("requestfailed", (req) => {
      const url = req.url();
      // Ignore intentionally aborted Google Fonts CDN and Chromium auto-fetched /favicon.ico
      if (isIgnoredDiagnosticUrl(url)) return;
      const bucket = getBucket();
      if (bucket.failedRequests.length < 64) {
        bucket.failedRequests.push({
          url,
          resourceType: req.resourceType(),
          failureText: req.failure()?.errorText ?? "failed",
        });
      }
    });

    page.on("response", (res) => {
      const status = res.status();
      if (status < 400) return;
      const url = res.url();
      if (isIgnoredDiagnosticUrl(url)) return;
      const bucket = getBucket();
      if (bucket.failedRequests.length < 64) {
        bucket.failedRequests.push({
          url,
          status,
          resourceType: res.request().resourceType(),
          failureText: `HTTP ${status}`,
        });
      }
    });
  }

  private async navigateSlot(slot: WarmPageSlot, opts: AcquireWarmPageOptions, signature: string): Promise<void> {
    const previewUrl = this.buildPreviewUrl(opts.projectId, opts.compPath);
    const prevPreviewUrl = slot.previewUrl;
    const prevWidth = slot.width;
    const prevHeight = slot.height;
    slot.bootDiagnostics = createEmptyDiagnosticsBucket();
    slot.activeDiagnostics = slot.bootDiagnostics;
    slot.projectId = opts.projectId;
    slot.projectDir = opts.projectDir;
    slot.compPath = opts.compPath;
    slot.signature = signature;
    slot.width = opts.width;
    slot.height = opts.height;
    slot.previewUrl = previewUrl;

    if (prevWidth !== opts.width || prevHeight !== opts.height) {
      await slot.page.setViewport({
        width: opts.width,
        height: opts.height,
        deviceScaleFactor: 1,
      });
    }

    // Reuse existing CDP session when preview URL prefix is unchanged; recreate only on project/comp switch
    if (!slot.cdp || prevPreviewUrl !== previewUrl) {
      if (slot.cdp) {
        await slot.cdp.detach().catch(() => undefined);
        slot.cdp = null;
      }
      const cdp = await slot.page.createCDPSession();
      slot.cdp = cdp;
      await grantCaptureLoads(cdp, previewUrl);

      // Block external Google Fonts CDN in capture pool so offline/slow networks never stall
      // page load (local 101-chunk /api/vendor/fonts/noto-sans-sc/combined.css is already injected).
      await cdp
        .send("Network.enable")
        .then(() =>
          cdp.send("Network.setBlockedURLs", {
            urls: [
              "*://fonts.googleapis.com/*",
              "*://fonts.gstatic.com/*",
            ],
          }),
        )
        .catch(() => undefined);
    }

    const raceAbort = async <R>(promise: Promise<R>): Promise<R> => {
      if (!opts.signal) return promise;
      if (opts.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      let onAbort: (() => void) | null = null;
      const abortPromise = new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException("Aborted", "AbortError"));
        opts.signal!.addEventListener("abort", onAbort, { once: true });
      });
      try {
        return await Promise.race([promise, abortPromise]);
      } finally {
        if (onAbort) opts.signal.removeEventListener("abort", onAbort);
      }
    };

    await raceAbort(
      slot.page.goto(previewUrl, {
        waitUntil: "domcontentloaded",
        timeout: thumbnailLoadLimitMs(),
      }),
    );

    await raceAbort(
      slot.page
        .waitForFunction(thumbnailSeekReadyInBrowser, { timeout: 3000 })
        .catch(() => undefined),
    );

    const manifestContent = readManualEditsManifest(opts.projectDir);
    if (manifestContent) {
      const manualScript = createStudioManualEditsRenderBodyScript(manifestContent, {
        activeCompositionPath: opts.compPath,
      });
      if (manualScript) {
        await slot.page.addScriptTag({ content: manualScript }).catch(() => undefined);
      }
    }

    // Wait for local Noto Sans SC / document fonts to settle
    await slot.page
      .evaluate(
        (timeoutMs: number) =>
          Promise.race([
            (document.fonts?.ready ?? Promise.resolve()).catch(() => undefined),
            new Promise<void>((r) => setTimeout(r, timeoutMs)),
          ]),
        FONT_READY_TIMEOUT_MS,
      )
      .catch(() => undefined);

    // Collect any boot-time unhandled rejections
    const bootRejections = await slot.page
      .evaluate(() => {
        const win = window as unknown as { __cutUnhandledRejections?: string[] };
        const items = [...(win.__cutUnhandledRejections ?? [])];
        win.__cutUnhandledRejections = [];
        return items;
      })
      .catch(() => [] as string[]);
    slot.bootDiagnostics.unhandledRejections.push(...bootRejections);
  }

  private async acquireSlot(opts: AcquireWarmPageOptions): Promise<WarmPageSlot> {
    const signature = this.computeCompositeSignature(opts.projectDir);

    while (true) {
      if (this.shuttingDown) {
        throw new Error("PerceptionPagePool is shutting down");
      }
      if (opts.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      // Drop any dead/closed slots first
      this.slots = this.slots.filter((s) => !s.page.isClosed());

      // 1. Exact warm hit (same project, comp, signature, dimensions) if not requesting freshReload
      if (!opts.freshReload) {
        const exact = this.slots.find(
          (s) =>
            !s.inUse &&
            s.projectId === opts.projectId &&
            s.compPath === opts.compPath &&
            s.signature === signature &&
            s.width === opts.width &&
            s.height === opts.height,
        );
        if (exact) {
          exact.inUse = true;
          exact.lastUsedAt = Date.now();
          return exact;
        }
      }

      // 1b. Reuse an idle slot already targeting the same project/comp (stale signature or freshReload)
      // instead of spawning redundant tabs for sequential edits. Only open a 2nd tab when concurrent!
      const sameTargetIdle = this.slots.find(
        (s) => !s.inUse && s.projectId === opts.projectId && s.compPath === opts.compPath,
      );
      if (sameTargetIdle) {
        sameTargetIdle.inUse = true;
        sameTargetIdle.lastUsedAt = Date.now();
        try {
          await this.navigateSlot(sameTargetIdle, opts, signature);
          return sameTargetIdle;
        } catch (err) {
          await this.closeSlot(sameTargetIdle);
          this.notifyWaiters();
          throw err;
        }
      }

      // 2. Allocate new slot if under pool cap (reserve synchronously before any await!)
      if (this.slots.length + this.pendingAllocations < this.maxPages) {
        this.pendingAllocations++;
        let slot: WarmPageSlot | null = null;
        try {
          const browser = await this.ensureBrowser();
          const page = await browser.newPage();
          await page.evaluateOnNewDocument(() => {
            const win = window as unknown as { __cutUnhandledRejections?: string[] };
            win.__cutUnhandledRejections = [];
            window.addEventListener("unhandledrejection", (ev) => {
              const reason = ev.reason;
              const msg =
                reason instanceof Error
                  ? reason.message
                  : typeof reason === "string"
                    ? reason
                    : String(reason ?? "Unhandled promise rejection");
              if (win.__cutUnhandledRejections && win.__cutUnhandledRejections.length < 64) {
                win.__cutUnhandledRejections.push(msg);
              }
            });
          });
          slot = {
            page,
            cdp: null,
            projectId: opts.projectId,
            projectDir: opts.projectDir,
            compPath: opts.compPath,
            signature: "",
            // Initialize to 0x0 so the first navigateSlot() always calls setViewport(opts.width, opts.height)
            width: 0,
            height: 0,
            previewUrl: "",
            inUse: true,
            lastUsedAt: Date.now(),
            bootDiagnostics: createEmptyDiagnosticsBucket(),
            activeDiagnostics: createEmptyDiagnosticsBucket(),
          };
          this.attachDiagnosticsListeners(page, () => slot!.activeDiagnostics);
          this.slots.push(slot);
          this.pendingAllocations--;
        } catch (err) {
          this.pendingAllocations--;
          if (slot) await this.closeSlot(slot);
          this.notifyWaiters();
          throw err;
        }
        try {
          await this.navigateSlot(slot, opts, signature);
          return slot;
        } catch (err) {
          await this.closeSlot(slot);
          this.notifyWaiters();
          throw err;
        }
      }

      // 3. Reuse least-recently-used idle slot
      const idleSlots = this.slots.filter((s) => !s.inUse).sort((a, b) => a.lastUsedAt - b.lastUsedAt);
      const reuse = idleSlots[0];
      if (reuse) {
        reuse.inUse = true;
        reuse.lastUsedAt = Date.now();
        try {
          await this.navigateSlot(reuse, opts, signature);
          return reuse;
        } catch (err) {
          await this.closeSlot(reuse);
          this.notifyWaiters();
          throw err;
        }
      }

      // 4. All slots busy: wait until one is released
      await new Promise<void>((resolve, reject) => {
        const onWake = () => {
          opts.signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        const onAbort = () => {
          this.waiters = this.waiters.filter((w) => w !== onWake);
          reject(new DOMException("Aborted", "AbortError"));
        };
        if (opts.signal) {
          opts.signal.addEventListener("abort", onAbort, { once: true });
        }
        this.waiters.push(onWake);
      });
    }
  }

  async withWarmPage<T>(
    opts: AcquireWarmPageOptions,
    fn: (lease: WarmPageLease) => Promise<T>,
  ): Promise<T> {
    const slot = await this.acquireSlot(opts);
    try {
      const lease: WarmPageLease = {
        page: slot.page,
        previewUrl: slot.previewUrl,
        projectSignature: slot.signature,
        compPath: slot.compPath,
        width: slot.width,
        height: slot.height,
        bootDiagnostics: {
          consoleErrors: [...slot.bootDiagnostics.consoleErrors],
          consoleWarnings: [...slot.bootDiagnostics.consoleWarnings],
          pageErrors: [...slot.bootDiagnostics.pageErrors],
          unhandledRejections: [...slot.bootDiagnostics.unhandledRejections],
          failedRequests: [...slot.bootDiagnostics.failedRequests],
        },
        seek: async (timeSeconds: number) => {
          const seekDiag = createEmptyDiagnosticsBucket();
          slot.activeDiagnostics = seekDiag;
          await Promise.race([
            slot.page.evaluate(buildPerceptionSeekScript(), timeSeconds),
            new Promise<void>((resolve) => setTimeout(resolve, SEEK_SETTLE_TIMEOUT_MS + FONT_READY_TIMEOUT_MS)),
          ]);
          const rejections = await slot.page
            .evaluate(() => {
              const win = window as unknown as { __cutUnhandledRejections?: string[] };
              const items = [...(win.__cutUnhandledRejections ?? [])];
              win.__cutUnhandledRejections = [];
              return items;
            })
            .catch(() => [] as string[]);
          seekDiag.unhandledRejections.push(...rejections);
          return seekDiag;
        },
        screenshot: async (options?: { type?: "jpeg" | "png"; quality?: number }) => {
          // Serialize Page.captureScreenshot + bringToFront() across warm tabs so
          // headless Chromium / SwiftShader never stalls capturing a background tab.
          let releaseLock!: () => void;
          const prev = this.screenshotQueue;
          this.screenshotQueue = new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
          await prev;
          try {
            await slot.page.bringToFront().catch(() => undefined);
            const raw = await slot.page.screenshot(
              options?.type === "png"
                ? { type: "png" }
                : { type: "jpeg", quality: options?.quality ?? 86 },
            );
            return Buffer.from(raw);
          } finally {
            releaseLock();
          }
        },
      };
      return await fn(lease);
    } catch (err) {
      // If the page crashed or disconnected mid-call, drop the broken slot
      if (slot.page.isClosed()) {
        await this.closeSlot(slot);
      }
      throw err;
    } finally {
      slot.inUse = false;
      slot.lastUsedAt = Date.now();
      this.notifyWaiters();
    }
  }

  invalidateProject(projectId: string): void {
    for (const slot of this.slots) {
      if (slot.projectId === projectId) {
        slot.signature = "";
      }
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const pendingWaiters = this.waiters.splice(0, this.waiters.length);
    for (const wake of pendingWaiters) {
      try {
        wake();
      } catch {
        // ignore
      }
    }
    const toClose = [...this.slots];
    this.slots = [];
    for (const slot of toClose) {
      await this.closeSlot(slot);
    }
    if (this.browserInitPromise) {
      await this.browserInitPromise.catch(() => undefined);
    }
    if (this.browser) {
      const b = this.browser;
      this.browser = null;
      this.browserInitPromise = null;
      await Promise.race([
        b.close().catch(() => undefined),
        new Promise<void>((resolve) =>
          setTimeout(() => {
            try {
              b.process()?.kill("SIGKILL");
            } catch {
              // ignore
            }
            resolve();
          }, 2000),
        ),
      ]);
    }
  }
}
