import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CUT_REFERENCE_REORDER_MIME,
  CUT_RESOURCES_MIME,
  type CutDraggedResource,
  type ProjectReferenceRecord,
} from "@cut/shared";
import { setGlobalResourceDragging, usePlayerStore } from "@cut/studio";
import {
  AppWindow,
  ArrowDown,
  ArrowSquareOut,
  ArrowUp,
  ArrowsClockwise,
  At,
  Books,
  Check,
  DotsSixVertical,
  FilmStrip,
  FolderOpen,
  Link as LinkIcon,
  LockSimple,
  Plus,
  SpinnerGap,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  extractDroppedFilePaths,
  getDesktopBridge,
  useIsDesktop,
} from "../../lib/desktopBridge";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { describeSkippedUploads } from "../../lib/uploadSummary";
import {
  broadcastComposerMentions,
  broadcastPlayheadSeek,
  subscribeReferencesSync,
} from "../../lib/windowSync";
import { useProjectStore } from "../../stores/projectStore";
import { useReferencesStore } from "../../stores/referencesStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { formatFileSize } from "../home/projectListUtils";
import { findNearestKeyframeIndex } from "./panelUtils";

interface ReferencePanelProps {
  projectId: string;
  onClose: () => void;
  embeddedInFloating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

const ROLE_PRESETS = [
  { zh: "节奏", en: "Pacing" },
  { zh: "转场", en: "Transition" },
  { zh: "配色", en: "Color" },
  { zh: "构图", en: "Framing" },
  { zh: "人声/音频", en: "Audio" },
];

export function ReferencePanel({
  projectId,
  onClose,
  embeddedInFloating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: ReferencePanelProps) {
  const { locale, l } = useI18n();
  const addPendingEdit = useSessionStore((s) => s.addPendingEdit);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const projectResources = useProjectStore((s) => s.projectResources);
  const { openLibraryStudio, queueComposerMentions } = useUiStore();
  const isDesktop = useIsDesktop();

  const bucket = useReferencesStore((s) => s.byProjectId[projectId]);
  const focusedRefId = useReferencesStore((s) => s.focusedRefIdByProject[projectId] ?? null);
  const {
    loadReferences,
    uploadReferences,
    linkAssets,
    reorder,
    updateReference,
    analyzeReference,
    deleteReference,
    setFocusedRefId,
  } = useReferencesStore();

  const references = bucket?.references ?? [];
  const quota = bucket?.quota ?? null;
  const loading = bucket?.loading ?? true;

  const activeRef: ProjectReferenceRecord | null = useMemo(() => {
    if (references.length === 0) return null;
    return references.find((r) => r.id === focusedRefId) ?? references[0] ?? null;
  }, [references, focusedRefId]);

  const [syncPlayhead, setSyncPlayhead] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [dragOverRefId, setDragOverRefId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);
  const [relinkTargetId, setRelinkTargetId] = useState<string | null>(null);

  const [labelDraft, setLabelDraft] = useState("");
  const [roleDraft, setRoleDraft] = useState("");
  const [notesDraft, setNotesDraft] = useState("");
  const [offsetDraft, setOffsetDraft] = useState("0");
  const [noteDraft, setNoteDraft] = useState("");
  const [noteStaged, setNoteStaged] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const statusTimerRef = useRef<number | null>(null);

  const flashStatus = useCallback((text: string, isError = false) => {
    setStatusMsg({ text, isError });
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusMsg(null), 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    void loadReferences(projectId);
  }, [projectId, loadReferences]);

  // Cross-window BroadcastChannel sync + standalone SSE listener
  useEffect(() => {
    const unsubBc = subscribeReferencesSync(projectId, () => {
      void loadReferences(projectId);
    });
    if (!standalone) return unsubBc;

    const es = new EventSource("/api/events");
    const onRef = (ev: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(ev.data)) as { projectId?: string };
        if (!parsed.projectId || parsed.projectId === projectId) {
          void loadReferences(projectId);
        }
      } catch {
        // ignore
      }
    };
    es.addEventListener("references-change", onRef);
    return () => {
      unsubBc();
      es.close();
    };
  }, [projectId, standalone, loadReferences]);

  // Clear stuck dragOver on global window dragend/drop (e.g. dragged across iframe)
  useEffect(() => {
    const clearDrag = () => {
      setDragOver(false);
      setDragOverRefId(null);
      setGlobalResourceDragging(false);
    };
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("drop", clearDrag);
    return () => {
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("drop", clearDrag);
    };
  }, []);

  useEffect(() => {
    if (!activeRef) return;
    setLabelDraft(activeRef.label);
    setRoleDraft(activeRef.roleTag);
    setNotesDraft(activeRef.notes);
    setOffsetDraft(String(activeRef.syncOffsetSec ?? 0));
  }, [activeRef?.id, activeRef?.label, activeRef?.roleTag, activeRef?.notes, activeRef?.syncOffsetSec]);

  // Synchronize active reference video playback with Studio playhead + syncOffsetSec
  useEffect(() => {
    if (!syncPlayhead || !videoRef.current || !activeRef || activeRef.status !== "ready") return;
    const video = videoRef.current;
    const dur = activeRef.duration ?? video.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const target = Math.max(0, Math.min(dur - 0.05, currentTime + (activeRef.syncOffsetSec || 0)));
    if (Math.abs(video.currentTime - target) > 0.25) {
      try {
        video.currentTime = target;
      } catch {
        // ignore before metadata
      }
    }
  }, [currentTime, syncPlayhead, activeRef]);

  const activeKeyframeIndex = useMemo(
    () =>
      findNearestKeyframeIndex(
        activeRef?.keyframes ?? [],
        currentTime + (activeRef?.syncOffsetSec ?? 0),
      ),
    [activeRef?.keyframes, activeRef?.syncOffsetSec, currentTime],
  );

  const projectVideos = useMemo(
    () =>
      projectResources.filter(
        (r) =>
          (r.category === "video" || r.category === "render") &&
          !r.path.startsWith("assets/references/"),
      ),
    [projectResources],
  );

  const handleIngestLocalPaths = async (paths: string[]) => {
    const bridge = getDesktopBridge();
    if (!bridge || paths.length === 0) return;
    const videoPaths = paths.filter((p) => /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(p));
    if (videoPaths.length === 0) {
      flashStatus(
        l(
          "不支持的参考文件格式（仅支持 MP4 / MOV / WebM / MKV / M4V / AVI）",
          "Unsupported reference video file format",
        ),
        true,
      );
      return;
    }
    setUploading(true);
    try {
      const beforeIds = new Set(references.map((r) => r.id));
      const res = await bridge.ingestLocalFiles(videoPaths, {
        scope: "project_reference",
        projectId,
      });
      if (!res.ok) {
        flashStatus(localizeServerError(res.error || "Upload failed", locale), true);
        return;
      }
      const refreshed = await loadReferences(projectId);
      const newlyAdded = refreshed?.references.find((r) => !beforeIds.has(r.id));
      if (newlyAdded) {
        setFocusedRefId(projectId, newlyAdded.id);
        void handleAnalyze(newlyAdded.id);
      }
      flashStatus(
        l(
          `已从本地添加 ${res.uploadedCount} 个参考视频`,
          `Added ${res.uploadedCount} reference video(s)`,
        ) + describeSkippedUploads(res.skipped, locale),
      );
    } catch (err) {
      flashStatus(localizeServerError(err instanceof Error ? err.message : String(err), locale), true);
    } finally {
      setUploading(false);
    }
  };

  const handleFinderPickReferences = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const paths = await bridge.pickFiles({
        title: l("从访达选择参考视频", "Select Reference Videos from Finder"),
        multi: true,
        extensions: ["mp4", "mov", "webm", "mkv", "m4v", "avi"],
      });
      if (paths.length > 0) {
        await handleIngestLocalPaths(paths);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handleUploadFiles = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length === 0) return;
    const droppedPaths = extractDroppedFilePaths(arr);
    if (droppedPaths) {
      await handleIngestLocalPaths(droppedPaths);
      return;
    }
    const validVideos = arr.filter((f) => {
      const name = f.name || "";
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
      if (ext) return /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(ext);
      return (f.type || "").toLowerCase().startsWith("video/");
    });
    const invalidFiles = arr.filter((f) => !validVideos.includes(f));
    if (validVideos.length === 0) {
      const names = invalidFiles.map((f) => f.name || "file").join("、");
      flashStatus(
        l(
          `不支持的参考文件格式：${names}（仅支持 MP4 / MOV / WebM / MKV / M4V / AVI）`,
          `Unsupported reference file format: ${names}`,
        ),
        true,
      );
      return;
    }
    setUploading(true);
    try {
      const res = await uploadReferences(projectId, validVideos);
      const totalSkipped = invalidFiles.length + res.skipped.length;
      if (res.added.length === 0 && totalSkipped > 0) {
        const reason = res.skipped[0]?.reason;
        flashStatus(
          reason
            ? localizeServerError(reason, locale)
            : l("不支持的参考文件格式", "Unsupported reference file format"),
          true,
        );
        return;
      }
      const skipped = [
        ...res.skipped,
        ...invalidFiles.map((f) => ({ filename: f.name, reason: "Unsupported reference file format" })),
      ];
      flashStatus(
        l(`已添加 ${res.added.length} 个参考视频`, `Added ${res.added.length} reference video(s)`) +
          describeSkippedUploads(skipped, locale),
      );
      if (res.added[0]) {
        void handleAnalyze(res.added[0].id);
      }
    } catch (err) {
      flashStatus(localizeServerError(err instanceof Error ? err.message : String(err), locale), true);
    } finally {
      setUploading(false);
    }
  };

  const handleLinkPaths = async (paths: string[]) => {
    if (paths.length === 0) return;
    setUploading(true);
    try {
      const res = await linkAssets(projectId, paths);
      if (res.added.length > 0) {
        flashStatus(
          l(`已零拷贝关联 ${res.added.length} 个项目视频为参考`, `Linked ${res.added.length} project video(s) as reference`),
        );
        void handleAnalyze(res.added[0]!.id);
      } else if (res.skipped[0]) {
        flashStatus(res.skipped[0].reason, true);
      }
    } catch (err) {
      flashStatus(localizeServerError(err instanceof Error ? err.message : String(err), locale), true);
    } finally {
      setUploading(false);
      setLinkPickerOpen(false);
    }
  };

  const handleAnalyze = async (refId: string) => {
    setAnalyzingId(refId);
    try {
      await analyzeReference(projectId, refId);
    } catch (err) {
      flashStatus(localizeServerError(err instanceof Error ? err.message : String(err), locale), true);
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleSaveMeta = async () => {
    if (!activeRef) return;
    const parsedOffset = Number(offsetDraft);
    try {
      await updateReference(projectId, activeRef.id, {
        label: labelDraft.trim() || activeRef.label,
        roleTag: roleDraft.trim(),
        notes: notesDraft.trim(),
        syncOffsetSec: Number.isFinite(parsedOffset) ? parsedOffset : 0,
      });
      flashStatus(l("参考视频角色、备注与偏移已保存", "Reference metadata saved"));
    } catch (err) {
      flashStatus(localizeServerError(err instanceof Error ? err.message : String(err), locale), true);
    }
  };

  const handleMoveByDelta = async (refId: string, delta: -1 | 1) => {
    const idx = references.findIndex((r) => r.id === refId);
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= references.length) return;
    const ids = references.map((r) => r.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved!);
    await reorder(projectId, ids);
  };

  const handleReorderDrop = async (draggedId: string, targetId: string) => {
    if (!draggedId || draggedId === targetId) return;
    const ids = references.map((r) => r.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved!);
    await reorder(projectId, ids);
  };

  const handleCiteReference = (ref: ProjectReferenceRecord) => {
    const mention = {
      id: `ref:${ref.id}`,
      trigger: "@" as const,
      kind: "reference" as const,
      label: ref.roleTag ? `${ref.label} [${ref.roleTag}]` : ref.label,
      value: `cut-ref://${ref.id}`,
      detail: ref.notes || ref.relativePath,
      meta: {
        referenceId: ref.id,
        roleTag: ref.roleTag,
        relativePath: ref.relativePath,
        duration: ref.duration,
        syncOffsetSec: ref.syncOffsetSec,
      },
    };
    if (standalone) {
      broadcastComposerMentions(projectId, [mention]);
    } else {
      queueComposerMentions([mention]);
    }
    flashStatus(l(`已引用「${ref.label}」到 Agent 对话`, `Cited "${ref.label}" in Agent Composer`));
  };

  const handleStageTimestampNote = async () => {
    if (!activeRef) return;
    const refTime = videoRef.current?.currentTime ?? currentTime;
    const trimmed = noteDraft.trim();
    const fallbackNote = l("参考此镜头节奏与画面细节", "Borrow pacing & visual details from this timestamp");
    await addPendingEdit({
      kind: "comment",
      compositionPath: "index.html",
      time: currentTime,
      note: `[参考视频 #${activeRef.index} ${activeRef.label} @ ${refTime.toFixed(2)}s${activeRef.roleTag ? ` · ${activeRef.roleTag}` : ""}] ${trimmed || fallbackNote}`,
    });
    setNoteDraft("");
    setNoteStaged(true);
    window.setTimeout(() => setNoteStaged(false), 1800);
  };

  const handleRootDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    setDragOverRefId(null);
    setGlobalResourceDragging(false);

    // 1. Intra-list reorder handled by card drop
    if (e.dataTransfer.types.includes(CUT_REFERENCE_REORDER_MIME)) {
      return;
    }

    // 2. Cut Resource Explorer drag -> zero-copy link!
    const rawCut = e.dataTransfer.getData(CUT_RESOURCES_MIME);
    if (rawCut) {
      try {
        const items = JSON.parse(rawCut) as CutDraggedResource[];
        const paths = items.filter((i) => i.path && i.kind !== "reference").map((i) => i.path);
        if (paths.length > 0) {
          void handleLinkPaths(paths);
          return;
        }
      } catch {
        // fallback
      }
    }

    // 3. OS multi-file drop
    if (e.dataTransfer.files.length > 0) {
      void handleUploadFiles(e.dataTransfer.files);
      return;
    }

    // 4. Plain-text path fallback
    const plain = e.dataTransfer.getData("text/plain").trim();
    if (plain && /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(plain)) {
      void handleLinkPaths([plain]);
    }
  };

  const quotaPct = quota
    ? Math.min(100, Math.round((quota.usedBytes / Math.max(1, quota.hardLimitBytes)) * 100))
    : 0;

  return (
    <div
      data-testid="reference-panel"
      className="h-full flex flex-col min-h-0 relative"
      style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes("Files") ||
          e.dataTransfer.types.includes(CUT_RESOURCES_MIME) ||
          e.dataTransfer.types.includes(CUT_REFERENCE_REORDER_MIME)
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.dataTransfer.types.includes(CUT_REFERENCE_REORDER_MIME)) {
            setDragOver(true);
          }
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleRootDrop}
    >
      {/* Header */}
      <div
        className="px-3 py-2 flex items-center justify-between gap-2 shrink-0"
        style={{ borderBottom: "1px solid var(--cut-border)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <FilmStrip size={14} style={{ color: "var(--cut-accent-amber)" }} className="shrink-0" />
          <span className="text-[12.5px] font-semibold truncate" style={{ color: "var(--cut-heading)" }}>
            {l(`参考视频 (${references.length})`, `References (${references.length})`)}
          </span>
          {bucket?.storageMode === "cut_home_fallback" && (
            <span
              className="inline-flex items-center gap-0.5 px-1.5 py-px rounded text-[9.5px]"
              style={{
                background: "var(--cut-accent-amber-light)",
                color: "var(--cut-accent-amber)",
              }}
              title={l("只读项目：参考视频存储在 ~/.cut/project-state/", "Read-only project: references stored in ~/.cut/project-state/")}
            >
              <LockSimple size={9} />
              RO
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="video/*,.mp4,.mov,.webm,.mkv,.m4v,.avi"
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void handleUploadFiles(e.target.files);
              e.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            data-testid="ref-upload-btn"
            onClick={() => fileInputRef.current?.click()}
            className="cut-btn-ghost h-6 px-1.5 text-[11px] inline-flex items-center gap-1"
            title={l("上传多条参考视频", "Upload reference videos")}
          >
            <UploadSimple size={12} />
            <span className="hidden sm:inline">{l("上传", "Upload")}</span>
          </button>
          {isDesktop && (
            <button
              type="button"
              data-testid="ref-finder-pick-btn"
              onClick={() => void handleFinderPickReferences()}
              className="cut-btn-ghost h-6 px-1.5 text-[11px] inline-flex items-center gap-1"
              title={l("从访达选择参考视频", "Choose reference video from Finder")}
            >
              <FolderOpen size={12} />
              <span className="hidden lg:inline">{l("访达", "Finder")}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="ref-link-project-btn"
            onClick={() => setLinkPickerOpen((v) => !v)}
            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
            title={l("从本项目素材零拷贝关联", "Link existing project video")}
          >
            <LinkIcon size={12} />
          </button>
          <button
            type="button"
            data-testid="ref-pick-global-btn"
            onClick={() => openLibraryStudio({ mode: "pick_reference" })}
            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
            title={l("从全局资源库添加参考视频", "Add reference from Global Library")}
          >
            <Books size={12} style={{ color: "var(--cut-accent-amber)" }} />
          </button>
          {!embeddedInFloating && !standalone && onFloat && (
            <button
              type="button"
              onClick={onFloat}
              className="cut-btn-ghost h-6 w-6 hidden sm:inline-flex items-center justify-center"
              title={l("浮动窗口", "Float panel")}
            >
              <AppWindow size={12} />
            </button>
          )}
          {!standalone && onPopOut && (
            <button
              type="button"
              onClick={onPopOut}
              className="cut-btn-ghost h-6 w-6 hidden sm:inline-flex items-center justify-center"
              title={l("独立新窗口打开", "Open in pop-out window")}
            >
              <ArrowSquareOut size={12} />
            </button>
          )}
          {!standalone && (
            <button
              type="button"
              onClick={onClose}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
              aria-label={l("关闭", "Close")}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Status Toast */}
      {statusMsg && (
        <div
          className="px-3 py-1 text-[11px] shrink-0"
          style={{
            background: statusMsg.isError ? "rgba(239,68,68,0.14)" : "var(--cut-accent-green-light)",
            color: statusMsg.isError ? "var(--cut-accent-red, #ef4444)" : "var(--cut-accent-green)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          {statusMsg.text}
        </div>
      )}

      {/* Link Project Video Picker Drawer */}
      {linkPickerOpen && (
        <div
          className="px-3 py-2 space-y-1.5 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium" style={{ color: "var(--cut-heading)" }}>
              {l("零拷贝关联本项目视频（不占配额）", "Link project video (0 extra quota)")}
            </span>
            <button type="button" onClick={() => setLinkPickerOpen(false)} className="opacity-70">
              <X size={11} />
            </button>
          </div>
          {projectVideos.length === 0 ? (
            <p className="text-[11px]" style={{ color: "var(--cut-text-tertiary)" }}>
              {l("当前项目 assets/ 下暂无视频文件", "No video files in project assets/")}
            </p>
          ) : (
            <div className="max-h-[120px] overflow-y-auto space-y-0.5">
              {projectVideos.map((v) => (
                <button
                  key={v.path}
                  type="button"
                  onClick={() => void handleLinkPaths([v.path])}
                  className="w-full px-2 py-1 rounded text-left text-[11.5px] flex items-center justify-between gap-2 hover:opacity-90"
                  style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
                >
                  <span className="truncate">{v.path}</span>
                  <Plus size={11} className="shrink-0" style={{ color: "var(--cut-accent-green)" }} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-3">
        {loading || uploading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
            <SpinnerGap size={15} className="animate-spin" />
            <span>{uploading ? l("正在添加参考视频…", "Adding reference video…") : l("正在加载参考视频…", "Loading references…")}</span>
          </div>
        ) : references.length === 0 ? (
          <div
            data-testid="reference-dropzone"
            data-empty-dropzone="true"
            onClick={() => fileInputRef.current?.click()}
            className="rounded-xl p-6 text-center cursor-pointer space-y-2.5 transition-colors"
            style={{
              background: "var(--cut-bg)",
              border: "1.5px dashed var(--cut-border-light)",
            }}
          >
            <UploadSimple size={24} className="mx-auto" style={{ color: "var(--cut-accent-amber)" }} />
            <div className="text-[12.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
              {l("尚未上传参考视频", "No reference videos yet")}
            </div>
            <div className="text-[11.5px]" style={{ color: "var(--cut-text)" }}>
              {l("拖入多条参考视频，或从左侧资源库直接拖入", "Drop multiple reference videos or drag from Project Explorer")}
            </div>
            <p className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "支持多条参考视频排序、角色标签（节奏/转场/配色）、同步偏移、关键帧抽帧，并可直接拖入 Agent 对话框引用。",
                "Manage multiple references with drag-reorder, role tags, sync offset, keyframes, and drag-out to Agent chat.",
              )}
            </p>
            {isDesktop && (
              <div className="pt-1">
                <button
                  type="button"
                  data-testid="ref-empty-finder-pick-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleFinderPickReferences();
                  }}
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
                >
                  <FolderOpen size={12} />
                  <span>{l("从访达选择参考视频", "Select Reference Video from Finder")}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Active Reference Player & Keyframes */}
            {activeRef && (
              <div className="space-y-2">
                <div
                  className="rounded-lg overflow-hidden relative"
                  style={{ background: "#0b0b0d", border: "1px solid var(--cut-border)" }}
                >
                  {activeRef.status === "missing" ? (
                    <div className="p-5 text-center space-y-2">
                      <WarningCircle size={22} className="mx-auto" style={{ color: "var(--cut-accent-red, #ef4444)" }} />
                      <div className="text-[12px] font-medium" style={{ color: "#f5f5f5" }}>
                        {l("关联文件已移动或删除", "Linked file moved or deleted")}
                      </div>
                      <div className="text-[10.5px] cut-mono opacity-75">{activeRef.relativePath}</div>
                      <button
                        type="button"
                        onClick={() => setRelinkTargetId(activeRef.id)}
                        className="cut-btn-primary h-7 px-3 text-[11px]"
                      >
                        {l("重新定位文件", "Relink File")}
                      </button>
                    </div>
                  ) : (
                    <video
                      key={activeRef.streamUrl}
                      ref={videoRef}
                      src={activeRef.streamUrl}
                      controls
                      playsInline
                      className="w-full max-h-[190px] object-contain"
                      onSeeked={(e) => {
                        if (syncPlayhead) {
                          const t = Math.max(0, e.currentTarget.currentTime - (activeRef.syncOffsetSec || 0));
                          usePlayerStore.getState().requestSeek(t);
                          broadcastPlayheadSeek(projectId, t);
                        }
                      }}
                    />
                  )}
                </div>

                {/* Relink Picker */}
                {relinkTargetId === activeRef.id && (
                  <div
                    className="p-2 rounded-lg space-y-1"
                    style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span>{l("选择新路径重新定位：", "Pick replacement video:")}</span>
                      <button type="button" onClick={() => setRelinkTargetId(null)}>
                        <X size={11} />
                      </button>
                    </div>
                    {projectVideos.map((v) => (
                      <button
                        key={v.path}
                        type="button"
                        onClick={() => {
                          updateReference(projectId, activeRef.id, { relinkPath: v.path }).then(
                            () => {
                              setRelinkTargetId(null);
                              flashStatus(l(`已重新定位至 ${v.path}`, `Relinked to ${v.path}`));
                            },
                            (err: unknown) => {
                              const reason = localizeServerError(
                                err instanceof Error ? err.message : String(err),
                                locale,
                              );
                              flashStatus(l(`重新定位失败：${reason}`, `Relink failed: ${reason}`), true);
                            },
                          );
                        }}
                        className="w-full px-2 py-1 rounded text-left text-[11px] hover:opacity-85"
                        style={{ background: "var(--cut-surface)" }}
                      >
                        {v.path}
                      </button>
                    ))}
                  </div>
                )}

                {/* Player Controls Row */}
                <div className="flex items-center justify-between gap-1.5 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={syncPlayhead}
                      onChange={(e) => setSyncPlayhead(e.target.checked)}
                    />
                    <span style={{ color: "var(--cut-text-secondary)" }}>
                      {l("跟随画布播放头", "Sync playhead")}
                    </span>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={analyzingId === activeRef.id || activeRef.status !== "ready"}
                      onClick={() => void handleAnalyze(activeRef.id)}
                      className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
                    >
                      <ArrowsClockwise
                        size={11}
                        className={analyzingId === activeRef.id ? "animate-spin" : ""}
                      />
                      <span>{l("抽关键帧", "Keyframes")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCiteReference(activeRef)}
                      className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
                      style={{ color: "var(--cut-accent-amber)" }}
                    >
                      <At size={11} />
                      <span>{l("引用", "Cite")}</span>
                    </button>
                  </div>
                </div>

                {/* Keyframe Strip */}
                {activeRef.keyframes.length > 0 && (
                  <div className="space-y-1">
                    <div
                      className="flex items-center justify-between text-[10.5px]"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      <span>{l("关键帧抽帧条", "Keyframe Strip")}</span>
                      <span className="cut-mono">{activeRef.keyframes.length}f</span>
                    </div>
                    <div className="grid grid-cols-6 gap-1">
                      {activeRef.keyframes.map((kf, idx) => (
                        <button
                          key={kf.url}
                          type="button"
                          data-active-keyframe={idx === activeKeyframeIndex ? "true" : "false"}
                          onClick={() => {
                            if (videoRef.current) videoRef.current.currentTime = kf.time;
                            if (syncPlayhead) {
                              const t = Math.max(0, kf.time - (activeRef.syncOffsetSec || 0));
                              usePlayerStore.getState().requestSeek(t);
                              broadcastPlayheadSeek(projectId, t);
                            }
                          }}
                          className="rounded overflow-hidden relative aspect-video"
                          style={{
                            border:
                              idx === activeKeyframeIndex
                                ? "1.5px solid var(--cut-accent-amber)"
                                : "1px solid var(--cut-border)",
                          }}
                          title={`${kf.time.toFixed(2)}s`}
                        >
                          <img
                            src={kf.url}
                            alt={l(
                              `${kf.time.toFixed(2)} 秒处的关键帧`,
                              `Keyframe at ${kf.time.toFixed(2)}s`,
                            )}
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Per-Reference RoleTag / SyncOffset / Notes Editor */}
                <div
                  className="p-2.5 rounded-lg space-y-2"
                  style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
                >
                  <div className="grid grid-cols-3 gap-1.5">
                    <input
                      type="text"
                      data-testid="ref-label-input"
                      value={labelDraft}
                      onChange={(e) => setLabelDraft(e.target.value)}
                      placeholder={l("参考名称", "Label")}
                      className="cut-input col-span-2 h-7 px-2 text-[11.5px]"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={offsetDraft}
                      onChange={(e) => setOffsetDraft(e.target.value)}
                      title={l("时间同步偏移（秒）", "Sync offset (sec)")}
                      placeholder="0.0s"
                      className="cut-input h-7 px-2 text-[11px] cut-mono"
                    />
                  </div>
                  <div className="flex items-center gap-1 flex-wrap">
                    {ROLE_PRESETS.map((p) => {
                      const val = l(p.zh, p.en);
                      const active = roleDraft === val;
                      return (
                        <button
                          key={p.en}
                          type="button"
                          onClick={() => setRoleDraft(active ? "" : val)}
                          className="px-1.5 py-0.5 rounded text-[10px]"
                          style={{
                            background: active ? "var(--cut-accent-amber-light)" : "var(--cut-surface)",
                            border: `1px solid ${active ? "var(--cut-accent-amber-border)" : "var(--cut-border)"}`,
                            color: active ? "var(--cut-accent-amber)" : "var(--cut-text-secondary)",
                          }}
                        >
                          {val}
                        </button>
                      );
                    })}
                    <input
                      type="text"
                      data-testid="ref-role-input"
                      value={roleDraft}
                      onChange={(e) => setRoleDraft(e.target.value)}
                      placeholder={l("自定义角色…", "Role tag…")}
                      className="cut-input flex-1 min-w-[70px] h-6 px-1.5 text-[10.5px]"
                    />
                  </div>
                  <div className="flex items-start gap-1.5">
                    <textarea
                      rows={2}
                      data-testid="ref-notes-input"
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder={l(
                        "写下要参考的镜头节奏、配色或转场细节（会自动注入给 Agent）…",
                        "Notes on pacing, transitions, or palette to borrow (injected into Agent)…",
                      )}
                      className="cut-input flex-1 px-2 py-1 text-[11px] resize-none"
                    />
                    <button
                      type="button"
                      data-testid="ref-save-meta-btn"
                      onClick={() => void handleSaveMeta()}
                      className="cut-btn-primary h-7 px-2.5 text-[11px] shrink-0"
                    >
                      <Check size={12} />
                    </button>
                  </div>
                </div>

                {/* Quick Timestamp Note to Pending Edits */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (!isImeComposing(e) && e.key === "Enter") void handleStageTimestampNote();
                    }}
                    placeholder={l("记录当前时间点参考批注，加入待发修改…", "Stage a timestamped reference note…")}
                    className="cut-input flex-1 h-7 px-2 text-[11px]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleStageTimestampNote()}
                    className="cut-btn-ghost h-7 px-2 text-[11px] shrink-0"
                    style={{
                      color: noteStaged ? "var(--cut-accent-green)" : "var(--cut-text)",
                      border: "1px solid var(--cut-border)",
                    }}
                  >
                    {noteStaged ? l("已加入待发批注", "Staged") : l("加入待发批注", "Stage")}
                  </button>
                </div>
              </div>
            )}

            {/* Multi-Reference Ordered List (Drag-Reorder + Drag-Out to RichComposer + Mobile Buttons) */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                <span>{l("参考视频列表（可拖拽排序或拖入对话）", "Reference List (drag to reorder or cite)")}</span>
                {quota && (
                  <span className="cut-mono text-[10px]">
                    {quota.count}/{quota.maxCount} · {formatFileSize(quota.usedBytes)}
                  </span>
                )}
              </div>

              <div className="space-y-1">
                {references.map((ref, idx) => {
                  const selected = activeRef?.id === ref.id;
                  return (
                    <div
                      key={ref.id}
                      data-testid={`ref-card-${ref.id}`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "copyMove";
                        e.dataTransfer.setData(
                          CUT_REFERENCE_REORDER_MIME,
                          JSON.stringify({ projectId, referenceId: ref.id }),
                        );
                        e.dataTransfer.setData(
                          CUT_RESOURCES_MIME,
                          JSON.stringify([
                            {
                              kind: "reference",
                              path: ref.relativePath,
                              label: ref.roleTag ? `${ref.label} [${ref.roleTag}]` : ref.label,
                              projectId,
                              referenceId: ref.id,
                              mediaKind: "reference",
                              duration: ref.duration,
                            },
                          ]),
                        );
                        e.dataTransfer.setData("text/plain", `cut-ref://${ref.id}`);
                        setGlobalResourceDragging(true);
                      }}
                      onDragEnd={() => {
                        setDragOverRefId(null);
                        setGlobalResourceDragging(false);
                      }}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes(CUT_REFERENCE_REORDER_MIME)) {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragOverRefId(ref.id);
                        }
                      }}
                      onDrop={(e) => {
                        const raw = e.dataTransfer.getData(CUT_REFERENCE_REORDER_MIME);
                        if (!raw) return;
                        e.preventDefault();
                        e.stopPropagation();
                        setDragOverRefId(null);
                        try {
                          const parsed = JSON.parse(raw) as { referenceId?: string };
                          if (parsed.referenceId) {
                            void handleReorderDrop(parsed.referenceId, ref.id);
                          }
                        } catch {
                          // ignore
                        }
                      }}
                      onClick={() => setFocusedRefId(projectId, ref.id)}
                      className="group px-2 py-1.5 rounded-lg flex items-center gap-2 cursor-pointer transition-colors"
                      style={{
                        background: selected ? "var(--cut-accent-amber-light)" : "var(--cut-bg)",
                        border: `1px solid ${
                          dragOverRefId === ref.id
                            ? "var(--cut-accent-green)"
                            : selected
                              ? "var(--cut-accent-amber-border)"
                              : "var(--cut-border)"
                        }`,
                      }}
                    >
                      <DotsSixVertical size={12} className="shrink-0 opacity-50 cursor-grab" />
                      <span className="text-[10.5px] cut-mono shrink-0" style={{ color: "var(--cut-accent-amber)" }}>
                        #{idx + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11.5px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                            {ref.label}
                          </span>
                          {ref.roleTag && (
                            <span
                              className="px-1 py-px rounded text-[9.5px] shrink-0"
                              style={{ background: "var(--cut-surface2)", color: "var(--cut-text-secondary)" }}
                            >
                              {ref.roleTag}
                            </span>
                          )}
                          {ref.status === "missing" && (
                            <WarningCircle size={11} style={{ color: "var(--cut-accent-red, #ef4444)" }} />
                          )}
                        </div>
                        <div className="text-[10px] cut-mono truncate" style={{ color: "var(--cut-text-tertiary)" }}>
                          {ref.source === "linked" ? l("零拷贝关联", "linked") : formatFileSize(ref.fileSize)}
                          {ref.duration ? ` · ${ref.duration.toFixed(1)}s` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleMoveByDelta(ref.id, -1);
                          }}
                          className="p-0.5 rounded opacity-65 hover:opacity-100 disabled:opacity-20"
                          title={l("上移", "Move up")}
                        >
                          <ArrowUp size={11} />
                        </button>
                        <button
                          type="button"
                          disabled={idx === references.length - 1}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleMoveByDelta(ref.id, 1);
                          }}
                          className="p-0.5 rounded opacity-65 hover:opacity-100 disabled:opacity-20"
                          title={l("下移", "Move down")}
                        >
                          <ArrowDown size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleCiteReference(ref);
                          }}
                          className="p-0.5 rounded opacity-75 hover:opacity-100"
                          style={{ color: "var(--cut-accent-amber)" }}
                          title={l("引用到对话 (@)", "Cite in chat (@)")}
                        >
                          <At size={11} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteReference(projectId, ref.id);
                          }}
                          className="p-0.5 rounded opacity-70 hover:opacity-100"
                          style={{ color: "var(--cut-accent-red, #ef4444)" }}
                          title={
                            ref.source === "linked"
                              ? l("移除参考关联（保留项目原文件）", "Unlink reference (keeps project file)")
                              : l("删除参考视频", "Delete reference video")
                          }
                        >
                          <Trash size={11} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Quota Footer */}
      {quota && references.length > 0 && (
        <div
          className="px-3 py-1.5 shrink-0 space-y-1"
          style={{ borderTop: "1px solid var(--cut-border)", background: "var(--cut-bg)" }}
        >
          <div className="flex items-center justify-between text-[10px]" style={{ color: "var(--cut-text-tertiary)" }}>
            <span>
              {l("上传配额（关联素材计 0 B）", "Upload quota (linked = 0 B)")}
            </span>
            <span
              className="cut-mono"
              style={{
                color:
                  quota.status === "full"
                    ? "var(--cut-accent-red, #ef4444)"
                    : quota.status === "warning"
                      ? "var(--cut-accent-amber)"
                      : "var(--cut-text-secondary)",
              }}
            >
              {formatFileSize(quota.usedBytes)} / {formatFileSize(quota.hardLimitBytes)}
            </span>
          </div>
          <div className="h-1 rounded-full overflow-hidden" style={{ background: "var(--cut-surface2)" }}>
            <div
              className="h-full transition-all"
              style={{
                width: `${quotaPct}%`,
                background:
                  quota.status === "full"
                    ? "var(--cut-accent-red, #ef4444)"
                    : quota.status === "warning"
                      ? "var(--cut-accent-amber)"
                      : "var(--cut-accent-green)",
              }}
            />
          </div>
        </div>
      )}

      {/* Root Dropzone Overlay (Works in BOTH empty & populated states!) */}
      {dragOver && (
        <div
          data-testid="reference-drop-overlay"
          className="absolute inset-2 z-30 rounded-xl flex flex-col items-center justify-center gap-2 pointer-events-none"
          style={{
            background: "rgba(18, 22, 28, 0.86)",
            border: "2px dashed var(--cut-accent-amber)",
            color: "#fff",
          }}
        >
          <FilmStrip size={26} style={{ color: "var(--cut-accent-amber)" }} />
          <div className="text-[12.5px] font-semibold">
            {l("释放以添加参考视频（支持多选与资源库零拷贝关联）", "Drop to add reference video(s)")}
          </div>
        </div>
      )}
    </div>
  );
}
