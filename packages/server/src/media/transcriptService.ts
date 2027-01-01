import type {
  ImportTranscriptRequest,
  PatchTranscriptRequest,
  ProjectMediaAsset,
  ProjectTranscriptResponse,
  TranscribeMediaRequest,
  TranscriptFillerSuggestion,
  TranscriptWord,
} from "@cut/shared";
import { findFfBinary } from "@cut/parsers/ff-binaries";
import {
  inCredentialFolder,
  isCredentialOrToolStatePath,
  isVcsOrSecretPath,
} from "@cut/parsers/private-path";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import {
  getProjectCacheFilePaths,
  readJsonWithProjectFallback,
  writeWithProjectFallback,
} from "../projects/projectStatePaths.js";
import { AsyncSemaphore, spawnAsync } from "./libraryProbeService.js";
import { LocalAsrError, runLocalAsrTranscription } from "./localAsrRunner.js";
import { isLocalParakeetReady, isLocalWhisperReady } from "./mediaProbe.js";

const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg"]);
const SKIP_DIRS = new Set([".cut-cache", ".git", ".hf-versions", ".hyperframes", ".thumbnails", "node_modules", "renders"]);

const SINGLE_WORD_FILLERS = new Set([
  "um",
  "uh",
  "uhh",
  "uhm",
  "erm",
  "hmm",
  "mm",
  "er",
  "嗯",
  "啊",
  "呃",
  "那个",
  "就是",
]);

const SOFT_FILLERS = new Set(["like", "actually", "basically", "literally"]);

const TWO_WORD_FILLERS = new Set(["you know", "i mean", "sort of", "kind of"]);

const LOCAL_ASR_INSTALL_HINT =
  "Install whisper-cli or sherpa-onnx-offline + model under ~/.cache/cut/{whisper,parakeet}";

interface RawTranscriptWord {
  id?: string;
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

interface TranscriptMeta {
  sourceAsset: string | null;
  engine: string | null;
  cutWordIds: string[];
  correctedFrom: Record<string, string>;
  updatedAt: number;
}

export class MediaRouteError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "MediaRouteError";
  }
}

function getFfprobeBin(): string | null {
  return findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe") ?? null;
}

function getFfmpegBin(): string | null {
  return findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg") ?? null;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function parseFrameRate(raw: unknown): number | undefined {
  if (typeof raw !== "string" || !raw.includes("/")) return undefined;
  const [numStr, denStr] = raw.split("/");
  const num = Number(numStr);
  const den = Number(denStr);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return undefined;
  const fps = num / den;
  return fps > 0 && fps < 240 ? Math.round(fps * 100) / 100 : undefined;
}

export interface MediaProbe {
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
  hasVideo?: boolean;
}

const probeSlots = new AsyncSemaphore(4);
const probeCache = new Map<string, { stamp: string; probe: Promise<MediaProbe> }>();
const MAX_CACHED_PROBES = 2000;

/** Asks ffprobe once per version of a file, without holding up the server meanwhile. */
export function probeMediaFile(filePath: string): Promise<MediaProbe> {
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st) return Promise.resolve({});
  const stamp = `${st.size}:${st.mtimeMs}`;
  const cached = probeCache.get(filePath);
  if (cached?.stamp === stamp) return cached.probe;

  const probe = probeSlots.run(() => runFfprobe(filePath));
  const entry = { stamp, probe };
  probeCache.set(filePath, entry);
  if (probeCache.size > MAX_CACHED_PROBES) probeCache.delete(probeCache.keys().next().value!);
  // A failed probe may be a file still being written or a missing ffprobe, so it is not remembered
  void probe.then((result) => {
    if (Object.keys(result).length === 0 && probeCache.get(filePath) === entry) probeCache.delete(filePath);
  });
  return probe;
}

async function runFfprobe(filePath: string): Promise<MediaProbe> {
  const ffprobe = getFfprobeBin();
  if (!ffprobe) return {};

  try {
    const { exitCode, stdout } = await spawnAsync(
      [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height,r_frame_rate",
        "-of",
        "json",
        filePath,
      ],
      15_000,
    );
    if (exitCode !== 0) return {};
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
      }>;
    };
    const durationRaw = parsed.format?.duration ? Number.parseFloat(parsed.format.duration) : NaN;
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === "video");
    const audioStream = streams.find((s) => s.codec_type === "audio");

    return {
      duration: Number.isFinite(durationRaw) && durationRaw > 0 ? round3(durationRaw) : undefined,
      width: typeof videoStream?.width === "number" ? videoStream.width : undefined,
      height: typeof videoStream?.height === "number" ? videoStream.height : undefined,
      fps: videoStream ? parseFrameRate(videoStream.r_frame_rate) : undefined,
      hasVideo: Boolean(videoStream),
      hasAudio: Boolean(audioStream),
    };
  } catch {
    return {};
  }
}

export function buildMediaStreamUrl(projectId: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const encodedPath = normalized
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/api/cut/projects/${encodeURIComponent(projectId)}/media-stream/${encodedPath}`;
}

const ALLOWED_HIDDEN_MEDIA_PREFIXES = [
  ".cut-cache/frames/",
  ".cut-cache/previews/",
  ".cut-cache/reference-frames/",
  ".cut-cache/annotations/",
  ".media/",
];

function isBlockedPrivateMediaPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm) return true;
  if (isVcsOrSecretPath(norm) || isCredentialOrToolStatePath(norm) || inCredentialFolder(norm)) {
    return true;
  }
  const segments = norm.split("/");
  if (segments.some((s) => s === "..")) return true;
  if (segments.some((s) => s.startsWith("."))) {
    return !ALLOWED_HIDDEN_MEDIA_PREFIXES.some((prefix) => norm.startsWith(prefix));
  }
  return false;
}

export function resolveContainedProjectFile(projectDir: string, relPath: string): string {
  if (!relPath || relPath.includes("\0")) {
    throw new MediaRouteError(400, "INVALID_PATH", "Invalid asset path");
  }
  const cleanRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (isBlockedPrivateMediaPath(cleanRel)) {
    throw new MediaRouteError(403, "PATH_FORBIDDEN", "Access to private or secret project files is forbidden");
  }
  const realRoot = realpathSync(projectDir);
  const candidate = resolve(realRoot, cleanRel);
  if (!candidate.startsWith(realRoot + sep)) {
    throw new MediaRouteError(403, "PATH_FORBIDDEN", "Asset path escapes project directory");
  }
  if (!existsSync(candidate)) {
    throw new MediaRouteError(404, "ASSET_NOT_FOUND", `Asset not found: ${cleanRel}`);
  }
  const realTarget = realpathSync(candidate);
  if (!realTarget.startsWith(realRoot + sep)) {
    throw new MediaRouteError(403, "SYMLINK_ESCAPE", "Asset symlink escapes project directory");
  }
  const realRel = relative(realRoot, realTarget).split("\\").join("/");
  if (isBlockedPrivateMediaPath(realRel)) {
    throw new MediaRouteError(403, "PATH_FORBIDDEN", "Symlink resolves to a private or secret file");
  }
  return realTarget;
}

export async function listProjectMediaAssets(
  projectId: string,
  projectDir: string,
): Promise<ProjectMediaAsset[]> {
  const found: Array<Promise<ProjectMediaAsset>> = [];

  const scanDir = (dir: string, depth: number) => {
    if (depth > 3 || !existsSync(dir)) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.startsWith(".") || SKIP_DIRS.has(entry)) continue;
      const fullPath = join(dir, entry);
      let st;
      try {
        st = statSync(fullPath);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (depth === 0 && entry !== "assets") continue;
        if (entry === "brand-kit") continue;
        scanDir(fullPath, depth + 1);
        continue;
      }
      if (!st.isFile()) continue;

      const ext = extname(entry).toLowerCase();
      let kind: ProjectMediaAsset["kind"] | null = null;
      if (VIDEO_EXTS.has(ext)) kind = "video";
      else if (AUDIO_EXTS.has(ext)) kind = "audio";
      else if (IMAGE_EXTS.has(ext)) kind = "image";
      if (!kind) continue;

      const relPath = relative(projectDir, fullPath).replace(/\\/g, "/");
      const assetKind = kind;
      const describe = (probed: MediaProbe): ProjectMediaAsset => ({
        name: entry,
        relativePath: relPath,
        kind: assetKind,
        size: st.size,
        duration: probed.duration,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        hasAudio: probed.hasAudio,
        hasVideo: probed.hasVideo,
        isReference: assetKind === "video" && /^reference-/i.test(entry),
        streamUrl: buildMediaStreamUrl(projectId, relPath),
      });
      found.push(
        (kind === "image" ? Promise.resolve<MediaProbe>({}) : probeMediaFile(fullPath)).then(describe),
      );
    }
  };

  scanDir(projectDir, 0);
  const assets = await Promise.all(found);
  assets.sort((a, b) => {
    if (a.kind !== b.kind) {
      const rank = { video: 0, audio: 1, image: 2 };
      return rank[a.kind] - rank[b.kind];
    }
    return a.relativePath.localeCompare(b.relativePath);
  });
  return assets;
}

function transcriptFilePath(projectDir: string): string {
  return join(projectDir, "transcript.json");
}

function transcriptMetaPath(projectDir: string): string {
  return join(projectDir, ".cut-cache", "transcript-meta.json");
}

function readMeta(projectDir: string, projectId?: string): TranscriptMeta {
  const paths = projectId
    ? getProjectCacheFilePaths(projectId, projectDir, "transcript-meta.json")
    : { primary: transcriptMetaPath(projectDir), fallback: transcriptMetaPath(projectDir) };
  const loaded = readJsonWithProjectFallback<Partial<TranscriptMeta>>(paths.primary, paths.fallback);
  if (!loaded?.data) {
    return {
      sourceAsset: null,
      engine: null,
      cutWordIds: [],
      correctedFrom: {},
      updatedAt: 0,
    };
  }
  const raw = loaded.data;
  return {
    sourceAsset: typeof raw.sourceAsset === "string" ? raw.sourceAsset : null,
    engine: typeof raw.engine === "string" ? raw.engine : null,
    cutWordIds: Array.isArray(raw.cutWordIds) ? raw.cutWordIds.filter((x) => typeof x === "string") : [],
    correctedFrom:
      raw.correctedFrom && typeof raw.correctedFrom === "object" ? raw.correctedFrom : {},
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
  };
}

function writeMeta(projectDir: string, meta: TranscriptMeta, projectId?: string): void {
  const paths = projectId
    ? getProjectCacheFilePaths(projectId, projectDir, "transcript-meta.json")
    : { primary: transcriptMetaPath(projectDir), fallback: transcriptMetaPath(projectDir) };
  try {
    writeWithProjectFallback(paths.primary, paths.fallback, JSON.stringify(meta, null, 2) + "\n");
  } catch {
    // Non-fatal on RO projects without fallback id
  }
}

function normalizeTokenText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?;:"'()[\]{}，。！？；：“”‘’（）—…]/g, "")
    .trim();
}

function normalizeWords(raw: RawTranscriptWord[]): RawTranscriptWord[] {
  const out: RawTranscriptWord[] = [];
  let lastEnd = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item.text !== "string") continue;
    const text = item.text.trim();
    if (!text) continue;
    const startRaw = Number(item.start);
    const endRaw = Number(item.end);
    const start = Number.isFinite(startRaw) && startRaw >= 0 ? round3(startRaw) : round3(lastEnd);
    const end =
      Number.isFinite(endRaw) && endRaw > start ? round3(endRaw) : round3(start + 0.18);
    lastEnd = end;
    out.push({
      id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `w${out.length}`,
      text,
      start,
      end,
      ...(item.speaker ? { speaker: item.speaker } : {}),
    });
  }
  return out;
}

export function detectFillerSuggestions(
  words: TranscriptWord[],
  cutSet: Set<string>,
): TranscriptFillerSuggestion[] {
  const suggestions: TranscriptFillerSuggestion[] = [];
  const consumed = new Set<number>();

  for (let i = 0; i < words.length; i++) {
    if (consumed.has(i)) continue;
    const w = words[i]!;
    if (cutSet.has(w.id)) continue;
    const norm = normalizeTokenText(w.text);
    if (!norm) continue;

    // 1. Two-word filler phrases ("you know", "i mean", etc.)
    const next = words[i + 1];
    if (next && !cutSet.has(next.id)) {
      const nextNorm = normalizeTokenText(next.text);
      const pair = `${norm} ${nextNorm}`;
      if (TWO_WORD_FILLERS.has(pair)) {
        suggestions.push({
          id: `sug_${w.id}_${next.id}`,
          wordIds: [w.id, next.id],
          label: `${w.text} ${next.text}`,
          reason: "filler",
          start: w.start,
          end: next.end,
          timeSavedSec: round3(Math.max(0.05, next.end - w.start)),
        });
        consumed.add(i);
        consumed.add(i + 1);
        continue;
      }

      // 2. Adjacent repeated word ("the the", "we we")
      if (norm.length >= 2 && norm === nextNorm && next.start - w.end < 0.8) {
        suggestions.push({
          id: `sug_rep_${w.id}`,
          wordIds: [w.id],
          label: `Repeat: "${w.text}"`,
          reason: "repeat",
          start: w.start,
          end: w.end,
          timeSavedSec: round3(Math.max(0.05, w.end - w.start)),
        });
        consumed.add(i);
        continue;
      }
    }

    // 3. Explicit filler words
    if (SINGLE_WORD_FILLERS.has(norm) || SOFT_FILLERS.has(norm)) {
      suggestions.push({
        id: `sug_fil_${w.id}`,
        wordIds: [w.id],
        label: w.text,
        reason: "filler",
        start: w.start,
        end: w.end,
        timeSavedSec: round3(Math.max(0.05, w.end - w.start)),
      });
      consumed.add(i);
    }
  }

  return suggestions;
}

export async function getProjectTranscript(
  projectId: string,
  projectDir: string,
): Promise<ProjectTranscriptResponse> {
  const path = transcriptFilePath(projectDir);
  const mediaAssets = await listProjectMediaAssets(projectId, projectDir);
  const meta = readMeta(projectDir);

  if (!existsSync(path)) {
    return {
      exists: false,
      sourceAsset: meta.sourceAsset,
      engine: meta.engine,
      updatedAt: meta.updatedAt || null,
      words: [],
      cutWordIds: [],
      fillerSuggestions: [],
      mediaAssets,
    };
  }

  let rawList: RawTranscriptWord[] = [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    rawList = extractWordsFromJson(parsed);
  } catch {
    rawList = [];
  }

  const normalized = normalizeWords(rawList);
  const cutSet = new Set(meta.cutWordIds);
  const enriched: TranscriptWord[] = normalized.map((w) => {
    const norm = normalizeTokenText(w.text);
    return {
      id: w.id!,
      text: w.text,
      start: w.start,
      end: w.end,
      ...(w.speaker ? { speaker: w.speaker } : {}),
      cut: cutSet.has(w.id!),
      filler: SINGLE_WORD_FILLERS.has(norm) || SOFT_FILLERS.has(norm),
      ...(meta.correctedFrom[w.id!] ? { correctedFrom: meta.correctedFrom[w.id!] } : {}),
    };
  });

  const fillerSuggestions = detectFillerSuggestions(enriched, cutSet);
  const fileMtime = statSync(path).mtimeMs;

  return {
    exists: true,
    sourceAsset: meta.sourceAsset,
    engine: meta.engine,
    updatedAt: Math.max(meta.updatedAt || 0, Math.round(fileMtime)),
    words: enriched,
    cutWordIds: Array.from(cutSet).filter((id) => enriched.some((w) => w.id === id)),
    fillerSuggestions,
    mediaAssets,
  };
}

function parseTimestamp(ts: string): number {
  const clean = ts.trim().replace(",", ".");
  const parts = clean.split(":").map((p) => Number.parseFloat(p));
  if (parts.some((p) => !Number.isFinite(p))) return 0;
  if (parts.length === 3) {
    return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  }
  if (parts.length === 2) {
    return parts[0]! * 60 + parts[1]!;
  }
  return parts[0] ?? 0;
}

function tokenizeLineToWords(line: string): string[] {
  const clean = line.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const tokens: string[] = [];
  const regex = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{1,2}|[A-Za-z0-9'’-]+[.,!?;:]*|[^\s]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(clean)) !== null) {
    const token = match[0].trim();
    if (token) tokens.push(token);
  }
  return tokens;
}

function splitCueIntoWords(text: string, start: number, end: number): RawTranscriptWord[] {
  const tokens = tokenizeLineToWords(text);
  if (tokens.length === 0) return [];
  const safeEnd = end > start ? end : start + Math.max(0.4, tokens.length * 0.25);
  const totalDur = safeEnd - start;
  const totalWeight = tokens.reduce((sum, t) => sum + Math.max(1, t.length), 0);
  let cursor = start;
  return tokens.map((token, idx) => {
    const weight = Math.max(1, token.length);
    const dur = idx === tokens.length - 1 ? safeEnd - cursor : (totalDur * weight) / totalWeight;
    const wordStart = round3(cursor);
    const wordEnd = round3(Math.max(wordStart + 0.04, cursor + dur));
    cursor = wordEnd;
    return { text: token, start: wordStart, end: wordEnd };
  });
}

function parseSrtOrVtt(content: string): RawTranscriptWord[] {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const words: RawTranscriptWord[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0]?.startsWith("WEBVTT") || lines[0]?.startsWith("NOTE")) continue;

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx < 0) continue;
    const timingLine = lines[timingIdx]!;
    const [rawStart, rawEndPart] = timingLine.split("-->");
    if (!rawStart || !rawEndPart) continue;
    const rawEnd = rawEndPart.trim().split(/\s+/)[0] ?? "";
    const start = parseTimestamp(rawStart);
    const end = parseTimestamp(rawEnd);
    const text = lines.slice(timingIdx + 1).join(" ").trim();
    if (!text) continue;
    words.push(...splitCueIntoWords(text, start, end));
  }

  return words;
}

function extractWordsFromJson(parsed: unknown): RawTranscriptWord[] {
  if (Array.isArray(parsed)) {
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => ({
        id: typeof item.id === "string" ? item.id : undefined,
        text: String(item.text ?? item.word ?? ""),
        start: Number(item.start ?? 0),
        end: Number(item.end ?? 0),
        speaker: typeof item.speaker === "string" ? item.speaker : undefined,
      }));
  }

  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.words)) {
      return extractWordsFromJson(obj.words);
    }
    if (Array.isArray(obj.transcription)) {
      const out: RawTranscriptWord[] = [];
      for (const seg of obj.transcription) {
        if (!seg || typeof seg !== "object") continue;
        const s = seg as Record<string, unknown>;
        const offsets = s.offsets as { from?: number; to?: number } | undefined;
        const start = typeof offsets?.from === "number" ? offsets.from / 1000 : 0;
        const end = typeof offsets?.to === "number" ? offsets.to / 1000 : start + 0.5;
        if (typeof s.text === "string" && s.text.trim()) {
          out.push(...splitCueIntoWords(s.text.trim(), start, end));
        }
      }
      return out;
    }
  }
  return [];
}

function writeTranscriptFile(projectDir: string, words: RawTranscriptWord[]): void {
  const payload = words.map((w, idx) => ({
    id: w.id || `w${idx}`,
    text: w.text,
    start: round3(w.start),
    end: round3(w.end),
    ...(w.speaker ? { speaker: w.speaker } : {}),
  }));
  writeFileSync(transcriptFilePath(projectDir), JSON.stringify(payload, null, 2) + "\n", "utf8");
}

export async function importTranscript(
  projectId: string,
  projectDir: string,
  req: ImportTranscriptRequest,
): Promise<ProjectTranscriptResponse> {
  const content = (req.content ?? "").trim();
  if (!content) {
    throw new MediaRouteError(400, "EMPTY_TRANSCRIPT", "Transcript content is empty");
  }

  let rawWords: RawTranscriptWord[] = [];
  if (req.format === "srt" || req.format === "vtt") {
    rawWords = parseSrtOrVtt(content);
  } else if (req.format === "json") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new MediaRouteError(400, "INVALID_JSON", "Invalid JSON transcript payload");
    }
    rawWords = extractWordsFromJson(parsed);
  } else {
    let duration =
      typeof req.durationSeconds === "number" && req.durationSeconds > 0
        ? req.durationSeconds
        : 0;
    if (!duration && req.sourceAsset) {
      try {
        const assetPath = resolveContainedProjectFile(projectDir, req.sourceAsset);
        duration = (await probeMediaFile(assetPath)).duration ?? 0;
      } catch {
        // ignore
      }
    }
    const tokens = tokenizeLineToWords(content);
    const estDuration = duration > 0 ? duration : Math.max(4, tokens.length * 0.42);
    rawWords = splitCueIntoWords(tokens.join(" "), 0, estDuration);
  }

  const normalized = normalizeWords(rawWords);
  if (normalized.length === 0) {
    throw new MediaRouteError(400, "NO_WORDS", "Could not parse any words from transcript input");
  }

  writeTranscriptFile(projectDir, normalized);
  writeMeta(projectDir, {
    sourceAsset: req.sourceAsset ?? null,
    engine: `import:${req.format}`,
    cutWordIds: [],
    correctedFrom: {},
    updatedAt: Date.now(),
  });

  return getProjectTranscript(projectId, projectDir);
}

export async function patchTranscriptState(
  projectId: string,
  projectDir: string,
  patch: PatchTranscriptRequest,
): Promise<ProjectTranscriptResponse> {
  const path = transcriptFilePath(projectDir);
  if (!existsSync(path)) {
    throw new MediaRouteError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this project");
  }

  const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const words = normalizeWords(extractWordsFromJson(parsed));
  const meta = readMeta(projectDir);

  if (Array.isArray(patch.wordFixes) && patch.wordFixes.length > 0) {
    const fixMap = new Map(patch.wordFixes.map((f) => [f.wordId, f.text.trim()]));
    for (const w of words) {
      const replacement = fixMap.get(w.id!);
      if (replacement !== undefined && replacement.length > 0 && replacement !== w.text) {
        if (!meta.correctedFrom[w.id!]) {
          meta.correctedFrom[w.id!] = w.text;
        }
        w.text = replacement;
      }
    }
    writeTranscriptFile(projectDir, words);
  }

  if (Array.isArray(patch.cutWordIds)) {
    const validIds = new Set(words.map((w) => w.id!));
    meta.cutWordIds = Array.from(new Set(patch.cutWordIds.filter((id) => validIds.has(id))));
  }

  if (patch.sourceAsset !== undefined) {
    meta.sourceAsset = patch.sourceAsset;
  }

  meta.updatedAt = Date.now();
  writeMeta(projectDir, meta);

  return getProjectTranscript(projectId, projectDir);
}

function formatCueTime(seconds: number, sepChar: "," | "."): string {
  const clamped = Math.max(0, seconds);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const pad3 = (n: number) => String(n).padStart(3, "0");
  return `${pad2(hrs)}:${pad2(mins)}:${pad2(secs)}${sepChar}${pad3(Math.min(999, ms))}`;
}

export async function exportTranscriptCaptions(
  projectId: string,
  projectDir: string,
  format: "srt" | "vtt",
  excludeCut: boolean,
): Promise<string> {
  const transcript = await getProjectTranscript(projectId, projectDir);
  if (!transcript.exists) {
    throw new MediaRouteError(404, "TRANSCRIPT_NOT_FOUND", "No transcript exists for this project");
  }
  const activeWords = excludeCut
    ? transcript.words.filter((w) => !w.cut)
    : transcript.words;

  const cues: Array<{ start: number; end: number; text: string }> = [];
  let bucket: TranscriptWord[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const text = bucket.map((w) => w.text).join(" ").replace(/\s+([.,!?;:])/g, "$1");
    cues.push({
      start: bucket[0]!.start,
      end: bucket[bucket.length - 1]!.end,
      text,
    });
    bucket = [];
  };

  for (let i = 0; i < activeWords.length; i++) {
    const w = activeWords[i]!;
    const prev = bucket[bucket.length - 1];
    const currentLen = bucket.reduce((sum, item) => sum + item.text.length + 1, 0);
    if (prev && (w.start - prev.end > 0.7 || currentLen + w.text.length > 42 || bucket.length >= 10)) {
      flush();
    }
    bucket.push(w);
  }
  flush();

  const sepChar = format === "srt" ? "," : ".";
  const body = cues
    .map((cue, idx) => {
      const header = format === "srt" ? `${idx + 1}\n` : "";
      return `${header}${formatCueTime(cue.start, sepChar)} --> ${formatCueTime(cue.end, sepChar)}\n${cue.text}`;
    })
    .join("\n\n");

  return format === "vtt" ? `WEBVTT\n\n${body}\n` : `${body}\n`;
}

async function transcribeWithOpenAi(
  assetPath: string,
  apiKey: string,
  language?: string,
): Promise<RawTranscriptWord[]> {
  const ffmpeg = getFfmpegBin();
  let uploadPath = assetPath;
  let tempFile: string | null = null;

  try {
    const ext = extname(assetPath).toLowerCase();
    const needsExtract = VIDEO_EXTS.has(ext) || statSync(assetPath).size > 24 * 1024 * 1024;
    if (needsExtract && ffmpeg) {
      tempFile = join(tmpdir(), `cut-asr-${Date.now()}.mp3`);
      // Not spawnSync: a long video would stop the whole server until ffmpeg finished
      const conv = Bun.spawn(
        [ffmpeg, "-y", "-i", assetPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", tempFile],
        { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
      );
      if ((await conv.exited) === 0 && existsSync(tempFile)) {
        uploadPath = tempFile;
      }
    }

    const bytes = readFileSync(uploadPath);
    const file = new File([bytes], basename(uploadPath), { type: "audio/mpeg" });
    const form = new FormData();
    form.append("file", file);
    form.append("model", "whisper-1");
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    if (language?.trim()) form.append("language", language.trim());

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new MediaRouteError(
        502,
        "OPENAI_ASR_FAILED",
        `OpenAI transcription failed (${res.status}): ${errText.slice(0, 220)}`,
      );
    }
    const payload = (await res.json()) as {
      words?: Array<{ word?: string; start?: number; end?: number }>;
      text?: string;
    };
    if (Array.isArray(payload.words) && payload.words.length > 0) {
      return payload.words.map((w) => ({
        text: String(w.word ?? "").trim(),
        start: Number(w.start ?? 0),
        end: Number(w.end ?? 0),
      }));
    }
    if (typeof payload.text === "string" && payload.text.trim()) {
      const probed = await probeMediaFile(assetPath);
      return splitCueIntoWords(payload.text.trim(), 0, probed.duration ?? 8);
    }
    return [];
  } finally {
    if (tempFile && existsSync(tempFile)) {
      try {
        rmSync(tempFile, { force: true });
      } catch {
        // ignore
      }
    }
  }
}

export async function transcribeProjectAsset(
  projectId: string,
  projectDir: string,
  req: TranscribeMediaRequest,
  envOverrides: Record<string, string>,
): Promise<ProjectTranscriptResponse> {
  const assetPath = resolveContainedProjectFile(projectDir, req.assetPath);
  const requestedEngine = req.engine ?? "auto";
  const openAiKey = envOverrides.OPENAI_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
  const heygenKey = envOverrides.HEYGEN_API_KEY ?? process.env.HEYGEN_API_KEY ?? "";
  const localReady = isLocalWhisperReady() || isLocalParakeetReady();

  // Route to OpenAI Whisper when explicitly selected or when local ASR is unavailable and key exists
  if (requestedEngine === "openai" || (requestedEngine === "auto" && !localReady && Boolean(openAiKey))) {
    if (!openAiKey) {
      throw new MediaRouteError(
        422,
        "ASR_UNAVAILABLE",
        "OpenAI API Key is not configured for cloud transcription.",
        {
          installCommand: LOCAL_ASR_INSTALL_HINT,
          hint: "Add an OpenAI API Key in Settings, install local Whisper/Parakeet in Terminal, or import SRT/VTT/Text.",
        },
      );
    }
    const words = normalizeWords(await transcribeWithOpenAi(assetPath, openAiKey, req.language));
    if (words.length === 0) {
      throw new MediaRouteError(422, "EMPTY_TRANSCRIPT", "Transcription returned no words.");
    }
    writeTranscriptFile(projectDir, words);
    writeMeta(projectDir, {
      sourceAsset: req.assetPath,
      engine: "openai:whisper-1",
      cutWordIds: [],
      correctedFrom: {},
      updatedAt: Date.now(),
    });
    return getProjectTranscript(projectId, projectDir);
  }

  // If no local ASR engine is ready (or unsupported cloud option requested without key), fail gracefully with 422
  if (
    requestedEngine === "heygen" ||
    (requestedEngine === "auto" && !localReady) ||
    (requestedEngine === "whisper" && !isLocalWhisperReady()) ||
    (requestedEngine === "parakeet" && !isLocalParakeetReady())
  ) {
    throw new MediaRouteError(
      422,
      "ASR_UNAVAILABLE",
      requestedEngine === "heygen"
        ? heygenKey
          ? "Direct HeyGen ASR requires the OpenAI or local Whisper/Parakeet engine in self-hosted Cut."
          : "HeyGen API Key is not configured (optional provider)."
        : "No local ASR runtime/model is installed on this Linux host yet.",
      {
        installCommand: LOCAL_ASR_INSTALL_HINT,
        hint: "Install local Whisper (whisper-cli) or Parakeet (sherpa-onnx-offline), configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      },
    );
  }

  try {
    const probed = await probeMediaFile(assetPath);
    const result = await runLocalAsrTranscription({
      assetPath,
      engine: requestedEngine,
      language: req.language,
      model: req.model,
      durationSeconds: probed.duration,
    });
    const words = normalizeWords(result.words);
    if (words.length === 0) {
      throw new MediaRouteError(422, "EMPTY_TRANSCRIPT", "Local transcription returned no words.");
    }
    writeTranscriptFile(projectDir, words);
    writeMeta(projectDir, {
      sourceAsset: req.assetPath,
      engine: `${result.engine}:${result.model}`,
      cutWordIds: [],
      correctedFrom: {},
      updatedAt: Date.now(),
    });
    return getProjectTranscript(projectId, projectDir);
  } catch (err) {
    if (err instanceof MediaRouteError) throw err;
    if (err instanceof LocalAsrError) {
      throw new MediaRouteError(422, "ASR_UNAVAILABLE", err.message, {
        installCommand: err.installCommand ?? LOCAL_ASR_INSTALL_HINT,
        hint:
          err.hint ??
          "Install local Whisper/Parakeet in Terminal, configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      });
    }
    throw new MediaRouteError(
      422,
      "ASR_UNAVAILABLE",
      err instanceof Error ? err.message : "Local transcription did not complete.",
      {
        installCommand: LOCAL_ASR_INSTALL_HINT,
        hint: "Install local Whisper/Parakeet in Terminal, configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      },
    );
  }
}
