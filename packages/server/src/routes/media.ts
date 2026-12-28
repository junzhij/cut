import type {
  ImportTranscriptRequest,
  PatchTranscriptRequest,
  TranscribeMediaRequest,
  UpdateBrandKitRequest,
} from "@cut/shared";
import { getMimeType } from "@cut/studio-server";
import { Hono } from "hono";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { Readable } from "node:stream";
import type { SettingsRepo } from "../db/settingsRepo.js";
import {
  analyzeReferenceVideo,
  buildMediaStreamUrl,
  exportTranscriptCaptions,
  getBrandKit,
  getProjectTranscript,
  getReferenceAnalysis,
  importTranscript,
  listProjectMediaAssets,
  MediaRouteError,
  patchTranscriptState,
  probeMediaFile,
  resolveContainedProjectFile,
  saveBrandKit,
  transcribeProjectAsset,
  uploadBrandAsset,
} from "../media/index.js";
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
  onProjectFileMutated?: (projectId: string, projectDir: string, relPath: string) => void;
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

  app.get("/api/cut/projects/:id/media-assets", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      const assets = listProjectMediaAssets(project.id, project.dir);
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
      const probed = kind === "video" || kind === "audio" ? probeMediaFile(destPath) : {};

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

      const contentType = getMimeType(targetFile);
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
            "Cache-Control": "private, max-age=300",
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
          "Cache-Control": "private, max-age=300",
        },
      });
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Transcript (Script Panel) ─────────────────────────────────────────────

  app.get("/api/cut/projects/:id/transcript", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(getProjectTranscript(project.id, project.dir));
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
      const result = importTranscript(project.id, project.dir, body);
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
      const result = patchTranscriptState(project.id, project.dir, body);
      deps.onProjectFileMutated?.(project.id, project.dir, "transcript.json");
      return c.json(result);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.get("/api/cut/projects/:id/transcript/export", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    const format = c.req.query("format") === "vtt" ? "vtt" : "srt";
    const excludeCut = c.req.query("excludeCut") !== "false";
    try {
      const output = exportTranscriptCaptions(project.id, project.dir, format, excludeCut);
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

  // ── Brand Kit (`frame.md` / `DESIGN.md`) ──────────────────────────────────

  app.get("/api/cut/projects/:id/brand-kit", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json({ brandKit: getBrandKit(project.id, project.name, project.dir) });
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
      const brandKit = saveBrandKit(project.id, project.name, project.dir, body);
      deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      deps.onProjectFileMutated?.(project.id, project.dir, "DESIGN.md");
      return c.json({ brandKit });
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
      const result = await uploadBrandAsset(project.id, project.name, project.dir, fileEntry, role);
      deps.onProjectFileMutated?.(project.id, project.dir, result.asset.relativePath);
      if (role === "logo") {
        deps.onProjectFileMutated?.(project.id, project.dir, "frame.md");
      }
      return c.json(result, 201);
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  // ── Reference Video Analysis ──────────────────────────────────────────────

  app.get("/api/cut/projects/:id/reference", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(getReferenceAnalysis(project.id, project.dir));
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  app.post("/api/cut/projects/:id/reference/analyze", (c) => {
    const project = deps.projectService.getProject(c.req.param("id"));
    if (!project) return c.json({ error: "Project not found" }, 404);
    try {
      return c.json(analyzeReferenceVideo(project.id, project.dir));
    } catch (err) {
      return handleMediaError(c, err);
    }
  });

  return app;
}
