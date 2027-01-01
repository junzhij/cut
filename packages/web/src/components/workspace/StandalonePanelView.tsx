import { useEffect, useMemo } from "react";
import type { ActiveAppViewContext } from "@cut/shared";
import {
  CornersIn,
  FilmSlate,
  FilmStrip,
  GlobeHemisphereWest,
  Moon,
  Palette,
  Sparkle,
  Sun,
  TerminalWindow,
  TextAa,
} from "@phosphor-icons/react";
import {
  handleTitlebarDoubleClick,
  useIsDesktop,
  useTrafficLightInsetPx,
} from "../../lib/desktopBridge";
import { useI18n } from "../../lib/i18n";
import { registerRehearsalShortcuts } from "../../lib/rehearsalShortcuts";
import { broadcastRehearsalQuery } from "../../lib/windowSync";
import { useAppAgentActivity } from "../../stores/appSessionStore";
import { useProjectStore } from "../../stores/projectStore";
import { useReferencesStore } from "../../stores/referencesStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import { AgentControlsBar } from "../chat/AgentControlsBar";
import { ConversationThread } from "../chat/ConversationThread";
import { RichComposer } from "../chat/RichComposer";
import { LocaleToggle } from "../common/LocaleToggle";
import { BrandKitPanel } from "../panels/BrandKitPanel";
import { ReferencePanel } from "../panels/ReferencePanel";
import { ScriptPanel } from "../panels/ScriptPanel";
import { TerminalDrawer } from "../terminal/TerminalDrawer";

export type StandalonePanelKind = "chat" | "script" | "brand_kit" | "reference" | "terminal";

interface StandalonePanelViewProps {
  projectId: string;
  panel: StandalonePanelKind;
}

export function StandalonePanelView({ projectId, panel }: StandalonePanelViewProps) {
  const { l } = useI18n();
  const { projects, loadProjects, loadSkills, loadProjectFiles, loadProjectResources } =
    useProjectStore();
  const {
    sessions,
    activeSessionId,
    loadAgentsStatus,
    openProjectWorkspace,
    closeProjectWorkspace,
  } = usePicked(
    useSessionStore,
    "sessions",
    "activeSessionId",
    "loadAgentsStatus",
    "openProjectWorkspace",
    "closeProjectWorkspace",
  );
  const { theme, toggleTheme, setTerminalOpen, studioChatScope, setStudioChatScope } =
    useUiStore();
  const appActivity = useAppAgentActivity();
  const isDesktop = useIsDesktop();
  const trafficLightInsetPx = useTrafficLightInsetPx();

  const panelMeta: Record<StandalonePanelKind, { label: string; icon: React.ReactNode }> = {
    chat:
      studioChatScope === "app"
        ? {
            label: l("总制片智能体", "App Producer"),
            icon: (
              <GlobeHemisphereWest
                size={12}
                weight="fill"
                style={{ color: "var(--cut-accent-blue)" }}
                className="shrink-0"
              />
            ),
          }
        : {
            label: l("编码智能体", "Coding Agent"),
            icon: (
              <Sparkle
                size={12}
                weight="fill"
                style={{ color: "var(--cut-accent-green)" }}
                className="shrink-0"
              />
            ),
          },
    script: {
      label: l("脚本", "Script"),
      icon: <TextAa size={12} style={{ color: "var(--cut-accent-green)" }} className="shrink-0" />,
    },
    brand_kit: {
      label: l("品牌规范", "Brand Kit"),
      icon: <Palette size={12} style={{ color: "var(--cut-accent-purple)" }} className="shrink-0" />,
    },
    reference: {
      label: l("参考视频", "Reference"),
      icon: <FilmStrip size={12} style={{ color: "var(--cut-accent-blue)" }} className="shrink-0" />,
    },
    terminal: {
      label: l("终端", "Terminal"),
      icon: <TerminalWindow size={12} style={{ color: "var(--cut-text-secondary)" }} className="shrink-0" />,
    },
  };

  const project = projects.find((p) => p.id === projectId) ?? null;
  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isProjectRunning = activeSession?.isRunning ?? false;
  const activeMeta = panelMeta[panel];
  const standaloneAppViewContext = useMemo<ActiveAppViewContext>(
    () => ({
      surface: "studio_workspace",
      activeProjectId: projectId,
      activeProjectName: project?.name ?? null,
    }),
    [projectId, project?.name],
  );

  useEffect(() => {
    useRehearsalStore.getState().setActiveProjectId(projectId, { role: "companion" });
    if (panel === "chat") {
      broadcastRehearsalQuery(projectId);
    }
    return () => {
      useRehearsalStore.getState().setActiveProjectId(null);
    };
  }, [panel, projectId]);

  useEffect(() => {
    if (panel !== "chat") return;
    return registerRehearsalShortcuts();
  }, [panel]);

  useEffect(() => {
    void loadProjects();
    void loadSkills();
    void loadAgentsStatus();
    void loadProjectFiles(projectId);
    void loadProjectResources(projectId, { force: true });
    void useReferencesStore.getState().loadReferences(projectId);
    void openProjectWorkspace(projectId);
    if (panel === "terminal") {
      setTerminalOpen(true);
    }
    return () => {
      closeProjectWorkspace();
    };
  }, [
    projectId,
    panel,
    loadProjects,
    loadSkills,
    loadAgentsStatus,
    loadProjectFiles,
    loadProjectResources,
    openProjectWorkspace,
    closeProjectWorkspace,
    setTerminalOpen,
  ]);

  return (
    <div
      data-cut-web-ui="true"
      data-standalone-panel={panel}
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      <header
        onDoubleClick={handleTitlebarDoubleClick}
        className={`h-9 px-2.5 flex items-center justify-between gap-1.5 shrink-0 ${
          isDesktop ? "cut-titlebar-drag" : ""
        }`}
        style={{
          background: "var(--cut-surface2)",
          borderBottom: "1px solid var(--cut-border)",
          ...(isDesktop && trafficLightInsetPx > 0
            ? { paddingLeft: trafficLightInsetPx + 8 }
            : {}),
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0 text-[12px]">
          <span
            className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border-light)",
            }}
            aria-hidden="true"
          >
            <FilmSlate size={12} weight="fill" style={{ color: "var(--cut-accent-green)" }} />
          </span>
          <span className="font-semibold hidden min-[340px]:inline shrink-0" style={{ color: "var(--cut-heading)" }}>
            Cut
          </span>
          <span className="hidden min-[340px]:inline shrink-0" style={{ color: "var(--cut-text-tertiary)" }}>
            ·
          </span>
          <span
            className="truncate hidden min-[300px]:inline"
            style={{ color: "var(--cut-text-secondary)" }}
            title={project?.name ?? projectId}
          >
            {project?.name ?? projectId}
          </span>
          <span
            className="cut-mono text-[10.5px] px-1.5 py-0.5 rounded inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-heading)",
            }}
          >
            {activeMeta.icon}
            <span>{activeMeta.label}</span>
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <a
            href={`#project/${encodeURIComponent(projectId)}`}
            data-testid="standalone-open-studio"
            className="cut-btn-ghost h-7 px-1.5 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
            title={l("返回完整视频工作台", "Open full Studio workspace")}
            aria-label={l("返回完整视频工作台", "Open full Studio workspace")}
          >
            <CornersIn size={13} />
            <span className="hidden min-[400px]:inline">{l("工作台", "Studio")}</span>
          </a>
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

      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {panel === "chat" && (
          <div className="flex-1 min-h-0 flex flex-col" style={{ background: "var(--cut-surface)" }}>
            <div
              data-testid="standalone-chat-scope-switcher"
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
                  data-testid="standalone-scope-tab-project"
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
                  {isProjectRunning && (
                    <span
                      className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                      style={{ background: "var(--cut-accent-green)" }}
                    />
                  )}
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={studioChatScope === "app"}
                  data-testid="standalone-scope-tab-app"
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
                      className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                      style={{
                        background: appActivity.needsApproval
                          ? "var(--cut-accent-amber)"
                          : "var(--cut-accent-green)",
                      }}
                    />
                  )}
                </button>
              </div>
            </div>
            <AgentControlsBar scope={studioChatScope} standalone />
            <ConversationThread scope={studioChatScope} standalone />
            <RichComposer
              scope={studioChatScope}
              appViewContext={studioChatScope === "app" ? standaloneAppViewContext : null}
            />
          </div>
        )}
        {panel === "script" && (
          <ScriptPanel
            projectId={projectId}
            standalone
            onClose={() => window.close()}
          />
        )}
        {panel === "brand_kit" && (
          <BrandKitPanel
            projectId={projectId}
            standalone
            onClose={() => window.close()}
          />
        )}
        {panel === "reference" && (
          <ReferencePanel
            projectId={projectId}
            standalone
            onClose={() => window.close()}
          />
        )}
        {panel === "terminal" && <TerminalDrawer projectId={projectId} standalone />}
      </main>
    </div>
  );
}
