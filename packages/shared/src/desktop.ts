import type { UploadSkip } from "./uploadBatches.js";

export type DesktopConnectionMode = "local" | "remote" | "ssh";
export type DesktopThemeMode = "dark" | "paper";
export type DesktopLocale = "zh-CN" | "en";
export type DesktopTokenEncryptionMode = "safestorage" | "fallback";
export type DesktopConnectionStatus =
  | "starting"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error"
  | "stopped";

export type DesktopWindowAction =
  | "minimize"
  | "toggleMaximize"
  | "close"
  | "doubleClickTitlebar";

export const DEFAULT_LOCAL_PROFILE_ID = "local-default";
export const TRAFFIC_LIGHT_INSET_PX = 78;
export const DEFAULT_SSH_PORT = 22;
export const DEFAULT_REMOTE_CUT_PORT = 4310;
export const DEFAULT_REMOTE_HOST = "127.0.0.1";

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
  theme: DesktopThemeMode;
  locale: DesktopLocale;
  tokenEncryptionMode: DesktopTokenEncryptionMode;
  activeProfileId: string;
  activeProfile: DesktopWorkstationProfile;
  profiles: DesktopWorkstationProfile[];
  activeOrigin: string | null;
  connectionStatus: DesktopConnectionStatus;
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
    }
  | {
      scope: "project_asset";
      projectId: string;
    };

export interface DesktopIngestResult {
  /** True when at least one file was uploaded; the ones that were not are in `skipped`. */
  ok: boolean;
  uploadedCount: number;
  skipped?: UploadSkip[];
  error?: string;
}

export type DesktopNavigationCommand =
  | { action: "open_workstation_center" }
  | { action: "toggle_app_producer" }
  | { action: "open_global_library" }
  | { action: "open_brand_studio" }
  | { action: "open_settings" }
  | { action: "new_project" };

/** What a page was doing, in counts only: it is written to the log when the page freezes. */
export interface DesktopPageActivity {
  projectTurns: number;
  projectRunning: boolean;
  appTurns: number;
  appRunning: boolean;
}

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
  disconnectToShell: () => Promise<DesktopRuntimeState>;
  /** Returns saved master token ONLY when the caller frame origin matches activeOrigin. */
  getActiveSessionToken: () => Promise<string | null>;
  /** Synchronously resolves the filesystem path for a Finder/Explorer dropped File via Electron webUtils. */
  getPathForDroppedFile: (file: File) => string | null;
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
    theme: DesktopThemeMode;
    locale: DesktopLocale;
  }) => Promise<void>;
  windowAction: (action: DesktopWindowAction) => Promise<void>;
  /** Missing in desktop apps before 0.4.2, which can open a newer server. */
  reportPageActivity?: (activity: DesktopPageActivity) => Promise<void>;
}

declare global {
  interface Window {
    cutDesktop?: CutDesktopBridge;
  }
}

export function createDefaultLocalProfile(): DesktopWorkstationProfile {
  return {
    id: DEFAULT_LOCAL_PROFILE_ID,
    name: "本机引擎 (Mac)",
    mode: "local",
    preferredLocalPort: 0,
    hasSavedToken: false,
    autoDownloadRenders: true,
    builtin: true,
  };
}

export function computeTrafficLightInsetPx(
  platform: "darwin" | "linux" | "win32",
  isFullScreen: boolean,
): number {
  return platform === "darwin" && !isFullScreen ? TRAFFIC_LIGHT_INSET_PX : 0;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const SHELL_META_RE = /[;&|`$()<>\r\n\0]/;
const SSH_HOST_FORBIDDEN_RE = /[\s;&|`$()<>\r\n\0\\]/;
const FORBIDDEN_SSH_OPTION_NAMES =
  "(?:proxycommand|localcommand|remotecommand|permitlocalcommand|knownhostscommand|include|pkcs11provider|securitykeyprovider)";
const DANGEROUS_SSH_OPTION_RE = new RegExp(
  `(?:^|[\\s=-])${FORBIDDEN_SSH_OPTION_NAMES}(?:[\\s=]|$)`,
  "i",
);
const COMPACT_DANGEROUS_SSH_OPTION_RE = new RegExp(
  `^-o${FORBIDDEN_SSH_OPTION_NAMES}(?:[\\s=]|$)`,
  "i",
);
const VALUE_DANGEROUS_SSH_OPTION_RE = new RegExp(
  `^${FORBIDDEN_SSH_OPTION_NAMES}(?:=|\\s|$)`,
  "i",
);
const SSH_VALUE_TAKING_FLAGS = new Set([
  "-o",
  "-i",
  "-F",
  "-p",
  "-l",
  "-J",
  "-L",
  "-R",
  "-D",
  "-W",
  "-c",
  "-E",
  "-S",
  "-b",
  "-B",
  "-I",
  "-m",
  "-O",
  "-Q",
  "-w",
  "--option",
  "--config",
]);
const EXPLICIT_UNSAFE_SCHEME_RE =
  /^(?:javascript|data|vbscript|file|ftp|ftps|ssh|about|blob|mailto|tel|ws|wss|chrome|chrome-extension|view-source):/i;

function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isValidBracketedIpv6(host: string): boolean {
  if (!/^\[[0-9a-fA-F:]+\]$/.test(host)) return false;
  try {
    const parsed = new URL(`http://${host}`);
    return parsed.hostname.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function validateSshConfig(
  input: Partial<DesktopSshTunnelConfig> | null | undefined,
): { ok: true; config: DesktopSshTunnelConfig } | { ok: false; error: string } {
  if (!input || typeof input !== "object") {
    return { ok: false, error: "SSH configuration is required" };
  }

  const host = typeof input.host === "string" ? input.host.trim() : "";
  if (!host) {
    return { ok: false, error: "SSH host is required" };
  }
  if (host.startsWith("-")) {
    return { ok: false, error: "SSH host must not start with '-'" };
  }
  if (SSH_HOST_FORBIDDEN_RE.test(host) || CONTROL_CHAR_RE.test(host) || host.includes("@")) {
    return { ok: false, error: "SSH host contains invalid whitespace or characters" };
  }

  const user = typeof input.user === "string" ? input.user.trim() : "";
  if (!user) {
    return { ok: false, error: "SSH user is required" };
  }
  if (user.startsWith("-")) {
    return { ok: false, error: "SSH user must not start with '-'" };
  }
  if (SSH_HOST_FORBIDDEN_RE.test(user) || CONTROL_CHAR_RE.test(user) || user.includes("@")) {
    return { ok: false, error: "SSH user contains invalid whitespace or characters" };
  }

  const port = input.port === undefined ? DEFAULT_SSH_PORT : Number(input.port);
  if (!isValidPort(port)) {
    return { ok: false, error: "SSH port must be an integer between 1 and 65535" };
  }

  const remoteHostRaw =
    typeof input.remoteHost === "string" ? input.remoteHost.trim() : DEFAULT_REMOTE_HOST;
  const remoteHost = remoteHostRaw || DEFAULT_REMOTE_HOST;
  if (remoteHost.startsWith("-")) {
    return { ok: false, error: "SSH remoteHost must not start with '-'" };
  }
  if (SSH_HOST_FORBIDDEN_RE.test(remoteHost) || CONTROL_CHAR_RE.test(remoteHost)) {
    return { ok: false, error: "SSH remoteHost contains invalid whitespace or characters" };
  }
  if (remoteHost.includes(":") && !isValidBracketedIpv6(remoteHost)) {
    return { ok: false, error: "SSH remoteHost must not contain colons outside a bracketed IPv6 literal" };
  }

  const remotePort =
    input.remotePort === undefined ? DEFAULT_REMOTE_CUT_PORT : Number(input.remotePort);
  if (!isValidPort(remotePort)) {
    return { ok: false, error: "SSH remotePort must be an integer between 1 and 65535" };
  }

  let identityFile: string | undefined;
  if (input.identityFile !== undefined) {
    if (typeof input.identityFile !== "string") {
      return { ok: false, error: "SSH identityFile must be a string" };
    }
    const trimmedIdentity = input.identityFile.trim();
    if (trimmedIdentity) {
      if (trimmedIdentity.startsWith("-")) {
        return { ok: false, error: "SSH identityFile must not start with '-'" };
      }
      if (CONTROL_CHAR_RE.test(trimmedIdentity)) {
        return { ok: false, error: "SSH identityFile contains invalid control characters" };
      }
      identityFile = trimmedIdentity;
    }
  }

  let extraArgs: string[] | undefined;
  if (input.extraArgs !== undefined) {
    if (!Array.isArray(input.extraArgs)) {
      return { ok: false, error: "SSH extraArgs must be an array of strings" };
    }
    const cleanedArgs: string[] = [];
    let expectingOptionValue = false;
    for (const rawArg of input.extraArgs) {
      if (typeof rawArg !== "string") {
        return { ok: false, error: "SSH extraArgs entries must be strings" };
      }
      const arg = rawArg.trim();
      if (!arg) {
        return { ok: false, error: "SSH extraArgs must not contain empty arguments" };
      }
      if (SHELL_META_RE.test(arg) || CONTROL_CHAR_RE.test(arg)) {
        return { ok: false, error: "SSH extraArgs contains forbidden shell metacharacters" };
      }
      if (
        arg === "-F" ||
        arg.startsWith("-F") ||
        arg === "--config" ||
        arg.startsWith("--config=")
      ) {
        return { ok: false, error: "SSH extraArgs forbids custom SSH config files (-F/--config)" };
      }
      if (DANGEROUS_SSH_OPTION_RE.test(arg) || COMPACT_DANGEROUS_SSH_OPTION_RE.test(arg)) {
        return {
          ok: false,
          error: "SSH extraArgs forbids ProxyCommand, LocalCommand, Include, or provider options",
        };
      }
      if (expectingOptionValue) {
        if (arg.startsWith("-")) {
          return { ok: false, error: "SSH extraArgs option flag is missing its value" };
        }
        if (VALUE_DANGEROUS_SSH_OPTION_RE.test(arg)) {
          return {
            ok: false,
            error: "SSH extraArgs forbids ProxyCommand, LocalCommand, Include, or provider options",
          };
        }
        expectingOptionValue = false;
      } else if (SSH_VALUE_TAKING_FLAGS.has(arg)) {
        expectingOptionValue = true;
      }
      cleanedArgs.push(arg);
    }
    if (expectingOptionValue) {
      return { ok: false, error: "SSH extraArgs cannot end with a dangling option flag" };
    }
    if (cleanedArgs.length > 0) {
      extraArgs = cleanedArgs;
    }
  }

  return {
    ok: true,
    config: {
      host,
      port,
      user,
      remoteHost,
      remotePort,
      ...(identityFile ? { identityFile } : {}),
      ...(extraArgs ? { extraArgs } : {}),
    },
  };
}

export function normalizeRemoteUrl(
  rawUrl: string,
): { ok: true; url: string; origin: string } | { ok: false; error: string } {
  if (typeof rawUrl !== "string") {
    return { ok: false, error: "Remote URL is required" };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, error: "Remote URL is required" };
  }
  if (CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) {
    return { ok: false, error: "Remote URL contains invalid whitespace or control characters" };
  }
  if (EXPLICIT_UNSAFE_SCHEME_RE.test(trimmed)) {
    return { ok: false, error: "Remote URL must use http:// or https://" };
  }

  const withScheme = /^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(trimmed)
    ? trimmed
    : /^[a-zA-Z][a-zA-Z\d+\-.]*:(?!\d+(?:\/|$))/.test(trimmed)
      ? trimmed
      : `http://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return { ok: false, error: "Invalid remote URL format" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Remote URL must use http:// or https://" };
  }
  if (!parsed.hostname) {
    return { ok: false, error: "Remote URL must include a host" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Remote URL must not embed credentials; store tokens in Keychain instead" };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const normalizedUrl =
    normalizedPath && normalizedPath !== "/" ? `${parsed.origin}${normalizedPath}` : parsed.origin;

  return {
    ok: true,
    url: normalizedUrl,
    origin: parsed.origin,
  };
}
