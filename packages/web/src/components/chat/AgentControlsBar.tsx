import { useEffect, useRef, useState } from "react";
import { APP_TOOL_NAMES } from "@cut/shared";
import type {
  AgentModelInfo,
  AgentModelSource,
  AgentProviderId,
  PermissionMode,
  ThinkingEffort,
} from "@cut/shared";
import {
  AppWindow,
  ArrowsClockwise,
  ArrowSquareOut,
  CaretDown,
  CaretRight,
  Check,
  Cursor,
  Lightning,
  Minus,
  Plus,
  ShieldCheck,
  Sparkle,
  TerminalWindow,
} from "@phosphor-icons/react";
import { isBlockingModalOpen } from "../../hooks/useModalFocusTrap";
import {
  isImeComposing,
  localizeAgentAuthDetail,
  localizeModelDescription,
  localizeModelLabel,
  localizeProviderFullName,
  localizeProviderShortName,
  localizeSkillDescription,
  skillDisplayName,
  useI18n,
} from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";
import {
  REHEARSAL_DELAY_PRESETS,
  REHEARSAL_MAX_DELAY_SEC,
  REHEARSAL_MIN_DELAY_SEC,
  useRehearsalStore,
} from "../../stores/rehearsalStore";
import { useAppAgentActivity, useAppSessionStore } from "../../stores/appSessionStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";

function formatTokenCount(tokens?: number): string | null {
  if (!tokens || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}K`;
  }
  return String(tokens);
}

function formatModelSourceBadge(source: AgentModelSource | undefined, isZh: boolean): string | null {
  switch (source) {
    case "cli_catalog":
      return isZh ? "CLI 实时" : "CLI Live";
    case "provider_api":
      return isZh ? "API 实时" : "API Live";
    case "cli_command":
      return isZh ? "CLI 实时" : "CLI Live";
    case "models_dev":
      return "models.dev";
    case "fallback":
      return isZh ? "离线列表" : "Offline";
    default:
      return null;
  }
}

export interface AgentControlsBarProps {
  scope?: "project" | "app";
  floating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

export function AgentControlsBar({
  scope = "project",
  floating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: AgentControlsBarProps = {}) {
  const isAppScope = scope === "app";
  const { locale, isZh, l } = useI18n();
  const effortOptions: Array<{ id: ThinkingEffort; label: string }> = [
    { id: "low", label: l("低", "Low") },
    { id: "medium", label: l("中", "Med") },
    { id: "high", label: l("高", "High") },
  ];
  const permissionOptions: Array<{ id: PermissionMode; label: string; fullLabel: string; desc: string }> = [
    {
      id: "auto",
      label: l("自动", "Auto"),
      fullLabel: l("自动放行", "Auto"),
      desc: isAppScope
        ? l("cut_app 资产治理与建项自动放行（物理零删除）", "cut_app curation & project setup auto-approved")
        : l("编辑、命令和 Cut 工具都直接执行，不弹窗", "Edits, commands & Cut tools run without asking"),
    },
    {
      id: "ask",
      label: l("询问", "Ask"),
      fullLabel: l("每次询问", "Ask"),
      desc: l("敏感操作前在对话内弹窗确认", "Prompt inline before sensitive actions"),
    },
    {
      id: "full_access",
      label: l("全权", "Full"),
      fullLabel: l("完全权限", "Full Access"),
      desc: isAppScope
        ? l("总制片隔离沙盒内全权执行（严禁触碰宿主密钥）", "Full execution inside isolated app-agent sandbox")
        : l("允许无限制宿主机执行", "Unrestricted host execution"),
    },
  ];
  const projStore = usePicked(
    useSessionStore,
    "activeSessionId",
    "agents",
    "createNewSession",
    "loadAgentsStatus",
    "loadingAgents",
    "projectId",
    "selectSession",
    "sessions",
    "updateActiveSessionConfig",
  );
  const appStore = usePicked(
    useAppSessionStore,
    "activeSessionId",
    "createNewSession",
    "selectSession",
    "sessions",
    "updateActiveSessionConfig",
  );
  const appActivity = useAppAgentActivity();

  const agents = projStore.agents;
  const loadingAgents = projStore.loadingAgents;
  const loadAgentsStatus = projStore.loadAgentsStatus;
  const sessions = isAppScope ? appStore.sessions : projStore.sessions;
  const activeSessionId = isAppScope ? appStore.activeSessionId : projStore.activeSessionId;
  const selectSession = isAppScope ? appStore.selectSession : projStore.selectSession;
  const createNewSession = isAppScope ? appStore.createNewSession : projStore.createNewSession;
  const updateActiveSessionConfig = isAppScope
    ? appStore.updateActiveSessionConfig
    : projStore.updateActiveSessionConfig;

  const { skills, loadSkills } = useProjectStore();
  const { setTerminalOpen, setSkillStudioOpen, setSettingsOpen } = useUiStore();

  useEffect(() => {
    if (!isAppScope) return;
    void useAppSessionStore.getState().ensureInitialized();
    if (useSessionStore.getState().agents.length === 0 && !useSessionStore.getState().loadingAgents) {
      void useSessionStore.getState().loadAgentsStatus();
    }
    if (useProjectStore.getState().skills.length === 0) {
      void loadSkills();
    }
  }, [isAppScope, loadSkills]);
  const {
    mode: rehearsalMode,
    turboDelaySec,
    queue: rehearsalQueue,
    setMode: setRehearsalMode,
    setTurboDelaySec,
    stepTurboDelay,
  } = useRehearsalStore();

  const [skillsOpen, setSkillsOpen] = useState(false);
  const [providerMenuOpen, setProviderMenuOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [showMoreModels, setShowMoreModels] = useState(false);
  const [customModelDraft, setCustomModelDraft] = useState("");
  const [delayPopoverOpen, setDelayPopoverOpen] = useState(false);
  const skillsRef = useRef<HTMLDivElement | null>(null);
  const providerRef = useRef<HTMLDivElement | null>(null);
  const modelRef = useRef<HTMLDivElement | null>(null);
  const delayRef = useRef<HTMLDivElement | null>(null);
  const customModelComposingRef = useRef(false);
  const customModelCompositionEndAtRef = useRef(0);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activeAgent =
    agents.find((a) => a.id === activeSession?.agentId) ??
    agents.find((a) => a.authenticated) ??
    agents[0] ??
    null;

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (skillsRef.current && !skillsRef.current.contains(e.target as Node)) {
        setSkillsOpen(false);
      }
      if (providerRef.current && !providerRef.current.contains(e.target as Node)) {
        setProviderMenuOpen(false);
      }
      if (modelRef.current && !modelRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
      if (delayRef.current && !delayRef.current.contains(e.target as Node)) {
        setDelayPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, []);

  useEffect(() => {
    if (!modelMenuOpen && !providerMenuOpen && !skillsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "Escape" || isBlockingModalOpen()) return;
      if (customModelComposingRef.current || isImeComposing(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setModelMenuOpen(false);
      setProviderMenuOpen(false);
      setSkillsOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modelMenuOpen, providerMenuOpen, skillsOpen]);

  useEffect(() => {
    if (rehearsalMode !== "turbo" && delayPopoverOpen) {
      setDelayPopoverOpen(false);
    }
  }, [rehearsalMode, delayPopoverOpen]);

  useEffect(() => {
    if (!delayPopoverOpen || rehearsalMode !== "turbo") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "Escape" || isBlockingModalOpen()) return;
      const head = useRehearsalStore.getState().queue[0];
      if (head && head.status === "previewing") return;
      e.preventDefault();
      e.stopPropagation();
      setDelayPopoverOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [delayPopoverOpen, rehearsalMode]);

  const activeSkills = activeSession?.activeSkills ?? [];
  const toggleSkill = (name: string) => {
    if (!activeSession) return;
    const next = activeSkills.includes(name)
      ? activeSkills.filter((s) => s !== name)
      : [...activeSkills, name];
    void updateActiveSessionConfig({ activeSkills: next });
  };

  return (
    <div
      className="cut-agent-bar px-3 py-2 space-y-1.5 shrink-0"
      style={{
        background: "var(--cut-surface)",
        borderBottom: "1px solid var(--cut-border)",
      }}
    >
      {/* Row 1: Session selector + New session + Provider dropdown */}
      <div className="relative flex items-center gap-1.5">
        <div className="cut-select-wrap flex-1 min-w-[76px]">
          <select
            aria-label={l("对话会话", "Chat session")}
            value={activeSessionId ?? ""}
            onChange={(e) => {
              if (e.target.value) void selectSession(e.target.value);
            }}
            className="cut-input cut-select h-7 pl-2.5 text-[11.5px] font-medium w-full truncate"
            style={{ color: "var(--cut-heading)" }}
          >
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {!isZh && s.title === "总制片会话"
                  ? "App Producer"
                  : !isZh && /^总制片会话 \d+$/.test(s.title)
                    ? `App Session ${s.title.slice(6)}`
                    : isZh && s.title === "Studio Session"
                      ? "工作台会话"
                      : isZh && /^Session \d+$/.test(s.title)
                        ? `会话 ${s.title.slice(8)}`
                        : s.title}
              </option>
            ))}
          </select>
          <CaretDown size={10} className="cut-select-caret" />
        </div>

        <button
          type="button"
          onClick={() => void createNewSession()}
          title={l("新建对话会话", "New chat session")}
          aria-label={l("新建对话会话", "New chat session")}
          className="cut-btn-secondary h-7 w-7 inline-flex items-center justify-center shrink-0"
        >
          <Plus size={13} />
        </button>

        {!floating && !standalone && onFloat && (
          <button
            type="button"
            onClick={onFloat}
            title={l("分离为悬浮窗口", "Detach as floating window")}
            aria-label={l("悬浮智能体面板", "Float Agent panel")}
            className="cut-agent-window-btn cut-btn-ghost h-7 w-6 hidden lg:inline-flex items-center justify-center shrink-0"
          >
            <AppWindow size={13} />
          </button>
        )}
        {!floating && !standalone && onPopOut && (
          <button
            type="button"
            onClick={onPopOut}
            title={l("弹出到独立窗口", "Pop out to separate window")}
            aria-label={l("弹出智能体面板", "Pop out Agent panel")}
            className="cut-agent-window-btn cut-btn-ghost h-7 w-6 hidden lg:inline-flex items-center justify-center shrink-0"
          >
            <ArrowSquareOut size={13} />
          </button>
        )}

        {/* Provider Popover */}
        <div ref={providerRef} className="shrink-0">
          <button
            type="button"
            onClick={() => setProviderMenuOpen((v) => !v)}
            className="cut-btn-secondary h-7 px-2 text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{
                background: activeAgent?.authenticated
                  ? "var(--cut-accent-green)"
                  : activeAgent?.installed
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-text-tertiary)",
              }}
            />
            <span className="cut-agent-provider-label truncate">
              {localizeProviderShortName(activeAgent?.id, activeAgent?.name, locale)}
            </span>
            <CaretDown size={10} style={{ color: "var(--cut-text-tertiary)" }} />
          </button>

          {providerMenuOpen && (
            <div className="cut-popover cut-agent-popover-right absolute right-0 top-8 z-50 w-[290px] max-w-[calc(100vw-24px)] rounded-xl p-1.5 space-y-1">
              {agents.map((ag) => {
                const selected = ag.id === activeSession?.agentId;
                return (
                  <div
                    key={ag.id}
                    className="rounded-md p-2 transition-colors"
                    style={{
                      background: selected ? "var(--cut-surface2)" : "transparent",
                      border: `1px solid ${selected ? "var(--cut-border-light)" : "transparent"}`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void updateActiveSessionConfig({
                          agentId: ag.id as AgentProviderId,
                          model: ag.models[0]?.id ?? "default",
                        });
                        setProviderMenuOpen(false);
                      }}
                      className="w-full text-left flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="w-1.5 h-1.5 rounded-full shrink-0"
                            style={{
                              background: ag.authenticated
                                ? "var(--cut-accent-green)"
                                : ag.installed
                                  ? "var(--cut-accent-amber)"
                                  : "var(--cut-text-tertiary)",
                            }}
                          />
                          <span
                            className="text-[12px] font-medium"
                            style={{ color: "var(--cut-heading)" }}
                          >
                            {localizeProviderFullName(ag, locale)}
                          </span>
                          {ag.version && (
                            <span
                              className="text-[10px] cut-mono"
                              style={{ color: "var(--cut-text-tertiary)" }}
                            >
                              {ag.version}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[10.5px] mt-0.5 leading-snug"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {localizeAgentAuthDetail(ag.authDetail, locale)}
                        </div>
                      </div>
                      {selected && (
                        <Check
                          size={13}
                          className="shrink-0 mt-0.5"
                          style={{ color: "var(--cut-accent-green)" }}
                        />
                      )}
                    </button>

                    {!ag.authenticated && (
                      <button
                        type="button"
                        onClick={() => {
                          setProviderMenuOpen(false);
                          if (projStore.projectId) setTerminalOpen(true);
                          else setSettingsOpen(true);
                        }}
                        className="mt-1.5 w-full cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center justify-center gap-1"
                      >
                        <TerminalWindow size={11} />
                        {projStore.projectId
                          ? ag.installed
                            ? l("打开终端完成登录", "Open Terminal to Login")
                            : l("打开终端", "Open Terminal")
                          : l("查看认证指引", "Auth Guide")}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Warning banner when selected CLI is unauthenticated */}
      {activeAgent && !activeAgent.authenticated && (
        <div
          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-[11px]"
          style={{
            background: "var(--cut-accent-amber-light)",
            border: "1px solid var(--cut-accent-amber-border)",
            color: "var(--cut-accent-amber)",
          }}
        >
          <span className="truncate">
            {l(
              `${localizeProviderFullName(activeAgent, locale)} 尚未登录认证`,
              `${activeAgent.name} needs authentication`,
            )}
          </span>
          <button
            type="button"
            onClick={() => {
              if (projStore.projectId) setTerminalOpen(true);
              else setSettingsOpen(true);
            }}
            className="inline-flex items-center gap-1 font-medium underline underline-offset-2 shrink-0"
          >
            <TerminalWindow size={11} />
            {projStore.projectId ? l("在终端登录", "Login in Terminal") : l("打开设置", "Settings")}
          </button>
        </div>
      )}

      {/* Row 2: Compact Single-Row Model · Thinking Effort · Permission Mode · Skills */}
      <div className="relative flex flex-wrap items-center gap-1">
        {/* Model Card Popover */}
        {(() => {
          const allModels: AgentModelInfo[] =
            activeAgent?.models && activeAgent.models.length > 0
              ? activeAgent.models
              : [{ id: "default", label: l("默认模型", "Default"), recommended: true, section: "main" }];
          const currentModelId = activeSession?.model ?? "default";
          const currentModel = allModels.find((m) => m.id === currentModelId) ?? null;
          const mainModels = allModels.filter((m) => m.section !== "more");
          const moreModels = allModels.filter((m) => m.section === "more");
          const sourceBadge = formatModelSourceBadge(activeAgent?.modelSource, isZh);

          const renderModelRow = (m: AgentModelInfo) => {
            const selected = m.id === currentModelId;
            const ctxLabel = formatTokenCount(m.contextWindow);
            const outLabel = formatTokenCount(m.maxOutputTokens);
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  void updateActiveSessionConfig({ model: m.id });
                  setModelMenuOpen(false);
                }}
                className="w-full text-left px-2 py-1.5 rounded-md flex items-start justify-between gap-2 transition-colors hover:opacity-95"
                style={{
                  background: selected ? "var(--cut-surface2)" : "transparent",
                  border: `1px solid ${selected ? "var(--cut-border-light)" : "transparent"}`,
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="text-[11.5px] font-medium truncate"
                      style={{ color: "var(--cut-heading)" }}
                    >
                      {localizeModelLabel(m.label, locale)}
                    </span>
                    {ctxLabel && (
                      <span
                        className="text-[9.5px] cut-mono px-1 py-0.5 rounded shrink-0"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-tertiary)",
                        }}
                      >
                        {ctxLabel}
                        {outLabel ? `/${outLabel}` : ""}
                      </span>
                    )}
                  </div>
                  {m.id !== "default" && (
                    <div
                      className="text-[10px] cut-mono truncate mt-0.5"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {m.id}
                    </div>
                  )}
                  {m.description && (
                    <div
                      className="text-[10px] leading-snug line-clamp-1 mt-0.5"
                      style={{ color: "var(--cut-text-secondary)" }}
                    >
                      {localizeModelDescription(m.description, locale)}
                    </div>
                  )}
                </div>
                {selected && (
                  <Check
                    size={12}
                    className="shrink-0 mt-0.5"
                    style={{ color: "var(--cut-accent-green)" }}
                  />
                )}
              </button>
            );
          };

          return (
            <div ref={modelRef} className="relative flex-1 min-w-[74px]">
              <button
                type="button"
                aria-label={l("模型", "Model")}
                aria-expanded={modelMenuOpen}
                data-model-picker-trigger="true"
                onClick={() => {
                  setModelMenuOpen((v) => !v);
                  setShowMoreModels(false);
                }}
                title={
                  currentModel
                    ? `${localizeModelLabel(currentModel.label, locale)} (${currentModel.id})`
                    : currentModelId
                }
                className="cut-input h-6 px-1.5 text-[10.5px] font-medium w-full inline-flex items-center justify-between gap-1"
              >
                <span className="truncate">
                  {currentModel ? localizeModelLabel(currentModel.label, locale) : currentModelId}
                </span>
                <CaretDown size={9} className="shrink-0" style={{ color: "var(--cut-text-tertiary)" }} />
              </button>

              {modelMenuOpen && (
                <div
                  data-model-picker-popover="true"
                  className="cut-popover absolute left-0 top-7 z-50 w-[300px] max-w-[calc(100vw-24px)] max-h-[380px] flex flex-col rounded-xl overflow-hidden"
                >
                  <div
                    className="px-2.5 py-1.5 flex items-center justify-between gap-2 shrink-0"
                    style={{ borderBottom: "1px solid var(--cut-border)" }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-[10.5px] font-medium uppercase tracking-wider"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {l("模型列表", "Models")}
                      </span>
                      {sourceBadge && (
                        <span
                          className="text-[9.5px] cut-mono px-1.5 py-0.5 rounded"
                          style={{
                            background: "var(--cut-surface2)",
                            border: "1px solid var(--cut-border)",
                            color: "var(--cut-text-tertiary)",
                          }}
                        >
                          {sourceBadge}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={loadingAgents}
                      onClick={() => void loadAgentsStatus(true)}
                      title={l("刷新最新模型列表", "Refresh latest models")}
                      aria-label={l("刷新模型", "Refresh models")}
                      className="cut-btn-ghost h-5 px-1.5 text-[10px] cut-mono inline-flex items-center gap-1 disabled:opacity-50"
                    >
                      <ArrowsClockwise
                        size={11}
                        className={loadingAgents ? "animate-spin" : ""}
                      />
                      <span>{l("刷新", "Refresh")}</span>
                    </button>
                  </div>

                  <div className="overflow-y-auto cut-scroll p-1.5 space-y-0.5">
                    {mainModels.map(renderModelRow)}

                    {moreModels.length > 0 && (
                      <div className="pt-1 mt-1" style={{ borderTop: "1px solid var(--cut-border)" }}>
                        <button
                          type="button"
                          onClick={() => setShowMoreModels((v) => !v)}
                          className="w-full px-2 py-1 text-[10.5px] cut-mono flex items-center gap-1 hover:opacity-90"
                          style={{ color: "var(--cut-text-tertiary)" }}
                        >
                          {showMoreModels ? <CaretDown size={10} /> : <CaretRight size={10} />}
                          <span>
                            {l(`更多模型（${moreModels.length}）`, `More models (${moreModels.length})`)}
                          </span>
                        </button>
                        {showMoreModels && (
                          <div className="space-y-0.5 mt-0.5">
                            {moreModels.map(renderModelRow)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (
                        customModelComposingRef.current ||
                        Date.now() - customModelCompositionEndAtRef.current < 50
                      ) {
                        return;
                      }
                      const trimmed = customModelDraft.trim();
                      if (!trimmed) return;
                      void updateActiveSessionConfig({ model: trimmed });
                      setCustomModelDraft("");
                      setModelMenuOpen(false);
                    }}
                    className="p-1.5 flex items-center gap-1 shrink-0"
                    style={{
                      background: "var(--cut-bg)",
                      borderTop: "1px solid var(--cut-border)",
                    }}
                  >
                    <input
                      type="text"
                      data-testid="custom-model-input"
                      value={customModelDraft}
                      onChange={(e) => setCustomModelDraft(e.target.value)}
                      onCompositionStart={() => {
                        customModelComposingRef.current = true;
                      }}
                      onCompositionEnd={() => {
                        customModelComposingRef.current = false;
                        customModelCompositionEndAtRef.current = Date.now();
                      }}
                      onKeyDown={(e) => {
                        if (
                          e.key === "Enter" &&
                          (customModelComposingRef.current ||
                            isImeComposing(e) ||
                            Date.now() - customModelCompositionEndAtRef.current < 50)
                        ) {
                          e.preventDefault();
                        }
                      }}
                      placeholder={l("输入自定义模型 ID…", "Custom model ID…")}
                      aria-label={l("自定义模型 ID", "Custom model ID")}
                      className="cut-input h-6 px-2 text-[10.5px] cut-mono flex-1 min-w-0"
                    />
                    <button
                      type="submit"
                      disabled={!customModelDraft.trim()}
                      className="cut-btn-secondary h-6 px-2 text-[10.5px] cut-mono disabled:opacity-40 whitespace-nowrap"
                    >
                      {l("使用", "Use")}
                    </button>
                  </form>
                </div>
              )}
            </div>
          );
        })()}

        {/* Thinking Effort */}
        <div
          className="cut-segmented inline-flex items-center h-6 gap-0.5 shrink-0"
          title={l("推理思考深度", "Thinking effort")}
        >
          <Lightning
            size={10}
            className="ml-0.5 shrink-0"
            style={{ color: "var(--cut-text-tertiary)" }}
          />
          {effortOptions.map((eff) => {
            const active = (activeSession?.thinkingEffort ?? "medium") === eff.id;
            return (
              <button
                key={eff.id}
                type="button"
                data-active={active ? "true" : "false"}
                onClick={() => void updateActiveSessionConfig({ thinkingEffort: eff.id })}
                className="cut-segmented-item h-[18px] px-1 text-[10px] whitespace-nowrap"
                style={{
                  color: active ? "var(--cut-heading)" : "var(--cut-text-tertiary)",
                  fontWeight: active ? 600 : 400,
                }}
              >
                {eff.label}
              </button>
            );
          })}
        </div>

        {/* Permission Mode */}
        {(() => {
          const currentPerm =
            permissionOptions.find((o) => o.id === (activeSession?.permissionMode ?? "auto")) ??
            permissionOptions[0]!;
          return (
            <div
              className="cut-select-wrap shrink-0 w-[66px]"
              title={`${l("权限模式", "Permission")}: ${currentPerm.fullLabel} — ${currentPerm.desc}`}
            >
              <ShieldCheck
                size={11}
                className="absolute left-1.5 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: "var(--cut-text-tertiary)" }}
              />
              <select
                aria-label={l("权限模式", "Permission mode")}
                value={activeSession?.permissionMode ?? "auto"}
                onChange={(e) =>
                  void updateActiveSessionConfig({
                    permissionMode: e.target.value as PermissionMode,
                  })
                }
                className="cut-input cut-select h-6 pl-[18px] w-full text-[10.5px] font-medium truncate"
              >
                {permissionOptions.map((opt) => (
                  <option key={opt.id} value={opt.id} title={`${opt.fullLabel} — ${opt.desc}`}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <CaretDown size={9} className="cut-select-caret" />
            </div>
          );
        })()}

        {/* Active Skills Popover */}
        <div ref={skillsRef} className="shrink-0">
          <button
            type="button"
            onClick={() => setSkillsOpen((v) => !v)}
            className="cut-btn-secondary h-6 px-1.5 text-[10.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
            style={
              activeSkills.length > 0
                ? {
                    background: "var(--cut-accent-purple-light)",
                    borderColor: "var(--cut-accent-purple-border)",
                    color: "var(--cut-accent-purple)",
                  }
                : undefined
            }
          >
            <Sparkle size={10} weight={activeSkills.length > 0 ? "fill" : "regular"} />
            <span>{l("技能", "Skills")}</span>
            {activeSkills.length > 0 ? `(${activeSkills.length})` : ""}
          </button>

          {skillsOpen && (
            <div className="cut-popover cut-agent-popover-right absolute right-0 top-full mt-1 z-50 w-[304px] max-w-[calc(100vw-24px)] max-h-[320px] overflow-y-auto cut-scroll rounded-xl p-1.5 space-y-0.5">
              <div className="px-2 py-1 flex items-center justify-between gap-2">
                <span
                  className="text-[10.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {l("Cut 技能库 (.agents/skills)", "Cut Skills (.agents/skills)")}
                </span>
                <button
                  type="button"
                  data-testid="manage-skills-btn"
                  onClick={() => {
                    setSkillsOpen(false);
                    setSkillStudioOpen(true);
                  }}
                  className="cut-btn-secondary h-5 px-1.5 text-[10px] cut-mono inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                  style={{ color: "var(--cut-accent-purple)" }}
                >
                  {l("管理 / + 新建", "Manage / + New")}
                </button>
              </div>
              {skills.length === 0 ? (
                <div
                  className="px-2 py-3 text-[11.5px]"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("暂未发现可用技能。", "No skills discovered.")}
                </div>
              ) : (
                skills.map((sk) => {
                  const enabled = activeSkills.includes(sk.name);
                  return (
                    <button
                      key={sk.name}
                      type="button"
                      onClick={() => toggleSkill(sk.name)}
                      className="w-full text-left px-2 py-1.5 rounded-md flex items-start gap-2 transition-colors hover:opacity-95"
                      style={{
                        background: enabled ? "var(--cut-surface2)" : "transparent",
                      }}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded mt-0.5 flex items-center justify-center shrink-0"
                        style={{
                          background: enabled ? "var(--cut-accent-purple)" : "var(--cut-bg)",
                          border: `1px solid ${
                            enabled ? "var(--cut-accent-purple)" : "var(--cut-border-light)"
                          }`,
                          color: "#ffffff",
                        }}
                      >
                        {enabled && <Check size={9} weight="bold" />}
                      </span>
                      <div className="min-w-0">
                        <div
                          className="text-[11.5px] font-medium cut-mono"
                          style={{ color: "var(--cut-heading)" }}
                        >
                          /{skillDisplayName(sk.name)}
                        </div>
                        <div
                          className="text-[10.5px] line-clamp-2 leading-snug"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {localizeSkillDescription(sk.name, sk.description, locale)}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 3: App Governance & Subtask Status Bar (scope="app") OR AI Tool Rehearsal Mode (scope="project") */}
      {isAppScope ? (
        <div
          data-testid="app-agent-status-bar"
          className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5"
          style={{ borderTop: "1px solid var(--cut-border)" }}
        >
          <span
            className="inline-flex items-center gap-1 text-[10.5px] cut-mono px-1.5 py-0.5 rounded"
            style={{
              background: "var(--cut-accent-green-light)",
              border: "1px solid var(--cut-accent-green-border)",
              color: "var(--cut-accent-green)",
            }}
            title={l(
              "应用级操作严格执行物理零删除，并记录回合级逆向快照支持一键回退",
              "Strictly Zero Physical Delete with per-turn undo journal",
            )}
          >
            <ShieldCheck size={11} weight="fill" className="shrink-0" />
            <span>{l("物理零删除 · 支持回合回退", "Zero Delete · Turn Undo")}</span>
          </span>

          {appActivity.runningSubtaskCount > 0 ? (
            <span
              data-testid="app-running-subtasks-pill"
              className="inline-flex items-center gap-1.5 text-[10.5px] cut-mono px-2 py-0.5 rounded"
              style={{
                background: appActivity.needsApproval
                  ? "var(--cut-accent-amber-light)"
                  : "var(--cut-accent-blue-light)",
                border: `1px solid ${
                  appActivity.needsApproval
                    ? "var(--cut-accent-amber-border)"
                    : "var(--cut-accent-blue-border)"
                }`,
                color: appActivity.needsApproval
                  ? "var(--cut-accent-amber)"
                  : "var(--cut-accent-blue)",
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                style={{
                  background: appActivity.needsApproval
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-accent-green)",
                }}
              />
              <span>
                {l(
                  `${appActivity.runningSubtaskCount} 个子项目并行制作中`,
                  `${appActivity.runningSubtaskCount} project(s) running`,
                )}
              </span>
            </span>
          ) : (
            <span
              className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text-tertiary)",
              }}
            >
              {l(`cut_app · ${APP_TOOL_NAMES.length} 项统筹工具`, `cut_app · ${APP_TOOL_NAMES.length} tools`)}
            </span>
          )}
        </div>
      ) : (
        <div
          data-rehearsal-controls="true"
        className="relative flex flex-wrap items-center justify-between gap-1.5 pt-1.5"
        style={{ borderTop: "1px solid var(--cut-border)" }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Cursor
            size={12}
            weight={rehearsalQueue.length > 0 ? "fill" : "regular"}
            className="shrink-0"
            style={{
              color:
                rehearsalQueue.length > 0
                  ? rehearsalMode === "approve"
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-accent-green)"
                  : "var(--cut-text-tertiary)",
            }}
          />
          <div
            role="radiogroup"
            aria-label={l("AI 工具预演模式", "AI tool rehearsal mode")}
            className="cut-segmented inline-flex items-center h-6 gap-0.5 shrink-0"
          >
            <button
              type="button"
              role="radio"
              aria-checked={rehearsalMode === "turbo"}
              data-rehearsal-mode-btn="turbo"
              onClick={() => setRehearsalMode("turbo")}
              className="cut-segmented-item h-[18px] px-2 text-[10.5px] cut-mono inline-flex items-center gap-1 whitespace-nowrap"
              title={l(
                "极速预演：先在画布显示半透明效果预览并按可控倒计时自动执行；随时按 D 或 Esc 快速拒绝",
                "Turbo Rehearsal: preview translucent ghost on canvas with controllable delay before auto-executing; press D or Esc to quickly decline",
              )}
              style={{
                background:
                  rehearsalMode === "turbo" ? "var(--cut-accent-green-light)" : "transparent",
                color:
                  rehearsalMode === "turbo"
                    ? "var(--cut-accent-green)"
                    : "var(--cut-text-tertiary)",
                fontWeight: rehearsalMode === "turbo" ? 600 : 400,
              }}
            >
              <Lightning size={10} weight={rehearsalMode === "turbo" ? "fill" : "regular"} />
              <span>{l("极速预演", "Turbo")}</span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={rehearsalMode === "approve"}
              data-rehearsal-mode-btn="approve"
              onClick={() => setRehearsalMode("approve")}
              className="cut-segmented-item h-[18px] px-2 text-[10.5px] cut-mono inline-flex items-center gap-1 whitespace-nowrap"
              title={l(
                "逐步审批：每次 AI 画布操作都会先暂停展示预览；按 A 接受执行，按 D 拒绝",
                "Approval Rehearsal: pause on every AI Studio operation preview; press A to accept or D to decline",
              )}
              style={{
                background:
                  rehearsalMode === "approve" ? "var(--cut-accent-amber-light)" : "transparent",
                color:
                  rehearsalMode === "approve"
                    ? "var(--cut-accent-amber)"
                    : "var(--cut-text-tertiary)",
                fontWeight: rehearsalMode === "approve" ? 600 : 400,
              }}
            >
              <Check size={10} weight="bold" />
              <span>{l("逐步审批", "Approve")}</span>
            </button>
          </div>
        </div>

        {/* Right side: Controllable Turbo Delay (seconds) OR Approval Keycap Legend */}
        {rehearsalMode === "turbo" ? (
          <div ref={delayRef} className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={turboDelaySec <= REHEARSAL_MIN_DELAY_SEC}
              onClick={() => stepTurboDelay(-0.5)}
              aria-label={l("减少极速预演延迟", "Decrease turbo rehearsal delay")}
              title={l("延迟减少 0.5 秒", "Decrease delay by 0.5s")}
              className="cut-btn-ghost h-6 w-5 inline-flex items-center justify-center disabled:opacity-35"
            >
              <Minus size={10} />
            </button>

            <button
              type="button"
              data-rehearsal-delay-trigger="true"
              onClick={() => setDelayPopoverOpen((v) => !v)}
              aria-label={l("极速预演延迟秒数", "Turbo rehearsal delay seconds")}
              title={l("调整极速预演在自动执行前的等待秒数", "Configure Turbo preview delay (seconds) before execution")}
              className="cut-btn-secondary h-6 px-1.5 text-[10.5px] cut-mono inline-flex items-center gap-1"
              style={{ color: "var(--cut-heading)" }}
            >
              <span>{turboDelaySec.toFixed(1)}s</span>
              <CaretDown size={9} style={{ color: "var(--cut-text-tertiary)" }} />
            </button>

            <button
              type="button"
              disabled={turboDelaySec >= REHEARSAL_MAX_DELAY_SEC}
              onClick={() => stepTurboDelay(0.5)}
              aria-label={l("增加极速预演延迟", "Increase turbo rehearsal delay")}
              title={l("延迟增加 0.5 秒", "Increase delay by 0.5s")}
              className="cut-btn-ghost h-6 w-5 inline-flex items-center justify-center disabled:opacity-35"
            >
              <Plus size={10} />
            </button>

            {delayPopoverOpen && (
              <div
                data-rehearsal-delay-popover="true"
                className="cut-popover cut-agent-popover-right absolute right-0 top-full mt-1 z-50 w-[244px] max-w-[calc(100vw-24px)] rounded-xl p-2.5 space-y-2.5"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium" style={{ color: "var(--cut-heading)" }}>
                    {l("极速预演等待时长", "Turbo Preview Delay")}
                  </span>
                  <span
                    className="cut-mono font-semibold"
                    style={{ color: "var(--cut-accent-green)" }}
                  >
                    {turboDelaySec.toFixed(1)}s
                  </span>
                </div>

                <input
                  type="range"
                  aria-label={l("极速预演延迟滑块", "Turbo preview delay slider")}
                  min={REHEARSAL_MIN_DELAY_SEC}
                  max={REHEARSAL_MAX_DELAY_SEC}
                  step={0.5}
                  value={turboDelaySec}
                  onChange={(e) => setTurboDelaySec(Number.parseFloat(e.target.value))}
                  className="w-full accent-emerald-500 cursor-pointer"
                />

                <div className="flex items-center gap-1">
                  {REHEARSAL_DELAY_PRESETS.map((preset) => {
                    const active = Math.abs(turboDelaySec - preset) < 0.05;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          setTurboDelaySec(preset);
                          setDelayPopoverOpen(false);
                        }}
                        className="flex-1 h-6 rounded text-[10px] cut-mono transition-colors"
                        style={{
                          background: active
                            ? "var(--cut-accent-green-light)"
                            : "var(--cut-surface2)",
                          border: `1px solid ${
                            active ? "var(--cut-accent-green-border)" : "var(--cut-border)"
                          }`,
                          color: active ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        {preset}s
                      </button>
                    );
                  })}
                </div>

                <p className="text-[10px] leading-snug" style={{ color: "var(--cut-text-tertiary)" }}>
                  {isZh ? (
                    <>
                      执行前在画布显示半透明预演。随时按 <kbd className="cut-kbd">D</kbd> 或{" "}
                      <kbd className="cut-kbd">Esc</kbd> 快速拒绝，按 <kbd className="cut-kbd">A</kbd>{" "}
                      立即应用。
                    </>
                  ) : (
                    <>
                      Shows a translucent canvas preview before applying. Press{" "}
                      <kbd className="cut-kbd">D</kbd> or <kbd className="cut-kbd">Esc</kbd> anytime
                      to quickly decline, or <kbd className="cut-kbd">A</kbd> to apply immediately.
                    </>
                  )}
                </p>
              </div>
            )}
          </div>
        ) : (
          <div
            className="inline-flex items-center gap-1.5 text-[10px] cut-mono shrink-0 whitespace-nowrap"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <span className="inline-flex items-center gap-1">
              <kbd className="cut-kbd">A</kbd>
              <span>{l("接受", "Accept")}</span>
            </span>
            <span style={{ color: "var(--cut-text-tertiary)" }}>·</span>
            <span className="inline-flex items-center gap-1">
              <kbd className="cut-kbd">D</kbd>
              <span>{l("拒绝", "Decline")}</span>
            </span>
          </div>
        )}
        </div>
      )}
    </div>
  );
}
