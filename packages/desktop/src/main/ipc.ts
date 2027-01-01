import { createRequire } from "node:module";
import type {
  DesktopIngestResult,
  DesktopIngestTarget,
  DesktopLocale,
  DesktopPageActivity,
  DesktopProbeProfileInput,
  DesktopProbeResult,
  DesktopRuntimeState,
  DesktopSaveProfileInput,
  DesktopThemeMode,
  DesktopWindowAction,
  DesktopWorkstationProfile,
  DesktopDownloadedArtifact,
} from "@cut/shared";
import type { ConnectionSupervisor } from "./connectionSupervisor.js";
import type { FileIngestor } from "./fileIngest.js";
import type { ProfileStore } from "./profileStore.js";
import type { RenderDownloader } from "./renderDownloader.js";
import type { WindowManager } from "./windowManager.js";

function loadElectronModule(): typeof import("electron") {
  const req = typeof require === "function" ? require : createRequire(process.cwd() + "/package.json");
  return req("electron") as typeof import("electron");
}

export const IPC_CHANNELS = {
  GET_STATE: "cut-desktop:get-state",
  STATE_CHANGED: "cut-desktop:state-changed",
  NAVIGATION_COMMAND: "cut-desktop:navigation-command",
  LIST_PROFILES: "cut-desktop:list-profiles",
  SAVE_PROFILE: "cut-desktop:save-profile",
  DELETE_PROFILE: "cut-desktop:delete-profile",
  CONNECT_PROFILE: "cut-desktop:connect-profile",
  PROBE_PROFILE: "cut-desktop:probe-profile",
  RESTART_LOCAL_ENGINE: "cut-desktop:restart-local-engine",
  DISCONNECT_TO_SHELL: "cut-desktop:disconnect-to-shell",
  GET_ACTIVE_SESSION_TOKEN: "cut-desktop:get-active-session-token",
  PICK_DIRECTORY: "cut-desktop:pick-directory",
  PICK_FILES: "cut-desktop:pick-files",
  INGEST_LOCAL_FILES: "cut-desktop:ingest-local-files",
  DOWNLOAD_RENDER: "cut-desktop:download-render",
  REVEAL_IN_FINDER: "cut-desktop:reveal-in-finder",
  OPEN_DOWNLOADS_DIR: "cut-desktop:open-downloads-dir",
  SYNC_THEME_LOCALE: "cut-desktop:sync-theme-locale",
  WINDOW_ACTION: "cut-desktop:window-action",
  REPORT_PAGE_ACTIVITY: "cut-desktop:report-page-activity",
} as const;

export function isIpcOriginAllowed(
  senderFrameUrl: string | undefined | null,
  activeOrigin: string | null,
  shellHtmlUrl: string,
  requireActiveOrigin = false,
): boolean {
  if (!senderFrameUrl || typeof senderFrameUrl !== "string") {
    return false;
  }

  let senderParsed: URL;
  try {
    senderParsed = new URL(senderFrameUrl);
  } catch {
    return false;
  }

  if (requireActiveOrigin) {
    if (!activeOrigin || !senderParsed.origin || senderParsed.origin === "null") return false;
    try {
      const activeParsed = new URL(activeOrigin);
      return (
        (senderParsed.protocol === "http:" || senderParsed.protocol === "https:") &&
        senderParsed.origin === activeParsed.origin
      );
    } catch {
      return false;
    }
  }

  if (senderParsed.protocol === "file:") {
    try {
      const shellParsed = new URL(shellHtmlUrl);
      if (
        shellParsed.protocol === "file:" &&
        senderParsed.hostname === shellParsed.hostname &&
        senderParsed.pathname === shellParsed.pathname
      ) {
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }

  // Opaque sandboxed iframes (e.g. Studio frame-token preview) have origin === "null"
  if (!senderParsed.origin || senderParsed.origin === "null") {
    return false;
  }

  if (activeOrigin && (senderParsed.protocol === "http:" || senderParsed.protocol === "https:")) {
    try {
      const activeParsed = new URL(activeOrigin);
      return senderParsed.origin === activeParsed.origin;
    } catch {
      return false;
    }
  }

  return false;
}

export interface IpcContext {
  supervisor: ConnectionSupervisor;
  profileStore: ProfileStore;
  fileIngestor: FileIngestor;
  renderDownloader: RenderDownloader;
  windowManager: WindowManager;
  onPageActivity?: (contentsId: number, activity: DesktopPageActivity) => void;
  dialogOverride?: {
    showOpenDialog(
      win: Electron.BrowserWindow | undefined,
      options: Electron.OpenDialogOptions,
    ): Promise<Electron.OpenDialogReturnValue>;
  };
}

export type IpcInvokeEventLike = {
  senderFrame?: { url?: string } | null;
  sender?: Electron.WebContents;
};

export type IpcHandlerMap = {
  [IPC_CHANNELS.GET_STATE]: (event: IpcInvokeEventLike) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.LIST_PROFILES]: (event: IpcInvokeEventLike) => Promise<DesktopWorkstationProfile[]>;
  [IPC_CHANNELS.SAVE_PROFILE]: (
    event: IpcInvokeEventLike,
    input: DesktopSaveProfileInput,
  ) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.DELETE_PROFILE]: (
    event: IpcInvokeEventLike,
    profileId: string,
  ) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.CONNECT_PROFILE]: (
    event: IpcInvokeEventLike,
    profileId: string,
  ) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.PROBE_PROFILE]: (
    event: IpcInvokeEventLike,
    input: DesktopProbeProfileInput,
  ) => Promise<DesktopProbeResult>;
  [IPC_CHANNELS.RESTART_LOCAL_ENGINE]: (event: IpcInvokeEventLike) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.DISCONNECT_TO_SHELL]: (event: IpcInvokeEventLike) => Promise<DesktopRuntimeState>;
  [IPC_CHANNELS.GET_ACTIVE_SESSION_TOKEN]: (event: IpcInvokeEventLike) => Promise<string | null>;
  [IPC_CHANNELS.PICK_DIRECTORY]: (
    event: IpcInvokeEventLike,
    options?: { title?: string; defaultPath?: string },
  ) => Promise<string | null>;
  [IPC_CHANNELS.PICK_FILES]: (
    event: IpcInvokeEventLike,
    options?: { title?: string; multi?: boolean; extensions?: string[] },
  ) => Promise<string[]>;
  [IPC_CHANNELS.INGEST_LOCAL_FILES]: (
    event: IpcInvokeEventLike,
    filePaths: string[],
    target: DesktopIngestTarget,
  ) => Promise<DesktopIngestResult>;
  [IPC_CHANNELS.DOWNLOAD_RENDER]: (
    event: IpcInvokeEventLike,
    options: { url: string; filename?: string; projectName?: string; revealAfter?: boolean },
  ) => Promise<DesktopDownloadedArtifact>;
  [IPC_CHANNELS.REVEAL_IN_FINDER]: (
    event: IpcInvokeEventLike,
    localPath: string,
  ) => Promise<boolean>;
  [IPC_CHANNELS.OPEN_DOWNLOADS_DIR]: (event: IpcInvokeEventLike) => Promise<string>;
  [IPC_CHANNELS.SYNC_THEME_LOCALE]: (
    event: IpcInvokeEventLike,
    options: { theme: DesktopThemeMode; locale: DesktopLocale },
  ) => Promise<void>;
  [IPC_CHANNELS.WINDOW_ACTION]: (
    event: IpcInvokeEventLike,
    action: DesktopWindowAction,
  ) => Promise<void>;
  [IPC_CHANNELS.REPORT_PAGE_ACTIVITY]: (
    event: IpcInvokeEventLike,
    activity: DesktopPageActivity,
  ) => Promise<void>;
};

export function createIpcHandlers(ctx: IpcContext): IpcHandlerMap {
  const assertOrigin = (event: IpcInvokeEventLike, requireActiveOrigin = false): void => {
    const allowed = isIpcOriginAllowed(
      event.senderFrame?.url,
      ctx.supervisor.getActiveOrigin(),
      ctx.windowManager.shellHtmlUrl,
      requireActiveOrigin,
    );
    if (!allowed) {
      throw new Error("IPC origin denied");
    }
  };

  const getDialog = () => {
    if (ctx.dialogOverride) return ctx.dialogOverride;
    const electron = loadElectronModule();
    return {
      showOpenDialog: (win: Electron.BrowserWindow | undefined, opts: Electron.OpenDialogOptions) =>
        win ? electron.dialog.showOpenDialog(win, opts) : electron.dialog.showOpenDialog(opts),
    };
  };

  const getSenderWindow = (event: IpcInvokeEventLike): Electron.BrowserWindow | undefined => {
    if (!event.sender) return ctx.windowManager.getMainWindow() ?? undefined;
    try {
      const electron = loadElectronModule();
      return electron.BrowserWindow.fromWebContents(event.sender) ?? ctx.windowManager.getMainWindow() ?? undefined;
    } catch {
      return undefined;
    }
  };

  return {
    [IPC_CHANNELS.GET_STATE]: async (event) => {
      assertOrigin(event);
      return ctx.supervisor.getState();
    },

    [IPC_CHANNELS.LIST_PROFILES]: async (event) => {
      assertOrigin(event);
      return ctx.profileStore.listProfiles();
    },

    [IPC_CHANNELS.SAVE_PROFILE]: async (event, input) => {
      assertOrigin(event);
      return ctx.supervisor.saveProfile(input);
    },

    [IPC_CHANNELS.DELETE_PROFILE]: async (event, profileId) => {
      assertOrigin(event);
      return ctx.supervisor.deleteProfile(profileId);
    },

    [IPC_CHANNELS.CONNECT_PROFILE]: async (event, profileId) => {
      assertOrigin(event);
      return ctx.supervisor.connectProfile(profileId);
    },

    [IPC_CHANNELS.PROBE_PROFILE]: async (event, input) => {
      assertOrigin(event);
      return ctx.supervisor.probeProfile(input);
    },

    [IPC_CHANNELS.RESTART_LOCAL_ENGINE]: async (event) => {
      assertOrigin(event);
      return ctx.supervisor.restartLocalEngine();
    },

    [IPC_CHANNELS.DISCONNECT_TO_SHELL]: async (event) => {
      assertOrigin(event);
      return ctx.supervisor.disconnectToShell();
    },

    [IPC_CHANNELS.GET_ACTIVE_SESSION_TOKEN]: async (event) => {
      assertOrigin(event, true);
      return ctx.supervisor.getActiveToken();
    },

    [IPC_CHANNELS.PICK_DIRECTORY]: async (event, options) => {
      assertOrigin(event);
      const dlg = getDialog();
      const win = getSenderWindow(event);
      const res = await dlg.showOpenDialog(win, {
        title: options?.title ?? "选择目录",
        defaultPath: options?.defaultPath,
        properties: ["openDirectory", "createDirectory"],
      });
      if (res.canceled || res.filePaths.length === 0) return null;
      return res.filePaths[0] ?? null;
    },

    [IPC_CHANNELS.PICK_FILES]: async (event, options) => {
      assertOrigin(event);
      const dlg = getDialog();
      const win = getSenderWindow(event);
      const properties: Electron.OpenDialogOptions["properties"] = ["openFile"];
      if (options?.multi !== false) {
        properties.push("multiSelections");
      }
      const filters: Electron.FileFilter[] | undefined =
        options?.extensions && options.extensions.length > 0
          ? [{ name: "允许的文件", extensions: options.extensions.map((e) => e.replace(/^\./, "")) }]
          : undefined;
      const res = await dlg.showOpenDialog(win, {
        title: options?.title ?? "选择文件",
        properties,
        ...(filters ? { filters } : {}),
      });
      if (res.canceled) return [];
      return res.filePaths;
    },

    [IPC_CHANNELS.INGEST_LOCAL_FILES]: async (event, filePaths, target) => {
      assertOrigin(event);
      return ctx.fileIngestor.ingestLocalFiles(filePaths, target);
    },

    [IPC_CHANNELS.DOWNLOAD_RENDER]: async (event, options) => {
      assertOrigin(event);
      return ctx.renderDownloader.downloadRenderToMac(options);
    },

    [IPC_CHANNELS.REVEAL_IN_FINDER]: async (event, localPath) => {
      assertOrigin(event);
      return ctx.renderDownloader.revealInFinder(localPath);
    },

    [IPC_CHANNELS.OPEN_DOWNLOADS_DIR]: async (event) => {
      assertOrigin(event);
      return ctx.renderDownloader.openDownloadsDir();
    },

    [IPC_CHANNELS.SYNC_THEME_LOCALE]: async (event, options) => {
      assertOrigin(event);
      ctx.windowManager.syncThemeAndLocale(options);
    },

    [IPC_CHANNELS.WINDOW_ACTION]: async (event, action) => {
      assertOrigin(event);
      ctx.windowManager.handleWindowAction(action, getSenderWindow(event) ?? null);
    },

    [IPC_CHANNELS.REPORT_PAGE_ACTIVITY]: async (event, activity) => {
      assertOrigin(event);
      if (!event.sender) return;
      // Only numbers and flags reach the log, whatever the page sends
      ctx.onPageActivity?.(event.sender.id, {
        projectTurns: Number(activity?.projectTurns) || 0,
        projectRunning: activity?.projectRunning === true,
        appTurns: Number(activity?.appTurns) || 0,
        appRunning: activity?.appRunning === true,
      });
    },
  };
}

export function registerIpcHandlers(ctx: IpcContext): IpcHandlerMap {
  const { ipcMain } = loadElectronModule();
  const handlers = createIpcHandlers(ctx);
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, (event, ...args) =>
      (fn as (e: IpcInvokeEventLike, ...a: unknown[]) => Promise<unknown>)(event, ...args),
    );
  }
  return handlers;
}
