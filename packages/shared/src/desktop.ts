export type DesktopConnectionMode = "local" | "remote" | "ssh";

export interface DesktopSshTunnelConfig {
  host: string;
  port: number;
  user: string;
  remoteHost?: string;
  remotePort: number;
  identityFile?: string;
  extraArgs?: string[];
}

export interface DesktopWorkstationProfile {
  id: string;
  name: string;
  mode: DesktopConnectionMode;
  /** Used when mode === "remote" (e.g. "http://192.168.1.50:20106" or "https://cut.studio.internal") */
  remoteUrl?: string;
  /** Used when mode === "ssh" */
  ssh?: DesktopSshTunnelConfig;
  /** Preferred local port when mode === "local" (0 or omitted = automatic free port) */
  preferredLocalPort?: number;
  /** True when an encrypted auth token is stored in Keychain / SafeStorage */
  hasSavedToken: boolean;
  /** Automatically download completed Studio video exports to local Mac directory */
  autoDownloadRenders: boolean;
  /** Custom export directory on Mac (defaults to ~/Movies/Cut Exports) */
  rendersDownloadDir?: string;
  lastConnectedAt?: number | null;
  builtin?: boolean;
}

export interface DesktopSaveProfileInput {
  id?: string;
  name: string;
  mode: DesktopConnectionMode;
  remoteUrl?: string;
  ssh?: DesktopSshTunnelConfig;
  preferredLocalPort?: number;
  /**
   * Optional master auth token update:
   * - non-empty string: encrypt and store in Keychain / SafeStorage
   * - "": clear stored token
   * - undefined: keep existing stored token untouched
   */
  authToken?: string;
  autoDownloadRenders?: boolean;
  rendersDownloadDir?: string;
}

export interface DesktopProbeProfileInput {
  mode: DesktopConnectionMode;
  remoteUrl?: string;
  ssh?: DesktopSshTunnelConfig;
  profileId?: string;
  authToken?: string;
}

export interface DesktopProbeResult {
  ok: boolean;
  latencyMs: number;
  origin?: string;
  version?: string;
  authenticated?: boolean;
  error?: string;
}

export interface DesktopDownloadedArtifact {
  id: string;
  filename: string;
  savedPath: string;
  sourceUrl: string;
  projectName?: string;
  byteLength: number;
  completedAt: number;
}

export interface DesktopLocalEngineStatus {
  status: "stopped" | "starting" | "running" | "crashed";
  pid: number | null;
  port: number | null;
  origin: string | null;
  restartCount: number;
  error: string | null;
  loginShellLoaded: boolean;
  resolvedBinaries: Record<string, string | null>;
  lastLogTail: string[];
}

export interface DesktopSshTunnelStatus {
  status: "idle" | "connecting" | "connected" | "error";
  pid: number | null;
  localPort: number | null;
  targetSummary: string | null;
  error: string | null;
}

export interface DesktopRuntimeState {
  isDesktop: true;
  platform: "darwin" | "linux" | "win32";
  arch: string;
  appVersion: string;
  isFullScreen: boolean;
  /** Horizontal left inset in px reserved for macOS traffic lights when hiddenInset is active (78 on macOS windowed, 0 otherwise). */
  trafficLightInsetPx: number;
  activeProfileId: string;
  activeProfile: DesktopWorkstationProfile;
  profiles: DesktopWorkstationProfile[];
  activeOrigin: string | null;
  connectionStatus:
    | "starting"
    | "connecting"
    | "connected"
    | "reconnecting"
    | "error"
    | "stopped";
  connectionError: string | null;
  latencyMs: number | null;
  serverVersion: string | null;
  defaultDownloadsDir: string;
  localEngine: DesktopLocalEngineStatus;
  sshTunnel: DesktopSshTunnelStatus;
  recentDownloads: DesktopDownloadedArtifact[];
}

export type DesktopIngestTarget =
  | {
      scope: "library";
      folderId?: string | null;
    }
  | {
      scope: "project_reference";
      projectId: string;
    };

export interface DesktopIngestResult {
  ok: boolean;
  uploadedCount: number;
  error?: string;
}

export type DesktopNavigationCommand =
  | { action: "open_workstation_center" }
  | { action: "toggle_app_producer" }
  | { action: "open_global_library" }
  | { action: "open_brand_studio" }
  | { action: "open_settings" }
  | { action: "new_project" };

export interface CutDesktopBridge {
  readonly isDesktop: true;
  readonly platform: "darwin" | "linux" | "win32";
  getState: () => Promise<DesktopRuntimeState>;
  onStateChange: (listener: (state: DesktopRuntimeState) => void) => () => void;
  onNavigationCommand: (listener: (cmd: DesktopNavigationCommand) => void) => () => void;
  listProfiles: () => Promise<DesktopWorkstationProfile[]>;
  saveProfile: (input: DesktopSaveProfileInput) => Promise<DesktopRuntimeState>;
  deleteProfile: (profileId: string) => Promise<DesktopRuntimeState>;
  connectProfile: (profileId: string) => Promise<DesktopRuntimeState>;
  probeProfile: (input: DesktopProbeProfileInput) => Promise<DesktopProbeResult>;
  restartLocalEngine: () => Promise<DesktopRuntimeState>;
  /** Returns saved master token ONLY when the caller frame origin matches activeOrigin. */
  getActiveSessionToken: () => Promise<string | null>;
  pickDirectory: (options?: { title?: string; defaultPath?: string }) => Promise<string | null>;
  pickFiles: (options?: {
    title?: string;
    multi?: boolean;
    extensions?: string[];
  }) => Promise<string[]>;
  ingestLocalFiles: (
    filePaths: string[],
    target: DesktopIngestTarget,
  ) => Promise<DesktopIngestResult>;
  downloadRenderToMac: (options: {
    url: string;
    filename?: string;
    projectName?: string;
    revealAfter?: boolean;
  }) => Promise<DesktopDownloadedArtifact>;
  revealInFinder: (localPath: string) => Promise<boolean>;
  openDownloadsDir: () => Promise<string>;
  syncThemeAndLocale: (options: {
    theme: "dark" | "paper";
    locale: "zh-CN" | "en";
  }) => Promise<void>;
  windowAction: (
    action: "minimize" | "toggleMaximize" | "close" | "doubleClickTitlebar",
  ) => Promise<void>;
}
