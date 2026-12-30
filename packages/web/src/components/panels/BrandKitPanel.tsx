import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BRAND_KIT_PRESETS,
  type BrandColorRole,
  type BrandColorToken,
  type BrandKitDocument,
  type BrandKitSyncStatus,
  type GlobalBrandKitSummary,
} from "@cut/shared";
import {
  AppWindow,
  ArrowCounterClockwise,
  ArrowsClockwise,
  ArrowSquareOut,
  CaretDown,
  Check,
  CloudArrowDown,
  CloudArrowUp,
  Code,
  Copy,
  FloppyDisk,
  FolderPlus,
  Image,
  LinkBreak,
  Palette,
  PlugsConnected,
  Plus,
  Sparkle,
  SpinnerGap,
  Swatches,
  TextAa,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { useBrandFontFaces } from "../../hooks/useBrandFontFaces";
import { api } from "../../lib/api";
import { copyTextSafe } from "../../lib/clipboard";
import {
  isImeComposing,
  localizeBrandPacing,
  localizeBrandPreset,
  localizeColorRole,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { broadcastBrandKitSync } from "../../lib/windowSync";
import { useBrandKitStore } from "../../stores/brandKitStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { formatFileSize } from "../home/projectListUtils";
import {
  buildBrandKitMarkdownPreview,
  deriveFontFamilyFromFilename,
  findInvalidBrandColors,
  getBrandTriSwatchFromColors,
  hexLuminance,
  isValidHexColor,
  normalizeHex6,
  sanitizeFontFamilyName,
} from "./panelUtils";

interface BrandKitPanelProps {
  projectId: string;
  onClose: () => void;
  embeddedInFloating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

const COLOR_ROLES: BrandColorRole[] = [
  "background",
  "surface",
  "text",
  "accent",
  "neutral",
  "main",
  "secondary",
];

const PACING_OPTIONS = ["snappy", "editorial", "cinematic", "playful"] as const;

function MiniTriSwatch({ colors }: { colors: readonly BrandColorToken[] }) {
  const [bg, ink, accent] = getBrandTriSwatchFromColors(colors);
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center overflow-hidden rounded-[3px] shrink-0"
      style={{
        width: 20,
        height: 10,
        border: "1px solid var(--cut-border-light)",
      }}
    >
      <span className="h-full w-[10px]" style={{ background: bg }} />
      <span className="h-full w-[5px]" style={{ background: ink }} />
      <span className="h-full w-[5px]" style={{ background: accent }} />
    </span>
  );
}

export function BrandKitPanel({
  projectId,
  onClose,
  embeddedInFloating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: BrandKitPanelProps) {
  const { locale, isZh, l } = useI18n();
  const sendMessage = useSessionStore((s) => s.sendMessage);
  const { openBrandKitStudio } = useUiStore();
  const { loadProjectFiles } = useProjectStore();
  const {
    globalKits,
    revision,
    projectMountRevision,
    undoSnapshotByProject,
    loadGlobalKits,
    bumpRevision,
    setProjectBound,
    setUndoSnapshot,
  } = useBrandKitStore();
  const mountRev = projectMountRevision[projectId] ?? 0;
  const activeUndoSnapshot = undoSnapshotByProject[projectId] ?? null;

  const [bound, setBound] = useState(false);
  const [kit, setKit] = useState<BrandKitDocument | null>(null);
  const [syncStatus, setSyncStatus] = useState<BrandKitSyncStatus>("unbound");
  const [globalBrandKit, setGlobalBrandKit] = useState<GlobalBrandKitSummary | null>(null);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [mounting, setMounting] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [dirty, setDirty] = useState(false);

  const [uploadingRole, setUploadingRole] = useState<"logo" | "font" | null>(null);
  const [deletingAssetName, setDeletingAssetName] = useState<string | null>(null);
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [savedToast, setSavedToast] = useState<string | null>(null);
  const [newRule, setNewRule] = useState("");
  const [invalidHexNames, setInvalidHexNames] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [switchPickerOpen, setSwitchPickerOpen] = useState(false);
  const [confirmDetach, setConfirmDetach] = useState(false);
  const [confirmPushOverwrite, setConfirmPushOverwrite] = useState(false);

  const [saveAsNewOpen, setSaveAsNewOpen] = useState(false);
  const [saveAsNewName, setSaveAsNewName] = useState("");

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // Live @font-face injection for uploaded project fonts
  useBrandFontFaces(
    bound && kit ? `brand-panel-${projectId}` : "brand-panel-none",
    bound && kit ? kit.assets : undefined,
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const applyServerState = useCallback(
    (
      res: {
        bound: boolean;
        brandKit: BrandKitDocument | null;
        syncStatus: BrandKitSyncStatus;
        globalBrandKit: GlobalBrandKitSummary | null;
      },
      options?: { preserveDirtyDraft?: boolean },
    ) => {
      setBound(res.bound);
      setSyncStatus(res.syncStatus);
      setGlobalBrandKit(res.globalBrandKit);
      setProjectBound(projectId, res.bound);
      if (res.syncStatus === "update_available") {
        setSavedToast(null);
      }
      if (!res.bound || !res.brandKit) {
        setKit(null);
        setDirty(false);
      } else if (!options?.preserveDirtyDraft || !dirtyRef.current) {
        setKit(res.brandKit);
        setDirty(false);
      }
    },
    [projectId, setProjectBound],
  );

  const loadKit = useCallback(
    async (options?: { silent?: boolean; preserveDirtyDraft?: boolean }) => {
      if (!options?.silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await api.getBrandKit(projectId);
        applyServerState(res, { preserveDirtyDraft: options?.preserveDirtyDraft });
        if (!options?.silent) {
          setInvalidHexNames(null);
          setSavedToast(null);
        }
      } catch (err) {
        if (!options?.silent) {
          const zh = useUiStore.getState().locale === "zh-CN";
          setError(
            err instanceof Error
              ? err.message
              : zh
                ? "加载品牌规范失败"
                : "Failed to load brand kit",
          );
        }
      } finally {
        if (!options?.silent) {
          setLoading(false);
        }
      }
    },
    [projectId, applyServerState],
  );

  useEffect(() => {
    setConfirmDetach(false);
    setConfirmPushOverwrite(false);
    setSwitchPickerOpen(false);
    setSaveAsNewOpen(false);
    void loadKit();
    void loadGlobalKits();
  }, [loadKit, loadGlobalKits]);

  // Re-check drift/sync automatically whenever Global Brand Library mutates (e.g. from BrandKitStudioModal or another tab)
  const initialRevRef = useRef(revision);
  useEffect(() => {
    if (revision === initialRevRef.current) return;
    initialRevRef.current = revision;
    void loadKit({ silent: true, preserveDirtyDraft: true });
  }, [revision, loadKit]);

  // Replace panel draft immediately when a brand kit is mounted/detached externally for this project
  const initialMountRevRef = useRef(mountRev);
  useEffect(() => {
    if (mountRev === initialMountRevRef.current) return;
    initialMountRevRef.current = mountRev;
    setSwitchPickerOpen(false);
    setConfirmDetach(false);
    setConfirmPushOverwrite(false);
    void loadKit({ silent: true, preserveDirtyDraft: false });
  }, [mountRev, loadKit]);

  const mutateKit = useCallback((updater: (prev: BrandKitDocument) => BrandKitDocument) => {
    setKit((prev) => (prev ? updater(prev) : prev));
    setDirty(true);
    setInvalidHexNames(null);
    setSavedToast(null);
    setConfirmPushOverwrite(false);
  }, []);

  const handleMount = async (req: { brandKitId?: string; presetId?: string; mode?: "blank" }) => {
    if (mounting) return;
    setMounting(true);
    setError(null);
    setSavedToast(null);
    try {
      const preset = req.presetId
        ? BRAND_KIT_PRESETS.find((p) => p.id === req.presetId)
        : undefined;
      const res = await api.mountBrandKit(projectId, {
        ...req,
        ...(preset ? { name: localizeBrandPreset(preset, locale).name } : {}),
        locale,
      });
      applyServerState(res);
      setSwitchPickerOpen(false);
      setConfirmDetach(false);
      setConfirmPushOverwrite(false);
      setUndoSnapshot(projectId, null);
      setShowMarkdown(false);
      broadcastBrandKitSync({ scope: "project", projectId, bound: true, replaced: true });
      void loadProjectFiles(projectId);
      setSavedToast(
        req.mode === "blank"
          ? l("已创建自定义品牌", "Custom brand created")
          : l("已挂载品牌", "Mounted"),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : l("挂载品牌失败", "Failed to mount brand kit"));
    } finally {
      setMounting(false);
    }
  };

  const handlePullFromGlobal = async () => {
    if (syncing) return;
    setSyncing(true);
    setError(null);
    setConfirmPushOverwrite(false);
    try {
      const res = await api.pullBrandKit(projectId);
      applyServerState(res);
      if (res.undoSnapshotOid) {
        setUndoSnapshot(projectId, { oid: res.undoSnapshotOid, kind: "pull" });
      }
      broadcastBrandKitSync({ scope: "project", projectId, bound: true, replaced: true });
      void loadProjectFiles(projectId);
      setSavedToast(
        l(
          `已同步至全局 v${res.brandKit?.sourceVersion ?? ""}`,
          `Synced to global v${res.brandKit?.sourceVersion ?? ""}`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : l("拉取同步失败", "Failed to pull update"));
    } finally {
      setSyncing(false);
    }
  };

  const buildSanitizedDraftPayload = () => {
    if (!kit) return null;
    const invalidColors = findInvalidBrandColors(kit.colors);
    if (invalidColors.length > 0) {
      setInvalidHexNames(invalidColors.map((c) => c.name.trim() || c.role));
      setError(null);
      return null;
    }
    return {
      name: kit.name,
      tagline: kit.tagline,
      colors: kit.colors.map((c) => ({ ...c, hex: normalizeHex6(c.hex, "#3b82f6") })),
      typography: kit.typography,
      motion: kit.motion,
      logoPath: kit.logoPath,
      rules: kit.rules,
      filePath: "frame.md" as const,
    };
  };

  const handleSaveLocal = async (): Promise<BrandKitDocument | null> => {
    const payload = buildSanitizedDraftPayload();
    if (!payload) return null;
    setSaving(true);
    setError(null);
    setInvalidHexNames(null);
    setSavedToast(null);
    try {
      const res = await api.saveBrandKit(projectId, payload);
      applyServerState(res);
      void loadProjectFiles(projectId);
      setSavedToast(l("已保存至本项目", "Saved to project"));
      return res.brandKit;
    } catch (err) {
      setError(err instanceof Error ? err.message : l("保存品牌规范失败", "Failed to save brand kit"));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handlePushUpdateSource = async (force = false) => {
    if (!force && syncStatus === "update_available") {
      setConfirmPushOverwrite(true);
      return;
    }
    const payload = buildSanitizedDraftPayload();
    if (!payload) return;
    setSyncing(true);
    setError(null);
    setSavedToast(null);
    setConfirmPushOverwrite(false);
    try {
      const res = await api.pushBrandKit(projectId, {
        mode: "update_source",
        brandKit: payload,
      });
      applyServerState(res);
      setUndoSnapshot(projectId, null);
      await loadGlobalKits();
      bumpRevision();
      setSavedToast(
        l(
          `已同步回全局库 (v${res.savedGlobalKit.version})`,
          `Synced to library (v${res.savedGlobalKit.version})`,
        ),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : l("同步回全局库失败", "Failed to sync to library"));
    } finally {
      setSyncing(false);
    }
  };

  const handlePushSaveAsNew = async () => {
    const payload = buildSanitizedDraftPayload();
    if (!payload) return;
    const trimmedName = saveAsNewName.trim() || payload.name.trim() || l("新品牌规范", "New Brand");
    setSyncing(true);
    setError(null);
    setSavedToast(null);
    setConfirmPushOverwrite(false);
    try {
      const res = await api.pushBrandKit(projectId, {
        mode: "save_as_new",
        brandKit: { ...payload, name: trimmedName },
        newName: trimmedName,
      });
      applyServerState(res);
      setSaveAsNewOpen(false);
      setSaveAsNewName("");
      setUndoSnapshot(projectId, null);
      await loadGlobalKits();
      bumpRevision();
      setSavedToast(
        l(`已另存为新品牌「${res.savedGlobalKit.name}」`, `Saved as "${res.savedGlobalKit.name}"`),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : l("另存为新品牌失败", "Failed to save as new brand"));
    } finally {
      setSyncing(false);
    }
  };

  const handleDetach = async () => {
    if (detaching) return;
    setDetaching(true);
    setError(null);
    try {
      const res = await api.detachBrandKit(projectId);
      applyServerState(res);
      setConfirmDetach(false);
      setConfirmPushOverwrite(false);
      setSwitchPickerOpen(false);
      setSaveAsNewOpen(false);
      setShowMarkdown(false);
      setUndoSnapshot(
        projectId,
        res.undoSnapshotOid ? { oid: res.undoSnapshotOid, kind: "detach" } : null,
      );
      broadcastBrandKitSync({ scope: "project", projectId, bound: false, replaced: true });
      void loadProjectFiles(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("解绑品牌失败", "Failed to detach brand kit"));
    } finally {
      setDetaching(false);
    }
  };

  const handleUndoSnapshot = async () => {
    if (!activeUndoSnapshot || restoring) return;
    const kind = activeUndoSnapshot.kind;
    setRestoring(true);
    setError(null);
    try {
      const res = await api.restoreBrandKit(projectId, activeUndoSnapshot.oid);
      applyServerState(res);
      setUndoSnapshot(projectId, null);
      broadcastBrandKitSync({
        scope: "project",
        projectId,
        bound: res.bound,
        replaced: true,
      });
      void loadProjectFiles(projectId);
      setSavedToast(
        kind === "pull"
          ? l("已通过 ShadowGit 撤销拉取", "Pull undone via ShadowGit")
          : l("已通过 ShadowGit 恢复绑定", "Restored via ShadowGit"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : kind === "pull"
            ? l("撤销拉取失败", "Failed to undo pull")
            : l("恢复品牌绑定失败", "Failed to undo detach"),
      );
    } finally {
      setRestoring(false);
    }
  };

  const handleApplyToVideo = async () => {
    const saved = await handleSaveLocal();
    if (!saved) return;
    const sent = await sendMessage(
      isZh
        ? `请将 \`frame.md\` 中的品牌规范（${saved.name}）应用到当前视频合成：统一背景色、容器面、文字色、强调色、字体排版与动效节奏。`
        : `Apply our Brand Kit from \`frame.md\` (${saved.name}) to the active composition: update ground, surface, ink, accent colors, typography, and motion pacing to match.`,
      {
        mode: "send",
        includePendingEdits: false,
        mentions: [
          {
            id: "mention-brand-kit",
            trigger: "@",
            kind: "brand_kit",
            label: l("品牌规范 (frame.md)", "Brand Kit (frame.md)"),
            value: "frame.md",
          },
          {
            id: "mention-tool-brand-kit",
            trigger: "#",
            kind: "tool",
            label: l("品牌规范", "Brand Kit"),
            value: "brand-kit",
          },
        ],
      },
    );
    if (!sent) {
      setError(
        l(
          "品牌规范已保存，但未能发送给智能体，请重试",
          "Brand Kit saved, but it could not be sent to the agent. Please retry.",
        ),
      );
      return;
    }
    setSavedToast(l("已下发应用", "Applied"));
  };

  const handleUploadAsset = async (file: File, role: "logo" | "font") => {
    setUploadingRole(role);
    setError(null);
    try {
      const { asset, brandKit, state } = await api.uploadBrandAsset(projectId, file, role);
      setBound(state.bound);
      setSyncStatus(state.syncStatus);
      setGlobalBrandKit(state.globalBrandKit);
      setProjectBound(projectId, state.bound);
      setKit((prev) =>
        prev
          ? {
              ...prev,
              logoPath: role === "logo" ? asset.relativePath : prev.logoPath,
              assets: brandKit.assets,
              localModified: brandKit.localModified,
              rawMarkdown: dirty ? prev.rawMarkdown : brandKit.rawMarkdown,
            }
          : brandKit,
      );
      void loadProjectFiles(projectId);
      setSavedToast(
        role === "logo" ? l("Logo 已就绪", "Logo ready") : l("字体已写入 frame.md", "Font added to frame.md"),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : role === "logo"
            ? l("Logo 上传失败", "Logo upload failed")
            : l("字体上传失败", "Font upload failed"),
      );
    } finally {
      setUploadingRole(null);
    }
  };

  const handleDeleteAsset = async (filename: string) => {
    setDeletingAssetName(filename);
    setError(null);
    try {
      const res = await api.deleteBrandAsset(projectId, filename);
      setSyncStatus(res.syncStatus);
      setGlobalBrandKit(res.globalBrandKit);
      if (res.brandKit) {
        setKit((prev) =>
          prev
            ? {
                ...prev,
                logoPath: res.brandKit!.logoPath,
                assets: res.brandKit!.assets,
                localModified: res.brandKit!.localModified,
                rawMarkdown: dirty ? prev.rawMarkdown : res.brandKit!.rawMarkdown,
              }
            : res.brandKit,
        );
      }
      void loadProjectFiles(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("移除资产失败", "Failed to remove asset"));
    } finally {
      setDeletingAssetName(null);
    }
  };

  const updateColor = (id: string, patch: Partial<BrandColorToken>) => {
    mutateKit((prev) => ({
      ...prev,
      colors: prev.colors.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };

  const getRoleHex = (role: BrandColorRole, fallback: string) =>
    normalizeHex6(kit?.colors.find((c) => c.role === role)?.hex ?? "", fallback);

  const specimenBg = getRoleHex("background", "#121212");
  const specimenSurface = getRoleHex("surface", "#1d1d1d");
  const specimenInk = getRoleHex("text", "#f5f5f5");
  const specimenAccent = getRoleHex("accent", "#3b82f6");
  const specimenIsLight = hexLuminance(specimenBg) > 0.52;

  const markdownPreview = useMemo(() => {
    if (!kit) return "";
    return dirty || !kit.rawMarkdown ? buildBrandKitMarkdownPreview(kit) : kit.rawMarkdown;
  }, [kit, dirty]);

  const logoAsset = kit?.logoPath
    ? kit.assets.find((a) => a.relativePath === kit.logoPath) ?? null
    : null;
  const fontAssets = useMemo(
    () => (kit ? kit.assets.filter((a) => a.kind === "font") : []),
    [kit],
  );

  const handleCopyMarkdown = () => {
    if (!markdownPreview) return;
    void copyTextSafe(markdownPreview).then((ok) => {
      if (!ok) return;
      setCopiedMd(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedMd(false);
        copyTimerRef.current = null;
      }, 1500);
    });
  };

  const invalidColorsNow = useMemo(
    () => (kit ? findInvalidBrandColors(kit.colors) : []),
    [kit],
  );
  const safeDisplayFont = kit ? sanitizeFontFamilyName(kit.typography.displayFont) : "";
  const canUpdateGlobalSource = Boolean(kit?.sourceBrandKitId && globalBrandKit);

  const renderMountPickerList = (compact = false) => (
    <div className={compact ? "space-y-2.5" : "space-y-3"}>
      {/* My Brand Library */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span
            className="text-[10px] font-semibold uppercase tracking-wider cut-mono"
            style={{ color: "var(--cut-text-tertiary)" }}
          >
            {l("我的品牌库", "My Brand Library")} ({globalKits.length})
          </span>
          <button
            type="button"
            onClick={() => openBrandKitStudio()}
            className="text-[10.5px] hover:underline"
            style={{ color: "var(--cut-accent-purple)" }}
          >
            {l("管理品牌库…", "Manage…")}
          </button>
        </div>

        {globalKits.length === 0 ? (
          <div
            className="px-2.5 py-2 rounded-lg text-[11px]"
            style={{
              background: "var(--cut-bg)",
              border: "1px dashed var(--cut-border)",
              color: "var(--cut-text-tertiary)",
            }}
          >
            {l(
              "全局品牌库为空 — 可在工作坊新建，或从下方官方模板快速挂载。",
              "Library is empty — create one in Brand Studio or pick an Official Template below.",
            )}
          </div>
        ) : (
          <div className="space-y-1">
            {globalKits.map((gk) => {
              const isCurrent = kit?.sourceBrandKitId === gk.id;
              return (
                <button
                  key={gk.id}
                  type="button"
                  data-mount-global-kit={gk.id}
                  disabled={mounting}
                  onClick={() => void handleMount({ brandKitId: gk.id })}
                  className="w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 transition-colors"
                  style={{
                    background: isCurrent ? "var(--cut-surface2)" : "var(--cut-bg)",
                    border: `1px solid ${isCurrent ? "var(--cut-accent-green-border)" : "var(--cut-border)"}`,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <MiniTriSwatch colors={gk.colors} />
                    <div className="min-w-0">
                      <div className="text-[11.5px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                        {gk.name}
                      </div>
                      <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                        v{gk.version}
                        {gk.logoPath ? " · Logo" : ""}
                        {gk.assets.some((a) => a.kind === "font")
                          ? ` · ${gk.assets.filter((a) => a.kind === "font").length}${l("字体", "f")}`
                          : ""}
                      </div>
                    </div>
                  </div>
                  <span
                    className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                    style={{
                      background: "var(--cut-surface2)",
                      color: isCurrent ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                    }}
                  >
                    {isCurrent ? l("当前", "Active") : l("挂载", "Mount")}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Official Templates */}
      <div className="space-y-1.5">
        <div
          className="text-[10px] font-semibold uppercase tracking-wider cut-mono"
          style={{ color: "var(--cut-text-tertiary)" }}
        >
          {l("官方模板", "Official Templates")}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {BRAND_KIT_PRESETS.map((preset) => {
            const loc = localizeBrandPreset(preset, locale);
            return (
              <button
                key={preset.id}
                type="button"
                data-mount-preset={preset.id}
                disabled={mounting}
                onClick={() => void handleMount({ presetId: preset.id })}
                className="cut-brand-pill text-left px-2.5 py-2 rounded-lg space-y-1"
              >
                <MiniTriSwatch colors={preset.colors} />
                <div
                  className="text-[11.5px] font-medium truncate"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {loc.name}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );

  return (
    <div
      className="cut-side-panel h-full flex flex-col min-h-0"
      style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
    >
      {/* Header (hidden when inside FloatingPanelWindow or StandalonePanelView) */}
      {!embeddedInFloating && !standalone && (
        <div
          className="h-10 px-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Palette size={15} className="shrink-0" style={{ color: "var(--cut-accent-purple)" }} />
            <span
              className="text-[12.5px] font-semibold whitespace-nowrap truncate"
              style={{ color: "var(--cut-heading)" }}
            >
              {l("品牌规范", "Brand Kit")}
            </span>
            {bound && (
              <span
                className="cut-panel-badge-optional text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                frame.md
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="brandkit-open-studio"
              onClick={() => openBrandKitStudio(kit?.sourceBrandKitId ?? null)}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center shrink-0"
              title={l("打开全局品牌库工作坊", "Open Global Brand Kit Studio")}
              aria-label={l("打开全局品牌库工作坊", "Open Global Brand Kit Studio")}
            >
              <Swatches size={13} style={{ color: "var(--cut-accent-purple)" }} />
            </button>
            {bound && (
              <button
                type="button"
                data-testid="brandkit-md-toggle"
                aria-pressed={showMarkdown}
                onClick={() => setShowMarkdown((v) => !v)}
                className="cut-btn-ghost h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1"
                style={
                  showMarkdown
                    ? {
                        background: "var(--cut-surface2)",
                        borderColor: "var(--cut-border-light)",
                        color: "var(--cut-heading)",
                      }
                    : undefined
                }
                title={l("切换生成的 frame.md 源码预览", "Toggle generated frame.md preview")}
              >
                <Code size={12} />
                MD
              </button>
            )}
            {onFloat && (
              <button
                type="button"
                onClick={onFloat}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("分离品牌规范为悬浮窗口", "Detach Brand Kit as floating window")}
                aria-label={l("悬浮品牌规范面板", "Float Brand Kit panel")}
              >
                <AppWindow size={13} />
              </button>
            )}
            {onPopOut && (
              <button
                type="button"
                onClick={onPopOut}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title={l("在独立窗口中打开品牌规范", "Pop out Brand Kit to separate window")}
                aria-label={l("独立窗口打开品牌规范", "Pop out Brand Kit panel")}
              >
                <ArrowSquareOut size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
              aria-label={l("关闭品牌规范面板", "Close Brand Kit panel")}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Slim Mode Switcher when Detached (Floating or Standalone) */}
      {(embeddedInFloating || standalone) && bound && kit && (
        <div
          className="px-3 py-1.5 flex items-center justify-between gap-2 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <span className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
            frame.md
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="brandkit-open-studio"
              onClick={() => openBrandKitStudio(kit.sourceBrandKitId ?? null)}
              className="cut-btn-ghost h-5 px-1.5 text-[10px] inline-flex items-center gap-1"
            >
              <Swatches size={11} style={{ color: "var(--cut-accent-purple)" }} />
              {l("品牌库", "Library")}
            </button>
            <div className="cut-segmented inline-flex items-center gap-0.5">
              <button
                type="button"
                data-active={!showMarkdown ? "true" : "false"}
                onClick={() => setShowMarkdown(false)}
                className="cut-segmented-item h-5 px-2 text-[10.5px]"
                style={{ color: !showMarkdown ? "var(--cut-heading)" : "var(--cut-text-secondary)" }}
              >
                {l("可视化", "Visual")}
              </button>
              <button
                type="button"
                data-testid="brandkit-md-toggle"
                data-active={showMarkdown ? "true" : "false"}
                onClick={() => setShowMarkdown(true)}
                className="cut-segmented-item h-5 px-2 text-[10.5px] cut-mono"
                style={{ color: showMarkdown ? "var(--cut-heading)" : "var(--cut-text-secondary)" }}
              >
                MD
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto cut-scroll p-3 space-y-3.5">
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
            <SpinnerGap size={14} className="animate-spin" />
            <span style={{ color: "var(--cut-text-secondary)" }}>
              {l("正在检查品牌绑定状态…", "Checking Brand Kit binding…")}
            </span>
          </div>
        ) : !bound || !kit ? (
          /* ── Unbound Empty State (Decision 4) ─────────────────────────── */
          <div data-testid="brandkit-unbound-state" className="space-y-4">
            {/* Undo Detach Banner (ShadowGit) */}
            {activeUndoSnapshot?.kind === "detach" && (
              <div
                data-testid="brandkit-detached-banner"
                className="rounded-lg p-2.5 flex items-center justify-between gap-2 text-[11px]"
                style={{
                  background: "var(--cut-accent-amber-light)",
                  border: "1px solid var(--cut-accent-amber-border)",
                  color: "var(--cut-accent-amber)",
                }}
              >
                <span className="leading-snug min-w-0">
                  {l("已解除品牌绑定并移除 frame.md", "Brand detached & frame.md removed")}
                </span>
                <button
                  type="button"
                  data-testid="brandkit-undo-detach"
                  disabled={restoring}
                  onClick={() => void handleUndoSnapshot()}
                  className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  {restoring ? (
                    <SpinnerGap size={11} className="animate-spin" />
                  ) : (
                    <ArrowCounterClockwise size={11} />
                  )}
                  {l("撤销解绑", "Undo Detach")}
                </button>
              </div>
            )}

            {/* Clean Editorial Empty Header */}
            <div
              className="rounded-xl p-4 text-center space-y-2.5"
              style={{
                background: "var(--cut-bg)",
                border: "1px dashed var(--cut-border-light)",
              }}
            >
              <div
                className="mx-auto w-9 h-9 rounded-lg flex items-center justify-center"
                style={{
                  background: "var(--cut-accent-purple-light)",
                  border: "1px solid var(--cut-accent-purple-border)",
                  color: "var(--cut-accent-purple)",
                }}
              >
                <Palette size={17} />
              </div>
              <div className="space-y-1">
                <div className="text-[13px] font-semibold" style={{ color: "var(--cut-heading)" }}>
                  {l("当前项目未绑定品牌", "No Brand Kit Bound")}
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--cut-text-secondary)" }}>
                  {l(
                    "未绑定时 AI 智能体自由发挥视觉风格；也可随时从全局品牌库挂载，或为本项目新建专属规范。",
                    "AI creates freely with zero brand constraints. Mount a Brand Kit anytime or create a custom one.",
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid="brandkit-create-custom"
                  disabled={mounting}
                  onClick={() => void handleMount({ mode: "blank" })}
                  className="cut-btn-primary h-7 px-3 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {mounting ? <SpinnerGap size={12} className="animate-spin" /> : <Plus size={12} weight="bold" />}
                  {l("新建自定义品牌", "New Custom Brand")}
                </button>
                <button
                  type="button"
                  data-testid="brandkit-empty-open-studio"
                  onClick={() => openBrandKitStudio()}
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Swatches size={12} style={{ color: "var(--cut-accent-purple)" }} />
                  {l("全局品牌库", "Brand Studio")}
                </button>
              </div>
            </div>

            {/* Direct Mount Picker right inside empty state */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium" style={{ color: "var(--cut-heading)" }}>
                <PlugsConnected size={12} style={{ color: "var(--cut-accent-green)" }} />
                {l("从品牌库挂载到本项目", "Mount from Brand Library")}
              </div>
              {renderMountPickerList()}
            </div>
          </div>
        ) : showMarkdown ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                {dirty
                  ? l("实时预览（尚未写入磁盘）", "Live preview (unsaved)")
                  : l("已同步至 frame.md", "Synced with frame.md")}
              </span>
              <button
                type="button"
                onClick={handleCopyMarkdown}
                className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
                style={copiedMd ? { color: "var(--cut-accent-green)" } : undefined}
              >
                {copiedMd ? <Check size={11} weight="bold" /> : <Copy size={11} />}
                {copiedMd ? l("已复制", "Copied") : l("复制", "Copy")}
              </button>
            </div>
            <pre
              data-testid="brandkit-md-preview"
              className="p-3 rounded-lg text-[11px] leading-relaxed cut-mono whitespace-pre-wrap break-words"
              style={{
                background: "var(--cut-code-bg)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text)",
              }}
            >
              {markdownPreview}
            </pre>
          </div>
        ) : (
          /* ── Bound Editor State ──────────────────────────────────────── */
          <>
            {/* Undo Pull Banner (ShadowGit) */}
            {activeUndoSnapshot?.kind === "pull" && (
              <div
                data-testid="brandkit-pulled-undo-banner"
                className="rounded-lg p-2 flex items-center justify-between gap-2 text-[11px]"
                style={{
                  background: "var(--cut-accent-green-light)",
                  border: "1px solid var(--cut-accent-green-border)",
                  color: "var(--cut-accent-green)",
                }}
              >
                <span className="leading-snug min-w-0">
                  {l("已拉取全局最新版本", "Synced from global library")}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="brandkit-undo-pull"
                    disabled={restoring}
                    onClick={() => void handleUndoSnapshot()}
                    className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    {restoring ? (
                      <SpinnerGap size={11} className="animate-spin" />
                    ) : (
                      <ArrowCounterClockwise size={11} />
                    )}
                    {l("撤销拉取", "Undo Pull")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setUndoSnapshot(projectId, null)}
                    aria-label={l("关闭提示", "Dismiss")}
                    className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
                  >
                    <X size={10} />
                  </button>
                </div>
              </div>
            )}

            {/* Global Library Update Drift Banner (Decision 4) */}
            {syncStatus === "update_available" && globalBrandKit && (
              <div
                data-testid="brandkit-update-banner"
                className="rounded-lg p-2.5 flex items-center justify-between gap-2"
                style={{
                  background: "var(--cut-accent-amber-light)",
                  border: "1px solid var(--cut-accent-amber-border)",
                }}
              >
                <div className="min-w-0 space-y-0.5">
                  <div
                    className="text-[11.5px] font-medium leading-snug"
                    style={{ color: "var(--cut-accent-amber)" }}
                  >
                    {kit.localModified || dirty
                      ? l("全局品牌库已更新 · 本地亦有修改", "Global updated · Local edits exist")
                      : l("全局品牌库已更新", "Global Brand Kit updated")}
                  </div>
                  <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                    {globalBrandKit.name} · v{kit.sourceVersion ?? 1} → v{globalBrandKit.version}
                    {(kit.localModified || dirty) &&
                      ` · ${l("拉取可经 ShadowGit 撤销", "pull undoable")}`}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="brandkit-pull-update"
                  disabled={syncing}
                  onClick={() => void handlePullFromGlobal()}
                  className="cut-btn-primary h-7 px-2.5 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  {syncing ? (
                    <SpinnerGap size={11} className="animate-spin" />
                  ) : (
                    <CloudArrowDown size={12} />
                  )}
                  {l("一键拉取同步", "Pull Update")}
                </button>
              </div>
            )}

            {/* Binding Status & Quick Switch / Detach Strip */}
            <div
              className="rounded-lg px-2.5 py-2 space-y-2"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex items-center justify-between gap-1.5">
                <div className="min-w-0 flex items-center gap-1.5">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      background:
                        syncStatus === "synced"
                          ? "var(--cut-accent-green)"
                          : syncStatus === "update_available" || syncStatus === "diverged"
                            ? "var(--cut-accent-amber)"
                            : "var(--cut-accent-purple)",
                    }}
                  />
                  <span
                    data-testid="brandkit-binding-meta"
                    className="text-[10.5px] cut-mono truncate"
                    style={{ color: "var(--cut-text-secondary)" }}
                    title={
                      globalBrandKit
                        ? `${globalBrandKit.name} (v${kit.sourceVersion ?? 1})`
                        : l("仅本项目规范", "Project-local Brand Kit")
                    }
                  >
                    {globalBrandKit
                      ? `${globalBrandKit.name} · v${kit.sourceVersion ?? 1}${
                          syncStatus === "diverged" ? ` (${l("已改", "edited")})` : ""
                        }`
                      : syncStatus === "source_deleted"
                        ? l("源品牌已移除（本地独立）", "Source deleted (local copy)")
                        : l("仅本项目规范", "Project-local")}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="brandkit-switch-btn"
                    onClick={() => {
                      setSwitchPickerOpen((v) => !v);
                      setConfirmDetach(false);
                    }}
                    className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                    title={l("更换挂载的品牌或官方模板", "Switch mounted brand or template")}
                  >
                    <ArrowsClockwise size={11} />
                    {l("更换", "Switch")}
                  </button>
                  <button
                    type="button"
                    data-testid="brandkit-detach-btn"
                    onClick={() => {
                      setConfirmDetach((v) => !v);
                      setSwitchPickerOpen(false);
                    }}
                    className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap hover:!text-[var(--cut-accent-red)]"
                    title={l("解除品牌绑定并移除 frame.md", "Detach brand binding and remove frame.md")}
                  >
                    <LinkBreak size={11} />
                    {l("解绑", "Detach")}
                  </button>
                </div>
              </div>

              {/* Inline Detach Confirmation (ShadowGit-reversible) */}
              {confirmDetach && (
                <div
                  data-testid="brandkit-detach-confirm-box"
                  className="pt-2 space-y-2"
                  style={{ borderTop: "1px solid var(--cut-border)" }}
                >
                  <p className="text-[11px] leading-snug" style={{ color: "var(--cut-text-secondary)" }}>
                    {l(
                      "将解除当前项目绑定并移除 frame.md，AI 智能体将恢复自由创作（解绑后可通过 ShadowGit 一键撤销）。",
                      "Removes project binding and frame.md so the agent creates freely (undoable via ShadowGit).",
                    )}
                  </p>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmDetach(false)}
                      className="cut-btn-ghost h-6 px-2 text-[10.5px]"
                    >
                      {l("取消", "Cancel")}
                    </button>
                    <button
                      type="button"
                      data-testid="brandkit-confirm-detach"
                      disabled={detaching}
                      onClick={() => void handleDetach()}
                      className="h-6 px-2.5 rounded-md text-[10.5px] font-medium inline-flex items-center gap-1"
                      style={{
                        background: "var(--cut-accent-red-light)",
                        border: "1px solid var(--cut-accent-red-border)",
                        color: "var(--cut-accent-red)",
                      }}
                    >
                      {detaching && <SpinnerGap size={10} className="animate-spin" />}
                      {l("确认解绑", "Confirm Detach")}
                    </button>
                  </div>
                </div>
              )}

              {/* Inline Brand Switcher */}
              {switchPickerOpen && (
                <div
                  data-testid="brandkit-switch-picker"
                  className="pt-2"
                  style={{ borderTop: "1px solid var(--cut-border)" }}
                >
                  {renderMountPickerList(true)}
                </div>
              )}
            </div>

            {/* Live Specimen Preview Card */}
            <div
              className="rounded-lg p-3.5 space-y-2 overflow-hidden"
              style={{
                background: specimenBg,
                border: `1px solid ${specimenIsLight ? "rgba(28, 25, 23, 0.16)" : "var(--cut-border-light)"}`,
                boxShadow: "var(--cut-shadow-sm)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {logoAsset && (
                    <img
                      src={logoAsset.url}
                      alt={l("品牌标志", "Brand logo")}
                      className="w-5 h-5 object-contain rounded p-0.5 shrink-0"
                      style={{
                        background: specimenSurface,
                        border: `1px solid ${specimenIsLight ? "rgba(28,25,23,0.14)" : "rgba(255,255,255,0.14)"}`,
                      }}
                    />
                  )}
                  <span
                    className="text-[10px] tracking-wide px-1.5 py-0.5 rounded cut-mono truncate"
                    style={{
                      background: specimenSurface,
                      color: specimenAccent,
                      border: `1px solid ${specimenIsLight ? "rgba(28,25,23,0.16)" : `${specimenAccent}55`}`,
                    }}
                  >
                    <span className="uppercase">{localizeBrandPacing(kit.motion.pacing, locale)}</span>
                    {" · "}
                    <span>{kit.motion.defaultEase || "power2.out"}</span>
                  </span>
                </div>
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{
                    background: specimenAccent,
                    boxShadow: `0 0 0 1px ${specimenIsLight ? "rgba(28,25,23,0.2)" : "rgba(255,255,255,0.22)"}`,
                  }}
                />
              </div>
              <div
                className="text-[18px] leading-tight truncate"
                style={{
                  color: specimenInk,
                  fontFamily: safeDisplayFont
                    ? `"${safeDisplayFont}", var(--cut-font-body)`
                    : "var(--cut-font-body)",
                  fontWeight: Number(kit.typography.headlineWeight) || 700,
                  letterSpacing: kit.typography.letterSpacing,
                }}
              >
                {kit.name || l("品牌主标题", "Brand Headline")}
              </div>
              <div
                className="text-[11px] truncate"
                style={{ color: specimenInk, opacity: 0.74 }}
              >
                {kit.tagline || l("frame.md 实时视觉样卡", "Live frame.md visual specimen")}
              </div>
            </div>

            {/* Brand Identity (Name & Tagline) */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("品牌标识", "Brand Identity")}
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <input
                  type="text"
                  data-testid="brandkit-name-input"
                  value={kit.name}
                  onChange={(e) => mutateKit((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder={l("品牌名称", "Brand name")}
                  aria-label={l("品牌名称", "Brand name")}
                  className="cut-input w-full h-7 px-2 text-[11.5px] font-medium"
                />
                <input
                  type="text"
                  data-testid="brandkit-tagline-input"
                  value={kit.tagline}
                  onChange={(e) => mutateKit((prev) => ({ ...prev, tagline: e.target.value }))}
                  placeholder={l("品牌口号或视觉气质描述…", "Tagline or visual direction…")}
                  aria-label={l("品牌口号", "Brand tagline")}
                  className="cut-input w-full h-7 px-2 text-[11px]"
                />
              </div>
            </section>

            {/* Palette Tokens (2-row responsive swatch cards, zero crowding at 280px) */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <div
                  className="text-[10.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("色板令牌", "Color Tokens")}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    mutateKit((prev) => ({
                      ...prev,
                      colors: [
                        ...prev.colors,
                        {
                          id: `c-${Date.now()}`,
                          name: l("高亮色", "Highlight"),
                          role: "secondary",
                          hex: "#3b82f6",
                        },
                      ],
                    }))
                  }
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1"
                >
                  <Plus size={11} />
                  {l("新增", "Add")}
                </button>
              </div>
              <div className="space-y-1.5">
                {kit.colors.map((c) => {
                  const hexValid = isValidHexColor(c.hex);
                  const pickerVal = normalizeHex6(c.hex, "#3b82f6");
                  return (
                    <div
                      key={c.id}
                      data-testid="brandkit-color-card"
                      className="cut-swatch-card p-2 space-y-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <label
                          className="w-6 h-6 rounded-md overflow-hidden cursor-pointer shrink-0 relative"
                          style={{
                            background: pickerVal,
                            border: "1px solid var(--cut-border-light)",
                            boxShadow:
                              hexLuminance(pickerVal) < 0.08
                                ? "inset 0 0 0 1px rgba(255, 255, 255, 0.16)"
                                : hexLuminance(pickerVal) > 0.88
                                  ? "inset 0 0 0 1px rgba(28, 25, 23, 0.14)"
                                  : undefined,
                          }}
                          title={isZh ? `选择 ${c.name} 颜色` : `Pick color for ${c.name}`}
                        >
                          <input
                            type="color"
                            value={pickerVal}
                            onChange={(e) => updateColor(c.id, { hex: e.target.value })}
                            className="absolute inset-0 opacity-0 w-full h-full cursor-pointer"
                            aria-label={isZh ? `${c.name} 颜色选择器` : `Color picker for ${c.name}`}
                          />
                        </label>
                        <input
                          type="text"
                          value={c.name}
                          onChange={(e) => updateColor(c.id, { name: e.target.value })}
                          aria-label={l("颜色名称", "Color name")}
                          className="cut-input h-6 px-2 text-[11.5px] flex-1 min-w-0"
                        />
                        {kit.colors.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              mutateKit((prev) => ({
                                ...prev,
                                colors: prev.colors.filter((item) => item.id !== c.id),
                              }))
                            }
                            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center shrink-0 hover:!text-[var(--cut-accent-red)]"
                            aria-label={isZh ? `移除 ${c.name}` : `Remove ${c.name}`}
                          >
                            <Trash size={11} />
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-1.5">
                        <div className="cut-select-wrap min-w-0">
                          <select
                            value={c.role}
                            aria-label={l("色彩角色", "Color role")}
                            onChange={(e) =>
                              updateColor(c.id, { role: e.target.value as BrandColorRole })
                            }
                            className="cut-input cut-select h-6 px-2 text-[10.5px] cut-mono w-full"
                          >
                            {COLOR_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {localizeColorRole(r, locale)}
                              </option>
                            ))}
                          </select>
                          <CaretDown size={10} className="cut-select-caret" />
                        </div>
                        <input
                          type="text"
                          value={c.hex}
                          aria-invalid={!hexValid}
                          aria-label={l("十六进制色值", "Hex color value")}
                          onChange={(e) => updateColor(c.id, { hex: e.target.value })}
                          className="cut-input h-6 px-2 text-[10.5px] cut-mono w-full"
                          style={
                            !hexValid
                              ? {
                                  borderColor: "var(--cut-accent-red-border)",
                                  color: "var(--cut-accent-red)",
                                }
                              : undefined
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Logo & Custom Fonts Assets (Decision 5) */}
            <section className="space-y-2">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("Logo 与自定义字体资产", "Logo & Custom Font Assets")}
              </div>
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg,.avif"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadAsset(f, "logo");
                  e.target.value = "";
                }}
              />
              <input
                ref={fontInputRef}
                type="file"
                accept=".woff2,.woff,.ttf,.otf,font/woff2,font/woff,font/ttf,font/otf"
                className="hidden"
                data-testid="brandkit-font-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadAsset(f, "font");
                  e.target.value = "";
                }}
              />

              {/* Logo Row */}
              <div
                className="p-2.5 rounded-lg flex items-center justify-between gap-2"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {logoAsset ? (
                    <img
                      src={logoAsset.url}
                      alt={l("已上传的 Logo", "Uploaded logo")}
                      className="w-8 h-8 rounded object-contain shrink-0"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px solid var(--cut-border)",
                      }}
                    />
                  ) : (
                    <div
                      className="w-8 h-8 rounded flex items-center justify-center shrink-0"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px dashed var(--cut-border-light)",
                        color: "var(--cut-text-tertiary)",
                      }}
                    >
                      <Image size={14} />
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-[11.5px] truncate" style={{ color: "var(--cut-heading)" }}>
                      {kit.logoPath ? kit.logoPath.split("/").pop() : l("尚未上传 Logo", "No logo uploaded")}
                    </div>
                    <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                      assets/brand-kit/
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {logoAsset && (
                    <button
                      type="button"
                      disabled={deletingAssetName === logoAsset.name}
                      onClick={() => void handleDeleteAsset(logoAsset.name)}
                      className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center hover:!text-[var(--cut-accent-red)]"
                      aria-label={l("移除 Logo", "Remove logo")}
                    >
                      <Trash size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={uploadingRole !== null}
                    onClick={() => logoInputRef.current?.click()}
                    className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                  >
                    {uploadingRole === "logo" ? (
                      <SpinnerGap size={12} className="animate-spin" />
                    ) : (
                      <UploadSimple size={12} />
                    )}
                    {l("上传", "Upload")}
                  </button>
                </div>
              </div>

              {/* Custom Fonts Sub-Card */}
              <div
                className="p-2.5 rounded-lg space-y-2"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <TextAa size={13} style={{ color: "var(--cut-accent-purple)" }} />
                    <span className="text-[11.5px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                      {l("自定义字体", "Custom Fonts")}
                    </span>
                    <span className="text-[9.5px] cut-mono shrink-0" style={{ color: "var(--cut-text-tertiary)" }}>
                      .woff2/.ttf/.otf
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="brandkit-upload-font-btn"
                    disabled={uploadingRole !== null}
                    onClick={() => fontInputRef.current?.click()}
                    className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                  >
                    {uploadingRole === "font" ? (
                      <SpinnerGap size={11} className="animate-spin" />
                    ) : (
                      <UploadSimple size={11} />
                    )}
                    {l("上传字体", "Add Font")}
                  </button>
                </div>

                {fontAssets.length > 0 && (
                  <div className="space-y-1.5">
                    {fontAssets.map((f) => {
                      const family = f.fontFamily || deriveFontFamilyFromFilename(f.name);
                      const isDisplay = kit.typography.displayFont === family;
                      const isBody = kit.typography.bodyFont === family;
                      return (
                        <div
                          key={f.relativePath}
                          data-testid="brandkit-font-item"
                          className="p-2 rounded-md space-y-1"
                          style={{
                            background: "var(--cut-surface)",
                            border: "1px solid var(--cut-border)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="min-w-0 flex items-center gap-1.5">
                              <span className="text-[11px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                                {family}
                              </span>
                              <span className="text-[9.5px] cut-mono shrink-0" style={{ color: "var(--cut-text-tertiary)" }}>
                                {formatFileSize(f.size)}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  mutateKit((prev) => ({
                                    ...prev,
                                    typography: { ...prev.typography, displayFont: family },
                                  }))
                                }
                                className="cut-btn-ghost h-5 px-1.5 text-[9.5px]"
                                style={
                                  isDisplay
                                    ? {
                                        background: "var(--cut-accent-green-light)",
                                        color: "var(--cut-accent-green)",
                                      }
                                    : undefined
                                }
                              >
                                {isDisplay ? l("展示 ✓", "Display ✓") : l("展示", "Display")}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  mutateKit((prev) => ({
                                    ...prev,
                                    typography: { ...prev.typography, bodyFont: family },
                                  }))
                                }
                                className="cut-btn-ghost h-5 px-1.5 text-[9.5px]"
                                style={
                                  isBody
                                    ? {
                                        background: "var(--cut-accent-green-light)",
                                        color: "var(--cut-accent-green)",
                                      }
                                    : undefined
                                }
                              >
                                {isBody ? l("正文 ✓", "Body ✓") : l("正文", "Body")}
                              </button>
                              <button
                                type="button"
                                disabled={deletingAssetName === f.name}
                                onClick={() => void handleDeleteAsset(f.name)}
                                aria-label={l(`移除字体 ${f.name}`, `Remove font ${f.name}`)}
                                className="cut-btn-ghost h-5 w-5 inline-flex items-center justify-center hover:!text-[var(--cut-accent-red)]"
                              >
                                <Trash size={10} />
                              </button>
                            </div>
                          </div>
                          <div
                            className="text-[12.5px] truncate"
                            style={{
                              fontFamily: `"${sanitizeFontFamilyName(family)}", var(--cut-font-body)`,
                              color: "var(--cut-text-secondary)",
                            }}
                          >
                            Aa Bb 0123 · {l("品牌字体预览", "Brand Font Preview")}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>

            {/* Typography & Motion */}
            <section className="space-y-2">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("字体排版与动效", "Typography & Motion")}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("展示字体", "Display Font")}
                  </label>
                  <input
                    type="text"
                    value={kit.typography.displayFont}
                    onChange={(e) =>
                      mutateKit((prev) => ({
                        ...prev,
                        typography: { ...prev.typography, displayFont: e.target.value },
                      }))
                    }
                    className="cut-input w-full h-7 px-2 text-[11.5px] mt-0.5"
                  />
                </div>
                <div>
                  <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("正文字体", "Body Font")}
                  </label>
                  <input
                    type="text"
                    value={kit.typography.bodyFont}
                    onChange={(e) =>
                      mutateKit((prev) => ({
                        ...prev,
                        typography: { ...prev.typography, bodyFont: e.target.value },
                      }))
                    }
                    className="cut-input w-full h-7 px-2 text-[11.5px] mt-0.5"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                  {l("默认缓动", "Default Ease")}
                </label>
                <input
                  type="text"
                  value={kit.motion.defaultEase}
                  onChange={(e) =>
                    mutateKit((prev) => ({
                      ...prev,
                      motion: { ...prev.motion, defaultEase: e.target.value },
                    }))
                  }
                  className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                />
              </div>

              <div className="cut-segmented grid grid-cols-4 gap-0.5">
                {PACING_OPTIONS.map((p) => {
                  const active = kit.motion.pacing === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      data-active={active ? "true" : "false"}
                      onClick={() =>
                        mutateKit((prev) => ({
                          ...prev,
                          motion: { ...prev.motion, pacing: p },
                        }))
                      }
                      className="cut-segmented-item h-6 text-[10.5px] capitalize whitespace-nowrap"
                      style={{
                        color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                        fontWeight: active ? 600 : 400,
                      }}
                    >
                      {localizeBrandPacing(p, locale)}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Brand Rules */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("品牌创作守则", "Brand Rules")}
              </div>
              <div className="space-y-1">
                {kit.rules.map((rule, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-md text-[11.5px]"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                    }}
                  >
                    <span className="leading-snug break-words min-w-0">{rule}</span>
                    <button
                      type="button"
                      onClick={() =>
                        mutateKit((prev) => ({
                          ...prev,
                          rules: prev.rules.filter((_, i) => i !== idx),
                        }))
                      }
                      className="cut-btn-ghost p-0.5 shrink-0"
                      aria-label={l("移除规则", "Remove rule")}
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newRule}
                  onChange={(e) => setNewRule(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === "Enter" && newRule.trim()) {
                      e.preventDefault();
                      mutateKit((prev) => ({ ...prev, rules: [...prev.rules, newRule.trim()] }));
                      setNewRule("");
                    }
                  }}
                  placeholder={l("添加规则（例如：禁止使用投影）…", "Add rule (e.g. Never use drop shadows)…")}
                  className="cut-input flex-1 h-7 px-2 text-[11.5px]"
                />
                <button
                  type="button"
                  disabled={!newRule.trim()}
                  onClick={() => {
                    if (!newRule.trim()) return;
                    mutateKit((prev) => ({ ...prev, rules: [...prev.rules, newRule.trim()] }));
                    setNewRule("");
                  }}
                  className="cut-btn-secondary h-7 px-2 text-[11px] whitespace-nowrap"
                >
                  {l("添加", "Add")}
                </button>
              </div>
            </section>
          </>
        )}

        {invalidHexNames && invalidHexNames.length > 0 && (
          <div
            role="alert"
            data-testid="brandkit-validation-error"
            className="px-2.5 py-1.5 rounded text-[11px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            {isZh
              ? `请修正无效的十六进制色值（#RGB 或 #RRGGBB）：${invalidHexNames.join("、")}`
              : `Fix invalid hex color(s) (#RGB or #RRGGBB) before saving: ${invalidHexNames.join(", ")}`}
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="px-2.5 py-1.5 rounded text-[11px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            {localizeServerError(error, locale)}
          </div>
        )}
      </div>

      {/* Footer Actions (Decision 4: 仅保存本项目 / 同步更新回全局库 / 另存为新品牌 / 应用到视频) */}
      {bound && kit && (
        <div
          className="p-2.5 space-y-2 shrink-0"
          style={{
            background: "var(--cut-surface2)",
            borderTop: "1px solid var(--cut-border)",
          }}
        >
          {/* Inline "Save as New Brand" Mini Form */}
          {saveAsNewOpen && (
            <div
              data-testid="brandkit-save-as-new-form"
              className="p-2 rounded-lg space-y-1.5"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border-light)",
              }}
            >
              <div className="text-[10.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
                {l("另存为全局新品牌", "Save as New Global Brand")}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  data-testid="brandkit-save-as-new-input"
                  value={saveAsNewName}
                  onChange={(e) => setSaveAsNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handlePushSaveAsNew();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setSaveAsNewOpen(false);
                    }
                  }}
                  placeholder={l("输入新品牌名称…", "New brand name…")}
                  className="cut-input flex-1 h-7 px-2 text-[11px] min-w-0"
                />
                <button
                  type="button"
                  data-testid="brandkit-save-as-new-confirm"
                  disabled={syncing}
                  onClick={() => void handlePushSaveAsNew()}
                  className="cut-btn-primary h-7 px-2.5 text-[10.5px] shrink-0 whitespace-nowrap"
                >
                  {syncing ? <SpinnerGap size={11} className="animate-spin" /> : l("入库", "Save")}
                </button>
                <button
                  type="button"
                  onClick={() => setSaveAsNewOpen(false)}
                  className="cut-btn-ghost h-7 w-6 inline-flex items-center justify-center shrink-0"
                  aria-label={l("取消", "Cancel")}
                >
                  <X size={11} />
                </button>
              </div>
            </div>
          )}

          {/* Inline Push Overwrite Confirmation when global library is ahead */}
          {confirmPushOverwrite && globalBrandKit && (
            <div
              data-testid="brandkit-push-conflict-confirm"
              className="p-2 rounded-lg space-y-1.5 text-[11px]"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
              }}
            >
              <div className="leading-snug" style={{ color: "var(--cut-accent-amber)" }}>
                {isZh
                  ? `全局库「${globalBrandKit.name}」已有更新 (v${globalBrandKit.version})，强制同步将覆盖全局最新版本，确定继续？`
                  : `Global "${globalBrandKit.name}" has newer changes (v${globalBrandKit.version}). Overwrite global library anyway?`}
              </div>
              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmPushOverwrite(false)}
                  className="cut-btn-ghost h-6 px-2 text-[10.5px]"
                >
                  {l("取消", "Cancel")}
                </button>
                <button
                  type="button"
                  data-testid="brandkit-confirm-push-overwrite"
                  disabled={syncing}
                  onClick={() => void handlePushUpdateSource(true)}
                  className="cut-btn-primary h-6 px-2.5 text-[10.5px] whitespace-nowrap"
                >
                  {l(`覆盖推送至全局`, `Overwrite Global`)}
                </button>
              </div>
            </div>
          )}

          {/* Library Sync Row */}
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {canUpdateGlobalSource && (
                <button
                  type="button"
                  data-testid="brandkit-push-update"
                  disabled={syncing || saving}
                  onClick={() => void handlePushUpdateSource()}
                  className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                  style={{
                    borderColor: "var(--cut-border)",
                    color: "var(--cut-text)",
                  }}
                >
                  {syncing ? (
                    <SpinnerGap size={11} className="animate-spin" />
                  ) : (
                    <CloudArrowUp size={11} style={{ color: "var(--cut-accent-green)" }} />
                  )}
                  {l("同步更新回全局库", "Sync to Library")}
                </button>
              )}
              <button
                type="button"
                data-testid="brandkit-save-as-new"
                disabled={syncing || saving}
                onClick={() => {
                  setSaveAsNewName(kit.name || "");
                  setSaveAsNewOpen((v) => !v);
                }}
                className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                style={{ borderColor: "var(--cut-border)" }}
              >
                <FolderPlus size={11} style={{ color: "var(--cut-accent-purple)" }} />
                {l("另存为新品牌", "Save as New")}
              </button>
            </div>

            {savedToast && !dirty ? (
              <span
                data-testid="brandkit-saved-toast"
                className="text-[10px] cut-mono truncate"
                style={{ color: "var(--cut-accent-green)" }}
              >
                {savedToast}
              </span>
            ) : dirty ? (
              <span
                data-testid="brandkit-unsaved-badge"
                className="text-[10px] cut-mono truncate inline-flex items-center gap-1"
                style={{
                  color:
                    invalidColorsNow.length > 0
                      ? "var(--cut-accent-red)"
                      : "var(--cut-accent-amber)",
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    background:
                      invalidColorsNow.length > 0
                        ? "var(--cut-accent-red)"
                        : "var(--cut-accent-amber)",
                  }}
                />
                {invalidColorsNow.length > 0
                  ? l("色值无效", "Invalid hex")
                  : l("未保存", "Unsaved")}
              </span>
            ) : null}
          </div>

          {/* Primary Action Row */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="brandkit-save-local"
              disabled={saving || syncing}
              onClick={() => void handleSaveLocal()}
              className="cut-btn-secondary h-8 px-2.5 text-[11px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              {saving ? <SpinnerGap size={12} className="animate-spin" /> : <FloppyDisk size={12} />}
              {l("仅保存本项目", "Save Project")}
            </button>

            <button
              type="button"
              data-testid="brandkit-apply-video"
              disabled={saving || syncing}
              onClick={() => void handleApplyToVideo()}
              className="cut-btn-primary h-8 px-3 text-[11px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              <Sparkle size={12} weight="fill" />
              {l("应用到视频", "Apply to Video")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
