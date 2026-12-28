import { useEffect, useState } from "react";
import type { FsBrowseResponse } from "@cut/shared";
import {
  ArrowLeft,
  Check,
  FileHtml,
  Folder,
  FolderOpen,
  SpinnerGap,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import { localizeServerError, useI18n } from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";

interface ImportDirectoryModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (projectId: string) => void;
}

export function ImportDirectoryModal({ open, onClose, onImported }: ImportDirectoryModalProps) {
  const { locale, l } = useI18n();
  const { importProject } = useProjectStore();
  const [browse, setBrowse] = useState<FsBrowseResponse | null>(null);
  const [selectedDir, setSelectedDir] = useState<string>("");
  const [projectName, setProjectName] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (dirPath?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.browseFs(dirPath);
      setBrowse(res);
      setSelectedDir(res.currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("无法读取宿主机目录", "Failed to browse host directory"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setProjectName("");
    void loadDir();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleImport = async () => {
    if (!selectedDir.trim() || importing) return;
    setImporting(true);
    setError(null);
    try {
      const project = await importProject(
        selectedDir.trim(),
        projectName.trim() || undefined,
      );
      onClose();
      onImported(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("导入失败", "Import failed"));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.65)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={l("导入本地项目目录", "Import Host Directory")}
        className="w-full max-w-[600px] max-h-[82vh] flex flex-col rounded-xl overflow-hidden"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
        }}
      >
        <div
          className="flex items-center justify-between px-5 py-3.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div>
            <h2
              className="text-[14px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--cut-heading)" }}
            >
              {l("导入本地项目目录", "Import Host Directory")}
            </h2>
            <p className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "就地挂载现有的 HyperFrames 或 HTML 项目文件夹，不会移动原有文件",
                "Mount an existing HyperFrames or HTML folder in-place without moving files",
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cut-btn-ghost p-1.5"
            aria-label={l("关闭弹窗", "Close modal")}
          >
            <X size={16} />
          </button>
        </div>

        {/* Root quick-jumps + current path */}
        <div
          className="px-4 py-2.5 flex items-center gap-2 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <button
            type="button"
            disabled={!browse?.parentPath || loading}
            onClick={() => browse?.parentPath && void loadDir(browse.parentPath)}
            className="cut-btn-secondary h-7 px-2 text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40"
          >
            <ArrowLeft size={12} />
            {l("上级", "Up")}
          </button>

          <div
            className="flex-1 min-w-0 px-2.5 py-1 rounded text-[11.5px] cut-mono truncate"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text)",
            }}
            title={browse?.currentPath}
          >
            {browse?.currentPath ?? l("正在读取…", "Loading…")}
          </div>

          {browse?.roots.map((root) => (
            <button
              key={root}
              type="button"
              onClick={() => void loadDir(root)}
              className="cut-btn-ghost h-7 px-2 text-[11px] cut-mono shrink-0"
              title={root}
            >
              {root.split("/").filter(Boolean).pop() || "/"}
            </button>
          ))}
        </div>

        {/* Directory list */}
        <div className="flex-1 overflow-y-auto cut-scroll p-2 min-h-[240px]">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
              <SpinnerGap size={15} className="animate-spin" />
              <span style={{ color: "var(--cut-text-secondary)" }}>
                {l("正在读取目录…", "Reading directory…")}
              </span>
            </div>
          ) : browse && browse.entries.length > 0 ? (
            <div className="space-y-0.5">
              {browse.entries.map((entry) => {
                const isSelected = selectedDir === entry.path;
                const isReadyProject = entry.hasIndexHtml || entry.hasHyperframesConfig;
                return (
                  <div
                    key={entry.path}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-md cursor-pointer transition-colors"
                    style={{
                      background: isSelected ? "var(--cut-surface2)" : "transparent",
                      border: `1px solid ${
                        isSelected ? "var(--cut-border-light)" : "transparent"
                      }`,
                    }}
                    onClick={() => setSelectedDir(entry.path)}
                    onDoubleClick={() => void loadDir(entry.path)}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isSelected ? (
                        <FolderOpen
                          size={15}
                          weight="fill"
                          style={{ color: "var(--cut-accent-green)" }}
                        />
                      ) : (
                        <Folder size={15} style={{ color: "var(--cut-text-secondary)" }} />
                      )}
                      <span
                        className="text-[12.5px] truncate"
                        style={{
                          color: isSelected ? "var(--cut-heading)" : "var(--cut-text)",
                          fontWeight: isSelected ? 500 : 400,
                        }}
                      >
                        {entry.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {entry.hasHyperframesConfig && (
                        <span
                          className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          hyperframes.json
                        </span>
                      )}
                      {entry.hasIndexHtml && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] cut-mono px-1.5 py-0.5 rounded"
                          style={{
                            background: "var(--cut-accent-blue-light)",
                            border: "1px solid var(--cut-accent-blue-border)",
                            color: "var(--cut-accent-blue)",
                          }}
                        >
                          <FileHtml size={11} />
                          index.html
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void loadDir(entry.path);
                        }}
                        className="cut-btn-ghost px-2 py-0.5 text-[11px] whitespace-nowrap"
                        style={{
                          color: isReadyProject
                            ? "var(--cut-text)"
                            : "var(--cut-text-secondary)",
                        }}
                      >
                        {l("进入", "Open")}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              className="py-12 text-center text-[12px]"
              style={{ color: "var(--cut-text-tertiary)" }}
            >
              {l(
                "当前目录下没有子文件夹，您仍可直接导入当前目录。",
                "No subdirectories found here. You can still import the current directory.",
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="p-4 space-y-3 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderTop: "1px solid var(--cut-border)",
          }}
        >
          {error && (
            <div
              className="flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
              style={{
                background: "var(--cut-accent-red-light)",
                border: "1px solid var(--cut-accent-red-border)",
                color: "var(--cut-accent-red)",
              }}
            >
              <WarningCircle size={14} />
              <span>{localizeServerError(error, locale)}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label
                className="block text-[11px] mb-1"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("已选目录", "Selected Directory")}
              </label>
              <input
                type="text"
                value={selectedDir}
                onChange={(e) => setSelectedDir(e.target.value)}
                className="cut-input w-full h-8 px-2.5 text-[11.5px] cut-mono"
              />
            </div>
            <div>
              <label
                className="block text-[11px] mb-1"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("项目名称（可选）", "Display Name (Optional)")}
              </label>
              <input
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder={l("默认自动读取文件夹名称", "Auto-detect from folder")}
                className="cut-input w-full h-8 px-2.5 text-[12px]"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={onClose} className="cut-btn-secondary h-8 px-3 text-[12px]">
              {l("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={!selectedDir.trim() || importing}
              onClick={() => void handleImport()}
              className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5"
            >
              {importing ? <SpinnerGap size={13} className="animate-spin" /> : <Check size={13} />}
              {l("导入目录", "Import Directory")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
