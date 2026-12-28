import { useState, type FormEvent } from "react";
import {
  CheckCircle,
  Eye,
  EyeSlash,
  Key,
  LockSimple,
  SpinnerGap,
  WarningCircle,
} from "@phosphor-icons/react";
import { localizeServerError, useI18n } from "../../lib/i18n";
import { useAuthStore } from "../../stores/authStore";
import { LocaleToggle } from "../common/LocaleToggle";

export function LoginScreen() {
  const { locale, l } = useI18n();
  const { status, submitting, error, login, clearError } = useAuthStore();
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!token.trim() || submitting) return;
    await login(token);
  };

  const env = status?.environment;
  const envItems = [
    { key: "FFmpeg", ok: env?.ffmpeg ?? false },
    { key: "Chromium", ok: env?.chromium ?? false },
    { key: "Git", ok: env?.git ?? false },
  ];

  return (
    <div
      data-cut-web-ui="true"
      className="h-screen w-screen flex items-center justify-center p-6 relative overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      {/* Subtle architectural grid backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.04]"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--cut-text) 1px, transparent 1px), linear-gradient(to bottom, var(--cut-text) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
        }}
      />

      <div
        className="w-full max-w-[400px] relative z-10 p-7 rounded-xl"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border)",
        }}
      >
        {/* Brand header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2.5">
            <div
              className="w-7 h-7 rounded-md flex items-center justify-center"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border-light)",
              }}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="1.5" y="2.5" width="5" height="11" rx="1" fill="var(--cut-heading)" />
                <rect x="9.5" y="2.5" width="5" height="5" rx="1" fill="var(--cut-accent-green)" />
                <rect x="9.5" y="9.5" width="5" height="4" rx="1" fill="var(--cut-border-light)" />
              </svg>
            </div>
            <div>
              <div
                className="text-[15px] font-semibold tracking-[-0.02em] leading-none"
                style={{ color: "var(--cut-heading)" }}
              >
                Cut
              </div>
              <div
                className="text-[11px] mt-1 leading-none"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("HyperFrames AI 视频工作台", "HyperFrames AI Studio")}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <LocaleToggle compact />
            <span
              className="cut-mono text-[10px] px-2 py-0.5 rounded"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text-secondary)",
              }}
            >
              v{status?.version ?? "0.1.0"}
            </span>
          </div>
        </div>

        {/* Host & environment readiness */}
        <div
          className="rounded-lg p-3 mb-5"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex items-center justify-between text-[11px] mb-2">
            <span style={{ color: "var(--cut-text-secondary)" }}>{l("宿主服务", "Host Daemon")}</span>
            <span className="cut-mono" style={{ color: "var(--cut-text)" }}>
              {status ? `${status.host}:${status.port}` : l("连接中…", "Connecting…")}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {envItems.map((item) => (
              <span
                key={item.key}
                className="inline-flex items-center gap-1 text-[10.5px] cut-mono px-2 py-0.5 rounded"
                style={{
                  background: item.ok
                    ? "var(--cut-accent-green-light)"
                    : "var(--cut-surface2)",
                  border: `1px solid ${
                    item.ok ? "var(--cut-accent-green-border)" : "var(--cut-border)"
                  }`,
                  color: item.ok ? "var(--cut-accent-green)" : "var(--cut-text-tertiary)",
                }}
              >
                <CheckCircle size={11} weight={item.ok ? "fill" : "regular"} />
                {item.key}
              </span>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="cut-auth-token"
              className="flex items-center gap-1.5 text-[12px] font-medium mb-1.5"
              style={{ color: "var(--cut-text)" }}
            >
              <LockSimple size={13} style={{ color: "var(--cut-text-secondary)" }} />
              {l("访问令牌", "Access Token")}
            </label>
            <div className="relative">
              <input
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
                className="cut-input w-full h-9 pl-3 pr-9 text-[12.5px] cut-mono"
              />
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                aria-label={showToken ? l("隐藏令牌", "Hide token") : l("显示令牌", "Show token")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded hover:opacity-80"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {showToken ? <EyeSlash size={14} /> : <Eye size={14} />}
              </button>
            </div>
            {status?.tokenFileHint && (
              <p
                className="text-[11px] mt-1.5 flex items-center gap-1.5"
                style={{ color: "var(--cut-text-tertiary)" }}
              >
                <Key size={11} />
                <span className="cut-mono truncate">{status.tokenFileHint}</span>
              </p>
            )}
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md px-3 py-2 text-[12px]"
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
            className="cut-btn-primary w-full h-9 text-[12.5px] flex items-center justify-center gap-2"
          >
            {submitting ? (
              <>
                <SpinnerGap size={14} className="animate-spin" />
                {l("验证中…", "Verifying…")}
              </>
            ) : (
              l("解锁工作台", "Unlock Studio")
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
