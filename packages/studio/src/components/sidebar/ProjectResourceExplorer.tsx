import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  At,
  Books,
  CaretDown,
  CaretRight,
  Code,
  FilmSlate,
  Folder,
  FolderOpen,
  ListBullets,
  LockSimple,
  MagnifyingGlass,
  SquaresFour,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { studioText, useStudioLocale } from "../../i18n/studioLocale";
import { useDockLayoutStore } from "../dock/dockLayoutStore";
import { useAssetPreviewStore } from "../../utils/assetPreviewStore";
import { useResourceRevealStore } from "../../utils/resourceRevealStore";
import {
  buildFlattenedExplorerTree,
  classifyPathFallback,
  isMediaCategory,
  matchesExplorerFilter,
  toExplorerDragItem,
  type ExplorerDragItem,
  type ExplorerFilterGroup,
  type ExplorerResourceItem,
} from "./resourceExplorerHelpers";
import { ResourceExplorerGridCard, ResourceExplorerTreeItemRow } from "./ResourceExplorerRow";

export interface ProjectResourceExplorerProps {
  projectId: string;
  assets: string[];
  fileTree: string[];
  /** Optional rich resource metadata supplied by the Cut host (`GET /api/cut/projects/:id/resources`). */
  hostResources?: ExplorerResourceItem[];
  projectWritable?: boolean;
  onImport: (files: FileList, dir?: string) => Promise<void>;
  onDelete?: (path: string) => void;
  onSelectFile: (path: string) => void;
  onSelectComposition?: (path: string) => void;
  onAddAssetToTimeline?: (path: string) => void;
  onOpenGlobalLibrary?: () => void;
  onSaveToGlobalLibrary?: (path: string) => void;
  onMentionResource?: (item: ExplorerDragItem) => void;
  onSetReference?: (path: string) => void;
}

const FILTER_TABS: Array<{ id: ExplorerFilterGroup; en: string; zh: string }> = [
  { id: "all", en: "All", zh: "全部" },
  { id: "media", en: "Media", zh: "媒体" },
  { id: "composition", en: "Comps", zh: "合成" },
  { id: "code", en: "Code", zh: "代码" },
  { id: "reference", en: "Refs", zh: "参考" },
  { id: "render", en: "Renders", zh: "导出" },
];

export const ProjectResourceExplorer = memo(function ProjectResourceExplorer({
  projectId,
  assets,
  fileTree,
  hostResources,
  projectWritable = true,
  onImport,
  onDelete,
  onSelectFile,
  onSelectComposition,
  onAddAssetToTimeline,
  onOpenGlobalLibrary,
  onSaveToGlobalLibrary,
  onMentionResource,
  onSetReference,
}: ProjectResourceExplorerProps) {
  useStudioLocale();
  const [viewMode, setViewMode] = useState<"grid" | "tree">("grid");
  const [filterGroup, setFilterGroup] = useState<ExplorerFilterGroup>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [selectedItem, setSelectedItem] = useState<ExplorerResourceItem | null>(null);
  const [highlightedPath, setHighlightedPath] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const revealRequest = useResourceRevealStore((s) => s.current);

  const allItems = useMemo<ExplorerResourceItem[]>(() => {
    if (hostResources && hostResources.length > 0) {
      return hostResources;
    }
    const merged = new Set<string>([...assets, ...fileTree]);
    const list: ExplorerResourceItem[] = [];
    for (const p of merged) {
      const clean = p.replace(/\\/g, "/").replace(/^\/+/, "");
      if (!clean) continue;
      const slash = clean.lastIndexOf("/");
      const name = slash >= 0 ? clean.slice(slash + 1) : clean;
      const dir = slash >= 0 ? clean.slice(0, slash) : "";
      const dot = name.lastIndexOf(".");
      const ext = dot >= 0 ? name.slice(dot).toLowerCase() : "";
      list.push({
        path: clean,
        name,
        dir,
        ext,
        category: classifyPathFallback(clean),
        size: 0,
        mtimeMs: 0,
        referenceIds: [],
      });
    }
    return list.sort((a, b) => a.path.localeCompare(b.path));
  }, [hostResources, assets, fileTree]);

  const filteredItems = useMemo(
    () => allItems.filter((item) => matchesExplorerFilter(item, filterGroup, searchQuery)),
    [allItems, filterGroup, searchQuery],
  );

  const treeRows = useMemo(
    () => buildFlattenedExplorerTree(filteredItems, collapsedDirs),
    [filteredItems, collapsedDirs],
  );

  const gridPairs = useMemo(() => {
    const pairs: ExplorerResourceItem[][] = [];
    for (let i = 0; i < filteredItems.length; i += 2) {
      pairs.push(filteredItems.slice(i, i + 2));
    }
    return pairs;
  }, [filteredItems]);

  const useVirtualTree = viewMode === "tree" && treeRows.length >= 60;
  const useVirtualGrid = viewMode === "grid" && filteredItems.length >= 60;

  const treeVirtualizer = useVirtualizer({
    count: useVirtualTree ? treeRows.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 28,
    overscan: 8,
  });

  const gridVirtualizer = useVirtualizer({
    count: useVirtualGrid ? gridPairs.length : 0,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 126,
    overscan: 4,
  });

  // React to external reveal requests (from Agent file links / Turn Diff / Deep Links)
  useEffect(() => {
    if (!revealRequest) return;
    const targetPath = revealRequest.path;
    const matched = allItems.find((i) => i.path === targetPath) ?? null;

    // Clear restrictive filters so the revealed target is always visible
    setSearchQuery("");
    setFilterGroup("all");

    if (matched && !isMediaCategory(matched.category) && matched.category !== "render") {
      setViewMode("tree");
    }

    // Expand every ancestor folder of targetPath
    const segments = targetPath.split("/");
    if (segments.length > 1) {
      setCollapsedDirs((prev) => {
        const next = new Set(prev);
        let acc = "";
        for (let i = 0; i < segments.length - 1; i++) {
          acc = acc ? `${acc}/${segments[i]}` : segments[i]!;
          next.delete(acc);
        }
        return next;
      });
    }

    setHighlightedPath(targetPath);
    if (matched) setSelectedItem(matched);

    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      setHighlightedPath(null);
    }, 2400);

    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(
        `[data-explorer-path="${CSS.escape(targetPath)}"]`,
      );
      if (el) {
        const elTop = el.offsetTop;
        const elBottom = elTop + el.offsetHeight;
        if (elTop < container.scrollTop || elBottom > container.scrollTop + container.clientHeight) {
          container.scrollTop = Math.max(0, elTop - container.clientHeight / 3);
        }
      }
    });
  }, [revealRequest?.nonce]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const handleOpenItem = useCallback(
    (item: ExplorerResourceItem) => {
      setSelectedItem(item);
      if (isMediaCategory(item.category) || item.category === "render") {
        useAssetPreviewStore.getState().setPreviewAsset(item.path, projectId);
        return;
      }
      if (item.category === "composition" && onSelectComposition) {
        onSelectComposition(item.path);
        return;
      }
      onSelectFile(item.path);
      useDockLayoutStore.getState().activatePanel("code");
    },
    [projectId, onSelectComposition, onSelectFile],
  );

  const itemActions = useMemo(
    () => ({
      onOpen: handleOpenItem,
      onAddToTimeline: onAddAssetToTimeline,
      onMention: onMentionResource,
      onSetReference,
      onSaveToLibrary: onSaveToGlobalLibrary,
      onDelete: projectWritable ? onDelete : undefined,
    }),
    [
      handleOpenItem,
      onAddAssetToTimeline,
      onMentionResource,
      onSetReference,
      onSaveToGlobalLibrary,
      projectWritable,
      onDelete,
    ],
  );

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  return (
    <div
      data-studio-resource-explorer="true"
      className={`flex flex-col h-full min-h-0 bg-bg-0 ${
        dragOver ? "ring-1 ring-inset ring-accent-ink" : ""
      }`}
      onDragOver={(e) => {
        if (!projectWritable) return;
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        setDragOver(false);
        if (!projectWritable) return;
        if (e.dataTransfer.files.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          void onImport(e.dataTransfer.files, "assets");
        }
      }}
    >
      {/* Header Toolbar */}
      <div className="px-2 py-1.5 border-b border-border space-y-1.5 shrink-0">
        <div className="flex items-center gap-1">
          <div className="relative flex-1 min-w-0">
            <MagnifyingGlass
              size={11}
              className="absolute left-2 top-1/2 -translate-y-1/2 text-neutral-500 pointer-events-none"
            />
            <input
              type="text"
              data-testid="project-explorer-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={studioText("Search project files…", "搜索本项目素材与文件…")}
              className="w-full h-6 pl-6 pr-5 text-[11px] rounded-xs bg-input text-text-0 placeholder:text-neutral-500 border border-border outline-hidden focus:border-accent-ink"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-text-0"
              >
                <X size={10} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setViewMode((m) => (m === "grid" ? "tree" : "grid"))}
            className="h-6 w-6 rounded-xs bg-surface hover:bg-hover border border-border inline-flex items-center justify-center text-text-2 shrink-0"
            title={
              viewMode === "grid"
                ? studioText("Switch to Project Tree", "切换为项目文件树")
                : studioText("Switch to Media Grid", "切换为媒体网格")
            }
          >
            {viewMode === "grid" ? <ListBullets size={12} /> : <SquaresFour size={12} />}
          </button>

          {onOpenGlobalLibrary && (
            <button
              type="button"
              data-testid="explorer-import-from-library-btn"
              onClick={onOpenGlobalLibrary}
              className="h-6 w-6 rounded-xs bg-surface hover:bg-hover border border-border inline-flex items-center justify-center text-accent-ink shrink-0"
              title={studioText("Import from Global Library", "从全局资源库引入")}
            >
              <Books size={12} />
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                void onImport(e.target.files, "assets");
              }
              e.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            disabled={!projectWritable}
            onClick={() => fileInputRef.current?.click()}
            className="h-6 w-6 rounded-xs bg-surface hover:bg-hover border border-border inline-flex items-center justify-center text-text-2 disabled:opacity-40 shrink-0"
            title={
              projectWritable
                ? studioText("Upload into assets/", "上传素材到 assets/")
                : studioText("Read-only project directory", "只读目录，无法写入素材")
            }
          >
            <UploadSimple size={12} />
          </button>
        </div>

        {/* Category Pills + Read-only Badge */}
        <div className="flex items-center gap-1 flex-wrap">
          {FILTER_TABS.map((tab) => {
            const active = filterGroup === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterGroup(tab.id)}
                className={`px-1.5 py-0.5 rounded-xs text-[10px] transition-colors ${
                  active
                    ? "bg-accent/10 text-accent-ink border border-accent-ink"
                    : "bg-surface text-text-2 hover:text-text-0 border border-border"
                }`}
              >
                {studioText(tab.en, tab.zh)}
              </button>
            );
          })}
          {!projectWritable && (
            <span
              data-testid="explorer-readonly-badge"
              className="ml-auto inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs text-[9.5px] bg-raised text-neutral-500 border border-border"
              title={studioText("Imported directory is read-only on disk", "当前导入目录为磁盘只读")}
            >
              <LockSimple size={9} />
              {studioText("Read-only", "只读")}
            </span>
          )}
        </div>
      </div>

      {/* Resource List / Grid Viewport */}
      <div ref={scrollContainerRef} className="flex-1 min-h-0 overflow-y-auto p-1.5">
        {filteredItems.length === 0 ? (
          <div className="py-8 px-3 text-center space-y-1.5">
            <p className="text-[11px] text-neutral-500">
              {searchQuery
                ? studioText("No matching project resources", "未找到匹配的项目资源")
                : studioText("No resources in this project yet", "本项目暂无素材")}
            </p>
            {onOpenGlobalLibrary && (
              <button
                type="button"
                onClick={onOpenGlobalLibrary}
                className="px-2 py-1 rounded-xs text-[10.5px] bg-surface hover:bg-hover text-accent-ink border border-border inline-flex items-center gap-1"
              >
                <Books size={11} />
                {studioText("Import from Global Library", "从全局库引入")}
              </button>
            )}
          </div>
        ) : viewMode === "grid" ? (
          useVirtualGrid ? (
            <div style={{ height: `${gridVirtualizer.getTotalSize()}px`, position: "relative" }}>
              {gridVirtualizer.getVirtualItems().map((vRow) => {
                const pair = gridPairs[vRow.index] ?? [];
                return (
                  <div
                    key={vRow.key}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${vRow.start}px)`,
                    }}
                    className="grid grid-cols-2 gap-1.5 pb-1.5"
                  >
                    {pair.map((item) => (
                      <ResourceExplorerGridCard
                        key={item.path}
                        projectId={projectId}
                        item={item}
                        highlighted={highlightedPath === item.path}
                        readOnly={!projectWritable}
                        actions={itemActions}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {filteredItems.map((item) => (
                <ResourceExplorerGridCard
                  key={item.path}
                  projectId={projectId}
                  item={item}
                  highlighted={highlightedPath === item.path}
                  readOnly={!projectWritable}
                  actions={itemActions}
                />
              ))}
            </div>
          )
        ) : useVirtualTree ? (
          <div style={{ height: `${treeVirtualizer.getTotalSize()}px`, position: "relative" }}>
            {treeVirtualizer.getVirtualItems().map((vRow) => {
              const row = treeRows[vRow.index];
              if (!row) return null;
              return (
                <div
                  key={row.key}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  {row.type === "dir" ? (
                    <button
                      type="button"
                      onClick={() => toggleDir(row.path)}
                      style={{ paddingLeft: `${6 + row.depth * 12}px` }}
                      className="w-full pr-2 py-1 min-h-7 flex items-center gap-1.5 text-left text-xs text-neutral-500 hover:bg-hover hover:text-text-0"
                    >
                      {collapsedDirs.has(row.path) ? <CaretRight size={10} /> : <CaretDown size={10} />}
                      {collapsedDirs.has(row.path) ? <Folder size={12} /> : <FolderOpen size={12} />}
                      <span className="truncate flex-1">{row.name}</span>
                      <span className="text-[10px] font-mono">{row.childCount}</span>
                    </button>
                  ) : (
                    row.item && (
                      <ResourceExplorerTreeItemRow
                        projectId={projectId}
                        item={row.item}
                        depth={row.depth}
                        highlighted={highlightedPath === row.item.path}
                        readOnly={!projectWritable}
                        actions={itemActions}
                      />
                    )
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-px">
            {treeRows.map((row) =>
              row.type === "dir" ? (
                <button
                  key={row.key}
                  type="button"
                  onClick={() => toggleDir(row.path)}
                  style={{ paddingLeft: `${6 + row.depth * 12}px` }}
                  className="w-full pr-2 py-1 min-h-7 flex items-center gap-1.5 text-left text-xs text-neutral-500 hover:bg-hover hover:text-text-0"
                >
                  {collapsedDirs.has(row.path) ? <CaretRight size={10} /> : <CaretDown size={10} />}
                  {collapsedDirs.has(row.path) ? <Folder size={12} /> : <FolderOpen size={12} />}
                  <span className="truncate flex-1">{row.name}</span>
                  <span className="text-[10px] font-mono">{row.childCount}</span>
                </button>
              ) : (
                row.item && (
                  <ResourceExplorerTreeItemRow
                    key={row.key}
                    projectId={projectId}
                    item={row.item}
                    depth={row.depth}
                    highlighted={highlightedPath === row.item.path}
                    readOnly={!projectWritable}
                    actions={itemActions}
                  />
                )
              ),
            )}
          </div>
        )}
      </div>

      {/* Bottom Quick-Action Bar for Selected Resource */}
      {selectedItem && (
        <div className="px-2 py-1.5 border-t border-border bg-surface flex items-center gap-1 shrink-0 text-[10.5px]">
          <span className="truncate flex-1 font-mono text-text-2" title={selectedItem.path}>
            {selectedItem.name}
          </span>
          {(selectedItem.category === "code" || selectedItem.category === "composition") && (
            <button
              type="button"
              onClick={() => {
                onSelectFile(selectedItem.path);
                useDockLayoutStore.getState().activatePanel("code");
              }}
              className="px-1.5 py-0.5 rounded-xs bg-raised hover:bg-hover text-text-0 border border-border inline-flex items-center gap-1 shrink-0"
            >
              <Code size={10} />
              {studioText("Code", "编辑")}
            </button>
          )}
          {selectedItem.category === "composition" && onSelectComposition && (
            <button
              type="button"
              onClick={() => onSelectComposition(selectedItem.path)}
              className="px-1.5 py-0.5 rounded-xs bg-raised hover:bg-hover text-accent-ink border border-border inline-flex items-center gap-1 shrink-0"
            >
              <FilmSlate size={10} />
              {studioText("Open", "打开")}
            </button>
          )}
          {onMentionResource && (
            <button
              type="button"
              onClick={() => onMentionResource(toExplorerDragItem(selectedItem, projectId))}
              className="px-1.5 py-0.5 rounded-xs bg-raised hover:bg-hover text-text-0 border border-border inline-flex items-center gap-0.5 shrink-0"
            >
              <At size={10} />
              {studioText("Cite", "引用")}
            </button>
          )}
        </div>
      )}
    </div>
  );
});
