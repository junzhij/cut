import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import {
  checkOutputResolutionCompatibility,
  formatRenderOutputTimestamp,
  parseFps,
  fpsToNumber,
  VALID_CANVAS_RESOLUTIONS,
  type CanvasResolution,
} from "@cut/core";
import { replaceFileAtomically } from "@cut/core/atomic-file";
import {
  beatFilePathForSrc,
  parseBeats,
  serializeBeats,
} from "@cut/core/beats";
import type { RenderJobState } from "@cut/studio-server";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import { buildMediaStreamUrl, resolveContainedProjectFile } from "../media/index.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";
import type { McpRouter } from "./mcpRouter.js";
import {
  analyzeAudioBeatsViaFfmpeg,
  selectAspectSafePreviewResolution,
} from "./mediaAnalysisTools.js";
import { readCompositionMeta } from "./perceptionTools.js";
import { waitUntil } from "./waitUntil.js";

export type TimelineMarkerKind = "chapter" | "cue" | "todo";

export interface TimelineMarkerItem {
  id: string;
  time: number;
  endTime?: number;
  label: string;
  kind: TimelineMarkerKind;
  color?: string;
  note?: string;
}

export interface TimelineMarkersDocument {
  version: 1;
  markers: TimelineMarkerItem[];
}

export const TIMELINE_MARKERS_FILE = "markers.json";

const VALID_RESOLUTIONS = new Set<string>(VALID_CANVAS_RESOLUTIONS);
const VALID_FORMATS = new Set(["mp4", "webm", "mov", "gif"]);
const FORMAT_EXT: Record<string, string> = {
  mp4: ".mp4",
  webm: ".webm",
  mov: ".mov",
  gif: ".gif",
};

function readMarkersDoc(projectDir: string): TimelineMarkersDocument {
  const filePath = join(projectDir, TIMELINE_MARKERS_FILE);
  if (!existsSync(filePath)) return { version: 1, markers: [] };
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as Partial<TimelineMarkersDocument>;
    const raw = Array.isArray(parsed?.markers) ? parsed.markers : [];
    const markers: TimelineMarkerItem[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const t = Number(item.time);
      if (!Number.isFinite(t) || t < 0) continue;
      const kind: TimelineMarkerKind =
        item.kind === "cue" || item.kind === "todo" ? item.kind : "chapter";
      markers.push({
        id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : randomUUID().slice(0, 8),
        time: Math.round(t * 1000) / 1000,
        ...(typeof item.endTime === "number" && Number.isFinite(item.endTime) && item.endTime > t
          ? { endTime: Math.round(item.endTime * 1000) / 1000 }
          : {}),
        label: typeof item.label === "string" && item.label.trim() ? item.label.trim() : `${kind} @ ${t.toFixed(1)}s`,
        kind,
        ...(typeof item.color === "string" && item.color.trim() ? { color: item.color.trim() } : {}),
        ...(typeof item.note === "string" && item.note.trim() ? { note: item.note.trim() } : {}),
      });
    }
    markers.sort((a, b) => a.time - b.time);
    return { version: 1, markers };
  } catch {
    return { version: 1, markers: [] };
  }
}

function writeMarkersDoc(projectDir: string, doc: TimelineMarkersDocument): void {
  const filePath = join(projectDir, TIMELINE_MARKERS_FILE);
  const sorted: TimelineMarkersDocument = {
    version: 1,
    markers: [...doc.markers].sort((a, b) => a.time - b.time),
  };
  replaceFileAtomically(filePath, `${JSON.stringify(sorted, null, 2)}\n`);
}

function listBeatFiles(projectDir: string): Array<{
  beatFile: string;
  audio: string | null;
  beatCount: number;
  times: number[];
  strengths: number[];
}> {
  const beatsDir = join(projectDir, "beats");
  if (!existsSync(beatsDir)) return [];
  const results: Array<{
    beatFile: string;
    audio: string | null;
    beatCount: number;
    times: number[];
    strengths: number[];
  }> = [];
  const walk = (dir: string) => {
    let entries: string[];
    try {
      entries = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of entries) {
      const abs = join(dir, name);
      let isDir = false;
      try {
        isDir = statSync(abs).isDirectory();
      } catch {
        continue;
      }
      if (isDir) {
        walk(abs);
        continue;
      }
      if (!name.endsWith(".json")) continue;
      try {
        const content = readFileSync(abs, "utf8");
        const parsed = parseBeats(content);
        if (!parsed) continue;
        let audio: string | null = null;
        try {
          const rawJson = JSON.parse(content) as { audio?: unknown };
          if (typeof rawJson.audio === "string") audio = rawJson.audio;
        } catch {
          // ignore
        }
        const beatFile = relative(resolve(projectDir), abs).split("\\").join("/");
        results.push({
          beatFile,
          audio,
          beatCount: parsed.times.length,
          times: parsed.times,
          strengths: parsed.strengths,
        });
      } catch {
        // skip invalid beat file
      }
    }
  };
  walk(beatsDir);
  return results;
}

export interface WorkflowToolsDeps {
  projectsRepo: ProjectsRepo;
  studioHandle: CutStudioAdapterHandle;
  mcpRouter: McpRouter;
}

interface TrackedExportJob {
  jobId: string;
  projectId: string;
  projectDir: string;
  format: string;
  createdAt: number;
  state: RenderJobState;
}

export class WorkflowToolsService {
  private readonly projectsRepo: ProjectsRepo;
  private readonly studioHandle: CutStudioAdapterHandle;
  private readonly mcpRouter: McpRouter;
  private readonly exportJobs = new Map<string, TrackedExportJob>();

  constructor(deps: WorkflowToolsDeps) {
    this.projectsRepo = deps.projectsRepo;
    this.studioHandle = deps.studioHandle;
    this.mcpRouter = deps.mcpRouter;
  }

  private describeRender(
    projectId: string,
    projectDir: string,
    state: RenderJobState,
  ): Record<string, unknown> {
    const relativeOutputPath = relative(resolve(projectDir), state.outputPath).split("\\").join("/");
    return {
      status: state.status,
      progress: state.progress,
      stage: state.stage ?? null,
      outputPath: state.outputPath,
      relativeOutputPath,
      ...(state.status === "complete" && existsSync(state.outputPath)
        ? {
            sizeBytes: statSync(state.outputPath).size,
            streamUrl: buildMediaStreamUrl(projectId, relativeOutputPath),
          }
        : {}),
      ...(state.error ? { error: state.error } : {}),
    };
  }

  /** A file from an earlier run: only the record written after the render says that it finished. */
  private describeRenderFile(
    projectId: string,
    projectDir: string,
    outputPath: string,
  ): Record<string, unknown> {
    const relativeOutputPath = relative(resolve(projectDir), outputPath).split("\\").join("/");
    let record: { status?: unknown; error?: unknown } = {};
    try {
      record = JSON.parse(
        readFileSync(`${outputPath.slice(0, -extname(outputPath).length)}.meta.json`, "utf8"),
      ) as typeof record;
    } catch {
      // No record
    }
    const file = { outputPath, relativeOutputPath, sizeBytes: statSync(outputPath).size };
    if (record.status === "complete") {
      return {
        status: "complete",
        progress: 100,
        ...file,
        streamUrl: buildMediaStreamUrl(projectId, relativeOutputPath),
      };
    }
    if (record.status === "failed") {
      return { status: "failed", ...file, ...(record.error ? { error: record.error } : {}) };
    }
    return {
      status: "unknown",
      ...file,
      note: "Nothing recorded that this render finished, so the file may be incomplete. Export again before using it.",
    };
  }

  async studioTimelineMarkers(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const action = args.action;
    if (action !== "list" && action !== "set" && action !== "clear" && action !== "sync_beats") {
      return {
        ok: false,
        kind: "invalid",
        error: 'action must be one of "list", "set", "clear", or "sync_beats"',
      };
    }

    const kindFilter = typeof args.kind === "string" ? args.kind : "all";

    // Read-only list requires zero rehearsal blocking
    if (action === "list") {
      const doc = readMarkersDoc(project.dir);
      const beats = listBeatFiles(project.dir);
      const filteredMarkers =
        kindFilter === "all" || kindFilter === "beat"
          ? kindFilter === "beat"
            ? []
            : doc.markers
          : doc.markers.filter((m) => m.kind === kindFilter);

      return {
        ok: true,
        action: "list",
        markersFile: TIMELINE_MARKERS_FILE,
        markers: filteredMarkers,
        beatTracks: kindFilter === "all" || kindFilter === "beat" ? beats : [],
      };
    }

    // Mutating actions enter the unicast Studio Rehearsal confirmation gate
    const gate = await this.mcpRouter.gateServerMutation(
      projectId,
      "studio_timeline_markers",
      args,
      `studio_timeline_markers (${action})`,
      signal,
    );
    if (!gate.approved) {
      return {
        ok: false,
        kind: gate.kind,
        declined: gate.declined,
        error: gate.error,
      };
    }

    try {
      if (action === "sync_beats") {
        if (typeof args.audioPath !== "string" || !args.audioPath.trim()) {
          this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
          return {
            ok: false,
            kind: "invalid",
            error: "audioPath is required for action 'sync_beats'",
          };
        }
        let absAudio: string;
        try {
          absAudio = resolveContainedProjectFile(project.dir, args.audioPath.trim());
        } catch (err) {
          this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
          return {
            ok: false,
            kind: "not-found",
            error: err instanceof Error ? err.message : String(err),
          };
        }
        const relAudio = relative(resolve(project.dir), absAudio).split("\\").join("/");
        const beatRelPath = beatFilePathForSrc(relAudio);
        if (!beatRelPath) {
          this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
          return { ok: false, kind: "invalid", error: `Cannot derive beat path for ${relAudio}` };
        }
        const analysis = await analyzeAudioBeatsViaFfmpeg(absAudio, signal);
        const absBeatFile = join(project.dir, beatRelPath);
        mkdirSync(dirname(absBeatFile), { recursive: true });
        replaceFileAtomically(
          absBeatFile,
          serializeBeats(analysis.beatTimes, analysis.beatStrengths, relAudio),
        );
        this.studioHandle.emitFileChange(projectId, beatRelPath);
        this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "applied");
        return {
          ok: true,
          action: "sync_beats",
          audioPath: relAudio,
          beatFile: beatRelPath,
          bpm: analysis.bpm,
          bpmConfidence: analysis.bpmConfidence,
          beatCount: analysis.beatTimes.length,
          saved: true,
        };
      }

      if (action === "clear") {
        const clearedFiles: string[] = [];
        if (kindFilter === "all" || kindFilter === "chapter" || kindFilter === "cue" || kindFilter === "todo") {
          const doc = readMarkersDoc(project.dir);
          const next =
            kindFilter === "all"
              ? []
              : doc.markers.filter((m) => m.kind !== kindFilter);
          writeMarkersDoc(project.dir, { version: 1, markers: next });
          this.studioHandle.emitFileChange(projectId, TIMELINE_MARKERS_FILE);
          clearedFiles.push(TIMELINE_MARKERS_FILE);
        }
        if ((kindFilter === "all" || kindFilter === "beat") && typeof args.audioPath === "string" && args.audioPath.trim()) {
          const beatRel = beatFilePathForSrc(args.audioPath.trim());
          if (beatRel) {
            const absBeat = join(project.dir, beatRel);
            if (existsSync(absBeat)) {
              mkdirSync(dirname(absBeat), { recursive: true });
              replaceFileAtomically(absBeat, serializeBeats([], [], args.audioPath.trim()));
              this.studioHandle.emitFileChange(projectId, beatRel);
              clearedFiles.push(beatRel);
            }
          }
        }
        this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "applied");
        return {
          ok: true,
          action: "clear",
          kind: kindFilter,
          clearedFiles,
          saved: true,
        };
      }

      // action === "set"
      if (!Array.isArray(args.markers)) {
        this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
        return { ok: false, kind: "invalid", error: "markers array is required for action 'set'" };
      }

      const incomingBeats: Array<{ time: number; strength: number }> = [];
      const incomingTimelineMarkers: TimelineMarkerItem[] = [];
      for (const raw of args.markers) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const rec = raw as Record<string, unknown>;
        const time = typeof rec.time === "number" && Number.isFinite(rec.time) && rec.time >= 0
          ? Math.round(rec.time * 1000) / 1000
          : null;
        if (time === null) continue;
        if (rec.kind === "beat") {
          const strength =
            typeof rec.strength === "number" && Number.isFinite(rec.strength)
              ? Math.max(0, Math.min(1, rec.strength))
              : 0.75;
          incomingBeats.push({ time, strength });
        } else {
          const kind: TimelineMarkerKind =
            rec.kind === "cue" || rec.kind === "todo" ? rec.kind : "chapter";
          incomingTimelineMarkers.push({
            id:
              typeof rec.id === "string" && rec.id.trim()
                ? rec.id.trim()
                : randomUUID().slice(0, 8),
            time,
            ...(typeof rec.endTime === "number" &&
            Number.isFinite(rec.endTime) &&
            rec.endTime > time
              ? { endTime: Math.round(rec.endTime * 1000) / 1000 }
              : {}),
            label:
              typeof rec.label === "string" && rec.label.trim()
                ? rec.label.trim()
                : `${kind} @ ${time.toFixed(1)}s`,
            kind,
            ...(typeof rec.color === "string" && rec.color.trim()
              ? { color: rec.color.trim() }
              : {}),
            ...(typeof rec.note === "string" && rec.note.trim()
              ? { note: rec.note.trim() }
              : {}),
          });
        }
      }

      let beatFileWritten: string | null = null;
      if (incomingBeats.length > 0) {
        if (typeof args.audioPath !== "string" || !args.audioPath.trim()) {
          this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
          return {
            ok: false,
            kind: "invalid",
            error: "audioPath is required when setting markers with kind: 'beat'",
          };
        }
        const relAudio = args.audioPath.trim().replace(/^\/+/, "");
        const beatRel = beatFilePathForSrc(relAudio);
        if (!beatRel) {
          this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
          return { ok: false, kind: "invalid", error: `Invalid audioPath: ${relAudio}` };
        }
        incomingBeats.sort((a, b) => a.time - b.time);
        const absBeatOut = join(project.dir, beatRel);
        mkdirSync(dirname(absBeatOut), { recursive: true });
        replaceFileAtomically(
          absBeatOut,
          serializeBeats(
            incomingBeats.map((b) => b.time),
            incomingBeats.map((b) => b.strength),
            relAudio,
          ),
        );
        this.studioHandle.emitFileChange(projectId, beatRel);
        beatFileWritten = beatRel;
      }

      if (incomingTimelineMarkers.length > 0) {
        const existing = readMarkersDoc(project.dir);
        const byId = new Map(existing.markers.map((m) => [m.id, m]));
        for (const m of incomingTimelineMarkers) {
          byId.set(m.id, m);
        }
        writeMarkersDoc(project.dir, { version: 1, markers: Array.from(byId.values()) });
        this.studioHandle.emitFileChange(projectId, TIMELINE_MARKERS_FILE);
      }

      this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "applied");
      return {
        ok: true,
        action: "set",
        markersCount: incomingTimelineMarkers.length,
        beatCount: incomingBeats.length,
        ...(beatFileWritten ? { beatFile: beatFileWritten } : {}),
        ...(incomingTimelineMarkers.length > 0 ? { markersFile: TIMELINE_MARKERS_FILE } : {}),
        saved: true,
      };
    } catch (err) {
      this.mcpRouter.notifyServerMutationFinished(projectId, gate.callId, "error");
      return {
        ok: false,
        kind: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async studioExport(
    projectId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) return { ok: false, kind: "not-found", error: `Project not found: ${projectId}` };

    const action = args.action;
    if (action !== "start" && action !== "status" && action !== "cancel") {
      return {
        ok: false,
        kind: "invalid",
        error: 'action must be one of "start", "status", or "cancel"',
      };
    }

    if (action === "status") {
      const jobId = typeof args.jobId === "string" && args.jobId.trim() ? args.jobId.trim() : null;
      if (jobId) {
        const candidates = Object.values(FORMAT_EXT).map((ext) =>
          join(project.dir, "renders", `${jobId}${ext}`),
        );
        const tracked = this.exportJobs.get(jobId);
        const state =
          tracked?.projectId === projectId
            ? tracked.state
            : candidates.map((path) => this.studioHandle.getActiveRender(path)).find(Boolean);
        if (state) {
          const finished = await waitUntil(
            () => state.status !== "rendering",
            args.waitSeconds,
            signal,
          );
          return {
            ok: true,
            action: "status",
            jobId,
            ...this.describeRender(projectId, project.dir, state),
            ...(!finished && args.waitSeconds ? { timedOut: true } : {}),
          };
        }

        const file = candidates.find((path) => existsSync(path));
        if (file) {
          return {
            ok: true,
            action: "status",
            jobId,
            ...this.describeRenderFile(projectId, project.dir, file),
          };
        }
        return { ok: false, kind: "not-found", error: `Export job not found: ${jobId}` };
      }

      // Summary of active + disk renders for this project
      const active = Array.from(this.exportJobs.values())
        .filter((j) => j.projectId === projectId)
        .map((j) => ({ jobId: j.jobId, ...this.describeRender(projectId, project.dir, j.state) }));

      const files: Array<Record<string, unknown>> = [];
      const rendersDir = join(project.dir, "renders");
      if (existsSync(rendersDir)) {
        try {
          for (const name of readdirSync(rendersDir).sort().reverse()) {
            const ext = extname(name).toLowerCase();
            if (!Object.values(FORMAT_EXT).includes(ext)) continue;
            const abs = join(rendersDir, name);
            const stem = basename(name, ext);
            if (active.some((a) => a.jobId === stem)) continue;
            const running = this.studioHandle.getActiveRender(abs);
            if (running) {
              active.push({ jobId: stem, ...this.describeRender(projectId, project.dir, running) });
            } else if (files.length < 20) {
              files.push({ jobId: stem, ...this.describeRenderFile(projectId, project.dir, abs) });
            }
          }
        } catch {
          // ignore
        }
      }

      return {
        ok: true,
        action: "status",
        jobs: active,
        completedFiles: files.filter((file) => file.status === "complete"),
        unfinishedFiles: files.filter((file) => file.status !== "complete"),
      };
    }

    if (action === "cancel") {
      const jobId = typeof args.jobId === "string" && args.jobId.trim() ? args.jobId.trim() : null;
      if (!jobId) {
        return { ok: false, kind: "invalid", error: "jobId is required for action 'cancel'" };
      }
      const tracked = this.exportJobs.get(jobId);
      if (!tracked || tracked.projectId !== projectId) {
        return { ok: false, kind: "not-found", error: `Active export job not found: ${jobId}` };
      }
      if (tracked.state.status === "rendering") {
        tracked.state.status = "cancelled";
        await Promise.resolve(tracked.state.cancel?.()).catch(() => undefined);
      }
      return {
        ok: true,
        action: "cancel",
        jobId,
        status: tracked.state.status,
      };
    }

    // action === "start" -> requires unicast Studio Rehearsal confirmation
    const format: "mp4" | "webm" | "mov" | "gif" =
      args.format === "webm" || args.format === "mov" || args.format === "gif"
        ? args.format
        : "mp4";
    const quality =
      args.quality === "draft" || args.quality === "high" ? args.quality : "standard";
    const fpsParsed =
      typeof args.fps === "number" || typeof args.fps === "string" ? parseFps(args.fps) : null;
    const rawFps = fpsParsed && fpsParsed.ok ? fpsParsed.value : { num: 30, den: 1 };
    const fps = format === "gif" && fpsToNumber(rawFps) > 30 ? { num: 30, den: 1 } : rawFps;
    const compPath =
      typeof args.compositionPath === "string" && args.compositionPath.trim()
        ? args.compositionPath.trim()
        : undefined;
    const compMeta = readCompositionMeta(project.dir, compPath ?? "index.html", project.duration ?? 10);
    if (compPath && !compMeta) {
      return { ok: false, kind: "not-found", error: `Composition not found: ${compPath}` };
    }

    let outputResolution: CanvasResolution | undefined;
    if (typeof args.resolution === "string" && args.resolution.trim()) {
      const rawRes = args.resolution.trim();
      if (rawRes === "480p" || rawRes === "720p") {
        outputResolution = compMeta
          ? selectAspectSafePreviewResolution(rawRes, compMeta.width, compMeta.height)
          : undefined;
      } else if (rawRes === "source") {
        outputResolution = undefined;
      } else if (VALID_RESOLUTIONS.has(rawRes)) {
        const candidate = rawRes as CanvasResolution;
        if (compMeta) {
          const compat = checkOutputResolutionCompatibility({
            compositionWidth: compMeta.width,
            compositionHeight: compMeta.height,
            outputResolution: candidate,
            alphaRequested: false,
            hdrRequested: false,
          });
          if (!compat.ok) {
            return {
              ok: false,
              kind: "invalid",
              error: `Resolution '${candidate}' is incompatible with composition ${compMeta.width}x${compMeta.height} (${compat.message ?? "aspect ratio mismatch"}). Omit resolution or pass "source" to preserve native dimensions.`,
            };
          }
        }
        outputResolution = candidate;
      } else {
        return {
          ok: false,
          kind: "invalid",
          error: `Unsupported resolution '${rawRes}'. Use "source", "480p", "720p", or a valid CanvasResolution (${Array.from(VALID_RESOLUTIONS).join(", ")}).`,
        };
      }
    }

    let range: { startSeconds: number; endSeconds: number } | undefined;
    if (args.start !== undefined || args.end !== undefined) {
      const start = typeof args.start === "number" && Number.isFinite(args.start) ? args.start : 0;
      const end = typeof args.end === "number" && Number.isFinite(args.end) ? args.end : NaN;
      if (!Number.isFinite(end) || start < 0 || end <= start) {
        return {
          ok: false,
          kind: "invalid",
          error: "start and end must satisfy 0 <= start < end when specifying a range",
        };
      }
      range = { startSeconds: start, endSeconds: end };
    }

    const gate = await this.mcpRouter.gateServerMutation(
      projectId,
      "studio_export",
      {
        action: "start",
        format,
        quality,
        fps: Math.round(fpsToNumber(fps)),
        ...(outputResolution ? { resolution: outputResolution } : {}),
        ...(range ? { start: range.startSeconds, end: range.endSeconds } : {}),
      },
      `Export ${format.toUpperCase()} (${quality})`,
      signal,
    );
    if (!gate.approved) {
      return {
        ok: false,
        kind: gate.kind,
        declined: gate.declined,
        error: gate.error,
      };
    }

    const rendersDir = this.studioHandle.adapter.rendersDir({
      id: project.id,
      dir: project.dir,
      title: project.name,
    });
    mkdirSync(rendersDir, { recursive: true });
    const ext = FORMAT_EXT[format] ?? ".mp4";
    const jobId = `${project.id}_${formatRenderOutputTimestamp(new Date())}-${randomBytes(3).toString("hex")}`;
    const outputPath = join(rendersDir, `${jobId}${ext}`);

    const state = this.studioHandle.adapter.startRender({
      project: { id: project.id, dir: project.dir, title: project.name },
      outputPath,
      format,
      fps,
      quality,
      jobId,
      ...(outputResolution ? { outputResolution } : {}),
      ...(compPath ? { composition: compPath } : {}),
      ...(range ? { range } : {}),
    });

    this.exportJobs.set(jobId, {
      jobId,
      projectId,
      projectDir: project.dir,
      format,
      createdAt: Date.now(),
      state,
    });

    this.mcpRouter.notifyServerMutationFinished(
      projectId,
      gate.callId,
      state.status === "failed" ? "error" : "applied",
    );

    const finished = await waitUntil(() => state.status !== "rendering", args.waitSeconds, signal);
    return {
      ok: state.status !== "failed",
      action: "start",
      jobId,
      format,
      quality,
      fps: Math.round(fpsToNumber(fps)),
      ...this.describeRender(projectId, project.dir, state),
      ...(!finished && args.waitSeconds ? { timedOut: true } : {}),
    };
  }
}
