import type {
  CreateProjectRequest,
  ImportProjectRequest,
  PendingEditKind,
  PendingScriptEditRef,
  UpdateProjectRequest,
  UpsertSkillRequest,
} from "@cut/shared";
import { Hono } from "hono";
import type { PendingEditsRepo } from "../db/pendingEditsRepo.js";
import { SPEC_KEYS } from "../projects/compositionSpecs.js";
import { FsAccessDeniedError, FsNotFoundError } from "../projects/fsBrowse.js";
import { uploadProjectReferences } from "../media/referenceService.js";
import { MAX_REFERENCE_UPLOAD_BYTES, type ProjectService } from "../projects/projectService.js";
import { lintSkillMarkdown } from "../projects/skillLinter.js";
import {
  SkillInvalidNameError,
  SkillProtectedError,
  SkillValidationError,
  type SkillsService,
} from "../projects/skillsService.js";

export interface ProjectRoutesDeps {
  projectService: ProjectService;
  skillsService: SkillsService;
  pendingEditsRepo: PendingEditsRepo;
  onProjectCreated?: (projectId: string, dir: string, reason?: "created" | "imported") => void;
  onProjectUpdated?: (projectId: string, indexHtmlChanged: boolean) => void;
  onProjectDeleted?: (projectId: string, dir: string) => void;
  onReferencesMutated?: (projectId: string, reason?: "updated" | "reordered" | "analyzed" | "reconciled") => void;
}

export function createProjectRoutes(deps: ProjectRoutesDeps): Hono {
  const app = new Hono();

  app.get("/api/cut/projects", (c) => {
    return c.json({ projects: deps.projectService.listProjects() });
  });

  app.post("/api/cut/projects", async (c) => {
    const body = (await c.req.json().catch(() => null)) as CreateProjectRequest | null;
    if (!body || typeof body.name !== "string" || !body.name.trim()) {
      return c.json({ error: "Project name is required" }, 400);
    }
    try {
      const result = await deps.projectService.createProject(body);
      deps.onProjectCreated?.(result.project.id, result.project.dir, "created");
      return c.json(result, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  app.post("/api/cut/projects/import", async (c) => {
    const body = (await c.req.json().catch(() => null)) as ImportProjectRequest | null;
    if (!body || typeof body.dir !== "string" || !body.dir.trim()) {
      return c.json({ error: "dir is required" }, 400);
    }
    try {
      const project = await deps.projectService.importProject(body);
      deps.onProjectCreated?.(project.id, project.dir, "imported");
      return c.json({ project }, 200);
    } catch (err) {
      if (err instanceof FsAccessDeniedError) {
        return c.json({ error: err.message }, 403);
      }
      if (err instanceof FsNotFoundError) {
        return c.json({ error: err.message }, 404);
      }
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  app.patch("/api/cut/projects/:id", async (c) => {
    const id = c.req.param("id");
    const body = (await c.req.json().catch(() => null)) as UpdateProjectRequest | null;
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const before = deps.projectService.getProject(id);
    if (!before) return c.json({ error: "Project not found" }, 404);
    try {
      const project = deps.projectService.updateProject(id, body, { syncIndexHtml: true });
      if (!project) return c.json({ error: "Project not found" }, 404);
      deps.onProjectUpdated?.(id, SPEC_KEYS.some((key) => project[key] !== before[key]));
      return c.json({ project });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  app.delete("/api/cut/projects/:id", async (c) => {
    const id = c.req.param("id");
    const existing = deps.projectService.getProject(id);
    if (!existing) return c.json({ error: "Project not found" }, 404);

    let deleteFiles = c.req.query("deleteFiles") === "true";
    if (!deleteFiles) {
      const body = (await c.req.json().catch(() => null)) as { deleteFiles?: boolean } | null;
      if (body?.deleteFiles === true) deleteFiles = true;
    }

    const ok = deps.projectService.deleteProject(id, deleteFiles);
    if (!ok) return c.json({ error: "Project not found" }, 404);
    deps.onProjectDeleted?.(id, existing.dir);
    return c.json({ ok: true });
  });

  app.post("/api/cut/projects/:id/reference", async (c) => {
    const id = c.req.param("id");
    const project = deps.projectService.getProject(id);
    if (!project) return c.json({ error: "Project not found" }, 404);

    const formData = await c.req.formData().catch(() => null);
    if (!formData) {
      return c.json({ error: "Expected multipart form data" }, 400);
    }
    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      return c.json({ error: "Missing 'file' field in multipart upload" }, 400);
    }
    if (fileEntry.size > MAX_REFERENCE_UPLOAD_BYTES) {
      return c.json({ error: "File exceeds 512 MiB limit" }, 413);
    }

    try {
      const result = await uploadProjectReferences(id, project.dir, [fileEntry], {
        legacyAssetsRoot: true,
      });
      const added = result.added[0];
      if (!added) {
        return c.json({ error: result.skipped[0]?.reason ?? "Failed to save reference video" }, 400);
      }
      deps.onReferencesMutated?.(id, "updated");
      return c.json(
        {
          filename: added.filename,
          relativePath: added.relativePath,
          size: added.fileSize,
          referenceId: added.id,
          storageLocation: added.storageLocation,
        },
        201,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  app.post("/api/cut/projects/:id/annotations", async (c) => {
    const id = c.req.param("id");
    const project = deps.projectService.getProject(id);
    if (!project) return c.json({ error: "Project not found" }, 404);

    const contentType = c.req.header("content-type") ?? "";
    let pngBytes: Buffer | null = null;

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData().catch(() => null);
      const fileEntry = formData?.get("file");
      if (fileEntry instanceof File) {
        pngBytes = Buffer.from(await fileEntry.arrayBuffer());
      }
    } else {
      const body = (await c.req.json().catch(() => null)) as { dataUrl?: string } | null;
      if (typeof body?.dataUrl === "string") {
        const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(body.dataUrl.trim());
        if (!match?.[1]) {
          return c.json({ error: "Invalid PNG dataUrl" }, 400);
        }
        pngBytes = Buffer.from(match[1], "base64");
      }
    }

    if (!pngBytes || pngBytes.length === 0) {
      return c.json({ error: "Missing PNG annotation data" }, 400);
    }

    const saved = deps.projectService.saveAnnotationImage(id, pngBytes);
    return c.json(saved, 201);
  });

  app.get("/api/cut/projects/:id/annotations/:filename", (c) => {
    const id = c.req.param("id");
    const filename = c.req.param("filename");
    try {
      const data = deps.projectService.readAnnotationImage(id, filename);
      if (!data) return c.json({ error: "Annotation not found" }, 404);
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "private, max-age=3600",
        },
      });
    } catch (err) {
      if (err instanceof FsAccessDeniedError) {
        return c.json({ error: err.message }, 403);
      }
      return c.json({ error: "Failed to read annotation" }, 500);
    }
  });

  app.get("/api/skills", (c) => {
    return c.json({ skills: deps.skillsService.listSkills() });
  });

  app.post("/api/skills/lint", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { content?: unknown } | null;
    if (!body || typeof body.content !== "string") {
      return c.json({ error: "content must be a string" }, 400);
    }
    const { valid, issues, frontmatter } = lintSkillMarkdown(body.content);
    return c.json({ report: { valid, issues }, frontmatter });
  });

  app.get("/api/skills/:name", (c) => {
    const name = c.req.param("name");
    try {
      const skill = deps.skillsService.getSkillDetail(name);
      if (!skill) return c.json({ error: `Skill not found: ${name}` }, 404);
      return c.json({ skill });
    } catch (err) {
      if (err instanceof SkillInvalidNameError) {
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : "Failed to load skill" }, 500);
    }
  });

  app.put("/api/skills/:name", async (c) => {
    const name = c.req.param("name");
    const body = (await c.req.json().catch(() => null)) as UpsertSkillRequest | null;
    if (!body || typeof body.content !== "string") {
      return c.json({ error: "content string is required" }, 400);
    }
    try {
      const skill = deps.skillsService.upsertSkill(name, body);
      return c.json({ skill });
    } catch (err) {
      if (err instanceof SkillInvalidNameError) {
        return c.json({ error: err.message }, 400);
      }
      if (err instanceof SkillValidationError) {
        return c.json({ error: err.message, issues: err.issues }, 422);
      }
      return c.json({ error: err instanceof Error ? err.message : "Failed to save skill" }, 500);
    }
  });

  app.delete("/api/skills/:name", (c) => {
    const name = c.req.param("name");
    const force = c.req.query("force") === "true";
    try {
      const deleted = deps.skillsService.deleteSkill(name, { force });
      if (!deleted) return c.json({ error: `Skill not found: ${name}` }, 404);
      return c.json({ ok: true });
    } catch (err) {
      if (err instanceof SkillInvalidNameError) {
        return c.json({ error: err.message }, 400);
      }
      if (err instanceof SkillProtectedError) {
        return c.json({ error: err.message }, 403);
      }
      return c.json({ error: err instanceof Error ? err.message : "Failed to delete skill" }, 500);
    }
  });

  // ── Pending Video Edits CRUD ──────────────────────────────────────────────

  app.get("/api/projects/:id/pending-edits", (c) => {
    const id = c.req.param("id");
    if (!deps.projectService.getProject(id)) {
      return c.json({ error: "Project not found" }, 404);
    }
    return c.json({ edits: deps.pendingEditsRepo.listByProject(id) });
  });

  app.post("/api/projects/:id/pending-edits", async (c) => {
    const id = c.req.param("id");
    if (!deps.projectService.getProject(id)) {
      return c.json({ error: "Project not found" }, 404);
    }
    const body = (await c.req.json().catch(() => null)) as {
      sessionId?: string | null;
      kind?: PendingEditKind;
      compositionPath?: string;
      time?: number;
      endTime?: number;
      note?: string;
      element?: Record<string, unknown>;
      pin?: { x: number; y: number; normX: number; normY: number };
      strokes?: Array<{ color: string; width: number; points: Array<{ x: number; y: number }> }>;
      scriptEdit?: PendingScriptEditRef;
      annotationImagePath?: string;
      annotationImageUrl?: string;
    } | null;

    if (
      !body ||
      !body.kind ||
      !["select", "draw", "comment", "timeline_range", "script_edit"].includes(body.kind)
    ) {
      return c.json({ error: "Valid pending edit kind is required" }, 400);
    }

    const edit = deps.pendingEditsRepo.create({
      projectId: id,
      sessionId: body.sessionId ?? null,
      kind: body.kind,
      compositionPath: body.compositionPath || "index.html",
      time: typeof body.time === "number" && Number.isFinite(body.time) ? body.time : 0,
      endTime: typeof body.endTime === "number" && Number.isFinite(body.endTime) ? body.endTime : undefined,
      note: typeof body.note === "string" ? body.note : "",
      element: body.element as never,
      pin: body.pin,
      strokes: body.strokes,
      scriptEdit: body.scriptEdit,
      annotationImagePath: body.annotationImagePath,
      annotationImageUrl: body.annotationImageUrl,
    });
    return c.json({ edit }, 201);
  });

  app.patch("/api/pending-edits/:editId", async (c) => {
    const editId = c.req.param("editId");
    const body = (await c.req.json().catch(() => null)) as {
      note?: string;
      time?: number;
      endTime?: number;
      sessionId?: string | null;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    const updated = deps.pendingEditsRepo.update(editId, body);
    if (!updated) return c.json({ error: "Pending edit not found" }, 404);
    return c.json({ edit: updated });
  });

  app.delete("/api/pending-edits/:editId", (c) => {
    const ok = deps.pendingEditsRepo.delete(c.req.param("editId"));
    if (!ok) return c.json({ error: "Pending edit not found" }, 404);
    return c.json({ ok: true });
  });

  app.delete("/api/projects/:id/pending-edits", (c) => {
    const id = c.req.param("id");
    if (!deps.projectService.getProject(id)) {
      return c.json({ error: "Project not found" }, 404);
    }
    const removed = deps.pendingEditsRepo.deleteByProject(id);
    return c.json({ ok: true, removed });
  });

  return app;
}
