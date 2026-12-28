import type { MediaToolHealthItem, MediaToolingStatus } from "@cut/shared";
import { findFfBinary } from "@cut/parsers/ff-binaries";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveChromiumExecutablePath } from "../projects/studioAdapter.js";
import {
  getAsrCacheRoots,
  resolveParakeetBinary,
  resolveParakeetModelBundle,
  resolveWhisperBinary,
  resolveWhisperModel,
} from "./localAsrRunner.js";

function findInCacheRoots(...parts: string[]): string | null {
  for (const root of getAsrCacheRoots()) {
    const candidate = join(root, ...parts);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface ApiKeyFlags {
  anthropicApiKeySet: boolean;
  openaiApiKeySet: boolean;
  geminiApiKeySet: boolean;
  heygenApiKeySet: boolean;
}

export function isLocalWhisperReady(): boolean {
  return Boolean(resolveWhisperBinary() && resolveWhisperModel());
}

export function isLocalParakeetReady(): boolean {
  return Boolean(resolveParakeetBinary() && resolveParakeetModelBundle());
}

export function probeMediaTooling(flags: ApiKeyFlags): MediaToolingStatus {
  const ffmpegPath = findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg");
  const ffprobePath = findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe");
  const chromiumPath = resolveChromiumExecutablePath();
  const gitPath = Bun.which("git");

  // Whisper local ASR (~/.cache/cut & ~/.cache/hyperframes)
  const whisperBin = resolveWhisperBinary();
  const whisperModel = resolveWhisperModel();

  // Parakeet / Sherpa-ONNX local ASR (~/.cache/cut & ~/.cache/hyperframes)
  const parakeetBin = resolveParakeetBinary();
  const parakeetBundle = resolveParakeetModelBundle();

  // Kokoro local TTS
  const hasKokoroModel = Boolean(findInCacheRoots("tts", "models", "kokoro-v1.0.onnx"));
  const hasKokoroVoices = Boolean(findInCacheRoots("tts", "voices", "voices-v1.0.bin"));

  // U2Net background removal
  const hasU2net = Boolean(findInCacheRoots("background-removal", "models", "u2net_human_seg.onnx"));

  const items: MediaToolHealthItem[] = [
    // Core binaries
    {
      id: "ffmpeg",
      label: "FFmpeg",
      category: "core",
      status: ffmpegPath ? "ready" : "missing",
      detail: ffmpegPath ? `Ready (${ffmpegPath})` : "Required for encoding, frames, and waveforms",
      installCommand: "apt install ffmpeg",
    },
    {
      id: "ffprobe",
      label: "FFprobe",
      category: "core",
      status: ffprobePath ? "ready" : "missing",
      detail: ffprobePath ? `Ready (${ffprobePath})` : "Required for media duration & metadata probing",
      installCommand: "apt install ffmpeg",
    },
    {
      id: "chromium",
      label: "Chromium",
      category: "core",
      status: chromiumPath ? "ready" : "missing",
      detail: chromiumPath ? `Ready (${chromiumPath})` : "Required for preview capture & MP4 rendering",
      installCommand: "apt install chromium",
    },
    {
      id: "git",
      label: "Git",
      category: "core",
      status: gitPath ? "ready" : "missing",
      detail: gitPath ? `Ready (${gitPath})` : "Required for Shadow Git Undo Turn snapshots",
      installCommand: "apt install git",
    },

    // Local AI models
    {
      id: "whisper",
      label: "Whisper ASR",
      category: "asr",
      status: whisperBin && whisperModel ? "ready" : whisperBin || whisperModel ? "partial" : "missing",
      detail:
        whisperBin && whisperModel
          ? `Binary + ${whisperModel.name}`
          : whisperBin
            ? "Binary ready, ggml model not cached under ~/.cache/cut/whisper/models"
            : whisperModel
              ? `Model ${whisperModel.name} cached, whisper-cli missing`
              : "Local offline transcription (whisper.cpp)",
      installCommand:
        "Install whisper-cli and place ggml-small.en.bin in ~/.cache/cut/whisper/models/",
    },
    {
      id: "parakeet",
      label: "Parakeet ASR",
      category: "asr",
      status:
        parakeetBin && parakeetBundle
          ? "ready"
          : parakeetBin || parakeetBundle
            ? "partial"
            : "missing",
      detail:
        parakeetBin && parakeetBundle
          ? `Ready (${parakeetBundle.name})`
          : parakeetBin || parakeetBundle
            ? "Partially installed (need sherpa-onnx-offline + tokens.txt + *.onnx)"
            : "Fast local ASR model (sherpa-onnx)",
      installCommand:
        "Install sherpa-onnx-offline and place ONNX model + tokens.txt in ~/.cache/cut/parakeet/",
    },
    {
      id: "kokoro_tts",
      label: "Kokoro TTS",
      category: "tts",
      status:
        hasKokoroModel && hasKokoroVoices
          ? "ready"
          : hasKokoroModel || hasKokoroVoices
            ? "partial"
            : "missing",
      detail:
        hasKokoroModel && hasKokoroVoices
          ? "kokoro-v1.0.onnx + voices-v1.0.bin"
          : hasKokoroModel || hasKokoroVoices
            ? "Partial model cache detected"
            : "On-device Kokoro-82M voiceover synthesis",
      installCommand:
        "Place kokoro-v1.0.onnx & voices-v1.0.bin under ~/.cache/cut/tts/{models,voices}/",
    },
    {
      id: "remove_background",
      label: "U2Net Cutout",
      category: "vision",
      status: hasU2net ? "ready" : "missing",
      detail: hasU2net
        ? "u2net_human_seg.onnx cached"
        : "Local subject cutout / background removal",
      installCommand: "Place u2net_human_seg.onnx under ~/.cache/cut/background-removal/models/",
    },

    // Cloud / Optional API Providers
    {
      id: "openai_whisper",
      label: "OpenAI Whisper",
      category: "cloud",
      status: flags.openaiApiKeySet ? "ready" : "missing",
      optional: true,
      detail: flags.openaiApiKeySet
        ? "API key configured (whisper-1 fallback active)"
        : "Optional cloud word-level transcription fallback",
    },
    {
      id: "gemini_media",
      label: "Gemini API",
      category: "cloud",
      status: flags.geminiApiKeySet ? "ready" : "missing",
      optional: true,
      detail: flags.geminiApiKeySet
        ? "API key configured"
        : "Optional multimodal / video understanding key",
    },
    {
      id: "anthropic_api",
      label: "Anthropic API",
      category: "cloud",
      status: flags.anthropicApiKeySet ? "ready" : "missing",
      optional: true,
      detail: flags.anthropicApiKeySet
        ? "API key configured"
        : "Optional direct key (CLI login works without it)",
    },
    {
      id: "heygen_api",
      label: "HeyGen (Optional)",
      category: "cloud",
      status: flags.heygenApiKeySet ? "ready" : "missing",
      optional: true,
      detail: flags.heygenApiKeySet
        ? "API key configured"
        : "Optional cloud avatars, music catalog & ASR",
    },
  ];

  return {
    checkedAt: Date.now(),
    items,
  };
}
