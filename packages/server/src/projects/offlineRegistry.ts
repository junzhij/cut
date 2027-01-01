import {
  ITEM_TYPE_DIRS,
  type RegistryItem,
  type RegistryManifest,
} from "@cut/core/registry";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const VALID_ITEM_NAME = /^[a-z0-9][a-z0-9-]*$/;

export function resolveOfflineRegistryDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_REGISTRY_DIR) return resolve(process.env.CUT_REGISTRY_DIR);
  return resolve(__dirname, "..", "..", "..", "..", "registry");
}

function isExternalUrl(value: string | undefined): boolean {
  if (!value) return false;
  return /^https?:\/\//i.test(value.trim());
}

/**
 * Strip remote third-party CDN preview URLs so Studio's offline Catalog tab
 * never issues outbound network requests to external HeyGen/CDN hosts.
 */
function sanitizeOfflinePreview(item: RegistryItem): RegistryItem {
  if (!item.preview) return item;
  const video = item.preview.video && !isExternalUrl(item.preview.video) ? item.preview.video : undefined;
  const poster =
    item.preview.poster && !isExternalUrl(item.preview.poster) ? item.preview.poster : undefined;
  if (!video && !poster) {
    const { preview: _dropped, ...rest } = item;
    return rest as RegistryItem;
  }
  return {
    ...item,
    preview: {
      ...(video ? { video } : {}),
      ...(poster ? { poster } : {}),
    },
  };
}

interface CatalogCacheEntry {
  mtimeMs: number;
  items: RegistryItem[];
}

const catalogCache = new Map<string, CatalogCacheEntry>();

function readItemManifest(
  registryDir: string,
  name: string,
  preferredType?: RegistryItem["type"],
): { item: RegistryItem; itemDir: string } | null {
  if (!VALID_ITEM_NAME.test(name)) return null;
  const candidateTypes: RegistryItem["type"][] = preferredType
    ? [preferredType]
    : ["hyperframes:block", "hyperframes:component", "hyperframes:example"];

  for (const type of candidateTypes) {
    const subDir = ITEM_TYPE_DIRS[type];
    if (!subDir) continue;
    const itemDir = join(registryDir, subDir, name);
    const manifestPath = join(itemDir, "registry-item.json");
    if (!existsSync(manifestPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as RegistryItem;
      if (parsed && typeof parsed.name === "string" && Array.isArray(parsed.files)) {
        return { item: sanitizeOfflinePreview(parsed), itemDir };
      }
    } catch {
      // skip malformed manifest
    }
  }
  return null;
}

export function listOfflineRegistryCatalog(overrideDir?: string): RegistryItem[] {
  const registryDir = resolveOfflineRegistryDir(overrideDir);
  const manifestPath = join(registryDir, "registry.json");
  if (!existsSync(manifestPath)) return [];

  let mtimeMs = 0;
  try {
    mtimeMs = statSync(manifestPath).mtimeMs;
  } catch {
    return [];
  }

  const cached = catalogCache.get(registryDir);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.items;
  }

  let manifest: RegistryManifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as RegistryManifest;
  } catch {
    return [];
  }

  const items: RegistryItem[] = [];
  for (const entry of manifest.items ?? []) {
    if (entry.type !== "hyperframes:block" && entry.type !== "hyperframes:component") continue;
    const loaded = readItemManifest(registryDir, entry.name, entry.type);
    if (loaded) items.push(loaded.item);
  }

  catalogCache.set(registryDir, { mtimeMs, items });
  return items;
}

/** The file that holds an item's composition. */
function primaryFileOf(item: RegistryItem): RegistryItem["files"][number] | undefined {
  return (
    item.files.find((f) => f.type === "hyperframes:composition") ??
    item.files.find((f) => normalizeTargetRel(f).endsWith(".html")) ??
    item.files[0]
  );
}

/** An item's manifest and the source of its composition, or null when there is no such item. */
export function readOfflineRegistryItem(
  name: string,
  overrideDir?: string,
): { item: RegistryItem; html: string } | null {
  const loaded = readItemManifest(resolveOfflineRegistryDir(overrideDir), name);
  const primary = loaded && primaryFileOf(loaded.item);
  if (!loaded || !primary) return null;
  const path = resolveSafeChildPath(realpathSync(loaded.itemDir), primary.path, "registry source");
  return existsSync(path) ? { item: loaded.item, html: readFileSync(path, "utf8") } : null;
}

function resolveSafeChildPath(rootRealPath: string, relPath: string, label: string): string {
  if (!relPath || relPath.includes("\0")) {
    throw new Error(`Invalid ${label} path`);
  }
  const clean = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = resolve(rootRealPath, clean);
  if (abs !== rootRealPath && !abs.startsWith(rootRealPath + sep)) {
    throw new Error(`${label} path escapes root directory: ${relPath}`);
  }
  return abs;
}

/** Catalog items may add files only here, never a project's pages, settings or hidden files. */
const TARGET_RE = /^(?:(?:compositions|assets|models|lib)\/.+|TEMPLATE\.md)$/;

function isAllowedTarget(rel: string): boolean {
  return TARGET_RE.test(rel) && rel.split("/").every((part) => part !== "" && !part.startsWith("."));
}

function normalizeTargetRel(file: { path: string; target?: string }): string {
  const raw = (file.target && file.target.trim()) || `compositions/${file.path}`;
  return raw.replace(/\\/g, "/").replace(/^\/+/, "");
}

/** `rel`, or a numbered name beside it when that file exists with other content. */
function freeCopyPath(projectRoot: string, rel: string, html: string): string {
  const ext = extname(rel);
  for (let copy = 1; ; copy++) {
    const candidate = copy === 1 ? rel : `${rel.slice(0, -ext.length)}-${copy}${ext}`;
    const stat = lstatSync(join(projectRoot, candidate), { throwIfNoEntry: false });
    if (!stat) return candidate;
    if (stat.isFile() && readFileSync(join(projectRoot, candidate), "utf8") === html) return candidate;
  }
}

export function installOfflineRegistryBlock(opts: {
  projectDir: string;
  blockName: string;
  registryDir?: string;
  /** Changes the item's page before it is copied. */
  editPage?: (html: string, item: RegistryItem) => string;
}): { written: string[]; block: RegistryItem } {
  const blockName = opts.blockName.trim();
  if (!VALID_ITEM_NAME.test(blockName)) {
    throw new Error(`Invalid registry block name: "${opts.blockName}"`);
  }

  const registryDir = resolveOfflineRegistryDir(opts.registryDir);
  const loadedRoot = readItemManifest(registryDir, blockName);
  if (!loadedRoot) {
    throw new Error(`Registry item "${blockName}" not found in local catalog (${registryDir})`);
  }

  const projectRoot = realpathSync(opts.projectDir);
  const primaryFile = primaryFileOf(loadedRoot.item);
  const source = primaryFile && readOfflineRegistryItem(blockName, registryDir)?.html;
  const edited = source === undefined ? undefined : opts.editPage?.(source, loadedRoot.item);
  const primaryCopy =
    primaryFile && edited !== undefined && edited !== source
      ? { file: primaryFile, html: edited, target: freeCopyPath(projectRoot, normalizeTargetRel(primaryFile), edited) }
      : null;
  const visited = new Set<string>();
  const writtenSet = new Set<string>();

  const installItemRecursive = (name: string) => {
    if (visited.has(name)) return;
    visited.add(name);

    const loaded = name === blockName ? loadedRoot : readItemManifest(registryDir, name);
    if (!loaded) return;

    const deps = (loaded.item as RegistryItem & { registryDependencies?: string[] })
      .registryDependencies;
    if (Array.isArray(deps)) {
      for (const dep of deps) {
        if (typeof dep === "string" && VALID_ITEM_NAME.test(dep)) {
          installItemRecursive(dep);
        }
      }
    }

    const itemRealRoot = realpathSync(loaded.itemDir);
    for (const file of loaded.item.files) {
      const srcAbs = resolveSafeChildPath(itemRealRoot, file.path, "registry source");
      if (!existsSync(srcAbs)) continue;
      const srcReal = realpathSync(srcAbs);
      if (!srcReal.startsWith(itemRealRoot + sep)) {
        throw new Error(`Registry source symlink escapes item directory: ${file.path}`);
      }

      const copy = primaryCopy?.file === file ? primaryCopy : null;
      const targetRel = copy?.target ?? normalizeTargetRel(file);
      if (!isAllowedTarget(targetRel)) {
        throw new Error(`Registry item "${name}" may not write to ${targetRel}`);
      }
      const dstAbs = resolveSafeChildPath(projectRoot, targetRel, "project target");
      // A file that is already there stays as it is: it may hold the person's edits
      if (!lstatSync(dstAbs, { throwIfNoEntry: false })) {
        let nearest = dirname(dstAbs);
        while (!existsSync(nearest)) nearest = dirname(nearest);
        if (!`${realpathSync(nearest)}${sep}`.startsWith(projectRoot + sep)) {
          throw new Error(`Project folder for ${targetRel} is a link that leaves the project`);
        }
        mkdirSync(dirname(dstAbs), { recursive: true });
        if (copy) writeFileSync(dstAbs, copy.html, { flag: "wx" });
        else copyFileSync(srcReal, dstAbs);
      }
      const relPosix = relative(projectRoot, dstAbs).split(sep).join("/");
      writtenSet.add(relPosix);
    }
  };

  installItemRecursive(blockName);

  // Place primary composition HTML file first so Studio mounts it directly
  const primaryTarget = primaryFile
    ? (primaryCopy?.target ?? normalizeTargetRel(primaryFile))
    : null;

  const allWritten = Array.from(writtenSet);
  const ordered =
    primaryTarget && writtenSet.has(primaryTarget)
      ? [primaryTarget, ...allWritten.filter((p) => p !== primaryTarget)]
      : allWritten;

  return {
    written: ordered,
    block: loadedRoot.item,
  };
}
