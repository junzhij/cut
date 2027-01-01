import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  CutDesktopBridge,
  DesktopIngestTarget,
  DesktopLocale,
  DesktopNavigationCommand,
  DesktopPageActivity,
  DesktopProbeProfileInput,
  DesktopRuntimeState,
  DesktopSaveProfileInput,
  DesktopThemeMode,
  DesktopWindowAction,
} from "@cut/shared";

const platform: "darwin" | "linux" | "win32" =
  process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux";

const bridge: CutDesktopBridge = {
  isDesktop: true,
  platform,

  getState: () => ipcRenderer.invoke("cut-desktop:get-state"),

  onStateChange: (listener: (state: DesktopRuntimeState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopRuntimeState) => {
      listener(state);
    };
    ipcRenderer.on("cut-desktop:state-changed", handler);
    return () => {
      ipcRenderer.removeListener("cut-desktop:state-changed", handler);
    };
  },

  onNavigationCommand: (listener: (cmd: DesktopNavigationCommand) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, cmd: DesktopNavigationCommand) => {
      listener(cmd);
    };
    ipcRenderer.on("cut-desktop:navigation-command", handler);
    return () => {
      ipcRenderer.removeListener("cut-desktop:navigation-command", handler);
    };
  },

  listProfiles: () => ipcRenderer.invoke("cut-desktop:list-profiles"),
  saveProfile: (input: DesktopSaveProfileInput) =>
    ipcRenderer.invoke("cut-desktop:save-profile", input),
  deleteProfile: (profileId: string) =>
    ipcRenderer.invoke("cut-desktop:delete-profile", profileId),
  connectProfile: (profileId: string) =>
    ipcRenderer.invoke("cut-desktop:connect-profile", profileId),
  probeProfile: (input: DesktopProbeProfileInput) =>
    ipcRenderer.invoke("cut-desktop:probe-profile", input),
  restartLocalEngine: () => ipcRenderer.invoke("cut-desktop:restart-local-engine"),
  disconnectToShell: () => ipcRenderer.invoke("cut-desktop:disconnect-to-shell"),
  getActiveSessionToken: () => ipcRenderer.invoke("cut-desktop:get-active-session-token"),

  getPathForDroppedFile: (file: File): string | null => {
    try {
      const p = webUtils.getPathForFile(file);
      return typeof p === "string" && p.trim().length > 0 ? p : null;
    } catch {
      return null;
    }
  },

  pickDirectory: (options?: { title?: string; defaultPath?: string }) =>
    ipcRenderer.invoke("cut-desktop:pick-directory", options),

  pickFiles: (options?: { title?: string; multi?: boolean; extensions?: string[] }) =>
    ipcRenderer.invoke("cut-desktop:pick-files", options),

  ingestLocalFiles: (filePaths: string[], target: DesktopIngestTarget) =>
    ipcRenderer.invoke("cut-desktop:ingest-local-files", filePaths, target),

  downloadRenderToMac: (options: {
    url: string;
    filename?: string;
    projectName?: string;
    revealAfter?: boolean;
  }) => ipcRenderer.invoke("cut-desktop:download-render", options),

  revealInFinder: (localPath: string) =>
    ipcRenderer.invoke("cut-desktop:reveal-in-finder", localPath),

  openDownloadsDir: () => ipcRenderer.invoke("cut-desktop:open-downloads-dir"),

  syncThemeAndLocale: (options: { theme: DesktopThemeMode; locale: DesktopLocale }) =>
    ipcRenderer.invoke("cut-desktop:sync-theme-locale", options),

  windowAction: (action: DesktopWindowAction) =>
    ipcRenderer.invoke("cut-desktop:window-action", action),

  reportPageActivity: (activity: DesktopPageActivity) =>
    ipcRenderer.invoke("cut-desktop:report-page-activity", activity),
};

contextBridge.exposeInMainWorld("cutDesktop", bridge);
