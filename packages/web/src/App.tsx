import { useCallback, useEffect, useState } from "react";
import type { StudioHostHeaderState } from "@cut/studio";
import { SpinnerGap } from "@phosphor-icons/react";
import { LoginScreen } from "./components/auth/LoginScreen";
import { WorkstationCenterModal } from "./components/desktop/WorkstationCenterModal";
import { HomeWorkspace } from "./components/home/HomeWorkspace";
import { BrandKitStudioModal } from "./components/modals/BrandKitStudioModal";
import { CommandPaletteModal } from "./components/modals/CommandPaletteModal";
import { LibraryStudioModal } from "./components/modals/LibraryStudioModal";
import { TemplateMarketModal } from "./components/modals/TemplateMarketModal";
import { SkillStudioModal } from "./components/modals/SkillStudioModal";
import { SettingsModal } from "./components/settings/SettingsModal";
import {
  StandalonePanelView,
  type StandalonePanelKind,
} from "./components/workspace/StandalonePanelView";
import { StudioWorkspace } from "./components/workspace/StudioWorkspace";
import { isBlockingModalOpen } from "./hooks/useModalFocusTrap";
import { api } from "./lib/api";
import {
  getDesktopBridge,
  initDesktopBridge,
  useDesktopStore,
  useIsDesktop,
} from "./lib/desktopBridge";
import { isImeComposing, useI18n } from "./lib/i18n";
import { subscribeBrandKitSync, subscribeLibrarySync, subscribeLocaleSync } from "./lib/windowSync";
import { useAuthStore } from "./stores/authStore";
import { useAppSessionStore } from "./stores/appSessionStore";
import { composerDraftKey, useComposerDraftStore } from "./stores/composerDraftStore";
import { useBrandKitStore } from "./stores/brandKitStore";
import { useLibraryStore } from "./stores/libraryStore";
import { useProjectStore } from "./stores/projectStore";
import { useReferencesStore } from "./stores/referencesStore";
import { useUiStore } from "./stores/uiStore";

export interface PendingRevealTarget {
  projectId: string;
  path: string;
  line?: number;
  endLine?: number;
  col?: number;
}

interface ParsedHashRoute {
  projectId: string | null;
  standalone: StandalonePanelKind | null;
  reveal: PendingRevealTarget | null;
}

const VALID_STANDALONE_PANELS = new Set<StandalonePanelKind>([
  "chat",
  "script",
  "brand_kit",
  "reference",
  "terminal",
]);

function parsePositiveIntParam(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function parseHashRoute(hash: string): ParsedHashRoute {
  if (!hash.startsWith("#project/")) {
    return { projectId: null, standalone: null, reveal: null };
  }
  const rest = hash.slice("#project/".length);
  const qIdx = rest.indexOf("?");
  const rawId = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const query = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  if (!rawId || rawId.includes("/")) {
    return { projectId: null, standalone: null, reveal: null };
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
  const rawReveal = params.get("reveal")?.trim() ?? "";
  const reveal: PendingRevealTarget | null = rawReveal
    ? {
        projectId,
        path: rawReveal,
        line: parsePositiveIntParam(params.get("line")),
        endLine: parsePositiveIntParam(params.get("endLine")),
        col: parsePositiveIntParam(params.get("col")),
      }
    : null;

  return { projectId, standalone, reveal };
}

export function App() {
  const { l } = useI18n();
  const { status, initialized, checking, checkAuth } = useAuthStore();
  const {
    settingsOpen,
    setSettingsOpen,
    skillStudioOpen,
    setSkillStudioOpen,
    brandKitStudioOpen,
    brandKitStudioInitialId,
    setBrandKitStudioOpen,
    libraryStudioOpen,
    libraryStudioMode,
    libraryStudioInitialItemId,
    libraryStudioInitialFolderId,
    setLibraryStudioOpen,
    templateMarketOpen,
    setTemplateMarketOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    workstationCenterOpen,
    setWorkstationCenterOpen,
    setTerminalOpen,
    setLocale,
  } = useUiStore();
  const isDesktop = useIsDesktop();
  const desktopToast = useDesktopStore((s) => s.toast);
  const dismissDesktopToast = useDesktopStore((s) => s.dismissToast);

  const [route, setRoute] = useState<ParsedHashRoute>(() =>
    parseHashRoute(window.location.hash),
  );
  const [pendingReveal, setPendingReveal] = useState<PendingRevealTarget | null>(
    () => parseHashRoute(window.location.hash).reveal,
  );
  const [studioHeaderState, setStudioHeaderState] = useState<StudioHostHeaderState | null>(null);
  const [pendingInitialPrompt, setPendingInitialPrompt] = useState<{
    projectId: string;
    prompt: string;
  } | null>(null);

  useEffect(() => {
    const unsubDesktop = initDesktopBridge();
    void checkAuth();
    return () => unsubDesktop();
  }, [checkAuth]);

  // Keep Global Application Producer session alive across all routes while authenticated
  useEffect(() => {
    if (status?.authenticated) {
      void useAppSessionStore.getState().ensureInitialized();
    } else if (initialized) {
      useAppSessionStore.getState().teardownOnLogout();
    }
  }, [status?.authenticated, initialized]);

  // Cross-tab & pop-out window live locale sync
  useEffect(() => {
    return subscribeLocaleSync((nextLocale) => {
      setLocale(nextLocale, { broadcast: false, persist: true });
    });
  }, [setLocale]);

  // Cross-tab & pop-out window live Brand Kit library & project drift sync
  useEffect(() => {
    return subscribeBrandKitSync((payload) => {
      const store = useBrandKitStore.getState();
      if (payload.scope === "global") {
        void store.loadGlobalKits().finally(() => {
          store.bumpRevision({ broadcast: false });
        });
      } else if (payload.scope === "project" && payload.projectId) {
        if (payload.replaced) {
          store.notifyProjectMounted(payload.projectId, payload.bound ?? true, {
            broadcast: false,
          });
        } else {
          if (typeof payload.bound === "boolean") {
            store.setProjectBound(payload.projectId, payload.bound);
          }
          store.bumpRevision({ broadcast: false });
        }
      }
    });
  }, []);

  // Cross-tab & pop-out window live Global Library sync
  useEffect(() => {
    return subscribeLibrarySync(() => {
      if (useUiStore.getState().libraryStudioOpen) {
        void useLibraryStore.getState().refreshAll();
      }
    });
  }, []);

  // Hydrate server-persisted locale on fresh devices when neither URL ?lang= nor localStorage is set
  useEffect(() => {
    if (!status?.authenticated) return;
    try {
      const hasUrlLang =
        new URLSearchParams(window.location.search).has("lang") ||
        (window.location.hash.includes("?") &&
          new URLSearchParams(window.location.hash.split("?")[1] ?? "").has("lang"));
      const hasSaved = localStorage.getItem("cut.locale") !== null;
      if (hasUrlLang || hasSaved) return;
    } catch {
      return;
    }
    void api
      .getSettings()
      .then((s) => {
        if (s.locale === "zh-CN" || s.locale === "en") {
          setLocale(s.locale, { broadcast: false, persist: false });
        }
      })
      .catch(() => {});
  }, [status?.authenticated, setLocale]);

  // Global Cmd/Ctrl+K (Command Palette) & Cmd/Ctrl+J (App Producer Agent) shortcuts
  useEffect(() => {
    if (!status?.authenticated || route.standalone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      const key = e.key.toLowerCase();
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && key === "k") {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(".xterm, .cm-editor")) return;
        e.preventDefault();
        const ui = useUiStore.getState();
        const nextOpen = !ui.commandPaletteOpen;
        if (nextOpen) {
          if (ui.settingsOpen) ui.setSettingsOpen(false);
          if (ui.skillStudioOpen) ui.setSkillStudioOpen(false);
          if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
          if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
          if (ui.templateMarketOpen) ui.setTemplateMarketOpen(false);
          if (ui.importModalOpen) ui.setImportModalOpen(false);
          if (ui.workstationCenterOpen) ui.setWorkstationCenterOpen(false);
        }
        setCommandPaletteOpen(nextOpen);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && key === "j") {
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(".xterm, .cm-editor")) return;
        e.preventDefault();
        const ui = useUiStore.getState();
        if (ui.libraryStudioOpen) {
          ui.toggleLibraryAiOpen();
        } else if (ui.brandKitStudioOpen) {
          ui.toggleBrandAiOpen();
        } else if (isBlockingModalOpen()) {
          // Panels behind a dialog must not change unseen
          return;
        } else if (route.projectId) {
          if (ui.leftSidebarCollapsed) {
            ui.setLeftSidebarCollapsed(false);
            ui.setStudioChatScope("app");
          } else {
            ui.toggleStudioChatScope();
          }
        } else {
          if (window.innerWidth < 1024) {
            ui.setHomeCreationTab(ui.homeCreationTab === "producer" ? "make" : "producer");
          } else if (ui.homeCreationTab === "producer") {
            ui.setHomeCreationTab("make");
          } else {
            ui.toggleHomeProducerSidebar();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status?.authenticated, route.standalone, route.projectId, setCommandPaletteOpen]);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHashRoute(window.location.hash);
      setRoute(parsed);
      if (parsed.reveal) {
        setPendingReveal(parsed.reveal);
      }
      if (!parsed.projectId) {
        // Browser Back to Home must leave the same clean state as the in-app Home button
        setPendingInitialPrompt(null);
        setPendingReveal(null);
        setStudioHeaderState(null);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Ensure global drag flag resets cleanly on dragend/drop across Home, Modals & StudioWorkspace
  useEffect(() => {
    const resetDrag = () => {
      import("@cut/studio").then((m) => m.setGlobalResourceDragging(false)).catch(() => {});
    };
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
    };
  }, []);

  const handleOpenProject = useCallback((projectId: string, initialPrompt?: string) => {
    const ui = useUiStore.getState();
    if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
    if (ui.templateMarketOpen) ui.setTemplateMarketOpen(false);
    if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
    if (ui.commandPaletteOpen) ui.setCommandPaletteOpen(false);
    if (ui.skillStudioOpen) ui.setSkillStudioOpen(false);
    if (ui.settingsOpen) ui.setSettingsOpen(false);
    if (ui.importModalOpen) ui.setImportModalOpen(false);
    if (initialPrompt) {
      setPendingInitialPrompt({ projectId, prompt: initialPrompt });
    } else {
      setPendingInitialPrompt(null);
    }
    const nextHash = `#project/${encodeURIComponent(projectId)}`;
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setRoute({ projectId, standalone: null, reveal: null });
  }, []);

  const handleAskAgent = useCallback(
    (request: string) => {
      const ui = useUiStore.getState();
      const scope = route.projectId ? "project" : "app";
      const draft =
        useComposerDraftStore.getState().drafts[composerDraftKey(scope, route.projectId)];
      // What the person already typed stays in front of the request
      const text = draft?.prompt.trim() ? `${draft.prompt.trimEnd()}\n${request}` : request;
      if (route.projectId) {
        ui.setLeftSidebarCollapsed(false);
        ui.setStudioChatScope("project");
        ui.requestComposerDraftInsert(text);
        return;
      }
      if (window.innerWidth < 1024) ui.setHomeCreationTab("producer");
      else if (ui.homeCreationTab !== "producer") ui.setHomeProducerSidebarOpen(true);
      useAppSessionStore.getState().requestComposerDraftInsert(text);
    },
    [route.projectId],
  );

  const handleBackHome = useCallback(() => {
    setPendingInitialPrompt(null);
    setPendingReveal(null);
    setStudioHeaderState(null);
    if (window.location.hash !== "#/" && window.location.hash !== "") {
      window.location.hash = "#/";
    }
    setRoute({ projectId: null, standalone: null, reveal: null });
  }, []);

  const consumeInitialPrompt = useCallback(() => {
    setPendingInitialPrompt(null);
  }, []);

  const consumePendingReveal = useCallback(() => {
    setPendingReveal(null);
  }, []);

  const desktopOverlay = isDesktop ? (
    <>
      <WorkstationCenterModal
        open={workstationCenterOpen}
        onClose={() => setWorkstationCenterOpen(false)}
      />
      {desktopToast && (
        <div
          data-testid="desktop-render-toast"
          className="fixed bottom-4 right-4 z-[140] max-w-[360px] rounded-xl px-3.5 py-2.5 flex items-center gap-3 shadow-lg"
          style={{
            background: "var(--cut-surface)",
            border: `1px solid ${
              desktopToast.isError
                ? "var(--cut-accent-red-border)"
                : "var(--cut-accent-green-border)"
            }`,
            boxShadow: "var(--cut-shadow-lg)",
            color: "var(--cut-text)",
          }}
        >
          <div className="min-w-0 flex-1">
            <div
              className="text-[12px] font-semibold truncate"
              style={{
                color: desktopToast.isError ? "var(--cut-accent-red)" : "var(--cut-heading)",
              }}
            >
              {desktopToast.title}
            </div>
            <div
              className="text-[11px] cut-mono truncate mt-0.5"
              style={{ color: "var(--cut-text-secondary)" }}
              title={desktopToast.savedPath ?? desktopToast.detail}
            >
              {desktopToast.detail}
            </div>
          </div>
          {desktopToast.savedPath && (
            <button
              type="button"
              data-testid="desktop-toast-reveal-btn"
              onClick={() => {
                const bridge = getDesktopBridge();
                if (bridge && desktopToast.savedPath) {
                  void bridge.revealInFinder(desktopToast.savedPath);
                }
              }}
              className="cut-btn-secondary h-7 px-2.5 text-[11px] shrink-0 whitespace-nowrap"
            >
              {l("在访达中显示", "Reveal in Finder")}
            </button>
          )}
          <button
            type="button"
            onClick={dismissDesktopToast}
            className="cut-btn-ghost h-6 px-1.5 text-[11px] shrink-0"
            aria-label={l("关闭通知", "Dismiss")}
          >
            ×
          </button>
        </div>
      )}
    </>
  ) : null;

  if (!initialized && checking && !status) {
    return (
      <>
        <div
          className="h-screen w-screen flex items-center justify-center gap-2.5"
          style={{ background: "var(--cut-bg)", color: "var(--cut-text-secondary)" }}
        >
          <SpinnerGap size={16} className="animate-spin" style={{ color: "var(--cut-accent-green)" }} />
          <span className="text-[12.5px] cut-mono">{l("正在连接 Cut 服务…", "Connecting to Cut…")}</span>
        </div>
        {desktopOverlay}
      </>
    );
  }

  if (!status?.authenticated) {
    return (
      <>
        <LoginScreen />
        {desktopOverlay}
      </>
    );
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
        <BrandKitStudioModal
          open={brandKitStudioOpen}
          initialKitId={brandKitStudioInitialId}
          activeProjectId={route.projectId}
          onOpenProject={handleOpenProject}
          onClose={() => setBrandKitStudioOpen(false)}
        />
        <LibraryStudioModal
          open={libraryStudioOpen}
          mode={libraryStudioMode}
          initialItemId={libraryStudioInitialItemId}
          initialFolderId={libraryStudioInitialFolderId}
          activeProjectId={route.projectId}
          onOpenProject={handleOpenProject}
          onClose={() => setLibraryStudioOpen(false)}
        />
        {desktopOverlay}
      </>
    );
  }

  const initialPromptForProject =
    route.projectId && pendingInitialPrompt?.projectId === route.projectId
      ? pendingInitialPrompt.prompt
      : null;

  const pendingRevealForProject =
    route.projectId && pendingReveal?.projectId === route.projectId
      ? pendingReveal
      : null;

  return (
    <>
      {route.projectId ? (
        <StudioWorkspace
          key={route.projectId}
          projectId={route.projectId}
          pendingInitialPrompt={initialPromptForProject}
          onConsumeInitialPrompt={consumeInitialPrompt}
          pendingReveal={pendingRevealForProject}
          onConsumePendingReveal={consumePendingReveal}
          onBackHome={handleBackHome}
          onSelectProject={handleOpenProject}
          onStudioHeaderStateChange={setStudioHeaderState}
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

      <BrandKitStudioModal
        open={brandKitStudioOpen}
        initialKitId={brandKitStudioInitialId}
        activeProjectId={route.projectId}
        onOpenProject={handleOpenProject}
        onClose={() => setBrandKitStudioOpen(false)}
      />

      <LibraryStudioModal
        open={libraryStudioOpen}
        mode={libraryStudioMode}
        initialItemId={libraryStudioInitialItemId}
        initialFolderId={libraryStudioInitialFolderId}
        activeProjectId={route.projectId}
        onOpenProject={handleOpenProject}
        onClose={() => setLibraryStudioOpen(false)}
        onProjectAssetImported={(_relPath, target) => {
          if (!route.projectId) return;
          void useProjectStore.getState().loadProjectResources(route.projectId, { force: true });
          if (target === "reference") {
            void useReferencesStore.getState().loadReferences(route.projectId);
          }
        }}
      />

      <TemplateMarketModal
        open={templateMarketOpen}
        inProject={Boolean(route.projectId)}
        onInsert={studioHeaderState?.insertTemplate ?? null}
        onAskAgent={handleAskAgent}
        onClose={() => setTemplateMarketOpen(false)}
      />

      <CommandPaletteModal
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        activeProjectId={route.projectId}
        studioHeaderState={studioHeaderState}
        onOpenProject={handleOpenProject}
        onBackHome={handleBackHome}
      />
      {desktopOverlay}
    </>
  );
}
