import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  checkOutputResolutionCompatibility,
  type CanvasResolution,
} from "@cut/core";
import { analyzeMusicFromSignal, type MusicBeatAnalysis } from "@cut/core/beats";
import {
  createStudioManualEditsRenderBodyScript,
  probeMediaMetadata,
  STUDIO_MANUAL_EDITS_PATH,
} from "@cut/studio-server";
import type { LibraryRepo } from "../db/libraryRepo.js";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import {
  buildMediaStreamUrl,
  getProjectTranscript,
  getReferenceRecordById,
  listProjectMediaAssets,
  listProjectReferencesReadOnly,
  resolveContainedProjectFile,
  toLibraryAssetMetadata,
} from "../media/index.js";
import { ensureLocalFontConfigFile } from "../projects/localFonts.js";
import { resolveChromiumExecutablePath } from "../projects/studioAdapter.js";
import type { ArtifactCacheManager } from "./artifactCache.js";
import type { McpRouter } from "./mcpRouter.js";
import { readCompositionMeta } from "./perceptionTools.js";

const MAX_PREVIEW_RANGE_SECONDS = 15;
const BEAT_ANALYSIS_SAMPLE_RATE = 22_050;

function resolveFfmpegBin(): string {
  return Bun.which("ffmpeg") ?? "ffmpeg";
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatAspectRatio(width?: number, height?: number): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const g = gcd(width, height);
  return `${Math.round(width / g)}:${Math.round(height / g)}`;
}

/**
 * Picks a @cut/producer CanvasResolution preset ONLY when compatible with the
 * composition's aspect ratio (preventing `aspect-mismatch` errors on 4:5, 3:4, 21:9, etc.).
 */
/** Each listed file is probed, so a full scan stops here and says so. */
const MAX_LISTED_ASSETS = 64;

export function selectAspectSafePreviewResolution(
  requested: "480p" | "720p" | "source",
  compositionWidth: number,
  compositionHeight: number,
): CanvasResolution | undefined {
  if (requested === "source") return undefined;
  const candidates: CanvasResolution[] =
    requested === "480p"
      ? ["landscape-480p", "portrait-480p", "square-480p"]
      : ["landscape-720p", "portrait-720p", "square-720p"];

  for (const preset of candidates) {
    const compat = checkOutputResolutionCompatibility({
      compositionWidth,
      compositionHeight,
      outputResolution: preset,
      alphaRequested: false,
      hdrRequested: false,
    });
    if (compat.ok) return preset;
  }
  return undefined;
}

async function runFfmpegCapture(
  args: string[],
  opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<{ exitCode: number; stdout: Buffer; stderr: string }> {
  const proc = Bun.spawn([resolveFfmpegBin(), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  const onAbort = () => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  };
  if (opts?.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }
  if (opts?.timeoutMs) {
    timer = setTimeout(onAbort, opts.timeoutMs);
  }

  try {
    const [stdoutBuf, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).arrayBuffer().then((b) => Buffer.from(b)),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout: stdoutBuf, stderr: stderrText };
  } finally {
    if (timer) clearTimeout(timer);
    opts?.signal?.removeEventListener("abort", onAbort);
  }
}

export interface LoudnessReading {
  integratedLufs: number | null;
  truePeakDbfs: number | null;
}

export function parseEbur128Summary(stderr: string): LoudnessReading {
  const integratedMatch = /Integrated loudness:\s*[\r\n]+\s*I:\s*(-?[\d.]+)\s*LUFS/i.exec(stderr);
  const peakMatch = /True peak:\s*[\r\n]+\s*Peak:\s*(-?[\d.]+)\s*dBFS/i.exec(stderr);
  const integrated = integratedMatch?.[1] ? Number.parseFloat(integratedMatch[1]) : NaN;
  const truePeak = peakMatch?.[1] ? Number.parseFloat(peakMatch[1]) : NaN;
  return {
    integratedLufs: Number.isFinite(integrated) ? Math.round(integrated * 10) / 10 : null,
    truePeakDbfs: Number.isFinite(truePeak) ? Math.round(truePeak * 10) / 10 : null,
  };
}

export function parseBlackDetect(
  stderr: string,
  offsetSec = 0,
): Array<{ start: number; end: number; duration: number }> {
  const out: Array<{ start: number; end: number; duration: number }> = [];
  const re =
    /black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    const s = Number.parseFloat(m[1]!);
    const e = Number.parseFloat(m[2]!);
    const d = Number.parseFloat(m[3]!);
    if (Number.isFinite(s) && Number.isFinite(e) && Number.isFinite(d)) {
      out.push({
        start: Math.round((s + offsetSec) * 100) / 100,
        end: Math.round((e + offsetSec) * 100) / 100,
        duration: Math.round(d * 100) / 100,
      });
    }
  }
  return out;
}

export function parseFreezeDetect(
  stderr: string,
  offsetSec = 0,
): Array<{ start: number; end: number; duration: number }> {
  const out: Array<{ start: number; end: number; duration: number }> = [];
  let pendingStart: number | null = null;
  for (const line of stderr.split(/\r?\n/)) {
    const sm = /freeze_start:\s*([\d.]+)/i.exec(line);
    if (sm?.[1]) {
      pendingStart = Number.parseFloat(sm[1]);
      continue;
    }
    const em = /freeze_end:\s*([\d.]+)/i.exec(line);
    const dm = /freeze_duration:\s*([\d.]+)/i.exec(line);
    if (em?.[1]) {
      const endVal = Number.parseFloat(em[1]);
      const durVal = dm?.[1]
        ? Number.parseFloat(dm[1])
        : pendingStart !== null
          ? Math.max(0, endVal - pendingStart)
          : 0;
      const startVal = pendingStart ?? Math.max(0, endVal - durVal);
      if (Number.isFinite(startVal) && Number.isFinite(endVal)) {
        out.push({
          start: Math.round((startVal + offsetSec) * 100) / 100,
          end: Math.round((endVal + offsetSec) * 100) / 100,
          duration: Math.round(durVal * 100) / 100,
        });
      }
      pendingStart = null;
    }
  }
  return out;
}

export function parseSilenceDetect(
  stderr: string,
): Array<{ start: number; end: number; duration: number }> {
  const out: Array<{ start: number; end: number; duration: number }> = [];
  let pendingStart: number | null = null;
  for (const line of stderr.split(/\r?\n/)) {
    const sm = /silence_start:\s*([\d.]+)/i.exec(line);
    if (sm?.[1]) {
      pendingStart = Number.parseFloat(sm[1]);
      continue;
    }
    const em = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/i.exec(line);
    if (em?.[1] && em[2]) {
      const endVal = Number.parseFloat(em[1]);
      const durVal = Number.parseFloat(em[2]);
      const startVal = pendingStart ?? Math.max(0, endVal - durVal);
      if (Number.isFinite(startVal) && Number.isFinite(endVal)) {
        out.push({
          start: Math.round(startVal * 1000) / 1000,
          end: Math.round(endVal * 1000) / 1000,
          duration: Math.round(durVal * 1000) / 1000,
        });
      }
      pendingStart = null;
    }
  }
  return out;
}

async function measureLoudnessReadOnly(
  filePath: string,
  signal?: AbortSignal,
): Promise<LoudnessReading> {
  const res = await runFfmpegCapture(
    ["-hide_banner", "-i", filePath, "-filter_complex", "ebur128=peak=true", "-f", "null", "-"],
    { signal, timeoutMs: 20_000 },
  );
  return parseEbur128Summary(res.stderr);
}

/**
 * Single-pass FFmpeg decode to mono 22050Hz f32le PCM fed straight into
 * @cut/core/beats `analyzeMusicFromSignal` (100% identical to Studio BeatStrip).
 */
export async function analyzeAudioBeatsViaFfmpeg(
  filePath: string,
  signal?: AbortSignal,
): Promise<MusicBeatAnalysis> {
  const res = await runFfmpegCapture(
    [
      "-v",
      "error",
      "-i",
      filePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(BEAT_ANALYSIS_SAMPLE_RATE),
      "-f",
      "f32le",
      "pipe:1",
    ],
    { signal, timeoutMs: 30_000 },
  );
  if (res.exitCode !== 0 || res.stdout.byteLength < 16) {
    throw new Error(`Failed to decode audio PCM: ${res.stderr.trim() || `exit ${res.exitCode}`}`);
  }
  const alignedByteLen = res.stdout.byteLength - (res.stdout.byteLength % 4);
  const copy = new Uint8Array(alignedByteLen);
  copy.set(res.stdout.subarray(0, alignedByteLen));
  const samples = new Float32Array(copy.buffer);
  return analyzeMusicFromSignal({
    sampleRate: BEAT_ANALYSIS_SAMPLE_RATE,
    channels: [samples],
  });
}

interface MediaTimelineMount {
  sourceFile: string;
  compositionStart: number;
  mediaStart: number;
  duration: number | null;
}

function findMediaMountsInProject(projectDir: string, targetRelPath: string): MediaTimelineMount[] {
  const mounts: MediaTimelineMount[] = [];
  const normTarget = targetRelPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const htmlFiles: string[] = [];

  const idx = join(projectDir, "index.html");
  if (existsSync(idx)) htmlFiles.push(idx);
  const compsDir = join(projectDir, "compositions");
  if (existsSync(compsDir)) {
    try {
      for (const name of readdirSync(compsDir)) {
        if (name.endsWith(".html")) htmlFiles.push(join(compsDir, name));
      }
    } catch {
      // ignore
    }
  }

  const tagRe = /<(audio|video)\b([^>]*)>/gi;
  const attrVal = (attrs: string, name: string): string | null => {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
    const m = re.exec(attrs);
    return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() : null;
  };

  for (const absHtml of htmlFiles) {
    let html = "";
    try {
      html = readFileSync(absHtml, "utf8");
    } catch {
      continue;
    }
    const relHtml = relative(resolve(projectDir), absHtml).split("\\").join("/");
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
      const attrs = m[2] ?? "";
      const src = attrVal(attrs, "src");
      if (!src) continue;
      const cleanSrc = src.split(/[?#]/)[0]?.replace(/^\.\//, "").replace(/^\/+/, "") ?? "";
      const resolvedFromHtml = relative(
        resolve(projectDir),
        resolve(dirname(absHtml), cleanSrc),
      )
        .split("\\")
        .join("/");
      if (cleanSrc !== normTarget && resolvedFromHtml !== normTarget) continue;

      const startRaw = Number.parseFloat(attrVal(attrs, "data-start") ?? "0");
      const mediaStartRaw = Number.parseFloat(
        attrVal(attrs, "data-media-start") ?? attrVal(attrs, "data-trim-start") ?? "0",
      );
      const durRaw = Number.parseFloat(attrVal(attrs, "data-duration") ?? "");
      mounts.push({
        sourceFile: relHtml,
        compositionStart: Number.isFinite(startRaw) ? startRaw : 0,
        mediaStart: Number.isFinite(mediaStartRaw) ? mediaStartRaw : 0,
        duration: Number.isFinite(durRaw) && durRaw > 0 ? durRaw : null,
      });
    }
  }
  return mounts;
}

function scanMissingAssetReferences(projectDir: string): string[] {
  const missing = new Set<string>();
  const htmlFiles: string[] = [];
  const idx = join(projectDir, "index.html");
  if (existsSync(idx)) htmlFiles.push(idx);
  const compsDir = join(projectDir, "compositions");
  if (existsSync(compsDir)) {
    try {
      for (const name of readdirSync(compsDir)) {
        if (name.endsWith(".html")) htmlFiles.push(join(compsDir, name));
      }
    } catch {
      // ignore
    }
  }

  const refRe =
    /\b(?:src|href|poster|data-composition-src)\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)')|url\(\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^"'\s)]+))\s*\)/gi;
  for (const absHtml of htmlFiles) {
    let html = "";
    try {
      html = readFileSync(absHtml, "utf8");
    } catch {
      continue;
    }
    const baseDir = dirname(absHtml);
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(html)) !== null) {
      const raw = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? "").trim();
      if (!raw || /^(?:https?:|data:|blob:|mailto:|#|\/|javascript:)/i.test(raw)) continue;
      if (raw.includes("${") || raw.includes("{{")) continue;
      const clean = raw.split(/[?#]/)[0] ?? "";
      if (!clean) continue;
      const candidateFromRoot = resolve(projectDir, clean);
      const candidateFromFile = resolve(baseDir, clean);
      if (!existsSync(candidateFromRoot) && !existsSync(candidateFromFile)) {
        missing.add(clean);
      }
    }
  }
  return Array.from(missing).sort();
}

function hasCachedProxyReadOnly(projectDir: string, relPath: string): boolean {
  const cacheDir = join(projectDir, ".transcode-cache");
  if (!existsSync(cacheDir)) return false;
  const stem = basename(relPath, extname(relPath));
  try {
    const entries = readdirSync(cacheDir);
    return entries.some((name) => name.includes(stem) && /\.(?:mp4|webm|mov)$/i.test(name));
  } catch {
    return false;
  }
}

export interface MediaAnalysisToolsDeps {
  projectsRepo: ProjectsRepo;
  artifactCache: ArtifactCacheManager;
  libraryRepo: LibraryRepo;
  mcpRouter?: McpRouter;
}

export class MediaAnalysisToolsService {
  private readonly projectsRepo: ProjectsRepo;
  private readonly artifactCache: ArtifactCacheManager;
  private readonly libraryRepo: LibraryRepo;
  private readonly mcpRouter?: McpRouter;

  constructor(deps: MediaAnalysisToolsDeps) {
    this.projectsRepo = deps.projectsRepo;
    this.artifactCache = deps.artifactCache;
    this.libraryRepo = deps.libraryRepo;
    this.mcpRouter = deps.mcpRouter;
  }

  async studioRenderPreview(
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

    const startRaw = typeof args.start === "number" && Number.isFinite(args.start) ? args.start : NaN;
    const endRaw = typeof args.end === "number" && Number.isFinite(args.end) ? args.end : NaN;
    if (!Number.isFinite(startRaw) || !Number.isFinite(endRaw) || startRaw < 0 || endRaw <= startRaw) {
      return {
        ok: false,
        kind: "invalid",
        error: "start and end must be finite numbers with 0 <= start < end",
      };
    }

    const start = Math.max(0, Math.min(meta.duration, startRaw));
    const end = Math.max(start, Math.min(meta.duration, endRaw));
    if (end <= start) {
      return {
        ok: false,
        kind: "invalid",
        error: `Requested range [${startRaw}, ${endRaw}] is outside composition duration (${meta.duration}s)`,
      };
    }
    if (end - start > MAX_PREVIEW_RANGE_SECONDS) {
      return {
        ok: false,
        kind: "invalid",
        error: `Preview range (${(end - start).toFixed(2)}s) exceeds max ${MAX_PREVIEW_RANGE_SECONDS}s. Use smaller ranges for fast previews or studio_export for full renders.`,
      };
    }

    const fps =
      typeof args.fps === "number" && Number.isFinite(args.fps)
        ? Math.max(4, Math.min(30, Math.round(args.fps)))
        : 10;
    const resTier: "480p" | "720p" | "source" =
      args.resolution === "720p" || args.resolution === "source" ? args.resolution : "480p";
    const outputResolution = selectAspectSafePreviewResolution(resTier, meta.width, meta.height);

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_render_preview",
      kind: "capture",
      label: `Rendering preview ${start.toFixed(1)}s–${end.toFixed(1)}s @ ${fps}fps`,
      time: start,
    });

    ensureLocalFontConfigFile();
    const executablePath = resolveChromiumExecutablePath();
    if (executablePath && !process.env.PRODUCER_HEADLESS_SHELL_PATH) {
      process.env.PRODUCER_HEADLESS_SHELL_PATH = executablePath;
    }

    const previewId = randomUUID().slice(0, 8);
    const mp4Alloc = this.artifactCache.allocateArtifactPath(
      projectId,
      project.dir,
      "previews",
      `preview-${previewId}-${start.toFixed(2)}-${end.toFixed(2)}s.mp4`,
    );
    const sheetAlloc = this.artifactCache.allocateArtifactPath(
      projectId,
      project.dir,
      "previews",
      `preview-${previewId}-sheet.jpg`,
    );

    const startedAt = Date.now();
    const { createRenderJob, executeRenderJob } = await import("@cut/producer");
    const manifestPath = join(project.dir, STUDIO_MANUAL_EDITS_PATH);
    const manifestContent = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
    const manualScript = manifestContent
      ? createStudioManualEditsRenderBodyScript(manifestContent, {
          activeCompositionPath: meta.compPath,
        })
      : null;

    const job = createRenderJob({
      fps,
      quality: "draft",
      format: "mp4",
      ...(outputResolution ? { outputResolution } : {}),
      ...(manualScript ? { renderBodyScripts: [manualScript] } : {}),
      ...(meta.compPath !== "index.html" ? { entryFile: meta.compPath } : {}),
      range: { startSeconds: start, endSeconds: end },
      allowOutsideProjectAssets: false,
    });

    await executeRenderJob(job, project.dir, mp4Alloc.absPath, undefined, signal);
    const renderDurationMs = Date.now() - startedAt;

    const videoArtifact = this.artifactCache.finalizeExternalArtifact(
      projectId,
      project.dir,
      "previews",
      mp4Alloc.absPath,
      mp4Alloc.relativePath,
    );

    // Single-pass ~50ms FFmpeg dual-modal post-processing:
    // 1) 4x2 micro contact sheet JPEG
    // 2) blackdetect + freezedetect + ebur128 loudness (when audio stream exists)
    const rangeDur = Math.max(0.1, end - start);
    const sampleFps = Math.max(0.5, 8 / rangeDur);
    const videoMeta = await probeMediaMetadata(mp4Alloc.absPath, undefined, signal).catch(
      () => null,
    );
    const hasAudioStream = videoMeta?.hasAudio === true;

    const filterComplex = hasAudioStream
      ? `[0:v]split=2[vdet][vtile];[vdet]blackdetect=d=0.1:pix_th=0.10,freezedetect=n=-60dB:d=0.35[vnull];[vtile]fps=${sampleFps.toFixed(4)},scale=320:-2:flags=fast_bilinear,tile=4x2:padding=4:margin=4:color=#0f1117[sheet];[0:a]ebur128=peak=true[anull]`
      : `[0:v]split=2[vdet][vtile];[vdet]blackdetect=d=0.1:pix_th=0.10,freezedetect=n=-60dB:d=0.35[vnull];[vtile]fps=${sampleFps.toFixed(4)},scale=320:-2:flags=fast_bilinear,tile=4x2:padding=4:margin=4:color=#0f1117[sheet]`;

    const ffmpegArgs = [
      "-hide_banner",
      "-y",
      "-i",
      mp4Alloc.absPath,
      "-filter_complex",
      filterComplex,
      "-map",
      "[sheet]",
      "-frames:v",
      "1",
      "-q:v",
      "4",
      sheetAlloc.absPath,
      "-map",
      "[vnull]",
      ...(hasAudioStream ? ["-map", "[anull]"] : []),
      "-f",
      "null",
      "-",
    ];

    const postStart = Date.now();
    const postRes = await runFfmpegCapture(ffmpegArgs, { signal, timeoutMs: 15_000 });
    const postProcessMs = Date.now() - postStart;

    let sheetArtifact: ReturnType<ArtifactCacheManager["finalizeExternalArtifact"]> | null = null;
    let sheetBase64: string | null = null;
    if (existsSync(sheetAlloc.absPath) && statSync(sheetAlloc.absPath).size > 0) {
      sheetArtifact = this.artifactCache.finalizeExternalArtifact(
        projectId,
        project.dir,
        "previews",
        sheetAlloc.absPath,
        sheetAlloc.relativePath,
      );
      sheetBase64 = readFileSync(sheetAlloc.absPath).toString("base64");
    }

    const blackIntervals = parseBlackDetect(postRes.stderr, start);
    const freezeIntervals = parseFreezeDetect(postRes.stderr, start);
    const audioLoudness = hasAudioStream
      ? parseEbur128Summary(postRes.stderr)
      : { integratedLufs: null, truePeakDbfs: null };

    return {
      ok: true,
      compositionPath: meta.compPath,
      start,
      end,
      fps,
      resolutionRequested: resTier,
      outputResolutionApplied: outputResolution ?? "source-aspect-preserved",
      renderDurationMs,
      postProcessMs,
      video: {
        path: videoArtifact.absPath,
        relativePath: videoArtifact.relativePath,
        streamUrl: videoArtifact.streamUrl,
        bytes: videoArtifact.bytes,
      },
      ...(sheetArtifact
        ? {
            contactSheet: {
              path: sheetArtifact.absPath,
              relativePath: sheetArtifact.relativePath,
              streamUrl: sheetArtifact.streamUrl,
              columns: 4,
              rows: 2,
              bytes: sheetArtifact.bytes,
            },
          }
        : {}),
      anomalies: {
        blackIntervals,
        freezeIntervals,
        hasAnomalies: blackIntervals.length > 0 || freezeIntervals.length > 0,
      },
      audioLoudness,
      ...(sheetBase64 ? { _mcpImages: [{ mimeType: "image/jpeg", data: sheetBase64 }] } : {}),
    };
  }

  /** Pure read-only media inventory & probe (zero disk writes or side effects). */
  async studioMediaInfo(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const singlePath =
      typeof args.path === "string" && args.path.trim() ? args.path.trim() : undefined;
    const referenceId =
      typeof args.referenceId === "string" && args.referenceId.trim()
        ? args.referenceId.trim()
        : undefined;
    const includeReferences =
      typeof args.includeReferences === "boolean" ? args.includeReferences : !singlePath;
    const includeLoudness =
      typeof args.includeLoudness === "boolean"
        ? args.includeLoudness
        : Boolean(singlePath || referenceId);

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_media_info",
      kind: "scan",
      label: referenceId
        ? `Inspecting reference ${referenceId}`
        : singlePath
          ? `Inspecting media ${basename(singlePath)}`
          : "Scanning project media & references",
    });

    const missingReferences = scanMissingAssetReferences(project.dir);
    const refsSnapshot = listProjectReferencesReadOnly(projectId, project.dir);
    const refIdsByPath = new Map<string, string[]>();
    for (const ref of refsSnapshot.references) {
      if (ref.storageLocation === "project") {
        const list = refIdsByPath.get(ref.relativePath) ?? [];
        list.push(ref.id);
        refIdsByPath.set(ref.relativePath, list);
      }
    }

    const libraryLinks = this.libraryRepo.getProjectLibraryLinkMap(projectId);
    const libraryMetadata = (itemId: string | null | undefined) => {
      const item = itemId ? this.libraryRepo.getItemById(itemId) : null;
      return item ? { library: toLibraryAssetMetadata(item) } : {};
    };

    const inspectOne = async (relPath: string, absPath: string) => {
      const st = statSync(absPath);
      const probed = await probeMediaMetadata(absPath, undefined, signal);
      const width = probed.source?.width ?? null;
      const height = probed.source?.height ?? null;
      const fps = probed.source?.frameRate
        ? Math.round(probed.source.frameRate * 100) / 100
        : null;
      const proxyReady =
        probed.kind === "video" ? hasCachedProxyReadOnly(project.dir, relPath) : false;

      let loudness: LoudnessReading | undefined;
      if (
        includeLoudness &&
        (probed.kind === "audio" || (probed.kind === "video" && probed.hasAudio))
      ) {
        loudness = await measureLoudnessReadOnly(absPath, signal).catch(() => ({
          integratedLufs: null,
          truePeakDbfs: null,
        }));
      }

      const refIds = refIdsByPath.get(relPath) ?? [];
      return {
        relativePath: relPath,
        name: basename(relPath),
        kind: probed.kind,
        sizeBytes: st.size,
        streamUrl: buildMediaStreamUrl(projectId, relPath),
        durationSeconds:
          probed.durationSeconds !== undefined
            ? Math.round(probed.durationSeconds * 1000) / 1000
            : null,
        width,
        height,
        aspectRatio: formatAspectRatio(width ?? undefined, height ?? undefined),
        fps,
        codec: probed.color.codecName ?? probed.audio?.codecName ?? null,
        hasAudio: probed.kind === "audio" ? true : probed.hasAudio ?? false,
        hasAlpha: probed.hasAlpha ?? false,
        color: probed.kind === "video" || probed.kind === "image" ? probed.color.label : null,
        audio: probed.audio ?? null,
        streams: probed.streams ?? [],
        proxyReady,
        isReference: refIds.length > 0,
        referenceIds: refIds,
        ...libraryMetadata(libraryLinks.get(relPath)),
        ...(loudness ? { loudness } : {}),
        ...(probed.probeError ? { probeError: probed.probeError } : {}),
      };
    };

    if (referenceId) {
      const hit = getReferenceRecordById(projectId, project.dir, referenceId);
      if (!hit) {
        return { ok: false, kind: "not-found", error: `Reference not found: ${referenceId}` };
      }
      const probedAsset =
        hit.absPath && existsSync(hit.absPath)
          ? await inspectOne(hit.record.relativePath, hit.absPath)
          : null;
      return {
        ok: true,
        reference: { ...hit.record, ...libraryMetadata(hit.record.libraryItemId) },
        asset: probedAsset,
        missingReferences,
      };
    }

    if (singlePath) {
      let absPath: string;
      try {
        absPath = resolveContainedProjectFile(project.dir, singlePath);
      } catch (err) {
        return {
          ok: false,
          kind: "not-found",
          error: err instanceof Error ? err.message : String(err),
        };
      }
      const cleanRel = relative(resolve(project.dir), absPath).split("\\").join("/");
      const asset = await inspectOne(cleanRel, absPath);
      return {
        ok: true,
        asset,
        ...(includeReferences ? { references: refsSnapshot.references } : {}),
        missingReferences,
      };
    }

    const listed = await listProjectMediaAssets(projectId, project.dir);
    const assets = [];
    for (const item of listed.slice(0, MAX_LISTED_ASSETS)) {
      try {
        const absPath = resolveContainedProjectFile(project.dir, item.relativePath);
        assets.push(await inspectOne(item.relativePath, absPath));
      } catch {
        // skip vanished entry
      }
    }

    return {
      ok: true,
      assetCount: listed.length,
      assets,
      ...(listed.length > MAX_LISTED_ASSETS
        ? {
            truncated: true,
            hint: `Details cover the first ${MAX_LISTED_ASSETS} of ${listed.length} files. Pass path for any other file; project_list_resources lists them all.`,
          }
        : {}),
      ...(includeReferences
        ? {
            referenceCount: refsSnapshot.references.length,
            references: refsSnapshot.references,
          }
        : {}),
      missingReferences,
    };
  }

  async studioAudioMarkers(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    const explicitRefId =
      typeof args.referenceId === "string" && args.referenceId.trim()
        ? args.referenceId.trim()
        : rawPath.startsWith("cut-ref://")
          ? rawPath.slice("cut-ref://".length).trim()
          : "";

    let absPath: string;
    let relPath: string;
    if (explicitRefId) {
      const hit = getReferenceRecordById(projectId, project.dir, explicitRefId);
      if (!hit || !hit.absPath || !existsSync(hit.absPath)) {
        return {
          ok: false,
          kind: "not-found",
          error: `Reference video not found on disk: ${explicitRefId}`,
        };
      }
      absPath = hit.absPath;
      relPath = hit.record.storageLocation === "project" ? hit.record.relativePath : `cut-ref://${explicitRefId}`;
    } else {
      if (!rawPath) {
        return {
          ok: false,
          kind: "invalid",
          error: "Provide either a project-relative 'path' or 'referenceId'",
        };
      }
      try {
        absPath = resolveContainedProjectFile(project.dir, rawPath);
      } catch (err) {
        return {
          ok: false,
          kind: "not-found",
          error: err instanceof Error ? err.message : String(err),
        };
      }
      relPath = relative(resolve(project.dir), absPath).split("\\").join("/");
    }
    const filterStart =
      typeof args.start === "number" && Number.isFinite(args.start) && args.start >= 0
        ? args.start
        : null;
    const filterEnd =
      typeof args.end === "number" && Number.isFinite(args.end) && args.end >= 0
        ? args.end
        : null;
    const granularity: "sentence" | "word" = args.granularity === "word" ? "word" : "sentence";

    this.mcpRouter?.broadcastTelemetryPulse(projectId, {
      toolName: "studio_audio_markers",
      kind: "scan",
      label: `Analyzing audio beats & cues: ${basename(relPath)}`,
    });

    const [beatAnalysis, silenceRes, probed] = await Promise.all([
      analyzeAudioBeatsViaFfmpeg(absPath, signal),
      runFfmpegCapture(
        [
          "-hide_banner",
          "-i",
          absPath,
          "-vn",
          "-af",
          "silencedetect=noise=-35dB:d=0.25",
          "-f",
          "null",
          "-",
        ],
        { signal, timeoutMs: 25_000 },
      ),
      probeMediaMetadata(absPath, undefined, signal),
    ]);

    const mounts = findMediaMountsInProject(project.dir, relPath);
    const primaryMount = mounts[0] ?? null;

    const toCompTime = (sourceTime: number): number | null => {
      if (!primaryMount) return null;
      const offset = sourceTime - primaryMount.mediaStart;
      if (offset < -0.001) return null;
      if (primaryMount.duration !== null && offset > primaryMount.duration + 0.001) return null;
      return Math.round((primaryMount.compositionStart + offset) * 1000) / 1000;
    };

    const withinRange = (t: number) =>
      (filterStart === null || t >= filterStart) && (filterEnd === null || t <= filterEnd);

    const beats = beatAnalysis.beatTimes
      .map((t, i) => ({
        sourceTime: Math.round(t * 1000) / 1000,
        compositionTime: toCompTime(t),
        strength: Math.round((beatAnalysis.beatStrengths[i] ?? 0.5) * 1000) / 1000,
      }))
      .filter((b) => withinRange(b.sourceTime));

    const silences = parseSilenceDetect(silenceRes.stderr)
      .filter((s) => withinRange(s.start) || withinRange(s.end))
      .map((s) => ({
        sourceStart: s.start,
        sourceEnd: s.end,
        duration: s.duration,
        compositionStart: toCompTime(s.start),
        compositionEnd: toCompTime(s.end),
      }));

    // Optional transcript.json alignment
    let transcriptMarkers: {
      granularity: "sentence" | "word";
      sourceAsset: string | null;
      items: Array<{
        text: string;
        sourceStart: number;
        sourceEnd: number;
        compositionStart: number | null;
        compositionEnd: number | null;
      }>;
    } | null = null;

    const transcript = await getProjectTranscript(projectId, project.dir);
    if (transcript && Array.isArray(transcript.words) && transcript.words.length > 0) {
      let rawTranscriptSource: string | null =
        typeof transcript.sourceAsset === "string" && transcript.sourceAsset.trim()
          ? transcript.sourceAsset.trim()
          : null;
      if (!rawTranscriptSource) {
        const transcriptPath = join(project.dir, "transcript.json");
        if (existsSync(transcriptPath)) {
          try {
            const rawJson = JSON.parse(readFileSync(transcriptPath, "utf8")) as Record<string, unknown>;
            const candidate = rawJson.sourceAsset ?? rawJson.audio ?? rawJson.asset;
            if (typeof candidate === "string" && candidate.trim()) {
              rawTranscriptSource = candidate.trim();
            }
          } catch {
            // ignore
          }
        }
      }
      const transcriptAsset = rawTranscriptSource
        ? rawTranscriptSource.replace(/\\/g, "/").replace(/^\/+/, "")
        : null;
      const transcriptMount =
        transcriptAsset && transcriptAsset !== relPath
          ? findMediaMountsInProject(project.dir, transcriptAsset)[0] ?? null
          : primaryMount;
      const toTranscriptCompTime = (sourceTime: number): number | null => {
        if (!transcriptMount) return null;
        const offset = sourceTime - transcriptMount.mediaStart;
        if (offset < -0.001) return null;
        if (transcriptMount.duration !== null && offset > transcriptMount.duration + 0.001) {
          return null;
        }
        return Math.round((transcriptMount.compositionStart + offset) * 1000) / 1000;
      };
      const words = transcript.words.filter((w) => !w.cut && withinRange(w.start));
      if (granularity === "word") {
        transcriptMarkers = {
          granularity: "word",
          sourceAsset: transcriptAsset,
          items: words.slice(0, 400).map((w) => ({
            text: w.text,
            sourceStart: Math.round(w.start * 1000) / 1000,
            sourceEnd: Math.round(w.end * 1000) / 1000,
            compositionStart: toTranscriptCompTime(w.start),
            compositionEnd: toTranscriptCompTime(w.end),
          })),
        };
      } else {
        // Group words into natural sentences by terminal punctuation or >0.55s pause
        const sentences: Array<{
          text: string;
          sourceStart: number;
          sourceEnd: number;
          compositionStart: number | null;
          compositionEnd: number | null;
        }> = [];
        let buf: typeof words = [];
        const flushSentence = () => {
          if (buf.length === 0) return;
          const s0 = buf[0]!.start;
          const e1 = buf[buf.length - 1]!.end;
          const text = buf
            .map((w) => w.text)
            .join(" ")
            .replace(/\s+([,.;!?，。；！？、])/g, "$1")
            .trim();
          sentences.push({
            text,
            sourceStart: Math.round(s0 * 1000) / 1000,
            sourceEnd: Math.round(e1 * 1000) / 1000,
            compositionStart: toTranscriptCompTime(s0),
            compositionEnd: toTranscriptCompTime(e1),
          });
          buf = [];
        };

        for (let i = 0; i < words.length; i++) {
          const w = words[i]!;
          const prev = buf[buf.length - 1];
          if (prev && w.start - prev.end > 0.55) {
            flushSentence();
          }
          buf.push(w);
          if (/[.!?。！？]$/.test(w.text.trim()) || buf.length >= 24) {
            flushSentence();
          }
        }
        flushSentence();

        transcriptMarkers = {
          granularity: "sentence",
          sourceAsset: transcriptAsset,
          items: sentences,
        };
      }
    }

    return {
      ok: true,
      path: relPath,
      durationSeconds:
        probed.durationSeconds !== undefined
          ? Math.round(probed.durationSeconds * 1000) / 1000
          : null,
      bpm: beatAnalysis.bpm,
      bpmConfidence: beatAnalysis.bpmConfidence,
      mounts,
      beatCount: beats.length,
      beats,
      silenceCount: silences.length,
      silences,
      ...(transcriptMarkers ? { transcript: transcriptMarkers } : {}),
    };
  }
}
