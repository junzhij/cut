import { useEffect, useMemo, useRef, useState } from "react";
import type { StudioHostHeaderState } from "@cut/studio";
import { useDockLayoutStore } from "@cut/studio";
import {
  ArrowCounterClockwise,
  ArrowRight,
  Camera,
  Check,
  Export,
  FilmSlate,
  FilmStrip,
  Gear,
  Layout,
  Lightning,
  MagnifyingGlass,
  Moon,
  Palette,
  Plus,
  SidebarSimple,
  SlidersHorizontal,
  Sparkle,
  Sun,
  TerminalWindow,
  TextAa,
  Translate,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import { isImeComposing, useI18n } from "../../lib/i18n";
import { useAuthStore } from "../../stores/authStore";
import { useProjectStore } from "../../stores/projectStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";

interface CommandPaletteModalProps {
  open: boolean;
  onClose: () => void;
  activeProjectId: string | null;
  studioHeaderState?: StudioHostHeaderState | null;
  onOpenProject: (projectId: string) => void;
  onBackHome: () => void;
}

interface CommandAction {
  id: string;
  group: string;
  label: string;
  detail?: string;
  keywords: string;
  shortcut?: string;
  icon: React.ReactNode;
  run: () => void;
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
  const { createNewSession } = useSessionStore();
  const { mode: rehearsalMode, setMode: setRehearsalMode } = useRehearsalStore();
  const {
    theme,
    toggleTheme,
    setLocale,
    leftSidebarCollapsed,
    setLeftSidebarCollapsed,
    toggleRightCreativePanel,
    toggleTerminal,
    timelineVisible,
    setTimelineVisible,
    applyWorkspacePreset,
    resetWorkspaceLayout,
    setSettingsOpen,
    setSkillStudioOpen,
    setImportModalOpen,
  } = useUiStore();

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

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
          id: "panel-script",
          group: panelGroup,
          label: l("切换脚本与字幕面板", "Toggle Script & Transcript Panel"),
          keywords: "script transcript srt vtt asr 脚本 字幕 转写 文稿 jiaoben zimu",
          icon: <TextAa size={14} style={{ color: "var(--cut-accent-green)" }} />,
          run: () => toggleRightCreativePanel("script"),
        },
        {
          id: "panel-brand",
          group: panelGroup,
          label: l("切换品牌规范面板 (frame.md)", "Toggle Brand Kit Panel (frame.md)"),
          keywords: "brand kit palette logo theme frame.md 品牌 配色 规范 字体 pinpai peise",
          icon: <Palette size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => toggleRightCreativePanel("brand_kit"),
        },
        {
          id: "panel-ref",
          group: panelGroup,
          label: l("切换参考视频对比面板", "Toggle Reference Video Panel"),
          keywords: "reference video keyframe copy style 参考 视频 复刻 关键帧 cankao fuke",
          icon: <FilmStrip size={14} style={{ color: "var(--cut-accent-blue)" }} />,
          run: () => toggleRightCreativePanel("reference"),
        },
        {
          id: "panel-terminal",
          group: panelGroup,
          label: l("切换内置终端 (Web PTY)", "Toggle Integrated Terminal (Web PTY)"),
          keywords: "terminal shell pty cli bash 终端 命令行 zhongduan",
          shortcut: "Ctrl+`",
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
          label: timelineVisible ? l("隐藏底部时间轴", "Hide Bottom Timeline") : l("显示底部时间轴", "Show Bottom Timeline"),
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
          icon: <Sparkle size={14} style={{ color: "var(--cut-accent-purple)" }} />,
          run: () => setSkillStudioOpen(true),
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
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("studio"),
        },
        {
          id: "preset-agent-preview",
          group: layoutGroup,
          label: l("布局：智能体 + 大画布预览", "Layout: Agent + Preview"),
          detail: l("隐藏 Studio 两侧栏以获得更宽画布", "Hide Studio side docks for wider canvas"),
          keywords: "layout agent preview wide 智能体 预览 大画布",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("agent_preview"),
        },
        {
          id: "preset-canvas-focus",
          group: layoutGroup,
          label: l("布局：专注画布", "Layout: Focus Canvas"),
          detail: l("仅保留预览画布与时间轴", "Preview + timeline only"),
          keywords: "layout focus canvas 专注 画布",
          icon: <Layout size={14} />,
          run: () => applyWorkspacePreset("canvas_focus"),
        },
        {
          id: "preset-clean-preview",
          group: layoutGroup,
          label: l("布局：纯净预览", "Layout: Clean Preview"),
          detail: l("隐藏底部时间轴与所有侧栏", "Hide bottom timeline & side panels"),
          keywords: "layout clean preview 纯净 预览 全屏",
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
          detail: l("画布先显示半透明预览，倒计时自动执行，按 D 随时拒绝", "Translucent ghost preview with auto countdown; press D to decline"),
          keywords: "rehearsal turbo fast auto 预演 极速 自动",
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
          detail: l("每次 AI 操作暂停等待确认，按 A 接受 / D 拒绝", "Pause on each AI operation; press A to accept or D to decline"),
          keywords: "rehearsal approve manual confirm 预演 审批 确认 逐步",
          icon: (
            <Check
              size={14}
              weight="bold"
              style={{ color: "var(--cut-accent-amber)" }}
            />
          ),
          run: () => setRehearsalMode("approve"),
        },
      );
    } else {
      list.push({
        id: "import-dir",
        group: l("项目操作", "Project Actions"),
        label: l("导入本地项目目录", "Import Host Directory"),
        detail: l("就地挂载宿主机已有 HyperFrames / HTML 目录", "Mount an existing host folder in-place"),
        keywords: "import directory folder host 导入 本地 目录 文件夹",
        icon: <FilmSlate size={14} />,
        run: () => setImportModalOpen(true),
      });
    }

    const prefGroup = l("系统与外观", "Preferences & System");
    list.push(
      {
        id: "open-settings",
        group: prefGroup,
        label: l("打开工作台设置", "Open Studio Settings"),
        detail: l("API 密钥、编码智能体与本地媒体引擎体检中心", "API keys, coding agents & media pipeline health"),
        keywords: "settings api key model health 设置 密钥 配置 体检 shezhi",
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
            void api.updateSettings({ locale: next }).catch(() => {});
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
        run: () => toggleTheme(),
      },
    );

    if (activeProjectId) {
      list.push({
        id: "back-home",
        group: prefGroup,
        label: l("返回项目首页", "Back to Projects Home"),
        keywords: "home projects list back 首页 项目 列表 返回",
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
    timelineVisible,
    rehearsalMode,
    projects,
    authenticated,
    toggleRightCreativePanel,
    toggleTerminal,
    setLeftSidebarCollapsed,
    setTimelineVisible,
    createNewSession,
    setSkillStudioOpen,
    applyWorkspacePreset,
    resetWorkspaceLayout,
    setRehearsalMode,
    setImportModalOpen,
    setSettingsOpen,
    setLocale,
    toggleTheme,
    onBackHome,
    onOpenProject,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    const tokens = q.split(/\s+/).filter(Boolean);
    return actions.filter((item) => {
      const hay = `${item.label} ${item.detail ?? ""} ${item.group} ${item.keywords}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [actions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmd-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, selectedIndex, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) =>
          filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
        );
      } else if (e.key === "Enter") {
        e.preventDefault();
        const target = filtered[selectedIndex];
        if (target) {
          onClose();
          target.run();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, filtered, selectedIndex, onClose]);

  if (!open) return null;

  return (
    <div
      data-cut-web-ui="true"
      data-testid="command-palette-modal"
      role="dialog"
      aria-modal="true"
      aria-label={l("快捷指令面板", "Command Palette")}
      className="fixed inset-0 z-[95] flex items-start justify-center pt-[12vh] px-4"
      style={{ background: "rgba(0, 0, 0, 0.58)", backdropFilter: "blur(5px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[540px] rounded-xl overflow-hidden flex flex-col"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.55)",
        }}
      >
        <div
          className="px-3.5 py-2.5 flex items-center gap-2.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <MagnifyingGlass size={15} style={{ color: "var(--cut-text-tertiary)" }} />
          <input
            ref={inputRef}
            type="text"
            data-testid="command-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={l(
              "搜索功能、面板、布局、项目（支持中英文）…",
              "Search commands, panels, layouts, projects…",
            )}
            aria-label={l("搜索快捷指令", "Search commands")}
            className="flex-1 bg-transparent text-[13px] focus:outline-none"
            style={{ color: "var(--cut-heading)" }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label={l("关闭快捷指令面板", "Close command palette")}
            className="cut-btn-ghost p-1"
          >
            <X size={14} />
          </button>
        </div>

        <div ref={listRef} className="max-h-[min(56vh,420px)] overflow-y-auto cut-scroll p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div
              className="py-10 text-center text-[12px]"
              style={{ color: "var(--cut-text-tertiary)" }}
            >
              {l("未找到匹配的指令或项目", "No matching commands or projects")}
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIndex;
              const prevGroup = idx > 0 ? filtered[idx - 1]?.group : null;
              const showGroup = item.group !== prevGroup;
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
                    type="button"
                    data-cmd-index={idx}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => {
                      onClose();
                      item.run();
                    }}
                    className="w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between gap-3 transition-colors"
                    style={{
                      background: active ? "var(--cut-surface2)" : "transparent",
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="shrink-0" style={{ color: "var(--cut-text-secondary)" }}>
                        {item.icon}
                      </span>
                      <div className="min-w-0">
                        <div
                          className="text-[12.5px] font-medium truncate"
                          style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                        >
                          {item.label}
                        </div>
                        {item.detail && (
                          <div
                            className="text-[10.5px] truncate"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            {item.detail}
                          </div>
                        )}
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
          className="px-3.5 py-2 flex items-center justify-between text-[10.5px] cut-mono shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderTop: "1px solid var(--cut-border)",
            color: "var(--cut-text-tertiary)",
          }}
        >
          <span>{l("↑↓ 选择 · Enter 执行 · Esc 关闭", "↑↓ Navigate · Enter Run · Esc Close")}</span>
          <span>⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
