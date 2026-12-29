import { useEffect, useRef, useState } from "react";
import type { LibraryAssetKind, LibraryImportTarget } from "@cut/shared";
import {
  ArrowLeft,
  At,
  Check,
  DownloadSimple,
  FilmSlate,
  LockSimple,
  SpinnerGap,
  Trash,
} from "@phosphor-icons/react";
import { api } from "../../../lib/api";
import { isImeComposing, useI18n } from "../../../lib/i18n";
import { useLibraryStore } from "../../../stores/libraryStore";
import { useUiStore } from "../../../stores/uiStore";
import { formatFileSize } from "../../home/projectListUtils";

interface LibraryInspectorPaneProps {
  activeProjectId: string | null;
  onToast: (msg: string, isError?: boolean) => void;
  onImportedToProject?: (projectRelativePath: string, target: LibraryImportTarget) => void;
  onCloseModal?: () => void;
  mobileVisible?: boolean;
  onBackToGridMobile?: () => void;
}

const ITEM_KINDS: Array<{ id: LibraryAssetKind; zh: string; en: string }> = [
  { id: "video", zh: "视频", en: "Video" },
  { id: "reference", zh: "参考视频", en: "Reference" },
  { id: "audio", zh: "音频", en: "Audio" },
  { id: "image", zh: "图片", en: "Image" },
  { id: "svg", zh: "SVG 图形", en: "SVG Graphic" },
  { id: "font", zh: "字体", en: "Font" },
];

export function LibraryInspectorPane({
  activeProjectId,
  onToast,
  onImportedToProject,
  onCloseModal,
  mobileVisible = false,
  onBackToGridMobile,
}: LibraryInspectorPaneProps) {
  const { l } = useI18n();
  const {
    folders,
    selectedItemDetail: item,
    loadingDetail,
    selectItem,
    notifyMutated,
  } = useLibraryStore();
  const queueComposerMentions = useUiStore((s) => s.queueComposerMentions);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [notes, setNotes] = useState("");
  const [defaultRoleTag, setDefaultRoleTag] = useState("");
  const [kind, setKind] = useState<LibraryAssetKind>("video");
  const [folderId, setFolderId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState<LibraryImportTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  const scrollPaneRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!item) return;
    if (scrollPaneRef.current) scrollPaneRef.current.scrollTop = 0;
    setTitle(item.title);
    setDescription(item.description);
    setTagsInput(item.tags.join(", "));
    setNotes(item.notes);
    setDefaultRoleTag(item.defaultRoleTag);
    setKind(item.kind);
    setFolderId(item.folderId ?? "");
  }, [
    item?.id,
    item?.title,
    item?.description,
    item?.tags.join(","),
    item?.notes,
    item?.defaultRoleTag,
    item?.kind,
    item?.folderId,
  ]);

  // Dynamically load font preview when inspecting a font asset
  useEffect(() => {
    if (!item || item.kind !== "font" || item.status !== "ready") return;
    const family = `CutLibPreview_${item.id.replace(/[^a-zA-Z0-9]/g, "")}`;
    const style = document.createElement("style");
    style.textContent = `@font-face { font-family: "${family}"; src: url("${item.streamUrl}"); font-display: swap; }`;
    document.head.appendChild(style);
    return () => {
      style.remove();
    };
  }, [item?.id, item?.kind, item?.streamUrl, item?.status]);

  if (!item) {
    return (
      <aside
        className={`${
          mobileVisible ? "flex w-full" : "hidden"
        } md:flex md:w-[310px] shrink-0 flex-col items-center justify-center p-6 text-center`}
        style={{
          background: "var(--cut-bg)",
          borderLeft: "1px solid var(--cut-border)",
          color: "var(--cut-text-secondary)",
        }}
      >
        <p className="text-[12px]">
          {l(
            "选择左侧任一素材，即可预览、编辑描述与标签，或一键导入当前项目。",
            "Select an asset to preview, edit its description & tags, or import into the active project.",
          )}
        </p>
      </aside>
    );
  }

  const managedFolders = folders.filter((f) => !f.readOnly && f.rootId === item.rootId);
  const previewFontFamily = `CutLibPreview_${item.id.replace(/[^a-zA-Z0-9]/g, "")}`;

  const handleSave = async () => {
    setSaving(true);
    try {
      const tags = tagsInput
        .split(/[,，\n]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      await api.updateLibraryItem(item.id, {
        title: title.trim() || item.title,
        description,
        tags,
        notes,
        defaultRoleTag,
        kind,
        ...(!item.readOnly ? { folderId: folderId || null } : {}),
      });
      await notifyMutated("item_updated");
      onToast(l("素材描述与元数据已保存", "Asset metadata saved"));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSaving(false);
    }
  };

  const handleImport = async (target: LibraryImportTarget) => {
    if (!activeProjectId) return;
    setImporting(target);
    try {
      const res = await api.importLibraryItemToProject(item.id, {
        projectId: activeProjectId,
        target,
      });
      await notifyMutated("item_imported");
      onImportedToProject?.(res.projectRelativePath, target);
      onToast(
        target === "reference"
          ? l(`已将「${item.title}」添加到当前项目参考视频`, `Added "${item.title}" as project reference`)
          : l(`已导入到项目：${res.projectRelativePath}`, `Imported to ${res.projectRelativePath}`),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setImporting(null);
    }
  };

  const handleMentionInChat = () => {
    queueComposerMentions([
      {
        id: `library:${item.id}`,
        trigger: "@",
        kind: "library",
        label: item.title,
        value: item.id,
        detail: item.description || item.folderPath || item.filename,
        meta: {
          kind: item.kind,
          filename: item.filename,
          folderPath: item.folderPath,
          duration: item.duration,
          width: item.width,
          height: item.height,
        },
      },
    ]);
    onToast(l(`已添加 @lib 引用「${item.title}」到对话输入框`, `Added @lib mention "${item.title}" to Composer`));
    onCloseModal?.();
  };

  const handleDelete = async () => {
    if (item.readOnly) return;
    setDeleting(true);
    try {
      await api.deleteLibraryItem(item.id);
      await selectItem(null);
      await notifyMutated("item_deleted");
      onToast(l(`已从托管库删除「${item.title}」`, `Deleted "${item.title}" from library`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <aside
      className={`${
        mobileVisible ? "flex w-full" : "hidden"
      } md:flex md:w-[320px] shrink-0 flex-col min-h-0`}
      style={{
        background: "var(--cut-bg)",
        borderLeft: "1px solid var(--cut-border)",
      }}
    >
      {onBackToGridMobile && (
        <div
          className="md:hidden px-3 py-2 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <button
            type="button"
            data-testid="library-mobile-back-to-grid"
            onClick={onBackToGridMobile}
            className="cut-btn-ghost h-7 px-2 text-[11.5px] inline-flex items-center gap-1.5"
          >
            <ArrowLeft size={13} />
            <span>{l("返回素材列表", "Back to Assets")}</span>
          </button>
          <span className="text-[11px] truncate max-w-[180px]" style={{ color: "var(--cut-text-secondary)" }}>
            {item.filename}
          </span>
        </div>
      )}
      <div ref={scrollPaneRef} className="p-3 overflow-y-auto flex-1 space-y-3 min-h-0">
        {/* Preview Stage */}
        <div
          className="rounded-lg overflow-hidden flex items-center justify-center min-h-[140px] max-h-[200px]"
          style={{
            background: "var(--cut-surface2)",
            border: "1px solid var(--cut-border)",
          }}
        >
          {item.status === "missing" ? (
            <div className="p-4 text-center text-[11.5px]" style={{ color: "var(--cut-accent-red, #ef4444)" }}>
              {l("磁盘源文件缺失，请重新扫描目录", "Source file missing on disk")}
            </div>
          ) : item.kind === "video" || item.kind === "reference" ? (
            <video
              key={item.streamUrl}
              src={item.streamUrl}
              controls
              playsInline
              preload="metadata"
              className="w-full max-h-[196px] object-contain"
            />
          ) : item.kind === "audio" ? (
            <div className="w-full p-3 space-y-2">
              <div className="text-[11px] truncate text-center" style={{ color: "var(--cut-text-secondary)" }}>
                {item.filename}
              </div>
              <audio key={item.streamUrl} src={item.streamUrl} controls className="w-full h-9" />
            </div>
          ) : item.kind === "image" || item.kind === "svg" ? (
            <img
              src={item.streamUrl}
              alt={item.title}
              className="max-w-full max-h-[196px] object-contain"
            />
          ) : (
            <div
              className="p-4 text-center space-y-1.5"
              style={{ fontFamily: `"${previewFontFamily}", var(--cut-font-body, sans-serif)`, color: "var(--cut-heading)" }}
            >
              <div className="text-[20px]">AaBb 永和九年 0123</div>
              <div className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                {item.filename}
              </div>
            </div>
          )}
        </div>

        {/* Project Actions */}
        {activeProjectId && item.status === "ready" && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="library-import-asset-btn"
                disabled={importing !== null}
                onClick={() => void handleImport("asset")}
                className="cut-btn-primary flex-1 h-8 px-2.5 text-[11.5px] inline-flex items-center justify-center gap-1.5"
              >
                {importing === "asset" ? (
                  <SpinnerGap size={13} className="animate-spin" />
                ) : (
                  <DownloadSimple size={13} />
                )}
                <span>{l("导入项目素材", "Import Asset")}</span>
              </button>
              {(item.kind === "video" || item.kind === "reference") && (
                <button
                  type="button"
                  data-testid="library-import-ref-btn"
                  disabled={importing !== null}
                  onClick={() => void handleImport("reference")}
                  className="cut-btn-ghost h-8 px-2.5 text-[11.5px] inline-flex items-center gap-1"
                  style={{ borderColor: "var(--cut-border-light)" }}
                  title={l("设为当前项目参考视频", "Add as Reference Video")}
                >
                  {importing === "reference" ? (
                    <SpinnerGap size={13} className="animate-spin" />
                  ) : (
                    <FilmSlate size={13} style={{ color: "var(--cut-accent-amber)" }} />
                  )}
                  <span>{l("设为参考", "Set Ref")}</span>
                </button>
              )}
            </div>
            <button
              type="button"
              data-testid="library-mention-chat-btn"
              onClick={handleMentionInChat}
              className="cut-btn-ghost w-full h-7 px-2.5 text-[11.5px] inline-flex items-center justify-center gap-1.5"
              style={{ border: "1px solid var(--cut-border)" }}
            >
              <At size={13} style={{ color: "var(--cut-accent-purple)" }} />
              <span>{l("引用到 Agent 对话 (@lib)", "Mention in Agent Chat (@lib)")}</span>
            </button>
          </div>
        )}

        {/* Editable Metadata Form */}
        <div className="space-y-2.5 pt-1">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: "var(--cut-text-secondary)" }}>
              {l("描述与元数据", "Description & Metadata")}
            </span>
            {item.readOnly && (
              <span
                className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded"
                style={{
                  background: "var(--cut-accent-amber-light)",
                  color: "var(--cut-accent-amber)",
                }}
              >
                <LockSimple size={10} />
                {l("只读挂载（仅写索引）", "Mounted (metadata only)")}
              </span>
            )}
          </div>

          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l("标题", "Title")}
            </label>
            <input
              type="text"
              data-testid="library-item-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (!isImeComposing(e) && e.key === "Enter") void handleSave();
              }}
              className="cut-input w-full h-7 px-2 text-[12px]"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l("描述（供中文/英文检索与 Agent 选片）", "Description (indexed for search & Agent)")}
            </label>
            <textarea
              rows={3}
              data-testid="library-item-desc-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={l(
                "描述画面内容、节奏氛围、适用场景，例如：赛博科技感高频转场音效，适合数据揭晓…",
                "Describe visuals, mood, pacing, or recommended use cases…",
              )}
              className="cut-input w-full px-2 py-1.5 text-[11.5px] resize-none"
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l("标签（逗号分隔）", "Tags (comma-separated)")}
            </label>
            <input
              type="text"
              data-testid="library-item-tags-input"
              value={tagsInput}
              onChange={(e) => setTagsInput(e.target.value)}
              placeholder={l("科技, 转场, whoosh, 发布会", "tech, transition, whoosh")}
              className="cut-input w-full h-7 px-2 text-[11.5px]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                {l("类型", "Kind")}
              </label>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as LibraryAssetKind)}
                className="cut-input w-full h-7 px-1.5 text-[11.5px]"
              >
                {ITEM_KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {l(k.zh, k.en)}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                {l("参考角色标签", "Default Role")}
              </label>
              <input
                type="text"
                value={defaultRoleTag}
                onChange={(e) => setDefaultRoleTag(e.target.value)}
                placeholder={l("节奏/转场/配色", "pacing/style")}
                className="cut-input w-full h-7 px-2 text-[11.5px]"
              />
            </div>
          </div>

          {!item.readOnly && (
            <div className="space-y-1">
              <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                {l("所属托管文件夹", "Managed Folder")}
              </label>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="cut-input w-full h-7 px-1.5 text-[11.5px]"
              >
                <option value="">{l("根目录", "Root")}</option>
                {managedFolders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.relativePath}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l("制作备注", "Production Notes")}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={l("版权说明、推荐入点或混音建议…", "License note, cue points, mixing tips…")}
              className="cut-input w-full px-2 py-1.5 text-[11px] resize-none"
            />
          </div>

          <button
            type="button"
            data-testid="library-item-save-btn"
            disabled={saving}
            onClick={() => void handleSave()}
            className="cut-btn-primary w-full h-7.5 px-3 text-[12px] inline-flex items-center justify-center gap-1.5"
          >
            {saving ? <SpinnerGap size={12} className="animate-spin" /> : <Check size={12} />}
            <span>{l("保存元数据", "Save Metadata")}</span>
          </button>
        </div>

        {/* Technical Info & Project Usages */}
        <div
          className="pt-2.5 space-y-1.5 text-[11px]"
          style={{ borderTop: "1px solid var(--cut-border)", color: "var(--cut-text-secondary)" }}
        >
          <div className="flex justify-between gap-2">
            <span style={{ color: "var(--cut-text-secondary)" }}>{l("文件名", "File")}</span>
            <span className="truncate cut-mono max-w-[180px]" title={item.relativePath}>
              {item.filename}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span style={{ color: "var(--cut-text-secondary)" }}>{l("大小", "Size")}</span>
            <span className="cut-mono">{formatFileSize(item.fileSize)}</span>
          </div>
          {item.width && item.height && (
            <div className="flex justify-between gap-2">
              <span style={{ color: "var(--cut-text-secondary)" }}>{l("分辨率", "Resolution")}</span>
              <span className="cut-mono">
                {item.width}×{item.height}
                {item.fps ? ` @ ${item.fps}fps` : ""}
              </span>
            </div>
          )}
          {item.duration !== null && (
            <div className="flex justify-between gap-2">
              <span style={{ color: "var(--cut-text-secondary)" }}>{l("时长", "Duration")}</span>
              <span className="cut-mono">{item.duration.toFixed(2)}s</span>
            </div>
          )}
          {item.codec && (
            <div className="flex justify-between gap-2">
              <span style={{ color: "var(--cut-text-secondary)" }}>{l("编码", "Codec")}</span>
              <span className="cut-mono">{item.codec}</span>
            </div>
          )}
        </div>

        {loadingDetail ? (
          <div className="text-[11px] flex items-center gap-1.5" style={{ color: "var(--cut-text-secondary)" }}>
            <SpinnerGap size={12} className="animate-spin" />
            {l("正在加载引用记录…", "Loading usages…")}
          </div>
        ) : (
          item.projectUsages &&
          item.projectUsages.length > 0 && (
            <div
              className="pt-2.5 space-y-1"
              style={{ borderTop: "1px solid var(--cut-border)" }}
            >
              <div className="text-[11px] font-medium" style={{ color: "var(--cut-text-secondary)" }}>
                {l(`已引用项目 (${item.projectUsages.length})`, `Used in Projects (${item.projectUsages.length})`)}
              </div>
              <div className="space-y-1">
                {item.projectUsages.slice(0, 6).map((u) => (
                  <div
                    key={u.id}
                    className="px-2 py-1 rounded text-[10.5px] flex items-center justify-between gap-2"
                    style={{ background: "var(--cut-surface)", color: "var(--cut-text-secondary)" }}
                  >
                    <span className="truncate">{u.projectName || u.projectId}</span>
                    <span className="cut-mono shrink-0 opacity-75">
                      {u.targetKind === "reference"
                        ? l("参考视频", "reference")
                        : l("项目素材", "asset")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )
        )}
      </div>

      {!item.readOnly && (
        <div
          className="p-2.5 shrink-0"
          style={{ borderTop: "1px solid var(--cut-border)" }}
        >
          <button
            type="button"
            disabled={deleting}
            onClick={() => void handleDelete()}
            className="cut-btn-ghost w-full h-7 text-[11.5px] inline-flex items-center justify-center gap-1.5"
            style={{ color: "var(--cut-accent-red, #ef4444)" }}
          >
            <Trash size={12} />
            <span>{l("从托管库删除此文件", "Delete from Managed Library")}</span>
          </button>
        </div>
      )}
    </aside>
  );
}
