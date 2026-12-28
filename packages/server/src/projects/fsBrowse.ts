import type { FsBrowseEntry, FsBrowseResponse } from "@cut/shared";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";

export class FsAccessDeniedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FsAccessDeniedError";
  }
}

export class FsNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FsNotFoundError";
  }
}

export function defaultProjectsDir(): string {
  return process.env.CUT_PROJECTS_DIR || join(defaultCutHomeDir(), "projects");
}

export function getAllowedFsRoots(): string[] {
  const raw = process.env.CUT_FS_ROOTS;
  let candidates: string[];
  if (raw && raw.trim().length > 0) {
    const parts = raw.includes(delimiter) ? raw.split(delimiter) : raw.split(",");
    candidates = parts.map((p) => p.trim()).filter(Boolean);
  } else {
    const projectsDir = defaultProjectsDir();
    mkdirSync(projectsDir, { recursive: true });
    candidates = [homedir(), projectsDir];
  }

  const normalized: string[] = [];
  for (const candidate of candidates) {
    try {
      const real = realpathSync(resolve(candidate));
      if (!normalized.includes(real)) {
        normalized.push(real);
      }
    } catch {
      // Ignore non-existent root
    }
  }
  return normalized;
}

export function isRealPathWithinRoots(realPath: string, roots: readonly string[]): boolean {
  for (const root of roots) {
    if (realPath === root) return true;
    const prefix = root === sep ? sep : root + sep;
    if (realPath.startsWith(prefix)) return true;
  }
  return false;
}

export function resolveContainedRealPath(targetPath: string, roots = getAllowedFsRoots()): string {
  const resolved = resolve(targetPath);
  if (!existsSync(resolved)) {
    throw new FsNotFoundError(`Path does not exist: ${targetPath}`);
  }
  const real = realpathSync(resolved);
  if (!isRealPathWithinRoots(real, roots)) {
    throw new FsAccessDeniedError(`Path is outside allowed filesystem roots: ${targetPath}`);
  }
  return real;
}

export function browseDirectory(requestedPath?: string, rootsOverride?: string[]): FsBrowseResponse {
  const roots = rootsOverride ?? getAllowedFsRoots();
  if (roots.length === 0) {
    throw new FsAccessDeniedError("No allowed filesystem roots are configured or accessible");
  }

  const target = requestedPath && requestedPath.trim().length > 0 ? requestedPath.trim() : roots[0]!;
  const currentPath = resolveContainedRealPath(target, roots);

  const stat = statSync(currentPath);
  if (!stat.isDirectory()) {
    throw new FsNotFoundError(`Not a directory: ${currentPath}`);
  }

  const rawParent = dirname(currentPath);
  let parentPath: string | null = null;
  if (rawParent !== currentPath) {
    try {
      const realParent = realpathSync(rawParent);
      if (isRealPathWithinRoots(realParent, roots)) {
        parentPath = realParent;
      }
    } catch {
      parentPath = null;
    }
  }

  const dirents = readdirSync(currentPath, { withFileTypes: true });
  const entries: FsBrowseEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name === "node_modules" || dirent.name === ".git") continue;
    const fullPath = join(currentPath, dirent.name);
    let realEntryPath: string;
    let isDir = false;
    try {
      realEntryPath = realpathSync(fullPath);
      if (!isRealPathWithinRoots(realEntryPath, roots)) {
        // Symlink escaping allowed roots is never exposed
        continue;
      }
      isDir = statSync(realEntryPath).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) continue;

    let hasIndexHtml = false;
    let hasHyperframesConfig = false;
    try {
      hasIndexHtml = existsSync(join(realEntryPath, "index.html"));
      hasHyperframesConfig = existsSync(join(realEntryPath, "hyperframes.json"));
    } catch {
      // ignore unreadable entry internals
    }

    entries.push({
      name: dirent.name,
      path: realEntryPath,
      isDir: true,
      hasIndexHtml,
      hasHyperframesConfig,
    });
  }

  entries.sort((a, b) => {
    const aIsProject = a.hasIndexHtml || a.hasHyperframesConfig ? 0 : 1;
    const bIsProject = b.hasIndexHtml || b.hasHyperframesConfig ? 0 : 1;
    if (aIsProject !== bIsProject) return aIsProject - bIsProject;
    const aHidden = a.name.startsWith(".") ? 1 : 0;
    const bHidden = b.name.startsWith(".") ? 1 : 0;
    if (aHidden !== bHidden) return aHidden - bHidden;
    return a.name.localeCompare(b.name);
  });

  return {
    currentPath,
    parentPath,
    roots,
    entries,
  };
}
