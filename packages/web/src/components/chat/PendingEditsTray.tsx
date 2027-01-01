import { useEffect, useRef, useState } from "react";
import type { PendingVideoEdit } from "@cut/shared";
import { usePlayerStore } from "@cut/studio";
import {
  CaretDown,
  CaretRight,
  Clock,
  Crosshair,
  FilmSlate,
  MapPin,
  PaperPlaneRight,
  PencilSimple,
  Scissors,
  TextAa,
  Trash,
  X,
} from "@phosphor-icons/react";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { isImeComposing, useI18n } from "../../lib/i18n";
import { broadcastPlayheadSeek } from "../../lib/windowSync";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import { ResizeSplitter } from "../workspace/ResizeSplitter";
import { stepSize } from "../workspace/resizeUtils";

interface PendingEditsTrayProps {
  onSendEdits: () => void;
  disabled?: boolean;
}

function kindMeta(edit: PendingVideoEdit, l: (zh: string, en: string) => string) {
  switch (edit.kind) {
    case "select":
      return {
        label: l("元素", "Element"),
        compactLabel: l("元素", "Elem"),
        icon: Crosshair,
        color: "var(--cut-accent-blue)",
        bg: "var(--cut-accent-blue-light)",
        border: "var(--cut-accent-blue-border)",
      };
    case "draw":
      return {
        label: l("涂鸦", "Draw"),
        compactLabel: l("涂鸦", "Draw"),
        icon: PencilSimple,
        color: "var(--cut-accent-purple)",
        bg: "var(--cut-accent-purple-light)",
        border: "var(--cut-accent-purple-border)",
      };
    case "comment":
      return {
        label: l("批注", "Comment"),
        compactLabel: l("批注", "Pin"),
        icon: MapPin,
        color: "var(--cut-accent-amber)",
        bg: "var(--cut-accent-amber-light)",
        border: "var(--cut-accent-amber-border)",
      };
    case "timeline_range":
      return {
        label: l("时间段", "Range"),
        compactLabel: l("区间", "Range"),
        icon: Clock,
        color: "var(--cut-accent-green)",
        bg: "var(--cut-accent-green-light)",
        border: "var(--cut-accent-green-border)",
      };
    case "script_edit": {
      const action = edit.scriptEdit?.action ?? "cut";
      if (action === "cut") {
        return {
          label: l("脚本剪除", "Script Cut"),
          compactLabel: l("剪除", "Cut"),
          icon: Scissors,
          color: "var(--cut-accent-red)",
          bg: "var(--cut-accent-red-light)",
          border: "var(--cut-accent-red-border)",
        };
      }
      if (action === "restore") {
        return {
          label: l("恢复片段", "Restore"),
          compactLabel: l("恢复", "Restore"),
          icon: TextAa,
          color: "var(--cut-accent-green)",
          bg: "var(--cut-accent-green-light)",
          border: "var(--cut-accent-green-border)",
        };
      }
      if (action === "add_broll") {
        return {
          label: l("空镜 B-Roll", "B-Roll"),
          compactLabel: l("空镜", "B-Roll"),
          icon: FilmSlate,
          color: "var(--cut-accent-purple)",
          bg: "var(--cut-accent-purple-light)",
          border: "var(--cut-accent-purple-border)",
        };
      }
      if (action === "add_zoom") {
        return {
          label: l("推镜放大", "Zoom In"),
          compactLabel: l("推镜", "Zoom"),
          icon: Crosshair,
          color: "var(--cut-accent-blue)",
          bg: "var(--cut-accent-blue-light)",
          border: "var(--cut-accent-blue-border)",
        };
      }
      if (action === "add_title") {
        return {
          label: l("标题卡", "Title Card"),
          compactLabel: l("标题", "Title"),
          icon: TextAa,
          color: "var(--cut-accent-amber)",
          bg: "var(--cut-accent-amber-light)",
          border: "var(--cut-accent-amber-border)",
        };
      }
      return {
        label: l("脚本备注", "Script Note"),
        compactLabel: l("备注", "Note"),
        icon: TextAa,
        color: "var(--cut-accent-amber)",
        bg: "var(--cut-accent-amber-light)",
        border: "var(--cut-accent-amber-border)",
      };
    }
  }
}

export function PendingEditsTray({ onSendEdits, disabled }: PendingEditsTrayProps) {
  const { isZh, l } = useI18n();
  const {
    projectId,
    pendingEdits,
    updatePendingEditNote,
    flushPendingEditNote,
    removePendingEdit,
    clearPendingEdits,
  } = usePicked(
    useSessionStore,
    "projectId",
    "pendingEdits",
    "updatePendingEditNote",
    "flushPendingEditNote",
    "removePendingEdit",
    "clearPendingEdits",
  );
  const { pendingTrayHeight, setPendingTrayHeight } = useUiStore();
  const vp = useViewportMetrics();

  const trayRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [trayWidth, setTrayWidth] = useState(0);
  const [collapsed, setCollapsed] = useState(() =>
    typeof window !== "undefined" ? window.innerHeight <= 580 : false,
  );
  const [userExpandedOverride, setUserExpandedOverride] = useState(false);

  // Auto-collapse when viewport height shrinks below 580px unless user explicitly expanded
  useEffect(() => {
    if (vp.height <= 580 && !userExpandedOverride) {
      setCollapsed(true);
    }
  }, [vp.height, userExpandedOverride]);

  // Measure actual tray container width so narrow 260px sidebars compact smoothly without truncation
  useEffect(() => {
    const el = trayRef.current;
    if (!el) return;
    const measure = () => setTrayWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pendingEdits.length > 0]);

  if (pendingEdits.length === 0) return null;

  const isNarrowTray = trayWidth > 0 && trayWidth < 286;
  const isCompactSend = trayWidth > 0 && trayWidth < 268;
  const trayHeightCap = vp.isTinyHeight ? 84 : vp.isCompactHeight ? 120 : 320;
  const effectiveMaxHeight = Math.min(pendingTrayHeight, trayHeightCap);

  const titleText = isNarrowTray
    ? l("待发编辑", "Pending")
    : vp.isCompactWidth
      ? l("待发编辑", "Pending Edits")
      : l("待发视频编辑", "Pending Video Edits");

  const sendLabel = isCompactSend
    ? isZh
      ? `发送 ${pendingEdits.length}`
      : `Send ${pendingEdits.length}`
    : isZh
      ? `发送 ${pendingEdits.length} 项编辑`
      : `Send ${pendingEdits.length} ${pendingEdits.length === 1 ? "edit" : "edits"}`;

  const seekToTime = (time: number) => {
    usePlayerStore.getState().requestSeek(time);
    if (projectId) broadcastPlayheadSeek(projectId, time);
  };

  return (
    <div
      ref={trayRef}
      data-pending-tray="true"
      data-tray-collapsed={collapsed ? "true" : "false"}
      data-tray-compact={isNarrowTray ? "true" : "false"}
      className={`cut-pending-tray ${vp.isTinyHeight ? "mx-2 mb-1.5" : "mx-3 mb-2"} rounded-lg overflow-hidden shrink-0 relative`}
      style={{
        background: "var(--cut-surface2)",
        border: "1px solid var(--cut-border-light)",
        boxShadow: "var(--cut-shadow-sm)",
      }}
    >
      {!collapsed && (
        <ResizeSplitter
          orientation="horizontal"
          testId="splitter-pending-tray"
          onDelta={(dy) => {
            // The list never grows past its content, so neither should the drag
            const contentHeight = listRef.current?.scrollHeight ?? Number.POSITIVE_INFINITY;
            const max = Math.min(trayHeightCap, contentHeight);
            const step = stepSize(useUiStore.getState().pendingTrayHeight, -dy, {
              min: Math.min(72, max),
              max,
            });
            if (step.applied !== 0) setPendingTrayHeight(step.size);
            return -step.applied;
          }}
          onReset={() => setPendingTrayHeight(164)}
          title={l(
            "拖动调整待编辑列表高度 · 双击重置",
            "Drag to resize pending edits · Double-click to reset",
          )}
          className="-top-1 left-0 right-0"
        />
      )}

      {/* Tray Header */}
      <div
        className={`cut-pending-tray-header flex items-center justify-between gap-1.5 px-2 ${vp.isTinyHeight ? "py-1" : "py-1.5"}`}
        style={{
          borderBottom: collapsed ? "none" : "1px solid var(--cut-border)",
        }}
      >
        <button
          type="button"
          aria-expanded={!collapsed}
          onClick={() => {
            const next = !collapsed;
            setCollapsed(next);
            if (!next) setUserExpandedOverride(true);
          }}
          className="flex items-center gap-1 text-[11px] font-medium min-w-0 whitespace-nowrap"
          style={{ color: "var(--cut-heading)" }}
          title={l("展开或折叠待发视频编辑队列", "Expand or collapse pending video edits")}
        >
          {collapsed ? (
            <CaretRight size={11} className="shrink-0" style={{ color: "var(--cut-text-secondary)" }} />
          ) : (
            <CaretDown size={11} className="shrink-0" style={{ color: "var(--cut-text-secondary)" }} />
          )}
          <span className="truncate">{titleText}</span>
          <span
            className="cut-mono text-[10px] px-1.5 py-0.2 rounded shrink-0"
            style={{
              background: "var(--cut-accent-green-light)",
              border: "1px solid var(--cut-accent-green-border)",
              color: "var(--cut-accent-green)",
            }}
          >
            {pendingEdits.length}
          </span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void clearPendingEdits()}
            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center shrink-0 hover:!text-[var(--cut-accent-red)]"
            title={l("清空全部待发送编辑", "Clear all pending edits")}
            aria-label={l("清空", "Clear")}
          >
            <Trash size={11} className="shrink-0" />
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSendEdits}
            className="cut-btn-primary h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            title={
              isZh
                ? `立即发送 ${pendingEdits.length} 项待处理编辑给智能体`
                : `Send ${pendingEdits.length} pending edit${pendingEdits.length === 1 ? "" : "s"} to agent`
            }
          >
            <PaperPlaneRight size={10} weight="fill" className="shrink-0" />
            <span>{sendLabel}</span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <div
          ref={listRef}
          className="overflow-y-auto cut-scroll p-1.5 space-y-1.5"
          style={{ maxHeight: `${effectiveMaxHeight}px` }}
        >
          {pendingEdits.map((edit, idx) => {
            const meta = kindMeta(edit, l);
            const Icon = meta.icon;
            const timeLabel =
              (edit.kind === "timeline_range" || edit.kind === "script_edit") &&
              typeof edit.endTime === "number"
                ? isNarrowTray
                  ? `${edit.time.toFixed(1)}–${edit.endTime.toFixed(1)}s`
                  : `${edit.time.toFixed(2)}s–${edit.endTime.toFixed(2)}s`
                : isNarrowTray
                  ? `@${edit.time.toFixed(1)}s`
                  : `@ ${edit.time.toFixed(2)}s`;

            return (
              <div
                key={edit.id}
                data-pending-edit-item={edit.kind}
                className={`${isNarrowTray ? "p-1.5" : "p-2"} rounded-md space-y-1.5 relative overflow-hidden`}
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <span
                  aria-hidden="true"
                  className="absolute inset-y-0 left-0 w-[2.5px]"
                  style={{ background: meta.color }}
                />

                <div className={`flex items-center ${isNarrowTray ? "gap-1.5" : "gap-2"} pl-1`}>
                  {edit.annotationImageUrl ? (
                    <img
                      src={edit.annotationImageUrl}
                      alt={l(`批注 #${idx + 1}`, `Annotation #${idx + 1}`)}
                      className="w-10 h-7 object-cover rounded shrink-0"
                      style={{ border: "1px solid var(--cut-border)" }}
                    />
                  ) : (
                    <div
                      className={`${isNarrowTray ? "w-5 h-5" : "w-6 h-6"} rounded flex items-center justify-center shrink-0`}
                      style={{
                        background: meta.bg,
                        border: `1px solid ${meta.border}`,
                        color: meta.color,
                      }}
                    >
                      <Icon size={isNarrowTray ? 11 : 12} />
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <span
                        data-pending-edit-label="true"
                        className="text-[10.5px] font-medium cut-mono truncate"
                        style={{ color: meta.color }}
                        title={`#${idx + 1} ${meta.label}`}
                      >
                        #{idx + 1} {isNarrowTray ? meta.compactLabel : meta.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => seekToTime(edit.time)}
                        title={l(`跳转到 ${edit.time.toFixed(2)}s`, `Seek playhead to ${edit.time.toFixed(2)}s`)}
                        className="text-[10px] cut-mono px-1.5 py-0.2 rounded shrink-0 transition-colors hover:border-[var(--cut-border-light)] hover:text-[var(--cut-heading)]"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {timeLabel}
                      </button>
                    </div>
                    {(edit.element || edit.pin || edit.scriptEdit?.textSnippet) && (
                      <div
                        className="text-[10.5px] truncate mt-0.5"
                        style={{ color: "var(--cut-text-secondary)" }}
                        title={edit.scriptEdit?.textSnippet}
                      >
                        {edit.element && (
                          <span className="cut-mono">
                            &lt;{edit.element.tagName}&gt; {edit.element.label}
                          </span>
                        )}
                        {edit.pin && (
                          <span className="cut-mono">
                            ({Math.round(edit.pin.normX * 100)}%, {Math.round(edit.pin.normY * 100)}%)
                          </span>
                        )}
                        {edit.scriptEdit?.textSnippet && (
                          <span className="italic">“{edit.scriptEdit.textSnippet}”</span>
                        )}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => void removePendingEdit(edit.id)}
                    aria-label={l("移除待发送编辑", "Remove pending edit")}
                    className="cut-btn-ghost p-1 shrink-0"
                  >
                    <X size={12} />
                  </button>
                </div>

                <div className="pl-1">
                  <input
                    type="text"
                    value={edit.note}
                    onChange={(e) => void updatePendingEditNote(edit.id, e.target.value)}
                    onBlur={() => void flushPendingEditNote(edit.id)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !disabled) {
                        e.preventDefault();
                        onSendEdits();
                      } else if (e.key === "Escape") {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder={l(
                      "补充修改说明给智能体（例如：改成金色、放大 20%）…",
                      "Add instruction for agent (e.g. make gold, enlarge 20%)…",
                    )}
                    className="cut-input w-full h-7 px-2 text-[11.5px]"
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
