import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AppMcpSnippetResponse, CutLocale, SettingsResponse } from "@cut/shared";
import {
  ArrowsClockwise,
  Check,
  CheckCircle,
  Copy,
  Eye,
  EyeSlash,
  Globe,
  Key,
  Palette,
  Plugs,
  SpinnerGap,
  TerminalWindow,
  WarningCircle,
  Wrench,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api } from "../../lib/api";
import { copyTextSafe } from "../../lib/clipboard";
import {
  isImeComposing,
  localizeAgentAuthDetail,
  localizeMediaHealthItem,
  localizeProviderFullName,
  localizeServerError,
  useI18n,
} from "../../lib/i18n";
import { formatAppMcpTokenPath, persistSettingsPreferences } from "../../lib/settingsSync";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore, type CutTheme } from "../../stores/uiStore";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTerminal?: () => void;
}

type ApiKeyField = "anthropicApiKey" | "openaiApiKey" | "geminiApiKey" | "heygenApiKey";

export function SettingsModal({ open, onClose, onOpenTerminal }: SettingsModalProps) {
  const { locale, l } = useI18n();
  const { agents, loadAgentsStatus } = usePicked(useSessionStore, "agents", "loadAgentsStatus");
  const { theme, setTheme, setLocale } = useUiStore();

  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clearingField, setClearingField] = useState<ApiKeyField | null>(null);
  const [notice, setNotice] = useState<{ kind: "saved" | "cleared" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [anthropicKey, setAnthropicKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [heygenKey, setHeygenKey] = useState("");
  const [revealed, setRevealed] = useState<Partial<Record<ApiKeyField, boolean>>>({});
  const [appMcpSnippet, setAppMcpSnippet] = useState<AppMcpSnippetResponse | null>(null);
  const [mcpTab, setMcpTab] = useState<"claude_cli" | "codex_toml" | "desktop_json" | "antigravity">(
    "claude_cli",
  );
  const [mcpCopied, setMcpCopied] = useState(false);
  const mcpCopyTimerRef = useRef<number | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const shouldRestoreFocusRef = useRef(true);
  const loadSeqRef = useRef(0);

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: closeBtnRef,
    shouldRestoreFocusRef,
  });

  const loadConfig = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    setError(null);
    try {
      const [s, mcpInfo] = await Promise.all([
        api.getSettings(),
        api.getAppMcpSnippet().catch(() => null),
        loadAgentsStatus(),
      ]);
      if (seq !== loadSeqRef.current) return;
      setSettings(s);
      setAppMcpSnippet(mcpInfo);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setLoadError(err instanceof Error ? err.message : "Failed to load settings");
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [loadAgentsStatus]);

  useEffect(() => {
    if (!open) {
      loadSeqRef.current += 1;
      setAnthropicKey("");
      setOpenaiKey("");
      setGeminiKey("");
      setHeygenKey("");
      setRevealed({});
      setNotice(null);
      setError(null);
      setLoadError(null);
      return;
    }
    setNotice(null);
    setRevealed({});
    void loadConfig();
  }, [open, loadConfig]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleLocaleSelect = (next: CutLocale) => {
    setLocale(next);
    void persistSettingsPreferences({ locale: next }, (res) => {
      setSettings((prev) => (prev ? { ...prev, locale: res.locale, theme: res.theme } : res));
    });
  };

  const handleThemeSelect = (next: CutTheme) => {
    setTheme(next);
    void persistSettingsPreferences({ theme: next }, (res) => {
      setSettings((prev) => (prev ? { ...prev, locale: res.locale, theme: res.theme } : res));
    });
  };

  const toggleReveal = (field: ApiKeyField) => {
    setRevealed((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Record<string, unknown> = { theme, locale };
      if (anthropicKey.trim()) payload.anthropicApiKey = anthropicKey.trim();
      if (openaiKey.trim()) payload.openaiApiKey = openaiKey.trim();
      if (geminiKey.trim()) payload.geminiApiKey = geminiKey.trim();
      if (heygenKey.trim()) payload.heygenApiKey = heygenKey.trim();

      const updated = await api.updateSettings(payload);
      setSettings(updated);
      setAnthropicKey("");
      setOpenaiKey("");
      setGeminiKey("");
      setHeygenKey("");
      setRevealed({});
      setNotice({ kind: "saved" });
      await loadAgentsStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : l("保存设置失败", "Failed to save settings"));
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async (field: ApiKeyField) => {
    setClearingField(field);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateSettings({ [field]: null });
      setSettings(updated);
      setNotice({ kind: "cleared" });
      await loadAgentsStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : l("清除密钥失败", "Failed to clear key"));
    } finally {
      setClearingField(null);
    }
  };

  const handleRefreshProbe = async () => {
    setProbing(true);
    setError(null);
    try {
      const updated = await api.refreshMediaProbe();
      setSettings(updated);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : l("刷新媒体组件状态失败", "Failed to refresh media probe"),
      );
    } finally {
      setProbing(false);
    }
  };

  const localTools = settings?.localTools;
  const mediaItems = settings?.mediaTooling?.items ?? [];
  const coreMedia = mediaItems.filter((i) => i.category === "core");
  const aiMedia = mediaItems.filter(
    (i) => i.category === "asr" || i.category === "tts" || i.category === "vision",
  );
  const cloudMedia = mediaItems.filter((i) => i.category === "cloud");

  const coreEntries =
    coreMedia.length > 0
      ? coreMedia
      : ([
          {
            id: "ffmpeg",
            label: "FFmpeg",
            status: localTools?.ffmpeg ? "ready" : "missing",
            detail: "",
          },
          {
            id: "ffprobe",
            label: "FFprobe",
            status: localTools?.ffprobe ? "ready" : "missing",
            detail: "",
          },
          {
            id: "chromium",
            label: "Chromium",
            status: localTools?.chromium ? "ready" : "missing",
            detail: "",
          },
          {
            id: "git",
            label: "Git",
            status: localTools?.git ? "ready" : "missing",
            detail: "",
          },
        ] as const);

  const coreReadyCount = coreEntries.filter((t) => t.status === "ready").length;
  const agentsReadyCount = agents.filter((a) => a.authenticated).length;
  const configuredKeyCount = [
    settings?.anthropicApiKeySet,
    settings?.openaiApiKeySet,
    settings?.geminiApiKeySet,
    settings?.heygenApiKeySet,
  ].filter(Boolean).length;
  const pendingDraftKeyCount = [anthropicKey, openaiKey, geminiKey, heygenKey].filter(
    (v) => v.trim().length > 0,
  ).length;

  const keyInputs = [
    {
      field: "anthropicApiKey" as const,
      label: l("Anthropic API 密钥", "Anthropic API Key"),
      isSet: settings?.anthropicApiKeySet,
      value: anthropicKey,
      onChange: (v: string) => {
        setAnthropicKey(v);
        if (notice) setNotice(null);
      },
      placeholder: "sk-ant-…",
    },
    {
      field: "openaiApiKey" as const,
      label: l("OpenAI API 密钥", "OpenAI API Key"),
      isSet: settings?.openaiApiKeySet,
      value: openaiKey,
      onChange: (v: string) => {
        setOpenaiKey(v);
        if (notice) setNotice(null);
      },
      placeholder: "sk-…",
    },
    {
      field: "geminiApiKey" as const,
      label: l("Gemini API 密钥", "Gemini API Key"),
      isSet: settings?.geminiApiKeySet,
      value: geminiKey,
      onChange: (v: string) => {
        setGeminiKey(v);
        if (notice) setNotice(null);
      },
      placeholder: "AIza…",
    },
    {
      field: "heygenApiKey" as const,
      label: l("HeyGen API 密钥（可选）", "HeyGen API Key (Optional)"),
      isSet: settings?.heygenApiKeySet,
      value: heygenKey,
      onChange: (v: string) => {
        setHeygenKey(v);
        if (notice) setNotice(null);
      },
      placeholder: l("可选数字人/配音密钥…", "Optional avatar/TTS key…"),
    },
  ];

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={l("工作台设置", "Studio Settings")}
        data-testid="settings-modal"
        className="cut-modal-panel w-full max-w-[660px] max-h-[88dvh] flex flex-col rounded-xl overflow-hidden focus:outline-none"
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 px-4 sm:px-5 py-3.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="min-w-0">
            <h2
              className="text-[14.5px] font-semibold tracking-[-0.015em]"
              style={{ color: "var(--cut-heading)" }}
            >
              {l("工作台设置", "Studio Settings")}
            </h2>
            <p className="text-[11.5px] mt-0.5 leading-snug" style={{ color: "var(--cut-text-secondary)" }}>
              {l(
                "界面语言、外观主题、加密 API 密钥、编程智能体 CLI 与本地媒体组件",
                "Interface language, theme, encrypted API keys, coding agent CLIs, and local media binaries",
              )}
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
            aria-label={l("关闭设置", "Close settings")}
          >
            <X size={15} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto cut-scroll p-4 sm:p-5 space-y-6">
          {loading && !settings ? (
            <div className="py-14 flex items-center justify-center gap-2 text-[12.5px]">
              <SpinnerGap
                size={16}
                className="animate-spin"
                style={{ color: "var(--cut-accent-green)" }}
              />
              <span style={{ color: "var(--cut-text-secondary)" }}>
                {l("正在加载配置…", "Loading configuration…")}
              </span>
            </div>
          ) : loadError && !settings ? (
            <div
              role="alert"
              className="rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              style={{
                background: "var(--cut-accent-red-light)",
                border: "1px solid var(--cut-accent-red-border)",
                color: "var(--cut-accent-red)",
              }}
            >
              <div className="flex items-start gap-2 text-[12px]">
                <WarningCircle size={15} className="shrink-0 mt-0.5" />
                <span>{localizeServerError(loadError, locale)}</span>
              </div>
              <button
                type="button"
                data-testid="settings-retry-btn"
                onClick={() => void loadConfig()}
                className="cut-btn-secondary h-7 px-3 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 self-end sm:self-auto"
              >
                <ArrowsClockwise size={12} />
                {l("重试", "Retry")}
              </button>
            </div>
          ) : (
            <>
              {loadError && (
                <div
                  role="alert"
                  className="rounded-lg px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  style={{
                    background: "var(--cut-accent-red-light)",
                    border: "1px solid var(--cut-accent-red-border)",
                    color: "var(--cut-accent-red)",
                  }}
                >
                  <div className="flex items-start gap-2 text-[12px]">
                    <WarningCircle size={14} className="shrink-0 mt-0.5" />
                    <span>
                      {l("配置刷新失败，当前显示上次缓存：", "Failed to refresh settings (showing cached state): ")}
                      {localizeServerError(loadError, locale)}
                    </span>
                  </div>
                  <button
                    type="button"
                    data-testid="settings-retry-btn"
                    onClick={() => void loadConfig()}
                    className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 shrink-0 self-end sm:self-auto"
                  >
                    <ArrowsClockwise size={12} />
                    {l("重试", "Retry")}
                  </button>
                </div>
              )}

              {/* Interface Language */}
              <section className="space-y-2">
                <div
                  className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider cut-mono"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  <Globe size={13} />
                  {l("界面语言", "Interface Language")}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      {
                        id: "zh-CN" as const,
                        label: "简体中文",
                        badge: "默认",
                        desc: "全量中文界面与 Studio 动效工作台",
                      },
                      {
                        id: "en" as const,
                        label: "English",
                        badge: "EN",
                        desc: "Full English workspace & Studio",
                      },
                    ] as const
                  ).map((opt) => {
                    const active = locale === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`settings-locale-${opt.id}`}
                        data-active={active ? "true" : "false"}
                        aria-pressed={active}
                        onClick={() => handleLocaleSelect(opt.id)}
                        className="cut-modal-choice text-left p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="text-[12.5px] font-semibold"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {opt.label}
                            </span>
                            <span
                              className="text-[9.5px] cut-mono px-1.5 py-px rounded"
                              style={{
                                background: "var(--cut-surface)",
                                border: "1px solid var(--cut-border)",
                                color: "var(--cut-text-tertiary)",
                              }}
                            >
                              {opt.badge}
                            </span>
                          </div>
                          {active && (
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ background: "var(--cut-accent-green)" }}
                            />
                          )}
                        </div>
                        <div
                          className="text-[11px] mt-1 leading-snug"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Theme selector */}
              <section className="space-y-2">
                <div
                  className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider cut-mono"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  <Palette size={13} />
                  {l("外观主题", "Appearance")}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      {
                        id: "dark" as const,
                        label: l("深色工作台", "Dark Studio"),
                        desc: l("#171615 暖石墨暗色", "#171615 warm graphite"),
                        swatches: ["#171615", "#2f2e2b", "#3ce6ac"],
                      },
                      {
                        id: "paper" as const,
                        label: l("暖白纸张", "Warm Paper"),
                        desc: l("#f3f1ec 编辑部暖白", "#f3f1ec editorial paper"),
                        swatches: ["#fbfaf7", "#dcd7cc", "#147a5b"],
                      },
                    ] as const
                  ).map((opt) => {
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        data-testid={`settings-theme-${opt.id}`}
                        data-active={active ? "true" : "false"}
                        aria-pressed={active}
                        onClick={() => handleThemeSelect(opt.id)}
                        className="cut-modal-choice text-left p-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="inline-flex items-center -space-x-1 shrink-0"
                              aria-hidden="true"
                            >
                              {opt.swatches.map((hex) => (
                                <span
                                  key={hex}
                                  className="w-3 h-3 rounded-full"
                                  style={{
                                    background: hex,
                                    boxShadow:
                                      "0 0 0 1.5px var(--cut-surface), inset 0 0 0 0.75px var(--cut-border-light)",
                                  }}
                                />
                              ))}
                            </span>
                            <span
                              className="text-[12.5px] font-semibold"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {opt.label}
                            </span>
                          </div>
                          {active && (
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ background: "var(--cut-accent-green)" }}
                            />
                          )}
                        </div>
                        <div
                          className="text-[11px] mt-1 cut-mono"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Encrypted API Keys */}
              <form onSubmit={handleSave} className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div
                      className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider cut-mono"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      <Key size={13} />
                      {l("加密模型密钥（AES-256-GCM）", "Encrypted Provider Keys (AES-256-GCM)")}
                    </div>
                    <span
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                      style={{
                        background: "var(--cut-bg)",
                        border: "1px solid var(--cut-border)",
                        color: "var(--cut-text-tertiary)",
                      }}
                    >
                      {configuredKeyCount}/4
                    </span>
                  </div>
                  {notice && (
                    <span
                      data-testid="settings-save-notice"
                      className="text-[11px] cut-mono inline-flex items-center gap-1"
                      style={{ color: "var(--cut-accent-green)" }}
                    >
                      <CheckCircle size={12} weight="fill" />
                      {notice.kind === "saved"
                        ? l("已安全保存", "Saved securely")
                        : l("已清除密钥", "Key cleared")}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {keyInputs.map((k) => {
                    const inputId = `cut-settings-${k.field}`;
                    const isShown = Boolean(revealed[k.field]);
                    const isClearing = clearingField === k.field;
                    return (
                      <div
                        key={k.field}
                        className="p-3 rounded-lg space-y-2"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor={inputId}
                            className="text-[11.5px] font-medium truncate"
                            style={{ color: "var(--cut-text)" }}
                          >
                            {k.label}
                          </label>
                          {k.isSet ? (
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span
                                className="text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap"
                                style={{
                                  background: "var(--cut-accent-green-light)",
                                  border: "1px solid var(--cut-accent-green-border)",
                                  color: "var(--cut-accent-green)",
                                }}
                              >
                                {l("已配置", "Configured")}
                              </span>
                              <button
                                type="button"
                                disabled={saving || clearingField !== null}
                                onClick={() => void handleClearKey(k.field)}
                                className="text-[10.5px] hover:underline whitespace-nowrap disabled:opacity-45 inline-flex items-center gap-1"
                                style={{ color: "var(--cut-text-tertiary)" }}
                              >
                                {isClearing && <SpinnerGap size={10} className="animate-spin" />}
                                {l("清除", "Clear")}
                              </button>
                            </div>
                          ) : (
                            <span
                              className="text-[10px] cut-mono whitespace-nowrap shrink-0"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              {l("未配置", "Not set")}
                            </span>
                          )}
                        </div>
                        <div className="relative">
                          <input
                            id={inputId}
                            type={isShown ? "text" : "password"}
                            value={k.value}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(e) => k.onChange(e.target.value)}
                            placeholder={
                              k.isSet
                                ? l("输入新密钥以替换…", "Enter new key to replace…")
                                : k.placeholder
                            }
                            className="cut-input w-full h-8 pl-2.5 pr-8 text-[12px] cut-mono"
                          />
                          <button
                            type="button"
                            onClick={() => toggleReveal(k.field)}
                            aria-label={
                              isShown
                                ? l(`隐藏 ${k.label}`, `Hide ${k.label}`)
                                : l(`显示 ${k.label}`, `Show ${k.label}`)
                            }
                            aria-pressed={isShown}
                            className="cut-btn-ghost absolute right-1 top-1/2 -translate-y-1/2 h-6 w-6 inline-flex items-center justify-center"
                          >
                            {isShown ? <EyeSlash size={13} /> : <Eye size={13} />}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
                    style={{
                      background: "var(--cut-accent-red-light)",
                      border: "1px solid var(--cut-accent-red-border)",
                      color: "var(--cut-accent-red)",
                    }}
                  >
                    <WarningCircle size={14} className="shrink-0" />
                    <span>{localizeServerError(error, locale)}</span>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    {pendingDraftKeyCount > 0
                      ? l(
                          `${pendingDraftKeyCount} 项新密钥待保存`,
                          `${pendingDraftKeyCount} key(s) ready to save`,
                        )
                      : l("语言与主题更改会自动同步", "Language & theme sync automatically")}
                  </span>
                  <button
                    type="submit"
                    data-testid="settings-save-btn"
                    disabled={saving || clearingField !== null}
                    className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {saving && <SpinnerGap size={13} className="animate-spin" />}
                    {l("保存密钥", "Save Keys")}
                  </button>
                </div>
              </form>

              {/* Coding Agent CLIs */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="text-[11px] font-medium uppercase tracking-wider cut-mono"
                    style={{ color: "var(--cut-text-secondary)" }}
                  >
                    {l("编程智能体后端", "Coding Agent Providers")}
                  </div>
                  {agents.length > 0 && (
                    <span
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                      style={{
                        background:
                          agentsReadyCount > 0
                            ? "var(--cut-accent-green-light)"
                            : "var(--cut-bg)",
                        border: `1px solid ${
                          agentsReadyCount > 0
                            ? "var(--cut-accent-green-border)"
                            : "var(--cut-border)"
                        }`,
                        color:
                          agentsReadyCount > 0
                            ? "var(--cut-accent-green)"
                            : "var(--cut-text-tertiary)",
                      }}
                    >
                      {agentsReadyCount}/{agents.length} {l("已就绪", "ready")}
                    </span>
                  )}
                </div>
                <div
                  className="rounded-lg overflow-hidden divide-y"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                    borderColor: "var(--cut-border)",
                  }}
                >
                  {agents.length === 0 ? (
                    <div
                      className="px-3.5 py-3 text-[11.5px] cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {l("正在检测已安装的智能体 CLI…", "Checking installed coding agent CLIs…")}
                    </div>
                  ) : (
                    agents.map((agent) => {
                    const detailText = localizeAgentAuthDetail(agent.authDetail, locale);
                    return (
                      <div
                        key={agent.id}
                        className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                        style={{ borderColor: "var(--cut-border)" }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{
                                background: agent.authenticated
                                  ? "var(--cut-accent-green)"
                                  : agent.installed
                                    ? "var(--cut-accent-amber)"
                                    : "var(--cut-text-tertiary)",
                              }}
                            />
                            <span
                              className="text-[12.5px] font-medium truncate"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {localizeProviderFullName(agent, locale)}
                            </span>
                            {agent.version && (
                              <span
                                className="text-[10.5px] cut-mono shrink-0"
                                style={{ color: "var(--cut-text-tertiary)" }}
                              >
                                {agent.version}
                              </span>
                            )}
                          </div>
                          <div
                            className="text-[11px] mt-0.5 truncate"
                            title={detailText}
                            style={{ color: "var(--cut-text-secondary)" }}
                          >
                            {detailText}
                          </div>
                        </div>

                        {!agent.authenticated && onOpenTerminal && (
                          <button
                            type="button"
                            onClick={() => {
                              shouldRestoreFocusRef.current = false;
                              onClose();
                              onOpenTerminal();
                            }}
                            className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                          >
                            <TerminalWindow size={13} />
                            {agent.installed
                              ? l("打开终端登录", "Open Terminal to Login")
                              : l("打开终端", "Open Terminal")}
                          </button>
                        )}
                        {agent.authenticated && (
                          <span
                            className="text-[10.5px] cut-mono px-2 py-0.5 rounded shrink-0 whitespace-nowrap"
                            style={{
                              background: "var(--cut-accent-green-light)",
                              border: "1px solid var(--cut-accent-green-border)",
                              color: "var(--cut-accent-green)",
                            }}
                          >
                            {l("已就绪", "Ready")}
                          </span>
                        )}
                      </div>
                    );
                  })
                  )}
                </div>
              </section>

              {/* Local Media Tooling & Health Center */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider cut-mono truncate"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      <Wrench size={13} className="shrink-0" />
                      {l("媒体流水线健康中心", "Media Pipeline Health Center")}
                    </div>
                    <span
                      className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
                      style={{
                        background:
                          coreReadyCount === coreEntries.length
                            ? "var(--cut-accent-green-light)"
                            : "var(--cut-accent-amber-light)",
                        border: `1px solid ${
                          coreReadyCount === coreEntries.length
                            ? "var(--cut-accent-green-border)"
                            : "var(--cut-accent-amber-border)"
                        }`,
                        color:
                          coreReadyCount === coreEntries.length
                            ? "var(--cut-accent-green)"
                            : "var(--cut-accent-amber)",
                      }}
                    >
                      {coreReadyCount}/{coreEntries.length} {l("就绪", "ready")}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleRefreshProbe()}
                    className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <ArrowsClockwise size={12} className={probing ? "animate-spin" : ""} />
                    {l("重新检测", "Refresh")}
                  </button>
                </div>

                {/* Core Binaries */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {coreEntries.map((tool) => {
                    const ok = tool.status === "ready";
                    const loc =
                      "category" in tool ? localizeMediaHealthItem(tool, locale) : null;
                    return (
                      <div
                        key={tool.id}
                        title={loc?.detail || undefined}
                        className="flex items-center justify-between px-3 py-2 rounded-lg"
                        style={{
                          background: "var(--cut-bg)",
                          border: `1px solid ${
                            ok ? "var(--cut-border)" : "var(--cut-accent-amber-border)"
                          }`,
                        }}
                      >
                        <span
                          className="text-[11.5px] cut-mono truncate"
                          style={{ color: "var(--cut-text)" }}
                        >
                          {loc?.label ?? tool.label}
                        </span>
                        <CheckCircle
                          size={14}
                          weight={ok ? "fill" : "regular"}
                          className="shrink-0"
                          style={{
                            color: ok ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
                          }}
                        />
                      </div>
                    );
                  })}
                </div>

                {/* Local AI Models */}
                {aiMedia.length > 0 && (
                  <div
                    className="rounded-lg overflow-hidden divide-y"
                    style={{
                      background: "var(--cut-bg)",
                      border: "1px solid var(--cut-border)",
                      borderColor: "var(--cut-border)",
                    }}
                  >
                    {aiMedia.map((item) => {
                      const loc = localizeMediaHealthItem(item, locale);
                      const color =
                        item.status === "ready"
                          ? "var(--cut-accent-green)"
                          : item.status === "partial"
                            ? "var(--cut-accent-amber)"
                            : "var(--cut-text-tertiary)";
                      const bg =
                        item.status === "ready"
                          ? "var(--cut-accent-green-light)"
                          : item.status === "partial"
                            ? "var(--cut-accent-amber-light)"
                            : "var(--cut-surface2)";
                      const border =
                        item.status === "ready"
                          ? "var(--cut-accent-green-border)"
                          : item.status === "partial"
                            ? "var(--cut-accent-amber-border)"
                            : "var(--cut-border)";
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2.5 px-3.5 py-2"
                          style={{ borderColor: "var(--cut-border)" }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span
                                className="text-[12px] font-medium"
                                style={{ color: "var(--cut-heading)" }}
                              >
                                {loc.label}
                              </span>
                              <span
                                className="text-[10px] cut-mono px-1.5 py-0.2 rounded capitalize whitespace-nowrap"
                                style={{ background: bg, border: `1px solid ${border}`, color }}
                              >
                                {loc.statusLabel}
                              </span>
                            </div>
                            <div
                              className="text-[10.5px] truncate mt-0.5"
                              title={loc.detail}
                              style={{ color: "var(--cut-text-secondary)" }}
                            >
                              {loc.detail}
                            </div>
                          </div>
                          {item.status !== "ready" && onOpenTerminal && (
                            <button
                              type="button"
                              onClick={() => {
                                shouldRestoreFocusRef.current = false;
                                onClose();
                                onOpenTerminal();
                              }}
                              className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                            >
                              <TerminalWindow size={11} />
                              {l("安装", "Install")}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Cloud / Optional API Providers */}
                {cloudMedia.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {cloudMedia.map((item) => {
                      const loc = localizeMediaHealthItem(item, locale);
                      const ok = item.status === "ready";
                      return (
                        <div
                          key={item.id}
                          title={loc.detail}
                          className="px-2.5 py-2 rounded-lg space-y-0.5"
                          style={{
                            background: "var(--cut-bg)",
                            border: "1px solid var(--cut-border)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className="text-[10.5px] font-medium truncate"
                              style={{ color: "var(--cut-text)" }}
                            >
                              {loc.label}
                            </span>
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background: ok
                                  ? "var(--cut-accent-green)"
                                  : "var(--cut-text-tertiary)",
                              }}
                            />
                          </div>
                          <div
                            className="text-[10px] cut-mono"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            {loc.statusLabel}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Application-Level MCP External Client Connection Center */}
              {appMcpSnippet && (
                <section
                  data-testid="settings-app-mcp-section"
                  className="space-y-2.5 pt-2"
                  style={{ borderTop: "1px solid var(--cut-border)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Plugs size={14} style={{ color: "var(--cut-accent-green)" }} className="shrink-0" />
                      <h3
                        className="text-[12.5px] font-semibold"
                        style={{ color: "var(--cut-heading)" }}
                      >
                        {l("应用级 MCP 外部接入（cut_app）", "Application MCP Integration (cut_app)")}
                      </h3>
                      <span
                        className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          background: "var(--cut-accent-green-light)",
                          border: "1px solid var(--cut-accent-green-border)",
                          color: "var(--cut-accent-green)",
                        }}
                      >
                        {l(`${appMcpSnippet.toolCount} 个应用级工具`, `${appMcpSnippet.toolCount} app tools`)}
                      </span>
                    </div>
                    {appMcpSnippet.localAutoAuth && (() => {
                      const customTokenEnv = (
                        appMcpSnippet.snippets.claudeDesktopJson as {
                          mcpServers?: {
                            cut_app?: { env?: { CUT_AUTH_TOKEN_FILE?: string } };
                          };
                        }
                      )?.mcpServers?.cut_app?.env?.CUT_AUTH_TOKEN_FILE;
                      const displayTokenPath = formatAppMcpTokenPath(
                        appMcpSnippet.tokenFilePath,
                        customTokenEnv,
                      );
                      return (
                        <span
                          data-testid="settings-app-mcp-token-badge"
                          title={appMcpSnippet.tokenFilePath}
                          className="text-[10.5px] cut-mono px-2 py-0.5 rounded max-w-full truncate"
                          style={{
                            background: "var(--cut-surface2)",
                            border: "1px solid var(--cut-border)",
                            color: "var(--cut-text-secondary)",
                          }}
                        >
                          {l(
                            `本机免重启自动读取 ${displayTokenPath}`,
                            `Auto-reads ${displayTokenPath} locally`,
                          )}
                        </span>
                      );
                    })()}
                  </div>

                  <p className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                    {l(
                      "内置智能体已自动注入 cut_app + cut_studio。在外部 Claude Code、Codex、Cursor 或 Antigravity 中配置 cut_app，即可跨项目创建工程、批量巡检整理全局素材库、管理参考片与品牌规范（物理零删除保护）。",
                      "Built-in agents auto-inject cut_app + cut_studio. Connect external Claude Code, Codex, Cursor, or Antigravity to create projects, batch-organize the global asset library, and manage references & brand kits (Zero Physical Delete protected).",
                    )}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="tablist"
                      aria-label={l("外部 MCP 客户端配置格式", "External MCP client config formats")}
                      className="cut-segmented inline-flex flex-wrap items-center gap-1"
                    >
                      {(
                        [
                          { id: "claude_cli", label: "Claude Code CLI" },
                          { id: "codex_toml", label: "Codex (TOML)" },
                          { id: "desktop_json", label: "Cursor / Desktop" },
                          { id: "antigravity", label: "Antigravity" },
                        ] as const
                      ).map((tab) => {
                        const active = mcpTab === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-active={active ? "true" : "false"}
                            data-testid={`settings-mcp-tab-${tab.id}`}
                            onClick={() => setMcpTab(tab.id)}
                            className="cut-segmented-item h-6 px-2.5 text-[11px] inline-flex items-center gap-1.5"
                          >
                            {active && (
                              <span
                                aria-hidden="true"
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ background: "var(--cut-accent-green)" }}
                              />
                            )}
                            <span>{tab.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      data-testid="settings-copy-app-mcp"
                      onClick={() => {
                        const text =
                          mcpTab === "claude_cli"
                            ? appMcpSnippet.snippets.claudeCodeCli
                            : mcpTab === "codex_toml"
                              ? appMcpSnippet.snippets.codexToml
                              : mcpTab === "antigravity"
                                ? JSON.stringify(appMcpSnippet.snippets.antigravityJson, null, 2)
                                : JSON.stringify(appMcpSnippet.snippets.claudeDesktopJson, null, 2);
                        void copyTextSafe(text).then((ok) => {
                          if (!ok) return;
                          setMcpCopied(true);
                          if (mcpCopyTimerRef.current !== null) {
                            window.clearTimeout(mcpCopyTimerRef.current);
                          }
                          mcpCopyTimerRef.current = window.setTimeout(() => {
                            setMcpCopied(false);
                            mcpCopyTimerRef.current = null;
                          }, 1800);
                        });
                      }}
                      className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 shrink-0"
                    >
                      {mcpCopied ? (
                        <>
                          <Check size={12} weight="bold" style={{ color: "var(--cut-accent-green)" }} />
                          <span style={{ color: "var(--cut-accent-green)" }}>
                            {l("已复制", "Copied")}
                          </span>
                        </>
                      ) : (
                        <>
                          <Copy size={12} />
                          <span>{l("复制配置", "Copy Config")}</span>
                        </>
                      )}
                    </button>
                  </div>

                  <pre
                    data-testid="settings-app-mcp-code"
                    className="m-0 p-2.5 rounded-lg text-[11px] cut-mono overflow-x-auto cut-scroll"
                    style={{
                      background: "var(--cut-code-bg)",
                      border: "1px solid var(--cut-border)",
                      color: "var(--cut-text)",
                    }}
                  >
                    {mcpTab === "claude_cli"
                      ? appMcpSnippet.snippets.claudeCodeCli
                      : mcpTab === "codex_toml"
                        ? appMcpSnippet.snippets.codexToml
                        : mcpTab === "antigravity"
                          ? JSON.stringify(appMcpSnippet.snippets.antigravityJson, null, 2)
                          : JSON.stringify(appMcpSnippet.snippets.claudeDesktopJson, null, 2)}
                  </pre>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
