import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BRAND_KIT_PRESETS,
  CUT_RESOURCES_MIME,
  type ActiveAppViewContext,
  type BrandColorRole,
  type BrandColorToken,
  type BrandKitPreset,
  type CutDraggedResource,
  type GlobalBrandKitRecord,
} from "@cut/shared";
import { setGlobalResourceDragging } from "@cut/studio";
import {
  ArrowCounterClockwise,
  CaretDown,
  Check,
  Code,
  Copy,
  CopySimple,
  DownloadSimple,
  FloppyDisk,
  FolderOpen,
  Image,
  MagnifyingGlass,
  Palette,
  PlugsConnected,
  Plus,
  Sparkle,
  SpinnerGap,
  TextAa,
  Trash,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { useBrandFontFaces } from "../../hooks/useBrandFontFaces";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api } from "../../lib/api";
import { copyTextSafe } from "../../lib/clipboard";
import {
  isImeComposing,
  localizeBrandPacing,
  localizeBrandPreset,
  localizeBrandPresetContent,
  localizeColorRole,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { useAppAgentActivity, useAppSessionStore } from "../../stores/appSessionStore";
import { useBrandKitStore } from "../../stores/brandKitStore";
import { useProjectStore } from "../../stores/projectStore";
import { useUiStore } from "../../stores/uiStore";
import { AppProducerPane } from "../chat/AppProducerPane";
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
} from "../panels/panelUtils";

interface BrandKitStudioModalProps {
  open: boolean;
  initialKitId?: string | null;
  activeProjectId?: string | null;
  onOpenProject?: (projectId: string) => void;
  onClose: () => void;
}

type StudioSelection =
  | { kind: "global"; id: string }
  | { kind: "preset"; id: string }
  | null;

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

function TriSwatchBar({ colors }: { colors: readonly BrandColorToken[] }) {
  const [bg, ink, accent] = getBrandTriSwatchFromColors(colors);
  return (
    <span
      aria-hidden="true"
      className="inline-flex items-center overflow-hidden rounded-[3px] shrink-0"
      style={{
        width: 22,
        height: 11,
        border: "1px solid var(--cut-border-light)",
      }}
    >
      <span className="h-full w-[12px]" style={{ background: bg }} />
      <span className="h-full w-[5px]" style={{ background: ink }} />
      <span className="h-full w-[5px]" style={{ background: accent }} />
    </span>
  );
}

function isGlobalDraftDirty(
  source: GlobalBrandKitRecord | null,
  draft: GlobalBrandKitRecord | null,
): boolean {
  if (!source || !draft) return false;
  if (source.id !== draft.id) return false;
  return (
    source.name !== draft.name ||
    source.tagline !== draft.tagline ||
    source.logoPath !== draft.logoPath ||
    JSON.stringify(source.colors) !== JSON.stringify(draft.colors) ||
    JSON.stringify(source.typography) !== JSON.stringify(draft.typography) ||
    JSON.stringify(source.motion) !== JSON.stringify(draft.motion) ||
    JSON.stringify(source.rules) !== JSON.stringify(draft.rules)
  );
}

export function BrandKitStudioModal({
  open,
  initialKitId = null,
  activeProjectId = null,
  onOpenProject,
  onClose,
}: BrandKitStudioModalProps) {
  const { locale, isZh, l } = useI18n();
  const {
    globalKits,
    loading,
    loadGlobalKits,
    createGlobalKit,
    updateGlobalKit,
    deleteGlobalKit,
    uploadGlobalAsset,
    deleteGlobalAsset,
    notifyProjectMounted,
  } = useBrandKitStore();
  const { projects, loadProjects, loadProjectFiles } = useProjectStore();
  const brandAiOpen = useUiStore((s) => s.brandAiOpen);
  const setBrandAiOpen = useUiStore((s) => s.setBrandAiOpen);
  const toggleBrandAiOpen = useUiStore((s) => s.toggleBrandAiOpen);
  const appActivity = useAppAgentActivity();

  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<StudioSelection>(null);
  const [draft, setDraft] = useState<GlobalBrandKitRecord | null>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "editor" | "ai">("list");
  const [showMarkdown, setShowMarkdown] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);

  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [mounting, setMounting] = useState(false);
  const [uploadingRole, setUploadingRole] = useState<"logo" | "font" | null>(null);
  const [deletingAssetName, setDeletingAssetName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<
    StudioSelection | "blank" | { kind: "import"; projectId: string } | null
  >(null);

  const [importPickerOpen, setImportPickerOpen] = useState(false);
  const [projectBoundInfo, setProjectBoundInfo] = useState<
    Record<string, { bound: boolean; brandName?: string }>
  >({});
  const [checkingProjects, setCheckingProjects] = useState(false);

  const [newRule, setNewRule] = useState("");
  const [invalidHexNames, setInvalidHexNames] = useState<string[] | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const fontInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const lastSyncedGlobalRef = useRef<GlobalBrandKitRecord | null>(null);
  const knownGlobalIdsRef = useRef<Set<string> | null>(null);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: searchInputRef,
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const selectedGlobal = useMemo(
    () =>
      selection?.kind === "global"
        ? globalKits.find((k) => k.id === selection.id) ?? null
        : null,
    [selection, globalKits],
  );

  const selectedPreset = useMemo<BrandKitPreset | null>(
    () =>
      selection?.kind === "preset"
        ? BRAND_KIT_PRESETS.find((p) => p.id === selection.id) ?? null
        : null,
    [selection],
  );

  // Dynamically inject @font-face rules for the currently edited global Brand Kit's fonts
  useBrandFontFaces(
    open && draft ? `brand-studio-${draft.id}` : "brand-studio-none",
    open && draft ? draft.assets : undefined,
  );

  const dirty = useMemo(
    () => isGlobalDraftDirty(selectedGlobal, draft),
    [selectedGlobal, draft],
  );

  // Hydrate when modal opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setSearch("");
    setShowMarkdown(false);
    setConfirmDelete(false);
    setPendingSwitch(null);
    setImportPickerOpen(false);
    setStatusMsg(null);
    setInvalidHexNames(null);
    setNewRule("");
    knownGlobalIdsRef.current = null;
    setMobilePane(
      useUiStore.getState().brandAiOpen
        ? "ai"
        : initialKitId
          ? "editor"
          : "list",
    );

    void loadGlobalKits().then((loaded) => {
      if (cancelled) return;
      knownGlobalIdsRef.current = new Set(loaded.map((k) => k.id));
      if (initialKitId) {
        const matched = loaded.find((k) => k.id === initialKitId);
        if (matched) {
          setSelection({ kind: "global", id: matched.id });
          lastSyncedGlobalRef.current = matched;
          setDraft(structuredClone(matched));
          return;
        }
      }
      if (loaded.length > 0) {
        setSelection({ kind: "global", id: loaded[0]!.id });
        lastSyncedGlobalRef.current = loaded[0]!;
        setDraft(structuredClone(loaded[0]!));
      } else {
        setSelection({ kind: "preset", id: BRAND_KIT_PRESETS[0]!.id });
        lastSyncedGlobalRef.current = null;
        setDraft(null);
      }
    });

    if (projects.length === 0) {
      void loadProjects();
    }

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialKitId]);

  // Live SSE sync for brand-kits-change while modal is open (works across Home and StudioWorkspace)
  useEffect(() => {
    if (!open || typeof EventSource === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const es = new EventSource("/api/events");
    const onBrandChange = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void loadGlobalKits();
      }, 120);
    };
    es.addEventListener("brand-kits-change", onBrandChange);
    return () => {
      if (timer) clearTimeout(timer);
      es.close();
    };
  }, [open, loadGlobalKits]);

  // Auto-select newly created Global Brand Kit from AI / cut_app when draft has no unsaved edits
  useEffect(() => {
    if (!open || !knownGlobalIdsRef.current) return;
    const known = knownGlobalIdsRef.current;
    const newlyAdded = globalKits.find((k) => !known.has(k.id));
    knownGlobalIdsRef.current = new Set(globalKits.map((k) => k.id));
    if (newlyAdded && !dirty) {
      setSelection({ kind: "global", id: newlyAdded.id });
      lastSyncedGlobalRef.current = newlyAdded;
      setDraft(structuredClone(newlyAdded));
    }
  }, [open, globalKits, dirty]);

  // Keep draft synchronized with external SSE updates / app undo / asset changes without clobbering unsaved edits
  useEffect(() => {
    if (!selectedGlobal) return;
    setDraft((prev) => {
      if (!prev || prev.id !== selectedGlobal.id) {
        lastSyncedGlobalRef.current = selectedGlobal;
        return structuredClone(selectedGlobal);
      }
      const prevBase = lastSyncedGlobalRef.current;
      const wasDirtyAgainstPrevBase = prevBase
        ? isGlobalDraftDirty(prevBase, prev)
        : false;
      if (
        !wasDirtyAgainstPrevBase &&
        (prev.version !== selectedGlobal.version ||
          prev.updatedAt !== selectedGlobal.updatedAt)
      ) {
        lastSyncedGlobalRef.current = selectedGlobal;
        return structuredClone(selectedGlobal);
      }
      return prev;
    });
  }, [selectedGlobal]);

  const brandAppViewContext = useMemo<ActiveAppViewContext>(() => {
    return {
      surface: "brand_modal",
      brandContext: {
        selectedBrandKitId: selectedGlobal?.id ?? null,
        selectedBrandName:
          draft?.name ??
          selectedGlobal?.name ??
          (selectedPreset ? localizeBrandPreset(selectedPreset, locale).name : null),
        selectedPresetId: selectedPreset?.id ?? null,
      },
      activeProjectId,
    };
  }, [
    selectedGlobal?.id,
    selectedGlobal?.name,
    draft?.name,
    selectedPreset,
    locale,
    activeProjectId,
  ]);

  const handleOpenBrandAiPrompt = (modeHint: "create" | "refine") => {
    setBrandAiOpen(true);
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setMobilePane("ai");
    }
    const prompt =
      modeHint === "refine" && selectedGlobal
        ? l(
            `请微调当前选中的品牌规范「${selectedGlobal.name}」：优化高对比色板与利落的 power3.out 动效准则。`,
            `Refine the selected Brand Kit "${selectedGlobal.name}" with high-contrast color tokens and crisp power3.out motion rules.`,
          )
        : l(
            "#brand-architect 请在全局品牌库创建一套「曜石脉冲」高对比科技编辑风品牌规范（含主底色、容器面、主字色、强调色与动效准则）。",
            '#brand-architect Create a new Global Brand Kit "Obsidian Pulse" with high-contrast editorial dark tokens and snappy motion rules.',
          );
    useAppSessionStore.getState().requestComposerDraftInsert(prompt);
  };

  const checkProjectsBrandStatus = useCallback(async () => {
    setCheckingProjects(true);
    try {
      const list = projects.length > 0 ? projects : await loadProjects();
      const entries = await Promise.all(
        list.map(async (p) => {
          try {
            const res = await api.getBrandKit(p.id);
            return [p.id, { bound: res.bound, brandName: res.brandKit?.name }] as const;
          } catch {
            return [p.id, { bound: false }] as const;
          }
        }),
      );
      setProjectBoundInfo(Object.fromEntries(entries));
    } finally {
      setCheckingProjects(false);
    }
  }, [projects, loadProjects]);

  const handleOpenImportPicker = () => {
    const next = !importPickerOpen;
    setImportPickerOpen(next);
    if (next) {
      void checkProjectsBrandStatus();
    }
  };

  const commitSelection = (next: StudioSelection) => {
    setPendingSwitch(null);
    setConfirmDelete(false);
    setInvalidHexNames(null);
    setStatusMsg(null);
    setShowMarkdown(false);
    setNewRule("");
    setSelection(next);
    if (next?.kind === "global") {
      const kit = globalKits.find((k) => k.id === next.id) ?? null;
      setDraft(kit ? structuredClone(kit) : null);
    } else {
      setDraft(null);
    }
    setMobilePane("editor");
  };

  const handleSelectItem = (next: StudioSelection) => {
    if (
      selection &&
      next &&
      selection.kind === next.kind &&
      selection.id === next.id
    ) {
      setMobilePane("editor");
      return;
    }
    if (dirty) {
      setPendingSwitch(next);
      setMobilePane("editor");
      return;
    }
    commitSelection(next);
  };

  const commitCreateBlank = async () => {
    if (creating) return;
    setCreating(true);
    setPendingSwitch(null);
    setStatusMsg(null);
    try {
      const index = globalKits.length + 1;
      const created = await createGlobalKit({
        source: "blank",
        name: isZh ? `自定义品牌 ${index}` : `Custom Brand ${index}`,
        locale,
      });
      setSelection({ kind: "global", id: created.id });
      setDraft(structuredClone(created));
      setShowMarkdown(false);
      setMobilePane("editor");
      setStatusMsg({
        tone: "ok",
        text: l(`已从中性骨架创建「${created.name}」`, `Created "${created.name}" from neutral skeleton`),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("新建品牌失败", "Failed to create brand"),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleCreateBlank = () => {
    if (dirty) {
      setPendingSwitch("blank");
      setMobilePane("editor");
      return;
    }
    void commitCreateBlank();
  };

  const handleForkPreset = async (preset: BrandKitPreset) => {
    if (creating) return;
    setCreating(true);
    setStatusMsg(null);
    try {
      const loc = localizeBrandPreset(preset, locale);
      const content = localizeBrandPresetContent(preset, locale);
      const created = await createGlobalKit({
        source: "preset",
        presetId: preset.id,
        name: isZh ? `${loc.name}（派生）` : `${preset.name} Copy`,
        tagline: content.description,
        colors: content.colors,
        typography: { ...preset.typography },
        motion: { ...preset.motion, notes: content.motionNotes },
        rules: content.rules,
        locale,
      });
      setSelection({ kind: "global", id: created.id });
      setDraft(structuredClone(created));
      setShowMarkdown(false);
      setMobilePane("editor");
      setStatusMsg({
        tone: "ok",
        text: l(`已从官方模板派生「${created.name}」`, `Forked "${created.name}" to My Brand Library`),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("派生官方模板失败", "Failed to fork template"),
      });
    } finally {
      setCreating(false);
    }
  };

  const commitImportFromProject = async (projectId: string) => {
    if (creating) return;
    setCreating(true);
    setPendingSwitch(null);
    setStatusMsg(null);
    try {
      const created = await createGlobalKit({
        source: "project",
        projectId,
      });
      setImportPickerOpen(false);
      setSelection({ kind: "global", id: created.id });
      setDraft(structuredClone(created));
      setShowMarkdown(false);
      setMobilePane("editor");
      setStatusMsg({
        tone: "ok",
        text: l(
          `已从项目导入「${created.name}」（含 Logo 与字体资产）`,
          `Imported "${created.name}" from project (including Logo & font assets)`,
        ),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("从项目导入失败", "Failed to import from project"),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleImportFromProject = (projectId: string) => {
    if (dirty) {
      setPendingSwitch({ kind: "import", projectId });
      setMobilePane("editor");
      return;
    }
    void commitImportFromProject(projectId);
  };

  const handleSave = useCallback(async (): Promise<GlobalBrandKitRecord | null> => {
    if (!draft) return null;
    const invalidColors = findInvalidBrandColors(draft.colors);
    if (invalidColors.length > 0) {
      setInvalidHexNames(invalidColors.map((c) => c.name.trim() || c.role));
      return null;
    }
    setSaving(true);
    setInvalidHexNames(null);
    setStatusMsg(null);
    try {
      const updated = await updateGlobalKit(draft.id, {
        name: draft.name,
        tagline: draft.tagline,
        colors: draft.colors.map((c) => ({ ...c, hex: normalizeHex6(c.hex, "#3b82f6") })),
        typography: draft.typography,
        motion: draft.motion,
        logoPath: draft.logoPath,
        rules: draft.rules,
      });
      setDraft(structuredClone(updated));
      setStatusMsg({
        tone: "ok",
        text: l(
          `已保存至全局品牌库（v${updated.version}）`,
          `Saved to Global Brand Library (v${updated.version})`,
        ),
      });
      return updated;
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("保存品牌失败", "Failed to save brand kit"),
      });
      return null;
    } finally {
      setSaving(false);
    }
  }, [draft, updateGlobalKit, l]);

  const handleMountToActiveProject = async () => {
    if (!activeProjectId || mounting) return;
    setMounting(true);
    setStatusMsg(null);
    try {
      if (selection?.kind === "global" && draft) {
        const kitToMount = dirty ? await handleSave() : draft;
        if (!kitToMount) {
          setMounting(false);
          return;
        }
        await api.mountBrandKit(activeProjectId, { brandKitId: kitToMount.id });
        notifyProjectMounted(activeProjectId, true);
        void loadProjectFiles(activeProjectId);
        setStatusMsg({
          tone: "ok",
          text: l(
            `已将「${kitToMount.name}」(v${kitToMount.version}) 挂载到当前项目`,
            `Mounted "${kitToMount.name}" (v${kitToMount.version}) to current project`,
          ),
        });
      } else if (selection?.kind === "preset" && selectedPreset) {
        const loc = localizeBrandPreset(selectedPreset, locale);
        await api.mountBrandKit(activeProjectId, {
          presetId: selectedPreset.id,
          name: loc.name,
          locale,
        });
        notifyProjectMounted(activeProjectId, true);
        void loadProjectFiles(activeProjectId);
        setStatusMsg({
          tone: "ok",
          text: l(
            `已将官方模板「${loc.name}」挂载到当前项目`,
            `Mounted template "${loc.name}" to current project`,
          ),
        });
      }
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("挂载失败", "Mount failed"),
      });
    } finally {
      setMounting(false);
    }
  };

  const handleUploadAsset = async (file: File, role: "logo" | "font") => {
    if (!draft) return;
    setUploadingRole(role);
    setStatusMsg(null);
    try {
      const { asset, brandKit } = await uploadGlobalAsset(draft.id, file, role);
      setDraft((prev) =>
        prev && prev.id === brandKit.id
          ? {
              ...prev,
              version: brandKit.version,
              updatedAt: brandKit.updatedAt,
              logoPath: role === "logo" ? asset.relativePath : prev.logoPath,
              assets: brandKit.assets,
              rawMarkdown: brandKit.rawMarkdown,
            }
          : structuredClone(brandKit),
      );
      setStatusMsg({
        tone: "ok",
        text:
          role === "logo"
            ? l(`Logo 已上传：${asset.name}`, `Logo uploaded: ${asset.name}`)
            : l(`字体已上传：${asset.fontFamily ?? asset.name}`, `Font uploaded: ${asset.fontFamily ?? asset.name}`),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("资产上传失败", "Asset upload failed"),
      });
    } finally {
      setUploadingRole(null);
    }
  };

  const handleDeleteAsset = async (filename: string) => {
    if (!draft) return;
    setDeletingAssetName(filename);
    setStatusMsg(null);
    try {
      const updated = await deleteGlobalAsset(draft.id, filename);
      setDraft((prev) =>
        prev && prev.id === updated.id
          ? {
              ...prev,
              version: updated.version,
              updatedAt: updated.updatedAt,
              logoPath: updated.logoPath,
              assets: updated.assets,
              rawMarkdown: updated.rawMarkdown,
            }
          : structuredClone(updated),
      );
      setStatusMsg({
        tone: "ok",
        text: l(`已移除资产：${filename}`, `Removed asset: ${filename}`),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("移除资产失败", "Failed to remove asset"),
      });
    } finally {
      setDeletingAssetName(null);
    }
  };

  const handleDeleteGlobal = async () => {
    if (!draft || deleting) return;
    setDeleting(true);
    setStatusMsg(null);
    try {
      const deletedId = draft.id;
      const deletedName = draft.name;
      await deleteGlobalKit(deletedId);
      setConfirmDelete(false);
      const remaining = useBrandKitStore.getState().globalKits;
      if (remaining.length > 0) {
        setSelection({ kind: "global", id: remaining[0]!.id });
        setDraft(structuredClone(remaining[0]!));
      } else {
        setSelection({ kind: "preset", id: BRAND_KIT_PRESETS[0]!.id });
        setDraft(null);
      }
      setStatusMsg({
        tone: "ok",
        text: l(
          `已从全局库删除「${deletedName}」（已挂载项目保持独立不受影响）`,
          `Deleted "${deletedName}" from library (mounted projects remain self-contained)`,
        ),
      });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : l("删除品牌失败", "Failed to delete brand"),
      });
    } finally {
      setDeleting(false);
    }
  };

  // Keep live shortcut state in a ref updated synchronously on render so Escape/Cmd+S never hit a stale closure
  const keyStateRef = useRef({
    draft,
    pendingSwitch,
    confirmDelete,
    importPickerOpen,
    search,
    handleSave,
    onClose,
  });
  keyStateRef.current = {
    draft,
    pendingSwitch,
    confirmDelete,
    importPickerOpen,
    search,
    handleSave,
    onClose,
  };

  // Keyboard shortcuts: Escape cascade + Cmd/Ctrl+S
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      const cur = keyStateRef.current;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        if (cur.draft) {
          e.preventDefault();
          void cur.handleSave();
        }
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (cur.pendingSwitch) {
        setPendingSwitch(null);
        return;
      }
      if (cur.confirmDelete) {
        setConfirmDelete(false);
        return;
      }
      if (cur.importPickerOpen) {
        setImportPickerOpen(false);
        return;
      }
      if (document.activeElement === searchInputRef.current && cur.search.length > 0) {
        setSearch("");
        return;
      }
      cur.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const filteredGlobalKits = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return globalKits;
    return globalKits.filter(
      (k) =>
        k.name.toLowerCase().includes(q) ||
        k.tagline.toLowerCase().includes(q) ||
        k.id.toLowerCase().includes(q),
    );
  }, [globalKits, search]);

  const filteredPresets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return BRAND_KIT_PRESETS;
    return BRAND_KIT_PRESETS.filter((p) => {
      const loc = localizeBrandPreset(p, locale);
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        loc.name.toLowerCase().includes(q) ||
        loc.description.toLowerCase().includes(q)
      );
    });
  }, [search, locale]);

  const markdownPreview = useMemo(() => {
    if (draft) {
      return buildBrandKitMarkdownPreview(draft);
    }
    if (selectedPreset) {
      const loc = localizeBrandPreset(selectedPreset, locale);
      const content = localizeBrandPresetContent(selectedPreset, locale);
      return buildBrandKitMarkdownPreview({
        name: loc.name,
        tagline: content.description,
        colors: content.colors,
        typography: selectedPreset.typography,
        motion: { ...selectedPreset.motion, notes: content.motionNotes },
        logoPath: null,
        rules: content.rules,
        assets: [],
      });
    }
    return "";
  }, [draft, selectedPreset, locale]);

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

  if (!open) return null;

  const mutateDraft = (updater: (prev: GlobalBrandKitRecord) => GlobalBrandKitRecord) => {
    setDraft((prev) => (prev ? updater(prev) : prev));
    setInvalidHexNames(null);
    setStatusMsg(null);
  };

  const updateColor = (id: string, patch: Partial<BrandColorToken>) => {
    mutateDraft((prev) => ({
      ...prev,
      colors: prev.colors.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };

  const previewSource = draft
    ? {
        name: draft.name,
        tagline: draft.tagline,
        colors: draft.colors,
        typography: draft.typography,
        motion: draft.motion,
        logoAsset: draft.logoPath
          ? draft.assets.find((a) => a.relativePath === draft.logoPath) ?? null
          : null,
      }
    : selectedPreset
      ? (() => {
          const loc = localizeBrandPreset(selectedPreset, locale);
          const content = localizeBrandPresetContent(selectedPreset, locale);
          return {
            name: loc.name,
            tagline: content.description,
            colors: content.colors,
            typography: selectedPreset.typography,
            motion: { ...selectedPreset.motion, notes: content.motionNotes },
            logoAsset: null,
          };
        })()
      : null;

  const getRoleHex = (colors: readonly BrandColorToken[], role: BrandColorRole, fallback: string) =>
    normalizeHex6(colors.find((c) => c.role === role)?.hex ?? "", fallback);

  const specimenBg = previewSource ? getRoleHex(previewSource.colors, "background", "#121212") : "#121212";
  const specimenSurface = previewSource ? getRoleHex(previewSource.colors, "surface", "#1d1d1d") : "#1d1d1d";
  const specimenInk = previewSource ? getRoleHex(previewSource.colors, "text", "#f5f5f5") : "#f5f5f5";
  const specimenAccent = previewSource ? getRoleHex(previewSource.colors, "accent", "#3b82f6") : "#3b82f6";
  const specimenIsLight = hexLuminance(specimenBg) > 0.52;
  const safeDisplayFont = previewSource ? sanitizeFontFamilyName(previewSource.typography.displayFont) : "";
  const safeBodyFont = previewSource ? sanitizeFontFamilyName(previewSource.typography.bodyFont) : "";
  const safeMonoFont = previewSource ? sanitizeFontFamilyName(previewSource.typography.monoFont) : "";

  const fontAssets = draft ? draft.assets.filter((a) => a.kind === "font") : [];
  const logoAsset = draft?.logoPath
    ? draft.assets.find((a) => a.relativePath === draft.logoPath) ?? null
    : null;
  const invalidColorsNow = draft ? findInvalidBrandColors(draft.colors) : [];

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[92] flex items-center justify-center p-2.5 sm:p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={l("全局品牌库工作坊", "Global Brand Kit Studio")}
        data-testid="brand-kit-studio-modal"
        className={`cut-modal-panel w-full ${
          brandAiOpen ? "max-w-[1420px]" : "max-w-[1060px]"
        } h-[min(88dvh,760px)] rounded-xl overflow-hidden flex flex-col focus:outline-none transition-[max-width] duration-150`}
        style={{ color: "var(--cut-text)" }}
      >
        {/* Top Modal Header */}
        <div
          className="min-h-12 px-3.5 sm:px-4 py-2 flex items-center justify-between gap-2 sm:gap-3 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0"
              style={{
                background: "var(--cut-accent-purple-light)",
                border: "1px solid var(--cut-accent-purple-border)",
                color: "var(--cut-accent-purple)",
              }}
            >
              <Palette size={15} weight="fill" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="text-[13.5px] font-semibold leading-tight truncate"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {l("全局品牌库工作坊", "Brand Kit Studio")}
                </span>
                <span
                  className="hidden sm:inline-block text-[10px] cut-mono px-1.5 py-px rounded"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                    color: "var(--cut-text-tertiary)",
                  }}
                >
                  {globalKits.length} {l("品牌", "brands")} · {BRAND_KIT_PRESETS.length} {l("模板", "templates")}
                </span>
              </div>
              <div
                className="hidden sm:block text-[10.5px] cut-mono truncate"
                style={{ color: "var(--cut-text-tertiary)" }}
              >
                {l(
                  "~/.cut/brand-kits · 独立于项目管理，按需挂载至项目 frame.md 与 assets/brand-kit/",
                  "~/.cut/brand-kits · Managed globally, materialized on demand to project frame.md & assets/brand-kit/",
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeProjectId && (draft || selectedPreset) && (
              <button
                type="button"
                data-testid="brand-studio-mount-project-btn"
                disabled={mounting || saving}
                onClick={() => void handleMountToActiveProject()}
                className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
                style={{
                  borderColor: "var(--cut-accent-green-border)",
                  color: "var(--cut-accent-green)",
                }}
              >
                {mounting ? (
                  <SpinnerGap size={12} className="animate-spin" />
                ) : (
                  <PlugsConnected size={12} />
                )}
                <span className="hidden sm:inline">{l("挂载到当前项目", "Mount to Project")}</span>
                <span className="sm:hidden">{l("挂载", "Mount")}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="brand-ai-toggle-btn"
              data-active={brandAiOpen ? "true" : "false"}
              onClick={() => {
                if (typeof window !== "undefined" && window.innerWidth < 768) {
                  if (mobilePane === "ai" && brandAiOpen) {
                    setBrandAiOpen(false);
                    setMobilePane(previewSource ? "editor" : "list");
                  } else {
                    setBrandAiOpen(true);
                    setMobilePane("ai");
                  }
                } else {
                  toggleBrandAiOpen();
                }
              }}
              className="cut-btn-ghost h-7 px-2 sm:px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
              style={
                brandAiOpen
                  ? {
                      background: "var(--cut-accent-blue-light)",
                      border: "1px solid var(--cut-accent-blue-border)",
                      color: "var(--cut-heading)",
                    }
                  : undefined
              }
              title={l(
                "展开总制片 AI 伴随侧栏，用自然语言创建或微调品牌色板与动效准则（⌘J / Ctrl+J）",
                "Toggle embedded AI Companion sidebar (⌘J / Ctrl+J)",
              )}
              aria-label={l("AI 统筹", "AI Architect")}
            >
              <Sparkle
                size={12}
                weight={brandAiOpen ? "fill" : "regular"}
                style={{ color: "var(--cut-accent-blue)" }}
              />
              <span className="hidden sm:inline">{l("AI 统筹", "AI Architect")}</span>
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
              onClick={onClose}
              aria-label={l("关闭品牌库工作坊", "Close Brand Kit Studio")}
              className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Mobile Pane Switcher (< 768px) */}
        <div
          data-testid="brand-mobile-tabs"
          className="md:hidden px-3 py-1.5 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="cut-segmented flex items-center gap-1">
            {(
              [
                {
                  id: "list" as const,
                  testId: "brand-studio-mobile-back",
                  label: l(`品牌库 (${globalKits.length})`, `Brands (${globalKits.length})`),
                  hasDot: false,
                },
                {
                  id: "editor" as const,
                  testId: "brand-mobile-tab-editor",
                  label: previewSource ? previewSource.name : l("规范编辑", "Editor"),
                  hasDot: dirty,
                },
                {
                  id: "ai" as const,
                  testId: "brand-mobile-tab-ai",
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
                  data-testid={tab.testId}
                  onClick={() => {
                    if (tab.id === "ai") setBrandAiOpen(true);
                    setMobilePane(tab.id);
                  }}
                  className="cut-segmented-item flex-1 min-w-0 h-7 px-2 text-[11.5px] font-medium inline-flex items-center justify-center gap-1"
                >
                  {"isAi" in tab && tab.isAi && (
                    <Sparkle
                      size={11}
                      weight={active ? "fill" : "regular"}
                      className="shrink-0"
                      style={{ color: "var(--cut-accent-blue)" }}
                    />
                  )}
                  <span className="truncate">{tab.label}</span>
                  {tab.hasDot && (
                    <span
                      aria-hidden="true"
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        background:
                          tab.id === "editor"
                            ? "var(--cut-accent-amber)"
                            : "var(--cut-accent-green)",
                      }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Sidebar: My Brand Library + Official Templates */}
          <aside
            className={`${
              mobilePane === "list" ? "flex" : "hidden"
            } md:flex w-full md:w-[272px] shrink-0 flex-col min-h-0`}
            style={{
              background: "var(--cut-bg)",
              borderRight: "1px solid var(--cut-border)",
            }}
          >
            {/* Search & Starting Points */}
            <div
              className="p-2.5 space-y-2 shrink-0"
              style={{ borderBottom: "1px solid var(--cut-border)" }}
            >
              <div className="relative">
                <MagnifyingGlass
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: "var(--cut-text-tertiary)" }}
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={l("搜索品牌或模板…", "Search brands or templates…")}
                  aria-label={l("搜索品牌或模板", "Search brands or templates")}
                  className="cut-input w-full h-7 pl-7 pr-6 text-[11.5px]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label={l("清空搜索", "Clear search")}
                    className="cut-btn-ghost absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 inline-flex items-center justify-center"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="brand-studio-new-blank"
                  disabled={creating}
                  onClick={handleCreateBlank}
                  className="cut-btn-primary h-7 px-2 text-[11px] font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap"
                >
                  {creating ? <SpinnerGap size={11} className="animate-spin" /> : <Plus size={11} weight="bold" />}
                  {l("新建空白", "New Blank")}
                </button>
                <button
                  type="button"
                  data-testid="brand-studio-import-project-btn"
                  disabled={creating}
                  onClick={handleOpenImportPicker}
                  className="cut-btn-secondary h-7 px-2 text-[11px] inline-flex items-center justify-center gap-1 whitespace-nowrap"
                  style={
                    importPickerOpen
                      ? {
                          borderColor: "var(--cut-accent-purple-border)",
                          color: "var(--cut-accent-purple)",
                        }
                      : undefined
                  }
                >
                  <FolderOpen size={11} />
                  {l("项目导入", "From Project")}
                </button>
              </div>

              {/* Inline Import-from-Project Picker (Starting Point #3) */}
              {importPickerOpen && (
                <div
                  data-testid="brand-studio-import-picker"
                  className="rounded-lg p-2 space-y-1.5"
                  style={{
                    background: "var(--cut-surface)",
                    border: "1px solid var(--cut-border-light)",
                  }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
                      {l("从已有项目导入品牌规范", "Import from existing project")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setImportPickerOpen(false)}
                      className="cut-btn-ghost h-5 w-5 inline-flex items-center justify-center"
                      aria-label={l("关闭导入列表", "Close import list")}
                    >
                      <X size={10} />
                    </button>
                  </div>

                  {checkingProjects ? (
                    <div className="py-3 flex items-center justify-center gap-1.5 text-[11px]">
                      <SpinnerGap size={12} className="animate-spin" />
                      <span style={{ color: "var(--cut-text-secondary)" }}>
                        {l("扫描项目 frame.md…", "Scanning projects…")}
                      </span>
                    </div>
                  ) : projects.length === 0 ? (
                    <p className="text-[10.5px] py-2 text-center" style={{ color: "var(--cut-text-tertiary)" }}>
                      {l("暂无已有项目", "No existing projects yet")}
                    </p>
                  ) : (
                    <div className="max-h-[144px] overflow-y-auto cut-scroll space-y-1">
                      {projects.map((p) => {
                        const info = projectBoundInfo[p.id];
                        const isBound = info?.bound ?? false;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            data-import-project-id={p.id}
                            disabled={!isBound || creating}
                            onClick={() => void handleImportFromProject(p.id)}
                            className="w-full text-left px-2 py-1.5 rounded-md flex items-center justify-between gap-1.5 text-[11px] transition-colors disabled:opacity-45"
                            style={{
                              background: "var(--cut-bg)",
                              border: "1px solid var(--cut-border)",
                            }}
                          >
                            <div className="min-w-0">
                              <div className="font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                                {p.name}
                              </div>
                              <div className="text-[10px] cut-mono truncate" style={{ color: "var(--cut-text-tertiary)" }}>
                                {isBound
                                  ? info?.brandName || "frame.md"
                                  : l("未绑定品牌", "Unbound")}
                              </div>
                            </div>
                            {isBound && (
                              <DownloadSimple
                                size={12}
                                className="shrink-0"
                                style={{ color: "var(--cut-accent-green)" }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Dual-Section Sidebar List */}
            <div className="flex-1 overflow-y-auto cut-scroll p-2 space-y-3">
              {/* Section 1: My Brand Library */}
              <div className="space-y-1">
                <div className="px-1.5 flex items-center justify-between">
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wider cut-mono"
                    style={{ color: "var(--cut-text-tertiary)" }}
                  >
                    {l("我的品牌库", "My Brand Library")}
                  </span>
                  <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {filteredGlobalKits.length}
                  </span>
                </div>

                {loading && globalKits.length === 0 ? (
                  <div className="py-4 flex items-center justify-center gap-1.5 text-[11px]">
                    <SpinnerGap size={12} className="animate-spin" />
                    <span style={{ color: "var(--cut-text-tertiary)" }}>{l("加载中…", "Loading…")}</span>
                  </div>
                ) : filteredGlobalKits.length === 0 ? (
                  <div
                    className="px-2.5 py-3 rounded-lg text-[11px] space-y-1"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px dashed var(--cut-border)",
                      color: "var(--cut-text-tertiary)",
                    }}
                  >
                    <div style={{ color: "var(--cut-text-secondary)" }}>
                      {search
                        ? l("没有匹配的自建品牌", "No matching custom brands")
                        : l("品牌库尚为空", "Your library is empty")}
                    </div>
                    {!search && (
                      <div className="space-y-2 pt-0.5">
                        <div className="leading-relaxed">
                          {l(
                            "点击「新建空白」、「项目导入」、下方官方模板派生，或让总制片 AI 生成专属色板。",
                            "Start from Blank, import from a project, fork a template, or ask AI to generate a Brand Kit.",
                          )}
                        </div>
                        <button
                          type="button"
                          data-testid="brand-ai-empty-generate-btn"
                          onClick={() => handleOpenBrandAiPrompt("create")}
                          className="w-full h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center justify-center gap-1"
                          style={{
                            background: "var(--cut-accent-blue-light)",
                            border: "1px solid var(--cut-accent-blue-border)",
                            color: "var(--cut-accent-blue)",
                          }}
                        >
                          <Sparkle size={11} weight="fill" />
                          <span>{l("AI 生成品牌规范", "AI Generate Brand Kit")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  filteredGlobalKits.map((kit) => {
                    const active = selection?.kind === "global" && selection.id === kit.id;
                    const fontCount = kit.assets.filter((a) => a.kind === "font").length;
                    return (
                      <button
                        key={kit.id}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          const payload: CutDraggedResource[] = [
                            {
                              kind: "brand_kit",
                              path: kit.id,
                              label: kit.name,
                              detail: `${l("全局品牌", "Brand Kit")} v${kit.version}`,
                            },
                          ];
                          e.dataTransfer.effectAllowed = "copy";
                          e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify(payload));
                          e.dataTransfer.setData("text/plain", `@${kit.id}`);
                          setGlobalResourceDragging(true);
                        }}
                        data-brand-kit-item={kit.id}
                        data-active={active ? "true" : "false"}
                        onClick={() => handleSelectItem({ kind: "global", id: kit.id })}
                        className="cut-skill-item w-full text-left px-2.5 py-2 rounded-lg flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-1.5">
                            <TriSwatchBar colors={kit.colors} />
                            <span
                              className="text-[12px] font-medium truncate"
                              style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                            >
                              {kit.name}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                            <span>v{kit.version}</span>
                            {kit.logoPath && <span>· Logo</span>}
                            {fontCount > 0 && (
                              <span>
                                · {fontCount} {l("字体", fontCount > 1 ? "fonts" : "font")}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Section 2: Official Templates */}
              <div className="space-y-1">
                <div className="px-1.5 flex items-center justify-between">
                  <span
                    className="text-[10px] font-semibold uppercase tracking-wider cut-mono"
                    style={{ color: "var(--cut-text-tertiary)" }}
                  >
                    {l("官方模板", "Official Templates")}
                  </span>
                  <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {filteredPresets.length}
                  </span>
                </div>

                {filteredPresets.map((preset) => {
                  const active = selection?.kind === "preset" && selection.id === preset.id;
                  const loc = localizeBrandPreset(preset, locale);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        const payload: CutDraggedResource[] = [
                          {
                            kind: "brand_kit",
                            path: `preset:${preset.id}`,
                            label: loc.name,
                            detail: l("官方品牌预设", "Official Brand Preset"),
                          },
                        ];
                        e.dataTransfer.effectAllowed = "copy";
                        e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify(payload));
                        e.dataTransfer.setData("text/plain", `@preset:${preset.id}`);
                        setGlobalResourceDragging(true);
                      }}
                      data-official-preset-item={preset.id}
                      data-active={active ? "true" : "false"}
                      onClick={() => handleSelectItem({ kind: "preset", id: preset.id })}
                      className="cut-skill-item w-full text-left px-2.5 py-2 rounded-lg space-y-1"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <TriSwatchBar colors={preset.colors} />
                          <span
                            className="text-[12px] font-medium truncate"
                            style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                          >
                            {loc.name}
                          </span>
                        </div>
                        <span
                          className="text-[9.5px] cut-mono px-1 py-px rounded shrink-0"
                          style={{
                            background: "var(--cut-surface)",
                            border: "1px solid var(--cut-border)",
                            color: "var(--cut-text-tertiary)",
                          }}
                        >
                          {l("官方", "Official")}
                        </span>
                      </div>
                      <p
                        className="text-[10.5px] line-clamp-1"
                        style={{ color: "var(--cut-text-tertiary)" }}
                      >
                        {loc.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Right Pane: Editor / Official Template Inspector */}
          <section
            className={`${
              mobilePane === "editor" ? "flex" : "hidden"
            } md:flex flex-1 min-w-0 flex-col min-h-0`}
            style={{ background: "var(--cut-surface)" }}
          >
            {/* Unsaved changes switch guard */}
            {pendingSwitch && (
              <div
                className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] shrink-0"
                style={{
                  background: "var(--cut-accent-amber-light)",
                  borderBottom: "1px solid var(--cut-accent-amber-border)",
                  color: "var(--cut-accent-amber)",
                }}
              >
                <span>
                  {l(
                    "当前品牌有未保存更改，确定放弃并切换？",
                    "You have unsaved changes. Discard and switch?",
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPendingSwitch(null)}
                    className="cut-btn-ghost h-6 px-2 text-[11px]"
                  >
                    {l("继续编辑", "Keep Editing")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = pendingSwitch;
                      if (next === "blank") void commitCreateBlank();
                      else if (next && next.kind === "import") {
                        void commitImportFromProject(next.projectId);
                      } else {
                        commitSelection(next);
                      }
                    }}
                    className="cut-btn-secondary h-6 px-2 text-[11px]"
                  >
                    {l("放弃并切换", "Discard & Switch")}
                  </button>
                </div>
              </div>
            )}

            {/* Right Pane Sub-Header */}
            {(draft || selectedPreset) && (
              <div
                className="px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0"
                style={{
                  background: "var(--cut-surface2)",
                  borderBottom: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="text-[13px] font-semibold truncate"
                    style={{ color: "var(--cut-heading)" }}
                  >
                    {draft
                      ? draft.name || l("未命名品牌", "Untitled Brand")
                      : localizeBrandPreset(selectedPreset!, locale).name}
                  </span>
                  {draft ? (
                    <span
                      data-testid="brand-studio-version-badge"
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        background: "var(--cut-bg)",
                        border: "1px solid var(--cut-border)",
                        color: "var(--cut-text-secondary)",
                      }}
                    >
                      v{draft.version}
                    </span>
                  ) : (
                    <span
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                      style={{
                        background: "var(--cut-accent-purple-light)",
                        border: "1px solid var(--cut-accent-purple-border)",
                        color: "var(--cut-accent-purple)",
                      }}
                    >
                      {l("官方模板 · 只读预览", "Official Template · Preview")}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-testid="brand-ai-generate-btn"
                    onClick={() =>
                      handleOpenBrandAiPrompt(draft ? "refine" : "create")
                    }
                    className="h-6 px-2 rounded-md text-[10.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                    style={{
                      background: "var(--cut-accent-blue-light)",
                      border: "1px solid var(--cut-accent-blue-border)",
                      color: "var(--cut-accent-blue)",
                    }}
                    title={l(
                      "在右侧 AI 伴随侧栏中用自然语言生成或微调品牌规范",
                      "Generate or refine Brand Kit via AI Companion",
                    )}
                  >
                    <Sparkle size={11} weight="fill" />
                    <span className="hidden sm:inline">
                      {draft
                        ? l("AI 微调品牌规范", "AI Refine Brand")
                        : l("AI 生成品牌规范", "AI Generate Brand")}
                    </span>
                    <span className="sm:hidden">AI</span>
                  </button>

                  <div className="cut-segmented inline-flex items-center gap-0.5">
                    <button
                      type="button"
                      data-active={!showMarkdown ? "true" : "false"}
                      onClick={() => setShowMarkdown(false)}
                      className="cut-segmented-item h-6 px-2 text-[10.5px]"
                      style={{
                        color: !showMarkdown ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                    >
                      {l("可视化", "Visual")}
                    </button>
                    <button
                      type="button"
                      data-testid="brand-studio-md-toggle"
                      data-active={showMarkdown ? "true" : "false"}
                      onClick={() => setShowMarkdown(true)}
                      className="cut-segmented-item h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1"
                      style={{
                        color: showMarkdown ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                    >
                      <Code size={11} />
                      MD
                    </button>
                  </div>

                  {selectedPreset && (
                    <button
                      type="button"
                      data-testid="brand-studio-fork-preset"
                      disabled={creating}
                      onClick={() => void handleForkPreset(selectedPreset)}
                      className="cut-btn-primary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {creating ? (
                        <SpinnerGap size={12} className="animate-spin" />
                      ) : (
                        <CopySimple size={12} />
                      )}
                      {l("一键派生到我的品牌库", "Fork to My Library")}
                    </button>
                  )}

                  {draft && !confirmDelete && (
                    <button
                      type="button"
                      data-testid="brand-studio-delete-btn"
                      onClick={() => setConfirmDelete(true)}
                      className="cut-btn-ghost h-7 px-2 text-[11px] inline-flex items-center gap-1 hover:!text-[var(--cut-accent-red)]"
                      title={l("从全局品牌库删除", "Delete from Global Library")}
                    >
                      <Trash size={12} />
                      <span className="hidden sm:inline">{l("删除", "Delete")}</span>
                    </button>
                  )}

                  {draft && confirmDelete && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid="brand-studio-confirm-delete"
                        disabled={deleting}
                        onClick={() => void handleDeleteGlobal()}
                        className="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1"
                        style={{
                          background: "var(--cut-accent-red-light)",
                          border: "1px solid var(--cut-accent-red-border)",
                          color: "var(--cut-accent-red)",
                        }}
                      >
                        {deleting && <SpinnerGap size={11} className="animate-spin" />}
                        {l("确认删除", "Confirm")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="cut-btn-ghost h-7 px-2 text-[11px]"
                      >
                        {l("取消", "Cancel")}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Main Scrollable Content */}
            <div className="flex-1 overflow-y-auto cut-scroll p-4 space-y-5">
              {!previewSource ? (
                <div className="py-16 text-center space-y-2">
                  <p className="text-[12.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                    {l("请从左侧选择品牌或官方模板", "Select a brand or official template from the left")}
                  </p>
                </div>
              ) : showMarkdown ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                      {l("挂载到项目时将自动写入 frame.md", "Materialized into project frame.md on mount")}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyMarkdown}
                      className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-1"
                      style={copiedMd ? { color: "var(--cut-accent-green)" } : undefined}
                    >
                      {copiedMd ? <Check size={11} weight="bold" /> : <Copy size={11} />}
                      {copiedMd ? l("已复制", "Copied") : l("复制", "Copy")}
                    </button>
                  </div>
                  <pre
                    data-testid="brand-studio-md-preview"
                    className="p-3.5 rounded-lg text-[11.5px] leading-relaxed cut-mono whitespace-pre-wrap break-words"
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
                <>
                  {/* Live Specimen Preview Card */}
                  <div
                    data-testid="brand-studio-specimen"
                    className="rounded-xl p-4 sm:p-5 space-y-3 overflow-hidden"
                    style={{
                      background: specimenBg,
                      border: `1px solid ${specimenIsLight ? "rgba(28, 25, 23, 0.16)" : "var(--cut-border-light)"}`,
                      boxShadow: "var(--cut-shadow-sm)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {previewSource.logoAsset && (
                          <img
                            src={previewSource.logoAsset.url}
                            alt={l("品牌标志预览", "Brand logo preview")}
                            className="w-6 h-6 object-contain rounded p-0.5 shrink-0"
                            style={{
                              background: specimenSurface,
                              border: `1px solid ${specimenIsLight ? "rgba(28,25,23,0.14)" : "rgba(255,255,255,0.14)"}`,
                            }}
                          />
                        )}
                        <span
                          className="text-[10.5px] tracking-wide px-2 py-0.5 rounded cut-mono truncate"
                          style={{
                            background: specimenSurface,
                            color: specimenAccent,
                            border: `1px solid ${specimenIsLight ? "rgba(28,25,23,0.16)" : `${specimenAccent}55`}`,
                          }}
                        >
                          <span className="uppercase">
                            {localizeBrandPacing(previewSource.motion.pacing, locale)}
                          </span>
                          {" · "}
                          <span>{previewSource.motion.defaultEase || "power2.out"}</span>
                        </span>
                      </div>
                      <span
                        className="text-[10px] px-2 py-0.5 rounded shrink-0"
                        style={{
                          background: specimenSurface,
                          color: specimenInk,
                          opacity: 0.85,
                          fontFamily: safeMonoFont
                            ? `"${safeMonoFont}", var(--cut-font-mono)`
                            : "var(--cut-font-mono)",
                        }}
                      >
                        00:08.24 · 30fps
                      </span>
                    </div>

                    <div
                      className="text-[22px] sm:text-[26px] leading-tight truncate"
                      style={{
                        color: specimenInk,
                        fontFamily: safeDisplayFont
                          ? `"${safeDisplayFont}", var(--cut-font-body)`
                          : "var(--cut-font-body)",
                        fontWeight: Number(previewSource.typography.headlineWeight) || 700,
                        letterSpacing: previewSource.typography.letterSpacing,
                      }}
                    >
                      {previewSource.name || l("品牌主标题样张", "Brand Display Specimen")}
                    </div>

                    <div
                      className="text-[12px] leading-relaxed line-clamp-2"
                      style={{
                        color: specimenInk,
                        opacity: 0.78,
                        fontFamily: safeBodyFont
                          ? `"${safeBodyFont}", var(--cut-font-body)`
                          : "var(--cut-font-body)",
                      }}
                    >
                      {previewSource.tagline ||
                        l("实时品牌样张预览 — 色板、字体、Logo 与动效基调", "Live brand specimen — palette, typography, logo & motion")}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      {previewSource.colors.map((c) => {
                        const norm = normalizeHex6(c.hex, "#3b82f6");
                        return (
                          <span
                            key={c.id}
                            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] cut-mono"
                            style={{
                              background: specimenSurface,
                              color: specimenInk,
                              border: `1px solid ${specimenIsLight ? "rgba(28,25,23,0.12)" : "rgba(255,255,255,0.1)"}`,
                            }}
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{
                                background: norm,
                                border: "1px solid rgba(128,128,128,0.4)",
                              }}
                            />
                            <span>{c.name}</span>
                            <span style={{ opacity: 0.65 }}>{norm}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  {/* Read-only Official Template Overview */}
                  {selectedPreset && !draft ? (
                    <div className="space-y-4">
                      <div
                        className="rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                        }}
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-[12px] font-medium" style={{ color: "var(--cut-heading)" }}>
                            {l("官方预设模板为只读基线", "Official templates are read-only starting points")}
                          </div>
                          <div className="text-[11px]" style={{ color: "var(--cut-text-secondary)" }}>
                            {l(
                              "一键派生到「我的品牌库」即可自由修改色板、上传 Logo 与自定义字体。",
                              "Fork to My Brand Library to customize palette, upload your Logo, and add custom fonts.",
                            )}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={creating}
                          onClick={() => void handleForkPreset(selectedPreset)}
                          className="cut-btn-primary h-8 px-3 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                        >
                          <CopySimple size={13} />
                          {l("派生为我的品牌", "Fork to My Library")}
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div
                          className="rounded-lg p-3 space-y-1.5"
                          style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
                        >
                          <div className="text-[10.5px] uppercase tracking-wider cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                            {l("字体与动效", "Typography & Motion")}
                          </div>
                          <div className="text-[11.5px] space-y-1">
                            <div>
                              <span style={{ color: "var(--cut-text-tertiary)" }}>{l("展示字体：", "Display: ")}</span>
                              <span className="cut-mono">{selectedPreset.typography.displayFont}</span>
                            </div>
                            <div>
                              <span style={{ color: "var(--cut-text-tertiary)" }}>{l("正文字体：", "Body: ")}</span>
                              <span className="cut-mono">{selectedPreset.typography.bodyFont}</span>
                            </div>
                            <div>
                              <span style={{ color: "var(--cut-text-tertiary)" }}>{l("等宽字体：", "Mono: ")}</span>
                              <span className="cut-mono">{selectedPreset.typography.monoFont}</span>
                            </div>
                            <div>
                              <span style={{ color: "var(--cut-text-tertiary)" }}>{l("动效缓动：", "Motion: ")}</span>
                              <span className="cut-mono">
                                {localizeBrandPacing(selectedPreset.motion.pacing, locale)} · {selectedPreset.motion.defaultEase}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div
                          className="rounded-lg p-3 space-y-1.5"
                          style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
                        >
                          <div className="text-[10.5px] uppercase tracking-wider cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                            {l("品牌创作守则", "Brand Rules")}
                          </div>
                          <ul className="space-y-1 text-[11.5px] list-disc pl-4">
                            {localizeBrandPresetContent(selectedPreset, locale).rules.map((r, i) => (
                              <li key={i} className="leading-snug">
                                {r}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  ) : draft ? (
                    <>
                      {/* Editable Identity */}
                      <section className="space-y-2">
                        <div
                          className="text-[10.5px] font-medium uppercase tracking-wider"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {l("品牌标识", "Brand Identity")}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            data-testid="brand-studio-name-input"
                            value={draft.name}
                            onChange={(e) => mutateDraft((p) => ({ ...p, name: e.target.value }))}
                            placeholder={l("品牌名称", "Brand name")}
                            aria-label={l("品牌名称", "Brand name")}
                            className="cut-input h-8 px-2.5 text-[12px] font-medium"
                          />
                          <input
                            type="text"
                            data-testid="brand-studio-tagline-input"
                            value={draft.tagline}
                            onChange={(e) => mutateDraft((p) => ({ ...p, tagline: e.target.value }))}
                            placeholder={l("品牌口号或视觉气质描述…", "Tagline or visual direction…")}
                            aria-label={l("品牌口号", "Brand tagline")}
                            className="cut-input h-8 px-2.5 text-[11.5px]"
                          />
                        </div>
                      </section>

                      {/* Editable Color Tokens */}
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
                              mutateDraft((prev) => ({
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
                            className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-1"
                          >
                            <Plus size={11} />
                            {l("新增色值", "Add Color")}
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {draft.colors.map((c) => {
                            const hexValid = isValidHexColor(c.hex);
                            const pickerVal = normalizeHex6(c.hex, "#3b82f6");
                            return (
                              <div
                                key={c.id}
                                data-testid="brand-studio-color-card"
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
                                  {draft.colors.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        mutateDraft((prev) => ({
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
                                <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-1.5">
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

                      {/* Brand Assets: Logo + Custom Font Files (.woff2 / .ttf / .otf) */}
                      <section className="space-y-2.5">
                        <div
                          className="text-[10.5px] font-medium uppercase tracking-wider"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {l("品牌资产：Logo 与自定义字体", "Brand Assets: Logo & Custom Fonts")}
                        </div>

                        <input
                          ref={logoInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg,.avif"
                          className="hidden"
                          data-testid="brand-studio-logo-input"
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
                          data-testid="brand-studio-font-input"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleUploadAsset(f, "font");
                            e.target.value = "";
                          }}
                        />

                        {/* Logo Card */}
                        <div
                          className="p-3 rounded-lg flex flex-wrap items-center justify-between gap-2.5"
                          style={{
                            background: "var(--cut-bg)",
                            border: "1px solid var(--cut-border)",
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {logoAsset ? (
                              <img
                                src={logoAsset.url}
                                alt={l("已上传的品牌 Logo", "Uploaded brand logo")}
                                className="w-10 h-10 rounded-md object-contain p-1 shrink-0"
                                style={{
                                  background: "var(--cut-surface2)",
                                  border: "1px solid var(--cut-border)",
                                }}
                              />
                            ) : (
                              <div
                                className="w-10 h-10 rounded-md flex items-center justify-center shrink-0"
                                style={{
                                  background: "var(--cut-surface2)",
                                  border: "1px dashed var(--cut-border-light)",
                                  color: "var(--cut-text-tertiary)",
                                }}
                              >
                                <Image size={16} />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-[12px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                                {logoAsset ? logoAsset.name : l("尚未上传主 Logo", "No primary logo uploaded")}
                              </div>
                              <div className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                                {logoAsset
                                  ? `${formatFileSize(logoAsset.size)} · ${logoAsset.relativePath}`
                                  : l("支持 PNG / SVG / WebP · 挂载时自动拷贝至项目", "PNG / SVG / WebP · Copied to project on mount")}
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {logoAsset && (
                              <button
                                type="button"
                                disabled={deletingAssetName === logoAsset.name}
                                onClick={() => void handleDeleteAsset(logoAsset.name)}
                                className="cut-btn-ghost h-7 px-2 text-[11px] hover:!text-[var(--cut-accent-red)]"
                              >
                                {l("移除", "Remove")}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={uploadingRole !== null}
                              onClick={() => logoInputRef.current?.click()}
                              className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              {uploadingRole === "logo" ? (
                                <SpinnerGap size={12} className="animate-spin" />
                              ) : (
                                <UploadSimple size={12} />
                              )}
                              {logoAsset ? l("替换 Logo", "Replace Logo") : l("上传 Logo", "Upload Logo")}
                            </button>
                          </div>
                        </div>

                        {/* Custom Fonts Card */}
                        <div
                          className="p-3 rounded-lg space-y-2.5"
                          style={{
                            background: "var(--cut-bg)",
                            border: "1px solid var(--cut-border)",
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <TextAa size={14} style={{ color: "var(--cut-accent-purple)" }} />
                              <span className="text-[12px] font-medium" style={{ color: "var(--cut-heading)" }}>
                                {l("自定义字体文件", "Custom Font Files")}
                              </span>
                              <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                                .woff2 / .ttf / .otf
                              </span>
                            </div>
                            <button
                              type="button"
                              data-testid="brand-studio-upload-font"
                              disabled={uploadingRole !== null}
                              onClick={() => fontInputRef.current?.click()}
                              className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              {uploadingRole === "font" ? (
                                <SpinnerGap size={12} className="animate-spin" />
                              ) : (
                                <UploadSimple size={12} />
                              )}
                              {l("上传字体", "Upload Font")}
                            </button>
                          </div>

                          {fontAssets.length === 0 ? (
                            <p className="text-[11px]" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l(
                                "上传品牌专属字体后可实时预览字形，挂载到项目时将自动拷贝进 assets/brand-kit/ 并生成 @font-face 写入 frame.md。",
                                "Upload brand fonts for live specimen preview; on mount they copy into assets/brand-kit/ with @font-face rules in frame.md.",
                              )}
                            </p>
                          ) : (
                            <div className="space-y-2">
                              {fontAssets.map((f) => {
                                const family = f.fontFamily || deriveFontFamilyFromFilename(f.name);
                                const extBadge = f.name.split(".").pop()?.toUpperCase() || "FONT";
                                const isDisplay = draft.typography.displayFont === family;
                                const isBody = draft.typography.bodyFont === family;
                                const isMono = draft.typography.monoFont === family;
                                return (
                                  <div
                                    key={f.relativePath}
                                    data-testid="brand-studio-font-card"
                                    className="p-2.5 rounded-md space-y-1.5"
                                    style={{
                                      background: "var(--cut-surface)",
                                      border: "1px solid var(--cut-border)",
                                    }}
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 min-w-0">
                                        <span
                                          className="text-[9.5px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                                          style={{
                                            background: "var(--cut-accent-purple-light)",
                                            border: "1px solid var(--cut-accent-purple-border)",
                                            color: "var(--cut-accent-purple)",
                                          }}
                                        >
                                          {extBadge}
                                        </span>
                                        <span className="text-[12px] font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                                          {family}
                                        </span>
                                        <span className="text-[10px] cut-mono shrink-0" style={{ color: "var(--cut-text-tertiary)" }}>
                                          {formatFileSize(f.size)}
                                        </span>
                                      </div>

                                      <div className="flex items-center gap-1 shrink-0">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            mutateDraft((p) => ({
                                              ...p,
                                              typography: { ...p.typography, displayFont: family },
                                            }))
                                          }
                                          className="cut-btn-ghost h-6 px-1.5 text-[10px] inline-flex items-center gap-1"
                                          style={
                                            isDisplay
                                              ? {
                                                  background: "var(--cut-accent-green-light)",
                                                  color: "var(--cut-accent-green)",
                                                }
                                              : undefined
                                          }
                                        >
                                          {isDisplay && <Check size={9} weight="bold" />}
                                          {l("展示", "Display")}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            mutateDraft((p) => ({
                                              ...p,
                                              typography: { ...p.typography, bodyFont: family },
                                            }))
                                          }
                                          className="cut-btn-ghost h-6 px-1.5 text-[10px] inline-flex items-center gap-1"
                                          style={
                                            isBody
                                              ? {
                                                  background: "var(--cut-accent-green-light)",
                                                  color: "var(--cut-accent-green)",
                                                }
                                              : undefined
                                          }
                                        >
                                          {isBody && <Check size={9} weight="bold" />}
                                          {l("正文", "Body")}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            mutateDraft((p) => ({
                                              ...p,
                                              typography: { ...p.typography, monoFont: family },
                                            }))
                                          }
                                          className="cut-btn-ghost h-6 px-1.5 text-[10px] inline-flex items-center gap-1"
                                          style={
                                            isMono
                                              ? {
                                                  background: "var(--cut-accent-green-light)",
                                                  color: "var(--cut-accent-green)",
                                                }
                                              : undefined
                                          }
                                        >
                                          {isMono && <Check size={9} weight="bold" />}
                                          {l("等宽", "Mono")}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={deletingAssetName === f.name}
                                          onClick={() => void handleDeleteAsset(f.name)}
                                          aria-label={l(`移除字体 ${f.name}`, `Remove font ${f.name}`)}
                                          className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center hover:!text-[var(--cut-accent-red)]"
                                        >
                                          <Trash size={11} />
                                        </button>
                                      </div>
                                    </div>

                                    {/* Live font specimen preview */}
                                    <div
                                      className="text-[14px] truncate pt-0.5"
                                      style={{
                                        fontFamily: `"${sanitizeFontFamilyName(family)}", var(--cut-font-body)`,
                                        color: "var(--cut-text)",
                                      }}
                                    >
                                      {l(
                                        "Aa Bb Cc 0123456789 · 品牌动效标题样张",
                                        "Aa Bb Cc 0123456789 · The quick brown fox jumps",
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </section>

                      {/* Typography & Motion */}
                      <section className="space-y-2.5">
                        <div
                          className="text-[10.5px] font-medium uppercase tracking-wider"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {l("字体排版与动效节奏", "Typography & Motion")}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l("展示字体", "Display Font")}
                            </label>
                            <input
                              type="text"
                              value={draft.typography.displayFont}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  typography: { ...p.typography, displayFont: e.target.value },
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
                              value={draft.typography.bodyFont}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  typography: { ...p.typography, bodyFont: e.target.value },
                                }))
                              }
                              className="cut-input w-full h-7 px-2 text-[11.5px] mt-0.5"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l("等宽字体", "Mono Font")}
                            </label>
                            <input
                              type="text"
                              value={draft.typography.monoFont}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  typography: { ...p.typography, monoFont: e.target.value },
                                }))
                              }
                              className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l("标题字重", "Headline Weight")}
                            </label>
                            <input
                              type="text"
                              value={draft.typography.headlineWeight}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  typography: { ...p.typography, headlineWeight: e.target.value },
                                }))
                              }
                              className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l("字距微调", "Letter Spacing")}
                            </label>
                            <input
                              type="text"
                              value={draft.typography.letterSpacing}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  typography: { ...p.typography, letterSpacing: e.target.value },
                                }))
                              }
                              className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                            />
                          </div>
                          <div className="col-span-2 sm:col-span-1">
                            <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                              {l("默认缓动", "Default Ease")}
                            </label>
                            <input
                              type="text"
                              value={draft.motion.defaultEase}
                              onChange={(e) =>
                                mutateDraft((p) => ({
                                  ...p,
                                  motion: { ...p.motion, defaultEase: e.target.value },
                                }))
                              }
                              className="cut-input w-full h-7 px-2 text-[11.5px] cut-mono mt-0.5"
                            />
                          </div>
                        </div>

                        <div className="cut-segmented grid grid-cols-4 gap-0.5">
                          {PACING_OPTIONS.map((p) => {
                            const active = draft.motion.pacing === p;
                            return (
                              <button
                                key={p}
                                type="button"
                                data-active={active ? "true" : "false"}
                                onClick={() =>
                                  mutateDraft((prev) => ({
                                    ...prev,
                                    motion: { ...prev.motion, pacing: p },
                                  }))
                                }
                                className="cut-segmented-item h-7 text-[11px] whitespace-nowrap"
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

                        <input
                          type="text"
                          value={draft.motion.notes}
                          onChange={(e) =>
                            mutateDraft((p) => ({
                              ...p,
                              motion: { ...p.motion, notes: e.target.value },
                            }))
                          }
                          placeholder={l("动效风格说明（如：利落切换、禁止弹性过冲）…", "Motion pacing notes…")}
                          aria-label={l("动效风格说明", "Motion pacing notes")}
                          className="cut-input w-full h-7 px-2.5 text-[11.5px]"
                        />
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
                          {draft.rules.map((rule, idx) => (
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
                                  mutateDraft((prev) => ({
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
                                mutateDraft((prev) => ({
                                  ...prev,
                                  rules: [...prev.rules, newRule.trim()],
                                }));
                                setNewRule("");
                              }
                            }}
                            placeholder={l("添加品牌规则（Enter 确认）…", "Add brand rule (Enter to add)…")}
                            className="cut-input flex-1 h-7 px-2.5 text-[11.5px]"
                          />
                          <button
                            type="button"
                            disabled={!newRule.trim()}
                            onClick={() => {
                              if (!newRule.trim()) return;
                              mutateDraft((prev) => ({
                                ...prev,
                                rules: [...prev.rules, newRule.trim()],
                              }));
                              setNewRule("");
                            }}
                            className="cut-btn-secondary h-7 px-2.5 text-[11px] whitespace-nowrap"
                          >
                            {l("添加", "Add")}
                          </button>
                        </div>
                      </section>
                    </>
                  ) : null}

                  {invalidHexNames && invalidHexNames.length > 0 && (
                    <div
                      role="alert"
                      className="px-3 py-2 rounded-lg text-[11.5px]"
                      style={{
                        background: "var(--cut-accent-red-light)",
                        border: "1px solid var(--cut-accent-red-border)",
                        color: "var(--cut-accent-red)",
                      }}
                    >
                      {isZh
                        ? `请修正无效的十六进制色值（#RGB 或 #RRGGBB）：${invalidHexNames.join("、")}`
                        : `Fix invalid hex color(s) before saving: ${invalidHexNames.join(", ")}`}
                    </div>
                  )}

                  {statusMsg && (
                    <div
                      role={statusMsg.tone === "error" ? "alert" : "status"}
                      data-testid="brand-studio-status"
                      className="px-3 py-2 rounded-lg text-[11.5px]"
                      style={
                        statusMsg.tone === "error"
                          ? {
                              background: "var(--cut-accent-red-light)",
                              border: "1px solid var(--cut-accent-red-border)",
                              color: "var(--cut-accent-red)",
                            }
                          : {
                              background: "var(--cut-accent-green-light)",
                              border: "1px solid var(--cut-accent-green-border)",
                              color: "var(--cut-accent-green)",
                            }
                      }
                    >
                      {statusMsg.tone === "error"
                        ? localizeServerError(statusMsg.text, locale)
                        : statusMsg.text}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Footer for Editable Global Brand Kit */}
            {draft && (
              <div
                className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0"
                style={{
                  background: "var(--cut-surface2)",
                  borderTop: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {dirty ? (
                    <span
                      className="text-[11px] cut-mono inline-flex items-center gap-1.5"
                      style={{
                        color:
                          invalidColorsNow.length > 0
                            ? "var(--cut-accent-red)"
                            : "var(--cut-accent-amber)",
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          background:
                            invalidColorsNow.length > 0
                              ? "var(--cut-accent-red)"
                              : "var(--cut-accent-amber)",
                        }}
                      />
                      {invalidColorsNow.length > 0
                        ? l("存在无效色值", "Invalid hex color")
                        : l("有未保存更改", "Unsaved changes")}
                    </span>
                  ) : (
                    <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                      {l(`全局版本 v${draft.version} · 已同步磁盘`, `Global v${draft.version} · Saved`)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {dirty && selectedGlobal && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(structuredClone(selectedGlobal));
                        setInvalidHexNames(null);
                      }}
                      className="cut-btn-ghost h-8 px-2.5 text-[11.5px] inline-flex items-center gap-1"
                    >
                      <ArrowCounterClockwise size={12} />
                      {l("还原", "Revert")}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="brand-studio-save-btn"
                    disabled={saving || !dirty}
                    onClick={() => void handleSave()}
                    className="cut-btn-primary h-8 px-3.5 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {saving ? (
                      <SpinnerGap size={12} className="animate-spin" />
                    ) : (
                      <FloppyDisk size={12} />
                    )}
                    {l("保存至全局库", "Save to Library")}
                  </button>
                </div>
              </div>
            )}
          </section>

          {brandAiOpen && (
            <aside
              className={`${
                mobilePane === "ai" ? "flex w-full" : "hidden"
              } md:flex md:w-[356px] shrink-0 flex-col min-h-0 overflow-hidden`}
              style={{
                borderLeft: "1px solid var(--cut-border)",
                background: "var(--cut-surface)",
              }}
            >
              <AppProducerPane
                testId="brand-ai-sidebar"
                showHeader
                headerTitle={l("总制片 AI · 品牌规范统筹", "App Producer · Brand Companion")}
                appViewContext={brandAppViewContext}
                onOpenProject={
                  onOpenProject
                    ? (pid) => {
                        onClose();
                        onOpenProject(pid);
                      }
                    : undefined
                }
                onClose={() => {
                  setBrandAiOpen(false);
                  if (mobilePane === "ai") {
                    setMobilePane(previewSource ? "editor" : "list");
                  }
                }}
              />
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
