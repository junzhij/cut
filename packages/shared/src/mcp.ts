export interface StudioMcpToolDefinition {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
}

/**
 * Default exposed 16 high-signal Cut Studio MCP tools:
 * - 7 retained/upgraded core tools
 * - 3 P0 visual / runtime / layout perception tools
 * - 3 P1 dynamic preview / media / audio-marker tools
 * - 3 P2 review playback / timeline markers / export workflow tools
 */
export type StudioToolName =
  | "studio_look"
  | "studio_select"
  | "studio_seek"
  | "studio_inspect"
  | "studio_set_text"
  | "studio_set_style"
  | "studio_transform"
  | "studio_frames"
  | "studio_diagnose"
  | "studio_layout_snapshot"
  | "studio_render_preview"
  | "studio_media_info"
  | "studio_audio_markers"
  | "studio_playback"
  | "studio_timeline_markers"
  | "studio_export";

/**
 * Legacy tools hidden from default `tools/list` to save schema tokens and avoid
 * low-leverage GSAP micro-writes, while remaining directly callable for backward compatibility.
 */
export type StudioLegacyHiddenToolName =
  | "studio_frame"
  | "studio_contact_sheet"
  | "studio_add_animation"
  | "studio_update_animation"
  | "studio_add_keyframe"
  | "studio_delete_animation";

export type StudioAnyCallableToolName = StudioToolName | StudioLegacyHiddenToolName;

export const STUDIO_TOOL_NAMES: readonly StudioToolName[] = [
  "studio_look",
  "studio_select",
  "studio_seek",
  "studio_inspect",
  "studio_set_text",
  "studio_set_style",
  "studio_transform",
  "studio_frames",
  "studio_diagnose",
  "studio_layout_snapshot",
  "studio_render_preview",
  "studio_media_info",
  "studio_audio_markers",
  "studio_playback",
  "studio_timeline_markers",
  "studio_export",
];

export const STUDIO_LEGACY_HIDDEN_TOOL_NAMES: readonly StudioLegacyHiddenToolName[] = [
  "studio_frame",
  "studio_contact_sheet",
  "studio_add_animation",
  "studio_update_animation",
  "studio_add_keyframe",
  "studio_delete_animation",
];

export const STUDIO_ALL_CALLABLE_TOOL_NAMES: readonly StudioAnyCallableToolName[] = [
  ...STUDIO_TOOL_NAMES,
  ...STUDIO_LEGACY_HIDDEN_TOOL_NAMES,
];

/**
 * Server-authoritative tools execute directly on @cut/server (via PerceptionPagePool,
 * @cut/producer, FFmpeg, or project services) and NEVER push `tool_invoke` to a browser
 * tab or disturb the user's Studio playhead.
 */
export const STUDIO_SERVER_AUTHORITATIVE_TOOL_NAMES: readonly StudioAnyCallableToolName[] = [
  "studio_frames",
  "studio_contact_sheet",
  "studio_diagnose",
  "studio_layout_snapshot",
  "studio_render_preview",
  "studio_media_info",
  "studio_audio_markers",
  "studio_timeline_markers",
  "studio_export",
  "studio_frame",
];

/**
 * Most MCP clients give up on a call after 60 s, so one wait stays below that.
 */
export const MAX_TOOL_WAIT_SECONDS = 45;

export const WAIT_SECONDS_SCHEMA = {
  type: "number",
  minimum: 0,
  maximum: MAX_TOOL_WAIT_SECONDS,
  description: `Wait up to this many seconds (max ${MAX_TOOL_WAIT_SECONDS}) for it to finish before answering (default 0). If the answer has timedOut: true it is still running; call again.`,
};

export const STUDIO_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "studio_look",
    title: "Look at the composition",
    readOnly: true,
    description:
      "Read Cut Studio's live state in one call: open project and composition, playhead and duration, current selection, nested scene elements with source-safe handles, and all timeline clips.",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          maxLength: 128,
          description: "Case-insensitive substring matched against element label, tag, and handle.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Cap the returned elements and clips (default and max 200).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_select",
    title: "Select an element",
    readOnly: false,
    description:
      "Select an element in Cut Studio using its handle from studio_look (0ms instant navigation, non-blocking) so the human sees the same selection box and inspector.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "An element handle from studio_look." },
      },
      required: ["handle"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_seek",
    title: "Move the playhead",
    readOnly: false,
    description:
      "Move the Studio playhead to a specific time in seconds and pause playback (0ms instant navigation, non-blocking).",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Playhead position in seconds." },
      },
      required: ["time"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_inspect",
    title: "Inspect one element",
    readOnly: true,
    description:
      "Inspect any element's resolved styles, inline styles, text fields, bounding box, GSAP animations (works for any handle without selecting first), and editing capabilities.",
    inputSchema: {
      type: "object",
      properties: {
        handle: {
          type: "string",
          description: "An element handle from studio_look. Omit to inspect the current selection.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_set_text",
    title: "Set an element's text",
    readOnly: false,
    description: "Set one element's text content using its source-safe handle from studio_look.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        text: { type: "string", description: "The new text content." },
        field: { type: "string", description: "Optional text field key from studio_inspect." },
      },
      required: ["handle", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_set_style",
    title: "Set an element's styles",
    readOnly: false,
    description:
      'Atomically apply multiple CSS styles to one element in a single commit (<200ms, 1 undo step), e.g. {"color": "#3ce6ac", "font-size": "64px"}. Supports writing back to matching CSS rules via target: "rule" | "auto" | "inline".',
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        styles: {
          type: "object",
          description: "CSS property to value map applied atomically in one transaction.",
          additionalProperties: { type: "string" },
        },
        target: {
          type: "string",
          enum: ["auto", "rule", "inline"],
          description:
            'Where to write styles: "inline" (default, inline style attribute), "rule" (matching CSS rule in <style> or local .css), or "auto" (exclusive #id/.class rule when available, else inline).',
        },
        ruleSelector: {
          type: "string",
          description: "Optional explicit CSS rule selector when target is 'rule' or 'auto'.",
        },
        allowSharedRule: {
          type: "boolean",
          description:
            "Set true to permit updating a CSS rule that matches multiple elements; otherwise shared rules are safely refused.",
        },
      },
      required: ["handle", "styles"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_transform",
    title: "Move, resize or rotate",
    readOnly: false,
    description:
      "Move (x, y), resize (width, height), or rotate (degrees) an element using its handle from studio_look. Automatically falls back to incremental manual offsets on multi-timeline compositions.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        x: { type: "number", description: "New x offset in pixels (must pair with y)." },
        y: { type: "number", description: "New y offset in pixels (must pair with x)." },
        width: { type: "number", minimum: 0, description: "New width (must pair with height)." },
        height: { type: "number", minimum: 0, description: "New height (must pair with width)." },
        rotate: { type: "number", description: "Rotation in degrees." },
      },
      required: ["handle"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_frames",
    title: "See frames of the video",
    readOnly: true,
    description:
      "See rendered frames without moving the user's playhead. One time returns that frame; several return one timestamped contact sheet image (`t=XX.XXs (#frame)`), plus a file path per frame. With no arguments it covers the whole composition in 6 frames.",
    inputSchema: {
      type: "object",
      properties: {
        times: {
          type: "array",
          items: { type: "number", minimum: 0 },
          minItems: 1,
          maxItems: 16,
          description: "Explicit list of timestamps in seconds to capture.",
        },
        start: { type: "number", minimum: 0, description: "Range start in seconds (used with end/count)." },
        end: { type: "number", minimum: 0, description: "Range end in seconds (used with start/count)." },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 16,
          description: "Number of evenly spaced frames across [start, end] (default 6).",
        },
        columns: {
          type: "integer",
          minimum: 1,
          maximum: 4,
          description: "Contact sheet columns (default: chosen from the number of frames).",
        },
        compositionPath: {
          type: "string",
          description: "Optional composition relative path (default index.html).",
        },
        width: {
          type: "integer",
          minimum: 160,
          maximum: 1920,
          description: "Optional output width for individual frames (default 960).",
        },
        includeImage: {
          type: "boolean",
          description: "Include native MCP image content block (default true).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_diagnose",
    title: "Diagnose lint, runtime, fonts & determinism",
    readOnly: true,
    description:
      "Run a 4-in-1 static + runtime composition health check: @cut/lint contract checks, boot/seek console errors & warnings, 404 assets, empty GSAP targets, Canvas \\u0378 missing-glyph tofu detection, and optional determinism audit.",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Single timestamp to inspect." },
        times: {
          type: "array",
          items: { type: "number", minimum: 0 },
          maxItems: 8,
          description: "Multiple timestamps to inspect for runtime errors and tofu glyphs.",
        },
        compositionPath: {
          type: "string",
          description: "Optional composition relative path (default index.html).",
        },
        checkDeterminism: {
          type: "boolean",
          description:
            "Compare stepped playback, cold direct jump, and reverse jump at target time to detect timers/randomness/unreset state.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_layout_snapshot",
    title: "Measure full-frame layout geometry & issues",
    readOnly: true,
    description:
      "Measure every visible element in design coordinates at a given time (box, effectiveVisibleBox, opacity, zIndex, lineCount) and pre-compute layout issues: out_of_canvas, safe_area_breach, text_clipped, unexpected_multiline_wrap, visual_overlap, and low_contrast.",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Timestamp in seconds (default 0)." },
        compositionPath: {
          type: "string",
          description: "Optional composition relative path (default index.html).",
        },
        detail: {
          type: "string",
          enum: ["semantic", "all"],
          description: '"semantic" (default) returns key text/media/card layers; "all" returns every visible element.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_render_preview",
    title: "Fast sub-range MP4 + micro-strip preview",
    readOnly: true,
    description:
      "Fast-render a short sub-range [start, end] to a lightweight MP4 preview (~2s) plus a 4x2 micro contact sheet JPEG (native MCP image), blackdetect/freezedetect anomalies, and EBU R128 loudness.",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "number", minimum: 0, description: "Sub-range start in seconds." },
        end: { type: "number", minimum: 0, description: "Sub-range end in seconds (must exceed start)." },
        fps: {
          type: "integer",
          minimum: 4,
          maximum: 30,
          description: "Preview frame rate (default 10).",
        },
        resolution: {
          type: "string",
          enum: ["480p", "720p", "source"],
          description: "Preview resolution tier (default 480p; automatically preserves non-standard aspect ratios).",
        },
        compositionPath: {
          type: "string",
          description: "Optional composition relative path (default index.html).",
        },
      },
      required: ["start", "end"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_media_info",
    title: "Inspect project media assets & reference videos (read-only)",
    readOnly: true,
    description:
      "Pure read-only inspection of project video, audio, and image assets plus multi-reference videos (roleTag, notes, syncOffsetSec, cached keyframes, dimensions, aspect ratio, fps, exact duration, proxy status, loudness, and the title/description/tags/notes of files imported from the global library) and missing composition references.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Optional project-relative media path (e.g. assets/bgm.mp3). Omit to summarize all project media & reference videos.",
        },
        referenceId: {
          type: "string",
          description: "Optional multi-reference video ID to inspect a specific reference (including cut_home read-only fallback references).",
        },
        includeReferences: {
          type: "boolean",
          description: "Include the project's multi-reference videos summary array (default true on full scan).",
        },
        includeLoudness: {
          type: "boolean",
          description: "Measure EBU R128 integrated loudness / true peak when inspecting an audio/video file (default true for single path).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_audio_markers",
    title: "Extract beats, silences & transcript timings",
    readOnly: true,
    description:
      "Analyze an audio/video asset or project reference video via single-pass PCM decoding into @cut/core/beats (identical to Studio's BeatStrip), FFmpeg silencedetect gaps, and transcript.json sentence/word timings — outputting both sourceTime and global compositionTime.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Project-relative path to the audio or video file (e.g. assets/bgm.mp3 or cut-ref://<id>). Provide either path or referenceId.",
        },
        referenceId: {
          type: "string",
          description: "Optional project reference video ID (supports both project-stored and read-only cut_home references).",
        },
        start: { type: "number", minimum: 0, description: "Optional start time filter (seconds)." },
        end: { type: "number", minimum: 0, description: "Optional end time filter (seconds)." },
        granularity: {
          type: "string",
          enum: ["sentence", "word"],
          description: 'Transcript marker granularity: "sentence" (default) or "word".',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_playback",
    title: "Control Studio review playback",
    readOnly: false,
    description:
      "Drive Studio's live player immediately (0ms, non-blocking): play, pause, loop_range [inPoint, outPoint], set_rate, or set_muted so the user can review your edits right away.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["play", "pause", "loop_range", "set_rate", "set_muted"],
          description: "Playback control action.",
        },
        inPoint: { type: "number", minimum: 0, description: "Loop in-point in seconds (for loop_range)." },
        outPoint: { type: "number", minimum: 0, description: "Loop out-point in seconds (for loop_range)." },
        rate: { type: "number", minimum: 0.25, maximum: 4, description: "Playback rate multiplier (for set_rate)." },
        muted: { type: "boolean", description: "Mute state (for set_muted)." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_timeline_markers",
    title: "Read or write timeline beats & chapter markers",
    readOnly: false,
    description:
      'List, set, clear, or sync timeline markers. Beat markers write to beats/<audio>.json (updating Studio BeatStrip live); chapter/cue/todo markers write to markers.json (rendered on TimelineRuler without triggering preview rebuilds).',
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "set", "clear", "sync_beats"],
          description: "Marker operation (list is read-only; set/clear/sync_beats require confirmation in Studio).",
        },
        kind: {
          type: "string",
          enum: ["all", "chapter", "cue", "todo", "beat"],
          description: "Optional filter for list/clear.",
        },
        audioPath: {
          type: "string",
          description: "Project-relative audio path for sync_beats or beat markers (e.g. assets/bgm.mp3).",
        },
        markers: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              time: { type: "number", minimum: 0 },
              endTime: { type: "number", minimum: 0 },
              label: { type: "string" },
              kind: { type: "string", enum: ["chapter", "cue", "todo", "beat"] },
              color: { type: "string" },
              note: { type: "string" },
              strength: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["time"],
          },
          description: "Markers to write when action is 'set'.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_export",
    title: "Start, check, or cancel final video export",
    readOnly: false,
    description:
      'Manage formal video renders via Cut Studio\'s render queue. "status" is read-only; "start" triggers a formal render (confirmed via Studio Rehearsal); "cancel" aborts a running export. Set waitSeconds on "start" or "status" to get the result when it finishes instead of checking repeatedly.',
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "status", "cancel"],
          description: "Export queue action.",
        },
        format: {
          type: "string",
          enum: ["mp4", "webm", "mov", "gif"],
          description: "Output format (default mp4).",
        },
        resolution: {
          type: "string",
          description: "Optional CanvasResolution preset (e.g. landscape, landscape-720p, portrait, square).",
        },
        fps: { type: "integer", minimum: 1, maximum: 120, description: "Output FPS (default 30)." },
        quality: {
          type: "string",
          enum: ["draft", "standard", "high"],
          description: "Render quality tier (default standard).",
        },
        start: { type: "number", minimum: 0, description: "Optional sub-range start in seconds." },
        end: { type: "number", minimum: 0, description: "Optional sub-range end in seconds." },
        compositionPath: { type: "string", description: "Optional entry composition path." },
        jobId: { type: "string", description: "Render jobId for status or cancel." },
        waitSeconds: WAIT_SECONDS_SCHEMA,
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

export const STUDIO_LEGACY_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "studio_contact_sheet",
    title: "Render timestamped contact sheet (legacy alias)",
    readOnly: true,
    description: "Legacy contact sheet alias. Prefer studio_frames, which returns the same sheet.",
    inputSchema: {
      type: "object",
      properties: {
        times: {
          type: "array",
          items: { type: "number", minimum: 0 },
          minItems: 1,
          maxItems: 16,
          description: "Explicit timestamps in seconds.",
        },
        start: { type: "number", minimum: 0, description: "Range start in seconds (default 0)." },
        end: { type: "number", minimum: 0, description: "Range end in seconds (default duration)." },
        count: {
          type: "integer",
          minimum: 1,
          maximum: 16,
          description: "Number of tiles when times is omitted (default 6).",
        },
        columns: {
          type: "integer",
          minimum: 1,
          maximum: 4,
          description: "Grid columns (default 3).",
        },
        tileWidth: {
          type: "integer",
          minimum: 160,
          maximum: 960,
          description: "Tile width in pixels (default 480).",
        },
        compositionPath: {
          type: "string",
          description: "Optional composition relative path (default index.html).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_frame",
    title: "See the composition (legacy alias)",
    readOnly: true,
    description:
      "Legacy single-frame capture alias backed by the server PerceptionPagePool. Prefer studio_frames.",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Seconds. Omit to capture at current playhead." },
        settleMs: { type: "integer", minimum: 0, maximum: 5000 },
        compositionPath: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_add_animation",
    title: "Add an animation (legacy)",
    readOnly: false,
    description: "Legacy GSAP animation helper. Prefer editing GSAP timelines directly in source files.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string" },
        method: { type: "string", enum: ["to", "from", "set", "fromTo"] },
      },
      required: ["handle", "method"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_update_animation",
    title: "Change an animation (legacy)",
    readOnly: false,
    description: "Legacy GSAP animation helper. Prefer editing GSAP timelines directly in source files.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string" },
        animationId: { type: "string" },
        duration: { type: "number", minimum: 0 },
        ease: { type: "string" },
        position: { type: "number" },
      },
      required: ["handle", "animationId"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_add_keyframe",
    title: "Add a keyframe (legacy)",
    readOnly: false,
    description: "Legacy GSAP keyframe helper. Prefer editing GSAP timelines directly in source files.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string" },
        animationId: { type: "string" },
        percent: { type: "number", minimum: 0, maximum: 100 },
        properties: { type: "object" },
      },
      required: ["handle", "animationId", "percent", "properties"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_delete_animation",
    title: "Remove an animation (legacy)",
    readOnly: false,
    description: "Legacy GSAP animation helper. Prefer editing GSAP timelines directly in source files.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string" },
        animationId: { type: "string" },
      },
      required: ["handle", "animationId"],
      additionalProperties: false,
    },
  },
];

export interface McpBridgeStatus {
  projectId: string;
  mode: "browser" | "headless";
  connectedClients: number;
  registeredTools: string[];
  lastToolCallAt?: number;
}

export interface McpInvokeResult {
  origin: "browser" | "headless";
  result: unknown;
  durationMs: number;
}

export type ToolRehearsalMode = "turbo" | "approve";

const STUDIO_ALL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  ...STUDIO_TOOL_DEFINITIONS,
  ...STUDIO_LEGACY_TOOL_DEFINITIONS,
];

const STUDIO_READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(
  STUDIO_ALL_DEFINITIONS.filter((t) => t.readOnly).map((t) => t.name),
);

const STUDIO_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>(STUDIO_ALL_CALLABLE_TOOL_NAMES);
const STUDIO_LEGACY_HIDDEN_SET: ReadonlySet<string> = new Set<string>(
  STUDIO_LEGACY_HIDDEN_TOOL_NAMES,
);
const STUDIO_SERVER_AUTHORITATIVE_SET: ReadonlySet<string> = new Set<string>(
  STUDIO_SERVER_AUTHORITATIVE_TOOL_NAMES,
);

/** Navigation & playback tools perform zero file mutations and execute at 0ms without Rehearsal blocking. */
const STUDIO_NAVIGATION_TOOL_SET: ReadonlySet<string> = new Set([
  "studio_seek",
  "studio_select",
  "studio_playback",
]);

export function isKnownStudioTool(toolName: string): toolName is StudioAnyCallableToolName {
  return STUDIO_TOOL_NAME_SET.has(toolName);
}

export function isLegacyHiddenStudioTool(toolName: string): toolName is StudioLegacyHiddenToolName {
  return STUDIO_LEGACY_HIDDEN_SET.has(toolName);
}

export function isServerAuthoritativeStudioTool(toolName: string): boolean {
  return STUDIO_SERVER_AUTHORITATIVE_SET.has(toolName);
}

export function isStudioReadOnlyTool(toolName: string): boolean {
  return STUDIO_READ_ONLY_TOOL_SET.has(toolName);
}

export function isStudioNavigationTool(toolName: string): boolean {
  return STUDIO_NAVIGATION_TOOL_SET.has(toolName);
}

/**
 * True ONLY for tools that actually mutate project files or kick off a formal export job
 * and therefore warrant Studio Rehearsal ghost preview / human confirmation.
 */
export function isStudioRehearsalRequiredTool(
  toolName: string,
  args?: Record<string, unknown>,
): boolean {
  if (STUDIO_READ_ONLY_TOOL_SET.has(toolName)) return false;
  if (STUDIO_NAVIGATION_TOOL_SET.has(toolName)) return false;
  if (toolName === "studio_timeline_markers") {
    const action = typeof args?.action === "string" ? args.action : "list";
    return action !== "list";
  }
  if (toolName === "studio_export") {
    const action = typeof args?.action === "string" ? args.action : "status";
    return action === "start";
  }
  return true;
}
