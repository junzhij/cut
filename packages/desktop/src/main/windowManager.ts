import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  computeTrafficLightInsetPx,
  type DesktopLocale,
  type DesktopRuntimeState,
  type DesktopThemeMode,
  type DesktopWindowAction,
} from "@cut/shared";

export const DARK_BG_COLOR = "#171615";
export const PAPER_BG_COLOR = "#f3f1ec";

function loadElectronModule(): typeof import("electron") {
  const req = typeof require === "function" ? require : createRequire(process.cwd() + "/package.json");
  return req("electron") as typeof import("electron");
}

const CUT_POPOUT_HASH_RE = /^#project\/[^/?#]+(?:\?|\b).*standalone=/i;
const RENDER_FILE_PATH_RE =
  /^\/api\/(?:cut\/)?projects\/[^/]+\/renders\/file\/|^\/api\/render\/[^/]+\/(?:view|download)(?:\/|$)/i;

export interface DesktopPrefs {
  theme: DesktopThemeMode;
  locale: DesktopLocale;
}

export type WindowOpenDecision =
  | { kind: "allow_child" }
  | { kind: "open_external"; url: string }
  | { kind: "deny" };

export function classifyWindowOpenUrl(
  rawUrl: string,
  activeOrigin: string | null,
): WindowOpenDecision {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { kind: "deny" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "deny" };
  }

  if (activeOrigin) {
    let activeParsed: URL;
    try {
      activeParsed = new URL(activeOrigin);
    } catch {
      return { kind: "deny" };
    }

    if (parsed.origin === activeParsed.origin) {
      if (CUT_POPOUT_HASH_RE.test(parsed.hash) || RENDER_FILE_PATH_RE.test(parsed.pathname)) {
        return { kind: "allow_child" };
      }
      // Never route same-origin authenticated Cut URLs to shell.openExternal
      return { kind: "deny" };
    }
  }

  return { kind: "open_external", url: parsed.toString() };
}

export function isNavigationUrlAllowed(
  rawUrl: string,
  activeOrigin: string | null,
  shellHtmlUrl: string,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  try {
    const shellParsed = new URL(shellHtmlUrl);
    if (
      parsed.protocol === "file:" &&
      shellParsed.protocol === "file:" &&
      parsed.hostname === shellParsed.hostname &&
      parsed.pathname === shellParsed.pathname
    ) {
      return true;
    }
  } catch {
    // ignore
  }

  if (activeOrigin && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
    try {
      const activeParsed = new URL(activeOrigin);
      return parsed.origin === activeParsed.origin;
    } catch {
      return false;
    }
  }

  return false;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface WindowManagerOptions {
  userDataDir: string;
  preloadPath: string;
  shellHtmlPath: string;
  platform?: "darwin" | "linux" | "win32";
  getActiveOrigin: () => string | null;
  onStateDirty?: () => void;
  onPrefsChanged?: (prefs: DesktopPrefs) => void;
}

export class WindowManager {
  readonly prefsPath: string;
  readonly shellHtmlUrl: string;
  readonly platform: "darwin" | "linux" | "win32";

  private prefs: DesktopPrefs = { theme: "dark", locale: "zh-CN" };
  private mainWindow: Electron.BrowserWindow | null = null;
  private secondaryWindows = new Set<Electron.BrowserWindow>();
  private isQuitting = false;
  private mainFullScreen = false;

  constructor(private readonly options: WindowManagerOptions) {
    this.prefsPath = join(options.userDataDir, "desktop-prefs.json");
    this.shellHtmlUrl = pathToFileURL(options.shellHtmlPath).href;
    const rawPlat = options.platform ?? process.platform;
    this.platform = rawPlat === "darwin" ? "darwin" : rawPlat === "win32" ? "win32" : "linux";
    this.loadPrefs();
  }

  private getElectron(): typeof import("electron") {
    return loadElectronModule();
  }

  private loadPrefs(): void {
    if (!existsSync(this.prefsPath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.prefsPath, "utf8")) as Partial<DesktopPrefs>;
      this.prefs = {
        theme: parsed.theme === "paper" ? "paper" : "dark",
        locale: parsed.locale === "en" ? "en" : "zh-CN",
      };
    } catch {
      this.prefs = { theme: "dark", locale: "zh-CN" };
    }
  }

  private savePrefs(): void {
    atomicWriteJson(this.prefsPath, this.prefs);
  }

  getPrefs(): DesktopPrefs {
    return { ...this.prefs };
  }

  getBackgroundColor(): string {
    return this.prefs.theme === "paper" ? PAPER_BG_COLOR : DARK_BG_COLOR;
  }

  isMainFullScreen(): boolean {
    return this.mainFullScreen;
  }

  getTrafficLightInsetPx(): number {
    return computeTrafficLightInsetPx(this.platform, this.mainFullScreen);
  }

  setQuitting(quitting: boolean): void {
    this.isQuitting = quitting;
  }

  getMainWindow(): Electron.BrowserWindow | null {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      return this.mainWindow;
    }
    return null;
  }

  getAllWindows(): Electron.BrowserWindow[] {
    const list: Electron.BrowserWindow[] = [];
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      list.push(this.mainWindow);
    }
    for (const win of this.secondaryWindows) {
      if (!win.isDestroyed()) {
        list.push(win);
      } else {
        this.secondaryWindows.delete(win);
      }
    }
    return list;
  }

  getSessionFetch(): typeof fetch {
    const main = this.getMainWindow();
    if (main && !main.isDestroyed()) {
      return main.webContents.session.fetch.bind(main.webContents.session) as unknown as typeof fetch;
    }
    const { net } = this.getElectron();
    return net.fetch.bind(net) as unknown as typeof fetch;
  }

  syncThemeAndLocale(next: DesktopPrefs): void {
    const theme: DesktopThemeMode = next.theme === "paper" ? "paper" : "dark";
    const locale: DesktopLocale = next.locale === "en" ? "en" : "zh-CN";
    this.prefs = { theme, locale };
    this.savePrefs();

    try {
      const { nativeTheme } = this.getElectron();
      nativeTheme.themeSource = theme === "paper" ? "light" : "dark";
    } catch {
      // ignore if outside Electron
    }

    const bg = this.getBackgroundColor();
    for (const win of this.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.setBackgroundColor(bg);
      }
    }

    this.options.onPrefsChanged?.(this.getPrefs());
    this.options.onStateDirty?.();
  }

  private isHeadlessLinux(): boolean {
    return (
      this.platform === "linux" &&
      (process.env.CUT_DESKTOP_HEADLESS === "1" ||
        (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY))
    );
  }

  createMainWindow(): Electron.BrowserWindow {
    const existing = this.getMainWindow();
    if (existing) return existing;

    const { BrowserWindow, nativeTheme } = this.getElectron();
    nativeTheme.themeSource = this.prefs.theme === "paper" ? "light" : "dark";
    const headlessLinux = this.isHeadlessLinux();

    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1024,
      minHeight: 680,
      show: false,
      backgroundColor: this.getBackgroundColor(),
      ...(headlessLinux ? { frame: false } : {}),
      ...(this.platform === "darwin"
        ? {
            titleBarStyle: "hiddenInset" as const,
            trafficLightPosition: { x: 14, y: 13 },
          }
        : {}),
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    this.mainWindow = win;
    this.attachWebContentsGuards(win);

    win.once("ready-to-show", () => {
      if (win.isDestroyed()) return;
      if (this.isHeadlessLinux() || process.env.CUT_DESKTOP_HEADLESS === "1") {
        win.showInactive();
      } else {
        win.show();
      }
    });

    win.on("enter-full-screen", () => {
      this.mainFullScreen = true;
      this.options.onStateDirty?.();
    });

    win.on("leave-full-screen", () => {
      this.mainFullScreen = false;
      this.options.onStateDirty?.();
    });

    win.on("close", (e) => {
      if (this.platform === "darwin" && !this.isQuitting) {
        e.preventDefault();
        if (win.isFullScreen()) {
          win.once("leave-full-screen", () => {
            if (!win.isDestroyed()) win.hide();
          });
          win.setFullScreen(false);
        } else {
          win.hide();
        }
      }
    });

    win.on("closed", () => {
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
      this.closeSecondaryWindows();
    });

    return win;
  }

  private attachWebContentsGuards(win: Electron.BrowserWindow): void {
    const { shell } = this.getElectron();

    win.webContents.on("will-navigate", (event, url) => {
      if (!isNavigationUrlAllowed(url, this.options.getActiveOrigin(), this.shellHtmlUrl)) {
        event.preventDefault();
      }
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      const decision = classifyWindowOpenUrl(url, this.options.getActiveOrigin());
      if (decision.kind === "allow_child") {
        const headlessLinux = this.isHeadlessLinux();
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 1120,
            height: 760,
            minWidth: 640,
            minHeight: 460,
            backgroundColor: this.getBackgroundColor(),
            ...(headlessLinux ? { frame: false } : {}),
            ...(this.platform === "darwin"
              ? {
                  titleBarStyle: "hiddenInset" as const,
                  trafficLightPosition: { x: 14, y: 13 },
                }
              : {}),
            webPreferences: {
              preload: this.options.preloadPath,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
              session: win.webContents.session,
            },
          },
        };
      }
      if (decision.kind === "open_external") {
        void shell.openExternal(decision.url);
      }
      return { action: "deny" };
    });

    win.webContents.on("did-create-window", (childWin) => {
      this.registerSecondaryWindow(childWin);
    });
  }

  registerSecondaryWindow(childWin: Electron.BrowserWindow): void {
    this.secondaryWindows.add(childWin);
    this.attachWebContentsGuards(childWin);
    if (this.isHeadlessLinux() || process.env.CUT_DESKTOP_HEADLESS === "1") {
      childWin.once("ready-to-show", () => {
        if (!childWin.isDestroyed()) childWin.showInactive();
      });
    }
    childWin.on("closed", () => {
      this.secondaryWindows.delete(childWin);
    });
  }

  closeSecondaryWindows(): void {
    for (const win of [...this.secondaryWindows]) {
      this.secondaryWindows.delete(win);
      if (!win.isDestroyed()) {
        try {
          win.close();
        } catch {
          try {
            win.destroy();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  showAndFocusMainWindow(): void {
    const win = this.getMainWindow() ?? this.createMainWindow();
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    win.focus();
  }

  async loadShell(): Promise<void> {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    const currentUrl = win.webContents.getURL();
    if (currentUrl === this.shellHtmlUrl) return;
    await win.loadFile(this.options.shellHtmlPath);
  }

  async loadAppOrigin(origin: string): Promise<void> {
    const win = this.getMainWindow();
    if (!win || win.isDestroyed()) return;
    await win.loadURL(origin);
  }

  broadcastState(state: DesktopRuntimeState): void {
    for (const win of this.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("cut-desktop:state-changed", state);
      }
    }
  }

  sendNavigationCommand(cmd: { action: string }): void {
    const win = this.getMainWindow();
    if (win && !win.isDestroyed()) {
      this.showAndFocusMainWindow();
      win.webContents.send("cut-desktop:navigation-command", cmd);
    }
  }

  handleWindowAction(action: DesktopWindowAction, targetWin?: Electron.BrowserWindow | null): void {
    const win = targetWin && !targetWin.isDestroyed() ? targetWin : this.getMainWindow();
    if (!win || win.isDestroyed()) return;

    if (action === "minimize") {
      win.minimize();
      return;
    }
    if (action === "close") {
      win.close();
      return;
    }
    if (action === "toggleMaximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return;
    }
    if (action === "doubleClickTitlebar") {
      if (this.platform === "darwin") {
        const { systemPreferences } = this.getElectron();
        const pref = systemPreferences.getUserDefault("AppleActionOnDoubleClick", "string");
        if (pref === "Minimize") {
          win.minimize();
          return;
        }
        if (pref === "None") {
          return;
        }
      }
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    }
  }
}
