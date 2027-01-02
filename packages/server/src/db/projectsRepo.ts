import type { Database } from "bun:sqlite";
import type { AspectRatioPreset, ProjectCreationMode, ProjectRecord, ProjectSource } from "@cut/shared";

interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  dir: string;
  source: ProjectSource;
  description: string | null;
  mode: ProjectCreationMode | null;
  aspect_ratio: AspectRatioPreset;
  width: number;
  height: number;
  fps: number;
  duration: number;
  skills_linked: number;
  created_at: number;
  updated_at: number;
}

function rowToProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    dir: row.dir,
    source: row.source,
    description: row.description ?? "",
    mode: row.mode ?? "blank",
    aspectRatio: row.aspect_ratio,
    width: row.width,
    height: row.height,
    fps: row.fps,
    duration: row.duration,
    skillsLinked: row.skills_linked === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface InsertProjectInput {
  id: string;
  name: string;
  slug: string;
  dir: string;
  source: ProjectSource;
  description?: string;
  mode?: ProjectCreationMode;
  aspectRatio: AspectRatioPreset;
  width: number;
  height: number;
  fps: number;
  duration: number;
  skillsLinked: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface PatchProjectInput {
  name?: string;
  description?: string;
  aspectRatio?: AspectRatioPreset;
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  skillsLinked?: boolean;
}

export class ProjectsRepo {
  constructor(private readonly db: Database) {}

  list(): ProjectRecord[] {
    const rows = this.db
      .query<ProjectRow, []>("SELECT * FROM projects ORDER BY updated_at DESC, created_at DESC")
      .all();
    return rows.map(rowToProject);
  }

  getById(id: string): ProjectRecord | null {
    const row = this.db
      .query<ProjectRow, [string]>("SELECT * FROM projects WHERE id = ?")
      .get(id);
    return row ? rowToProject(row) : null;
  }

  getBySlug(slug: string): ProjectRecord | null {
    const row = this.db
      .query<ProjectRow, [string]>("SELECT * FROM projects WHERE slug = ?")
      .get(slug);
    return row ? rowToProject(row) : null;
  }

  getByDir(dir: string): ProjectRecord | null {
    const row = this.db
      .query<ProjectRow, [string]>("SELECT * FROM projects WHERE dir = ?")
      .get(dir);
    return row ? rowToProject(row) : null;
  }

  create(input: InsertProjectInput): ProjectRecord {
    const now = Date.now();
    const createdAt = input.createdAt ?? now;
    const updatedAt = input.updatedAt ?? now;
    this.db
      .query(
        `INSERT INTO projects (
          id, name, slug, dir, source, description, mode,
          aspect_ratio, width, height, fps, duration, skills_linked,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.name,
        input.slug,
        input.dir,
        input.source,
        input.description ?? "",
        input.mode ?? "blank",
        input.aspectRatio,
        input.width,
        input.height,
        input.fps,
        input.duration,
        input.skillsLinked ? 1 : 0,
        createdAt,
        updatedAt,
      );
    return this.getById(input.id)!;
  }

  update(id: string, patch: PatchProjectInput): ProjectRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const updatedAt = Date.now();
    this.db
      .query(
        `UPDATE projects
         SET name = ?,
             description = ?,
             aspect_ratio = ?,
             width = ?,
             height = ?,
             fps = ?,
             duration = ?,
             skills_linked = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.description ?? existing.description ?? "",
        patch.aspectRatio ?? existing.aspectRatio,
        patch.width ?? existing.width,
        patch.height ?? existing.height,
        patch.fps ?? existing.fps,
        patch.duration ?? existing.duration,
        (patch.skillsLinked ?? existing.skillsLinked) ? 1 : 0,
        updatedAt,
        id,
      );
    return this.getById(id);
  }

  /** Records what index.html already says, so it does not count as an edit (`updated_at` stays). */
  setSpecs(
    id: string,
    specs: Pick<ProjectRecord, "aspectRatio" | "width" | "height" | "fps" | "duration">,
  ): void {
    this.db
      .query(
        "UPDATE projects SET aspect_ratio = ?, width = ?, height = ?, fps = ?, duration = ? WHERE id = ?",
      )
      .run(specs.aspectRatio, specs.width, specs.height, specs.fps, specs.duration, id);
  }

  touch(id: string): void {
    this.db.query("UPDATE projects SET updated_at = ? WHERE id = ?").run(Date.now(), id);
  }

  delete(id: string): boolean {
    const res = this.db.query("DELETE FROM projects WHERE id = ?").run(id);
    return res.changes > 0;
  }
}
