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
  category: "media" | "composition" | "qa";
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
    description: "Run HyperFrames composition lint and visual frame inspection",
    category: "qa",
    promptDirective: "Run `npx hyperframes lint` and `studio_frame` across key timestamps to verify contrast, layout, and motion quality.",
  },
  {
    id: "render",
    label: "Render Export",
    description: "Verify build and prepare final MP4/WebM render output",
    category: "qa",
    promptDirective: "Verify the composition passes validation and trigger or guide a clean deterministic MP4 render.",
  },
];
