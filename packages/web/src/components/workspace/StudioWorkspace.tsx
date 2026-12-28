import { useEffect, useMemo, useRef, useState } from "react";
import {
  StudioApp,
  useDockLayoutStore,
  usePlayerStore,
  type StudioHostHeaderState,
} from "@cut/studio";
import {
  FilmStrip,
  Palette,
  Sparkle,
  TerminalWindow,
  TextAa,
} from "@phosphor-icons/react";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { useI18n } from "../../lib/i18n";
import { setWebMcpProjectId } from "../../lib/webmcpBridge";
import { subscribePlayheadSync } from "../../lib/windowSync";
import {
  buildExtraAgentToolsInput,
  useExtraAgentToolsStore,
} from "../../stores/extraAgentToolsStore";
import { useProjectStore } from "../../stores/projectStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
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
import type { StandalonePanelKind } from "./StandalonePanelView";
import { WorkspaceHeader } from "./WorkspaceHeader";

interface StudioWorkspaceProps {
  projectId: string;
  pendingInitialPrompt: string | null;
  onConsumeInitialPrompt: () => void;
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
  onBackHome,
  onSelectProject,
  onStudioHeaderStateChange,
}: StudioWorkspaceProps) {
  const { l } = useI18n();
  const { projects, loadProjects, loadSkills, loadProjectFiles } = useProjectStore();
  const {
    sessions,
    activeSessionId,
    loadAgentsStatus,
    openProjectWorkspace,
    closeProjectWorkspace,
    sendMessage,
  } = useSessionStore();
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
    isDraggingLayout,
    dragCursor,
    clampAllFloatingRects,
  } = useUiStore();

  const dockController = useDockLayoutStore((s) => s.controller);
  const vp = useViewportMetrics();

  const studioRootRef = useRef<HTMLDivElement | null>(null);
  const initialPromptFiredRef = useRef<string | null>(null);
  const wasNarrowRef = useRef(vp.isNarrow);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isAgentRunning = activeSession?.isRunning ?? false;
  const lockUserCanvasEdits = isAgentRunning || rehearsalQueueLength > 0;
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
    void openProjectWorkspace(projectId);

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
    void sendMessage(promptToRun, { mode: "send", includePendingEdits: false });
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

    // Sync left dock (Compositions / Assets / Code / Catalog)
    dockStore.setZoneVisible("left", studioLeftDockVisible);

    // Sync bottom timeline visibility
    dockController.setGroupVisible("timeline", timelineVisible);

    // Smart right-dock separation: hide Studio's internal right dock while a docked Cut
    // creative panel occupies the right split slot so Preview stays spacious with zero overlap.
    const shouldHideStudioRight =
      rightCreativePanel !== null && creativePlacement === "docked" && !vp.isNarrow;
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

  // Global Ctrl+` shortcut for Terminal drawer
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "`") {
        e.preventDefault();
        toggleTerminal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleTerminal]);

  // Safe responsive docked widths guaranteeing >= 380px center canvas on desktop
  const maxDockedSide = Math.max(260, Math.floor(vp.width * 0.34));
  const effectiveLeftWidth = Math.min(leftSidebarWidth, maxDockedSide);
  const effectiveRightWidth = Math.min(rightCreativeWidth, Math.max(280, maxDockedSide));

  const showChatDocked = !leftSidebarCollapsed && (chatPlacement === "docked" || vp.isNarrow);
  const showChatFloating = !leftSidebarCollapsed && chatPlacement === "floating" && !vp.isNarrow;

  const showCreativeDocked =
    rightCreativePanel !== null && (creativePlacement === "docked" || vp.isNarrow);
  const showCreativeFloating =
    rightCreativePanel !== null && creativePlacement === "floating" && !vp.isNarrow;

  const showTerminalDocked = terminalOpen && (terminalPlacement === "docked" || vp.isNarrow);
  const showTerminalFloating = terminalOpen && terminalPlacement === "floating" && !vp.isNarrow;

  const chatContent = (isFloating: boolean) => (
    <>
      <AgentControlsBar
        floating={isFloating}
        onFloat={() => setChatPlacement("floating")}
        onPopOut={() => openPopOutWindow("chat")}
      />
      <ConversationThread />
      <RichComposer />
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
        />
      )}

      <WorkspaceHeader
        project={project}
        projectId={projectId}
        studioHeaderState={studioHeaderState}
        onBackHome={onBackHome}
        onSelectProject={onSelectProject}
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
                onDelta={(dx) => setLeftSidebarWidth(useUiStore.getState().leftSidebarWidth + dx)}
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
          <div ref={studioRootRef} className="flex-1 min-w-0 min-h-0 relative overflow-clip">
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
                onDelta={(dx) =>
                  setRightCreativeWidth(useUiStore.getState().rightCreativeWidth - dx)
                }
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
            title={l("编码智能体", "Coding Agent")}
            icon={<Sparkle size={14} style={{ color: "var(--cut-accent-green)" }} />}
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
    </div>
  );
}
