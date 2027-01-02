import { useRef, useState, type FormEvent } from "react";
import {
  ArrowClockwise,
  ArrowRight,
  CheckCircle,
  Eye,
  EyeSlash,
  Key,
  LockSimple,
  Moon,
  PlugsConnected,
  SpinnerGap,
  Sun,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import {
  handleTitlebarDoubleClick,
  useIsDesktop,
  useTrafficLightInsetPx,
} from "../../lib/desktopBridge";
import { localizeServerError, useI18n } from "../../lib/i18n";
import { useAuthStore } from "../../stores/authStore";
import { useUiStore } from "../../stores/uiStore";
import { LocaleToggle } from "../common/LocaleToggle";
import { WorkstationStatusPill } from "../desktop/WorkstationStatusPill";

export function LoginScreen() {
  const { locale, isZh, l } = useI18n();
  const { status, checking, submitting, error, checkAuth, login, clearError } = useAuthStore();
  const { theme, toggleTheme, setWorkstationCenterOpen } = useUiStore();
  const isDesktop = useIsDesktop();
  const trafficLightInsetPx = useTrafficLightInsetPx();
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim() || submitting) return;
    await login(token);
  };

  const handleClearToken = () => {
    setToken("");
    if (error) clearError();
    inputRef.current?.focus();
  };

  const env = status?.environment;
  const envItems = [
    {
      key: "FFmpeg",
      ok: env?.ffmpeg ?? false,
      hint: l("视频编码、抽帧与音频处理", "Video encoding, frames & audio"),
    },
    {
      key: "FFprobe",
      ok: env?.ffprobe ?? false,
      hint: l("媒体元数据与时长探测", "Media duration & stream probing"),
    },
    {
      key: "Chromium",
      ok: env?.chromium ?? false,
      hint: l("无头浏览器渲染与画面预览", "Headless capture & MP4 render"),
    },
    {
      key: "Git",
      ok: env?.git ?? false,
      hint: l("Shadow Git 轮次快照与一键撤销", "Shadow Git turn snapshots & undo"),
    },
  ];
  const readyCount = env ? envItems.filter((item) => item.ok).length : 0;
  const unreachable = !status && !checking;

  return (
    <div
      data-cut-web-ui="true"
      className="min-h-screen w-full flex flex-col relative overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      {/* Top titlebar drag strip for macOS hiddenInset fusion (zero vertical overflow at 800px) */}
      <div
        onDoubleClick={handleTitlebarDoubleClick}
        className={`h-10 shrink-0 px-3 flex items-center justify-between gap-2 relative z-10 ${
          isDesktop ? "cut-titlebar-drag" : ""
        }`}
        style={
          isDesktop && trafficLightInsetPx > 0
            ? { paddingLeft: trafficLightInsetPx + 8 }
            : undefined
        }
      >
        <div className="flex items-center gap-2 min-w-0">
          {isDesktop && <WorkstationStatusPill compact />}
        </div>
        {isDesktop && (
          <button
            type="button"
            data-testid="login-switch-workstation-btn"
            onClick={() => setWorkstationCenterOpen(true)}
            className="cut-titlebar-nodrag cut-btn-ghost h-7 px-2 text-[11px] inline-flex items-center gap-1.5 shrink-0"
          >
            <PlugsConnected size={13} style={{ color: "var(--cut-accent-green)" }} />
            <span>{l("切换工作站", "Switch Workstation")}</span>
          </button>
        )}
      </div>

      {/* Ambient studio keylight + radial-masked architectural grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 cut-login-keylight"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 cut-login-grid"
      />

      <div className="flex-1 flex flex-col items-center justify-center px-4 pb-6 pt-1 sm:px-6 relative z-10">
      <div className="w-full max-w-[432px] space-y-3">
        <div className="cut-studio-card rounded-2xl p-6 sm:p-7 relative">
          {/* Subtle cinema viewfinder corner registration brackets */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 left-2.5 w-2.5 h-2.5 border-t border-l rounded-tl-[2px]"
            style={{ borderColor: "var(--cut-border-light)", opacity: 0.7 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-2.5 right-2.5 w-2.5 h-2.5 border-t border-r rounded-tr-[2px]"
            style={{ borderColor: "var(--cut-border-light)", opacity: 0.7 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 left-2.5 w-2.5 h-2.5 border-b border-l rounded-bl-[2px]"
            style={{ borderColor: "var(--cut-border-light)", opacity: 0.7 }}
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bottom-2.5 right-2.5 w-2.5 h-2.5 border-b border-r rounded-br-[2px]"
            style={{ borderColor: "var(--cut-border-light)", opacity: 0.7 }}
          />

          {/* Brand header + controls */}
          <div className="flex items-start justify-between gap-3 mb-6">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border-light)",
                  boxShadow: "var(--cut-shadow-sm)",
                }}
              >
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <rect x="1.5" y="2.5" width="5" height="11" rx="1" fill="var(--cut-heading)" />
                  <rect x="9.5" y="2.5" width="5" height="5" rx="1" fill="var(--cut-accent-green)" />
                  <rect x="9.5" y="9.5" width="5" height="4" rx="1" fill="var(--cut-border-light)" />
                </svg>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1
                    className="text-[16px] font-semibold tracking-[-0.025em] leading-none"
                    style={{ color: "var(--cut-heading)" }}
                  >
                    Cut
                  </h1>
                  {status?.version && (
                    <span
                      data-testid="login-version"
                      className="cut-mono text-[10px] px-1.5 py-0.5 rounded leading-none"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px solid var(--cut-border)",
                        color: "var(--cut-text-secondary)",
                      }}
                    >
                      v{status.version}
                    </span>
                  )}
                </div>
                <p
                  className="text-[11.5px] mt-1.5 leading-none truncate"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("AI 视频工作台", "AI Video Studio")}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <LocaleToggle compact />
              <button
                type="button"
                data-testid="login-theme-toggle"
                onClick={toggleTheme}
                className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
                title={
                  theme === "dark"
                    ? l("切换为暖白纸张主题", "Switch to Warm Paper theme")
                    : l("切换为黑曜石深色主题", "Switch to Dark Studio theme")
                }
                aria-label={l("切换主题", "Toggle theme")}
              >
                {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
              </button>
            </div>
          </div>

          {/* Host daemon & local toolchain readiness */}
          <div
            className="rounded-xl p-3.5 mb-5 space-y-2.5"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              boxShadow: "var(--cut-inset-track)",
            }}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 min-w-0">
                {checking ? (
                  <SpinnerGap
                    size={11}
                    className="animate-spin shrink-0"
                    style={{ color: "var(--cut-accent-green)" }}
                  />
                ) : status ? (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0 cut-pulse-dot"
                    style={{ background: "var(--cut-accent-green)" }}
                  />
                ) : (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: "var(--cut-accent-red)" }}
                  />
                )}
                <span
                  className="whitespace-nowrap shrink-0"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("宿主服务", "Host Daemon")}
                </span>
                {status && (
                  <span
                    className="text-[10px] cut-mono px-1.5 py-px rounded shrink-0 whitespace-nowrap"
                    style={{
                      background:
                        readyCount === envItems.length
                          ? "var(--cut-accent-green-light)"
                          : "var(--cut-accent-amber-light)",
                      border: `1px solid ${
                        readyCount === envItems.length
                          ? "var(--cut-accent-green-border)"
                          : "var(--cut-accent-amber-border)"
                      }`,
                      color:
                        readyCount === envItems.length
                          ? "var(--cut-accent-green)"
                          : "var(--cut-accent-amber)",
                    }}
                  >
                    {isZh
                      ? `${readyCount}/${envItems.length} 就绪`
                      : `${readyCount}/${envItems.length} ready`}
                  </span>
                )}
              </div>

              {unreachable ? (
                <button
                  type="button"
                  data-testid="login-retry-btn"
                  onClick={() => void checkAuth()}
                  className="cut-btn-ghost h-5 px-1.5 text-[10.5px] cut-mono inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  style={{ color: "var(--cut-accent-red)" }}
                >
                  <ArrowClockwise size={11} />
                  {l("重新连接", "Retry")}
                </button>
              ) : (
                <span className="cut-mono truncate" style={{ color: "var(--cut-text)" }}>
                  {status ? `${status.host}:${status.port}` : l("连接中…", "Connecting…")}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5">
              {envItems.map((item) => {
                const isPending = !status;
                const bg = isPending
                  ? "var(--cut-surface)"
                  : item.ok
                    ? "var(--cut-accent-green-light)"
                    : "var(--cut-accent-amber-light)";
                const border = isPending
                  ? "var(--cut-border)"
                  : item.ok
                    ? "var(--cut-accent-green-border)"
                    : "var(--cut-accent-amber-border)";
                const fg = isPending
                  ? "var(--cut-text-tertiary)"
                  : item.ok
                    ? "var(--cut-accent-green)"
                    : "var(--cut-accent-amber)";

                return (
                  <span
                    key={item.key}
                    title={`${item.key} — ${item.hint}`}
                    className="inline-flex items-center justify-center sm:justify-start gap-1 text-[10.5px] cut-mono px-2 py-0.5 rounded-md whitespace-nowrap"
                    style={{
                      background: bg,
                      border: `1px solid ${border}`,
                      color: fg,
                    }}
                  >
                    {isPending ? (
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ background: "var(--cut-text-tertiary)", opacity: 0.5 }}
                      />
                    ) : item.ok ? (
                      <CheckCircle size={11} weight="fill" />
                    ) : (
                      <WarningCircle size={11} weight="fill" />
                    )}
                    {item.key}
                  </span>
                );
              })}
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="cut-auth-token"
                  className="flex items-center gap-1.5 text-[12px] font-medium"
                  style={{ color: "var(--cut-text)" }}
                >
                  <LockSimple size={13} style={{ color: "var(--cut-text-secondary)" }} />
                  {l("访问令牌", "Access Token")}
                </label>
                <span
                  className="text-[10.5px] cut-mono"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("按 Enter 解锁", "Enter to unlock")}
                </span>
              </div>

              <div className="relative">
                <input
                  ref={inputRef}
                  id="cut-auth-token"
                  type={showToken ? "text" : "password"}
                  autoFocus
                  autoComplete="current-password"
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (error) clearError();
                  }}
                  placeholder={l("粘贴宿主机令牌或访问密码…", "Paste host token or passphrase…")}
                  className={`cut-input w-full h-10 pl-3 ${token.length > 0 ? "pr-16" : "pr-9"} text-[12.5px] cut-mono`}
                />
                <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
                  {token.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearToken}
                      aria-label={l("清空令牌", "Clear token")}
                      className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
                    >
                      <X size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? l("隐藏令牌", "Hide token") : l("显示令牌", "Show token")}
                    className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
                  >
                    {showToken ? <EyeSlash size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>

              {status?.tokenFileHint && (
                <p
                  className="text-[11px] mt-2 flex items-center gap-1.5"
                  style={{ color: "var(--cut-text-tertiary)" }}
                  title={status.tokenFileHint}
                >
                  <Key size={11} className="shrink-0" />
                  <span className="cut-mono truncate">{status.tokenFileHint}</span>
                </p>
              )}
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg px-3 py-2.5 text-[12px]"
                style={{
                  background: "var(--cut-accent-red-light)",
                  border: "1px solid var(--cut-accent-red-border)",
                  color: "var(--cut-accent-red)",
                }}
              >
                <WarningCircle size={15} className="shrink-0 mt-0.5" />
                <span>{localizeServerError(error, locale)}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={!token.trim() || submitting}
              className="cut-btn-primary w-full h-10 text-[12.5px] flex items-center justify-center gap-2"
            >
              {submitting ? (
                <>
                  <SpinnerGap size={14} className="animate-spin" />
                  {l("验证中…", "Verifying…")}
                </>
              ) : (
                <>
                  <span>{l("解锁工作台", "Unlock Studio")}</span>
                  <ArrowRight size={14} />
                </>
              )}
            </button>
          </form>
        </div>

        {/* Restrained studio signature strip */}
        <div
          className="flex items-center justify-center gap-2 text-[10px] cut-mono tracking-[0.06em] uppercase select-none"
          style={{ color: "var(--cut-text-tertiary)" }}
        >
          <span>{l("本地渲染引擎", "LOCAL ENGINE")}</span>
          <span aria-hidden="true">·</span>
          <span>GSAP TIMELINE</span>
          <span aria-hidden="true">·</span>
          <span>HTML → MP4</span>
        </div>
      </div>
      </div>
    </div>
  );
}
