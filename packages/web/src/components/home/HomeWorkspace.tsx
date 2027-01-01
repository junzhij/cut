import { useEffect, useMemo, useRef, useState } from "react";
import {
  ASPECT_RATIO_DIMENSIONS,
  BRAND_KIT_PRESETS,
  CUT_RESOURCES_MIME,
  type AspectRatioPreset,
  type BrandColorToken,
  type CutDraggedResource,
  type ProjectRecord,
} from "@cut/shared";
import { setGlobalResourceDragging } from "@cut/studio";
import {
  ArrowRight,
  Books,
  CaretDown,
  Check,
  CheckCircle,
  Clock,
  Command,
  FilmSlate,
  FolderOpen,
  Gear,
  GlobeHemisphereWest,
  Lightning,
  ListBullets,
  MagnifyingGlass,
  Moon,
  Palette,
  PencilSimple,
  Plus,
  SignOut,
  Sparkle,
  SpinnerGap,
  SquaresFour,
  Sun,
  Storefront,
  Swatches,
  TextAlignLeft,
  Trash,
  UploadSimple,
  VideoCamera,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { isBlockingModalOpen } from "../../hooks/useModalFocusTrap";
import { api } from "../../lib/api";
import {
  extractDroppedFilePaths,
  getDesktopBridge,
  handleTitlebarDoubleClick,
  useDesktopState,
  useIsDesktop,
  useTrafficLightInsetPx,
} from "../../lib/desktopBridge";
import { persistSettingsPreferences } from "../../lib/settingsSync";
import {
  APP_CHAT_STARTERS_EN,
  APP_CHAT_STARTERS_ZH,
  formatRelativeTime,
  HOME_STARTERS_EN,
  HOME_STARTERS_ZH,
  isImeComposing,
  localizeBrandPreset,
  localizeProjectSource,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { useAppAgentActivity, useAppSessionStore } from "../../stores/appSessionStore";
import { useAuthStore } from "../../stores/authStore";
import { useBrandKitStore } from "../../stores/brandKitStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import { AppProducerPane } from "../chat/AppProducerPane";
import { LocaleToggle } from "../common/LocaleToggle";
import { WorkstationStatusPill } from "../desktop/WorkstationStatusPill";
import { getBrandTriSwatchFromColors } from "../panels/panelUtils";
import { ImportDirectoryModal } from "./ImportDirectoryModal";
import {
  deriveProjectName,
  estimateScriptStats,
  filterAndSortProjects,
  formatCompactProjectPath,
  formatFileSize,
  hasActiveProjectFilters,
  isAcceptedReferenceVideoFile,
  localizeProjectMode,
  type ProjectAspectFilter,
  type ProjectSortOption,
  type ProjectSourceFilter,
  type ProjectViewMode,
} from "./projectListUtils";

interface HomeWorkspaceProps {
  onOpenProject: (projectId: string, initialPrompt?: string) => void;
}

const ASPECT_OPTIONS: Array<{ id: AspectRatioPreset; label: string; sub: string }> = [
  { id: "16:9", label: "16:9", sub: "1920×1080" },
  { id: "9:16", label: "9:16", sub: "1080×1920" },
  { id: "1:1", label: "1:1", sub: "1080×1080" },
];

const DURATION_OPTIONS = [5, 10, 15, 30];
const MAX_REFERENCE_BYTES = 512 * 1024 * 1024;
const VIEW_MODE_STORAGE_KEY = "cut.home.viewMode";

const SAMPLE_SCRIPT_ZH = `[00:00] 为什么产品发布视频总像静态幻灯片？
[00:04] 在 Cut，每一帧都是可编程动效画布。
[00:08] 描述节奏与色板，智能体即刻成片。
[00:12] 开启你的下一代视觉工作台。`;

const SAMPLE_SCRIPT_EN = `[00:00] Why do product launch videos still look like static slides?
[00:04] In Cut Studio, every frame is live, programmable GSAP motion.
[00:08] Describe your pacing and palette—the agent builds the project.
[00:12] Ship cinema-grade films straight from your workspace.`;

function readSavedViewMode(): ProjectViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_STORAGE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

type HomeBrandSelection =
  | { kind: "none" }
  | { kind: "global"; id: string }
  | { kind: "preset"; id: string };

function AspectGlyph({ ratio, active = false }: { ratio: AspectRatioPreset; active?: boolean }) {
  const stroke = active ? "var(--cut-accent-green)" : "currentColor";
  if (ratio === "16:9") {
    return (
      <svg width="14" height="10" viewBox="0 0 14 10" fill="none" aria-hidden="true" className="shrink-0">
        <rect x="0.75" y="1.25" width="12.5" height="7.5" rx="1.2" stroke={stroke} strokeWidth="1.2" />
      </svg>
    );
  }
  if (ratio === "9:16") {
    return (
      <svg width="9" height="13" viewBox="0 0 9 13" fill="none" aria-hidden="true" className="shrink-0">
        <rect x="1" y="0.75" width="7" height="11.5" rx="1.2" stroke={stroke} strokeWidth="1.2" />
      </svg>
    );
  }
  return (
    <svg width="11" height="11" viewBox="0 0 11 11" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="0.85" y="0.85" width="9.3" height="9.3" rx="1.2" stroke={stroke} strokeWidth="1.2" />
    </svg>
  );
}

function BrandSwatchChip({ colors }: { colors: readonly BrandColorToken[] | undefined }) {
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

function ProjectViewfinderFrame({
  project,
  compact = false,
}: {
  project: ProjectRecord;
  compact?: boolean;
}) {
  const dims =
    project.aspectRatio === "9:16"
      ? compact
        ? { w: 18, h: 28 }
        : { w: 40, h: 66 }
      : project.aspectRatio === "1:1"
        ? compact
          ? { w: 24, h: 24 }
          : { w: 58, h: 58 }
        : compact
          ? { w: 32, h: 20 }
          : { w: 104, h: 58 };

  if (compact) {
    return (
      <div
        className="w-11 h-9 rounded-md flex items-center justify-center shrink-0 cut-project-stage"
        style={{ border: "1px solid var(--cut-border)" }}
        aria-hidden="true"
      >
        <div
          className="cut-project-frame rounded-[3px] flex items-center justify-center"
          style={{ width: dims.w, height: dims.h }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: "var(--cut-accent-green)", opacity: 0.7 }}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className="cut-project-frame rounded-[5px] relative flex flex-col items-center justify-center px-1.5"
      style={{ width: dims.w, height: dims.h }}
    >
      {/* Micro cinema crop marks */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1 left-1 w-1.5 h-1.5 border-t border-l"
        style={{ borderColor: "var(--cut-text-tertiary)", opacity: 0.6 }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1 right-1 w-1.5 h-1.5 border-t border-r"
        style={{ borderColor: "var(--cut-text-tertiary)", opacity: 0.6 }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-1 left-1 w-1.5 h-1.5 border-b border-l"
        style={{ borderColor: "var(--cut-text-tertiary)", opacity: 0.6 }}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-1 right-1 w-1.5 h-1.5 border-b border-r"
        style={{ borderColor: "var(--cut-text-tertiary)", opacity: 0.6 }}
      />
      <span
        className="cut-mono text-[10px] font-medium leading-none tracking-[-0.02em]"
        style={{ color: "var(--cut-heading)" }}
      >
        {project.aspectRatio}
      </span>
      <span
        className="cut-mono text-[9px] leading-none mt-1"
        style={{ color: "var(--cut-text-tertiary)" }}
      >
        {project.duration}s
      </span>
    </div>
  );
}

export function HomeWorkspace({ onOpenProject }: HomeWorkspaceProps) {
  const { locale, isZh, l } = useI18n();
  const { status, logout } = useAuthStore();
  const {
    projects,
    loading,
    error: projectLoadError,
    loadProjects,
    createProject,
    updateProject,
    deleteProject,
  } = useProjectStore();
  const { agents, loadAgentsStatus } = usePicked(useSessionStore, "agents", "loadAgentsStatus");
  const {
    theme,
    toggleTheme,
    setSettingsOpen,
    setCommandPaletteOpen,
    openBrandKitStudio,
    openLibraryStudio,
    setTemplateMarketOpen,
    homeCreationTab: mode,
    setHomeCreationTab: setMode,
    homeProducerSidebarOpen,
    setHomeProducerSidebarOpen,
    toggleHomeProducerSidebar,
    importModalOpen,
    setImportModalOpen,
  } = useUiStore();
  const { globalKits, loadGlobalKits } = useBrandKitStore();
  const appActivity = useAppAgentActivity();
  const isDesktop = useIsDesktop();
  const desktopRuntime = useDesktopState();
  const trafficLightInsetPx = useTrafficLightInsetPx();

  // Creation deck state
  const [nameInput, setNameInput] = useState("");
  const [autoNamedTitle, setAutoNamedTitle] = useState<string | null>(null);
  const [activeStarterId, setActiveStarterId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState("");
  const [scriptInput, setScriptInput] = useState("");
  const [aspectRatio, setAspectRatio] = useState<AspectRatioPreset>("16:9");
  const [duration, setDuration] = useState<number>(10);
  const [brandSelection, setBrandSelection] = useState<HomeBrandSelection>({ kind: "none" });
  const [brandMenuOpen, setBrandMenuOpen] = useState(false);
  const [brandMenuDirection, setBrandMenuDirection] = useState<"up" | "down">("up");
  const [referenceStrategy, setReferenceStrategy] = useState<"copy_style" | "motion_brief">(
    "copy_style",
  );
  const [refFile, setRefFile] = useState<File | null>(null);
  const [localRefPath, setLocalRefPath] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createStatus, setCreateStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Projects gallery filter / sort / view / card action states
  const [projectQuery, setProjectQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<ProjectSourceFilter>("all");
  const [aspectFilter, setAspectFilter] = useState<ProjectAspectFilter>("all");
  const [sortBy, setSortBy] = useState<ProjectSortOption>("updated_desc");
  const [viewMode, setViewMode] = useState<ProjectViewMode>(readSavedViewMode);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renamingBusy, setRenamingBusy] = useState(false);
  const [projectActionError, setProjectActionError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const scriptRef = useRef<HTMLTextAreaElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const brandMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void loadProjects();
    void loadAgentsStatus();
    void loadGlobalKits();
  }, [loadProjects, loadAgentsStatus, loadGlobalKits]);

  // Live SSE sync when external cut_app MCP creates/updates projects, brand kits, or global library items.
  // Defer opening the long-lived SSE stream briefly after initial mount so initial REST hydration and
  // browser network-idle lifecycle observers complete cleanly first, then run a catch-up refresh on open.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let es: EventSource | null = null;
    let projTimer: ReturnType<typeof setTimeout> | null = null;
    let brandTimer: ReturnType<typeof setTimeout> | null = null;
    let libTimer: ReturnType<typeof setTimeout> | null = null;

    const onProjectsChange = () => {
      if (projTimer) clearTimeout(projTimer);
      projTimer = setTimeout(() => {
        void loadProjects();
      }, 150);
    };
    const onBrandKitsChange = () => {
      if (brandTimer) clearTimeout(brandTimer);
      brandTimer = setTimeout(() => {
        void loadGlobalKits();
      }, 150);
    };
    const onLibraryChange = () => {
      if (!useUiStore.getState().libraryStudioOpen) return;
      if (libTimer) clearTimeout(libTimer);
      libTimer = setTimeout(() => {
        void useLibraryStore.getState().refreshAll();
      }, 150);
    };

    const openTimer = setTimeout(() => {
      es = new EventSource("/api/events");
      es.addEventListener("projects-change", onProjectsChange);
      es.addEventListener("brand-kits-change", onBrandKitsChange);
      es.addEventListener("library-change", onLibraryChange);
    }, 800);

    return () => {
      clearTimeout(openTimer);
      if (projTimer) clearTimeout(projTimer);
      if (brandTimer) clearTimeout(brandTimer);
      if (libTimer) clearTimeout(libTimer);
      es?.close();
    };
  }, [loadProjects, loadGlobalKits]);

  // If a selected global Brand Kit was deleted in Brand Kit Studio, fall back cleanly to Unbound
  useEffect(() => {
    if (
      brandSelection.kind === "global" &&
      !globalKits.some((k) => k.id === brandSelection.id)
    ) {
      setBrandSelection({ kind: "none" });
    }
  }, [brandSelection, globalKits]);

  // Close compact brand mount dropdown on outside click or Escape
  useEffect(() => {
    if (!brandMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (brandMenuRef.current && !brandMenuRef.current.contains(e.target as Node)) {
        setBrandMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBlockingModalOpen() && !isImeComposing(e)) {
        setBrandMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [brandMenuOpen]);

  // Cancel inline delete confirmation or rename on Escape or click outside active card
  useEffect(() => {
    const activeCardId = confirmDeleteId ?? renamingId;
    if (!activeCardId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBlockingModalOpen() && !isImeComposing(e)) {
        if (!deletingId) setConfirmDeleteId(null);
        if (!renamingBusy) setRenamingId(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      const card = target?.closest("[data-project-card]");
      if (card?.getAttribute("data-project-card") === activeCardId) return;
      if (confirmDeleteId && !deletingId) setConfirmDeleteId(null);
      if (renamingId && !renamingBusy) setRenamingId(null);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [confirmDeleteId, renamingId, deletingId, renamingBusy]);

  useEffect(() => {
    if (renamingId) {
      window.requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renamingId]);

  const handleSetViewMode = (next: ProjectViewMode) => {
    setViewMode(next);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  };

  const readyAgentsCount = agents.filter((a) => a.authenticated).length;
  const starterTemplates = isZh ? HOME_STARTERS_ZH : HOME_STARTERS_EN;
  const producerStarters = isZh ? APP_CHAT_STARTERS_ZH : APP_CHAT_STARTERS_EN;
  const producerHasTurns = useAppSessionStore((s) => s.turns.length > 0);
  const producerActiveOnHome = mode === "producer" || homeProducerSidebarOpen;

  const handleProjectDragStart = (e: React.DragEvent<HTMLElement>, p: ProjectRecord) => {
    const payload: CutDraggedResource[] = [
      {
        kind: "project",
        path: p.id,
        label: p.name,
        detail: `${p.aspectRatio} · ${p.duration}s`,
      },
    ];
    e.dataTransfer.effectAllowed = "copy";
    e.dataTransfer.setData(CUT_RESOURCES_MIME, JSON.stringify(payload));
    e.dataTransfer.setData("text/plain", `@${p.id}`);
    setGlobalResourceDragging(true);
  };
  const scriptStats = useMemo(
    () => estimateScriptStats(scriptInput, locale),
    [scriptInput, locale],
  );

  const filterState = useMemo(
    () => ({
      query: projectQuery,
      source: sourceFilter,
      aspectRatio: aspectFilter,
      sortBy,
    }),
    [projectQuery, sourceFilter, aspectFilter, sortBy],
  );

  const filteredProjects = useMemo(
    () => filterAndSortProjects(projects, filterState),
    [projects, filterState],
  );

  const filtersActive = hasActiveProjectFilters(filterState);

  const activeDims = ASPECT_RATIO_DIMENSIONS[aspectRatio];

  const handleSelectReferenceFile = (file: File | null) => {
    setLocalRefPath(null);
    if (!file) {
      setRefFile(null);
      return;
    }
    if (!isAcceptedReferenceVideoFile(file)) {
      setError("Unsupported reference file type. Please choose an MP4, WebM, MOV, or MKV video.");
      return;
    }
    if (file.size > MAX_REFERENCE_BYTES) {
      setError("Reference video exceeds the 512 MB limit. Please trim or compress it first.");
      return;
    }
    setError(null);
    setRefFile(file);
  };

  const handleSelectLocalRefPath = (filePath: string | null) => {
    setRefFile(null);
    if (!filePath) {
      setLocalRefPath(null);
      return;
    }
    if (!/\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(filePath)) {
      setError("Unsupported reference file type. Please choose an MP4, WebM, MOV, or MKV video.");
      return;
    }
    setError(null);
    setLocalRefPath(filePath);
  };

  const handlePickFinderReference = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const picked = await bridge.pickFiles({
        title: l("从访达选择参考视频", "Select Reference Video from Finder"),
        multi: false,
        extensions: ["mp4", "mov", "webm", "mkv", "m4v", "avi"],
      });
      if (picked[0]) {
        handleSelectLocalRefPath(picked[0]);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handleSelectStarter = (tpl: (typeof starterTemplates)[number]) => {
    setMode("make");
    setPromptInput(tpl.prompt);
    setAspectRatio(tpl.aspectRatio);
    setDuration(tpl.duration);
    // Preserve user's current Brand selection (Decision 3: never sneak in a preset)
    setActiveStarterId(tpl.id);
    if (!nameInput.trim() || (autoNamedTitle !== null && nameInput === autoNamedTitle)) {
      setNameInput(tpl.label);
      setAutoNamedTitle(tpl.label);
    }
    setError(null);
  };

  const brandCreationPayload =
    brandSelection.kind === "global"
      ? { brandKitId: brandSelection.id }
      : brandSelection.kind === "preset"
        ? { brandPresetId: brandSelection.id }
        : {};

  const handleCreate = async () => {
    if (creating || mode === "producer") return;
    setError(null);

    if (mode === "make" && !promptInput.trim()) {
      setError(
        l(
          "请描述想要生成的视频内容，或直接点击“新建空白项目”。",
          "Describe the video you want to create, or use Blank Project.",
        ),
      );
      promptRef.current?.focus();
      return;
    }
    if (mode === "reference" && !refFile && !localRefPath && !promptInput.trim()) {
      setError(
        l(
          "请上传参考视频，或描述希望复刻的视觉与剪辑风格。",
          "Upload a reference video or describe the motion style to replicate.",
        ),
      );
      promptRef.current?.focus();
      return;
    }
    if (mode === "script" && !scriptInput.trim()) {
      setError(l("请先粘贴口播脚本或分镜提纲。", "Paste a script or narration outline first."));
      scriptRef.current?.focus();
      return;
    }

    setCreating(true);
    try {
      const refBasename = localRefPath
        ? localRefPath.split(/[\\/]/).pop() ?? localRefPath
        : refFile?.name ?? "";
      const derivedName =
        nameInput.trim() ||
        (mode === "reference" && (refFile || localRefPath)
          ? deriveProjectName(
              refBasename.replace(/\.[^.]+$/, ""),
              l("参考复刻项目", "Reference Cut"),
            )
          : deriveProjectName(
              mode === "script" ? scriptInput || promptInput : promptInput || scriptInput,
              l("未命名视频项目", "Untitled Cut"),
            ));

      if (mode === "reference" && (refFile || localRefPath)) {
        setCreateStatus(l("正在创建项目空间…", "Creating project workspace…"));
        const { project } = await createProject({
          name: derivedName,
          mode: "reference",
          prompt: promptInput.trim() || undefined,
          referenceStrategy,
          ...brandCreationPayload,
          aspectRatio,
          duration,
        });

        setCreateStatus(l(`正在上传 ${refBasename}…`, `Uploading ${refBasename}…`));
        let uploadedRelativePath: string;
        try {
          if (localRefPath) {
            const bridge = getDesktopBridge();
            if (!bridge) throw new Error("Desktop bridge unavailable");
            const ingestRes = await bridge.ingestLocalFiles([localRefPath], {
              scope: "project_reference",
              projectId: project.id,
            });
            if (!ingestRes.ok || ingestRes.uploadedCount <= 0) {
              throw new Error(ingestRes.error || l("上传参考视频失败", "Failed to ingest reference video"));
            }
            const refsList = await api.getProjectReferences(project.id);
            const addedRef = refsList.references[0];
            uploadedRelativePath = addedRef?.relativePath ?? `assets/references/${refBasename}`;
            if (addedRef) {
              void api.analyzeProjectReference(project.id, addedRef.id).catch(() => {});
            }
          } else if (refFile) {
            const uploaded = await api.uploadReferenceVideo(project.id, refFile);
            uploadedRelativePath = uploaded.relativePath;
            void api.analyzeReferenceVideo(project.id).catch(() => {});
          } else {
            uploadedRelativePath = `assets/references/${refBasename}`;
          }
        } catch (uploadErr) {
          // Roll back newly-created project so a failed upload never leaves an orphan duplicate
          await deleteProject(project.id, true).catch(() => {});
          throw uploadErr;
        }

        const strategyText =
          referenceStrategy === "copy_style"
            ? isZh
              ? "请完整复刻其剪辑节奏、转场切点、字幕风格与视觉层次。"
              : "Copy its editing rhythm, cuts, captions, and visual hierarchy."
            : isZh
              ? "请提炼其动效编排、字体排版与版式构图，作为全新创意简报进行重构。"
              : "Recreate its motion choreography, typography, and layout as a fresh brief.";
        const referencePrompt = [
          isZh
            ? `/reverse-any-video 请复刻保存在 \`${uploadedRelativePath}\` 的参考视频。`
            : `/reverse-any-video Replicate the reference video saved at \`${uploadedRelativePath}\`.`,
          strategyText,
          promptInput.trim()
            ? `${l("补充要求：", "Additional direction: ")}${promptInput.trim()}`
            : "",
        ]
          .filter(Boolean)
          .join("\n\n");

        onOpenProject(project.id, referencePrompt);
        return;
      }

      setCreateStatus(l("正在初始化项目…", "Creating project…"));
      const { project, initialPrompt } = await createProject({
        name: derivedName,
        mode,
        prompt: promptInput.trim() || undefined,
        script: mode === "script" ? scriptInput.trim() : undefined,
        ...brandCreationPayload,
        aspectRatio,
        duration,
      });

      onOpenProject(project.id, initialPrompt);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("创建项目失败", "Failed to create project"));
      setCreating(false);
      setCreateStatus(null);
    }
  };

  const handleBlankCreate = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    setCreateStatus(l("正在创建空白项目…", "Creating blank project…"));
    try {
      const { project } = await createProject({
        name:
          nameInput.trim() ||
          (isZh ? `视频合成 ${projects.length + 1}` : `Composition ${projects.length + 1}`),
        mode: "blank",
        ...brandCreationPayload,
        aspectRatio,
        duration,
      });
      onOpenProject(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : l("创建项目失败", "Failed to create project"));
      setCreating(false);
      setCreateStatus(null);
    }
  };

  const handleDelete = async (project: ProjectRecord, deleteFiles: boolean) => {
    if (deletingId) return;
    setDeletingId(project.id);
    setProjectActionError(null);
    try {
      await deleteProject(project.id, deleteFiles);
      setConfirmDeleteId(null);
    } catch (err) {
      setProjectActionError(err instanceof Error ? err.message : l("删除失败", "Delete failed"));
    } finally {
      setDeletingId(null);
    }
  };

  const handleStartRename = (project: ProjectRecord) => {
    setConfirmDeleteId(null);
    setProjectActionError(null);
    setRenamingId(project.id);
    setRenameDraft(project.name);
  };

  const handleCommitRename = async (project: ProjectRecord) => {
    const trimmed = renameDraft.trim();
    if (!trimmed || trimmed === project.name) {
      setRenamingId(null);
      return;
    }
    if (renamingBusy) return;
    setRenamingBusy(true);
    setProjectActionError(null);
    try {
      await updateProject(project.id, trimmed);
      setRenamingId(null);
    } catch (err) {
      setProjectActionError(
        err instanceof Error ? err.message : l("重命名项目失败", "Failed to rename project"),
      );
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleResetFilters = () => {
    setProjectQuery("");
    setSourceFilter("all");
    setAspectFilter("all");
  };

  return (
    <div
      data-cut-web-ui="true"
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      {/* Top Bar */}
      <header
        onDoubleClick={handleTitlebarDoubleClick}
        className={`h-12 px-4 sm:px-5 flex items-center justify-between shrink-0 gap-2 ${
          isDesktop ? "cut-titlebar-drag" : ""
        }`}
        style={{
          background: "var(--cut-surface)",
          borderBottom: "1px solid var(--cut-border)",
          ...(isDesktop && trafficLightInsetPx > 0
            ? { paddingLeft: trafficLightInsetPx + 8 }
            : {}),
        }}
      >
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="2.5" width="5" height="11" rx="1" fill="var(--cut-heading)" />
              <rect x="9.5" y="2.5" width="5" height="5" rx="1" fill="var(--cut-accent-green)" />
              <rect x="9.5" y="9.5" width="5" height="4" rx="1" fill="var(--cut-border-light)" />
            </svg>
            <span
              className="text-[14px] font-semibold tracking-[-0.02em]"
              style={{ color: "var(--cut-heading)" }}
            >
              Cut
            </span>
          </div>

          <span
            className="hidden sm:block h-3.5 w-px shrink-0"
            style={{ background: "var(--cut-border)" }}
            aria-hidden="true"
          />

          {isDesktop ? (
            <WorkstationStatusPill />
          ) : (
            <span
              className="hidden sm:inline-flex items-center gap-1.5 text-[11px] cut-mono px-2 py-0.5 rounded-md shrink-0"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text-secondary)",
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: "var(--cut-accent-green)" }}
              />
              {status ? `${status.host}:${status.port}` : l("本地", "local")}
            </span>
          )}

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="hidden md:inline-flex items-center gap-1.5 text-[11px] cut-mono px-2 py-0.5 rounded-md transition-colors hover:opacity-90 shrink-0 whitespace-nowrap"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{
                background:
                  agents.length === 0
                    ? "var(--cut-text-tertiary)"
                    : readyAgentsCount > 0
                      ? "var(--cut-accent-green)"
                      : "var(--cut-accent-amber)",
              }}
            />
            {agents.length === 0 ? (
              <span>{l("智能体检测中…", "Checking agents…")}</span>
            ) : (
              <>
                <span>{l("智能体：", "Agents:")}</span>
                <span style={{ color: "var(--cut-heading)" }}>
                  {isZh
                    ? `${readyAgentsCount}/${agents.length} 就绪`
                    : `${readyAgentsCount}/${agents.length} ready`}
                </span>
              </>
            )}
          </button>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="home-producer-toggle-btn"
            data-active={producerActiveOnHome ? "true" : "false"}
            onClick={() => {
              if (typeof window !== "undefined" && window.innerWidth < 1024) {
                setMode(mode === "producer" ? "make" : "producer");
              } else if (mode === "producer") {
                setMode("make");
              } else {
                toggleHomeProducerSidebar();
              }
            }}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            style={
              producerActiveOnHome
                ? {
                    background: "var(--cut-accent-blue-light)",
                    border: "1px solid var(--cut-accent-blue-border)",
                    color: "var(--cut-heading)",
                  }
                : undefined
            }
            title={l(
              "打开总制片智能体（跨项目统筹、多规格套片与资源治理 · ⌘J / Ctrl+J）",
              "Toggle App Producer Agent (Global Orchestration · ⌘J / Ctrl+J)",
            )}
            aria-label={l("总制片", "Producer")}
          >
            <GlobeHemisphereWest
              size={14}
              weight={producerActiveOnHome ? "fill" : "regular"}
              style={{ color: "var(--cut-accent-blue)" }}
            />
            <span className="hidden sm:inline">{l("总制片", "Producer")}</span>
            {(appActivity.isBusy || appActivity.needsApproval) && (
              <span
                data-testid="home-producer-activity-badge"
                className="inline-flex items-center gap-1 text-[10px] cut-mono px-1.5 py-px rounded-full"
                style={{
                  background: appActivity.needsApproval
                    ? "var(--cut-accent-amber-light)"
                    : "var(--cut-accent-green-light)",
                  color: appActivity.needsApproval
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-accent-green)",
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full cut-pulse-dot"
                  style={{
                    background: appActivity.needsApproval
                      ? "var(--cut-accent-amber)"
                      : "var(--cut-accent-green)",
                  }}
                />
                {appActivity.totalActiveCount > 0 && (
                  <span>{appActivity.totalActiveCount}</span>
                )}
              </span>
            )}
          </button>

          <button
            type="button"
            data-testid="home-global-library-btn"
            onClick={() => openLibraryStudio()}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            title={l("打开全局资源库（跨项目素材、参考片与 MCP）", "Open Global Asset Library")}
            aria-label={l("资源库", "Library")}
          >
            <Books size={14} style={{ color: "var(--cut-accent-amber)" }} />
            <span className="hidden sm:inline">{l("资源库", "Library")}</span>
          </button>

          <button
            type="button"
            data-testid="home-template-market-btn"
            onClick={() => setTemplateMarketOpen(true)}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            title={l("浏览动效模板，管理模板来源", "Browse motion templates and manage sources")}
            aria-label={l("模板市场", "Template Market")}
          >
            <Storefront size={14} style={{ color: "var(--cut-accent-green)" }} />
            <span className="hidden sm:inline">{l("模板", "Templates")}</span>
          </button>

          <button
            type="button"
            data-testid="home-brand-library-btn"
            onClick={() => openBrandKitStudio()}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            title={l("打开全局品牌库工作坊", "Open Global Brand Kit Studio")}
            aria-label={l("品牌库", "Brand Library")}
          >
            <Swatches size={14} style={{ color: "var(--cut-accent-purple)" }} />
            <span className="hidden sm:inline">{l("品牌库", "Brands")}</span>
          </button>

          <button
            type="button"
            data-testid="command-palette-trigger"
            onClick={() => setCommandPaletteOpen(true)}
            className="cut-btn-ghost h-8 px-2 text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap"
            title={l("打开快捷指令面板 (⌘K / Ctrl+K)", "Open Command Palette (⌘K / Ctrl+K)")}
          >
            <Command size={13} />
            <span>{l("快捷指令", "Commands")}</span>
            <kbd className="cut-kbd">
              <span>⌘</span>
              <span>K</span>
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            aria-label={l("设置", "Settings")}
          >
            <Gear size={14} />
            <span className="hidden sm:inline">{l("设置", "Settings")}</span>
          </button>

          <LocaleToggle />

          <button
            type="button"
            onClick={() => {
              const nextTheme = theme === "dark" ? "paper" : "dark";
              toggleTheme();
              void persistSettingsPreferences({ theme: nextTheme });
            }}
            className="cut-btn-ghost h-8 w-8 inline-flex items-center justify-center"
            title={
              theme === "dark"
                ? l("切换为暖白纸张主题", "Switch to Warm Paper theme")
                : l("切换为黑曜石深色主题", "Switch to Dark Studio theme")
            }
            aria-label={l("切换主题", "Toggle theme")}
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            type="button"
            onClick={() => void logout()}
            className="cut-btn-ghost h-8 px-2 sm:px-2.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            title={l("锁定并退出登录", "Lock & sign out")}
            aria-label={l("锁定", "Lock")}
          >
            <SignOut size={14} />
            <span className="hidden sm:inline">{l("锁定", "Lock")}</span>
          </button>
        </div>
      </header>

      {/* Scrollable Main Content + Optional Right Producer Sidebar */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
      <main className="flex-1 min-w-0 overflow-y-auto cut-scroll">
        <div className="max-w-[1140px] mx-auto px-4 sm:px-6 py-5 sm:py-7 space-y-7">
          {/* Restrained Editorial Studio Intro */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span
                  className="text-[10px] cut-mono uppercase tracking-[0.08em] font-medium"
                  style={{ color: "var(--cut-accent-green)" }}
                >
                  CUT STUDIO
                </span>
                <span
                  className="text-[10px] cut-mono"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  · {l("本地实时视频工程", "Local HTML-to-MP4 Engine")}
                </span>
              </div>
              <h1
                className="text-[19px] sm:text-[21px] font-semibold tracking-[-0.025em] leading-tight"
                style={{ color: "var(--cut-heading)" }}
              >
                {l("开始新的视频工程", "Start a new composition")}
              </h1>
            </div>

            <p
              className="text-[12px] sm:text-right leading-relaxed"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              {l(
                "用提示词、参考影片或脚本启动 AI 协同创作，在时间轴实时精修",
                "Prompt, reference film, or script—refined live on timeline",
              )}
            </p>
          </div>

          {/* Creation Deck */}
          <section className="cut-hero-deck rounded-xl">
            {/* Mode Switcher & Quick Project Actions */}
            <div
              className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 sm:px-4 py-2.5 rounded-t-xl"
              style={{
                background: "var(--cut-surface2)",
                borderBottom: "1px solid var(--cut-border)",
              }}
            >
              <div
                role="tablist"
                aria-label={l("创作模式", "Creation mode")}
                className="cut-segmented grid grid-cols-2 sm:inline-flex items-center gap-0.5 w-full sm:w-auto"
              >
                {(
                  [
                    { id: "make", label: l("创意生成", "Make"), icon: Sparkle },
                    { id: "reference", label: l("参考复刻", "Reference"), icon: VideoCamera },
                    { id: "script", label: l("脚本成片", "Script"), icon: TextAlignLeft },
                    { id: "producer", label: l("总制片对话", "Producer Chat"), icon: GlobeHemisphereWest },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = mode === tab.id;
                  const isProducerTab = tab.id === "producer";
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-home-mode={tab.id}
                      data-testid={isProducerTab ? "home-mode-producer" : undefined}
                      data-active={active ? "true" : "false"}
                      onClick={() => {
                        setMode(tab.id);
                        setError(null);
                      }}
                      className="cut-segmented-item h-7 px-2 sm:px-3 text-[12px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                      style={{
                        color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                    >
                      <Icon
                        size={13}
                        weight={active ? "fill" : "regular"}
                        style={
                          active
                            ? {
                                color: isProducerTab
                                  ? "var(--cut-accent-blue)"
                                  : "var(--cut-accent-green)",
                              }
                            : undefined
                        }
                      />
                      <span>{tab.label}</span>
                      {isProducerTab && (appActivity.isBusy || appActivity.needsApproval) && (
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
                  );
                })}
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <button
                  type="button"
                  data-testid="home-blank-project"
                  disabled={creating}
                  onClick={() => void handleBlankCreate()}
                  className="cut-btn-secondary flex-1 sm:flex-initial h-7 px-2.5 text-[11.5px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Plus size={12} />
                  {l("新建空白项目", "Blank Project")}
                </button>
                <button
                  type="button"
                  data-testid="home-import-dir"
                  onClick={() => setImportModalOpen(true)}
                  className="cut-btn-secondary flex-1 sm:flex-initial h-7 px-2.5 text-[11.5px] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <FolderOpen size={12} />
                  {l("导入本地目录", "Import Directory")}
                </button>
              </div>
            </div>

            {/* Creation Body */}
            {mode === "producer" ? (
              <div data-testid="home-producer-deck" className="flex flex-col overflow-hidden rounded-b-xl">
                <div
                  data-testid="home-producer-starters"
                  className="px-3.5 sm:px-4 py-3 space-y-2"
                  style={{
                    background: "var(--cut-bg)",
                    borderBottom: "1px solid var(--cut-border)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 text-[11px] cut-mono"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      <GlobeHemisphereWest
                        size={12}
                        weight="fill"
                        style={{ color: "var(--cut-accent-blue)" }}
                      />
                      {l(
                        "总制片统筹 · 支持 @引用项目/文件夹/素材/品牌，1→N 套片编排与一键回退",
                        "App Producer · @mention projects/folders/assets/brands, 1→N suites & turn undo",
                      )}
                    </span>
                    <span
                      className="text-[10.5px] cut-mono hidden sm:inline"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {l("拖拽下方项目卡片至输入框即可 @引用", "Drag project cards below to @mention")}
                    </span>
                  </div>

                  {producerHasTurns ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {producerStarters.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          data-producer-starter={st.id}
                          onClick={() => {
                            useAppSessionStore.getState().requestComposerDraftInsert(st.prompt);
                          }}
                          className="cut-btn-secondary h-6 px-2.5 text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                        >
                          <Sparkle size={10} weight="fill" style={{ color: "var(--cut-accent-blue)" }} />
                          <span>{st.label}</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      {producerStarters.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          data-producer-starter={st.id}
                          onClick={() => {
                            useAppSessionStore.getState().requestComposerDraftInsert(st.prompt);
                          }}
                          className="cut-home-starter text-left px-3 py-2 flex flex-col gap-1 min-w-0"
                        >
                          <div className="flex items-center justify-between gap-2 w-full">
                            <span
                              className="text-[12px] font-medium truncate"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {st.label}
                            </span>
                            {st.badge && (
                              <span
                                className="text-[9.5px] cut-mono px-1.5 py-px rounded shrink-0"
                                style={{
                                  background: "var(--cut-surface2)",
                                  border: "1px solid var(--cut-border)",
                                  color: "var(--cut-accent-blue)",
                                }}
                              >
                                {st.badge}
                              </span>
                            )}
                          </div>
                          {st.desc && (
                            <span
                              className="text-[11px] line-clamp-1"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              {st.desc}
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="h-[460px] sm:h-[500px] flex flex-col overflow-hidden">
                  <AppProducerPane
                    testId="home-producer-deck-pane"
                    appViewContext={{ surface: "home" }}
                    onOpenProject={onOpenProject}
                    hideEmptyStarters
                  />
                </div>
              </div>
            ) : (
            <div className="p-4 sm:p-5 space-y-4">
              {/* Title + Output Specs (mobile-safe non-stretching tracks) */}
              <div className="flex flex-col md:flex-row md:items-center gap-2.5">
                <div className="flex-1 min-w-0">
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => {
                      setNameInput(e.target.value);
                      if (autoNamedTitle && e.target.value !== autoNamedTitle) {
                        setAutoNamedTitle(null);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleCreate();
                      }
                    }}
                    placeholder={l(
                      "项目标题（可选 — 留空将根据描述自动命名）",
                      "Project title (optional — auto-named from prompt)",
                    )}
                    className="cut-input w-full h-9 px-3 text-[12.5px]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {/* Aspect Ratio Segmented Track */}
                  <div
                    data-testid="home-aspect-group"
                    className="cut-segmented inline-flex items-center gap-0.5 shrink-0"
                  >
                    {ASPECT_OPTIONS.map((opt) => {
                      const active = aspectRatio === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-active={active ? "true" : "false"}
                          onClick={() => setAspectRatio(opt.id)}
                          title={opt.sub}
                          className="cut-segmented-item h-7 px-2 text-[11px] cut-mono inline-flex items-center gap-1.5 whitespace-nowrap"
                          style={{
                            color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                            fontWeight: active ? 600 : 400,
                          }}
                        >
                          <AspectGlyph ratio={opt.id} active={active} />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Duration Segmented Track */}
                  <div
                    data-testid="home-duration-group"
                    className="cut-segmented inline-flex items-center gap-0.5 shrink-0"
                  >
                    {DURATION_OPTIONS.map((d) => {
                      const active = duration === d;
                      return (
                        <button
                          key={d}
                          type="button"
                          data-active={active ? "true" : "false"}
                          onClick={() => setDuration(d)}
                          className="cut-segmented-item h-7 px-2 text-[11px] cut-mono whitespace-nowrap"
                          style={{
                            color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                            fontWeight: active ? 600 : 400,
                          }}
                        >
                          {d}s
                        </button>
                      );
                    })}
                  </div>

                  <span
                    className="inline-flex items-center text-[10.5px] cut-mono px-2 h-8 rounded-md shrink-0 ml-auto sm:ml-0"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-tertiary)",
                    }}
                  >
                    {activeDims.width}×{activeDims.height} · 30fps
                  </span>
                </div>
              </div>

              {/* Editorial Quick-Start Creative Template Cards (Make mode) */}
              {mode === "make" && (
                <div className="space-y-1.5" data-testid="home-quick-starters">
                  <div className="flex items-center justify-between">
                    <span
                      className="inline-flex items-center gap-1 text-[11px] cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      <Lightning
                        size={11}
                        weight="fill"
                        style={{ color: "var(--cut-accent-green)" }}
                      />
                      {l("精选快速模板", "Quick-Start Templates")}
                    </span>
                    {activeStarterId && (
                      <button
                        type="button"
                        onClick={() => {
                          setActiveStarterId(null);
                          setPromptInput("");
                          if (autoNamedTitle && nameInput === autoNamedTitle) {
                            setNameInput("");
                            setAutoNamedTitle(null);
                          }
                        }}
                        className="text-[10.5px] cut-mono hover:underline"
                        style={{ color: "var(--cut-text-tertiary)" }}
                      >
                        {l("清空模板", "Clear")}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                    {starterTemplates.map((tpl) => {
                      const active = activeStarterId === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          data-starter-id={tpl.id}
                          data-active={active ? "true" : "false"}
                          onClick={() => handleSelectStarter(tpl)}
                          className="cut-home-starter text-left px-3 py-2 flex flex-col gap-1.5 min-w-0"
                        >
                          <div className="flex items-center justify-between gap-2 w-full">
                            <span style={{ color: active ? "var(--cut-accent-green)" : "var(--cut-text-secondary)" }}>
                              <AspectGlyph ratio={tpl.aspectRatio} active={active} />
                            </span>
                            <span
                              className="text-[10px] cut-mono shrink-0"
                              style={{
                                color: active
                                  ? "var(--cut-accent-green)"
                                  : "var(--cut-text-tertiary)",
                              }}
                            >
                              {tpl.badge}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-1.5 w-full">
                            <span
                              className="text-[12px] font-medium truncate"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {tpl.label}
                            </span>
                            {active && (
                              <Check
                                size={11}
                                weight="bold"
                                className="shrink-0"
                                style={{ color: "var(--cut-accent-green)" }}
                              />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Reference mode */}
              {mode === "reference" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[11px] cut-mono"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("复刻模式：", "Remake mode:")}
                      </span>
                      <div className="cut-segmented inline-flex items-center gap-0.5">
                        {(
                          [
                            { id: "copy_style", label: l("复刻剪辑风格", "Copy Editing Style") },
                            { id: "motion_brief", label: l("提炼动效简报", "Motion Brief") },
                          ] as const
                        ).map((opt) => {
                          const active = referenceStrategy === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-active={active ? "true" : "false"}
                              onClick={() => setReferenceStrategy(opt.id)}
                              className="cut-segmented-item h-6 px-2.5 text-[11px] whitespace-nowrap"
                              style={{
                                color: active
                                  ? "var(--cut-heading)"
                                  : "var(--cut-text-secondary)",
                                fontWeight: active ? 600 : 400,
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {referenceStrategy === "copy_style"
                        ? l(
                            "逐帧对齐原片剪辑节奏、转场与字幕样式",
                            "Match original pacing, cuts, transitions & captions",
                          )
                        : l(
                            "提取动效结构与排版法则，重构为全新原创影片",
                            "Distill motion choreography into a fresh creative brief",
                          )}
                    </span>
                  </div>

                  <div
                    role="button"
                    tabIndex={0}
                    aria-label={l("上传或拖拽参考视频文件", "Upload or drop a reference video file")}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      const files = e.dataTransfer.files;
                      if (files && files.length > 0) {
                        const droppedPaths = extractDroppedFilePaths(files);
                        if (droppedPaths?.[0]) {
                          handleSelectLocalRefPath(droppedPaths[0]);
                        } else {
                          handleSelectReferenceFile(files[0] ?? null);
                        }
                      }
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        fileInputRef.current?.click();
                      }
                    }}
                    className="cut-dropzone rounded-lg p-5 text-center cursor-pointer transition-colors relative"
                    style={{
                      background: dragActive ? "var(--cut-surface2)" : "var(--cut-bg)",
                      border: `1px dashed ${
                        dragActive || refFile || localRefPath
                          ? "var(--cut-accent-green)"
                          : "var(--cut-border-light)"
                      }`,
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="video/*,.mp4,.mov,.webm,.mkv,.m4v"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;
                        if (file) handleSelectReferenceFile(file);
                        e.currentTarget.value = "";
                      }}
                    />
                    {refFile || localRefPath ? (
                      <div className="flex flex-wrap items-center justify-center gap-2.5">
                        <FilmSlate
                          size={18}
                          weight="fill"
                          style={{ color: "var(--cut-accent-green)" }}
                        />
                        <span
                          className="text-[12.5px] font-medium truncate max-w-[260px]"
                          style={{ color: "var(--cut-heading)" }}
                          title={localRefPath ?? refFile?.name}
                        >
                          {localRefPath
                            ? localRefPath.split(/[\\/]/).pop() ?? localRefPath
                            : refFile?.name}
                        </span>
                        <span
                          className="text-[11px] cut-mono px-1.5 py-0.5 rounded"
                          style={{
                            background: "var(--cut-surface2)",
                            border: "1px solid var(--cut-border)",
                            color: "var(--cut-text-secondary)",
                          }}
                        >
                          {localRefPath
                            ? desktopRuntime?.activeProfile.mode === "local"
                              ? l("本地文件", "Local File")
                              : l("待上传", "Pending Upload")
                            : formatFileSize(refFile?.size ?? 0)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRefFile(null);
                            setLocalRefPath(null);
                          }}
                          className="cut-btn-ghost px-2 py-0.5 text-[11px]"
                        >
                          {l("清除", "Clear")}
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex justify-center">
                          <UploadSimple size={20} style={{ color: "var(--cut-text-secondary)" }} />
                        </div>
                        <div className="text-[12.5px]" style={{ color: "var(--cut-text)" }}>
                          {l(
                            "拖拽参考视频到此处，或点击选择本地文件",
                            "Drop a reference video here, or click to browse",
                          )}
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--cut-text-tertiary)" }}>
                          {l(
                            "支持 MP4 / WebM / MOV，最高 512 MB · 启动智能体前自动上传至 assets/",
                            "MP4 / WebM / MOV up to 512 MB · Uploaded to assets/ before agent run",
                          )}
                        </div>
                        {isDesktop && (
                          <div className="pt-1">
                            <button
                              type="button"
                              data-testid="home-finder-ref-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handlePickFinderReference();
                              }}
                              className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
                            >
                              <FolderOpen size={13} />
                              <span>{l("从访达选择参考视频", "Choose from Finder")}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Script mode */}
              {mode === "script" && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 text-[11px] cut-mono"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      <Clock size={12} style={{ color: "var(--cut-text-tertiary)" }} />
                      {scriptStats.isEmpty
                        ? l("口播脚本（自动保存为 script.md）", "Voiceover script (saved as script.md)")
                        : isZh
                          ? `${scriptStats.unitCount} ${scriptStats.unitLabel} · 预计口播约 ${scriptStats.estimatedSeconds}s`
                          : `${scriptStats.unitCount} ${scriptStats.unitLabel} · ~${scriptStats.estimatedSeconds}s spoken`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setScriptInput(isZh ? SAMPLE_SCRIPT_ZH : SAMPLE_SCRIPT_EN);
                        setDuration(15);
                        setError(null);
                      }}
                      className="cut-btn-ghost h-6 px-2 text-[11px] whitespace-nowrap"
                    >
                      {l("填入示例脚本", "Insert sample")}
                    </button>
                  </div>
                  <textarea
                    ref={scriptRef}
                    rows={4}
                    value={scriptInput}
                    onChange={(e) => {
                      setScriptInput(e.target.value);
                      if (error) setError(null);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void handleCreate();
                      }
                    }}
                    placeholder={l(
                      "粘贴口播旁白脚本、分镜节拍或时间轴大纲…（将保存为 script.md，⌘/Ctrl + Enter 快速创建）",
                      "Paste your voiceover script, scene beats, or narration timestamps… (saved as script.md, ⌘/Ctrl + Enter to create)",
                    )}
                    className="cut-input w-full p-3 text-[13px] resize-y"
                  />
                </div>
              )}

              {/* Prompt textarea */}
              <textarea
                ref={promptRef}
                data-cut-home-prompt="true"
                rows={mode === "make" ? 3 : 2}
                value={promptInput}
                onChange={(e) => {
                  setPromptInput(e.target.value);
                  if (activeStarterId) setActiveStarterId(null);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder={
                  mode === "make"
                    ? l(
                        "描述你想制作的视频 — 视觉风格、字体排版、动效节奏、色彩基调…（⌘/Ctrl + Enter 快速创建）",
                        "Describe the video to create — visual style, typography, kinetic beats, color palette…",
                      )
                    : mode === "reference"
                      ? l(
                          "补充说明：希望在参考视频基础上调整或定制的内容（可选）…",
                          "Optional notes on what to adapt or customize from the reference video…",
                        )
                      : l(
                          "补充说明：剪辑节奏、视觉调性或画面风格要求（可选）…",
                          "Optional pacing, aesthetic, or visual style notes…",
                        )
                }
                className="cut-input w-full p-3 text-[13px] leading-relaxed resize-none"
              />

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

              {/* Compact Brand Mount Dropdown (Decision 3: default Unbound) + Primary CTA */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div ref={brandMenuRef} className="relative min-w-0 sm:max-w-[340px]">
                  {(() => {
                    const activeGlobal =
                      brandSelection.kind === "global"
                        ? globalKits.find((k) => k.id === brandSelection.id) ?? null
                        : null;
                    const activePreset =
                      brandSelection.kind === "preset"
                        ? BRAND_KIT_PRESETS.find((p) => p.id === brandSelection.id) ?? null
                        : null;
                    return (
                      <>
                        <button
                          type="button"
                          data-testid="home-brand-dropdown-trigger"
                          aria-haspopup="listbox"
                          aria-expanded={brandMenuOpen}
                          onClick={(e) => {
                            if (!brandMenuOpen) {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const spaceAbove = rect.top - 56;
                              const spaceBelow = window.innerHeight - rect.bottom - 16;
                              setBrandMenuDirection(
                                spaceAbove < 320 && spaceBelow > spaceAbove ? "down" : "up",
                              );
                            }
                            setBrandMenuOpen((v) => !v);
                          }}
                          className="cut-btn-secondary h-9 px-3 text-[12px] w-full sm:w-auto inline-flex items-center justify-between sm:justify-start gap-2 max-w-full"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            {activeGlobal ? (
                              <BrandSwatchChip colors={activeGlobal.colors} />
                            ) : activePreset ? (
                              <BrandSwatchChip colors={activePreset.colors} />
                            ) : (
                              <Palette
                                size={14}
                                className="shrink-0"
                                style={{ color: "var(--cut-text-tertiary)" }}
                              />
                            )}
                            <span className="truncate font-medium" style={{ color: "var(--cut-heading)" }}>
                              {activeGlobal
                                ? activeGlobal.name
                                : activePreset
                                  ? localizeBrandPreset(activePreset, locale).name
                                  : l("不绑定品牌（自由创作）", "No Brand (Free Creation)")}
                            </span>
                            {activeGlobal && (
                              <span
                                className="text-[10px] cut-mono px-1.5 py-px rounded shrink-0"
                                style={{
                                  background: "var(--cut-bg)",
                                  border: "1px solid var(--cut-border)",
                                  color: "var(--cut-text-tertiary)",
                                }}
                              >
                                v{activeGlobal.version}
                              </span>
                            )}
                            {activePreset && (
                              <span
                                className="text-[10px] cut-mono px-1.5 py-px rounded shrink-0"
                                style={{
                                  background: "var(--cut-bg)",
                                  border: "1px solid var(--cut-border)",
                                  color: "var(--cut-text-tertiary)",
                                }}
                              >
                                {l("模板", "Template")}
                              </span>
                            )}
                          </span>
                          <CaretDown
                            size={12}
                            className="shrink-0"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          />
                        </button>

                        {brandMenuOpen && (
                          <div
                            role="listbox"
                            data-testid="home-brand-dropdown-menu"
                            aria-label={l("选择项目品牌挂载", "Select project brand mount")}
                            className={`cut-popover absolute left-0 ${brandMenuDirection === "down" ? "top-11" : "bottom-11"} z-40 w-[min(320px,calc(100vw-48px))] rounded-xl overflow-hidden flex flex-col`}
                          >
                            <div className="max-h-[300px] overflow-y-auto cut-scroll p-1.5 space-y-1">
                              {/* Unbound option */}
                              <button
                                type="button"
                                role="option"
                                aria-selected={brandSelection.kind === "none"}
                                data-brand-option="none"
                                onClick={() => {
                                  setBrandSelection({ kind: "none" });
                                  setBrandMenuOpen(false);
                                }}
                                className="w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between gap-2 transition-colors"
                                style={{
                                  background:
                                    brandSelection.kind === "none"
                                      ? "var(--cut-surface2)"
                                      : "transparent",
                                }}
                              >
                                <div className="min-w-0">
                                  <div
                                    className="text-[12px] font-medium"
                                    style={{ color: "var(--cut-heading)" }}
                                  >
                                    {l("不绑定品牌（自由创作）", "No Brand (Free Creation)")}
                                  </div>
                                  <div
                                    className="text-[10.5px] truncate"
                                    style={{ color: "var(--cut-text-tertiary)" }}
                                  >
                                    {l(
                                      "默认自由风格，不写入 frame.md 约束",
                                      "Default free style, no frame.md constraints",
                                    )}
                                  </div>
                                </div>
                                {brandSelection.kind === "none" && (
                                  <Check
                                    size={12}
                                    weight="bold"
                                    className="shrink-0"
                                    style={{ color: "var(--cut-accent-green)" }}
                                  />
                                )}
                              </button>

                              {/* My Brand Library */}
                              {globalKits.length > 0 && (
                                <>
                                  <div
                                    className="px-2.5 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider cut-mono"
                                    style={{ color: "var(--cut-text-tertiary)" }}
                                  >
                                    {l("我的品牌库", "My Brand Library")}
                                  </div>
                                  {globalKits.map((gk) => {
                                    const active =
                                      brandSelection.kind === "global" &&
                                      brandSelection.id === gk.id;
                                    return (
                                      <button
                                        key={gk.id}
                                        type="button"
                                        role="option"
                                        aria-selected={active}
                                        data-brand-option={`global:${gk.id}`}
                                        onClick={() => {
                                          setBrandSelection({ kind: "global", id: gk.id });
                                          setBrandMenuOpen(false);
                                        }}
                                        className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 transition-colors"
                                        style={{
                                          background: active
                                            ? "var(--cut-surface2)"
                                            : "transparent",
                                        }}
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <BrandSwatchChip colors={gk.colors} />
                                          <span
                                            className="text-[12px] truncate"
                                            style={{
                                              color: active
                                                ? "var(--cut-heading)"
                                                : "var(--cut-text)",
                                              fontWeight: active ? 500 : 400,
                                            }}
                                          >
                                            {gk.name}
                                          </span>
                                          <span
                                            className="text-[10px] cut-mono shrink-0"
                                            style={{ color: "var(--cut-text-tertiary)" }}
                                          >
                                            v{gk.version}
                                          </span>
                                        </div>
                                        {active && (
                                          <Check
                                            size={12}
                                            weight="bold"
                                            className="shrink-0"
                                            style={{ color: "var(--cut-accent-green)" }}
                                          />
                                        )}
                                      </button>
                                    );
                                  })}
                                </>
                              )}

                              {/* Official Templates */}
                              <div
                                className="px-2.5 pt-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider cut-mono"
                                style={{ color: "var(--cut-text-tertiary)" }}
                              >
                                {l("官方模板", "Official Templates")}
                              </div>
                              {BRAND_KIT_PRESETS.map((preset) => {
                                const active =
                                  brandSelection.kind === "preset" &&
                                  brandSelection.id === preset.id;
                                const loc = localizeBrandPreset(preset, locale);
                                return (
                                  <button
                                    key={preset.id}
                                    type="button"
                                    role="option"
                                    aria-selected={active}
                                    data-brand-option={`preset:${preset.id}`}
                                    onClick={() => {
                                      setBrandSelection({ kind: "preset", id: preset.id });
                                      setBrandMenuOpen(false);
                                    }}
                                    className="w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 transition-colors"
                                    style={{
                                      background: active ? "var(--cut-surface2)" : "transparent",
                                    }}
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <BrandSwatchChip colors={preset.colors} />
                                      <span
                                        className="text-[12px] truncate"
                                        style={{
                                          color: active
                                            ? "var(--cut-heading)"
                                            : "var(--cut-text)",
                                          fontWeight: active ? 500 : 400,
                                        }}
                                      >
                                        {loc.name}
                                      </span>
                                    </div>
                                    {active && (
                                      <Check
                                        size={12}
                                        weight="bold"
                                        className="shrink-0"
                                        style={{ color: "var(--cut-accent-green)" }}
                                      />
                                    )}
                                  </button>
                                );
                              })}
                            </div>

                            {/* Sticky Manage Brand Library footer */}
                            <div
                              className="p-1.5 shrink-0"
                              style={{
                                background: "var(--cut-bg)",
                                borderTop: "1px solid var(--cut-border)",
                              }}
                            >
                              <button
                                type="button"
                                data-testid="home-brand-dropdown-manage"
                                onClick={() => {
                                  setBrandMenuOpen(false);
                                  openBrandKitStudio(
                                    brandSelection.kind === "global" ? brandSelection.id : null,
                                  );
                                }}
                                className="w-full text-left px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium flex items-center gap-2 hover:opacity-90"
                                style={{ color: "var(--cut-accent-purple)" }}
                              >
                                <Swatches size={13} />
                                <span>{l("管理品牌库…", "Manage Brand Library…")}</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>

                <button
                  type="button"
                  data-testid="home-create-open"
                  disabled={creating}
                  onClick={() => void handleCreate()}
                  className="cut-btn-primary whitespace-nowrap shrink-0 min-h-9 px-4 py-2 text-[12.5px] inline-flex items-center justify-center gap-2"
                >
                  {creating ? (
                    <>
                      <SpinnerGap size={14} className="animate-spin" />
                      {createStatus ?? l("创建中…", "Creating…")}
                    </>
                  ) : (
                    <>
                      <span>{l("创建并进入工作台", "Create & Open Studio")}</span>
                      <ArrowRight size={14} />
                    </>
                  )}
                </button>
              </div>
            </div>
            )}
          </section>

          {/* Projects Section */}
          <section className="space-y-4">
            {/* Projects Header & Search / Filter / Sort Toolbar */}
            <div
              data-testid="home-projects-toolbar"
              className="flex flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2.5">
                  <h2
                    className="text-[14.5px] font-semibold tracking-[-0.015em]"
                    style={{ color: "var(--cut-heading)" }}
                  >
                    {l("全部项目", "Projects")}
                  </h2>
                  <span
                    data-testid="home-projects-count"
                    className="cut-mono text-[11px] px-2 py-0.5 rounded-md"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-secondary)",
                    }}
                  >
                    {filtersActive
                      ? `${filteredProjects.length} / ${projects.length}`
                      : projects.length}
                  </span>
                </div>

                {projects.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
                    {/* Search input */}
                    <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[200px] lg:w-[220px] lg:flex-initial order-0 sm:order-none">
                      <MagnifyingGlass
                        size={13}
                        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2"
                        style={{ color: "var(--cut-text-tertiary)" }}
                      />
                      <input
                        type="text"
                        data-testid="home-project-search"
                        value={projectQuery}
                        onChange={(e) => setProjectQuery(e.target.value)}
                        placeholder={l("搜索项目名称或路径…", "Search projects or path…")}
                        aria-label={l("搜索项目", "Search projects")}
                        className="cut-input w-full h-8 pl-8 pr-7 text-[12px]"
                      />
                      {projectQuery && (
                        <button
                          type="button"
                          data-testid="home-project-search-clear"
                          onClick={() => setProjectQuery("")}
                          aria-label={l("清除搜索", "Clear search")}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded hover:opacity-80"
                          style={{ color: "var(--cut-text-tertiary)" }}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>

                    {/* Source filter */}
                    <div
                      role="group"
                      aria-label={l("按项目来源筛选", "Filter by project source")}
                      data-testid="home-filter-source"
                      className="cut-segmented inline-flex items-center gap-0.5 shrink-0 order-1 sm:order-none"
                    >
                      {(
                        [
                          { id: "all", label: l("全部", "All") },
                          { id: "managed", label: l("托管", "Managed") },
                          { id: "imported", label: l("挂载", "Imported") },
                        ] as const
                      ).map((opt) => {
                        const active = sourceFilter === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-filter-value={opt.id}
                            data-active={active ? "true" : "false"}
                            onClick={() => setSourceFilter(opt.id)}
                            className="cut-segmented-item h-6 px-2 text-[11px] whitespace-nowrap"
                            style={{
                              color: active
                                ? "var(--cut-heading)"
                                : "var(--cut-text-secondary)",
                              fontWeight: active ? 500 : 400,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Aspect filter */}
                    <div
                      role="group"
                      aria-label={l("按画幅比例筛选", "Filter by aspect ratio")}
                      data-testid="home-filter-aspect"
                      className="cut-segmented inline-flex items-center gap-0.5 shrink-0 order-3 sm:order-none"
                    >
                      {(
                        [
                          { id: "all", label: l("全画幅", "All") },
                          { id: "16:9", label: "16:9" },
                          { id: "9:16", label: "9:16" },
                          { id: "1:1", label: "1:1" },
                        ] as const
                      ).map((opt) => {
                        const active = aspectFilter === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            data-filter-value={opt.id}
                            data-active={active ? "true" : "false"}
                            onClick={() => setAspectFilter(opt.id)}
                            className="cut-segmented-item h-6 px-2 text-[11px] cut-mono whitespace-nowrap"
                            style={{
                              color: active
                                ? "var(--cut-heading)"
                                : "var(--cut-text-secondary)",
                              fontWeight: active ? 500 : 400,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>

                    {/* Sort select */}
                    <div className="cut-select-wrap shrink-0 order-4 sm:order-none ml-auto sm:ml-0">
                      <select
                        data-testid="home-project-sort"
                        aria-label={l("项目排序", "Sort projects")}
                        value={sortBy}
                        onChange={(e) => setSortBy(e.target.value as ProjectSortOption)}
                        className="cut-input cut-select h-8 pl-2.5 pr-6 text-[11.5px]"
                      >
                        <option value="updated_desc">{l("最近更新", "Recently Updated")}</option>
                        <option value="created_desc">{l("最新创建", "Newest Created")}</option>
                        <option value="name_asc">{l("名称 A–Z", "Name A–Z")}</option>
                        <option value="duration_desc">{l("时长最长", "Longest Duration")}</option>
                      </select>
                      <CaretDown size={11} className="cut-select-caret" aria-hidden="true" />
                    </div>

                    {/* Grid / List view switcher */}
                    <div
                      data-testid="home-view-mode"
                      className="cut-segmented inline-flex items-center gap-0.5 shrink-0 order-2 sm:order-none ml-auto sm:ml-0"
                    >
                      <button
                        type="button"
                        data-view="grid"
                        data-active={viewMode === "grid" ? "true" : "false"}
                        onClick={() => handleSetViewMode("grid")}
                        aria-label={l("卡片视图", "Grid view")}
                        title={l("卡片视图", "Grid view")}
                        className="cut-segmented-item h-6 w-6 inline-flex items-center justify-center"
                        style={{
                          color:
                            viewMode === "grid"
                              ? "var(--cut-heading)"
                              : "var(--cut-text-secondary)",
                        }}
                      >
                        <SquaresFour size={13} weight={viewMode === "grid" ? "fill" : "regular"} />
                      </button>
                      <button
                        type="button"
                        data-view="list"
                        data-active={viewMode === "list" ? "true" : "false"}
                        onClick={() => handleSetViewMode("list")}
                        aria-label={l("列表视图", "List view")}
                        title={l("列表视图", "List view")}
                        className="cut-segmented-item h-6 w-6 inline-flex items-center justify-center"
                        style={{
                          color:
                            viewMode === "list"
                              ? "var(--cut-heading)"
                              : "var(--cut-text-secondary)",
                        }}
                      >
                        <ListBullets size={13} weight={viewMode === "list" ? "bold" : "regular"} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {(projectLoadError || projectActionError) && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-[12px]"
                style={{
                  background: "var(--cut-accent-red-light)",
                  border: "1px solid var(--cut-accent-red-border)",
                  color: "var(--cut-accent-red)",
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <WarningCircle size={14} className="shrink-0" />
                  <span className="truncate">
                    {localizeServerError(projectActionError ?? projectLoadError ?? "", locale)}
                  </span>
                </div>
                {projectActionError && (
                  <button
                    type="button"
                    onClick={() => setProjectActionError(null)}
                    aria-label={l("关闭提示", "Dismiss")}
                    className="p-0.5 rounded hover:opacity-80 shrink-0"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )}

            {loading && projects.length === 0 ? (
              <div className="py-14 flex items-center justify-center gap-2 text-[12.5px]">
                <SpinnerGap
                  size={15}
                  className="animate-spin"
                  style={{ color: "var(--cut-accent-green)" }}
                />
                <span style={{ color: "var(--cut-text-secondary)" }}>
                  {l("正在加载项目列表…", "Loading projects…")}
                </span>
              </div>
            ) : projects.length === 0 ? (
              <div
                className="rounded-xl p-8 sm:p-10 text-center space-y-4"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px dashed var(--cut-border-light)",
                }}
              >
                <div className="mx-auto w-14 h-9 rounded-lg flex items-center justify-center cut-project-stage">
                  <FilmSlate size={18} style={{ color: "var(--cut-accent-green)" }} />
                </div>
                <div className="space-y-1">
                  <div
                    className="text-[13.5px] font-semibold"
                    style={{ color: "var(--cut-heading)" }}
                  >
                    {l("还没有视频项目", "No projects yet")}
                  </div>
                  <p
                    className="text-[12px] max-w-[440px] mx-auto"
                    style={{ color: "var(--cut-text-secondary)" }}
                  >
                    {l(
                      "在上方描述视频创意、套用快速模板、上传参考视频，或导入本地视频工程目录。",
                      "Describe a video above, pick a template, upload a reference clip, or import a project folder.",
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const first = starterTemplates[0];
                      if (first) handleSelectStarter(first);
                      promptRef.current?.focus();
                    }}
                    className="cut-btn-secondary h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                  >
                    <Sparkle size={13} style={{ color: "var(--cut-accent-green)" }} />
                    {l("试用快速模板", "Try a Template")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportModalOpen(true)}
                    className="cut-btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                  >
                    <FolderOpen size={13} />
                    {l("导入已有目录", "Import Folder")}
                  </button>
                </div>
              </div>
            ) : filteredProjects.length === 0 ? (
              <div
                data-testid="home-projects-empty-filter"
                className="rounded-xl p-8 text-center space-y-3"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <div className="text-[13px] font-medium" style={{ color: "var(--cut-heading)" }}>
                  {l("没有符合筛选条件的项目", "No projects match your filters")}
                </div>
                <p className="text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
                  {projectQuery.trim()
                    ? l(
                        `未找到包含 “${projectQuery.trim()}” 的项目，试试切换来源、画幅或清空搜索词。`,
                        `No projects matched "${projectQuery.trim()}". Try clearing the search or adjusting filters.`,
                      )
                    : l(
                        "当前来源或画幅筛选下暂无项目。",
                        "No projects match the selected source or aspect ratio filter.",
                      )}
                </p>
                <button
                  type="button"
                  data-testid="home-reset-filters"
                  onClick={handleResetFilters}
                  className="cut-btn-secondary h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                >
                  <X size={12} />
                  {l("重置筛选条件", "Reset Filters")}
                </button>
              </div>
            ) : viewMode === "grid" ? (
              <div
                data-testid="home-projects-grid"
                className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4"
              >
                {filteredProjects.map((p) => {
                  const confirming = confirmDeleteId === p.id;
                  const renaming = renamingId === p.id;
                  const modeBadge =
                    p.source === "managed" ? localizeProjectMode(p.mode, locale) : null;
                  const compactPath = formatCompactProjectPath(p.dir);
                  return (
                    <article
                      key={p.id}
                      data-project-card={p.id}
                      draggable={!confirming && !renaming}
                      onDragStart={(e) => handleProjectDragStart(e, p)}
                      onDragEnd={() => setGlobalResourceDragging(false)}
                      className="cut-project-card flex flex-col justify-between cursor-pointer group"
                      onClick={() => {
                        if (!confirming && !renaming) onOpenProject(p.id);
                      }}
                    >
                      {/* Top Cinema Viewfinder Stage */}
                      <div className="cut-project-stage h-[96px] px-3 py-2.5 relative flex items-center justify-center">
                        <div className="absolute top-2 left-2.5 flex items-center gap-1">
                          {modeBadge && (
                            <span
                              className="text-[9.5px] cut-mono px-1.5 py-0.5 rounded"
                              style={{
                                background: "var(--cut-surface)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-secondary)",
                              }}
                            >
                              {modeBadge}
                            </span>
                          )}
                        </div>

                        <ProjectViewfinderFrame project={p} />

                        <div className="absolute top-2 right-2.5">
                          <span
                            className="text-[9.5px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap"
                            style={{
                              background:
                                p.source === "imported"
                                  ? "var(--cut-accent-blue-light)"
                                  : "var(--cut-surface)",
                              border: `1px solid ${
                                p.source === "imported"
                                  ? "var(--cut-accent-blue-border)"
                                  : "var(--cut-border)"
                              }`,
                              color:
                                p.source === "imported"
                                  ? "var(--cut-accent-blue)"
                                  : "var(--cut-text-secondary)",
                            }}
                          >
                            {localizeProjectSource(p.source, locale)}
                          </span>
                        </div>
                      </div>

                      {/* Card Body */}
                      <div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between gap-3">
                        <div className="space-y-2">
                          {renaming ? (
                            <div
                              className="flex items-center gap-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                ref={renameInputRef}
                                type="text"
                                data-testid="project-rename-input"
                                value={renameDraft}
                                disabled={renamingBusy}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (isImeComposing(e)) return;
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleCommitRename(p);
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    setRenamingId(null);
                                  }
                                }}
                                className="cut-input flex-1 min-w-0 h-7 px-2 text-[12.5px] font-medium"
                              />
                              <button
                                type="button"
                                data-testid="project-rename-save"
                                disabled={renamingBusy || !renameDraft.trim()}
                                onClick={() => void handleCommitRename(p)}
                                aria-label={l("保存名称", "Save name")}
                                className="cut-btn-primary h-7 w-7 inline-flex items-center justify-center shrink-0"
                              >
                                {renamingBusy ? (
                                  <SpinnerGap size={12} className="animate-spin" />
                                ) : (
                                  <Check size={12} />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={renamingBusy}
                                onClick={() => setRenamingId(null)}
                                aria-label={l("取消重命名", "Cancel rename")}
                                className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ) : (
                            <div className="min-w-0">
                              <h3
                                className="text-[13.5px] font-semibold tracking-[-0.01em] truncate"
                                style={{ color: "var(--cut-heading)" }}
                                title={p.name}
                              >
                                {p.name}
                              </h3>
                              <div
                                className="text-[11px] cut-mono truncate mt-0.5"
                                style={{ color: "var(--cut-text-tertiary)" }}
                                title={p.dir}
                              >
                                {compactPath}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] cut-mono">
                            <span
                              className="px-1.5 py-0.5 rounded"
                              style={{
                                background: "var(--cut-bg)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-secondary)",
                              }}
                            >
                              {p.width}×{p.height} · {p.duration}s · {p.fps}fps
                            </span>
                            {p.skillsLinked && (
                              <span
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded"
                                style={{
                                  background: "var(--cut-accent-green-light)",
                                  border: "1px solid var(--cut-accent-green-border)",
                                  color: "var(--cut-accent-green)",
                                }}
                              >
                                <CheckCircle size={10} weight="fill" />
                                {l("技能已关联", "skills")}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Card Footer */}
                        <div
                          className="flex items-center justify-between gap-2 pt-2.5"
                          style={{ borderTop: "1px solid var(--cut-border)" }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className="text-[11px] cut-mono truncate"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            {formatRelativeTime(p.updatedAt, locale)}
                          </span>

                          {confirming ? (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={deletingId === p.id}
                                onClick={() => setConfirmDeleteId(null)}
                                className="cut-btn-ghost px-2 py-1 text-[11px] whitespace-nowrap"
                              >
                                {l("取消", "Cancel")}
                              </button>
                              <button
                                type="button"
                                data-testid="project-confirm-delete"
                                disabled={deletingId === p.id}
                                onClick={() => void handleDelete(p, p.source === "managed")}
                                className="px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                                style={{
                                  background: "var(--cut-accent-red-light)",
                                  border: "1px solid var(--cut-accent-red-border)",
                                  color: "var(--cut-accent-red)",
                                }}
                              >
                                {deletingId === p.id && (
                                  <SpinnerGap size={11} className="animate-spin" />
                                )}
                                {p.source === "managed"
                                  ? l("删除文件", "Delete Files")
                                  : l("移除挂载", "Unlink")}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                data-testid="project-rename-btn"
                                onClick={() => handleStartRename(p)}
                                className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center opacity-70 sm:opacity-55 group-hover:opacity-100"
                                title={l("重命名项目", "Rename project")}
                                aria-label={l(`重命名 ${p.name}`, `Rename ${p.name}`)}
                              >
                                <PencilSimple size={13} />
                              </button>
                              <button
                                type="button"
                                data-testid="project-delete-btn"
                                onClick={() => {
                                  setRenamingId(null);
                                  setConfirmDeleteId(p.id);
                                }}
                                className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center opacity-70 sm:opacity-55 group-hover:opacity-100"
                                title={l("移除项目", "Remove project")}
                                aria-label={l(`删除 ${p.name}`, `Delete ${p.name}`)}
                              >
                                <Trash size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenProject(p.id)}
                                className="cut-btn-secondary h-7 px-2.5 ml-1 text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap"
                              >
                                {l("打开", "Open")}
                                <ArrowRight size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              /* List View */
              <div data-testid="home-projects-list" className="space-y-2">
                {filteredProjects.map((p) => {
                  const confirming = confirmDeleteId === p.id;
                  const renaming = renamingId === p.id;
                  const compactPath = formatCompactProjectPath(p.dir);
                  return (
                    <article
                      key={p.id}
                      data-project-card={p.id}
                      draggable={!confirming && !renaming}
                      onDragStart={(e) => handleProjectDragStart(e, p)}
                      onDragEnd={() => setGlobalResourceDragging(false)}
                      className="cut-project-row px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3 cursor-pointer group"
                      onClick={() => {
                        if (!confirming && !renaming) onOpenProject(p.id);
                      }}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <ProjectViewfinderFrame project={p} compact />
                        <div className="min-w-0 flex-1">
                          {renaming ? (
                            <div
                              className="flex items-center gap-1.5 w-full sm:max-w-[440px]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                ref={renameInputRef}
                                type="text"
                                data-testid="project-rename-input"
                                value={renameDraft}
                                disabled={renamingBusy}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (isImeComposing(e)) return;
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleCommitRename(p);
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    setRenamingId(null);
                                  }
                                }}
                                className="cut-input flex-1 min-w-0 h-8 sm:h-7 px-2.5 text-[12.5px] font-medium"
                              />
                              <button
                                type="button"
                                data-testid="project-rename-save"
                                disabled={renamingBusy || !renameDraft.trim()}
                                onClick={() => void handleCommitRename(p)}
                                aria-label={l("保存名称", "Save name")}
                                className="cut-btn-primary h-8 w-8 sm:h-7 sm:w-7 inline-flex items-center justify-center shrink-0"
                              >
                                {renamingBusy ? (
                                  <SpinnerGap size={12} className="animate-spin" />
                                ) : (
                                  <Check size={12} />
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={renamingBusy}
                                onClick={() => setRenamingId(null)}
                                aria-label={l("取消重命名", "Cancel rename")}
                                className="cut-btn-ghost h-8 w-8 sm:h-7 sm:w-7 inline-flex items-center justify-center shrink-0"
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center gap-2 min-w-0">
                                <h3
                                  className="text-[13px] font-semibold truncate min-w-0"
                                  style={{ color: "var(--cut-heading)" }}
                                  title={p.name}
                                >
                                  {p.name}
                                </h3>
                                <span
                                  className="hidden sm:inline-flex text-[9.5px] cut-mono px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
                                  style={{
                                    background:
                                      p.source === "imported"
                                        ? "var(--cut-accent-blue-light)"
                                        : "var(--cut-bg)",
                                    border: `1px solid ${
                                      p.source === "imported"
                                        ? "var(--cut-accent-blue-border)"
                                        : "var(--cut-border)"
                                    }`,
                                    color:
                                      p.source === "imported"
                                        ? "var(--cut-accent-blue)"
                                        : "var(--cut-text-secondary)",
                                  }}
                                >
                                  {localizeProjectSource(p.source, locale)}
                                </span>
                              </div>
                              <div
                                className="text-[11px] cut-mono truncate mt-0.5"
                                style={{ color: "var(--cut-text-tertiary)" }}
                                title={p.dir}
                              >
                                {compactPath}
                              </div>
                            </>
                          )}
                        </div>
                      </div>

                      {!renaming && (
                        <div className="cut-project-row-meta flex items-center justify-between sm:justify-end gap-2 sm:gap-3 pt-2 sm:pt-0 shrink-0">
                          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 text-[10.5px] sm:text-[11px] cut-mono">
                            <span
                              className="sm:hidden text-[9.5px] px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
                              style={{
                                background:
                                  p.source === "imported"
                                    ? "var(--cut-accent-blue-light)"
                                    : "var(--cut-bg)",
                                border: `1px solid ${
                                  p.source === "imported"
                                    ? "var(--cut-accent-blue-border)"
                                    : "var(--cut-border)"
                                }`,
                                color:
                                  p.source === "imported"
                                    ? "var(--cut-accent-blue)"
                                    : "var(--cut-text-secondary)",
                              }}
                            >
                              {localizeProjectSource(p.source, locale)}
                            </span>
                            <span
                              className="px-1.5 sm:px-2 py-0.5 rounded whitespace-nowrap md:min-w-[172px] md:text-center"
                              style={{
                                background: "var(--cut-bg)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-secondary)",
                              }}
                            >
                              <span className="md:hidden">
                                {p.aspectRatio} · {p.duration}s
                              </span>
                              <span className="hidden md:inline">
                                {p.aspectRatio} · {p.width}×{p.height} · {p.duration}s
                              </span>
                            </span>
                            <span
                              className="hidden sm:inline md:w-[74px] md:text-right truncate"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              {formatRelativeTime(p.updatedAt, locale)}
                            </span>
                          </div>

                          <div
                            className="flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {confirming ? (
                              <>
                                <button
                                  type="button"
                                  disabled={deletingId === p.id}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="cut-btn-ghost px-2 py-1 text-[11px] whitespace-nowrap"
                                >
                                  {l("取消", "Cancel")}
                                </button>
                                <button
                                  type="button"
                                  data-testid="project-confirm-delete"
                                  disabled={deletingId === p.id}
                                  onClick={() => void handleDelete(p, p.source === "managed")}
                                  className="px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                                  style={{
                                    background: "var(--cut-accent-red-light)",
                                    border: "1px solid var(--cut-accent-red-border)",
                                    color: "var(--cut-accent-red)",
                                  }}
                                >
                                  {deletingId === p.id && (
                                    <SpinnerGap size={11} className="animate-spin" />
                                  )}
                                  {p.source === "managed"
                                    ? l("删除文件", "Delete Files")
                                    : l("移除挂载", "Unlink")}
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  data-testid="project-rename-btn"
                                  onClick={() => handleStartRename(p)}
                                  className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center opacity-70 sm:opacity-55 group-hover:opacity-100"
                                  title={l("重命名项目", "Rename project")}
                                  aria-label={l(`重命名 ${p.name}`, `Rename ${p.name}`)}
                                >
                                  <PencilSimple size={13} />
                                </button>
                                <button
                                  type="button"
                                  data-testid="project-delete-btn"
                                  onClick={() => {
                                    setRenamingId(null);
                                    setConfirmDeleteId(p.id);
                                  }}
                                  className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center opacity-70 sm:opacity-55 group-hover:opacity-100"
                                  title={l("移除项目", "Remove project")}
                                  aria-label={l(`删除 ${p.name}`, `Delete ${p.name}`)}
                                >
                                  <Trash size={13} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onOpenProject(p.id)}
                                  className="cut-btn-secondary h-7 px-2.5 ml-1 text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap"
                                >
                                  {l("打开", "Open")}
                                  <ArrowRight size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>

      {homeProducerSidebarOpen && mode !== "producer" && (
        <aside
          data-testid="home-producer-sidebar"
          className="hidden lg:flex w-[388px] shrink-0 flex-col overflow-hidden"
          style={{
            borderLeft: "1px solid var(--cut-border)",
            background: "var(--cut-surface)",
          }}
        >
          <AppProducerPane
            showHeader
            headerTitle={l("总制片智能体 · 跨项目统筹", "App Producer · Global Orchestration")}
            appViewContext={{ surface: "home" }}
            onOpenProject={onOpenProject}
            onClose={() => setHomeProducerSidebarOpen(false)}
          />
        </aside>
      )}
      </div>

      <ImportDirectoryModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={(id) => onOpenProject(id)}
      />
    </div>
  );
}
