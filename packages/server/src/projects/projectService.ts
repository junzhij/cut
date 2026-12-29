import {
  ASPECT_RATIO_DIMENSIONS,
  BRAND_KIT_PRESETS,
  type AnnotationUploadResponse,
  type AspectRatioPreset,
  type CreateProjectRequest,
  type ImportProjectRequest,
  type ProjectRecord,
  type ReferenceUploadResponse,
  type UpdateProjectRequest,
} from "@cut/shared";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { ShadowGitService } from "../git/shadowGit.js";
import {
  GlobalBrandKitService,
  mountProjectBrandKit,
  seedBrandKitFromPreset,
} from "../media/brandKitService.js";
import {
  defaultProjectsDir,
  FsAccessDeniedError,
  FsNotFoundError,
  resolveContainedRealPath,
} from "./fsBrowse.js";
import {
  cleanupProjectStateFallback,
  getProjectCacheFilePaths,
  resolveContainedCacheBucketFile,
  writeWithProjectFallback,
} from "./projectStatePaths.js";
import type { SkillsService } from "./skillsService.js";

export const MAX_REFERENCE_UPLOAD_BYTES = 512 * 1024 * 1024;
const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "project";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function inferAspectRatio(width: number, height: number): AspectRatioPreset {
  if (width === height) return "1:1";
  if (height > width) return "9:16";
  return "16:9";
}

function parseCompositionSpecsFromHtml(html: string): {
  width: number;
  height: number;
  fps: number;
  duration: number;
} {
  const widthMatch = /data-width=["'](\d+)["']/.exec(html);
  const heightMatch = /data-height=["'](\d+)["']/.exec(html);
  const durationMatch = /data-duration=["'](\d+(?:\.\d+)?)["']/.exec(html);
  const fpsMatch = /data-fps=["'](\d+)["']/.exec(html);

  const width = widthMatch?.[1] ? Number.parseInt(widthMatch[1], 10) : 1920;
  const height = heightMatch?.[1] ? Number.parseInt(heightMatch[1], 10) : 1080;
  const duration = durationMatch?.[1] ? Number.parseFloat(durationMatch[1]) : 10;
  const fps = fpsMatch?.[1] ? Number.parseInt(fpsMatch[1], 10) : 30;
  return {
    width: Number.isFinite(width) && width > 0 ? width : 1920,
    height: Number.isFinite(height) && height > 0 ? height : 1080,
    fps: Number.isFinite(fps) && fps > 0 ? fps : 30,
    duration: Number.isFinite(duration) && duration > 0 ? duration : 10,
  };
}

function buildStarterIndexHtml(opts: {
  title: string;
  width: number;
  height: number;
  duration: number;
}): string {
  const safeTitle = escapeHtml(opts.title);
  const titleFontSize = opts.width < 1200 ? 64 : 72;
  const subtitleFontSize = opts.width < 1200 ? 26 : 28;
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${opts.width}, height=${opts.height}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      :root {
        --ground: #0a0a0a;
        --ink: #f5f5f5;
        --accent: #22c55e;
        --font-display: Inter, "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
      }
      * {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
        width: ${opts.width}px;
        height: ${opts.height}px;
        overflow: hidden;
        background: var(--ground);
      }
      #root {
        position: relative;
        width: 100%;
        height: 100%;
        overflow: hidden;
        font-family: var(--font-display);
        background: radial-gradient(circle at 50% 42%, rgba(34, 197, 94, 0.14), rgba(10, 10, 10, 0) 62%);
      }
      #title {
        position: absolute;
        left: 9%;
        width: 82%;
        bottom: calc(50% + 8px);
        color: var(--ink);
        font-size: ${titleFontSize}px;
        font-weight: 700;
        line-height: 1.2;
        letter-spacing: -0.03em;
        text-align: center;
      }
      #subtitle {
        position: absolute;
        left: 9%;
        width: 82%;
        top: calc(50% + 18px);
        color: var(--accent);
        font-size: ${subtitleFontSize}px;
        font-weight: 500;
        line-height: 1.3;
        letter-spacing: 0.08em;
        text-align: center;
        text-transform: uppercase;
      }
    </style>
  </head>
  <body>
    <div
      id="root"
      data-composition-id="main"
      data-start="0"
      data-duration="${opts.duration}"
      data-width="${opts.width}"
      data-height="${opts.height}"
    >
      <h1 id="title" class="clip" data-start="0" data-duration="${opts.duration}" data-track-index="0">${safeTitle}</h1>
      <p id="subtitle" class="clip" data-start="0" data-duration="${opts.duration}" data-track-index="1">HyperFrames Studio</p>
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      tl.fromTo(
        "#title",
        { opacity: 1, y: 8, scale: 0.985 },
        { opacity: 1, y: 0, scale: 1, duration: 0.6, ease: "power3.out" },
        0,
      );
      tl.fromTo(
        "#subtitle",
        { opacity: 0.9, y: 6 },
        { opacity: 1, y: 0, duration: 0.5, ease: "power2.out" },
        0,
      );
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
}

function buildStarterHyperframesJson(): string {
  return (
    JSON.stringify(
      {
        paths: {
          blocks: "compositions",
          components: "compositions/components",
          assets: "assets",
        },
        media: {
          autoProxy: true,
        },
      },
      null,
      2,
    ) + "\n"
  );
}

function buildStarterDesignMd(name: string, width: number, height: number, fps: number, duration: number): string {
  return `# ${name} — Design & Brand Tokens

- **Canvas**: ${width}x${height} @ ${fps}fps (${duration}s)
- **Ground**: \`#0a0a0a\`
- **Surface**: \`#141414\`
- **Ink**: \`#f5f5f5\`
- **Muted Ink**: \`#a0a0a0\`
- **Accent**: \`#22c55e\`
- **Typography**: \`Inter\` (UI / Headlines), \`IBM Plex Mono\` (Tabular numbers / Code)
- **Motion**: Deterministic GSAP timelines registered on \`window.__timelines\`; crisp \`power3.out\` entrances; no timers or unseeded randomness.
`;
}

function buildStarterGitignore(): string {
  return `renders/
assets/references/
.cut-cache/
.thumbnails/
.transcode-cache/
.waveform-cache/
.hf-versions/
.hyperframes/*
!.hyperframes/studio-manual-edits.json
!.hyperframes/studio-motion.json
node_modules/
`;
}

function buildAgentInstructionsMd(): string {
  return `# HyperFrames Video Project

This folder is a HyperFrames composition project edited with Cut & HyperFrames Studio.

## Skills & Tools
HyperFrames skills are linked at \`.agents/skills/\`. Read \`/hyperframes\` first for the render contract.
- Write structural HTML, multi-scene CSS, and GSAP timelines directly in project files (\`index.html\`, \`compositions/*.html\`, \`styles.css\`).
- Use \`cut_studio\` MCP tools (17 canvas runtime tools) for visual/runtime verification and fast surgical tweaks:
  - **Inspect & Verify**: \`studio_look\`, \`studio_inspect\`, \`studio_frames\`, \`studio_contact_sheet\`, \`studio_diagnose\`, \`studio_layout_snapshot\`, \`studio_render_preview\`, \`studio_media_info\`, \`studio_audio_markers\`.
  - **Surgical Edits (<200ms)**: \`studio_set_text\`, \`studio_set_style\` (batched, supports \`target: "rule"\`), \`studio_transform\`.
  - **Review & Export**: \`studio_seek\`, \`studio_select\`, \`studio_playback\`, \`studio_timeline_markers\`, \`studio_export\`.
- Use \`cut_app\` MCP tools (22 application-level tools, Zero Physical Delete) for cross-project assets, brand kits, and project configuration:
  - **Global Asset Library**: \`library_list_folders\`, \`library_search\`, \`library_get_item\`, \`library_preview\`, \`library_import_to_project\`, \`library_save_from_project\`, \`library_manage_folder\`, \`library_update_item\`, \`library_audit\`, \`library_batch_organize\`, \`library_ingest_files\`, \`library_manage_roots\`.
  - **Global Brand Kits & Project Management**: \`brand_list_kits\`, \`brand_get_kit\`, \`brand_upsert_kit\`, \`project_list\`, \`project_get\`, \`project_manage\`, \`project_list_resources\`, \`project_configure\`, \`project_list_sessions\`, \`project_dispatch_task\`.

## Key Contract Rules
1. Every timed element has \`class="clip"\`, \`data-start\`, and \`data-duration\` in seconds.
2. Root element \`#root\` defines \`data-composition-id="main"\`, \`data-width\`, \`data-height\`, \`data-start="0"\`, \`data-duration\`.
3. Register one paused GSAP timeline on \`window.__timelines["main"] = tl\` and seek to \`0\`.
4. No \`Date.now()\`, unseeded \`Math.random()\`, timers, or \`repeat: -1\`.
5. Asset paths must be relative (\`assets/...\`, no leading slash).
`;
}

export class ProjectService {
  private readonly projectsRoot: string;

  constructor(
    private readonly projectsRepo: ProjectsRepo,
    private readonly skillsService: SkillsService,
    private readonly shadowGit: ShadowGitService,
    projectsRoot?: string,
    private readonly globalBrandKitService?: GlobalBrandKitService,
  ) {
    this.projectsRoot = resolve(projectsRoot ?? defaultProjectsDir());
  }

  listProjects(): ProjectRecord[] {
    return this.projectsRepo.list();
  }

  getProject(id: string): ProjectRecord | null {
    return this.projectsRepo.getById(id);
  }

  private allocateUniqueSlugAndDir(name: string): { slug: string; dir: string } {
    const baseSlug = slugify(name);
    mkdirSync(this.projectsRoot, { recursive: true });
    let candidateSlug = baseSlug;
    let suffix = 2;
    while (
      this.projectsRepo.getBySlug(candidateSlug) !== null ||
      existsSync(join(this.projectsRoot, candidateSlug))
    ) {
      candidateSlug = `${baseSlug}-${suffix++}`;
    }
    return {
      slug: candidateSlug,
      dir: join(this.projectsRoot, candidateSlug),
    };
  }

  async createProject(req: CreateProjectRequest): Promise<{
    project: ProjectRecord;
    initialPrompt?: string;
  }> {
    const name = req.name.trim();
    if (!name) {
      throw new Error("Project name is required");
    }
    if (req.brandKitId) {
      if (!this.globalBrandKitService || !this.globalBrandKitService.getBrandKit(req.brandKitId)) {
        throw new Error(`Brand kit not found: ${req.brandKitId}`);
      }
    } else if (
      req.brandPresetId &&
      !BRAND_KIT_PRESETS.some((p) => p.id === req.brandPresetId)
    ) {
      throw new Error(`Official brand template not found: ${req.brandPresetId}`);
    }
    const aspectRatio: AspectRatioPreset = req.aspectRatio ?? "16:9";
    const dims = ASPECT_RATIO_DIMENSIONS[aspectRatio] ?? ASPECT_RATIO_DIMENSIONS["16:9"];
    const fps = req.fps && req.fps > 0 ? Math.round(req.fps) : 30;
    const duration = req.duration && req.duration > 0 ? req.duration : 10;

    const { slug, dir } = this.allocateUniqueSlugAndDir(name);
    const id = `proj_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

    mkdirSync(dir, { recursive: true });
    mkdirSync(join(dir, "assets"), { recursive: true });
    mkdirSync(join(dir, "compositions"), { recursive: true });

    writeFileSync(
      join(dir, "index.html"),
      buildStarterIndexHtml({ title: name, width: dims.width, height: dims.height, duration }),
      "utf8",
    );
    writeFileSync(join(dir, "hyperframes.json"), buildStarterHyperframesJson(), "utf8");
    writeFileSync(
      join(dir, "DESIGN.md"),
      buildStarterDesignMd(name, dims.width, dims.height, fps, duration),
      "utf8",
    );
    if (req.brandKitId && this.globalBrandKitService) {
      mountProjectBrandKit(
        id,
        name,
        dir,
        { brandKitId: req.brandKitId },
        this.globalBrandKitService,
      );
    } else if (req.brandPresetId) {
      seedBrandKitFromPreset(id, name, dir, req.brandPresetId);
    }
    writeFileSync(join(dir, ".gitignore"), buildStarterGitignore(), "utf8");

    const agentDoc = buildAgentInstructionsMd();
    writeFileSync(join(dir, "CLAUDE.md"), agentDoc, "utf8");
    writeFileSync(join(dir, "AGENTS.md"), agentDoc, "utf8");

    if (req.script?.trim()) {
      writeFileSync(join(dir, "script.md"), req.script.trim() + "\n", "utf8");
    }

    const skillsLinked = this.skillsService.linkIntoProject(dir);
    await this.shadowGit.ensureInitialized(id, dir);

    const project = this.projectsRepo.create({
      id,
      name,
      slug,
      dir,
      source: "managed",
      description: req.description ?? "",
      mode: req.mode,
      aspectRatio,
      width: dims.width,
      height: dims.height,
      fps,
      duration,
      skillsLinked,
    });

    let initialPrompt: string | undefined;
    if (req.mode === "make" && req.prompt?.trim()) {
      initialPrompt = req.prompt.trim();
    } else if (req.mode === "script") {
      const parts = [
        "Build a complete HyperFrames video composition from `script.md` in this project.",
      ];
      if (req.prompt?.trim()) {
        parts.push(`Additional direction: ${req.prompt.trim()}`);
      }
      if (req.script?.trim()) {
        parts.push(`Script:\n${req.script.trim()}`);
      }
      initialPrompt = parts.join("\n\n");
    } else if (req.mode === "reference") {
      const refFile = req.referenceFilename
        ? `assets/${req.referenceFilename}`
        : "the uploaded reference video in `assets/`";
      const strategyDirective =
        req.referenceStrategy === "copy_style"
          ? "Copy the reference video's editing rhythm, cut cadence, caption style, and visual hierarchy onto the project's footage and copy."
          : "Recreate the reference video's motion choreography, typography, and layout as a fresh editable composition.";
      const parts = [
        `Use the /reverse-any-video workflow to analyze ${refFile}. ${strategyDirective}`,
      ];
      if (req.prompt?.trim()) {
        parts.push(`Additional notes: ${req.prompt.trim()}`);
      }
      initialPrompt = parts.join("\n\n");
    }

    return { project, initialPrompt };
  }

  async importProject(req: ImportProjectRequest, allowedRootsOverride?: string[]): Promise<ProjectRecord> {
    if (!req.dir || !req.dir.trim()) {
      throw new FsNotFoundError("Directory path is required");
    }
    const realDir = resolveContainedRealPath(req.dir.trim(), allowedRootsOverride);
    const st = statSync(realDir);
    if (!st.isDirectory()) {
      throw new FsNotFoundError(`Path is not a directory: ${realDir}`);
    }

    const existing = this.projectsRepo.getByDir(realDir);
    if (existing) {
      return existing;
    }

    const name = req.name?.trim() || basename(realDir) || "Imported Project";
    const baseSlug = slugify(name);
    let slug = baseSlug;
    let suffix = 2;
    while (this.projectsRepo.getBySlug(slug) !== null) {
      slug = `${baseSlug}-${suffix++}`;
    }

    let specs = { width: 1920, height: 1080, fps: 30, duration: 10 };
    const indexPath = join(realDir, "index.html");
    if (existsSync(indexPath)) {
      try {
        specs = parseCompositionSpecsFromHtml(readFileSync(indexPath, "utf8"));
      } catch {
        // fallback defaults
      }
    }

    const skillsLinked = this.skillsService.linkIntoProject(realDir);
    const agentDoc = buildAgentInstructionsMd();
    if (!existsSync(join(realDir, "CLAUDE.md"))) {
      try {
        writeFileSync(join(realDir, "CLAUDE.md"), agentDoc, "utf8");
      } catch {
        // ignore read-only / permission errors on imported dirs
      }
    }
    if (!existsSync(join(realDir, "AGENTS.md"))) {
      try {
        writeFileSync(join(realDir, "AGENTS.md"), agentDoc, "utf8");
      } catch {
        // ignore
      }
    }

    const id = `proj_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await this.shadowGit.ensureInitialized(id, realDir);

    return this.projectsRepo.create({
      id,
      name,
      slug,
      dir: realDir,
      source: "imported",
      description: "",
      mode: "blank",
      aspectRatio: inferAspectRatio(specs.width, specs.height),
      width: specs.width,
      height: specs.height,
      fps: specs.fps,
      duration: specs.duration,
      skillsLinked,
    });
  }

  updateProject(
    id: string,
    patch: UpdateProjectRequest,
    opts?: { syncIndexHtml?: boolean },
  ): ProjectRecord | null {
    const existing = this.projectsRepo.getById(id);
    if (!existing) return null;
    let width = existing.width;
    let height = existing.height;
    if (patch.aspectRatio && ASPECT_RATIO_DIMENSIONS[patch.aspectRatio]) {
      const dims = ASPECT_RATIO_DIMENSIONS[patch.aspectRatio];
      width = dims.width;
      height = dims.height;
    }
    const nextDuration = patch.duration ?? existing.duration;
    const nextFps = patch.fps ?? existing.fps;
    const updated = this.projectsRepo.update(id, {
      name: patch.name?.trim() || existing.name,
      description: patch.description ?? existing.description,
      aspectRatio: patch.aspectRatio ?? existing.aspectRatio,
      width,
      height,
      fps: nextFps,
      duration: nextDuration,
    });

    if (
      updated &&
      opts?.syncIndexHtml &&
      (width !== existing.width ||
        height !== existing.height ||
        nextDuration !== existing.duration ||
        nextFps !== existing.fps)
    ) {
      const indexPath = join(existing.dir, "index.html");
      if (existsSync(indexPath)) {
        try {
          let html = readFileSync(indexPath, "utf8");
          let changed = false;

          // 1. Order-independent update on the root composition opening tag (<div ... data-composition-id="..." ...>)
          const rootTagRe = /<[a-zA-Z0-9:-]+\b[^>]*\bdata-composition-id=["'][^"']+["'][^>]*>/;
          const rootMatch = rootTagRe.exec(html);
          if (rootMatch) {
            let rootTag = rootMatch[0];
            const setTagAttr = (attr: string, val: string | number, addIfMissing: boolean) => {
              const attrRe = new RegExp(`(\\b${attr}=["'])([^"']*)(["'])`);
              if (attrRe.test(rootTag)) {
                const next = rootTag.replace(attrRe, `$1${val}$3`);
                if (next !== rootTag) {
                  rootTag = next;
                  changed = true;
                }
              } else if (addIfMissing) {
                rootTag = rootTag.replace(/(\s*\/?)>$/, ` ${attr}="${val}"$1>`);
                changed = true;
              }
            };
            setTagAttr("data-width", width, true);
            setTagAttr("data-height", height, true);
            setTagAttr("data-duration", nextDuration, true);
            setTagAttr("data-fps", nextFps, nextFps !== existing.fps);
            if (rootTag !== rootMatch[0]) {
              html =
                html.slice(0, rootMatch.index) +
                rootTag +
                html.slice(rootMatch.index + rootMatch[0].length);
            }
          }

          // 2. Keep <meta name="viewport" content="width=..., height=..."> and starter html/body CSS dimensions aligned
          if (width !== existing.width || height !== existing.height) {
            const viewportRe = new RegExp(
              `(<meta\\b[^>]*\\bname=["']viewport["'][^>]*\\bcontent=["'][^"']*?)\\bwidth=${existing.width}\\s*,\\s*height=${existing.height}\\b`,
              "i",
            );
            if (viewportRe.test(html)) {
              html = html.replace(viewportRe, `$1width=${width}, height=${height}`);
              changed = true;
            }
            const bodyBoxRe = new RegExp(
              `(html\\s*,\\s*body\\s*\\{[\\s\\S]*?\\bwidth\\s*:\\s*)${existing.width}px(\\s*;[\\s\\S]*?\\bheight\\s*:\\s*)${existing.height}px(\\s*;)`,
              "i",
            );
            if (bodyBoxRe.test(html)) {
              html = html.replace(bodyBoxRe, `$1${width}px$2${height}px$3`);
              changed = true;
            }
          }

          if (changed) {
            writeFileSync(indexPath, html, "utf8");
          }
        } catch {
          // Ignore read-only imported projects safely
        }
      }
    }

    return updated;
  }

  /**
   * Non-destructive unregistration of an externally imported project directory.
   * Refuses managed projects so MCP never orphans or deletes managed project directories.
   */
  unregisterImportedProject(id: string): ProjectRecord {
    const existing = this.projectsRepo.getById(id);
    if (!existing) {
      throw new FsNotFoundError(`Project not found: ${id}`);
    }
    if (existing.source !== "imported") {
      throw new FsAccessDeniedError(
        "Cannot unregister a managed project via MCP (Zero Physical Delete protection). Only imported external directories can be unregistered.",
      );
    }
    this.projectsRepo.delete(id);
    const snapshotDir = this.shadowGit.getSnapshotRepoDir(id);
    if (existsSync(snapshotDir)) {
      rmSync(snapshotDir, { recursive: true, force: true });
    }
    cleanupProjectStateFallback(id);
    return existing;
  }

  deleteProject(id: string, deleteFiles = false): boolean {
    const existing = this.projectsRepo.getById(id);
    if (!existing) return false;
    const deleted = this.projectsRepo.delete(id);
    if (!deleted) return false;

    if (deleteFiles && existing.source === "managed") {
      try {
        const realDir = realpathSync(existing.dir);
        const realRoot = realpathSync(this.projectsRoot);
        if (realDir !== realRoot && realDir.startsWith(realRoot + sep)) {
          rmSync(realDir, { recursive: true, force: true });
        }
      } catch {
        // ignore if already gone
      }
    }

    // Clean up shadow git snapshot repo & RO project-state fallback
    const snapshotDir = this.shadowGit.getSnapshotRepoDir(id);
    if (existsSync(snapshotDir)) {
      rmSync(snapshotDir, { recursive: true, force: true });
    }
    cleanupProjectStateFallback(id);
    return true;
  }

  async saveReferenceUpload(
    projectId: string,
    file: File,
  ): Promise<ReferenceUploadResponse> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) {
      throw new FsNotFoundError(`Project not found: ${projectId}`);
    }
    if (file.size > MAX_REFERENCE_UPLOAD_BYTES) {
      throw new Error(`Reference video exceeds max size of ${MAX_REFERENCE_UPLOAD_BYTES} bytes`);
    }
    const rawExt = extname(file.name || "").toLowerCase();
    const ext = ALLOWED_VIDEO_EXTENSIONS.has(rawExt) ? rawExt : ".mp4";
    const filename = `reference-${Date.now()}${ext}`;
    const assetsDir = join(project.dir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    const destPath = join(assetsDir, filename);
    const bytes = Buffer.from(await file.arrayBuffer());
    writeFileSync(destPath, bytes);
    return {
      filename,
      relativePath: `assets/${filename}`,
      size: bytes.length,
    };
  }

  saveAnnotationImage(projectId: string, pngBytes: Buffer): AnnotationUploadResponse {
    const project = this.projectsRepo.getById(projectId);
    if (!project) {
      throw new FsNotFoundError(`Project not found: ${projectId}`);
    }
    const filename = `${randomUUID()}.png`;
    const paths = getProjectCacheFilePaths(projectId, project.dir, `annotations/${filename}`);
    const written = writeWithProjectFallback(paths.primary, paths.fallback, pngBytes);
    return {
      filename,
      path: written.path,
      url: `/api/cut/projects/${encodeURIComponent(projectId)}/annotations/${filename}`,
    };
  }

  readAnnotationImage(projectId: string, filename: string): Buffer | null {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return null;
    if (!/^[a-zA-Z0-9._-]+\.png$/i.test(filename)) {
      throw new FsAccessDeniedError("Invalid annotation filename");
    }
    const hit = resolveContainedCacheBucketFile(projectId, project.dir, "annotations", filename);
    if (!hit) return null;
    return readFileSync(hit);
  }
}
