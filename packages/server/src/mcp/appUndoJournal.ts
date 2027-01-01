import type { Database } from "bun:sqlite";
import type {
  AgentTurn,
  AppTurnActionEntry,
  AppTurnActionKind,
  AppTurnActionSummary,
  GlobalBrandKitRecord,
  LibraryAssetKind,
  ProjectRecord,
} from "@cut/shared";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { SessionsRepo } from "../db/sessionsRepo.js";
import { detachProjectBrandKit, type GlobalBrandKitService } from "../media/brandKitService.js";
import type { GlobalLibraryService } from "../media/libraryService.js";
import type { ProjectService } from "../projects/projectService.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";
import { unmountMotion, type MotionInsertion } from "../templates/mountMotion.js";

export interface LibraryItemUndoSnapshot {
  itemId: string;
  rootId: string;
  rootDir: string;
  readOnly: boolean;
  folderId: string | null;
  relativePath: string;
  filename: string;
  title: string;
  description: string;
  tags: string[];
  notes: string;
  defaultRoleTag: string;
  kind: LibraryAssetKind;
}

export interface LibraryFolderUndoSnapshot {
  folderId: string;
  rootId: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  description: string;
  notes: string;
  color: string | null;
}

export interface FileMirrorSnapshot {
  path: string;
  existed: boolean;
  content: string | null;
}

interface AppTurnJournalRow {
  id: string;
  session_id: string;
  turn_id: string;
  seq_order: number;
  tool_name: string;
  action_kind: AppTurnActionKind;
  reversible: number;
  label: string;
  target_id: string | null;
  target_name: string | null;
  item_count: number;
  undo_payload_json: string;
  rolled_back: number;
  created_at: number;
  rolled_back_at: number | null;
}

export interface RecordJournalEntryInput {
  sessionId: string;
  turnId: string;
  toolName: string;
  actionKind: AppTurnActionKind;
  reversible: boolean;
  label: string;
  targetId?: string | null;
  targetName?: string | null;
  itemCount?: number;
  undoPayload?: Record<string, unknown>;
}

export interface AppUndoJournalDeps {
  db: Database;
  sessionsRepo: SessionsRepo;
  projectsRepo: ProjectsRepo;
  projectService: ProjectService;
  libraryService: GlobalLibraryService;
  brandKitService: GlobalBrandKitService;
  studioHandle: CutStudioAdapterHandle;
}

function safeParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function resolveNonCollidingRestorePath(
  rootDir: string,
  desiredRelativePath: string,
  desiredFilename: string,
): { absPath: string; relativePath: string; filename: string } {
  const candidateAbs = resolve(rootDir, desiredRelativePath);
  if (!existsSync(candidateAbs)) {
    return {
      absPath: candidateAbs,
      relativePath: desiredRelativePath,
      filename: desiredFilename,
    };
  }
  const parentRel = desiredRelativePath.includes("/")
    ? desiredRelativePath.slice(0, desiredRelativePath.lastIndexOf("/"))
    : "";
  const ext = extname(desiredFilename);
  const stem = desiredFilename.slice(0, desiredFilename.length - ext.length);
  for (let i = 1; i < 500; i++) {
    const altName = `${stem}-restored-${i}${ext}`;
    const altRel = parentRel ? `${parentRel}/${altName}` : altName;
    const altAbs = resolve(rootDir, altRel);
    if (!existsSync(altAbs)) {
      return { absPath: altAbs, relativePath: altRel, filename: altName };
    }
  }
  const fallbackName = `${stem}-restored-${Date.now()}${ext}`;
  const fallbackRel = parentRel ? `${parentRel}/${fallbackName}` : fallbackName;
  return {
    absPath: resolve(rootDir, fallbackRel),
    relativePath: fallbackRel,
    filename: fallbackName,
  };
}

export function captureFileMirror(filePath: string): FileMirrorSnapshot {
  if (!existsSync(filePath)) {
    return { path: filePath, existed: false, content: null };
  }
  return {
    path: filePath,
    existed: true,
    content: readFileSync(filePath, "utf8"),
  };
}

function restoreFileMirror(mirror: FileMirrorSnapshot): void {
  if (mirror.existed && typeof mirror.content === "string") {
    mkdirSync(dirname(mirror.path), { recursive: true });
    writeFileSync(mirror.path, mirror.content, "utf8");
  } else if (!mirror.existed && existsSync(mirror.path)) {
    rmSync(mirror.path, { force: true });
  }
}

export class AppUndoJournalService {
  private readonly insertEntryTx: (input: RecordJournalEntryInput) => string;
  private readonly undoLocks = new Map<string, Promise<unknown>>();

  private withSessionUndoLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.undoLocks.get(sessionId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.undoLocks.set(sessionId, tail);
    return next;
  }

  constructor(private readonly deps: AppUndoJournalDeps) {
    const tx = this.deps.db.transaction((input: RecordJournalEntryInput): string => {
      const id = `ajrn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const seqRow = this.deps.db
        .query<{ next_seq: number }, [string]>(
          "SELECT COALESCE(MAX(seq_order), 0) + 1 AS next_seq FROM app_turn_journal WHERE turn_id = ?",
        )
        .get(input.turnId);
      const seqOrder = seqRow?.next_seq ?? 1;
      const now = Date.now();
      this.deps.db
        .query(
          `INSERT INTO app_turn_journal (
            id, session_id, turn_id, seq_order, tool_name, action_kind,
            reversible, label, target_id, target_name, item_count,
            undo_payload_json, rolled_back, created_at, rolled_back_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
        )
        .run(
          id,
          input.sessionId,
          input.turnId,
          seqOrder,
          input.toolName,
          input.actionKind,
          input.reversible ? 1 : 0,
          input.label,
          input.targetId ?? null,
          input.targetName ?? null,
          Math.max(1, Math.floor(input.itemCount ?? 1)),
          JSON.stringify(input.undoPayload ?? {}),
          now,
        );
      return id;
    });
    this.insertEntryTx = (input) => tx.immediate(input);
  }

  recordEntry(input: RecordJournalEntryInput): string {
    return this.insertEntryTx(input);
  }

  captureLibraryItemSnapshot(itemId: string): LibraryItemUndoSnapshot | null {
    const item = this.deps.libraryService.repo.getItemById(itemId, false);
    if (!item) return null;
    const root = this.deps.libraryService.repo.getRootById(item.rootId);
    if (!root) return null;
    return {
      itemId: item.id,
      rootId: item.rootId,
      rootDir: root.dir,
      readOnly: root.readOnly || root.kind === "mounted",
      folderId: item.folderId,
      relativePath: item.relativePath,
      filename: item.filename,
      title: item.title,
      description: item.description,
      tags: [...item.tags],
      notes: item.notes,
      defaultRoleTag: item.defaultRoleTag,
      kind: item.kind,
    };
  }

  captureLibraryFolderSnapshot(folderId: string): LibraryFolderUndoSnapshot | null {
    const folder = this.deps.libraryService.repo.getFolderById(folderId);
    if (!folder) return null;
    return {
      folderId: folder.id,
      rootId: folder.rootId,
      parentId: folder.parentId,
      name: folder.name,
      relativePath: folder.relativePath,
      description: folder.description,
      notes: folder.notes,
      color: folder.color,
    };
  }

  buildTurnSummary(turnId: string): AppTurnActionSummary | null {
    const rows = this.deps.db
      .query<AppTurnJournalRow, [string]>(
        "SELECT * FROM app_turn_journal WHERE turn_id = ? ORDER BY seq_order ASC",
      )
      .all(turnId);
    if (rows.length === 0) return null;

    const counts: AppTurnActionSummary["counts"] = {
      libraryItemsOrganized: 0,
      foldersCreated: 0,
      foldersUpdated: 0,
      filesIngested: 0,
      rootsMutated: 0,
      brandKitsCreated: 0,
      brandKitsUpdated: 0,
      projectsCreated: 0,
      projectsUpdated: 0,
      projectsConfigured: 0,
      tasksDispatched: 0,
    };

    let reversibleCount = 0;
    let nonReversibleCount = 0;
    let rolledBackReversible = 0;
    let latestRolledBackAt: number | null = null;
    const entries: AppTurnActionEntry[] = [];

    for (const row of rows) {
      const isRev = row.reversible === 1;
      if (isRev) {
        reversibleCount += 1;
        if (row.rolled_back === 1) {
          rolledBackReversible += 1;
          if (
            row.rolled_back_at &&
            (latestRolledBackAt === null || row.rolled_back_at > latestRolledBackAt)
          ) {
            latestRolledBackAt = row.rolled_back_at;
          }
        }
      } else {
        nonReversibleCount += 1;
      }

      const n = Math.max(1, row.item_count);
      switch (row.action_kind) {
        case "library_item_update":
        case "library_batch_organize":
          counts.libraryItemsOrganized += n;
          break;
        case "library_folder_create":
          counts.foldersCreated += n;
          break;
        case "library_folder_update":
          counts.foldersUpdated += n;
          break;
        case "library_ingest":
          counts.filesIngested += n;
          break;
        case "library_root_mount":
        case "library_root_update":
        case "library_root_unmount":
          counts.rootsMutated += n;
          break;
        case "brand_create":
          counts.brandKitsCreated += n;
          break;
        case "brand_update":
          counts.brandKitsUpdated += n;
          break;
        case "project_create":
        case "project_import_dir":
          counts.projectsCreated += n;
          break;
        case "project_update":
        case "project_unregister":
          counts.projectsUpdated += n;
          break;
        case "project_configure_references":
        case "project_configure_brand_kit":
        case "project_configure_script":
        case "project_import_assets":
        case "project_insert_motion":
          counts.projectsConfigured += n;
          break;
        case "project_dispatch_task":
          counts.tasksDispatched += n;
          break;
      }

      entries.push({
        id: row.id,
        toolName: row.tool_name,
        actionKind: row.action_kind,
        reversible: isRev,
        label: row.label,
        targetId: row.target_id,
        targetName: row.target_name,
        count: row.item_count,
      });
    }

    const rolledBack = reversibleCount > 0 && rolledBackReversible === reversibleCount;

    return {
      turnId,
      totalActions: rows.length,
      reversibleCount,
      nonReversibleCount,
      rolledBack,
      rolledBackAt: rolledBack ? latestRolledBackAt : null,
      counts,
      entries,
    };
  }

  finalizeTurnSummary(turnId: string): AppTurnActionSummary | null {
    const summary = this.buildTurnSummary(turnId);
    if (summary) {
      this.deps.sessionsRepo.setTurnAppSummary(turnId, summary);
    }
    return summary;
  }

  private restoreLibraryItems(snapshots: LibraryItemUndoSnapshot[]): void {
    if (snapshots.length === 0) return;
    const { libraryService } = this.deps;
    libraryService.repo.runInTransaction(() => {
      for (let i = snapshots.length - 1; i >= 0; i--) {
        const snap = snapshots[i]!;
        const current = libraryService.repo.getItemById(snap.itemId, false);
        if (!current) continue;

        let nextRelPath = current.relativePath;
        let nextFilename = current.filename;
        let nextFolderId = snap.folderId;

        if (!snap.readOnly && current.relativePath !== snap.relativePath) {
          const currentAbs = resolve(snap.rootDir, current.relativePath);
          if (existsSync(currentAbs)) {
            const target = resolveNonCollidingRestorePath(
              snap.rootDir,
              snap.relativePath,
              snap.filename,
            );
            mkdirSync(dirname(target.absPath), { recursive: true });
            renameSync(currentAbs, target.absPath);
            nextRelPath = target.relativePath;
            nextFilename = target.filename;
          }
        }

        if (nextFolderId !== null && !libraryService.repo.getFolderById(nextFolderId)) {
          nextFolderId = null;
        }

        libraryService.repo.updateItem(snap.itemId, {
          folderId: nextFolderId,
          relativePath: nextRelPath,
          filename: nextFilename,
          title: snap.title,
          description: snap.description,
          tags: snap.tags,
          notes: snap.notes,
          defaultRoleTag: snap.defaultRoleTag,
          kind: snap.kind,
        });
      }
    });
    libraryService.notifyExternalRollback("items_batch_organized");
  }

  /** Puts back what the given entries changed (newest first) and marks them rolled back. */
  private async restoreRows(
    rows: readonly AppTurnJournalRow[],
    now: number,
  ): Promise<{ restoredCount: number; restoredEntityKeys: Set<string> }> {
    const {
      projectsRepo,
      projectService,
      libraryService,
      brandKitService,
      studioHandle,
    } = this.deps;

    let restoredCount = 0;
    const restoredEntityKeys = new Set<string>();

    for (const row of rows) {
      const payload = safeParseObject(row.undo_payload_json);

      switch (row.action_kind) {
        case "library_item_update": {
          const snap = payload.before as LibraryItemUndoSnapshot | undefined;
          if (snap) {
            this.restoreLibraryItems([snap]);
            restoredEntityKeys.add(`item:${snap.itemId}`);
          }
          break;
        }

        case "library_batch_organize": {
          const items = Array.isArray(payload.beforeItems)
            ? (payload.beforeItems as LibraryItemUndoSnapshot[])
            : [];
          if (items.length > 0) {
            this.restoreLibraryItems(items);
            for (const it of items) {
              restoredEntityKeys.add(`item:${it.itemId}`);
            }
          }
          break;
        }

        case "library_folder_create": {
          const folderId = typeof payload.folderId === "string" ? payload.folderId : null;
          if (folderId) {
            const deleted = libraryService.deleteEmptyManagedFolderIfSafe(folderId);
            if (deleted) {
              restoredEntityKeys.add(`folder:${folderId}`);
            }
          }
          break;
        }

        case "library_folder_update": {
          const before = payload.before as LibraryFolderUndoSnapshot | undefined;
          if (before && libraryService.repo.getFolderById(before.folderId)) {
            libraryService.updateFolder(before.folderId, {
              name: before.name,
              parentId: before.parentId,
              description: before.description,
              notes: before.notes,
              color: before.color,
            });
            restoredEntityKeys.add(`folder:${before.folderId}`);
          }
          break;
        }

        case "library_root_mount": {
          const rootId = typeof payload.rootId === "string" ? payload.rootId : null;
          if (rootId && libraryService.repo.getRootById(rootId)) {
            libraryService.unmountRoot(rootId);
            restoredEntityKeys.add(`root:${rootId}`);
          }
          break;
        }

        case "library_root_update": {
          const before = payload.before as
            | { rootId: string; name: string; description: string }
            | undefined;
          if (before && libraryService.repo.getRootById(before.rootId)) {
            libraryService.updateRoot(before.rootId, {
              name: before.name,
              description: before.description,
            });
            restoredEntityKeys.add(`root:${before.rootId}`);
          }
          break;
        }

        case "library_root_unmount": {
          const before = payload.before as
            | { dir: string; name: string; description: string }
            | undefined;
          if (before && existsSync(before.dir)) {
            await libraryService.mountExternalDirectory({
              dir: before.dir,
              name: before.name,
              description: before.description,
            });
            restoredEntityKeys.add(`root_dir:${before.dir}`);
          }
          break;
        }

        case "brand_update": {
          const before = payload.before as GlobalBrandKitRecord | undefined;
          if (before && brandKitService.getBrandKit(before.id)) {
            brandKitService.updateBrandKit(before.id, {
              name: before.name,
              tagline: before.tagline,
              colors: before.colors,
              typography: before.typography,
              motion: before.motion,
              logoPath: before.logoPath,
              rules: before.rules,
            });
            studioHandle.emitBrandKitsChange("updated", { kitId: before.id });
            restoredEntityKeys.add(`brand:${before.id}`);
          }
          break;
        }

        case "project_update": {
          const beforeProject = payload.beforeProject as ProjectRecord | undefined;
          const indexMirror = payload.indexMirror as FileMirrorSnapshot | undefined;
          if (beforeProject && projectsRepo.getById(beforeProject.id)) {
            projectsRepo.update(beforeProject.id, {
              name: beforeProject.name,
              description: beforeProject.description,
              aspectRatio: beforeProject.aspectRatio,
              width: beforeProject.width,
              height: beforeProject.height,
              fps: beforeProject.fps,
              duration: beforeProject.duration,
            });
            if (indexMirror && indexMirror.existed && typeof indexMirror.content === "string") {
              restoreFileMirror(indexMirror);
              studioHandle.invalidateProjectSignature(beforeProject.dir);
              studioHandle.emitFileChange(beforeProject.id, "index.html");
            }
            studioHandle.emitProjectsChange("updated", beforeProject.id);
            restoredEntityKeys.add(`project_meta:${beforeProject.id}`);
          }
          break;
        }

        case "project_import_dir": {
          const projectId = typeof payload.projectId === "string" ? payload.projectId : null;
          if (projectId && projectsRepo.getById(projectId)) {
            const removed = projectService.unregisterImportedProject(projectId);
            studioHandle.unwatchProject(removed.dir);
            studioHandle.emitProjectsChange("unregistered", removed.id);
            restoredEntityKeys.add(`project_import:${projectId}`);
          }
          break;
        }

        case "project_unregister": {
          const before = payload.before as { dir: string; name: string } | undefined;
          if (before && existsSync(before.dir) && !projectsRepo.getByDir(before.dir)) {
            const reimported = await projectService.importProject({
              dir: before.dir,
              name: before.name,
            });
            studioHandle.ensureProjectWatched(reimported.id, reimported.dir);
            studioHandle.emitProjectsChange("imported", reimported.id);
            restoredEntityKeys.add(`project_dir:${before.dir}`);
          }
          break;
        }

        case "project_configure_references": {
          const projectId = typeof payload.projectId === "string" ? payload.projectId : null;
          const mirrors = Array.isArray(payload.mirrors)
            ? (payload.mirrors as FileMirrorSnapshot[])
            : [];
          for (const m of mirrors) {
            restoreFileMirror(m);
          }
          if (projectId) {
            studioHandle.emitReferencesChange(projectId, "updated");
            restoredEntityKeys.add(`project_refs:${projectId}`);
          }
          break;
        }

        case "project_configure_brand_kit": {
          const projectId = typeof payload.projectId === "string" ? payload.projectId : null;
          const projectDir = typeof payload.projectDir === "string" ? payload.projectDir : null;
          const frameMirror = payload.frameMirror as FileMirrorSnapshot | undefined;
          const cacheMirror = payload.cacheMirror as FileMirrorSnapshot | undefined;
          if (projectDir && existsSync(projectDir)) {
            if (frameMirror && !frameMirror.existed) {
              detachProjectBrandKit(projectDir);
            } else {
              if (frameMirror) restoreFileMirror(frameMirror);
              if (cacheMirror) restoreFileMirror(cacheMirror);
            }
            studioHandle.invalidateProjectSignature(projectDir);
            if (projectId) {
              studioHandle.emitFileChange(projectId, "frame.md");
              studioHandle.emitBrandKitsChange(
                frameMirror?.existed ? "project_bound" : "project_detached",
                { projectId },
              );
              restoredEntityKeys.add(`project_brand:${projectId}`);
            }
          }
          break;
        }

        case "project_configure_script": {
          const projectId = typeof payload.projectId === "string" ? payload.projectId : null;
          const projectDir = typeof payload.projectDir === "string" ? payload.projectDir : null;
          const scriptMirror = payload.scriptMirror as FileMirrorSnapshot | undefined;
          if (scriptMirror) {
            restoreFileMirror(scriptMirror);
            if (projectDir) studioHandle.invalidateProjectSignature(projectDir);
            if (projectId) {
              studioHandle.emitFileChange(projectId, "script.md");
              restoredEntityKeys.add(`project_script:${projectId}`);
            }
          }
          break;
        }

        case "project_insert_motion": {
          const project = typeof payload.projectId === "string" ? projectsRepo.getById(payload.projectId) : null;
          const insertion = payload.insertion as MotionInsertion | undefined;
          if (project && insertion && existsSync(project.dir)) {
            unmountMotion(project.dir, insertion);
            studioHandle.invalidateProjectSignature(project.dir);
            studioHandle.emitFileChange(project.id, "index.html");
          }
          break;
        }

        default:
          break;
      }

      this.deps.db
        .query(
          "UPDATE app_turn_journal SET rolled_back = 1, rolled_back_at = ? WHERE id = ?",
        )
        .run(now, row.id);
      restoredCount += 1;
    }
    return { restoredCount, restoredEntityKeys };
  }

  /**
   * Undoes what the given turns of a project session changed outside the project's own files. A change that
   * can't be put back is reported and doesn't stop the others.
   */
  async rewindTurns(
    sessionId: string,
    turnIds: readonly string[],
  ): Promise<{ restoredCount: number; preservedNonReversibleCount: number; failed: string[] }> {
    return this.withSessionUndoLock(sessionId, async () => {
      const now = Date.now();
      let restoredCount = 0;
      let preservedNonReversibleCount = 0;
      const failed: string[] = [];
      for (const turnId of [...turnIds].reverse()) {
        const rows = this.deps.db
          .query<AppTurnJournalRow, [string, string]>(
            "SELECT * FROM app_turn_journal WHERE turn_id = ? AND session_id = ? AND rolled_back = 0 ORDER BY seq_order DESC",
          )
          .all(turnId, sessionId);
        for (const row of rows) {
          if (row.reversible !== 1) {
            preservedNonReversibleCount += 1;
            continue;
          }
          try {
            restoredCount += (await this.restoreRows([row], now)).restoredCount;
          } catch (err) {
            failed.push(`${row.label}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (rows.length > 0) this.finalizeTurnSummary(turnId);
      }
      return { restoredCount, preservedNonReversibleCount, failed };
    });
  }

  async undoTurn(
    sessionId: string,
    turnId: string,
  ): Promise<{
    restoredCount: number;
    preservedNonReversibleCount: number;
    rolledBackTurnIds: string[];
    summary: AppTurnActionSummary;
    turns: AgentTurn[];
  }> {
    return this.withSessionUndoLock(sessionId, () => this.undoTurnLocked(sessionId, turnId));
  }

  private async undoTurnLocked(
    sessionId: string,
    turnId: string,
  ): Promise<{
    restoredCount: number;
    preservedNonReversibleCount: number;
    rolledBackTurnIds: string[];
    summary: AppTurnActionSummary;
    turns: AgentTurn[];
  }> {
    const rows = this.deps.db
      .query<AppTurnJournalRow, [string, string]>(
        "SELECT * FROM app_turn_journal WHERE turn_id = ? AND session_id = ? ORDER BY seq_order DESC",
      )
      .all(turnId, sessionId);

    if (rows.length === 0) {
      throw new Error("Turn has no recorded application-level actions to undo");
    }

    const reversibleRows = rows.filter((r) => r.reversible === 1 && r.rolled_back === 0);
    const preservedNonReversibleCount = rows.filter((r) => r.reversible === 0).length;

    if (reversibleRows.length === 0) {
      if (rows.some((r) => r.reversible === 1 && r.rolled_back === 1)) {
        throw new Error("This application turn has already been rolled back");
      }
      throw new Error(
        "Turn only contains non-reversible creation actions (preserved under Zero Physical Delete)",
      );
    }

    const now = Date.now();
    const { restoredCount, restoredEntityKeys } = await this.restoreRows(reversibleRows, now);

    // Rebase/supersede overlapping entity snapshots in any later turns of the same session
    // so out-of-order Undo (e.g. Undo Turn 1 before Turn 2) never leaves stale snapshots in Turn 2
    // that would resurrect Turn 1's undone mutations if Turn 2 is undone afterward.
    const rolledBackTurnIds: string[] = [turnId];
    if (restoredEntityKeys.size > 0) {
      const orderedTurns = this.deps.sessionsRepo.listTurns(sessionId);
      const targetIdx = orderedTurns.findIndex((t) => t.id === turnId);
      const laterTurnIds =
        targetIdx >= 0
          ? orderedTurns
              .slice(targetIdx + 1)
              .filter((t) => t.status !== "rolled_back")
              .map((t) => t.id)
          : [];

      const touchedLaterTurns = new Set<string>();
      for (const laterTid of laterTurnIds) {
        const laterRows = this.deps.db
          .query<AppTurnJournalRow, [string, string]>(
            "SELECT * FROM app_turn_journal WHERE turn_id = ? AND session_id = ? AND reversible = 1 AND rolled_back = 0 ORDER BY seq_order ASC",
          )
          .all(laterTid, sessionId);

        for (const lRow of laterRows) {
          const lPayload = safeParseObject(lRow.undo_payload_json);
          if (lRow.action_kind === "library_batch_organize") {
            const items = Array.isArray(lPayload.beforeItems)
              ? (lPayload.beforeItems as LibraryItemUndoSnapshot[])
              : [];
            const remaining = items.filter((it) => !restoredEntityKeys.has(`item:${it.itemId}`));
            if (remaining.length !== items.length) {
              touchedLaterTurns.add(laterTid);
              if (remaining.length === 0) {
                this.deps.db
                  .query(
                    "UPDATE app_turn_journal SET rolled_back = 1, rolled_back_at = ? WHERE id = ?",
                  )
                  .run(now, lRow.id);
              } else {
                this.deps.db
                  .query(
                    "UPDATE app_turn_journal SET item_count = ?, undo_payload_json = ? WHERE id = ?",
                  )
                  .run(
                    remaining.length,
                    JSON.stringify({ ...lPayload, beforeItems: remaining }),
                    lRow.id,
                  );
              }
            }
            continue;
          }

          let rowKey: string | null = null;
          switch (lRow.action_kind) {
            case "library_item_update": {
              const snap = lPayload.before as LibraryItemUndoSnapshot | undefined;
              if (snap?.itemId) rowKey = `item:${snap.itemId}`;
              break;
            }
            case "library_folder_update": {
              const before = lPayload.before as LibraryFolderUndoSnapshot | undefined;
              if (before?.folderId) rowKey = `folder:${before.folderId}`;
              break;
            }
            case "library_root_mount": {
              if (typeof lPayload.rootId === "string") rowKey = `root:${lPayload.rootId}`;
              break;
            }
            case "library_root_update": {
              const before = lPayload.before as { rootId?: string } | undefined;
              if (before?.rootId) rowKey = `root:${before.rootId}`;
              break;
            }
            case "library_root_unmount": {
              const before = lPayload.before as { dir?: string } | undefined;
              if (before?.dir) rowKey = `root_dir:${before.dir}`;
              break;
            }
            case "brand_update": {
              const before = lPayload.before as GlobalBrandKitRecord | undefined;
              if (before?.id) rowKey = `brand:${before.id}`;
              break;
            }
            case "project_update": {
              const beforeProject = lPayload.beforeProject as ProjectRecord | undefined;
              if (beforeProject?.id) rowKey = `project_meta:${beforeProject.id}`;
              break;
            }
            case "project_import_dir": {
              if (typeof lPayload.projectId === "string") {
                rowKey = `project_import:${lPayload.projectId}`;
              }
              break;
            }
            case "project_unregister": {
              const before = lPayload.before as { dir?: string } | undefined;
              if (before?.dir) rowKey = `project_dir:${before.dir}`;
              break;
            }
            case "project_configure_references": {
              if (typeof lPayload.projectId === "string") {
                rowKey = `project_refs:${lPayload.projectId}`;
              }
              break;
            }
            case "project_configure_brand_kit": {
              if (typeof lPayload.projectId === "string") {
                rowKey = `project_brand:${lPayload.projectId}`;
              }
              break;
            }
            case "project_configure_script": {
              if (typeof lPayload.projectId === "string") {
                rowKey = `project_script:${lPayload.projectId}`;
              }
              break;
            }
            default:
              break;
          }

          if (rowKey && restoredEntityKeys.has(rowKey)) {
            touchedLaterTurns.add(laterTid);
            this.deps.db
              .query(
                "UPDATE app_turn_journal SET rolled_back = 1, rolled_back_at = ? WHERE id = ?",
              )
              .run(now, lRow.id);
          }
        }
      }

      for (const laterTid of touchedLaterTurns) {
        const laterSummary = this.buildTurnSummary(laterTid);
        if (!laterSummary) continue;
        if (laterSummary.rolledBack) {
          this.deps.sessionsRepo.markSingleTurnRolledBack(sessionId, laterTid, laterSummary);
          rolledBackTurnIds.push(laterTid);
        } else {
          this.deps.sessionsRepo.setTurnAppSummary(laterTid, laterSummary);
        }
      }
    }

    const summary = this.buildTurnSummary(turnId)!;
    const turns = this.deps.sessionsRepo.markSingleTurnRolledBack(sessionId, turnId, summary);

    return {
      restoredCount,
      preservedNonReversibleCount,
      rolledBackTurnIds,
      summary,
      turns,
    };
  }
}
