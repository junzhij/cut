import type { ScriptEditAction } from "./media.js";

export type PendingEditKind = "select" | "draw" | "comment" | "timeline_range" | "script_edit";

export interface PendingScriptEditRef {
  action: ScriptEditAction;
  wordIds: string[];
  textSnippet: string;
  replacementText?: string;
  sourceAsset?: string;
}

export interface PendingEditElementRef {
  handle?: string | null;
  id?: string | null;
  hfId?: string | null;
  selector?: string | null;
  selectorIndex?: number;
  tagName: string;
  label: string;
  sourceFile: string;
  boundingBox: { x: number; y: number; width: number; height: number };
  textContent?: string | null;
  inlineStyles?: Record<string, string>;
  computedStyles?: Record<string, string>;
}

export interface DrawStroke {
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
}

export interface PendingVideoEdit {
  id: string;
  projectId: string;
  sessionId?: string | null;
  kind: PendingEditKind;
  compositionPath: string;
  time: number;
  endTime?: number;
  note: string;
  element?: PendingEditElementRef;
  pin?: {
    x: number;
    y: number;
    normX: number;
    normY: number;
  };
  strokes?: DrawStroke[];
  scriptEdit?: PendingScriptEditRef;
  annotationImagePath?: string;
  annotationImageUrl?: string;
  createdAt: number;
}

export type ContextMentionKind =
  | "asset"
  | "file"
  | "composition"
  | "reference"
  | "library"
  | "library_folder"
  | "layer"
  | "playhead"
  | "project"
  | "tool"
  | "skill"
  | "brand_kit"
  | "script";

export interface ContextMention {
  id: string;
  trigger: "@" | "#" | "/";
  kind: ContextMentionKind;
  label: string;
  value: string;
  detail?: string;
  meta?: Record<string, unknown>;
}

export interface WorkflowToolDefinition {
  id: string;
  label: string;
  description: string;
  category: "media" | "composition" | "qa" | "matrix" | "library" | "brand" | "workspace";
  promptDirective: string;
}

export const WORKFLOW_TOOLS: readonly WorkflowToolDefinition[] = [
  {
    id: "storyboard",
    label: "Storyboard",
    description: "Plan scene breakdown, timing beats, camera moves, and typography before editing",
    category: "composition",
    promptDirective: "First outline a concise scene-by-scene storyboard with timestamps and motion beats, then implement it in HTML/CSS/GSAP.",
  },
  {
    id: "remove-background",
    label: "Remove Background",
    description: "Isolate subject from footage using local background removal pipeline",
    category: "media",
    promptDirective: "Use the local HyperFrames background removal tooling (`hyperframes remove-background` or media-use skill) to isolate the foreground subject.",
  },
  {
    id: "tts",
    label: "Local Voiceover (TTS)",
    description: "Synthesize narration audio locally via Kokoro/local TTS or configured API key",
    category: "media",
    promptDirective: "Generate narration voiceover using local TTS tools (`hyperframes tts` / media-use skill) and sync timeline timing to spoken duration.",
  },
  {
    id: "transcribe",
    label: "Transcribe & Captions",
    description: "Extract word-level timestamps and build animated captions",
    category: "media",
    promptDirective: "Transcribe the audio track with word-level timestamps (`hyperframes transcribe`) and wire synchronized captions.",
  },
  {
    id: "brand-kit",
    label: "Brand Kit",
    description: "Follow project DESIGN.md / frame.md colors, typography, and motion rules",
    category: "composition",
    promptDirective: "Inspect DESIGN.md / frame.md in the project and strictly apply its palette, typography, spacing, and motion easing tokens.",
  },
  {
    id: "lint",
    label: "Lint & Validate",
    description: "Run runtime diagnosis, layout geometry audit, and visual frame review",
    category: "qa",
    promptDirective: "Run `studio_diagnose`, `studio_layout_snapshot`, and `studio_contact_sheet` (or `studio_frames`) across key timestamps to verify lint rules, zero console/tofu errors, layout bounds, contrast, and motion quality.",
  },
  {
    id: "render",
    label: "Render Export",
    description: "Fast-check motion with studio_render_preview and export final video via studio_export",
    category: "qa",
    promptDirective: "Verify critical motion/audio beats with `studio_render_preview` and trigger final delivery via `studio_export` once verified.",
  },
];

export const APP_WORKFLOW_TOOLS: readonly WorkflowToolDefinition[] = [
  {
    id: "matrix-suite",
    label: "1→N Matrix Suite",
    description: "Create coordinated multi-aspect projects (16:9 + 9:16 + 1:1) and dispatch parallel project directors",
    category: "matrix",
    promptDirective:
      "Plan and create a coordinated 1→N multi-aspect video deliverable suite via `project_manage(action='create')` (binding shared Brand Kit and Global Library assets/references), then dispatch concrete HTML/CSS/GSAP composition tasks in parallel via `project_dispatch_task`.",
  },
  {
    id: "library-curate",
    label: "Library Audit & Curate",
    description: "Audit global library gaps, create folders, inspect previews, and batch-enrich descriptions & tags",
    category: "library",
    promptDirective:
      "Inspect the Global Asset Library using `library_audit` and `library_list_folders` (and `library_preview` for visual assets), create clean semantic folders via `library_manage_folder`, and batch-organize titles, descriptions, role tags, and folder placements via `library_batch_organize` under strict Zero Physical Delete.",
  },
  {
    id: "brand-architect",
    label: "Brand Kit Architect",
    description: "Design or refine global brand palettes, typography & motion tokens and bind across projects",
    category: "brand",
    promptDirective:
      "Inspect existing brand kits with `brand_list_kits` / `brand_get_kit`, create or update cohesive color tokens, typography, and GSAP motion rules via `brand_upsert_kit`, and bind or sync target projects via `project_configure(target='brand_kit')` when requested.",
  },
  {
    id: "workspace-audit",
    label: "Workspace Audit",
    description: "Inventory all projects, aspect ratios, brand bindings, assets, and active session progress",
    category: "workspace",
    promptDirective:
      "Call `project_list`, `library_audit`, and `brand_list_kits` (plus `project_get` / `project_list_sessions` as needed) to deliver a structured cross-project inventory and actionable production recommendations.",
  },
];
