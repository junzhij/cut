import { useEffect, useMemo, useRef, useState } from "react";
import type { ActiveAppViewContext } from "@cut/shared";
import {
  onExternalBrandKitsChange,
  onExternalFileChange,
  onExternalLibraryChange,
  onExternalProjectsChange,
  onExternalReferencesChange,
  PANEL_DEFINITIONS,
  setGlobalResourceDragging,
  StudioApp,
  useDockLayoutStore,
  usePlayerStore,
  type ExplorerDragItem,
  type StudioHostHeaderState,
} from "@cut/studio";
import {
  FilmSlate,
  FilmStrip,
  GlobeHemisphereWest,
  Palette,
  Sparkle,
  TerminalWindow,
  TextAa,
  X,
} from "@phosphor-icons/react";
import { isBlockingModalOpen } from "../../hooks/useModalFocusTrap";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { api } from "../../lib/api";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { setWebMcpProjectId } from "../../lib/webmcpBridge";
import { navigateToWorkspaceResource } from "../../lib/resourceNavigation";
import {
  subscribeComposerMentions,
  subscribePlayheadSync,
  subscribeReferencesSync,
  subscribeResourceReveal,
} from "../../lib/windowSync";
import type { PendingRevealTarget } from "../../App";
import { useAppAgentActivity } from "../../stores/appSessionStore";
import { useBrandKitStore } from "../../stores/brandKitStore";
import { composerDraftKey, useComposerDraftStore } from "../../stores/composerDraftStore";
import {
  buildExtraAgentToolsInput,
  useExtraAgentToolsStore,
} from "../../stores/extraAgentToolsStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { useProjectStore } from "../../stores/projectStore";
import { useReferencesStore } from "../../stores/referencesStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore, type RightCreativePanel } from "../../stores/uiStore";
import { AgentControlsBar } from "../chat/AgentControlsBar";
import { ConversationThread } from "../chat/ConversationThread";
import { RichComposer } from "../chat/RichComposer";
import { AgentRehearsalOverlay } from "../overlay/AgentRehearsalOverlay";
import { CanvasAnnotationOverlay } from "../overlay/CanvasAnnotationOverlay";
import { BrandKitPanel } from "../panels/BrandKitPanel";
import { ReferencePanel } from "../panels/ReferencePanel";
import { ScriptPanel } from "../panels/ScriptPanel";
import { TerminalDrawer } from "../terminal/TerminalDrawer";
import { FloatingPanelWindow } from "./FloatingPanelWindow";
import { ResizeSplitter } from "./ResizeSplitter";
import { limitSize, stepSize, type SizeLimits } from "./resizeUtils";
import type { StandalonePanelKind } from "./StandalonePanelView";
import { EditProjectModal } from "../home/EditProjectModal";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface StudioWorkspaceProps {
  projectId: string;
  pendingInitialPrompt: string | null;
  onConsumeInitialPrompt: () => void;
  pendingReveal?: PendingRevealTarget | null;
  onConsumePendingReveal?: () => void;
  onBackHome: () => void;
  onSelectProject: (projectId: string) => void;
  onStudioHeaderStateChange?: (state: StudioHostHeaderState | null) => void;
}

function creativePanelMeta(panel: Exclude<RightCreativePanel, null>, l: (zh: string, en: string) => string) {
  if (panel === "script") {
    return {
      title: l("脚本", "Script"),
      icon: <TextAa size={14} style={{ color: "var(--cut-accent-green)" }} />,
    };
  }
  if (panel === "brand_kit") {
    return {
      title: l("品牌规范", "Brand Kit"),
      icon: <Palette size={14} style={{ color: "var(--cut-accent-purple)" }} />,
    };
  }
  return {
    title: l("参考视频", "Reference"),
    icon: <FilmStrip size={14} style={{ color: "var(--cut-accent-blue)" }} />,
  };
}

export function StudioWorkspace({
  projectId,
  pendingInitialPrompt,
  onConsumeInitialPrompt,
  pendingReveal,
  onConsumePendingReveal,
  onBackHome,
  onSelectProject,
  onStudioHeaderStateChange,
}: StudioWorkspaceProps) {
  const { l, locale } = useI18n();
  const [editingProject, setEditingProject] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError: boolean } | null>(null);
  const showNotice = (text: string, isError = false) => setNotice({ text, isError });
  const describeError = (err: unknown) =>
    localizeServerError(err instanceof Error ? err.message : String(err), locale);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), notice.isError ? 6000 : 3000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const {
    projects,
    projectResources,
    projectWritable,
    loadProjects,
    loadSkills,
    loadProjectFiles,
    loadProjectResources,
  } = useProjectStore();
  const loadProjectReferences = useReferencesStore((s) => s.loadReferences);
  const linkProjectAssetsAsReferences = useReferencesStore((s) => s.linkAssets);
  const {
    sessions,
    activeSessionId,
    loadAgentsStatus,
    openProjectWorkspace,
    closeProjectWorkspace,
    sendMessage,
  } = usePicked(
    useSessionStore,
    "sessions",
    "activeSessionId",
    "loadAgentsStatus",
    "openProjectWorkspace",
    "closeProjectWorkspace",
    "sendMessage",
  );
  const rehearsalQueueLength = useRehearsalStore((s) => s.queue.length);
  const extraToolEntries = useExtraAgentToolsStore((s) => s.entries);
  const [studioHeaderState, setStudioHeaderState] = useState<StudioHostHeaderState | null>(null);
  const handleStudioHeaderState = (next: StudioHostHeaderState | null) => {
    setStudioHeaderState(next);
    onStudioHeaderStateChange?.(next);
  };
  const {
    leftSidebarWidth,
    setLeftSidebarWidth,
    leftSidebarCollapsed,
    setLeftSidebarCollapsed,
    rightCreativePanel,
    setRightCreativePanel,
    rightCreativeWidth,
    setRightCreativeWidth,
    terminalOpen,
    setTerminalOpen,
    toggleTerminal,
    chatPlacement,
    setChatPlacement,
    creativePlacement,
    setCreativePlacement,
    terminalPlacement,
    setTerminalPlacement,
    timelineVisible,
    studioLeftDockVisible,
    studioRightDockVisible,
    studioChatScope,
    setStudioChatScope,
    overlayTool,
    isDraggingLayout,
    dragCursor,
    clampAllFloatingRects,
  } = useUiStore();
  const appActivity = useAppAgentActivity();

  const dockController = useDockLayoutStore((s) => s.controller);
  const dockVisiblePanels = useDockLayoutStore((s) => s.visiblePanels);
  const vp = useViewportMetrics();

  const studioRootRef = useRef<HTMLDivElement | null>(null);
  const initialPromptFiredRef = useRef<string | null>(null);
  const wasNarrowRef = useRef(vp.isNarrow);
  const narrowAutoHiddenRef = useRef(false);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isAgentRunning = activeSession?.isRunning ?? false;
  const lockUserCanvasEdits =
    isAgentRunning || rehearsalQueueLength > 0 || overlayTool !== "select";
  const extraAgentTools = useMemo(
    () => buildExtraAgentToolsInput(extraToolEntries),
    [extraToolEntries],
  );

  const openPopOutWindow = (panel: StandalonePanelKind) => {
    const search = window.location.search || "";
    const url = `${window.location.origin}${window.location.pathname}${search}#project/${encodeURIComponent(projectId)}?standalone=${panel}`;
    const width = panel === "terminal" ? 880 : 440;
    const height = panel === "terminal" ? 460 : 720;
    window.open(url, `cut-${projectId}-${panel}`, `width=${width},height=${height},noopener`);
  };

  // Bind WebMCP bridge & initialize project workspace data
  useEffect(() => {
    useRehearsalStore.getState().setActiveProjectId(projectId);
    setWebMcpProjectId(projectId);
    void loadProjects();
    void loadSkills();
    void loadAgentsStatus();
    void loadProjectFiles(projectId);
    void loadProjectResources(projectId, { force: true });
    void loadProjectReferences(projectId);
    void openProjectWorkspace(projectId);
    void api
      .getBrandKit(projectId)
      .then((res) => useBrandKitStore.getState().setProjectBound(projectId, res.bound))
      .catch(() => {});

    return () => {
      setWebMcpProjectId(null);
      useRehearsalStore.getState().setActiveProjectId(null);
      closeProjectWorkspace();
    };
  }, [
    projectId,
    loadProjects,
    loadSkills,
    loadAgentsStatus,
    loadProjectFiles,
    openProjectWorkspace,
    closeProjectWorkspace,
  ]);

  // Single-SSE fanout + BroadcastChannel live refresh (150ms trailing debounce, zero extra EventSource!)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleResourceRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        void loadProjectResources(projectId);
      }, 150);
    };

    const unsubFile = onExternalFileChange((payload) => {
      const p = payload as { projectId?: string } | null;
      if (!p?.projectId || p.projectId === projectId) {
        scheduleResourceRefresh();
      }
    });
    const unsubRef = onExternalReferencesChange((payload) => {
      const p = payload as { projectId?: string } | null;
      if (!p?.projectId || p.projectId === projectId) {
        void loadProjectReferences(projectId);
        scheduleResourceRefresh();
      }
    });
    const unsubLib = onExternalLibraryChange(() => {
      if (useUiStore.getState().libraryStudioOpen) {
        void useLibraryStore.getState().refreshAll();
      }
    });
    const unsubProj = onExternalProjectsChange((payload) => {
      void loadProjects();
      const p = payload as { projectId?: string } | null;
      if (!p?.projectId || p.projectId === projectId) {
        void useSessionStore.getState().refreshProjectSessions(projectId);
      }
    });
    const unsubBrand = onExternalBrandKitsChange((payload) => {
      void useBrandKitStore.getState().loadGlobalKits();
      const p = payload as { projectId?: string } | null;
      if (!p?.projectId || p.projectId === projectId) {
        void api
          .getBrandKit(projectId)
          .then((res) => {
            useBrandKitStore.getState().setProjectBound(projectId, res.bound);
            useBrandKitStore.getState().bumpRevision({ broadcast: false });
          })
          .catch(() => {});
      }
    });
    const unsubBcRef = subscribeReferencesSync(projectId, () => {
      void loadProjectReferences(projectId);
      scheduleResourceRefresh();
    });
    const unsubBcMentions = subscribeComposerMentions(projectId, (incoming) => {
      useUiStore.getState().queueComposerMentions(incoming);
    });
    const unsubBcReveal = subscribeResourceReveal(projectId, (msg) => {
      void navigateToWorkspaceResource({
        projectId: msg.projectId,
        path: msg.path,
        line: msg.line,
        endLine: msg.endLine,
        col: msg.col,
        kind: msg.kind,
        referenceId: msg.referenceId,
        standalone: false,
      });
    });
    const clearDrag = () => setGlobalResourceDragging(false);
    window.addEventListener("dragend", clearDrag);
    window.addEventListener("drop", clearDrag);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubFile();
      unsubRef();
      unsubLib();
      unsubProj();
      unsubBrand();
      unsubBcRef();
      unsubBcMentions();
      unsubBcReveal();
      window.removeEventListener("dragend", clearDrag);
      window.removeEventListener("drop", clearDrag);
    };
  }, [projectId, loadProjectResources, loadProjectReferences]);

  // Consume one-shot ?reveal= deep-link captured before Studio's URL state hook rewrites the hash
  useEffect(() => {
    if (!pendingReveal || !dockController) return;
    if (pendingReveal.projectId !== projectId) return;
    onConsumePendingReveal?.();
    void navigateToWorkspaceResource({
      projectId,
      path: pendingReveal.path,
      line: pendingReveal.line,
      endLine: pendingReveal.endLine,
      col: pendingReveal.col,
      standalone: false,
    });
  }, [pendingReveal, dockController, projectId, onConsumePendingReveal]);

  // Cross-window playhead sync from popped-out Script / Reference windows
  useEffect(() => {
    return subscribePlayheadSync(projectId, (time) => {
      usePlayerStore.getState().requestSeek(time);
    });
  }, [projectId]);

  // Auto-dispatch initial prompt after Home Make/Reference/Script creation
  useEffect(() => {
    if (!pendingInitialPrompt) return;
    if (!activeSessionId || useSessionStore.getState().projectId !== projectId) return;
    if (initialPromptFiredRef.current === `${projectId}:${pendingInitialPrompt}`) return;

    initialPromptFiredRef.current = `${projectId}:${pendingInitialPrompt}`;
    const promptToRun = pendingInitialPrompt;
    onConsumeInitialPrompt();
    if (useUiStore.getState().studioChatScope !== "project") {
      useUiStore.getState().setStudioChatScope("project");
    }
    void sendMessage(promptToRun, { mode: "send", includePendingEdits: false }).then((sent) => {
      if (sent) return;
      // Leave the brief in the composer so it can be sent again
      useComposerDraftStore
        .getState()
        .restore(composerDraftKey("project", projectId), { prompt: promptToRun, mentions: [] });
    });
  }, [pendingInitialPrompt, activeSessionId, projectId, onConsumeInitialPrompt, sendMessage]);

  // Responsive breakpoint transitions + keep floating windows clamped inside viewport
  useEffect(() => {
    clampAllFloatingRects(vp.width, vp.height);

    if (vp.isNarrow && !wasNarrowRef.current) {
      setLeftSidebarCollapsed(true);
    } else if (!vp.isNarrow && wasNarrowRef.current) {
      setLeftSidebarCollapsed(false);
    }
    wasNarrowRef.current = vp.isNarrow;
  }, [vp.width, vp.height, vp.isNarrow, clampAllFloatingRects, setLeftSidebarCollapsed]);

  // Initial mount collapse on narrow viewports
  useEffect(() => {
    if (window.innerWidth < 900) {
      setLeftSidebarCollapsed(true);
    }
  }, [setLeftSidebarCollapsed]);

  // Sync Studio's internal Dockview zones cleanly with Cut's layout & docked creative panel
  useEffect(() => {
    if (!dockController) return;
    const dockStore = useDockLayoutStore.getState();

    // On narrow/mobile viewports (< 900px), auto-hide Studio's internal left & right docks
    // when entering narrow mode so Preview + Timeline start at 100% width, while still
    // honoring explicit user actions (Export / View menu toggles) afterward.
    if (vp.isNarrow) {
      if (!narrowAutoHiddenRef.current) {
        narrowAutoHiddenRef.current = true;
        dockStore.setZoneVisible("left", false);
        dockStore.setZoneVisible("right", false);
        dockController.setGroupVisible("preview", true);
      }
      dockController.setGroupVisible("timeline", timelineVisible);
      return;
    }

    narrowAutoHiddenRef.current = false;
    dockController.setGroupVisible("preview", true);

    // Sync left dock (Compositions / Assets / Code / Catalog)
    dockStore.setZoneVisible("left", studioLeftDockVisible);

    // Sync bottom timeline visibility
    dockController.setGroupVisible("timeline", timelineVisible);

    // Smart right-dock separation: hide Studio's internal right dock while a docked Cut
    // creative panel occupies the right split slot so Preview stays spacious with zero overlap.
    const shouldHideStudioRight =
      rightCreativePanel !== null && creativePlacement === "docked";
    dockStore.setZoneVisible("right", shouldHideStudioRight ? false : studioRightDockVisible);
  }, [
    dockController,
    timelineVisible,
    studioLeftDockVisible,
    studioRightDockVisible,
    rightCreativePanel,
    creativePlacement,
    vp.isNarrow,
  ]);

  // On mobile (< 640px), Preview (min 360px) and a Studio side dock cannot sit side-by-side
  // without clipping off-screen. Give any opened side dock (e.g. Renders on Export) 100% width
  // by temporarily hiding Preview; WorkspaceHeader shows a one-tap "← Preview" return pill.
  useEffect(() => {
    if (!dockController || !vp.isMobile) return;
    const dockStore = useDockLayoutStore.getState();
    const hasLeft = [...dockVisiblePanels].some((id) => PANEL_DEFINITIONS[id]?.zone === "left");
    const hasRight = [...dockVisiblePanels].some((id) => PANEL_DEFINITIONS[id]?.zone === "right");
    const hasPreview = dockVisiblePanels.has("preview");

    if (hasLeft || hasRight) {
      if (hasLeft && hasRight) {
        const activeId = dockStore.activePanel;
        const activeZone = activeId ? PANEL_DEFINITIONS[activeId]?.zone : "right";
        dockStore.setZoneVisible(activeZone === "left" ? "right" : "left", false);
      }
      if (hasPreview) {
        dockController.setGroupVisible("preview", false);
      }
    } else if (!hasPreview) {
      dockController.setGroupVisible("preview", true);
    }
  }, [dockController, vp.isMobile, dockVisiblePanels]);

  // Global Ctrl+` shortcut for Terminal drawer (yield to open blocking modals & IME)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || isBlockingModalOpen()) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "`") {
        e.preventDefault();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleTerminal]);

  // Safe responsive docked widths guaranteeing >= 380px center canvas on desktop
  const maxDockedSide = Math.max(260, Math.floor(vp.width * 0.34));
  const leftWidthLimits: SizeLimits = { min: 260, max: Math.min(560, maxDockedSide) };
  const rightWidthLimits: SizeLimits = {
    min: 280,
    max: Math.min(560, Math.max(280, maxDockedSide)),
  };
  const effectiveLeftWidth = limitSize(leftSidebarWidth, leftWidthLimits);
  const effectiveRightWidth = limitSize(rightCreativeWidth, rightWidthLimits);

  const resizeLeft = (dx: number): number => {
    const step = stepSize(useUiStore.getState().leftSidebarWidth, dx, leftWidthLimits);
    if (step.applied !== 0) setLeftSidebarWidth(step.size);
    return step.applied;
  };
  const resizeRight = (dx: number): number => {
    const step = stepSize(useUiStore.getState().rightCreativeWidth, -dx, rightWidthLimits);
    if (step.applied !== 0) setRightCreativeWidth(step.size);
    return -step.applied;
  };

  const showChatDocked = !leftSidebarCollapsed && (chatPlacement === "docked" || vp.isNarrow);
  const showChatFloating = !leftSidebarCollapsed && chatPlacement === "floating" && !vp.isNarrow;

  const showCreativeDocked =
    rightCreativePanel !== null && (creativePlacement === "docked" || vp.isNarrow);
  const showCreativeFloating =
    rightCreativePanel !== null && creativePlacement === "floating" && !vp.isNarrow;

  const showTerminalDocked = terminalOpen && (terminalPlacement === "docked" || vp.isNarrow);
  const showTerminalFloating = terminalOpen && terminalPlacement === "floating" && !vp.isNarrow;

  const studioAppViewContext = useMemo<ActiveAppViewContext>(
    () => ({
      surface: "studio_workspace",
      activeProjectId: projectId,
      activeProjectName: project?.name ?? null,
    }),
    [projectId, project?.name],
  );

  const chatContent = (isFloating: boolean) => (
    <>
      <div
        data-testid="studio-chat-scope-switcher"
        className="px-2.5 py-1.5 flex items-center justify-between gap-1.5 shrink-0"
        style={{
          background: "var(--cut-surface2)",
          borderBottom: "1px solid var(--cut-border)",
        }}
      >
        <div
          role="tablist"
          aria-label={l("智能体对话作用域", "Agent conversation scope")}
          className="cut-segmented flex-1 min-w-0 grid grid-cols-2 items-center gap-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={studioChatScope === "project"}
            data-testid="studio-scope-tab-project"
            data-active={studioChatScope === "project" ? "true" : "false"}
            onClick={() => setStudioChatScope("project")}
            className="cut-segmented-item h-6 px-2 text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 min-w-0"
            style={{
              color:
                studioChatScope === "project"
                  ? "var(--cut-heading)"
                  : "var(--cut-text-secondary)",
            }}
          >
            <FilmSlate
              size={12}
              weight={studioChatScope === "project" ? "fill" : "regular"}
              className="shrink-0"
              style={
                studioChatScope === "project"
                  ? { color: "var(--cut-accent-green)" }
                  : undefined
              }
            />
            <span className="truncate">{l("当前项目", "Project")}</span>
            {isAgentRunning && (
              <span
                data-testid="studio-scope-project-busy-dot"
                className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                style={{ background: "var(--cut-accent-green)" }}
              />
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={studioChatScope === "app"}
            data-testid="studio-scope-tab-app"
            data-active={studioChatScope === "app" ? "true" : "false"}
            onClick={() => setStudioChatScope("app")}
            className="cut-segmented-item h-6 px-2 text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 min-w-0"
            style={{
              color:
                studioChatScope === "app"
                  ? "var(--cut-heading)"
                  : "var(--cut-text-secondary)",
            }}
          >
            <GlobeHemisphereWest
              size={12}
              weight={studioChatScope === "app" ? "fill" : "regular"}
              className="shrink-0"
              style={
                studioChatScope === "app"
                  ? { color: "var(--cut-accent-blue)" }
                  : undefined
              }
            />
            <span className="truncate">{l("全局统筹", "Global App")}</span>
            {(appActivity.isBusy || appActivity.needsApproval) && (
              <span
                data-testid="studio-scope-app-busy-badge"
                className="inline-flex items-center gap-1 text-[9.5px] cut-mono px-1 py-px rounded-full shrink-0"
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
        </div>

        <kbd
          className="cut-kbd hidden sm:inline-flex shrink-0"
          title={l("切换当前项目 / 全局统筹 (⌘J / Ctrl+J)", "Switch Project / Global App (⌘J / Ctrl+J)")}
        >
          <span>⌘</span>
          <span>J</span>
        </kbd>
      </div>

      <AgentControlsBar
        scope={studioChatScope}
        floating={isFloating}
        onFloat={() => setChatPlacement("floating")}
        onPopOut={() => openPopOutWindow("chat")}
      />
      <ConversationThread scope={studioChatScope} onOpenProject={onSelectProject} />
      <RichComposer
        scope={studioChatScope}
        appViewContext={studioChatScope === "app" ? studioAppViewContext : null}
      />
    </>
  );

  const renderCreativePanel = (panel: Exclude<RightCreativePanel, null>, isFloating: boolean) => {
    if (panel === "script") {
      return (
        <ScriptPanel
          projectId={projectId}
          embeddedInFloating={isFloating}
          onFloat={() => setCreativePlacement("floating")}
          onPopOut={() => openPopOutWindow("script")}
          onClose={() => setRightCreativePanel(null)}
        />
      );
    }
    if (panel === "brand_kit") {
      return (
        <BrandKitPanel
          projectId={projectId}
          embeddedInFloating={isFloating}
          onFloat={() => setCreativePlacement("floating")}
          onPopOut={() => openPopOutWindow("brand_kit")}
          onClose={() => setRightCreativePanel(null)}
        />
      );
    }
    return (
      <ReferencePanel
        projectId={projectId}
        embeddedInFloating={isFloating}
        onFloat={() => setCreativePlacement("floating")}
        onPopOut={() => openPopOutWindow("reference")}
        onClose={() => setRightCreativePanel(null)}
      />
    );
  };

  return (
    <div
      data-cut-workspace="true"
      data-compact-height={vp.isCompactHeight ? "true" : "false"}
      data-tiny-height={vp.isTinyHeight ? "true" : "false"}
      data-compact-width={vp.isCompactWidth ? "true" : "false"}
      data-narrow={vp.isNarrow ? "true" : "false"}
      data-mobile={vp.isMobile ? "true" : "false"}
      className="h-screen w-screen flex flex-col overflow-clip"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      {/* Global Drag Shield: prevents Studio's preview iframe from stealing pointer events */}
      {isDraggingLayout && (
        <div
          className="fixed inset-0 z-[100] select-none"
          style={{ cursor: dragCursor ?? "default" }}
          aria-hidden="true"
          onPointerMove={(e) => {
            // No button held means the drag is over, however it ended; never leave the page covered
            if (e.pointerType === "mouse" && e.buttons === 0) {
              useUiStore.getState().setDraggingLayout(false, null);
            }
          }}
        />
      )}

      <WorkspaceHeader
        project={project}
        projectId={projectId}
        studioHeaderState={studioHeaderState}
        onBackHome={onBackHome}
        onSelectProject={onSelectProject}
        onEditProject={() => setEditingProject(true)}
      />

      <div className="flex-1 min-h-0 flex overflow-clip relative">
        {/* Narrow viewport backdrop for docked drawer */}
        {vp.isNarrow && (!leftSidebarCollapsed || rightCreativePanel !== null) && (
          <div
            className="absolute inset-0 z-30 bg-black/50"
            onClick={() => {
              if (!leftSidebarCollapsed) setLeftSidebarCollapsed(true);
              if (rightCreativePanel) setRightCreativePanel(null);
            }}
            aria-hidden="true"
          />
        )}

        {/* Docked Left Agent Chat Column (or Overlay Drawer on < 900px) */}
        {showChatDocked && (
          <aside
            data-cut-web-ui="true"
            data-panel-dock="chat"
            className={
              vp.isNarrow
                ? "absolute inset-y-0 left-0 z-40 w-full max-w-[400px] flex flex-col min-h-0 shadow-2xl"
                : "flex flex-col min-h-0 shrink-0 relative"
            }
            style={{
              ...(vp.isNarrow ? {} : { width: `${effectiveLeftWidth}px` }),
              background: "var(--cut-surface)",
              borderRight: "1px solid var(--cut-border)",
            }}
          >
            {chatContent(false)}

            {!vp.isNarrow && (
              <ResizeSplitter
                orientation="vertical"
                testId="splitter-left-chat"
                onDelta={resizeLeft}
                onReset={() => setLeftSidebarWidth(360)}
                title={l("拖动调整智能体面板宽度 · 双击重置", "Drag to resize Agent panel · Double-click to reset")}
                className="top-0 bottom-0 -right-1"
              />
            )}
          </aside>
        )}

        {/* Center: Embedded HyperFrames Studio + Annotation Overlay + Docked Terminal Drawer.
            Use overflow-clip (not overflow-hidden) matching #root so Dockview's parked hidden
            .dv-render-overlay nodes can never make this shell programmatically scrollable via
            scrollIntoView() or focus(). */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-clip">
          <div ref={studioRootRef} className="flex-1 min-w-0 min-h-0 relative overflow-clip isolate">
            {/* Keep readOnlyPreview false so StudioAgentTools (studio_transform move/resize/rotate)
                are never silently no-opped, while native lockUserCanvasEdits safely locks manual
                user pointer/keyboard gestures during active AI turns or rehearsal previews. */}
            <StudioApp
              key={projectId}
              hideHeader
              readOnlyPreview={false}
              lockUserCanvasEdits={lockUserCanvasEdits}
              onHostHeaderStateChange={handleStudioHeaderState}
              extraAgentTools={extraAgentTools}
              compositionSizeHint={
                project && project.width > 0 && project.height > 0
                  ? { width: project.width, height: project.height }
                  : undefined
              }
              resourceExplorerMode="project"
              hostResources={projectResources}
              projectWritable={projectWritable}
              onOpenGlobalLibrary={() => useUiStore.getState().openLibraryStudio({ mode: "pick_asset" })}
              onSaveToGlobalLibrary={(relPath) => {
                void api
                  .saveProjectFileToLibrary({ projectId, projectPath: relPath })
                  .then(() => {
                    showNotice(l(`已存入全局资源库：${relPath}`, `Saved to Global Library: ${relPath}`));
                    return useLibraryStore.getState().notifyMutated("item_created");
                  })
                  .catch((err: unknown) => {
                    showNotice(
                      l("存入全局资源库失败：", "Could not save to Global Library: ") +
                        describeError(err),
                      true,
                    );
                  });
              }}
              onMentionResource={(item: ExplorerDragItem) => {
                if (useUiStore.getState().studioChatScope !== "project") {
                  useUiStore.getState().setStudioChatScope("project");
                }
                useUiStore.getState().queueComposerMentions([
                  {
                    id: `${item.kind}:${item.path}`,
                    trigger: "@",
                    kind: item.kind,
                    label: item.label || item.path,
                    value: item.path,
                    detail: item.mediaKind,
                    meta: {
                      ...(item.duration ? { duration: item.duration } : {}),
                      ...(item.width ? { width: item.width, height: item.height } : {}),
                    },
                  },
                ]);
                if (useUiStore.getState().leftSidebarCollapsed) {
                  useUiStore.getState().setLeftSidebarCollapsed(false);
                }
              }}
              onSetReference={(relPath) => {
                void linkProjectAssetsAsReferences(projectId, [relPath])
                  .then(() => setRightCreativePanel("reference"))
                  .catch((err: unknown) => {
                    showNotice(
                      l("设为参考视频失败：", "Could not set as reference: ") + describeError(err),
                      true,
                    );
                  });
              }}
            />
            <CanvasAnnotationOverlay projectId={projectId} studioRootRef={studioRootRef} />
            <AgentRehearsalOverlay studioRootRef={studioRootRef} />
          </div>

          {showTerminalDocked && (
            <TerminalDrawer
              projectId={projectId}
              onFloat={() => setTerminalPlacement("floating")}
              onPopOut={() => openPopOutWindow("terminal")}
            />
          )}
        </div>

        {/* Docked Right Creative Panel (true flex split pane, zero overlap with Studio preview) */}
        {showCreativeDocked && rightCreativePanel && (
          <aside
            data-cut-web-ui="true"
            data-panel-dock="creative"
            className={
              vp.isNarrow
                ? "absolute inset-y-0 right-0 z-40 w-full max-w-[380px] flex flex-col min-h-0 shadow-2xl"
                : "flex flex-col min-h-0 shrink-0 relative"
            }
            style={{
              ...(vp.isNarrow ? {} : { width: `${effectiveRightWidth}px` }),
              background: "var(--cut-surface)",
              borderLeft: "1px solid var(--cut-border)",
            }}
          >
            {!vp.isNarrow && (
              <ResizeSplitter
                orientation="vertical"
                testId="splitter-right-creative"
                onDelta={resizeRight}
                onReset={() => setRightCreativeWidth(360)}
                title={l("拖动调整创作面板宽度 · 双击重置", "Drag to resize creative panel · Double-click to reset")}
                className="top-0 bottom-0 -left-1"
              />
            )}
            {renderCreativePanel(rightCreativePanel, false)}
          </aside>
        )}

        {/* ── Detached Floating Windows (Desktop >= 900px) ─────────────────── */}
        {showChatFloating && (
          <FloatingPanelWindow
            panelId="chat"
            title={
              studioChatScope === "app"
                ? l("总制片智能体", "App Producer")
                : l("编码智能体", "Coding Agent")
            }
            icon={
              studioChatScope === "app" ? (
                <GlobeHemisphereWest size={14} weight="fill" style={{ color: "var(--cut-accent-blue)" }} />
              ) : (
                <Sparkle size={14} style={{ color: "var(--cut-accent-green)" }} />
              )
            }
            onDock={() => setChatPlacement("docked")}
            onPopOut={() => openPopOutWindow("chat")}
            onClose={() => setLeftSidebarCollapsed(true)}
          >
            {chatContent(true)}
          </FloatingPanelWindow>
        )}

        {showCreativeFloating && rightCreativePanel && (
          <FloatingPanelWindow
            panelId="creative"
            title={creativePanelMeta(rightCreativePanel, l).title}
            icon={creativePanelMeta(rightCreativePanel, l).icon}
            onDock={() => setCreativePlacement("docked")}
            onPopOut={() => openPopOutWindow(rightCreativePanel)}
            onClose={() => setRightCreativePanel(null)}
          >
            {renderCreativePanel(rightCreativePanel, true)}
          </FloatingPanelWindow>
        )}

        {showTerminalFloating && (
          <FloatingPanelWindow
            panelId="terminal"
            title={l("终端", "Terminal")}
            icon={<TerminalWindow size={14} style={{ color: "var(--cut-text-secondary)" }} />}
            onDock={() => setTerminalPlacement("docked")}
            onPopOut={() => openPopOutWindow("terminal")}
            onClose={() => setTerminalOpen(false)}
          >
            <TerminalDrawer projectId={projectId} floating />
          </FloatingPanelWindow>
        )}
      </div>

      {editingProject && project && (
        <EditProjectModal project={project} onClose={() => setEditingProject(false)} />
      )}

      {notice && (
        <div
          role={notice.isError ? "alert" : "status"}
          data-testid="workspace-notice"
          className="cut-popover fixed bottom-4 left-1/2 -translate-x-1/2 z-[90] max-w-[420px] px-3 py-2 rounded-lg text-[12px] flex items-start gap-2"
          style={{
            background: "var(--cut-surface)",
            border: `1px solid ${
              notice.isError ? "var(--cut-accent-red-border)" : "var(--cut-accent-green-border)"
            }`,
            color: notice.isError ? "var(--cut-accent-red)" : "var(--cut-text)",
          }}
        >
          <span className="min-w-0 break-words">{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={l("关闭提示", "Dismiss notice")}
            className="shrink-0 p-0.5 hover:opacity-80"
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );
}
