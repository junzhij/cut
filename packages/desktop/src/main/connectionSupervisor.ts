import {
  DEFAULT_LOCAL_PROFILE_ID,
  normalizeRemoteUrl,
  validateSshConfig,
  type DesktopConnectionStatus,
  type DesktopDownloadedArtifact,
  type DesktopLocalEngineStatus,
  type DesktopProbeProfileInput,
  type DesktopProbeResult,
  type DesktopRuntimeState,
  type DesktopSaveProfileInput,
  type DesktopSshTunnelStatus,
  type DesktopWorkstationProfile,
} from "@cut/shared";
import type { FetchLike } from "./fileIngest.js";
import type { LocalEngineManager } from "./localEngine.js";
import type { ProfileStore } from "./profileStore.js";
import type { SshTunnelManager } from "./sshTunnel.js";
import type { TokenVault } from "./tokenVault.js";
import type { DesktopPrefs } from "./windowManager.js";

export const RECONNECT_BACKOFF_SCHEDULE_MS = [2000, 4000, 8000, 16000, 30000] as const;
export const MAX_RECONNECT_ATTEMPTS = 5;
export const STEADY_PROBE_INTERVAL_MS = 10_000;
export const STEADY_PROBE_TIMEOUT_MS = 3_000;

export interface WindowBridgeForSupervisor {
  closeSecondaryWindows(): void;
  loadShell(): Promise<void>;
  loadAppOrigin(origin: string): Promise<void>;
  getSessionFetch(): FetchLike;
  getPrefs(): DesktopPrefs;
  isMainFullScreen(): boolean;
  getTrafficLightInsetPx(): number;
  broadcastState(state: DesktopRuntimeState): void;
}

export interface ConnectionSupervisorDeps {
  appVersion: string;
  platform: "darwin" | "linux" | "win32";
  arch: string;
  defaultDownloadsDir: string;
  profileStore: ProfileStore;
  tokenVault: TokenVault;
  localEngine: LocalEngineManager;
  sshTunnel: SshTunnelManager;
  windowBridge: WindowBridgeForSupervisor;
  getRecentDownloads: () => DesktopDownloadedArtifact[];
  fetchFn?: FetchLike;
  probeIntervalMs?: number;
  probeTimeoutMs?: number;
  reconnectBackoffMs?: readonly number[];
  maxReconnectAttempts?: number;
  onStateChange?: (state: DesktopRuntimeState) => void;
}

interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  version?: string;
  error?: string;
}

export class ConnectionSupervisor {
  private activeOrigin: string | null = null;
  private connectionStatus: DesktopConnectionStatus = "starting";
  private connectionError: string | null = null;
  private latencyMs: number | null = null;
  private serverVersion: string | null = null;
  private appLoadedInWindow = false;
  private loadedOrigin: string | null = null;

  private consecutiveFailures = 0;
  private reconnectAttempt = 0;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectEpoch = 0;
  private connectEpochInFlight: number | null = null;
  private disposed = false;

  private readonly probeIntervalMs: number;
  private readonly probeTimeoutMs: number;
  private readonly reconnectBackoffMs: readonly number[];
  private readonly maxReconnectAttempts: number;

  constructor(private readonly deps: ConnectionSupervisorDeps) {
    this.probeIntervalMs = deps.probeIntervalMs ?? STEADY_PROBE_INTERVAL_MS;
    this.probeTimeoutMs = deps.probeTimeoutMs ?? STEADY_PROBE_TIMEOUT_MS;
    this.reconnectBackoffMs = deps.reconnectBackoffMs ?? RECONNECT_BACKOFF_SCHEDULE_MS;
    this.maxReconnectAttempts = deps.maxReconnectAttempts ?? MAX_RECONNECT_ATTEMPTS;
  }

  getActiveOrigin(): string | null {
    return this.activeOrigin;
  }

  getActiveToken(): string | null {
    const profile = this.deps.profileStore.getActiveProfile();
    if (profile.mode === "local") {
      return this.deps.localEngine.getAuthToken();
    }
    return this.deps.tokenVault.getTokenSafe(profile.id);
  }

  getState(): DesktopRuntimeState {
    const prefs = this.deps.windowBridge.getPrefs();
    const activeProfile = this.deps.profileStore.getActiveProfile();
    const localEngine: DesktopLocalEngineStatus = this.deps.localEngine.getStatus();
    const sshTunnel: DesktopSshTunnelStatus = this.deps.sshTunnel.getStatus();

    return {
      isDesktop: true,
      platform: this.deps.platform,
      arch: this.deps.arch,
      appVersion: this.deps.appVersion,
      isFullScreen: this.deps.windowBridge.isMainFullScreen(),
      trafficLightInsetPx: this.deps.windowBridge.getTrafficLightInsetPx(),
      theme: prefs.theme,
      locale: prefs.locale,
      tokenEncryptionMode: this.deps.tokenVault.getEncryptionMode(),
      activeProfileId: activeProfile.id,
      activeProfile,
      profiles: this.deps.profileStore.listProfiles(),
      activeOrigin: this.activeOrigin,
      connectionStatus: this.connectionStatus,
      connectionError: this.connectionError,
      latencyMs: this.latencyMs,
      serverVersion: this.serverVersion,
      defaultDownloadsDir: this.deps.defaultDownloadsDir,
      localEngine,
      sshTunnel,
      recentDownloads: this.deps.getRecentDownloads(),
    };
  }

  emitState(): DesktopRuntimeState {
    const state = this.getState();
    this.deps.windowBridge.broadcastState(state);
    this.deps.onStateChange?.(state);
    return state;
  }

  private getHttpFetch(): FetchLike {
    return this.deps.fetchFn ?? this.deps.windowBridge.getSessionFetch();
  }

  private clearTimers(): void {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async checkHealth(origin: string): Promise<HealthCheckResult> {
    const started = Date.now();
    const fetchFn = this.getHttpFetch();
    try {
      const res = await fetchFn(`${origin}/api/health`, {
        method: "GET",
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      });
      const latencyMs = Math.max(1, Date.now() - started);
      if (!res.ok) {
        return { ok: false, latencyMs, error: `健康检查返回 HTTP ${res.status}` };
      }
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        version?: string;
      } | null;
      if (!data?.ok) {
        return { ok: false, latencyMs, error: "服务端 /api/health 返回未就绪状态" };
      }
      return { ok: true, latencyMs, version: data.version };
    } catch (err) {
      const latencyMs = Math.max(1, Date.now() - started);
      return {
        ok: false,
        latencyMs,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async preAuthenticateSession(origin: string, token: string | null): Promise<void> {
    if (!token) return;
    try {
      const sessionFetch = this.deps.windowBridge.getSessionFetch();
      await sessionFetch(`${origin}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(this.probeTimeoutMs),
      });
    } catch {
      // Non-fatal: renderer fallback / LoginScreen handles invalid or unreachable auth cleanly
    }
  }

  async connectActiveProfile(): Promise<DesktopRuntimeState> {
    return this.connectProfile(this.deps.profileStore.getActiveProfileId());
  }

  async connectProfile(profileId: string): Promise<DesktopRuntimeState> {
    if (this.disposed) return this.getState();

    const epoch = ++this.connectEpoch;
    this.clearTimers();
    this.consecutiveFailures = 0;
    this.reconnectAttempt = 0;

    // Close all secondary windows before changing origin
    this.deps.windowBridge.closeSecondaryWindows();

    const profile = this.deps.profileStore.setActiveProfile(profileId);
    const hadLoadedOrigin = this.appLoadedInWindow || this.activeOrigin !== null || this.loadedOrigin !== null;
    this.activeOrigin = null;
    this.appLoadedInWindow = false;
    this.loadedOrigin = null;
    this.latencyMs = null;
    this.serverVersion = null;
    this.connectionError = null;
    this.connectionStatus = profile.mode === "local" ? "starting" : "connecting";
    this.emitState();

    // Navigate away from the previous origin before stopping its server/tunnel
    // so open SSE streams (/api/events) close cleanly without ERR_INCOMPLETE_CHUNKED_ENCODING.
    if (hadLoadedOrigin) {
      await this.deps.windowBridge.loadShell();
    }

    // Tear down prior transport when switching
    await this.deps.sshTunnel.disconnect();
    if (profile.mode !== "local") {
      await this.deps.localEngine.stop();
    }
    if (epoch !== this.connectEpoch || this.disposed) {
      return this.getState();
    }

    this.connectEpochInFlight = epoch;
    try {
      const origin = await this.establishTransport(profile, epoch);
      if (epoch !== this.connectEpoch || this.disposed) {
        return this.getState();
      }

      const health = await this.checkHealth(origin);
      if (epoch !== this.connectEpoch || this.disposed) {
        return this.getState();
      }

      if (!health.ok) {
        throw new Error(health.error ?? "无法连接到工作站 /api/health");
      }

      this.activeOrigin = origin;
      this.latencyMs = health.latencyMs;
      this.serverVersion = health.version ?? null;
      this.connectionError = null;

      // Seed httpOnly cut_session cookie before loading the web app URL
      const token = this.getActiveToken();
      await this.preAuthenticateSession(origin, token);
      if (epoch !== this.connectEpoch || this.disposed) {
        return this.getState();
      }

      await this.deps.windowBridge.loadAppOrigin(origin);
      if (epoch !== this.connectEpoch || this.disposed) {
        return this.getState();
      }

      this.loadedOrigin = origin;
      this.appLoadedInWindow = true;
      this.connectionStatus = "connected";
      this.deps.profileStore.updateLastConnected(profile.id);
      this.startSteadyStateProbe(epoch);
      return this.emitState();
    } catch (err) {
      if (epoch !== this.connectEpoch || this.disposed) {
        return this.getState();
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.connectionStatus = "error";
      this.connectionError = msg;
      this.activeOrigin = null;
      this.loadedOrigin = null;
      this.appLoadedInWindow = false;
      await this.deps.windowBridge.loadShell();
      return this.emitState();
    } finally {
      if (this.connectEpochInFlight === epoch) {
        this.connectEpochInFlight = null;
      }
    }
  }

  private async establishTransport(
    profile: DesktopWorkstationProfile,
    epoch: number,
  ): Promise<string> {
    if (profile.mode === "local") {
      const status = await this.deps.localEngine.start(profile.preferredLocalPort ?? 0);
      if (epoch !== this.connectEpoch) {
        throw new Error("连接已被新的切换操作取消");
      }
      if (!status.origin) {
        throw new Error(status.error ?? "本机引擎未能返回可用端口");
      }
      return status.origin;
    }

    if (profile.mode === "remote") {
      const norm = normalizeRemoteUrl(profile.remoteUrl ?? "");
      if (!norm.ok) {
        throw new Error(norm.error);
      }
      return norm.origin;
    }

    if (!profile.ssh) {
      throw new Error("缺少 SSH 隧道配置");
    }
    const res = await this.deps.sshTunnel.connect(profile.ssh);
    return res.origin;
  }

  private startSteadyStateProbe(epoch: number): void {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
    }
    this.consecutiveFailures = 0;
    this.probeTimer = setInterval(() => {
      void this.runSteadyStateProbe(epoch);
    }, this.probeIntervalMs);
  }

  async runSteadyStateProbe(expectedEpoch = this.connectEpoch): Promise<void> {
    if (this.disposed || expectedEpoch !== this.connectEpoch) return;
    if (this.connectionStatus !== "connected" || !this.activeOrigin) return;

    const health = await this.checkHealth(this.activeOrigin);
    if (this.disposed || expectedEpoch !== this.connectEpoch) return;

    if (health.ok) {
      this.consecutiveFailures = 0;
      this.latencyMs = health.latencyMs;
      if (health.version) this.serverVersion = health.version;
      this.emitState();
      return;
    }

    this.consecutiveFailures += 1;
    if (this.consecutiveFailures < 2) {
      // Tolerate 1 transient failure
      return;
    }

    this.enterReconnecting(expectedEpoch, health.error ?? "健康检查连续失败");
  }

  handleSshTunnelUnexpectedExit(errorMsg: string): void {
    if (this.disposed) return;
    const active = this.deps.profileStore.getActiveProfile();
    if (active.mode !== "ssh") return;
    if (this.connectionStatus === "connected" || this.connectionStatus === "connecting") {
      this.enterReconnecting(this.connectEpoch, errorMsg);
    }
  }

  handleLocalEngineStatusUpdate(status: DesktopLocalEngineStatus): void {
    if (this.disposed) return;
    const active = this.deps.profileStore.getActiveProfile();
    if (active.mode === "local" && this.connectEpochInFlight !== this.connectEpoch) {
      if (status.status === "crashed") {
        this.clearTimers();
        this.connectionStatus = "error";
        this.connectionError = status.error ?? "本机引擎已崩溃";
        this.activeOrigin = null;
        if (!this.appLoadedInWindow) {
          this.loadedOrigin = null;
          void this.deps.windowBridge.loadShell();
        }
      } else if (status.status === "running" && status.origin) {
        const nextOrigin = status.origin;
        const originChanged = this.loadedOrigin !== nextOrigin;
        this.activeOrigin = nextOrigin;
        if (
          this.connectionStatus === "reconnecting" ||
          this.connectionStatus === "starting" ||
          this.connectionStatus === "error"
        ) {
          this.consecutiveFailures = 0;
          this.reconnectAttempt = 0;
          this.connectionStatus = "connected";
          this.connectionError = null;
          this.startSteadyStateProbe(this.connectEpoch);
        }
        if (originChanged) {
          void this.reloadRecoveredOrigin(this.connectEpoch, nextOrigin);
        }
      } else if (status.status === "starting" && this.connectionStatus === "connected") {
        this.connectionStatus = "reconnecting";
        this.connectionError = status.error ?? "本机引擎正在重启…";
      }
    }
    this.emitState();
  }

  private async reloadRecoveredOrigin(epoch: number, targetOrigin: string): Promise<void> {
    if (this.disposed || epoch !== this.connectEpoch || this.activeOrigin !== targetOrigin) {
      return;
    }
    const prevLoaded = this.loadedOrigin;
    this.loadedOrigin = targetOrigin;
    try {
      this.deps.windowBridge.closeSecondaryWindows();
      await this.preAuthenticateSession(targetOrigin, this.getActiveToken());
      if (this.disposed || epoch !== this.connectEpoch || this.activeOrigin !== targetOrigin) {
        return;
      }
      await this.deps.windowBridge.loadAppOrigin(targetOrigin);
      this.appLoadedInWindow = true;
    } catch {
      if (this.loadedOrigin === targetOrigin) {
        this.loadedOrigin = prevLoaded;
      }
    }
  }

  private enterReconnecting(epoch: number, reason: string): void {
    if (this.disposed || epoch !== this.connectEpoch) return;
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.connectionStatus = "reconnecting";
    this.connectionError = reason;
    this.reconnectAttempt = 0;
    this.emitState();
    this.scheduleNextReconnect(epoch);
  }

  private scheduleNextReconnect(epoch: number): void {
    if (this.disposed || epoch !== this.connectEpoch) return;

    if (this.reconnectAttempt >= this.maxReconnectAttempts) {
      this.connectionStatus = "error";
      this.connectionError = `工作站连接中断，已连续重连 ${this.maxReconnectAttempts} 次均失败`;
      if (!this.appLoadedInWindow) {
        void this.deps.windowBridge.loadShell();
      }
      this.emitState();
      return;
    }

    const delayIdx = Math.min(this.reconnectAttempt, this.reconnectBackoffMs.length - 1);
    const delayMs = this.reconnectBackoffMs[delayIdx] ?? 2000;
    this.reconnectAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.attemptReconnectOnce(epoch);
    }, delayMs);
  }

  private async attemptReconnectOnce(epoch: number): Promise<void> {
    if (this.disposed || epoch !== this.connectEpoch) return;
    const profile = this.deps.profileStore.getActiveProfile();

    try {
      let targetOrigin = this.activeOrigin;

      if (profile.mode === "ssh") {
        const sshStatus = this.deps.sshTunnel.getStatus();
        if (sshStatus.status !== "connected" || !this.deps.sshTunnel.getOrigin()) {
          if (!profile.ssh) throw new Error("缺少 SSH 配置");
          const tun = await this.deps.sshTunnel.connect(profile.ssh);
          targetOrigin = tun.origin;
        } else {
          targetOrigin = this.deps.sshTunnel.getOrigin();
        }
      } else if (profile.mode === "local") {
        const localStatus = this.deps.localEngine.getStatus();
        if (localStatus.status === "running" && localStatus.origin) {
          targetOrigin = localStatus.origin;
        } else {
          const restarted = await this.deps.localEngine.start(profile.preferredLocalPort ?? 0);
          targetOrigin = restarted.origin;
        }
      } else if (profile.mode === "remote") {
        const norm = normalizeRemoteUrl(profile.remoteUrl ?? "");
        if (!norm.ok) throw new Error(norm.error);
        targetOrigin = norm.origin;
      }

      if (this.disposed || epoch !== this.connectEpoch) return;
      if (!targetOrigin) throw new Error("未解析到有效工作站地址");

      const health = await this.checkHealth(targetOrigin);
      if (this.disposed || epoch !== this.connectEpoch) return;
      if (!health.ok) {
        throw new Error(health.error ?? "工作站健康检查失败");
      }

      this.activeOrigin = targetOrigin;
      this.latencyMs = health.latencyMs;
      if (health.version) this.serverVersion = health.version;
      this.consecutiveFailures = 0;
      this.reconnectAttempt = 0;
      this.connectionStatus = "connected";
      this.connectionError = null;
      this.deps.profileStore.updateLastConnected(profile.id);

      const needsOriginLoad = !this.appLoadedInWindow || this.loadedOrigin !== targetOrigin;
      if (needsOriginLoad) {
        this.deps.windowBridge.closeSecondaryWindows();
        await this.preAuthenticateSession(targetOrigin, this.getActiveToken());
        if (this.disposed || epoch !== this.connectEpoch) return;
        this.loadedOrigin = targetOrigin;
        await this.deps.windowBridge.loadAppOrigin(targetOrigin);
        this.appLoadedInWindow = true;
      } else {
        await this.preAuthenticateSession(targetOrigin, this.getActiveToken());
      }

      this.startSteadyStateProbe(epoch);
      this.emitState();
    } catch (err) {
      if (this.disposed || epoch !== this.connectEpoch) return;
      this.connectionError = err instanceof Error ? err.message : String(err);
      this.emitState();
      this.scheduleNextReconnect(epoch);
    }
  }

  async saveProfile(input: DesktopSaveProfileInput): Promise<DesktopRuntimeState> {
    this.deps.profileStore.saveProfile(input);
    return this.emitState();
  }

  async deleteProfile(profileId: string): Promise<DesktopRuntimeState> {
    const wasActive = this.deps.profileStore.getActiveProfileId() === profileId;
    this.deps.profileStore.deleteProfile(profileId);
    if (wasActive) {
      return this.connectProfile(DEFAULT_LOCAL_PROFILE_ID);
    }
    return this.emitState();
  }

  async restartLocalEngine(): Promise<DesktopRuntimeState> {
    const active = this.deps.profileStore.getActiveProfile();
    if (active.mode !== "local") {
      await this.deps.localEngine.restart(0);
      return this.emitState();
    }
    this.clearTimers();
    this.deps.windowBridge.closeSecondaryWindows();
    if (this.appLoadedInWindow || this.activeOrigin !== null || this.loadedOrigin !== null) {
      this.activeOrigin = null;
      this.appLoadedInWindow = false;
      this.loadedOrigin = null;
      await this.deps.windowBridge.loadShell();
    }
    this.connectionStatus = "starting";
    this.connectionError = null;
    this.emitState();
    await this.deps.localEngine.restart(active.preferredLocalPort ?? 0);
    return this.connectProfile(active.id);
  }

  async disconnectToShell(): Promise<DesktopRuntimeState> {
    this.connectEpoch += 1;
    this.clearTimers();
    this.deps.windowBridge.closeSecondaryWindows();
    this.activeOrigin = null;
    this.appLoadedInWindow = false;
    this.loadedOrigin = null;
    this.connectionStatus = "stopped";
    this.connectionError = null;
    this.latencyMs = null;
    await this.deps.sshTunnel.disconnect();
    await this.deps.localEngine.stop();
    await this.deps.windowBridge.loadShell();
    return this.emitState();
  }

  async probeProfile(input: DesktopProbeProfileInput): Promise<DesktopProbeResult> {
    const fetchFn = this.getHttpFetch();
    const token =
      input.authToken !== undefined && input.authToken.trim()
        ? input.authToken.trim()
        : input.profileId
          ? this.deps.tokenVault.getTokenSafe(input.profileId)
          : null;

    const probeHttp = async (origin: string): Promise<DesktopProbeResult> => {
      const start = Date.now();
      try {
        const healthRes = await fetchFn(`${origin}/api/health`, {
          method: "GET",
          signal: AbortSignal.timeout(4000),
        });
        const latencyMs = Math.max(1, Date.now() - start);
        if (!healthRes.ok) {
          return {
            ok: false,
            latencyMs,
            origin,
            error: `工作站返回 HTTP ${healthRes.status}`,
          };
        }
        const healthJson = (await healthRes.json().catch(() => null)) as {
          ok?: boolean;
          version?: string;
        } | null;
        if (!healthJson?.ok) {
          return {
            ok: false,
            latencyMs,
            origin,
            error: "工作站 /api/health 状态异常",
          };
        }

        let authenticated: boolean | undefined;
        try {
          const authHeaders: Record<string, string> = {};
          if (token) authHeaders.Authorization = `Bearer ${token}`;
          const statusRes = await fetchFn(`${origin}/api/auth/status`, {
            method: "GET",
            headers: authHeaders,
            signal: AbortSignal.timeout(4000),
          });
          if (statusRes.ok) {
            const statusJson = (await statusRes.json().catch(() => null)) as {
              authenticated?: boolean;
            } | null;
            authenticated = Boolean(statusJson?.authenticated);
          }
        } catch {
          // ignore secondary auth status failure
        }

        return {
          ok: true,
          latencyMs,
          origin,
          version: healthJson.version,
          authenticated,
        };
      } catch (err) {
        return {
          ok: false,
          latencyMs: Math.max(1, Date.now() - start),
          origin,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    if (input.mode === "local") {
      const localOrigin = this.deps.localEngine.getStatus().origin;
      if (!localOrigin) {
        return {
          ok: false,
          latencyMs: 0,
          error: "本机引擎当前未运行",
        };
      }
      return probeHttp(localOrigin);
    }

    if (input.mode === "remote") {
      const norm = normalizeRemoteUrl(input.remoteUrl ?? "");
      if (!norm.ok) {
        return { ok: false, latencyMs: 0, error: norm.error };
      }
      return probeHttp(norm.origin);
    }

    if (input.mode === "ssh") {
      const sshCheck = validateSshConfig(input.ssh);
      if (!sshCheck.ok) {
        return { ok: false, latencyMs: 0, error: sshCheck.error };
      }
      try {
        return await this.deps.sshTunnel.withEphemeralTunnel(sshCheck.config, (localOrigin) =>
          probeHttp(localOrigin),
        );
      } catch (err) {
        return {
          ok: false,
          latencyMs: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return { ok: false, latencyMs: 0, error: "不支持的连接模式" };
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.connectEpoch += 1;
    this.clearTimers();
    await this.deps.sshTunnel.disconnect();
    await this.deps.localEngine.stop();
  }
}
