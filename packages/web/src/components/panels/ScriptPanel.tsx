import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ProjectTranscriptResponse,
  ScriptEditAction,
  TranscriptWord,
} from "@cut/shared";
import { usePlayerStore } from "@cut/studio";
import {
  AppWindow,
  ArrowCounterClockwise,
  ArrowSquareOut,
  CaretDown,
  ChatText,
  DownloadSimple,
  Eye,
  EyeSlash,
  FilmSlate,
  Key,
  MagnifyingGlass,
  MagnifyingGlassPlus,
  PencilSimple,
  Plus,
  Scissors,
  Sparkle,
  SpinnerGap,
  TerminalWindow,
  TextAa,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { api, ApiError } from "../../lib/api";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { broadcastPlayheadSeek } from "../../lib/windowSync";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { computeTranscriptStats } from "./panelUtils";

interface ScriptPanelProps {
  projectId: string;
  onClose: () => void;
  embeddedInFloating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

interface AsrUnavailableInfo {
  message: string;
}

function formatMmSs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function buildParagraphs(words: TranscriptWord[]): Array<{ start: number; words: TranscriptWord[] }> {
  const groups: Array<{ start: number; words: TranscriptWord[] }> = [];
  let current: TranscriptWord[] = [];

  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const prev = current[current.length - 1];
    if (prev && (w.start - prev.end >= 0.75 || current.length >= 26)) {
      groups.push({ start: current[0]!.start, words: current });
      current = [];
    }
    current.push(w);
  }
  if (current.length > 0) {
    groups.push({ start: current[0]!.start, words: current });
  }
  return groups;
}

export function ScriptPanel({
  projectId,
  onClose,
  embeddedInFloating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: ScriptPanelProps) {
  const { locale, isZh, l } = useI18n();
  const addPendingEdit = useSessionStore((s) => s.addPendingEdit);
  const setTerminalOpen = useUiStore((s) => s.setTerminalOpen);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const currentTime = usePlayerStore((s) => s.currentTime);

  const [transcript, setTranscript] = useState<ProjectTranscriptResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedAsset, setSelectedAsset] = useState<string>("");
  const [engine, setEngine] = useState<"auto" | "whisper" | "parakeet" | "openai" | "heygen">("auto");
  const [transcribing, setTranscribing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [asrNotice, setAsrNotice] = useState<AsrUnavailableInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [showImport, setShowImport] = useState(false);
  const [importFormat, setImportFormat] = useState<"text" | "srt" | "vtt" | "json">("text");
  const [importText, setImportText] = useState("");
  const [importing, setImporting] = useState(false);
  const [hideFillersBar, setHideFillersBar] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [hideCutWords, setHideCutWords] = useState(false);

  const [anchorIndex, setAnchorIndex] = useState<number | null>(null);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [inlineMode, setInlineMode] = useState<null | "fix" | "comment" | "add">(null);
  const [inlineDraft, setInlineDraft] = useState("");

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadTranscript = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getTranscript(projectId);
      setTranscript(data);
      const preferred =
        data.sourceAsset ||
        data.mediaAssets.find((a) => a.kind === "video" || a.kind === "audio")?.relativePath ||
        "";
      setSelectedAsset((prev) => prev || preferred);
    } catch (err) {
      const zh = useUiStore.getState().locale === "zh-CN";
      setError(err instanceof Error ? err.message : zh ? "加载文稿失败" : "Failed to load transcript");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setSelectedIndices(new Set());
    setAnchorIndex(null);
    setInlineMode(null);
    setAsrNotice(null);
    setHideFillersBar(false);
    setSearchQuery("");
    setHideCutWords(false);
    void loadTranscript();
  }, [loadTranscript]);

  const avAssets = useMemo(
    () => (transcript?.mediaAssets ?? []).filter((a) => a.kind === "video" || a.kind === "audio"),
    [transcript],
  );

  const words = transcript?.words ?? [];
  const stats = useMemo(() => computeTranscriptStats(words), [words]);

  // Reset hideCutWords automatically when no cut words remain so future cuts never vanish silently
  useEffect(() => {
    if (hideCutWords && stats.cutWords === 0) {
      setHideCutWords(false);
    }
  }, [hideCutWords, stats.cutWords]);
  const visibleWords = useMemo(
    () => (hideCutWords ? words.filter((w) => !w.cut) : words),
    [words, hideCutWords],
  );
  const paragraphs = useMemo(() => buildParagraphs(visibleWords), [visibleWords]);

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const matchingWordCount = useMemo(() => {
    if (!normalizedSearch) return 0;
    return visibleWords.filter((w) => w.text.toLowerCase().includes(normalizedSearch)).length;
  }, [visibleWords, normalizedSearch]);

  const selectedWordList = useMemo(() => {
    const idxs = Array.from(selectedIndices).sort((a, b) => a - b);
    return idxs.map((i) => words[i]).filter((w): w is TranscriptWord => Boolean(w));
  }, [selectedIndices, words]);

  const allSelectedAreCut =
    selectedWordList.length > 0 && selectedWordList.every((w) => w.cut);

  const wordIndexMap = useMemo(() => {
    const m = new Map<string, number>();
    words.forEach((w, idx) => m.set(w.id, idx));
    return m;
  }, [words]);

  const handleUploadMedia = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      const res = await api.uploadMediaAsset(projectId, file);
      setSelectedAsset(res.asset.relativePath);
      await loadTranscript();
    } catch (err) {
      setError(err instanceof Error ? err.message : l("上传失败", "Upload failed"));
    } finally {
      setUploading(false);
    }
  };

  const handleTranscribe = async () => {
    if (!selectedAsset) {
      setError(l("请先上传或选择一个音视频素材。", "Upload or select a video/audio clip first."));
      return;
    }
    setTranscribing(true);
    setError(null);
    setAsrNotice(null);
    try {
      const res = await api.transcribeMedia(projectId, {
        assetPath: selectedAsset,
        engine,
      });
      setTranscript(res);
      setHideFillersBar(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        setAsrNotice({ message: err.message });
      } else {
        setError(err instanceof Error ? err.message : l("语音转写失败", "Transcription failed"));
      }
    } finally {
      setTranscribing(false);
    }
  };

  const handleImport = async () => {
    if (!importText.trim()) return;
    setImporting(true);
    setError(null);
    try {
      const res = await api.importTranscript(projectId, {
        format: importFormat,
        content: importText.trim(),
        sourceAsset: selectedAsset || undefined,
      });
      setTranscript(res);
      setShowImport(false);
      setImportText("");
      setAsrNotice(null);
      setHideFillersBar(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("导入文稿失败", "Import failed"));
    } finally {
      setImporting(false);
    }
  };

  const stageScriptEdit = useCallback(
    async (
      action: ScriptEditAction,
      targetWords: TranscriptWord[],
      note: string,
      replacementText?: string,
    ) => {
      if (targetWords.length === 0) return;
      const start = targetWords[0]!.start;
      const end = targetWords[targetWords.length - 1]!.end;
      const snippet = targetWords.map((w) => w.text).join(" ").slice(0, 120);
      await addPendingEdit({
        kind: "script_edit",
        time: start,
        endTime: end,
        note,
        scriptEdit: {
          action,
          wordIds: targetWords.map((w) => w.id),
          textSnippet: snippet,
          replacementText,
          sourceAsset: transcript?.sourceAsset ?? (selectedAsset || undefined),
        },
      });
    },
    [addPendingEdit, transcript?.sourceAsset, selectedAsset],
  );

  const handleCutOrRestore = useCallback(
    async (mode: "cut" | "restore") => {
      if (!transcript || selectedWordList.length === 0) return;
      const nextCut = new Set(transcript.cutWordIds);
      for (const w of selectedWordList) {
        if (mode === "cut") nextCut.add(w.id);
        else nextCut.delete(w.id);
      }
      try {
        const updated = await api.patchTranscript(projectId, {
          cutWordIds: Array.from(nextCut),
        });
        setTranscript(updated);
        const snippet = selectedWordList.map((w) => w.text).join(" ").slice(0, 80);
        await stageScriptEdit(
          mode,
          selectedWordList,
          mode === "cut"
            ? isZh
              ? `删剪口播片段「${snippet}」并收紧空隙。`
              : `Cut spoken segment "${snippet}" and tighten the gap.`
            : isZh
              ? `恢复口播片段「${snippet}」。`
              : `Restore spoken segment "${snippet}".`,
        );
        setSelectedIndices(new Set());
        setAnchorIndex(null);
        setInlineMode(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : l("更新删剪状态失败", "Failed to update cut state"));
      }
    },
    [transcript, selectedWordList, projectId, stageScriptEdit, isZh],
  );

  const handleCutAllFillers = async () => {
    if (!transcript || transcript.fillerSuggestions.length === 0) return;
    const nextCut = new Set(transcript.cutWordIds);
    const affectedIds = new Set<string>();
    for (const sug of transcript.fillerSuggestions) {
      for (const id of sug.wordIds) {
        nextCut.add(id);
        affectedIds.add(id);
      }
    }
    const targetWords = words.filter((w) => affectedIds.has(w.id));
    try {
      const updated = await api.patchTranscript(projectId, {
        cutWordIds: Array.from(nextCut),
      });
      setTranscript(updated);
      const totalSaved = transcript.fillerSuggestions.reduce((acc, s) => acc + s.timeSavedSec, 0);
      await stageScriptEdit(
        "cut",
        targetWords,
        isZh
          ? `批量去除 ${transcript.fillerSuggestions.length} 处语气词/重复词（约节省 ${totalSaved.toFixed(1)}s）。`
          : `Remove ${transcript.fillerSuggestions.length} filler/repeated words (~${totalSaved.toFixed(1)}s saved).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : l("批量去语气词失败", "Failed to cut fillers"));
    }
  };

  const handleWordClick = (idx: number, word: TranscriptWord, shiftKey: boolean) => {
    usePlayerStore.getState().requestSeek(word.start);
    broadcastPlayheadSeek(projectId, word.start);
    setInlineMode(null);
    if (shiftKey && anchorIndex !== null) {
      const [lo, hi] = anchorIndex <= idx ? [anchorIndex, idx] : [idx, anchorIndex];
      const next = new Set<number>();
      for (let i = lo; i <= hi; i++) {
        // When "Hide cuts" is active, only select visible non-cut words in the range
        if (hideCutWords && words[i]?.cut) continue;
        next.add(i);
      }
      setSelectedIndices(next);
    } else {
      setAnchorIndex(idx);
      setSelectedIndices(new Set([idx]));
    }
    containerRef.current?.focus();
  };

  const handleSaveFixWords = async () => {
    if (selectedWordList.length === 0 || !inlineDraft.trim()) return;
    const tokens = inlineDraft.trim().split(/\s+/);
    const fixes = selectedWordList.map((w, idx) => {
      if (idx === selectedWordList.length - 1 && tokens.length > selectedWordList.length) {
        return { wordId: w.id, text: tokens.slice(idx).join(" ") };
      }
      return { wordId: w.id, text: tokens[idx] ?? w.text };
    });
    try {
      const updated = await api.patchTranscript(projectId, { wordFixes: fixes });
      setTranscript(updated);
      setInlineMode(null);
      setInlineDraft("");
    } catch (err) {
      setError(err instanceof Error ? err.message : l("修正字词失败", "Failed to fix words"));
    }
  };

  const handleSubmitComment = async () => {
    if (!inlineDraft.trim()) return;
    await stageScriptEdit("comment", selectedWordList, inlineDraft.trim());
    setInlineMode(null);
    setInlineDraft("");
    setSelectedIndices(new Set());
  };

  const handleAddVisualBeat = async (action: "add_broll" | "add_zoom" | "add_title") => {
    const labelMap = {
      add_broll: l("在这段口播上方插入辅助 B-Roll 切镜画面。", "Add supporting B-roll cutaway over this spoken phrase."),
      add_zoom: l("在这句重点口播上添加轻推近景（1.08x）强调效果。", "Add subtle punch-in zoom (1.08x) on this emphasis line."),
      add_title: l("围绕这句口播制作利落的动态标题卡片。", "Add crisp kinetic title card matching this spoken line."),
    };
    const snippet = selectedWordList.map((w) => w.text).join(" ").slice(0, 60);
    await stageScriptEdit(
      action,
      selectedWordList,
      labelMap[action],
      action === "add_title" ? snippet : undefined,
    );
    setInlineMode(null);
    setSelectedIndices(new Set());
  };

  const totalFillerSaved = useMemo(
    () => (transcript?.fillerSuggestions ?? []).reduce((sum, s) => sum + s.timeSavedSec, 0),
    [transcript],
  );

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        if ((e.key === "Backspace" || e.key === "Delete") && selectedWordList.length > 0) {
          e.preventDefault();
          void handleCutOrRestore(allSelectedAreCut ? "restore" : "cut");
        } else if (e.key === "Escape") {
          setSelectedIndices(new Set());
          setInlineMode(null);
        }
      }}
      className="cut-side-panel h-full flex flex-col min-h-0 outline-none"
      style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
    >
      {/* Header (hidden when inside FloatingPanelWindow or StandalonePanelView) */}
      {!embeddedInFloating && !standalone && (
        <div
          data-testid="script-panel-header"
          className="h-10 px-3 flex items-center justify-between gap-1.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <TextAa size={15} className="shrink-0" style={{ color: "var(--cut-accent-green)" }} />
            <span
              className="text-[12.5px] font-semibold whitespace-nowrap truncate"
              style={{ color: "var(--cut-heading)" }}
            >
              {l("文稿剪辑", "Script")}
            </span>
            {words.length > 0 && (
              <span
                className="cut-panel-badge-optional text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {words.length - (transcript?.cutWordIds.length ?? 0)}/{words.length}
                {isZh ? "词" : "w"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {transcript?.exists && (
              <>
                <a
                  href={api.getTranscriptExportUrl(projectId, "srt", true)}
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0"
                  title={l("下载 SRT 字幕（已排除删剪字词）", "Download SRT captions (excluding cut words)")}
                >
                  <DownloadSimple size={11} className="cut-panel-badge-optional shrink-0" />
                  SRT
                </a>
                <a
                  href={api.getTranscriptExportUrl(projectId, "vtt", true)}
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0"
                  title={l("下载 VTT 字幕（已排除删剪字词）", "Download VTT captions (excluding cut words)")}
                >
                  VTT
                </a>
              </>
            )}
            {onFloat && (
              <button
                type="button"
                onClick={onFloat}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("分离文稿面板为悬浮窗口", "Detach Script as floating window")}
                aria-label={l("悬浮文稿面板", "Float Script panel")}
              >
                <AppWindow size={13} />
              </button>
            )}
            {onPopOut && (
              <button
                type="button"
                onClick={onPopOut}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("在独立窗口中打开文稿面板", "Pop out Script to separate window")}
                aria-label={l("独立窗口打开文稿面板", "Pop out Script panel")}
              >
                <ArrowSquareOut size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
              aria-label={l("关闭文稿面板", "Close Script panel")}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Media Source & Action Toolbar */}
      <div
        className="p-2.5 space-y-2 shrink-0"
        style={{
          background: "var(--cut-bg)",
          borderBottom: "1px solid var(--cut-border)",
        }}
      >
        {(embeddedInFloating || standalone) && words.length > 0 && (
          <div className="flex items-center justify-between gap-2 pb-1 text-[10.5px] cut-mono" style={{ borderBottom: "1px solid var(--cut-border)" }}>
            <span style={{ color: "var(--cut-text-secondary)" }}>
              {stats.keptWords}/{stats.totalWords}
              {isZh ? "词" : "w"} · {stats.keptDurationSec.toFixed(1)}s
            </span>
            {transcript?.exists && (
              <div className="flex items-center gap-1">
                <a
                  href={api.getTranscriptExportUrl(projectId, "srt", true)}
                  className="cut-btn-ghost h-5 px-1.5 text-[10px] inline-flex items-center gap-1"
                  title={l("下载 SRT 字幕（已排除删剪字词）", "Download SRT captions (excluding cut words)")}
                >
                  <DownloadSimple size={10} />
                  SRT
                </a>
                <a
                  href={api.getTranscriptExportUrl(projectId, "vtt", true)}
                  className="cut-btn-ghost h-5 px-1.5 text-[10px] inline-flex items-center gap-1"
                  title={l("下载 VTT 字幕（已排除删剪字词）", "Download VTT captions (excluding cut words)")}
                >
                  VTT
                </a>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <div className="cut-select-wrap flex-1 min-w-0">
            <select
              aria-label={l("选择要转写的音视频素材", "Select media asset to transcribe")}
              value={selectedAsset}
              onChange={(e) => setSelectedAsset(e.target.value)}
              className="cut-input cut-select h-7 px-2 text-[11px] cut-mono w-full truncate"
            >
              <option value="">
                {avAssets.length ? l("选择音视频素材…", "Choose clip…") : l("暂无音视频素材", "No clips yet")}
              </option>
              {avAssets.map((a) => (
                <option key={a.relativePath} value={a.relativePath}>
                  {a.name} {a.duration ? `(${a.duration.toFixed(1)}s)` : ""}
                </option>
              ))}
            </select>
            <CaretDown size={10} className="cut-select-caret" />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="video/*,audio/*,.mp4,.mov,.webm,.mp3,.wav,.m4a"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleUploadMedia(f);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="cut-btn-secondary h-7 px-2 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
            title={l("上传口播视频或音频到 assets/", "Upload talking-head video or audio into assets/")}
          >
            {uploading ? <SpinnerGap size={12} className="animate-spin" /> : <UploadSimple size={12} />}
            {l("上传", "Upload")}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="cut-select-wrap w-[112px] shrink-0">
            <select
              aria-label={l("语音转写引擎", "Transcription engine")}
              value={engine}
              onChange={(e) => setEngine(e.target.value as typeof engine)}
              className="cut-input cut-select h-7 px-2 text-[11px] cut-mono w-full"
            >
              <option value="auto">{l("自动选择", "Auto")}</option>
              <option value="whisper">Whisper</option>
              <option value="parakeet">Parakeet</option>
              <option value="openai">OpenAI</option>
              <option value="heygen">HeyGen</option>
            </select>
            <CaretDown size={10} className="cut-select-caret" />
          </div>

          <button
            type="button"
            disabled={transcribing || !selectedAsset}
            onClick={() => void handleTranscribe()}
            className="cut-btn-primary h-7 px-2.5 text-[11px] inline-flex items-center justify-center gap-1 flex-1 whitespace-nowrap"
          >
            {transcribing ? (
              <>
                <SpinnerGap size={12} className="animate-spin" />
                {l("转写中…", "Transcribing…")}
              </>
            ) : (
              <>
                <Sparkle size={12} />
                {l("开始转写", "Transcribe")}
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowImport((v) => !v)}
            className="cut-btn-secondary h-7 px-2.5 text-[11px] shrink-0 whitespace-nowrap"
          >
            {showImport ? l("收起", "Hide") : l("导入", "Import")}
          </button>
        </div>
      </div>

      {/* Inline Transcript Importer */}
      {showImport && (
        <div
          className="p-2.5 space-y-2 shrink-0"
          style={{
            background: "var(--cut-surface2)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="cut-segmented inline-flex items-center gap-0.5">
              {(["text", "srt", "vtt", "json"] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  data-active={importFormat === fmt ? "true" : "false"}
                  onClick={() => setImportFormat(fmt)}
                  className="cut-segmented-item h-5 px-2 text-[10.5px] cut-mono uppercase"
                  style={{
                    color: importFormat === fmt ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                  }}
                >
                  {fmt === "text" && isZh ? "文本" : fmt}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setImportFormat("text");
                setImportText(
                  isZh
                    ? "欢迎来到 Cut Studio。嗯 今天我们将在浏览器里用最快的 AI 视频工作流，呃 直接完成专业级剪辑与动效制作。"
                    : "Welcome to Cut Studio. Um today we are going to build the the fastest AI video workflow right inside your browser.",
                );
              }}
              className="text-[10.5px] hover:underline whitespace-nowrap"
              style={{ color: "var(--cut-accent-blue)" }}
            >
              {l("填入示例", "Sample")}
            </button>
          </div>
          <textarea
            rows={4}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && importText.trim()) {
                e.preventDefault();
                void handleImport();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setShowImport(false);
              }
            }}
            placeholder={
              importFormat === "text"
                ? l("粘贴口播纯文本（将自动生成词级时间戳）…", "Paste narration text (auto-generates word timestamps)…")
                : isZh
                  ? `粘贴 ${importFormat.toUpperCase()} 字幕或文稿内容…`
                  : `Paste ${importFormat.toUpperCase()} transcript content…`
            }
            className="cut-input w-full p-2 text-[11.5px] cut-mono resize-y"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
              {l("⌘/Ctrl+Enter 载入", "⌘/Ctrl+Enter to load")}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="cut-btn-ghost h-7 px-2.5 text-[11px]"
              >
                {l("取消", "Cancel")}
              </button>
              <button
                type="button"
                disabled={importing || !importText.trim()}
                onClick={() => void handleImport()}
                className="cut-btn-primary h-7 px-3 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
              >
                {importing && <SpinnerGap size={11} className="animate-spin" />}
                {l("载入文稿", "Load Script")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Graceful ASR Unavailable Card */}
      {asrNotice && (
        <div
          className="m-2.5 p-3 rounded-lg space-y-2 shrink-0"
          style={{
            background: "var(--cut-accent-amber-light)",
            border: "1px solid var(--cut-accent-amber-border)",
          }}
        >
          <div className="text-[11.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
            {l("本地语音识别运行时未安装", "Local ASR runtime not installed")}
          </div>
          <p className="text-[11px] leading-relaxed" style={{ color: "var(--cut-text-secondary)" }}>
            {l(
              "可在终端安装本地 Whisper / Parakeet，或在设置中配置 OpenAI API 密钥，也可直接导入 SRT / VTT / 纯文本文稿。",
              "Install local Whisper/Parakeet in Terminal, add an OpenAI API key in Settings, or import SRT/VTT/Text.",
            )}
          </p>
          <pre
            className="px-2 py-1.5 rounded text-[10.5px] cut-mono overflow-x-auto"
            style={{
              background: "var(--cut-code-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text)",
            }}
          >
            {isZh
              ? "在终端安装 whisper-cli 或 sherpa-onnx-offline 并将模型放入 ~/.cache/cut/{whisper,parakeet}"
              : "Install whisper-cli or sherpa-onnx-offline + model under ~/.cache/cut/{whisper,parakeet}"}
          </pre>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => setTerminalOpen(true)}
              className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
            >
              <TerminalWindow size={11} />
              {l("在终端安装", "Install in Terminal")}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
            >
              <Key size={11} />
              {l("配置 OpenAI 密钥", "OpenAI Key")}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowImport(true);
                setAsrNotice(null);
              }}
              className="cut-btn-secondary h-6 px-2 text-[10.5px]"
            >
              {l("导入 SRT/文本", "Import SRT/Text")}
            </button>
          </div>
        </div>
      )}

      {/* Filler Suggestions Banner */}
      {!hideFillersBar && (transcript?.fillerSuggestions.length ?? 0) > 0 && (
        <div
          className="mx-2.5 mt-2.5 px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 shrink-0"
          style={{
            background: "var(--cut-accent-amber-light)",
            border: "1px solid var(--cut-accent-amber-border)",
          }}
        >
          <div className="min-w-0">
            <div className="text-[11px] font-medium" style={{ color: "var(--cut-accent-amber)" }}>
              {isZh
                ? `检测到 ${transcript!.fillerSuggestions.length} 处建议删剪的语气词`
                : `${transcript!.fillerSuggestions.length} filler cuts suggested`}
            </div>
            <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
              {isZh ? `预计节省 ~${totalFillerSaved.toFixed(1)}s` : `Save ~${totalFillerSaved.toFixed(1)}s`}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setHideFillersBar(true)}
              className="cut-btn-ghost h-6 px-2 text-[10.5px] whitespace-nowrap"
            >
              {l("全部保留", "Keep all")}
            </button>
            <button
              type="button"
              onClick={() => void handleCutAllFillers()}
              className="cut-btn-amber h-6 px-2 text-[10.5px] whitespace-nowrap"
            >
              {l("一键删剪", "Cut all")}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div
          className="mx-2.5 mt-2 px-2.5 py-1.5 rounded text-[11px] shrink-0"
          style={{
            background: "var(--cut-accent-red-light)",
            border: "1px solid var(--cut-accent-red-border)",
            color: "var(--cut-accent-red)",
          }}
        >
          {localizeServerError(error, locale)}
        </div>
      )}

      {/* Word-Level Transcript Body */}
      <div className="flex-1 overflow-y-auto cut-scroll p-3 space-y-4">
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
            <SpinnerGap size={14} className="animate-spin" />
            <span style={{ color: "var(--cut-text-secondary)" }}>
              {l("正在加载文稿…", "Loading transcript…")}
            </span>
          </div>
        ) : words.length === 0 ? (
          <div
            className="rounded-lg p-6 text-center space-y-2.5 mt-2"
            style={{
              background: "var(--cut-bg)",
              border: "1px dashed var(--cut-border)",
            }}
          >
            <TextAa size={20} className="mx-auto" style={{ color: "var(--cut-text-tertiary)" }} />
            <div className="text-[12.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
              {l("像改文档一样剪辑视频", "Edit video like a document")}
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "上传音视频并运行本地转写，或导入 SRT / VTT / 纯文本文稿，即可删去停顿与语气词，并将 B-Roll / 景别变化暂存到待发批注。",
                "Upload a clip and run local transcription, or import an SRT / VTT / plain text script to cut pauses, fillers, and stage B-roll directly into Pending Edits.",
              )}
            </p>
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className="cut-btn-secondary h-7 px-3 text-[11.5px]"
            >
              {l("导入文稿 / SRT", "Import Script / SRT")}
            </button>
          </div>
        ) : (
          <>
            {/* Search + Hide Cut Preview Utility Strip */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <MagnifyingGlass
                  size={12}
                  className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: "var(--cut-text-tertiary)" }}
                />
                <input
                  type="text"
                  data-testid="script-word-search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={l("检索文稿字词…", "Find word in script…")}
                  className="cut-input w-full h-7 pl-6 pr-6 text-[11px]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label={l("清空检索", "Clear search")}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--cut-surface2)]"
                    style={{ color: "var(--cut-text-tertiary)" }}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>

              {stats.cutWords > 0 && (
                <button
                  type="button"
                  data-testid="script-toggle-hide-cuts"
                  aria-pressed={hideCutWords}
                  onClick={() => {
                    const nextHide = !hideCutWords;
                    setHideCutWords(nextHide);
                    if (nextHide) {
                      setSelectedIndices((prev) => {
                        const filtered = new Set<number>();
                        for (const idx of prev) {
                          if (!words[idx]?.cut) filtered.add(idx);
                        }
                        return filtered;
                      });
                      if (anchorIndex !== null && words[anchorIndex]?.cut) {
                        setAnchorIndex(null);
                      }
                    }
                  }}
                  className="h-7 px-2 rounded-md text-[10.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap transition-colors"
                  style={{
                    background: hideCutWords ? "var(--cut-accent-green-light)" : "var(--cut-bg)",
                    border: `1px solid ${hideCutWords ? "var(--cut-accent-green-border)" : "var(--cut-border)"}`,
                    color: hideCutWords ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                  }}
                  title={
                    hideCutWords
                      ? l("显示已删剪的字词", "Show cut words")
                      : l("隐藏已删剪字词，预览成片口播", "Hide cut words to preview tightened script")
                  }
                >
                  {hideCutWords ? <EyeSlash size={11} /> : <Eye size={11} />}
                  <span>{hideCutWords ? l("仅看保留", "Kept only") : l("隐藏删剪", "Hide cuts")}</span>
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10.5px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
              <span className="truncate">
                {l("单击跳帧 · Shift+单击框选区间 · Backspace 删剪", "Click word to seek · Shift+Click range · Backspace to cut")}
              </span>
              {normalizedSearch ? (
                <span className="shrink-0" style={{ color: "var(--cut-accent-blue)" }}>
                  {isZh ? `${matchingWordCount} 处匹配` : `${matchingWordCount} match${matchingWordCount === 1 ? "" : "es"}`}
                </span>
              ) : (
                <span className="shrink-0">
                  {stats.keptDurationSec.toFixed(1)}s
                </span>
              )}
            </div>

            {paragraphs.map((para, pIdx) => (
              <div key={`${pIdx}-${para.start}`} className="flex items-start gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    usePlayerStore.getState().requestSeek(para.start);
                    broadcastPlayheadSeek(projectId, para.start);
                  }}
                  className="text-[10px] cut-mono pt-1 shrink-0 hover:underline hover:text-[var(--cut-heading)]"
                  style={{ color: "var(--cut-text-tertiary)", width: "36px" }}
                >
                  {formatMmSs(para.start)}
                </button>
                <div className="flex-1 flex flex-wrap gap-x-1 gap-y-1 text-[13px] leading-[1.6]">
                  {para.words.map((w) => {
                    const idx = wordIndexMap.get(w.id) ?? 0;
                    const isSelected = selectedIndices.has(idx);
                    const isPlayhead = currentTime >= w.start && currentTime < w.end;
                    const isSearchHit =
                      normalizedSearch.length > 0 && w.text.toLowerCase().includes(normalizedSearch);
                    return (
                      <button
                        key={w.id}
                        type="button"
                        data-word-cut={w.cut ? "true" : "false"}
                        data-word-selected={isSelected ? "true" : "false"}
                        data-word-match={isSearchHit ? "true" : "false"}
                        onClick={(e) => handleWordClick(idx, w, e.shiftKey)}
                        title={`${w.start.toFixed(2)}s–${w.end.toFixed(2)}s${
                          w.correctedFrom
                            ? isZh
                              ? `（原词「${w.correctedFrom}」）`
                              : ` (was "${w.correctedFrom}")`
                            : ""
                        }`}
                        className="px-1 rounded transition-colors cursor-pointer text-left"
                        style={{
                          textDecoration: w.cut ? "line-through" : "none",
                          opacity: w.cut ? 0.42 : normalizedSearch && !isSearchHit ? 0.45 : 1,
                          background: isSelected
                            ? "var(--cut-accent-blue-light)"
                            : isSearchHit
                              ? "var(--cut-accent-purple-light)"
                              : isPlayhead
                                ? "var(--cut-accent-green-light)"
                                : w.filler && !w.cut
                                  ? "var(--cut-accent-amber-light)"
                                  : "transparent",
                          color: isSelected
                            ? "var(--cut-heading)"
                            : isPlayhead
                              ? "var(--cut-accent-green)"
                              : w.cut
                                ? "var(--cut-text-tertiary)"
                                : "var(--cut-text)",
                          boxShadow: isSelected
                            ? "inset 0 0 0 1px var(--cut-accent-blue-border)"
                            : isSearchHit
                              ? "inset 0 0 0 1px var(--cut-accent-purple-border)"
                              : isPlayhead
                                ? "inset 0 -2px 0 var(--cut-accent-green)"
                                : "none",
                        }}
                      >
                        {w.text}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {/* Bottom Selection Action Bar */}
      {selectedWordList.length > 0 && (
        <div
          className="p-2.5 space-y-2 shrink-0"
          style={{
            background: "var(--cut-surface2)",
            borderTop: "1px solid var(--cut-border-light)",
          }}
        >
          <div className="flex items-center justify-between gap-2 text-[10.5px] cut-mono">
            <span style={{ color: "var(--cut-heading)" }}>
              {isZh
                ? `已选中 ${selectedWordList.length} 个词`
                : `${selectedWordList.length} ${selectedWordList.length === 1 ? "word" : "words"} selected`}
            </span>
            <div className="flex items-center gap-1.5">
              <span style={{ color: "var(--cut-text-secondary)" }}>
                {selectedWordList[0]!.start.toFixed(2)}s–
                {selectedWordList[selectedWordList.length - 1]!.end.toFixed(2)}s
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedIndices(new Set());
                  setAnchorIndex(null);
                  setInlineMode(null);
                }}
                className="cut-btn-ghost h-5 w-5 inline-flex items-center justify-center"
                title={l("取消选择 (Esc)", "Clear selection (Esc)")}
                aria-label={l("取消选择", "Clear selection")}
              >
                <X size={11} />
              </button>
            </div>
          </div>

          {inlineMode === "fix" && (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={inlineDraft}
                onChange={(e) => setInlineDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter" && inlineDraft.trim()) {
                    e.preventDefault();
                    void handleSaveFixWords();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setInlineMode(null);
                  }
                }}
                placeholder={l("输入修正后的文稿文字…", "Corrected transcript text…")}
                className="cut-input flex-1 h-7 px-2 text-[11.5px]"
              />
              <button
                type="button"
                disabled={!inlineDraft.trim()}
                onClick={() => void handleSaveFixWords()}
                className="cut-btn-primary h-7 px-2.5 text-[11px] whitespace-nowrap"
              >
                {l("保存", "Save")}
              </button>
            </div>
          )}

          {inlineMode === "comment" && (
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={inlineDraft}
                onChange={(e) => setInlineDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter" && inlineDraft.trim()) {
                    e.preventDefault();
                    void handleSubmitComment();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setInlineMode(null);
                  }
                }}
                placeholder={l("针对所选词给智能体写批注…", "Note for agent on these words…")}
                className="cut-input flex-1 h-7 px-2 text-[11.5px]"
              />
              <button
                type="button"
                disabled={!inlineDraft.trim()}
                onClick={() => void handleSubmitComment()}
                className="cut-btn-primary h-7 px-2.5 text-[11px] whitespace-nowrap"
              >
                {l("暂存", "Stage")}
              </button>
            </div>
          )}

          {inlineMode === "add" && (
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => void handleAddVisualBeat("add_broll")}
                className="cut-btn-secondary h-7 text-[11px] inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <FilmSlate size={12} />
                {l("空镜 B-Roll", "B-Roll")}
              </button>
              <button
                type="button"
                onClick={() => void handleAddVisualBeat("add_zoom")}
                className="cut-btn-secondary h-7 text-[11px] inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <MagnifyingGlassPlus size={12} />
                {l("推镜头", "Zoom")}
              </button>
              <button
                type="button"
                onClick={() => void handleAddVisualBeat("add_title")}
                className="cut-btn-secondary h-7 text-[11px] inline-flex items-center justify-center gap-1 whitespace-nowrap"
              >
                <TextAa size={12} />
                {l("标题卡", "Title")}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCutOrRestore(allSelectedAreCut ? "restore" : "cut")}
              className="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
              style={{
                background: allSelectedAreCut
                  ? "var(--cut-accent-green-light)"
                  : "var(--cut-accent-red-light)",
                border: `1px solid ${
                  allSelectedAreCut
                    ? "var(--cut-accent-green-border)"
                    : "var(--cut-accent-red-border)"
                }`,
                color: allSelectedAreCut ? "var(--cut-accent-green)" : "var(--cut-accent-red)",
              }}
            >
              {allSelectedAreCut ? <ArrowCounterClockwise size={12} /> : <Scissors size={12} />}
              {allSelectedAreCut ? l("恢复", "Restore") : l("删剪", "Cut")}
            </button>

            <button
              type="button"
              aria-pressed={inlineMode === "fix"}
              onClick={() => {
                setInlineMode(inlineMode === "fix" ? null : "fix");
                setInlineDraft(selectedWordList.map((w) => w.text).join(" "));
              }}
              className="cut-btn-secondary h-7 px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
              style={
                inlineMode === "fix"
                  ? {
                      borderColor: "var(--cut-accent-green-border)",
                      color: "var(--cut-heading)",
                    }
                  : undefined
              }
            >
              <PencilSimple size={12} />
              {l("改词", "Fix")}
            </button>

            <button
              type="button"
              aria-pressed={inlineMode === "add"}
              onClick={() => setInlineMode(inlineMode === "add" ? null : "add")}
              className="cut-btn-secondary h-7 px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
              style={
                inlineMode === "add"
                  ? {
                      borderColor: "var(--cut-accent-green-border)",
                      color: "var(--cut-heading)",
                    }
                  : undefined
              }
            >
              <Plus size={12} />
              {l("加画面", "Add")}
            </button>

            <button
              type="button"
              aria-pressed={inlineMode === "comment"}
              onClick={() => {
                setInlineMode(inlineMode === "comment" ? null : "comment");
                setInlineDraft("");
              }}
              className="cut-btn-secondary h-7 px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
              style={
                inlineMode === "comment"
                  ? {
                      borderColor: "var(--cut-accent-green-border)",
                      color: "var(--cut-heading)",
                    }
                  : undefined
              }
            >
              <ChatText size={12} />
              {l("批注", "Note")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
