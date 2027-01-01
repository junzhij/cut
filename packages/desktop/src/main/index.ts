import { app, shell } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DesktopNavigationCommand } from "@cut/shared";
import { ConnectionSupervisor } from "./connectionSupervisor.js";
import { DesktopLog, FREEZE_STACK_FEATURE, watchForFreezes } from "./desktopLog.js";
import { FileIngestor } from "./fileIngest.js";
import { registerIpcHandlers } from "./ipc.js";
import { LocalEngineManager } from "./localEngine.js";
import { MenuTrayController } from "./menuTray.js";
import { ProfileStore } from "./profileStore.js";
import { RenderDownloader } from "./renderDownloader.js";
import { SshTunnelManager } from "./sshTunnel.js";
import { TokenVault } from "./tokenVault.js";
import { WindowManager } from "./windowManager.js";

const currentDir = typeof __dirname === "string" ? __dirname : process.cwd();

if (process.env.CUT_DESKTOP_USER_DATA_DIR) {
  app.setPath("userData", process.env.CUT_DESKTOP_USER_DATA_DIR);
}

app.commandLine.appendSwitch("enable-features", FREEZE_STACK_FEATURE);

const allowMultiInstance = process.env.CUT_DESKTOP_ALLOW_MULTI_INSTANCE === "1";
if (!allowMultiInstance) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  }
}

function resolveDefaultDownloadsDir(userDataDir: string): string {
  const override = process.env.CUT_DESKTOP_DOWNLOADS_DIR?.trim();
  if (override) return override;
  try {
    const videosDir = app.getPath("videos");
    if (videosDir) {
      return join(videosDir, "Cut Exports");
    }
  } catch {
    // fallback below
  }
  return join(userDataDir, "exports");
}

function resolveRuntimeAssets(): { preloadPath: string; shellHtmlPath: string } {
  const preloadCandidates = [
    join(currentDir, "preload.cjs"),
    join(currentDir, "..", "dist", "preload.cjs"),
  ];
  const shellCandidates = [
    join(currentDir, "renderer", "shell.html"),
    join(currentDir, "..", "renderer", "shell.html"),
    join(currentDir, "..", "dist", "renderer", "shell.html"),
  ];

  const preloadPath = preloadCandidates.find((p) => existsSync(p)) ?? preloadCandidates[0]!;
  const shellHtmlPath = shellCandidates.find((p) => existsSync(p)) ?? shellCandidates[0]!;
  return { preloadPath, shellHtmlPath };
}

let supervisor: ConnectionSupervisor | null = null;
let windowManager: WindowManager | null = null;
let menuTray: MenuTrayController | null = null;
let desktopLog: DesktopLog | null = null;
let cleanupStarted = false;
let cleanupDone = false;

async function bootstrap(): Promise<void> {
  await app.whenReady();

  const userDataDir = app.getPath("userData");
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 });

  const log = new DesktopLog(userDataDir);
  desktopLog = log;
  log.write("app", `Cut ${app.getVersion()} 启动 (${process.platform} ${process.arch})`);
  const freezes = watchForFreezes(app, log);

  const defaultDownloadsDir = resolveDefaultDownloadsDir(userDataDir);
  const { preloadPath, shellHtmlPath } = resolveRuntimeAssets();

  const platform: "darwin" | "linux" | "win32" =
    process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "win32" : "linux";

  const tokenVault = new TokenVault(userDataDir);
  const profileStore = new ProfileStore(userDataDir, tokenVault);

  windowManager = new WindowManager({
    userDataDir,
    preloadPath,
    shellHtmlPath,
    platform,
    getActiveOrigin: () => supervisor?.getActiveOrigin() ?? null,
    onStateDirty: () => {
      supervisor?.emitState();
    },
    onPrefsChanged: () => {
      menuTray?.rebuildMenus();
    },
  });

  const localEngine = new LocalEngineManager({
    userDataDir,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    onLogLine: (line) => log.write("engine", line),
    onStatusChange: (status) => {
      supervisor?.handleLocalEngineStatusUpdate(status);
    },
  });

  const sshTunnel = new SshTunnelManager({
    onStatusChange: () => {
      supervisor?.emitState();
    },
    onUnexpectedExit: (errMsg) => {
      supervisor?.handleSshTunnelUnexpectedExit(errMsg);
    },
  });

  const renderDownloader = new RenderDownloader({
    userDataDir,
    defaultDownloadsDir,
    getActiveOrigin: () => supervisor?.getActiveOrigin() ?? null,
    getActiveProfile: () => profileStore.getActiveProfile(),
    getAuthToken: () => supervisor?.getActiveToken() ?? null,
    getFetchFn: () => windowManager!.getSessionFetch(),
    onDownloadsChange: () => {
      supervisor?.emitState();
    },
  });

  const fileIngestor = new FileIngestor({
    getActiveOrigin: () => supervisor?.getActiveOrigin() ?? null,
    getAuthToken: () => supervisor?.getActiveToken() ?? null,
    getFetchFn: () => windowManager!.getSessionFetch(),
  });

  supervisor = new ConnectionSupervisor({
    appVersion: app.getVersion(),
    platform,
    arch: process.arch,
    defaultDownloadsDir,
    profileStore,
    tokenVault,
    localEngine,
    sshTunnel,
    windowBridge: windowManager,
    getRecentDownloads: () => renderDownloader.getRecentDownloads(),
    onStateChange: (state) => {
      menuTray?.update(state);
    },
  });

  menuTray = new MenuTrayController({
    showMainWindow: () => windowManager?.showAndFocusMainWindow(),
    sendNavigationCommand: (cmd: DesktopNavigationCommand) =>
      windowManager?.sendNavigationCommand(cmd),
    connectProfile: (profileId: string) =>
      supervisor ? supervisor.connectProfile(profileId) : Promise.resolve(),
    restartLocalEngine: () =>
      supervisor ? supervisor.restartLocalEngine() : Promise.resolve(),
    openDownloadsDir: () => renderDownloader.openDownloadsDir(),
    openLogsDir: () => void shell.openPath(log.dir),
    quitApp: () => {
      windowManager?.setQuitting(true);
      app.quit();
    },
  });

  registerIpcHandlers({
    supervisor,
    profileStore,
    fileIngestor,
    renderDownloader,
    windowManager,
    onPageActivity: freezes.notePageActivity,
  });

  windowManager.createMainWindow();
  menuTray.init();
  menuTray.update(supervisor.getState());

  // Render instant offline Boot Shell (<50ms), then connect active workstation
  await windowManager.loadShell();
  void supervisor.connectActiveProfile();
}

app.on("second-instance", () => {
  windowManager?.showAndFocusMainWindow();
});

app.on("activate", () => {
  windowManager?.showAndFocusMainWindow();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  windowManager?.setQuitting(true);
  if (cleanupDone) return;
  event.preventDefault();
  if (cleanupStarted) return;
  cleanupStarted = true;

  void (async () => {
    try {
      await supervisor?.dispose();
    } catch {
      // ignore teardown errors
    } finally {
      menuTray?.destroy();
      desktopLog?.flushSync();
      cleanupDone = true;
      app.quit();
    }
  })();
});

void bootstrap().catch((err) => {
  console.error("[cut-desktop] Fatal bootstrap error:", err);
  app.exit(1);
});
