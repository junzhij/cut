import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StudioHostHeaderState } from "@cut/studio";
import { useDockLayoutStore } from "@cut/studio";
import {
  ArrowCounterClockwise,
  ArrowRight,
  Books,
  Camera,
  Check,
  Export,
  FilmSlate,
  FilmStrip,
  Gear,
  GlobeHemisphereWest,
  Layout,
  Lightning,
  MagnifyingGlass,
  Moon,
  Palette,
  PlugsConnected,
  Plus,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  Sun,
  Storefront,
  Swatches,
  TerminalWindow,
  TextAa,
  Translate,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { useIsDesktop } from "../../lib/desktopBridge";
import { isImeComposing, useI18n } from "../../lib/i18n";
import { persistSettingsPreferences } from "../../lib/settingsSync";
import { useAuthStore } from "../../stores/authStore";
import { useProjectStore } from "../../stores/projectStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import {
  filterAndRankCommands,
  splitHighlightSegments,
  type SearchableCommandItem,
} from "./commandPaletteUtils";

interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  activeProjectId: string | null;
  studioHeaderState?: StudioHostHeaderState | null;
  onOpenProject: (projectId: string) => void;
  onBackHome: () => void;
}

interface CommandAction extends SearchableCommandItem {
  shortcut?: string;
  activeState?: boolean;
  shiftsFocus?: boolean;
  icon: React.ReactNode;
  run: () => void;
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const segments = splitHighlightSegments(text, query);
  return (
    <>
      {segments.map((seg, i) =>
        seg.match ? (
          <mark key={i} className="cut-cmd-mark">
            {seg.text}
          </mark>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export function CommandPaletteModal({
  open,
  onClose,
  activeProjectId,
  studioHeaderState,
  onOpenProject,
  onBackHome,
}: CommandPaletteModalProps) {
  const { locale, l } = useI18n();
  const authenticated = useAuthStore((s) => s.status?.authenticated ?? false);
  const { projects } = useProjectStore();
  const { createNewSession } = usePicked(useSessionStore, "createNewSession");
  const { mode: rehearsalMode, setMode: setRehearsalMode } = useRehearsalStore();
  const {
    theme,
    toggleTheme,
    setLocale,
    leftSidebarCollapsed,
    setLeftSidebarCollapsed,
    rightCreativePanel,
    toggleRightCreativePanel,
    terminalOpen,
    toggleTerminal,
    timelineVisible,
    setTimelineVisible,
    workspacePreset,
    applyWorkspacePreset,
    resetWorkspaceLayout,
    setSettingsOpen,
    setSkillStudioOpen,
    openBrandKitStudio,
    openLibraryStudio,
    setTemplateMarketOpen,
    studioChatScope,
    setStudioChatScope,
    homeCreationTab,
    setHomeCreationTab,
    homeProducerSidebarOpen,
    setHomeProducerSidebarOpen,
    setImportModalOpen,
    setWorkstationCenterOpen,
  } = useUiStore();
  const isDesktop = useIsDesktop();

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const shouldRestoreFocusRef = useRef(true);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: inputRef,
    shouldRestoreFocusRef,
  });

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const actions = useMemo<CommandAction[]>(() => {
    const list: CommandAction[] = [];

    if (activeProjectId) {
      const studioGroup = l("工作台与导出", "Studio & Export");
      if (studioHeaderState) {
        list.push({
          id: "export-video",
          group: studioGroup,
          label: studioHeaderState.isRendering
            ? l("渲染进行中…（查看队列）", "Rendering… (View Queue)")
            : l("渲染并导出视频", "Render & Export Video"),
          detail: l("打开渲染队列并开始导出当前合成", "Open renders panel and export composition"),
          keywords: "export render mp4 webm gif 导出 渲染 视频 daochu xuanran",
          shiftsFocus: true,
          icon: <Export size={14} style={{ color: "var(--cut-accent-green)" }} />,
          run: () => {
            const ui = useUiStore.getState();
            if (ui.rightCreativePanel !== null && ui.creativePlacement === "docked") {
              ui.setRightCreativePanel(null);
            }
            ui.setStudioRightDockVisible(true);
            if (studioHeaderState.isRendering) {
              studioHeaderState.openRendersPanel();
            } else {
              studioHeaderState.triggerExport();
            }
          },
        });
        list.push({
          id: "capture-frame",
          group: studioGroup,
          label: l("截取当前帧 (PNG)", "Capture Current Frame (PNG)"),
          detail: l("将当前播放头画面保存为 PNG 图片", "Download current playhead frame as PNG"),
          keywords: "capture frame screenshot png 截帧 截图 画面 jiezhen jietu",
          icon: <Camera size={14} style={{ color: "var(--cut-accent-blue)" }} />,
          run: () => {
            const link = document.querySelector<HTMLAnchorElement>('[data-testid="header-capture"]');
            if (link) {
              link.click();
            } else {
              studioHeaderState.prepareCaptureFrame();
            }
          },
        });
        list.push({
          id: "toggle-inspector",
          group: studioGroup,
          label: studioHeaderState.inspectorActive
            ? l("收起属性检查器", "Hide Studio Inspector")
            : l("打开属性检查器", "Show Studio Inspector"),
          keywords: "inspector design properties 属性 检查器 设计 shuxing jianchaqi",
          activeState: studioHeaderState.inspectorActive,
          icon: <SlidersHorizontal size={14} />,
          run: () => {
            const ui = useUiStore.getState();
            if (studioHeaderState.inspectorActive) {
              ui.setStudioRightDockVisible(false);
              studioHeaderState.toggleInspector();
              return;
            }
            if (ui.rightCreativePanel !== null && ui.creativePlacement === "docked") {
              ui.setRightCreativePanel(null);
            }
            ui.setStudioRightDockVisible(true);
            studioHeaderState.toggleInspector();
          },
        });
      }

      const panelGroup = l("面板与工具", "Panels & Tools");
      list.push(
        {
          id: "summon-app-producer",
          group: panelGroup,
          label:
            !leftSidebarCollapsed && studioChatScope === "app"
              ? l("切换回当前项目导演对话", "Switch to Current Project Director")
              : l("召唤总制片智能体（全局跨项目统筹）", "Summon App Producer Agent (Global Orchestration)"),
          detail: l(
            "1→N 多画幅套片编排、跨项目素材治理、全局品牌创建与回合回退",
            "1→N multi-aspect suites, global asset curation, brand creation & turn undo",
          ),
          keywords:
            "app producer global agent matrix suite 总制片 全局统筹 跨项目 套片 矩阵 zongzhipian quanju",
          shortcut: "⌘J",
          activeState: !leftSidebarCollapsed && studioChatScope === "app",
          shiftsFocus: true,
          icon: <GlobeHemisphereWest size={14} style={{ color: "var(--cut-accent-blue)" }} />,
          run: () => {
            if (leftSidebarCollapsed) {
              setLeftSidebarCollapsed(false);
              setStudioChatScope("app");
            } else {
              setStudioChatScope(studioChatScope === "app" ? "project" : "app");
            }
          },
        },
        {
          id: "panel-script",
          group: panelGroup,
          label: l("切换脚本与字幕面板", "Toggle Script & Transcript Panel"),
          keywords: "script transcript srt vtt asr 脚本 字幕 转写 文稿 jiaoben zimu",
          activeState: rightCreativePanel === "script",
          icon: <TextAa size={14} style={{ color: "var(--cut-accent-green)" }} />,
          run: () => toggleRightCreativePanel("script"),
        },
        {
          id: "panel-brand",
          group: panelGroup,
          label: l("切换品牌规范面板 (frame.md)", "Toggle Brand Kit Panel (frame.md)"),
          keywords: "brand kit palette logo theme frame.md 品牌 配色 规范 字体 pinpai peise",
          activeState: rightCreativePanel === "brand_kit",
          icon: <Palette size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => toggleRightCreativePanel("brand_kit"),
        },
        {
          id: "panel-ref",
          group: panelGroup,
          label: l("切换参考视频对比面板", "Toggle Reference Video Panel"),
          keywords: "reference video keyframe copy style 参考 视频 复刻 关键帧 cankao fuke",
          activeState: rightCreativePanel === "reference",
          icon: <FilmStrip size={14} style={{ color: "var(--cut-accent-blue)" }} />,
          run: () => toggleRightCreativePanel("reference"),
        },
        {
          id: "panel-terminal",
          group: panelGroup,
          label: l("切换内置终端 (Web PTY)", "Toggle Integrated Terminal (Web PTY)"),
          keywords: "terminal shell pty cli bash 终端 命令行 zhongduan",
          shortcut: "Ctrl+`",
          activeState: terminalOpen,
          shiftsFocus: !terminalOpen,
          icon: <TerminalWindow size={14} />,
          run: () => toggleTerminal(),
        },
        {
          id: "toggle-sidebar",
          group: panelGroup,
          label: leftSidebarCollapsed
            ? l("展开 AI 对话侧栏", "Show Agent Sidebar")
            : l("收起 AI 对话侧栏", "Collapse Agent Sidebar"),
          keywords: "sidebar chat agent 侧栏 对话 智能体 celan duihua",
          icon: <SidebarSimple size={14} />,
          run: () => setLeftSidebarCollapsed(!leftSidebarCollapsed),
        },
        {
          id: "toggle-timeline",
          group: panelGroup,
          label: timelineVisible
            ? l("隐藏底部时间轴", "Hide Bottom Timeline")
            : l("显示底部时间轴", "Show Bottom Timeline"),
          keywords: "timeline track 时间轴 轨道 shijianzhou",
          icon: <Layout size={14} />,
          run: () => setTimelineVisible(!timelineVisible),
        },
        {
          id: "new-session",
          group: panelGroup,
          label: l("新建智能体对话会话", "New Agent Chat Session"),
          keywords: "new chat session clear 新建 会话 对话 xinjian huihua",
          icon: <Plus size={14} />,
          run: () => {
            void createNewSession();
          },
        },
        {
          id: "open-skills",
          group: panelGroup,
          label: l("打开 Cut 技能工作坊", "Open Cut Skills Studio"),
          keywords: "skills creator custom slash 技能 工作坊 工作室 自定义 jineng",
          shiftsFocus: true,
          icon: <Sparkle size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => setSkillStudioOpen(true),
        },
        {
          id: "open-global-library",
          group: panelGroup,
          label: l("打开全局资源库管理台", "Open Global Asset Library"),
          detail: l(
            "跨项目管理文件夹、描述、标签、外部只读挂载目录与 cut_app 应用级 MCP",
            "Manage global folders, descriptions, tags, mounted local dirs & cut_app MCP",
          ),
          keywords: "global library asset folder media reference mcp 资源库 全局 素材库 文件夹 描述 ziyuanku",
          shiftsFocus: true,
          icon: <Books size={14} style={{ color: "var(--cut-accent-amber)" }} />,
          run: () => openLibraryStudio(),
        },
        {
          id: "open-template-market",
          group: panelGroup,
          label: l("打开模板市场", "Open Template Market"),
          detail: l(
            "浏览自带与第三方仓库里的动效模板，插入到时间轴",
            "Browse motion templates from built-in and linked repositories",
          ),
          keywords: "template market plugin marketplace motion repository github 模板 市场 动效 仓库 来源 moban shichang",
          shiftsFocus: true,
          icon: <Storefront size={14} style={{ color: "var(--cut-accent-green)" }} />,
          run: () => setTemplateMarketOpen(true),
        },
        {
          id: "open-brand-studio",
          group: panelGroup,
          label: l("打开全局品牌库工作坊", "Open Global Brand Kit Studio"),
          detail: l(
            "跨项目管理色板、自定义字体、Logo、动效规范与官方模板",
            "Manage global brand palettes, custom fonts, logos, motion & templates",
          ),
          keywords: "brand kit library studio palette font logo template 品牌 品牌库 工作坊 配色 字体 pinpai pinpaiku",
          shiftsFocus: true,
          icon: <Swatches size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => openBrandKitStudio(),
        },
      );

      const layoutGroup = l("工作区布局预设", "Workspace Layouts");
      list.push(
        {
          id: "preset-studio",
          group: layoutGroup,
          label: l("布局：均衡工作台", "Layout: Studio Balanced"),
          detail: l("智能体 + 完整工作台停靠栏与时间轴", "Agent + full Studio docks & timeline"),
          keywords: "layout balanced studio preset 均衡 布局 工作台",
          activeState: workspacePreset === "studio",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("studio"),
        },
        {
          id: "preset-agent-preview",
          group: layoutGroup,
          label: l("布局：智能体 + 大画布预览", "Layout: Agent + Preview"),
          detail: l("隐藏 Studio 两侧栏以获得更宽画布", "Hide Studio side docks for wider canvas"),
          keywords: "layout agent preview wide 智能体 预览 大画布",
          activeState: workspacePreset === "agent_preview",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("agent_preview"),
        },
        {
          id: "preset-canvas-focus",
          group: layoutGroup,
          label: l("布局：专注画布", "Layout: Focus Canvas"),
          detail: l("仅保留预览画布与时间轴", "Preview + timeline only"),
          keywords: "layout focus canvas 专注 画布",
          activeState: workspacePreset === "canvas_focus",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("canvas_focus"),
        },
        {
          id: "preset-clean-preview",
          group: layoutGroup,
          label: l("布局：纯净预览", "Layout: Clean Preview"),
          detail: l("隐藏底部时间轴与所有侧栏", "Hide bottom timeline & side panels"),
          keywords: "layout clean preview 纯净 预览 全屏",
          activeState: workspacePreset === "clean_preview",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("clean_preview"),
        },
        {
          id: "reset-layout",
          group: layoutGroup,
          label: l("重置所有布局", "Reset All Layouts"),
          keywords: "reset layout restore 重置 恢复 布局",
          icon: <ArrowCounterClockwise size={14} />,
          run: () => {
            resetWorkspaceLayout();
            useDockLayoutStore.getState().resetLayout();
          },
        },
      );

      const rehearsalGroup = l("AI 工具预演模式", "AI Tool Rehearsal");
      list.push(
        {
          id: "rehearsal-turbo",
          group: rehearsalGroup,
          label: l("切换至极速预演模式 (Turbo)", "Switch to Turbo Rehearsal Mode"),
          detail: l(
            "画布先显示半透明预览，倒计时自动执行，按 D 随时拒绝",
            "Translucent ghost preview with auto countdown; press D to decline",
          ),
          keywords: "rehearsal turbo fast auto 预演 极速 自动",
          activeState: rehearsalMode === "turbo",
          icon: (
            <Lightning
              size={14}
              weight={rehearsalMode === "turbo" ? "fill" : "regular"}
              style={{ color: "var(--cut-accent-green)" }}
            />
          ),
          run: () => setRehearsalMode("turbo"),
        },
        {
          id: "rehearsal-approve",
          group: rehearsalGroup,
          label: l("切换至逐步审批模式 (Approve)", "Switch to Step-by-Step Approval Mode"),
          detail: l(
            "每次 AI 操作暂停等待确认，按 A 接受 / D 拒绝",
            "Pause on each AI operation; press A to accept or D to decline",
          ),
          keywords: "rehearsal approve manual confirm 预演 审批 确认 逐步",
          activeState: rehearsalMode === "approve",
          icon: <Check size={14} weight="bold" style={{ color: "var(--cut-accent-amber)" }} />,
          run: () => setRehearsalMode("approve"),
        },
      );
    } else {
      const homeActionGroup = l("项目操作", "Project Actions");
      list.push(
        {
          id: "summon-app-producer",
          group: homeActionGroup,
          label: l("召唤总制片智能体（全局跨项目统筹）", "Summon App Producer Agent (Global Orchestration)"),
          detail: l(
            "1→N 多画幅套片编排、全局资源库巡检归档、品牌建库与回合回退",
            "1→N multi-aspect suites, global library curation, brand creation & turn undo",
          ),
          keywords:
            "app producer global agent matrix suite 总制片 全局统筹 跨项目 套片 矩阵 zongzhipian quanju",
          shortcut: "⌘J",
          activeState: homeCreationTab === "producer" || homeProducerSidebarOpen,
          shiftsFocus: true,
          icon: <GlobeHemisphereWest size={14} style={{ color: "var(--cut-accent-blue)" }} />,
          run: () => {
            if (typeof window !== "undefined" && window.innerWidth < 1024) {
              setHomeCreationTab(homeCreationTab === "producer" ? "make" : "producer");
            } else if (homeCreationTab !== "producer") {
              setHomeProducerSidebarOpen(!homeProducerSidebarOpen);
            } else {
              setHomeCreationTab("make");
            }
          },
        },
        {
          id: "open-global-library",
          group: homeActionGroup,
          label: l("打开全局资源库管理台", "Open Global Asset Library"),
          detail: l(
            "跨项目管理文件夹、描述、标签、外部只读挂载目录与 cut_app 应用级 MCP",
            "Manage global folders, descriptions, tags, mounted local dirs & cut_app MCP",
          ),
          keywords: "global library asset folder media reference mcp 资源库 全局 素材库 文件夹 描述 ziyuanku",
          shiftsFocus: true,
          icon: <Books size={14} style={{ color: "var(--cut-accent-amber)" }} />,
          run: () => openLibraryStudio(),
        },
        {
          id: "open-template-market",
          group: homeActionGroup,
          label: l("打开模板市场", "Open Template Market"),
          detail: l(
            "浏览自带与第三方仓库里的动效模板，插入到时间轴",
            "Browse motion templates from built-in and linked repositories",
          ),
          keywords: "template market plugin marketplace motion repository github 模板 市场 动效 仓库 来源 moban shichang",
          shiftsFocus: true,
          icon: <Storefront size={14} style={{ color: "var(--cut-accent-green)" }} />,
          run: () => setTemplateMarketOpen(true),
        },
        {
          id: "open-brand-studio",
          group: homeActionGroup,
          label: l("打开全局品牌库工作坊", "Open Global Brand Kit Studio"),
          detail: l(
            "跨项目管理色板、自定义字体、Logo、动效规范与官方模板",
            "Manage global brand palettes, custom fonts, logos, motion & templates",
          ),
          keywords: "brand kit library studio palette font logo template 品牌 品牌库 工作坊 配色 字体 pinpai pinpaiku",
          shiftsFocus: true,
          icon: <Swatches size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => openBrandKitStudio(),
        },
        {
          id: "import-dir",
          group: homeActionGroup,
          label: l("导入本地项目目录", "Import Host Directory"),
          detail: l(
            "就地挂载宿主机已有视频工程 / HTML 目录",
            "Mount an existing host folder in-place",
          ),
          keywords: "import directory folder host 导入 本地 目录 文件夹",
          shiftsFocus: true,
          icon: <FilmSlate size={14} />,
          run: () => setImportModalOpen(true),
        },
      );
    }

    const prefGroup = l("系统与外观", "Preferences & System");
    if (isDesktop) {
      list.push({
        id: "open-workstation-center",
        group: prefGroup,
        label: l("工作站连接中心", "Workstation Connection Center"),
        detail: l(
          "切换本机引擎 / 远程直连 / SSH 隧道，查看本地诊断与 Mac 导出目录",
          "Switch Local Engine / Remote URL / SSH Tunnel, inspect diagnostics & exports",
        ),
        keywords:
          "workstation connection center ssh remote local engine diagnostics mac 工作站 连接中心 远程 隧道 诊断 本机 gongzuozhan lianjie",
        shiftsFocus: true,
        icon: <PlugsConnected size={14} style={{ color: "var(--cut-accent-green)" }} />,
        run: () => setWorkstationCenterOpen(true),
      });
    }
    list.push(
      {
        id: "open-settings",
        group: prefGroup,
        label: l("打开工作台设置", "Open Studio Settings"),
        detail: l(
          "API 密钥、编码智能体与本地媒体引擎体检中心",
          "API keys, coding agents & media pipeline health",
        ),
        keywords: "settings api key model health 设置 密钥 配置 体检 shezhi",
        shiftsFocus: true,
        icon: <Gear size={14} />,
        run: () => setSettingsOpen(true),
      },
      {
        id: "toggle-locale",
        group: prefGroup,
        label:
          locale === "zh-CN"
            ? "切换界面语言为 English"
            : "Switch Interface Language to 简体中文",
        detail:
          locale === "zh-CN"
            ? "当前：简体中文 · 点击实时切换为英文"
            : "Current: English · Click to switch to Simplified Chinese",
        keywords: "language locale chinese english zh en 语言 中文 英文 切换 yuyan zhongwen",
        icon: <Translate size={14} style={{ color: "var(--cut-accent-blue)" }} />,
        run: () => {
          const next = locale === "zh-CN" ? "en" : "zh-CN";
          setLocale(next);
          if (authenticated) {
            void persistSettingsPreferences({ locale: next });
          }
        },
      },
      {
        id: "toggle-theme",
        group: prefGroup,
        label:
          theme === "dark"
            ? l("切换为暖白纸张浅色主题", "Switch to Warm Paper Light Theme")
            : l("切换为黑曜石深色主题", "Switch to Dark Studio Theme"),
        keywords: "theme dark light paper appearance 主题 深色 浅色 暖纸 外观 zhuti",
        icon: theme === "dark" ? <Sun size={14} /> : <Moon size={14} />,
        run: () => {
          const next = theme === "dark" ? "paper" : "dark";
          toggleTheme();
          if (authenticated) {
            void persistSettingsPreferences({ theme: next });
          }
        },
      },
    );

    if (activeProjectId) {
      list.push({
        id: "back-home",
        group: prefGroup,
        label: l("返回项目首页", "Back to Projects Home"),
        keywords: "home projects list back 首页 项目 列表 返回",
        shiftsFocus: true,
        icon: <ArrowRight size={14} />,
        run: () => onBackHome(),
      });
    }

    const projGroup = l("快速切换项目", "Switch Project");
    for (const p of projects) {
      if (p.id === activeProjectId) continue;
      list.push({
        id: `proj-${p.id}`,
        group: projGroup,
        label: p.name,
        detail: `${p.aspectRatio} · ${p.width}×${p.height} · ${p.fps}fps`,
        keywords: `project open switch ${p.name} ${p.id} 项目 切换 打开`,
        shiftsFocus: true,
        icon: <FilmSlate size={14} style={{ color: "var(--cut-text-secondary)" }} />,
        run: () => onOpenProject(p.id),
      });
    }

    return list;
  }, [
    activeProjectId,
    studioHeaderState,
    locale,
    l,
    theme,
    leftSidebarCollapsed,
    rightCreativePanel,
    terminalOpen,
    timelineVisible,
    workspacePreset,
    rehearsalMode,
    projects,
    authenticated,
    toggleRightCreativePanel,
    toggleTerminal,
    setLeftSidebarCollapsed,
    setTimelineVisible,
    createNewSession,
    setSkillStudioOpen,
    openBrandKitStudio,
    openLibraryStudio,
    setTemplateMarketOpen,
    studioChatScope,
    setStudioChatScope,
    homeCreationTab,
    setHomeCreationTab,
    homeProducerSidebarOpen,
    setHomeProducerSidebarOpen,
    applyWorkspacePreset,
    resetWorkspaceLayout,
    setRehearsalMode,
    setImportModalOpen,
    setWorkstationCenterOpen,
    isDesktop,
    setSettingsOpen,
    setLocale,
    toggleTheme,
    onBackHome,
    onOpenProject,
  ]);

  const filtered = useMemo(() => filterAndRankCommands(actions, query), [actions, query]);
  const safeSelectedIndex =
    filtered.length > 0 ? Math.min(selectedIndex, filtered.length - 1) : 0;

  const executeItem = useCallback(
    (item: CommandAction) => {
      if (item.shiftsFocus) {
        shouldRestoreFocusRef.current = false;
      }
      onClose();
      item.run();
    },
    [onClose],
  );

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${safeSelectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, safeSelectedIndex, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => {
          if (filtered.length <= 0) return 0;
          const cur = Math.min(i, filtered.length - 1);
          return (cur + 1) % filtered.length;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => {
          if (filtered.length <= 0) return 0;
          const cur = Math.min(i, filtered.length - 1);
          return (cur - 1 + filtered.length) % filtered.length;
        });
      } else if (e.key === "Enter") {
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLButtonElement &&
          dialogRef.current?.contains(activeEl) &&
          activeEl.getAttribute("role") !== "option"
        ) {
          return;
        }
        e.preventDefault();
        const target = filtered[safeSelectedIndex];
        if (target) {
          executeItem(target);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, filtered, safeSelectedIndex, onClose, executeItem]);

  if (!open) return null;

  const activeOptionId = filtered[safeSelectedIndex]
    ? `cut-cmd-opt-${filtered[safeSelectedIndex]!.id}`
    : undefined;
  const isSearching = query.trim().length > 0;

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[95] flex items-start justify-center pt-[8vh] sm:pt-[12vh] px-3 sm:px-4"
      style={{ background: "rgba(0, 0, 0, 0.58)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        data-testid="command-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label={l("快捷指令面板", "Command Palette")}
        className="cut-modal-panel w-full max-w-[560px] rounded-xl overflow-hidden flex flex-col focus:outline-none"
      >
        <div
          className="px-3.5 py-2.5 flex items-center gap-2.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <MagnifyingGlass
            size={15}
            className="shrink-0"
            style={{ color: "var(--cut-text-tertiary)" }}
          />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="cut-cmd-listbox"
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            data-testid="command-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={l(
              "搜索指令、面板、布局或项目…",
              "Search commands, panels, layouts, projects…",
            )}
            aria-label={l("搜索快捷指令", "Search commands")}
            className="flex-1 min-w-0 bg-transparent text-[13px] focus:outline-none"
            style={{ color: "var(--cut-heading)" }}
          />
          {isSearching && (
            <button
              type="button"
              data-testid="command-palette-clear"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              aria-label={l("清空搜索", "Clear search")}
              className="cut-btn-ghost h-6 px-1.5 text-[11px] inline-flex items-center justify-center shrink-0 whitespace-nowrap"
            >
              {l("清空", "Clear")}
            </button>
          )}
          <span
            data-testid="command-palette-count"
            className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text-tertiary)",
            }}
          >
            {isSearching ? `${filtered.length}/${actions.length}` : `${actions.length}`}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={l("关闭快捷指令面板", "Close command palette")}
            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center shrink-0"
          >
            <X size={14} />
          </button>
        </div>

        <div
          ref={listRef}
          id="cut-cmd-listbox"
          role="listbox"
          aria-label={l("指令列表", "Commands")}
          className="max-h-[min(56dvh,430px)] overflow-y-auto cut-scroll p-1.5 space-y-0.5"
        >
          {filtered.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2">
              <p className="text-[12px]" style={{ color: "var(--cut-text-tertiary)" }}>
                {l("未找到匹配的指令或项目", "No matching commands or projects")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
                className="cut-btn-secondary h-7 px-3 text-[11px]"
              >
                {l("清空搜索词", "Clear query")}
              </button>
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === safeSelectedIndex;
              const prevGroup = idx > 0 ? filtered[idx - 1]?.group : null;
              const showGroup = !isSearching && item.group !== prevGroup;
              return (
                <div key={item.id}>
                  {showGroup && (
                    <div
                      className="px-2.5 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wider cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    id={`cut-cmd-opt-${item.id}`}
                    type="button"
                    role="option"
                    aria-selected={active}
                    data-cmd-index={idx}
                    data-cmd-id={item.id}
                    data-active={active ? "true" : "false"}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => executeItem(item)}
                    className="cut-cmd-item w-full text-left pl-3 pr-2.5 py-2 rounded-lg flex items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-7 h-7 rounded-md inline-flex items-center justify-center shrink-0"
                        style={{
                          background: active ? "var(--cut-surface)" : "var(--cut-bg)",
                          border: `1px solid ${
                            active ? "var(--cut-border-light)" : "var(--cut-border)"
                          }`,
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {item.icon}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="text-[12.5px] font-medium truncate"
                            style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                          >
                            <HighlightedText text={item.label} query={query} />
                          </span>
                          {item.activeState && (
                            <span
                              data-cmd-active-badge="true"
                              className="text-[9.5px] cut-mono px-1.5 py-px rounded shrink-0 whitespace-nowrap"
                              style={{
                                background: "var(--cut-accent-green-light)",
                                border: "1px solid var(--cut-accent-green-border)",
                                color: "var(--cut-accent-green)",
                              }}
                            >
                              {l("当前", "Active")}
                            </span>
                          )}
                        </div>
                        {item.detail ? (
                          <div
                            className="text-[10.5px] truncate mt-0.5"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            <HighlightedText text={item.detail} query={query} />
                          </div>
                        ) : isSearching ? (
                          <div
                            className="text-[10px] cut-mono truncate mt-0.5"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            {item.group}
                          </div>
                        ) : null}
                      </div>
                    </div>
                    {item.shortcut && <kbd className="cut-kbd shrink-0">{item.shortcut}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div
          className="px-3.5 py-2 flex items-center justify-between gap-2 text-[10.5px] cut-mono shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderTop: "1px solid var(--cut-border)",
            color: "var(--cut-text-tertiary)",
          }}
        >
          <span className="truncate">
            <kbd className="cut-kbd mr-0.5">↑↓</kbd>{" "}
            {l("选择 · ", "Navigate · ")}
            <kbd className="cut-kbd mr-0.5">Enter</kbd>{" "}
            {l("执行 · ", "Run · ")}
            <kbd className="cut-kbd mr-0.5">Esc</kbd>{" "}
            {l("关闭", "Close")}
          </span>
          <span className="hidden sm:inline-flex items-center gap-1 shrink-0">
            <kbd className="cut-kbd">⌘K</kbd>
            <span>/</span>
            <kbd className="cut-kbd">Ctrl+K</kbd>
          </span>
        </div>
      </div>
    </div>
  );
}
