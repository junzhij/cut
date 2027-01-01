import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { lintProject } from "@cut/lint";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";
import type { ArtifactCacheManager } from "./artifactCache.js";
import type { McpRouter } from "./mcpRouter.js";
import type {
  PageDiagnosticsBucket,
  PerceptionPagePool,
} from "./perceptionPagePool.js";

export interface CompositionMeta {
  compPath: string;
  absPath: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
}

export function readCompositionMeta(
  projectDir: string,
  requestedCompPath = "index.html",
  fallbackDuration = 10,
): CompositionMeta | null {
  const cleanComp = requestedCompPath.replace(/^\/+/, "") || "index.html";
  const rootAbs = resolve(projectDir);
  const absPath = resolve(rootAbs, cleanComp);
  if (absPath !== rootAbs && !absPath.startsWith(rootAbs + sep)) return null;
  if (!existsSync(absPath)) return null;

  let html = "";
  try {
    html = readFileSync(absPath, "utf8");
  } catch {
    return null;
  }

  // For sub-compositions wrapped in <template>, fall back to index.html for canvas dimensions/fps
  let rootHtml = html;
  if (cleanComp !== "index.html") {
    const idxPath = resolve(rootAbs, "index.html");
    if (existsSync(idxPath)) {
      try {
        rootHtml = readFileSync(idxPath, "utf8");
      } catch {
        // ignore
      }
    }
  }

  const pickInt = (primary: string, fallback: string, re: RegExp, def: number): number => {
    const m1 = re.exec(primary);
    const v1 = m1?.[1] ? Number.parseInt(m1[1], 10) : NaN;
    if (Number.isFinite(v1) && v1 > 0) return v1;
    const m2 = re.exec(fallback);
    const v2 = m2?.[1] ? Number.parseInt(m2[1], 10) : NaN;
    if (Number.isFinite(v2) && v2 > 0) return v2;
    return def;
  };
  const pickFloat = (primary: string, fallback: string, re: RegExp, def: number): number => {
    const m1 = re.exec(primary);
    const v1 = m1?.[1] ? Number.parseFloat(m1[1]) : NaN;
    if (Number.isFinite(v1) && v1 > 0) return v1;
    const m2 = re.exec(fallback);
    const v2 = m2?.[1] ? Number.parseFloat(m2[1]) : NaN;
    if (Number.isFinite(v2) && v2 > 0) return v2;
    return def;
  };

  const width = pickInt(html, rootHtml, /\bdata-width\s*=\s*["'](\d+)["']/i, 1920);
  const height = pickInt(html, rootHtml, /\bdata-height\s*=\s*["'](\d+)["']/i, 1080);
  const fps = pickInt(html, rootHtml, /\bdata-fps\s*=\s*["'](\d+)["']/i, 30);
  const duration = pickFloat(
    html,
    rootHtml,
    /\bdata-duration\s*=\s*["']([\d.]+)["']/i,
    fallbackDuration,
  );

  return { compPath: cleanComp, absPath, width, height, fps, duration };
}

function resolveTimestamps(
  args: Record<string, unknown>,
  duration: number,
  defaultCount: number,
): number[] | { error: string } {
  if (Array.isArray(args.times)) {
    const valid: number[] = [];
    for (const raw of args.times) {
      if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
        return { error: "times must be an array of non-negative finite numbers" };
      }
      valid.push(Math.max(0, Math.min(duration, Math.round(raw * 1000) / 1000)));
    }
    if (valid.length === 0) return { error: "times must contain at least one timestamp" };
    return valid.slice(0, 16);
  }

  const startRaw = typeof args.start === "number" && Number.isFinite(args.start) ? args.start : 0;
  const endRaw = typeof args.end === "number" && Number.isFinite(args.end) ? args.end : duration;
  const start = Math.max(0, Math.min(duration, startRaw));
  const end = Math.max(start, Math.min(duration, endRaw));
  const countRaw =
    typeof args.count === "number" && Number.isFinite(args.count)
      ? Math.floor(args.count)
      : defaultCount;
  const count = Math.max(1, Math.min(16, countRaw));

  if (count === 1) return [Math.round(start * 1000) / 1000];
  const span = Math.max(0, end - start);
  if (span === 0) return [Math.round(start * 1000) / 1000];

  // Sample slightly inside [start, end] edges when spanning full duration so final frame isn't blank
  const safeEnd = end >= duration && duration > 0.2 ? Math.max(start, duration - 0.05) : end;
  const step = (safeEnd - start) / (count - 1);
  return Array.from({ length: count }, (_, i) => Math.round((start + step * i) * 1000) / 1000);
}

async function stitchContactSheetInPage(
  page: import("puppeteer-core").Page,
  tiles: Array<{ dataUrl: string; label: string }>,
  opts: { columns: number; tileWidth: number; tileHeight: number },
): Promise<{ buffer: Buffer; width: number; height: number; columns: number; rows: number }> {
  const columns = Math.max(1, Math.min(opts.columns, tiles.length));
  const rows = Math.ceil(tiles.length / columns);
  const gap = 8;
  const pad = 10;
  const width = pad * 2 + columns * opts.tileWidth + (columns - 1) * gap;
  const height = pad * 2 + rows * opts.tileHeight + (rows - 1) * gap;

  const stitchedBase64 = await page.evaluate(
    async (
      tileItems: Array<{ dataUrl: string; label: string }>,
      cfg: {
        width: number;
        height: number;
        columns: number;
        tileWidth: number;
        tileHeight: number;
        gap: number;
        pad: number;
      },
    ) => {
      const canvas = document.createElement("canvas");
      canvas.width = cfg.width;
      canvas.height = cfg.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas context unavailable");

      ctx.fillStyle = "#0f1117";
      ctx.fillRect(0, 0, cfg.width, cfg.height);

      const loadImage = (src: string) =>
        new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
          const img = new Image();
          img.onload = () => resolveImg(img);
          img.onerror = () => rejectImg(new Error("Failed to decode tile image"));
          img.src = src;
        });

      const images = await Promise.all(tileItems.map((t) => loadImage(t.dataUrl)));

      for (let i = 0; i < images.length; i++) {
        const img = images[i]!;
        const col = i % cfg.columns;
        const row = Math.floor(i / cfg.columns);
        const x = cfg.pad + col * (cfg.tileWidth + cfg.gap);
        const y = cfg.pad + row * (cfg.tileHeight + cfg.gap);

        ctx.drawImage(img, x, y, cfg.tileWidth, cfg.tileHeight);
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, cfg.tileWidth - 1, cfg.tileHeight - 1);

        // Timestamp & frame badge
        const label = tileItems[i]!.label;
        ctx.font = '600 13px "JetBrains Mono", ui-monospace, SFMono-Regular, monospace';
        const metrics = ctx.measureText(label);
        const bw = Math.ceil(metrics.width) + 14;
        const bh = 22;
        ctx.fillStyle = "rgba(9, 11, 16, 0.84)";
        ctx.fillRect(x + 6, y + 6, bw, bh);
        ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
        ctx.strokeRect(x + 6.5, y + 6.5, bw - 1, bh - 1);
        ctx.fillStyle = "#f8fafc";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + 13, y + 6 + bh / 2);
      }

      const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
      return dataUrl.replace(/^data:image\/jpeg;base64,/, "");
    },
    tiles,
    { width, height, columns, tileWidth: opts.tileWidth, tileHeight: opts.tileHeight, gap, pad },
  );

  return {
    buffer: Buffer.from(stitchedBase64, "base64"),
    width,
    height,
    columns,
    rows,
  };
}

async function resizeJpegInPage(
  page: import("puppeteer-core").Page,
  rawJpegBase64: string,
  targetWidth: number,
  targetHeight: number,
): Promise<Buffer> {
  const outBase64 = await page.evaluate(
    async (dataUrl: string, w: number, h: number) => {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = () => rej(new Error("resize decode failed"));
        el.src = dataUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas unavailable");
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL("image/jpeg", 0.85).replace(/^data:image\/jpeg;base64,/, "");
    },
    `data:image/jpeg;base64,${rawJpegBase64}`,
    targetWidth,
    targetHeight,
  );
  return Buffer.from(outBase64, "base64");
}

export interface PerceptionToolsDeps {
  projectsRepo: ProjectsRepo;
  studioHandle: CutStudioAdapterHandle;
  pagePool: PerceptionPagePool;
  artifactCache: ArtifactCacheManager;
  mcpRouter?: McpRouter;
  getHeadlessPlayhead?: (projectId: string) => number;
}

export class PerceptionToolsService {
  private readonly projectsRepo: ProjectsRepo;
  private readonly studioHandle: CutStudioAdapterHandle;
  private readonly pagePool: PerceptionPagePool;
  private readonly artifactCache: ArtifactCacheManager;
  private readonly mcpRouter?: McpRouter;
  private readonly getHeadlessPlayhead?: (projectId: string) => number;

  constructor(deps: PerceptionToolsDeps) {
    this.projectsRepo = deps.projectsRepo;
    this.studioHandle = deps.studioHandle;
    this.pagePool = deps.pagePool;
    this.artifactCache = deps.artifactCache;
    this.mcpRouter = deps.mcpRouter;
    this.getHeadlessPlayhead = deps.getHeadlessPlayhead;
  }

  async studioFrames(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : "index.html";
    const meta = readCompositionMeta(project.dir, compPath, project.duration ?? 10);
    if (!meta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    const timesOrErr = resolveTimestamps(args, meta.duration, 6);
    if (!Array.isArray(timesOrErr)) {
      return { ok: false, kind: "invalid", error: timesOrErr.error };
    }
    const times = timesOrErr;
    const includeImage = args.includeImage !== false;
    const targetWidth =
      typeof args.width === "number" && Number.isFinite(args.width)
        ? Math.max(160, Math.min(meta.width, Math.floor(args.width)))
        : Math.min(960, meta.width);
    const targetHeight = Math.max(90, Math.round((targetWidth / meta.width) * meta.height));

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_frames",
      kind: "capture",
      label:
        times.length === 1
          ? `Capturing frame @ ${times[0]!.toFixed(2)}s`
          : `Capturing ${times.length} frames`,
      time: times[0],
    });

    const batchId = randomUUID().slice(0, 8);

    return this.pagePool.withWarmPage(
      {
        projectId,
        projectDir: project.dir,
        compPath: meta.compPath,
        width: meta.width,
        height: meta.height,
        signal,
      },
      async (lease) => {
        const frames: Array<{
          time: number;
          frameNumber: number;
          path: string;
          relativePath: string;
          streamUrl: string;
          width: number;
          height: number;
        }> = [];
        const tiles: Array<{ dataUrl: string; label: string }> = [];
        let singleImageBase64: string | null = null;

        for (let i = 0; i < times.length; i++) {
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          const t = times[i]!;
          const frameNumber = Math.round(t * meta.fps);
          await lease.seek(t);
          const rawBuf = await lease.screenshot({ type: "jpeg", quality: 86 });
          const rawB64 = rawBuf.toString("base64");

          const outBuf =
            targetWidth < meta.width
              ? await resizeJpegInPage(lease.page, rawB64, targetWidth, targetHeight)
              : rawBuf;
          const written = this.artifactCache.writeArtifact(
            projectId,
            project.dir,
            "frames",
            `frame-${batchId}-${i}-t${t.toFixed(2)}s.jpg`,
            outBuf,
          );

          frames.push({
            time: t,
            frameNumber,
            path: written.absPath,
            relativePath: written.relativePath,
            streamUrl: written.streamUrl,
            width: targetWidth,
            height: targetHeight,
          });
          tiles.push({
            dataUrl: `data:image/jpeg;base64,${outBuf.toString("base64")}`,
            label: `t=${t.toFixed(2)}s (#${frameNumber})`,
          });
          if (times.length === 1) {
            singleImageBase64 = outBuf.toString("base64");
          }
        }

        let contactSheet:
          | {
              path: string;
              relativePath: string;
              streamUrl: string;
              width: number;
              height: number;
              columns: number;
              rows: number;
            }
          | undefined;
        let mcpImageBase64 = singleImageBase64;

        if (times.length > 1) {
          const tileW = Math.min(480, targetWidth);
          const tileH = Math.max(90, Math.round((tileW / meta.width) * meta.height));
          const cols =
            typeof args.columns === "number"
              ? Math.max(1, Math.min(4, Math.floor(args.columns)))
              : times.length <= 2
                ? times.length
                : times.length <= 4
                  ? 2
                  : 3;
          const stitched = await stitchContactSheetInPage(lease.page, tiles, {
            columns: cols,
            tileWidth: tileW,
            tileHeight: tileH,
          });
          const sheetArt = this.artifactCache.writeArtifact(
            projectId,
            project.dir,
            "frames",
            `sheet-${batchId}-${times.length}f.jpg`,
            stitched.buffer,
          );
          contactSheet = {
            path: sheetArt.absPath,
            relativePath: sheetArt.relativePath,
            streamUrl: sheetArt.streamUrl,
            width: stitched.width,
            height: stitched.height,
            columns: stitched.columns,
            rows: stitched.rows,
          };
          mcpImageBase64 = stitched.buffer.toString("base64");
        }

        return {
          ok: true,
          compositionPath: meta.compPath,
          duration: meta.duration,
          fps: meta.fps,
          canvas: { width: meta.width, height: meta.height },
          frames,
          ...(contactSheet ? { contactSheet } : {}),
          ...(includeImage && mcpImageBase64
            ? { _mcpImages: [{ mimeType: "image/jpeg", data: mcpImageBase64 }] }
            : {}),
        };
      },
    );
  }

  async studioContactSheet(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : "index.html";
    const meta = readCompositionMeta(project.dir, compPath, project.duration ?? 10);
    if (!meta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    const timesOrErr = resolveTimestamps(args, meta.duration, 6);
    if (!Array.isArray(timesOrErr)) {
      return { ok: false, kind: "invalid", error: timesOrErr.error };
    }
    const times = timesOrErr;
    const columns =
      typeof args.columns === "number" && Number.isFinite(args.columns)
        ? Math.max(1, Math.min(4, Math.floor(args.columns)))
        : times.length <= 2
          ? times.length
          : times.length <= 4
            ? 2
            : 3;
    const tileWidth =
      typeof args.tileWidth === "number" && Number.isFinite(args.tileWidth)
        ? Math.max(160, Math.min(960, Math.floor(args.tileWidth)))
        : 480;
    const tileHeight = Math.max(90, Math.round((tileWidth / meta.width) * meta.height));

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_contact_sheet",
      kind: "capture",
      label: `Contact sheet (${times.length} frames)`,
      time: times[0],
    });

    const batchId = randomUUID().slice(0, 8);

    return this.pagePool.withWarmPage(
      {
        projectId,
        projectDir: project.dir,
        compPath: meta.compPath,
        width: meta.width,
        height: meta.height,
        signal,
      },
      async (lease) => {
        const tiles: Array<{ dataUrl: string; label: string }> = [];
        const frameEntries: Array<{ time: number; frameNumber: number; col: number; row: number }> =
          [];

        for (let i = 0; i < times.length; i++) {
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          const t = times[i]!;
          const frameNumber = Math.round(t * meta.fps);
          await lease.seek(t);
          const rawBuf = await lease.screenshot({ type: "jpeg", quality: 84 });
          tiles.push({
            dataUrl: `data:image/jpeg;base64,${rawBuf.toString("base64")}`,
            label: `t=${t.toFixed(2)}s (#${frameNumber})`,
          });
          frameEntries.push({
            time: t,
            frameNumber,
            col: i % columns,
            row: Math.floor(i / columns),
          });
        }

        const stitched = await stitchContactSheetInPage(lease.page, tiles, {
          columns,
          tileWidth,
          tileHeight,
        });
        const written = this.artifactCache.writeArtifact(
          projectId,
          project.dir,
          "frames",
          `contact-sheet-${batchId}-${times.length}f.jpg`,
          stitched.buffer,
        );

        return {
          ok: true,
          compositionPath: meta.compPath,
          duration: meta.duration,
          fps: meta.fps,
          path: written.absPath,
          relativePath: written.relativePath,
          streamUrl: written.streamUrl,
          width: stitched.width,
          height: stitched.height,
          columns: stitched.columns,
          rows: stitched.rows,
          frames: frameEntries,
          _mcpImages: [{ mimeType: "image/jpeg", data: stitched.buffer.toString("base64") }],
        };
      },
    );
  }

  /**
   * Legacy `studio_frame` alias — now server-authoritative via PerceptionPagePool
   * (zero mutation of user's Studio playhead, returns path + streamUrl + native MCP image).
   */
  async studioFrameCompat(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : "index.html";
    const meta = readCompositionMeta(project.dir, compPath, project.duration ?? 10);
    if (!meta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    let time = this.getHeadlessPlayhead?.(projectId) ?? 0;
    if (args.time !== undefined) {
      if (typeof args.time !== "number" || !Number.isFinite(args.time) || args.time < 0) {
        return {
          ok: false,
          kind: "invalid",
          error: "time must be a non-negative finite number",
        };
      }
      time = Math.max(0, Math.min(meta.duration, args.time));
    }

    const settleRaw =
      typeof args.settleMs === "number" && Number.isFinite(args.settleMs)
        ? Math.floor(args.settleMs)
        : 0;
    const settledMs = Math.max(0, Math.min(5000, settleRaw));

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_frame",
      kind: "capture",
      label: `Capturing frame @ ${time.toFixed(2)}s`,
      time,
    });

    try {
      return await this.pagePool.withWarmPage(
        {
          projectId,
          projectDir: project.dir,
          compPath: meta.compPath,
          width: meta.width,
          height: meta.height,
          signal,
        },
        async (lease) => {
          await lease.seek(time);
          const rawBuf = await lease.screenshot({ type: "jpeg", quality: 88 });
          const targetW = Math.min(1280, meta.width);
          const targetH = Math.max(90, Math.round((targetW / meta.width) * meta.height));
          const outBuf =
            targetW < meta.width
              ? await resizeJpegInPage(lease.page, rawBuf.toString("base64"), targetW, targetH)
              : rawBuf;
          const written = this.artifactCache.writeArtifact(
            projectId,
            project.dir,
            "frames",
            `frame-${randomUUID().slice(0, 8)}-t${time.toFixed(2)}s.jpg`,
            outBuf,
          );
          const legacyUrl = `/api/projects/${encodeURIComponent(projectId)}/thumbnail/${encodeURIComponent(meta.compPath)}?t=${time}&format=png&output=source`;
          return {
            ok: true,
            url: legacyUrl,
            streamUrl: written.streamUrl,
            path: written.absPath,
            relativePath: written.relativePath,
            time,
            compositionPath: meta.compPath,
            settledMs,
            width: targetW,
            height: targetH,
            _mcpImages: [{ mimeType: "image/jpeg", data: outBuf.toString("base64") }],
          };
        },
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fallback cleanly in minimal environments without Chromium
      const url = `/api/projects/${encodeURIComponent(projectId)}/thumbnail/${encodeURIComponent(meta.compPath)}?t=${time}&format=png&output=source`;
      return {
        ok: true,
        url,
        time,
        compositionPath: meta.compPath,
        settledMs,
      };
    }
  }

  async studioDiagnose(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : "index.html";
    const meta = readCompositionMeta(project.dir, compPath, project.duration ?? 10);
    if (!meta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    let inspectTimes: number[];
    if (Array.isArray(args.times) && args.times.length > 0) {
      const parsed = resolveTimestamps({ times: args.times }, meta.duration, 1);
      if (!Array.isArray(parsed)) return { ok: false, kind: "invalid", error: parsed.error };
      inspectTimes = parsed.slice(0, 8);
    } else if (typeof args.time === "number" && Number.isFinite(args.time) && args.time >= 0) {
      inspectTimes = [Math.max(0, Math.min(meta.duration, args.time))];
    } else {
      inspectTimes =
        meta.duration > 1
          ? [0.2, Math.round(meta.duration * 0.5 * 100) / 100, Math.max(0.2, Math.round((meta.duration - 0.2) * 100) / 100)]
          : [0];
    }

    const checkDeterminism = args.checkDeterminism === true;

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_diagnose",
      kind: "scan",
      label: `Diagnosing (${inspectTimes.length} checkpoint${inspectTimes.length > 1 ? "s" : ""})`,
      time: inspectTimes[0],
    });

    // 1. Static @cut/lint contract check
    const staticLint = await lintProject(project.dir, undefined, { host: "studio" }).catch(
      (err) => ({
        ok: false,
        errors: [{ code: "LINT_FAILED", message: err instanceof Error ? err.message : String(err) }],
        warnings: [],
      }),
    );

    // 2. Runtime diagnostics + Canvas \u0378 tofu scan + empty GSAP targets
    const runtimeResult = await this.pagePool.withWarmPage(
      {
        projectId,
        projectDir: project.dir,
        compPath: meta.compPath,
        width: meta.width,
        height: meta.height,
        freshReload: true,
        signal,
      },
      async (lease) => {
        const mergedDiag: PageDiagnosticsBucket = {
          consoleErrors: [...lease.bootDiagnostics.consoleErrors],
          consoleWarnings: [...lease.bootDiagnostics.consoleWarnings],
          pageErrors: [...lease.bootDiagnostics.pageErrors],
          unhandledRejections: [...lease.bootDiagnostics.unhandledRejections],
          failedRequests: [...lease.bootDiagnostics.failedRequests],
        };

        const tofuHits: Array<{
          time: number;
          handle: string | null;
          label: string;
          fontFamily: string;
          missingChars: string[];
          sampleText: string;
        }> = [];
        const seenTofuKeys = new Set<string>();

        let emptyGsapTargets: Array<{ timeline: string; vars: string[] }> = [];
        let loadedFonts: Array<{ family: string; weight: string; status: string }> = [];

        for (const t of inspectTimes) {
          const seekDiag = await lease.seek(t);
          mergedDiag.consoleErrors.push(...seekDiag.consoleErrors);
          mergedDiag.consoleWarnings.push(...seekDiag.consoleWarnings);
          mergedDiag.pageErrors.push(...seekDiag.pageErrors);
          mergedDiag.unhandledRejections.push(...seekDiag.unhandledRejections);
          mergedDiag.failedRequests.push(...seekDiag.failedRequests);

          // <2ms Canvas \u0378 missing-glyph (.notdef) fingerprint scan
          const scan = await lease.page.evaluate(
            (projId: string, cPath: string) => {
              const canvas = document.createElement("canvas");
              canvas.width = 28;
              canvas.height = 28;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });

              const notdefCache = new Map<
                string,
                { width: number; pixels: Uint8ClampedArray; inked: number; valid: boolean }
              >();

              const rasterize = (fontStr: string, ch: string) => {
                if (!ctx) return null;
                ctx.clearRect(0, 0, 28, 28);
                ctx.font = fontStr;
                ctx.fillStyle = "#ffffff";
                ctx.textBaseline = "top";
                ctx.fillText(ch, 2, 2);
                const img = ctx.getImageData(0, 0, 28, 28).data;
                let inked = 0;
                for (let i = 3; i < img.length; i += 4) {
                  if (img[i]! > 16) inked++;
                }
                const width = ctx.measureText(ch).width;
                return { width, pixels: img, inked };
              };

              const samePixels = (a: Uint8ClampedArray, b: Uint8ClampedArray): boolean => {
                for (let i = 3; i < a.length; i += 4) {
                  if (Math.abs(a[i]! - b[i]!) > 12) return false;
                }
                return true;
              };

              const getNotdef = (fontStr: string) => {
                let cached = notdefCache.get(fontStr);
                if (cached) return cached;
                const a = rasterize(fontStr, "\u0378");
                const b = rasterize(fontStr, "\u0379");
                const valid = Boolean(
                  a &&
                    b &&
                    a.inked > 4 &&
                    Math.abs(a.width - b.width) < 0.5 &&
                    samePixels(a.pixels, b.pixels),
                );
                cached = {
                  width: a?.width ?? 0,
                  pixels: a?.pixels ?? new Uint8ClampedArray(0),
                  inked: a?.inked ?? 0,
                  valid,
                };
                notdefCache.set(fontStr, cached);
                return cached;
              };

              const hits: Array<{
                handle: string | null;
                label: string;
                fontFamily: string;
                missingChars: string[];
                sampleText: string;
              }> = [];

              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              const byElement = new Map<Element, string>();
              let node: Node | null;
              while ((node = walker.nextNode())) {
                const txt = node.nodeValue ?? "";
                if (!txt.trim()) continue;
                const el = node.parentElement;
                if (!el) continue;
                const tag = el.tagName.toLowerCase();
                if (tag === "script" || tag === "style" || tag === "noscript") continue;
                byElement.set(el, (byElement.get(el) ?? "") + txt);
              }

              for (const [el, rawText] of byElement.entries()) {
                const style = getComputedStyle(el);
                if (
                  style.display === "none" ||
                  style.visibility === "hidden" ||
                  Number.parseFloat(style.opacity || "1") <= 0.01
                ) {
                  continue;
                }
                const rect = el.getBoundingClientRect();
                if (rect.width < 1 || rect.height < 1) continue;

                const fontStr = `${style.fontStyle || "normal"} ${style.fontWeight || "400"} 20px ${style.fontFamily || "sans-serif"}`;
                const notdef = getNotdef(fontStr);
                if (!notdef.valid) continue;

                const seenChars = new Set<string>();
                const missing: string[] = [];
                for (const ch of rawText) {
                  const cp = ch.codePointAt(0);
                  if (cp === undefined || cp <= 0x20 || cp === 0x00a0 || cp === 0x200b || cp === 0xfeff) {
                    continue;
                  }
                  // Never false-positive on genuine geometric box characters (U+25A0..U+25FF)
                  if (cp >= 0x25a0 && cp <= 0x25ff) continue;
                  if (seenChars.has(ch)) continue;
                  seenChars.add(ch);

                  if (!ctx) continue;
                  ctx.font = fontStr;
                  const w = ctx.measureText(ch).width;
                  if (Math.abs(w - notdef.width) > 0.8) continue;
                  const rendered = rasterize(fontStr, ch);
                  if (rendered && rendered.inked > 4 && samePixels(rendered.pixels, notdef.pixels)) {
                    missing.push(ch);
                  }
                }

                if (missing.length > 0) {
                  const hfId = el.getAttribute("data-hf-id");
                  const domId = el.getAttribute("id");
                  const handle = hfId
                    ? `hf:v2:${encodeURIComponent(projId)}:${encodeURIComponent(cPath)}:${encodeURIComponent(cPath)}:${encodeURIComponent(hfId)}`
                    : domId
                      ? `dom:v2:${encodeURIComponent(projId)}:${encodeURIComponent(cPath)}:${encodeURIComponent(cPath)}:${encodeURIComponent(domId)}`
                      : null;
                  const label = domId ? `#${domId}` : el.tagName.toLowerCase();
                  hits.push({
                    handle,
                    label,
                    fontFamily: style.fontFamily,
                    missingChars: missing.slice(0, 24),
                    sampleText: rawText.trim().slice(0, 60),
                  });
                }
              }

              // Audit GSAP timelines for empty targets
              const emptyTargets: Array<{ timeline: string; vars: string[] }> = [];
              const win = window as unknown as Record<string, unknown>;
              const timelines = win.__timelines;
              if (timelines && typeof timelines === "object") {
                for (const [tlKey, tlVal] of Object.entries(timelines as Record<string, unknown>)) {
                  const tlObj = tlVal as { getChildren?: (a?: boolean, b?: boolean, c?: boolean) => unknown[] } | null;
                  const children = tlObj?.getChildren?.(true, true, false) ?? [];
                  for (const child of children) {
                    const tween = child as { targets?: () => unknown[]; vars?: Record<string, unknown> };
                    const targets = typeof tween.targets === "function" ? tween.targets() : null;
                    if (Array.isArray(targets) && targets.length === 0) {
                      const varsKeys = tween.vars
                        ? Object.keys(tween.vars).filter((k) => !["duration", "ease", "delay"].includes(k))
                        : [];
                      emptyTargets.push({ timeline: tlKey, vars: varsKeys.slice(0, 8) });
                    }
                  }
                }
              }

              // Collect loaded font statuses (deduped by family+weight)
              const fontMap = new Map<string, { family: string; weight: string; status: string }>();
              if (document.fonts) {
                for (const f of document.fonts) {
                  const key = `${f.family}|${f.weight}`;
                  const prev = fontMap.get(key);
                  if (!prev || f.status === "loaded") {
                    fontMap.set(key, {
                      family: f.family.replace(/^['"]|['"]$/g, ""),
                      weight: String(f.weight),
                      status: f.status,
                    });
                  }
                }
              }

              return {
                hits,
                emptyTargets,
                fonts: Array.from(fontMap.values()).slice(0, 32),
              };
            },
            projectId,
            meta.compPath,
          );

          for (const h of scan.hits) {
            const key = `${h.label}|${h.missingChars.join("")}`;
            if (!seenTofuKeys.has(key)) {
              seenTofuKeys.add(key);
              tofuHits.push({ time: t, ...h });
            }
          }
          if (scan.emptyTargets.length > 0 && emptyGsapTargets.length === 0) {
            emptyGsapTargets = scan.emptyTargets;
          }
          if (scan.fonts.length > 0) {
            loadedFonts = scan.fonts;
          }
        }

        const dedupe = (arr: string[]) => Array.from(new Set(arr));
        return {
          consoleErrors: dedupe(mergedDiag.consoleErrors),
          consoleWarnings: dedupe(mergedDiag.consoleWarnings),
          pageErrors: dedupe(mergedDiag.pageErrors),
          unhandledRejections: dedupe(mergedDiag.unhandledRejections),
          failedRequests: mergedDiag.failedRequests,
          emptyGsapTargets,
          tofuIssues: tofuHits,
          loadedFonts,
        };
      },
    );

    // 3. Optional determinism check (stepped 0->t vs cold jump vs reverse jump duration->t)
    let determinism:
      | {
          checkedAt: number;
          deterministic: boolean;
          issues: Array<{
            kind: "cold_jump_mismatch" | "reverse_seek_mismatch";
            element: string;
            property: string;
            stepped: unknown;
            observed: unknown;
          }>;
        }
      | undefined;

    if (checkDeterminism) {
      const targetT = inspectTimes[0] ?? Math.min(meta.duration * 0.5, 2);
      const snapshotElements = async (page: import("puppeteer-core").Page) => {
        return page.evaluate(() => {
          const out: Record<
            string,
            { x: number; y: number; w: number; h: number; opacity: number; transform: string; text: string }
          > = {};
          const els = Array.from(document.querySelectorAll("[id], [data-hf-id], .clip")).slice(0, 60);
          for (let i = 0; i < els.length; i++) {
            const el = els[i]!;
            const key =
              el.getAttribute("id") ||
              el.getAttribute("data-hf-id") ||
              `${el.tagName.toLowerCase()}[${i}]`;
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            out[key] = {
              x: Math.round(r.left * 10) / 10,
              y: Math.round(r.top * 10) / 10,
              w: Math.round(r.width * 10) / 10,
              h: Math.round(r.height * 10) / 10,
              opacity: Math.round(Number.parseFloat(cs.opacity || "1") * 100) / 100,
              transform: cs.transform || "none",
              text: (el.textContent ?? "").trim().slice(0, 80),
            };
          }
          return out;
        });
      };

      const steppedAndReverse = await this.pagePool.withWarmPage(
        {
          projectId,
          projectDir: project.dir,
          compPath: meta.compPath,
          width: meta.width,
          height: meta.height,
          freshReload: true,
          signal,
        },
        async (lease) => {
          await lease.seek(0);
          if (targetT > 0.1) await lease.seek(targetT * 0.5);
          await lease.seek(targetT);
          const stepped = await snapshotElements(lease.page);

          await lease.seek(Math.max(0, meta.duration - 0.05));
          await lease.seek(targetT);
          const reversed = await snapshotElements(lease.page);
          return { stepped, reversed };
        },
      );

      const cold = await this.pagePool.withWarmPage(
        {
          projectId,
          projectDir: project.dir,
          compPath: meta.compPath,
          width: meta.width,
          height: meta.height,
          freshReload: true,
          signal,
        },
        async (lease) => {
          await lease.seek(targetT);
          return snapshotElements(lease.page);
        },
      );

      const detIssues: NonNullable<typeof determinism>["issues"] = [];
      const diffMaps = (
        kind: "cold_jump_mismatch" | "reverse_seek_mismatch",
        other: typeof cold,
      ) => {
        for (const [key, base] of Object.entries(steppedAndReverse.stepped)) {
          const cmp = other[key];
          if (!cmp) continue;
          if (Math.abs(base.x - cmp.x) > 1.5 || Math.abs(base.y - cmp.y) > 1.5) {
            detIssues.push({
              kind,
              element: key,
              property: "position",
              stepped: { x: base.x, y: base.y },
              observed: { x: cmp.x, y: cmp.y },
            });
          } else if (Math.abs(base.w - cmp.w) > 1.5 || Math.abs(base.h - cmp.h) > 1.5) {
            detIssues.push({
              kind,
              element: key,
              property: "size",
              stepped: { w: base.w, h: base.h },
              observed: { w: cmp.w, h: cmp.h },
            });
          } else if (Math.abs(base.opacity - cmp.opacity) > 0.03) {
            detIssues.push({
              kind,
              element: key,
              property: "opacity",
              stepped: base.opacity,
              observed: cmp.opacity,
            });
          } else if (base.text !== cmp.text) {
            detIssues.push({
              kind,
              element: key,
              property: "text",
              stepped: base.text,
              observed: cmp.text,
            });
          }
        }
      };
      diffMaps("cold_jump_mismatch", cold);
      diffMaps("reverse_seek_mismatch", steppedAndReverse.reversed);

      determinism = {
        checkedAt: targetT,
        deterministic: detIssues.length === 0,
        issues: detIssues.slice(0, 32),
      };
    }

    const lintObj = staticLint as {
      results?: Array<{
        file: string;
        result?: {
          findings?: Array<{
            severity?: string;
            rule?: string;
            code?: string;
            message?: string;
            line?: number;
            column?: number;
            hint?: string;
          }>;
        };
      }>;
      errors?: unknown[];
      warnings?: unknown[];
      issues?: Array<{ severity?: string }>;
    };

    let lintErrors: unknown[] = [];
    let lintWarnings: unknown[] = [];

    if (Array.isArray(lintObj.results)) {
      for (const entry of lintObj.results) {
        const findings = entry.result?.findings ?? [];
        for (const f of findings) {
          const item = { file: entry.file, ...f };
          if (f.severity === "error") lintErrors.push(item);
          else if (f.severity === "warning") lintWarnings.push(item);
        }
      }
    } else {
      lintErrors = Array.isArray(lintObj.errors)
        ? lintObj.errors
        : Array.isArray(lintObj.issues)
          ? lintObj.issues.filter((i) => i.severity === "error")
          : [];
      lintWarnings = Array.isArray(lintObj.warnings)
        ? lintObj.warnings
        : Array.isArray(lintObj.issues)
          ? lintObj.issues.filter((i) => i.severity === "warning")
          : [];
    }

    const healthy =
      lintErrors.length === 0 &&
      runtimeResult.consoleErrors.length === 0 &&
      runtimeResult.pageErrors.length === 0 &&
      runtimeResult.unhandledRejections.length === 0 &&
      runtimeResult.failedRequests.length === 0 &&
      runtimeResult.emptyGsapTargets.length === 0 &&
      runtimeResult.tofuIssues.length === 0 &&
      (!determinism || determinism.deterministic);

    return {
      ok: true,
      healthy,
      compositionPath: meta.compPath,
      checkedTimes: inspectTimes,
      lint: {
        errorCount: lintErrors.length,
        warningCount: lintWarnings.length,
        errors: lintErrors.slice(0, 30),
        warnings: lintWarnings.slice(0, 30),
      },
      runtime: {
        consoleErrors: runtimeResult.consoleErrors,
        consoleWarnings: runtimeResult.consoleWarnings,
        pageErrors: runtimeResult.pageErrors,
        unhandledRejections: runtimeResult.unhandledRejections,
        failedRequests: runtimeResult.failedRequests,
        emptyGsapTargets: runtimeResult.emptyGsapTargets,
      },
      fonts: {
        hasTofu: runtimeResult.tofuIssues.length > 0,
        tofuIssues: runtimeResult.tofuIssues,
        loadedFonts: runtimeResult.loadedFonts,
      },
      ...(determinism ? { determinism } : {}),
    };
  }

  async studioLayoutSnapshot(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : "index.html";
    const meta = readCompositionMeta(project.dir, compPath, project.duration ?? 10);
    if (!meta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    const rawTime =
      typeof args.time === "number" && Number.isFinite(args.time) && args.time >= 0
        ? args.time
        : 0;
    const time = Math.max(0, Math.min(meta.duration, rawTime));
    const detail = args.detail === "all" ? "all" : "semantic";

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_layout_snapshot",
      kind: "inspect",
      label: `Layout snapshot @ ${time.toFixed(2)}s`,
      time,
    });

    return this.pagePool.withWarmPage(
      {
        projectId,
        projectDir: project.dir,
        compPath: meta.compPath,
        width: meta.width,
        height: meta.height,
        signal,
      },
      async (lease) => {
        await lease.seek(time);

        const snapshot = await lease.page.evaluate(
          (projId: string, cPath: string, canvasW: number, canvasH: number, mode: string) => {
            interface Box {
              x: number;
              y: number;
              width: number;
              height: number;
            }
            const round1 = (n: number) => Math.round(n * 10) / 10;

            const parseRgba = (str: string): [number, number, number, number] | null => {
              const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/i.exec(str);
              if (!m) return null;
              return [
                Number.parseFloat(m[1]!),
                Number.parseFloat(m[2]!),
                Number.parseFloat(m[3]!),
                m[4] !== undefined ? Number.parseFloat(m[4]) : 1,
              ];
            };

            const relLuminance = ([r, g, b]: [number, number, number]): number => {
              const lin = (c: number) => {
                const s = c / 255;
                return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
              };
              return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
            };

            const contrastRatio = (
              fg: [number, number, number],
              bg: [number, number, number],
            ): number => {
              const l1 = relLuminance(fg);
              const l2 = relLuminance(bg);
              return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            };

            const resolveSolidBg = (el: Element): [number, number, number] | null => {
              let curr: Element | null = el;
              while (curr) {
                const bgStr = getComputedStyle(curr).backgroundColor;
                const parsed = parseRgba(bgStr);
                if (parsed && parsed[3] >= 0.85) {
                  return [parsed[0], parsed[1], parsed[2]];
                }
                curr = curr.parentElement;
              }
              return null;
            };

            const effectiveOpacityOf = (el: Element): number => {
              let op = 1;
              let curr: Element | null = el;
              while (curr && curr !== document.documentElement) {
                const cs = getComputedStyle(curr);
                if (cs.display === "none" || cs.visibility === "hidden") return 0;
                op *= Number.parseFloat(cs.opacity || "1") || 0;
                if (op <= 0.01) return 0;
                curr = curr.parentElement;
              }
              return Math.round(op * 1000) / 1000;
            };

            const intersectBox = (a: Box, b: Box): Box | null => {
              const x1 = Math.max(a.x, b.x);
              const y1 = Math.max(a.y, b.y);
              const x2 = Math.min(a.x + a.width, b.x + b.width);
              const y2 = Math.min(a.y + a.height, b.y + b.height);
              if (x2 <= x1 || y2 <= y1) return null;
              return { x: round1(x1), y: round1(y1), width: round1(x2 - x1), height: round1(y2 - y1) };
            };

            const computeEffectiveVisibleBox = (el: Element, rawBox: Box): Box => {
              let vis: Box = { ...rawBox };
              const canvasBox: Box = { x: 0, y: 0, width: canvasW, height: canvasH };
              const clippedCanvas = intersectBox(vis, canvasBox);
              vis = clippedCanvas ?? { x: rawBox.x, y: rawBox.y, width: 0, height: 0 };

              let curr = el.parentElement;
              while (curr && curr !== document.documentElement) {
                const cs = getComputedStyle(curr);
                const ov = `${cs.overflow} ${cs.overflowX} ${cs.overflowY}`;
                if (/hidden|clip|scroll|auto/.test(ov)) {
                  const pr = curr.getBoundingClientRect();
                  const next = intersectBox(vis, {
                    x: pr.left,
                    y: pr.top,
                    width: pr.width,
                    height: pr.height,
                  });
                  vis = next ?? { x: vis.x, y: vis.y, width: 0, height: 0 };
                }
                curr = curr.parentElement;
              }
              return vis;
            };

            const countTextLines = (el: Element): number => {
              const range = document.createRange();
              const tops: number[] = [];
              const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              let n: Node | null;
              while ((n = walker.nextNode())) {
                if (!(n.nodeValue ?? "").trim()) continue;
                range.selectNodeContents(n);
                for (const r of Array.from(range.getClientRects())) {
                  if (r.width < 1 || r.height < 1) continue;
                  if (!tops.some((t) => Math.abs(t - r.top) <= 3)) {
                    tops.push(r.top);
                  }
                }
              }
              return tops.length;
            };

            const directTextOf = (el: Element): string => {
              let out = "";
              for (const child of Array.from(el.childNodes)) {
                if (child.nodeType === Node.TEXT_NODE) out += child.nodeValue ?? "";
              }
              return out.trim();
            };

            const SEMANTIC_TAGS = new Set([
              "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "label",
              "img", "video", "svg", "canvas", "button", "blockquote", "li",
            ]);

            const elements: Array<{
              index: number;
              handle: string | null;
              tag: string;
              id: string | null;
              label: string;
              text: string | null;
              hasDirectText: boolean;
              isBackdrop: boolean;
              allowOverflow: boolean;
              allowOverlap: boolean;
              box: Box;
              effectiveVisibleBox: Box;
              opacity: number;
              zIndex: number | null;
              lineCount: number;
              scrollWidth: number;
              clientWidth: number;
              scrollHeight: number;
              clientHeight: number;
              overflowClips: boolean;
              fontSizePx: number;
              fontWeightNum: number;
              color: string;
              backgroundColor: string;
            }> = [];

            const domNodes: Element[] = [];
            const allNodes = Array.from(document.body.querySelectorAll("*"));
            for (const el of allNodes) {
              const tag = el.tagName.toLowerCase();
              if (tag === "script" || tag === "style" || tag === "noscript" || tag === "template") {
                continue;
              }
              const effOp = effectiveOpacityOf(el);
              if (effOp <= 0.01) continue;

              const rect = el.getBoundingClientRect();
              if (rect.width < 2 || rect.height < 2) continue;

              const directText = directTextOf(el);
              const fullText = (el.textContent ?? "").trim().replace(/\s+/g, " ");
              const hasId = Boolean(el.getAttribute("id") || el.getAttribute("data-hf-id"));
              const isRootLike =
                el.hasAttribute("data-hf-root") ||
                el.hasAttribute("data-composition-id") ||
                el.id === "root" ||
                el.id === "stage";
              const isSemantic =
                !isRootLike &&
                (directText.length > 0 ||
                  SEMANTIC_TAGS.has(tag) ||
                  hasId ||
                  el.classList.contains("clip"));

              if (mode === "semantic" && !isSemantic) continue;
              if (elements.length >= 200) break;

              const cs = getComputedStyle(el);
              const box: Box = {
                x: round1(rect.left),
                y: round1(rect.top),
                width: round1(rect.width),
                height: round1(rect.height),
              };
              const effectiveVisibleBox = computeEffectiveVisibleBox(el, box);
              const areaRatio = (box.width * box.height) / Math.max(1, canvasW * canvasH);
              const isBackdrop =
                areaRatio >= 0.72 ||
                isRootLike ||
                /bg|backdrop|background|gradient|grid|overlay/i.test(
                  `${el.id} ${typeof el.className === "string" ? el.className : ""}`,
                );

              const hfId = el.getAttribute("data-hf-id");
              const domId = el.getAttribute("id");
              const handle = hfId
                ? `hf:v2:${encodeURIComponent(projId)}:${encodeURIComponent(cPath)}:${encodeURIComponent(cPath)}:${encodeURIComponent(hfId)}`
                : domId
                  ? `dom:v2:${encodeURIComponent(projId)}:${encodeURIComponent(cPath)}:${encodeURIComponent(cPath)}:${encodeURIComponent(domId)}`
                  : null;
              const label = domId
                ? `#${domId}`
                : directText
                  ? directText.slice(0, 28)
                  : `${tag}${typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : ""}`;

              const zParsed = Number.parseInt(cs.zIndex, 10);
              const lineCount = directText.length > 0 ? countTextLines(el) : 0;
              const htmlEl = el as HTMLElement;

              domNodes.push(el);
              elements.push({
                index: elements.length,
                handle,
                tag,
                id: domId,
                label,
                text: directText ? fullText.slice(0, 120) : null,
                hasDirectText: directText.length > 0,
                isBackdrop,
                allowOverflow: el.hasAttribute("data-layout-allow-overflow"),
                allowOverlap: el.hasAttribute("data-layout-allow-overlap"),
                box,
                effectiveVisibleBox,
                opacity: effOp,
                zIndex: Number.isFinite(zParsed) ? zParsed : null,
                lineCount,
                scrollWidth: htmlEl.scrollWidth ?? Math.round(rect.width),
                clientWidth: htmlEl.clientWidth ?? Math.round(rect.width),
                scrollHeight: htmlEl.scrollHeight ?? Math.round(rect.height),
                clientHeight: htmlEl.clientHeight ?? Math.round(rect.height),
                overflowClips: /hidden|clip/.test(`${cs.overflow} ${cs.overflowX} ${cs.overflowY}`),
                fontSizePx: Number.parseFloat(cs.fontSize || "16") || 16,
                fontWeightNum: Number.parseInt(cs.fontWeight || "400", 10) || 400,
                color: cs.color,
                backgroundColor: cs.backgroundColor,
              });
            }

            // Pre-compute layout issues
            const issues: Array<Record<string, unknown>> = [];
            const actionSafe = {
              x: canvasW * 0.05,
              y: canvasH * 0.05,
              right: canvasW * 0.95,
              bottom: canvasH * 0.95,
            };
            const titleSafe = {
              x: canvasW * 0.1,
              y: canvasH * 0.1,
              right: canvasW * 0.9,
              bottom: canvasH * 0.9,
            };

            for (let i = 0; i < elements.length; i++) {
              const item = elements[i]!;
              const el = domNodes[i]!;

              if (!item.isBackdrop && !item.allowOverflow) {
                const overLeft = round1(Math.max(0, -item.box.x));
                const overTop = round1(Math.max(0, -item.box.y));
                const overRight = round1(Math.max(0, item.box.x + item.box.width - canvasW));
                const overBottom = round1(Math.max(0, item.box.y + item.box.height - canvasH));
                if (overLeft > 2 || overTop > 2 || overRight > 2 || overBottom > 2) {
                  issues.push({
                    kind: "out_of_canvas",
                    severity: "error",
                    handle: item.handle,
                    label: item.label,
                    box: item.box,
                    overflow: { left: overLeft, top: overTop, right: overRight, bottom: overBottom },
                  });
                } else if (item.hasDirectText) {
                  // Check 90% action-safe & 80% title-safe for visible text
                  const breachAction =
                    item.box.x < actionSafe.x - 1 ||
                    item.box.y < actionSafe.y - 1 ||
                    item.box.x + item.box.width > actionSafe.right + 1 ||
                    item.box.y + item.box.height > actionSafe.bottom + 1;
                  const breachTitle =
                    item.box.x < titleSafe.x - 1 ||
                    item.box.y < titleSafe.y - 1 ||
                    item.box.x + item.box.width > titleSafe.right + 1 ||
                    item.box.y + item.box.height > titleSafe.bottom + 1;
                  if (breachAction || breachTitle) {
                    issues.push({
                      kind: "safe_area_breach",
                      severity: breachAction ? "warning" : "info",
                      zone: breachAction ? "action_safe_90" : "title_safe_80",
                      handle: item.handle,
                      label: item.label,
                      box: item.box,
                    });
                  }
                }
              }

              // Text clipping
              if (
                item.hasDirectText &&
                item.overflowClips &&
                (item.scrollWidth > item.clientWidth + 2 || item.scrollHeight > item.clientHeight + 2)
              ) {
                issues.push({
                  kind: "text_clipped",
                  severity: "error",
                  handle: item.handle,
                  label: item.label,
                  scrollWidth: item.scrollWidth,
                  clientWidth: item.clientWidth,
                  scrollHeight: item.scrollHeight,
                  clientHeight: item.clientHeight,
                });
              }

              // Unexpected multi-line wrap on short headings/labels
              if (
                item.hasDirectText &&
                item.lineCount > 1 &&
                (["h1", "h2", "h3", "button", "label"].includes(item.tag) ||
                  (item.text !== null && item.text.length <= 24))
              ) {
                issues.push({
                  kind: "unexpected_multiline_wrap",
                  severity: "warning",
                  handle: item.handle,
                  label: item.label,
                  lineCount: item.lineCount,
                  text: item.text,
                  box: item.box,
                });
              }

              // WCAG 2.1 contrast check for text on solid background
              if (item.hasDirectText && item.opacity >= 0.5) {
                const fg = parseRgba(item.color);
                const bg = resolveSolidBg(el);
                if (fg && bg && fg[3] >= 0.7) {
                  const ratio = Math.round(contrastRatio([fg[0], fg[1], fg[2]], bg) * 100) / 100;
                  const isLarge =
                    item.fontSizePx >= 24 || (item.fontSizePx >= 18.67 && item.fontWeightNum >= 700);
                  const threshold = isLarge ? 3.0 : 4.5;
                  if (ratio < threshold) {
                    issues.push({
                      kind: "low_contrast",
                      severity: "warning",
                      handle: item.handle,
                      label: item.label,
                      contrastRatio: ratio,
                      threshold,
                      color: item.color,
                    });
                  }
                }
              }
            }

            // Pairwise visual overlap check between foreground text/card elements
            const foregroundIndices = elements
              .map((item, idx) => ({ item, idx }))
              .filter(
                ({ item }) =>
                  !item.isBackdrop &&
                  !item.allowOverlap &&
                  item.opacity >= 0.25 &&
                  item.effectiveVisibleBox.width > 4 &&
                  item.effectiveVisibleBox.height > 4 &&
                  (item.hasDirectText || ["img", "video", "svg", "button"].includes(item.tag)),
              );

            for (let a = 0; a < foregroundIndices.length; a++) {
              const entryA = foregroundIndices[a]!;
              const nodeA = domNodes[entryA.idx]!;
              for (let b = a + 1; b < foregroundIndices.length; b++) {
                const entryB = foregroundIndices[b]!;
                const nodeB = domNodes[entryB.idx]!;
                // Skip ancestor/descendant relationships
                if (nodeA.contains(nodeB) || nodeB.contains(nodeA)) continue;
                const inter = intersectBox(entryA.item.effectiveVisibleBox, entryB.item.effectiveVisibleBox);
                if (!inter || inter.width < 4 || inter.height < 4) continue;

                const minArea = Math.min(
                  entryA.item.effectiveVisibleBox.width * entryA.item.effectiveVisibleBox.height,
                  entryB.item.effectiveVisibleBox.width * entryB.item.effectiveVisibleBox.height,
                );
                const overlapRatio = Math.round(((inter.width * inter.height) / Math.max(1, minArea)) * 100) / 100;
                if (overlapRatio < 0.08) continue;

                const dy =
                  entryB.item.box.y >= entryA.item.box.y
                    ? Math.ceil(entryA.item.box.y + entryA.item.box.height - entryB.item.box.y + 12)
                    : -Math.ceil(entryB.item.box.y + entryB.item.box.height - entryA.item.box.y + 12);
                const dx =
                  entryB.item.box.x >= entryA.item.box.x
                    ? Math.ceil(entryA.item.box.x + entryA.item.box.width - entryB.item.box.x + 12)
                    : -Math.ceil(entryB.item.box.x + entryB.item.box.width - entryA.item.box.x + 12);

                issues.push({
                  kind: "visual_overlap",
                  severity: "error",
                  elements: [
                    { handle: entryA.item.handle, label: entryA.item.label },
                    { handle: entryB.item.handle, label: entryB.item.label },
                  ],
                  intersectionBox: inter,
                  overlapRatio,
                  suggestedOffsetForSecond: Math.abs(dy) <= Math.abs(dx) ? { dx: 0, dy } : { dx, dy: 0 },
                });
                if (issues.length >= 48) break;
              }
              if (issues.length >= 48) break;
            }

            return {
              elements: elements.map((e) => ({
                handle: e.handle,
                tag: e.tag,
                id: e.id,
                label: e.label,
                text: e.text,
                box: e.box,
                effectiveVisibleBox: e.effectiveVisibleBox,
                opacity: e.opacity,
                zIndex: e.zIndex,
                lineCount: e.lineCount,
                fontSize: `${e.fontSizePx}px`,
              })),
              issues,
            };
          },
          projectId,
          meta.compPath,
          meta.width,
          meta.height,
          detail,
        );

        // Emit a cursor pulse highlighting the first layout issue box (or overlap intersection) if one exists
        const firstBoxIssue = snapshot.issues.find(
          (i) =>
            (i.box && typeof i.box === "object") ||
            (i.intersectionBox && typeof i.intersectionBox === "object"),
        ) as
          | {
              box?: { x: number; y: number; width: number; height: number };
              intersectionBox?: { x: number; y: number; width: number; height: number };
              kind?: string;
            }
          | undefined;
        const pulseBox = firstBoxIssue?.box ?? firstBoxIssue?.intersectionBox;
        if (pulseBox) {
          this.mcpRouter?.broadcastTelemetryPulse(projectId, {
            toolName: "studio_layout_snapshot",
            kind: "inspect",
            label: `Layout issue: ${firstBoxIssue?.kind ?? "check"}`,
            box: pulseBox,
            time,
          });
        }

        return {
          ok: true,
          time,
          compositionPath: meta.compPath,
          canvas: { width: meta.width, height: meta.height },
          safeAreas: {
            actionSafe90: {
              x: Math.round(meta.width * 0.05),
              y: Math.round(meta.height * 0.05),
              width: Math.round(meta.width * 0.9),
              height: Math.round(meta.height * 0.9),
            },
            titleSafe80: {
              x: Math.round(meta.width * 0.1),
              y: Math.round(meta.height * 0.1),
              width: Math.round(meta.width * 0.8),
              height: Math.round(meta.height * 0.8),
            },
          },
          elementCount: snapshot.elements.length,
          issueCount: snapshot.issues.length,
          issues: snapshot.issues,
          elements: snapshot.elements,
        };
      },
    );
  }
}
