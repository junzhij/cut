import { useCallback, useEffect, useRef, useState } from "react";
import type { FsBrowseResponse } from "@cut/shared";
import {
  ArrowUp,
  Folder,
  FolderOpen,
  HardDrives,
  ShieldCheck,
  SpinnerGap,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../../hooks/useModalFocusTrap";
import { api } from "../../../lib/api";
import { getDesktopBridge, useDesktopState, useIsDesktop } from "../../../lib/desktopBridge";
import { isImeComposing, localizeServerError, useI18n } from "../../../lib/i18n";

interface MountFolderDialogProps {
  open: boolean;
  onClose: () => void;
  onMounted: (result: { rootName: string; added: number; foldersAdded: number }) => void;
}

export function MountFolderDialog({ open, onClose, onMounted }: MountFolderDialogProps) {
  const { locale, l } = useI18n();
  const isDesktop = useIsDesktop();
  const desktopRuntime = useDesktopState();
  const isLocalDesktopMode = isDesktop && desktopRuntime?.activeProfile.mode === "local";
  const [browse, setBrowse] = useState<FsBrowseResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dirInput, setDirInput] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [descInput, setDescInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const dirInputRef = useRef<HTMLInputElement | null>(null);
  const userEditedDirRef = useRef(false);
  const browseSeqRef = useRef(0);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: dirInputRef,
  });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.defaultPrevented) return;
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  const loadDir = useCallback(
    async (targetPath?: string, forceInput = false) => {
      const seq = ++browseSeqRef.current;
      // Choosing a folder replaces the typed path, but text typed while it loads wins
      if (forceInput) userEditedDirRef.current = false;
      setLoading(true);
      setError(null);
      try {
        const res = await api.browseFs(targetPath);
        if (seq !== browseSeqRef.current) return;
        setBrowse(res);
        if (!userEditedDirRef.current) setDirInput(res.currentPath);
      } catch (err) {
        if (seq !== browseSeqRef.current) return;
        setError(localizeServerError(err instanceof Error ? err.message : String(err), locale));
      } finally {
        if (seq === browseSeqRef.current) setLoading(false);
      }
    },
    [locale],
  );

  useEffect(() => {
    if (!open) return;
    userEditedDirRef.current = false;
    setNameInput("");
    setDescInput("");
    setError(null);
    void loadDir(undefined, false);
  }, [open, loadDir]);

  if (!open) return null;

  const handleNativePickDirectory = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const picked = await bridge.pickDirectory({
        title: l("选择本地素材文件夹", "Select Local Asset Folder"),
        defaultPath: dirInput.trim() || undefined,
      });
      if (picked) {
        setDirInput(picked);
        void loadDir(picked, true);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handleMount = async () => {
    const dir = dirInput.trim();
    if (!dir) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.mountLibraryRoot({
        dir,
        name: nameInput.trim() || undefined,
        description: descInput.trim() || undefined,
      });
      onMounted({
        rootName: res.root.name,
        added: res.scan.added,
        foldersAdded: res.scan.foldersAdded,
      });
      onClose();
    } catch (err) {
      setError(localizeServerError(err instanceof Error ? err.message : String(err), locale));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.56)", backdropFilter: "blur(4px)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={l("挂载本地素材目录", "Mount Local Asset Directory")}
        className="w-full max-w-[600px] rounded-xl overflow-hidden flex flex-col max-h-[82vh]"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.45)",
        }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <HardDrives size={16} style={{ color: "var(--cut-accent-amber)" }} />
            <h3 className="text-[13.5px] font-semibold truncate" style={{ color: "var(--cut-heading)" }}>
              {l("挂载外部本地目录（只读索引）", "Mount External Local Folder (Read-Only Index)")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
            aria-label={l("关闭", "Close")}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-1">
          <div
            className="px-3 py-2 rounded-lg text-[11.5px] flex items-start gap-2"
            style={{
              background: "var(--cut-accent-green-light)",
              border: "1px solid var(--cut-accent-green-border)",
              color: "var(--cut-text)",
            }}
          >
            <ShieldCheck size={15} className="shrink-0 mt-0.5" style={{ color: "var(--cut-accent-green)" }} />
            <span>
              {l(
                "安全只读挂载：仅建立 SQLite 检索索引并保留原目录树，不拷贝大视频，编辑文件夹/素材描述或取消挂载均不会修改或删除磁盘原文件。",
                "Non-destructive read-only mount: indexes files and folder structure in SQLite without duplicating large videos. Editing descriptions/tags or unmounting never touches files on disk.",
              )}
            </span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11.5px] font-medium block" style={{ color: "var(--cut-text-secondary)" }}>
              {l("宿主机目录路径", "Host Directory Path")}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={dirInputRef}
                type="text"
                data-testid="library-mount-dir-input"
                value={dirInput}
                onChange={(e) => {
                  userEditedDirRef.current = true;
                  setDirInput(e.target.value);
                }}
                placeholder="/mnt/data/footage"
                className="cut-input flex-1 h-8 px-2.5 text-[12px] cut-mono"
              />
              <button
                type="button"
                onClick={() => void loadDir(dirInput, true)}
                className="cut-btn-ghost h-8 px-2.5 text-[11.5px]"
              >
                {l("浏览", "Browse")}
              </button>
              {isLocalDesktopMode && (
                <button
                  type="button"
                  data-testid="library-mount-native-pick-btn"
                  onClick={() => void handleNativePickDirectory()}
                  className="cut-btn-secondary h-8 px-2.5 text-[11.5px] whitespace-nowrap shrink-0"
                >
                  {l("选择本地文件夹…", "Choose Folder…")}
                </button>
              )}
              {browse?.parentPath && (
                <button
                  type="button"
                  onClick={() => void loadDir(browse.parentPath!, true)}
                  className="cut-btn-ghost h-8 w-8 inline-flex items-center justify-center"
                  title={l("返回上级目录", "Parent directory")}
                >
                  <ArrowUp size={13} />
                </button>
              )}
            </div>
          </div>

          <div
            className="rounded-lg overflow-y-auto max-h-[190px] p-1"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            {loading ? (
              <div className="py-8 flex items-center justify-center gap-2 text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                <SpinnerGap size={14} className="animate-spin" />
                {l("正在读取目录…", "Reading directory…")}
              </div>
            ) : !browse || browse.entries.length === 0 ? (
              <div className="py-6 text-center text-[11.5px]" style={{ color: "var(--cut-text-muted)" }}>
                {l("当前目录下没有子目录，可直接挂载此路径", "No subdirectories here; you can mount this path directly")}
              </div>
            ) : (
              <div className="space-y-0.5">
                {browse.entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    onClick={() => void loadDir(entry.path, true)}
                    className="w-full px-2.5 py-1.5 rounded-md text-left flex items-center gap-2 text-[12px] hover:opacity-90 transition-colors"
                    style={{ color: "var(--cut-text)" }}
                  >
                    <Folder size={14} style={{ color: "var(--cut-accent-amber)" }} className="shrink-0" />
                    <span className="truncate flex-1">{entry.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11.5px] font-medium block" style={{ color: "var(--cut-text-secondary)" }}>
                {l("显示名称（可选）", "Display Name (optional)")}
              </label>
              <input
                type="text"
                data-testid="library-mount-name-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder={l("例如：实拍素材盘 / BGM 归档", "e.g. Footage Drive / BGM Archive")}
                className="cut-input w-full h-8 px-2.5 text-[12px]"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11.5px] font-medium block" style={{ color: "var(--cut-text-secondary)" }}>
                {l("根目录描述（供 Agent 检索理解）", "Root Description (for Agent discovery)")}
              </label>
              <input
                type="text"
                data-testid="library-mount-desc-input"
                value={descInput}
                onChange={(e) => setDescInput(e.target.value)}
                placeholder={l("例如：4K 航拍与产品实拍参考片", "e.g. 4K aerial & product studio shots")}
                className="cut-input w-full h-8 px-2.5 text-[12px]"
              />
            </div>
          </div>

          {error && (
            <div
              className="px-3 py-2 rounded-lg text-[11.5px]"
              style={{
                background: "var(--cut-accent-red-light, rgba(239,68,68,0.12))",
                border: "1px solid var(--cut-accent-red, #ef4444)",
                color: "var(--cut-accent-red, #ef4444)",
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div
          className="px-4 py-3 flex items-center justify-end gap-2 shrink-0"
          style={{ borderTop: "1px solid var(--cut-border)" }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="cut-btn-ghost h-8 px-3 text-[12px]"
          >
            {l("取消", "Cancel")}
          </button>
          <button
            type="button"
            data-testid="library-mount-confirm-btn"
            onClick={() => void handleMount()}
            disabled={submitting || !dirInput.trim()}
            className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5"
          >
            {submitting ? <SpinnerGap size={13} className="animate-spin" /> : <FolderOpen size={13} />}
            <span>{submitting ? l("扫描索引中…", "Scanning…") : l("挂载并扫描", "Mount & Scan")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
