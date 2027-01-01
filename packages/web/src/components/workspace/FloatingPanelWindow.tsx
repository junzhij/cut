import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { ArrowSquareOut, CornersIn, DotsSixVertical, X } from "@phosphor-icons/react";
import { useI18n } from "../../lib/i18n";
import { useUiStore, type DetachablePanelId, type DragCursor } from "../../stores/uiStore";

interface FloatingPanelWindowProps {
  panelId: DetachablePanelId;
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  headerExtras?: ReactNode;
  onDock: () => void;
  onPopOut?: () => void;
  onClose: () => void;
  children: ReactNode;
}

type ResizeEdge = "e" | "w" | "s" | "se" | "sw";

function cursorForEdge(edge: ResizeEdge): DragCursor {
  if (edge === "e" || edge === "w") return "col-resize";
  if (edge === "s") return "row-resize";
  if (edge === "se") return "nwse-resize";
  return "nesw-resize";
}

export function FloatingPanelWindow({
  panelId,
  title,
  icon,
  badge,
  headerExtras,
  onDock,
  onPopOut,
  onClose,
  children,
}: FloatingPanelWindowProps) {
  const { l } = useI18n();
  const {
    floatingRects,
    leftSidebarCollapsed,
    chatPlacement,
    rightCreativePanel,
    creativePlacement,
    terminalOpen,
    terminalPlacement,
    bringFloatingToFront,
    updateFloatingRect,
    setDraggingLayout,
  } = useUiStore();
  const rect = floatingRects[panelId];
  const openMaxZ = Math.max(
    !leftSidebarCollapsed && chatPlacement === "floating" ? floatingRects.chat.zIndex : 0,
    rightCreativePanel !== null && creativePlacement === "floating"
      ? floatingRects.creative.zIndex
      : 0,
    terminalOpen && terminalPlacement === "floating" ? floatingRects.terminal.zIndex : 0,
  );
  const isTopMost = rect.zIndex >= openMaxZ;

  const activeCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
    };
  }, []);

  const startDragMove = (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, input, select, textarea, a")) return;
    e.preventDefault();
    e.stopPropagation();
    bringFloatingToFront(panelId);

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = rect.x;
    const origY = rect.y;
    let dragStarted = false;

    const onMove = (ev: globalThis.MouseEvent) => {
      // The button was released where this page could not see it (outside the window, over a dialog)
      if (ev.buttons === 0) {
        cleanup();
        return;
      }
      if (!dragStarted) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 2) {
          return;
        }
        dragStarted = true;
        setDraggingLayout(true, "grabbing");
      }
      updateFloatingRect(panelId, {
        x: origX + (ev.clientX - startX),
        y: origY + (ev.clientY - startY),
      });
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
      if (dragStarted) setDraggingLayout(false, null);
      if (activeCleanupRef.current === cleanup) activeCleanupRef.current = null;
    };

    const onUp = () => cleanup();

    activeCleanupRef.current?.();
    activeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  };

  const startResize = (edge: ResizeEdge) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    bringFloatingToFront(panelId);
    setDraggingLayout(true, cursorForEdge(edge));

    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...rect };

    const onMove = (ev: globalThis.MouseEvent) => {
      // The button was released where this page could not see it (outside the window, over a dialog)
      if (ev.buttons === 0) {
        cleanup();
        return;
      }
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const patch: Partial<typeof orig> = {};

      if (edge.includes("e")) {
        patch.width = orig.width + dx;
      }
      if (edge.includes("w")) {
        const rightEdge = orig.x + orig.width;
        const maxLeft = rightEdge - 280;
        const nextX = Math.max(8, Math.min(maxLeft, orig.x + dx));
        patch.x = nextX;
        patch.width = rightEdge - nextX;
      }
      if (edge.includes("s")) {
        patch.height = orig.height + dy;
      }

      updateFloatingRect(panelId, patch);
    };

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("blur", onUp);
      setDraggingLayout(false, null);
      if (activeCleanupRef.current === cleanup) activeCleanupRef.current = null;
    };

    const onUp = () => cleanup();

    activeCleanupRef.current?.();
    activeCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("blur", onUp);
  };

  return (
    <div
      role="region"
      aria-label={title}
      data-cut-web-ui="true"
      data-floating-panel={panelId}
      data-active-top={isTopMost ? "true" : "false"}
      onMouseDown={() => bringFloatingToFront(panelId)}
      className="cut-floating-window fixed flex flex-col rounded-xl overflow-hidden"
      style={{
        left: `${rect.x}px`,
        top: `${rect.y}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        zIndex: rect.zIndex,
      }}
    >
      {/* Draggable Titlebar */}
      <div
        data-floating-drag-handle={panelId}
        onMouseDown={startDragMove}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button, input, select, textarea, a")) return;
          onDock();
        }}
        title={l("拖动移动窗口 · 双击停靠回工作区", "Drag to move window · Double-click to dock")}
        className="h-9 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none cursor-grab active:cursor-grabbing"
        style={{
          background: "var(--cut-surface2)",
          borderBottom: "1px solid var(--cut-border)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <DotsSixVertical
            size={13}
            weight="bold"
            className="shrink-0 opacity-45"
            style={{ color: "var(--cut-text-tertiary)" }}
            aria-hidden="true"
          />
          {icon}
          <span
            className="text-[12px] font-semibold truncate"
            style={{ color: "var(--cut-heading)" }}
          >
            {title}
          </span>
          {badge}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {headerExtras}
          <button
            type="button"
            onClick={onDock}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center"
            title={l("停靠回工作区", "Dock back into workspace")}
            aria-label={l(`停靠 ${title}`, `Dock ${title}`)}
          >
            <CornersIn size={13} />
          </button>
          {onPopOut && (
            <button
              type="button"
              onClick={onPopOut}
              className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center"
              title={l("在独立浏览器窗口中打开", "Open in separate browser window")}
              aria-label={l(`弹出 ${title}`, `Pop out ${title}`)}
            >
              <ArrowSquareOut size={13} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
            title={l(`关闭 ${title}`, `Close ${title}`)}
            aria-label={l(`关闭 ${title}`, `Close ${title}`)}
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">{children}</div>

      {/* Edge & Corner Resize Handles */}
      <div
        onMouseDown={startResize("e")}
        className="absolute top-2 bottom-3 right-0 w-1.5 cursor-col-resize z-30"
        aria-hidden="true"
      />
      <div
        onMouseDown={startResize("w")}
        className="absolute top-2 bottom-3 left-0 w-1.5 cursor-col-resize z-30"
        aria-hidden="true"
      />
      <div
        onMouseDown={startResize("s")}
        className="absolute left-3 right-3 bottom-0 h-1.5 cursor-row-resize z-30"
        aria-hidden="true"
      />
      <div
        onMouseDown={startResize("sw")}
        className="absolute left-0 bottom-0 w-3 h-3 cursor-nesw-resize z-40"
        aria-hidden="true"
      />
      <div
        data-floating-resize-se={panelId}
        onMouseDown={startResize("se")}
        className="absolute right-0 bottom-0 w-3.5 h-3.5 cursor-nwse-resize z-40 flex items-end justify-end p-0.5"
        aria-label={l(`调整 ${title} 大小`, `Resize ${title}`)}
      >
        <span
          className="block w-2 h-2 border-r-2 border-b-2 opacity-50"
          style={{ borderColor: "var(--cut-text-tertiary)" }}
        />
      </div>
    </div>
  );
}
