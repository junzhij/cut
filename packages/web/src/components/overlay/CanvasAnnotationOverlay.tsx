import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DrawStroke } from "@cut/shared";
import {
  usePlayerStore,
  usePreviewCompositionRect,
  usePreviewIframeStore,
} from "@cut/studio";
import {
  ArrowCounterClockwise,
  Check,
  Clock,
  Crosshair,
  CursorClick,
  MapPin,
  PencilSimple,
  SpinnerGap,
  Trash,
  X,
} from "@phosphor-icons/react";
import { isBlockingModalOpen } from "../../hooks/useModalFocusTrap";
import { renderAnnotatedFramePng } from "../../lib/annotationCanvas";
import { api } from "../../lib/api";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { callLocalStudioTool, getWebMcpBridgeSnapshot } from "../../lib/webmcpBridge";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore, type OverlayToolMode } from "../../stores/uiStore";

interface CanvasAnnotationOverlayProps {
  projectId: string;
  studioRootRef: React.RefObject<HTMLDivElement | null>;
}

const STROKE_COLORS = ["#3ce6ac", "#ef4444", "#3b82f6", "#f59e0b", "#ffffff", "#18181b"];
const STROKE_WIDTHS = [3, 6, 10] as const;

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : document.activeElement;
  if (!(el instanceof Element)) return false;
  return Boolean(
    el.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable='false']), .cm-editor, .xterm",
    ),
  );
}

async function resolveActiveCompositionPath(): Promise<string> {
  const lookRes = await callLocalStudioTool<{
    ok?: boolean;
    compositionPath?: string | null;
  }>("studio_look", { limit: 1 });
  if (lookRes?.ok && lookRes.compositionPath) {
    return lookRes.compositionPath;
  }
  return getWebMcpBridgeSnapshot().compositionPath || "index.html";
}

export function CanvasAnnotationOverlay({
  projectId,
  studioRootRef,
}: CanvasAnnotationOverlayProps) {
  const { locale, l } = useI18n();
  const previewIframe = usePreviewIframeStore((s) => s.iframe);
  const { overlayTool, setOverlayTool } = useUiStore();
  const { pendingEdits, addPendingEdit } = usePicked(useSessionStore, "pendingEdits", "addPendingEdit");

  const [surfaceEl, setSurfaceEl] = useState<HTMLElement | null>(null);
  const [surfaceSize, setSurfaceSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const compRect = usePreviewCompositionRect(overlayRef, previewIframe);

  // Draw state (in composition pixel coordinates)
  const [drawColor, setDrawColor] = useState(STROKE_COLORS[0]!);
  const [drawWidth, setDrawWidth] = useState<number>(6);
  const [strokes, setStrokes] = useState<DrawStroke[]>([]);
  const [activeStroke, setActiveStroke] = useState<DrawStroke | null>(null);
  const [drawNote, setDrawNote] = useState("");
  const [savingDraw, setSavingDraw] = useState(false);

  // Comment pin state
  const [pendingPin, setPendingPin] = useState<{
    x: number;
    y: number;
    normX: number;
    normY: number;
  } | null>(null);
  const [commentNote, setCommentNote] = useState("");

  // Range popover state
  const [rangeStart, setRangeStart] = useState("0.00");
  const [rangeEnd, setRangeEnd] = useState("2.00");
  const [rangeNote, setRangeNote] = useState("");

  // Selection pin feedback
  const [pinningSelection, setPinningSelection] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Reset transient annotation drafts when switching projects
  useEffect(() => {
    setStrokes([]);
    setActiveStroke(null);
    setDrawNote("");
    setPendingPin(null);
    setCommentNote("");
    setRangeNote("");
  }, [projectId]);

  const flashNotice = (msg: string) => {
    setStatusNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice((curr) => (curr === msg ? null : curr));
      noticeTimerRef.current = null;
    }, 2200);
  };

  // Watch for `[data-preview-pan-surface="true"]` inside StudioApp once StudioSplash clears
  useEffect(() => {
    const root = studioRootRef.current;
    if (!root) return;

    const findSurface = () => {
      const found = root.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
      setSurfaceEl((prev) => (prev === found ? prev : found));
    };

    findSurface();
    const observer = new MutationObserver(() => {
      findSurface();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [studioRootRef, projectId, previewIframe]);

  // Measure surfaceEl so pill bar and popovers adapt cleanly at narrow widths (e.g. 326px)
  useEffect(() => {
    if (!surfaceEl) return;
    const updateSize = () => {
      setSurfaceSize({
        width: surfaceEl.clientWidth,
        height: surfaceEl.clientHeight,
      });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(surfaceEl);
    return () => ro.disconnect();
  }, [surfaceEl]);

  // Mode hotkeys V / D / C / R + Draw Cmd/Ctrl+Z undo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || isBlockingModalOpen()) return;
      if (isTypingTarget(e.target)) return;

      const key = e.key.toLowerCase();
      // Draw undo must run even when Studio's lockUserCanvasEdits already called preventDefault() on Ctrl/Cmd+Z
      if (overlayTool === "draw" && (e.metaKey || e.ctrlKey) && !e.shiftKey && key === "z") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setStrokes((prev) => prev.slice(0, -1));
        return;
      }

      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;

      // While an AI tool call is actively rehearsing, let Rehearsal's A / D / Esc shortcuts take priority
      if (useRehearsalStore.getState().queue.length > 0 && (key === "a" || key === "d" || key === "escape")) {
        return;
      }
      if (key === "v") {
        e.preventDefault();
        e.stopPropagation();
        setOverlayTool("select");
      } else if (key === "d") {
        e.preventDefault();
        e.stopPropagation();
        setOverlayTool("draw");
      } else if (key === "c") {
        e.preventDefault();
        e.stopPropagation();
        setOverlayTool("comment");
      } else if (key === "r") {
        e.preventDefault();
        e.stopPropagation();
        const now = usePlayerStore.getState().currentTime;
        const dur = usePlayerStore.getState().duration || now + 2;
        setRangeStart(now.toFixed(2));
        setRangeEnd(Math.max(now + 0.5, Math.min(dur, now + 2)).toFixed(2));
        setOverlayTool("range");
      } else if (key === "escape" && overlayTool !== "select") {
        e.preventDefault();
        e.stopPropagation();
        setOverlayTool("select");
        setPendingPin(null);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [overlayTool, setOverlayTool]);

  const activateTool = (mode: OverlayToolMode) => {
    if (mode === "range") {
      const now = usePlayerStore.getState().currentTime;
      const dur = usePlayerStore.getState().duration || now + 2;
      setRangeStart(now.toFixed(2));
      setRangeEnd(Math.max(now + 0.5, Math.min(dur, now + 2)).toFixed(2));
    }
    if (mode !== "comment") setPendingPin(null);
    setOverlayTool(mode);
  };

  const handlePinSelection = async () => {
    if (pinningSelection) return;
    setPinningSelection(true);
    try {
      const currentTime = usePlayerStore.getState().currentTime;
      const compPath = await resolveActiveCompositionPath();

      const lookRes = await callLocalStudioTool<{
        ok?: boolean;
        compositionPath?: string | null;
        selection?: {
          handle: string | null;
          label: string;
          tagName: string;
          sourceFile: string;
          box: { x: number; y: number; width: number; height: number };
          text: string | null;
        } | null;
      }>("studio_look", { limit: 5 });

      const activeComp = (lookRes?.ok && lookRes.compositionPath) || compPath;

      const inspectRes = await callLocalStudioTool<{
        ok?: boolean;
        handle?: string | null;
        label?: string;
        tagName?: string;
        sourceFile?: string;
        box?: { x: number; y: number; width: number; height: number };
        text?: string | null;
        inlineStyles?: Record<string, string>;
        styles?: Record<string, string>;
        dataAttributes?: Record<string, string>;
      }>("studio_inspect", {});

      if (inspectRes?.ok && inspectRes.tagName) {
        await addPendingEdit({
          kind: "select",
          compositionPath: activeComp,
          time: currentTime,
          note: "",
          element: {
            handle: inspectRes.handle ?? lookRes?.selection?.handle ?? null,
            hfId: inspectRes.dataAttributes?.["data-hf-id"] ?? null,
            tagName: inspectRes.tagName,
            label: inspectRes.label || inspectRes.tagName,
            sourceFile: inspectRes.sourceFile || activeComp,
            boundingBox: inspectRes.box ?? { x: 0, y: 0, width: 0, height: 0 },
            textContent: inspectRes.text ?? null,
            inlineStyles: inspectRes.inlineStyles,
            computedStyles: inspectRes.styles,
          },
        });
        flashNotice(
          l(
            `已标记 ${inspectRes.label || `<${inspectRes.tagName}>`}`,
            `Pinned ${inspectRes.label || `<${inspectRes.tagName}>`}`,
          ),
        );
        return;
      }

      if (lookRes?.ok && lookRes.selection) {
        const sel = lookRes.selection;
        await addPendingEdit({
          kind: "select",
          compositionPath: activeComp,
          time: currentTime,
          note: "",
          element: {
            handle: sel.handle,
            tagName: sel.tagName,
            label: sel.label,
            sourceFile: sel.sourceFile,
            boundingBox: sel.box,
            textContent: sel.text,
          },
        });
        flashNotice(
          l(
            `已标记 ${sel.label || `<${sel.tagName}>`}`,
            `Pinned ${sel.label || `<${sel.tagName}>`}`,
          ),
        );
        return;
      }

      // Fallback to server selection snapshot (target lives under serverSel.target)
      const serverSel = await api.getStudioSelection(projectId);
      const selectedTimelineId = usePlayerStore.getState().selectedElementId;
      if (serverSel && typeof serverSel.tagName === "string") {
        const target =
          serverSel.target && typeof serverSel.target === "object"
            ? (serverSel.target as Record<string, unknown>)
            : null;
        await addPendingEdit({
          kind: "select",
          compositionPath: activeComp,
          time: currentTime,
          note: "",
          element: {
            handle: typeof serverSel.handle === "string" ? serverSel.handle : null,
            id:
              target && typeof target.id === "string"
                ? target.id
                : typeof serverSel.id === "string"
                  ? serverSel.id
                  : null,
            hfId:
              target && typeof target.hfId === "string"
                ? target.hfId
                : typeof serverSel.hfId === "string"
                  ? serverSel.hfId
                  : null,
            selector:
              target && typeof target.selector === "string"
                ? target.selector
                : typeof serverSel.selector === "string"
                  ? serverSel.selector
                  : null,
            selectorIndex:
              target && typeof target.selectorIndex === "number"
                ? target.selectorIndex
                : typeof serverSel.selectorIndex === "number"
                  ? serverSel.selectorIndex
                  : undefined,
            tagName: serverSel.tagName,
            label: typeof serverSel.label === "string" ? serverSel.label : serverSel.tagName,
            sourceFile: typeof serverSel.sourceFile === "string" ? serverSel.sourceFile : activeComp,
            boundingBox: (serverSel.boundingBox as {
              x: number;
              y: number;
              width: number;
              height: number;
            }) ?? { x: 0, y: 0, width: 0, height: 0 },
            textContent:
              typeof serverSel.textContent === "string" ? serverSel.textContent : undefined,
            inlineStyles:
              serverSel.inlineStyles && typeof serverSel.inlineStyles === "object"
                ? (serverSel.inlineStyles as Record<string, string>)
                : undefined,
            computedStyles:
              serverSel.computedStyles && typeof serverSel.computedStyles === "object"
                ? (serverSel.computedStyles as Record<string, string>)
                : undefined,
          },
        });
        flashNotice(
          l(
            `已标记 ${typeof serverSel.label === "string" ? serverSel.label : serverSel.tagName}`,
            `Pinned ${typeof serverSel.label === "string" ? serverSel.label : serverSel.tagName}`,
          ),
        );
      } else if (selectedTimelineId) {
        const el = usePlayerStore
          .getState()
          .elements.find((x) => (x.key ?? x.id) === selectedTimelineId);
        await addPendingEdit({
          kind: "select",
          compositionPath: activeComp,
          time: currentTime,
          note: "",
          element: {
            id: el?.id ?? selectedTimelineId,
            tagName: el?.kind ?? "div",
            label: el?.label || selectedTimelineId,
            sourceFile: activeComp,
            boundingBox: { x: 0, y: 0, width: 0, height: 0 },
          },
        });
        flashNotice(
          l(
            `已标记 ${el?.label || selectedTimelineId}`,
            `Pinned ${el?.label || selectedTimelineId}`,
          ),
        );
      } else {
        flashNotice(
          l(
            "请先在画布或时间轴中选中一个元素",
            "Select an element on the canvas or timeline first",
          ),
        );
      }
    } finally {
      setPinningSelection(false);
    }
  };

  const handleSaveDrawing = async () => {
    if (strokes.length === 0 || savingDraw) return;
    setSavingDraw(true);
    try {
      const currentTime = usePlayerStore.getState().currentTime;
      const compPath = await resolveActiveCompositionPath();

      const compWidth = compRect.scaleX > 0 ? compRect.width / compRect.scaleX : compRect.width;
      const compHeight = compRect.scaleY > 0 ? compRect.height / compRect.scaleY : compRect.height;

      const dataUrl = await renderAnnotatedFramePng({
        projectId,
        compositionPath: compPath,
        time: currentTime,
        strokes,
        compWidth,
        compHeight,
      });

      const uploaded = await api.uploadAnnotation(projectId, dataUrl);
      await addPendingEdit({
        kind: "draw",
        compositionPath: compPath,
        time: currentTime,
        note: drawNote.trim(),
        strokes,
        annotationImagePath: uploaded.path,
        annotationImageUrl: uploaded.url,
      });

      setStrokes([]);
      setDrawNote("");
      setOverlayTool("select");
      flashNotice(l("已添加涂鸦批注", "Added drawing annotation"));
    } catch (err) {
      flashNotice(
        err instanceof Error
          ? localizeServerError(err.message, locale)
          : l("保存涂鸦失败", "Failed to save drawing"),
      );
    } finally {
      setSavingDraw(false);
    }
  };

  const handleSaveComment = async () => {
    if (!pendingPin) return;
    const currentTime = usePlayerStore.getState().currentTime;
    const compPath = await resolveActiveCompositionPath();
    await addPendingEdit({
      kind: "comment",
      compositionPath: compPath,
      time: currentTime,
      note: commentNote.trim() || l("调整此区域", "Adjust this area"),
      pin: pendingPin,
    });
    setPendingPin(null);
    setCommentNote("");
    setOverlayTool("select");
    flashNotice(l("已添加画面打点批注", "Added comment pin"));
  };

  const parsedRangeStart = Number.parseFloat(rangeStart);
  const parsedRangeEnd = Number.parseFloat(rangeEnd);
  const rangeValid =
    Number.isFinite(parsedRangeStart) &&
    Number.isFinite(parsedRangeEnd) &&
    parsedRangeStart >= 0 &&
    parsedRangeEnd > parsedRangeStart;
  const rangeDurationSec = rangeValid ? parsedRangeEnd - parsedRangeStart : 0;

  const handleSaveRange = async () => {
    if (!rangeValid) return;
    const compPath = await resolveActiveCompositionPath();

    await addPendingEdit({
      kind: "timeline_range",
      compositionPath: compPath,
      time: parsedRangeStart,
      endTime: parsedRangeEnd,
      note:
        rangeNote.trim() ||
        l(
          `调整时间段 ${parsedRangeStart.toFixed(2)}s–${parsedRangeEnd.toFixed(2)}s`,
          `Adjust range ${parsedRangeStart.toFixed(2)}s–${parsedRangeEnd.toFixed(2)}s`,
        ),
    });
    setRangeNote("");
    setOverlayTool("select");
    flashNotice(l("已添加时间段批注", "Added timeline range"));
  };

  if (!surfaceEl) return null;

  const compWidth = compRect.scaleX > 0 ? compRect.width / compRect.scaleX : compRect.width || 1920;
  const compHeight =
    compRect.scaleY > 0 ? compRect.height / compRect.scaleY : compRect.height || 1080;

  const isInteractiveOverlay = overlayTool === "draw" || overlayTool === "comment";
  const commentEdits = pendingEdits.filter((e) => e.kind === "comment" && e.pin);
  const microMode =
    (surfaceSize.width > 0 && surfaceSize.width < 340) ||
    (surfaceSize.height > 0 && surfaceSize.height < 200);
  const compactMode =
    !microMode &&
    ((surfaceSize.width > 0 && surfaceSize.width < 500) ||
      (surfaceSize.height > 0 && surfaceSize.height < 320));
  const pillDensity = microMode ? "micro" : compactMode ? "compact" : "full";

  const toCompPoint = (clientX: number, clientY: number) => {
    const overlay = overlayRef.current;
    if (!overlay) return { x: 0, y: 0, normX: 0, normY: 0 };
    const oRect = overlay.getBoundingClientRect();
    const localX = clientX - oRect.left - compRect.left;
    const localY = clientY - oRect.top - compRect.top;
    const clampedX = Math.max(0, Math.min(compRect.width, localX));
    const clampedY = Math.max(0, Math.min(compRect.height, localY));
    const normX = compRect.width > 0 ? clampedX / compRect.width : 0;
    const normY = compRect.height > 0 ? clampedY / compRect.height : 0;
    return {
      x: normX * compWidth,
      y: normY * compHeight,
      normX,
      normY,
    };
  };

  // Clamp comment popover inside overlay viewport bounds (respecting top edge & bottom tool pill)
  const commentPopoverPos = (() => {
    if (!pendingPin) return null;
    const surfW = surfaceSize.width || compRect.width || 320;
    const surfH = surfaceSize.height || compRect.height || 240;
    const popoverW = Math.min(250, Math.max(190, surfW - 16));
    const estimatedH = 122;
    const bottomClearance = 46;
    const rawLeft = compRect.left + pendingPin.normX * compRect.width;
    const minCenter = popoverW / 2 + 8;
    const maxCenter = Math.max(minCenter, surfW - popoverW / 2 - 8);
    const clampedLeft = Math.max(minCenter, Math.min(maxCenter, rawLeft));

    const rawTop = compRect.top + pendingPin.normY * compRect.height;
    const fitsBelow = rawTop + 12 + estimatedH <= surfH - bottomClearance;
    const fitsAbove = rawTop - 12 - estimatedH >= 8;
    const placeAbove = !fitsBelow && (fitsAbove || rawTop > surfH / 2);

    const top = placeAbove
      ? Math.max(estimatedH + 8, Math.min(surfH - bottomClearance, rawTop - 12))
      : Math.max(8, Math.min(Math.max(8, surfH - bottomClearance - estimatedH), rawTop + 12));

    return {
      width: popoverW,
      left: clampedLeft,
      top,
      placeAbove,
    };
  })();

  return createPortal(
    <div
      ref={overlayRef}
      data-cut-web-ui="true"
      className={`absolute inset-0 z-40 ${
        isInteractiveOverlay ? "pointer-events-auto" : "pointer-events-none"
      }`}
      style={overlayTool !== "select" || pendingPin ? { zIndex: 55 } : undefined}
      onPointerDown={(e) => {
        if (!isInteractiveOverlay) return;
        e.stopPropagation();

        if (overlayTool === "draw") {
          if (e.button !== 0) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const pt = toCompPoint(e.clientX, e.clientY);
          setActiveStroke({
            color: drawColor,
            width: drawWidth,
            points: [{ x: pt.x, y: pt.y }],
          });
        } else if (overlayTool === "comment") {
          if (e.button !== 0) return;
          const pt = toCompPoint(e.clientX, e.clientY);
          setPendingPin(pt);
          setCommentNote("");
        }
      }}
      onPointerMove={(e) => {
        if (overlayTool !== "draw" || !activeStroke) return;
        e.stopPropagation();
        const pt = toCompPoint(e.clientX, e.clientY);
        setActiveStroke((prev) =>
          prev
            ? {
                ...prev,
                points: [...prev.points, { x: pt.x, y: pt.y }],
              }
            : null,
        );
      }}
      onPointerUp={(e) => {
        if (overlayTool !== "draw" || !activeStroke) return;
        e.stopPropagation();
        setStrokes((prev) => [...prev, activeStroke]);
        setActiveStroke(null);
      }}
      onPointerCancel={() => {
        if (activeStroke) setActiveStroke(null);
      }}
    >
      {/* Composition-aligned annotation layer */}
      {compRect.width > 0 && compRect.height > 0 && (
        <div
          className="absolute pointer-events-none"
          style={{
            left: `${compRect.left}px`,
            top: `${compRect.top}px`,
            width: `${compRect.width}px`,
            height: `${compRect.height}px`,
          }}
        >
          {overlayTool === "draw" && (
            <div
              className="absolute inset-0 rounded-sm"
              style={{
                border: "1.5px dashed rgba(167, 139, 250, 0.7)",
                cursor: "crosshair",
              }}
            />
          )}
          {overlayTool === "comment" && (
            <div
              className="absolute inset-0 rounded-sm"
              style={{
                border: "1.5px dashed rgba(245, 158, 11, 0.7)",
                cursor: "crosshair",
              }}
            />
          )}

          {/* SVG strokes */}
          {(strokes.length > 0 || activeStroke) && (
            <svg
              viewBox={`0 0 ${compWidth} ${compHeight}`}
              className="absolute inset-0 w-full h-full"
              preserveAspectRatio="none"
            >
              {[...strokes, ...(activeStroke ? [activeStroke] : [])].map((st, idx) => {
                if (st.points.length === 0) return null;
                const d =
                  st.points.length === 1
                    ? `M ${st.points[0]!.x.toFixed(1)} ${st.points[0]!.y.toFixed(1)} l 0.01 0`
                    : st.points
                        .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
                        .join(" ");
                return (
                  <path
                    key={idx}
                    d={d}
                    fill="none"
                    stroke={st.color}
                    strokeWidth={st.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              })}
            </svg>
          )}

          {/* Existing queued comment pins */}
          {commentEdits.map((ed, idx) => (
            <div
              key={ed.id}
              className="absolute -translate-x-1/2 -translate-y-full pointer-events-none"
              style={{
                left: `${(ed.pin?.normX ?? 0.5) * 100}%`,
                top: `${(ed.pin?.normY ?? 0.5) * 100}%`,
              }}
            >
              <div className="cut-pin-badge w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold cut-mono">
                {idx + 1}
              </div>
            </div>
          ))}

          {/* Pin dot marker */}
          {pendingPin && (
            <div
              className="absolute pointer-events-none"
              style={{
                left: `${pendingPin.normX * 100}%`,
                top: `${pendingPin.normY * 100}%`,
              }}
            >
              <div
                className="w-3 h-3 rounded-full -translate-x-1/2 -translate-y-1/2"
                style={{
                  background: "var(--cut-accent-amber)",
                  border: "2px solid #ffffff",
                  boxShadow: "0 2px 6px rgba(0, 0, 0, 0.35)",
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Clamped Comment Pin Popover */}
      {pendingPin && commentPopoverPos && (
        <div
          data-testid="annotation-comment-popover"
          className="cut-canvas-popover absolute pointer-events-auto z-50 rounded-xl p-2.5 space-y-2"
          style={{
            width: `${commentPopoverPos.width}px`,
            left: `${commentPopoverPos.left}px`,
            top: `${commentPopoverPos.top}px`,
            transform: commentPopoverPos.placeAbove
              ? "translate(-50%, -100%)"
              : "translate(-50%, 0)",
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between text-[11px] cut-mono">
            <span style={{ color: "var(--cut-accent-amber)" }}>
              {l("打点", "Pin")} ({Math.round(pendingPin.normX * 100)}%, {Math.round(pendingPin.normY * 100)}%)
            </span>
            <button
              type="button"
              onClick={() => setPendingPin(null)}
              className="cut-btn-ghost p-0.5"
              aria-label={l("取消打点", "Cancel pin")}
            >
              <X size={11} />
            </button>
          </div>
          <input
            type="text"
            autoFocus
            value={commentNote}
            onChange={(e) => setCommentNote(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSaveComment();
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setPendingPin(null);
              }
            }}
            placeholder={l("这里希望怎么修改？", "What should change here?")}
            className="cut-input w-full h-7 px-2 text-[12px]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setPendingPin(null)}
              className="cut-btn-secondary h-6 px-2 text-[11px]"
            >
              {l("取消", "Cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleSaveComment()}
              className="cut-btn-primary h-6 px-2.5 text-[11px]"
            >
              {l("添加打点", "Add Pin")}
            </button>
          </div>
        </div>
      )}

      {/* Draw Toolbar: clears Studio's 36px top-right SnapToolbar on narrow preview panes (< 560px) */}
      {overlayTool === "draw" && (
        <div
          data-annotation-draw-toolbar="true"
          className={`cut-canvas-toolbar pointer-events-auto absolute ${
            surfaceSize.width > 0 && surfaceSize.width < 560
              ? "top-11 left-2 right-2"
              : "top-2 left-2 max-w-[calc(100%-16px)]"
          } z-50 h-8 flex items-center gap-1 whitespace-nowrap rounded-lg px-1.5 overflow-x-auto cut-scroll`}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1 shrink-0">
            {STROKE_COLORS.map((col) => {
              const isSelected = drawColor === col;
              const neutralBorder =
                col === "#18181b"
                  ? "rgba(255, 255, 255, 0.42)"
                  : col === "#ffffff"
                    ? "rgba(28, 25, 23, 0.3)"
                    : "var(--cut-border-light)";
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => setDrawColor(col)}
                  className="w-3.5 h-3.5 rounded-full shrink-0 transition-transform"
                  style={{
                    background: col,
                    border: isSelected
                      ? "2px solid var(--cut-heading)"
                      : `1.5px solid ${neutralBorder}`,
                    boxShadow: isSelected ? "0 0 0 1px var(--cut-accent-green)" : "none",
                    transform: isSelected ? "scale(1.15)" : "scale(1)",
                  }}
                  aria-label={l(`画笔颜色 ${col}`, `Stroke color ${col}`)}
                />
              );
            })}
          </div>

          <span className="cut-canvas-pill-divider h-3.5 w-px shrink-0" />

          {/* Compact 3-step stroke width selector */}
          <div className="flex items-center gap-0.5 shrink-0" aria-label={l("画笔粗细", "Stroke width")}>
            {STROKE_WIDTHS.map((w) => {
              const active = drawWidth === w;
              const dotPx = w === 3 ? 4 : w === 6 ? 6 : 8;
              return (
                <button
                  key={w}
                  type="button"
                  onClick={() => setDrawWidth(w)}
                  aria-pressed={active}
                  title={l(`画笔粗细 ${w}px`, `Stroke width ${w}px`)}
                  className="w-5 h-5 rounded inline-flex items-center justify-center transition-colors"
                  style={{
                    background: active ? "var(--cut-surface2)" : "transparent",
                    border: `1px solid ${active ? "var(--cut-border-light)" : "transparent"}`,
                  }}
                >
                  <span
                    className="rounded-full"
                    style={{
                      width: `${dotPx}px`,
                      height: `${dotPx}px`,
                      background: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                    }}
                  />
                </button>
              );
            })}
          </div>

          <span className="cut-canvas-pill-divider h-3.5 w-px shrink-0" />

          <button
            type="button"
            disabled={strokes.length === 0}
            onClick={() => setStrokes((s) => s.slice(0, -1))}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center shrink-0"
            title={l("撤销上一笔 (⌘/Ctrl+Z)", "Undo stroke (⌘/Ctrl+Z)")}
            aria-label={l("撤销上一笔", "Undo stroke")}
          >
            <ArrowCounterClockwise size={12} />
          </button>
          <button
            type="button"
            disabled={strokes.length === 0}
            onClick={() => setStrokes([])}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center shrink-0"
            title={l("清空涂鸦", "Clear strokes")}
            aria-label={l("清空涂鸦", "Clear strokes")}
          >
            <Trash size={12} />
          </button>

          {strokes.length > 0 && (
            <span
              data-annotation-stroke-count={strokes.length}
              className="cut-mono text-[10px] px-1.5 py-0.5 rounded shrink-0"
              style={{
                background: "var(--cut-accent-green-light)",
                border: "1px solid var(--cut-accent-green-border)",
                color: "var(--cut-accent-green)",
              }}
              title={l(`已绘制 ${strokes.length} 笔`, `${strokes.length} stroke(s) drawn`)}
            >
              {strokes.length}
            </span>
          )}

          <input
            type="text"
            value={drawNote}
            onChange={(e) => setDrawNote(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter" && strokes.length > 0) {
                e.preventDefault();
                void handleSaveDrawing();
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setStrokes([]);
                setDrawNote("");
                setOverlayTool("select");
              }
            }}
            placeholder={l("涂鸦批注说明…", "Sketch note…")}
            className="cut-input h-6 px-2 text-[11px] flex-1 min-w-[64px] max-w-[148px]"
          />

          <button
            type="button"
            disabled={strokes.length === 0 || savingDraw}
            onClick={() => void handleSaveDrawing()}
            className="cut-btn-primary h-6 px-2 text-[11px] inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
          >
            {savingDraw ? <SpinnerGap size={11} className="animate-spin" /> : <Check size={11} />}
            {l("保存", "Save")}
          </button>

          <button
            type="button"
            onClick={() => {
              setStrokes([]);
              setDrawNote("");
              setOverlayTool("select");
            }}
            className="cut-btn-ghost h-6 px-1.5 inline-flex items-center justify-center shrink-0"
            title={l("退出涂鸦模式 (Esc)", "Cancel Draw (Esc)")}
            aria-label={l("退出涂鸦模式", "Cancel Draw")}
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Range Interval Popover */}
      {overlayTool === "range" && (
        <div
          data-testid="annotation-range-popover"
          className="cut-canvas-popover pointer-events-auto absolute bottom-14 left-1/2 -translate-x-1/2 z-50 w-[min(324px,calc(100%-16px))] max-h-[calc(100%-64px)] overflow-y-auto cut-scroll rounded-xl p-3 space-y-2.5"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium">
            <span className="inline-flex items-center gap-1.5" style={{ color: "var(--cut-heading)" }}>
              <Clock size={13} style={{ color: "var(--cut-accent-green)" }} />
              {l("标记时间轴区间", "Annotate Timeline Interval")}
            </span>
            <div className="flex items-center gap-1.5">
              {rangeValid && (
                <span
                  data-testid="annotation-range-duration"
                  className="text-[10px] cut-mono px-1.5 py-0.5 rounded"
                  style={{
                    background: "var(--cut-accent-green-light)",
                    border: "1px solid var(--cut-accent-green-border)",
                    color: "var(--cut-accent-green)",
                  }}
                >
                  Δ {rangeDurationSec.toFixed(2)}s
                </span>
              )}
              <button
                type="button"
                onClick={() => setOverlayTool("select")}
                className="cut-btn-ghost h-5 w-5 inline-flex items-center justify-center"
                aria-label={l("关闭时间段弹窗", "Close range popover")}
              >
                <X size={12} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                  {l("开始 (秒)", "Start (s)")}
                </label>
                <button
                  type="button"
                  onClick={() => setRangeStart(usePlayerStore.getState().currentTime.toFixed(2))}
                  className="text-[9.5px] cut-mono hover:underline"
                  style={{ color: "var(--cut-accent-blue)" }}
                >
                  {l("当前帧", "Now")}
                </button>
              </div>
              <input
                type="number"
                step="0.1"
                min="0"
                aria-label={l("开始时间（秒）", "Start time (seconds)")}
                value={rangeStart}
                onChange={(e) => setRangeStart(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && rangeValid) {
                    e.preventDefault();
                    void handleSaveRange();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setOverlayTool("select");
                  }
                }}
                className="cut-input w-full h-7 px-2 text-[12px] cut-mono"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                  {l("结束 (秒)", "End (s)")}
                </label>
                <button
                  type="button"
                  onClick={() => setRangeEnd(usePlayerStore.getState().currentTime.toFixed(2))}
                  className="text-[9.5px] cut-mono hover:underline"
                  style={{ color: "var(--cut-accent-blue)" }}
                >
                  {l("当前帧", "Now")}
                </button>
              </div>
              <input
                type="number"
                step="0.1"
                min="0"
                aria-label={l("结束时间（秒）", "End time (seconds)")}
                value={rangeEnd}
                onChange={(e) => setRangeEnd(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && rangeValid) {
                    e.preventDefault();
                    void handleSaveRange();
                  } else if (e.key === "Escape") {
                    e.stopPropagation();
                    setOverlayTool("select");
                  }
                }}
                className="cut-input w-full h-7 px-2 text-[12px] cut-mono"
              />
            </div>
          </div>

          {!rangeValid && (
            <div
              role="alert"
              className="text-[10.5px] px-2 py-1 rounded"
              style={{
                background: "var(--cut-accent-red-light)",
                border: "1px solid var(--cut-accent-red-border)",
                color: "var(--cut-accent-red)",
              }}
            >
              {l("结束时间必须大于开始时间。", "End time must be greater than start time.")}
            </div>
          )}

          <input
            type="text"
            value={rangeNote}
            onChange={(e) => setRangeNote(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter" && rangeValid) {
                e.preventDefault();
                void handleSaveRange();
              } else if (e.key === "Escape") {
                e.stopPropagation();
                setOverlayTool("select");
              }
            }}
            placeholder={l("输入针对该时间段的修改要求…", "Instruction for this time interval…")}
            className="cut-input w-full h-7 px-2 text-[12px]"
          />

          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setOverlayTool("select")}
              className="cut-btn-secondary h-7 px-2.5 text-[11.5px]"
            >
              {l("取消", "Cancel")}
            </button>
            <button
              type="button"
              disabled={!rangeValid}
              onClick={() => void handleSaveRange()}
              className="cut-btn-primary h-7 px-3 text-[11.5px]"
            >
              {l("添加时间段", "Add Range")}
            </button>
          </div>
        </div>
      )}

      {/* Status Toast: bottom-left away from Studio's top-right toolbar icons */}
      {statusNotice && (
        <div className="cut-canvas-toast pointer-events-none absolute bottom-12 left-2 z-50 px-2.5 py-1 rounded-md text-[11px] cut-mono">
          {statusNotice}
        </div>
      )}

      {/* Bottom-Center Floating Tool Pill: 3-tier responsive compaction (full / compact / micro icon-only) */}
      <div
        data-pill-density={pillDensity}
        className={`cut-canvas-pill pointer-events-auto absolute ${microMode ? "bottom-1.5 px-1 py-0.5" : compactMode ? "bottom-2 px-1.5 py-0.5" : "bottom-2.5 px-1.5 py-1"} left-1/2 -translate-x-1/2 z-50 max-w-[calc(100%-12px)] flex items-center gap-0.5 rounded-full whitespace-nowrap overflow-x-auto cut-scroll`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {(
          [
            { id: "select", label: l("选择", "Select"), key: "V", icon: CursorClick },
            { id: "draw", label: l("涂鸦", "Draw"), key: "D", icon: PencilSimple },
            { id: "comment", label: l("打点", "Comment"), key: "C", icon: MapPin },
            { id: "range", label: l("区间", "Range"), key: "R", icon: Clock },
          ] as const
        ).map((tool) => {
          const Icon = tool.icon;
          const active = overlayTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              data-overlay-tool={tool.id}
              data-active={active ? "true" : "false"}
              aria-pressed={active}
              onClick={() => activateTool(tool.id)}
              aria-label={tool.label}
              className={`cut-canvas-pill-btn ${microMode ? "h-6 w-6 justify-center" : compactMode ? "h-6 px-1.5 text-[10.5px] gap-1" : "h-6 px-2.5 text-[11.5px] gap-1.5"} rounded-full inline-flex items-center shrink-0`}
              title={`${tool.label} (${tool.key})`}
            >
              <Icon size={microMode ? 12 : compactMode ? 11 : 13} className="shrink-0" />
              {!microMode && <span>{tool.label}</span>}
              {!microMode && !compactMode && (
                <span className="text-[9.5px] cut-mono opacity-60">{tool.key}</span>
              )}
            </button>
          );
        })}

        <span className="cut-canvas-pill-divider h-3.5 w-px mx-0.5 shrink-0" />

        <button
          type="button"
          data-overlay-tool="pin"
          disabled={pinningSelection}
          onClick={() => void handlePinSelection()}
          aria-label={l("标记所选元素", "Pin selected element")}
          className={`cut-canvas-pill-pin ${microMode ? "h-6 px-1.5 gap-0.5 text-[10px]" : compactMode ? "h-6 px-1.5 text-[10.5px] gap-1" : "h-6 px-2.5 text-[11.5px] gap-1.5"} rounded-full font-medium inline-flex items-center shrink-0 whitespace-nowrap transition-colors`}
          title={l("将当前在工作台选中的元素加入待发送编辑", "Pin currently selected Studio element as a Pending Video Edit")}
        >
          {pinningSelection ? (
            <SpinnerGap size={11} className="animate-spin shrink-0" />
          ) : (
            <Crosshair size={microMode ? 11 : compactMode ? 11 : 13} className="shrink-0" />
          )}
          <span>
            {microMode
              ? l("标记", "Pin")
              : compactMode
                ? l("+ 标记", "+ Pin")
                : l("+ 标记选中", "+ Pin Selected")}
          </span>
        </button>
      </div>
    </div>,
    surfaceEl,
  );
}
