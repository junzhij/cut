import { useEffect, useState, type FormEvent } from "react";
import type { SettingsResponse } from "@cut/shared";
import {
  ArrowsClockwise,
  CheckCircle,
  Key,
  SpinnerGap,
  TerminalWindow,
  WarningCircle,
  Wrench,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTerminal?: () => void;
}

export function SettingsModal({ open, onClose, onOpenTerminal }: SettingsModalProps) {
  const { agents, loadAgentsStatus } = useSessionStore();
  const { theme, setTheme } = useUiStore();

  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [anthropicKey, setAnthropicKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [geminiKey, setGeminiKey] = useState("");
  const [heygenKey, setHeygenKey] = useState("");

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError(null);
    setSavedNotice(false);
    void Promise.all([api.getSettings(), loadAgentsStatus()])
      .then(([s]) => {
        setSettings(s);
        setLoading(false);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load settings");
        setLoading(false);
      });
  }, [open, loadAgentsStatus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      const payload: Record<string, unknown> = { theme };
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
      setSavedNotice(true);
      await loadAgentsStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async (
    field: "anthropicApiKey" | "openaiApiKey" | "geminiApiKey" | "heygenApiKey",
  ) => {
    setSaving(true);
    try {
      const updated = await api.updateSettings({ [field]: null });
      setSettings(updated);
      await loadAgentsStatus();
    } finally {
      setSaving(false);
    }
  };

  const handleRefreshProbe = async () => {
    setProbing(true);
    try {
      const updated = await api.refreshMediaProbe();
      setSettings(updated);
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

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.65)", backdropFilter: "blur(4px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Studio Settings"
        className="w-full max-w-[640px] max-h-[85vh] flex flex-col rounded-xl overflow-hidden"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-3.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div>
            <h2
              className="text-[14px] font-semibold tracking-[-0.01em]"
              style={{ color: "var(--cut-heading)" }}
            >
              Studio Settings
            </h2>
            <p className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
              Encrypted API keys, coding agent CLIs, and local media binaries
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="cut-btn-ghost p-1.5"
            aria-label="Close settings"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto cut-scroll p-5 space-y-6">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-[12.5px]">
              <SpinnerGap size={16} className="animate-spin" />
              <span style={{ color: "var(--cut-text-secondary)" }}>Loading configuration…</span>
            </div>
          ) : (
            <>
              {/* Theme selector */}
              <section className="space-y-2">
                <div
                  className="text-[11.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  Appearance
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {(
                    [
                      { id: "dark", label: "Dark Studio", desc: "#0a0a0a neutral obsidian" },
                      { id: "paper", label: "Warm Paper", desc: "#f6f5f1 editorial light" },
                    ] as const
                  ).map((opt) => {
                    const active = theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setTheme(opt.id)}
                        className="text-left p-3 rounded-lg transition-colors"
                        style={{
                          background: active ? "var(--cut-surface2)" : "var(--cut-bg)",
                          border: `1px solid ${
                            active ? "var(--cut-border-light)" : "var(--cut-border)"
                          }`,
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <span
                            className="text-[12.5px] font-medium"
                            style={{ color: "var(--cut-heading)" }}
                          >
                            {opt.label}
                          </span>
                          {active && (
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ background: "var(--cut-accent-green)" }}
                            />
                          )}
                        </div>
                        <div
                          className="text-[11px] mt-0.5 cut-mono"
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
                <div className="flex items-center justify-between">
                  <div
                    className="flex items-center gap-1.5 text-[11.5px] font-medium uppercase tracking-wider"
                    style={{ color: "var(--cut-text-secondary)" }}
                  >
                    <Key size={13} />
                    Encrypted Provider Keys (AES-256-GCM)
                  </div>
                  {savedNotice && (
                    <span
                      className="text-[11px] cut-mono"
                      style={{ color: "var(--cut-accent-green)" }}
                    >
                      Saved securely
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(
                    [
                      {
                        field: "anthropicApiKey",
                        label: "Anthropic API Key",
                        isSet: settings?.anthropicApiKeySet,
                        value: anthropicKey,
                        onChange: setAnthropicKey,
                        placeholder: "sk-ant-…",
                      },
                      {
                        field: "openaiApiKey",
                        label: "OpenAI API Key",
                        isSet: settings?.openaiApiKeySet,
                        value: openaiKey,
                        onChange: setOpenaiKey,
                        placeholder: "sk-…",
                      },
                      {
                        field: "geminiApiKey",
                        label: "Gemini API Key",
                        isSet: settings?.geminiApiKeySet,
                        value: geminiKey,
                        onChange: setGeminiKey,
                        placeholder: "AIza…",
                      },
                      {
                        field: "heygenApiKey",
                        label: "HeyGen API Key (Optional)",
                        isSet: settings?.heygenApiKeySet,
                        value: heygenKey,
                        onChange: setHeygenKey,
                        placeholder: "Optional avatar/TTS key…",
                      },
                    ] as const
                  ).map((k) => (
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
                          className="text-[11.5px] font-medium"
                          style={{ color: "var(--cut-text)" }}
                        >
                          {k.label}
                        </label>
                        {k.isSet ? (
                          <div className="flex items-center gap-1.5">
                            <span
                              className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                              style={{
                                background: "var(--cut-accent-green-light)",
                                border: "1px solid var(--cut-accent-green-border)",
                                color: "var(--cut-accent-green)",
                              }}
                            >
                              Configured
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleClearKey(k.field)}
                              className="text-[10.5px] hover:underline"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              Clear
                            </button>
                          </div>
                        ) : (
                          <span
                            className="text-[10px] cut-mono"
                            style={{ color: "var(--cut-text-tertiary)" }}
                          >
                            Not set
                          </span>
                        )}
                      </div>
                      <input
                        type="password"
                        value={k.value}
                        onChange={(e) => k.onChange(e.target.value)}
                        placeholder={k.isSet ? "Enter new key to replace…" : k.placeholder}
                        className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
                      />
                    </div>
                  ))}
                </div>

                {error && (
                  <div
                    className="flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
                    style={{
                      background: "var(--cut-accent-red-light)",
                      border: "1px solid var(--cut-accent-red-border)",
                      color: "var(--cut-accent-red)",
                    }}
                  >
                    <WarningCircle size={14} />
                    <span>{error}</span>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={saving}
                    className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5"
                  >
                    {saving && <SpinnerGap size={13} className="animate-spin" />}
                    Save Keys
                  </button>
                </div>
              </form>

              {/* Coding Agent CLIs */}
              <section className="space-y-2.5">
                <div
                  className="text-[11.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  Coding Agent Providers
                </div>
                <div
                  className="rounded-lg overflow-hidden divide-y"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                    borderColor: "var(--cut-border)",
                  }}
                >
                  {agents.map((agent) => (
                    <div
                      key={agent.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                      style={{ borderColor: "var(--cut-border)" }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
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
                            className="text-[12.5px] font-medium"
                            style={{ color: "var(--cut-heading)" }}
                          >
                            {agent.name}
                          </span>
                          {agent.version && (
                            <span
                              className="text-[10.5px] cut-mono"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              {agent.version}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] mt-0.5 truncate"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {agent.authDetail}
                        </div>
                      </div>

                      {!agent.authenticated && onOpenTerminal && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenTerminal();
                          }}
                          className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 shrink-0"
                        >
                          <TerminalWindow size={13} />
                          {agent.installed ? "Open Terminal to Login" : "Open Terminal"}
                        </button>
                      )}
                      {agent.authenticated && (
                        <span
                          className="text-[10.5px] cut-mono px-2 py-0.5 rounded shrink-0"
                          style={{
                            background: "var(--cut-accent-green-light)",
                            border: "1px solid var(--cut-accent-green-border)",
                            color: "var(--cut-accent-green)",
                          }}
                        >
                          Ready
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              {/* Local Media Tooling & Health Center */}
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div
                    className="flex items-center gap-1.5 text-[11.5px] font-medium uppercase tracking-wider"
                    style={{ color: "var(--cut-text-secondary)" }}
                  >
                    <Wrench size={13} />
                    Media Pipeline Health Center
                  </div>
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleRefreshProbe()}
                    className="cut-btn-ghost h-6 px-2 text-[11px] inline-flex items-center gap-1"
                  >
                    <ArrowsClockwise size={12} className={probing ? "animate-spin" : ""} />
                    Refresh
                  </button>
                </div>

                {/* Core Binaries */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(coreMedia.length > 0
                    ? coreMedia
                    : (
                        [
                          { id: "ffmpeg", label: "FFmpeg", status: localTools?.ffmpeg ? "ready" : "missing" },
                          { id: "ffprobe", label: "FFprobe", status: localTools?.ffprobe ? "ready" : "missing" },
                          { id: "chromium", label: "Chromium", status: localTools?.chromium ? "ready" : "missing" },
                          { id: "git", label: "Git", status: localTools?.git ? "ready" : "missing" },
                        ] as const
                      )
                  ).map((tool) => {
                    const ok = tool.status === "ready";
                    return (
                      <div
                        key={tool.id}
                        className="flex items-center justify-between px-3 py-2 rounded-lg"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                        }}
                      >
                        <span className="text-[11.5px] cut-mono" style={{ color: "var(--cut-text)" }}>
                          {tool.label}
                        </span>
                        <CheckCircle
                          size={14}
                          weight={ok ? "fill" : "regular"}
                          style={{
                            color: ok ? "var(--cut-accent-green)" : "var(--cut-text-tertiary)",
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
                          className="flex items-center justify-between gap-3 px-3.5 py-2"
                          style={{ borderColor: "var(--cut-border)" }}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[12px] font-medium" style={{ color: "var(--cut-heading)" }}>
                                {item.label}
                              </span>
                              <span
                                className="text-[10px] cut-mono px-1.5 py-0.2 rounded capitalize"
                                style={{ background: bg, border: `1px solid ${border}`, color }}
                              >
                                {item.status === "missing" ? "not installed" : item.status}
                              </span>
                            </div>
                            <div
                              className="text-[10.5px] truncate mt-0.5"
                              style={{ color: "var(--cut-text-secondary)" }}
                            >
                              {item.detail}
                            </div>
                          </div>
                          {item.status !== "ready" && onOpenTerminal && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenTerminal();
                              }}
                              className="cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 shrink-0"
                            >
                              <TerminalWindow size={11} />
                              Install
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
                      const ok = item.status === "ready";
                      return (
                        <div
                          key={item.id}
                          className="px-2.5 py-2 rounded-lg space-y-0.5"
                          style={{
                            background: "var(--cut-bg)",
                            border: "1px solid var(--cut-border)",
                          }}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[10.5px] font-medium truncate" style={{ color: "var(--cut-text)" }}>
                              {item.label}
                            </span>
                            <span
                              className="w-1.5 h-1.5 rounded-full shrink-0"
                              style={{
                                background: ok ? "var(--cut-accent-green)" : "var(--cut-text-tertiary)",
                              }}
                            />
                          </div>
                          <div className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                            {ok ? "configured" : "optional"}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
