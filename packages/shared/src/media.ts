export type MediaToolCategory = "core" | "asr" | "tts" | "vision" | "cloud";

export type MediaToolHealthStatus = "ready" | "partial" | "missing";

export interface MediaToolHealthItem {
  id: string;
  label: string;
  category: MediaToolCategory;
  status: MediaToolHealthStatus;
  optional?: boolean;
  detail: string;
  installCommand?: string;
}

export interface MediaToolingStatus {
  checkedAt: number;
  items: MediaToolHealthItem[];
}

export type ScriptEditAction =
  | "cut"
  | "restore"
  | "comment"
  | "fix_words"
  | "add_broll"
  | "add_zoom"
  | "add_title";

export interface TranscriptWord {
  id: string;
  text: string;
  start: number;
  end: number;
  speaker?: string;
  cut?: boolean;
  filler?: boolean;
  correctedFrom?: string;
}

export interface TranscriptFillerSuggestion {
  id: string;
  wordIds: string[];
  label: string;
  reason: "filler" | "repeat" | "pause";
  start: number;
  end: number;
  timeSavedSec: number;
}

export interface ProjectMediaAsset {
  name: string;
  relativePath: string;
  kind: "video" | "audio" | "image";
  size: number;
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  hasVideo?: boolean;
  isReference?: boolean;
  streamUrl: string;
}

export interface ProjectTranscriptResponse {
  exists: boolean;
  sourceAsset: string | null;
  engine: string | null;
  updatedAt: number | null;
  words: TranscriptWord[];
  cutWordIds: string[];
  fillerSuggestions: TranscriptFillerSuggestion[];
  mediaAssets: ProjectMediaAsset[];
}

export interface TranscribeMediaRequest {
  assetPath: string;
  engine?: "auto" | "whisper" | "parakeet" | "openai" | "heygen";
  language?: string;
  model?: string;
}

export interface ImportTranscriptRequest {
  format: "json" | "srt" | "vtt" | "text";
  content: string;
  sourceAsset?: string;
  durationSeconds?: number;
}

export interface PatchTranscriptRequest {
  cutWordIds?: string[];
  wordFixes?: Array<{ wordId: string; text: string }>;
  sourceAsset?: string | null;
}

export type BrandColorRole =
  | "background"
  | "surface"
  | "main"
  | "secondary"
  | "accent"
  | "text"
  | "neutral";

export interface BrandColorToken {
  id: string;
  name: string;
  role: BrandColorRole;
  hex: string;
}

export interface BrandTypographySpec {
  displayFont: string;
  bodyFont: string;
  monoFont: string;
  headlineWeight: string;
  letterSpacing: string;
}

export interface BrandMotionSpec {
  pacing: "snappy" | "editorial" | "cinematic" | "playful";
  defaultEase: string;
  notes: string;
}

export interface BrandKitAsset {
  name: string;
  relativePath: string;
  kind: "logo" | "font" | "media";
  size: number;
  url: string;
}

export interface BrandKitDocument {
  name: string;
  tagline: string;
  colors: BrandColorToken[];
  typography: BrandTypographySpec;
  motion: BrandMotionSpec;
  logoPath: string | null;
  rules: string[];
  filePath: "frame.md" | "DESIGN.md";
  updatedAt: number;
  rawMarkdown: string;
  assets: BrandKitAsset[];
}

export interface UpdateBrandKitRequest {
  name: string;
  tagline: string;
  colors: BrandColorToken[];
  typography: BrandTypographySpec;
  motion: BrandMotionSpec;
  logoPath: string | null;
  rules: string[];
  filePath?: "frame.md" | "DESIGN.md";
}

export interface BrandKitPreset {
  id: string;
  name: string;
  description: string;
  colors: BrandColorToken[];
  typography: BrandTypographySpec;
  motion: BrandMotionSpec;
  rules: string[];
}

export const BRAND_KIT_PRESETS: readonly BrandKitPreset[] = [
  {
    id: "obsidian-studio",
    name: "Obsidian Studio",
    description: "Near-black ground, crisp ink, emerald kinetic signal.",
    colors: [
      { id: "c-bg", name: "Ground", role: "background", hex: "#0a0a0a" },
      { id: "c-surface", name: "Surface", role: "surface", hex: "#141414" },
      { id: "c-text", name: "Ink", role: "text", hex: "#f5f5f5" },
      { id: "c-neutral", name: "Muted", role: "neutral", hex: "#a0a0a0" },
      { id: "c-accent", name: "Signal Green", role: "accent", hex: "#22c55e" },
    ],
    typography: {
      displayFont: "Inter",
      bodyFont: "Inter",
      monoFont: "IBM Plex Mono",
      headlineWeight: "700",
      letterSpacing: "-0.03em",
    },
    motion: {
      pacing: "snappy",
      defaultEase: "power3.out",
      notes: "Tight 0.35-0.55s entrances, crisp cuts on beat, no bouncy overshoot.",
    },
    rules: [
      "Keep 1px flat hairline borders instead of drop shadows.",
      "Reserve Signal Green for active focal highlights and callouts.",
      "Use tabular monospace numerals for timestamps and metrics.",
    ],
  },
  {
    id: "warm-paper",
    name: "Warm Paper",
    description: "Editorial cream canvas, deep carbon ink, forest green accent.",
    colors: [
      { id: "c-bg", name: "Paper", role: "background", hex: "#f6f5f1" },
      { id: "c-surface", name: "Card", role: "surface", hex: "#ffffff" },
      { id: "c-text", name: "Carbon", role: "text", hex: "#111111" },
      { id: "c-neutral", name: "Stone", role: "neutral", hex: "#6b6b6b" },
      { id: "c-accent", name: "Forest", role: "accent", hex: "#1a7a0a" },
    ],
    typography: {
      displayFont: "Inter",
      bodyFont: "Inter",
      monoFont: "IBM Plex Mono",
      headlineWeight: "600",
      letterSpacing: "-0.025em",
    },
    motion: {
      pacing: "editorial",
      defaultEase: "power2.out",
      notes: "Composed, generous holds for reading clarity and subtle vertical lifts.",
    },
    rules: [
      "Maintain strong 7:1+ contrast between carbon ink and paper ground.",
      "Let whitespace breathe around hero typography and captions.",
      "Use thin 1px dividers matching the warm stone palette.",
    ],
  },
  {
    id: "biennale-yellow",
    name: "Biennale Yellow",
    description: "Bold poster yellow, pitch black ink, museum editorial pacing.",
    colors: [
      { id: "c-bg", name: "Poster Yellow", role: "background", hex: "#f5c542" },
      { id: "c-surface", name: "Parchment", role: "surface", hex: "#fff8d6" },
      { id: "c-text", name: "Pitch Ink", role: "text", hex: "#121210" },
      { id: "c-neutral", name: "Charcoal", role: "neutral", hex: "#3d3b32" },
      { id: "c-accent", name: "Vermilion", role: "accent", hex: "#d9381e" },
    ],
    typography: {
      displayFont: "Inter",
      bodyFont: "Inter",
      monoFont: "IBM Plex Mono",
      headlineWeight: "800",
      letterSpacing: "-0.035em",
    },
    motion: {
      pacing: "cinematic",
      defaultEase: "expo.out",
      notes: "Confident poster wipes and sharp geometric masks with deliberate holds.",
    },
    rules: [
      "Anchor key headlines in high-weight uppercase or tight title case.",
      "Pair Poster Yellow backgrounds strictly with Pitch Ink typography.",
      "Use Vermilion sparingly for chapter markers and emphasis badges.",
    ],
  },
  {
    id: "electric-cobalt",
    name: "Electric Cobalt",
    description: "Deep midnight slate, ice white type, luminous cobalt accent.",
    colors: [
      { id: "c-bg", name: "Midnight", role: "background", hex: "#091021" },
      { id: "c-surface", name: "Slate", role: "surface", hex: "#111b33" },
      { id: "c-text", name: "Ice", role: "text", hex: "#f1f5ff" },
      { id: "c-neutral", name: "Steel", role: "neutral", hex: "#8b9bbf" },
      { id: "c-accent", name: "Cobalt", role: "accent", hex: "#3b82f6" },
    ],
    typography: {
      displayFont: "Inter",
      bodyFont: "Inter",
      monoFont: "IBM Plex Mono",
      headlineWeight: "700",
      letterSpacing: "-0.025em",
    },
    motion: {
      pacing: "snappy",
      defaultEase: "power4.out",
      notes: "Fast kinetic reveals, subtle z-depth glides, and clean technical transitions.",
    },
    rules: [
      "Use Cobalt exclusively for primary focal graphics and active caption words.",
      "Keep data charts and code overlays aligned on an 8px grid.",
      "Ensure subtitles remain legible over motion backgrounds with dark scrims.",
    ],
  },
];

export interface ReferenceAnalysisResponse {
  exists: boolean;
  filename?: string;
  relativePath?: string;
  streamUrl?: string;
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  keyframes: Array<{ time: number; url: string }>;
}
