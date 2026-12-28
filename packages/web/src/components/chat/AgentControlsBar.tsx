import { useEffect, useRef, useState } from "react";
import type { AgentProviderId, PermissionMode, ThinkingEffort } from "@cut/shared";
import {
  AppWindow,
  ArrowSquareOut,
  CaretDown,
  Check,
  Cursor,
  Lightning,
  Minus,
  Plus,
  ShieldCheck,
  Sparkle,
  TerminalWindow,
} from "@phosphor-icons/react";
import { useProjectStore } from "../../stores/projectStore";
import {
  REHEARSAL_DELAY_PRESETS,
  REHEARSAL_MAX_DELAY_SEC,
  REHEARSAL_MIN_DELAY_SEC,
  useRehearsalStore,
} from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";

const EFFORT_OPTIONS: Array<{ id: ThinkingEffort; label: string }> = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Med" },
  { id: "high", label: "High" },
];

const PERMISSION_OPTIONS: Array<{ id: PermissionMode; label: string; desc: string }> = [
  { id: "auto", label: "Auto", desc: "Project edits & studio MCP auto-approved" },
  { id: "ask", label: "Ask", desc: "Prompt inline before sensitive actions" },
  { id: "full_access", label: "Full Access", desc: "Unrestricted host execution" },
];

function conciseProviderLabel(id: AgentProviderId | undefined, fallback?: string): string {
  switch (id) {
    case "sandbox":
      return "Sandbox";
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    default:
      return fallback ?? "Sandbox";
  }
}

export interface AgentControlsBarProps {
  floating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

export function AgentControlsBar({
  floating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: AgentControlsBarProps = {}) {
  const {
    agents,
    sessions,
    activeSessionId,
    selectSession,
    createNewSession,
    updateActiveSessionConfig,
  } = useSessionStore();
  const { skills } = useProjectStore();
  const { setTerminalOpen, setSkillStudioOpen } = useUiStore();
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
  const [delayPopoverOpen, setDelayPopoverOpen] = useState(false);
  const skillsRef = useRef<HTMLDivElement | null>(null);
  const providerRef = useRef<HTMLDivElement | null>(null);
  const delayRef = useRef<HTMLDivElement | null>(null);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activeAgent =
    agents.find((a) => a.id === activeSession?.agentId) ??
    agents.find((a) => a.id === "sandbox") ??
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
      if (delayRef.current && !delayRef.current.contains(e.target as Node)) {
        setDelayPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, []);

  useEffect(() => {
    if (rehearsalMode !== "turbo" && delayPopoverOpen) {
      setDelayPopoverOpen(false);
    }
  }, [rehearsalMode, delayPopoverOpen]);

  useEffect(() => {
    if (!delayPopoverOpen || rehearsalMode !== "turbo") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== "Escape") return;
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
      className="px-3 py-2 space-y-2 shrink-0"
      style={{
        background: "var(--cut-surface)",
        borderBottom: "1px solid var(--cut-border)",
      }}
    >
      {/* Row 1: Session selector + New session + Provider dropdown */}
      <div className="flex items-center gap-1.5">
        <select
          aria-label="Chat session"
          value={activeSessionId ?? ""}
          onChange={(e) => {
            if (e.target.value) void selectSession(e.target.value);
          }}
          className="cut-input h-7 px-2 text-[11.5px] flex-1 min-w-0 truncate"
        >
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={() => void createNewSession()}
          title="New chat session"
          aria-label="New chat session"
          className="cut-btn-secondary h-7 w-7 inline-flex items-center justify-center shrink-0"
        >
          <Plus size={13} />
        </button>

        {!floating && !standalone && onFloat && (
          <button
            type="button"
            onClick={onFloat}
            title="Detach as floating window"
            aria-label="Float Agent panel"
            className="cut-btn-ghost h-7 w-6 hidden lg:inline-flex items-center justify-center shrink-0"
          >
            <AppWindow size={13} />
          </button>
        )}
        {!floating && !standalone && onPopOut && (
          <button
            type="button"
            onClick={onPopOut}
            title="Pop out to separate window"
            aria-label="Pop out Agent panel"
            className="cut-btn-ghost h-7 w-6 hidden lg:inline-flex items-center justify-center shrink-0"
          >
            <ArrowSquareOut size={13} />
          </button>
        )}

        {/* Provider Popover */}
        <div ref={providerRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setProviderMenuOpen((v) => !v)}
            className="cut-btn-secondary h-7 px-2 text-[11.5px] inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap"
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
            <span>{conciseProviderLabel(activeAgent?.id, activeAgent?.name)}</span>
            <CaretDown size={11} />
          </button>

          {providerMenuOpen && (
            <div
              className="absolute right-0 top-8 z-50 w-[290px] rounded-lg p-1.5 space-y-1"
              style={{
                background: "var(--cut-surface)",
                border: "1px solid var(--cut-border-light)",
                boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
              }}
            >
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
                            {ag.name}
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
                          {ag.authDetail}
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
                          setTerminalOpen(true);
                        }}
                        className="mt-1.5 w-full cut-btn-secondary h-6 px-2 text-[10.5px] inline-flex items-center justify-center gap-1"
                      >
                        <TerminalWindow size={11} />
                        {ag.installed ? "Open Terminal to Login" : "Open Terminal"}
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
          <span className="truncate">{activeAgent.name} needs authentication</span>
          <button
            type="button"
            onClick={() => setTerminalOpen(true)}
            className="inline-flex items-center gap-1 font-medium underline underline-offset-2 shrink-0"
          >
            <TerminalWindow size={11} />
            Login in Terminal
          </button>
        </div>
      )}

      {/* Row 2: Model · Thinking Effort · Permission Mode · Skills */}
      <div className="flex flex-wrap items-center gap-1.5">
        {/* Model */}
        <select
          aria-label="Model"
          value={activeSession?.model ?? "default"}
          onChange={(e) => void updateActiveSessionConfig({ model: e.target.value })}
          className="cut-input h-6 px-1.5 text-[11px] cut-mono max-w-[130px] truncate"
        >
          {(activeAgent?.models ?? [{ id: "default", label: "Default" }]).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>

        {/* Thinking Effort */}
        <div
          className="inline-flex items-center h-6 rounded px-0.5 gap-0.5"
          title="Thinking effort"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
          }}
        >
          <Lightning
            size={11}
            className="ml-1"
            style={{ color: "var(--cut-text-tertiary)" }}
          />
          {EFFORT_OPTIONS.map((eff) => {
            const active = (activeSession?.thinkingEffort ?? "medium") === eff.id;
            return (
              <button
                key={eff.id}
                type="button"
                onClick={() => void updateActiveSessionConfig({ thinkingEffort: eff.id })}
                className="h-5 px-1.5 rounded text-[10.5px] cut-mono transition-colors"
                style={{
                  background: active ? "var(--cut-surface2)" : "transparent",
                  color: active ? "var(--cut-heading)" : "var(--cut-text-tertiary)",
                }}
              >
                {eff.label}
              </button>
            );
          })}
        </div>

        {/* Permission Mode */}
        <div className="inline-flex items-center gap-1">
          <ShieldCheck size={12} style={{ color: "var(--cut-text-tertiary)" }} />
          <select
            aria-label="Permission mode"
            value={activeSession?.permissionMode ?? "auto"}
            onChange={(e) =>
              void updateActiveSessionConfig({
                permissionMode: e.target.value as PermissionMode,
              })
            }
            className="cut-input h-6 px-1.5 text-[11px] cut-mono"
          >
            {PERMISSION_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id} title={opt.desc}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Active Skills Popover */}
        <div ref={skillsRef} className="relative ml-auto">
          <button
            type="button"
            onClick={() => setSkillsOpen((v) => !v)}
            className="cut-btn-secondary h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1"
            style={
              activeSkills.length > 0
                ? {
                    borderColor: "var(--cut-accent-purple-border)",
                    color: "var(--cut-accent-purple)",
                  }
                : undefined
            }
          >
            <Sparkle size={11} />
            Skills{activeSkills.length > 0 ? ` (${activeSkills.length})` : ""}
          </button>

          {skillsOpen && (
            <div
              className="absolute right-0 top-7 z-50 w-[300px] max-h-[320px] overflow-y-auto cut-scroll rounded-lg p-1.5 space-y-0.5"
              style={{
                background: "var(--cut-surface)",
                border: "1px solid var(--cut-border-light)",
                boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
              }}
            >
              <div className="px-2 py-1 flex items-center justify-between gap-2">
                <span
                  className="text-[10.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  Cut Skills (.agents/skills)
                </span>
                <button
                  type="button"
                  data-testid="manage-skills-btn"
                  onClick={() => {
                    setSkillsOpen(false);
                    setSkillStudioOpen(true);
                  }}
                  className="cut-btn-secondary h-5 px-1.5 text-[10px] cut-mono inline-flex items-center gap-1 shrink-0"
                  style={{ color: "var(--cut-accent-purple)" }}
                >
                  Manage / + New
                </button>
              </div>
              {skills.length === 0 ? (
                <div
                  className="px-2 py-3 text-[11.5px]"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  No skills discovered.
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
                          /{sk.name}
                        </div>
                        <div
                          className="text-[10.5px] line-clamp-2 leading-snug"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {sk.description}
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

      {/* Row 3: AI Tool Calling Rehearsal Mode (Turbo countdown vs Approval step-by-step) */}
      <div
        data-rehearsal-controls="true"
        className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5"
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
            aria-label="AI tool rehearsal mode"
            className="inline-flex items-center h-6 rounded-md p-0.5 gap-0.5 shrink-0"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <button
              type="button"
              role="radio"
              aria-checked={rehearsalMode === "turbo"}
              data-rehearsal-mode-btn="turbo"
              onClick={() => setRehearsalMode("turbo")}
              className="h-5 px-2 rounded text-[10.5px] cut-mono inline-flex items-center gap-1 transition-colors"
              title="Turbo Rehearsal: preview translucent ghost on canvas with controllable delay before auto-executing; press D or Esc to quickly decline"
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
              <span>Turbo</span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={rehearsalMode === "approve"}
              data-rehearsal-mode-btn="approve"
              onClick={() => setRehearsalMode("approve")}
              className="h-5 px-2 rounded text-[10.5px] cut-mono inline-flex items-center gap-1 transition-colors"
              title="Approval Rehearsal: pause on every AI Studio operation preview; press A to accept or D to decline"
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
              <span>Approve</span>
            </button>
          </div>
        </div>

        {/* Right side: Controllable Turbo Delay (seconds) OR Approval Keycap Legend */}
        {rehearsalMode === "turbo" ? (
          <div ref={delayRef} className="relative flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              disabled={turboDelaySec <= REHEARSAL_MIN_DELAY_SEC}
              onClick={() => stepTurboDelay(-0.5)}
              aria-label="Decrease turbo rehearsal delay"
              title="Decrease delay by 0.5s"
              className="cut-btn-ghost h-6 w-5 inline-flex items-center justify-center disabled:opacity-35"
            >
              <Minus size={10} />
            </button>

            <button
              type="button"
              data-rehearsal-delay-trigger="true"
              onClick={() => setDelayPopoverOpen((v) => !v)}
              aria-label="Turbo rehearsal delay seconds"
              title="Configure Turbo preview delay (seconds) before execution"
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
              aria-label="Increase turbo rehearsal delay"
              title="Increase delay by 0.5s"
              className="cut-btn-ghost h-6 w-5 inline-flex items-center justify-center disabled:opacity-35"
            >
              <Plus size={10} />
            </button>

            {delayPopoverOpen && (
              <div
                data-rehearsal-delay-popover="true"
                className="absolute right-0 top-7 z-50 w-[238px] rounded-lg p-2.5 space-y-2.5"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border-light)",
                  boxShadow: "0 12px 32px rgba(0, 0, 0, 0.48)",
                }}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium" style={{ color: "var(--cut-heading)" }}>
                    Turbo Preview Delay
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
                  aria-label="Turbo preview delay slider"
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
                  Shows a translucent canvas preview before applying. Press{" "}
                  <kbd className="cut-kbd">D</kbd> or <kbd className="cut-kbd">Esc</kbd> anytime to
                  quickly decline, or <kbd className="cut-kbd">A</kbd> to apply immediately.
                </p>
              </div>
            )}
          </div>
        ) : (
          <div
            className="inline-flex items-center gap-1.5 text-[10px] cut-mono shrink-0"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <span className="inline-flex items-center gap-1">
              <kbd className="cut-kbd">A</kbd>
              <span>Accept</span>
            </span>
            <span style={{ color: "var(--cut-text-tertiary)" }}>·</span>
            <span className="inline-flex items-center gap-1">
              <kbd className="cut-kbd">D</kbd>
              <span>Decline</span>
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
