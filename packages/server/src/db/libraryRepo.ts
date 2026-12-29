import type { Database, SQLQueryBindings } from "bun:sqlite";
import type {
  LibraryAppliedImportMode,
  LibraryAssetKind,
  LibraryAuditDuplicateGroup,
  LibraryAuditReport,
  LibraryAuditSampleItem,
  LibraryFolderRecord,
  LibraryFolderTreeNode,
  LibraryImportTarget,
  LibraryItemRecord,
  LibraryItemStatus,
  LibraryProjectUsageRecord,
  LibraryRootKind,
  LibraryRootRecord,
  LibrarySearchQuery,
  LibrarySearchResponse,
} from "@cut/shared";
import { existsSync } from "node:fs";

export const MANAGED_DEFAULT_ROOT_ID = "managed-default";

interface LibraryRootRow {
  id: string;
  name: string;
  kind: LibraryRootKind;
  dir: string;
  description: string;
  read_only: number;
  last_scanned_at: number | null;
  created_at: number;
  updated_at: number;
}

interface LibraryFolderRow {
  id: string;
  root_id: string;
  parent_id: string | null;
  name: string;
  relative_path: string;
  description: string;
  notes: string;
  color: string | null;
  created_at: number;
  updated_at: number;
  root_read_only?: number;
}

interface LibraryItemRow {
  id: string;
  root_id: string;
  folder_id: string | null;
  relative_path: string;
  filename: string;
  title: string;
  description: string;
  tags_json: string;
  notes: string;
  default_role_tag: string;
  kind: LibraryAssetKind;
  mime_type: string;
  file_size: number;
  mtime_ms: number;
  inode: string | null;
  sha256: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  has_audio: number | null;
  codec: string | null;
  status: LibraryItemStatus;
  search_blob: string;
  created_at: number;
  updated_at: number;
  root_name?: string;
  root_kind?: LibraryRootKind;
  root_read_only?: number;
  folder_path?: string | null;
  folder_description?: string | null;
}

interface LibraryProjectLinkRow {
  id: string;
  library_item_id: string;
  project_id: string;
  project_name?: string | null;
  target_kind: LibraryImportTarget;
  project_relative_path: string;
  reference_id: string | null;
  import_mode: LibraryAppliedImportMode;
  created_at: number;
}

export interface UpsertLibraryRootInput {
  id: string;
  name: string;
  kind: LibraryRootKind;
  dir: string;
  description?: string;
  readOnly: boolean;
  lastScannedAt?: number | null;
  now?: number;
}

export interface UpsertLibraryFolderInput {
  id: string;
  rootId: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  description?: string;
  notes?: string;
  color?: string | null;
  now?: number;
}

export interface UpsertLibraryItemInput {
  id: string;
  rootId: string;
  folderId: string | null;
  relativePath: string;
  filename: string;
  title: string;
  description?: string;
  tags?: string[];
  notes?: string;
  defaultRoleTag?: string;
  kind: LibraryAssetKind;
  mimeType: string;
  fileSize: number;
  mtimeMs: number;
  inode?: string | null;
  sha256?: string | null;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  hasAudio?: boolean | null;
  codec?: string | null;
  status?: LibraryItemStatus;
  now?: number;
}

export interface CreateLibraryProjectLinkInput {
  id: string;
  libraryItemId: string;
  projectId: string;
  targetKind: LibraryImportTarget;
  projectRelativePath: string;
  referenceId?: string | null;
  importMode: LibraryAppliedImportMode;
  now?: number;
}

function parseTagsJson(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is string => typeof t === "string")
      .map((t) => t.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function normalizeLibraryTags(tags: readonly string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim().slice(0, 48);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

function escapeFtsTrigramTerm(token: string): string {
  return `"${token.replace(/"/g, '""')}"`;
}

function escapeLikePattern(token: string): string {
  return token.replace(/[\\%_]/g, "\\$&");
}

function buildItemUrls(itemId: string, mtimeMs: number): {
  streamUrl: string;
  thumbnailUrl: string;
  contactSheetUrl: string;
} {
  const enc = encodeURIComponent(itemId);
  const v = mtimeMs ? `?v=${Math.floor(mtimeMs)}` : "";
  return {
    streamUrl: `/api/cut/library/items/${enc}/stream${v}`,
    thumbnailUrl: `/api/cut/library/items/${enc}/thumbnail${v}`,
    contactSheetUrl: `/api/cut/library/items/${enc}/contact-sheet${v}`,
  };
}

function buildSearchText(parts: {
  title: string;
  description: string;
  tags: string[];
  notes: string;
  defaultRoleTag: string;
  filename: string;
  relativePath: string;
  folderContext: string;
}): { ftsFolderContext: string; searchBlob: string } {
  const ftsFolderContext = parts.folderContext.trim();
  const joined = [
    parts.title,
    parts.description,
    parts.tags.join(" "),
    parts.notes,
    parts.defaultRoleTag,
    parts.filename,
    parts.relativePath,
    ftsFolderContext,
  ]
    .filter(Boolean)
    .join(" \n ")
    .toLowerCase();
  return { ftsFolderContext, searchBlob: joined };
}

export class LibraryRepo {
  constructor(private readonly db: Database) {}

  private mapItemRow(row: LibraryItemRow, usages?: LibraryProjectUsageRecord[]): LibraryItemRecord {
    const urls = buildItemUrls(row.id, row.mtime_ms);
    return {
      id: row.id,
      rootId: row.root_id,
      rootName: row.root_name,
      rootKind: row.root_kind,
      folderId: row.folder_id,
      folderPath: row.folder_path ?? "",
      folderDescription: row.folder_description ?? "",
      relativePath: row.relative_path,
      filename: row.filename,
      title: row.title,
      description: row.description,
      tags: parseTagsJson(row.tags_json),
      notes: row.notes,
      defaultRoleTag: row.default_role_tag,
      kind: row.kind,
      mimeType: row.mime_type,
      fileSize: row.file_size,
      mtimeMs: row.mtime_ms,
      inode: row.inode,
      sha256: row.sha256,
      duration: row.duration,
      width: row.width,
      height: row.height,
      fps: row.fps,
      hasAudio: row.has_audio === null ? null : Boolean(row.has_audio),
      codec: row.codec,
      status: row.status,
      readOnly: Boolean(row.root_read_only),
      ...urls,
      ...(usages ? { projectUsages: usages } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private getFolderContextText(folderId: string | null): string {
    if (!folderId) return "";
    const parts: string[] = [];
    let currentId: string | null = folderId;
    const visited = new Set<string>();
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const row = this.db
        .query<{ parent_id: string | null; name: string; description: string; notes: string }, [string]>(
          `SELECT parent_id, name, description, notes FROM library_folders WHERE id = ?`,
        )
        .get(currentId);
      if (!row) break;
      parts.unshift([row.name, row.description, row.notes].filter(Boolean).join(" "));
      currentId = row.parent_id;
    }
    return parts.join(" / ");
  }

  private syncItemFtsRow(itemId: string): void {
    const row = this.db
      .query<LibraryItemRow, [string]>(`SELECT * FROM library_items WHERE id = ?`)
      .get(itemId);
    this.db.query(`DELETE FROM library_items_fts WHERE item_id = ?`).run(itemId);
    if (!row) return;
    const tags = parseTagsJson(row.tags_json);
    const folderContext = this.getFolderContextText(row.folder_id);
    const { ftsFolderContext, searchBlob } = buildSearchText({
      title: row.title,
      description: row.description,
      tags,
      notes: row.notes,
      defaultRoleTag: row.default_role_tag,
      filename: row.filename,
      relativePath: row.relative_path,
      folderContext,
    });
    this.db
      .query(`UPDATE library_items SET search_blob = ? WHERE id = ?`)
      .run(searchBlob, itemId);
    this.db
      .query(
        `INSERT INTO library_items_fts (item_id, title, description, tags, folder_context, filename)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        itemId,
        row.title,
        [row.description, row.notes, row.default_role_tag].filter(Boolean).join(" "),
        tags.join(" "),
        ftsFolderContext,
        `${row.filename} ${row.relative_path}`,
      );
  }

  reindexFolderSubtreeItems(folderId: string): void {
    const descendantIds = this.getDescendantFolderIds(folderId);
    if (descendantIds.length === 0) return;
    const placeholders = descendantIds.map(() => "?").join(", ");
    const rows = this.db
      .query<{ id: string }, string[]>(
        `SELECT id FROM library_items WHERE folder_id IN (${placeholders})`,
      )
      .all(...descendantIds);
    const tx = this.db.transaction(() => {
      for (const r of rows) {
        this.syncItemFtsRow(r.id);
      }
    });
    tx();
  }

  // ── Roots ──

  ensureManagedRoot(dir: string, name = "全局托管库", description = "Cut 默认托管的跨项目媒体、参考视频、字体与图形素材库"): LibraryRootRecord {
    const existing = this.getRootById(MANAGED_DEFAULT_ROOT_ID);
    if (existing) {
      if (existing.dir !== dir) {
        const now = Date.now();
        this.db
          .query(`UPDATE library_roots SET dir = ?, updated_at = ? WHERE id = ?`)
          .run(dir, now, MANAGED_DEFAULT_ROOT_ID);
        return this.getRootById(MANAGED_DEFAULT_ROOT_ID)!;
      }
      return existing;
    }
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO library_roots (id, name, kind, dir, description, read_only, last_scanned_at, created_at, updated_at)
         VALUES (?, ?, 'managed', ?, ?, 0, NULL, ?, ?)`,
      )
      .run(MANAGED_DEFAULT_ROOT_ID, name, dir, description, now, now);
    return this.getRootById(MANAGED_DEFAULT_ROOT_ID)!;
  }

  createRoot(input: UpsertLibraryRootInput): LibraryRootRecord {
    const now = input.now ?? Date.now();
    this.db
      .query(
        `INSERT INTO library_roots (id, name, kind, dir, description, read_only, last_scanned_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.kind,
        input.dir,
        input.description ?? "",
        input.readOnly ? 1 : 0,
        input.lastScannedAt ?? null,
        now,
        now,
      );
    return this.getRootById(input.id)!;
  }

  getRootById(id: string): LibraryRootRecord | null {
    const row = this.db
      .query<LibraryRootRow, [string]>(`SELECT * FROM library_roots WHERE id = ?`)
      .get(id);
    return row ? this.hydrateRoot(row) : null;
  }

  getRootByDir(dir: string): LibraryRootRecord | null {
    const row = this.db
      .query<LibraryRootRow, [string]>(`SELECT * FROM library_roots WHERE dir = ?`)
      .get(dir);
    return row ? this.hydrateRoot(row) : null;
  }

  listRoots(): LibraryRootRecord[] {
    const rows = this.db
      .query<LibraryRootRow, []>(
        `SELECT * FROM library_roots ORDER BY CASE WHEN kind = 'managed' THEN 0 ELSE 1 END, created_at ASC`,
      )
      .all();
    return rows.map((r) => this.hydrateRoot(r));
  }

  private hydrateRoot(row: LibraryRootRow): LibraryRootRecord {
    const itemAgg = this.db
      .query<{ cnt: number; total_bytes: number | null }, [string]>(
        `SELECT COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS total_bytes FROM library_items WHERE root_id = ?`,
      )
      .get(row.id);
    const folderAgg = this.db
      .query<{ cnt: number }, [string]>(
        `SELECT COUNT(*) AS cnt FROM library_folders WHERE root_id = ?`,
      )
      .get(row.id);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      dir: row.dir,
      description: row.description,
      readOnly: Boolean(row.read_only),
      lastScannedAt: row.last_scanned_at,
      itemCount: itemAgg?.cnt ?? 0,
      folderCount: folderAgg?.cnt ?? 0,
      totalBytes: itemAgg?.total_bytes ?? 0,
      existsOnDisk: existsSync(row.dir),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  updateRoot(
    rootId: string,
    patch: { name?: string; description?: string; lastScannedAt?: number | null },
  ): LibraryRootRecord | null {
    const existing = this.getRootById(rootId);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .query(
        `UPDATE library_roots
         SET name = ?, description = ?, last_scanned_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name : existing.name,
        patch.description !== undefined ? patch.description : existing.description,
        patch.lastScannedAt !== undefined ? patch.lastScannedAt : existing.lastScannedAt,
        now,
        rootId,
      );
    return this.getRootById(rootId);
  }

  deleteRoot(rootId: string): boolean {
    const itemIds = this.db
      .query<{ id: string }, [string]>(`SELECT id FROM library_items WHERE root_id = ?`)
      .all(rootId)
      .map((r) => r.id);
    const tx = this.db.transaction(() => {
      for (const itemId of itemIds) {
        this.db.query(`DELETE FROM library_items_fts WHERE item_id = ?`).run(itemId);
      }
      const res = this.db.query(`DELETE FROM library_roots WHERE id = ?`).run(rootId);
      return res.changes > 0;
    });
    return tx();
  }

  // ── Folders ──

  createFolder(input: UpsertLibraryFolderInput): LibraryFolderRecord {
    const now = input.now ?? Date.now();
    this.db
      .query(
        `INSERT INTO library_folders (id, root_id, parent_id, name, relative_path, description, notes, color, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.rootId,
        input.parentId,
        input.name,
        input.relativePath,
        input.description ?? "",
        input.notes ?? "",
        input.color ?? null,
        now,
        now,
      );
    return this.getFolderById(input.id)!;
  }

  getFolderById(folderId: string): LibraryFolderRecord | null {
    const row = this.db
      .query<LibraryFolderRow, [string]>(
        `SELECT f.*, r.read_only AS root_read_only
         FROM library_folders f
         JOIN library_roots r ON r.id = f.root_id
         WHERE f.id = ?`,
      )
      .get(folderId);
    if (!row) return null;
    return this.hydrateFolders([row])[0] ?? null;
  }

  getFolderByRelativePath(rootId: string, relativePath: string): LibraryFolderRecord | null {
    const row = this.db
      .query<LibraryFolderRow, [string, string]>(
        `SELECT f.*, r.read_only AS root_read_only
         FROM library_folders f
         JOIN library_roots r ON r.id = f.root_id
         WHERE f.root_id = ? AND f.relative_path = ?`,
      )
      .get(rootId, relativePath);
    if (!row) return null;
    return this.hydrateFolders([row])[0] ?? null;
  }

  listFolders(options: { rootId?: string; parentId?: string | null } = {}): LibraryFolderRecord[] {
    const clauses: string[] = [];
    const params: SQLQueryBindings[] = [];
    if (options.rootId) {
      clauses.push("f.root_id = ?");
      params.push(options.rootId);
    }
    if (options.parentId !== undefined) {
      if (options.parentId === null || options.parentId === "") {
        clauses.push("f.parent_id IS NULL");
      } else {
        clauses.push("f.parent_id = ?");
        params.push(options.parentId);
      }
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .query<LibraryFolderRow, SQLQueryBindings[]>(
        `SELECT f.*, r.read_only AS root_read_only
         FROM library_folders f
         JOIN library_roots r ON r.id = f.root_id
         ${where}
         ORDER BY f.relative_path ASC`,
      )
      .all(...params);
    return this.hydrateFolders(rows);
  }

  private hydrateFolders(rows: LibraryFolderRow[]): LibraryFolderRecord[] {
    if (rows.length === 0) return [];
    const aggRows = this.db
      .query<{ folder_id: string | null; cnt: number; total_bytes: number | null }, []>(
        `SELECT folder_id, COUNT(*) AS cnt, COALESCE(SUM(file_size), 0) AS total_bytes
         FROM library_items
         WHERE folder_id IS NOT NULL
         GROUP BY folder_id`,
      )
      .all();
    const directMap = new Map<string, { cnt: number; bytes: number }>();
    for (const a of aggRows) {
      if (a.folder_id) {
        directMap.set(a.folder_id, { cnt: a.cnt, bytes: a.total_bytes ?? 0 });
      }
    }

    return rows.map((row) => {
      const stat = directMap.get(row.id) ?? { cnt: 0, bytes: 0 };
      return {
        id: row.id,
        rootId: row.root_id,
        parentId: row.parent_id,
        name: row.name,
        relativePath: row.relative_path,
        description: row.description,
        notes: row.notes,
        color: row.color,
        readOnly: Boolean(row.root_read_only),
        itemCount: stat.cnt,
        totalBytes: stat.bytes,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  buildFolderTree(rootId?: string, includeEmpty = true): Array<{
    root: LibraryRootRecord;
    folders: LibraryFolderTreeNode[];
  }> {
    const roots = rootId ? [this.getRootById(rootId)].filter((r): r is LibraryRootRecord => Boolean(r)) : this.listRoots();
    const allFolders = this.listFolders(rootId ? { rootId } : {});

    return roots.map((root) => {
      const rootFolders = allFolders.filter((f) => f.rootId === root.id);
      const nodeMap = new Map<string, LibraryFolderTreeNode>();
      for (const f of rootFolders) {
        nodeMap.set(f.id, { ...f, children: [] });
      }
      const topLevel: LibraryFolderTreeNode[] = [];
      for (const node of nodeMap.values()) {
        if (node.parentId && nodeMap.has(node.parentId)) {
          nodeMap.get(node.parentId)!.children.push(node);
        } else {
          topLevel.push(node);
        }
      }

      // Roll up descendant counts so parent folders display aggregate counts cleanly
      const rollUp = (nodes: LibraryFolderTreeNode[]): LibraryFolderTreeNode[] => {
        const out: LibraryFolderTreeNode[] = [];
        for (const node of nodes) {
          node.children = rollUp(node.children);
          let totalCount = node.itemCount;
          let totalBytes = node.totalBytes;
          for (const child of node.children) {
            totalCount += child.itemCount;
            totalBytes += child.totalBytes;
          }
          node.itemCount = totalCount;
          node.totalBytes = totalBytes;
          if (includeEmpty || node.itemCount > 0 || node.children.length > 0) {
            out.push(node);
          }
        }
        return out.sort((a, b) => a.name.localeCompare(b.name));
      };

      return {
        root,
        folders: rollUp(topLevel),
      };
    });
  }

  getDescendantFolderIds(folderId: string): string[] {
    const folder = this.getFolderById(folderId);
    if (!folder) return [];
    const all = this.db
      .query<{ id: string; parent_id: string | null }, [string]>(
        `SELECT id, parent_id FROM library_folders WHERE root_id = ?`,
      )
      .all(folder.rootId);
    const byParent = new Map<string, string[]>();
    for (const row of all) {
      if (!row.parent_id) continue;
      const list = byParent.get(row.parent_id) ?? [];
      list.push(row.id);
      byParent.set(row.parent_id, list);
    }
    const result: string[] = [];
    const queue = [folderId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      result.push(id);
      const children = byParent.get(id) ?? [];
      for (const child of children) queue.push(child);
    }
    return result;
  }

  updateFolder(
    folderId: string,
    patch: {
      name?: string;
      parentId?: string | null;
      relativePath?: string;
      description?: string;
      notes?: string;
      color?: string | null;
    },
  ): LibraryFolderRecord | null {
    const existing = this.getFolderById(folderId);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .query(
        `UPDATE library_folders
         SET name = ?, parent_id = ?, relative_path = ?, description = ?, notes = ?, color = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name !== undefined ? patch.name : existing.name,
        patch.parentId !== undefined ? patch.parentId : existing.parentId,
        patch.relativePath !== undefined ? patch.relativePath : existing.relativePath,
        patch.description !== undefined ? patch.description : existing.description,
        patch.notes !== undefined ? patch.notes : existing.notes,
        patch.color !== undefined ? patch.color : existing.color,
        now,
        folderId,
      );
    if (patch.name !== undefined || patch.description !== undefined || patch.notes !== undefined || patch.parentId !== undefined) {
      this.reindexFolderSubtreeItems(folderId);
    }
    return this.getFolderById(folderId);
  }

  rewriteFolderSubtreePaths(rootId: string, oldPrefix: string, newPrefix: string): void {
    const normOld = oldPrefix.replace(/^\/+|\/+$/g, "");
    const normNew = newPrefix.replace(/^\/+|\/+$/g, "");
    if (!normOld || normOld === normNew) return;

    const folders = this.db
      .query<{ id: string; relative_path: string }, [string, string]>(
        `SELECT id, relative_path FROM library_folders WHERE root_id = ? AND relative_path LIKE ?`,
      )
      .all(rootId, `${normOld}/%`);
    const items = this.db
      .query<{ id: string; relative_path: string }, [string, string]>(
        `SELECT id, relative_path FROM library_items WHERE root_id = ? AND relative_path LIKE ?`,
      )
      .all(rootId, `${normOld}/%`);

    const now = Date.now();
    const tx = this.db.transaction(() => {
      for (const f of folders) {
        const suffix = f.relative_path.slice(normOld.length + 1);
        const nextPath = normNew ? `${normNew}/${suffix}` : suffix;
        this.db
          .query(`UPDATE library_folders SET relative_path = ?, updated_at = ? WHERE id = ?`)
          .run(nextPath, now, f.id);
      }
      for (const item of items) {
        const suffix = item.relative_path.slice(normOld.length + 1);
        const nextPath = normNew ? `${normNew}/${suffix}` : suffix;
        this.db
          .query(`UPDATE library_items SET relative_path = ?, updated_at = ? WHERE id = ?`)
          .run(nextPath, now, item.id);
        this.syncItemFtsRow(item.id);
      }
    });
    tx();
  }

  deleteFolder(folderId: string): string[] {
    const descendantIds = this.getDescendantFolderIds(folderId);
    if (descendantIds.length === 0) return [];
    const placeholders = descendantIds.map(() => "?").join(", ");
    const itemIds = this.db
      .query<{ id: string }, string[]>(
        `SELECT id FROM library_items WHERE folder_id IN (${placeholders})`,
      )
      .all(...descendantIds)
      .map((r) => r.id);

    const tx = this.db.transaction(() => {
      for (const itemId of itemIds) {
        this.db.query(`DELETE FROM library_items_fts WHERE item_id = ?`).run(itemId);
        this.db.query(`DELETE FROM library_items WHERE id = ?`).run(itemId);
      }
      this.db.query(`DELETE FROM library_folders WHERE id = ?`).run(folderId);
    });
    tx();
    return itemIds;
  }

  // ── Items ──

  createItem(input: UpsertLibraryItemInput): LibraryItemRecord {
    const now = input.now ?? Date.now();
    const tags = normalizeLibraryTags(input.tags);
    const tx = this.db.transaction(() => {
      this.db
        .query(
          `INSERT INTO library_items (
            id, root_id, folder_id, relative_path, filename, title, description, tags_json, notes,
            default_role_tag, kind, mime_type, file_size, mtime_ms, inode, sha256,
            duration, width, height, fps, has_audio, codec, status, search_blob, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)`,
        )
        .run(
          input.id,
          input.rootId,
          input.folderId,
          input.relativePath,
          input.filename,
          input.title,
          input.description ?? "",
          JSON.stringify(tags),
          input.notes ?? "",
          input.defaultRoleTag ?? "",
          input.kind,
          input.mimeType,
          input.fileSize,
          input.mtimeMs,
          input.inode ?? null,
          input.sha256 ?? null,
          input.duration ?? null,
          input.width ?? null,
          input.height ?? null,
          input.fps ?? null,
          input.hasAudio === null || input.hasAudio === undefined ? null : input.hasAudio ? 1 : 0,
          input.codec ?? null,
          input.status ?? "ready",
          now,
          now,
        );
      this.syncItemFtsRow(input.id);
    });
    tx();
    return this.getItemById(input.id)!;
  }

  getItemById(itemId: string, includeUsages = false): LibraryItemRecord | null {
    const row = this.db
      .query<LibraryItemRow, [string]>(
        `SELECT i.*, r.name AS root_name, r.kind AS root_kind, r.read_only AS root_read_only,
                f.relative_path AS folder_path, f.description AS folder_description
         FROM library_items i
         JOIN library_roots r ON r.id = i.root_id
         LEFT JOIN library_folders f ON f.id = i.folder_id
         WHERE i.id = ?`,
      )
      .get(itemId);
    if (!row) return null;
    const usages = includeUsages ? this.listProjectUsagesForItem(itemId) : undefined;
    return this.mapItemRow(row, usages);
  }

  getItemByRelativePath(rootId: string, relativePath: string): LibraryItemRecord | null {
    const row = this.db
      .query<LibraryItemRow, [string, string]>(
        `SELECT i.*, r.name AS root_name, r.kind AS root_kind, r.read_only AS root_read_only,
                f.relative_path AS folder_path, f.description AS folder_description
         FROM library_items i
         JOIN library_roots r ON r.id = i.root_id
         LEFT JOIN library_folders f ON f.id = i.folder_id
         WHERE i.root_id = ? AND i.relative_path = ?`,
      )
      .get(rootId, relativePath);
    return row ? this.mapItemRow(row) : null;
  }

  listItemsByRoot(rootId: string): LibraryItemRecord[] {
    const rows = this.db
      .query<LibraryItemRow, [string]>(
        `SELECT i.*, r.name AS root_name, r.kind AS root_kind, r.read_only AS root_read_only,
                f.relative_path AS folder_path, f.description AS folder_description
         FROM library_items i
         JOIN library_roots r ON r.id = i.root_id
         LEFT JOIN library_folders f ON f.id = i.folder_id
         WHERE i.root_id = ?`,
      )
      .all(rootId);
    return rows.map((r) => this.mapItemRow(r));
  }

  updateItem(
    itemId: string,
    patch: {
      folderId?: string | null;
      relativePath?: string;
      filename?: string;
      title?: string;
      description?: string;
      tags?: string[];
      notes?: string;
      defaultRoleTag?: string;
      kind?: LibraryAssetKind;
      mimeType?: string;
      fileSize?: number;
      mtimeMs?: number;
      inode?: string | null;
      sha256?: string | null;
      duration?: number | null;
      width?: number | null;
      height?: number | null;
      fps?: number | null;
      hasAudio?: boolean | null;
      codec?: string | null;
      status?: LibraryItemStatus;
    },
  ): LibraryItemRecord | null {
    const existing = this.getItemById(itemId);
    if (!existing) return null;
    const now = Date.now();
    const nextTags = patch.tags !== undefined ? normalizeLibraryTags(patch.tags) : existing.tags;
    const nextHasAudio =
      patch.hasAudio !== undefined
        ? patch.hasAudio === null
          ? null
          : patch.hasAudio
            ? 1
            : 0
        : existing.hasAudio === null
          ? null
          : existing.hasAudio
            ? 1
            : 0;

    const tx = this.db.transaction(() => {
      this.db
        .query(
          `UPDATE library_items
           SET folder_id = ?, relative_path = ?, filename = ?, title = ?, description = ?,
               tags_json = ?, notes = ?, default_role_tag = ?, kind = ?, mime_type = ?,
               file_size = ?, mtime_ms = ?, inode = ?, sha256 = ?,
               duration = ?, width = ?, height = ?, fps = ?, has_audio = ?, codec = ?,
               status = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(
          patch.folderId !== undefined ? patch.folderId : existing.folderId,
          patch.relativePath !== undefined ? patch.relativePath : existing.relativePath,
          patch.filename !== undefined ? patch.filename : existing.filename,
          patch.title !== undefined ? patch.title : existing.title,
          patch.description !== undefined ? patch.description : existing.description,
          JSON.stringify(nextTags),
          patch.notes !== undefined ? patch.notes : existing.notes,
          patch.defaultRoleTag !== undefined ? patch.defaultRoleTag : existing.defaultRoleTag,
          patch.kind !== undefined ? patch.kind : existing.kind,
          patch.mimeType !== undefined ? patch.mimeType : existing.mimeType,
          patch.fileSize !== undefined ? patch.fileSize : existing.fileSize,
          patch.mtimeMs !== undefined ? patch.mtimeMs : existing.mtimeMs,
          patch.inode !== undefined ? patch.inode : existing.inode,
          patch.sha256 !== undefined ? patch.sha256 : existing.sha256,
          patch.duration !== undefined ? patch.duration : existing.duration,
          patch.width !== undefined ? patch.width : existing.width,
          patch.height !== undefined ? patch.height : existing.height,
          patch.fps !== undefined ? patch.fps : existing.fps,
          nextHasAudio,
          patch.codec !== undefined ? patch.codec : existing.codec,
          patch.status !== undefined ? patch.status : existing.status,
          now,
          itemId,
        );
      this.syncItemFtsRow(itemId);
    });
    tx();
    return this.getItemById(itemId, true);
  }

  deleteItem(itemId: string): boolean {
    const tx = this.db.transaction(() => {
      this.db.query(`DELETE FROM library_items_fts WHERE item_id = ?`).run(itemId);
      const res = this.db.query(`DELETE FROM library_items WHERE id = ?`).run(itemId);
      return res.changes > 0;
    });
    return tx();
  }

  // ── Hybrid FTS5 Trigram + Short-Token LIKE Search ──

  searchItems(query: LibrarySearchQuery = {}): LibrarySearchResponse {
    const limit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 48)));
    const offset = Math.max(0, Math.floor(query.offset ?? 0));

    const whereClauses: string[] = [];
    const params: SQLQueryBindings[] = [];

    if (query.rootId) {
      whereClauses.push("i.root_id = ?");
      params.push(query.rootId);
    }

    if (query.folderId !== undefined && query.folderId !== "") {
      if (query.folderId === null) {
        whereClauses.push("i.folder_id IS NULL");
      } else if (query.recursive !== false) {
        const folderIds = this.getDescendantFolderIds(query.folderId);
        if (folderIds.length === 0) {
          return this.emptySearchResponse(limit, offset);
        }
        whereClauses.push(`i.folder_id IN (${folderIds.map(() => "?").join(", ")})`);
        params.push(...folderIds);
      } else {
        whereClauses.push("i.folder_id = ?");
        params.push(query.folderId);
      }
    }

    if (query.kind && query.kind !== "all") {
      whereClauses.push("i.kind = ?");
      params.push(query.kind);
    }

    if (query.status && query.status !== "all") {
      whereClauses.push("i.status = ?");
      params.push(query.status);
    }

    if (typeof query.minDuration === "number" && Number.isFinite(query.minDuration)) {
      whereClauses.push("i.duration IS NOT NULL AND i.duration >= ?");
      params.push(query.minDuration);
    }
    if (typeof query.maxDuration === "number" && Number.isFinite(query.maxDuration)) {
      whereClauses.push("i.duration IS NOT NULL AND i.duration <= ?");
      params.push(query.maxDuration);
    }

    if (query.aspectRatio) {
      whereClauses.push("i.width IS NOT NULL AND i.height IS NOT NULL AND i.height > 0");
      if (query.aspectRatio === "16:9") {
        whereClauses.push("ABS((CAST(i.width AS REAL) / i.height) - (16.0 / 9.0)) <= 0.12");
      } else if (query.aspectRatio === "9:16") {
        whereClauses.push("ABS((CAST(i.width AS REAL) / i.height) - (9.0 / 16.0)) <= 0.12");
      } else if (query.aspectRatio === "1:1") {
        whereClauses.push("ABS((CAST(i.width AS REAL) / i.height) - 1.0) <= 0.08");
      } else {
        whereClauses.push(
          "ABS((CAST(i.width AS REAL) / i.height) - (16.0 / 9.0)) > 0.12 AND ABS((CAST(i.width AS REAL) / i.height) - (9.0 / 16.0)) > 0.12 AND ABS((CAST(i.width AS REAL) / i.height) - 1.0) > 0.08",
        );
      }
    }

    // Hybrid query tokenization:
    // - Terms >= 3 Unicode code points use FTS5 trigram MATCH (fast + bm25 ranked)
    // - Short terms (1-2 chars, e.g. Chinese "科技" / "声" / "bg") use LOWER(search_blob) LIKE
    // - Multi-term queries intersect ALL terms cleanly across title, description, tags, and folder description.
    const rawQuery = (query.query ?? "").trim();
    const rawTokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean).slice(0, 12) : [];
    const ftsTokens: string[] = [];
    const likeTokens: string[] = [];
    for (const token of rawTokens) {
      const chars = Array.from(token);
      if (chars.length >= 3) {
        ftsTokens.push(token);
      } else {
        likeTokens.push(token.toLowerCase());
      }
    }

    let joinFts = "";
    let orderExpr = "i.updated_at DESC";
    if (ftsTokens.length > 0) {
      const ftsMatchExpr = ftsTokens.map(escapeFtsTrigramTerm).join(" ");
      joinFts = "JOIN library_items_fts fts ON fts.item_id = i.id";
      whereClauses.push("library_items_fts MATCH ?");
      params.push(ftsMatchExpr);
      orderExpr = "bm25(library_items_fts) ASC, i.updated_at DESC";
    }

    for (const shortToken of likeTokens) {
      whereClauses.push("i.search_blob LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLikePattern(shortToken)}%`);
    }

    const requiredTags = normalizeLibraryTags(query.tags);
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

    const dirSql = query.sortDir === "asc" ? "ASC" : "DESC";
    if (query.sortBy && query.sortBy !== "relevance") {
      switch (query.sortBy) {
        case "title":
          orderExpr = `i.title COLLATE NOCASE ${dirSql}, i.updated_at DESC`;
          break;
        case "createdAt":
          orderExpr = `i.created_at ${dirSql}`;
          break;
        case "fileSize":
          orderExpr = `i.file_size ${dirSql}, i.updated_at DESC`;
          break;
        case "duration":
          orderExpr = `COALESCE(i.duration, -1) ${dirSql}, i.updated_at DESC`;
          break;
        case "updatedAt":
        default:
          orderExpr = `i.updated_at ${dirSql}`;
          break;
      }
    }

    const baseSelect = `
      SELECT i.*, r.name AS root_name, r.kind AS root_kind, r.read_only AS root_read_only,
             f.relative_path AS folder_path, f.description AS folder_description
      FROM library_items i
      ${joinFts}
      JOIN library_roots r ON r.id = i.root_id
      LEFT JOIN library_folders f ON f.id = i.folder_id
      ${whereSql}
      ORDER BY ${orderExpr}
    `;

    let allMatchingRows = this.db.query<LibraryItemRow, SQLQueryBindings[]>(baseSelect).all(...params);

    if (requiredTags.length > 0) {
      const requiredLower = requiredTags.map((t) => t.toLowerCase());
      allMatchingRows = allMatchingRows.filter((row) => {
        const itemTagSet = new Set(parseTagsJson(row.tags_json).map((t) => t.toLowerCase()));
        return requiredLower.every((req) => itemTagSet.has(req));
      });
    }

    const countsByKind: Record<LibraryAssetKind, number> = {
      video: 0,
      audio: 0,
      image: 0,
      font: 0,
      svg: 0,
      reference: 0,
    };
    const tagCounts = new Map<string, { display: string; count: number }>();

    for (const row of allMatchingRows) {
      countsByKind[row.kind] = (countsByKind[row.kind] ?? 0) + 1;
      for (const tag of parseTagsJson(row.tags_json)) {
        const key = tag.toLowerCase();
        const entry = tagCounts.get(key);
        if (entry) entry.count += 1;
        else tagCounts.set(key, { display: tag, count: 1 });
      }
    }

    const pagedRows = allMatchingRows.slice(offset, offset + limit);
    const availableTags = Array.from(tagCounts.values())
      .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
      .slice(0, 60)
      .map((entry) => ({ tag: entry.display, count: entry.count }));

    return {
      items: pagedRows.map((r) => this.mapItemRow(r)),
      total: allMatchingRows.length,
      limit,
      offset,
      availableTags,
      countsByKind,
    };
  }

  private emptySearchResponse(limit: number, offset: number): LibrarySearchResponse {
    return {
      items: [],
      total: 0,
      limit,
      offset,
      availableTags: [],
      countsByKind: { video: 0, audio: 0, image: 0, font: 0, svg: 0, reference: 0 },
    };
  }

  // ── Project Usage Provenance Links ──

  recordProjectLink(input: CreateLibraryProjectLinkInput): LibraryProjectUsageRecord {
    const now = input.now ?? Date.now();
    this.db
      .query(
        `INSERT INTO library_project_links (
          id, library_item_id, project_id, target_kind, project_relative_path, reference_id, import_mode, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.libraryItemId,
        input.projectId,
        input.targetKind,
        input.projectRelativePath,
        input.referenceId ?? null,
        input.importMode,
        now,
      );
    return {
      id: input.id,
      libraryItemId: input.libraryItemId,
      projectId: input.projectId,
      targetKind: input.targetKind,
      projectRelativePath: input.projectRelativePath,
      referenceId: input.referenceId ?? null,
      importMode: input.importMode,
      createdAt: now,
    };
  }

  listProjectUsagesForItem(itemId: string): LibraryProjectUsageRecord[] {
    const rows = this.db
      .query<LibraryProjectLinkRow, [string]>(
        `SELECT l.*, p.name AS project_name
         FROM library_project_links l
         LEFT JOIN projects p ON p.id = l.project_id
         WHERE l.library_item_id = ?
         ORDER BY l.created_at DESC`,
      )
      .all(itemId);
    return rows.map((row) => ({
      id: row.id,
      libraryItemId: row.library_item_id,
      projectId: row.project_id,
      projectName: row.project_name ?? undefined,
      targetKind: row.target_kind,
      projectRelativePath: row.project_relative_path,
      referenceId: row.reference_id,
      importMode: row.import_mode,
      createdAt: row.created_at,
    }));
  }

  getProjectLibraryLinkMap(projectId: string): Map<string, string> {
    const rows = this.db
      .query<{ project_relative_path: string; library_item_id: string }, [string]>(
        `SELECT project_relative_path, library_item_id
         FROM library_project_links
         WHERE project_id = ?
         ORDER BY created_at ASC`,
      )
      .all(projectId);
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(row.project_relative_path, row.library_item_id);
    }
    return map;
  }

  runInTransaction<T>(fn: () => T): T {
    const tx = this.db.transaction(fn);
    return tx();
  }

  auditLibrary(options: { rootId?: string; sampleLimit?: number } = {}): LibraryAuditReport {
    const sampleLimit = Math.max(1, Math.min(100, Math.floor(options.sampleLimit ?? 20)));
    const rootFilter = options.rootId?.trim() || undefined;
    const roots = rootFilter
      ? [this.getRootById(rootFilter)].filter((r): r is LibraryRootRecord => Boolean(r))
      : this.listRoots();
    const folders = this.listFolders(rootFilter ? { rootId: rootFilter } : {});
    const rootMap = new Map(roots.map((r) => [r.id, r]));
    const folderMap = new Map(folders.map((f) => [f.id, f]));

    const whereSql = rootFilter ? "WHERE i.root_id = ?" : "";
    const params: SQLQueryBindings[] = rootFilter ? [rootFilter] : [];
    const rows = this.db
      .query<LibraryItemRow, SQLQueryBindings[]>(
        `SELECT i.*
         FROM library_items i
         ${whereSql}
         ORDER BY i.updated_at DESC`,
      )
      .all(...params);

    const countsByKind: Record<LibraryAssetKind, number> = {
      video: 0,
      audio: 0,
      image: 0,
      font: 0,
      svg: 0,
      reference: 0,
    };
    let totalBytes = 0;

    const toSample = (row: LibraryItemRow): LibraryAuditSampleItem => {
      const root = rootMap.get(row.root_id);
      const folder = row.folder_id ? folderMap.get(row.folder_id) : undefined;
      return {
        id: row.id,
        title: row.title,
        filename: row.filename,
        kind: row.kind,
        rootId: row.root_id,
        rootName: root?.name,
        folderId: row.folder_id,
        folderPath: folder?.relativePath,
        relativePath: row.relative_path,
        fileSize: row.file_size,
        readOnly: Boolean(root?.readOnly),
        status: row.status,
      };
    };

    let uncategorizedManagedCount = 0;
    let missingDescriptionCount = 0;
    let untaggedCount = 0;
    let missingOnDiskCount = 0;

    const uncategorizedManaged: LibraryAuditSampleItem[] = [];
    const missingDescription: LibraryAuditSampleItem[] = [];
    const untagged: LibraryAuditSampleItem[] = [];
    const missingOnDisk: LibraryAuditSampleItem[] = [];

    const shaGroups = new Map<string, LibraryItemRow[]>();
    const sizeNameGroups = new Map<string, LibraryItemRow[]>();

    for (const row of rows) {
      countsByKind[row.kind] = (countsByKind[row.kind] ?? 0) + 1;
      totalBytes += row.file_size;
      const root = rootMap.get(row.root_id);

      if (root && root.kind === "managed" && !row.folder_id) {
        uncategorizedManagedCount += 1;
        if (uncategorizedManaged.length < sampleLimit) uncategorizedManaged.push(toSample(row));
      }
      if (!row.description || !row.description.trim()) {
        missingDescriptionCount += 1;
        if (missingDescription.length < sampleLimit) missingDescription.push(toSample(row));
      }
      let tags: string[] = [];
      try {
        const parsed = JSON.parse(row.tags_json || "[]");
        if (Array.isArray(parsed)) tags = parsed;
      } catch {
        tags = [];
      }
      if (tags.length === 0) {
        untaggedCount += 1;
        if (untagged.length < sampleLimit) untagged.push(toSample(row));
      }
      if (row.status === "missing") {
        missingOnDiskCount += 1;
        if (missingOnDisk.length < sampleLimit) missingOnDisk.push(toSample(row));
      }

      if (row.sha256 && row.sha256.trim()) {
        const k = row.sha256.trim();
        const list = shaGroups.get(k);
        if (list) list.push(row);
        else shaGroups.set(k, [row]);
      } else if (row.file_size > 0) {
        const k = `${row.file_size}:${row.filename.toLowerCase()}`;
        const list = sizeNameGroups.get(k);
        if (list) list.push(row);
        else sizeNameGroups.set(k, [row]);
      }
    }

    const allDuplicates: LibraryAuditDuplicateGroup[] = [];
    for (const [sha, grp] of shaGroups.entries()) {
      if (grp.length > 1) {
        allDuplicates.push({
          key: sha,
          matchBy: "sha256",
          fileSize: grp[0]!.file_size,
          count: grp.length,
          items: grp.map(toSample),
        });
      }
    }
    for (const [key, grp] of sizeNameGroups.entries()) {
      if (grp.length > 1) {
        allDuplicates.push({
          key,
          matchBy: "size_and_filename",
          fileSize: grp[0]!.file_size,
          count: grp.length,
          items: grp.map(toSample),
        });
      }
    }
    allDuplicates.sort((a, b) => b.fileSize * b.count - a.fileSize * a.count);

    return {
      totals: {
        roots: roots.length,
        folders: folders.length,
        items: rows.length,
        totalBytes,
        countsByKind,
      },
      gaps: {
        uncategorizedManagedCount,
        missingDescriptionCount,
        untaggedCount,
        missingOnDiskCount,
        duplicateGroupCount: allDuplicates.length,
      },
      samples: {
        uncategorizedManaged,
        missingDescription,
        untagged,
        missingOnDisk,
        duplicates: allDuplicates.slice(0, sampleLimit),
      },
    };
  }
}
