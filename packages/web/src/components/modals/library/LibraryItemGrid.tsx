import { useEffect, useRef, useState } from "react";
import {
  CUT_RESOURCES_MIME,
  type CutDraggedResource,
  type LibraryAssetKind,
  type LibraryImportTarget,
  type LibraryItemRecord,
} from "@cut/shared";
import { setGlobalResourceDragging } from "@cut/studio";
import {
  CheckSquare,
  FilmSlate,
  FilmStrip,
  Image,
  ListBullets,
  LockSimple,
  MagnifyingGlass,
  MusicNotes,
  Shapes,
  Sparkle,
  SpinnerGap,
  Square,
  SquaresFour,
  Tag,
  TextAa,
  UploadSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { api } from "../../../lib/api";
import { tryDesktopIngestDroppedFiles } from "../../../lib/desktopBridge";
import { describeSkippedUploads } from "../../../lib/uploadSummary";
import { isImeComposing, localizeServerError, useI18n } from "../../../lib/i18n";
import { useLibraryStore } from "../../../stores/libraryStore";
import { useProjectStore } from "../../../stores/projectStore";
import { formatFileSize } from "../../home/projectListUtils";

interface LibraryItemGridProps {
  onToast: (msg: string, isError?: boolean) => void;
  onQuickPick?: (item: LibraryItemRecord) => void;
  pickActionLabel?: string | null;
  onBatchAiOrganize?: (itemIds: string[]) => void;
  /** The open project, preselected as the batch import target. */
  activeProjectId?: string | null;
  importTarget?: LibraryImportTarget;
  onImportedToProject?: (projectRelativePath: string, target: LibraryImportTarget) => void;
  mobileVisible?: boolean;
  onItemSelectedMobile?: () => void;
}

const KIND_OPTIONS: Array<{ id: LibraryAssetKind | "all"; zh: string; en: string }> = [
  { id: "all", zh: "全部", en: "All" },
  { id: "video", zh: "视频", en: "Video" },
  { id: "reference", zh: "参考片", en: "Reference" },
  { id: "audio", zh: "音频", en: "Audio" },
  { id: "image", zh: "图片", en: "Image" },
  { id: "svg", zh: "SVG", en: "SVG" },
  { id: "font", zh: "字体", en: "Font" },
];

function formatLibraryKindLabel(
  kind: LibraryAssetKind,
  l: (zh: string, en: string) => string,
): string {
  const hit = KIND_OPTIONS.find((opt) => opt.id === kind);
  return hit ? l(hit.zh, hit.en.toUpperCase()) : kind.toUpperCase();
}

function formatDurationShort(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${sec.toFixed(1)}s`;
}

function KindGlyph({ kind, size = 16 }: { kind: LibraryAssetKind; size?: number }) {
  switch (kind) {
    case "video":
      return <FilmStrip size={size} style={{ color: "var(--cut-accent-blue)" }} />;
    case "reference":
      return <FilmSlate size={size} style={{ color: "var(--cut-accent-amber)" }} />;
    case "audio":
      return <MusicNotes size={size} style={{ color: "var(--cut-accent-green)" }} />;
    case "image":
      return <Image size={size} style={{ color: "var(--cut-accent-purple)" }} />;
    case "svg":
      return <Shapes size={size} style={{ color: "var(--cut-accent-purple)" }} />;
    case "font":
      return <TextAa size={size} style={{ color: "var(--cut-text-secondary)" }} />;
  }
}

export function LibraryItemGrid({
  onToast,
  onQuickPick,
  pickActionLabel,
  onBatchAiOrganize,
  activeProjectId = null,
  importTarget = "asset",
  onImportedToProject,
  mobileVisible = true,
  onItemSelectedMobile,
}: LibraryItemGridProps) {
  const { l, locale } = useI18n();
  const {
    roots,
    folders,
    items,
    total,
    availableTags,
    selectedRootId,
    selectedFolderId,
    selectedItemId,
    batchMode,
    batchSelectedIds,
    query,
    kindFilter,
    tagFilter,
    viewMode,
    loadingItems,
    setQuery,
    setKindFilter,
    setTagFilter,
    setViewMode,
    setBatchMode,
    toggleBatchItem,
    selectAllVisibleBatch,
    clearBatchSelection,
    loadItems,
    selectItem,
    notifyMutated,
  } = useLibraryStore();

  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [batchFolderId, setBatchFolderId] = useState<string>("__keep__");
  const [batchTagsInput, setBatchTagsInput] = useState("");
  const [batchBusy, setBatchBusy] = useState(false);
  const projects = useProjectStore((s) => s.projects);
  const [importProjectId, setImportProjectId] = useState<string>(activeProjectId ?? "");
  useEffect(() => setImportProjectId(activeProjectId ?? ""), [activeProjectId]);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevQueryRef = useRef<string>(query);

  useEffect(() => {
    if (prevQueryRef.current === query) return;
    prevQueryRef.current = query;
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => {
      void loadItems();
    }, 160);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [query, loadItems]);

  const activeRoot = selectedRootId ? roots.find((r) => r.id === selectedRootId) ?? null : null;
  const targetFolderForUpload =
    activeRoot?.readOnly || selectedFolderId === "__root__" ? null : selectedFolderId;
  const managedFolders = folders.filter((f) => !f.readOnly);

  const handleLibraryItemDragStart = (
    e: React.DragEvent<HTMLElement>,
    item: LibraryItemRecord,
  ) => {
    const selectedPool =
      batchMode && batchSelectedIds.includes(item.id)
        ? items.filter((it) => batchSelectedIds.includes(it.id))
        : [item];
    const payload: CutDraggedResource[] = selectedPool.map((it) => ({
      kind: "library",
      path: it.id,
      label: it.title,
      detail: it.folderPath || it.filename,
    }));
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", selectedPool.map((it) => `@${it.id}`).join(" "));
    setGlobalResourceDragging(true);
  };

  const handleApplyBatchOrganize = async () => {
    if (batchSelectedIds.length === 0) return;
    const addTags = batchTagsInput
      .split(/[,，\n]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const hasFolderChange = batchFolderId !== "__keep__";
    if (!hasFolderChange && addTags.length === 0) {
      onToast(
        l("请选择目标文件夹或输入要批量添加的标签", "Choose a target folder or enter tags to add"),
        true,
      );
      return;
    }

    setBatchBusy(true);
    try {
      const res = await api.batchOrganizeLibraryItems({
        itemIds: batchSelectedIds,
        ...(hasFolderChange
          ? { folderId: batchFolderId === "__root__" ? null : batchFolderId }
          : {}),
        ...(addTags.length > 0 ? { addTags } : {}),
      });
      setBatchTagsInput("");
      setBatchFolderId("__keep__");
      setBatchMode(false);
      await notifyMutated("items_batch_organized");
      const skipSuffix =
        res.skipped.length > 0
          ? l(`（${res.skipped.length} 项只读跳过移动）`, ` (${res.skipped.length} RO skipped move)`)
          : "";
      onToast(
        l(
          `已批量整理 ${res.updatedCount} 项素材${skipSuffix}`,
          `Batch organized ${res.updatedCount} asset(s)${skipSuffix}`,
        ),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchImport = async () => {
    const project = projects.find((p) => p.id === importProjectId);
    if (!project || batchSelectedIds.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await api.importLibraryItemsToProject({
        itemIds: batchSelectedIds,
        projectId: project.id,
        target: importTarget,
      });
      if (res.imported.length > 0) {
        await notifyMutated("item_imported");
        if (project.id === activeProjectId) {
          onImportedToProject?.(res.imported[0]!.projectRelativePath, importTarget);
        }
      }
      const firstFailure = res.failed[0];
      if (!firstFailure) {
        setBatchMode(false);
        onToast(
          l(
            `已把 ${res.imported.length} 项素材链接到「${project.name}」`,
            `Linked ${res.imported.length} asset(s) into "${project.name}"`,
          ),
        );
        return;
      }
      // Keep only the failed items selected, so a retry doesn't import the others twice
      const failedIds = new Set(res.failed.map((f) => f.itemId));
      for (const id of batchSelectedIds) if (!failedIds.has(id)) toggleBatchItem(id);
      const name = items.find((it) => it.id === firstFailure.itemId)?.title ?? firstFailure.itemId;
      onToast(
        l(
          `已链接 ${res.imported.length} 项，${res.failed.length} 项失败：${name}（${localizeServerError(firstFailure.error, locale)}）`,
          `Linked ${res.imported.length}, ${res.failed.length} failed: ${name} (${firstFailure.error})`,
        ),
        true,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    setUploading(true);
    try {
      const desktopIngest = await tryDesktopIngestDroppedFiles(files, {
        scope: "library",
        folderId: targetFolderForUpload,
      });
      if (desktopIngest) {
        if (!desktopIngest.ok) {
          onToast(desktopIngest.error || l("导入失败", "Ingest failed"), true);
          return;
        }
        await notifyMutated("item_created");
        onToast(
          l(
            `已导入 ${desktopIngest.uploadedCount} 个素材到全局库`,
            `Imported ${desktopIngest.uploadedCount} item(s) to Global Library`,
          ) + describeSkippedUploads(desktopIngest.skipped, locale),
        );
        return;
      }

      const res = await api.uploadLibraryFiles({
        files,
        folderId: targetFolderForUpload,
      });
      await notifyMutated("item_created");
      if (res.items.length > 0) {
        void selectItem(res.items[0]!.id);
      }
      onToast(
        l(
          `已上传 ${res.items.length} 个素材到全局库`,
          `Uploaded ${res.items.length} item(s) to Global Library`,
        ) + describeSkippedUploads(res.skipped, locale),
        res.items.length === 0,
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className={`${
        mobileVisible ? "flex" : "hidden"
      } md:flex flex-1 min-w-0 flex-col min-h-0 relative`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragActive(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer.files.length > 0) {
          void handleUploadFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* Search + Kind Filter + View Toggle */}
      <div
        className="px-3.5 py-2.5 space-y-2 shrink-0"
        style={{ borderBottom: "1px solid var(--cut-border)" }}
      >
        <div className="flex items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <MagnifyingGlass
              size={14}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--cut-text-tertiary)" }}
            />
            <input
              type="text"
              data-testid="library-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={l(
                "搜索标题、描述、标签、文件名或文件夹描述（支持中英文）…",
                "Search title, description, tags, filename, or folder description…",
              )}
              className="cut-input w-full h-8 pl-8 pr-7 text-[12px]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 opacity-70 hover:opacity-100"
                aria-label={l("清空搜索", "Clear search")}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="cut-segmented inline-flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              data-active={viewMode === "grid" ? "true" : "false"}
              onClick={() => setViewMode("grid")}
              className="cut-segmented-item h-6 w-6 inline-flex items-center justify-center"
              title={l("网格视图", "Grid view")}
              aria-label={l("网格视图", "Grid view")}
            >
              <SquaresFour size={13} />
            </button>
            <button
              type="button"
              data-active={viewMode === "list" ? "true" : "false"}
              onClick={() => setViewMode("list")}
              className="cut-segmented-item h-6 w-6 inline-flex items-center justify-center"
              title={l("列表视图", "List view")}
              aria-label={l("列表视图", "List view")}
            >
              <ListBullets size={13} />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {KIND_OPTIONS.map((opt) => {
            const active = kindFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setKindFilter(opt.id)}
                className="px-2 py-0.5 rounded-full text-[11px] font-medium transition-colors"
                style={{
                  background: active ? "var(--cut-accent-blue-light)" : "var(--cut-bg)",
                  border: `1px solid ${active ? "var(--cut-accent-blue-border)" : "var(--cut-border)"}`,
                  color: active ? "var(--cut-accent-blue)" : "var(--cut-text-secondary)",
                }}
              >
                {l(opt.zh, opt.en)}
              </button>
            );
          })}

          {availableTags.slice(0, 8).map((t) => {
            const active = tagFilter?.toLowerCase() === t.tag.toLowerCase();
            return (
              <button
                key={t.tag}
                type="button"
                onClick={() => setTagFilter(active ? null : t.tag)}
                className="px-2 py-0.5 rounded-full text-[10.5px] inline-flex items-center gap-1 transition-colors"
                style={{
                  background: active ? "var(--cut-accent-green-light)" : "transparent",
                  border: `1px solid ${active ? "var(--cut-accent-green-border)" : "var(--cut-border)"}`,
                  color: active ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                }}
              >
                <Tag size={10} />
                <span>{t.tag}</span>
              </button>
            );
          })}

          <div className="ml-auto flex items-center gap-1.5">
            {items.length > 0 && (
              <button
                type="button"
                data-testid="library-grid-batch-btn"
                aria-pressed={batchMode}
                onClick={() => setBatchMode(!batchMode)}
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1"
                style={{
                  background: batchMode ? "var(--cut-accent-amber-light)" : "transparent",
                  border: `1px solid ${
                    batchMode ? "var(--cut-accent-amber-border)" : "var(--cut-border)"
                  }`,
                  color: batchMode ? "var(--cut-accent-amber)" : "var(--cut-text-secondary)",
                }}
              >
                {batchMode ? (
                  <CheckSquare size={11} weight="fill" />
                ) : (
                  <Square size={11} />
                )}
                <span>
                  {batchMode
                    ? l(`多选已开启 (${batchSelectedIds.length})`, `Selecting (${batchSelectedIds.length})`)
                    : l("多选整理", "Multi-select")}
                </span>
              </button>
            )}
            <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
              {l(`共 ${total} 项`, `${total} items`)}
            </span>
          </div>
        </div>

        {batchMode && (
          <div
            data-testid="library-batch-bar"
            className="pt-1.5 flex flex-wrap items-center gap-1.5"
            style={{ borderTop: "1px dashed var(--cut-border)" }}
          >
            <span
              className="text-[11px] font-medium cut-mono px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-accent-amber-light)",
                color: "var(--cut-accent-amber)",
              }}
            >
              {l(`已选 ${batchSelectedIds.length} 项`, `${batchSelectedIds.length} selected`)}
            </span>
            <button
              type="button"
              data-testid="library-batch-select-all"
              onClick={selectAllVisibleBatch}
              className="cut-btn-ghost h-6 px-2 text-[11px]"
            >
              {l("全选当前", "Select all")}
            </button>
            {batchSelectedIds.length > 0 && (
              <button
                type="button"
                onClick={clearBatchSelection}
                className="cut-btn-ghost h-6 px-2 text-[11px]"
              >
                {l("清空", "Clear")}
              </button>
            )}
            {projects.length > 0 && (
              <div className="inline-flex items-center gap-1">
                <select
                  data-testid="library-batch-project-select"
                  aria-label={l("目标项目", "Target project")}
                  value={importProjectId}
                  onChange={(e) => setImportProjectId(e.target.value)}
                  className="cut-input h-7 px-2 text-[11px] max-w-[160px]"
                >
                  <option value="">{l("选择目标项目…", "Choose project…")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="library-batch-import-btn"
                  disabled={batchSelectedIds.length === 0 || !importProjectId || batchBusy}
                  onClick={() => void handleBatchImport()}
                  className="cut-btn-primary h-7 px-2.5 text-[11px] whitespace-nowrap"
                  title={l(
                    "硬链接到项目，不占额外空间；跨磁盘时自动改为复制",
                    "Hard-links into the project without using disk space; copies when on another disk",
                  )}
                >
                  {importTarget === "reference"
                    ? l("设为项目参考", "Add as references")
                    : l("导入项目", "Import to project")}
                </button>
              </div>
            )}
            <select
              data-testid="library-batch-folder-select"
              value={batchFolderId}
              onChange={(e) => setBatchFolderId(e.target.value)}
              className="cut-input h-7 px-2 text-[11px] max-w-[160px]"
            >
              <option value="__keep__">{l("保持原文件夹…", "Keep folder…")}</option>
              <option value="__root__">{l("移至托管根目录", "Move to Managed Root")}</option>
              {managedFolders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.relativePath}
                </option>
              ))}
            </select>
            <input
              type="text"
              data-testid="library-batch-tags-input"
              value={batchTagsInput}
              onChange={(e) => setBatchTagsInput(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") void handleApplyBatchOrganize();
              }}
              placeholder={l("批量追加标签（逗号分隔）", "Add tags (comma-separated)")}
              className="cut-input h-7 px-2 text-[11px] flex-1 min-w-[130px]"
            />
            <button
              type="button"
              data-testid="library-batch-apply-btn"
              disabled={batchSelectedIds.length === 0 || batchBusy}
              onClick={() => void handleApplyBatchOrganize()}
              className="cut-btn-primary h-7 px-2.5 text-[11px]"
            >
              {batchBusy ? l("整理中…", "Applying…") : l("应用整理", "Apply")}
            </button>
            {onBatchAiOrganize && (
              <button
                type="button"
                data-testid="library-batch-ai-organize-btn"
                disabled={batchSelectedIds.length === 0}
                onClick={() => onBatchAiOrganize(batchSelectedIds)}
                className="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-45"
                style={{
                  background: "var(--cut-accent-blue-light)",
                  border: "1px solid var(--cut-accent-blue-border)",
                  color: "var(--cut-accent-blue)",
                }}
                title={l(
                  "展开 AI 伴随侧栏，自动分类选中素材并补齐中文标题、描述与标签",
                  "Open AI Companion to categorize & enrich selected assets",
                )}
              >
                <Sparkle size={11} weight="fill" />
                <span>
                  {l(
                    `AI 智能整理选中项 (${batchSelectedIds.length})`,
                    `AI Curate Selected (${batchSelectedIds.length})`,
                  )}
                </span>
              </button>
            )}
            <button
              type="button"
              data-testid="library-batch-close-btn"
              onClick={() => setBatchMode(false)}
              className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
              aria-label={l("退出批量整理", "Exit batch mode")}
              title={l("退出批量整理", "Exit batch mode")}
            >
              <X size={12} />
            </button>
          </div>
        )}
      </div>

      {/* Items Viewport */}
      <div className="flex-1 overflow-y-auto p-3.5 min-h-0" aria-busy={loadingItems || uploading}>
        {/* A refresh keeps the current cards: removing them loses the scroll position and clicks */}
        {uploading && items.length > 0 && (
          <div
            role="status"
            className="mb-2.5 flex items-center gap-2 text-[11.5px]"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <SpinnerGap size={13} className="animate-spin" />
            <span>{l("正在上传并解析素材…", "Uploading & probing assets…")}</span>
          </div>
        )}
        {(loadingItems || uploading) && items.length === 0 ? (
          <div className="h-44 flex items-center justify-center gap-2 text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
            <SpinnerGap size={16} className="animate-spin" />
            <span>{uploading ? l("正在上传并解析素材…", "Uploading & probing assets…") : l("正在检索全局库…", "Loading library…")}</span>
          </div>
        ) : items.length === 0 ? (
          <div
            className="h-56 rounded-xl flex flex-col items-center justify-center gap-2.5 text-center px-6"
            style={{
              background: "var(--cut-bg)",
              border: "1px dashed var(--cut-border-light)",
            }}
          >
            <UploadSimple size={24} style={{ color: "var(--cut-text-tertiary)" }} />
            <div className="text-[13px] font-medium" style={{ color: "var(--cut-heading)" }}>
              {query || tagFilter || kindFilter !== "all"
                ? l("没有匹配的全局资源", "No matching global assets")
                : l("当前目录暂无素材", "No assets in this folder yet")}
            </div>
            <p className="text-[11.5px] max-w-[360px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "直接拖拽视频、音频、图片、SVG 或字体文件到这里上传，或点击左下角「挂载本地目录」零拷贝索引已有素材盘。",
                "Drag video, audio, image, SVG, or font files here to upload, or mount a local directory from the sidebar without copying.",
              )}
            </p>
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5">
            {items.map((item) => {
              const selected = selectedItemId === item.id;
              const batchChecked = batchSelectedIds.includes(item.id);
              const isVisual =
                item.kind === "video" ||
                item.kind === "reference" ||
                item.kind === "image" ||
                item.kind === "svg";
              return (
                <div
                  key={item.id}
                  data-testid={`library-item-card-${item.id}`}
                  draggable
                  onDragStart={(e) => handleLibraryItemDragStart(e, item)}
                  onDragEnd={() => setGlobalResourceDragging(false)}
                  onClick={() => {
                    if (batchMode) {
                      toggleBatchItem(item.id);
                      return;
                    }
                    void selectItem(item.id);
                    onItemSelectedMobile?.();
                  }}
                  onDoubleClick={() => {
                    if (onQuickPick) onQuickPick(item);
                  }}
                  className="group rounded-lg overflow-hidden cursor-pointer transition-all flex flex-col"
                  style={{
                    background: "var(--cut-bg)",
                    border: `1px solid ${
                      batchChecked
                        ? "var(--cut-accent-amber)"
                        : selected
                          ? "var(--cut-accent-blue)"
                          : "var(--cut-border)"
                    }`,
                    boxShadow: batchChecked
                      ? "0 0 0 1px var(--cut-accent-amber)"
                      : selected
                        ? "0 0 0 1px var(--cut-accent-blue)"
                        : "none",
                  }}
                >
                  <div
                    className="relative aspect-[16/10] w-full flex items-center justify-center overflow-hidden"
                    style={{ background: "var(--cut-surface2)" }}
                  >
                    {batchMode && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleBatchItem(item.id);
                        }}
                        className="absolute top-1.5 right-1.5 z-10 w-5 h-5 rounded flex items-center justify-center"
                        style={{
                          background: batchChecked
                            ? "var(--cut-accent-amber)"
                            : "rgba(15, 16, 20, 0.72)",
                          color: batchChecked ? "#111" : "#fff",
                        }}
                        aria-label={l("勾选素材", "Select asset")}
                      >
                        {batchChecked ? <CheckSquare size={13} weight="fill" /> : <Square size={13} />}
                      </button>
                    )}
                    {isVisual && item.status === "ready" ? (
                      <img
                        src={item.kind === "svg" ? item.streamUrl : item.thumbnailUrl}
                        alt={item.title}
                        loading="lazy"
                        className="w-full h-full object-contain"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 opacity-80">
                        <KindGlyph kind={item.kind} size={26} />
                        <span className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                          {formatLibraryKindLabel(item.kind, l)}
                        </span>
                      </div>
                    )}

                    <div className="absolute top-1.5 left-1.5 flex items-center gap-1">
                      <span
                        className="px-1.5 py-0.5 rounded text-[9.5px] font-medium"
                        style={{
                          background: "rgba(15, 16, 20, 0.78)",
                          color: "#e8e8ec",
                        }}
                      >
                        {formatLibraryKindLabel(item.kind, l)}
                      </span>
                      {item.readOnly && (
                        <span
                          className="p-0.5 rounded"
                          style={{ background: "rgba(15, 16, 20, 0.78)", color: "#e8c47a" }}
                          title={l("只读外部挂载", "Read-only mounted asset")}
                        >
                          <LockSimple size={10} />
                        </span>
                      )}
                    </div>

                    {item.duration && (
                      <span
                        className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded text-[10px] cut-mono"
                        style={{ background: "rgba(15, 16, 20, 0.82)", color: "#f3f4f6" }}
                      >
                        {formatDurationShort(item.duration)}
                      </span>
                    )}

                    {item.status === "missing" && (
                      <span
                        className="absolute inset-x-0 bottom-0 px-2 py-1 text-[10px] flex items-center gap-1"
                        style={{ background: "rgba(220, 38, 38, 0.88)", color: "#fff" }}
                      >
                        <WarningCircle size={11} />
                        {l("源文件缺失", "Missing on disk")}
                      </span>
                    )}
                  </div>

                  <div className="p-2 space-y-1 flex-1 flex flex-col">
                    <div className="text-[12px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                      {item.title}
                    </div>
                    {item.description ? (
                      <p
                        className="text-[11px] line-clamp-2 leading-snug"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {item.description}
                      </p>
                    ) : (
                      <p className="text-[10.5px] truncate" style={{ color: "var(--cut-text-tertiary)" }}>
                        {item.folderPath || item.rootName || item.filename}
                      </p>
                    )}
                    <div
                      className="pt-1 mt-auto flex items-center justify-between gap-1.5 text-[10px] cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      <span className="shrink-0">
                        {item.width && item.height ? `${item.width}×${item.height}` : formatFileSize(item.fileSize)}
                      </span>
                      {onQuickPick && pickActionLabel ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onQuickPick(item);
                          }}
                          className="px-1.5 py-0.5 rounded text-[10.5px] font-sans font-medium shrink-0"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            color: "var(--cut-accent-green)",
                            border: "1px solid var(--cut-accent-green-border)",
                          }}
                        >
                          {pickActionLabel}
                        </button>
                      ) : (
                        item.tags.length > 0 && (
                          <div
                            data-testid="library-card-tags"
                            title={item.tags.map((t) => `#${t}`).join(" ")}
                            className="ml-auto min-w-0 flex items-center gap-1 overflow-hidden"
                          >
                            <span
                              className="min-w-0 px-1.5 py-px rounded text-[10px] truncate max-w-[66px]"
                              style={{
                                background: "var(--cut-surface2)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-secondary)",
                              }}
                            >
                              #{item.tags[0]}
                            </span>
                            {item.tags[1] && (
                              <span
                                className="hidden sm:inline-block min-w-0 px-1.5 py-px rounded text-[10px] truncate max-w-[66px]"
                                style={{
                                  background: "var(--cut-surface2)",
                                  border: "1px solid var(--cut-border)",
                                  color: "var(--cut-text-secondary)",
                                }}
                              >
                                #{item.tags[1]}
                              </span>
                            )}
                            {item.tags.length > 2 && (
                              <span
                                data-testid="library-card-tag-overflow"
                                className="hidden sm:inline-flex px-1 py-px rounded text-[9.5px] font-medium shrink-0"
                                style={{
                                  background: "var(--cut-accent-green-light)",
                                  border: "1px solid var(--cut-accent-green-border)",
                                  color: "var(--cut-accent-green)",
                                }}
                              >
                                +{item.tags.length - 2}
                              </span>
                            )}
                            {item.tags.length > 1 && (
                              <span
                                className="sm:hidden inline-flex px-1 py-px rounded text-[9.5px] font-medium shrink-0"
                                style={{
                                  background: "var(--cut-accent-green-light)",
                                  border: "1px solid var(--cut-accent-green-border)",
                                  color: "var(--cut-accent-green)",
                                }}
                              >
                                +{item.tags.length - 1}
                              </span>
                            )}
                          </div>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-1">
            {items.map((item) => {
              const selected = selectedItemId === item.id;
              const batchChecked = batchSelectedIds.includes(item.id);
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) => handleLibraryItemDragStart(e, item)}
                  onDragEnd={() => setGlobalResourceDragging(false)}
                  onClick={() => {
                    if (batchMode) {
                      toggleBatchItem(item.id);
                      return;
                    }
                    void selectItem(item.id);
                    onItemSelectedMobile?.();
                  }}
                  onDoubleClick={() => {
                    if (onQuickPick) onQuickPick(item);
                  }}
                  className="px-2.5 py-2 rounded-lg flex items-center gap-2.5 cursor-pointer transition-colors"
                  style={{
                    background: batchChecked
                      ? "var(--cut-accent-amber-light)"
                      : selected
                        ? "var(--cut-accent-blue-light)"
                        : "var(--cut-bg)",
                    border: `1px solid ${
                      batchChecked
                        ? "var(--cut-accent-amber-border)"
                        : selected
                          ? "var(--cut-accent-blue-border)"
                          : "var(--cut-border)"
                    }`,
                  }}
                >
                  {batchMode &&
                    (batchChecked ? (
                      <CheckSquare
                        size={14}
                        weight="fill"
                        className="shrink-0"
                        style={{ color: "var(--cut-accent-amber)" }}
                      />
                    ) : (
                      <Square size={14} className="shrink-0" style={{ color: "var(--cut-text-tertiary)" }} />
                    ))}
                  <KindGlyph kind={item.kind} size={16} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                        {item.title}
                      </span>
                      {item.readOnly && <LockSimple size={10} style={{ color: "var(--cut-accent-amber)" }} />}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: "var(--cut-text-secondary)" }}>
                      {item.description || item.relativePath}
                    </div>
                  </div>
                  {item.tags.length > 0 && (
                    <div
                      title={item.tags.map((t) => `#${t}`).join(" ")}
                      className="flex items-center gap-1 shrink-0 cut-mono text-[10px]"
                    >
                      <span
                        className="px-1.5 py-px rounded truncate max-w-[68px] sm:max-w-[76px]"
                        style={{
                          background: "var(--cut-surface2)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        #{item.tags[0]}
                      </span>
                      {item.tags[1] && (
                        <span
                          className="hidden sm:inline-block px-1.5 py-px rounded truncate max-w-[76px]"
                          style={{
                            background: "var(--cut-surface2)",
                            border: "1px solid var(--cut-border)",
                            color: "var(--cut-text-secondary)",
                          }}
                        >
                          #{item.tags[1]}
                        </span>
                      )}
                      {item.tags.length > 2 && (
                        <span
                          className="hidden sm:inline-flex px-1 py-px rounded text-[9.5px] font-medium"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          +{item.tags.length - 2}
                        </span>
                      )}
                      {item.tags.length > 1 && (
                        <span
                          className="sm:hidden inline-flex px-1 py-px rounded text-[9.5px] font-medium"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          +{item.tags.length - 1}
                        </span>
                      )}
                    </div>
                  )}
                  <span className="text-[10.5px] cut-mono shrink-0" style={{ color: "var(--cut-text-tertiary)" }}>
                    {formatDurationShort(item.duration) || formatFileSize(item.fileSize)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Dropzone Overlay */}
      {dragActive && (
        <div
          className="absolute inset-2 z-20 rounded-xl flex flex-col items-center justify-center gap-2 pointer-events-none"
          style={{
            background: "rgba(18, 22, 28, 0.86)",
            border: "2px dashed var(--cut-accent-green)",
            color: "#fff",
          }}
        >
          <UploadSimple size={28} style={{ color: "var(--cut-accent-green)" }} />
          <div className="text-[13px] font-semibold">
            {l("释放文件即可上传至全局托管库", "Drop files to upload into Global Library")}
          </div>
        </div>
      )}
    </div>
  );
}
