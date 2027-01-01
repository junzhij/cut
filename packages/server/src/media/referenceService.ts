import { findFfBinary } from "@cut/parsers/ff-binaries";
import type {
  LibraryAppliedImportMode,
  LibraryImportMode,
  ProjectReferenceRecord,
  ProjectReferencesResponse,
  ProjectReferenceSource,
  ReferenceAnalysisResponse,
  ReferenceQuotaStatus,
} from "@cut/shared";
import { randomUUID } from "node:crypto";
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  ensureDirWithProjectFallback,
  getProjectStateFallbackRoot,
  getReferenceFramesDirs,
  getReferencesManifestPaths,
  getReferenceUploadDirs,
  isDiskFullFsError,
  isProjectDirWritable,
  readJsonWithProjectFallback,
  writeWithProjectFallback,
} from "../projects/projectStatePaths.js";
import { buildMediaStreamUrl, MediaRouteError, resolveContainedProjectFile } from "./transcriptService.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);
const MAX_SINGLE_REFERENCE_BYTES = 512 * 1024 * 1024;
const SOFT_MAX_COUNT = 12;
const HARD_MAX_COUNT = 20;
const SOFT_LIMIT_BYTES = Math.round(1.5 * 1024 * 1024 * 1024);

function resolveHardLimitBytes(): number {
  const raw = Number(process.env.CUT_MAX_REFERENCE_TOTAL_BYTES);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return 3 * 1024 * 1024 * 1024;
}

interface StoredReferenceFingerprint {
  dev: string;
  ino: string;
  size: number;
}

interface StoredReferenceEntry {
  id: string;
  label: string;
  filename: string;
  relativePath: string;
  source: ProjectReferenceSource;
  storageLocation: "project" | "cut_home";
  status: "ready" | "missing";
  missingSince?: number | null;
  roleTag: string;
  notes: string;
  syncOffsetSec: number;
  libraryItemId?: string | null;
  fileSize: number;
  mtimeMs: number;
  fingerprint?: StoredReferenceFingerprint | null;
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  keyframes: Array<{ time: number; filename: string }>;
  createdAt: number;
  updatedAt: number;
}

interface ReferencesManifest {
  version: 2;
  revision: number;
  updatedAt: number;
  items: StoredReferenceEntry[];
}

export interface ProjectReferenceSummary {
  id: string;
  index: number;
  label: string;
  roleTag: string;
  relativePath: string;
  storageLocation: "project" | "cut_home";
  status: "ready" | "missing";
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  syncOffsetSec: number;
  notes: string;
  keyframeCount: number;
}

// Per-project async semaphore (concurrency cap 2) so multi-ref ffmpeg extraction never freezes Bun's event loop
const projectSemaphores = new Map<string, { active: number; queue: Array<() => void> }>();

async function withProjectFfmpegSlot<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  let sem = projectSemaphores.get(projectId);
  if (!sem) {
    sem = { active: 0, queue: [] };
    projectSemaphores.set(projectId, sem);
  }
  if (sem.active >= 2) {
    await new Promise<void>((resolve) => sem!.queue.push(resolve));
  }
  sem.active += 1;
  try {
    return await fn();
  } finally {
    sem.active -= 1;
    const next = sem.queue.shift();
    if (next) next();
  }
}

async function spawnAsync(
  cmd: string[],
  timeoutMs = 20_000,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

async function asyncProbeVideo(absPath: string): Promise<{
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
}> {
  const ffprobe = findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe");
  if (!ffprobe || !existsSync(absPath)) return {};
  const res = await spawnAsync(
    [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", absPath],
    12_000,
  );
  if (res.exitCode !== 0 || !res.stdout.trim()) return {};
  try {
    const parsed = JSON.parse(res.stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
        r_frame_rate?: string;
        duration?: string;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vs = streams.find((s) => s.codec_type === "video");
    const as = streams.find((s) => s.codec_type === "audio");
    const rawDur = Number(parsed.format?.duration ?? vs?.duration ?? as?.duration);
    const duration = Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 100) / 100 : undefined;
    const width = typeof vs?.width === "number" && vs.width > 0 ? vs.width : undefined;
    const height = typeof vs?.height === "number" && vs.height > 0 ? vs.height : undefined;
    let fps: number | undefined;
    const rawFps = vs?.avg_frame_rate || vs?.r_frame_rate;
    if (typeof rawFps === "string" && rawFps.includes("/")) {
      const [n, d] = rawFps.split("/").map(Number);
      if (n && d && d > 0) {
        const v = Math.round((n / d) * 100) / 100;
        if (v > 0 && v <= 240) fps = v;
      }
    }
    return { duration, width, height, fps, hasAudio: Boolean(as) };
  } catch {
    return {};
  }
}

function readFingerprint(absPath: string): {
  fingerprint: StoredReferenceFingerprint;
  fileSize: number;
  mtimeMs: number;
} {
  const st = statSync(absPath, { bigint: true });
  return {
    fingerprint: {
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      size: Number(st.size),
    },
    fileSize: Number(st.size),
    mtimeMs: Math.floor(Number(st.mtimeMs)),
  };
}

function sanitizeSlug(raw: string): string {
  const stem = raw.slice(0, raw.length - extname(raw).length);
  const cleaned = stem
    .trim()
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return cleaned || "ref";
}

function buildReferenceStreamUrl(projectId: string, refId: string, mtimeMs?: number): string {
  const v = mtimeMs ? `?v=${Math.floor(mtimeMs)}` : "";
  return `/api/cut/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}/stream${v}`;
}

function buildReferenceFrameUrl(projectId: string, refId: string, frameName: string): string {
  return `/api/cut/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}/frames/${encodeURIComponent(frameName)}`;
}

export function resolveReferenceAbsPath(
  projectId: string,
  projectDir: string,
  entry: Pick<StoredReferenceEntry, "relativePath" | "storageLocation" | "filename">,
): string | null {
  if (entry.storageLocation === "cut_home") {
    const baseDir = resolve(getProjectStateFallbackRoot(projectId), "references");
    const candidate = resolve(baseDir, basename(entry.relativePath || entry.filename));
    if (!candidate.startsWith(baseDir + sep) || !existsSync(candidate)) return null;
    try {
      const realBase = realpathSync(baseDir);
      const realTarget = realpathSync(candidate);
      return realTarget.startsWith(realBase + sep) && statSync(realTarget).isFile()
        ? realTarget
        : null;
    } catch {
      return null;
    }
  }
  try {
    return resolveContainedProjectFile(projectDir, entry.relativePath);
  } catch {
    return null;
  }
}

export function resolveReferenceFrameAbsPath(
  projectId: string,
  projectDir: string,
  refId: string,
  frameName: string,
): string | null {
  if (!/^frame-[0-9]+\.jpg$/i.test(frameName)) return null;
  const dirs = getReferenceFramesDirs(projectId, projectDir, refId);
  for (const dir of [dirs.primary, dirs.fallback]) {
    const candidate = resolve(dir, frameName);
    if (!candidate.startsWith(resolve(dir) + sep)) continue;
    if (existsSync(candidate)) {
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function scanProjectVideosForHeal(projectDir: string): Array<{ relPath: string; absPath: string; ino: string; size: number }> {
  const results: Array<{ relPath: string; absPath: string; ino: string; size: number }> = [];
  const realRoot = realpathSync(projectDir);
  const walk = (dir: string, relDir: string, depth: number) => {
    if (depth > 5 || !existsSync(dir)) return;
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents) {
      if (d.name.startsWith(".") || d.name === "node_modules" || d.name === "renders") continue;
      const rel = relDir ? `${relDir}/${d.name}` : d.name;
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (d.isFile() && VIDEO_EXTS.has(extname(d.name).toLowerCase())) {
        try {
          const real = realpathSync(full);
          if (!real.startsWith(realRoot + sep)) continue;
          const st = statSync(real, { bigint: true });
          results.push({ relPath: rel, absPath: real, ino: st.ino.toString(), size: Number(st.size) });
        } catch {
          // ignore
        }
      }
    }
  };
  walk(realRoot, "", 0);
  return results;
}

function discoverLegacyReferenceVideos(projectDir: string): Array<{
  filename: string;
  relativePath: string;
  fullPath: string;
  mtimeMs: number;
  fileSize: number;
  fingerprint: StoredReferenceFingerprint;
}> {
  const assetsDir = join(projectDir, "assets");
  if (!existsSync(assetsDir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(assetsDir);
  } catch {
    return [];
  }
  const found: Array<{
    filename: string;
    relativePath: string;
    fullPath: string;
    mtimeMs: number;
    fileSize: number;
    fingerprint: StoredReferenceFingerprint;
  }> = [];

  for (const name of entries) {
    if (!/^reference-/i.test(name)) continue;
    if (!VIDEO_EXTS.has(extname(name).toLowerCase())) continue;
    const full = join(assetsDir, name);
    try {
      const st = statSync(full, { bigint: true });
      if (!st.isFile()) continue;
      found.push({
        filename: name,
        relativePath: `assets/${name}`,
        fullPath: full,
        mtimeMs: Math.floor(Number(st.mtimeMs)),
        fileSize: Number(st.size),
        fingerprint: { dev: st.dev.toString(), ino: st.ino.toString(), size: Number(st.size) },
      });
    } catch {
      continue;
    }
  }
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found;
}

export function findReferenceVideo(projectDir: string): {
  filename: string;
  relativePath: string;
  fullPath: string;
  mtimeMs: number;
} | null {
  const legacy = discoverLegacyReferenceVideos(projectDir);
  return legacy[0]
    ? {
        filename: legacy[0].filename,
        relativePath: legacy[0].relativePath,
        fullPath: legacy[0].fullPath,
        mtimeMs: legacy[0].mtimeMs,
      }
    : null;
}

function readManifestRaw(projectId: string, projectDir: string): {
  manifest: ReferencesManifest;
  existed: boolean;
  location: "project" | "cut_home";
} {
  const paths = getReferencesManifestPaths(projectId, projectDir);
  const loaded = readJsonWithProjectFallback<ReferencesManifest>(paths.primary, paths.fallback);
  if (loaded?.data && loaded.data.version === 2 && Array.isArray(loaded.data.items)) {
    return { manifest: loaded.data, existed: true, location: loaded.location };
  }
  return {
    manifest: { version: 2, revision: 0, updatedAt: Date.now(), items: [] },
    existed: false,
    location: isProjectDirWritable(projectDir) ? "project" : "cut_home",
  };
}

function persistManifest(projectId: string, projectDir: string, manifest: ReferencesManifest): "project" | "cut_home" {
  manifest.revision = (manifest.revision || 0) + 1;
  manifest.updatedAt = Date.now();
  const paths = getReferencesManifestPaths(projectId, projectDir);
  const res = writeWithProjectFallback(
    paths.primary,
    paths.fallback,
    JSON.stringify(manifest, null, 2) + "\n",
  );
  return res.location;
}

function pruneOrphanReferenceFrameDirs(projectId: string, projectDir: string, validIds: Set<string>): void {
  const roots = [
    join(projectDir, ".cut-cache", "reference-frames"),
    join(getProjectStateFallbackRoot(projectId), "cache", "reference-frames"),
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries;
    try {
      entries = readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!validIds.has(entry.name)) {
        try {
          rmSync(join(root, entry.name), { recursive: true, force: true });
        } catch {
          // ignore RO / concurrent failure
        }
      }
    }
  }
}

function computeQuota(items: readonly StoredReferenceEntry[]): ReferenceQuotaStatus {
  const hardLimitBytes = resolveHardLimitBytes();
  let usedBytes = 0;
  for (const item of items) {
    // Linked project assets count 0 extra bytes; uploaded/legacy/cut_home copies count toward quota
    if (item.source !== "linked") {
      usedBytes += Math.max(0, item.fileSize || 0);
    }
  }
  const count = items.length;
  let status: ReferenceQuotaStatus["status"] = "ok";
  if (count >= HARD_MAX_COUNT || usedBytes >= hardLimitBytes) {
    status = "full";
  } else if (count >= SOFT_MAX_COUNT || usedBytes >= SOFT_LIMIT_BYTES) {
    status = "warning";
  }
  return {
    usedBytes,
    softLimitBytes: SOFT_LIMIT_BYTES,
    hardLimitBytes,
    count,
    softMaxCount: SOFT_MAX_COUNT,
    maxCount: HARD_MAX_COUNT,
    status,
  };
}

function hydrateReferenceRecord(
  projectId: string,
  projectDir: string,
  entry: StoredReferenceEntry,
  index: number,
): ProjectReferenceRecord {
  const keyframes = (entry.keyframes ?? [])
    .filter((k) => Boolean(resolveReferenceFrameAbsPath(projectId, projectDir, entry.id, k.filename)))
    .map((k) => ({
      time: k.time,
      url: buildReferenceFrameUrl(projectId, entry.id, k.filename),
    }));

  return {
    id: entry.id,
    index,
    label: entry.label,
    filename: entry.filename,
    relativePath: entry.relativePath,
    source: entry.source,
    storageLocation: entry.storageLocation,
    status: entry.status,
    missingSince: entry.missingSince ?? null,
    roleTag: entry.roleTag,
    notes: entry.notes,
    syncOffsetSec: entry.syncOffsetSec,
    libraryItemId: entry.libraryItemId ?? null,
    fileSize: entry.fileSize,
    duration: entry.duration,
    width: entry.width,
    height: entry.height,
    fps: entry.fps,
    hasAudio: entry.hasAudio,
    streamUrl: buildReferenceStreamUrl(projectId, entry.id, entry.mtimeMs),
    keyframes,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function loadAndReconcileManifest(
  projectId: string,
  projectDir: string,
  options: { readOnly?: boolean } = {},
): { manifest: ReferencesManifest; storageLocation: "project" | "cut_home" } {
  const { manifest, existed, location } = readManifestRaw(projectId, projectDir);
  let dirty = false;

  // Auto-adopt legacy assets/reference-*.mp4 not yet tracked
  const legacyFiles = discoverLegacyReferenceVideos(projectDir);
  const existingRelSet = new Set(
    manifest.items.filter((i) => i.storageLocation === "project").map((i) => i.relativePath),
  );
  for (const leg of legacyFiles) {
    if (existingRelSet.has(leg.relativePath)) continue;
    const now = Date.now();
    manifest.items.push({
      id: `ref-${randomUUID().slice(0, 10)}`,
      label: leg.filename.slice(0, leg.filename.length - extname(leg.filename).length),
      filename: leg.filename,
      relativePath: leg.relativePath,
      source: "legacy",
      storageLocation: "project",
      status: "ready",
      missingSince: null,
      roleTag: "",
      notes: "",
      syncOffsetSec: 0,
      fileSize: leg.fileSize,
      mtimeMs: leg.mtimeMs,
      fingerprint: leg.fingerprint,
      keyframes: [],
      createdAt: now,
      updatedAt: now,
    });
    existingRelSet.add(leg.relativePath);
    dirty = true;
  }

  // Reconcile existence & auto-heal external CLI/Agent moves via bigint (ino, size)
  let scannedVideos: ReturnType<typeof scanProjectVideosForHeal> | null = null;
  for (const item of manifest.items) {
    const abs = resolveReferenceAbsPath(projectId, projectDir, item);
    if (abs) {
      if (item.status !== "ready") {
        item.status = "ready";
        item.missingSince = null;
        dirty = true;
      }
      continue;
    }

    // Try auto-heal for project-stored references with recorded inode+size
    if (item.storageLocation === "project" && item.fingerprint?.ino) {
      if (!scannedVideos) scannedVideos = scanProjectVideosForHeal(projectDir);
      const matches = scannedVideos.filter(
        (v) => v.ino === item.fingerprint!.ino && v.size === item.fingerprint!.size,
      );
      if (matches.length === 1) {
        const hit = matches[0]!;
        item.relativePath = hit.relPath;
        item.filename = basename(hit.relPath);
        item.status = "ready";
        item.missingSince = null;
        item.updatedAt = Date.now();
        dirty = true;
        continue;
      }
    }

    if (item.status !== "missing") {
      item.status = "missing";
      item.missingSince = Date.now();
      dirty = true;
    }
  }

  let finalLoc = location;
  if (!options.readOnly) {
    if (dirty || (existed && location === "cut_home" && isProjectDirWritable(projectDir))) {
      try {
        finalLoc = persistManifest(projectId, projectDir, manifest);
      } catch {
        // non-fatal
      }
    }
    const validIds = new Set(manifest.items.map((i) => i.id));
    pruneOrphanReferenceFrameDirs(projectId, projectDir, validIds);
  }

  return { manifest, storageLocation: finalLoc };
}

/** Pure read-only reference list (zero disk writes — safe for `studio_media_info` & promptBuilder). */
export function listProjectReferencesReadOnly(
  projectId: string,
  projectDir: string,
): ProjectReferencesResponse {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir, { readOnly: true });
  const projectWritable = isProjectDirWritable(projectDir);
  return {
    projectId,
    revision: manifest.revision,
    projectWritable,
    storageMode: projectWritable ? "project" : "cut_home_fallback",
    references: manifest.items.map((entry, idx) =>
      hydrateReferenceRecord(projectId, projectDir, entry, idx + 1),
    ),
    quota: computeQuota(manifest.items),
  };
}

export function getProjectReferenceSummariesReadOnly(
  projectId: string,
  projectDir: string,
): ProjectReferenceSummary[] {
  const resp = listProjectReferencesReadOnly(projectId, projectDir);
  return resp.references.map((ref) => ({
    id: ref.id,
    index: ref.index,
    label: ref.label,
    roleTag: ref.roleTag,
    relativePath: ref.relativePath,
    storageLocation: ref.storageLocation,
    status: ref.status,
    duration: ref.duration,
    width: ref.width,
    height: ref.height,
    fps: ref.fps,
    syncOffsetSec: ref.syncOffsetSec,
    notes: ref.notes,
    keyframeCount: ref.keyframes.length,
  }));
}

export function getProjectReferenceIdsByPathReadOnly(
  projectId: string,
  projectDir: string,
): Map<string, string[]> {
  const resp = listProjectReferencesReadOnly(projectId, projectDir);
  const map = new Map<string, string[]>();
  for (const ref of resp.references) {
    if (ref.storageLocation !== "project") continue;
    const list = map.get(ref.relativePath) ?? [];
    list.push(ref.id);
    map.set(ref.relativePath, list);
  }
  return map;
}

export function getReferenceRecordById(
  projectId: string,
  projectDir: string,
  refId: string,
): { record: ProjectReferenceRecord; absPath: string | null } | null {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir, { readOnly: true });
  const idx = manifest.items.findIndex((i) => i.id === refId);
  if (idx < 0) return null;
  const entry = manifest.items[idx]!;
  return {
    record: hydrateReferenceRecord(projectId, projectDir, entry, idx + 1),
    absPath: resolveReferenceAbsPath(projectId, projectDir, entry),
  };
}

export function listProjectReferences(
  projectId: string,
  projectDir: string,
): ProjectReferencesResponse {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir, { readOnly: false });
  const projectWritable = isProjectDirWritable(projectDir);
  return {
    projectId,
    revision: manifest.revision,
    projectWritable,
    storageMode: projectWritable ? "project" : "cut_home_fallback",
    references: manifest.items.map((entry, idx) =>
      hydrateReferenceRecord(projectId, projectDir, entry, idx + 1),
    ),
    quota: computeQuota(manifest.items),
  };
}

export async function uploadProjectReferences(
  projectId: string,
  projectDir: string,
  files: File[],
  options: { roleTag?: string; notes?: string; legacyAssetsRoot?: boolean } = {},
): Promise<{
  references: ProjectReferenceRecord[];
  added: ProjectReferenceRecord[];
  skipped: Array<{ filename: string; reason: string }>;
  quota: ReferenceQuotaStatus;
  projectWritable: boolean;
  storageMode: "project" | "cut_home_fallback";
}> {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const hardLimitBytes = resolveHardLimitBytes();
  const addedIds: string[] = [];
  const skipped: Array<{ filename: string; reason: string }> = [];

  for (const file of files) {
    const quota = computeQuota(manifest.items);
    if (quota.count >= HARD_MAX_COUNT) {
      throw new MediaRouteError(
        409,
        "REFERENCE_LIMIT_REACHED",
        `Reference limit reached (${HARD_MAX_COUNT} max). Remove an unused reference before adding more.`,
      );
    }
    if (file.size > MAX_SINGLE_REFERENCE_BYTES) {
      skipped.push({ filename: file.name, reason: "Exceeds 512 MiB per-file limit" });
      continue;
    }
    if (quota.usedBytes + file.size > hardLimitBytes) {
      throw new MediaRouteError(
        413,
        "REFERENCE_QUOTA_EXCEEDED",
        `Reference upload exceeds total quota (${Math.round(hardLimitBytes / (1024 * 1024))} MiB). Link existing assets or remove old uploads.`,
      );
    }

    const rawExt = extname(file.name || "").toLowerCase();
    const mime = (file.type || "").toLowerCase();
    const isSupportedVideo = VIDEO_EXTS.has(rawExt) || (!rawExt && mime.startsWith("video/"));
    if (!isSupportedVideo) {
      if (options.legacyAssetsRoot) {
        throw new MediaRouteError(
          400,
          "UNSUPPORTED_REFERENCE_FORMAT",
          `Unsupported reference file format (${file.name || rawExt || mime || "unknown"})`,
        );
      }
      skipped.push({
        filename: file.name || "unknown",
        reason: "Unsupported reference file format",
      });
      continue;
    }
    const ext = VIDEO_EXTS.has(rawExt) ? rawExt : ".mp4";
    const refId = `ref-${randomUUID().slice(0, 10)}`;
    const slug = sanitizeSlug(file.name || "reference");
    const filename = options.legacyAssetsRoot
      ? `reference-${Date.now()}${ext}`
      : `${slug}-${Date.now().toString(36)}${ext}`;
    const bytes = Buffer.from(await file.arrayBuffer());

    let destAbs: string;
    let storageLocation: "project" | "cut_home";
    let relPath: string;

    try {
      const dirs = options.legacyAssetsRoot
        ? { primary: join(projectDir, "assets"), fallback: join(getProjectStateFallbackRoot(projectId), "references") }
        : getReferenceUploadDirs(projectId, projectDir);
      const targetDir = ensureDirWithProjectFallback(dirs.primary, dirs.fallback);
      destAbs = join(targetDir.dir, filename);
      writeFileSync(destAbs, bytes);
      storageLocation = targetDir.location;
      relPath =
        storageLocation === "project"
          ? relative(resolve(projectDir), resolve(destAbs)).split("\\").join("/")
          : filename;
    } catch (err) {
      if (isDiskFullFsError(err)) {
        throw new MediaRouteError(507, "DISK_FULL", "Not enough disk space to save reference video");
      }
      throw err;
    }

    const fp = readFingerprint(destAbs);
    const probed = await withProjectFfmpegSlot(projectId, () => asyncProbeVideo(destAbs));
    const now = Date.now();
    const label = (file.name || filename).replace(/\.[^/.]+$/, "") || filename;

    manifest.items.push({
      id: refId,
      label,
      filename,
      relativePath: relPath,
      source: options.legacyAssetsRoot ? "legacy" : "uploaded",
      storageLocation,
      status: "ready",
      missingSince: null,
      roleTag: (options.roleTag ?? "").trim(),
      notes: (options.notes ?? "").trim(),
      syncOffsetSec: 0,
      fileSize: fp.fileSize,
      mtimeMs: fp.mtimeMs,
      fingerprint: fp.fingerprint,
      duration: probed.duration,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasAudio: probed.hasAudio,
      keyframes: [],
      createdAt: now,
      updatedAt: now,
    });
    addedIds.push(refId);
  }

  persistManifest(projectId, projectDir, manifest);
  const full = listProjectReferences(projectId, projectDir);
  const addedSet = new Set(addedIds);
  return {
    references: full.references,
    added: full.references.filter((r) => addedSet.has(r.id)),
    skipped,
    quota: full.quota,
    projectWritable: full.projectWritable,
    storageMode: full.storageMode,
  };
}

export async function linkProjectAssetsAsReferences(
  projectId: string,
  projectDir: string,
  paths: string[],
  options: { roleTag?: string; notes?: string } = {},
): Promise<{
  references: ProjectReferenceRecord[];
  added: ProjectReferenceRecord[];
  skipped: Array<{ path: string; reason: string }>;
}> {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const addedIds: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];

  for (const rawPath of paths) {
    const cleanRel = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
    if (!cleanRel) continue;
    if (manifest.items.length >= HARD_MAX_COUNT) {
      skipped.push({ path: cleanRel, reason: `Max reference limit (${HARD_MAX_COUNT}) reached` });
      continue;
    }
    const existing = manifest.items.find(
      (i) => i.storageLocation === "project" && i.relativePath === cleanRel,
    );
    if (existing) {
      skipped.push({ path: cleanRel, reason: "Already linked as reference video" });
      continue;
    }
    if (!VIDEO_EXTS.has(extname(cleanRel).toLowerCase())) {
      skipped.push({ path: cleanRel, reason: "Not a supported video format" });
      continue;
    }

    let absPath: string;
    try {
      absPath = resolveContainedProjectFile(projectDir, cleanRel);
    } catch (err) {
      skipped.push({ path: cleanRel, reason: err instanceof Error ? err.message : "File not found" });
      continue;
    }

    const fp = readFingerprint(absPath);
    const probed = await withProjectFfmpegSlot(projectId, () => asyncProbeVideo(absPath));
    const refId = `ref-${randomUUID().slice(0, 10)}`;
    const filename = basename(cleanRel);
    const now = Date.now();

    manifest.items.push({
      id: refId,
      label: filename.replace(/\.[^/.]+$/, "") || filename,
      filename,
      relativePath: cleanRel,
      source: "linked",
      storageLocation: "project",
      status: "ready",
      missingSince: null,
      roleTag: (options.roleTag ?? "").trim(),
      notes: (options.notes ?? "").trim(),
      syncOffsetSec: 0,
      fileSize: fp.fileSize,
      mtimeMs: fp.mtimeMs,
      fingerprint: fp.fingerprint,
      duration: probed.duration,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasAudio: probed.hasAudio,
      keyframes: [],
      createdAt: now,
      updatedAt: now,
    });
    addedIds.push(refId);
  }

  persistManifest(projectId, projectDir, manifest);
  const full = listProjectReferences(projectId, projectDir);
  const addedSet = new Set(addedIds);
  return {
    references: full.references,
    added: full.references.filter((r) => addedSet.has(r.id)),
    skipped,
  };
}

function materializeReference(
  srcAbs: string,
  destAbs: string,
  requested: LibraryImportMode,
): LibraryAppliedImportMode {
  if (requested === "hardlink") {
    try {
      linkSync(srcAbs, destAbs);
      return "hardlink";
    } catch {
      // Another disk or a filesystem without hard links: fall back to a clone or copy
    }
  }
  if (requested !== "copy") {
    try {
      copyFileSync(srcAbs, destAbs, fsConstants.COPYFILE_FICLONE_FORCE);
      return "reflink";
    } catch {
      // No clone support here
    }
  }
  copyFileSync(srcAbs, destAbs);
  return "copy";
}

export async function importLibraryFileAsReference(opts: {
  projectId: string;
  projectDir: string;
  sourceAbsPath: string;
  filename: string;
  roleTag?: string;
  notes?: string;
  libraryItemId: string;
  importMode?: LibraryImportMode;
}): Promise<{
  referenceId: string;
  relativePath: string;
  streamUrl: string;
  importMode: LibraryAppliedImportMode;
}> {
  const { manifest } = loadAndReconcileManifest(opts.projectId, opts.projectDir);
  const quota = computeQuota(manifest.items);
  if (quota.count >= HARD_MAX_COUNT) {
    throw new MediaRouteError(409, "REFERENCE_LIMIT_REACHED", `Reference limit reached (${HARD_MAX_COUNT} max)`);
  }
  const srcStat = statSync(opts.sourceAbsPath);
  if (quota.usedBytes + srcStat.size > resolveHardLimitBytes()) {
    throw new MediaRouteError(413, "REFERENCE_QUOTA_EXCEEDED", "Reference video quota exceeded");
  }

  const ext = VIDEO_EXTS.has(extname(opts.filename).toLowerCase()) ? extname(opts.filename).toLowerCase() : ".mp4";
  const refId = `ref-${randomUUID().slice(0, 10)}`;
  const destName = `${sanitizeSlug(opts.filename)}-${Date.now().toString(36)}${ext}`;
  const dirs = getReferenceUploadDirs(opts.projectId, opts.projectDir);
  const targetDir = ensureDirWithProjectFallback(dirs.primary, dirs.fallback);
  const destAbs = join(targetDir.dir, destName);

  const importMode = materializeReference(opts.sourceAbsPath, destAbs, opts.importMode ?? "smart");

  const relPath =
    targetDir.location === "project"
      ? relative(resolve(opts.projectDir), resolve(destAbs)).split("\\").join("/")
      : destName;
  const fp = readFingerprint(destAbs);
  const probed = await withProjectFfmpegSlot(opts.projectId, () => asyncProbeVideo(destAbs));
  const now = Date.now();

  manifest.items.push({
    id: refId,
    label: opts.filename.replace(/\.[^/.]+$/, "") || destName,
    filename: destName,
    relativePath: relPath,
    source: "library",
    storageLocation: targetDir.location,
    status: "ready",
    missingSince: null,
    roleTag: (opts.roleTag ?? "").trim(),
    notes: (opts.notes ?? "").trim(),
    syncOffsetSec: 0,
    libraryItemId: opts.libraryItemId,
    fileSize: fp.fileSize,
    mtimeMs: fp.mtimeMs,
    fingerprint: fp.fingerprint,
    duration: probed.duration,
    width: probed.width,
    height: probed.height,
    fps: probed.fps,
    hasAudio: probed.hasAudio,
    keyframes: [],
    createdAt: now,
    updatedAt: now,
  });

  persistManifest(opts.projectId, opts.projectDir, manifest);
  return {
    referenceId: refId,
    relativePath: relPath,
    streamUrl: buildReferenceStreamUrl(opts.projectId, refId, fp.mtimeMs),
    importMode,
  };
}

export function reorderProjectReferences(
  projectId: string,
  projectDir: string,
  orderedIds: string[],
): ProjectReferencesResponse {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const byId = new Map(manifest.items.map((item) => [item.id, item]));
  const nextItems: StoredReferenceEntry[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    const hit = byId.get(id);
    if (hit && !seen.has(id)) {
      nextItems.push(hit);
      seen.add(id);
    }
  }
  for (const item of manifest.items) {
    if (!seen.has(item.id)) nextItems.push(item);
  }
  manifest.items = nextItems;
  persistManifest(projectId, projectDir, manifest);
  return listProjectReferences(projectId, projectDir);
}

export async function updateProjectReference(
  projectId: string,
  projectDir: string,
  refId: string,
  patch: {
    label?: string;
    roleTag?: string;
    notes?: string;
    syncOffsetSec?: number;
    relinkPath?: string;
  },
): Promise<ProjectReferenceRecord> {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const idx = manifest.items.findIndex((i) => i.id === refId);
  if (idx < 0) {
    throw new MediaRouteError(404, "REFERENCE_NOT_FOUND", `Reference not found: ${refId}`);
  }
  const item = manifest.items[idx]!;
  if (typeof patch.label === "string" && patch.label.trim()) item.label = patch.label.trim().slice(0, 120);
  if (typeof patch.roleTag === "string") item.roleTag = patch.roleTag.trim().slice(0, 64);
  if (typeof patch.notes === "string") item.notes = patch.notes.trim().slice(0, 2000);
  if (typeof patch.syncOffsetSec === "number" && Number.isFinite(patch.syncOffsetSec)) {
    item.syncOffsetSec = Math.round(patch.syncOffsetSec * 100) / 100;
  }

  if (typeof patch.relinkPath === "string" && patch.relinkPath.trim()) {
    const cleanRel = patch.relinkPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
    const absPath = resolveContainedProjectFile(projectDir, cleanRel);
    const fp = readFingerprint(absPath);
    const probed = await withProjectFfmpegSlot(projectId, () => asyncProbeVideo(absPath));
    item.relativePath = cleanRel;
    item.filename = basename(cleanRel);
    item.storageLocation = "project";
    item.source = "linked";
    item.status = "ready";
    item.missingSince = null;
    item.fileSize = fp.fileSize;
    item.mtimeMs = fp.mtimeMs;
    item.fingerprint = fp.fingerprint;
    item.duration = probed.duration;
    item.width = probed.width;
    item.height = probed.height;
    item.fps = probed.fps;
    item.hasAudio = probed.hasAudio;
    item.keyframes = [];
  }

  item.updatedAt = Date.now();
  persistManifest(projectId, projectDir, manifest);
  return hydrateReferenceRecord(projectId, projectDir, item, idx + 1);
}

export function deleteProjectReference(
  projectId: string,
  projectDir: string,
  refId: string,
  options?: { preserveUnderlyingFile?: boolean },
): ProjectReferencesResponse {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const idx = manifest.items.findIndex((i) => i.id === refId);
  if (idx < 0) {
    throw new MediaRouteError(404, "REFERENCE_NOT_FOUND", `Reference not found: ${refId}`);
  }
  const [removed] = manifest.items.splice(idx, 1);
  if (removed && !options?.preserveUnderlyingFile) {
    // NEVER delete the underlying file if source === "linked"!
    if (removed.source !== "linked") {
      const abs = resolveReferenceAbsPath(projectId, projectDir, removed);
      if (abs && existsSync(abs)) {
        try {
          rmSync(abs, { force: true });
        } catch {
          // ignore
        }
      }
    }
    const frameDirs = getReferenceFramesDirs(projectId, projectDir, removed.id);
    for (const dir of [frameDirs.primary, frameDirs.fallback]) {
      try {
        if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
  persistManifest(projectId, projectDir, manifest);
  return listProjectReferences(projectId, projectDir);
}

export async function analyzeProjectReferenceById(
  projectId: string,
  projectDir: string,
  refId: string,
): Promise<ProjectReferenceRecord> {
  const { manifest } = loadAndReconcileManifest(projectId, projectDir);
  const idx = manifest.items.findIndex((i) => i.id === refId);
  if (idx < 0) {
    throw new MediaRouteError(404, "REFERENCE_NOT_FOUND", `Reference not found: ${refId}`);
  }
  const item = manifest.items[idx]!;
  const absPath = resolveReferenceAbsPath(projectId, projectDir, item);
  if (!absPath) {
    item.status = "missing";
    item.missingSince = item.missingSince ?? Date.now();
    persistManifest(projectId, projectDir, manifest);
    throw new MediaRouteError(404, "REFERENCE_FILE_MISSING", `Reference file missing: ${item.relativePath}`);
  }

  const probed = await withProjectFfmpegSlot(projectId, () => asyncProbeVideo(absPath));
  item.duration = probed.duration ?? item.duration;
  item.width = probed.width ?? item.width;
  item.height = probed.height ?? item.height;
  item.fps = probed.fps ?? item.fps;
  item.hasAudio = probed.hasAudio ?? item.hasAudio;

  const hasValidCachedFrames =
    item.keyframes.length > 0 &&
    item.keyframes.every((k) => Boolean(resolveReferenceFrameAbsPath(projectId, projectDir, item.id, k.filename)));

  if (!hasValidCachedFrames) {
    const ffmpeg = findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg");
    const frameDirs = getReferenceFramesDirs(projectId, projectDir, item.id);
    const targetDir = ensureDirWithProjectFallback(frameDirs.primary, frameDirs.fallback);
    const extracted: Array<{ time: number; filename: string }> = [];

    if (ffmpeg) {
      const duration = item.duration && item.duration > 0 ? item.duration : 6;
      const count = 6;
      await withProjectFfmpegSlot(projectId, async () => {
        for (let i = 0; i < count; i++) {
          const ts = Math.round(((i + 0.5) / count) * duration * 100) / 100;
          const clampedTs = Math.max(0, Math.min(Math.max(0, duration - 0.05), ts));
          const frameName = `frame-${i}.jpg`;
          const outPath = join(targetDir.dir, frameName);
          const res = await spawnAsync(
            [
              ffmpeg,
              "-y",
              "-ss",
              clampedTs.toFixed(2),
              "-i",
              absPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=320:-2",
              "-q:v",
              "4",
              outPath,
            ],
            12_000,
          );
          if (res.exitCode === 0 && existsSync(outPath)) {
            extracted.push({ time: clampedTs, filename: frameName });
          }
        }
      });
    }
    item.keyframes = extracted;
  }

  item.updatedAt = Date.now();
  persistManifest(projectId, projectDir, manifest);
  return hydrateReferenceRecord(projectId, projectDir, item, idx + 1);
}

/** Reconcile Studio FileTree/API rename across ALL project-stored references (`linked`, `uploaded`, `legacy`). */
export function reconcileReferencePathRename(
  projectId: string,
  projectDir: string,
  oldPath: string,
  newPath: string,
  isDirectory: boolean,
): boolean {
  const normOld = oldPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  const normNew = newPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normOld || !normNew || normOld === normNew) return false;

  const { manifest, existed } = readManifestRaw(projectId, projectDir);
  if (!existed && manifest.items.length === 0) return false;

  let changed = false;
  for (const item of manifest.items) {
    if (item.storageLocation !== "project") continue;
    if (!isDirectory && item.relativePath === normOld) {
      item.relativePath = normNew;
      item.filename = basename(normNew);
      item.status = "ready";
      item.missingSince = null;
      item.updatedAt = Date.now();
      changed = true;
    } else if (isDirectory && (item.relativePath === normOld || item.relativePath.startsWith(`${normOld}/`))) {
      const suffix = item.relativePath.slice(normOld.length);
      item.relativePath = `${normNew}${suffix}`;
      item.filename = basename(item.relativePath);
      item.status = "ready";
      item.missingSince = null;
      item.updatedAt = Date.now();
      changed = true;
    }
  }

  if (changed) {
    persistManifest(projectId, projectDir, manifest);
  }
  return changed;
}

/** Reconcile Studio FileTree/API delete across ALL project-stored references (preserves notes & marks `missing`). */
export function reconcileReferencePathDelete(
  projectId: string,
  projectDir: string,
  deletedPath: string,
  isDirectory: boolean,
): boolean {
  const normDel = deletedPath.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normDel) return false;

  const { manifest, existed } = readManifestRaw(projectId, projectDir);
  if (!existed && manifest.items.length === 0) return false;

  let changed = false;
  for (const item of manifest.items) {
    if (item.storageLocation !== "project") continue;
    const hit = isDirectory
      ? item.relativePath === normDel || item.relativePath.startsWith(`${normDel}/`)
      : item.relativePath === normDel;
    if (hit && item.status !== "missing") {
      item.status = "missing";
      item.missingSince = Date.now();
      item.updatedAt = Date.now();
      changed = true;
    }
  }

  if (changed) {
    persistManifest(projectId, projectDir, manifest);
  }
  return changed;
}

// ── Legacy Single-Reference Backward-Compatible Wrappers (milestone1 & phase4 tests) ──

export function getReferenceAnalysis(
  projectId: string,
  projectDir: string,
): ReferenceAnalysisResponse {
  const resp = listProjectReferences(projectId, projectDir);
  const primary = resp.references[0];
  if (!primary) {
    return { exists: false, keyframes: [] };
  }
  return {
    exists: true,
    filename: primary.filename,
    relativePath: primary.relativePath,
    streamUrl:
      primary.storageLocation === "project"
        ? buildMediaStreamUrl(projectId, primary.relativePath)
        : primary.streamUrl,
    duration: primary.duration,
    width: primary.width,
    height: primary.height,
    fps: primary.fps,
    hasAudio: primary.hasAudio,
    keyframes: primary.keyframes,
  };
}

export async function analyzeReferenceVideo(
  projectId: string,
  projectDir: string,
): Promise<ReferenceAnalysisResponse> {
  const resp = listProjectReferences(projectId, projectDir);
  const primary = resp.references[0];
  if (!primary) {
    return { exists: false, keyframes: [] };
  }
  const analyzed = await analyzeProjectReferenceById(projectId, projectDir, primary.id);
  return {
    exists: true,
    filename: analyzed.filename,
    relativePath: analyzed.relativePath,
    streamUrl:
      analyzed.storageLocation === "project"
        ? buildMediaStreamUrl(projectId, analyzed.relativePath)
        : analyzed.streamUrl,
    duration: analyzed.duration,
    width: analyzed.width,
    height: analyzed.height,
    fps: analyzed.fps,
    hasAudio: analyzed.hasAudio,
    keyframes: analyzed.keyframes,
  };
}
