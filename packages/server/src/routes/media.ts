import {
  BRAND_KIT_PRESETS,
  type CreateGlobalBrandKitRequest,
  type ImportTranscriptRequest,
  type MountProjectBrandKitRequest,
  type PatchTranscriptRequest,
  type PushProjectBrandKitRequest,
  type TranscribeMediaRequest,
  type UpdateBrandKitRequest,
  type UpdateGlobalBrandKitRequest,
} from "@cut/shared";
import { getMimeType } from "@cut/studio-server";
import { Hono } from "hono";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import type { LibraryRepo } from "../db/libraryRepo.js";
import type { SettingsRepo } from "../db/settingsRepo.js";
import type { ShadowGitService } from "../git/shadowGit.js";
import {
  analyzeProjectReferenceById,
  analyzeReferenceVideo,
  buildMediaStreamUrl,
  deleteProjectBrandAsset,
  deleteProjectReference,
  detachProjectBrandKit,
  exportTranscriptCaptions,
  getProjectBrandKitState,
  getProjectReferenceIdsByPathReadOnly,
  getProjectTranscript,
  getReferenceAnalysis,
  getReferenceRecordById,
  GlobalBrandKitService,
  importTranscript,
  linkProjectAssetsAsReferences,
  listProjectMediaAssets,
  listProjectReferences,
  listProjectResources,
  MediaRouteError,
  mountProjectBrandKit,
  patchTranscriptState,
  probeMediaFile,
  probeProjectResourcePaths,
  pullProjectBrandKitFromGlobal,
  pushProjectBrandKitToGlobal,
  reorderProjectReferences,
  resolveContainedProjectFile,
  resolveReferenceFrameAbsPath,
  saveProjectBrandKit,
  syncCacheFromRestoredFrameMd,
  transcribeProjectAsset,
  updateProjectReference,
  uploadProjectBrandAsset,
  uploadProjectReferences,
} from "../media/index.js";
import { FsAccessDeniedError } from "../projects/fsBrowse.js";
import { resolveContainedCacheBucketFile } from "../projects/projectStatePaths.js";
import { MAX_REFERENCE_UPLOAD_BYTES, type ProjectService } from "../projects/projectService.js";

const ALLOWED_MEDIA_EXTS = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".avi",
  ".m4v",
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  ".ogg",
  ".flac",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".avif",
  ".svg",
]);

export interface MediaRoutesDeps {
  projectService: ProjectService;
  settingsRepo: SettingsRepo;
  globalBrandKitService: GlobalBrandKitService;
  libraryRepo?: LibraryRepo;
  shadowGit?: ShadowGitService;
  onProjectFileMutated?: (projectId: string, projectDir: string, relPath: string) => void;
  onReferencesMutated?: (projectId: string, reason?: "updated" | "reordered" | "analyzed" | "reconciled") => void;
}

function getBrandAssetMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".woff") return "font/woff";
  if (ext === ".woff2") return "font/woff2";
  if (ext === ".ttf") return "font/ttf";
  if (ext === ".otf") return "font/otf";
  return getMimeType(filePath);
}

function handleMediaError(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof MediaRouteError) {
    return c.json(
      {
        error: err.message,
        code: err.code,
        ...(err.extra ?? {}),
      },
      err.status,
    );
  }
  const msg = err instanceof Error ? err.message : String(err);
  return c.json({ error: msg }, 500);
}

function sanitizeUploadFilename(rawName: string): string {
  const ext = extname(rawName).toLowerCase();
  if (!ALLOWED_MEDIA_EXTS.has(ext)) {
    throw new MediaRouteError(400, "UNSUPPORTED_EXTENSION", `Unsupported media format: ${ext || "unknown"}`);
  }
  const base = rawName
    .slice(0, rawName.length - ext.length)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "media";
  return `${base}-${Date.now().toString(36)}${ext}`;
}

export function createMediaRoutes(deps: MediaRoutesDeps): Hono {
  const app = new Hono();

  // ── Media Assets & Upload ─────────────────────────────────────────────────

  app.get("/api/cut/projects/:id/media-assets", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const assets = await listProjectMediaAssets(project.id, project.dir);
      return c.json({ assets });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/media-upload", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);

    const formData = await c.req.formData().catch(() => null);
    const fileEntry = formData?.get("file");
    if (!(fileEntry instanceof File)) {
      return c.json({ error: "Missing 'file' field in multipart upload" }, 400);
    }
    if (fileEntry.size > MAX_REFERENCE_UPLOAD_BYTES) {
      return c.json({ error: "File exceeds 512 MiB limit" }, 413);
    }

    try {
      const filename = sanitizeUploadFilename(fileEntry.name || "media.mp4");
      const assetsDir = join(project.dir, "assets");
      mkdirSync(assetsDir, { recursive: true });
      const destPath = join(assetsDir, filename);
      const bytes = Buffer.from(await fileEntry.arrayBuffer());
      writeFileSync(destPath, bytes);
      const relPath = `assets/${filename}`;
      const ext = extname(filename).toLowerCase();
      const kind =
        [".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"].includes(ext)
          ? "video"
          : [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"].includes(ext)
            ? "audio"
            : "image";
      const probed = kind === "video" || kind === "audio" ? await probeMediaFile(destPath) : {};

      deps.onProjectFileMutated?.(project.id, project.dir, relPath);
      return c.json(
        {
          asset: {
            name: filename,
            relativePath: relPath,
            kind,
            size: bytes.length,
            ...probed,
            isReference: false,
            streamUrl: buildMediaStreamUrl(project.id, relPath),
          },
        },
        201,
      );
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Contained Media Streaming with HTTP 206 Byte Ranges ──────────────────

  app.get("/api/cut/projects/:id/media-stream/*", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);

    const prefix = `/api/cut/projects/${encodeURIComponent(c.req.param("id"))}/media-stream/`;
    const rawUrlPath = new URL(c.req.url).pathname;
    const rawPrefixAlt = `/api/cut/projects/${c.req.param("id")}/media-stream/`;
    const encodedTail = rawUrlPath.startsWith(prefix)
      ? rawUrlPath.slice(prefix.length)
      : rawUrlPath.startsWith(rawPrefixAlt)
        ? rawUrlPath.slice(rawPrefixAlt.length)
        : "";

    let relPath: string;
    try {
      relPath = encodedTail
        .split("/")
        .map((seg) => decodeURIComponent(seg))
        .join("/");
    } catch {
      return c.json({ error: "Invalid URL encoding" }, 400);
    }

    try {
      const targetFile = resolveContainedProjectFile(project.dir, relPath);
      if (!existsSync(targetFile)) return c.json({ error: "Asset not found" }, 404);
      const st = statSync(targetFile);
      if (!st.isFile()) return c.json({ error: "Not a file" }, 400);

      const contentType = getBrandAssetMimeType(targetFile);
      const isBrandKitAsset = relPath.startsWith("assets/brand-kit/");
      const cacheControl = isBrandKitAsset ? "no-cache" : "private, max-age=300";
      const total = st.size;
      const rangeHeader = c.req.header("range");

      if (rangeHeader) {
        const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
        if (!match) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${total}` },
          });
        }
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
          return new Response(null, {
            status: 416,
            headers: { "Content-Range": `bytes */${total}` },
          });
        }
        const chunkLen = end - start + 1;
        const nodeStream = createReadStream(targetFile, { start, end });
        const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
        return new Response(webStream, {
          status: 206,
          headers: {
            "Content-Type": contentType,
            "Content-Length": String(chunkLen),
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Accept-Ranges": "bytes",
            "Cache-Control": cacheControl,
          },
        });
      }

      const nodeStream = createReadStream(targetFile);
      const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 200,
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(total),
          "Accept-Ranges": "bytes",
          "Cache-Control": cacheControl,
        },
      });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Transcript (Script Panel) ─────────────────────────────────────────────

  app.get("/api/cut/projects/:id/transcript", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(await getProjectTranscript(project.id, project.dir));
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/transcript/transcribe", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as TranscribeMediaRequest | null;
    if (!body?.assetPath) {
      return c.json({ error: "assetPath is required" }, 400);
    }
    try {
      const result = await transcribeProjectAsset(
        project.id,
        project.dir,
        body,
        deps.settingsRepo.getDecryptedEnvOverrides(),
      );
      deps.onProjectFileMutated?.(project.id, project.dir, "transcript.json");
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/transcript/import", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as ImportTranscriptRequest | null;
    if (!body || !["json", "srt", "vtt", "text"].includes(body.format)) {
      return c.json({ error: "Valid format (json, srt, vtt, text) and content are required" }, 400);
    }
    try {
      const result = await importTranscript(project.id, project.dir, body);
      deps.onProjectFileMutated?.(project.id, project.dir, "transcript.json");
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.patch("/api/cut/projects/:id/transcript", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as PatchTranscriptRequest | null;
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const result = await patchTranscriptState(project.id, project.dir, body);
      deps.onProjectFileMutated?.(project.id, project.dir, "transcript.json");
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.get("/api/cut/projects/:id/transcript/export", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const format = c.req.query("format") === "vtt" ? "vtt" : "srt";
    const excludeCut = c.req.query("excludeCut") !== "false";
    try {
      const output = await exportTranscriptCaptions(project.id, project.dir, format, excludeCut);
      const mime = format === "vtt" ? "text/vtt; charset=utf-8" : "application/x-subrip; charset=utf-8";
      return new Response(output, {
        status: 200,
        headers: {
          "Content-Type": mime,
          "Content-Disposition": `attachment; filename="transcript.${format}"`,
          "Cache-Control": "no-store",
        },
      });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Global Brand Kit Library (~/.cut/brand-kits/) ─────────────────────────

  app.get("/api/brand-kits", (c) => {
    try {
      const brandKits = deps.globalBrandKitService.listBrandKits();
      return c.json({ brandKits, presets: BRAND_KIT_PRESETS });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/brand-kits", async (c) => {
    const body = (await c.req.json().catch(() => null)) as CreateGlobalBrandKitRequest | null;
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const brandKit = deps.globalBrandKitService.createBrandKit(body, (pid) => {
        const p = deps.projectService.getProject(pid);
        return p ? { name: p.name, dir: p.dir } : null;
      });
      return c.json({ brandKit }, 201);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.get("/api/brand-kits/:kitId", (c) => {
    try {
      const brandKit = deps.globalBrandKitService.getBrandKit(c.req.param("kitId"));
      if (!brandKit) return c.json({ error: "Brand kit not found" }, 404);
      return c.json({ brandKit });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.put("/api/brand-kits/:kitId", async (c) => {
    const body = (await c.req.json().catch(() => null)) as UpdateGlobalBrandKitRequest | null;
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const brandKit = deps.globalBrandKitService.updateBrandKit(c.req.param("kitId"), body);
      return c.json({ brandKit });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.delete("/api/brand-kits/:kitId", (c) => {
    try {
      const deleted = deps.globalBrandKitService.deleteBrandKit(c.req.param("kitId"));
      if (!deleted) return c.json({ error: "Brand kit not found" }, 404);
      return c.json({ ok: true });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/brand-kits/:kitId/assets", async (c) => {
    const formData = await c.req.formData().catch(() => null);
    const fileEntry = formData?.get("file");
    if (!(fileEntry instanceof File)) {
      return c.json({ error: "Missing 'file' field" }, 400);
    }
    const rawRole = String(formData?.get("role") ?? "logo");
    const role: "logo" | "font" | "media" =
      rawRole === "font" ? "font" : rawRole === "media" ? "media" : "logo";
    try {
      const result = await deps.globalBrandKitService.uploadAsset(
        c.req.param("kitId"),
        fileEntry,
        role,
      );
      return c.json(result, 201);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.delete("/api/brand-kits/:kitId/assets/:filename", (c) => {
    try {
      const brandKit = deps.globalBrandKitService.deleteAsset(
        c.req.param("kitId"),
        decodeURIComponent(c.req.param("filename")),
      );
      return c.json({ ok: true, brandKit });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.get("/api/brand-kits/:kitId/assets/:filename", (c) => {
    try {
      const filePath = deps.globalBrandKitService.resolveAssetFile(
        c.req.param("kitId"),
        decodeURIComponent(c.req.param("filename")),
      );
      if (!filePath) return c.json({ error: "Asset not found" }, 404);
      const st = statSync(filePath);
      if (!st.isFile()) return c.json({ error: "Not a file" }, 400);
      const nodeStream = createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 200,
        headers: {
          "Content-Type": getBrandAssetMimeType(filePath),
          "Content-Length": String(st.size),
          "Cache-Control": "no-cache",
        },
      });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Project Brand Kit Binding, Materialization & Sync (`frame.md`) ────────

  app.get("/api/cut/projects/:id/brand-kit", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(
        getProjectBrandKitState(
          project.id,
          project.name,
          project.dir,
          deps.globalBrandKitService,
        ),
      );
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/brand-kit/mount", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as MountProjectBrandKitRequest;
    try {
      const { state, mutatedPaths } = mountProjectBrandKit(
        project.id,
        project.name,
        project.dir,
        body ?? {},
        deps.globalBrandKitService,
      );
      for (const rel of mutatedPaths) {
        deps.onProjectFileMutated?.(project.id, project.dir, rel);
      }
      return c.json(state);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/brand-kit/pull", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const undoSnapshotOid = deps.shadowGit
        ? await deps.shadowGit.capturePreTurnSnapshot(project.id, project.dir)
        : null;
      const { state, mutatedPaths } = pullProjectBrandKitFromGlobal(
        project.id,
        project.name,
        project.dir,
        deps.globalBrandKitService,
      );
      for (const rel of mutatedPaths) {
        deps.onProjectFileMutated?.(project.id, project.dir, rel);
      }
      return c.json({ ...state, undoSnapshotOid });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/brand-kit/push", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as PushProjectBrandKitRequest | null;
    if (!body || (body.mode !== "update_source" && body.mode !== "save_as_new")) {
      return c.json({ error: "mode ('update_source' | 'save_as_new') is required" }, 400);
    }
    try {
      const { state, savedGlobalKit } = pushProjectBrandKitToGlobal(
        project.id,
        project.name,
        project.dir,
        body,
        deps.globalBrandKitService,
      );
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json({ ...state, savedGlobalKit }, body.mode === "save_as_new" ? 201 : 200);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.put("/api/cut/projects/:id/brand-kit", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as UpdateBrandKitRequest | null;
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    try {
      const state = saveProjectBrandKit(
        project.id,
        project.name,
        project.dir,
        body,
        deps.globalBrandKitService,
      );
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json(state);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.delete("/api/cut/projects/:id/brand-kit", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const undoSnapshotOid = deps.shadowGit
        ? await deps.shadowGit.capturePreTurnSnapshot(project.id, project.dir)
        : null;
      detachProjectBrandKit(project.dir);
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json({
        ok: true,
        bound: false,
        brandKit: null,
        syncStatus: "unbound",
        globalBrandKit: null,
        undoSnapshotOid,
      });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/brand-kit/restore", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { snapshotOid?: unknown } | null;
    const snapshotOid = typeof body?.snapshotOid === "string" ? body.snapshotOid.trim() : "";
    if (!/^[0-9a-f]{40}$/i.test(snapshotOid)) {
      return c.json({ error: "Valid ShadowGit snapshotOid is required" }, 400);
    }
    if (!deps.shadowGit) {
      return c.json({ error: "ShadowGit is unavailable" }, 503);
    }
    try {
      await deps.shadowGit.restorePathsFromSnapshot(project.id, project.dir, snapshotOid, [
        "frame.md",
        "assets/brand-kit",
      ]);
      syncCacheFromRestoredFrameMd(project.name, project.dir);
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json(
        getProjectBrandKitState(
          project.id,
          project.name,
          project.dir,
          deps.globalBrandKitService,
        ),
      );
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/brand-kit/assets", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const formData = await c.req.formData().catch(() => null);
    const fileEntry = formData?.get("file");
    if (!(fileEntry instanceof File)) {
      return c.json({ error: "Missing 'file' field" }, 400);
    }
    const rawRole = String(formData?.get("role") ?? "logo");
    const role: "logo" | "font" | "media" =
      rawRole === "font" ? "font" : rawRole === "media" ? "media" : "logo";

    try {
      const result = await uploadProjectBrandAsset(
        project.id,
        project.name,
        project.dir,
        fileEntry,
        role,
        deps.globalBrandKitService,
      );
      deps.onProjectFileMutated?.(project.id, project.dir, result.asset.relativePath);
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json(result, 201);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.delete("/api/cut/projects/:id/brand-kit/assets/:filename", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const filename = decodeURIComponent(c.req.param("filename"));
      const state = deleteProjectBrandAsset(
        project.id,
        project.name,
        project.dir,
        filename,
        deps.globalBrandKitService,
      );
      deps.onProjectFileMutated?.(project.id, project.dir, `assets/brand-kit/${filename}`);
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      return c.json({ ok: true, ...state });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Project-Level Unified Resources Index & Lazy Probe ────────────────────

  app.get("/api/cut/projects/:id/resources", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const refIdsByPath = getProjectReferenceIdsByPathReadOnly(project.id, project.dir);
      const libLinks = deps.libraryRepo?.getProjectLibraryLinkMap(project.id);
      const result = await listProjectResources(project.id, project.dir, {
        referenceIdsByPath: refIdsByPath,
        libraryItemIdByPath: libLinks,
      });
      const etag = `"${result.revision}"`;
      if (c.req.header("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
      }
      c.header("ETag", etag);
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/resources/probe", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { paths?: unknown } | null;
    if (!body || !Array.isArray(body.paths)) {
      return c.json({ error: "paths array is required" }, 400);
    }
    try {
      const probed = await probeProjectResourcePaths(
        project.id,
        project.dir,
        body.paths.filter((p): p is string => typeof p === "string"),
      );
      return c.json({ probed });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── RO-Capable MCP Artifact Cache Streaming (frames | previews) ──────────

  app.get("/api/cut/projects/:id/cache/:bucket/:filename", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const bucket = c.req.param("bucket");
    if (bucket !== "frames" && bucket !== "previews") {
      return c.json({ error: "Invalid cache bucket" }, 400);
    }
    const filename = decodeURIComponent(c.req.param("filename"));
    let targetFile: string | null;
    try {
      targetFile = resolveContainedCacheBucketFile(project.id, project.dir, bucket, filename);
    } catch (err) {
      if (err instanceof FsAccessDeniedError) return c.json({ error: err.message }, 403);
      throw err;
    }
    if (!targetFile) return c.json({ error: "Cache artifact not found" }, 404);
    const body = readFileSync(targetFile);
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        "Content-Type": getMimeType(targetFile),
        "Cache-Control": "private, max-age=300",
      },
    });
  });

  // ── Multi-Reference Videos CRUD, Link, Reorder, Stream & Keyframes ───────

  app.get("/api/cut/projects/:id/references", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(listProjectReferences(project.id, project.dir));
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/references", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const formData = await c.req.formData().catch(() => null);
    if (!formData) return c.json({ error: "Expected multipart form data" }, 400);
    const files: File[] = [];
    for (const entry of formData.getAll("files")) {
      if (entry instanceof File) files.push(entry);
    }
    const single = formData.get("file");
    if (single instanceof File) files.push(single);
    if (files.length === 0) return c.json({ error: "Missing 'file' or 'files' field" }, 400);

    const roleTag = typeof formData.get("roleTag") === "string" ? String(formData.get("roleTag")) : undefined;
    const notes = typeof formData.get("notes") === "string" ? String(formData.get("notes")) : undefined;
    try {
      const result = await uploadProjectReferences(project.id, project.dir, files, { roleTag, notes });
      deps.onReferencesMutated?.(project.id, "updated");
      return c.json(result, 201);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/references/link", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as {
      paths?: unknown;
      existingPath?: unknown;
      roleTag?: string;
      notes?: string;
    } | null;
    const paths: string[] = [];
    if (body && Array.isArray(body.paths)) {
      for (const p of body.paths) {
        if (typeof p === "string" && p.trim()) paths.push(p.trim());
      }
    }
    if (body && typeof body.existingPath === "string" && body.existingPath.trim()) {
      paths.push(body.existingPath.trim());
    }
    if (paths.length === 0) {
      return c.json({ error: "paths or existingPath is required" }, 400);
    }
    try {
      const result = await linkProjectAssetsAsReferences(project.id, project.dir, paths, {
        roleTag: body?.roleTag,
        notes: body?.notes,
      });
      deps.onReferencesMutated?.(project.id, "updated");
      return c.json(result, 200);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.patch("/api/cut/projects/:id/references/reorder", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const body = (await c.req.json().catch(() => null)) as { orderedIds?: unknown } | null;
    if (!body || !Array.isArray(body.orderedIds)) {
      return c.json({ error: "orderedIds array is required" }, 400);
    }
    try {
      const result = reorderProjectReferences(
        project.id,
        project.dir,
        body.orderedIds.filter((id): id is string => typeof id === "string"),
      );
      deps.onReferencesMutated?.(project.id, "reordered");
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.patch("/api/cut/projects/:id/references/:refId", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const refId = decodeURIComponent(c.req.param("refId"));
    const body = (await c.req.json().catch(() => null)) as {
      label?: string;
      roleTag?: string;
      notes?: string;
      syncOffsetSec?: number;
      relinkPath?: string;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    try {
      const reference = await updateProjectReference(project.id, project.dir, refId, body);
      deps.onReferencesMutated?.(project.id, "updated");
      return c.json({ reference });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/references/:refId/analyze", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const refId = decodeURIComponent(c.req.param("refId"));
    try {
      const reference = await analyzeProjectReferenceById(project.id, project.dir, refId);
      deps.onReferencesMutated?.(project.id, "analyzed");
      return c.json({ reference });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.delete("/api/cut/projects/:id/references/:refId", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const refId = decodeURIComponent(c.req.param("refId"));
    try {
      const res = deleteProjectReference(project.id, project.dir, refId);
      deps.onReferencesMutated?.(project.id, "updated");
      return c.json({ ok: true, ...res });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.get("/api/cut/projects/:id/references/:refId/stream", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const refId = decodeURIComponent(c.req.param("refId"));
    const hit = getReferenceRecordById(project.id, project.dir, refId);
    if (!hit || !hit.absPath || !existsSync(hit.absPath)) {
      return c.json({ error: "Reference video not found on disk" }, 404);
    }
    const targetFile = hit.absPath;
    const st = statSync(targetFile);
    const total = st.size;
    const contentType = getBrandAssetMimeType(targetFile);
    const rangeHeader = c.req.header("range");

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!match) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      }
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      }
      const stream = createReadStream(targetFile, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 206,
        headers: {
          "Content-Type": contentType,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          "Cache-Control": "private, max-age=300",
        },
      });
    }
    const stream = createReadStream(targetFile);
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Accept-Ranges": "bytes",
        "Content-Length": String(total),
        "Cache-Control": "private, max-age=300",
      },
    });
  });

  app.get("/api/cut/projects/:id/references/:refId/frames/:frameName", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const refId = decodeURIComponent(c.req.param("refId"));
    const frameName = decodeURIComponent(c.req.param("frameName"));
    const frameAbs = resolveReferenceFrameAbsPath(project.id, project.dir, refId, frameName);
    if (!frameAbs) return c.json({ error: "Reference frame not found" }, 404);
    return new Response(new Uint8Array(readFileSync(frameAbs)), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Cache-Control": "private, max-age=300",
      },
    });
  });

  // ── Legacy Single-Reference Analysis (Compat) ────────────────────────────

  app.get("/api/cut/projects/:id/reference", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(getReferenceAnalysis(project.id, project.dir));
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/reference/analyze", async (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const analyzed = await analyzeReferenceVideo(project.id, project.dir);
      deps.onReferencesMutated?.(project.id, "analyzed");
      return c.json(analyzed);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  return app;
}
