import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { usePreviewCompositionRect, usePreviewIframeStore } from "@cut/studio";
import {
  Check,
  Cursor,
  FastForward,
  Lightning,
  Pause,
  Play,
  Sparkle,
  X,
} from "@phosphor-icons/react";
import { useI18n } from "../../lib/i18n";
import {
  localizeRehearsalSummary,
  localizeRehearsalTargetLabel,
  localizeRehearsalTelemetryLabel,
  localizeRehearsalVerb,
  type RehearsalDescriptor,
  type RehearsalTargetBox,
  type RehearsalTone,
} from "../../lib/rehearsalDescriptor";
import { registerRehearsalShortcuts } from "../../lib/rehearsalShortcuts";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useUiStore } from "../../stores/uiStore";

interface AgentRehearsalOverlayProps {
  studioRootRef: React.RefObject<HTMLDivElement | null>;
}

interface OverlayPixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
  isFallback: boolean;
}

function tonePalette(tone: RehearsalTone): {
  stroke: string;
  glow: string;
  tint: string;
  badgeBg: string;
  badgeText: string;
} {
  switch (tone) {
    case "emerald":
      return {
        stroke: "#22c55e",
        glow: "rgba(34, 197, 94, 0.36)",
        tint: "rgba(34, 197, 94, 0.14)",
        badgeBg: "rgba(16, 36, 24, 0.92)",
        badgeText: "#86efac",
      };
    case "violet":
      return {
        stroke: "#a78bfa",
        glow: "rgba(167, 139, 250, 0.36)",
        tint: "rgba(167, 139, 250, 0.15)",
        badgeBg: "rgba(28, 22, 46, 0.92)",
        badgeText: "#ddd6fe",
      };
    case "amber":
      return {
        stroke: "#f59e0b",
        glow: "rgba(245, 158, 11, 0.38)",
        tint: "rgba(245, 158, 11, 0.14)",
        badgeBg: "rgba(42, 28, 12, 0.92)",
        badgeText: "#fde68a",
      };
    case "red":
      return {
        stroke: "#ef4444",
        glow: "rgba(239, 68, 68, 0.38)",
        tint: "rgba(239, 68, 68, 0.15)",
        badgeBg: "rgba(44, 16, 18, 0.92)",
        badgeText: "#fca5a5",
      };
    case "cyan":
    default:
      return {
        stroke: "#38bdf8",
        glow: "rgba(56, 189, 248, 0.36)",
        tint: "rgba(56, 189, 248, 0.14)",
        badgeBg: "rgba(12, 30, 44, 0.92)",
        badgeText: "#bae6fd",
      };
  }
}

function mapBoxToOverlay(
  box: RehearsalTargetBox | undefined | null,
  compRect: { width: number; height: number; scaleX: number; scaleY: number },
): OverlayPixelBox {
  if (box && box.width > 2 && box.height > 2 && compRect.width > 0 && compRect.height > 0) {
    const sx = compRect.scaleX > 0 ? compRect.scaleX : 1;
    const sy = compRect.scaleY > 0 ? compRect.scaleY : 1;
    return {
      left: box.x * sx,
      top: box.y * sy,
      width: Math.max(24, box.width * sx),
      height: Math.max(18, box.height * sy),
      isFallback: false,
    };
  }
  const w = Math.max(140, compRect.width * 0.44);
  const h = Math.max(54, compRect.height * 0.18);
  return {
    left: Math.max(8, (compRect.width - w) / 2),
    top: Math.max(8, (compRect.height - h) / 2),
    width: Math.min(w, Math.max(80, compRect.width - 16)),
    height: Math.min(h, Math.max(40, compRect.height - 16)),
    isFallback: true,
  };
}

function scalePxCss(raw: string | undefined, scale: number, minPx = 7): string | undefined {
  if (!raw) return undefined;
  const m = /^(-?[\d.]+)px$/i.exec(raw.trim());
  if (!m) return raw;
  const n = Number.parseFloat(m[1]!);
  if (!Number.isFinite(n)) return raw;
  return `${Math.max(minPx, n * scale).toFixed(1)}px`;
}

function buildGhostTypographyStyle(
  descriptor: RehearsalDescriptor,
  scaleY: number,
): CSSProperties {
  const base = descriptor.target?.styles ?? {};
  const inline = descriptor.target?.inlineStyles ?? {};
  const next = descriptor.nextStyles ?? {};

  const pick = (kebab: string, camel: string): string | undefined =>
    next[kebab] ?? next[camel] ?? inline[kebab] ?? inline[camel] ?? base[kebab] ?? base[camel];

  const fontSize =
    scalePxCss(pick("font-size", "fontSize"), scaleY, 7) ?? `${Math.max(10, 36 * scaleY).toFixed(1)}px`;
  const letterSpacing = scalePxCss(pick("letter-spacing", "letterSpacing"), scaleY, -4);
  const borderRadius = scalePxCss(pick("border-radius", "borderRadius"), scaleY, 0);
  const color = pick("color", "color") ?? "#f5f5f5";
  const background =
    next["background"] ??
    next["background-color"] ??
    next["backgroundColor"] ??
    inline["background"] ??
    inline["backgroundColor"];
  const fontFamily = pick("font-family", "fontFamily");
  const fontWeight = pick("font-weight", "fontWeight") ?? "600";
  const lineHeight = pick("line-height", "lineHeight") ?? "1.12";
  const textAlign = pick("text-align", "textAlign") as CSSProperties["textAlign"] | undefined;
  const textTransform = pick("text-transform", "textTransform") as CSSProperties["textTransform"] | undefined;
  const fontStyle = pick("font-style", "fontStyle");

  return {
    fontSize,
    letterSpacing,
    borderRadius,
    color,
    background: background && background !== "rgba(0, 0, 0, 0)" ? background : undefined,
    fontFamily,
    fontWeight,
    lineHeight,
    textAlign,
    textTransform,
    fontStyle,
  };
}

function floatingTagStyle(
  mapped: OverlayPixelBox,
  compWidth: number,
  compHeight: number,
): { alignRight: boolean; placeBelow: boolean; maxWidth: number } {
  const centerX = mapped.left + mapped.width / 2;
  const alignRight = centerX > compWidth * 0.55;
  const avail = alignRight ? mapped.left + mapped.width - 4 : compWidth - mapped.left - 4;
  const placeBelow = mapped.top < 26 && mapped.top + mapped.height + 28 < compHeight;
  return {
    alignRight,
    placeBelow,
    maxWidth: Math.max(108, Math.min(compWidth - 12, avail)),
  };
}

function parseNumericProp(props: Record<string, unknown> | undefined, key: string): number | null {
  if (!props || !(key in props)) return null;
  const v = props[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = /^(-?[\d.]+)/.exec(v.trim());
    if (m) {
      const n = Number.parseFloat(m[1]!);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function CornerBrackets({ color, size = 8 }: { color: string; size?: number }) {
  const common: CSSProperties = {
    position: "absolute",
    width: size,
    height: size,
    borderColor: color,
    borderStyle: "solid",
    pointerEvents: "none",
  };
  return (
    <>
      <span style={{ ...common, top: -1, left: -1, borderWidth: "2px 0 0 2px" }} />
      <span style={{ ...common, top: -1, right: -1, borderWidth: "2px 2px 0 0" }} />
      <span style={{ ...common, bottom: -1, left: -1, borderWidth: "0 0 2px 2px" }} />
      <span style={{ ...common, bottom: -1, right: -1, borderWidth: "0 2px 2px 0" }} />
    </>
  );
}

export function AgentRehearsalOverlay({ studioRootRef }: AgentRehearsalOverlayProps) {
  const { locale, l } = useI18n();
  const previewIframe = usePreviewIframeStore((s) => s.iframe);
  const overlayTool = useUiStore((s) => s.overlayTool);
  const {
    mode,
    turboDelaySec,
    queue,
    remoteQueuedCount,
    paused,
    remainingMs,
    totalDelayMs,
    recentFeedback,
    telemetryPulse,
    acceptActive,
    declineActive,
    togglePause,
    setMode,
  } = useRehearsalStore();

  const [surfaceEl, setSurfaceEl] = useState<HTMLElement | null>(null);
  const [surfaceSize, setSurfaceSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const ghostElRef = useRef<HTMLDivElement | null>(null);
  const [measuredGhostCorner, setMeasuredGhostCorner] = useState<{
    callId: string;
    right: number;
    bottom: number;
  } | null>(null);
  const compRect = usePreviewCompositionRect(overlayRef, previewIframe);

  const activeItem = queue[0] ?? null;
  const queuedCount = Math.max(remoteQueuedCount, Math.max(0, queue.length - 1));

  // Measure the actual rendered text/style ghost box so the AI cursor anchors
  // cleanly outside its real bottom-right corner even when replacement text expands wider.
  useLayoutEffect(() => {
    if (
      !activeItem ||
      (activeItem.descriptor.toolName !== "studio_set_text" &&
        activeItem.descriptor.toolName !== "studio_set_style")
    ) {
      setMeasuredGhostCorner(null);
      return;
    }
    const overlay = overlayRef.current;
    const ghost = ghostElRef.current;
    if (!overlay || !ghost) return;
    const updateCorner = () => {
      const oRect = overlay.getBoundingClientRect();
      const gRect = ghost.getBoundingClientRect();
      if (gRect.width > 1 && gRect.height > 1) {
        setMeasuredGhostCorner({
          callId: activeItem.callId,
          right: gRect.right - oRect.left,
          bottom: gRect.bottom - oRect.top,
        });
      }
    };
    updateCorner();
    const ro = new ResizeObserver(updateCorner);
    ro.observe(ghost);
    return () => ro.disconnect();
  }, [
    activeItem?.callId,
    activeItem?.descriptor.toolName,
    activeItem?.descriptor.nextText,
    compRect.left,
    compRect.top,
    compRect.width,
    compRect.height,
  ]);

  // Locate `[data-preview-pan-surface="true"]` inside StudioApp
  useEffect(() => {
    const root = studioRootRef.current;
    if (!root) return;

    const findSurface = () => {
      const found = root.querySelector<HTMLElement>('[data-preview-pan-surface="true"]');
      setSurfaceEl((prev) => (prev === found ? prev : found));
    };

    findSurface();
    const observer = new MutationObserver(findSurface);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [studioRootRef, previewIframe]);

  useEffect(() => {
    if (!surfaceEl) return;
    const update = () => {
      setSurfaceSize({ width: surfaceEl.clientWidth, height: surfaceEl.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(surfaceEl);
    return () => ro.disconnect();
  }, [surfaceEl]);

  // Priority keyboard shortcuts while an operation is actively rehearsing:
  // A = Accept / Apply immediately, D or Esc = Quick Decline, P = Pause/Resume (Turbo)
  // Kept mounted across consecutive operations so rapid A / D stepping never hits a re-bind gap.
  useEffect(() => registerRehearsalShortcuts(), []);

  // Compute cursor target coordinate inside overlay surface
  // Anchor cleanly at the bottom-right corner handle of target boxes so preview text stays 100% unobstructed.
  const cursorTarget = useMemo(() => {
    const hasComp = compRect.width > 10 && compRect.height > 10;
    const surfW = surfaceSize.width || compRect.width || 360;
    const surfH = surfaceSize.height || compRect.height || 300;
    const clamp = (x: number, y: number) => ({
      x: Math.max(18, Math.min(Math.max(40, surfW - 24), x)),
      y: Math.max(52, Math.min(Math.max(76, surfH - 64), y)),
    });

    if (activeItem) {
      const desc = activeItem.descriptor;
      if (desc.seek && hasComp) {
        const pct = Math.max(0.04, Math.min(0.96, desc.seek.toTime / Math.max(desc.seek.duration, 0.1)));
        const barLeft = compRect.left + compRect.width * 0.08;
        const barWidth = compRect.width * 0.84;
        return clamp(barLeft + barWidth * pct, compRect.top + compRect.height - 62);
      }
      if (desc.transform && hasComp) {
        const mapped = mapBoxToOverlay(desc.transform.after, compRect);
        return clamp(
          compRect.left + mapped.left + mapped.width + 2,
          compRect.top + mapped.top + mapped.height - 2,
        );
      }
      if (desc.target && hasComp) {
        if (
          measuredGhostCorner &&
          measuredGhostCorner.callId === activeItem.callId &&
          (desc.toolName === "studio_set_text" || desc.toolName === "studio_set_style")
        ) {
          return clamp(measuredGhostCorner.right + 3, measuredGhostCorner.bottom + 2);
        }
        const mapped = mapBoxToOverlay(desc.target.box, compRect);
        return clamp(
          compRect.left + mapped.left + mapped.width + 3,
          compRect.top + mapped.top + mapped.height + 2,
        );
      }
      if (hasComp) {
        return clamp(compRect.left + compRect.width * 0.56, compRect.top + compRect.height * 0.52);
      }
    }

    if (telemetryPulse && hasComp) {
      if (telemetryPulse.box && telemetryPulse.box.width > 2) {
        const mapped = mapBoxToOverlay(telemetryPulse.box, compRect);
        return clamp(
          compRect.left + mapped.left + mapped.width + 2,
          compRect.top + mapped.top + mapped.height - 2,
        );
      }
      return clamp(compRect.left + compRect.width * 0.5, compRect.top + compRect.height * 0.48);
    }

    if (recentFeedback && hasComp) {
      const desc = recentFeedback.descriptor;
      const box = desc.transform?.after ?? desc.target?.box;
      if (box && box.width > 2) {
        const mapped = mapBoxToOverlay(box, compRect);
        return clamp(
          compRect.left + mapped.left + mapped.width + 2,
          compRect.top + mapped.top + mapped.height - 2,
        );
      }
      return clamp(compRect.left + compRect.width * 0.55, compRect.top + compRect.height * 0.52);
    }

    return null;
  }, [activeItem, telemetryPulse, recentFeedback, compRect, surfaceSize, measuredGhostCorner]);

  if (!surfaceEl) return null;

  const hasVisualActivity = Boolean(activeItem || recentFeedback || telemetryPulse);
  if (!hasVisualActivity) return null;

  const effectiveSurfW = surfaceSize.width || compRect.width || 480;
  const effectiveSurfH = surfaceSize.height || compRect.height || 320;
  // Compact 2-row HUD when preview pane is narrow (< 520px); always clears Studio's 36px top-right icon bar
  const isNarrowHud = effectiveSurfW < 520;
  const isWideLeftHud = effectiveSurfW >= 620 && overlayTool !== "draw";

  // Smart dodge: if the ghost preview sits near the top of the preview surface (e.g. transform moving upward),
  // place the HUD cleanly above the bottom tool pill so it never obscures the ghost element!
  const targetTopInSurface = (() => {
    if (!activeItem || compRect.height <= 10 || activeItem.descriptor.seek) return null;
    const targetBox = activeItem.descriptor.transform?.after ?? activeItem.descriptor.target?.box;
    if (!targetBox || targetBox.height <= 2) return null;
    const mapped = mapBoxToOverlay(targetBox, compRect);
    return compRect.top + mapped.top;
  })();
  const dodgeToBottom =
    !isWideLeftHud &&
    effectiveSurfH >= 250 &&
    targetTopInSurface !== null &&
    targetTopInSurface < 152;

  const hudTopOffset = isWideLeftHud ? 10 : 46;
  const pillTargetW = 168;
  const cursorRoomRight = cursorTarget ? Math.max(0, effectiveSurfW - cursorTarget.x - 18) : pillTargetW;
  const cursorRoomLeft = cursorTarget ? Math.max(0, cursorTarget.x - 10) : 0;
  const flipCursorPillLeft = cursorTarget
    ? cursorRoomRight < pillTargetW && cursorRoomLeft > cursorRoomRight
    : false;
  const cursorPillMaxW = Math.max(
    84,
    Math.min(pillTargetW, flipCursorPillLeft ? cursorRoomLeft : cursorRoomRight),
  );

  const activeDesc = activeItem?.descriptor ?? null;
  const activeTone = activeDesc
    ? mode === "approve" && activeItem?.status === "previewing" && activeDesc.tone !== "red"
      ? tonePalette("amber")
      : tonePalette(activeDesc.tone)
    : recentFeedback
      ? tonePalette(recentFeedback.outcome === "declined" ? "red" : "emerald")
      : tonePalette("cyan");

  const isApplying = activeItem?.status === "applying";
  const ghostOpacity = isApplying ? 0.96 : 0.58;
  const countdownRatio =
    mode === "turbo" && totalDelayMs > 0
      ? Math.max(0, Math.min(1, remainingMs / totalDelayMs))
      : 1;
  const countdownLabel = `${(Math.max(0, remainingMs) / 1000).toFixed(1)}s`;

  const cursorAccent = activeItem
    ? isApplying
      ? "#4ade80"
      : mode === "approve"
        ? "#f59e0b"
        : activeTone.stroke
    : recentFeedback
      ? recentFeedback.outcome === "declined"
        ? "#ef4444"
        : "#22c55e"
      : "#38bdf8";

  const localizedVerb = activeDesc
    ? localizeRehearsalVerb(activeDesc.toolName, activeDesc.verb, locale)
    : "";
  const localizedSummary = activeDesc ? localizeRehearsalSummary(activeDesc, locale) : "";
  const localizedTargetLabel = activeDesc
    ? localizeRehearsalTargetLabel(activeDesc.targetLabel, locale)
    : "";

  const cursorBadgeText = activeItem
    ? isApplying
      ? `${l("应用中", "Applying")} · ${localizedVerb}`
      : mode === "approve"
        ? `${l("待审批", "Approve")} · ${localizedVerb}`
        : `${l("预演中", "Preview")} · ${localizedVerb}`
    : recentFeedback
      ? recentFeedback.outcome === "declined"
        ? l("已拒绝", "Declined")
        : l("已应用", "Applied")
      : telemetryPulse?.label
        ? localizeRehearsalTelemetryLabel(telemetryPulse.label, locale)
        : l("AI 智能体", "AI Agent");

  return createPortal(
    <div
      ref={overlayRef}
      data-cut-web-ui="true"
      data-rehearsal-overlay="true"
      data-rehearsal-state={
        activeItem ? activeItem.status : recentFeedback ? recentFeedback.outcome : "telemetry"
      }
      className="absolute inset-0 z-[45] pointer-events-none overflow-hidden select-none"
    >
      {/* ── Layer 1: Composition-Aligned Translucent Ghost Previews ─────────── */}
      {compRect.width > 0 && compRect.height > 0 && (
        <div
          data-rehearsal-surface="true"
          className="absolute pointer-events-none"
          style={{
            left: `${compRect.left}px`,
            top: `${compRect.top}px`,
            width: `${compRect.width}px`,
            height: `${compRect.height}px`,
          }}
        >
          {/* Read-only Telemetry Trace (studio_look / studio_inspect / studio_frame) */}
          {!activeItem && telemetryPulse && (
            <>
              {telemetryPulse.kind === "scan" && (
                <div
                  data-rehearsal-telemetry="scan"
                  className="absolute inset-2 rounded-md cut-rehearsal-fade"
                  style={{
                    border: "1px dashed rgba(56, 189, 248, 0.45)",
                    background:
                      "linear-gradient(180deg, rgba(56, 189, 248, 0.08) 0%, transparent 45%, rgba(56, 189, 248, 0.05) 100%)",
                  }}
                >
                  <CornerBrackets color="#38bdf8" size={14} />
                </div>
              )}

              {telemetryPulse.kind === "capture" && (
                <div
                  data-rehearsal-telemetry="capture"
                  className="absolute inset-3 rounded-sm cut-rehearsal-fade"
                  style={{
                    border: "1.5px solid rgba(56, 189, 248, 0.55)",
                    boxShadow: "inset 0 0 28px rgba(56, 189, 248, 0.14)",
                  }}
                >
                  <CornerBrackets color="#38bdf8" size={16} />
                </div>
              )}

              {telemetryPulse.kind === "inspect" && telemetryPulse.box && (
                (() => {
                  const mapped = mapBoxToOverlay(telemetryPulse.box, compRect);
                  return (
                    <div
                      data-rehearsal-telemetry="inspect"
                      className="absolute rounded-md cut-rehearsal-fade"
                      style={{
                        left: mapped.left,
                        top: mapped.top,
                        width: mapped.width,
                        height: mapped.height,
                        border: "1.5px dashed rgba(56, 189, 248, 0.8)",
                        background: "rgba(56, 189, 248, 0.10)",
                      }}
                    >
                      <CornerBrackets color="#38bdf8" size={7} />
                    </div>
                  );
                })()
              )}
            </>
          )}

          {/* Post-commit / Post-decline Brief Flash Feedback */}
          {!activeItem && recentFeedback && (() => {
            const box = recentFeedback.descriptor.transform?.after ?? recentFeedback.descriptor.target?.box;
            const mapped = mapBoxToOverlay(box, compRect);
            const isDeclined = recentFeedback.outcome === "declined";
            const col = isDeclined ? "#ef4444" : "#22c55e";
            return (
              <div
                data-rehearsal-feedback={recentFeedback.outcome}
                className="absolute rounded-md cut-rehearsal-fade"
                style={{
                  left: mapped.left,
                  top: mapped.top,
                  width: mapped.width,
                  height: mapped.height,
                  border: `1.5px solid ${col}`,
                  background: isDeclined ? "rgba(239, 68, 68, 0.12)" : "rgba(34, 197, 94, 0.12)",
                  boxShadow: `0 0 22px ${isDeclined ? "rgba(239,68,68,0.28)" : "rgba(34,197,94,0.28)"}`,
                }}
              />
            );
          })()}

          {/* Active Mutating Tool Call Ghost Previews */}
          {activeItem && activeDesc && (
            <>
              {/* 1. studio_set_text & studio_set_style Translucent Element Ghost */}
              {(activeDesc.toolName === "studio_set_text" ||
                activeDesc.toolName === "studio_set_style") &&
                (() => {
                  const mapped = mapBoxToOverlay(activeDesc.target?.box, compRect);
                  const ghostText =
                    activeDesc.toolName === "studio_set_text"
                      ? activeDesc.nextText ?? ""
                      : activeDesc.target?.text ?? activeDesc.targetLabel;
                  const typoStyle = buildGhostTypographyStyle(
                    activeDesc,
                    compRect.scaleY > 0 ? compRect.scaleY : 1,
                  );
                  const rotDeg = activeDesc.target?.rotationDeg ?? 0;
                  const isCenteredEl =
                    typoStyle.textAlign === "center" ||
                    Math.abs(mapped.left + mapped.width / 2 - compRect.width / 2) <
                      compRect.width * 0.12;
                  const hasNewline = ghostText.includes("\n");
                  const isMultiLine =
                    hasNewline ||
                    mapped.height >
                      (Number.parseFloat(String(typoStyle.fontSize ?? "14")) || 14) * 1.65;
                  const maxGhostW = Math.max(mapped.width, compRect.width - 16);
                  const tagGeom = floatingTagStyle(mapped, compRect.width, compRect.height);
                  const tagCentered =
                    isCenteredEl &&
                    Math.abs(mapped.left + mapped.width / 2 - compRect.width / 2) <
                      compRect.width * 0.26;

                  return (
                    <div
                      ref={ghostElRef}
                      data-rehearsal-ghost={activeDesc.toolName}
                      className="absolute transition-all duration-200"
                      style={{
                        left: isCenteredEl ? mapped.left + mapped.width / 2 : mapped.left,
                        top: mapped.top,
                        transform: isCenteredEl ? "translateX(-50%)" : undefined,
                        width: isMultiLine ? mapped.width : undefined,
                        minWidth: mapped.width,
                        maxWidth: maxGhostW,
                        minHeight: mapped.height,
                      }}
                    >
                      {/* Ghost Preview Frame (opacity expresses pending execution; inherits element rotation) */}
                      <div
                        className={`relative w-full h-full rounded-md px-2 py-0.5 transition-opacity duration-200 ${
                          isApplying ? "" : "cut-rehearsal-hatch"
                        }`}
                        style={{
                          minHeight: mapped.height,
                          opacity: ghostOpacity,
                          transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                          transformOrigin: "center center",
                          border: isApplying
                            ? `2px solid ${activeTone.stroke}`
                            : `1.5px dashed ${activeTone.stroke}`,
                          background: "rgba(9, 11, 15, 0.74)",
                          backdropFilter: "blur(4px)",
                          boxShadow: `0 0 0 1px ${activeTone.glow}, 0 8px 28px rgba(0, 0, 0, 0.42)`,
                        }}
                      >
                        <CornerBrackets color={activeTone.stroke} size={7} />
                        <div
                          className={`w-full h-full flex items-center ${
                            isCenteredEl ? "justify-center" : "justify-start"
                          } overflow-hidden`}
                          style={{
                            ...typoStyle,
                            textShadow: "0 1px 10px rgba(0,0,0,0.55)",
                          }}
                        >
                          <span
                            className={
                              isMultiLine
                                ? "whitespace-pre-wrap break-words block w-full"
                                : "whitespace-nowrap truncate block"
                            }
                          >
                            {ghostText}
                          </span>
                        </div>
                      </div>

                      {/* Upright Clamped Floating Element Diff Tag (never tilts, never overflows edges) */}
                      <div
                        className={`absolute ${
                          tagGeom.placeBelow ? "top-[calc(100%+6px)]" : "-top-6"
                        } ${
                          tagCentered
                            ? "left-1/2 -translate-x-1/2"
                            : tagGeom.alignRight
                              ? "right-0"
                              : "left-0"
                        } inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] cut-mono whitespace-nowrap overflow-hidden shadow-lg`}
                        style={{
                          maxWidth: `${
                            tagCentered
                              ? Math.min(compRect.width - 12, 260)
                              : Math.min(tagGeom.maxWidth, 260)
                          }px`,
                          background: activeTone.badgeBg,
                          border: `1px solid ${activeTone.stroke}`,
                          color: activeTone.badgeText,
                        }}
                      >
                        <span className="uppercase tracking-wider font-semibold shrink-0">
                          {isApplying ? l("应用中", "Applying") : l("效果预览", "Preview")}
                        </span>
                        <span className="opacity-50 shrink-0">·</span>
                        <span className="truncate">{localizedTargetLabel}</span>
                        {activeDesc.chips.slice(0, 1).map((chip, i) => (
                          <span key={i} className="inline-flex items-center gap-1 min-w-0">
                            <span className="opacity-40 shrink-0">·</span>
                            {chip.swatch && (
                              <span
                                className="w-2.5 h-2.5 rounded-full inline-block border border-white/50 shrink-0"
                                style={{ background: chip.swatch }}
                              />
                            )}
                            <span className="opacity-90 truncate">{chip.after ?? chip.label}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })()}

              {/* 2. studio_transform Origin Anchor + Trajectory Arrow + Translucent Destination Ghost */}
              {activeDesc.toolName === "studio_transform" &&
                activeDesc.transform &&
                (() => {
                  const beforeMapped = mapBoxToOverlay(activeDesc.transform.before, compRect);
                  const afterMapped = mapBoxToOverlay(activeDesc.transform.after, compRect);
                  const fromX = beforeMapped.left + beforeMapped.width / 2;
                  const fromY = beforeMapped.top + beforeMapped.height / 2;
                  const toX = afterMapped.left + afterMapped.width / 2;
                  const toY = afterMapped.top + afterMapped.height / 2;
                  const dist = Math.hypot(toX - fromX, toY - fromY);
                  const rotateDeg = activeDesc.transform.rotate ?? 0;
                  const originRot = activeDesc.target?.rotationDeg ?? 0;
                  const tagGeom = floatingTagStyle(afterMapped, compRect.width, compRect.height);
                  const typoStyle = buildGhostTypographyStyle(
                    activeDesc,
                    compRect.scaleY > 0 ? compRect.scaleY : 1,
                  );

                  return (
                    <>
                      {/* Original Position Anchor Outline */}
                      <div
                        className="absolute rounded-md"
                        style={{
                          left: beforeMapped.left,
                          top: beforeMapped.top,
                          width: beforeMapped.width,
                          height: beforeMapped.height,
                          opacity: 0.38,
                          transform: originRot ? `rotate(${originRot}deg)` : undefined,
                          transformOrigin: "center center",
                          border: "1px dashed rgba(255, 255, 255, 0.55)",
                          background: "rgba(255, 255, 255, 0.04)",
                        }}
                      >
                        <span
                          className="absolute -top-4 left-0 text-[9px] cut-mono uppercase px-1 rounded"
                          style={{
                            background: "rgba(10, 10, 12, 0.78)",
                            color: "rgba(255, 255, 255, 0.7)",
                          }}
                        >
                          {l("原位置", "Origin")}
                        </span>
                      </div>

                      {/* Dashed Trajectory Vector */}
                      {dist > 6 && (
                        <svg className="absolute inset-0 w-full h-full overflow-visible">
                          <defs>
                            <marker
                              id="cut-rehearsal-arrow"
                              markerWidth="8"
                              markerHeight="8"
                              refX="6"
                              refY="4"
                              orient="auto"
                            >
                              <path d="M 0 1 L 7 4 L 0 7 z" fill={activeTone.stroke} />
                            </marker>
                          </defs>
                          <line
                            x1={fromX}
                            y1={fromY}
                            x2={toX}
                            y2={toY}
                            stroke={activeTone.stroke}
                            strokeWidth="2"
                            strokeDasharray="6 4"
                            strokeOpacity={isApplying ? 0.95 : 0.78}
                            markerEnd="url(#cut-rehearsal-arrow)"
                            className="cut-rehearsal-march"
                          />
                          <circle
                            cx={fromX}
                            cy={fromY}
                            r="3.5"
                            fill="rgba(255,255,255,0.72)"
                          />
                        </svg>
                      )}

                      {/* Destination Translucent Ghost Silhouette Wrapper (keeps tag upright!) */}
                      <div
                        data-rehearsal-ghost="studio_transform"
                        className="absolute transition-all duration-200"
                        style={{
                          left: afterMapped.left,
                          top: afterMapped.top,
                          width: afterMapped.width,
                          height: afterMapped.height,
                        }}
                      >
                        <div
                          className={`relative w-full h-full rounded-md flex items-center justify-center px-2 overflow-hidden transition-all duration-200 ${
                            isApplying ? "" : "cut-rehearsal-hatch"
                          }`}
                          style={{
                            opacity: ghostOpacity,
                            transform: rotateDeg ? `rotate(${rotateDeg}deg)` : undefined,
                            transformOrigin: "center center",
                            border: isApplying
                              ? `2px solid ${activeTone.stroke}`
                              : `1.5px dashed ${activeTone.stroke}`,
                            background: activeTone.tint,
                            boxShadow: `0 0 24px ${activeTone.glow}`,
                          }}
                        >
                          <CornerBrackets color={activeTone.stroke} size={8} />
                          <span
                            className="font-medium truncate max-w-full"
                            style={{
                              ...typoStyle,
                              fontSize: typoStyle.fontSize ?? "11px",
                              textShadow: "0 1px 6px rgba(0,0,0,0.65)",
                            }}
                          >
                            {activeDesc.target?.text || activeDesc.targetLabel}
                          </span>
                        </div>

                        {/* Upright Clamped Transform Pill */}
                        <div
                          className={`absolute ${
                            tagGeom.placeBelow ? "top-[calc(100%+6px)]" : "-top-6"
                          } ${
                            tagGeom.alignRight ? "right-0" : "left-0"
                          } inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9.5px] cut-mono whitespace-nowrap overflow-hidden shadow-lg`}
                          style={{
                            maxWidth: `${Math.min(tagGeom.maxWidth, 250)}px`,
                            background: activeTone.badgeBg,
                            border: `1px solid ${activeTone.stroke}`,
                            color: activeTone.badgeText,
                          }}
                        >
                          <span className="uppercase font-semibold shrink-0">
                            {isApplying ? l("应用中", "Applying") : l("预演位移", "Ghost Move")}
                          </span>
                          {activeDesc.chips.slice(0, 2).map((c, idx) => (
                            <span key={idx} className="truncate">
                              · {c.after}
                            </span>
                          ))}
                        </div>
                      </div>
                    </>
                  );
                })()}

              {/* 3. studio_select Translucent Reticle Ghost */}
              {activeDesc.toolName === "studio_select" &&
                (() => {
                  const mapped = mapBoxToOverlay(activeDesc.target?.box, compRect);
                  const rotDeg = activeDesc.target?.rotationDeg ?? 0;
                  const tagGeom = floatingTagStyle(mapped, compRect.width, compRect.height);
                  return (
                    <div
                      data-rehearsal-ghost="studio_select"
                      className="absolute"
                      style={{
                        left: mapped.left,
                        top: mapped.top,
                        width: mapped.width,
                        height: mapped.height,
                      }}
                    >
                      <div
                        className="relative w-full h-full rounded-md transition-opacity duration-200"
                        style={{
                          opacity: isApplying ? 0.95 : 0.54,
                          transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                          transformOrigin: "center center",
                          border: `1.5px dashed ${activeTone.stroke}`,
                          background: activeTone.tint,
                          boxShadow: `0 0 22px ${activeTone.glow}`,
                        }}
                      >
                        <CornerBrackets color={activeTone.stroke} size={10} />
                      </div>
                      <div
                        className={`absolute ${
                          tagGeom.placeBelow ? "top-[calc(100%+6px)]" : "-top-6"
                        } ${
                          tagGeom.alignRight ? "right-0" : "left-0"
                        } inline-flex items-center gap-1 px-2 py-0.5 rounded text-[9.5px] cut-mono whitespace-nowrap overflow-hidden shadow-lg`}
                        style={{
                          maxWidth: `${Math.min(tagGeom.maxWidth, 240)}px`,
                          background: activeTone.badgeBg,
                          border: `1px solid ${activeTone.stroke}`,
                          color: activeTone.badgeText,
                        }}
                      >
                        <span className="uppercase font-semibold shrink-0">{l("选中", "Select")}</span>
                        <span className="opacity-50 shrink-0">·</span>
                        <span className="truncate">{localizedTargetLabel}</span>
                      </div>
                    </div>
                  );
                })()}

              {/* 4. studio_seek Translucent Ghost Timeline Playhead Scrub */}
              {activeDesc.toolName === "studio_seek" &&
                activeDesc.seek &&
                (() => {
                  const { fromTime, toTime, duration } = activeDesc.seek;
                  const safeDur = Math.max(duration, 0.1);
                  const fromPct = Math.max(0, Math.min(100, (fromTime / safeDur) * 100));
                  const toPct = Math.max(0, Math.min(100, (toTime / safeDur) * 100));
                  const spanLeft = Math.min(fromPct, toPct);
                  const spanWidth = Math.max(1.5, Math.abs(toPct - fromPct));

                  return (
                    <div
                      data-rehearsal-ghost="studio_seek"
                      className="cut-rehearsal-seek-card absolute left-[8%] right-[8%] bottom-14 rounded-lg px-3 py-2 transition-opacity duration-200"
                      style={{
                        opacity: isApplying ? 0.96 : 0.84,
                        border: `1px dashed ${activeTone.stroke}`,
                        boxShadow: `0 8px 26px rgba(0,0,0,0.34), 0 0 18px ${activeTone.glow}`,
                      }}
                    >
                      <div className="flex items-center justify-between text-[10px] cut-mono mb-1.5">
                        <span className="font-semibold" style={{ color: "var(--cut-accent-blue)" }}>
                          {l("播放头跳转预演", "PLAYHEAD PREVIEW")} · {fromTime.toFixed(2)}s →{" "}
                          {toTime.toFixed(2)}s
                        </span>
                        <span style={{ color: "var(--cut-text-secondary)" }}>
                          {safeDur.toFixed(1)}s
                        </span>
                      </div>
                      <div className="relative h-2 rounded-full cut-rehearsal-hud-track">
                        {/* Scrubbed span */}
                        <div
                          className="absolute top-0 bottom-0 rounded-full"
                          style={{
                            left: `${spanLeft}%`,
                            width: `${spanWidth}%`,
                            background: `linear-gradient(90deg, var(--cut-border-light), ${activeTone.stroke})`,
                          }}
                        />
                        {/* Current playhead tick */}
                        <div
                          className="absolute -top-1 bottom-0 w-0.5 h-4 rounded-full"
                          style={{ left: `${fromPct}%`, background: "var(--cut-text-secondary)" }}
                        />
                        {/* Target ghost playhead diamond */}
                        <div
                          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rotate-45 rounded-[2px]"
                          style={{
                            left: `${toPct}%`,
                            background: activeTone.stroke,
                            border: "1.5px solid #ffffff",
                            boxShadow: `0 0 12px ${activeTone.stroke}`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })()}

              {/* 5. GSAP Animation Ghost (add / update / keyframe / delete) */}
              {activeDesc.animation &&
                (() => {
                  const mapped = mapBoxToOverlay(activeDesc.target?.box, compRect);
                  const isDelete = activeDesc.animation.kind === "delete";
                  const tagGeom = floatingTagStyle(mapped, compRect.width, compRect.height);
                  const baseRot = activeDesc.target?.rotationDeg ?? 0;
                  const sx = compRect.scaleX > 0 ? compRect.scaleX : 1;
                  const sy = compRect.scaleY > 0 ? compRect.scaleY : 1;
                  const kfProps = activeDesc.animation.properties;
                  const propX = parseNumericProp(kfProps, "x");
                  const propY = parseNumericProp(kfProps, "y");
                  const propScale = parseNumericProp(kfProps, "scale");
                  const propRot =
                    parseNumericProp(kfProps, "rotation") ?? parseNumericProp(kfProps, "rotate");
                  const propOpacity = parseNumericProp(kfProps, "opacity");

                  const echoDx = propX !== null ? propX * sx : 16;
                  const echoDy = propY !== null ? propY * sy : -12;
                  const echoScale = propScale !== null ? Math.max(0.4, Math.min(2.2, propScale)) : 1;
                  const echoRot = baseRot + (propRot ?? 0);
                  const echoOpacity =
                    propOpacity !== null
                      ? Math.max(0.18, Math.min(0.82, propOpacity * ghostOpacity))
                      : ghostOpacity * 0.5;

                  const cx = mapped.left + mapped.width / 2;
                  const cy = mapped.top + mapped.height / 2;
                  const ex = cx + echoDx;
                  const ey = cy + echoDy;
                  const echoDist = Math.hypot(echoDx, echoDy);

                  return (
                    <>
                      {/* Motion-path curve + keyframe diamond node */}
                      {!isDelete && echoDist > 4 && (
                        <svg className="absolute inset-0 w-full h-full overflow-visible">
                          <path
                            d={`M ${cx} ${cy} Q ${(cx + ex) / 2} ${Math.min(cy, ey) - 14} ${ex} ${ey}`}
                            fill="none"
                            stroke={activeTone.stroke}
                            strokeWidth="1.75"
                            strokeDasharray="5 4"
                            strokeOpacity={0.78}
                            className="cut-rehearsal-march"
                          />
                          <rect
                            x={ex - 4}
                            y={ey - 4}
                            width="8"
                            height="8"
                            transform={`rotate(45 ${ex} ${ey})`}
                            fill={activeTone.stroke}
                            stroke="#ffffff"
                            strokeWidth="1.2"
                          />
                        </svg>
                      )}

                      <div
                        data-rehearsal-ghost={activeDesc.toolName}
                        className="absolute"
                        style={{
                          left: mapped.left,
                          top: mapped.top,
                          width: mapped.width,
                          height: mapped.height,
                        }}
                      >
                        {/* Property-driven translucent motion-echo ghost silhouette */}
                        {!isDelete && (
                          <div
                            className="absolute inset-0 rounded-md cut-rehearsal-hatch"
                            style={{
                              transform: `translate(${echoDx.toFixed(1)}px, ${echoDy.toFixed(1)}px) rotate(${echoRot.toFixed(1)}deg) scale(${echoScale.toFixed(2)})`,
                              transformOrigin: "center center",
                              opacity: echoOpacity,
                              border: `1.5px dashed ${activeTone.stroke}`,
                              background: activeTone.tint,
                            }}
                          />
                        )}

                        <div
                          className={`relative w-full h-full rounded-md transition-opacity duration-200 ${
                            isDelete ? "cut-rehearsal-hatch" : ""
                          }`}
                          style={{
                            opacity: ghostOpacity,
                            transform: baseRot ? `rotate(${baseRot}deg)` : undefined,
                            transformOrigin: "center center",
                            border: `1.5px dashed ${activeTone.stroke}`,
                            background: activeTone.tint,
                            boxShadow: `0 0 24px ${activeTone.glow}`,
                          }}
                        >
                          <CornerBrackets color={activeTone.stroke} size={8} />
                          {isDelete && (
                            <svg className="absolute inset-0 w-full h-full overflow-visible">
                              <line
                                x1={6}
                                y1={6}
                                x2={Math.max(8, mapped.width - 6)}
                                y2={Math.max(8, mapped.height - 6)}
                                stroke={activeTone.stroke}
                                strokeWidth="1.5"
                                strokeDasharray="4 3"
                                strokeOpacity={0.85}
                              />
                            </svg>
                          )}
                        </div>

                        {/* Upright clamped animation diff pill */}
                        <div
                          className={`absolute ${
                            tagGeom.placeBelow ? "top-[calc(100%+6px)]" : "-top-6"
                          } ${
                            tagGeom.alignRight ? "right-0" : "left-0"
                          } inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[9.5px] cut-mono whitespace-nowrap overflow-hidden shadow-lg`}
                          style={{
                            maxWidth: `${Math.min(tagGeom.maxWidth, 250)}px`,
                            background: activeTone.badgeBg,
                            border: `1px solid ${activeTone.stroke}`,
                            color: activeTone.badgeText,
                          }}
                        >
                          <Sparkle size={10} weight="fill" className="shrink-0" />
                          <span className="truncate">{localizedSummary}</span>
                        </div>
                      </div>
                    </>
                  );
                })()}
            </>
          )}
        </div>
      )}

      {/* ── Layer 2: Expressive Computer-Use AI Agent Cursor ─────────────────── */}
      {cursorTarget && (
        <div
          data-rehearsal-cursor="true"
          className="absolute pointer-events-none z-50"
          style={{
            left: `${cursorTarget.x}px`,
            top: `${cursorTarget.y}px`,
            transition:
              "left 360ms cubic-bezier(0.22, 1, 0.36, 1), top 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease",
          }}
        >
          {/* Ripple pulse at cursor tip */}
          <span
            className="absolute -left-2.5 -top-2.5 w-5 h-5 rounded-full cut-cursor-ripple"
            style={{
              border: `1.5px solid ${cursorAccent}`,
              background: `${cursorAccent}22`,
            }}
          />

          {/* Sharp geometric computer-use pointer */}
          <svg
            width="20"
            height="22"
            viewBox="0 0 20 22"
            fill="none"
            className="relative drop-shadow-[0_3px_10px_rgba(0,0,0,0.65)]"
          >
            <path
              d="M2.2 1.8L17.4 10.6L10.3 12.1L7.1 19.2L2.2 1.8Z"
              fill={cursorAccent}
              stroke="#ffffff"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>

          {/* Attached Cursor Pill Tag (mathematically clamped so it NEVER clips at left or right edge) */}
          <div
            data-rehearsal-cursor-pill="true"
            className={`cut-rehearsal-cursor-pill absolute top-3.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[9.5px] cut-mono font-medium whitespace-nowrap ${
              flipCursorPillLeft ? "right-2" : "left-4"
            }`}
            style={{
              maxWidth: `${cursorPillMaxW}px`,
              border: `1px solid ${cursorAccent}`,
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ background: cursorAccent }}
            />
            <span className="truncate">{cursorBadgeText}</span>
          </div>
        </div>
      )}

      {/* ── Layer 3: Floating Rehearsal Action HUD (Zero Collision with Studio Top-Right Icons) ─ */}
      {activeItem && activeDesc && (
        <div
          role="region"
          aria-label={l("AI 工具预演操作栏", "AI Tool Rehearsal Bar")}
          data-rehearsal-hud="true"
          data-rehearsal-call-id={activeItem.callId}
          data-rehearsal-mode={mode}
          className={`cut-rehearsal-hud pointer-events-auto absolute z-50 rounded-xl overflow-hidden ${
            isWideLeftHud
              ? "left-3 max-w-[calc(100%-178px)]"
              : "left-1/2 -translate-x-1/2 w-[calc(100%-16px)] max-w-[440px]"
          }`}
          style={{
            ...(dodgeToBottom ? { bottom: "56px" } : { top: `${hudTopOffset}px` }),
            border: `1px solid ${
              isApplying
                ? "var(--cut-accent-green-border)"
                : mode === "approve"
                  ? "var(--cut-accent-amber-border)"
                  : "var(--cut-accent-green-border)"
            }`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div
            className={
              isNarrowHud
                ? "px-2.5 py-1.5 flex flex-col gap-1.5"
                : "px-2.5 py-1.5 flex items-center justify-between gap-2 whitespace-nowrap"
            }
          >
            {/* Status + Operation Summary Row */}
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <div
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] cut-mono font-semibold uppercase tracking-wide shrink-0"
                style={{
                  background: isApplying
                    ? "var(--cut-accent-green-light)"
                    : mode === "approve"
                      ? "var(--cut-accent-amber-light)"
                      : "var(--cut-accent-green-light)",
                  color: isApplying
                    ? "var(--cut-accent-green)"
                    : mode === "approve"
                      ? "var(--cut-accent-amber)"
                      : "var(--cut-accent-green)",
                  border: `1px solid ${
                    isApplying
                      ? "var(--cut-accent-green-border)"
                      : mode === "approve"
                        ? "var(--cut-accent-amber-border)"
                        : "var(--cut-accent-green-border)"
                  }`,
                }}
              >
                {mode === "turbo" ? (
                  <Lightning size={10} weight="fill" />
                ) : (
                  <Cursor size={10} weight="fill" />
                )}
                <span>
                  {isApplying
                    ? l("应用中", "Applying")
                    : mode === "approve"
                      ? l("待审批", "Approve")
                      : paused
                        ? l(`已暂停 ${countdownLabel}`, `Paused ${countdownLabel}`)
                        : l(`极速 ${countdownLabel}`, `Turbo ${countdownLabel}`)}
                </span>
              </div>

              <div className="min-w-0 flex-1 flex items-center gap-1.5 text-[11px]">
                <span className="font-semibold shrink-0">{localizedVerb}</span>
                <span className="cut-rehearsal-hud-summary cut-mono text-[10.5px] truncate">
                  {localizedSummary}
                </span>
                {queuedCount > 0 && (
                  <span
                    className="cut-rehearsal-hud-queue text-[9.5px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                    title={l(
                      `预演队列中还有 ${queuedCount} 项操作等待确认`,
                      `${queuedCount} more operation(s) waiting in rehearsal queue`,
                    )}
                  >
                    +{queuedCount}
                  </span>
                )}
              </div>
            </div>

            {/* Action Buttons Row */}
            {!isApplying && (
              <div
                className={`flex items-center gap-1.5 shrink-0 ${
                  isNarrowHud ? "justify-end" : ""
                }`}
              >
                {mode === "turbo" ? (
                  <button
                    type="button"
                    onClick={() => togglePause()}
                    className="cut-rehearsal-hud-btn h-6 w-6 rounded-md inline-flex items-center justify-center"
                    title={paused ? l("恢复倒计时 (P)", "Resume countdown (P)") : l("暂停倒计时 (P)", "Pause countdown (P)")}
                    aria-label={paused ? l("恢复极速倒计时", "Resume turbo countdown") : l("暂停极速倒计时", "Pause turbo countdown")}
                  >
                    {paused ? <Play size={11} weight="fill" /> : <Pause size={11} weight="fill" />}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setMode("turbo")}
                    className="cut-rehearsal-hud-btn h-6 px-1.5 rounded-md inline-flex items-center gap-1 text-[10px] cut-mono whitespace-nowrap"
                    title={l(
                      `切换为极速自动倒计时模式（${turboDelaySec.toFixed(1)}s）`,
                      `Switch to Turbo auto-countdown (${turboDelaySec.toFixed(1)}s)`,
                    )}
                    aria-label={l("切换为极速模式", "Switch to Turbo mode")}
                  >
                    <FastForward size={11} />
                    <span>{l("极速", "Turbo")}</span>
                  </button>
                )}

                <button
                  type="button"
                  data-rehearsal-accept="true"
                  onClick={() => acceptActive()}
                  aria-label={l("接受 AI 操作", "Accept AI operation")}
                  className="cut-rehearsal-accept-btn h-6 px-2 rounded-md text-[10.5px] font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-all hover:brightness-110 active:scale-[0.98]"
                >
                  <Check size={11} weight="bold" />
                  <span>{mode === "turbo" ? l("应用", "Apply") : l("接受", "Accept")}</span>
                  <kbd className="cut-kbd-accept">A</kbd>
                </button>

                <button
                  type="button"
                  data-rehearsal-decline="true"
                  onClick={() => declineActive()}
                  aria-label={l("拒绝 AI 操作", "Decline AI operation")}
                  className="cut-rehearsal-decline-btn h-6 px-2 rounded-md text-[10.5px] font-semibold inline-flex items-center gap-1 whitespace-nowrap transition-all hover:brightness-110 active:scale-[0.98]"
                >
                  <X size={11} weight="bold" />
                  <span>{l("拒绝", "Decline")}</span>
                  <kbd className="cut-kbd-decline">D</kbd>
                </button>
              </div>
            )}
          </div>

          {/* Bottom Edge Progress Bar (Turbo countdown / Approval shimmer) */}
          <div className="cut-rehearsal-hud-track h-[2.5px] w-full overflow-hidden">
            {mode === "turbo" && !isApplying ? (
              <div
                data-rehearsal-progress="true"
                className="h-full"
                style={{
                  width: `${(countdownRatio * 100).toFixed(2)}%`,
                  background: paused
                    ? "var(--cut-accent-amber)"
                    : "linear-gradient(90deg, var(--cut-accent-green) 0%, var(--cut-accent-blue) 100%)",
                  transition: paused ? "none" : "width 60ms linear",
                }}
              />
            ) : (
              <div
                className={`h-full w-full ${isApplying ? "" : "cut-rehearsal-shimmer"}`}
                style={{
                  background: isApplying
                    ? "var(--cut-accent-green)"
                    : "linear-gradient(90deg, var(--cut-accent-amber-light), var(--cut-accent-amber), var(--cut-accent-amber-light))",
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>,
    surfaceEl,
  );
}
