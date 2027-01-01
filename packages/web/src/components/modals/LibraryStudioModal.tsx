import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActiveAppViewContext,
  ContextMention,
  LibraryImportTarget,
  LibraryItemRecord,
} from "@cut/shared";
import {
  Books,
  Copy,
  FolderOpen,
  HardDrives,
  Heartbeat,
  Plugs,
  Sparkle,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api } from "../../lib/api";
import { copyTextSafe } from "../../lib/clipboard";
import { getDesktopBridge, useIsDesktop } from "../../lib/desktopBridge";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { describeSkippedUploads } from "../../lib/uploadSummary";
import { useAppAgentActivity, useAppSessionStore } from "../../stores/appSessionStore";
import { composerDraftKey, useComposerDraftStore } from "../../stores/composerDraftStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { useUiStore, type LibraryStudioMode } from "../../stores/uiStore";
import { AppProducerPane } from "../chat/AppProducerPane";
import { LibraryFolderSidebar } from "./library/LibraryFolderSidebar";
import { LibraryInspectorPane } from "./library/LibraryInspectorPane";
import { LibraryItemGrid } from "./library/LibraryItemGrid";
import { MountFolderDialog } from "./library/MountFolderDialog";

interface LibraryStudioModalProps {
  open: boolean;
  mode?: LibraryStudioMode;
  initialItemId?: string | null;
  initialFolderId?: string | null;
  activeProjectId?: string | null;
  onOpenProject?: (projectId: string) => void;
  onClose: () => void;
  onProjectAssetImported?: (projectRelativePath: string, target: LibraryImportTarget) => void;
}

export function LibraryStudioModal({
  open,
  mode = "manage",
  initialItemId = null,
  initialFolderId = null,
  activeProjectId = null,
  onOpenProject,
  onClose,
  onProjectAssetImported,
}: LibraryStudioModalProps) {
  const { locale, l } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    roots,
    folders,
    items,
    total,
    auditReport,
    selectedRootId,
    selectedFolderId,
    selectedItemId,
    batchMode,
    batchSelectedIds,
    query,
    kindFilter,
    tagFilter,
    refreshAll,
    selectFolder,
    selectItem,
    setBatchMode,
    notifyMutated,
  } = useLibraryStore();
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const libraryAiOpen = useUiStore((s) => s.libraryAiOpen);
  const setLibraryAiOpen = useUiStore((s) => s.setLibraryAiOpen);
  const toggleLibraryAiOpen = useUiStore((s) => s.toggleLibraryAiOpen);
  const appActivity = useAppAgentActivity();
  const isDesktop = useIsDesktop();

  const [mountOpen, setMountOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"folders" | "items" | "inspector" | "ai">("items");
  const [toast, setToast] = useState<{ msg: string; isError?: boolean } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback(
    (msg: string, isError = false) => {
      setToast({ msg: isError ? localizeServerError(msg, locale) : msg, isError });
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      toastTimerRef.current = setTimeout(() => setToast(null), 3200);
    },
    [locale],
  );

  useModalFocusTrap({
    open: open && !mountOpen,
    containerRef: dialogRef,
  });

  useEffect(() => {
    if (!open || mountOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, mountOpen, onClose]);

  useEffect(() => {
    if (!open) return;
    setMobilePane(
      useUiStore.getState().libraryAiOpen
        ? "ai"
        : initialItemId
          ? "inspector"
          : "items",
    );
    void refreshAll().then(() => {
      if (initialFolderId) {
        const targetFolder = useLibraryStore
          .getState()
          .folders.find((f) => f.id === initialFolderId);
        if (targetFolder) {
          selectFolder(targetFolder.rootId, targetFolder.id);
        }
      }
      if (initialItemId) {
        void selectItem(initialItemId);
      }
    });
  }, [open, initialItemId, initialFolderId, refreshAll, selectFolder, selectItem]);

  // Live SSE library refresh while modal is open (works across Home and StudioWorkspace)
  useEffect(() => {
    if (!open || typeof EventSource === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource("/api/events");
    const onLibraryChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void useLibraryStore.getState().refreshAll();
      }, 120);
    };
    es.addEventListener("library-change", onLibraryChange);
    return () => {
      if (timer) clearTimeout(timer);
      es.close();
    };
  }, [open]);

  const activeRoot = selectedRootId ? roots.find((r) => r.id === selectedRootId) ?? null : null;
  const activeFolder =
    selectedFolderId && selectedFolderId !== "__root__"
      ? folders.find((f) => f.id === selectedFolderId) ?? null
      : null;
  const auditGaps = auditReport?.gaps;

  const libraryAppViewContext = useMemo<ActiveAppViewContext>(() => {
    const selectedItemIds =
      batchMode && batchSelectedIds.length > 0
        ? batchSelectedIds
        : selectedItemId
          ? [selectedItemId]
          : [];
    const activeFilter =
      [
        kindFilter !== "all" ? kindFilter : null,
        tagFilter ? `#${tagFilter}` : null,
        query.trim() || null,
      ]
        .filter(Boolean)
        .join(" ") || null;

    return {
      surface: "library_modal",
      libraryContext: {
        rootId: activeRoot?.id ?? null,
        rootName: activeRoot?.name ?? null,
        folderId: selectedFolderId ?? null,
        folderPath:
          selectedFolderId === "__root__" ? "/" : activeFolder?.relativePath ?? null,
        selectedItemIds,
        activeFilter,
        auditGaps: auditGaps
          ? {
              uncategorized: auditGaps.uncategorizedManagedCount,
              missingDescription: auditGaps.missingDescriptionCount,
              untagged: auditGaps.untaggedCount,
              duplicates: auditGaps.duplicateGroupCount,
            }
          : undefined,
      },
      activeProjectId,
    };
  }, [
    activeRoot?.id,
    activeRoot?.name,
    activeFolder?.relativePath,
    selectedFolderId,
    batchMode,
    batchSelectedIds,
    selectedItemId,
    kindFilter,
    tagFilter,
    query,
    auditGaps,
    activeProjectId,
  ]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  if (!open) return null;

  const uploadFolderId =
    activeRoot?.readOnly || selectedFolderId === "__root__" ? null : selectedFolderId;

  const managedRoot = roots.find((r) => r.kind === "managed") ?? null;
  const curationGapCount = auditGaps
    ? auditGaps.uncategorizedManagedCount +
      auditGaps.missingDescriptionCount +
      auditGaps.untaggedCount +
      auditGaps.duplicateGroupCount +
      auditGaps.missingOnDiskCount
    : 0;

  const dispatchLibraryAiQuickAction = (
    prompt: string,
    opts?: { mentions?: ContextMention[]; selectedIdsOverride?: string[] },
  ) => {
    setLibraryAiOpen(true);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setMobilePane("ai");
    }
    const ctxOverride: ActiveAppViewContext =
      opts?.selectedIdsOverride !== undefined
        ? {
            ...libraryAppViewContext,
            libraryContext: {
              ...libraryAppViewContext.libraryContext,
              selectedItemIds: opts.selectedIdsOverride,
            },
          }
        : libraryAppViewContext;
    void useAppSessionStore
      .getState()
      .sendMessage(prompt, {
        mentions: opts?.mentions,
        appViewContext: ctxOverride,
      })
      .then((sent) => {
        if (sent) return;
        // Leave the instruction in the composer so it can be sent again
        useComposerDraftStore
          .getState()
          .restore(composerDraftKey("app", null), { prompt, mentions: opts?.mentions ?? [] });
      });
  };

  const handleBatchAiOrganize = (selectedIds: string[]) => {
    if (selectedIds.length === 0) return;
    const mentions: ContextMention[] = selectedIds.slice(0, 24).map((id) => {
      const hit = items.find((it) => it.id === id);
      return {
        id: `library:${id}`,
        trigger: "@",
        kind: "library",
        label: hit ? hit.title : id,
        value: id,
      };
    });
    dispatchLibraryAiQuickAction(
      l(
        `#library-curate 请对当前勾选的 ${selectedIds.length} 项全局素材进行智能分类归档，并批量补齐规范的中文标题、画面描述与检索标签。`,
        `#library-curate Categorize and batch-enrich titles, descriptions, and tags for the ${selectedIds.length} selected Global Library assets.`,
      ),
      { mentions, selectedIdsOverride: selectedIds },
    );
  };

  const handleUploadPick = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const res = await api.uploadLibraryFiles({
        files: Array.from(files),
        folderId: uploadFolderId,
      });
      await notifyMutated("item_created");
      if (res.items[0]) void selectItem(res.items[0].id);
      showToast(
        l(
          `已上传 ${res.items.length} 个素材到全局库`,
          `Uploaded ${res.items.length} file(s) to Global Library`,
        ) + describeSkippedUploads(res.skipped, locale),
        res.items.length === 0,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleFinderPickFiles = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const paths = await bridge.pickFiles({
        title: l("从访达选择素材文件", "Select Library Assets from Finder"),
        multi: true,
        extensions: [
          "mp4",
          "mov",
          "webm",
          "mkv",
          "m4v",
          "mp3",
          "wav",
          "m4a",
          "aac",
          "ogg",
          "png",
          "jpg",
          "jpeg",
          "webp",
          "gif",
          "svg",
          "woff2",
          "woff",
          "ttf",
          "otf",
        ],
      });
      if (paths.length === 0) return;
      const res = await bridge.ingestLocalFiles(paths, {
        scope: "library",
        folderId: uploadFolderId,
      });
      if (!res.ok) {
        showToast(res.error || l("导入素材失败", "Failed to import files"), true);
        return;
      }
      await notifyMutated("item_created");
      showToast(
        l(
          `已从本地导入 ${res.uploadedCount} 个素材到全局库`,
          `Imported ${res.uploadedCount} file(s) to Global Library`,
        ) + describeSkippedUploads(res.skipped, locale),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleCopyMcpSnippet = async () => {
    try {
      const data = await api.getAppMcpSnippet();
      await copyTextSafe(JSON.stringify(data.snippets.claudeDesktopJson, null, 2));
      showToast(
        l(
          `已复制 cut_app 应用级 MCP 配置（${data.toolCount} 个工具：项目管理 + 全局素材库整理 + 品牌库，更多客户端格式见设置）`,
          `Copied cut_app application MCP config (${data.toolCount} tools; see Settings for CLI/TOML formats)`,
        ),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const handleQuickPick = async (item: LibraryItemRecord) => {
    if (!activeProjectId || mode === "manage") return;
    const target: LibraryImportTarget = mode === "pick_reference" ? "reference" : "asset";
    try {
      const res = await api.importLibraryItemToProject(item.id, {
        projectId: activeProjectId,
        target,
      });
      await notifyMutated("item_imported");
      onProjectAssetImported?.(res.projectRelativePath, target);
      showToast(
        target === "reference"
          ? l(`已设为项目参考视频：${item.title}`, `Added reference: ${item.title}`)
          : l(`已导入项目：${res.projectRelativePath}`, `Imported: ${res.projectRelativePath}`),
      );
      onClose();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), true);
    }
  };

  const headerSubtitle =
    mode === "pick_asset"
      ? l("选择全局素材导入当前项目 assets/", "Pick a global asset to import into project assets/")
      : mode === "pick_reference"
        ? l("选择全局视频设为当前项目参考视频", "Pick a global video to attach as a project reference")
        : l(
            "跨项目媒体、参考视频、字体与 SVG 图形库 · 配套 cut_app 应用级 MCP",
            "Cross-project media, reference videos, fonts & SVGs · powered by cut_app MCP",
          );

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[110] flex items-center justify-center p-2 sm:p-5"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        data-testid="global-library-modal"
        aria-label={l("全局资源库管理台", "Global Asset Library Studio")}
        className={`w-full ${
          libraryAiOpen ? "max-w-[1460px]" : "max-w-[1240px]"
        } h-[86vh] rounded-2xl overflow-hidden flex flex-col transition-[max-width] duration-150`}
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
          boxShadow: "0 28px 80px rgba(0, 0, 0, 0.52)",
        }}
      >
        {/* Top Bar */}
        <header
          className="px-4 py-3 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
              }}
            >
              <Books size={17} style={{ color: "var(--cut-accent-amber)" }} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold truncate" style={{ color: "var(--cut-heading)" }}>
                {l("全局资源库", "Global Asset Library")}
              </h2>
              <p className="text-[11px] truncate" style={{ color: "var(--cut-text-secondary)" }}>
                {headerSubtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*,image/*,.svg,.woff2,.woff,.ttf,.otf"
              className="hidden"
              onChange={(e) => void handleUploadPick(e.target.files)}
            />
            <button
              type="button"
              data-testid="library-upload-btn"
              onClick={() => fileInputRef.current?.click()}
              className="cut-btn-primary h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
            >
              <UploadSimple size={13} />
              <span className="hidden sm:inline">{l("上传素材", "Upload")}</span>
            </button>

            {isDesktop && (
              <button
                type="button"
                data-testid="library-finder-pick-btn"
                onClick={() => void handleFinderPickFiles()}
                className="cut-btn-secondary h-8 px-2.5 text-[12px] inline-flex items-center gap-1.5"
                title={l("从访达选择本地文件直接入库", "Select local files from Finder")}
              >
                <FolderOpen size={13} />
                <span className="hidden lg:inline">{l("从访达选择文件", "Finder…")}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setMountOpen(true)}
              className="cut-btn-ghost h-8 px-2.5 text-[12px] hidden sm:inline-flex items-center gap-1.5"
            >
              <HardDrives size={13} style={{ color: "var(--cut-accent-amber)" }} />
              <span>{l("挂载目录", "Mount Dir")}</span>
            </button>

            {auditReport && auditReport.totals.items > 0 && (
              <button
                type="button"
                data-testid="library-health-btn"
                onClick={() => setAuditOpen((v) => !v)}
                className="cut-btn-ghost h-8 px-2 text-[11.5px] inline-flex items-center gap-1.5"
                style={{
                  color:
                    curationGapCount > 0 ? "var(--cut-accent-amber)" : "var(--cut-accent-green)",
                }}
                aria-label={l("素材体检", "Library Health")}
                title={l("查看全局素材库健康巡检与整理建议", "Inspect global library health & curation gaps")}
              >
                <Heartbeat size={14} />
                <span className="hidden lg:inline">{l("素材体检", "Health")}</span>
                {curationGapCount > 0 && (
                  <span
                    className="px-1.5 py-px rounded-full text-[10px] cut-mono"
                    style={{
                      background: "var(--cut-accent-amber-light)",
                      border: "1px solid var(--cut-accent-amber-border)",
                      color: "var(--cut-accent-amber)",
                    }}
                  >
                    {curationGapCount}
                  </span>
                )}
              </button>
            )}

            <button
              type="button"
              data-testid="library-ai-toggle-btn"
              data-active={libraryAiOpen ? "true" : "false"}
              onClick={() => {
                if (typeof window !== "undefined" && window.innerWidth < 768) {
                  if (mobilePane === "ai" && libraryAiOpen) {
                    setLibraryAiOpen(false);
                    setMobilePane("items");
                  } else {
                    setLibraryAiOpen(true);
                    setMobilePane("ai");
                  }
                } else {
                  toggleLibraryAiOpen();
                }
              }}
              className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
              style={
                libraryAiOpen
                  ? {
                      background: "var(--cut-accent-blue-light)",
                      border: "1px solid var(--cut-accent-blue-border)",
                      color: "var(--cut-heading)",
                    }
                  : undefined
              }
              title={l(
                "展开总制片 AI 伴随侧栏，直接对话整理当前目录与素材（⌘J / Ctrl+J）",
                "Toggle embedded AI Companion sidebar (⌘J / Ctrl+J)",
              )}
              aria-label={l("AI 统筹", "AI Curate")}
            >
              <Sparkle
                size={13}
                weight={libraryAiOpen ? "fill" : "regular"}
                style={{ color: "var(--cut-accent-blue)" }}
              />
              <span className="hidden sm:inline">{l("AI 统筹", "AI Curate")}</span>
              {(appActivity.isBusy || appActivity.needsApproval) && (
                <span
                  className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                  style={{
                    background: appActivity.needsApproval
                      ? "var(--cut-accent-amber)"
                      : "var(--cut-accent-green)",
                  }}
                />
              )}
            </button>

            <button
              type="button"
              data-testid="library-copy-mcp-btn"
              onClick={() => void handleCopyMcpSnippet()}
              className="cut-btn-ghost h-8 px-2.5 text-[11.5px] hidden md:inline-flex items-center gap-1.5"
              title={l("复制 cut_app 应用级 MCP 配置", "Copy cut_app application MCP config")}
            >
              <Copy size={13} />
              <span>MCP</span>
            </button>

            <button
              type="button"
              data-testid="library-close-btn"
              onClick={onClose}
              className="cut-btn-ghost h-8 w-8 inline-flex items-center justify-center"
              aria-label={l("关闭", "Close")}
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* Mobile 3-Pane Responsive Tab Bar (< 768px) */}
        <div
          data-testid="library-mobile-tabs"
          className="md:hidden px-3 py-1.5 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="cut-segmented flex items-center gap-1">
            {(
              [
                { id: "folders" as const, label: l("目录", "Folders"), hasDot: false },
                { id: "items" as const, label: l(`素材 (${total})`, `Assets (${total})`), hasDot: false },
                {
                  id: "inspector" as const,
                  label: l("详情", "Inspect"),
                  hasDot: Boolean(selectedItemId),
                },
                {
                  id: "ai" as const,
                  label: l("AI 统筹", "AI"),
                  isAi: true,
                  hasDot: appActivity.isBusy || appActivity.needsApproval,
                },
              ] as const
            ).map((tab) => {
              const active = mobilePane === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-active={active ? "true" : "false"}
                  data-testid={`library-mobile-tab-${tab.id}`}
                  onClick={() => {
                    if (tab.id === "ai") setLibraryAiOpen(true);
                    setMobilePane(tab.id);
                  }}
                  className="cut-segmented-item flex-1 h-7 text-[11.5px] font-medium inline-flex items-center justify-center gap-1"
                >
                  {"isAi" in tab && tab.isAi && (
                    <Sparkle
                      size={11}
                      weight={active ? "fill" : "regular"}
                      style={{ color: "var(--cut-accent-blue)" }}
                    />
                  )}
                  <span>{tab.label}</span>
                  {tab.hasDot && (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: "var(--cut-accent-blue)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Collapsible Library Health & Curation Banner (hidden on mobile while AI tab is active to maximize thread height) */}
        {auditOpen && auditGaps && (
          <div
            data-testid="library-audit-banner"
            className={`px-4 py-2 text-[11.5px] ${
              mobilePane === "ai" ? "hidden md:flex" : "flex"
            } flex-wrap items-center justify-between gap-2 shrink-0`}
            style={{
              background: "var(--cut-bg)",
              borderBottom: "1px solid var(--cut-border)",
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium" style={{ color: "var(--cut-heading)" }}>
                {l("素材库巡检：", "Library Audit:")}
              </span>
              {managedRoot && (
                <button
                  type="button"
                  data-testid="library-audit-filter-uncategorized"
                  onClick={() => {
                    selectFolder(managedRoot.id, "__root__");
                    setMobilePane("items");
                  }}
                  className="px-2 py-0.5 rounded-full text-[11px] cut-mono transition-colors"
                  style={{
                    background:
                      auditGaps.uncategorizedManagedCount > 0
                        ? "var(--cut-accent-amber-light)"
                        : "var(--cut-surface2)",
                    border: `1px solid ${
                      auditGaps.uncategorizedManagedCount > 0
                        ? "var(--cut-accent-amber-border)"
                        : "var(--cut-border)"
                    }`,
                    color:
                      auditGaps.uncategorizedManagedCount > 0
                        ? "var(--cut-accent-amber)"
                        : "var(--cut-text-secondary)",
                  }}
                >
                  {l(
                    `未归类 ${auditGaps.uncategorizedManagedCount}`,
                    `Uncategorized ${auditGaps.uncategorizedManagedCount}`,
                  )}
                </button>
              )}
              <span
                className="px-2 py-0.5 rounded-full text-[11px] cut-mono"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {l(
                  `缺描述 ${auditGaps.missingDescriptionCount}`,
                  `No desc ${auditGaps.missingDescriptionCount}`,
                )}
              </span>
              <span
                className="px-2 py-0.5 rounded-full text-[11px] cut-mono"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {l(`无标签 ${auditGaps.untaggedCount}`, `Untagged ${auditGaps.untaggedCount}`)}
              </span>
              {auditGaps.duplicateGroupCount > 0 && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] cut-mono"
                  style={{
                    background: "var(--cut-accent-amber-light)",
                    border: "1px solid var(--cut-accent-amber-border)",
                    color: "var(--cut-accent-amber)",
                  }}
                >
                  {l(
                    `重复簇 ${auditGaps.duplicateGroupCount}`,
                    `Duplicates ${auditGaps.duplicateGroupCount}`,
                  )}
                </span>
              )}
              {auditGaps.missingOnDiskCount > 0 && (
                <span
                  className="px-2 py-0.5 rounded-full text-[11px] cut-mono"
                  style={{
                    background: "var(--cut-accent-red-light)",
                    border: "1px solid var(--cut-accent-red-border)",
                    color: "var(--cut-accent-red)",
                  }}
                >
                  {l(
                    `缺失 ${auditGaps.missingOnDiskCount}`,
                    `Missing ${auditGaps.missingOnDiskCount}`,
                  )}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="library-ai-curate-uncategorized"
                onClick={() =>
                  dispatchLibraryAiQuickAction(
                    l(
                      "#library-curate 请巡检全局资源库中未归类的托管素材，自动建立语义化分类文件夹并批量归档、补齐规范中文标题与标签。",
                      "#library-curate Audit uncategorized managed assets in the Global Library, create semantic folders, and batch archive with clean titles and tags.",
                    ),
                    { selectedIdsOverride: [] },
                  )
                }
                className="h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                style={{
                  background: "var(--cut-accent-blue-light)",
                  border: "1px solid var(--cut-accent-blue-border)",
                  color: "var(--cut-accent-blue)",
                }}
              >
                <Sparkle size={11} weight="fill" />
                <span>{l("AI 自动归类未归档", "AI Auto-Categorize")}</span>
              </button>
              <button
                type="button"
                data-testid="library-ai-enrich-descriptions"
                onClick={() =>
                  dispatchLibraryAiQuickAction(
                    l(
                      "#library-curate 请找出当前资源库中缺少画面描述或无标签的素材，批量补齐中文标题、画面描述与检索标签。",
                      "#library-curate Enrich assets missing descriptions or tags in the Global Library with descriptive titles, summaries, and tags.",
                    ),
                    { selectedIdsOverride: [] },
                  )
                }
                className="h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border-light)",
                  color: "var(--cut-heading)",
                }}
              >
                <Sparkle size={11} style={{ color: "var(--cut-accent-blue)" }} />
                <span>{l("AI 补全缺描述素材", "AI Enrich Descriptions")}</span>
              </button>
              <button
                type="button"
                data-testid="library-audit-start-batch"
                aria-pressed={batchMode}
                onClick={() => {
                  if (batchMode) {
                    setBatchMode(false);
                  } else {
                    setBatchMode(true);
                    setMobilePane("items");
                  }
                }}
                className="h-6 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1"
                style={{
                  background: batchMode ? "var(--cut-accent-amber-light)" : "var(--cut-surface2)",
                  border: `1px solid ${
                    batchMode ? "var(--cut-accent-amber-border)" : "var(--cut-border-light)"
                  }`,
                  color: batchMode ? "var(--cut-accent-amber)" : "var(--cut-heading)",
                }}
              >
                {batchMode
                  ? l(
                      `退出批量模式（已选 ${batchSelectedIds.length} 项）`,
                      `Exit Batch (${batchSelectedIds.length})`,
                    )
                  : l("进入批量整理", "Enter Batch Mode")}
              </button>
              <button
                type="button"
                data-testid="library-open-mcp-settings"
                onClick={() => {
                  onClose();
                  setSettingsOpen(true);
                }}
                className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-1"
              >
                <Plugs size={11} style={{ color: "var(--cut-accent-green)" }} />
                <span>{l("cut_app 外部接入", "cut_app MCP")}</span>
              </button>
            </div>
          </div>
        )}

        {/* Toast Bar */}
        {toast && (
          <div
            data-testid="library-toast"
            className="px-4 py-1.5 text-[11.5px] flex items-center justify-between shrink-0"
            style={{
              background: toast.isError
                ? "rgba(239, 68, 68, 0.14)"
                : "var(--cut-accent-green-light)",
              borderBottom: "1px solid var(--cut-border)",
              color: toast.isError ? "var(--cut-accent-red, #ef4444)" : "var(--cut-accent-green)",
            }}
          >
            <span>{toast.msg}</span>
            <button type="button" onClick={() => setToast(null)} className="opacity-70 hover:opacity-100">
              <X size={12} />
            </button>
          </div>
        )}

        {/* 3-Column Body + Optional Embedded AI Companion Sidebar */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <LibraryFolderSidebar
            onOpenMountDialog={() => setMountOpen(true)}
            onToast={showToast}
            mobileVisible={mobilePane === "folders"}
            onFolderSelectedMobile={() => setMobilePane("items")}
          />
          <LibraryItemGrid
            onToast={showToast}
            onQuickPick={mode !== "manage" && activeProjectId ? handleQuickPick : undefined}
            pickActionLabel={
              mode === "pick_reference"
                ? l("设为参考", "Set Ref")
                : mode === "pick_asset"
                  ? l("导入", "Import")
                  : null
            }
            onBatchAiOrganize={handleBatchAiOrganize}
            activeProjectId={activeProjectId}
            importTarget={mode === "pick_reference" ? "reference" : "asset"}
            onImportedToProject={onProjectAssetImported}
            mobileVisible={mobilePane === "items"}
            onItemSelectedMobile={() => setMobilePane("inspector")}
          />
          {(!libraryAiOpen || Boolean(selectedItemId) || mobilePane === "inspector") && (
            <LibraryInspectorPane
              activeProjectId={activeProjectId}
              onToast={showToast}
              onImportedToProject={onProjectAssetImported}
              onCloseModal={onClose}
              mobileVisible={mobilePane === "inspector"}
              onBackToGridMobile={() => setMobilePane("items")}
            />
          )}
          {libraryAiOpen && (
            <aside
              className={`${
                mobilePane === "ai" ? "flex w-full" : "hidden"
              } md:flex md:w-[360px] shrink-0 flex-col min-h-0 overflow-hidden`}
              style={{
                borderLeft: "1px solid var(--cut-border)",
                background: "var(--cut-surface)",
              }}
            >
              <AppProducerPane
                testId="library-ai-sidebar"
                showHeader
                headerTitle={l("总制片 AI · 资源库伴随统筹", "App Producer · Library Companion")}
                appViewContext={libraryAppViewContext}
                onOpenProject={
                  onOpenProject
                    ? (pid) => {
                        onClose();
                        onOpenProject(pid);
                      }
                    : undefined
                }
                onClose={() => {
                  setLibraryAiOpen(false);
                  if (mobilePane === "ai") setMobilePane("items");
                }}
              />
            </aside>
          )}
        </div>
      </div>

      <MountFolderDialog
        open={mountOpen}
        onClose={() => setMountOpen(false)}
        onMounted={({ rootName, added, foldersAdded }) => {
          void notifyMutated("root_mounted");
          showToast(
            l(
              `已挂载「${rootName}」：索引 ${added} 个素材、${foldersAdded} 个子目录`,
              `Mounted "${rootName}": indexed ${added} assets & ${foldersAdded} folders`,
            ),
          );
        }}
      />
    </div>
  );
}
