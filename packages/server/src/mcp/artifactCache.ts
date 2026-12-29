import {
  existsSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { buildMediaStreamUrl } from "../media/index.js";
import {
  ensureDirWithProjectFallback,
  getProjectStateFallbackRoot,
} from "../projects/projectStatePaths.js";

export type ArtifactCacheBucket = "frames" | "previews";

const BUCKET_MAX_BYTES: Record<ArtifactCacheBucket, number> = {
  frames: 128 * 1024 * 1024,
  previews: 256 * 1024 * 1024,
};

export interface WrittenCacheArtifact {
  absPath: string;
  relativePath: string;
  streamUrl: string;
  bytes: number;
}

/**
 * Manages project-local `.cut-cache/frames/` (128 MiB) and `.cut-cache/previews/` (256 MiB)
 * with LRU eviction while pinning recently produced artifacts referenced by active sessions
 * so inline chat images & videos never 404.
 */
export class ArtifactCacheManager {
  private readonly pinnedPaths = new Set<string>();
  private readonly maxPinnedEntries = 512;

  pin(absPath: string): void {
    const norm = resolve(absPath);
    if (this.pinnedPaths.has(norm)) {
      this.pinnedPaths.delete(norm);
    }
    this.pinnedPaths.add(norm);
    while (this.pinnedPaths.size > this.maxPinnedEntries) {
      const oldest = this.pinnedPaths.values().next().value;
      if (!oldest) break;
      this.pinnedPaths.delete(oldest);
    }
  }

  unpin(absPath: string): void {
    this.pinnedPaths.delete(resolve(absPath));
  }

  isPinned(absPath: string): boolean {
    return this.pinnedPaths.has(resolve(absPath));
  }

  getBucketDir(
    projectDir: string,
    bucket: ArtifactCacheBucket,
    projectId?: string,
  ): { dir: string; location: "project" | "cut_home" } {
    const primary = join(projectDir, ".cut-cache", bucket);
    const fallback = projectId
      ? join(getProjectStateFallbackRoot(projectId), "cache", bucket)
      : primary;
    return ensureDirWithProjectFallback(primary, fallback);
  }

  allocateArtifactPath(
    projectId: string,
    projectDir: string,
    bucket: ArtifactCacheBucket,
    filename: string,
  ): { absPath: string; relativePath: string; streamUrl: string } {
    const safeName = filename.replace(/[^a-zA-Z0-9._-]+/g, "_");
    const { dir, location } = this.getBucketDir(projectDir, bucket, projectId);
    const absPath = join(dir, safeName);
    const relativePath = `.cut-cache/${bucket}/${safeName}`;
    const streamUrl =
      location === "cut_home"
        ? `/api/cut/projects/${encodeURIComponent(projectId)}/cache/${bucket}/${encodeURIComponent(safeName)}`
        : buildMediaStreamUrl(projectId, relativePath);
    return {
      absPath,
      relativePath,
      streamUrl,
    };
  }

  writeArtifact(
    projectId: string,
    projectDir: string,
    bucket: ArtifactCacheBucket,
    filename: string,
    data: Buffer | Uint8Array,
  ): WrittenCacheArtifact {
    const allocated = this.allocateArtifactPath(projectId, projectDir, bucket, filename);
    writeFileSync(allocated.absPath, data);
    this.pin(allocated.absPath);
    this.pruneBucket(projectDir, bucket, undefined, projectId);
    return {
      ...allocated,
      bytes: data.byteLength,
    };
  }

  finalizeExternalArtifact(
    projectId: string,
    projectDir: string,
    bucket: ArtifactCacheBucket,
    absPath: string,
    relativePath: string,
  ): WrittenCacheArtifact {
    const bytes = existsSync(absPath) ? statSync(absPath).size : 0;
    this.pin(absPath);
    this.pruneBucket(projectDir, bucket, undefined, projectId);
    const isFallback = resolve(absPath).startsWith(resolve(getProjectStateFallbackRoot(projectId)));
    const safeName = relativePath.split("/").pop() ?? "artifact";
    return {
      absPath,
      relativePath,
      streamUrl: isFallback
        ? `/api/cut/projects/${encodeURIComponent(projectId)}/cache/${bucket}/${encodeURIComponent(safeName)}`
        : buildMediaStreamUrl(projectId, relativePath),
      bytes,
    };
  }

  pruneBucket(
    projectDir: string,
    bucket: ArtifactCacheBucket,
    maxBytesOverride?: number,
    projectId?: string,
  ): number {
    const primaryDir = join(projectDir, ".cut-cache", bucket);
    const fallbackDir = projectId
      ? join(getProjectStateFallbackRoot(projectId), "cache", bucket)
      : null;
    const dir = existsSync(primaryDir)
      ? primaryDir
      : fallbackDir && existsSync(fallbackDir)
        ? fallbackDir
        : primaryDir;
    if (!existsSync(dir)) return 0;

    const maxBytes = maxBytesOverride ?? BUCKET_MAX_BYTES[bucket];
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return 0;
    }

    const stats: Array<{ absPath: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    for (const name of entries) {
      const absPath = resolve(dir, name);
      try {
        const st = statSync(absPath);
        if (!st.isFile()) continue;
        stats.push({ absPath, size: st.size, mtimeMs: st.mtimeMs });
        totalBytes += st.size;
      } catch {
        // ignore concurrent removal
      }
    }

    if (totalBytes <= maxBytes) return 0;

    // Sort oldest first; skip pinned artifacts referenced by active sessions
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let evicted = 0;
    for (const item of stats) {
      if (totalBytes <= maxBytes) break;
      if (this.pinnedPaths.has(item.absPath)) continue;
      try {
        unlinkSync(item.absPath);
        totalBytes -= item.size;
        evicted += 1;
      } catch {
        // ignore
      }
    }
    return evicted;
  }
}
