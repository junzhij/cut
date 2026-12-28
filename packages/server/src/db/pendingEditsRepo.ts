import type { Database } from "bun:sqlite";
import type {
  DrawStroke,
  PendingEditElementRef,
  PendingEditKind,
  PendingScriptEditRef,
  PendingVideoEdit,
} from "@cut/shared";
import { randomUUID } from "node:crypto";

interface PendingEditRow {
  id: string;
  project_id: string;
  session_id: string | null;
  kind: PendingEditKind;
  composition_path: string;
  time: number;
  end_time: number | null;
  note: string;
  element_json: string | null;
  pin_json: string | null;
  strokes_json: string | null;
  script_edit_json: string | null;
  annotation_image_path: string | null;
  annotation_image_url: string | null;
  created_at: number;
}

function safeParse<T>(raw: string | null): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function rowToPendingEdit(row: PendingEditRow): PendingVideoEdit {
  return {
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    kind: row.kind,
    compositionPath: row.composition_path,
    time: row.time,
    endTime: row.end_time ?? undefined,
    note: row.note,
    element: safeParse<PendingEditElementRef>(row.element_json),
    pin: safeParse<PendingVideoEdit["pin"]>(row.pin_json),
    strokes: safeParse<DrawStroke[]>(row.strokes_json),
    scriptEdit: safeParse<PendingScriptEditRef>(row.script_edit_json),
    annotationImagePath: row.annotation_image_path ?? undefined,
    annotationImageUrl: row.annotation_image_url ?? undefined,
    createdAt: row.created_at,
  };
}

export interface CreatePendingEditInput {
  id?: string;
  projectId: string;
  sessionId?: string | null;
  kind: PendingEditKind;
  compositionPath: string;
  time: number;
  endTime?: number;
  note?: string;
  element?: PendingEditElementRef;
  pin?: PendingVideoEdit["pin"];
  strokes?: DrawStroke[];
  scriptEdit?: PendingScriptEditRef;
  annotationImagePath?: string;
  annotationImageUrl?: string;
}

export class PendingEditsRepo {
  constructor(private readonly db: Database) {}

  listByProject(projectId: string): PendingVideoEdit[] {
    const rows = this.db
      .query<PendingEditRow, [string]>(
        "SELECT * FROM pending_edits WHERE project_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(projectId);
    return rows.map(rowToPendingEdit);
  }

  getById(id: string): PendingVideoEdit | null {
    const row = this.db
      .query<PendingEditRow, [string]>("SELECT * FROM pending_edits WHERE id = ?")
      .get(id);
    return row ? rowToPendingEdit(row) : null;
  }

  getByIds(ids: readonly string[]): PendingVideoEdit[] {
    if (ids.length === 0) return [];
    const placeholders = ids.map(() => "?").join(", ");
    const rows = this.db
      .query<PendingEditRow, string[]>(
        `SELECT * FROM pending_edits WHERE id IN (${placeholders}) ORDER BY created_at ASC`,
      )
      .all(...ids);
    return rows.map(rowToPendingEdit);
  }

  create(input: CreatePendingEditInput): PendingVideoEdit {
    const id = input.id ?? `edit_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO pending_edits (
          id, project_id, session_id, kind, composition_path, time, end_time,
          note, element_json, pin_json, strokes_json, script_edit_json,
          annotation_image_path, annotation_image_url, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId,
        input.sessionId ?? null,
        input.kind,
        input.compositionPath,
        input.time,
        input.endTime ?? null,
        input.note ?? "",
        input.element ? JSON.stringify(input.element) : null,
        input.pin ? JSON.stringify(input.pin) : null,
        input.strokes ? JSON.stringify(input.strokes) : null,
        input.scriptEdit ? JSON.stringify(input.scriptEdit) : null,
        input.annotationImagePath ?? null,
        input.annotationImageUrl ?? null,
        now,
      );
    return this.getById(id)!;
  }

  update(
    id: string,
    patch: { note?: string; time?: number; endTime?: number; sessionId?: string | null },
  ): PendingVideoEdit | null {
    const existing = this.getById(id);
    if (!existing) return null;
    this.db
      .query(
        `UPDATE pending_edits
         SET note = ?,
             time = ?,
             end_time = ?,
             session_id = ?
         WHERE id = ?`,
      )
      .run(
        patch.note ?? existing.note,
        patch.time ?? existing.time,
        patch.endTime !== undefined ? patch.endTime : (existing.endTime ?? null),
        patch.sessionId !== undefined ? patch.sessionId : (existing.sessionId ?? null),
        id,
      );
    return this.getById(id);
  }

  delete(id: string): boolean {
    const res = this.db.query("DELETE FROM pending_edits WHERE id = ?").run(id);
    return res.changes > 0;
  }

  deleteByIds(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => "?").join(", ");
    const res = this.db
      .query(`DELETE FROM pending_edits WHERE id IN (${placeholders})`)
      .run(...ids);
    return res.changes;
  }

  deleteByProject(projectId: string): number {
    const res = this.db.query("DELETE FROM pending_edits WHERE project_id = ?").run(projectId);
    return res.changes;
  }
}
