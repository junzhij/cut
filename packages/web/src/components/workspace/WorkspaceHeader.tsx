import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ProjectRecord } from "@cut/shared";
import {
  getPanelTitle,
  PANEL_DEFINITIONS,
  useDockLayoutStore,
  type PanelId,
  type StudioHostHeaderState,
} from "@cut/studio";
import {
  ArrowCounterClockwise,
  ArrowLeft,
  Books,
  Camera,
  CaretDown,
  Check,
  Command,
  Export,
  FilmStrip,
  Gear,
  Layout,
  Moon,
  Palette,
  PencilSimple,
  SidebarSimple,
  SlidersHorizontal,
  SpinnerGap,
  Sun,
  Storefront,
  Swatches,
  TerminalWindow,
  TextAa,
} from "@phosphor-icons/react";
import { isBlockingModalOpen } from "../../hooks/useModalFocusTrap";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import {
  handleTitlebarDoubleClick,
  useIsDesktop,
  useTrafficLightInsetPx,
} from "../../lib/desktopBridge";
import { localizeProjectSource, useI18n } from "../../lib/i18n";
import { persistSettingsPreferences } from "../../lib/settingsSync";
import { getWebMcpBridgeSnapshot, subscribeWebMcpBridge } from "../../lib/webmcpBridge";
import { useAppAgentActivity } from "../../stores/appSessionStore";
import { useAuthStore } from "../../stores/authStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore, type WorkspacePreset } from "../../stores/uiStore";
import { LocaleToggle } from "../common/LocaleToggle";
import { WorkstationStatusPill } from "../desktop/WorkstationStatusPill";

interface WorkspaceHeaderProps {
  project: ProjectRecord | null;
  projectId: string;
  studioHeaderState?: StudioHostHeaderState | null;
  onBackHome: () => void;
  onSelectProject: (projectId: string) => void;
  onEditProject: () => void;
}

function PresetSchematic({ id, active }: { id: WorkspacePreset; active: boolean }) {
  const accent = active ? "var(--cut-accent-green)" : "var(--cut-text-tertiary)";
  const muted = active ? "var(--cut-accent-green-border)" : "var(--cut-border-light)";
  return (
    <svg
      width="22"
      height="16"
      viewBox="0 0 22 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0 mt-0.5"
    >
      <rect x="0.75" y="0.75" width="20.5" height="14.5" rx="2.25" stroke={muted} strokeWidth="1" />
      {id === "studio" && (
        <>
          <rect x="2.5" y="2.5" width="4" height="11" rx="0.8" fill={accent} fillOpacity="0.6" />
          <rect x="7.5" y="2.5" width="7" height="6.5" rx="0.8" fill={accent} />
          <rect x="15.5" y="2.5" width="4" height="6.5" rx="0.8" fill={accent} fillOpacity="0.45" />
          <rect x="7.5" y="10" width="12" height="3.5" rx="0.8" fill={accent} fillOpacity="0.45" />
        </>
      )}
      {id === "agent_preview" && (
        <>
          <rect x="2.5" y="2.5" width="5" height="11" rx="0.8" fill={accent} fillOpacity="0.6" />
          <rect x="8.5" y="2.5" width="11" height="7" rx="0.8" fill={accent} />
          <rect x="8.5" y="10.5" width="11" height="3" rx="0.8" fill={accent} fillOpacity="0.45" />
        </>
      )}
      {id === "canvas_focus" && (
        <>
          <rect x="2.5" y="2.5" width="17" height="7.5" rx="0.8" fill={accent} />
          <rect x="2.5" y="11" width="17" height="2.5" rx="0.8" fill={accent} fillOpacity="0.45" />
        </>
      )}
      {id === "clean_preview" && (
        <rect x="2.5" y="2.5" width="17" height="11" rx="1" fill={accent} />
      )}
    </svg>
  );
}

export function WorkspaceHeader({
  project,
  projectId,
  studioHeaderState = null,
  onBackHome,
  onSelectProject,
  onEditProject,
}: WorkspaceHeaderProps) {
  const { locale, l } = useI18n();
  const authenticated = useAuthStore((s) => s.status?.authenticated ?? false);
  const { projects } = useProjectStore();
  const { sessions, activeSessionId, mcpStatus } = usePicked(useSessionStore, "sessions", "activeSessionId", "mcpStatus");
  const appActivity = useAppAgentActivity();
  const isDesktop = useIsDesktop();
  const trafficLightInsetPx = useTrafficLightInsetPx();
  const {
    theme,
    toggleTheme,
    leftSidebarCollapsed,
    setLeftSidebarCollapsed,
    rightCreativePanel,
    setRightCreativePanel,
    creativePlacement,
    toggleRightCreativePanel,
    terminalOpen,
    toggleTerminal,
    setSettingsOpen,
    setCommandPaletteOpen,
    openBrandKitStudio,
    openLibraryStudio,
    setTemplateMarketOpen,
    timelineVisible,
    setTimelineVisible,
    studioLeftDockVisible,
    setStudioLeftDockVisible,
    studioRightDockVisible,
    setStudioRightDockVisible,
    workspacePreset,
    applyWorkspacePreset,
    resetWorkspaceLayout,
  } = useUiStore();

  const presetOptions: Array<{ id: WorkspacePreset; label: string; desc: string }> = [
    {
      id: "studio",
      label: l("均衡工作台", "Studio Balanced"),
      desc: l("智能体 + 完整工作台停靠栏与时间轴", "Agent + full Studio docks & timeline"),
    },
    {
      id: "agent_preview",
      label: l("智能体 + 预览", "Agent + Preview"),
      desc: l("隐藏 Studio 两侧栏以获得更宽画布", "Hide Studio side docks for wider canvas"),
    },
    {
      id: "canvas_focus",
      label: l("专注画布", "Focus Canvas"),
      desc: l("仅保留预览画布与时间轴", "Preview + timeline only"),
    },
    {
      id: "clean_preview",
      label: l("纯净预览", "Clean Preview"),
      desc: l("隐藏底部时间轴与所有侧栏", "Hide bottom timeline & side panels"),
    },
  ];

  const handleToggleInspector = () => {
    if (!studioHeaderState) return;
    if (studioHeaderState.inspectorActive) {
      setStudioRightDockVisible(false);
      studioHeaderState.toggleInspector();
      return;
    }
    if (rightCreativePanel !== null && creativePlacement === "docked") {
      setRightCreativePanel(null);
    }
    setStudioRightDockVisible(true);
    studioHeaderState.toggleInspector();
  };

  const handleTriggerExport = () => {
    if (!studioHeaderState || studioHeaderState.isRendering) return;
    if (rightCreativePanel !== null && creativePlacement === "docked") {
      setRightCreativePanel(null);
    }
    setStudioRightDockVisible(true);
    studioHeaderState.triggerExport();
  };

  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLDivElement | null>(null);
  const vp = useViewportMetrics();
  const dockPanels = useDockLayoutStore((s) => s.panels);
  const dockOpenPanels = useDockLayoutStore((s) => s.openPanels);
  const dockVisiblePanels = useDockLayoutStore((s) => s.visiblePanels);
  const toggleDockPanel = useDockLayoutStore((s) => s.togglePanel);

  const actualLeftDockVisible = [...dockVisiblePanels].some(
    (id) => PANEL_DEFINITIONS[id]?.zone === "left",
  );
  const actualRightDockVisible = [...dockVisiblePanels].some(
    (id) => PANEL_DEFINITIONS[id]?.zone === "right",
  );
  const mobileSideDockActive =
    vp.isMobile &&
    !dockVisiblePanels.has("preview") &&
    (actualLeftDockVisible || actualRightDockVisible);

  const restoreMobilePreview = () => {
    const dockStore = useDockLayoutStore.getState();
    dockStore.setZoneVisible("left", false);
    dockStore.setZoneVisible("right", false);
    dockStore.controller?.setGroupVisible("preview", true);
  };

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isBlockingModalOpen()) setViewMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  const webmcp = useSyncExternalStore(subscribeWebMcpBridge, getWebMcpBridgeSnapshot);
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isRunning = activeSession?.isRunning ?? false;

  const isBrowserMcp =
    (webmcp.connected && webmcp.registeredTools.length > 0) || mcpStatus?.mode === "browser";

  return (
    <header
      data-cut-web-ui="true"
      data-desktop-inset={trafficLightInsetPx > 0 ? "true" : "false"}
      onDoubleClick={handleTitlebarDoubleClick}
      className={`h-10 px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0 ${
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
      {/* Left: Back + Sidebar Toggle + Project Switcher */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
        <button
          type="button"
          onClick={onBackHome}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
          title={l("返回首页", "Back to Home")}
        >
          <ArrowLeft size={13} />
          <span className="hidden sm:inline cut-header-compact-label">{l("项目", "Projects")}</span>
        </button>

        <span className="h-3.5 w-px shrink-0" style={{ background: "var(--cut-border)" }} />

        <button
          type="button"
          data-testid="workspace-toggle-sidebar-btn"
          onClick={() => setLeftSidebarCollapsed(!leftSidebarCollapsed)}
          className="cut-btn-ghost relative h-7 w-7 inline-flex items-center justify-center shrink-0"
          style={
            !leftSidebarCollapsed
              ? {
                  background: "var(--cut-surface2)",
                  color: "var(--cut-heading)",
                }
              : undefined
          }
          title={
            leftSidebarCollapsed
              ? l("展开 AI 智能体侧栏 (⌘J 切换总制片)", "Show Agent Sidebar (⌘J for App Producer)")
              : l("收起 AI 智能体侧栏", "Collapse Agent Sidebar")
          }
          aria-label={l("切换智能体侧栏", "Toggle agent sidebar")}
        >
          <SidebarSimple size={14} weight={leftSidebarCollapsed ? "regular" : "fill"} />
          {leftSidebarCollapsed && (appActivity.isBusy || appActivity.needsApproval) && (
            <span
              data-testid="workspace-collapsed-app-busy-dot"
              className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full cut-pulse-dot"
              style={{
                background: appActivity.needsApproval
                  ? "var(--cut-accent-amber)"
                  : "var(--cut-accent-green)",
              }}
            />
          )}
        </button>

        <div className="flex items-center gap-2 min-w-0 flex-1">
          {mobileSideDockActive ? (
            <button
              type="button"
              data-testid="mobile-back-to-preview"
              onClick={restoreMobilePreview}
              className="h-7 px-2 rounded-md text-[11.5px] font-medium inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
              style={{
                background: "var(--cut-accent-green-light)",
                border: "1px solid var(--cut-accent-green-border)",
                color: "var(--cut-accent-green)",
              }}
              title={l("返回全宽画布预览", "Return to full-width canvas preview")}
            >
              <ArrowLeft size={12} />
              <span>{l("返回预览", "Preview")}</span>
            </button>
          ) : projects.length > 1 ? (
            <div className="cut-select-wrap max-w-[140px] sm:max-w-[210px] min-w-[76px]">
              <select
                aria-label={l("切换项目", "Switch project")}
                value={projectId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (nextId && nextId !== projectId) {
                    onSelectProject(nextId);
                  }
                }}
                className="cut-input cut-select h-7 pl-2 text-[12px] font-semibold w-full truncate"
                style={{ color: "var(--cut-heading)" }}
              >
                {!projects.some((p) => p.id === projectId) && (
                  <option value={projectId}>{project?.name ?? projectId}</option>
                )}
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <CaretDown size={10} className="cut-select-caret" />
            </div>
          ) : (
            <span
              className="text-[12px] sm:text-[12.5px] font-semibold truncate min-w-0"
              style={{ color: "var(--cut-heading)" }}
              title={project?.name ?? projectId}
            >
              {project?.name ?? projectId}
            </span>
          )}

          {project && (
            <>
              <button
                type="button"
                data-testid="workspace-edit-project-btn"
                onClick={onEditProject}
                className="cut-btn-ghost h-7 w-7 hidden sm:inline-flex items-center justify-center shrink-0"
                title={l("编辑项目信息", "Edit project details")}
                aria-label={l("编辑项目信息", "Edit project details")}
              >
                <PencilSimple size={13} />
              </button>
              <span
                className="hidden 2xl:inline-block text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {localizeProjectSource(project.source, locale)}
              </span>
              <span
                className="hidden 2xl:inline-block text-[10.5px] cut-mono shrink-0"
                style={{ color: "var(--cut-text-tertiary)" }}
              >
                {project.width}×{project.height} · {project.fps}fps
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right: Status Pills + Creative Panels + View Menu + Drawer Controls */}
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 cut-header-compact-gap">
        {isDesktop && <WorkstationStatusPill compact />}

        {!timelineVisible && (
          <button
            type="button"
            onClick={() => setTimelineVisible(true)}
            className="h-6 px-2 rounded text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
            style={{
              background: "var(--cut-accent-blue-light)",
              border: "1px solid var(--cut-accent-blue-border)",
              color: "var(--cut-accent-blue)",
            }}
            title={l("恢复底部时间轴", "Restore bottom timeline")}
          >
            <span className="hidden sm:inline">{l("显示时间轴", "Show Timeline")}</span>
            <span className="sm:hidden">{l("轴", "TL")}</span>
          </button>
        )}

        {isRunning && (
          <div
            className="inline-flex items-center gap-1.5 h-6 px-2 rounded text-[11px] cut-mono whitespace-nowrap"
            style={{
              background: "var(--cut-accent-green-light)",
              border: "1px solid var(--cut-accent-green-border)",
              color: "var(--cut-accent-green)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full cut-pulse-dot"
              style={{ background: "var(--cut-accent-green)" }}
            />
            <span className="hidden sm:inline">{l("执行中", "Running")}</span>
          </div>
        )}

        {/* Live MCP Status Pill */}
        <div
          data-testid="mcp-status-pill"
          className="hidden sm:inline-flex items-center gap-1.5 h-6 px-2 rounded text-[11px] cut-mono whitespace-nowrap"
          title={
            isBrowserMcp
              ? l(
                  `浏览器 WebMCP 实时桥接已连接（${webmcp.registeredTools.length || 12} 项工具）`,
                  `WebMCP browser bridge active (${webmcp.registeredTools.length || 12} tools)`,
                )
              : l("无头离线 SDK 回退模式已就绪", "Headless offline SDK fallback ready")
          }
          style={{
            background: isBrowserMcp
              ? "var(--cut-accent-green-light)"
              : "var(--cut-accent-amber-light)",
            border: `1px solid ${
              isBrowserMcp ? "var(--cut-accent-green-border)" : "var(--cut-accent-amber-border)"
            }`,
            color: isBrowserMcp ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              background: isBrowserMcp ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
            }}
          />
          <span className={trafficLightInsetPx > 0 ? "hidden min-[1361px]:inline" : "hidden lg:inline"}>
            {isBrowserMcp ? l("MCP：实时画布", "MCP: Browser") : l("MCP：无头回退", "MCP: Headless")}
          </span>
          <span className={trafficLightInsetPx > 0 ? "min-[1361px]:hidden" : "lg:hidden"}>
            {isBrowserMcp ? "MCP" : l("离线", "Headless")}
          </span>
        </div>

        {/* Phase 4 Creative Panels Segmented Switcher */}
        <div className="cut-segmented inline-flex items-center shrink-0">
          {(
            [
              { id: "script", label: l("脚本", "Script"), icon: TextAa },
              { id: "brand_kit", label: l("品牌", "Brand"), icon: Palette },
              { id: "reference", label: l("参考", "Ref"), icon: FilmStrip },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = rightCreativePanel === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-creative-tab={item.id}
                data-active={active ? "true" : "false"}
                onClick={() => toggleRightCreativePanel(item.id)}
                title={l(`${item.label}面板`, `${item.label} panel`)}
                className="cut-segmented-item h-6 px-1.5 sm:px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
                style={{
                  color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                  fontWeight: active ? 600 : 400,
                }}
              >
                <Icon size={12} weight={active ? "fill" : "regular"} />
                <span className="hidden xl:inline cut-header-compact-label">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Unified Studio NLE Controls (bridged from StudioApp hideHeader) */}
        {studioHeaderState && (
          <>
            <span
              className="hidden sm:inline-block h-3.5 w-px shrink-0"
              style={{ background: "var(--cut-border)" }}
            />

            <div className="cut-segmented hidden sm:inline-flex items-center shrink-0">
              <a
                href={studioHeaderState.captureFrameHref}
                download={studioHeaderState.captureFrameFilename}
                data-testid="header-capture"
                aria-label={
                  studioHeaderState.capturing
                    ? l("正在截取当前帧", "Capturing frame")
                    : l("截取当前帧", "Capture current frame")
                }
                aria-disabled={studioHeaderState.capturing || undefined}
                title={
                  studioHeaderState.capturing
                    ? l("正在截帧…", "Capturing frame…")
                    : l("截取当前画面帧 (PNG)", "Capture current frame (PNG)")
                }
                onFocus={studioHeaderState.prepareCaptureFrame}
                onPointerDown={studioHeaderState.prepareCaptureFrame}
                onClick={(e) => {
                  if (studioHeaderState.capturing) {
                    e.preventDefault();
                    return;
                  }
                  studioHeaderState.triggerCaptureFrame(e);
                }}
                className="cut-segmented-item h-6 px-1.5 sm:px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap hover:opacity-90"
                style={{
                  color: studioHeaderState.capturing
                    ? "var(--cut-text-tertiary)"
                    : "var(--cut-text-secondary)",
                  cursor: studioHeaderState.capturing ? "default" : "pointer",
                }}
              >
                {studioHeaderState.capturing ? (
                  <SpinnerGap size={12} className="animate-spin" />
                ) : (
                  <Camera size={12} />
                )}
                <span className="hidden xl:inline cut-header-compact-label">
                  {studioHeaderState.capturing ? l("截帧中…", "Capturing…") : l("截帧", "Capture")}
                </span>
              </a>

              <button
                type="button"
                data-testid="header-inspector"
                aria-label={l("属性检查器", "Inspector")}
                aria-pressed={studioHeaderState.inspectorActive}
                title={
                  studioHeaderState.inspectorActive
                    ? l("收起属性检查器", "Hide Studio Inspector")
                    : l("打开属性检查器", "Show Studio Inspector")
                }
                onClick={handleToggleInspector}
                className="cut-segmented-item h-6 px-1.5 sm:px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
                style={{
                  background: studioHeaderState.inspectorActive
                    ? "var(--cut-accent-green-light)"
                    : "transparent",
                  color: studioHeaderState.inspectorActive
                    ? "var(--cut-accent-green)"
                    : "var(--cut-text-secondary)",
                  fontWeight: studioHeaderState.inspectorActive ? 600 : 400,
                }}
              >
                <SlidersHorizontal
                  size={12}
                  weight={studioHeaderState.inspectorActive ? "fill" : "regular"}
                />
                <span className="hidden xl:inline cut-header-compact-label">{l("属性", "Inspector")}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="header-export"
              disabled={studioHeaderState.isRendering}
              onClick={handleTriggerExport}
              title={
                studioHeaderState.ffmpegMissing
                  ? l("尚未安装 FFmpeg，将打开渲染面板查看指引。", "FFmpeg is not installed. Opens the Renders panel.")
                  : studioHeaderState.isRendering
                    ? l("当前已有渲染任务正在运行", "A render is already in progress")
                    : l("渲染并导出当前视频合成", "Render and export this composition")
              }
              className="cut-btn-primary h-7 px-2 sm:px-2.5 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-60"
            >
              {studioHeaderState.isRendering ? (
                <SpinnerGap size={12} className="animate-spin" />
              ) : (
                <Export size={12} weight="bold" />
              )}
              <span className="hidden sm:inline">
                {studioHeaderState.isRendering ? l("渲染中…", "Rendering…") : l("导出", "Export")}
              </span>
            </button>
          </>
        )}

        <span
          className="hidden sm:inline-block h-3.5 w-px shrink-0"
          style={{ background: "var(--cut-border)" }}
        />

        {/* View / Layout Preset Menu */}
        <div ref={viewMenuRef} className="relative shrink-0">
          <button
            type="button"
            data-testid="view-layout-trigger"
            onClick={() => setViewMenuOpen((v) => !v)}
            className="h-7 px-1.5 sm:px-2 rounded-md text-[11.5px] inline-flex items-center gap-1 whitespace-nowrap transition-colors"
            title={l("工作区布局预设与面板显示", "Workspace view presets & panel visibility")}
            aria-label={l("视图布局菜单", "View layout menu")}
            style={{
              background: viewMenuOpen ? "var(--cut-surface2)" : "transparent",
              border: `1px solid ${viewMenuOpen ? "var(--cut-border-light)" : "transparent"}`,
              color: viewMenuOpen ? "var(--cut-heading)" : "var(--cut-text-secondary)",
            }}
          >
            <Layout size={14} />
            <span className="hidden md:inline cut-header-compact-label">{l("视图", "View")}</span>
          </button>

          {viewMenuOpen && (
            <div
              className="cut-popover absolute right-0 top-9 z-50 w-[280px] max-h-[calc(100vh-52px)] overflow-y-auto cut-scroll rounded-xl p-2 space-y-2"
            >
              <div className="space-y-0.5">
                <div
                  className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider cut-mono"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("布局预设", "Layout Presets")}
                </div>
                {presetOptions.map((preset) => {
                  const active = workspacePreset === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        applyWorkspacePreset(preset.id);
                        setViewMenuOpen(false);
                      }}
                      className="w-full text-left px-2 py-1.5 rounded-lg flex items-start justify-between gap-2 transition-colors hover:opacity-95"
                      style={{
                        background: active ? "var(--cut-surface2)" : "transparent",
                      }}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <PresetSchematic id={preset.id} active={active} />
                        <div className="min-w-0">
                          <div
                            className="text-[11.5px] font-medium"
                            style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                          >
                            {preset.label}
                          </div>
                          <div
                            className="text-[10.5px] leading-snug"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            {preset.desc}
                          </div>
                        </div>
                      </div>
                      {active && (
                        <Check
                          size={12}
                          className="shrink-0 mt-0.5"
                          style={{ color: "var(--cut-accent-green)" }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="h-px" style={{ background: "var(--cut-border)" }} />

              <div className="space-y-0.5">
                <div
                  className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider cut-mono"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("工作区区域", "Visible Zones")}
                </div>
                {(
                  [
                    {
                      label: l("智能体对话", "Agent Chat"),
                      checked: !leftSidebarCollapsed,
                      toggle: () => setLeftSidebarCollapsed(!leftSidebarCollapsed),
                    },
                    {
                      label: l("底部时间轴", "Bottom Timeline"),
                      checked: timelineVisible,
                      toggle: () => setTimelineVisible(!timelineVisible),
                    },
                    {
                      label: l("Studio 左侧栏（文件/素材）", "Studio Files (Left)"),
                      checked: vp.isNarrow ? actualLeftDockVisible : studioLeftDockVisible,
                      toggle: () => {
                        if (vp.isNarrow) {
                          const next = !actualLeftDockVisible;
                          const dockStore = useDockLayoutStore.getState();
                          if (next && vp.isMobile) dockStore.setZoneVisible("right", false);
                          dockStore.setZoneVisible("left", next);
                          if (!next && vp.isMobile) dockStore.controller?.setGroupVisible("preview", true);
                        } else {
                          setStudioLeftDockVisible(!studioLeftDockVisible);
                        }
                      },
                    },
                    {
                      label: l("Studio 右侧栏（属性/图层）", "Studio Inspector (Right)"),
                      checked: vp.isNarrow ? actualRightDockVisible : studioRightDockVisible,
                      toggle: () => {
                        if (vp.isNarrow) {
                          const next = !actualRightDockVisible;
                          const dockStore = useDockLayoutStore.getState();
                          if (next && vp.isMobile) dockStore.setZoneVisible("left", false);
                          dockStore.setZoneVisible("right", next);
                          if (!next && vp.isMobile) dockStore.controller?.setGroupVisible("preview", true);
                        } else {
                          setStudioRightDockVisible(!studioRightDockVisible);
                        }
                      },
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={item.toggle}
                    className="w-full text-left px-2 py-1.5 rounded-md flex items-center justify-between text-[11.5px] hover:opacity-90"
                    style={{
                      color: item.checked ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                    }}
                  >
                    <span>{item.label}</span>
                    <span
                      className="w-3.5 h-3.5 rounded flex items-center justify-center"
                      style={{
                        background: item.checked
                          ? "var(--cut-accent-green-light)"
                          : "var(--cut-bg)",
                        border: `1px solid ${
                          item.checked ? "var(--cut-accent-green-border)" : "var(--cut-border)"
                        }`,
                        color: "var(--cut-accent-green)",
                      }}
                    >
                      {item.checked && <Check size={10} weight="bold" />}
                    </span>
                  </button>
                ))}
              </div>

              {dockPanels.length > 0 && (
                <>
                  <div className="h-px" style={{ background: "var(--cut-border)" }} />

                  <div className="space-y-1">
                    <div
                      className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {l("工作台子面板", "Studio Panels")}
                    </div>
                    <div className="grid grid-cols-2 gap-0.5">
                      {dockPanels.map((id: PanelId) => {
                        const isOpen = dockOpenPanels.has(id);
                        return (
                          <button
                            key={id}
                            type="button"
                            data-testid={`dock-panel-toggle-${id}`}
                            aria-pressed={isOpen}
                            onClick={() => toggleDockPanel(id)}
                            className="text-left px-2 py-1 rounded-md flex items-center justify-between gap-1 text-[11px] hover:opacity-90"
                            style={{
                              background: isOpen ? "var(--cut-surface2)" : "transparent",
                              color: isOpen ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                            }}
                          >
                            <span className="truncate">{getPanelTitle(id, locale)}</span>
                            {isOpen && (
                              <Check
                                size={10}
                                weight="bold"
                                className="shrink-0"
                                style={{ color: "var(--cut-accent-green)" }}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              <div className="h-px" style={{ background: "var(--cut-border)" }} />

              <div className="sm:hidden space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    openLibraryStudio();
                    setViewMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                  style={{ color: "var(--cut-text)" }}
                >
                  <Books size={13} style={{ color: "var(--cut-accent-amber)" }} />
                  {l("全局资源库", "Global Library")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTemplateMarketOpen(true);
                    setViewMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                  style={{ color: "var(--cut-text)" }}
                >
                  <Storefront size={13} style={{ color: "var(--cut-accent-green)" }} />
                  {l("模板市场", "Template Market")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    openBrandKitStudio();
                    setViewMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                  style={{ color: "var(--cut-text)" }}
                >
                  <Swatches size={13} style={{ color: "var(--cut-accent-purple)" }} />
                  {l("全局品牌库", "Brand Library")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleTerminal();
                    setViewMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                  style={{ color: "var(--cut-text)" }}
                >
                  <TerminalWindow size={13} />
                  {l("内置终端", "Web Terminal")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsOpen(true);
                    setViewMenuOpen(false);
                  }}
                  className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                  style={{ color: "var(--cut-text)" }}
                >
                  <Gear size={13} />
                  {l("工作台设置", "Studio Settings")}
                </button>
                <div className="h-px my-1" style={{ background: "var(--cut-border)" }} />
              </div>

              <button
                type="button"
                onClick={() => {
                  resetWorkspaceLayout();
                  useDockLayoutStore.getState().resetLayout();
                  setViewMenuOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 rounded-md flex items-center gap-1.5 text-[11.5px] hover:opacity-90"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                <ArrowCounterClockwise size={13} />
                {l("重置所有布局", "Reset All Layouts")}
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          data-testid="workspace-global-library-btn"
          onClick={() => openLibraryStudio()}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          title={l("全局资源库管理台", "Global Asset Library Studio")}
          aria-label={l("打开全局资源库管理台", "Open Global Asset Library Studio")}
        >
          <Books size={14} style={{ color: "var(--cut-accent-amber)" }} />
          <span className="hidden 2xl:inline">{l("资源库", "Library")}</span>
        </button>

        <button
          type="button"
          data-testid="workspace-template-market-btn"
          onClick={() => setTemplateMarketOpen(true)}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          title={l("模板市场", "Template Market")}
          aria-label={l("打开模板市场", "Open Template Market")}
        >
          <Storefront size={14} style={{ color: "var(--cut-accent-green)" }} />
          <span className="hidden 2xl:inline">{l("模板", "Templates")}</span>
        </button>

        <button
          type="button"
          data-testid="workspace-brand-library-btn"
          onClick={() => openBrandKitStudio()}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          title={l("全局品牌库工作坊", "Global Brand Kit Studio")}
          aria-label={l("打开全局品牌库工作坊", "Open Global Brand Kit Studio")}
        >
          <Swatches size={14} style={{ color: "var(--cut-accent-purple)" }} />
          <span className="hidden 2xl:inline">{l("品牌库", "Brands")}</span>
        </button>

        <button
          type="button"
          data-testid="command-palette-trigger"
          onClick={() => setCommandPaletteOpen(true)}
          className="cut-btn-ghost h-7 w-7 hidden md:inline-flex items-center justify-center shrink-0"
          title={l("快捷指令面板 (⌘K / Ctrl+K)", "Command Palette (⌘K / Ctrl+K)")}
          aria-label={l("打开快捷指令面板", "Open command palette")}
        >
          <Command size={13} />
        </button>

        <button
          type="button"
          onClick={toggleTerminal}
          className="h-7 px-1.5 sm:px-2 rounded-md text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          title={l("切换内置 Web 终端 (Ctrl+`)", "Toggle Web PTY Terminal (Ctrl+`)")}
          style={{
            background: terminalOpen ? "var(--cut-surface2)" : "transparent",
            border: `1px solid ${terminalOpen ? "var(--cut-border-light)" : "transparent"}`,
            color: terminalOpen ? "var(--cut-heading)" : "var(--cut-text-secondary)",
          }}
        >
          <TerminalWindow size={14} />
          <span className="hidden 2xl:inline">{l("终端", "Terminal")}</span>
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] hidden sm:inline-flex items-center gap-1.5 whitespace-nowrap"
          title={l("工作台设置", "Settings")}
        >
          <Gear size={14} />
          <span className="hidden 2xl:inline">{l("设置", "Settings")}</span>
        </button>

        <LocaleToggle compact />

        <button
          type="button"
          onClick={() => {
            const nextTheme = theme === "dark" ? "paper" : "dark";
            toggleTheme();
            if (authenticated) {
              void persistSettingsPreferences({ theme: nextTheme });
            }
          }}
          className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
          title={
            theme === "dark"
              ? l("切换为暖白纸张主题", "Switch to Warm Paper theme")
              : l("切换为黑曜石深色主题", "Switch to Dark Studio theme")
          }
          aria-label={l("切换主题", "Toggle theme")}
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </div>
    </header>
  );
}
