import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ProjectRecord } from "@cut/shared";
import {
  getPanelTitle,
  useDockLayoutStore,
  type PanelId,
  type StudioHostHeaderState,
} from "@cut/studio";
import {
  ArrowCounterClockwise,
  ArrowLeft,
  Camera,
  Check,
  Command,
  Export,
  FilmStrip,
  Gear,
  Layout,
  Moon,
  Palette,
  SidebarSimple,
  SlidersHorizontal,
  SpinnerGap,
  Sun,
  TerminalWindow,
  TextAa,
} from "@phosphor-icons/react";
import { localizeProjectSource, useI18n } from "../../lib/i18n";
import { getWebMcpBridgeSnapshot, subscribeWebMcpBridge } from "../../lib/webmcpBridge";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore, type WorkspacePreset } from "../../stores/uiStore";
import { LocaleToggle } from "../common/LocaleToggle";

interface WorkspaceHeaderProps {
  project: ProjectRecord | null;
  projectId: string;
  studioHeaderState?: StudioHostHeaderState | null;
  onBackHome: () => void;
  onSelectProject: (projectId: string) => void;
}

export function WorkspaceHeader({
  project,
  projectId,
  studioHeaderState = null,
  onBackHome,
  onSelectProject,
}: WorkspaceHeaderProps) {
  const { locale, l } = useI18n();
  const { projects } = useProjectStore();
  const { sessions, activeSessionId, mcpStatus } = useSessionStore();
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
  const dockPanels = useDockLayoutStore((s) => s.panels);
  const dockOpenPanels = useDockLayoutStore((s) => s.openPanels);
  const toggleDockPanel = useDockLayoutStore((s) => s.togglePanel);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (viewMenuRef.current && !viewMenuRef.current.contains(e.target as Node)) {
        setViewMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setViewMenuOpen(false);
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
      className="h-10 px-2 sm:px-3 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0"
      style={{
        background: "var(--cut-surface)",
        borderBottom: "1px solid var(--cut-border)",
      }}
    >
      {/* Left: Back + Sidebar Toggle + Project Switcher */}
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <button
          type="button"
          onClick={onBackHome}
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
          title={l("返回首页", "Back to Home")}
        >
          <ArrowLeft size={13} />
          <span className="hidden sm:inline">{l("项目", "Projects")}</span>
        </button>

        <span className="h-3.5 w-px shrink-0" style={{ background: "var(--cut-border)" }} />

        <button
          type="button"
          onClick={() => setLeftSidebarCollapsed(!leftSidebarCollapsed)}
          className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
          title={
            leftSidebarCollapsed
              ? l("展开 AI 智能体侧栏", "Show Agent Sidebar")
              : l("收起 AI 智能体侧栏", "Collapse Agent Sidebar")
          }
          aria-label={l("切换智能体侧栏", "Toggle agent sidebar")}
        >
          <SidebarSimple size={14} weight={leftSidebarCollapsed ? "regular" : "fill"} />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          {projects.length > 1 ? (
            <select
              aria-label={l("切换项目", "Switch project")}
              value={projectId}
              onChange={(e) => {
                const nextId = e.target.value;
                if (nextId && nextId !== projectId) {
                  onSelectProject(nextId);
                }
              }}
              className="cut-input h-7 px-2 text-[12px] font-semibold max-w-[130px] sm:max-w-[190px] truncate"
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
          ) : (
            <span
              className="text-[12px] sm:text-[12.5px] font-semibold truncate max-w-[100px] sm:max-w-none"
              style={{ color: "var(--cut-heading)" }}
            >
              {project?.name ?? projectId}
            </span>
          )}

          {project && (
            <>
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
      <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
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
          <span className="hidden lg:inline">
            {isBrowserMcp ? l("MCP：实时画布", "MCP: Browser") : l("MCP：无头回退", "MCP: Headless")}
          </span>
          <span className="lg:hidden">{isBrowserMcp ? "MCP" : l("离线", "Headless")}</span>
        </div>

        {/* Phase 4 Creative Panels Segmented Switcher */}
        <div
          className="inline-flex items-center rounded-md p-0.5 shrink-0"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
          }}
        >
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
                onClick={() => toggleRightCreativePanel(item.id)}
                title={l(`${item.label}面板`, `${item.label} panel`)}
                className="h-6 px-1.5 sm:px-2 rounded text-[11px] inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                style={{
                  background: active ? "var(--cut-surface2)" : "transparent",
                  color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                  fontWeight: active ? 600 : 400,
                }}
              >
                <Icon size={12} weight={active ? "fill" : "regular"} />
                <span className="hidden xl:inline">{item.label}</span>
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

            <div
              className="hidden sm:inline-flex items-center rounded-md p-0.5 shrink-0"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
              }}
            >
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
                className="h-6 px-1.5 sm:px-2 rounded text-[11px] inline-flex items-center gap-1 whitespace-nowrap transition-colors"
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
                <span className="hidden xl:inline">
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
                className="h-6 px-1.5 sm:px-2 rounded text-[11px] inline-flex items-center gap-1 whitespace-nowrap transition-colors"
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
                <span className="hidden xl:inline">{l("属性", "Inspector")}</span>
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
            <span className="hidden md:inline">{l("视图", "View")}</span>
          </button>

          {viewMenuOpen && (
            <div
              className="absolute right-0 top-9 z-50 w-[268px] rounded-xl p-2 space-y-2"
              style={{
                background: "var(--cut-surface)",
                border: "1px solid var(--cut-border-light)",
                boxShadow: "0 16px 40px rgba(0, 0, 0, 0.45)",
              }}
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
                      className="w-full text-left px-2 py-1.5 rounded-md flex items-start justify-between gap-2 hover:opacity-90 transition-colors"
                      style={{
                        background: active ? "var(--cut-surface2)" : "transparent",
                      }}
                    >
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
                      checked: studioLeftDockVisible,
                      toggle: () => setStudioLeftDockVisible(!studioLeftDockVisible),
                    },
                    {
                      label: l("Studio 右侧栏（属性/图层）", "Studio Inspector (Right)"),
                      checked: studioRightDockVisible,
                      toggle: () => setStudioRightDockVisible(!studioRightDockVisible),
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
          className="h-7 px-1.5 sm:px-2 rounded-md text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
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
          className="cut-btn-ghost h-7 px-1.5 sm:px-2 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
          title={l("工作台设置", "Settings")}
        >
          <Gear size={14} />
          <span className="hidden 2xl:inline">{l("设置", "Settings")}</span>
        </button>

        <LocaleToggle compact />

        <button
          type="button"
          onClick={toggleTheme}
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
