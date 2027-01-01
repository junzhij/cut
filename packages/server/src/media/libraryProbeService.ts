import { findFfBinary } from "@cut/parsers/ff-binaries";
import type { LibraryAssetKind } from "@cut/shared";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface LibraryProbeMetadata {
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean | null;
  codec: string | null;
}

export interface LibraryContactSheetResult {
  imagePath: string;
  mimeType: "image/jpeg" | "image/png" | "image/svg+xml" | "image/webp";
  frameTimestamps: number[];
  cached: boolean;
}

interface ProbeCacheStamp {
  mtimeMs: number;
  fileSize: number;
  frames?: number[];
}

function parseFpsString(raw: unknown): number | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      const val = Math.round((num / den) * 100) / 100;
      return val > 0 && val <= 240 ? val : null;
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 240 ? Math.round(n * 100) / 100 : null;
}

export class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

export async function spawnAsync(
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

export class LibraryProbeService {
  private readonly semaphore = new AsyncSemaphore(2);
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(private readonly cacheRootDir: string) {
    mkdirSync(this.cacheRootDir, { recursive: true });
  }

  getItemCacheDir(itemId: string): string {
    const safeId = itemId.replace(/[^a-zA-Z0-9._-]/g, "_");
    return join(this.cacheRootDir, "items", safeId);
  }

  clearItemCache(itemId: string): void {
    try {
      rmSync(this.getItemCacheDir(itemId), { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = fn().finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  async probeMediaFile(absPath: string, kind: LibraryAssetKind): Promise<LibraryProbeMetadata> {
    if (kind === "font" || kind === "svg") {
      return { duration: null, width: null, height: null, fps: null, hasAudio: null, codec: null };
    }
    const ffprobe = findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe");
    if (!ffprobe || !existsSync(absPath)) {
      return { duration: null, width: null, height: null, fps: null, hasAudio: null, codec: null };
    }

    return this.semaphore.run(async () => {
      const res = await spawnAsync(
        [
          ffprobe,
          "-v",
          "error",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          absPath,
        ],
        15_000,
      );
      if (res.exitCode !== 0 || !res.stdout.trim()) {
        return { duration: null, width: null, height: null, fps: null, hasAudio: null, codec: null };
      }
      try {
        const parsed = JSON.parse(res.stdout) as {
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
        const videoStream = streams.find((s) => s.codec_type === "video");
        const audioStream = streams.find((s) => s.codec_type === "audio");
        const rawDur = Number(
          parsed.format?.duration ?? videoStream?.duration ?? audioStream?.duration,
        );
        const duration =
          Number.isFinite(rawDur) && rawDur > 0 ? Math.round(rawDur * 100) / 100 : null;
        const width =
          typeof videoStream?.width === "number" && videoStream.width > 0 ? videoStream.width : null;
        const height =
          typeof videoStream?.height === "number" && videoStream.height > 0 ? videoStream.height : null;
        const fps =
          kind === "image"
            ? null
            : parseFpsString(videoStream?.avg_frame_rate) ?? parseFpsString(videoStream?.r_frame_rate);
        const codec =
          (kind === "audio" ? audioStream?.codec_name : videoStream?.codec_name ?? audioStream?.codec_name) ??
          null;
        return {
          duration: kind === "image" ? null : duration,
          width,
          height,
          fps,
          hasAudio: kind === "image" ? null : Boolean(audioStream),
          codec,
        };
      } catch {
        return { duration: null, width: null, height: null, fps: null, hasAudio: null, codec: null };
      }
    });
  }

  private readStamp(stampPath: string): ProbeCacheStamp | null {
    try {
      if (!existsSync(stampPath)) return null;
      return JSON.parse(readFileSync(stampPath, "utf8")) as ProbeCacheStamp;
    } catch {
      return null;
    }
  }

  async ensureThumbnail(
    itemId: string,
    absPath: string,
    kind: LibraryAssetKind,
    duration: number | null,
  ): Promise<LibraryContactSheetResult | null> {
    if (!existsSync(absPath)) return null;
    if (kind === "svg") {
      return {
        imagePath: absPath,
        mimeType: "image/svg+xml",
        frameTimestamps: [],
        cached: true,
      };
    }
    if (kind === "audio" || kind === "font") {
      return null;
    }

    const st = statSync(absPath);
    const cacheDir = this.getItemCacheDir(itemId);
    const thumbPath = join(cacheDir, "thumb.jpg");
    const stampPath = join(cacheDir, "thumb.stamp.json");

    const stamp = this.readStamp(stampPath);
    if (
      stamp &&
      stamp.mtimeMs === Math.floor(st.mtimeMs) &&
      stamp.fileSize === st.size &&
      existsSync(thumbPath)
    ) {
      return {
        imagePath: thumbPath,
        mimeType: "image/jpeg",
        frameTimestamps: stamp.frames ?? [],
        cached: true,
      };
    }

    return this.dedupe(`thumb:${itemId}`, async () => {
      const ffmpeg = findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg");
      if (!ffmpeg) {
        if (kind === "image") {
          const lower = absPath.toLowerCase();
          const mimeType = lower.endsWith(".png")
            ? "image/png"
            : lower.endsWith(".webp")
              ? "image/webp"
              : "image/jpeg";
          return { imagePath: absPath, mimeType, frameTimestamps: [], cached: true };
        }
        return null;
      }

      mkdirSync(cacheDir, { recursive: true });
      const seekSec =
        kind === "video" || kind === "reference"
          ? Math.max(0, Math.min(Math.max(0, (duration ?? 4) - 0.1), (duration ?? 4) * 0.2))
          : 0;

      const args =
        kind === "video" || kind === "reference"
          ? [
              ffmpeg,
              "-y",
              "-ss",
              seekSec.toFixed(2),
              "-i",
              absPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=360:-2:force_original_aspect_ratio=decrease",
              "-q:v",
              "4",
              thumbPath,
            ]
          : [
              ffmpeg,
              "-y",
              "-i",
              absPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=480:-2:force_original_aspect_ratio=decrease",
              "-q:v",
              "4",
              thumbPath,
            ];

      const res = await this.semaphore.run(() => spawnAsync(args, 15_000));
      if (res.exitCode !== 0 || !existsSync(thumbPath)) {
        if (kind === "image") {
          const lower = absPath.toLowerCase();
          const mimeType = lower.endsWith(".png")
            ? "image/png"
            : lower.endsWith(".webp")
              ? "image/webp"
              : "image/jpeg";
          return { imagePath: absPath, mimeType, frameTimestamps: [], cached: true };
        }
        return null;
      }

      const nextStamp: ProbeCacheStamp = {
        mtimeMs: Math.floor(st.mtimeMs),
        fileSize: st.size,
        frames: kind === "video" || kind === "reference" ? [Math.round(seekSec * 100) / 100] : [],
      };
      writeFileSync(stampPath, JSON.stringify(nextStamp), "utf8");
      return {
        imagePath: thumbPath,
        mimeType: "image/jpeg",
        frameTimestamps: nextStamp.frames ?? [],
        cached: false,
      };
    });
  }

  async ensureContactSheet(
    itemId: string,
    absPath: string,
    kind: LibraryAssetKind,
    duration: number | null,
    frameCount = 6,
  ): Promise<LibraryContactSheetResult | null> {
    if (!existsSync(absPath)) return null;
    if (kind === "image" || kind === "svg") {
      return this.ensureThumbnail(itemId, absPath, kind, duration);
    }
    if (kind !== "video" && kind !== "reference") {
      return null;
    }

    const clampedCount = Math.max(2, Math.min(6, Math.floor(frameCount)));
    const st = statSync(absPath);
    const cacheDir = this.getItemCacheDir(itemId);
    const sheetPath = join(cacheDir, `sheet-${clampedCount}.jpg`);
    const stampPath = join(cacheDir, `sheet-${clampedCount}.stamp.json`);

    const stamp = this.readStamp(stampPath);
    if (
      stamp &&
      stamp.mtimeMs === Math.floor(st.mtimeMs) &&
      stamp.fileSize === st.size &&
      existsSync(sheetPath)
    ) {
      return {
        imagePath: sheetPath,
        mimeType: "image/jpeg",
        frameTimestamps: stamp.frames ?? [],
        cached: true,
      };
    }

    return this.dedupe(`sheet:${itemId}:${clampedCount}`, async () => {
      const ffmpeg = findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg");
      if (!ffmpeg) return null;

      mkdirSync(cacheDir, { recursive: true });
      const effectiveDur = duration && duration > 0 ? duration : 6;
      const frameFiles: string[] = [];
      const timestamps: number[] = [];

      await this.semaphore.run(async () => {
        for (let i = 0; i < clampedCount; i++) {
          const ts = Math.round(((i + 0.5) / clampedCount) * effectiveDur * 100) / 100;
          const clampedTs = Math.max(0, Math.min(Math.max(0, effectiveDur - 0.05), ts));
          const framePath = join(cacheDir, `frame-${clampedCount}-${i}.jpg`);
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
              "scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2:color=0x16161a",
              "-q:v",
              "4",
              framePath,
            ],
            12_000,
          );
          if (res.exitCode === 0 && existsSync(framePath)) {
            frameFiles.push(framePath);
            timestamps.push(clampedTs);
          }
        }

        if (frameFiles.length === 0) return;

        if (frameFiles.length === 1) {
          writeFileSync(sheetPath, readFileSync(frameFiles[0]!));
          return;
        }

        const cols = clampedCount <= 4 ? 2 : 3;
        const rows = Math.ceil(frameFiles.length / cols);
        const inputArgs: string[] = [];
        for (const f of frameFiles) {
          inputArgs.push("-i", f);
        }
        const filterInputs = frameFiles.map((_, idx) => `[${idx}:v]`).join("");
        const tileFilter = `${filterInputs}concat=n=${frameFiles.length}:v=1:a=0,tile=${cols}x${rows}:padding=6:margin=6:color=0x111114`;
        const tileRes = await spawnAsync(
          [
            ffmpeg,
            "-y",
            ...inputArgs,
            "-filter_complex",
            tileFilter,
            "-frames:v",
            "1",
            "-q:v",
            "4",
            sheetPath,
          ],
          15_000,
        );
        if (tileRes.exitCode !== 0 || !existsSync(sheetPath)) {
          writeFileSync(sheetPath, readFileSync(frameFiles[0]!));
        }
      });

      if (!existsSync(sheetPath)) {
        return this.ensureThumbnail(itemId, absPath, kind, duration);
      }

      const nextStamp: ProbeCacheStamp = {
        mtimeMs: Math.floor(st.mtimeMs),
        fileSize: st.size,
        frames: timestamps,
      };
      writeFileSync(stampPath, JSON.stringify(nextStamp), "utf8");
      return {
        imagePath: sheetPath,
        mimeType: "image/jpeg",
        frameTimestamps: timestamps,
        cached: false,
      };
    });
  }
}
