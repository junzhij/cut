import { useEffect, useState } from "react";
import type { PendingVideoEdit } from "@cut/shared";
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
import { useI18n } from "../../lib/i18n";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { ResizeSplitter } from "../workspace/ResizeSplitter";

interface PendingEditsTrayProps {
  onSendEdits: () => void;
  disabled?: boolean;
}

function kindMeta(edit: PendingVideoEdit, l: (zh: string, en: string) => string) {
  switch (edit.kind) {
    case "select":
      return { label: l("元素", "Element"), icon: Crosshair, color: "var(--cut-accent-blue)" };
    case "draw":
      return { label: l("涂鸦", "Draw"), icon: PencilSimple, color: "var(--cut-accent-purple)" };
    case "comment":
      return { label: l("批注", "Comment"), icon: MapPin, color: "var(--cut-accent-amber)" };
    case "timeline_range":
      return { label: l("时间段", "Range"), icon: Clock, color: "var(--cut-accent-green)" };
    case "script_edit": {
      const action = edit.scriptEdit?.action ?? "cut";
      if (action === "cut") {
        return { label: l("脚本剪除", "Script Cut"), icon: Scissors, color: "var(--cut-accent-red)" };
      }
      if (action === "restore") {
        return { label: l("恢复片段", "Restore"), icon: TextAa, color: "var(--cut-accent-green)" };
      }
      if (action === "add_broll") {
        return { label: l("空镜 B-Roll", "B-Roll"), icon: FilmSlate, color: "var(--cut-accent-purple)" };
      }
      if (action === "add_zoom") {
        return { label: l("推镜放大", "Zoom In"), icon: Crosshair, color: "var(--cut-accent-blue)" };
      }
      if (action === "add_title") {
        return { label: l("标题卡", "Title Card"), icon: TextAa, color: "var(--cut-accent-amber)" };
      }
      return { label: l("脚本备注", "Script Note"), icon: TextAa, color: "var(--cut-accent-amber)" };
    }
  }
}

export function PendingEditsTray({ onSendEdits, disabled }: PendingEditsTrayProps) {
  const { isZh, l } = useI18n();
  const { pendingEdits, updatePendingEditNote, removePendingEdit, clearPendingEdits } =
    useSessionStore();
  const { pendingTrayHeight, setPendingTrayHeight } = useUiStore();
  const vp = useViewportMetrics();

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

  if (pendingEdits.length === 0) return null;

  const effectiveMaxHeight = vp.isTinyHeight
    ? Math.min(pendingTrayHeight, 84)
    : vp.isCompactHeight
      ? Math.min(pendingTrayHeight, 120)
      : pendingTrayHeight;

  return (
    <div
      data-pending-tray="true"
      data-tray-collapsed={collapsed ? "true" : "false"}
      className={`${vp.isTinyHeight ? "mx-2 mb-1.5" : "mx-3 mb-2"} rounded-lg overflow-hidden shrink-0 relative`}
      style={{
        background: "var(--cut-surface2)",
        border: "1px solid var(--cut-border-light)",
      }}
    >
      {!collapsed && (
        <ResizeSplitter
          orientation="horizontal"
          testId="splitter-pending-tray"
          onDelta={(dy) => setPendingTrayHeight(useUiStore.getState().pendingTrayHeight - dy)}
          onReset={() => setPendingTrayHeight(164)}
          title={l("拖动调整待编辑列表高度 · 双击重置", "Drag to resize pending edits · Double-click to reset")}
          className="-top-1 left-0 right-0"
        />
      )}
      {/* Tray Header */}
      <div
        className={`flex items-center justify-between gap-1.5 px-2.5 ${vp.isTinyHeight ? "py-1" : "py-1.5"}`}
        style={{
          borderBottom: collapsed ? "none" : "1px solid var(--cut-border)",
        }}
      >
        <button
          type="button"
          onClick={() => {
            const next = !collapsed;
            setCollapsed(next);
            if (!next) setUserExpandedOverride(true);
          }}
          className="flex items-center gap-1.5 text-[11.5px] font-medium min-w-0 whitespace-nowrap"
          style={{ color: "var(--cut-heading)" }}
        >
          {collapsed ? (
            <CaretRight size={12} className="shrink-0" />
          ) : (
            <CaretDown size={12} className="shrink-0" />
          )}
          <span className="truncate">
            {vp.isCompactWidth
              ? l("待发编辑", "Pending Edits")
              : l("待发送视频编辑", "Pending Video Edits")}
          </span>
          <span
            className="cut-mono text-[10.5px] px-1.5 py-0.2 rounded shrink-0"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border)",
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
            className="cut-btn-ghost px-1.5 py-0.5 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            title={l("清空全部待发送编辑", "Clear all pending edits")}
          >
            <Trash size={11} className="shrink-0" />
            {l("清空", "Clear")}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onSendEdits}
            className="cut-btn-primary h-6 px-2.5 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <PaperPlaneRight size={11} weight="fill" className="shrink-0" />
            {isZh
              ? `发送 ${pendingEdits.length} 项编辑`
              : `Send ${pendingEdits.length} ${pendingEdits.length === 1 ? "edit" : "edits"}`}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div
          className="overflow-y-auto cut-scroll p-1.5 space-y-1.5"
          style={{ maxHeight: `${effectiveMaxHeight}px` }}
        >
          {pendingEdits.map((edit, idx) => {
            const meta = kindMeta(edit, l);
            const Icon = meta.icon;
            const timeLabel =
              (edit.kind === "timeline_range" || edit.kind === "script_edit") &&
              typeof edit.endTime === "number"
                ? `${edit.time.toFixed(2)}s–${edit.endTime.toFixed(2)}s`
                : `@ ${edit.time.toFixed(2)}s`;

            return (
              <div
                key={edit.id}
                className="p-2 rounded-md space-y-1.5"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px solid var(--cut-border)",
                }}
              >
                <div className="flex items-center gap-2">
                  {edit.annotationImageUrl ? (
                    <img
                      src={edit.annotationImageUrl}
                      alt={l(`批注 #${idx + 1}`, `Annotation #${idx + 1}`)}
                      className="w-10 h-7 object-cover rounded shrink-0"
                      style={{ border: "1px solid var(--cut-border)" }}
                    />
                  ) : (
                    <div
                      className="w-6 h-6 rounded flex items-center justify-center shrink-0"
                      style={{
                        background: "var(--cut-surface2)",
                        border: "1px solid var(--cut-border)",
                        color: meta.color,
                      }}
                    >
                      <Icon size={12} />
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="text-[10.5px] font-medium cut-mono shrink-0"
                        style={{ color: meta.color }}
                      >
                        #{idx + 1} {meta.label}
                      </span>
                      <span
                        className="text-[10px] cut-mono px-1.5 py-0.2 rounded shrink-0"
                        style={{
                          background: "var(--cut-bg)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {timeLabel}
                      </span>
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

                <input
                  type="text"
                  value={edit.note}
                  onChange={(e) => void updatePendingEditNote(edit.id, e.target.value)}
                  placeholder={l(
                    "补充修改说明给智能体（例如：改成金色、放大 20%）…",
                    "Add instruction for agent (e.g. make gold, enlarge 20%)…",
                  )}
                  className="cut-input w-full h-7 px-2 text-[11.5px]"
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
