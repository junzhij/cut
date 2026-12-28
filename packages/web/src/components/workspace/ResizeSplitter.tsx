import { useState, type MouseEvent } from "react";
import { useI18n } from "../../lib/i18n";
import { useUiStore } from "../../stores/uiStore";

interface ResizeSplitterProps {
  orientation: "vertical" | "horizontal";
  onDelta: (deltaPx: number) => void;
  onReset?: () => void;
  onDragEnd?: () => void;
  title?: string;
  className?: string;
  testId?: string;
}

export function ResizeSplitter({
  orientation,
  onDelta,
  onReset,
  onDragEnd,
  title,
  className = "",
  testId,
}: ResizeSplitterProps) {
  const { l } = useI18n();
  const [dragging, setDragging] = useState(false);

  const handleMouseDown = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.clientX;
    const startY = e.clientY;
    let lastX = e.clientX;
    let lastY = e.clientY;
    let dragStarted = false;

    const onMove = (ev: globalThis.MouseEvent) => {
      if (!dragStarted) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 2) {
          return;
        }
        dragStarted = true;
        setDragging(true);
        useUiStore
          .getState()
          .setDraggingLayout(true, orientation === "vertical" ? "col-resize" : "row-resize");
      }
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      onDelta(orientation === "vertical" ? dx : dy);
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (dragStarted) {
        setDragging(false);
        useUiStore.getState().setDraggingLayout(false, null);
        onDragEnd?.();
      }
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      data-testid={testId}
      data-dragging={dragging ? "true" : "false"}
      onMouseDown={handleMouseDown}
      onDoubleClick={(e) => {
        if (!onReset) return;
        e.preventDefault();
        e.stopPropagation();
        onReset();
      }}
      title={
        title ??
        (onReset
          ? l("拖拽调整尺寸 · 双击恢复默认", "Drag to resize · Double-click to reset")
          : l("拖拽调整尺寸", "Drag to resize"))
      }
      className={`cut-splitter cut-splitter-${orientation} ${className}`}
    >
      <span className="cut-splitter-line" aria-hidden="true" />
      <span className="cut-splitter-grip" aria-hidden="true" />
    </div>
  );
}
