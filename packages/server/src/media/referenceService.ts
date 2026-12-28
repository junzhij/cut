import type { ReferenceAnalysisResponse } from "@cut/shared";
import { findFfBinary } from "@cut/parsers/ff-binaries";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { buildMediaStreamUrl, probeMediaFile } from "./transcriptService.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);

interface ReferenceCacheMeta {
  filename: string;
  mtimeMs: number;
  keyframes: Array<{ time: number; relativePath: string }>;
}

export function findReferenceVideo(projectDir: string): {
  filename: string;
  relativePath: string;
  fullPath: string;
  mtimeMs: number;
} | null {
  const assetsDir = join(projectDir, "assets");
  if (!existsSync(assetsDir)) return null;
  let entries: string[];
  try {
    entries = readdirSync(assetsDir);
  } catch {
    return null;
  }

  let newest: { filename: string; relativePath: string; fullPath: string; mtimeMs: number } | null = null;
  for (const name of entries) {
    if (!/^reference-/i.test(name)) continue;
    if (!VIDEO_EXTS.has(extname(name).toLowerCase())) continue;
    const full = join(assetsDir, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      if (!newest || st.mtimeMs > newest.mtimeMs) {
        newest = {
          filename: name,
          relativePath: `assets/${name}`,
          fullPath: full,
          mtimeMs: st.mtimeMs,
        };
      }
    } catch {
      continue;
    }
  }
  return newest;
}

export function getReferenceAnalysis(
  projectId: string,
  projectDir: string,
): ReferenceAnalysisResponse {
  const ref = findReferenceVideo(projectDir);
  if (!ref) {
    return { exists: false, keyframes: [] };
  }
  const probed = probeMediaFile(ref.fullPath);
  const metaPath = join(projectDir, ".cut-cache", "reference-frames", "meta.json");
  let keyframes: Array<{ time: number; url: string }> = [];

  if (existsSync(metaPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as ReferenceCacheMeta;
      if (meta.filename === ref.filename && Array.isArray(meta.keyframes)) {
        keyframes = meta.keyframes
          .filter((k) => existsSync(join(projectDir, k.relativePath)))
          .map((k) => ({
            time: k.time,
            url: buildMediaStreamUrl(projectId, k.relativePath),
          }));
      }
    } catch {
      keyframes = [];
    }
  }

  return {
    exists: true,
    filename: ref.filename,
    relativePath: ref.relativePath,
    streamUrl: buildMediaStreamUrl(projectId, ref.relativePath),
    duration: probed.duration,
    width: probed.width,
    height: probed.height,
    fps: probed.fps,
    hasAudio: probed.hasAudio,
    keyframes,
  };
}

export function analyzeReferenceVideo(
  projectId: string,
  projectDir: string,
): ReferenceAnalysisResponse {
  const ref = findReferenceVideo(projectDir);
  if (!ref) {
    return { exists: false, keyframes: [] };
  }

  const probed = probeMediaFile(ref.fullPath);
  const framesDir = join(projectDir, ".cut-cache", "reference-frames");
  const metaPath = join(framesDir, "meta.json");

  if (existsSync(metaPath)) {
    try {
      const cached = JSON.parse(readFileSync(metaPath, "utf8")) as ReferenceCacheMeta;
      if (
        cached.filename === ref.filename &&
        Math.abs(cached.mtimeMs - ref.mtimeMs) < 1000 &&
        cached.keyframes.length > 0 &&
        cached.keyframes.every((k) => existsSync(join(projectDir, k.relativePath)))
      ) {
        return {
          exists: true,
          filename: ref.filename,
          relativePath: ref.relativePath,
          streamUrl: buildMediaStreamUrl(projectId, ref.relativePath),
          duration: probed.duration,
          width: probed.width,
          height: probed.height,
          fps: probed.fps,
          hasAudio: probed.hasAudio,
          keyframes: cached.keyframes.map((k) => ({
            time: k.time,
            url: buildMediaStreamUrl(projectId, k.relativePath),
          })),
        };
      }
    } catch {
      // regenerate
    }
  }

  const ffmpeg = findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg");
  mkdirSync(framesDir, { recursive: true });
  const extracted: Array<{ time: number; relativePath: string }> = [];

  if (ffmpeg) {
    const duration = probed.duration && probed.duration > 0 ? probed.duration : 6;
    const count = 6;
    for (let i = 0; i < count; i++) {
      const ts = Math.round(((i + 0.5) / count) * duration * 100) / 100;
      const clampedTs = Math.max(0, Math.min(Math.max(0, duration - 0.05), ts));
      const frameName = `frame-${i}.jpg`;
      const outPath = join(framesDir, frameName);
      const proc = Bun.spawnSync(
        [
          ffmpeg,
          "-y",
          "-ss",
          clampedTs.toFixed(2),
          "-i",
          ref.fullPath,
          "-frames:v",
          "1",
          "-vf",
          "scale=320:-2",
          "-q:v",
          "4",
          outPath,
        ],
        { stdout: "pipe", stderr: "pipe" },
      );
      if (proc.exitCode === 0 && existsSync(outPath)) {
        extracted.push({
          time: clampedTs,
          relativePath: `.cut-cache/reference-frames/${frameName}`,
        });
      }
    }
  }

  const meta: ReferenceCacheMeta = {
    filename: ref.filename,
    mtimeMs: ref.mtimeMs,
    keyframes: extracted,
  };
  writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");

  return {
    exists: true,
    filename: ref.filename,
    relativePath: ref.relativePath,
    streamUrl: buildMediaStreamUrl(projectId, ref.relativePath),
    duration: probed.duration,
    width: probed.width,
    height: probed.height,
    fps: probed.fps,
    hasAudio: probed.hasAudio,
    keyframes: extracted.map((k) => ({
      time: k.time,
      url: buildMediaStreamUrl(projectId, k.relativePath),
    })),
  };
}
