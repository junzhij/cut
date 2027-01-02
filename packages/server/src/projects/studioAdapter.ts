import { isAtomicTempPath } from "@cut/core/atomic-file";
import { GSAP_CDN_VERSION } from "@cut/core/gsap-cdn";
import { isProjectIgnoredDir } from "@cut/core/project-folders";
import { lintHyperframeHtml, lintProject, type ProjectLintResult } from "@cut/lint";
import {
  affectsPreview,
  affectsProjectSignature,
  compositionsAffectedBy,
  createHeldHistory,
  createProjectSignature,
  DEFAULT_HISTORY_ROOT,
  DELETED_VERSION,
  fileContentVersion,
  identifyFileWrite,
  isPreviewBuilt,
  openProjectHistory,
  PREVIEW_BUNDLE_OPTIONS,
  STUDIO_MANUAL_EDITS_PATH,
  createStudioManualEditsRenderBodyScript,
  type HeldHistory,
  type HistoryHeldElsewhere,
  type HistoryState,
  type LintResult,
  type ProjectHistory,
  type RenderJobState,
  type ResolvedProject,
  type StudioApiAdapter,
} from "@cut/studio-server";
import { encoderJobOptions } from "@cut/studio-server/encoder-options";
import { grantCaptureLoads } from "@cut/studio-server";
import {
  clearElementScreenshotIsolation,
  getElementScreenshotClip,
  thumbnailSeekReadyInBrowser,
  type ScreenshotClip,
} from "@cut/studio-server/screenshot-clip";
import { thumbnailDeviceScaleFactor, thumbnailLoadLimitMs } from "@cut/studio-server";
import chokidar, { type FSWatcher } from "chokidar";
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, relative, resolve } from "node:path";
import type { Browser, Page } from "puppeteer-core";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import {
  reconcileReferencePathDelete,
  reconcileReferencePathRename,
} from "../media/referenceService.js";
import { syncProjectSpecsFromIndex } from "./compositionSpecs.js";
import { ensureLocalFontConfigFile, injectLocalCjkFontsIntoHtml } from "./localFonts.js";
import { installOfflineRegistryBlock, listOfflineRegistryCatalog } from "./offlineRegistry.js";
import { renameComposition } from "../templates/mountMotion.js";
import type { TemplateMarketService } from "../templates/templateMarketService.js";

export interface SseFileChangeEvent {
  path: string;
  version: string | null;
  projectId: string;
  affectsPreview: boolean;
  affectedCompositions: string[] | null;
  [key: string]: unknown;
}

export type SseFileChangeListener = (event: SseFileChangeEvent) => void;

export interface SseReferencesChangeEvent {
  projectId: string;
  reason: "updated" | "reordered" | "analyzed" | "reconciled";
  revision: number;
}

export type SseReferencesChangeListener = (event: SseReferencesChangeEvent) => void;

export interface SseProjectsChangeEvent {
  reason: "created" | "imported" | "updated" | "deleted" | "unregistered";
  projectId?: string;
  revision: number;
}

export type SseProjectsChangeListener = (event: SseProjectsChangeEvent) => void;

export interface SseBrandKitsChangeEvent {
  reason: "created" | "updated" | "deleted" | "project_bound" | "project_detached";
  kitId?: string;
  projectId?: string;
  revision: number;
}

export type SseBrandKitsChangeListener = (event: SseBrandKitsChangeEvent) => void;

const BINARY_MEDIA_EXTS = new Set([
  ".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi", ".mxf",
  ".mp3", ".wav", ".m4a", ".aac", ".ogg", ".opus", ".flac",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp",
  ".woff2", ".woff", ".ttf", ".otf",
]);
const MAX_HASH_READ_BYTES = 2 * 1024 * 1024;

export function resolveChromiumExecutablePath(): string | undefined {
  const candidates = [
    process.env.CUT_CHROMIUM_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
    process.env.PRODUCER_HEADLESS_SHELL_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/opt/homebrew/bin/chromium",
    "/opt/homebrew/bin/google-chrome",
    "/usr/local/bin/chromium",
    "/usr/local/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    Bun.which("chromium") ?? undefined,
    Bun.which("chromium-browser") ?? undefined,
    Bun.which("google-chrome") ?? undefined,
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return undefined;
}

export const GSAP_VENDOR_FILES = new Set([
  "gsap.min.js",
  "CustomEase.min.js",
  "MotionPathPlugin.min.js",
]);

export function resolveGsapVendorDir(): string | null {
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve("gsap/package.json");
    const distDir = join(dirname(pkgPath), "dist");
    if (existsSync(join(distDir, "gsap.min.js"))) return distDir;
  } catch {
    // fallback via @cut/core
  }
  try {
    const corePkg = createRequire(import.meta.url).resolve("@cut/core/package.json");
    const pkgPath = createRequire(corePkg).resolve("gsap/package.json");
    const distDir = join(dirname(pkgPath), "dist");
    if (existsSync(join(distDir, "gsap.min.js"))) return distDir;
  } catch {
    // not installed
  }
  return null;
}

export function shouldWatchProjectPath(relPath: string): boolean {
  if (!relPath || relPath === ".") return true;
  if (isAtomicTempPath(relPath)) return false;
  const parts = relPath.split(/[\\/]+/);
  if (parts.includes(".cut-cache") || parts.includes(".thumbnails")) return false;
  return !parts.some(isProjectIgnoredDir);
}

function readStudioManualEditManifestContent(projectDir: string): string {
  const manifestPath = join(projectDir, STUDIO_MANUAL_EDITS_PATH);
  if (!existsSync(manifestPath)) return "";
  try {
    return readFileSync(manifestPath, "utf8");
  } catch {
    return "";
  }
}

function resolveSeekFunction(): (timeSeconds: number) => void {
  return (t: number) => {
    const safe = Math.max(0, Number(t) || 0);
    const player = Reflect.get(window, "__player") as Record<string, unknown> | undefined;
    const hf = Reflect.get(window, "__hf") as Record<string, unknown> | undefined;
    const gsapObj = Reflect.get(window, "gsap") as Record<string, unknown> | undefined;
    if (player && typeof player.renderSeek === "function") {
      (player.renderSeek as (time: number) => void)(safe);
    } else if (hf && typeof hf.seek === "function") {
      (hf.seek as (time: number) => void)(safe);
    } else if (player && typeof player.seek === "function") {
      (player.seek as (time: number) => void)(safe);
    } else {
      const timelines = Reflect.get(window, "__timelines");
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
    const ticker = gsapObj?.ticker as { tick?: () => void } | undefined;
    ticker?.tick?.();
  };
}

export interface CutStudioAdapterOptions {
  projectsRepo: ProjectsRepo;
  getServerOrigin: () => string | undefined;
  historyRoot?: string;
  registryDir?: string;
  /** Installs from every template source; without it only the bundled catalog is available. */
  templateMarket?: Pick<TemplateMarketService, "install">;
}

export interface CutStudioAdapterHandle {
  adapter: StudioApiAdapter;
  emitFileChange: (projectId: string, relPath?: string) => void;
  emitReferencesChange: (projectId: string, reason?: SseReferencesChangeEvent["reason"]) => void;
  emitProjectsChange: (reason?: SseProjectsChangeEvent["reason"], projectId?: string) => void;
  emitBrandKitsChange: (
    reason?: SseBrandKitsChangeEvent["reason"],
    opts?: { kitId?: string; projectId?: string },
  ) => void;
  addSseListener: (fn: SseFileChangeListener) => () => void;
  addReferencesChangeListener: (fn: SseReferencesChangeListener) => () => void;
  addProjectsChangeListener: (fn: SseProjectsChangeListener) => () => void;
  addBrandKitsChangeListener: (fn: SseBrandKitsChangeListener) => () => void;
  ensureProjectWatched: (projectId: string, projectDir: string) => void;
  unwatchProject: (projectDir: string) => void;
  invalidateProjectSignature: (projectDir: string) => void;
  setFrameTokenResolver: (fn: (projectId: string) => string) => void;
  getFrameToken: (projectId: string) => string | null;
  /** The render now writing this file, whether the user or an agent started it. */
  getActiveRender: (outputPath: string) => RenderJobState | undefined;
  shutdown: () => Promise<void>;
  gsapVendorDir: string | null;
  gsapCdnVersion: string;
}

export function createCutStudioAdapter(options: CutStudioAdapterOptions): CutStudioAdapterHandle {
  const { projectsRepo, getServerOrigin } = options;
  ensureLocalFontConfigFile();
  const historyRoot = resolve(
    options.historyRoot ?? process.env.HYPERFRAMES_HISTORY_ROOT ?? DEFAULT_HISTORY_ROOT,
  );
  const gsapVendorDir = resolveGsapVendorDir();
  let frameTokenResolver: ((projectId: string) => string) | null = null;

  const signatureCache = new Map<string, string>();
  const watchers = new Map<string, { watcher: FSWatcher; projectId: string }>();
  const sseListeners = new Set<SseFileChangeListener>();
  const refSseListeners = new Set<SseReferencesChangeListener>();
  const projectsSseListeners = new Set<SseProjectsChangeListener>();
  const brandKitsSseListeners = new Set<SseBrandKitsChangeListener>();
  let refRevisionCounter = 0;
  let projectsRevisionCounter = 0;
  let brandKitsRevisionCounter = 0;
  const histories = new Map<string, HeldHistory>();
  const inFlightRenders = new Map<AbortController, Promise<void>>();
  const activeRenders = new Map<string, RenderJobState>();
  let writeChain: Promise<void> = Promise.resolve();
  let shuttingDown = false;

  // Shared lazily-reused Puppeteer Chromium browser for thumbnails
  let sharedBrowser: Browser | null = null;
  let browserInitPromise: Promise<Browser | null> | null = null;

  const getSharedBrowser = async (): Promise<Browser | null> => {
    if (shuttingDown) return null;
    if (sharedBrowser?.connected) return sharedBrowser;
    if (browserInitPromise) return browserInitPromise;

    browserInitPromise = (async () => {
      try {
        const executablePath = resolveChromiumExecutablePath();
        if (!executablePath) return null;
        const puppeteer = await import("puppeteer-core");
        const browser = await puppeteer.default.launch({
          headless: true,
          executablePath,
          args: [
            "--no-sandbox",
            "--disable-setuid-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
          ],
        });
        browser.on("disconnected", () => {
          if (sharedBrowser === browser) {
            sharedBrowser = null;
            browserInitPromise = null;
          }
        });
        sharedBrowser = browser;
        return browser;
      } catch (err) {
        console.warn("[cut] Failed to launch thumbnail Chromium:", err);
        browserInitPromise = null;
        return null;
      }
    })();

    return browserInitPromise;
  };

  const getOrCreateHeldHistory = (project: ResolvedProject): HeldHistory => {
    const dirKey = resolve(project.dir);
    let held = histories.get(dirKey);
    if (!held) {
      held = createHeldHistory({
        projectDir: project.dir,
        historyRoot,
        openHistory: openProjectHistory,
        ownerUrl: () => {
          const origin = getServerOrigin();
          return origin ? `${origin}/api/projects/${encodeURIComponent(project.id)}/history` : undefined;
        },
      });
      histories.set(dirKey, held);
    }
    return held;
  };

  const invalidateProjectSignature = (projectDir: string) => {
    signatureCache.delete(resolve(projectDir));
  };

  const emitReferencesChange = (
    projectId: string,
    reason: SseReferencesChangeEvent["reason"] = "updated",
  ) => {
    refRevisionCounter += 1;
    const event: SseReferencesChangeEvent = {
      projectId,
      reason,
      revision: refRevisionCounter,
    };
    for (const listener of refSseListeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  };

  const emitProjectsChange = (
    reason: SseProjectsChangeEvent["reason"] = "updated",
    projectId?: string,
  ) => {
    projectsRevisionCounter += 1;
    const event: SseProjectsChangeEvent = {
      reason,
      ...(projectId ? { projectId } : {}),
      revision: projectsRevisionCounter,
    };
    for (const listener of projectsSseListeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  };

  const emitBrandKitsChange = (
    reason: SseBrandKitsChangeEvent["reason"] = "updated",
    opts?: { kitId?: string; projectId?: string },
  ) => {
    brandKitsRevisionCounter += 1;
    const event: SseBrandKitsChangeEvent = {
      reason,
      ...(opts?.kitId ? { kitId: opts.kitId } : {}),
      ...(opts?.projectId ? { projectId: opts.projectId } : {}),
      revision: brandKitsRevisionCounter,
    };
    for (const listener of brandKitsSseListeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  };

  /** Keeps the project's size, duration and frame rate the same as in its index.html. */
  const followIndexHtml = (projectId: string) => {
    if (syncProjectSpecsFromIndex(projectsRepo, projectId)) emitProjectsChange("updated", projectId);
  };

  const emitFileChangeForDir = (projectId: string, projectDir: string, relPath = ".") => {
    const absPath = relPath === "." ? resolve(projectDir) : resolve(projectDir, relPath);
    let version: string | null = null;
    if (relPath !== ".") {
      try {
        const st = statSync(absPath);
        if (st.isFile()) {
          const ext = extname(absPath).toLowerCase();
          if (st.size > MAX_HASH_READ_BYTES || BINARY_MEDIA_EXTS.has(ext)) {
            version = `stat:${st.size}:${Math.floor(st.mtimeMs)}`;
          } else {
            version = fileContentVersion(readFileSync(absPath));
          }
        }
      } catch {
        version = null;
      }
    }
    const receipt = identifyFileWrite(absPath, version ?? DELETED_VERSION);
    const normRel = relPath.split("\\").join("/");
    if (normRel === "." || normRel === "index.html") followIndexHtml(projectId);
    const isRefUpload = normRel === "assets/references" || normRel.startsWith("assets/references/");
    const isRenderFile = normRel === "renders" || normRel.startsWith("renders/");
    const reloads =
      normRel === "."
        ? true
        : normRel === "markers.json" || normRel.startsWith("beats/") || isRenderFile
          ? false
          : isRefUpload && !isPreviewBuilt(projectDir)
            ? false
            : affectsPreview(projectDir, relPath);
    const event: SseFileChangeEvent = {
      path: relPath,
      version,
      projectId,
      affectsPreview: reloads,
      affectedCompositions: reloads
        ? relPath === "."
          ? null
          : compositionsAffectedBy(projectDir, relPath)
        : [],
      ...receipt,
    };
    for (const listener of sseListeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  };

  const ensureProjectWatched = (projectId: string, projectDir: string) => {
    if (shuttingDown) return;
    const dirKey = resolve(projectDir);
    const existing = watchers.get(dirKey);
    if (existing) {
      existing.projectId = projectId;
      return;
    }
    if (!existsSync(dirKey)) return;

    const watcher = chokidar.watch(dirKey, {
      ignoreInitial: true,
      persistent: true,
      ignored: (targetPath: string) => {
        const rel = relative(dirKey, targetPath);
        if (!rel || rel === ".") return false;
        return !shouldWatchProjectPath(rel) && !affectsProjectSignature(dirKey, targetPath);
      },
    });

    const handleChange = (changedAbsPath: string) => {
      const rel = relative(dirKey, changedAbsPath).split("\\").join("/") || ".";
      if (rel === "." || affectsProjectSignature(dirKey, changedAbsPath)) {
        invalidateProjectSignature(dirKey);
      }
      const held = histories.get(dirKey);
      if (held) {
        void held.noteChange(rel).catch(() => undefined);
      }
      if (shouldWatchProjectPath(rel)) {
        emitFileChangeForDir(projectId, dirKey, rel);
      }
    };

    // An edit made before the watcher was ready is not reported
    watcher.on("ready", () => {
      if (!shuttingDown) followIndexHtml(projectId);
    });
    watcher.on("add", handleChange);
    watcher.on("change", handleChange);
    watcher.on("unlink", handleChange);
    watcher.on("error", () => {
      // degrade gracefully
    });

    watchers.set(dirKey, { watcher, projectId });
  };

  const unwatchProject = (projectDir: string) => {
    const dirKey = resolve(projectDir);
    const entry = watchers.get(dirKey);
    if (entry) {
      watchers.delete(dirKey);
      void entry.watcher.close().catch(() => undefined);
    }
    signatureCache.delete(dirKey);
    const held = histories.get(dirKey);
    if (held) {
      histories.delete(dirKey);
      void held.close().catch(() => undefined);
    }
  };

  const adapter: StudioApiAdapter = {
    listProjects(): ResolvedProject[] {
      const list = projectsRepo.list();
      const resolvedList: ResolvedProject[] = [];
      for (const p of list) {
        if (!existsSync(p.dir)) continue;
        ensureProjectWatched(p.id, p.dir);
        resolvedList.push({
          id: p.id,
          dir: p.dir,
          title: p.name,
        });
      }
      return resolvedList;
    },

    resolveProject(id: string): ResolvedProject | null {
      const p = projectsRepo.getById(id);
      if (!p || !existsSync(p.dir)) return null;
      ensureProjectWatched(p.id, p.dir);
      return {
        id: p.id,
        dir: p.dir,
        title: p.name,
      };
    },

    history(project): Promise<ProjectHistory | HistoryHeldElsewhere | null> {
      return getOrCreateHeldHistory(project).get();
    },

    historyState(project): Promise<HistoryState | null> {
      return getOrCreateHeldHistory(project).state();
    },

    beginWrite(_kind) {
      let release!: () => void;
      const next = new Promise<void>((res) => {
        release = res;
      });
      const prev = writeChain;
      writeChain = next;
      return prev.then(() => release);
    },

    async bundle(projectDir, bundleOpts): Promise<string | null> {
      try {
        const { bundleToSingleHtml, isCompositionTooLargeError } = await import(
          "@cut/core/compiler"
        ).then(async (compiler) => {
          return {
            bundleToSingleHtml: compiler.bundleToSingleHtml,
            isCompositionTooLargeError: (err: unknown) => {
              return (
                err instanceof Error &&
                err.name === "CompositionTooLargeError"
              );
            },
          };
        });
        void isCompositionTooLargeError;
        let html = await bundleToSingleHtml(projectDir, {
          ...PREVIEW_BUNDLE_OPTIONS,
          ...bundleOpts,
        });
        html = html.replace(
          'data-hyperframes-preview-runtime="1" src=""',
          'data-hyperframes-preview-runtime="1" src="/api/runtime.js"',
        );
        return html;
      } catch (err) {
        if (err instanceof Error && err.name === "CompositionTooLargeError") {
          throw err;
        }
        console.error("[cut] Bundle failed:", err);
        return null;
      }
    },

    getProjectSignature(projectDir: string): string {
      const key = resolve(projectDir);
      let sig = signatureCache.get(key);
      if (!sig) {
        sig = createProjectSignature(projectDir);
        signatureCache.set(key, sig);
      }
      return sig;
    },

    invalidateProjectSignature,

    outsideAssetsAllowed: () => false,

    async lint(html, opts): Promise<LintResult> {
      return await lintHyperframeHtml(html, { ...opts, host: "studio" });
    },

    async lintProject(projectDir: string, _signal?: AbortSignal): Promise<ProjectLintResult> {
      return lintProject(projectDir, undefined, { host: "studio" });
    },

    runtimeUrl: "/api/runtime.js",
    gsapLocalRoot: gsapVendorDir ? "/api/vendor/npm" : undefined,
    serverOrigin: getServerOrigin,
    rendersDir: (project) => join(project.dir, "renders"),

    transformPreviewHtml({ html }) {
      return injectLocalCjkFontsIntoHtml(html);
    },

    startRender(opts): RenderJobState {
      if (shuttingDown) {
        return {
          id: opts.jobId,
          status: "failed",
          progress: 0,
          outputPath: opts.outputPath,
          error: "Server is shutting down",
        };
      }

      const abortController = new AbortController();
      const state: RenderJobState = {
        id: opts.jobId,
        status: "rendering",
        progress: 0,
        outputPath: opts.outputPath,
        cancel: () => abortController.abort(),
      };

      const outputKey = resolve(opts.outputPath);
      activeRenders.set(outputKey, state);
      const startTime = Date.now();
      const run = (async () => {
        const removeCancelledOutput = () => {
          state.status = "cancelled";
          for (const suffix of ["", ".meta.json"]) {
            const fp = suffix
              ? opts.outputPath.replace(/\.(mp4|webm|mov|gif)$/, suffix)
              : opts.outputPath;
            try {
              if (existsSync(fp)) unlinkSync(fp);
            } catch {
              // ignore
            }
          }
        };

        try {
          const { createRenderJob, executeRenderJob } = await import("@cut/producer");
          const executablePath = resolveChromiumExecutablePath();
          if (executablePath && !process.env.PRODUCER_HEADLESS_SHELL_PATH) {
            process.env.PRODUCER_HEADLESS_SHELL_PATH = executablePath;
          }
          const manifestContent = readStudioManualEditManifestContent(opts.project.dir);
          const manualEditsRenderScript = createStudioManualEditsRenderBodyScript(manifestContent, {
            activeCompositionPath: opts.composition,
          });
          const job = createRenderJob({
            fps: opts.fps,
            quality: opts.quality as "draft" | "standard" | "high",
            format: opts.format,
            ...(opts.gifLoop !== undefined ? { gifLoop: opts.gifLoop } : {}),
            outputResolution: opts.outputResolution,
            ...(manualEditsRenderScript ? { renderBodyScripts: [manualEditsRenderScript] } : {}),
            ...(opts.composition ? { entryFile: opts.composition } : {}),
            ...(opts.variables ? { variables: opts.variables } : {}),
            ...(opts.range ? { range: opts.range } : {}),
            ...encoderJobOptions(opts),
            ...(opts.useGpu ? { useGpu: true } : {}),
            ...(opts.pageMotionBlur ? { pageMotionBlur: opts.pageMotionBlur } : {}),
            allowOutsideProjectAssets: false,
          });

          await executeRenderJob(
            job,
            opts.project.dir,
            opts.outputPath,
            (j: { progress: number; currentStage?: string }) => {
              state.progress = j.progress;
              if (j.currentStage) state.stage = j.currentStage;
            },
            abortController.signal,
          );

          if (abortController.signal.aborted) {
            removeCancelledOutput();
            return;
          }

          if (job.audioLoweredDb !== undefined) state.audioLoweredDb = job.audioLoweredDb;
          state.status = "complete";
          state.progress = 100;
          const metaPath = opts.outputPath.replace(/\.(mp4|webm|mov|gif)$/, ".meta.json");
          writeFileSync(
            metaPath,
            JSON.stringify({
              status: "complete",
              durationMs: Date.now() - startTime,
              ...(job.audioLoweredDb !== undefined ? { audioLoweredDb: job.audioLoweredDb } : {}),
            }),
          );
          const relRender = relative(resolve(opts.project.dir), resolve(opts.outputPath)).split("\\").join("/");
          emitFileChangeForDir(opts.project.id, opts.project.dir, relRender);
        } catch (err) {
          if (abortController.signal.aborted) {
            removeCancelledOutput();
            return;
          }
          state.status = "failed";
          state.error = err instanceof Error ? err.message : String(err);
          try {
            const metaPath = opts.outputPath.replace(/\.(mp4|webm|mov|gif)$/, ".meta.json");
            writeFileSync(metaPath, JSON.stringify({ status: "failed", error: state.error }));
          } catch {
            // ignore
          }
        }
      })();

      inFlightRenders.set(abortController, run);
      const forget = () => {
        inFlightRenders.delete(abortController);
        activeRenders.delete(outputKey);
      };
      run.then(forget, forget);
      return state;
    },

    async generateThumbnail(opts): Promise<Buffer | null> {
      const browser = await getSharedBrowser();
      if (!browser || opts.signal.aborted) return null;

      let page: Page | null = null;
      try {
        page = await browser.newPage();
        const width = opts.width || 1920;
        const height = opts.height || 1080;
        await page.setViewport({
          width,
          height,
          deviceScaleFactor: thumbnailDeviceScaleFactor(opts),
        });

        const cdp = await page.createCDPSession();
        await grantCaptureLoads(cdp, opts.previewUrl);
        await cdp
          .send("Network.enable")
          .then(() =>
            cdp.send("Network.setBlockedURLs", {
              urls: ["*://fonts.googleapis.com/*", "*://fonts.gstatic.com/*"],
            }),
          )
          .catch(() => undefined);
        await page.goto(opts.previewUrl, {
          waitUntil: "domcontentloaded",
          timeout: thumbnailLoadLimitMs(),
        });

        await page
          .waitForFunction(thumbnailSeekReadyInBrowser, { timeout: 5000 })
          .catch(() => undefined);

        if (opts.signal.aborted) return null;

        await page.evaluate(resolveSeekFunction(), opts.seekTime);

        const manifestContent = readStudioManualEditManifestContent(opts.project.dir);
        const manualScript = createStudioManualEditsRenderBodyScript(manifestContent, {
          activeCompositionPath: opts.compPath,
        });
        if (manualScript) {
          await page.addScriptTag({ content: manualScript });
        }

        await page.evaluate(
          () =>
            new Promise<void>((res) => {
              const body = document.body;
              if (body && getComputedStyle(body).backgroundColor === "rgba(0, 0, 0, 0)") {
                body.style.backgroundColor = "#1c2028";
              }
              const fontsReady = document.fonts?.ready ?? Promise.resolve();
              Promise.race([
                fontsReady,
                new Promise<void>((timeoutRes) => setTimeout(timeoutRes, 3000)),
              ]).finally(() => {
                requestAnimationFrame(() => requestAnimationFrame(() => res()));
              });
            }),
        );
        await new Promise((r) => setTimeout(r, 150));

        if (opts.signal.aborted) return null;

        try {
          const clip: ScreenshotClip | undefined = opts.selector
            ? await page.evaluate(getElementScreenshotClip, opts.selector, opts.selectorIndex)
            : undefined;
          return (await page.screenshot(
            opts.format === "png"
              ? { type: "png", ...(clip ? { clip } : {}) }
              : { type: "jpeg", quality: 80, ...(clip ? { clip } : {}) },
          )) as Buffer;
        } finally {
          if (opts.selector) {
            await page.evaluate(clearElementScreenshotIsolation).catch(() => undefined);
          }
        }
      } catch (err) {
        if (!opts.signal.aborted && !shuttingDown) {
          console.warn("[cut] Thumbnail generation failed:", err);
        }
        return null;
      } finally {
        if (page) {
          await page.close().catch(() => undefined);
        }
      }
    },

    async listRegistryCatalog() {
      return listOfflineRegistryCatalog(options.registryDir);
    },

    async installRegistryBlock(opts) {
      const { compositionId } = opts;
      const editPage = (html: string, item: { name: string }) =>
        compositionId && compositionId !== item.name ? renameComposition(html, compositionId) : html;
      const result = options.templateMarket
        ? await options.templateMarket.install(opts.project.dir, opts.blockName, editPage)
        : installOfflineRegistryBlock({
            projectDir: opts.project.dir,
            blockName: opts.blockName,
            registryDir: options.registryDir,
            editPage,
          });
      invalidateProjectSignature(opts.project.dir);
      for (const relPath of result.written) {
        emitFileChangeForDir(opts.project.id, opts.project.dir, relPath);
      }
      return result;
    },

    onFileRenamed(opts) {
      if (
        reconcileReferencePathRename(
          opts.project.id,
          opts.project.dir,
          opts.oldPath,
          opts.newPath,
          opts.isDirectory,
        )
      ) {
        emitReferencesChange(opts.project.id, "reconciled");
      }
    },

    onFileDeleted(opts) {
      if (
        reconcileReferencePathDelete(
          opts.project.id,
          opts.project.dir,
          opts.path,
          opts.isDirectory,
        )
      ) {
        emitReferencesChange(opts.project.id, "reconciled");
      }
      const normPath = opts.path.split("\\").join("/");
      if (normPath.startsWith("renders/")) {
        emitFileChangeForDir(opts.project.id, opts.project.dir, normPath);
      }
    },
  };

  // index.html may have changed while Cut was closed, or before it kept these in step
  for (const project of projectsRepo.list()) syncProjectSpecsFromIndex(projectsRepo, project.id);

  return {
    adapter,
    emitFileChange: (projectId: string, relPath = ".") => {
      const p = projectsRepo.getById(projectId);
      if (!p) return;
      emitFileChangeForDir(projectId, p.dir, relPath);
    },
    emitReferencesChange,
    emitProjectsChange,
    emitBrandKitsChange,
    addSseListener: (fn: SseFileChangeListener) => {
      sseListeners.add(fn);
      return () => {
        sseListeners.delete(fn);
      };
    },
    addReferencesChangeListener: (fn: SseReferencesChangeListener) => {
      refSseListeners.add(fn);
      return () => {
        refSseListeners.delete(fn);
      };
    },
    addProjectsChangeListener: (fn: SseProjectsChangeListener) => {
      projectsSseListeners.add(fn);
      return () => {
        projectsSseListeners.delete(fn);
      };
    },
    addBrandKitsChangeListener: (fn: SseBrandKitsChangeListener) => {
      brandKitsSseListeners.add(fn);
      return () => {
        brandKitsSseListeners.delete(fn);
      };
    },
    ensureProjectWatched,
    unwatchProject,
    invalidateProjectSignature,
    setFrameTokenResolver: (fn: (projectId: string) => string) => {
      frameTokenResolver = fn;
    },
    getActiveRender: (outputPath) => activeRenders.get(resolve(outputPath)),
    getFrameToken: (projectId: string) => (frameTokenResolver ? frameTokenResolver(projectId) : null),
    gsapVendorDir,
    gsapCdnVersion: GSAP_CDN_VERSION,
    shutdown: async () => {
      shuttingDown = true;
      for (const [ac] of inFlightRenders) ac.abort();
      const closeWatchers = [...watchers.values()].map((w) => w.watcher.close().catch(() => undefined));
      watchers.clear();
      const closeHistories = [...histories.values()].map((h) => h.close().catch(() => undefined));
      histories.clear();
      const closeBrowser = (async () => {
        if (browserInitPromise) await browserInitPromise.catch(() => undefined);
        if (sharedBrowser) {
          const b = sharedBrowser;
          sharedBrowser = null;
          browserInitPromise = null;
          await b.close().catch(() => undefined);
        }
      })();
      await Promise.race([
        Promise.allSettled([...closeWatchers, ...closeHistories, closeBrowser]),
        new Promise<void>((r) => setTimeout(r, 3000)),
      ]);
    },
  };
}
