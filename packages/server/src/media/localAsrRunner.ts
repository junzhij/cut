import { hyperframesCacheDir } from "@cut/core/cache-dir";
import { findFfBinary } from "@cut/parsers/ff-binaries";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join } from "node:path";

export interface LocalAsrWord {
  id: string;
  text: string;
  start: number;
  end: number;
}

export interface LocalAsrResult {
  engine: "whisper" | "parakeet";
  model: string;
  words: LocalAsrWord[];
}

export class LocalAsrError extends Error {
  constructor(
    public readonly code: "ASR_UNAVAILABLE" | "FFMPEG_MISSING" | "ASR_FAILED" | "ABORTED",
    message: string,
    public readonly installCommand?: string,
    public readonly hint?: string,
  ) {
    super(message);
    this.name = "LocalAsrError";
  }
}

export interface LocalAsrRunOptions {
  assetPath: string;
  engine?: "auto" | "whisper" | "parakeet";
  language?: string;
  model?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  cacheRoots?: string[];
  whisperBin?: string | null;
  parakeetBin?: string | null;
  ffmpegBin?: string | null;
  durationSeconds?: number | null;
}

const CJK_CHAR = /[\p{Script=Han}\u3000-\u303F\u3040-\u30FF\uFF00-\uFFEF]/u;
const STARTS_WITH_CJK = new RegExp(`^${CJK_CHAR.source}`, "u");
const ENDS_WITH_CJK = new RegExp(`${CJK_CHAR.source}$`, "u");
const TRAILING_PUNCTUATION = /^[.,!?;:'")\]}>…–—¡¿\-，。！？、；：」』）】》〉]+$/;
const BARE_NAN_OR_INF = /"(?:[^"\\]|\\.)*"|-?\b(?:nan(?:\([^)]*\))?|inf(?:inity)?)(?!\w)/gi;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function getAsrCacheRoots(overrideRoots?: string[]): string[] {
  if (overrideRoots && overrideRoots.length > 0) return overrideRoots;
  const roots: string[] = [];
  if (process.env.CUT_ASR_CACHE_DIR) {
    roots.push(process.env.CUT_ASR_CACHE_DIR);
  }
  roots.push(join(homedir(), ".cache", "cut"));
  try {
    roots.push(hyperframesCacheDir());
  } catch {
    roots.push(join(homedir(), ".cache", "hyperframes"));
  }
  return Array.from(new Set(roots));
}

export function resolveFfmpegBinary(overrideBin?: string | null): string | null {
  if (overrideBin !== undefined) return overrideBin;
  return findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg") ?? null;
}

export function resolveWhisperBinary(overrideBin?: string | null): string | null {
  if (overrideBin !== undefined) return overrideBin;
  if (process.env.CUT_WHISPER_BIN && existsSync(process.env.CUT_WHISPER_BIN)) {
    return process.env.CUT_WHISPER_BIN;
  }
  return Bun.which("whisper-cli") ?? Bun.which("whisper-cpp") ?? Bun.which("whisper") ?? null;
}

export function resolveParakeetBinary(overrideBin?: string | null): string | null {
  if (overrideBin !== undefined) return overrideBin;
  if (process.env.CUT_PARAKEET_BIN && existsSync(process.env.CUT_PARAKEET_BIN)) {
    return process.env.CUT_PARAKEET_BIN;
  }
  return (
    Bun.which("sherpa-onnx-offline") ??
    Bun.which("parakeet") ??
    Bun.which("parakeet-mlx") ??
    null
  );
}

const PREFERRED_WHISPER_MODELS = [
  "ggml-small.en.bin",
  "ggml-small.bin",
  "ggml-base.en.bin",
  "ggml-base.bin",
  "ggml-medium.en.bin",
  "ggml-medium.bin",
  "ggml-tiny.en.bin",
  "ggml-tiny.bin",
];

export function resolveWhisperModel(
  requestedModel?: string,
  cacheRoots?: string[],
): { path: string; name: string } | null {
  const roots = getAsrCacheRoots(cacheRoots);
  const candidateFiles: Array<{ path: string; name: string }> = [];

  for (const root of roots) {
    const modelsDir = join(root, "whisper", "models");
    if (!existsSync(modelsDir)) continue;
    let entries: string[];
    try {
      entries = readdirSync(modelsDir);
    } catch {
      continue;
    }
    for (const file of entries) {
      if (!/^ggml-.*\.bin$/i.test(file)) continue;
      const fullPath = join(modelsDir, file);
      try {
        if (statSync(fullPath).isFile()) {
          candidateFiles.push({ path: fullPath, name: file });
        }
      } catch {
        // ignore
      }
    }
  }

  if (candidateFiles.length === 0) return null;

  if (requestedModel?.trim()) {
    const req = requestedModel.trim().toLowerCase();
    const exact = candidateFiles.find(
      (c) =>
        c.name.toLowerCase() === req ||
        c.name.toLowerCase() === `ggml-${req}.bin` ||
        c.name.toLowerCase().includes(req),
    );
    if (exact) return exact;
  }

  for (const preferred of PREFERRED_WHISPER_MODELS) {
    const hit = candidateFiles.find((c) => c.name.toLowerCase() === preferred);
    if (hit) return hit;
  }

  return candidateFiles[0] ?? null;
}

export interface ParakeetModelBundle {
  dir: string;
  name: string;
  tokensPath: string;
  encoderPath?: string;
  decoderPath?: string;
  joinerPath?: string;
  singleModelPath?: string;
}

function inspectParakeetDir(dir: string): ParakeetModelBundle | null {
  if (!existsSync(dir)) return null;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  const tokensFile = entries.find((f) => f === "tokens.txt");
  const onnxFiles = entries.filter((f) => f.toLowerCase().endsWith(".onnx"));
  if (!tokensFile || onnxFiles.length === 0) return null;

  const encoder = onnxFiles.find((f) => f.toLowerCase().includes("encoder"));
  const decoder = onnxFiles.find((f) => f.toLowerCase().includes("decoder"));
  const joiner = onnxFiles.find((f) => f.toLowerCase().includes("joiner"));

  return {
    dir,
    name: basename(dir),
    tokensPath: join(dir, tokensFile),
    ...(encoder ? { encoderPath: join(dir, encoder) } : {}),
    ...(decoder ? { decoderPath: join(dir, decoder) } : {}),
    ...(joiner ? { joinerPath: join(dir, joiner) } : {}),
    ...(!encoder && onnxFiles[0] ? { singleModelPath: join(dir, onnxFiles[0]) } : {}),
  };
}

export function resolveParakeetModelBundle(cacheRoots?: string[]): ParakeetModelBundle | null {
  const roots = getAsrCacheRoots(cacheRoots);
  for (const root of roots) {
    for (const sub of ["parakeet", "sherpa"]) {
      const baseDir = join(root, sub);
      if (!existsSync(baseDir)) continue;
      const direct = inspectParakeetDir(baseDir);
      if (direct) return direct;
      let children: string[];
      try {
        children = readdirSync(baseDir);
      } catch {
        continue;
      }
      for (const child of children) {
        if (child.startsWith(".")) continue;
        const childDir = join(baseDir, child);
        try {
          if (!statSync(childDir).isDirectory()) continue;
        } catch {
          continue;
        }
        const nested = inspectParakeetDir(childDir);
        if (nested) return nested;
      }
    }
  }
  return null;
}

export function resolveAudioPrepTimeoutMs(durationSeconds?: number | null): number {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 120_000;
  }
  return Math.min(21_600_000, Math.max(120_000, Math.ceil(durationSeconds * 500)));
}

export function resolveAsrDecodeTimeoutMs(durationSeconds?: number | null): number {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 300_000;
  }
  return Math.min(43_200_000, Math.max(300_000, Math.ceil(durationSeconds * 10_000)));
}

async function runProcessWithAbort(
  cmd: string[],
  options: { timeoutMs: number; signal?: AbortSignal; cwd?: string },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  if (options.signal?.aborted) {
    throw new LocalAsrError("ABORTED", "Transcription was cancelled.");
  }

  const proc = Bun.spawn(cmd, {
    cwd: options.cwd,
    stdout: "pipe",
    stderr: "pipe",
  });

  let timedOut = false;
  let aborted = false;

  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }, options.timeoutMs);

  const onAbort = () => {
    aborted = true;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (aborted || options.signal?.aborted) {
      throw new LocalAsrError("ABORTED", "Transcription was cancelled.");
    }
    if (timedOut) {
      throw new LocalAsrError(
        "ASR_FAILED",
        `Process "${basename(cmd[0] ?? "asr")}" timed out after ${Math.round(options.timeoutMs / 1000)}s.`,
      );
    }
    return { stdout, stderr, exitCode };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

export async function extractMono16kWav(
  inputPath: string,
  outWavPath: string,
  options?: { ffmpegBin?: string | null; durationSeconds?: number | null; timeoutMs?: number; signal?: AbortSignal },
): Promise<string> {
  const ffmpeg = resolveFfmpegBinary(options?.ffmpegBin);
  if (!ffmpeg) {
    throw new LocalAsrError(
      "FFMPEG_MISSING",
      "FFmpeg binary not found for audio extraction.",
      "apt install ffmpeg",
      "Install FFmpeg to extract 16kHz mono WAV audio before local transcription.",
    );
  }
  const timeoutMs = options?.timeoutMs ?? resolveAudioPrepTimeoutMs(options?.durationSeconds);
  const res = await runProcessWithAbort(
    [ffmpeg, "-y", "-i", inputPath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", outWavPath],
    { timeoutMs, signal: options?.signal },
  );
  if (res.exitCode !== 0 || !existsSync(outWavPath)) {
    throw new LocalAsrError(
      "ASR_FAILED",
      `FFmpeg failed to extract 16kHz mono WAV (${res.exitCode}): ${(res.stderr || res.stdout).trim().slice(0, 260)}`,
    );
  }
  return outWavPath;
}

function interpolateZeroDuration(words: Array<{ text: string; start: number; end: number }>): void {
  for (let i = 0; i < words.length; i++) {
    const wi = words[i];
    if (!wi || wi.start < wi.end) continue;
    let j = i;
    while (j < words.length && words[j]!.start >= words[j]!.end) j++;
    const clusterLen = j - i;
    const prevEnd = i > 0 ? words[i - 1]!.end : wi.start;
    const nextStart = j < words.length ? words[j]!.start : prevEnd + clusterLen * 0.25;
    const span = Math.max(clusterLen * 0.05, nextStart - prevEnd);
    const step = span / clusterLen;
    for (let k = i; k < j; k++) {
      words[k]!.start = round3(prevEnd + (k - i) * step);
      words[k]!.end = round3(prevEnd + (k - i + 1) * step);
    }
    i = j - 1;
  }
}

function crossesCjkBoundary(left: string, right: string): boolean {
  return ENDS_WITH_CJK.test(left) || STARTS_WITH_CJK.test(right);
}

function continuesWhisperWord(prevText: string, rawToken: string, trimmed: string): boolean {
  return (
    TRAILING_PUNCTUATION.test(trimmed) ||
    /^'(t|m|s|ve|re|ll|d)$/i.test(trimmed) ||
    (!rawToken.startsWith(" ") && !crossesCjkBoundary(prevText, trimmed))
  );
}

function isNonSpeechToken(text: string): boolean {
  return !text || text.startsWith("[_") || text.startsWith("[BLANK") || /^<\|.*\|>$/.test(text);
}

function assignWordIds(words: Array<{ text: string; start: number; end: number }>): LocalAsrWord[] {
  const clean = words
    .map((w) => ({
      text: w.text.trim(),
      start: Number.isFinite(w.start) && w.start >= 0 ? round3(w.start) : 0,
      end: Number.isFinite(w.end) && w.end >= 0 ? round3(w.end) : 0,
    }))
    .filter((w) => w.text.length > 0);
  interpolateZeroDuration(clean);
  return clean.map((w, idx) => ({
    id: `w${idx}`,
    text: w.text,
    start: round3(w.start),
    end: round3(w.end > w.start ? w.end : w.start + 0.08),
  }));
}

export function parseSafeAsrJson(rawText: string): unknown {
  const sanitized = rawText.replace(BARE_NAN_OR_INF, (m) => (m.startsWith('"') ? m : "null"));
  return JSON.parse(sanitized);
}

/**
 * Parse whisper.cpp JSON (`-ojf` full token timestamps or segment offsets) into normalized words.
 */
export function parseWhisperCppOutput(raw: unknown): LocalAsrWord[] {
  const parsed = typeof raw === "string" ? parseSafeAsrJson(raw) : raw;
  if (!parsed || typeof parsed !== "object") return [];

  if (Array.isArray(parsed)) {
    return assignWordIds(
      parsed
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
        .map((x) => ({
          text: String(x.text ?? x.word ?? ""),
          start: Number(x.start ?? 0),
          end: Number(x.end ?? 0),
        })),
    );
  }

  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj.words)) {
    return parseWhisperCppOutput(obj.words);
  }

  const transcription = Array.isArray(obj.transcription)
    ? (obj.transcription as Array<{
        text?: string;
        offsets?: { from?: number; to?: number };
        tokens?: Array<{
          text?: string;
          offsets?: { from?: number; to?: number };
          t_dtw?: number;
        }>;
      }>)
    : [];

  const words: Array<{ text: string; start: number; end: number }> = [];

  for (const seg of transcription) {
    const rawTokens = Array.isArray(seg.tokens) ? seg.tokens : [];
    const speechTokens = rawTokens.filter((t) => !isNonSpeechToken((t.text ?? "").trim()));

    if (speechTokens.length > 0) {
      for (const token of speechTokens) {
        const rawText = token.text ?? "";
        const text = rawText.trim();
        if (!text) continue;
        const fromMs =
          typeof token.offsets?.from === "number"
            ? token.offsets.from
            : typeof token.t_dtw === "number" && token.t_dtw >= 0
              ? token.t_dtw * 10
              : (seg.offsets?.from ?? 0);
        const toMs =
          typeof token.offsets?.to === "number"
            ? token.offsets.to
            : fromMs;

        const last = words[words.length - 1];
        if (last && continuesWhisperWord(last.text, rawText, text)) {
          last.text += text;
          last.end = Math.max(last.end, round3(toMs / 1000));
        } else {
          words.push({
            text,
            start: round3(fromMs / 1000),
            end: round3(toMs / 1000),
          });
        }
      }
      continue;
    }

    // Fallback when tokens[] is absent: split segment text proportionally across segment offsets
    const segText = (seg.text ?? "").trim();
    if (!segText) continue;
    const startSec = round3((seg.offsets?.from ?? 0) / 1000);
    const endSec = round3((seg.offsets?.to ?? (seg.offsets?.from ?? 0) + 500) / 1000);
    const parts = segText.split(/\s+/).filter(Boolean);
    const span = Math.max(0.1, endSec - startSec);
    parts.forEach((part, idx) => {
      words.push({
        text: part,
        start: round3(startSec + (span * idx) / parts.length),
        end: round3(startSec + (span * (idx + 1)) / parts.length),
      });
    });
  }

  return assignWordIds(words);
}

interface SherpaDecodedJson {
  text?: string;
  tokens?: string[];
  timestamps?: number[];
  durations?: number[];
  sentences?: Array<{
    tokens?: Array<{ text?: string; start?: number; end?: number }>;
  }>;
  words?: Array<{ text?: string; word?: string; start?: number; end?: number }>;
}

/**
 * Parse Sherpa-ONNX offline CLI output (`{"text": ..., "tokens": [...], "timestamps": [...]}`)
 * or Parakeet-MLX JSON output (`{"sentences": [{"tokens": [...]}]}`) into normalized words.
 */
export function parseSherpaParakeetOutput(rawOutput: string): LocalAsrWord[] {
  const trimmed = rawOutput.trim();
  if (!trimmed) return [];

  let decoded: SherpaDecodedJson | null = null;
  try {
    decoded = parseSafeAsrJson(trimmed) as SherpaDecodedJson;
  } catch {
    // sherpa-onnx-offline prints diagnostic lines followed by a JSON object line per file
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (!candidate.startsWith("{") || !candidate.endsWith("}")) continue;
      try {
        const parsed = parseSafeAsrJson(candidate) as SherpaDecodedJson;
        if (parsed && (Array.isArray(parsed.tokens) || typeof parsed.text === "string" || Array.isArray(parsed.sentences))) {
          decoded = parsed;
          break;
        }
      } catch {
        // continue scanning lines
      }
    }
  }

  if (!decoded || typeof decoded !== "object") return [];

  // Format A: pre-normalized words[]
  if (Array.isArray(decoded.words) && decoded.words.length > 0) {
    return assignWordIds(
      decoded.words.map((w) => ({
        text: String(w.word ?? w.text ?? ""),
        start: Number(w.start ?? 0),
        end: Number(w.end ?? 0),
      })),
    );
  }

  // Format B: parakeet-mlx sentences[].tokens[]
  if (Array.isArray(decoded.sentences) && decoded.sentences.length > 0) {
    const words: Array<{ text: string; start: number; end: number }> = [];
    for (const sentence of decoded.sentences) {
      for (const tok of sentence.tokens ?? []) {
        const rawText = typeof tok.text === "string" ? tok.text : "";
        const normalized = rawText.replace(/^▁/, " ");
        const clean = normalized.trim();
        if (!clean) continue;
        const start = typeof tok.start === "number" ? tok.start : 0;
        const end = typeof tok.end === "number" ? tok.end : start;
        const last = words[words.length - 1];
        if (
          last &&
          !normalized.startsWith(" ") &&
          !crossesCjkBoundary(last.text, clean)
        ) {
          last.text += clean;
          last.end = Math.max(last.end, end);
        } else {
          words.push({ text: clean, start, end });
        }
      }
    }
    return assignWordIds(words);
  }

  // Format C: sherpa-onnx-offline { tokens: string[], timestamps: number[], durations?: number[] }
  if (Array.isArray(decoded.tokens) && decoded.tokens.length > 0) {
    const timestamps = Array.isArray(decoded.timestamps) ? decoded.timestamps : [];
    const durations = Array.isArray(decoded.durations) ? decoded.durations : [];
    const words: Array<{ text: string; start: number; end: number }> = [];

    for (let i = 0; i < decoded.tokens.length; i++) {
      const rawTok = String(decoded.tokens[i] ?? "");
      if (!rawTok || isNonSpeechToken(rawTok.trim())) continue;
      const startsNewWord = rawTok.startsWith(" ") || rawTok.startsWith("▁");
      const clean = rawTok.replace(/^[\s▁]+/, "").trim();
      if (!clean) continue;

      const start = typeof timestamps[i] === "number" ? timestamps[i]! : 0;
      const explicitDur = typeof durations[i] === "number" ? durations[i]! : 0;
      const nextTs = typeof timestamps[i + 1] === "number" ? timestamps[i + 1]! : start + 0.16;
      const end = explicitDur > 0 ? start + explicitDur : Math.max(start + 0.04, nextTs);

      const last = words[words.length - 1];
      if (
        last &&
        !startsNewWord &&
        !crossesCjkBoundary(last.text, clean)
      ) {
        last.text += clean;
        last.end = Math.max(last.end, end);
      } else {
        words.push({ text: clean, start, end });
      }
    }
    return assignWordIds(words);
  }

  // Format D: plain text fallback
  if (typeof decoded.text === "string" && decoded.text.trim()) {
    const parts = decoded.text.trim().split(/\s+/).filter(Boolean);
    return assignWordIds(
      parts.map((part, idx) => ({
        text: part,
        start: round3(idx * 0.32),
        end: round3((idx + 1) * 0.32),
      })),
    );
  }

  return [];
}

export async function runLocalAsrTranscription(
  opts: LocalAsrRunOptions,
): Promise<LocalAsrResult> {
  const requestedEngine = opts.engine ?? "auto";
  const whisperBin = resolveWhisperBinary(opts.whisperBin);
  const whisperModel = resolveWhisperModel(opts.model, opts.cacheRoots);
  const parakeetBin = resolveParakeetBinary(opts.parakeetBin);
  const parakeetBundle = resolveParakeetModelBundle(opts.cacheRoots);

  const whisperReady = Boolean(whisperBin && whisperModel);
  const parakeetReady = Boolean(parakeetBin && parakeetBundle);

  let chosenEngine: "whisper" | "parakeet";
  if (requestedEngine === "whisper") {
    if (!whisperReady) {
      throw new LocalAsrError(
        "ASR_UNAVAILABLE",
        "Local Whisper ASR binary or model is not installed.",
        "Install whisper-cli (whisper.cpp) and place a ggml-*.bin model in ~/.cache/cut/whisper/models/",
        "Install whisper.cpp + ggml model, configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      );
    }
    chosenEngine = "whisper";
  } else if (requestedEngine === "parakeet") {
    if (!parakeetReady) {
      throw new LocalAsrError(
        "ASR_UNAVAILABLE",
        "Local Parakeet / Sherpa-ONNX ASR binary or model is not installed.",
        "Install sherpa-onnx-offline and place tokens.txt + *.onnx models in ~/.cache/cut/parakeet/",
        "Install sherpa-onnx-offline + Parakeet ONNX model, configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      );
    }
    chosenEngine = "parakeet";
  } else {
    if (parakeetReady) chosenEngine = "parakeet";
    else if (whisperReady) chosenEngine = "whisper";
    else {
      throw new LocalAsrError(
        "ASR_UNAVAILABLE",
        "No local ASR runtime/model (whisper-cli or sherpa-onnx-offline) is installed on this host.",
        "Install whisper-cli or sherpa-onnx-offline with models under ~/.cache/cut/{whisper,parakeet}",
        "Install local Whisper/Parakeet in Terminal, configure an OpenAI API Key in Settings, or import SRT/VTT/Text.",
      );
    }
  }

  const workDir = mkdtempSync(join(tmpdir(), "cut-asr-"));
  try {
    const wavPath = join(workDir, "audio-16k.wav");
    await extractMono16kWav(opts.assetPath, wavPath, {
      ffmpegBin: opts.ffmpegBin,
      durationSeconds: opts.durationSeconds,
      signal: opts.signal,
    });

    const decodeTimeout = opts.timeoutMs ?? resolveAsrDecodeTimeoutMs(opts.durationSeconds);

    if (chosenEngine === "whisper") {
      const outPrefix = join(workDir, "whisper-out");
      const args = [whisperBin!, "-m", whisperModel!.path, "-f", wavPath, "-ojf", "-of", outPrefix];
      if (opts.language?.trim()) {
        args.push("-l", opts.language.trim());
      }
      const res = await runProcessWithAbort(args, {
        timeoutMs: decodeTimeout,
        signal: opts.signal,
        cwd: workDir,
      });
      if (res.exitCode !== 0) {
        throw new LocalAsrError(
          "ASR_FAILED",
          `Whisper ASR exited with code ${res.exitCode}: ${(res.stderr || res.stdout).trim().slice(0, 260)}`,
        );
      }
      const jsonPath = `${outPrefix}.json`;
      const rawJson = existsSync(jsonPath) ? readFileSync(jsonPath, "utf8") : res.stdout;
      const words = parseWhisperCppOutput(rawJson);
      return {
        engine: "whisper",
        model: whisperModel!.name,
        words,
      };
    }

    // Parakeet / Sherpa-ONNX path
    const binName = basename(parakeetBin!).toLowerCase();
    if (binName.includes("sherpa-onnx")) {
      const args = [parakeetBin!, `--tokens=${parakeetBundle!.tokensPath}`];
      if (parakeetBundle!.encoderPath && parakeetBundle!.decoderPath && parakeetBundle!.joinerPath) {
        args.push(
          `--encoder=${parakeetBundle!.encoderPath}`,
          `--decoder=${parakeetBundle!.decoderPath}`,
          `--joiner=${parakeetBundle!.joinerPath}`,
        );
        if (/parakeet|nemo/i.test(`${parakeetBundle!.name} ${parakeetBundle!.dir}`)) {
          args.push("--model-type=nemo_transducer");
        }
      } else if (parakeetBundle!.singleModelPath) {
        args.push(`--paraformer=${parakeetBundle!.singleModelPath}`);
      }
      args.push(wavPath);

      const res = await runProcessWithAbort(args, {
        timeoutMs: decodeTimeout,
        signal: opts.signal,
        cwd: workDir,
      });
      if (res.exitCode !== 0) {
        throw new LocalAsrError(
          "ASR_FAILED",
          `sherpa-onnx-offline exited with code ${res.exitCode}: ${(res.stderr || res.stdout).trim().slice(0, 260)}`,
        );
      }
      const words = parseSherpaParakeetOutput(`${res.stdout}\n${res.stderr}`);
      return {
        engine: "parakeet",
        model: parakeetBundle!.name,
        words,
      };
    }

    // parakeet / parakeet-mlx JSON runner
    const args = [parakeetBin!, wavPath, "--output-format", "json", "--output-dir", workDir];
    const res = await runProcessWithAbort(args, {
      timeoutMs: decodeTimeout,
      signal: opts.signal,
      cwd: workDir,
    });
    if (res.exitCode !== 0) {
      throw new LocalAsrError(
        "ASR_FAILED",
        `${binName} exited with code ${res.exitCode}: ${(res.stderr || res.stdout).trim().slice(0, 260)}`,
      );
    }
    const stem = basename(wavPath, extname(wavPath));
    const jsonFile = join(workDir, `${stem}.json`);
    const rawOut = existsSync(jsonFile) ? readFileSync(jsonFile, "utf8") : res.stdout;
    const words = parseSherpaParakeetOutput(rawOut);
    return {
      engine: "parakeet",
      model: parakeetBundle!.name,
      words,
    };
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
}
