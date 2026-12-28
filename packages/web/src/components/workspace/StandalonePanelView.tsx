import { useEffect } from "react";
import { Moon, Sun } from "@phosphor-icons/react";
import { registerRehearsalShortcuts } from "../../lib/rehearsalShortcuts";
import { broadcastRehearsalQuery } from "../../lib/windowSync";
import { useProjectStore } from "../../stores/projectStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { AgentControlsBar } from "../chat/AgentControlsBar";
import { ConversationThread } from "../chat/ConversationThread";
import { RichComposer } from "../chat/RichComposer";
import { BrandKitPanel } from "../panels/BrandKitPanel";
import { ReferencePanel } from "../panels/ReferencePanel";
import { ScriptPanel } from "../panels/ScriptPanel";
import { TerminalDrawer } from "../terminal/TerminalDrawer";

export type StandalonePanelKind = "chat" | "script" | "brand_kit" | "reference" | "terminal";

interface StandalonePanelViewProps {
  projectId: string;
  panel: StandalonePanelKind;
}

const PANEL_LABELS: Record<StandalonePanelKind, string> = {
  chat: "Coding Agent",
  script: "Script",
  brand_kit: "Brand Kit",
  reference: "Reference",
  terminal: "Terminal",
};

export function StandalonePanelView({ projectId, panel }: StandalonePanelViewProps) {
  const { projects, loadProjects, loadSkills, loadProjectFiles } = useProjectStore();
  const { loadAgentsStatus, openProjectWorkspace, closeProjectWorkspace } = useSessionStore();
  const { theme, toggleTheme, setTerminalOpen } = useUiStore();

  const project = projects.find((p) => p.id === projectId) ?? null;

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
    openProjectWorkspace,
    closeProjectWorkspace,
    setTerminalOpen,
  ]);

  return (
    <div
      data-standalone-panel={panel}
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      <header
        className="h-9 px-3 flex items-center justify-between gap-2 shrink-0"
        style={{
          background: "var(--cut-surface2)",
          borderBottom: "1px solid var(--cut-border)",
        }}
      >
        <div className="flex items-center gap-2 min-w-0 text-[12px]">
          <span className="font-semibold" style={{ color: "var(--cut-heading)" }}>
            Cut
          </span>
          <span style={{ color: "var(--cut-text-tertiary)" }}>·</span>
          <span className="truncate" style={{ color: "var(--cut-text-secondary)" }}>
            {project?.name ?? projectId}
          </span>
          <span style={{ color: "var(--cut-text-tertiary)" }}>·</span>
          <span
            className="cut-mono text-[11px] px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-heading)",
            }}
          >
            {PANEL_LABELS[panel]}
          </span>
        </div>

        <button
          type="button"
          onClick={toggleTheme}
          className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
          title={theme === "dark" ? "Switch to Warm Paper theme" : "Switch to Dark Studio theme"}
          aria-label="Toggle theme"
        >
          {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
        </button>
      </header>

      <main className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {panel === "chat" && (
          <div className="flex-1 min-h-0 flex flex-col" style={{ background: "var(--cut-surface)" }}>
            <AgentControlsBar standalone />
            <ConversationThread />
            <RichComposer />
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
