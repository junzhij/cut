import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useI18n } from "../../lib/i18n";
import { useUiStore } from "../../stores/uiStore";

interface ResizeSplitterProps {
  orientation: "vertical" | "horizontal";
  /**
   * Apply a drag step. Return how many pixels were really used when the size is limited, so that
   * dragging back after hitting a limit does not start moving until the pointer reaches the edge.
   */
  onDelta: (deltaPx: number) => number | void;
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
  const cleanupDragRef = useRef<(() => void) | null>(null);

  // Always clean up window listeners & global drag shield if splitter unmounts mid-drag
  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
      cleanupDragRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    cleanupDragRef.current?.();

    const splitterEl = e.currentTarget;
    const activePointerId = e.pointerId;
    try {
      splitterEl.setPointerCapture?.(activePointerId);
    } catch {
      // Synthetic pointer events in unit/E2E harnesses may not have an active pointer capture
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let lastX = e.clientX;
    let lastY = e.clientY;
    let dragStarted = false;

    const finishDrag = (notifyEnd: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
      try {
        if (splitterEl.hasPointerCapture?.(activePointerId)) {
          splitterEl.releasePointerCapture(activePointerId);
        }
      } catch {
        // ignore release errors if node was unmounted
      }
      cleanupDragRef.current = null;
      if (dragStarted) {
        dragStarted = false;
        setDragging(false);
        useUiStore.getState().setDraggingLayout(false, null);
        if (notifyEnd) onDragEnd?.();
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== activePointerId) return;
      // Recover immediately if the mouse button was released outside the browser window
      if (ev.pointerType === "mouse" && ev.buttons === 0) {
        finishDrag(true);
        return;
      }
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
      const moved = orientation === "vertical" ? dx : dy;
      const applied = onDelta(moved) ?? moved;
      if (orientation === "vertical") {
        lastX += applied;
        lastY = ev.clientY;
      } else {
        lastX = ev.clientX;
        lastY += applied;
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== activePointerId) return;
      finishDrag(true);
    };

    const onCancel = () => {
      finishDrag(true);
    };

    cleanupDragRef.current = () => finishDrag(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 48 : 16;
    if (orientation === "vertical") {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        onDelta(-step);
        onDragEnd?.();
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        onDelta(step);
        onDragEnd?.();
        return;
      }
    } else {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        onDelta(-step);
        onDragEnd?.();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        onDelta(step);
        onDragEnd?.();
        return;
      }
    }
    if (e.key === "Enter" && onReset) {
      e.preventDefault();
      e.stopPropagation();
      onReset();
      onDragEnd?.();
    }
  };

  const defaultLabel = onReset
    ? l(
        "拖拽或按方向键调整尺寸 · 双击或按回车恢复默认",
        "Drag or use arrow keys to resize · Double-click or press Enter to reset",
      )
    : l("拖拽或按方向键调整尺寸", "Drag or use arrow keys to resize");

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={title ?? defaultLabel}
      data-testid={testId}
      data-dragging={dragging ? "true" : "false"}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={(e) => {
        if (!onReset) return;
        e.preventDefault();
        e.stopPropagation();
        onReset();
        onDragEnd?.();
      }}
      title={title ?? defaultLabel}
      className={`cut-splitter cut-splitter-${orientation} ${className}`}
    >
      <span className="cut-splitter-line" aria-hidden="true" />
      <span className="cut-splitter-grip" aria-hidden="true" />
    </div>
  );
}
