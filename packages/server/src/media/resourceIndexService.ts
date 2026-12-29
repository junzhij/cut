import { findFfBinary } from "@cut/parsers/ff-binaries";
import {
  inCredentialFolder,
  isCredentialOrToolStatePath,
  isVcsOrSecretPath,
} from "@cut/parsers/private-path";
import type {
  ProjectResourceCategory,
  ProjectResourceEntry,
  ProjectResourcesResponse,
  ResourceMediaMeta,
} from "@cut/shared";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import {
  getProjectCacheFilePaths,
  isProjectDirWritable,
  readJsonWithProjectFallback,
  writeWithProjectFallback,
} from "../projects/projectStatePaths.js";
import { buildMediaStreamUrl } from "./transcriptService.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi", ".mxf"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".ico", ".tiff", ".tif"]);
const FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const SVG_EXTS = new Set([".svg"]);
const CODE_EXTS = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".md",
  ".txt",
  ".yaml",
  ".yml",
  ".xml",
]);

const SKIP_DIRS = new Set([
  ".git",
  ".cut-cache",
  ".hf-versions",
  ".thumbnails",
  ".transcode-cache",
  ".waveform-cache",
  ".hyperframes",
  ".agents",
  ".cache",
  "node_modules",
]);

const STAT_BATCH_SIZE = 64;
const PROBE_MAX_PATHS = 20;
const PROBE_CONCURRENCY = 4;

interface CachedMetaRecord {
  statKey: string;
  meta: ResourceMediaMeta;
  updatedAt: number;
}

interface ResourceMetaCacheFile {
  version: 1;
  entries: Record<string, CachedMetaRecord>;
}

function classifyResource(relPath: string, ext: string): ProjectResourceCategory {
  const norm = relPath.replace(/\\/g, "/");
  if (norm.startsWith("renders/") && (VIDEO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || AUDIO_EXTS.has(ext))) {
    return "render";
  }
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (SVG_EXTS.has(ext)) return "svg";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (FONT_EXTS.has(ext)) return "font";
  if (
    ext === ".html" &&
    (norm === "index.html" || norm.startsWith("compositions/") || norm.endsWith("/index.html"))
  ) {
    return "composition";
  }
  if (CODE_EXTS.has(ext)) return "code";
  return "other";
}

function isMediaStreamableCategory(cat: ProjectResourceCategory): boolean {
  return (
    cat === "video" ||
    cat === "audio" ||
    cat === "image" ||
    cat === "svg" ||
    cat === "font" ||
    cat === "render"
  );
}

function readMetaCache(projectId: string, projectDir: string): ResourceMetaCacheFile {
  const paths = getProjectCacheFilePaths(projectId, projectDir, "resource-meta.json");
  const loaded = readJsonWithProjectFallback<ResourceMetaCacheFile>(paths.primary, paths.fallback);
  if (loaded?.data && loaded.data.version === 1 && loaded.data.entries && typeof loaded.data.entries === "object") {
    return loaded.data;
  }
  return { version: 1, entries: {} };
}

function writeMetaCache(projectId: string, projectDir: string, cache: ResourceMetaCacheFile): void {
  const paths = getProjectCacheFilePaths(projectId, projectDir, "resource-meta.json");
  try {
    writeWithProjectFallback(paths.primary, paths.fallback, JSON.stringify(cache, null, 2) + "\n");
  } catch {
    // Non-fatal cache write failure
  }
}

async function asyncFfprobe(absPath: string): Promise<ResourceMediaMeta | null> {
  const ffprobe = findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe");
  if (!ffprobe || !existsSync(absPath)) return null;
  const proc = Bun.spawn(
    [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", absPath],
    { stdout: "pipe", stderr: "pipe" },
  );
  const timer = setTimeout(() => {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, 12_000);
  try {
    const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (exitCode !== 0 || !stdout.trim()) return null;
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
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
    return {
      duration,
      width,
      height,
      fps,
      hasAudio: Boolean(as),
      codec: vs?.codec_name ?? as?.codec_name ?? undefined,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface ListProjectResourcesOptions {
  referenceIdsByPath?: ReadonlyMap<string, string[]>;
  libraryItemIdByPath?: ReadonlyMap<string, string>;
}

/**
 * Fast async project-level resource indexer (`< 30ms` at 500 assets).
 * Performs zero synchronous `ffprobe` calls — hydrates cached probe metadata by `ino:size:mtimeMs`
 * and pairs with `probeProjectResourcePaths()` for lazy viewport probing.
 */
export async function listProjectResources(
  projectId: string,
  projectDir: string,
  options: ListProjectResourcesOptions = {},
): Promise<ProjectResourcesResponse> {
  const realRoot = realpathSync(projectDir);
  const projectWritable = isProjectDirWritable(projectDir);
  const metaCache = readMetaCache(projectId, projectDir);

  const relCandidates: Array<{ relPath: string; absPath: string; name: string }> = [];

  const walk = async (absDir: string, relDir: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    let dirents;
    try {
      dirents = await readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }

    const subdirs: Array<{ abs: string; rel: string }> = [];
    for (const dirent of dirents) {
      const name = dirent.name;
      if (name.startsWith(".") || SKIP_DIRS.has(name)) continue;
      const relPath = relDir ? `${relDir}/${name}` : name;
      if (
        isVcsOrSecretPath(relPath) ||
        isCredentialOrToolStatePath(relPath) ||
        inCredentialFolder(relPath)
      ) {
        continue;
      }
      const absPath = join(absDir, name);
      if (dirent.isDirectory()) {
        subdirs.push({ abs: absPath, rel: relPath });
      } else if (dirent.isFile()) {
        relCandidates.push({ relPath, absPath, name });
      }
    }

    for (const sub of subdirs) {
      await walk(sub.abs, sub.rel, depth + 1);
    }
  };

  await walk(realRoot, "", 0);

  const resources: ProjectResourceEntry[] = [];
  const counts: Record<ProjectResourceCategory, number> & { total: number } = {
    video: 0,
    audio: 0,
    image: 0,
    font: 0,
    svg: 0,
    composition: 0,
    code: 0,
    render: 0,
    other: 0,
    total: 0,
  };

  const hash = createHash("sha1");

  for (let i = 0; i < relCandidates.length; i += STAT_BATCH_SIZE) {
    const batch = relCandidates.slice(i, i + STAT_BATCH_SIZE);
    const stats = await Promise.all(
      batch.map(async (item) => {
        try {
          const st = await lstat(item.absPath, { bigint: true });
          if (st.isSymbolicLink() || !st.isFile()) return null;
          return {
            item,
            size: Number(st.size),
            mtimeMs: Math.floor(Number(st.mtimeMs)),
            statKey: `${st.ino.toString()}:${st.size.toString()}:${Math.floor(Number(st.mtimeMs))}`,
          };
        } catch {
          return null;
        }
      }),
    );

    for (const row of stats) {
      if (!row) continue;
      const ext = extname(row.item.name).toLowerCase();
      const category = classifyResource(row.item.relPath, ext);
      const cached = metaCache.entries[row.item.relPath];
      const meta = cached && cached.statKey === row.statKey ? cached.meta : undefined;
      const refIds = options.referenceIdsByPath?.get(row.item.relPath) ?? [];
      const libraryItemId = options.libraryItemIdByPath?.get(row.item.relPath) ?? null;
      const dirName = dirname(row.item.relPath);

      counts[category] += 1;
      counts.total += 1;
      hash.update(`${row.item.relPath}|${row.size}|${row.mtimeMs}|${refIds.join(",")}\n`);

      resources.push({
        path: row.item.relPath,
        name: row.item.name,
        dir: dirName === "." ? "" : dirName,
        ext,
        category,
        size: row.size,
        mtimeMs: row.mtimeMs,
        streamUrl: isMediaStreamableCategory(category)
          ? buildMediaStreamUrl(projectId, row.item.relPath)
          : undefined,
        isReference: refIds.length > 0,
        referenceIds: refIds,
        libraryItemId,
        ...(meta ? { meta } : {}),
      });
    }
  }

  resources.sort((a, b) => a.path.localeCompare(b.path));
  const revision = hash.digest("hex").slice(0, 16);

  return {
    projectId,
    revision,
    projectWritable,
    storageMode: projectWritable ? "project" : "cut_home_fallback",
    counts,
    resources,
  };
}

export async function probeProjectResourcePaths(
  projectId: string,
  projectDir: string,
  paths: readonly string[],
): Promise<Record<string, ResourceMediaMeta>> {
  const realRoot = realpathSync(projectDir);
  const uniquePaths = Array.from(
    new Set(
      paths
        .filter((p): p is string => typeof p === "string")
        .map((p) => p.replace(/\\/g, "/").replace(/^\/+/, "").trim())
        .filter(Boolean),
    ),
  ).slice(0, PROBE_MAX_PATHS);

  const cache = readMetaCache(projectId, projectDir);
  const probed: Record<string, ResourceMediaMeta> = {};
  let dirty = false;

  const workQueue = [...uniquePaths];
  const worker = async () => {
    while (workQueue.length > 0) {
      const relPath = workQueue.shift();
      if (!relPath) break;
      if (
        relPath.includes("..") ||
        isVcsOrSecretPath(relPath) ||
        isCredentialOrToolStatePath(relPath) ||
        inCredentialFolder(relPath)
      ) {
        continue;
      }
      const candidate = resolve(realRoot, relPath);
      if (!candidate.startsWith(realRoot + sep) || !existsSync(candidate)) continue;
      let realFile: string;
      try {
        realFile = realpathSync(candidate);
        if (!realFile.startsWith(realRoot + sep)) continue;
      } catch {
        continue;
      }
      let st;
      try {
        st = await lstat(realFile, { bigint: true });
        if (!st.isFile()) continue;
      } catch {
        continue;
      }

      const statKey = `${st.ino.toString()}:${st.size.toString()}:${Math.floor(Number(st.mtimeMs))}`;
      const existing = cache.entries[relPath];
      if (existing && existing.statKey === statKey) {
        probed[relPath] = existing.meta;
        continue;
      }

      const ext = extname(basename(relPath)).toLowerCase();
      if (!VIDEO_EXTS.has(ext) && !AUDIO_EXTS.has(ext) && !IMAGE_EXTS.has(ext)) continue;

      const meta = await asyncFfprobe(realFile);
      if (meta) {
        probed[relPath] = meta;
        cache.entries[relPath] = { statKey, meta, updatedAt: Date.now() };
        dirty = true;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, uniquePaths.length) }, worker));

  if (dirty) {
    writeMetaCache(projectId, projectDir, cache);
  }
  return probed;
}
