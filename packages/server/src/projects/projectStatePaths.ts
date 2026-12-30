import { randomBytes } from "node:crypto";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import { FsAccessDeniedError } from "./fsBrowse.js";

const READ_ONLY_ERRNO_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

export function isReadOnlyFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && READ_ONLY_ERRNO_CODES.has(code);
}

export function isDiskFullFsError(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT";
}

export function safeProjectStateKey(projectId: string): string {
  return projectId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function getProjectStateFallbackRoot(projectId: string): string {
  return join(defaultCutHomeDir(), "project-state", safeProjectStateKey(projectId));
}

export function cleanupProjectStateFallback(projectId: string): void {
  const dir = getProjectStateFallbackRoot(projectId);
  try {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // ignore cleanup errors
  }
}

export function isProjectDirWritable(projectDir: string): boolean {
  try {
    accessSync(projectDir, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function atomicWriteFileSync(targetPath: string, data: string | Uint8Array): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, data);
  try {
    renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export function writeWithProjectFallback(
  primaryPath: string,
  fallbackPath: string,
  data: string | Uint8Array,
): { path: string; location: "project" | "cut_home" } {
  try {
    atomicWriteFileSync(primaryPath, data);
    return { path: primaryPath, location: "project" };
  } catch (err) {
    if (!isReadOnlyFsError(err)) {
      throw err;
    }
    atomicWriteFileSync(fallbackPath, data);
    return { path: fallbackPath, location: "cut_home" };
  }
}

export function ensureDirWithProjectFallback(
  primaryDir: string,
  fallbackDir: string,
): { dir: string; location: "project" | "cut_home" } {
  try {
    mkdirSync(primaryDir, { recursive: true });
    accessSync(primaryDir, fsConstants.W_OK);
    return { dir: primaryDir, location: "project" };
  } catch (err) {
    if (!isReadOnlyFsError(err)) {
      throw err;
    }
    mkdirSync(fallbackDir, { recursive: true });
    return { dir: fallbackDir, location: "cut_home" };
  }
}

export function readNewestExistingPath(
  primaryPath: string,
  fallbackPath: string,
): { path: string; location: "project" | "cut_home" } | null {
  const hasPrimary = existsSync(primaryPath);
  const hasFallback = existsSync(fallbackPath);
  if (!hasPrimary && !hasFallback) return null;
  if (hasPrimary && !hasFallback) return { path: primaryPath, location: "project" };
  if (!hasPrimary && hasFallback) return { path: fallbackPath, location: "cut_home" };
  try {
    const pStat = statSync(primaryPath);
    const fStat = statSync(fallbackPath);
    return fStat.mtimeMs > pStat.mtimeMs
      ? { path: fallbackPath, location: "cut_home" }
      : { path: primaryPath, location: "project" };
  } catch {
    return { path: primaryPath, location: "project" };
  }
}

export function readJsonWithProjectFallback<T>(
  primaryPath: string,
  fallbackPath: string,
): { data: T; path: string; location: "project" | "cut_home" } | null {
  const hit = readNewestExistingPath(primaryPath, fallbackPath);
  if (!hit) return null;
  try {
    const data = JSON.parse(readFileSync(hit.path, "utf8")) as T;
    return { data, path: hit.path, location: hit.location };
  } catch {
    return null;
  }
}

export function getReferencesManifestPaths(projectId: string, projectDir: string) {
  return {
    primary: join(projectDir, ".hyperframes", "references.json"),
    fallback: join(getProjectStateFallbackRoot(projectId), "references.json"),
  };
}

export function getReferenceFramesDirs(projectId: string, projectDir: string, refId: string) {
  const safeRef = refId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return {
    primary: join(projectDir, ".cut-cache", "reference-frames", safeRef),
    fallback: join(getProjectStateFallbackRoot(projectId), "cache", "reference-frames", safeRef),
  };
}

export function getReferenceUploadDirs(projectId: string, projectDir: string) {
  return {
    primary: join(projectDir, "assets", "references"),
    fallback: join(getProjectStateFallbackRoot(projectId), "references"),
  };
}

export function getProjectCacheFilePaths(
  projectId: string,
  projectDir: string,
  subpath: string,
) {
  return {
    primary: join(projectDir, ".cut-cache", subpath),
    fallback: join(getProjectStateFallbackRoot(projectId), "cache", subpath),
  };
}

function isInsideRealDir(realRoot: string, realTarget: string): boolean {
  return realTarget.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep);
}

/**
 * Finds a cached artifact by bare filename. Imported projects are untrusted input, so both the
 * bucket directory and the file are resolved through symlinks before being served: a link that
 * leaves the project throws `FsAccessDeniedError` instead of exposing an arbitrary host file.
 */
export function resolveContainedCacheBucketFile(
  projectId: string,
  projectDir: string,
  bucket: "frames" | "previews" | "annotations",
  filename: string,
): string | null {
  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
  const fallbackRoot = getProjectStateFallbackRoot(projectId);
  const candidates = [
    { root: projectDir, file: join(projectDir, ".cut-cache", bucket, filename) },
    { root: fallbackRoot, file: join(fallbackRoot, "cache", bucket, filename) },
  ];
  for (const { root, file } of candidates) {
    const baseDir = dirname(file);
    const resolved = resolve(file);
    if (!resolved.startsWith(resolve(baseDir) + sep)) continue;
    let realRoot: string;
    let realBase: string;
    let realFile: string;
    try {
      if (!statSync(resolved).isFile()) continue;
      realRoot = realpathSync(root);
      realBase = realpathSync(baseDir);
      realFile = realpathSync(resolved);
    } catch {
      continue; // missing or unreadable: try the next location
    }
    if (!isInsideRealDir(realRoot, realBase) || !isInsideRealDir(realBase, realFile)) {
      throw new FsAccessDeniedError("Cache artifact is a link that leaves its cache directory");
    }
    return realFile;
  }
  return null;
}
