import { useCallback, useEffect, useState } from "react";
import { SpinnerGap } from "@phosphor-icons/react";
import { LoginScreen } from "./components/auth/LoginScreen";
import { HomeWorkspace } from "./components/home/HomeWorkspace";
import { SkillStudioModal } from "./components/modals/SkillStudioModal";
import { SettingsModal } from "./components/settings/SettingsModal";
import {
  StandalonePanelView,
  type StandalonePanelKind,
} from "./components/workspace/StandalonePanelView";
import { StudioWorkspace } from "./components/workspace/StudioWorkspace";
import { useAuthStore } from "./stores/authStore";
import { useUiStore } from "./stores/uiStore";

interface ParsedHashRoute {
  projectId: string | null;
  standalone: StandalonePanelKind | null;
}

const VALID_STANDALONE_PANELS = new Set<StandalonePanelKind>([
  "chat",
  "script",
  "brand_kit",
  "reference",
  "terminal",
]);

function parseHashRoute(hash: string): ParsedHashRoute {
  if (!hash.startsWith("#project/")) {
    return { projectId: null, standalone: null };
  }
  const rest = hash.slice("#project/".length);
  const qIdx = rest.indexOf("?");
  const rawId = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const query = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  if (!rawId || rawId.includes("/")) {
    return { projectId: null, standalone: null };
  }

  let projectId: string;
  try {
    projectId = decodeURIComponent(rawId);
  } catch {
    projectId = rawId;
  }

  const params = new URLSearchParams(query);
  const rawPanel = params.get("standalone") as StandalonePanelKind | null;
  const standalone =
    rawPanel && VALID_STANDALONE_PANELS.has(rawPanel) ? rawPanel : null;

  return { projectId, standalone };
}

export function App() {
  const { status, checking, checkAuth } = useAuthStore();
  const { settingsOpen, setSettingsOpen, skillStudioOpen, setSkillStudioOpen, setTerminalOpen } =
    useUiStore();

  const [route, setRoute] = useState<ParsedHashRoute>(() =>
    parseHashRoute(window.location.hash),
  );
  const [pendingInitialPrompt, setPendingInitialPrompt] = useState<{
    projectId: string;
    prompt: string;
  } | null>(null);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const handleOpenProject = useCallback((projectId: string, initialPrompt?: string) => {
    if (initialPrompt) {
      setPendingInitialPrompt({ projectId, prompt: initialPrompt });
    } else {
      setPendingInitialPrompt(null);
    }
    const nextHash = `#project/${encodeURIComponent(projectId)}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setRoute({ projectId, standalone: null });
  }, []);

  const handleBackHome = useCallback(() => {
    setPendingInitialPrompt(null);
    if (window.location.hash !== "#/" && window.location.hash !== "") {
      window.location.hash = "#/";
    }
    setRoute({ projectId: null, standalone: null });
  }, []);

  const consumeInitialPrompt = useCallback(() => {
    setPendingInitialPrompt(null);
  }, []);

  if (checking && !status) {
    return (
      <div
        className="h-screen w-screen flex items-center justify-center gap-2.5"
        style={{ background: "var(--cut-bg)", color: "var(--cut-text-secondary)" }}
      >
        <SpinnerGap size={16} className="animate-spin" style={{ color: "var(--cut-accent-green)" }} />
        <span className="text-[12.5px] cut-mono">Connecting to Cut…</span>
      </div>
    );
  }

  if (!status?.authenticated) {
    return <LoginScreen />;
  }

  if (route.projectId && route.standalone) {
    return (
      <>
        <StandalonePanelView
          key={`${route.projectId}:${route.standalone}`}
          projectId={route.projectId}
          panel={route.standalone}
        />
        <SettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
        />
        <SkillStudioModal
          open={skillStudioOpen}
          onClose={() => setSkillStudioOpen(false)}
        />
      </>
    );
  }

  const initialPromptForProject =
    route.projectId && pendingInitialPrompt?.projectId === route.projectId
      ? pendingInitialPrompt.prompt
      : null;

  return (
    <>
      {route.projectId ? (
        <StudioWorkspace
          key={route.projectId}
          projectId={route.projectId}
          pendingInitialPrompt={initialPromptForProject}
          onConsumeInitialPrompt={consumeInitialPrompt}
          onBackHome={handleBackHome}
          onSelectProject={handleOpenProject}
        />
      ) : (
        <HomeWorkspace onOpenProject={handleOpenProject} />
      )}

      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onOpenTerminal={route.projectId ? () => setTerminalOpen(true) : undefined}
      />

      <SkillStudioModal
        open={skillStudioOpen}
        onClose={() => setSkillStudioOpen(false)}
      />
    </>
  );
}
