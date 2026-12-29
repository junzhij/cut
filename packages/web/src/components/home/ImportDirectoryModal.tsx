import { useEffect, useMemo, useRef, useState } from "react";
import type { FsBrowseResponse } from "@cut/shared";
import {
  ArrowLeft,
  CaretRight,
  Check,
  FileHtml,
  Folder,
  FolderOpen,
  FunnelSimple,
  MagnifyingGlass,
  SpinnerGap,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api } from "../../lib/api";
import { getDesktopBridge, useDesktopState, useIsDesktop } from "../../lib/desktopBridge";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";
import { buildPathBreadcrumbs, findContainingRoot } from "./projectListUtils";

interface ImportDirectoryModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (projectId: string) => void;
}

export function ImportDirectoryModal({ open, onClose, onImported }: ImportDirectoryModalProps) {
  const { locale, isZh, l } = useI18n();
  const { importProject } = useProjectStore();
  const isDesktop = useIsDesktop();
  const desktopRuntime = useDesktopState();
  const isLocalDesktopMode = isDesktop && desktopRuntime?.activeProfile.mode === "local";
  const [browse, setBrowse] = useState<FsBrowseResponse | null>(null);
  const [selectedDir, setSelectedDir] = useState<string>("");
  const [projectName, setProjectName] = useState<string>("");
  const [dirQuery, setDirQuery] = useState<string>("");
  const [readyOnly, setReadyOnly] = useState<boolean>(false);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const shouldRestoreFocusRef = useRef(true);
  const knownReadyRef = useRef<Map<string, { hasHyperframesConfig: boolean; hasIndexHtml: boolean }>>(
    new Map(),
  );

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: filterInputRef,
    shouldRestoreFocusRef,
  });

  const loadDir = async (dirPath?: string) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.browseFs(dirPath);
      if (seq !== loadSeqRef.current) return;
      for (const entry of res.entries) {
        if (entry.hasHyperframesConfig || entry.hasIndexHtml) {
          knownReadyRef.current.set(entry.path, {
            hasHyperframesConfig: entry.hasHyperframesConfig,
            hasIndexHtml: entry.hasIndexHtml,
          });
        }
      }
      setBrowse(res);
      setSelectedDir(res.currentPath);
      setDirQuery("");
      setReadyOnly(false);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(
        err instanceof Error
          ? err.message
          : l("无法读取宿主机目录", "Failed to browse host directory"),
      );
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (!open) return;
    setProjectName("");
    setDirQuery("");
    setReadyOnly(false);
    void loadDir();
  }, [open]);

  const requestClose = () => {
    if (importing) return;
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Escape") return;
      if (importing) {
        e.preventDefault();
        return;
      }
      if (document.activeElement === filterInputRef.current && dirQuery.length > 0) {
        e.preventDefault();
        setDirQuery("");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, dirQuery, importing]);

  const entries = browse?.entries ?? [];
  const readyCount = useMemo(
    () => entries.filter((entry) => entry.hasHyperframesConfig || entry.hasIndexHtml).length,
    [entries],
  );

  const visibleEntries = useMemo(() => {
    const q = dirQuery.trim().toLowerCase();
    return entries.filter((entry) => {
      if (readyOnly && !entry.hasHyperframesConfig && !entry.hasIndexHtml) return false;
      if (q && !entry.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [entries, dirQuery, readyOnly]);

  const breadcrumbs = useMemo(
    () => (browse ? buildPathBreadcrumbs(browse.currentPath, browse.roots) : []),
    [browse],
  );

  const activeRoot = useMemo(
    () => (browse ? findContainingRoot(browse.currentPath, browse.roots) : null),
    [browse],
  );

  const selectedReadiness = useMemo(() => {
    const direct = entries.find((entry) => entry.path === selectedDir);
    if (direct) {
      return {
        hasHyperframesConfig: direct.hasHyperframesConfig,
        hasIndexHtml: direct.hasIndexHtml,
      };
    }
    return knownReadyRef.current.get(selectedDir.trim()) ?? null;
  }, [entries, selectedDir]);

  const canBrowseTypedDir = Boolean(
    selectedDir.trim() && browse && selectedDir.trim() !== browse.currentPath,
  );

  if (!open) return null;

  const handleNativePickDir = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const picked = await bridge.pickDirectory({
        title: l("选择本地项目目录", "Select Local Project Directory"),
        defaultPath: selectedDir.trim() || undefined,
      });
      if (picked) {
        setSelectedDir(picked);
        setError(null);
        void loadDir(picked);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handleImport = async () => {
    if (!selectedDir.trim() || importing) return;
    setImporting(true);
    setError(null);
    try {
      const project = await importProject(
        selectedDir.trim(),
        projectName.trim() || undefined,
      );
      shouldRestoreFocusRef.current = false;
      onClose();
      onImported(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("导入失败", "Import failed"));
    } finally {
      setImporting(false);
    }
  };

  const hasDirFilter = dirQuery.trim().length > 0 || readyOnly;

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={l("导入本地项目目录", "Import Host Directory")}
        className="cut-modal-panel w-full max-w-[640px] max-h-[86dvh] flex flex-col rounded-xl overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="min-w-0">
            <h2
              className="text-[14.5px] font-semibold tracking-[-0.015em]"
              style={{ color: "var(--cut-heading)" }}
            >
              {l("导入本地项目目录", "Import Host Directory")}
            </h2>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "就地挂载现有的 HyperFrames 或 HTML 文件夹（不移动原文件）",
                "Mount an existing HyperFrames or HTML folder in-place without moving files",
              )}
            </p>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={requestClose}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
            aria-label={l("关闭弹窗", "Close modal")}
          >
            <X size={15} />
          </button>
        </div>

        {/* Navigation: Up + interactive breadcrumbs + allowed roots */}
        <div
          className="px-4 py-2.5 space-y-2 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              disabled={!browse?.parentPath || loading}
              onClick={() => browse?.parentPath && void loadDir(browse.parentPath)}
              className="cut-btn-secondary h-7 px-2 text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <ArrowLeft size={12} />
              {l("上级", "Up")}
            </button>

            <nav
              aria-label={l("当前路径导航", "Current path breadcrumbs")}
              className="flex-1 min-w-0 h-7 px-2.5 rounded-md flex items-center gap-1 overflow-x-auto cut-scroll"
              style={{
                background: "var(--cut-surface)",
                border: "1px solid var(--cut-border)",
              }}
              title={browse?.currentPath}
            >
              {breadcrumbs.length > 0 ? (
                breadcrumbs.map((crumb, idx) => (
                  <span key={crumb.path} className="inline-flex items-center gap-1 shrink-0">
                    {idx > 0 && (
                      <CaretRight
                        size={10}
                        style={{ color: "var(--cut-text-tertiary)" }}
                        aria-hidden="true"
                      />
                    )}
                    {crumb.clickable ? (
                      <button
                        type="button"
                        onClick={() => void loadDir(crumb.path)}
                        className="text-[11.5px] cut-mono hover:underline rounded px-0.5"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {crumb.label}
                      </button>
                    ) : browse && selectedDir !== browse.currentPath ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDir(browse.currentPath);
                          if (error) setError(null);
                        }}
                        title={l("重新选中当前目录", "Select current directory")}
                        className="text-[11.5px] cut-mono font-medium hover:underline rounded px-0.5"
                        style={{ color: "var(--cut-heading)" }}
                      >
                        {crumb.label}
                      </button>
                    ) : (
                      <span
                        className="text-[11.5px] cut-mono font-medium"
                        style={{ color: "var(--cut-heading)" }}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </span>
                ))
              ) : (
                <span className="text-[11.5px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                  {l("正在读取…", "Loading…")}
                </span>
              )}
            </nav>
          </div>

          {/* Root shortcuts + local folder filter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {browse && browse.roots.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 min-w-0">
                <span
                  className="text-[10px] cut-mono uppercase tracking-[0.04em] mr-0.5"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("根目录", "Roots")}
                </span>
                {browse.roots.map((root) => {
                  const normRoot = root.replace(/\/+$/, "") || "/";
                  const isActiveRoot = activeRoot === normRoot;
                  return (
                    <button
                      key={root}
                      type="button"
                      onClick={() => void loadDir(root)}
                      className="h-6 px-2 rounded text-[11px] cut-mono transition-colors shrink-0"
                      style={{
                        background: isActiveRoot ? "var(--cut-surface2)" : "transparent",
                        border: `1px solid ${
                          isActiveRoot ? "var(--cut-border-light)" : "var(--cut-border)"
                        }`,
                        color: isActiveRoot ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                      title={root}
                    >
                      {root.split("/").filter(Boolean).pop() || "/"}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="flex items-center gap-1.5 ml-auto flex-1 sm:flex-initial justify-end min-w-[180px]">
              <div className="relative flex-1 sm:w-44">
                <MagnifyingGlass
                  size={12}
                  className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
                  style={{ color: "var(--cut-text-tertiary)" }}
                />
                <input
                  ref={filterInputRef}
                  type="text"
                  data-testid="import-dir-filter"
                  value={dirQuery}
                  onChange={(e) => setDirQuery(e.target.value)}
                  placeholder={l("筛选子目录…", "Filter folders…")}
                  className="cut-input w-full h-6 pl-6 pr-6 text-[11px]"
                />
                {dirQuery && (
                  <button
                    type="button"
                    onClick={() => setDirQuery("")}
                    aria-label={l("清除筛选", "Clear filter")}
                    className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded hover:opacity-80"
                    style={{ color: "var(--cut-text-tertiary)" }}
                  >
                    <X size={10} />
                  </button>
                )}
              </div>

              <button
                type="button"
                data-testid="import-ready-only"
                onClick={() => setReadyOnly((v) => !v)}
                className="h-6 px-2 rounded text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                style={{
                  background: readyOnly ? "var(--cut-accent-green-light)" : "var(--cut-surface)",
                  border: `1px solid ${
                    readyOnly ? "var(--cut-accent-green-border)" : "var(--cut-border)"
                  }`,
                  color: readyOnly ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                }}
                title={l("仅显示包含 hyperframes.json 或 index.html 的目录", "Show only folders with hyperframes.json or index.html")}
              >
                <FunnelSimple size={11} weight={readyOnly ? "fill" : "regular"} />
                <span>
                  {isZh ? `可导入 (${readyCount})` : `Ready (${readyCount})`}
                </span>
              </button>
            </div>
          </div>
        </div>

        {/* Directory list */}
        <div className="flex-1 overflow-y-auto cut-scroll p-2 min-h-[220px]">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
              <SpinnerGap size={15} className="animate-spin" style={{ color: "var(--cut-accent-green)" }} />
              <span style={{ color: "var(--cut-text-secondary)" }}>
                {l("正在读取目录…", "Reading directory…")}
              </span>
            </div>
          ) : visibleEntries.length > 0 ? (
            <div
              role="listbox"
              aria-label={l("子目录列表", "Subdirectories")}
              className="space-y-0.5"
            >
              {visibleEntries.map((entry) => {
                const isSelected = selectedDir === entry.path;
                const isReadyProject = entry.hasIndexHtml || entry.hasHyperframesConfig;
                return (
                  <div
                    key={entry.path}
                    role="option"
                    aria-selected={isSelected}
                    tabIndex={0}
                    data-selected={isSelected ? "true" : "false"}
                    className="cut-dir-row flex items-center justify-between gap-2 px-3 py-2 rounded-lg cursor-pointer"
                    onClick={() => {
                      setSelectedDir(entry.path);
                      if (error) setError(null);
                    }}
                    onDoubleClick={() => void loadDir(entry.path)}
                    onKeyDown={(e) => {
                      if (e.key === " ") {
                        e.preventDefault();
                        setSelectedDir(entry.path);
                        if (error) setError(null);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        void loadDir(entry.path);
                      }
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {isSelected ? (
                        <FolderOpen
                          size={15}
                          weight="fill"
                          className="shrink-0"
                          style={{ color: "var(--cut-accent-green)" }}
                        />
                      ) : (
                        <Folder
                          size={15}
                          className="shrink-0"
                          style={{
                            color: isReadyProject
                              ? "var(--cut-heading)"
                              : "var(--cut-text-secondary)",
                          }}
                        />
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
                      {isSelected && (
                        <span
                          className="text-[9.5px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          {l("已选", "selected")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {entry.hasHyperframesConfig && (
                        <span
                          className="text-[10px] cut-mono px-1.5 py-0.5 rounded inline-flex whitespace-nowrap"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          <span className="sm:hidden">hf.json</span>
                          <span className="hidden sm:inline">hyperframes.json</span>
                        </span>
                      )}
                      {entry.hasIndexHtml && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap"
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
                        className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-0.5 whitespace-nowrap"
                        style={{
                          color: isReadyProject
                            ? "var(--cut-text)"
                            : "var(--cut-text-secondary)",
                        }}
                      >
                        {l("进入", "Open")}
                        <CaretRight size={10} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : hasDirFilter ? (
            <div className="py-10 text-center space-y-2">
              <div className="text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
                {l("当前筛选条件下没有匹配的文件夹", "No folders match the current filter")}
              </div>
              <button
                type="button"
                onClick={() => {
                  setDirQuery("");
                  setReadyOnly(false);
                }}
                className="cut-btn-secondary h-7 px-2.5 text-[11px]"
              >
                {l("重置筛选", "Reset filter")}
              </button>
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
              role="alert"
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-[12px]"
              style={{
                background: "var(--cut-accent-red-light)",
                border: "1px solid var(--cut-accent-red-border)",
                color: "var(--cut-accent-red)",
              }}
            >
              <WarningCircle size={14} className="shrink-0" />
              <span>{localizeServerError(error, locale)}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="cut-import-selected-dir"
                  className="block text-[11px]"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("已选目录", "Selected Directory")}
                </label>
                {selectedReadiness &&
                  (selectedReadiness.hasHyperframesConfig || selectedReadiness.hasIndexHtml) && (
                    <span
                      data-testid="import-selected-readiness"
                      className="text-[10px] cut-mono"
                      style={{ color: "var(--cut-accent-green)" }}
                    >
                      {selectedReadiness.hasHyperframesConfig ? "HyperFrames" : "HTML"}
                    </span>
                  )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  id="cut-import-selected-dir"
                  type="text"
                  value={selectedDir}
                  onChange={(e) => {
                    setSelectedDir(e.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === "Enter" && selectedDir.trim()) {
                      e.preventDefault();
                      if (canBrowseTypedDir) {
                        void loadDir(selectedDir.trim());
                      } else {
                        void handleImport();
                      }
                    }
                  }}
                  className="cut-input flex-1 min-w-0 h-8 px-2.5 text-[11.5px] cut-mono"
                />
                {canBrowseTypedDir && (
                  <button
                    type="button"
                    data-testid="import-go-dir"
                    disabled={loading}
                    onClick={() => void loadDir(selectedDir.trim())}
                    className="cut-btn-secondary h-8 px-2 text-[11px] whitespace-nowrap shrink-0"
                    title={l("浏览该目录", "Browse this directory")}
                  >
                    {l("前往", "Go")}
                  </button>
                )}
              </div>
            </div>
            <div>
              <label
                htmlFor="cut-import-project-name"
                className="block text-[11px] mb-1"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("项目名称（可选）", "Display Name (Optional)")}
              </label>
              <input
                id="cut-import-project-name"
                type="text"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleImport();
                  }
                }}
                placeholder={l("默认自动读取文件夹名称", "Auto-detect from folder")}
                className="cut-input w-full h-8 px-2.5 text-[12px]"
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span
              className="text-[10.5px] cut-mono hidden sm:inline truncate"
              style={{ color: "var(--cut-text-tertiary)" }}
            >
              {l("双击文件夹进入浏览 · 单击选中待挂载", "Double-click to open · Click to select")}
            </span>
            <div className="flex items-center gap-2 ml-auto">
              {isLocalDesktopMode && (
                <button
                  type="button"
                  data-testid="import-native-pick-dir-btn"
                  disabled={importing}
                  onClick={() => void handleNativePickDir()}
                  className="cut-btn-secondary h-8 px-3 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FolderOpen size={13} />
                  <span>{l("选择本地项目目录…", "Choose Local Folder…")}</span>
                </button>
              )}
              <button
                type="button"
                disabled={importing}
                onClick={requestClose}
                className="cut-btn-secondary h-8 px-3 text-[12px]"
              >
                {l("取消", "Cancel")}
              </button>
              <button
                type="button"
                disabled={!selectedDir.trim() || importing}
                onClick={() => void handleImport()}
                className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                {importing ? <SpinnerGap size={13} className="animate-spin" /> : <Check size={13} />}
                {l("导入目录", "Import Directory")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
