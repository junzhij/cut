import { memo, useState } from "react";
import {
  At,
  BookmarkSimple,
  Code,
  File,
  FilmSlate,
  FilmStrip,
  Image as ImageIcon,
  MusicNotes,
  Plus,
  TextAa,
  Trash,
} from "@phosphor-icons/react";
import { studioText, useStudioLocale } from "../../i18n/studioLocale";
import { resolveMediaPreviewUrl } from "../../player/components/thumbnailUtils";
import { setGlobalResourceDragging } from "../../utils/resourceRevealStore";
import { TIMELINE_ASSET_MIME } from "../../utils/timelineAssetDrop";
import { VideoFrameThumbnail } from "../ui/VideoFrameThumbnail";
import {
  CUT_RESOURCES_MIME,
  formatExplorerBytes,
  formatExplorerDuration,
  isMediaCategory,
  isSaveableToGlobalLibrary,
  toExplorerDragItem,
  type ExplorerDragItem,
  type ExplorerResourceItem,
} from "./resourceExplorerHelpers";

const JPEG_EXT = /\.jpe?g$/i;

interface ResourceItemActions {
  onOpen: (item: ExplorerResourceItem) => void;
  onAddToTimeline?: (path: string) => void;
  onMention?: (item: ExplorerDragItem) => void;
  onSetReference?: (path: string) => void;
  onSaveToLibrary?: (path: string) => void;
  onDelete?: (path: string) => void;
}

function writeResourceDrag(
  e: React.DragEvent,
  item: ExplorerResourceItem,
  projectId: string,
): void {
  const payload = toExplorerDragItem(item, projectId);
  e.dataTransfer.effectAllowed = "copyMove";
  e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify([payload]));
  if (isMediaCategory(item.category) || item.category === "render") {
    e.dataTransfer.setData(TIMELINE_ASSET_MIME, JSON.stringify({ path: item.path }));
  }
  e.dataTransfer.setData("text/plain", item.path);
  setGlobalResourceDragging(true);
}

function endResourceDrag(): void {
  setGlobalResourceDragging(false);
}

function CategoryIcon({ category }: { category: ExplorerResourceItem["category"] }) {
  switch (category) {
    case "video":
    case "render":
      return <FilmStrip size={13} className="shrink-0 text-accent-ink" />;
    case "audio":
      return <MusicNotes size={13} className="shrink-0 text-accent-ink" />;
    case "image":
    case "svg":
      return <ImageIcon size={13} className="shrink-0 text-text-2" />;
    case "font":
      return <TextAa size={13} className="shrink-0 text-text-2" />;
    case "composition":
      return <FilmSlate size={13} className="shrink-0 text-accent-ink" />;
    case "code":
      return <Code size={13} className="shrink-0 text-text-2" />;
    default:
      return <File size={13} className="shrink-0 text-neutral-500" />;
  }
}

export const ResourceExplorerGridCard = memo(function ResourceExplorerGridCard({
  projectId,
  item,
  highlighted,
  readOnly,
  actions,
}: {
  projectId: string;
  item: ExplorerResourceItem;
  highlighted: boolean;
  readOnly: boolean;
  actions: ResourceItemActions;
}) {
  useStudioLocale();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const serveUrl = resolveMediaPreviewUrl(item.path, projectId);
  const thumbUrl =
    item.category === "image" && JPEG_EXT.test(item.path)
      ? `/api/projects/${encodeURIComponent(projectId)}/image-thumbnail/${item.path
          .split("/")
          .map(encodeURIComponent)
          .join("/")}`
      : serveUrl;
  const dur = formatExplorerDuration(item.meta?.duration);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      data-explorer-path={item.path}
      onDragStart={(e) => writeResourceDrag(e, item, projectId)}
      onDragEnd={endResourceDrag}
      onClick={() => actions.onOpen(item)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          actions.onOpen(item);
        }
      }}
      className={`group relative rounded-sm overflow-hidden border transition-colors cursor-grab active:cursor-grabbing flex flex-col bg-surface ${
        highlighted
          ? "border-accent-ink ring-1 ring-accent-ink"
          : "border-border hover:border-neutral-600"
      }`}
    >
      <div className="relative aspect-[16/10] w-full bg-bg-0 flex items-center justify-center overflow-hidden">
        {item.category === "video" || item.category === "render" ? (
          <VideoFrameThumbnail src={serveUrl} fallbackLabel={item.ext.slice(1).toUpperCase()} />
        ) : item.category === "image" || item.category === "svg" ? (
          <img
            src={thumbUrl}
            alt={item.name}
            loading="lazy"
            draggable={false}
            className="w-full h-full object-contain"
            onError={(e) => {
              const img = e.currentTarget as HTMLImageElement;
              if (img.src !== serveUrl) img.src = serveUrl;
            }}
          />
        ) : (
          <div className="flex flex-col items-center gap-1">
            <CategoryIcon category={item.category} />
            <span className="text-[9px] uppercase text-neutral-500">{item.ext.slice(1) || item.category}</span>
          </div>
        )}

        <div className="absolute top-1 left-1 flex items-center gap-1">
          {item.inUse && (
            <span className="px-1 py-px rounded-xs text-[9px] bg-bg-0/85 text-accent-ink border border-border">
              {studioText("In use", "已用")}
            </span>
          )}
          {item.isReference && (
            <span className="px-1 py-px rounded-xs text-[9px] bg-bg-0/85 text-text-0 border border-border">
              {studioText("Ref", "参考")}
            </span>
          )}
        </div>

        {dur && (
          <span className="absolute bottom-1 right-1 px-1 py-px rounded-xs text-[9px] font-mono bg-bg-0/85 text-text-0">
            {dur}
          </span>
        )}
      </div>

      <div className="px-1.5 py-1 flex items-center gap-1 min-w-0">
        <span className="text-[11px] text-text-0 truncate flex-1" title={item.path}>
          {item.name}
        </span>
        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          {actions.onMention && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                actions.onMention?.(toExplorerDragItem(item, projectId));
              }}
              className="p-0.5 rounded-xs hover:bg-hover text-neutral-500 hover:text-text-0"
              title={studioText("Mention in Agent chat (@)", "引用到 Agent 对话 (@)")}
            >
              <At size={11} />
            </button>
          )}
          {actions.onAddToTimeline && (isMediaCategory(item.category) || item.category === "render") && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                actions.onAddToTimeline?.(item.path);
              }}
              className="p-0.5 rounded-xs hover:bg-hover text-neutral-500 hover:text-accent-ink"
              title={studioText("Add to timeline", "加入时间轴")}
            >
              <Plus size={11} />
            </button>
          )}
          {actions.onSetReference && (item.category === "video" || item.category === "render") && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                actions.onSetReference?.(item.path);
              }}
              className="p-0.5 rounded-xs hover:bg-hover text-neutral-500 hover:text-text-0"
              title={studioText("Link as Reference Video", "设为参考视频")}
            >
              <FilmSlate size={11} />
            </button>
          )}
          {actions.onSaveToLibrary && isSaveableToGlobalLibrary(item.category) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                actions.onSaveToLibrary?.(item.path);
              }}
              className="p-0.5 rounded-xs hover:bg-hover text-neutral-500 hover:text-text-0"
              title={studioText("Save to Global Library", "收录到全局库")}
            >
              <BookmarkSimple size={11} />
            </button>
          )}
          {!readOnly && actions.onDelete && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDelete(true);
              }}
              className="p-0.5 rounded-xs hover:bg-hover text-neutral-500 hover:text-danger-ink"
              title={studioText("Delete file", "删除文件")}
            >
              <Trash size={11} />
            </button>
          )}
        </div>
      </div>

      {confirmDelete && (
        <div
          className="px-1.5 py-1 border-t border-border bg-raised flex items-center justify-between gap-1 text-[10px]"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="truncate text-danger-ink">
            {item.isReference
              ? studioText("Used as ref! Delete?", "参考中，仍删除？")
              : studioText("Delete?", "确认删除？")}
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="px-1 py-px rounded-xs bg-hover text-text-2"
            >
              {studioText("No", "否")}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmDelete(false);
                actions.onDelete?.(item.path);
              }}
              className="px-1 py-px rounded-xs bg-surface text-danger-ink border border-border"
            >
              {studioText("Yes", "删")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

export const ResourceExplorerTreeItemRow = memo(function ResourceExplorerTreeItemRow({
  projectId,
  item,
  depth,
  highlighted,
  readOnly,
  actions,
}: {
  projectId: string;
  item: ExplorerResourceItem;
  depth: number;
  highlighted: boolean;
  readOnly: boolean;
  actions: ResourceItemActions;
}) {
  useStudioLocale();
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      data-explorer-path={item.path}
      onDragStart={(e) => writeResourceDrag(e, item, projectId)}
      onDragEnd={endResourceDrag}
      onClick={() => actions.onOpen(item)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          actions.onOpen(item);
        }
      }}
      style={{ paddingLeft: `${8 + depth * 12}px` }}
      className={`group w-full pr-2 py-1 min-h-7 flex items-center gap-1.5 text-left text-xs transition-colors cursor-grab active:cursor-grabbing ${
        highlighted
          ? "bg-accent/10 text-text-0 border-l-2 border-accent-ink"
          : "text-text-2 hover:bg-hover hover:text-text-0 border-l-2 border-transparent"
      }`}
    >
      <CategoryIcon category={item.category} />
      <span className="truncate flex-1" title={item.path}>
        {item.name}
      </span>
      {item.isReference && (
        <span className="px-1 rounded-xs text-[9px] bg-surface text-accent-ink border border-border shrink-0">
          {studioText("Ref", "参考")}
        </span>
      )}
      {confirmDelete ? (
        <span className="flex items-center gap-1 text-[10px] shrink-0" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            onClick={() => setConfirmDelete(false)}
            className="px-1 rounded-xs bg-hover text-text-2"
          >
            {studioText("No", "否")}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirmDelete(false);
              actions.onDelete?.(item.path);
            }}
            className="px-1 rounded-xs bg-surface text-danger-ink border border-border"
          >
            {studioText("Del", "删")}
          </button>
        </span>
      ) : (
        <>
          <span className="text-[10px] font-mono text-neutral-500 group-hover:hidden shrink-0">
            {formatExplorerDuration(item.meta?.duration) || formatExplorerBytes(item.size)}
          </span>
          <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
            {actions.onMention && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onMention?.(toExplorerDragItem(item, projectId));
                }}
                className="p-0.5 rounded-xs hover:bg-raised text-neutral-500 hover:text-text-0"
                title={studioText("Mention (@)", "引用到对话 (@)")}
              >
                <At size={11} />
              </button>
            )}
            {actions.onSetReference && (item.category === "video" || item.category === "render") && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onSetReference?.(item.path);
                }}
                className="p-0.5 rounded-xs hover:bg-raised text-neutral-500 hover:text-text-0"
                title={studioText("Set as Reference", "设为参考")}
              >
                <FilmSlate size={11} />
              </button>
            )}
            {actions.onSaveToLibrary && isSaveableToGlobalLibrary(item.category) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onSaveToLibrary?.(item.path);
                }}
                className="p-0.5 rounded-xs hover:bg-raised text-neutral-500 hover:text-text-0"
                title={studioText("Save to Global Library", "收录到全局库")}
              >
                <BookmarkSimple size={11} />
              </button>
            )}
            {!readOnly && actions.onDelete && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDelete(true);
                }}
                className="p-0.5 rounded-xs hover:bg-raised text-neutral-500 hover:text-danger-ink"
                title={studioText("Delete", "删除")}
              >
                <Trash size={11} />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
});
