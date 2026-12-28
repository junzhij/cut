import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentStreamEvent,
  AgentTurn,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
} from "@cut/shared";
import {
  ArrowCounterClockwise,
  Brain,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  Clock,
  Cursor,
  GitDiff,
  Lightning,
  Pause,
  Play,
  Prohibit,
  ShieldWarning,
  Sparkle,
  SpinnerGap,
  Terminal,
  WarningCircle,
  Wrench,
  X,
  XCircle,
} from "@phosphor-icons/react";
import {
  CHAT_STARTERS_EN,
  CHAT_STARTERS_ZH,
  localizePermissionDecision,
  localizePermissionDescription,
  localizeServerError,
  localizeTurnStatus,
  useI18n,
} from "../../lib/i18n";
import {
  localizeRehearsalChipLabel,
  localizeRehearsalTargetLabel,
  localizeRehearsalVerb,
} from "../../lib/rehearsalDescriptor";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { MarkdownView } from "./MarkdownView";

interface ToolCallItem {
  key: string;
  name: string;
  args?: unknown;
  status: "running" | "done" | "error" | "declined";
  output?: unknown;
  durationMs?: number;
}

function isDeclinedPayload(output: unknown): boolean {
  if (!output) return false;
  if (typeof output === "string") {
    const trimmed = output.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return isDeclinedPayload(JSON.parse(trimmed));
      } catch {
        // fall through to marker check
      }
    }
    return (
      trimmed.includes('"declined":true') ||
      trimmed.includes('"kind":"declined"') ||
      /declined by user during rehearsal/i.test(trimmed)
    );
  }
  if (Array.isArray(output)) {
    return output.some((item) => isDeclinedPayload(item));
  }
  if (typeof output === "object") {
    const rec = output as Record<string, unknown>;
    if (rec.declined === true || rec.kind === "declined") return true;
    if (typeof rec.text === "string" && isDeclinedPayload(rec.text)) return true;
    if (rec.content !== undefined && isDeclinedPayload(rec.content)) return true;
    if (rec.result !== undefined && isDeclinedPayload(rec.result)) return true;
  }
  return false;
}

interface TurnRenderData {
  thinking: string;
  text: string;
  toolCalls: ToolCallItem[];
  permissions: PermissionRequestPayload[];
}

function buildTurnData(
  turn: AgentTurn,
  allEvents: AgentStreamEvent[],
  globalPermissions: PermissionRequestPayload[],
): TurnRenderData {
  const turnEvents = allEvents.filter((ev) => {
    if (ev.turnId) return ev.turnId === turn.id;
    return ev.seq >= turn.seqStart && (turn.seqEnd == null || ev.seq <= turn.seqEnd);
  });

  let thinking = "";
  let text = "";
  const toolCalls: ToolCallItem[] = [];
  const toolMap = new Map<string, ToolCallItem>();
  const permMap = new Map<string, PermissionRequestPayload>();

  for (const ev of turnEvents) {
    if (ev.type === "thinking_delta") {
      const delta = typeof ev.payload.delta === "string"
        ? ev.payload.delta
        : typeof ev.payload.text === "string"
          ? ev.payload.text
          : "";
      thinking += delta;
    } else if (ev.type === "text_delta") {
      const delta = typeof ev.payload.delta === "string"
        ? ev.payload.delta
        : typeof ev.payload.text === "string"
          ? ev.payload.text
          : "";
      text += delta;
    } else if (ev.type === "tool_call_start") {
      const key = String(
        ev.payload.toolCallId ?? ev.payload.callId ?? ev.payload.id ?? `seq-${ev.seq}`,
      );
      const name = String(ev.payload.toolName ?? ev.payload.name ?? "tool");
      const item: ToolCallItem = {
        key,
        name,
        args: ev.payload.args ?? ev.payload.input,
        status: "running",
      };
      toolMap.set(key, item);
      toolCalls.push(item);
    } else if (ev.type === "tool_call_result") {
      const key = String(
        ev.payload.toolCallId ?? ev.payload.callId ?? ev.payload.id ?? "",
      );
      const name = String(ev.payload.toolName ?? ev.payload.name ?? "tool");
      const ok = ev.payload.ok !== false && !ev.payload.isError;
      const output = ev.payload.result ?? ev.payload.output ?? ev.payload.error;
      const declined = !ok && isDeclinedPayload(output);
      const resolvedStatus: ToolCallItem["status"] = ok
        ? "done"
        : declined
          ? "declined"
          : "error";
      const existing =
        (key && toolMap.get(key)) ||
        [...toolCalls].reverse().find((t) => t.name === name && t.status === "running");
      if (existing) {
        existing.status = resolvedStatus;
        existing.output = output;
        existing.durationMs =
          typeof ev.payload.durationMs === "number" ? ev.payload.durationMs : undefined;
      } else {
        toolCalls.push({
          key: key || `res-${ev.seq}`,
          name,
          status: resolvedStatus,
          output,
          durationMs:
            typeof ev.payload.durationMs === "number" ? ev.payload.durationMs : undefined,
        });
      }
    } else if (ev.type === "permission_request") {
      const reqId = String(ev.payload.requestId ?? "");
      if (reqId) {
        permMap.set(reqId, {
          requestId: reqId,
          turnId: turn.id,
          toolName: String(ev.payload.toolName ?? "tool"),
          command: typeof ev.payload.command === "string" ? ev.payload.command : undefined,
          filePath: typeof ev.payload.filePath === "string" ? ev.payload.filePath : undefined,
          description: typeof ev.payload.description === "string" ? ev.payload.description : "",
          riskLevel: ev.payload.riskLevel === "high" ? "high" : "medium",
          status: "pending",
        });
      }
    } else if (ev.type === "permission_resolved") {
      const reqId = String(ev.payload.requestId ?? "");
      const existing = permMap.get(reqId);
      if (existing && ev.payload.decision) {
        existing.status = ev.payload.decision as PermissionDecision;
      }
    }
  }

  // Merge authoritative globalPermissions (in case resolved via REST before stream catches up)
  for (const gp of globalPermissions) {
    if (gp.turnId === turn.id) {
      permMap.set(gp.requestId, gp);
    }
  }

  return {
    thinking,
    text,
    toolCalls,
    permissions: Array.from(permMap.values()),
  };
}

function ToolCallCapsule({ item }: { item: ToolCallItem }) {
  const { l } = useI18n();
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      className="rounded-md overflow-hidden"
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border)",
      }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          {item.status === "running" ? (
            <SpinnerGap
              size={12}
              className="animate-spin shrink-0"
              style={{ color: "var(--cut-accent-blue)" }}
            />
          ) : item.status === "declined" ? (
            <Prohibit
              size={12}
              weight="bold"
              className="shrink-0"
              style={{ color: "var(--cut-accent-amber)" }}
            />
          ) : item.status === "error" ? (
            <XCircle
              size={12}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-red)" }}
            />
          ) : (
            <CheckCircle
              size={12}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-green)" }}
            />
          )}
          <Wrench size={11} style={{ color: "var(--cut-text-tertiary)" }} className="shrink-0" />
          <span
            className="text-[11.5px] cut-mono font-medium truncate"
            style={{ color: "var(--cut-heading)" }}
          >
            {item.name}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {item.status === "declined" && (
            <span
              className="text-[9.5px] cut-mono uppercase px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
                color: "var(--cut-accent-amber)",
              }}
            >
              {l("已拒绝", "declined")}
            </span>
          )}
          {typeof item.durationMs === "number" && (
            <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
              {item.durationMs}ms
            </span>
          )}
          {expanded ? <CaretDown size={11} /> : <CaretRight size={11} />}
        </div>
      </button>

      {expanded && (
        <div
          className="px-2.5 py-2 text-[11px] cut-mono space-y-1.5 overflow-x-auto"
          style={{
            borderTop: "1px solid var(--cut-border)",
            color: "var(--cut-text-secondary)",
          }}
        >
          {item.args !== undefined && (
            <div>
              <div className="text-[10px] uppercase mb-0.5" style={{ color: "var(--cut-text-tertiary)" }}>
                {l("输入参数", "Input")}
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all">
                {typeof item.args === "string" ? item.args : JSON.stringify(item.args, null, 2)}
              </pre>
            </div>
          )}
          {item.output !== undefined && (
            <div>
              <div className="text-[10px] uppercase mb-0.5" style={{ color: "var(--cut-text-tertiary)" }}>
                {l("返回结果", "Output")}
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all max-h-[160px] overflow-y-auto cut-scroll">
                {typeof item.output === "string"
                  ? item.output
                  : JSON.stringify(item.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PermissionApprovalCard({
  req,
  onResolve,
}: {
  req: PermissionRequestPayload;
  onResolve: (decision: PermissionDecision) => void;
}) {
  const { locale, l } = useI18n();
  const isPending = req.status === "pending";
  const isHigh = req.riskLevel === "high";

  return (
    <div
      className="rounded-lg p-3 space-y-2.5"
      style={{
        background: isPending ? "var(--cut-surface2)" : "var(--cut-bg)",
        border: `1px solid ${
          isPending
            ? isHigh
              ? "var(--cut-accent-red-border)"
              : "var(--cut-accent-amber-border)"
            : "var(--cut-border)"
        }`,
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldWarning
            size={15}
            weight="fill"
            style={{
              color: isHigh ? "var(--cut-accent-red)" : "var(--cut-accent-amber)",
            }}
          />
          <span className="text-[12px] font-semibold" style={{ color: "var(--cut-heading)" }}>
            {l("需要权限审批", "Permission Required")} · <span className="cut-mono">{req.toolName}</span>
          </span>
        </div>

        <span
          className="text-[10px] cut-mono px-1.5 py-0.5 rounded uppercase shrink-0"
          style={{
            background: isPending
              ? isHigh
                ? "var(--cut-accent-red-light)"
                : "var(--cut-accent-amber-light)"
              : "var(--cut-surface2)",
            color: isPending
              ? isHigh
                ? "var(--cut-accent-red)"
                : "var(--cut-accent-amber)"
              : "var(--cut-text-secondary)",
          }}
        >
          {isPending
            ? isHigh
              ? l("高风险", "high risk")
              : l("中风险", "medium risk")
            : localizePermissionDecision(req.status, locale)}
        </span>
      </div>

      <p className="text-[12px]" style={{ color: "var(--cut-text)" }}>
        {localizePermissionDescription(req.description, locale)}
      </p>

      {(req.command || req.filePath) && (
        <div
          className="px-2.5 py-1.5 rounded text-[11px] cut-mono break-all flex items-center gap-1.5"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
            color: "var(--cut-text-secondary)",
          }}
        >
          <Terminal size={12} className="shrink-0" />
          <span>{req.command || req.filePath}</span>
        </div>
      )}

      {isPending && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onResolve("allow_once")}
            className="cut-btn-primary h-7 px-2.5 text-[11.5px]"
          >
            {l("允许本次", "Allow Once")}
          </button>
          <button
            type="button"
            onClick={() => onResolve("allow_session")}
            className="cut-btn-secondary h-7 px-2.5 text-[11.5px]"
          >
            {l("本会话允许", "Allow for Session")}
          </button>
          <button
            type="button"
            onClick={() => onResolve("deny")}
            className="h-7 px-2.5 rounded-md text-[11.5px] font-medium"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            {l("拒绝", "Deny")}
          </button>
        </div>
      )}
    </div>
  );
}

function AttachedEditPreview({ edit, index }: { edit: PendingVideoEdit; index: number }) {
  const { l } = useI18n();
  const kindLabel =
    edit.kind === "select"
      ? l("元素", "select")
      : edit.kind === "draw"
        ? l("涂鸦", "draw")
        : edit.kind === "comment"
          ? l("批注", "comment")
          : edit.kind === "timeline_range"
            ? l("时间段", "timeline_range")
            : l("脚本剪辑", "script_edit");
  return (
    <div
      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px]"
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border)",
      }}
    >
      {edit.annotationImageUrl && (
        <img
          src={edit.annotationImageUrl}
          alt={l(`画面批注 ${index + 1}`, `Annotation ${index + 1}`)}
          className="w-10 h-7 rounded object-cover shrink-0"
          style={{ border: "1px solid var(--cut-border)" }}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="cut-mono font-medium" style={{ color: "var(--cut-accent-green)" }}>
            #{index + 1} {kindLabel}
          </span>
          <span className="cut-mono text-[10px]" style={{ color: "var(--cut-text-tertiary)" }}>
            @ {edit.time.toFixed(2)}s
            {edit.kind === "timeline_range" && typeof edit.endTime === "number"
              ? `–${edit.endTime.toFixed(2)}s`
              : ""}
          </span>
          {edit.element && (
            <span className="cut-mono truncate" style={{ color: "var(--cut-text-secondary)" }}>
              &lt;{edit.element.tagName}&gt; {edit.element.label}
            </span>
          )}
        </div>
        {edit.note && (
          <div className="truncate mt-0.5" style={{ color: "var(--cut-text)" }}>
            {edit.note}
          </div>
        )}
      </div>
    </div>
  );
}

function InlineRehearsalCard() {
  const { locale, l } = useI18n();
  const {
    mode,
    queue,
    remoteQueuedCount,
    paused,
    remainingMs,
    totalDelayMs,
    acceptActive,
    declineActive,
    togglePause,
  } = useRehearsalStore();
  const active = queue[0];
  if (!active) return null;

  const isApplying = active.status === "applying";
  const queuedCount = Math.max(0, queue.length - 1, remoteQueuedCount);
  const ratio =
    mode === "turbo" && totalDelayMs > 0
      ? Math.max(0, Math.min(1, remainingMs / totalDelayMs))
      : 1;
  const countdownSec = (Math.max(0, remainingMs) / 1000).toFixed(1);
  const localizedVerb = localizeRehearsalVerb(active.descriptor.toolName, active.descriptor.verb, locale);

  return (
    <div
      data-thread-rehearsal-card="true"
      className="rounded-lg overflow-hidden"
      style={{
        background: "var(--cut-surface2)",
        border: `1px solid ${
          isApplying
            ? "var(--cut-accent-green-border)"
            : mode === "approve"
              ? "var(--cut-accent-amber-border)"
              : "var(--cut-accent-blue-border)"
        }`,
      }}
    >
      <div className="px-2.5 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {mode === "turbo" ? (
              <Lightning
                size={12}
                weight="fill"
                className="shrink-0"
                style={{ color: "var(--cut-accent-green)" }}
              />
            ) : (
              <Cursor
                size={12}
                weight="fill"
                className="shrink-0"
                style={{ color: "var(--cut-accent-amber)" }}
              />
            )}
            <span
              className="text-[11px] font-semibold truncate"
              style={{ color: "var(--cut-heading)" }}
            >
              {localizedVerb}
            </span>
            <span
              className="text-[10px] cut-mono truncate"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              {localizeRehearsalTargetLabel(active.descriptor.targetLabel, locale)}
            </span>
            {queuedCount > 0 && (
              <span
                className="text-[9.5px] cut-mono px-1 py-0.5 rounded shrink-0"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
                title={l(`队列中还有 ${queuedCount} 项操作等待预演`, `${queuedCount} more operation(s) queued`)}
              >
                +{queuedCount}
              </span>
            )}
          </div>

          <span
            className="text-[9.5px] cut-mono uppercase px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
            style={{
              background:
                !isApplying && (mode === "approve" || paused)
                  ? "var(--cut-accent-amber-light)"
                  : "var(--cut-accent-green-light)",
              color:
                !isApplying && (mode === "approve" || paused)
                  ? "var(--cut-accent-amber)"
                  : "var(--cut-accent-green)",
            }}
          >
            {isApplying
              ? l("应用中…", "Applying…")
              : mode === "approve"
                ? l("等待按 A 确认", "Awaiting A")
                : paused
                  ? l(`已暂停 ${countdownSec}s`, `Paused ${countdownSec}s`)
                  : l(`极速 ${countdownSec}s`, `Turbo ${countdownSec}s`)}
          </span>
        </div>

        {active.descriptor.chips.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {active.descriptor.chips.slice(0, 4).map((chip, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 text-[10px] cut-mono px-1.5 py-0.5 rounded"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                <span style={{ color: "var(--cut-text-tertiary)" }}>
                  {localizeRehearsalChipLabel(chip.label, locale)}
                </span>
                {chip.swatch && (
                  <span
                    className="w-2.5 h-2.5 rounded-full inline-block border border-white/30"
                    style={{ background: chip.swatch }}
                  />
                )}
                {chip.after && <span style={{ color: "var(--cut-heading)" }}>{chip.after}</span>}
              </span>
            ))}
          </div>
        )}

        {!isApplying && (
          <div className="flex flex-wrap items-center gap-1.5">
            {mode === "turbo" && (
              <button
                type="button"
                data-thread-rehearsal-pause="true"
                data-paused={paused ? "true" : "false"}
                onClick={() => togglePause()}
                title={paused ? l("恢复倒计时 (P)", "Resume countdown (P)") : l("暂停倒计时 (P)", "Pause countdown (P)")}
                aria-label={paused ? l("恢复极速倒计时", "Resume turbo countdown") : l("暂停极速倒计时", "Pause turbo countdown")}
                className="cut-rehearsal-pause-btn h-6 px-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition-colors"
              >
                {paused ? <Play size={11} weight="fill" /> : <Pause size={11} weight="fill" />}
                <kbd className={paused ? "cut-kbd-amber" : "cut-kbd"}>P</kbd>
              </button>
            )}
            <button
              type="button"
              data-thread-rehearsal-accept="true"
              onClick={() => acceptActive()}
              className="cut-rehearsal-accept-btn h-6 px-2.5 rounded text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity hover:opacity-90"
            >
              <Check size={11} weight="bold" />
              <span>{mode === "turbo" ? l("立即应用", "Apply Now") : l("接受", "Accept")}</span>
              <kbd className="cut-kbd-accept">A</kbd>
            </button>
            <button
              type="button"
              data-thread-rehearsal-decline="true"
              onClick={() => declineActive()}
              className="cut-rehearsal-decline-btn h-6 px-2.5 rounded text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity hover:opacity-90"
            >
              <X size={11} weight="bold" />
              <span>{l("拒绝", "Decline")}</span>
              <kbd className="cut-kbd-decline">D</kbd>
            </button>
          </div>
        )}
      </div>

      {/* Synchronized countdown bar */}
      <div className="h-[2px] w-full" style={{ background: "var(--cut-border)" }}>
        {mode === "turbo" && !isApplying ? (
          <div
            className="h-full"
            style={{
              width: `${(ratio * 100).toFixed(1)}%`,
              background: paused ? "var(--cut-accent-amber)" : "var(--cut-accent-green)",
              transition: paused ? "none" : "width 60ms linear",
            }}
          />
        ) : (
          <div
            className={`h-full w-full ${isApplying ? "" : "cut-rehearsal-shimmer"}`}
            style={{
              background: isApplying ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
            }}
          />
        )}
      </div>
    </div>
  );
}

function TurnItem({
  turn,
  events,
  pendingPermissions,
  showInlineRehearsal,
  onUndo,
  onResolvePermission,
}: {
  turn: AgentTurn;
  events: AgentStreamEvent[];
  pendingPermissions: PermissionRequestPayload[];
  showInlineRehearsal: boolean;
  onUndo: (turnId: string) => void;
  onResolvePermission: (requestId: string, decision: PermissionDecision) => void;
}) {
  const { locale, isZh, l } = useI18n();
  const data = useMemo(
    () => buildTurnData(turn, events, pendingPermissions),
    [turn, events, pendingPermissions],
  );
  const [thinkingOpen, setThinkingOpen] = useState(turn.status === "running");
  const [diffOpen, setDiffOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const isRunning = turn.status === "running";
  const isRolledBack = turn.status === "rolled_back";
  const canUndo = !isRunning && !isRolledBack && Boolean(turn.preSnapshotOid);

  return (
    <div className="space-y-2.5">
      {/* User Prompt Card */}
      <div
        className="rounded-lg p-3 space-y-2"
        style={{
          background: "var(--cut-surface2)",
          border: "1px solid var(--cut-border)",
        }}
      >
        {turn.mentions.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {turn.mentions.map((m) => (
              <span
                key={m.id}
                className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-accent-blue)",
                }}
              >
                {m.trigger}
                {m.label}
              </span>
            ))}
          </div>
        )}

        <div className="text-[13px] whitespace-pre-wrap leading-relaxed" style={{ color: "var(--cut-heading)" }}>
          {turn.prompt || l("（已提交待处理的视频编辑指令）", "(Applied pending video edits)")}
        </div>

        {turn.pendingEdits.length > 0 && (
          <div className="space-y-1 pt-1">
            {turn.pendingEdits.map((ed, idx) => (
              <AttachedEditPreview key={ed.id || idx} edit={ed} index={idx} />
            ))}
          </div>
        )}
      </div>

      {/* Assistant Output */}
      <div className="pl-1 space-y-2">
        {/* Thinking block */}
        {data.thinking && (
          <div
            className="rounded-md overflow-hidden"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <button
              type="button"
              onClick={() => setThinkingOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px]"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5 cut-mono">
                <Brain size={12} />
                {l("思考过程", "Thinking")}
              </span>
              {thinkingOpen ? <CaretDown size={11} /> : <CaretRight size={11} />}
            </button>
            {thinkingOpen && (
              <div
                className="px-2.5 py-2 text-[11.5px] whitespace-pre-wrap leading-relaxed max-h-[180px] overflow-y-auto cut-scroll"
                style={{
                  borderTop: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {data.thinking}
              </div>
            )}
          </div>
        )}

        {/* Tool Calls */}
        {data.toolCalls.length > 0 && (
          <div className="space-y-1">
            {data.toolCalls.map((tc) => (
              <ToolCallCapsule key={tc.key} item={tc} />
            ))}
          </div>
        )}

        {/* Live Rehearsal Preview Action Card while turn is executing Studio MCP calls */}
        {showInlineRehearsal && <InlineRehearsalCard />}

        {/* Permission Cards */}
        {data.permissions.map((perm) => (
          <PermissionApprovalCard
            key={perm.requestId}
            req={perm}
            onResolve={(d) => onResolvePermission(perm.requestId, d)}
          />
        ))}

        {/* Assistant Markdown Text */}
        {data.text ? (
          <div className="px-0.5">
            <MarkdownView content={data.text} />
          </div>
        ) : isRunning ? (
          <div className="flex items-center gap-2 text-[12px] py-1" style={{ color: "var(--cut-text-secondary)" }}>
            <SpinnerGap size={13} className="animate-spin" style={{ color: "var(--cut-accent-green)" }} />
            <span className="cut-mono">{l("智能体正在创作中…", "Agent working…")}</span>
          </div>
        ) : null}

        {/* Error */}
        {turn.error && (
          <div
            className="flex items-start gap-2 rounded-md px-2.5 py-2 text-[12px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            <WarningCircle size={14} className="shrink-0 mt-0.5" />
            <span>{localizeServerError(turn.error, locale)}</span>
          </div>
        )}

        {/* Turn Diff Summary */}
        {turn.diffSummary && turn.diffSummary.files.length > 0 && (
          <div
            className="rounded-md overflow-hidden"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <button
              type="button"
              onClick={() => setDiffOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] cut-mono"
            >
              <span className="inline-flex items-center gap-1.5" style={{ color: "var(--cut-text)" }}>
                <GitDiff size={12} style={{ color: "var(--cut-text-secondary)" }} />
                {isZh
                  ? `已修改 ${turn.diffSummary.files.length} 个文件`
                  : `${turn.diffSummary.files.length} file${turn.diffSummary.files.length === 1 ? "" : "s"} changed`}
              </span>
              <span className="flex items-center gap-2">
                <span style={{ color: "var(--cut-accent-green)" }}>
                  +{turn.diffSummary.totalAdditions}
                </span>
                <span style={{ color: "var(--cut-accent-red)" }}>
                  -{turn.diffSummary.totalDeletions}
                </span>
                {diffOpen ? <CaretDown size={11} /> : <CaretRight size={11} />}
              </span>
            </button>
            {diffOpen && (
              <div
                className="px-2.5 py-1.5 space-y-1 text-[11px] cut-mono"
                style={{ borderTop: "1px solid var(--cut-border)" }}
              >
                {turn.diffSummary.files.map((f) => (
                  <div key={f.path} className="flex items-center justify-between gap-2">
                    <span className="truncate" style={{ color: "var(--cut-text-secondary)" }}>
                      {f.path}
                    </span>
                    <span className="shrink-0 flex items-center gap-1.5">
                      <span style={{ color: "var(--cut-accent-green)" }}>+{f.additions}</span>
                      <span style={{ color: "var(--cut-accent-red)" }}>-{f.deletions}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Turn Footer: Usage + Status + Undo Turn */}
        {!isRunning && (
          <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] cut-mono">
            <div className="flex items-center gap-2" style={{ color: "var(--cut-text-tertiary)" }}>
              <span
                className="px-1.5 py-0.5 rounded"
                style={{
                  background: isRolledBack
                    ? "var(--cut-accent-amber-light)"
                    : "var(--cut-surface2)",
                  color: isRolledBack
                    ? "var(--cut-accent-amber)"
                    : turn.status === "failed"
                      ? "var(--cut-accent-red)"
                      : "var(--cut-text-secondary)",
                }}
              >
                {localizeTurnStatus(turn.status, locale)}
              </span>
              {turn.usage?.inputTokens !== undefined && (
                <span>
                  {turn.usage.inputTokens}↑ {turn.usage.outputTokens ?? 0}↓
                </span>
              )}
              {typeof turn.usage?.costUsd === "number" && (
                <span>${turn.usage.costUsd.toFixed(4)}</span>
              )}
            </div>

            {canUndo && (
              <button
                type="button"
                disabled={undoing}
                onClick={() => {
                  setUndoing(true);
                  void Promise.resolve(onUndo(turn.id)).finally(() => setUndoing(false));
                }}
                className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                title={l("将项目文件回滚到本轮修改之前", "Rollback project files to before this turn")}
              >
                <ArrowCounterClockwise size={11} />
                {undoing ? l("撤销中…", "Undoing…") : l("撤销本轮", "Undo Turn")}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ConversationThread() {
  const { locale, isZh, l } = useI18n();
  const {
    turns,
    events,
    queue,
    pendingPermissions,
    loadingHistory,
    error: sessionError,
    undoTurn,
    resolvePermission,
    clearError,
  } = useSessionStore();
  const requestComposerDraftInsert = useUiStore((s) => s.requestComposerDraftInsert);
  const rehearsalQueueLength = useRehearsalStore((s) => s.queue.length);
  const activeRunningTurnId = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i]?.status === "running") return turns[i]!.id;
    }
    return null;
  }, [turns]);
  const showStandaloneRehearsalCard = rehearsalQueueLength > 0 && activeRunningTurnId === null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const starters = isZh ? CHAT_STARTERS_ZH : CHAT_STARTERS_EN;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    turns.length,
    events.length,
    pendingPermissions.length,
    rehearsalQueueLength > 0,
    showStandaloneRehearsalCard,
  ]);

  return (
    <div ref={scrollRef} className="flex-1 overflow-y-auto cut-scroll px-3 py-3 space-y-5">
      {sessionError && (
        <div
          role="alert"
          data-testid="session-error-banner"
          className="flex items-start justify-between gap-2 rounded-md px-2.5 py-2 text-[12px]"
          style={{
            background: "var(--cut-accent-red-light)",
            border: "1px solid var(--cut-accent-red-border)",
            color: "var(--cut-accent-red)",
          }}
        >
          <div className="flex items-start gap-2 min-w-0">
            <WarningCircle size={14} className="shrink-0 mt-0.5" />
            <span className="break-words">{localizeServerError(sessionError, locale)}</span>
          </div>
          <button
            type="button"
            onClick={clearError}
            aria-label={l("关闭错误提示", "Dismiss error")}
            className="shrink-0 p-0.5 rounded hover:opacity-80"
          >
            <X size={12} />
          </button>
        </div>
      )}
      {loadingHistory && turns.length === 0 ? (
        <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
          <SpinnerGap size={14} className="animate-spin" />
          <span style={{ color: "var(--cut-text-secondary)" }}>
            {l("正在加载对话记录…", "Loading thread…")}
          </span>
        </div>
      ) : turns.length === 0 ? (
        <div
          className="rounded-lg p-4 space-y-3 my-3"
          style={{
            background: "var(--cut-bg)",
            border: "1px dashed var(--cut-border)",
          }}
        >
          <div className="text-center space-y-1">
            <div className="text-[12.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
              {l("随时准备执导你的 HyperFrames 视频", "Ready to direct HyperFrames")}
            </div>
            <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--cut-text-secondary)" }}>
              {isZh ? (
                <>
                  在下方输入修改指令，输入 <span className="cut-mono">@</span> 引用图层/素材，
                  <span className="cut-mono">#</span> 调用工作流工具，<span className="cut-mono">/</span>{" "}
                  启用技能，或直接在右侧画布涂鸦与打点批注。
                </>
              ) : (
                <>
                  Type a prompt below, use <span className="cut-mono">@</span> for layers/assets,{" "}
                  <span className="cut-mono">#</span> for tools, <span className="cut-mono">/</span>{" "}
                  for skills, or annotate directly on the video canvas.
                </>
              )}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-1.5" data-testid="chat-starter-prompts">
            {starters.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => requestComposerDraftInsert(st.prompt)}
                className="w-full text-left px-2.5 py-1.5 rounded-md text-[11.5px] flex items-center gap-2 transition-colors hover:opacity-95"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text)",
                }}
              >
                <Sparkle size={11} weight="fill" className="shrink-0" style={{ color: "var(--cut-accent-green)" }} />
                <span className="truncate">{st.label}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        turns.map((turn) => (
          <TurnItem
            key={turn.id}
            turn={turn}
            events={events}
            pendingPermissions={pendingPermissions}
            showInlineRehearsal={turn.id === activeRunningTurnId}
            onUndo={(id) => void undoTurn(id)}
            onResolvePermission={(reqId, d) => void resolvePermission(reqId, d)}
          />
        ))
      )}

      {/* Queued Turns */}
      {queue.length > 0 && (
        <div
          className="rounded-lg p-2.5 space-y-1.5"
          style={{
            background: "var(--cut-surface2)",
            border: "1px solid var(--cut-border)",
          }}
        >
          <div
            className="flex items-center gap-1.5 text-[10.5px] cut-mono uppercase"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <Clock size={11} />
            {l(`排队待执行（${queue.length}）`, `Queued (${queue.length})`)}
          </div>
          {queue.map((q) => (
            <div
              key={q.id}
              className="px-2 py-1 rounded text-[11.5px] truncate"
              style={{
                background: "var(--cut-bg)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text)",
              }}
            >
              {q.prompt}
            </div>
          ))}
        </div>
      )}

      {/* Fallback live rehearsal card when Studio MCP is driven externally (e.g. Web PTY terminal) */}
      {showStandaloneRehearsalCard && (
        <div data-thread-rehearsal-fallback="true">
          <InlineRehearsalCard />
        </div>
      )}
    </div>
  );
}
