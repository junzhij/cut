import type { MediaToolingStatus } from "./media.js";

export type CutLocale = "zh-CN" | "en";

export interface LocalToolsStatus {
  ffmpeg: boolean;
  ffprobe: boolean;
  chromium: boolean;
  git: boolean;
}

export interface SettingsResponse {
  anthropicApiKeySet: boolean;
  openaiApiKeySet: boolean;
  geminiApiKeySet: boolean;
  heygenApiKeySet: boolean;
  defaultAgent: string;
  theme: "dark" | "paper";
  locale?: CutLocale;
  localTools: LocalToolsStatus;
  mediaTooling?: MediaToolingStatus;
}

export interface UpdateSettingsRequest {
  anthropicApiKey?: string | null;
  openaiApiKey?: string | null;
  geminiApiKey?: string | null;
  heygenApiKey?: string | null;
  defaultAgent?: string;
  theme?: "dark" | "paper";
  locale?: CutLocale;
}
