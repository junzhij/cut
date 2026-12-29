import { useEffect, useState } from "react";
import {
  CUT_RESOURCES_MIME,
  type CutDraggedResource,
  type LibraryFolderRecord,
  type LibraryFolderTreeNode,
  type LibraryRootRecord,
} from "@cut/shared";
import { setGlobalResourceDragging } from "@cut/studio";
import {
  ArrowsClockwise,
  CaretDown,
  CaretRight,
  Check,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrives,
  LockSimple,
  Plugs,
  SquaresFour,
  Trash,
} from "@phosphor-icons/react";
import { api } from "../../../lib/api";
import { isImeComposing, useI18n } from "../../../lib/i18n";
import { useLibraryStore } from "../../../stores/libraryStore";

interface LibraryFolderSidebarProps {
  onOpenMountDialog: () => void;
  onToast: (msg: string, isError?: boolean) => void;
  mobileVisible?: boolean;
  onFolderSelectedMobile?: () => void;
}

export function LibraryFolderSidebar({
  onOpenMountDialog,
  onToast,
  mobileVisible = false,
  onFolderSelectedMobile,
}: LibraryFolderSidebarProps) {
  const { l } = useI18n();
  const {
    roots,
    folders,
    tree,
    auditReport,
    selectedRootId,
    selectedFolderId,
    selectRoot,
    selectFolder,
    notifyMutated,
  } = useLibraryStore();

  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [creatingUnder, setCreatingUnder] = useState<{ rootId: string; parentId: string | null } | null>(null);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderDesc, setNewFolderDesc] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const selectedFolder: LibraryFolderRecord | null =
    selectedFolderId && selectedFolderId !== "__root__"
      ? folders.find((f) => f.id === selectedFolderId) ?? null
      : null;
  const selectedRoot: LibraryRootRecord | null =
    !selectedFolder && selectedRootId
      ? roots.find((r) => r.id === selectedRootId) ?? null
      : null;

  const [descDraft, setDescDraft] = useState("");
  const [notesDraft, setNotesDraft] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);

  useEffect(() => {
    if (selectedFolder) {
      setDescDraft(selectedFolder.description);
      setNotesDraft(selectedFolder.notes);
    } else if (selectedRoot) {
      setDescDraft(selectedRoot.description);
      setNotesDraft("");
    } else {
      setDescDraft("");
      setNotesDraft("");
    }
  }, [selectedFolder?.id, selectedFolder?.description, selectedFolder?.notes, selectedRoot?.id, selectedRoot?.description]);

  const toggleExpand = (id: string) => {
    setExpanded((prev) => ({ ...prev, [id]: !(prev[id] ?? true) }));
  };

  const handleCreateFolder = async () => {
    if (!creatingUnder || !newFolderName.trim()) return;
    setBusyId("create-folder");
    try {
      const { folder } = await api.createLibraryFolder({
        rootId: creatingUnder.rootId,
        parentId: creatingUnder.parentId,
        name: newFolderName.trim(),
        description: newFolderDesc.trim(),
      });
      setCreatingUnder(null);
      setNewFolderName("");
      setNewFolderDesc("");
      await notifyMutated("folder_created");
      selectFolder(folder.rootId, folder.id);
      onToast(l(`已创建文件夹「${folder.name}」`, `Created folder "${folder.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveMeta = async () => {
    setSavingMeta(true);
    try {
      if (selectedFolder) {
        await api.updateLibraryFolder(selectedFolder.id, {
          description: descDraft,
          notes: notesDraft,
        });
        await notifyMutated("folder_updated");
        onToast(l("文件夹描述已保存（已同步全文索引）", "Folder description saved & indexed"));
      } else if (selectedRoot) {
        await api.updateLibraryRoot(selectedRoot.id, { description: descDraft });
        await notifyMutated("root_updated");
        onToast(l("根目录描述已保存", "Root description saved"));
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteFolder = async (folder: LibraryFolderRecord) => {
    if (folder.readOnly) return;
    setBusyId(folder.id);
    try {
      await api.deleteLibraryFolder(folder.id);
      if (selectedFolderId === folder.id) {
        selectRoot(folder.rootId);
      }
      await notifyMutated("folder_deleted");
      onToast(l(`已删除托管文件夹「${folder.name}」`, `Deleted managed folder "${folder.name}"`));
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleRescan = async (root: LibraryRootRecord) => {
    setBusyId(`scan:${root.id}`);
    try {
      const { scan } = await api.rescanLibraryRoot(root.id);
      await notifyMutated("root_rescanned");
      onToast(
        l(
          `重扫完成：新增 ${scan.added}，更新 ${scan.updated}，自愈 ${scan.healed}，缺失 ${scan.missing}`,
          `Rescan complete: +${scan.added}, ~${scan.updated}, healed ${scan.healed}, missing ${scan.missing}`,
        ),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleUnmount = async (root: LibraryRootRecord) => {
    setBusyId(`unmount:${root.id}`);
    try {
      await api.unmountLibraryRoot(root.id);
      if (selectedRootId === root.id) selectRoot(null);
      await notifyMutated("root_unmounted");
      onToast(
        l(
          `已卸载「${root.name}」（磁盘原文件完好保留）`,
          `Unmounted "${root.name}" (disk files untouched)`,
        ),
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const renderNode = (node: LibraryFolderTreeNode, depth: number) => {
    const isExpanded = expanded[node.id] ?? true;
    const isSelected = selectedFolderId === node.id;
    const hasChildren = node.children.length > 0;

    return (
      <div key={node.id}>
        <div
          draggable
          onDragStart={(e) => {
            const payload: CutDraggedResource[] = [
              {
                kind: "library_folder",
                path: node.id,
                label: node.relativePath,
                detail: node.description || l("全局资源库目录", "Global Library Folder"),
              },
            ];
            e.dataTransfer.effectAllowed = "copy";
            e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify(payload));
            e.dataTransfer.setData("text/plain", `@${node.id}`);
            setGlobalResourceDragging(true);
          }}
          className="group flex items-center gap-1 rounded-md px-1.5 py-1 text-[12px] cursor-pointer transition-colors"
          style={{
            paddingLeft: `${8 + depth * 14}px`,
            background: isSelected ? "var(--cut-accent-blue-light)" : "transparent",
            color: isSelected ? "var(--cut-heading)" : "var(--cut-text)",
          }}
          onClick={() => {
            selectFolder(node.rootId, node.id);
            onFolderSelectedMobile?.();
          }}
          title={node.description ? `${node.name} — ${node.description}` : node.name}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (hasChildren) toggleExpand(node.id);
            }}
            className="w-4 h-4 inline-flex items-center justify-center shrink-0 opacity-70"
            aria-label={isExpanded ? l("收起", "Collapse") : l("展开", "Expand")}
          >
            {hasChildren ? (
              isExpanded ? <CaretDown size={11} /> : <CaretRight size={11} />
            ) : null}
          </button>
          {isSelected ? (
            <FolderOpen size={14} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
          ) : (
            <Folder size={14} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
          )}
          <span className="truncate flex-1">{node.name}</span>
          {node.description && (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ background: "var(--cut-accent-green)" }}
              title={node.description}
            />
          )}
          <span className="text-[10.5px] cut-mono shrink-0" style={{ color: "var(--cut-text-muted)" }}>
            {node.itemCount}
          </span>
          {!node.readOnly && (
            <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setCreatingUnder({ rootId: node.rootId, parentId: node.id });
                  setNewFolderName("");
                  setNewFolderDesc("");
                }}
                className="p-0.5 rounded hover:opacity-80"
                title={l("新建子文件夹", "New subfolder")}
              >
                <FolderPlus size={12} />
              </button>
              <button
                type="button"
                disabled={busyId === node.id}
                onClick={(e) => {
                  e.stopPropagation();
                  void handleDeleteFolder(node);
                }}
                className="p-0.5 rounded hover:opacity-80"
                style={{ color: "var(--cut-accent-red, #ef4444)" }}
                title={l("删除托管文件夹", "Delete managed folder")}
              >
                <Trash size={12} />
              </button>
            </div>
          )}
        </div>
        {hasChildren && isExpanded && (
          <div>{node.children.map((child) => renderNode(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  const totalItems = roots.reduce((acc, r) => acc + r.itemCount, 0);

  return (
    <aside
      className={`${
        mobileVisible ? "flex w-full" : "hidden"
      } md:flex md:w-[248px] shrink-0 flex-col min-h-0`}
      style={{
        background: "var(--cut-bg)",
        borderRight: "1px solid var(--cut-border)",
      }}
    >
      <div className="p-2.5 space-y-1 flex-1 overflow-y-auto min-h-0">
        <button
          type="button"
          data-testid="library-all-items-btn"
          onClick={() => {
            selectRoot(null);
            onFolderSelectedMobile?.();
          }}
          className="w-full px-2.5 py-1.5 rounded-md flex items-center gap-2 text-[12px] font-medium transition-colors"
          style={{
            background: !selectedRootId && !selectedFolderId ? "var(--cut-accent-blue-light)" : "transparent",
            color: !selectedRootId && !selectedFolderId ? "var(--cut-heading)" : "var(--cut-text)",
          }}
        >
          <SquaresFour size={14} style={{ color: "var(--cut-accent-blue)" }} />
          <span className="flex-1 text-left truncate">{l("全部全局资源", "All Global Assets")}</span>
          <span className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-muted)" }}>
            {totalItems}
          </span>
        </button>

        <div className="pt-2 space-y-3">
          {tree.map(({ root, folders: rootFolders }) => {
            const isRootSelected = selectedRootId === root.id && !selectedFolderId;
            return (
              <div key={root.id} className="space-y-0.5">
                <div
                  className="group flex items-center gap-1.5 px-2 py-1 rounded-md text-[11.5px] font-semibold cursor-pointer"
                  style={{
                    background: isRootSelected ? "var(--cut-surface2)" : "transparent",
                    color: isRootSelected ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                  }}
                  onClick={() => {
                    selectRoot(root.id);
                    onFolderSelectedMobile?.();
                  }}
                  title={`${root.name} (${root.dir})`}
                >
                  <HardDrives
                    size={13}
                    className="shrink-0"
                    style={{
                      color: root.kind === "managed" ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
                    }}
                  />
                  <span className="truncate flex-1">{root.name}</span>
                  {root.readOnly && (
                    <span
                      className="inline-flex shrink-0 opacity-75"
                      title={l("只读外部挂载目录", "Read-only mounted directory")}
                    >
                      <LockSimple size={11} />
                    </span>
                  )}
                  <span className="text-[10px] cut-mono opacity-75">{root.itemCount}</span>
                  <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                    {!root.readOnly && (
                      <button
                        type="button"
                        data-testid="library-new-root-folder-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCreatingUnder({ rootId: root.id, parentId: null });
                          setNewFolderName("");
                          setNewFolderDesc("");
                        }}
                        className="p-0.5 rounded hover:opacity-80"
                        title={l("新建文件夹", "New folder")}
                      >
                        <FolderPlus size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === `scan:${root.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRescan(root);
                      }}
                      className="p-0.5 rounded hover:opacity-80"
                      title={l("重新扫描目录", "Rescan directory")}
                    >
                      <ArrowsClockwise
                        size={12}
                        className={busyId === `scan:${root.id}` ? "animate-spin" : ""}
                      />
                    </button>
                    {root.kind === "mounted" && (
                      <button
                        type="button"
                        disabled={busyId === `unmount:${root.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleUnmount(root);
                        }}
                        className="p-0.5 rounded hover:opacity-80"
                        style={{ color: "var(--cut-accent-red, #ef4444)" }}
                        title={l("卸载索引（不删除磁盘文件）", "Unmount index (keeps disk files)")}
                      >
                        <Plugs size={12} />
                      </button>
                    )}
                  </div>
                </div>

                {root.kind === "managed" &&
                  ((auditReport?.gaps.uncategorizedManagedCount ?? 0) > 0 ||
                    (selectedRootId === root.id && selectedFolderId === "__root__")) && (
                    <button
                      type="button"
                      data-testid="library-uncategorized-btn"
                      onClick={() => {
                        selectFolder(root.id, "__root__");
                        onFolderSelectedMobile?.();
                      }}
                      className="w-full flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] transition-colors text-left"
                      style={{
                        paddingLeft: "22px",
                        background:
                          selectedRootId === root.id && selectedFolderId === "__root__"
                            ? "var(--cut-accent-amber-light)"
                            : "transparent",
                        color:
                          selectedRootId === root.id && selectedFolderId === "__root__"
                            ? "var(--cut-accent-amber)"
                            : "var(--cut-text-secondary)",
                      }}
                    >
                      <Folder size={13} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
                      <span className="truncate flex-1">
                        {l("未归类（根目录）", "Uncategorized (Root)")}
                      </span>
                      <span className="text-[10px] cut-mono shrink-0">
                        {auditReport?.gaps.uncategorizedManagedCount ?? 0}
                      </span>
                    </button>
                  )}

                {rootFolders.length > 0 && (
                  <div className="space-y-0.5">{rootFolders.map((node) => renderNode(node, 0))}</div>
                )}
              </div>
            );
          })}
        </div>

        {creatingUnder && (
          <div
            className="mt-2 p-2.5 rounded-lg space-y-2"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border-light)",
            }}
          >
            <div className="text-[11px] font-medium" style={{ color: "var(--cut-heading)" }}>
              {l("新建托管文件夹", "New Managed Folder")}
            </div>
            <input
              type="text"
              autoFocus
              data-testid="library-new-folder-name"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") void handleCreateFolder();
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setCreatingUnder(null);
                }
              }}
              placeholder={l("文件夹名称，如：科技转场", "Folder name, e.g. Tech Transitions")}
              className="cut-input w-full h-7 px-2 text-[11.5px]"
            />
            <input
              type="text"
              data-testid="library-new-folder-desc"
              value={newFolderDesc}
              onChange={(e) => setNewFolderDesc(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") void handleCreateFolder();
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setCreatingUnder(null);
                }
              }}
              placeholder={l("文件夹描述（供 Agent 检索理解）", "Folder description (indexed for Agent)")}
              className="cut-input w-full h-7 px-2 text-[11.5px]"
            />
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setCreatingUnder(null)}
                className="cut-btn-ghost h-6 px-2 text-[11px]"
              >
                {l("取消", "Cancel")}
              </button>
              <button
                type="button"
                data-testid="library-new-folder-submit"
                disabled={!newFolderName.trim() || busyId === "create-folder"}
                onClick={() => void handleCreateFolder()}
                className="cut-btn-primary h-6 px-2.5 text-[11px]"
              >
                {l("创建", "Create")}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Inline Folder / Root Description & Notes Editor */}
      {(selectedFolder || selectedRoot) && (
        <div
          className="p-2.5 space-y-1.5 shrink-0"
          style={{
            borderTop: "1px solid var(--cut-border)",
            background: "var(--cut-surface)",
          }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-[11px] font-semibold truncate" style={{ color: "var(--cut-heading)" }}>
              {selectedFolder
                ? l(`文件夹描述 · ${selectedFolder.name}`, `Folder · ${selectedFolder.name}`)
                : l(`目录描述 · ${selectedRoot!.name}`, `Root · ${selectedRoot!.name}`)}
            </span>
            <button
              type="button"
              data-testid="library-save-folder-desc-btn"
              disabled={savingMeta}
              onClick={() => void handleSaveMeta()}
              className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
              style={{ color: "var(--cut-accent-green)" }}
            >
              <Check size={11} />
              <span>{l("保存", "Save")}</span>
            </button>
          </div>
          <textarea
            rows={2}
            data-testid="library-folder-desc-textarea"
            value={descDraft}
            onChange={(e) => setDescDraft(e.target.value)}
            placeholder={l(
              "描述这个文件夹的风格、适用镜头或音效用途，Agent 会优先读取此描述选素材…",
              "Describe what assets live here and when to use them (indexed for library_search)…",
            )}
            className="cut-input w-full px-2 py-1.5 text-[11px] resize-none"
          />
          {selectedFolder && (
            <input
              type="text"
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder={l("补充备注 / 使用规范（可选）", "Usage notes / guidelines (optional)")}
              className="cut-input w-full h-7 px-2 text-[11px]"
            />
          )}
        </div>
      )}

      <div
        className="p-2 shrink-0 flex items-center gap-1.5"
        style={{ borderTop: "1px solid var(--cut-border)" }}
      >
        <button
          type="button"
          data-testid="library-open-mount-btn"
          onClick={onOpenMountDialog}
          className="cut-btn-ghost flex-1 h-7 px-2 text-[11.5px] inline-flex items-center justify-center gap-1.5"
        >
          <HardDrives size={13} style={{ color: "var(--cut-accent-amber)" }} />
          <span>{l("挂载本地目录", "Mount Local Dir")}</span>
        </button>
      </div>
    </aside>
  );
}
