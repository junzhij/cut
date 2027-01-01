import type React from "react";
import type {
  CutDesktopBridge,
  DesktopIngestResult,
  DesktopIngestTarget,
  DesktopNavigationCommand,
  DesktopRuntimeState,
} from "@cut/shared";
import { create } from "zustand";
import { useAppSessionStore } from "../stores/appSessionStore";
import { useProjectStore } from "../stores/projectStore";
import { useSessionStore } from "../stores/sessionStore";
import { useUiStore } from "../stores/uiStore";

export interface DesktopToastNotification {
  id: string;
  title: string;
  detail: string;
  savedPath?: string;
  isError?: boolean;
}

interface DesktopBridgeStoreState {
  isDesktop: boolean;
  state: DesktopRuntimeState | null;
  toast: DesktopToastNotification | null;
  setState: (state: DesktopRuntimeState) => void;
  showToast: (toast: Omit<DesktopToastNotification, "id">) => void;
  dismissToast: () => void;
}

export function getDesktopBridge(): CutDesktopBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = window.cutDesktop;
  return bridge && bridge.isDesktop ? bridge : null;
}

export const useDesktopStore = create<DesktopBridgeStoreState>((set) => ({
  isDesktop: Boolean(getDesktopBridge()),
  state: null,
  toast: null,
  setState: (state) => set({ isDesktop: true, state }),
  showToast: (toast) =>
    set({
      toast: {
        ...toast,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      },
    }),
  dismissToast: () => set({ toast: null }),
}));

export function useDesktopState(): DesktopRuntimeState | null {
  return useDesktopStore((s) => s.state);
}

export function useIsDesktop(): boolean {
  return useDesktopStore((s) => s.isDesktop);
}

export function useTrafficLightInsetPx(): number {
  return useDesktopStore((s) => s.state?.trafficLightInsetPx ?? 0);
}

/** Tell the app what the chats hold, so its log can say so when this page freezes. */
function reportPageActivity(bridge: CutDesktopBridge): () => void {
  if (!bridge.reportPageActivity) return () => {};
  let lastSent = "";
  const report = () => {
    const project = useSessionStore.getState().turns;
    const app = useAppSessionStore.getState().turns;
    const activity = {
      projectTurns: project.length,
      projectRunning: project.at(-1)?.status === "running",
      appTurns: app.length,
      appRunning: app.at(-1)?.status === "running",
    };
    const key = JSON.stringify(activity);
    if (key === lastSent) return;
    lastSent = key;
    void bridge.reportPageActivity?.(activity).catch(() => {});
  };
  report();
  const unsubs = [useSessionStore.subscribe(report), useAppSessionStore.subscribe(report)];
  return () => unsubs.forEach((unsub) => unsub());
}

let initialized = false;
let cleanupFns: Array<() => void> = [];
let toastTimer: ReturnType<typeof setTimeout> | null = null;
const downloadedRenderUrls = new Set<string>();

function scheduleToastDismiss(): void {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    useDesktopStore.getState().dismissToast();
    toastTimer = null;
  }, 6500);
}

export function closeAllBlockingModals(ui = useUiStore.getState()): void {
  if (ui.settingsOpen) ui.setSettingsOpen(false);
  if (ui.skillStudioOpen) ui.setSkillStudioOpen(false);
  if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
  if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
  if (ui.templateMarketOpen) ui.setTemplateMarketOpen(false);
  if (ui.importModalOpen) ui.setImportModalOpen(false);
  if (ui.commandPaletteOpen) ui.setCommandPaletteOpen(false);
  if (ui.workstationCenterOpen) ui.setWorkstationCenterOpen(false);
}

export function handleNavigationCommand(cmd: DesktopNavigationCommand): void {
  const ui = useUiStore.getState();
  switch (cmd.action) {
    case "open_workstation_center":
      closeAllBlockingModals(ui);
      ui.setWorkstationCenterOpen(true);
      break;
    case "open_global_library":
      closeAllBlockingModals(ui);
      ui.openLibraryStudio();
      break;
    case "open_brand_studio":
      closeAllBlockingModals(ui);
      ui.openBrandKitStudio();
      break;
    case "open_settings":
      closeAllBlockingModals(ui);
      ui.setSettingsOpen(true);
      break;
    case "new_project": {
      closeAllBlockingModals(ui);
      if (typeof window !== "undefined") {
        if (window.location.hash.startsWith("#project/")) {
          window.location.hash = "#/";
        }
        window.requestAnimationFrame(() => {
          ui.setHomeCreationTab("make");
          const input = document.querySelector<HTMLTextAreaElement>(
            '[data-cut-home-prompt="true"], textarea',
          );
          input?.focus();
        });
      }
      break;
    }
    case "toggle_app_producer": {
      if (ui.libraryStudioOpen) {
        ui.toggleLibraryAiOpen();
      } else if (ui.brandKitStudioOpen) {
        ui.toggleBrandAiOpen();
      } else if (
        typeof window !== "undefined" &&
        window.location.hash.startsWith("#project/")
      ) {
        if (ui.leftSidebarCollapsed) {
          ui.setLeftSidebarCollapsed(false);
          ui.setStudioChatScope("app");
        } else {
          ui.toggleStudioChatScope();
        }
      } else if (typeof window !== "undefined" && window.innerWidth < 1024) {
        ui.setHomeCreationTab(ui.homeCreationTab === "producer" ? "make" : "producer");
      } else if (ui.homeCreationTab === "producer") {
        ui.setHomeCreationTab("make");
      } else {
        ui.toggleHomeProducerSidebar();
      }
      break;
    }
  }
}

export function initDesktopBridge(): () => void {
  const bridge = getDesktopBridge();
  if (!bridge) return () => {};
  if (initialized) {
    return () => {
      for (const fn of cleanupFns) fn();
      cleanupFns = [];
      initialized = false;
    };
  }
  initialized = true;

  let prevTheme = useUiStore.getState().theme;
  let prevLocale = useUiStore.getState().locale;
  let initialSyncSettled = false;

  void bridge
    .syncThemeAndLocale({ theme: prevTheme, locale: prevLocale })
    .catch(() => {})
    .finally(() => {
      initialSyncSettled = true;
    });

  void bridge
    .getState()
    .then((state) => {
      useDesktopStore.getState().setState(state);
    })
    .catch(() => {});

  const unsubState = bridge.onStateChange((state) => {
    useDesktopStore.getState().setState(state);
    if (!initialSyncSettled) return;

    const ui = useUiStore.getState();
    if (state.theme !== ui.theme) {
      prevTheme = state.theme;
      ui.setTheme(state.theme);
    }
    if (state.locale !== ui.locale) {
      prevLocale = state.locale;
      ui.setLocale(state.locale, { broadcast: false, persist: false });
    }
  });

  const unsubActivity = reportPageActivity(bridge);

  const unsubNav = bridge.onNavigationCommand((cmd) => {
    handleNavigationCommand(cmd);
  });

  const unsubUi = useUiStore.subscribe((next) => {
    if (next.theme !== prevTheme || next.locale !== prevLocale) {
      prevTheme = next.theme;
      prevLocale = next.locale;
      void bridge.syncThemeAndLocale({ theme: next.theme, locale: next.locale }).catch(() => {});
    }
  });

  const onRenderComplete = (ev: Event) => {
    const detail = (
      ev as CustomEvent<{
        projectId?: string;
        jobId?: string;
        filename?: string;
        url?: string;
      }>
    ).detail;
    if (!detail?.url) return;

    const currentBridge = getDesktopBridge();
    if (!currentBridge) return;
    const runtime = useDesktopStore.getState().state;
    if (runtime && !runtime.activeProfile.autoDownloadRenders) {
      return;
    }

    const dedupeKey = `${detail.jobId ?? ""}:${detail.url}`;
    if (downloadedRenderUrls.has(dedupeKey)) return;
    downloadedRenderUrls.add(dedupeKey);

    const projectName = detail.projectId
      ? useProjectStore.getState().projects.find((p) => p.id === detail.projectId)?.name
      : undefined;

    void currentBridge
      .downloadRenderToMac({
        url: detail.url,
        filename: detail.filename,
        projectName,
        revealAfter: false,
      })
      .then((artifact) => {
        const loc = useUiStore.getState().locale;
        useDesktopStore.getState().showToast({
          title: loc === "zh-CN" ? "成片已自动导出到本地目录" : "Render saved to Mac",
          detail: artifact.filename,
          savedPath: artifact.savedPath,
        });
        scheduleToastDismiss();
      })
      .catch((err) => {
        const loc = useUiStore.getState().locale;
        useDesktopStore.getState().showToast({
          title: loc === "zh-CN" ? "自动导出视频失败" : "Auto-download failed",
          detail: err instanceof Error ? err.message : String(err),
          isError: true,
        });
        scheduleToastDismiss();
      });
  };

  window.addEventListener("cut:render-complete", onRenderComplete);

  cleanupFns = [
    unsubState,
    unsubNav,
    unsubUi,
    () => window.removeEventListener("cut:render-complete", onRenderComplete),
  ];

  return () => {
    for (const fn of cleanupFns) fn();
    cleanupFns = [];
    initialized = false;
  };
}

/**
 * Extracts local filesystem paths for dropped Files when running inside Electron.
 * Returns null if not in desktop mode or if any file lacks a resolvable disk path.
 */
export function extractDroppedFilePaths(files: FileList | File[]): string[] | null {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const list = Array.from(files);
  if (list.length === 0) return null;
  const paths: string[] = [];
  for (const file of list) {
    try {
      const p = bridge.getPathForDroppedFile(file);
      if (!p || !p.trim()) return null;
      paths.push(p);
    } catch {
      return null;
    }
  }
  return paths.length > 0 ? paths : null;
}

/**
 * Attempts direct disk ingest via Electron main process for Finder-dropped files.
 * Returns null when desktop bridge or disk paths are unavailable so caller falls back to FormData.
 */
export async function tryDesktopIngestDroppedFiles(
  files: FileList | File[],
  target: DesktopIngestTarget,
): Promise<DesktopIngestResult | null> {
  const bridge = getDesktopBridge();
  if (!bridge) return null;
  const paths = extractDroppedFilePaths(files);
  if (!paths) return null;
  return bridge.ingestLocalFiles(paths, target);
}

const INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [role="option"], .cut-titlebar-nodrag';

export function handleTitlebarDoubleClick(e: React.MouseEvent<HTMLElement>): void {
  const bridge = getDesktopBridge();
  if (!bridge) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest(INTERACTIVE_SELECTOR)) return;
  void bridge.windowAction("doubleClickTitlebar").catch(() => {});
}
