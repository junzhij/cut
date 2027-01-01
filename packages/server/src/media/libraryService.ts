import {
  inCredentialFolder,
  isCredentialOrToolStatePath,
  isVcsOrSecretPath,
} from "@cut/parsers/private-path";
import type {
  LibraryAppliedImportMode,
  LibraryAssetKind,
  LibraryAuditReport,
  LibraryBatchImportResult,
  LibraryBatchOrganizePatch,
  LibraryBatchOrganizeResult,
  LibraryChangeEvent,
  LibraryFolderRecord,
  LibraryFoldersResponse,
  LibraryImportMode,
  LibraryImportResult,
  LibraryImportTarget,
  LibraryIngestFilesResult,
  LibraryItemRecord,
  LibraryRescanResult,
  LibraryRootRecord,
  LibrarySearchQuery,
  LibrarySearchResponse,
} from "@cut/shared";
import { getMimeType } from "@cut/studio-server";
import { createHash, randomUUID } from "node:crypto";
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import { LibraryRepo, MANAGED_DEFAULT_ROOT_ID, normalizeLibraryTags } from "../db/libraryRepo.js";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import { getAllowedFsRoots, isRealPathWithinRoots } from "../projects/fsBrowse.js";
import type { ProjectService } from "../projects/projectService.js";
import { LibraryProbeService } from "./libraryProbeService.js";
import { syncLibraryMediaManifest } from "./projectMediaManifest.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v", ".avi", ".mxf"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".ico", ".tiff", ".tif"]);
const FONT_EXTS = new Set([".woff2", ".woff", ".ttf", ".otf"]);
const SVG_EXTS = new Set([".svg"]);

const SKIP_SCAN_DIRS = new Set([
  "node_modules",
  ".git",
  ".cut-cache",
  ".hf-versions",
  ".thumbnails",
  ".transcode-cache",
  ".waveform-cache",
  ".hyperframes",
  ".cache",
  "__pycache__",
]);

const MAX_LIBRARY_UPLOAD_BYTES = 512 * 1024 * 1024;
const MAX_SCAN_DEPTH = 10;
const MAX_BATCH_IMPORT_ITEMS = 100;

interface LibraryImportInput {
  itemId: string;
  projectId: string;
  target?: LibraryImportTarget;
  destSubdir?: string;
  filename?: string;
  importMode?: LibraryImportMode;
  roleTag?: string;
  notes?: string;
}

export class LibraryServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LibraryServiceError";
  }
}

export type LibraryChangeListener = (event: LibraryChangeEvent) => void;

export type LibraryReferenceImporter = (opts: {
  projectId: string;
  projectDir: string;
  sourceAbsPath: string;
  filename: string;
  roleTag?: string;
  notes?: string;
  libraryItemId: string;
  importMode?: LibraryImportMode;
}) => Promise<{
  referenceId: string;
  relativePath: string;
  streamUrl: string;
  importMode: LibraryAppliedImportMode;
}>;

export interface GlobalLibraryServiceOptions {
  libraryDir?: string;
  libraryRepo: LibraryRepo;
  projectsRepo: ProjectsRepo;
  projectService: ProjectService;
  onProjectFileMutated?: (projectId: string, projectDir: string, relPath: string) => void;
  allowedMountRoots?: () => string[];
}

export function resolveGlobalLibraryDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_LIBRARY_DIR) return resolve(process.env.CUT_LIBRARY_DIR);
  return join(defaultCutHomeDir(), "library");
}

export function inferLibraryAssetKind(filename: string): LibraryAssetKind | null {
  const ext = extname(filename).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (AUDIO_EXTS.has(ext)) return "audio";
  if (SVG_EXTS.has(ext)) return "svg";
  if (IMAGE_EXTS.has(ext)) return "image";
  if (FONT_EXTS.has(ext)) return "font";
  return null;
}

function sanitizeSegment(raw: string, fallback = "item"): string {
  const cleaned = raw
    .trim()
    .replace(/[/\\:\0<>|"*?]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^\.+/, "")
    .slice(0, 110)
    .trim();
  return cleaned || fallback;
}

function sanitizeFilename(raw: string): string {
  const base = basename(raw.replace(/\\/g, "/"));
  const ext = extname(base).toLowerCase();
  const stem = base.slice(0, base.length - ext.length);
  const safeStem = sanitizeSegment(stem, "asset");
  const safeExt = ext.replace(/[^a-z0-9.]/gi, "").slice(0, 12);
  return `${safeStem}${safeExt}`;
}

function isDisallowedPath(relPath: string): boolean {
  if (!relPath || relPath.includes("\0")) return true;
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const segments = norm.split("/");
  if (segments.some((s) => s === ".." || s === ".")) return true;
  if (isVcsOrSecretPath(norm) || isCredentialOrToolStatePath(norm) || inCredentialFolder(norm)) {
    return true;
  }
  return false;
}

function resolveUniqueDestPath(dir: string, filename: string): { absPath: string; finalName: string } {
  const safe = sanitizeFilename(filename);
  const ext = extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let candidate = join(dir, safe);
  if (!existsSync(candidate)) {
    return { absPath: candidate, finalName: safe };
  }
  for (let i = 2; i < 1000; i++) {
    const nextName = `${stem}-${i}${ext}`;
    candidate = join(dir, nextName);
    if (!existsSync(candidate)) {
      return { absPath: candidate, finalName: nextName };
    }
  }
  const fallbackName = `${stem}-${Date.now()}${ext}`;
  return { absPath: join(dir, fallbackName), finalName: fallbackName };
}

function smartCopyFile(
  srcPath: string,
  destPath: string,
  kind: LibraryAssetKind,
  requestedMode: LibraryImportMode,
): LibraryAppliedImportMode {
  mkdirSync(dirname(destPath), { recursive: true });
  const isMutableText = kind === "svg";

  if (requestedMode === "copy" || isMutableText) {
    copyFileSync(srcPath, destPath);
    return "copy";
  }

  // A real `ln`: the project file and the library file are one file on disk
  if (requestedMode === "hardlink") {
    try {
      linkSync(srcPath, destPath);
      return "hardlink";
    } catch {
      // Another disk or a filesystem without hard links: fall back to a clone or copy
    }
  }

  // Always prefer CoW Reflink on Linux filesystems (btrfs/xfs) — zero extra blocks and mutation-safe!
  try {
    copyFileSync(srcPath, destPath, fsConstants.COPYFILE_FICLONE_FORCE);
    return "reflink";
  } catch {
    // Filesystem doesn't support reflinks or cross-device; continue to fallback
  }

  copyFileSync(srcPath, destPath);
  return "copy";
}

function readInodeKey(absPath: string): { inode: string | null; fileSize: number; mtimeMs: number } {
  const st = statSync(absPath, { bigint: true });
  return {
    inode: `${st.dev.toString()}:${st.ino.toString()}`,
    fileSize: Number(st.size),
    mtimeMs: Math.floor(Number(st.mtimeMs)),
  };
}

function computeFileSha256Limited(absPath: string, maxBytes = 16 * 1024 * 1024): string | null {
  try {
    const st = statSync(absPath);
    if (st.size > maxBytes) return null;
    return createHash("sha256").update(readFileSync(absPath)).digest("hex");
  } catch {
    return null;
  }
}

export class GlobalLibraryService {
  readonly libraryDir: string;
  readonly managedFilesDir: string;
  readonly cacheDir: string;
  readonly repo: LibraryRepo;
  readonly probeService: LibraryProbeService;
  private readonly projectsRepo: ProjectsRepo;
  private readonly projectService: ProjectService;
  private readonly onProjectFileMutated?: (projectId: string, projectDir: string, relPath: string) => void;
  private readonly allowedMountRoots: () => string[];
  private readonly listeners = new Set<LibraryChangeListener>();
  private referenceImporter: LibraryReferenceImporter | null = null;

  constructor(options: GlobalLibraryServiceOptions) {
    this.libraryDir = resolveGlobalLibraryDir(options.libraryDir);
    this.managedFilesDir = join(this.libraryDir, "files");
    this.cacheDir = join(this.libraryDir, ".cache");
    mkdirSync(this.managedFilesDir, { recursive: true });
    mkdirSync(this.cacheDir, { recursive: true });

    this.repo = options.libraryRepo;
    this.projectsRepo = options.projectsRepo;
    this.projectService = options.projectService;
    this.onProjectFileMutated = options.onProjectFileMutated;
    this.allowedMountRoots = options.allowedMountRoots ?? getAllowedFsRoots;
    this.probeService = new LibraryProbeService(this.cacheDir);

    this.repo.ensureManagedRoot(this.managedFilesDir);
  }

  setReferenceImporter(importer: LibraryReferenceImporter): void {
    this.referenceImporter = importer;
  }

  addChangeListener(listener: LibraryChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  notifyExternalRollback(reason: LibraryChangeEvent["reason"] = "items_batch_organized"): void {
    this.emitChange({ reason });
  }

  private emitChange(event: Omit<LibraryChangeEvent, "timestamp">): void {
    const full: LibraryChangeEvent = { ...event, timestamp: Date.now() };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch {
        // ignore listener failure
      }
    }
  }

  resolveItemAbsPath(item: LibraryItemRecord): string {
    const root = this.repo.getRootById(item.rootId);
    if (!root) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${item.rootId}`);
    }
    if (isDisallowedPath(item.relativePath)) {
      throw new LibraryServiceError(403, "PATH_FORBIDDEN", "Invalid library item path");
    }
    const realRoot = realpathSync(root.dir);
    const candidate = resolve(realRoot, item.relativePath);
    if (!candidate.startsWith(realRoot + sep)) {
      throw new LibraryServiceError(403, "PATH_FORBIDDEN", "Library item path escapes root directory");
    }
    if (!existsSync(candidate)) {
      throw new LibraryServiceError(404, "ITEM_FILE_MISSING", `Library file missing on disk: ${item.relativePath}`);
    }
    const realFile = realpathSync(candidate);
    if (!realFile.startsWith(realRoot + sep)) {
      throw new LibraryServiceError(403, "SYMLINK_ESCAPE", "Library item symlink escapes root directory");
    }
    return realFile;
  }

  // ── Roots & Mounting ──

  listRoots(): LibraryRootRecord[] {
    return this.repo.listRoots();
  }

  async mountExternalDirectory(input: {
    dir: string;
    name?: string;
    description?: string;
  }): Promise<{ root: LibraryRootRecord; scan: LibraryRescanResult }> {
    const rawDir = input.dir?.trim();
    if (!rawDir) {
      throw new LibraryServiceError(400, "INVALID_DIR", "Directory path is required");
    }
    const resolvedDir = resolve(rawDir);
    if (!existsSync(resolvedDir)) {
      throw new LibraryServiceError(404, "DIR_NOT_FOUND", `Directory does not exist: ${rawDir}`);
    }
    const realDir = realpathSync(resolvedDir);
    const st = statSync(realDir);
    if (!st.isDirectory()) {
      throw new LibraryServiceError(400, "NOT_A_DIRECTORY", `Not a directory: ${rawDir}`);
    }
    if (realDir === sep) {
      throw new LibraryServiceError(403, "ROOT_FS_FORBIDDEN", "Cannot mount filesystem root '/'");
    }

    const allowedRoots = this.allowedMountRoots();
    if (allowedRoots.length > 0 && !isRealPathWithinRoots(realDir, allowedRoots)) {
      throw new LibraryServiceError(
        403,
        "OUTSIDE_ALLOWED_ROOTS",
        `Directory is outside allowed filesystem roots: ${rawDir}`,
      );
    }

    // Disallow duplicating or nesting with existing library roots
    const existingRoots = this.repo.listRoots();
    for (const root of existingRoots) {
      let existingReal = resolve(root.dir);
      try {
        if (existsSync(root.dir)) existingReal = realpathSync(root.dir);
      } catch {
        // ignore
      }
      if (existingReal === realDir) {
        throw new LibraryServiceError(409, "ROOT_ALREADY_MOUNTED", `Directory is already mounted: ${root.name}`);
      }
      if (realDir.startsWith(existingReal + sep) || existingReal.startsWith(realDir + sep)) {
        throw new LibraryServiceError(
          409,
          "ROOT_NESTED_CONFLICT",
          `Directory overlaps existing library root '${root.name}'`,
        );
      }
    }

    const id = `mount-${randomUUID().slice(0, 10)}`;
    const name = sanitizeSegment(input.name || basename(realDir), "挂载目录");
    const root = this.repo.createRoot({
      id,
      name,
      kind: "mounted",
      dir: realDir,
      description: (input.description ?? "").trim(),
      readOnly: true,
    });

    const scan = await this.rescanRoot(root.id);
    const hydrated = this.repo.getRootById(root.id)!;
    this.emitChange({ reason: "root_mounted", rootId: root.id });
    return { root: hydrated, scan };
  }

  updateRoot(
    rootId: string,
    patch: { name?: string; description?: string },
  ): LibraryRootRecord {
    const existing = this.repo.getRootById(rootId);
    if (!existing) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${rootId}`);
    }
    const nextName = patch.name !== undefined ? sanitizeSegment(patch.name, existing.name) : undefined;
    const updated = this.repo.updateRoot(rootId, {
      name: nextName,
      description: patch.description !== undefined ? patch.description.trim() : undefined,
    })!;
    this.emitChange({ reason: "root_updated", rootId });
    return updated;
  }

  unmountRoot(rootId: string): { ok: true; rootId: string } {
    const existing = this.repo.getRootById(rootId);
    if (!existing) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${rootId}`);
    }
    if (existing.kind === "managed") {
      throw new LibraryServiceError(400, "CANNOT_UNMOUNT_MANAGED", "Cannot unmount the managed default library root");
    }
    const items = this.repo.listItemsByRoot(rootId);
    for (const item of items) {
      this.probeService.clearItemCache(item.id);
    }
    // Strictly SQLite-only removal: NEVER deletes user's external files on disk!
    this.repo.deleteRoot(rootId);
    this.emitChange({ reason: "root_unmounted", rootId });
    return { ok: true, rootId };
  }

  async rescanRoot(rootId: string): Promise<LibraryRescanResult> {
    const root = this.repo.getRootById(rootId);
    if (!root) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${rootId}`);
    }
    if (!existsSync(root.dir)) {
      throw new LibraryServiceError(404, "ROOT_DIR_MISSING", `Root directory does not exist on disk: ${root.dir}`);
    }

    const realRoot = realpathSync(root.dir);
    const existingItems = this.repo.listItemsByRoot(rootId);
    const existingByPath = new Map<string, LibraryItemRecord>();
    const existingByInodeSize = new Map<string, LibraryItemRecord[]>();
    for (const item of existingItems) {
      existingByPath.set(item.relativePath, item);
      if (item.inode) {
        const key = `${item.inode}:${item.fileSize}`;
        const list = existingByInodeSize.get(key) ?? [];
        list.push(item);
        existingByInodeSize.set(key, list);
      }
    }

    let foldersAdded = 0;
    const ensureFolderPath = (relDir: string): string | null => {
      const clean = relDir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
      if (!clean || clean === ".") return null;
      const existing = this.repo.getFolderByRelativePath(rootId, clean);
      if (existing) return existing.id;
      const segments = clean.split("/");
      let parentId: string | null = null;
      let acc = "";
      for (const seg of segments) {
        acc = acc ? `${acc}/${seg}` : seg;
        const found = this.repo.getFolderByRelativePath(rootId, acc);
        if (found) {
          parentId = found.id;
        } else {
          const created = this.repo.createFolder({
            id: `fld-${randomUUID().slice(0, 10)}`,
            rootId,
            parentId,
            name: seg,
            relativePath: acc,
          });
          parentId = created.id;
          foldersAdded += 1;
        }
      }
      return parentId;
    };

    const discoveredFiles: Array<{
      absPath: string;
      relPath: string;
      relDir: string;
      filename: string;
      kind: LibraryAssetKind;
      inode: string | null;
      fileSize: number;
      mtimeMs: number;
    }> = [];

    const walk = (absDir: string, relDir: string, depth: number) => {
      if (depth > MAX_SCAN_DEPTH) return;
      let dirents;
      try {
        dirents = readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const dirent of dirents) {
        const name = dirent.name;
        if (name.startsWith(".") || SKIP_SCAN_DIRS.has(name)) continue;
        const relPath = relDir ? `${relDir}/${name}` : name;
        if (isDisallowedPath(relPath)) continue;

        const fullPath = join(absDir, name);
        let realTarget: string;
        try {
          realTarget = realpathSync(fullPath);
          if (!realTarget.startsWith(realRoot + sep)) continue;
        } catch {
          continue;
        }

        let st;
        try {
          st = statSync(realTarget);
        } catch {
          continue;
        }

        if (st.isDirectory()) {
          ensureFolderPath(relPath);
          walk(realTarget, relPath, depth + 1);
          continue;
        }
        if (!st.isFile()) continue;

        const kind = inferLibraryAssetKind(name);
        if (!kind) continue;

        const fp = readInodeKey(realTarget);
        discoveredFiles.push({
          absPath: realTarget,
          relPath,
          relDir,
          filename: name,
          kind,
          inode: fp.inode,
          fileSize: fp.fileSize,
          mtimeMs: fp.mtimeMs,
        });
      }
    };

    walk(realRoot, "", 0);

    const seenItemIds = new Set<string>();
    const newlyDiscovered: typeof discoveredFiles = [];
    let updated = 0;
    let healed = 0;
    let added = 0;

    // Pass 1: exact relativePath match
    for (const file of discoveredFiles) {
      const existing = existingByPath.get(file.relPath);
      if (!existing) {
        newlyDiscovered.push(file);
        continue;
      }
      seenItemIds.add(existing.id);
      const folderId = ensureFolderPath(file.relDir);
      const changed =
        existing.mtimeMs !== file.mtimeMs ||
        existing.fileSize !== file.fileSize ||
        existing.status !== "ready" ||
        existing.folderId !== folderId;

      if (changed) {
        const probed =
          existing.mtimeMs !== file.mtimeMs || existing.fileSize !== file.fileSize || existing.duration === null
            ? await this.probeService.probeMediaFile(file.absPath, existing.kind)
            : null;
        this.repo.updateItem(existing.id, {
          folderId,
          fileSize: file.fileSize,
          mtimeMs: file.mtimeMs,
          inode: file.inode,
          status: "ready",
          ...(probed ?? {}),
        });
        updated += 1;
      }
    }

    // Pass 2: inode+size auto-heal for moved/renamed files on mounted roots (preserving user descriptions & tags!)
    for (const file of newlyDiscovered) {
      const folderId = ensureFolderPath(file.relDir);
      let healedItem: LibraryItemRecord | null = null;
      if (file.inode) {
        const candidates = (existingByInodeSize.get(`${file.inode}:${file.fileSize}`) ?? []).filter(
          (c) => !seenItemIds.has(c.id),
        );
        if (candidates.length === 1) {
          healedItem = candidates[0]!;
        }
      }

      if (healedItem) {
        seenItemIds.add(healedItem.id);
        this.repo.updateItem(healedItem.id, {
          folderId,
          relativePath: file.relPath,
          filename: file.filename,
          mtimeMs: file.mtimeMs,
          status: "ready",
        });
        healed += 1;
        continue;
      }

      const probed = await this.probeService.probeMediaFile(file.absPath, file.kind);
      const stem = file.filename.slice(0, file.filename.length - extname(file.filename).length) || file.filename;
      this.repo.createItem({
        id: `lib-${randomUUID().slice(0, 12)}`,
        rootId,
        folderId,
        relativePath: file.relPath,
        filename: file.filename,
        title: stem,
        kind: file.kind,
        mimeType: getMimeType(file.filename),
        fileSize: file.fileSize,
        mtimeMs: file.mtimeMs,
        inode: file.inode,
        sha256: computeFileSha256Limited(file.absPath),
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        hasAudio: probed.hasAudio,
        codec: probed.codec,
        status: "ready",
      });
      added += 1;
    }

    // Pass 3: mark missing files without deleting user descriptions/tags
    let missing = 0;
    for (const item of existingItems) {
      if (seenItemIds.has(item.id)) continue;
      if (item.status !== "missing") {
        this.repo.updateItem(item.id, { status: "missing" });
      }
      missing += 1;
    }

    const scannedAt = Date.now();
    this.repo.updateRoot(rootId, { lastScannedAt: scannedAt });
    this.emitChange({ reason: "root_rescanned", rootId });

    return {
      rootId,
      added,
      updated,
      healed,
      missing,
      foldersAdded,
      scannedAt,
    };
  }

  // ── Folders ──

  listFoldersResponse(options: { rootId?: string; parentId?: string | null; includeEmpty?: boolean } = {}): LibraryFoldersResponse {
    const roots = options.rootId
      ? [this.repo.getRootById(options.rootId)].filter((r): r is LibraryRootRecord => Boolean(r))
      : this.repo.listRoots();
    const folders = this.repo.listFolders({
      rootId: options.rootId,
      parentId: options.parentId,
    });
    const tree = this.repo.buildFolderTree(options.rootId, options.includeEmpty ?? true);
    return { roots, folders, tree };
  }

  createFolder(input: {
    rootId?: string;
    parentId?: string | null;
    name: string;
    description?: string;
    notes?: string;
    color?: string | null;
  }): LibraryFolderRecord {
    const rootId = input.rootId || MANAGED_DEFAULT_ROOT_ID;
    const root = this.repo.getRootById(rootId);
    if (!root) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${rootId}`);
    }
    if (root.readOnly || root.kind === "mounted") {
      throw new LibraryServiceError(403, "ROOT_READ_ONLY", "Cannot create folders inside a read-only mounted root");
    }

    let parent: LibraryFolderRecord | null = null;
    if (input.parentId) {
      parent = this.repo.getFolderById(input.parentId);
      if (!parent || parent.rootId !== rootId) {
        throw new LibraryServiceError(404, "PARENT_FOLDER_NOT_FOUND", "Parent folder not found in target root");
      }
    }

    const name = sanitizeSegment(input.name, "");
    if (!name) {
      throw new LibraryServiceError(400, "INVALID_FOLDER_NAME", "Folder name must be non-empty");
    }

    const relativePath = parent ? `${parent.relativePath}/${name}` : name;
    if (this.repo.getFolderByRelativePath(rootId, relativePath)) {
      throw new LibraryServiceError(409, "FOLDER_EXISTS", `Folder already exists: ${relativePath}`);
    }

    const absDir = join(root.dir, relativePath);
    mkdirSync(absDir, { recursive: true });

    const created = this.repo.createFolder({
      id: `fld-${randomUUID().slice(0, 10)}`,
      rootId,
      parentId: parent?.id ?? null,
      name,
      relativePath,
      description: (input.description ?? "").trim(),
      notes: (input.notes ?? "").trim(),
      color: input.color?.trim() || null,
    });
    this.emitChange({ reason: "folder_created", rootId, folderId: created.id });
    return created;
  }

  updateFolder(
    folderId: string,
    patch: {
      name?: string;
      parentId?: string | null;
      description?: string;
      notes?: string;
      color?: string | null;
    },
  ): LibraryFolderRecord {
    const existing = this.repo.getFolderById(folderId);
    if (!existing) {
      throw new LibraryServiceError(404, "FOLDER_NOT_FOUND", `Folder not found: ${folderId}`);
    }
    const root = this.repo.getRootById(existing.rootId)!;

    const wantsRenameOrMove =
      (patch.name !== undefined && sanitizeSegment(patch.name, existing.name) !== existing.name) ||
      (patch.parentId !== undefined && patch.parentId !== existing.parentId);

    if (wantsRenameOrMove && (root.readOnly || root.kind === "mounted")) {
      throw new LibraryServiceError(
        403,
        "ROOT_READ_ONLY",
        "Mounted folders are read-only on disk; you can edit their description, notes, and color, but not rename or move them.",
      );
    }

    let nextName = existing.name;
    let nextParentId = existing.parentId;
    let nextRelPath = existing.relativePath;

    if (wantsRenameOrMove) {
      if (patch.name !== undefined) {
        nextName = sanitizeSegment(patch.name, existing.name);
      }
      if (patch.parentId !== undefined) {
        if (patch.parentId === null || patch.parentId === "") {
          nextParentId = null;
        } else {
          if (patch.parentId === folderId) {
            throw new LibraryServiceError(400, "INVALID_FOLDER_MOVE", "Cannot move a folder into itself");
          }
          const descendants = this.repo.getDescendantFolderIds(folderId);
          if (descendants.includes(patch.parentId)) {
            throw new LibraryServiceError(400, "INVALID_FOLDER_MOVE", "Cannot move a folder into its own descendant");
          }
          const targetParent = this.repo.getFolderById(patch.parentId);
          if (!targetParent || targetParent.rootId !== existing.rootId) {
            throw new LibraryServiceError(404, "PARENT_FOLDER_NOT_FOUND", "Target parent folder not found in same root");
          }
          nextParentId = targetParent.id;
        }
      }

      const parentFolder = nextParentId ? this.repo.getFolderById(nextParentId) : null;
      nextRelPath = parentFolder ? `${parentFolder.relativePath}/${nextName}` : nextName;

      if (nextRelPath !== existing.relativePath) {
        if (this.repo.getFolderByRelativePath(existing.rootId, nextRelPath)) {
          throw new LibraryServiceError(409, "FOLDER_EXISTS", `Destination folder already exists: ${nextRelPath}`);
        }
        const oldAbs = join(root.dir, existing.relativePath);
        const newAbs = join(root.dir, nextRelPath);
        mkdirSync(dirname(newAbs), { recursive: true });
        if (existsSync(oldAbs)) {
          renameSync(oldAbs, newAbs);
        } else {
          mkdirSync(newAbs, { recursive: true });
        }
        this.repo.rewriteFolderSubtreePaths(existing.rootId, existing.relativePath, nextRelPath);
      }
    }

    const updated = this.repo.updateFolder(folderId, {
      name: nextName,
      parentId: nextParentId,
      relativePath: nextRelPath,
      description: patch.description !== undefined ? patch.description.trim() : undefined,
      notes: patch.notes !== undefined ? patch.notes.trim() : undefined,
      color: patch.color !== undefined ? (patch.color ? patch.color.trim() : null) : undefined,
    })!;
    this.emitChange({ reason: "folder_updated", rootId: existing.rootId, folderId });
    return updated;
  }

  deleteManagedFolder(folderId: string): { ok: true; deletedItemCount: number } {
    const existing = this.repo.getFolderById(folderId);
    if (!existing) {
      throw new LibraryServiceError(404, "FOLDER_NOT_FOUND", `Folder not found: ${folderId}`);
    }
    const root = this.repo.getRootById(existing.rootId)!;
    if (root.readOnly || root.kind === "mounted") {
      throw new LibraryServiceError(403, "ROOT_READ_ONLY", "Cannot delete folders inside a read-only mounted root");
    }

    const absDir = resolve(root.dir, existing.relativePath);
    const realRoot = realpathSync(root.dir);
    if (absDir.startsWith(realRoot + sep) && existsSync(absDir)) {
      rmSync(absDir, { recursive: true, force: true });
    }
    const deletedIds = this.repo.deleteFolder(folderId);
    for (const id of deletedIds) {
      this.probeService.clearItemCache(id);
    }
    this.emitChange({ reason: "folder_deleted", rootId: existing.rootId, folderId });
    return { ok: true, deletedItemCount: deletedIds.length };
  }

  /**
   * Zero-Physical-Delete safe empty folder rollback: removes a newly created managed folder
   * ONLY if it contains 0 indexed items, 0 child folders, and 0 files on disk.
   */
  deleteEmptyManagedFolderIfSafe(folderId: string): boolean {
    const existing = this.repo.getFolderById(folderId);
    if (!existing) return false;
    const root = this.repo.getRootById(existing.rootId);
    if (!root || root.readOnly || root.kind === "mounted") return false;
    if (this.repo.getDescendantFolderIds(folderId).length > 1) return false;
    const itemsInFolder = this.repo.searchItems({
      rootId: existing.rootId,
      folderId,
      recursive: true,
      limit: 1,
    });
    if (itemsInFolder.total > 0) return false;

    const absDir = resolve(root.dir, existing.relativePath);
    const realRoot = realpathSync(root.dir);
    if (absDir.startsWith(realRoot + sep) && existsSync(absDir)) {
      const diskEntries = readdirSync(absDir);
      if (diskEntries.length > 0) return false;
      try {
        rmdirSync(absDir);
      } catch {
        return false;
      }
    }
    this.repo.deleteFolder(folderId);
    this.emitChange({ reason: "folder_deleted", rootId: existing.rootId, folderId });
    return true;
  }

  // ── Items ──

  searchItems(query: LibrarySearchQuery = {}): LibrarySearchResponse {
    return this.repo.searchItems(query);
  }

  getItem(itemId: string): LibraryItemRecord {
    const item = this.repo.getItemById(itemId, true);
    if (!item) {
      throw new LibraryServiceError(404, "ITEM_NOT_FOUND", `Library item not found: ${itemId}`);
    }
    return item;
  }

  async uploadFiles(input: {
    files: File[];
    folderId?: string | null;
    rootId?: string;
    description?: string;
    tags?: string[];
    kindOverride?: LibraryAssetKind;
  }): Promise<{ items: LibraryItemRecord[]; skipped: Array<{ filename: string; reason: string }> }> {
    const rootId = input.rootId || MANAGED_DEFAULT_ROOT_ID;
    const root = this.repo.getRootById(rootId);
    if (!root) {
      throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${rootId}`);
    }
    if (root.readOnly || root.kind === "mounted") {
      throw new LibraryServiceError(403, "ROOT_READ_ONLY", "Cannot upload files into a read-only mounted root");
    }

    let folder: LibraryFolderRecord | null = null;
    if (input.folderId) {
      folder = this.repo.getFolderById(input.folderId);
      if (!folder || folder.rootId !== rootId) {
        throw new LibraryServiceError(404, "FOLDER_NOT_FOUND", "Target folder not found in managed root");
      }
    }

    const destDir = folder ? join(root.dir, folder.relativePath) : root.dir;
    mkdirSync(destDir, { recursive: true });

    const created: LibraryItemRecord[] = [];
    const skipped: Array<{ filename: string; reason: string }> = [];

    for (const file of input.files) {
      if (file.size > MAX_LIBRARY_UPLOAD_BYTES) {
        skipped.push({ filename: file.name, reason: "Exceeds 512 MiB limit" });
        continue;
      }
      const detectedKind = input.kindOverride ?? inferLibraryAssetKind(file.name);
      if (!detectedKind) {
        skipped.push({ filename: file.name, reason: "Unsupported media/font/SVG file extension" });
        continue;
      }

      const { absPath, finalName } = resolveUniqueDestPath(destDir, file.name);
      const buf = Buffer.from(await file.arrayBuffer());
      writeFileSync(absPath, buf);

      const relPath = folder ? `${folder.relativePath}/${finalName}` : finalName;
      const fp = readInodeKey(absPath);
      const probed = await this.probeService.probeMediaFile(absPath, detectedKind);
      const stem = finalName.slice(0, finalName.length - extname(finalName).length) || finalName;

      const item = this.repo.createItem({
        id: `lib-${randomUUID().slice(0, 12)}`,
        rootId,
        folderId: folder?.id ?? null,
        relativePath: relPath,
        filename: finalName,
        title: stem,
        description: (input.description ?? "").trim(),
        tags: normalizeLibraryTags(input.tags),
        kind: detectedKind,
        mimeType: getMimeType(finalName),
        fileSize: fp.fileSize,
        mtimeMs: fp.mtimeMs,
        inode: fp.inode,
        sha256: computeFileSha256Limited(absPath),
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        hasAudio: probed.hasAudio,
        codec: probed.codec,
        status: "ready",
      });
      created.push(item);
      this.emitChange({ reason: "item_created", rootId, folderId: folder?.id ?? null, itemId: item.id });
    }

    return { items: created, skipped };
  }

  updateItem(
    itemId: string,
    patch: {
      title?: string;
      description?: string;
      tags?: string[];
      addTags?: string[];
      removeTags?: string[];
      notes?: string;
      defaultRoleTag?: string;
      kind?: LibraryAssetKind;
      folderId?: string | null;
    },
  ): LibraryItemRecord {
    const existing = this.repo.getItemById(itemId, true);
    if (!existing) {
      throw new LibraryServiceError(404, "ITEM_NOT_FOUND", `Library item not found: ${itemId}`);
    }
    const root = this.repo.getRootById(existing.rootId)!;

    let nextFolderId = existing.folderId;
    let nextRelPath = existing.relativePath;
    let nextFilename = existing.filename;

    const normalizedTargetFolderId =
      patch.folderId === undefined
        ? undefined
        : patch.folderId === null || patch.folderId.trim() === "" || patch.folderId.trim() === "__root__"
          ? null
          : patch.folderId.trim();

    if (normalizedTargetFolderId !== undefined && normalizedTargetFolderId !== existing.folderId) {
      if (root.readOnly || root.kind === "mounted") {
        throw new LibraryServiceError(
          403,
          "ROOT_READ_ONLY",
          "Cannot move files inside a read-only mounted root; metadata (title/description/tags/notes) is still editable.",
        );
      }

      let destFolder: LibraryFolderRecord | null = null;
      if (normalizedTargetFolderId !== null) {
        destFolder = this.repo.getFolderById(normalizedTargetFolderId);
        if (!destFolder || destFolder.rootId !== existing.rootId) {
          throw new LibraryServiceError(404, "FOLDER_NOT_FOUND", "Target folder not found in managed root");
        }
      }

      const oldAbs = resolve(root.dir, existing.relativePath);
      const destDir = destFolder ? join(root.dir, destFolder.relativePath) : root.dir;
      mkdirSync(destDir, { recursive: true });
      const { absPath: newAbs, finalName } = resolveUniqueDestPath(destDir, existing.filename);
      if (existsSync(oldAbs)) {
        renameSync(oldAbs, newAbs);
      }
      nextFolderId = destFolder?.id ?? null;
      nextFilename = finalName;
      nextRelPath = destFolder ? `${destFolder.relativePath}/${finalName}` : finalName;
    }

    let nextTags = existing.tags;
    if (patch.tags !== undefined) {
      nextTags = normalizeLibraryTags(patch.tags);
    } else {
      if (patch.addTags && patch.addTags.length > 0) {
        nextTags = normalizeLibraryTags([...nextTags, ...patch.addTags]);
      }
      if (patch.removeTags && patch.removeTags.length > 0) {
        const removeSet = new Set(patch.removeTags.map((t) => t.trim().toLowerCase()));
        nextTags = nextTags.filter((t) => !removeSet.has(t.toLowerCase()));
      }
    }

    const updated = this.repo.updateItem(itemId, {
      folderId: nextFolderId,
      relativePath: nextRelPath,
      filename: nextFilename,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : undefined,
      description: patch.description !== undefined ? patch.description.trim() : undefined,
      tags: nextTags,
      notes: patch.notes !== undefined ? patch.notes.trim() : undefined,
      defaultRoleTag: patch.defaultRoleTag !== undefined ? patch.defaultRoleTag.trim() : undefined,
      kind: patch.kind,
    })!;

    this.emitChange({
      reason: "item_updated",
      rootId: existing.rootId,
      folderId: updated.folderId,
      itemId,
    });
    return updated;
  }

  deleteManagedItem(itemId: string): { ok: true; itemId: string } {
    const existing = this.repo.getItemById(itemId);
    if (!existing) {
      throw new LibraryServiceError(404, "ITEM_NOT_FOUND", `Library item not found: ${itemId}`);
    }
    const root = this.repo.getRootById(existing.rootId)!;
    if (root.readOnly || root.kind === "mounted") {
      throw new LibraryServiceError(
        403,
        "ROOT_READ_ONLY",
        "Cannot delete individual files from a read-only mounted directory. Unmount the directory to remove its index.",
      );
    }

    const absFile = resolve(root.dir, existing.relativePath);
    const realRoot = realpathSync(root.dir);
    if (absFile.startsWith(realRoot + sep) && existsSync(absFile)) {
      rmSync(absFile, { force: true });
    }
    this.probeService.clearItemCache(itemId);
    this.repo.deleteItem(itemId);
    this.emitChange({
      reason: "item_deleted",
      rootId: existing.rootId,
      folderId: existing.folderId,
      itemId,
    });
    return { ok: true, itemId };
  }

  // ── Library <-> Project Bidirectional Flow ──

  /** Links many library items into one project (hard links by default). One bad item never stops the rest. */
  async importManyToProject(input: {
    itemIds: string[];
    projectId: string;
    target?: LibraryImportTarget;
    destSubdir?: string;
    importMode?: LibraryImportMode;
    roleTag?: string;
    notes?: string;
  }): Promise<LibraryBatchImportResult> {
    const itemIds = [...new Set(input.itemIds.map((id) => id.trim()).filter(Boolean))];
    if (itemIds.length === 0) {
      throw new LibraryServiceError(400, "EMPTY_ITEMS", "itemIds must contain at least 1 library item ID");
    }
    if (itemIds.length > MAX_BATCH_IMPORT_ITEMS) {
      throw new LibraryServiceError(
        400,
        "TOO_MANY_ITEMS",
        `Maximum ${MAX_BATCH_IMPORT_ITEMS} items per batch import`,
      );
    }
    const project = this.projectsRepo.getById(input.projectId);
    if (!project || !existsSync(project.dir)) {
      throw new LibraryServiceError(404, "PROJECT_NOT_FOUND", `Project not found: ${input.projectId}`);
    }

    const target: LibraryImportTarget = input.target ?? "asset";
    const imported: LibraryBatchImportResult["imported"] = [];
    const failed: LibraryBatchImportResult["failed"] = [];
    for (const itemId of itemIds) {
      try {
        const res = await this.importOne({
          itemId,
          projectId: project.id,
          target,
          destSubdir: input.destSubdir,
          importMode: input.importMode ?? "hardlink",
          roleTag: input.roleTag,
          notes: input.notes,
        });
        imported.push({
          itemId,
          title: res.item.title,
          kind: res.item.kind,
          projectRelativePath: res.projectRelativePath,
          importMode: res.importMode,
          ...(res.referenceId ? { referenceId: res.referenceId } : {}),
        });
      } catch (err) {
        failed.push({ itemId, error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (imported.length > 0) syncLibraryMediaManifest(this.repo, project.id, project.dir);
    return { ok: imported.length > 0, projectId: project.id, target, imported, failed };
  }

  async importToProject(input: LibraryImportInput): Promise<LibraryImportResult> {
    const result = await this.importOne(input);
    const project = this.projectsRepo.getById(result.projectId);
    if (project) syncLibraryMediaManifest(this.repo, project.id, project.dir);
    return result;
  }

  private async importOne(input: LibraryImportInput): Promise<LibraryImportResult> {
    const item = this.getItem(input.itemId);
    const project = this.projectsRepo.getById(input.projectId);
    if (!project || !existsSync(project.dir)) {
      throw new LibraryServiceError(404, "PROJECT_NOT_FOUND", `Project not found: ${input.projectId}`);
    }
    const srcAbs = this.resolveItemAbsPath(item);
    const target: LibraryImportTarget = input.target ?? "asset";

    if (target === "reference") {
      if (item.kind !== "video" && item.kind !== "reference") {
        throw new LibraryServiceError(
          400,
          "INVALID_REFERENCE_KIND",
          "Only video or reference items can be imported as a project reference video",
        );
      }

      if (this.referenceImporter) {
        const refRes = await this.referenceImporter({
          projectId: project.id,
          projectDir: project.dir,
          sourceAbsPath: srcAbs,
          filename: input.filename?.trim() || item.filename,
          roleTag: input.roleTag ?? (item.defaultRoleTag || undefined),
          notes: input.notes ?? (item.description || item.notes || undefined),
          libraryItemId: item.id,
          importMode: input.importMode,
        });
        this.repo.recordProjectLink({
          id: `lnk-${randomUUID().slice(0, 10)}`,
          libraryItemId: item.id,
          projectId: project.id,
          targetKind: "reference",
          projectRelativePath: refRes.relativePath,
          referenceId: refRes.referenceId,
          importMode: refRes.importMode,
        });
        this.emitChange({ reason: "item_imported", itemId: item.id, projectId: project.id });
        return {
          ok: true,
          libraryItemId: item.id,
          projectId: project.id,
          target: "reference",
          projectRelativePath: refRes.relativePath,
          streamUrl: refRes.streamUrl,
          importMode: refRes.importMode,
          referenceId: refRes.referenceId,
          item: this.getItem(item.id),
        };
      }

      // Fallback path before Phase 4 wires multi-ref importer directly
      const fileBuf = readFileSync(srcAbs);
      const fakeFile = new File([fileBuf], input.filename?.trim() || item.filename, {
        type: item.mimeType,
      });
      const saved = await this.projectService.saveReferenceUpload(project.id, fakeFile);
      const streamUrl = `/api/cut/projects/${encodeURIComponent(project.id)}/media-stream/${saved.relativePath
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
      this.repo.recordProjectLink({
        id: `lnk-${randomUUID().slice(0, 10)}`,
        libraryItemId: item.id,
        projectId: project.id,
        targetKind: "reference",
        projectRelativePath: saved.relativePath,
        referenceId: null,
        importMode: "copy",
      });
      this.onProjectFileMutated?.(project.id, project.dir, saved.relativePath);
      this.emitChange({ reason: "item_imported", itemId: item.id, projectId: project.id });
      return {
        ok: true,
        libraryItemId: item.id,
        projectId: project.id,
        target: "reference",
        projectRelativePath: saved.relativePath,
        streamUrl,
        importMode: "copy",
        item: this.getItem(item.id),
      };
    }

    // Target: project assets/
    const cleanSubdir = (input.destSubdir ?? "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^assets\/?/i, "");
    if (cleanSubdir && isDisallowedPath(cleanSubdir)) {
      throw new LibraryServiceError(400, "INVALID_SUBDIR", `Invalid destination subdirectory: ${input.destSubdir}`);
    }

    const realProjectDir = realpathSync(project.dir);
    const destDir = cleanSubdir
      ? resolve(realProjectDir, "assets", cleanSubdir)
      : resolve(realProjectDir, "assets");
    if (!destDir.startsWith(realProjectDir + sep)) {
      throw new LibraryServiceError(403, "PATH_FORBIDDEN", "Destination escapes project directory");
    }

    let appliedMode: LibraryAppliedImportMode;
    let finalAbsPath: string;
    try {
      mkdirSync(destDir, { recursive: true });
      const unique = resolveUniqueDestPath(destDir, input.filename?.trim() || item.filename);
      finalAbsPath = unique.absPath;
      appliedMode = smartCopyFile(srcAbs, finalAbsPath, item.kind, input.importMode ?? "smart");
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
        throw new LibraryServiceError(
          403,
          "PROJECT_READ_ONLY",
          "Project directory is read-only; cannot write into assets/. You can still import videos as a Reference Video.",
        );
      }
      throw err;
    }

    const projectRelativePath = relative(realProjectDir, finalAbsPath).split("\\").join("/");
    this.repo.recordProjectLink({
      id: `lnk-${randomUUID().slice(0, 10)}`,
      libraryItemId: item.id,
      projectId: project.id,
      targetKind: "asset",
      projectRelativePath,
      referenceId: null,
      importMode: appliedMode,
    });
    this.onProjectFileMutated?.(project.id, project.dir, projectRelativePath);
    this.emitChange({ reason: "item_imported", itemId: item.id, projectId: project.id });

    const encodedRel = projectRelativePath.split("/").map(encodeURIComponent).join("/");
    return {
      ok: true,
      libraryItemId: item.id,
      projectId: project.id,
      target: "asset",
      projectRelativePath,
      streamUrl: `/api/cut/projects/${encodeURIComponent(project.id)}/media-stream/${encodedRel}`,
      importMode: appliedMode,
      item: this.getItem(item.id),
    };
  }

  async saveFromProject(input: {
    projectId: string;
    projectPath: string;
    folderId?: string | null;
    title?: string;
    description?: string;
    tags?: string[];
    notes?: string;
    kind?: LibraryAssetKind;
  }): Promise<LibraryItemRecord> {
    const project = this.projectsRepo.getById(input.projectId);
    if (!project || !existsSync(project.dir)) {
      throw new LibraryServiceError(404, "PROJECT_NOT_FOUND", `Project not found: ${input.projectId}`);
    }
    const cleanRel = input.projectPath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanRel || isDisallowedPath(cleanRel)) {
      throw new LibraryServiceError(403, "PATH_FORBIDDEN", "Invalid or private project path");
    }

    const realProjectDir = realpathSync(project.dir);
    const candidate = resolve(realProjectDir, cleanRel);
    if (!candidate.startsWith(realProjectDir + sep) || !existsSync(candidate)) {
      throw new LibraryServiceError(404, "PROJECT_FILE_NOT_FOUND", `File not found in project: ${cleanRel}`);
    }
    const realSrc = realpathSync(candidate);
    if (!realSrc.startsWith(realProjectDir + sep) || !statSync(realSrc).isFile()) {
      throw new LibraryServiceError(403, "SYMLINK_ESCAPE", "File escapes project directory");
    }

    const detectedKind = input.kind ?? inferLibraryAssetKind(basename(realSrc));
    if (!detectedKind) {
      throw new LibraryServiceError(
        400,
        "UNSUPPORTED_KIND",
        `Unsupported file extension for Global Library: ${basename(realSrc)}`,
      );
    }

    const root = this.repo.getRootById(MANAGED_DEFAULT_ROOT_ID)!;
    let folder: LibraryFolderRecord | null = null;
    if (input.folderId) {
      folder = this.repo.getFolderById(input.folderId);
      if (!folder || folder.rootId !== root.id) {
        throw new LibraryServiceError(404, "FOLDER_NOT_FOUND", "Target folder not found in managed library");
      }
    }

    const destDir = folder ? join(root.dir, folder.relativePath) : root.dir;
    mkdirSync(destDir, { recursive: true });
    const { absPath: destAbs, finalName } = resolveUniqueDestPath(destDir, basename(realSrc));
    smartCopyFile(realSrc, destAbs, detectedKind, "smart");

    const relPath = folder ? `${folder.relativePath}/${finalName}` : finalName;
    const fp = readInodeKey(destAbs);
    const probed = await this.probeService.probeMediaFile(destAbs, detectedKind);
    const stem = finalName.slice(0, finalName.length - extname(finalName).length) || finalName;

    const item = this.repo.createItem({
      id: `lib-${randomUUID().slice(0, 12)}`,
      rootId: root.id,
      folderId: folder?.id ?? null,
      relativePath: relPath,
      filename: finalName,
      title: input.title?.trim() || stem,
      description: (input.description ?? "").trim(),
      tags: normalizeLibraryTags(input.tags),
      notes: (input.notes ?? "").trim(),
      kind: detectedKind,
      mimeType: getMimeType(finalName),
      fileSize: fp.fileSize,
      mtimeMs: fp.mtimeMs,
      inode: fp.inode,
      sha256: computeFileSha256Limited(destAbs),
      duration: probed.duration,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasAudio: probed.hasAudio,
      codec: probed.codec,
      status: "ready",
    });

    this.repo.recordProjectLink({
      id: `lnk-${randomUUID().slice(0, 10)}`,
      libraryItemId: item.id,
      projectId: project.id,
      targetKind: detectedKind === "reference" ? "reference" : "asset",
      projectRelativePath: cleanRel,
      referenceId: null,
      importMode: "linked",
    });

    this.emitChange({ reason: "item_created", rootId: root.id, folderId: folder?.id ?? null, itemId: item.id, projectId: project.id });
    return this.getItem(item.id);
  }

  // ── Application-Level Library Audit, Batch Organize & Local Host Ingest ──

  auditLibrary(options: { rootId?: string; sampleLimit?: number } = {}): LibraryAuditReport {
    if (options.rootId) {
      const root = this.repo.getRootById(options.rootId);
      if (!root) {
        throw new LibraryServiceError(404, "ROOT_NOT_FOUND", `Library root not found: ${options.rootId}`);
      }
    }
    return this.repo.auditLibrary(options);
  }

  batchOrganizeItems(input: {
    itemIds?: string[];
    folderId?: string | null;
    addTags?: string[];
    removeTags?: string[];
    setTags?: string[];
    kind?: LibraryAssetKind;
    defaultRoleTag?: string;
    patches?: LibraryBatchOrganizePatch[];
  }): LibraryBatchOrganizeResult {
    const mergedByItemId = new Map<string, LibraryBatchOrganizePatch>();

    for (const rawId of input.itemIds ?? []) {
      const itemId = rawId?.trim();
      if (!itemId) continue;
      mergedByItemId.set(itemId, {
        itemId,
        ...(input.folderId !== undefined ? { folderId: input.folderId } : {}),
        ...(input.setTags !== undefined ? { tags: input.setTags } : {}),
        ...(input.addTags !== undefined ? { addTags: input.addTags } : {}),
        ...(input.removeTags !== undefined ? { removeTags: input.removeTags } : {}),
        ...(input.kind !== undefined ? { kind: input.kind } : {}),
        ...(input.defaultRoleTag !== undefined ? { defaultRoleTag: input.defaultRoleTag } : {}),
      });
    }

    for (const p of input.patches ?? []) {
      const itemId = p.itemId?.trim();
      if (!itemId) continue;
      const base = mergedByItemId.get(itemId) ?? { itemId };
      mergedByItemId.set(itemId, {
        ...base,
        ...p,
        itemId,
        addTags:
          base.addTags || p.addTags
            ? [...(base.addTags ?? []), ...(p.addTags ?? [])]
            : undefined,
        removeTags:
          base.removeTags || p.removeTags
            ? [...(base.removeTags ?? []), ...(p.removeTags ?? [])]
            : undefined,
      });
    }

    if (mergedByItemId.size === 0) {
      throw new LibraryServiceError(
        400,
        "EMPTY_BATCH",
        "Provide at least one itemId in itemIds or patches for library_batch_organize",
      );
    }
    if (mergedByItemId.size > 100) {
      throw new LibraryServiceError(400, "BATCH_TOO_LARGE", "Maximum 100 items per batch organize call");
    }

    const updatedIds: string[] = [];
    const skipped: Array<{ itemId: string; reason: string }> = [];
    const movedFiles: Array<{ fromAbs: string; toAbs: string }> = [];

    try {
      this.repo.runInTransaction(() => {
        for (const patch of mergedByItemId.values()) {
          const existing = this.repo.getItemById(patch.itemId, false);
          if (!existing) {
            skipped.push({ itemId: patch.itemId, reason: "Item not found" });
            continue;
          }
          const root = this.repo.getRootById(existing.rootId);
          if (!root) {
            skipped.push({ itemId: patch.itemId, reason: "Root not found" });
            continue;
          }

          let nextFolderId = existing.folderId;
          let nextRelPath = existing.relativePath;
          let nextFilename = existing.filename;

          const normalizedPatchFolderId =
            patch.folderId === undefined
              ? undefined
              : patch.folderId === null || patch.folderId.trim() === "" || patch.folderId.trim() === "__root__"
                ? null
                : patch.folderId.trim();

          if (normalizedPatchFolderId !== undefined && normalizedPatchFolderId !== existing.folderId) {
            if (root.readOnly || root.kind === "mounted") {
              // Mounted read-only items cannot move physically on disk; if ONLY folderId was requested, record skip
              const hasOtherMeta =
                patch.title !== undefined ||
                patch.description !== undefined ||
                patch.tags !== undefined ||
                patch.addTags !== undefined ||
                patch.removeTags !== undefined ||
                patch.notes !== undefined ||
                patch.defaultRoleTag !== undefined ||
                patch.kind !== undefined;
              if (!hasOtherMeta) {
                skipped.push({
                  itemId: patch.itemId,
                  reason: "Read-only mounted item cannot be moved across folders on disk",
                });
                continue;
              }
            } else {
              let destFolder: LibraryFolderRecord | null = null;
              if (normalizedPatchFolderId !== null) {
                destFolder = this.repo.getFolderById(normalizedPatchFolderId);
                if (!destFolder || destFolder.rootId !== existing.rootId) {
                  throw new LibraryServiceError(
                    404,
                    "FOLDER_NOT_FOUND",
                    `Target managed folder not found: ${normalizedPatchFolderId}`,
                  );
                }
              }
              const oldAbs = resolve(root.dir, existing.relativePath);
              const destDir = destFolder ? join(root.dir, destFolder.relativePath) : root.dir;
              mkdirSync(destDir, { recursive: true });
              const { absPath: newAbs, finalName } = resolveUniqueDestPath(destDir, existing.filename);
              if (existsSync(oldAbs)) {
                renameSync(oldAbs, newAbs);
                movedFiles.push({ fromAbs: oldAbs, toAbs: newAbs });
              }
              nextFolderId = destFolder?.id ?? null;
              nextFilename = finalName;
              nextRelPath = destFolder ? `${destFolder.relativePath}/${finalName}` : finalName;
            }
          }

          let nextTags = existing.tags;
          if (patch.tags !== undefined) {
            nextTags = normalizeLibraryTags(patch.tags);
          } else {
            if (patch.addTags && patch.addTags.length > 0) {
              nextTags = normalizeLibraryTags([...nextTags, ...patch.addTags]);
            }
            if (patch.removeTags && patch.removeTags.length > 0) {
              const removeSet = new Set(patch.removeTags.map((t) => t.trim().toLowerCase()));
              nextTags = nextTags.filter((t) => !removeSet.has(t.toLowerCase()));
            }
          }

          this.repo.updateItem(existing.id, {
            folderId: nextFolderId,
            relativePath: nextRelPath,
            filename: nextFilename,
            title: patch.title !== undefined ? patch.title.trim() || existing.title : undefined,
            description: patch.description !== undefined ? patch.description.trim() : undefined,
            tags: nextTags,
            notes: patch.notes !== undefined ? patch.notes.trim() : undefined,
            defaultRoleTag:
              patch.defaultRoleTag !== undefined ? patch.defaultRoleTag.trim() : undefined,
            kind: patch.kind,
          });
          updatedIds.push(existing.id);
        }
      });
    } catch (err) {
      // Best-effort rollback of any in-batch file renames if transaction aborted
      for (let i = movedFiles.length - 1; i >= 0; i--) {
        const mv = movedFiles[i]!;
        try {
          if (existsSync(mv.toAbs) && !existsSync(mv.fromAbs)) {
            renameSync(mv.toAbs, mv.fromAbs);
          }
        } catch {
          // ignore
        }
      }
      throw err;
    }

    if (updatedIds.length > 0) {
      this.emitChange({ reason: "items_batch_organized" });
    }

    return {
      ok: true,
      updatedCount: updatedIds.length,
      updatedIds,
      skipped,
    };
  }

  async ingestLocalFiles(input: {
    files: Array<{
      path: string;
      folderId?: string | null;
      title?: string;
      description?: string;
      tags?: string[];
      notes?: string;
      defaultRoleTag?: string;
      kind?: LibraryAssetKind;
    }>;
    folderId?: string | null;
    sharedTags?: string[];
  }): Promise<LibraryIngestFilesResult> {
    if (!Array.isArray(input.files) || input.files.length === 0) {
      throw new LibraryServiceError(400, "EMPTY_FILES", "files array must contain at least 1 entry");
    }
    if (input.files.length > 50) {
      throw new LibraryServiceError(400, "TOO_MANY_FILES", "Maximum 50 files per ingest call");
    }

    const root = this.repo.getRootById(MANAGED_DEFAULT_ROOT_ID)!;
    const allowedRoots = this.allowedMountRoots();
    const sharedTags = input.sharedTags ?? [];
    const items: LibraryItemRecord[] = [];
    const skipped: Array<{ path: string; reason: string }> = [];

    for (const entry of input.files) {
      const rawPath = entry.path?.trim();
      if (!rawPath) {
        skipped.push({ path: "", reason: "Empty file path" });
        continue;
      }

      const resolved = resolve(rawPath);
      if (!existsSync(resolved)) {
        skipped.push({ path: rawPath, reason: "File does not exist on disk" });
        continue;
      }

      let realSrc: string;
      try {
        realSrc = realpathSync(resolved);
      } catch {
        skipped.push({ path: rawPath, reason: "Cannot resolve real path" });
        continue;
      }

      if (allowedRoots.length > 0 && !isRealPathWithinRoots(realSrc, allowedRoots)) {
        skipped.push({ path: rawPath, reason: "Path is outside allowed filesystem roots" });
        continue;
      }

      if (
        isDisallowedPath(basename(realSrc)) ||
        isVcsOrSecretPath(realSrc) ||
        isCredentialOrToolStatePath(realSrc) ||
        inCredentialFolder(realSrc)
      ) {
        skipped.push({ path: rawPath, reason: "Private or secret path is forbidden" });
        continue;
      }

      let st;
      try {
        st = statSync(realSrc);
      } catch {
        skipped.push({ path: rawPath, reason: "Cannot stat file" });
        continue;
      }
      if (!st.isFile()) {
        skipped.push({ path: rawPath, reason: "Path is not a regular file" });
        continue;
      }
      if (st.size > MAX_LIBRARY_UPLOAD_BYTES) {
        skipped.push({ path: rawPath, reason: "File exceeds 512 MiB limit" });
        continue;
      }

      const detectedKind = entry.kind ?? inferLibraryAssetKind(basename(realSrc));
      if (!detectedKind) {
        skipped.push({ path: rawPath, reason: `Unsupported file extension: ${extname(realSrc)}` });
        continue;
      }

      const targetFolderId = entry.folderId !== undefined ? entry.folderId : input.folderId;
      let folder: LibraryFolderRecord | null = null;
      if (targetFolderId) {
        folder = this.repo.getFolderById(targetFolderId);
        if (!folder || folder.rootId !== root.id) {
          throw new LibraryServiceError(
            404,
            "FOLDER_NOT_FOUND",
            `Target managed folder not found: ${targetFolderId}`,
          );
        }
      }

      const destDir = folder ? join(root.dir, folder.relativePath) : root.dir;
      mkdirSync(destDir, { recursive: true });
      const { absPath: destAbs, finalName } = resolveUniqueDestPath(destDir, basename(realSrc));
      smartCopyFile(realSrc, destAbs, detectedKind, "smart");

      const relPath = folder ? `${folder.relativePath}/${finalName}` : finalName;
      const fp = readInodeKey(destAbs);
      const probed = await this.probeService.probeMediaFile(destAbs, detectedKind);
      const stem = finalName.slice(0, finalName.length - extname(finalName).length) || finalName;

      const created = this.repo.createItem({
        id: `lib-${randomUUID().slice(0, 12)}`,
        rootId: root.id,
        folderId: folder?.id ?? null,
        relativePath: relPath,
        filename: finalName,
        title: entry.title?.trim() || stem,
        description: (entry.description ?? "").trim(),
        tags: normalizeLibraryTags([...sharedTags, ...(entry.tags ?? [])]),
        notes: (entry.notes ?? "").trim(),
        defaultRoleTag: (entry.defaultRoleTag ?? "").trim(),
        kind: detectedKind,
        mimeType: getMimeType(finalName),
        fileSize: fp.fileSize,
        mtimeMs: fp.mtimeMs,
        inode: fp.inode,
        sha256: computeFileSha256Limited(destAbs),
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        hasAudio: probed.hasAudio,
        codec: probed.codec,
        status: "ready",
      });
      items.push(this.getItem(created.id));
    }

    if (items.length > 0) {
      this.emitChange({ reason: "item_created", rootId: root.id });
    }

    return {
      ok: true,
      ingestedCount: items.length,
      items,
      skipped,
    };
  }
}
