import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_LOCAL_PROFILE_ID,
  DEFAULT_REMOTE_CUT_PORT,
  DEFAULT_REMOTE_HOST,
  DEFAULT_SSH_PORT,
  normalizeRemoteUrl,
  validateSshConfig,
  type DesktopConnectionMode,
  type DesktopConnectionStatus,
  type DesktopProbeResult,
  type DesktopSaveProfileInput,
  type DesktopWorkstationProfile,
} from "@cut/shared";
import {
  ArrowsClockwise,
  CheckCircle,
  Eye,
  EyeSlash,
  FolderOpen,
  HardDrives,
  Key,
  Laptop,
  LockSimple,
  PlugsConnected,
  Plus,
  ShieldCheck,
  SpinnerGap,
  Terminal,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import {
  getDesktopBridge,
  useDesktopState,
  useDesktopStore,
} from "../../lib/desktopBridge";
import {
  formatRelativeTime,
  isImeComposing,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { formatFileSize } from "../home/projectListUtils";

interface WorkstationCenterModalProps {
  open: boolean;
  onClose: () => void;
}

const BINARY_ORDER: Array<{ key: string; label: string }> = [
  { key: "bun", label: "Bun" },
  { key: "claude", label: "Claude" },
  { key: "codex", label: "Codex" },
  { key: "ffmpeg", label: "FFmpeg" },
  { key: "ffprobe", label: "FFprobe" },
  { key: "chromium", label: "Chromium" },
  { key: "git", label: "Git" },
];

function statusColor(status: DesktopConnectionStatus | undefined): string {
  switch (status) {
    case "connected":
      return "var(--cut-accent-green)";
    case "starting":
    case "connecting":
    case "reconnecting":
      return "var(--cut-accent-amber)";
    case "error":
    case "stopped":
      return "var(--cut-accent-red)";
    default:
      return "var(--cut-text-tertiary)";
  }
}

export function WorkstationCenterModal({ open, onClose }: WorkstationCenterModalProps) {
  const { locale, l } = useI18n();
  const bridge = getDesktopBridge();
  const runtime = useDesktopState();
  const setDesktopState = useDesktopStore((s) => s.setState);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
  });

  const [selectedId, setSelectedId] = useState<string>(DEFAULT_LOCAL_PROFILE_ID);
  const [name, setName] = useState("");
  const [mode, setMode] = useState<DesktopConnectionMode>("local");
  const [preferredLocalPort, setPreferredLocalPort] = useState("0");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [sshHost, setSshHost] = useState("");
  const [sshPort, setSshPort] = useState(String(DEFAULT_SSH_PORT));
  const [sshUser, setSshUser] = useState("");
  const [sshRemoteHost, setSshRemoteHost] = useState(DEFAULT_REMOTE_HOST);
  const [sshRemotePort, setSshRemotePort] = useState(String(DEFAULT_REMOTE_CUT_PORT));
  const [sshIdentityFile, setSshIdentityFile] = useState("");

  const [authToken, setAuthToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [clearSavedToken, setClearSavedToken] = useState(false);
  const [autoDownloadRenders, setAutoDownloadRenders] = useState(true);
  const [rendersDownloadDir, setRendersDownloadDir] = useState("");

  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<DesktopProbeResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [restartingEngine, setRestartingEngine] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const profiles = useMemo(() => runtime?.profiles ?? [], [runtime?.profiles]);

  const hydrateDraftFromProfile = (profile: DesktopWorkstationProfile) => {
    setSelectedId(profile.id);
    setName(profile.name);
    setMode(profile.mode);
    setPreferredLocalPort(String(profile.preferredLocalPort ?? 0));
    setRemoteUrl(profile.remoteUrl ?? "");
    setSshHost(profile.ssh?.host ?? "");
    setSshPort(String(profile.ssh?.port ?? DEFAULT_SSH_PORT));
    setSshUser(profile.ssh?.user ?? "");
    setSshRemoteHost(profile.ssh?.remoteHost ?? DEFAULT_REMOTE_HOST);
    setSshRemotePort(String(profile.ssh?.remotePort ?? DEFAULT_REMOTE_CUT_PORT));
    setSshIdentityFile(profile.ssh?.identityFile ?? "");
    setAuthToken("");
    setShowToken(false);
    setClearSavedToken(false);
    setAutoDownloadRenders(profile.autoDownloadRenders);
    setRendersDownloadDir(profile.rendersDownloadDir ?? "");
    setProbeResult(null);
    setFormError(null);
    setNotice(null);
  };

  const startNewRemoteDraft = () => {
    setSelectedId("__new__");
    setName(l("远程 Linux 工作站", "Remote Linux Workstation"));
    setMode("remote");
    setPreferredLocalPort("0");
    setRemoteUrl("http://");
    setSshHost("");
    setSshPort(String(DEFAULT_SSH_PORT));
    setSshUser("");
    setSshRemoteHost(DEFAULT_REMOTE_HOST);
    setSshRemotePort(String(DEFAULT_REMOTE_CUT_PORT));
    setSshIdentityFile("");
    setAuthToken("");
    setShowToken(false);
    setClearSavedToken(false);
    setAutoDownloadRenders(true);
    setRendersDownloadDir(runtime?.defaultDownloadsDir ?? "");
    setProbeResult(null);
    setFormError(null);
    setNotice(null);
  };

  useEffect(() => {
    if (!open) return;
    if (bridge) {
      void bridge
        .getState()
        .then((next) => {
          setDesktopState(next);
          const active =
            next.profiles.find((p) => p.id === next.activeProfileId) ?? next.profiles[0];
          if (active) hydrateDraftFromProfile(active);
        })
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const resolvedBinariesMap = useMemo(() => {
    const raw = runtime?.localEngine.resolvedBinaries ?? {};
    const lowerMap = new Map<string, string | null>();
    for (const [k, v] of Object.entries(raw)) {
      lowerMap.set(k.toLowerCase(), v);
    }
    return lowerMap;
  }, [runtime?.localEngine.resolvedBinaries]);

  if (!open || !bridge) return null;

  const isNew = selectedId === "__new__";
  const selectedProfile = isNew
    ? null
    : profiles.find((p) => p.id === selectedId) ?? runtime?.activeProfile ?? null;
  const isBuiltin = Boolean(selectedProfile?.builtin);
  const hasSavedToken = Boolean(selectedProfile?.hasSavedToken && !clearSavedToken);

  const encryptionBadgeLabel =
    runtime?.tokenEncryptionMode === "safestorage"
      ? l("已加密保存于钥匙串", "Encrypted in Keychain")
      : l("本地加密保护", "Locally Encrypted");

  const buildValidatedInput = (): DesktopSaveProfileInput | null => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError(l("请输入工作站配置名称", "Please enter a workstation profile name"));
      return null;
    }

    let normalizedUrl: string | undefined;
    let validatedSsh: DesktopSaveProfileInput["ssh"] | undefined;
    let parsedLocalPort: number | undefined;

    if (mode === "local") {
      const p = Number.parseInt(preferredLocalPort.trim() || "0", 10);
      if (!Number.isFinite(p) || p < 0 || p > 65535) {
        setFormError(l("本地端口须在 0–65535 之间（0 表示自动分配）", "Local port must be 0–65535"));
        return null;
      }
      parsedLocalPort = p;
    } else if (mode === "remote") {
      const check = normalizeRemoteUrl(remoteUrl);
      if (!check.ok) {
        setFormError(localizeServerError(check.error, locale));
        return null;
      }
      normalizedUrl = check.url;
    } else if (mode === "ssh") {
      const check = validateSshConfig({
        host: sshHost,
        port: Number.parseInt(sshPort, 10),
        user: sshUser,
        remoteHost: sshRemoteHost || DEFAULT_REMOTE_HOST,
        remotePort: Number.parseInt(sshRemotePort, 10),
        identityFile: sshIdentityFile.trim() || undefined,
      });
      if (!check.ok) {
        setFormError(localizeServerError(check.error, locale));
        return null;
      }
      validatedSsh = check.config;
    }

    const tokenUpdate = clearSavedToken
      ? ""
      : authToken.trim()
        ? authToken.trim()
        : undefined;

    return {
      ...(isNew ? {} : { id: selectedProfile?.id ?? selectedId }),
      name: trimmedName,
      mode,
      ...(normalizedUrl ? { remoteUrl: normalizedUrl } : {}),
      ...(validatedSsh ? { ssh: validatedSsh } : {}),
      ...(parsedLocalPort !== undefined ? { preferredLocalPort: parsedLocalPort } : {}),
      ...(tokenUpdate !== undefined ? { authToken: tokenUpdate } : {}),
      autoDownloadRenders,
      ...(rendersDownloadDir.trim() ? { rendersDownloadDir: rendersDownloadDir.trim() } : {}),
    };
  };

  const handleProbe = async () => {
    setFormError(null);
    setNotice(null);
    setProbeResult(null);

    let probePayload: Parameters<typeof bridge.probeProfile>[0];
    if (mode === "local") {
      probePayload = {
        mode: "local",
        profileId: isNew ? undefined : selectedProfile?.id,
      };
    } else if (mode === "remote") {
      const check = normalizeRemoteUrl(remoteUrl);
      if (!check.ok) {
        setFormError(localizeServerError(check.error, locale));
        return;
      }
      probePayload = {
        mode: "remote",
        remoteUrl: check.url,
        profileId: isNew ? undefined : selectedProfile?.id,
        ...(authToken.trim() ? { authToken: authToken.trim() } : {}),
      };
    } else {
      const check = validateSshConfig({
        host: sshHost,
        port: Number.parseInt(sshPort, 10),
        user: sshUser,
        remoteHost: sshRemoteHost || DEFAULT_REMOTE_HOST,
        remotePort: Number.parseInt(sshRemotePort, 10),
        identityFile: sshIdentityFile.trim() || undefined,
      });
      if (!check.ok) {
        setFormError(localizeServerError(check.error, locale));
        return;
      }
      probePayload = {
        mode: "ssh",
        ssh: check.config,
        profileId: isNew ? undefined : selectedProfile?.id,
        ...(authToken.trim() ? { authToken: authToken.trim() } : {}),
      };
    }

    setProbing(true);
    try {
      const res = await bridge.probeProfile(probePayload);
      setProbeResult(res);
    } catch (err) {
      setProbeResult({
        ok: false,
        latencyMs: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setProbing(false);
    }
  };

  const handleSaveAndConnect = async () => {
    setFormError(null);
    setNotice(null);
    const input = buildValidatedInput();
    if (!input) return;

    setSaving(true);
    try {
      const prevIds = new Set(profiles.map((p) => p.id));
      const savedState = await bridge.saveProfile(input);
      setDesktopState(savedState);

      let targetId = input.id;
      if (!targetId) {
        const added =
          savedState.profiles.find((p) => !prevIds.has(p.id)) ??
          savedState.profiles[savedState.profiles.length - 1];
        targetId = added?.id;
      }

      if (targetId) {
        const connectedState = await bridge.connectProfile(targetId);
        setDesktopState(connectedState);
        const updatedProfile =
          connectedState.profiles.find((p) => p.id === targetId) ??
          connectedState.activeProfile;
        if (updatedProfile) {
          hydrateDraftFromProfile(updatedProfile);
        }
      }
      setNotice(l("配置已保存并发起连接", "Profile saved and connecting"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : l("保存或连接失败", "Failed to save or connect"));
    } finally {
      setSaving(false);
    }
  };

  const handleConnectExisting = async (profileId: string) => {
    setFormError(null);
    setNotice(null);
    setConnectingId(profileId);
    try {
      const next = await bridge.connectProfile(profileId);
      setDesktopState(next);
      const target = next.profiles.find((p) => p.id === profileId);
      if (target) hydrateDraftFromProfile(target);
      setNotice(l("已切换工作站连接", "Switched workstation connection"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : l("连接工作站失败", "Connection failed"));
    } finally {
      setConnectingId(null);
    }
  };

  const handleDeleteProfile = async () => {
    if (isNew || !selectedProfile || selectedProfile.builtin) return;
    setDeleting(true);
    setFormError(null);
    try {
      const next = await bridge.deleteProfile(selectedProfile.id);
      setDesktopState(next);
      const fallback =
        next.profiles.find((p) => p.id === next.activeProfileId) ?? next.profiles[0];
      if (fallback) hydrateDraftFromProfile(fallback);
      setNotice(l("已删除工作站配置", "Deleted workstation profile"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : l("删除配置失败", "Failed to delete profile"));
    } finally {
      setDeleting(false);
    }
  };

  const handleClearSavedToken = async () => {
    if (isNew || !selectedProfile) {
      setAuthToken("");
      setClearSavedToken(true);
      return;
    }
    setFormError(null);
    try {
      const next = await bridge.saveProfile({
        id: selectedProfile.id,
        name: selectedProfile.name,
        mode: selectedProfile.mode,
        ...(selectedProfile.remoteUrl ? { remoteUrl: selectedProfile.remoteUrl } : {}),
        ...(selectedProfile.ssh ? { ssh: selectedProfile.ssh } : {}),
        ...(selectedProfile.preferredLocalPort !== undefined
          ? { preferredLocalPort: selectedProfile.preferredLocalPort }
          : {}),
        authToken: "",
        autoDownloadRenders: selectedProfile.autoDownloadRenders,
        ...(selectedProfile.rendersDownloadDir
          ? { rendersDownloadDir: selectedProfile.rendersDownloadDir }
          : {}),
      });
      setDesktopState(next);
      setAuthToken("");
      setClearSavedToken(true);
      setNotice(l("已从安全存储清除该工作站令牌", "Cleared saved token"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : l("清除令牌失败", "Failed to clear token"));
    }
  };

  const handlePickIdentityFile = async () => {
    try {
      const picked = await bridge.pickFiles({
        title: l("选择 SSH 私钥文件", "Select SSH Identity File"),
        multi: false,
      });
      if (picked[0]) {
        setSshIdentityFile(picked[0]);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handlePickExportsDir = async () => {
    try {
      const picked = await bridge.pickDirectory({
        title: l("选择成片自动导出目录", "Select Render Exports Directory"),
        defaultPath: rendersDownloadDir || runtime?.defaultDownloadsDir,
      });
      if (picked) {
        setRendersDownloadDir(picked);
      }
    } catch {
      // ignore cancelled dialog
    }
  };

  const handleRestartLocalEngine = async () => {
    setRestartingEngine(true);
    setFormError(null);
    try {
      const next = await bridge.restartLocalEngine();
      setDesktopState(next);
      setNotice(l("本地引擎已发起重启", "Local engine restart triggered"));
    } catch (err) {
      setFormError(err instanceof Error ? err.message : l("重启本地引擎失败", "Failed to restart engine"));
    } finally {
      setRestartingEngine(false);
    }
  };

  const localEngine = runtime?.localEngine;
  const sshTunnel = runtime?.sshTunnel;
  const recentDownloads = runtime?.recentDownloads ?? [];

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5"
      style={{ background: "rgba(0, 0, 0, 0.64)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        data-testid="workstation-center-modal"
        aria-label={l("工作站连接中心", "Workstation Connection Center")}
        className="cut-modal-panel w-full max-w-[960px] h-[min(86dvh,760px)] rounded-2xl overflow-hidden flex flex-col focus:outline-none"
      >
        {/* Top Modal Header */}
        <header
          className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3 shrink-0"
          style={{
            background: "var(--cut-surface)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
              style={{
                background: "var(--cut-accent-green-light)",
                border: "1px solid var(--cut-accent-green-border)",
              }}
            >
              <PlugsConnected size={16} style={{ color: "var(--cut-accent-green)" }} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2
                  className="text-[14.5px] font-semibold tracking-[-0.015em] truncate"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {l("工作站连接中心", "Workstation Connection Center")}
                </h2>
                {runtime && (
                  <span
                    className="inline-flex items-center gap-1.5 text-[10.5px] cut-mono px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-secondary)",
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ background: statusColor(runtime.connectionStatus) }}
                    />
                    <span>{runtime.activeProfile.name}</span>
                    {typeof runtime.latencyMs === "number" && (
                      <span style={{ color: "var(--cut-text-tertiary)" }}>
                        · {runtime.latencyMs}ms
                      </span>
                    )}
                  </span>
                )}
              </div>
              <p className="text-[11px] truncate mt-0.5" style={{ color: "var(--cut-text-secondary)" }}>
                {l(
                  "切换本机引擎、远程直连或 SSH 安全隧道，管理加密凭证、本地引擎诊断与 Mac 导出闭环",
                  "Switch between Local Engine, Remote URL, and SSH Tunnel; inspect diagnostics & local Mac exports",
                )}
              </p>
            </div>
          </div>

          <button
            ref={closeBtnRef}
            type="button"
            data-testid="workstation-close-btn"
            onClick={onClose}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
            aria-label={l("关闭", "Close")}
          >
            <X size={15} />
          </button>
        </header>

        {/* Master-Detail Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
          {/* Left Rail: Profiles */}
          <aside
            className="w-full md:w-[258px] shrink-0 flex flex-col min-h-0 border-b md:border-b-0 md:border-r"
            style={{
              background: "var(--cut-bg)",
              borderColor: "var(--cut-border)",
            }}
          >
            <div className="p-3 shrink-0" style={{ borderBottom: "1px solid var(--cut-border)" }}>
              <button
                type="button"
                data-testid="workstation-new-btn"
                onClick={startNewRemoteDraft}
                className="cut-btn-primary w-full h-8 px-3 text-[12px] inline-flex items-center justify-center gap-1.5"
              >
                <Plus size={13} weight="bold" />
                <span>{l("新建远程工作站", "New Remote Workstation")}</span>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto cut-scroll p-2 space-y-1.5 max-h-[180px] md:max-h-none">
              {profiles.map((p) => {
                const isSelected = !isNew && (selectedProfile?.id ?? selectedId) === p.id;
                const isActive = runtime?.activeProfileId === p.id;
                const ModeIcon =
                  p.mode === "ssh" ? Terminal : p.mode === "remote" ? HardDrives : Laptop;
                const modeLabel =
                  p.mode === "ssh"
                    ? l("SSH 隧道", "SSH Tunnel")
                    : p.mode === "remote"
                      ? l("远程直连", "Remote URL")
                      : l("本地", "Local");

                return (
                  <div
                    key={p.id}
                    role="button"
                    tabIndex={0}
                    data-testid={`workstation-profile-${p.id}`}
                    onClick={() => hydrateDraftFromProfile(p)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        hydrateDraftFromProfile(p);
                      }
                    }}
                    className="w-full text-left p-2.5 rounded-xl cursor-pointer transition-colors space-y-1.5"
                    style={{
                      background: isSelected ? "var(--cut-surface2)" : "var(--cut-surface)",
                      border: `1px solid ${
                        isSelected
                          ? "var(--cut-accent-green-border)"
                          : isActive
                            ? "var(--cut-border-light)"
                            : "var(--cut-border)"
                      }`,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{
                            background: isActive
                              ? statusColor(runtime?.connectionStatus)
                              : "var(--cut-text-tertiary)",
                          }}
                        />
                        <ModeIcon
                          size={13}
                          className="shrink-0"
                          style={{ color: "var(--cut-text-secondary)" }}
                        />
                        <span
                          className="text-[12.5px] font-medium truncate"
                          style={{ color: "var(--cut-heading)" }}
                        >
                          {p.name}
                        </span>
                      </div>
                      <span
                        className="text-[9.5px] cut-mono px-1.5 py-px rounded shrink-0"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {modeLabel}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[10.5px]">
                      <span
                        className="cut-mono truncate"
                        style={{ color: "var(--cut-text-tertiary)" }}
                      >
                        {p.mode === "local"
                          ? runtime?.activeProfileId === p.id && runtime.activeOrigin
                            ? runtime.activeOrigin
                            : l("自动空闲端口", "Auto free port")
                          : p.mode === "remote"
                            ? p.remoteUrl || "—"
                            : p.ssh
                              ? `${p.ssh.user}@${p.ssh.host}:${p.ssh.port}`
                              : "SSH"}
                      </span>

                      {isActive ? (
                        <span
                          className="text-[9.5px] cut-mono px-1.5 py-px rounded shrink-0"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          {l("当前", "Active")}
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={connectingId === p.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleConnectExisting(p.id);
                          }}
                          className="cut-btn-secondary h-5 px-2 text-[10px] shrink-0"
                        >
                          {connectingId === p.id ? l("切换中…", "…") : l("连接", "Connect")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>

          {/* Right Pane: Connection Form + Diagnostics + Recent Exports */}
          <div className="flex-1 min-w-0 overflow-y-auto cut-scroll p-4 sm:p-5 space-y-5">
            {/* Connection Error Banner */}
            {runtime?.connectionError && (
              <div
                role="alert"
                className="rounded-xl px-3.5 py-2.5 flex items-start gap-2 text-[12px]"
                style={{
                  background: "var(--cut-accent-red-light)",
                  border: "1px solid var(--cut-accent-red-border)",
                  color: "var(--cut-accent-red)",
                }}
              >
                <WarningCircle size={15} className="shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="font-medium">{l("当前连接存在异常", "Connection Alert")}</div>
                  <div className="text-[11.5px] opacity-90 break-words">
                    {runtime.connectionError}
                  </div>
                </div>
              </div>
            )}

            {/* 1. Connection Settings Card */}
            <section
              className="rounded-xl p-4 space-y-4"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3
                  className="text-[13px] font-semibold"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {isNew
                    ? l("新建工作站配置", "New Workstation Profile")
                    : l("工作站连接设置", "Workstation Connection Settings")}
                </h3>

                {/* Mode Segmented Selector */}
                <div className="cut-segmented inline-flex items-center gap-0.5">
                  {(
                    [
                      { id: "local" as const, label: l("本机引擎", "Local Engine") },
                      { id: "remote" as const, label: l("远程直连 URL", "Remote URL") },
                      { id: "ssh" as const, label: l("SSH 安全隧道", "SSH Tunnel") },
                    ] as const
                  ).map((opt) => {
                    const active = mode === opt.id;
                    const disabled = isBuiltin && opt.id !== "local";
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={disabled}
                        data-testid={`workstation-mode-${opt.id}`}
                        data-active={active ? "true" : "false"}
                        onClick={() => {
                          if (!disabled) {
                            setMode(opt.id);
                            setProbeResult(null);
                            setFormError(null);
                          }
                        }}
                        className="cut-segmented-item h-6 px-2.5 text-[11px] whitespace-nowrap disabled:opacity-35"
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Name + Local/Remote/SSH Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className={mode === "remote" ? "" : "sm:col-span-2"}>
                  <label
                    className="block text-[11px] mb-1"
                    style={{ color: "var(--cut-text-secondary)" }}
                  >
                    {l("工作站名称", "Profile Name")}
                  </label>
                  <input
                    type="text"
                    data-testid="workstation-name-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={l("例如：GPU 服务器 · A100", "e.g. Linux GPU Workstation")}
                    className="cut-input w-full h-8 px-2.5 text-[12px]"
                  />
                </div>

                {mode === "remote" && (
                  <div>
                    <label
                      className="block text-[11px] mb-1"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      {l("服务端地址 (URL)", "Server URL")}
                    </label>
                    <input
                      type="text"
                      data-testid="workstation-url-input"
                      value={remoteUrl}
                      onChange={(e) => setRemoteUrl(e.target.value)}
                      placeholder="http://192.168.1.50:4310"
                      className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                    />
                  </div>
                )}
              </div>

              {mode === "local" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      className="block text-[11px] mb-1"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      {l("首选本地端口（0 为自动空闲端口）", "Preferred Local Port (0 = auto)")}
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={65535}
                      value={preferredLocalPort}
                      onChange={(e) => setPreferredLocalPort(e.target.value)}
                      className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                    />
                  </div>
                  <div className="flex items-end">
                    <p
                      className="text-[11px] leading-snug"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {l(
                        "本机模式将自动加载 Mac 登录 Shell 环境变量（含 Homebrew、Bun、Claude、FFmpeg）并自动完成鉴权握手。",
                        "Local mode resolves your login shell PATH and handles auth handshake automatically.",
                      )}
                    </p>
                  </div>
                </div>
              )}

              {mode === "ssh" && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="sm:col-span-2">
                      <label
                        className="block text-[11px] mb-1"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("SSH 主机地址", "SSH Host")}
                      </label>
                      <input
                        type="text"
                        data-testid="workstation-ssh-host"
                        value={sshHost}
                        onChange={(e) => setSshHost(e.target.value)}
                        placeholder="gpu.studio.internal"
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                    <div>
                      <label
                        className="block text-[11px] mb-1"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("SSH 端口", "SSH Port")}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        data-testid="workstation-ssh-port"
                        value={sshPort}
                        onChange={(e) => setSshPort(e.target.value)}
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label
                        className="block text-[11px] mb-1"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("SSH 用户名", "SSH User")}
                      </label>
                      <input
                        type="text"
                        data-testid="workstation-ssh-user"
                        value={sshUser}
                        onChange={(e) => setSshUser(e.target.value)}
                        placeholder="ubuntu"
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                    <div>
                      <label
                        className="block text-[11px] mb-1"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("远端映射主机", "Remote Target Host")}
                      </label>
                      <input
                        type="text"
                        value={sshRemoteHost}
                        onChange={(e) => setSshRemoteHost(e.target.value)}
                        placeholder="127.0.0.1"
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                    <div>
                      <label
                        className="block text-[11px] mb-1"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("远端 Cut 端口", "Remote Cut Port")}
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        data-testid="workstation-ssh-remote-port"
                        value={sshRemotePort}
                        onChange={(e) => setSshRemotePort(e.target.value)}
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      className="block text-[11px] mb-1"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      {l("SSH 私钥文件（可选）", "Identity File (Optional)")}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        data-testid="workstation-ssh-identity"
                        value={sshIdentityFile}
                        onChange={(e) => setSshIdentityFile(e.target.value)}
                        placeholder="~/.ssh/id_ed25519"
                        className="cut-input flex-1 h-8 px-2.5 text-[12px] cut-mono"
                      />
                      <button
                        type="button"
                        onClick={() => void handlePickIdentityFile()}
                        className="cut-btn-secondary h-8 px-2.5 text-[11.5px] shrink-0"
                      >
                        {l("浏览…", "Browse…")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Auth Token Field (Remote / SSH) */}
              {mode !== "local" && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      className="inline-flex items-center gap-1.5 text-[11px]"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      <Key size={12} />
                      <span>{l("访问令牌（可选，自动免密握手）", "Access Token (Optional)")}</span>
                    </label>

                    <div className="flex items-center gap-1.5">
                      {hasSavedToken && (
                        <>
                          <span
                            data-testid="workstation-token-badge"
                            className="inline-flex items-center gap-1 text-[10px] cut-mono px-2 py-0.5 rounded-full"
                            style={{
                              background: "var(--cut-accent-green-light)",
                              border: "1px solid var(--cut-accent-green-border)",
                              color: "var(--cut-accent-green)",
                            }}
                          >
                            <LockSimple size={10} weight="fill" />
                            <span>{encryptionBadgeLabel}</span>
                          </span>
                          <button
                            type="button"
                            data-testid="workstation-clear-token-btn"
                            onClick={() => void handleClearSavedToken()}
                            className="cut-btn-ghost h-5 px-1.5 text-[10.5px]"
                            style={{ color: "var(--cut-accent-red)" }}
                          >
                            {l("清除令牌", "Clear Token")}
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="relative">
                    <input
                      type={showToken ? "text" : "password"}
                      data-testid="workstation-token-input"
                      value={authToken}
                      onChange={(e) => {
                        setAuthToken(e.target.value);
                        if (e.target.value.trim()) setClearSavedToken(false);
                      }}
                      placeholder={
                        hasSavedToken
                          ? l("已安全加密保存；留空保持不变，输入新值可覆盖…", "Encrypted token stored; leave blank to keep…")
                          : l("粘贴远程 Cut 服务 ~/.cut/auth.token 令牌…", "Paste remote server auth token…")
                      }
                      className="cut-input w-full h-8 pl-2.5 pr-9 text-[12px] cut-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((v) => !v)}
                      aria-label={showToken ? l("隐藏令牌", "Hide token") : l("显示令牌", "Show token")}
                      className="cut-btn-ghost absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 inline-flex items-center justify-center"
                    >
                      {showToken ? <EyeSlash size={13} /> : <Eye size={13} />}
                    </button>
                  </div>
                </div>
              )}

              {/* Auto-download renders & Mac export folder */}
              <div
                className="pt-3 space-y-2.5"
                style={{ borderTop: "1px solid var(--cut-border)" }}
              >
                <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                  <div>
                    <div className="text-[12px] font-medium" style={{ color: "var(--cut-heading)" }}>
                      {l("渲染完成后自动下载到 Mac 目录", "Auto-download completed renders to Mac")}
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--cut-text-tertiary)" }}>
                      {l(
                        "Studio 渲染导出完成后自动同步到本地目录并发送系统通知",
                        "Automatically downloads finished MP4/WebM renders and notifies with Finder reveal",
                      )}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    data-testid="workstation-autodownload-toggle"
                    checked={autoDownloadRenders}
                    onChange={(e) => setAutoDownloadRenders(e.target.checked)}
                    className="h-4 w-4 accent-[var(--cut-accent-green)]"
                  />
                </label>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={rendersDownloadDir}
                    onChange={(e) => setRendersDownloadDir(e.target.value)}
                    placeholder={runtime?.defaultDownloadsDir ?? "~/Movies/Cut Exports"}
                    className="cut-input flex-1 h-8 px-2.5 text-[11.5px] cut-mono"
                  />
                  <button
                    type="button"
                    data-testid="workstation-pick-export-dir"
                    onClick={() => void handlePickExportsDir()}
                    className="cut-btn-secondary h-8 px-2.5 text-[11.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                  >
                    <FolderOpen size={13} />
                    <span>{l("选择导出目录…", "Choose Folder…")}</span>
                  </button>
                </div>
              </div>

              {/* Probe Result / Error / Notice */}
              {probeResult && (
                <div
                  data-testid="workstation-probe-result"
                  className="rounded-lg px-3 py-2 text-[11.5px] flex flex-wrap items-center justify-between gap-2"
                  style={{
                    background: probeResult.ok
                      ? "var(--cut-accent-green-light)"
                      : "var(--cut-accent-red-light)",
                    border: `1px solid ${
                      probeResult.ok
                        ? "var(--cut-accent-green-border)"
                        : "var(--cut-accent-red-border)"
                    }`,
                    color: probeResult.ok ? "var(--cut-accent-green)" : "var(--cut-accent-red)",
                  }}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {probeResult.ok ? (
                      <CheckCircle size={14} weight="fill" className="shrink-0" />
                    ) : (
                      <WarningCircle size={14} weight="fill" className="shrink-0" />
                    )}
                    <span className="truncate">
                      {probeResult.ok
                        ? l(
                            `探测成功 · 延迟 ${probeResult.latencyMs}ms${probeResult.version ? ` · v${probeResult.version}` : ""}`,
                            `Connected · ${probeResult.latencyMs}ms${probeResult.version ? ` · v${probeResult.version}` : ""}`,
                          )
                        : probeResult.error || l("无法连接到目标工作站", "Probe failed")}
                    </span>
                  </div>
                  {probeResult.ok && (
                    <span
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                      style={{
                        background: "var(--cut-surface)",
                        border: "1px solid var(--cut-border)",
                        color: "var(--cut-heading)",
                      }}
                    >
                      {probeResult.authenticated
                        ? l("已鉴权", "Authenticated")
                        : l("需访问令牌", "Token Required")}
                    </span>
                  )}
                </div>
              )}

              {formError && (
                <div
                  role="alert"
                  className="rounded-lg px-3 py-2 text-[11.5px] flex items-center gap-2"
                  style={{
                    background: "var(--cut-accent-red-light)",
                    border: "1px solid var(--cut-accent-red-border)",
                    color: "var(--cut-accent-red)",
                  }}
                >
                  <WarningCircle size={14} className="shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {notice && (
                <div
                  className="rounded-lg px-3 py-2 text-[11.5px] flex items-center gap-2"
                  style={{
                    background: "var(--cut-accent-green-light)",
                    border: "1px solid var(--cut-accent-green-border)",
                    color: "var(--cut-accent-green)",
                  }}
                >
                  <CheckCircle size={14} weight="fill" className="shrink-0" />
                  <span>{notice}</span>
                </div>
              )}

              {/* Actions Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="workstation-probe-btn"
                    disabled={probing || saving}
                    onClick={() => void handleProbe()}
                    className="cut-btn-secondary h-8 px-3 text-[12px] inline-flex items-center gap-1.5"
                  >
                    {probing ? (
                      <SpinnerGap size={13} className="animate-spin" />
                    ) : (
                      <ArrowsClockwise size={13} />
                    )}
                    <span>{l("探测连接", "Probe Connection")}</span>
                  </button>

                  {!isNew && !isBuiltin && (
                    <button
                      type="button"
                      data-testid="workstation-delete-btn"
                      disabled={deleting || saving}
                      onClick={() => void handleDeleteProfile()}
                      className="cut-btn-ghost h-8 px-2.5 text-[12px] inline-flex items-center gap-1"
                      style={{ color: "var(--cut-accent-red)" }}
                    >
                      <Trash size={13} />
                      <span>{l("删除配置", "Delete")}</span>
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="workstation-save-connect-btn"
                  disabled={saving}
                  onClick={() => void handleSaveAndConnect()}
                  className="cut-btn-primary h-8 px-4 text-[12px] inline-flex items-center gap-1.5"
                >
                  {saving && <SpinnerGap size={13} className="animate-spin" />}
                  <span>{l("保存并连接", "Save & Connect")}</span>
                </button>
              </div>
            </section>

            {/* 2. Diagnostics Card */}
            <section
              data-testid="workstation-diagnostics"
              className="rounded-xl p-4 space-y-3"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-[13px] font-semibold" style={{ color: "var(--cut-heading)" }}>
                    {l("本地引擎与环境诊断", "Local Engine & Environment Diagnostics")}
                  </h3>
                  {localEngine?.loginShellLoaded && (
                    <span
                      className="inline-flex items-center gap-1 text-[10px] cut-mono px-2 py-0.5 rounded-full"
                      style={{
                        background: "var(--cut-accent-green-light)",
                        border: "1px solid var(--cut-accent-green-border)",
                        color: "var(--cut-accent-green)",
                      }}
                    >
                      <ShieldCheck size={11} weight="fill" />
                      <span>{l("登录 Shell 环境已加载", "Login Shell Env Loaded")}</span>
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  data-testid="workstation-restart-engine-btn"
                  disabled={restartingEngine}
                  onClick={() => void handleRestartLocalEngine()}
                  className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5"
                >
                  <ArrowsClockwise
                    size={12}
                    className={restartingEngine ? "animate-spin" : ""}
                  />
                  <span>{l("重启本地引擎", "Restart Local Engine")}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] cut-mono">
                <span
                  className="px-2 py-0.5 rounded"
                  style={{
                    background: "var(--cut-surface)",
                    border: "1px solid var(--cut-border)",
                    color: "var(--cut-text-secondary)",
                  }}
                >
                  {l("状态：", "State: ")}
                  <strong style={{ color: "var(--cut-heading)" }}>
                    {localEngine?.status ?? "stopped"}
                  </strong>
                </span>
                {localEngine?.pid && (
                  <span
                    className="px-2 py-0.5 rounded"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-secondary)",
                    }}
                  >
                    PID {localEngine.pid}
                  </span>
                )}
                {localEngine?.port && (
                  <span
                    className="px-2 py-0.5 rounded"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-secondary)",
                    }}
                  >
                    127.0.0.1:{localEngine.port}
                  </span>
                )}
                {typeof localEngine?.restartCount === "number" && localEngine.restartCount > 0 && (
                  <span
                    className="px-2 py-0.5 rounded"
                    style={{
                      background: "var(--cut-accent-amber-light)",
                      border: "1px solid var(--cut-accent-amber-border)",
                      color: "var(--cut-accent-amber)",
                    }}
                  >
                    {l(`自动重启 ${localEngine.restartCount} 次`, `Restarts: ${localEngine.restartCount}`)}
                  </span>
                )}
                {sshTunnel && sshTunnel.status !== "idle" && (
                  <span
                    className="px-2 py-0.5 rounded"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text-secondary)",
                    }}
                  >
                    SSH: {sshTunnel.status}
                    {sshTunnel.localPort ? ` (127.0.0.1:${sshTunnel.localPort})` : ""}
                  </span>
                )}
              </div>

              {/* Resolved Binaries Chips */}
              <div className="flex flex-wrap gap-1.5" data-testid="workstation-resolved-binaries">
                {BINARY_ORDER.map((bin) => {
                  const resolvedPath = resolvedBinariesMap.get(bin.key) ?? null;
                  const ok = Boolean(resolvedPath);
                  return (
                    <span
                      key={bin.key}
                      title={resolvedPath || l("未在当前环境检测到", "Not resolved")}
                      className="inline-flex items-center gap-1 text-[10.5px] cut-mono px-2 py-0.5 rounded-md"
                      style={{
                        background: ok
                          ? "var(--cut-accent-green-light)"
                          : "var(--cut-accent-amber-light)",
                        border: `1px solid ${
                          ok ? "var(--cut-accent-green-border)" : "var(--cut-accent-amber-border)"
                        }`,
                        color: ok ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
                      }}
                    >
                      {ok ? (
                        <CheckCircle size={11} weight="fill" />
                      ) : (
                        <WarningCircle size={11} weight="fill" />
                      )}
                      <span>{bin.label}</span>
                    </span>
                  );
                })}
              </div>

              {/* Log Tail */}
              <div
                data-testid="workstation-log-tail"
                className="rounded-lg p-2.5 max-h-[120px] overflow-y-auto cut-scroll cut-mono text-[10.5px] leading-relaxed"
                style={{
                  background: "var(--cut-code-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {localEngine?.lastLogTail && localEngine.lastLogTail.length > 0 ? (
                  localEngine.lastLogTail.map((line, i) => (
                    <div key={i} className="whitespace-pre-wrap break-all">
                      {line}
                    </div>
                  ))
                ) : (
                  <span style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("暂无本地引擎日志输出", "No local engine log lines yet")}
                  </span>
                )}
              </div>
            </section>

            {/* 3. Recent Exports Section */}
            <section
              data-testid="workstation-recent-exports"
              className="rounded-xl p-4 space-y-2.5"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13px] font-semibold" style={{ color: "var(--cut-heading)" }}>
                  {l(
                    `最近导出文件 (${recentDownloads.length})`,
                    `Recent Mac Exports (${recentDownloads.length})`,
                  )}
                </h3>
                <button
                  type="button"
                  data-testid="workstation-open-downloads-dir"
                  onClick={() => void bridge.openDownloadsDir()}
                  className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5"
                >
                  <FolderOpen size={12} />
                  <span>{l("打开导出目录", "Open Exports Folder")}</span>
                </button>
              </div>

              {recentDownloads.length === 0 ? (
                <p className="text-[11.5px]" style={{ color: "var(--cut-text-tertiary)" }}>
                  {l(
                    "在 Studio 完成视频渲染后，成片将自动保存到本地导出目录并列在此处。",
                    "Completed Studio renders automatically download here with one-click Finder reveal.",
                  )}
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[160px] overflow-y-auto cut-scroll">
                  {recentDownloads.map((item) => (
                    <div
                      key={item.id}
                      className="px-3 py-2 rounded-lg flex items-center justify-between gap-2"
                      style={{
                        background: "var(--cut-surface)",
                        border: "1px solid var(--cut-border)",
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="text-[12px] font-medium truncate"
                            style={{ color: "var(--cut-heading)" }}
                            title={item.savedPath}
                          >
                            {item.filename}
                          </span>
                          {item.projectName && (
                            <span
                              className="text-[10px] px-1.5 py-px rounded truncate max-w-[140px]"
                              style={{
                                background: "var(--cut-surface2)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-secondary)",
                              }}
                            >
                              {item.projectName}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[10.5px] cut-mono truncate mt-0.5"
                          style={{ color: "var(--cut-text-tertiary)" }}
                        >
                          {formatFileSize(item.byteLength)} ·{" "}
                          {formatRelativeTime(item.completedAt, locale)}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void bridge.revealInFinder(item.savedPath)}
                        className="cut-btn-secondary h-7 px-2.5 text-[11px] shrink-0 whitespace-nowrap"
                      >
                        {l("在访达中显示", "Reveal in Finder")}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
