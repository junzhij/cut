import type { CutLocale } from "@cut/shared";

export interface RehearsalTargetBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RehearsalTargetSnapshot {
  handle: string;
  label: string;
  tagName: string;
  box: RehearsalTargetBox;
  text: string | null;
  styles: Record<string, string>;
  inlineStyles: Record<string, string>;
  rotationDeg?: number;
  currentTranslate?: { x: number; y: number };
  isGsapPositioned?: boolean;
  /** Measured shift of the box centre when the requested size is applied (see `readResizeCenterShift`). */
  resizeCenterShift?: { x: number; y: number };
}

export interface RehearsalDiffChip {
  label: string;
  before?: string;
  after?: string;
  swatch?: string;
}

export interface RehearsalSeekPreview {
  fromTime: number;
  toTime: number;
  duration: number;
}

export interface RehearsalTransformPreview {
  before: RehearsalTargetBox;
  after: RehearsalTargetBox;
  rotate?: number;
  hasMove: boolean;
  hasResize: boolean;
  hasRotate: boolean;
}

export interface RehearsalAnimationPreview {
  kind: "add" | "update" | "keyframe" | "delete";
  method?: string;
  animationId?: string;
  duration?: number;
  ease?: string;
  position?: number;
  percent?: number;
  properties?: Record<string, unknown>;
}

export type RehearsalTone = "emerald" | "cyan" | "violet" | "amber" | "red";

export interface RehearsalDescriptor {
  toolName: string;
  verb: string;
  targetLabel: string;
  summary: string;
  tone: RehearsalTone;
  target: RehearsalTargetSnapshot | null;
  nextText?: string;
  nextStyles?: Record<string, string>;
  transform?: RehearsalTransformPreview;
  seek?: RehearsalSeekPreview;
  animation?: RehearsalAnimationPreview;
  chips: RehearsalDiffChip[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(text: string, max = 38): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function looksLikeCssColor(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  return (
    /^#[0-9a-fA-F]{3,8}$/.test(v) ||
    /^rgba?\([^)]+\)$/i.test(v) ||
    /^hsla?\([^)]+\)$/i.test(v) ||
    /^oklch\([^)]+\)$/i.test(v)
  );
}

function toCamelCss(prop: string): string {
  if (prop.startsWith("--")) return prop;
  return prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function parseCssRotateDeg(raw: string | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "none") return 0;
  const degMatch = /^(-?[\d.]+)deg$/.exec(trimmed);
  if (degMatch) return Number.parseFloat(degMatch[1]!);
  const radMatch = /^(-?[\d.]+)rad$/.exec(trimmed);
  if (radMatch) return (Number.parseFloat(radMatch[1]!) * 180) / Math.PI;
  const turnMatch = /^(-?[\d.]+)turn$/.exec(trimmed);
  if (turnMatch) return Number.parseFloat(turnMatch[1]!) * 360;
  return null;
}

function parseTransformRotationDeg(transformStr: string | undefined): number {
  if (!transformStr || transformStr === "none") return 0;
  const m2d = /^matrix\(\s*([^,]+),\s*([^,]+),/i.exec(transformStr.trim());
  if (m2d) {
    const a = Number.parseFloat(m2d[1]!);
    const b = Number.parseFloat(m2d[2]!);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const deg = (Math.atan2(b, a) * 180) / Math.PI;
      return Math.abs(deg) < 0.05 ? 0 : Math.round(deg * 100) / 100;
    }
  }
  const rotFn = /rotate\(\s*(-?[\d.]+)deg\s*\)/i.exec(transformStr);
  if (rotFn) {
    const deg = Number.parseFloat(rotFn[1]!);
    if (Number.isFinite(deg)) return Math.round(deg * 100) / 100;
  }
  return 0;
}

function parseCssTranslatePx(raw: string | undefined): { x: number; y: number } {
  if (!raw) return { x: 0, y: 0 };
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "none") return { x: 0, y: 0 };
  const tokens = trimmed.split(/\s+/);
  const parsePx = (tok: string | undefined): number => {
    if (!tok) return 0;
    const m = /^(-?[\d.]+)px$/i.exec(tok);
    if (m) return Number.parseFloat(m[1]!) || 0;
    const n = Number.parseFloat(tok);
    return Number.isFinite(n) && /^(-?[\d.]+)$/.test(tok) ? n : 0;
  };
  return {
    x: parsePx(tokens[0]),
    y: parsePx(tokens[1]),
  };
}

export function extractShortHandleLabel(handle: unknown): string {
  if (typeof handle !== "string" || !handle.trim()) return "element";
  const parts = handle.split(":");
  const tail = parts[parts.length - 1] ?? handle;
  try {
    return decodeURIComponent(tail);
  } catch {
    return tail;
  }
}

export function parseInspectTargetSnapshot(
  handle: string,
  inspectRes: unknown,
): RehearsalTargetSnapshot | null {
  if (!isRecord(inspectRes) || inspectRes.ok !== true) return null;
  const rawBox = isRecord(inspectRes.box) ? inspectRes.box : null;
  const box: RehearsalTargetBox = {
    x: typeof rawBox?.x === "number" && Number.isFinite(rawBox.x) ? rawBox.x : 0,
    y: typeof rawBox?.y === "number" && Number.isFinite(rawBox.y) ? rawBox.y : 0,
    width: typeof rawBox?.width === "number" && Number.isFinite(rawBox.width) ? rawBox.width : 0,
    height:
      typeof rawBox?.height === "number" && Number.isFinite(rawBox.height) ? rawBox.height : 0,
  };
  const styles: Record<string, string> = {};
  if (isRecord(inspectRes.styles)) {
    for (const [k, v] of Object.entries(inspectRes.styles)) {
      if (typeof v === "string") styles[k] = v;
    }
  }
  const inlineStyles: Record<string, string> = {};
  if (isRecord(inspectRes.inlineStyles)) {
    for (const [k, v] of Object.entries(inspectRes.inlineStyles)) {
      if (typeof v === "string") inlineStyles[k] = v;
    }
  }

  const inlineRot = parseCssRotateDeg(inlineStyles.rotate ?? styles.rotate);
  const rotationDeg =
    inlineRot !== null && inlineRot !== 0
      ? inlineRot
      : parseTransformRotationDeg(styles.transform ?? inlineStyles.transform);

  const currentTranslate = parseCssTranslatePx(inlineStyles.translate ?? styles.translate);
  const hasInlineGsapTransform =
    typeof inlineStyles.transform === "string" &&
    /translate(?:3d|x|y)?\s*\(/i.test(inlineStyles.transform);
  const hasAnimations = Array.isArray(inspectRes.animations) && inspectRes.animations.length > 0;
  const isGsapPositioned = hasInlineGsapTransform || hasAnimations;

  return {
    handle,
    label:
      typeof inspectRes.label === "string" && inspectRes.label.trim()
        ? inspectRes.label.trim()
        : extractShortHandleLabel(handle),
    tagName: typeof inspectRes.tagName === "string" ? inspectRes.tagName : "div",
    box,
    text: typeof inspectRes.text === "string" ? inspectRes.text : null,
    styles,
    inlineStyles,
    rotationDeg,
    currentTranslate,
    isGsapPositioned,
  };
}

export function buildRehearsalDescriptor(
  toolName: string,
  args: Record<string, unknown>,
  target: RehearsalTargetSnapshot | null,
  playerState?: { currentTime: number; duration: number },
): RehearsalDescriptor {
  const targetLabel = target?.label || extractShortHandleLabel(args.handle);

  switch (toolName) {
    case "studio_set_text": {
      const nextText = typeof args.text === "string" ? args.text : "";
      const beforeText = target?.text ?? undefined;
      const chips: RehearsalDiffChip[] = [
        {
          label: typeof args.field === "string" && args.field ? args.field : "text",
          before: beforeText ? `"${truncate(beforeText, 24)}"` : undefined,
          after: `"${truncate(nextText, 30)}"`,
        },
      ];
      return {
        toolName,
        verb: "Set Text",
        targetLabel,
        summary: `${targetLabel} → "${truncate(nextText, 32)}"`,
        tone: "emerald",
        target,
        nextText,
        chips,
      };
    }

    case "studio_set_style": {
      const rawStyles = isRecord(args.styles) ? args.styles : {};
      const nextStyles: Record<string, string> = {};
      const chips: RehearsalDiffChip[] = [];

      for (const [rawKey, rawVal] of Object.entries(rawStyles)) {
        if (typeof rawVal !== "string" && typeof rawVal !== "number") continue;
        const val = String(rawVal);
        nextStyles[rawKey] = val;
        const camel = toCamelCss(rawKey);
        const beforeVal =
          target?.inlineStyles[rawKey] ??
          target?.inlineStyles[camel] ??
          target?.styles[rawKey] ??
          target?.styles[camel];
        chips.push({
          label: rawKey,
          before: beforeVal && beforeVal !== val ? truncate(beforeVal, 18) : undefined,
          after: truncate(val, 22),
          swatch: looksLikeCssColor(val) ? val : undefined,
        });
      }

      const previewSummary = chips
        .slice(0, 2)
        .map((c) => `${c.label}: ${c.after ?? ""}`)
        .join(" · ");

      return {
        toolName,
        verb: "Set Style",
        targetLabel,
        summary: previewSummary ? `${targetLabel} · ${previewSummary}` : `${targetLabel} style`,
        tone: "cyan",
        target,
        nextStyles,
        chips,
      };
    }

    case "studio_transform": {
      const before: RehearsalTargetBox = target?.box ?? { x: 0, y: 0, width: 220, height: 80 };
      const hasMove =
        typeof args.x === "number" &&
        Number.isFinite(args.x) &&
        typeof args.y === "number" &&
        Number.isFinite(args.y);
      const hasResize =
        typeof args.width === "number" &&
        Number.isFinite(args.width) &&
        typeof args.height === "number" &&
        Number.isFinite(args.height);
      const hasRotate = typeof args.rotate === "number" && Number.isFinite(args.rotate);

      const afterWidth = hasResize ? (args.width as number) : Math.max(before.width, 40);
      const afterHeight = hasResize ? (args.height as number) : Math.max(before.height, 28);

      // Studio's studio_transform applies (x, y) as a translate offset, NOT absolute (left, top):
      // - GSAP-animated elements add (x, y) as a delta onto the current pose.
      // - Plain-CSS elements set CSS `translate: x y` relative to un-translated layout origin.
      const curTranslate = target?.currentTranslate ?? { x: 0, y: 0 };
      const dx = hasMove
        ? target?.isGsapPositioned
          ? (args.x as number)
          : (args.x as number) - curTranslate.x
        : 0;
      const dy = hasMove
        ? target?.isGsapPositioned
          ? (args.y as number)
          : (args.y as number) - curTranslate.y
        : 0;

      const isCenteredResize =
        hasResize &&
        (target?.isGsapPositioned === true ||
          target?.styles["text-align"] === "center" ||
          target?.styles.textAlign === "center");
      // Which edge a resize keeps depends on the element's layout, so prefer the measured shift
      // and only guess from styles when the live element could not be probed.
      const shift = hasResize ? target?.resizeCenterShift : undefined;
      const keepsCenter = shift !== undefined || isCenteredResize;
      const baseX =
        (keepsCenter ? before.x + (before.width - afterWidth) / 2 : before.x) + (shift?.x ?? 0);
      const baseY =
        (keepsCenter ? before.y + (before.height - afterHeight) / 2 : before.y) + (shift?.y ?? 0);

      const after: RehearsalTargetBox = {
        x: Math.round((baseX + dx) * 100) / 100,
        y: Math.round((baseY + dy) * 100) / 100,
        width: afterWidth,
        height: afterHeight,
      };
      const rotate = hasRotate
        ? (args.rotate as number)
        : target?.rotationDeg && Math.abs(target.rotationDeg) > 0.05
          ? target.rotationDeg
          : undefined;

      const fmtSigned = (n: number) => `${n >= 0 ? "+" : ""}${Math.round(n)}`;
      const chips: RehearsalDiffChip[] = [];
      if (hasMove) {
        chips.push({
          label: "move",
          before: `${Math.round(before.x)}, ${Math.round(before.y)}`,
          after: `${fmtSigned(dx)}, ${fmtSigned(dy)}px`,
        });
      }
      if (hasResize) {
        chips.push({
          label: "size",
          before: `${Math.round(before.width)}×${Math.round(before.height)}`,
          after: `${Math.round(after.width)}×${Math.round(after.height)}`,
        });
      }
      if (hasRotate && rotate !== undefined) {
        chips.push({
          label: "rotate",
          after: `${Math.round(rotate)}°`,
        });
      }

      const parts: string[] = [];
      if (hasMove) parts.push(`Δ(${fmtSigned(dx)}, ${fmtSigned(dy)})`);
      if (hasResize) parts.push(`${Math.round(after.width)}×${Math.round(after.height)}`);
      if (hasRotate && rotate !== undefined) parts.push(`↻${Math.round(rotate)}°`);

      return {
        toolName,
        verb: "Transform",
        targetLabel,
        summary: `${targetLabel} → ${parts.join(" · ") || "transform"}`,
        tone: "cyan",
        target,
        transform: {
          before,
          after,
          rotate,
          hasMove,
          hasResize,
          hasRotate,
        },
        chips,
      };
    }

    case "studio_select": {
      return {
        toolName,
        verb: "Select",
        targetLabel,
        summary: `Select ${targetLabel}${target?.tagName ? ` <${target.tagName}>` : ""}`,
        tone: "cyan",
        target,
        chips: [
          {
            label: "target",
            after: target?.tagName ? `<${target.tagName}> ${targetLabel}` : targetLabel,
          },
        ],
      };
    }

    case "studio_seek": {
      const fromTime = playerState?.currentTime ?? 0;
      const duration = Math.max(playerState?.duration ?? 10, 0.1);
      const rawTime =
        typeof args.time === "number" && Number.isFinite(args.time) ? Math.max(0, args.time) : 0;
      const toTime = Math.min(duration, rawTime);
      return {
        toolName,
        verb: "Seek Playhead",
        targetLabel: "Timeline",
        summary: `Playhead ${fromTime.toFixed(2)}s → ${toTime.toFixed(2)}s`,
        tone: "amber",
        target: null,
        seek: {
          fromTime,
          toTime,
          duration,
        },
        chips: [
          {
            label: "time",
            before: `${fromTime.toFixed(2)}s`,
            after: `${toTime.toFixed(2)}s`,
          },
        ],
      };
    }

    case "studio_add_animation": {
      const method = typeof args.method === "string" ? args.method : "to";
      return {
        toolName,
        verb: "Add Animation",
        targetLabel,
        summary: `${targetLabel} · gsap.${method}()`,
        tone: "violet",
        target,
        animation: { kind: "add", method },
        chips: [{ label: "gsap", after: `.${method}()` }],
      };
    }

    case "studio_update_animation": {
      const animationId = typeof args.animationId === "string" ? args.animationId : undefined;
      const duration = typeof args.duration === "number" ? args.duration : undefined;
      const ease = typeof args.ease === "string" ? args.ease : undefined;
      const position = typeof args.position === "number" ? args.position : undefined;
      const chips: RehearsalDiffChip[] = [];
      if (duration !== undefined) chips.push({ label: "dur", after: `${duration}s` });
      if (ease) chips.push({ label: "ease", after: ease });
      if (position !== undefined) chips.push({ label: "at", after: `${position}s` });
      return {
        toolName,
        verb: "Update Motion",
        targetLabel,
        summary: `${targetLabel} · ${chips.map((c) => `${c.label} ${c.after}`).join(" · ") || "motion"}`,
        tone: "violet",
        target,
        animation: { kind: "update", animationId, duration, ease, position },
        chips,
      };
    }

    case "studio_add_keyframe": {
      const animationId = typeof args.animationId === "string" ? args.animationId : undefined;
      const percent = typeof args.percent === "number" ? args.percent : 0;
      const properties = isRecord(args.properties) ? args.properties : {};
      const chips: RehearsalDiffChip[] = [
        { label: "kf", after: `${Math.round(percent)}%` },
        ...Object.entries(properties)
          .slice(0, 3)
          .map(([k, v]) => ({ label: k, after: truncate(String(v), 16) })),
      ];
      return {
        toolName,
        verb: "Add Keyframe",
        targetLabel,
        summary: `${targetLabel} · KF @ ${Math.round(percent)}%`,
        tone: "violet",
        target,
        animation: { kind: "keyframe", animationId, percent, properties },
        chips,
      };
    }

    case "studio_delete_animation": {
      const animationId = typeof args.animationId === "string" ? args.animationId : undefined;
      return {
        toolName,
        verb: "Remove Motion",
        targetLabel,
        summary: `Delete animation on ${targetLabel}`,
        tone: "red",
        target,
        animation: { kind: "delete", animationId },
        chips: [{ label: "remove", after: animationId ?? "animation" }],
      };
    }

    case "studio_timeline_markers": {
      const action = typeof args.action === "string" ? args.action : "set";
      const count = Array.isArray(args.markers) ? args.markers.length : 0;
      const audioPath = typeof args.audioPath === "string" ? args.audioPath : undefined;
      const chips: RehearsalDiffChip[] = [{ label: "action", after: action }];
      if (count > 0) chips.push({ label: "markers", after: String(count) });
      if (audioPath) chips.push({ label: "audio", after: truncate(audioPath, 24) });
      return {
        toolName,
        verb: action === "sync_beats" ? "Sync Beats" : "Timeline Markers",
        targetLabel: "Timeline",
        summary:
          action === "sync_beats"
            ? `Sync beat grid${audioPath ? ` · ${truncate(audioPath, 24)}` : ""}`
            : action === "clear"
              ? "Clear timeline markers"
              : `Write ${count || "timeline"} marker(s)`,
        tone: "amber",
        target: null,
        chips,
      };
    }

    case "studio_export": {
      const format = typeof args.format === "string" ? args.format.toUpperCase() : "MP4";
      const quality = typeof args.quality === "string" ? args.quality : "standard";
      const fps = typeof args.fps === "number" ? args.fps : 30;
      const resolution = typeof args.resolution === "string" ? args.resolution : undefined;
      const chips: RehearsalDiffChip[] = [
        { label: "format", after: format },
        { label: "quality", after: quality },
        { label: "fps", after: `${fps}fps` },
      ];
      if (resolution) chips.push({ label: "res", after: resolution });
      return {
        toolName,
        verb: "Export Video",
        targetLabel: "Render Queue",
        summary: `Export ${format} (${quality} · ${fps}fps${resolution ? ` · ${resolution}` : ""})`,
        tone: "emerald",
        target: null,
        chips,
      };
    }

    default:
      return {
        toolName,
        verb: toolName.replace(/^studio_/, "").replace(/_/g, " "),
        targetLabel,
        summary: `${toolName} · ${targetLabel}`,
        tone: "cyan",
        target,
        chips: [],
      };
  }
}

export function localizeRehearsalVerb(
  toolName: string,
  fallbackVerb: string,
  locale: CutLocale,
): string {
  if (locale !== "zh-CN") return fallbackVerb;
  switch (toolName) {
    case "studio_set_text":
      return "修改文字";
    case "studio_set_style":
      return "修改样式";
    case "studio_transform":
      return "位置与变换";
    case "studio_select":
      return "选中元素";
    case "studio_seek":
      return "跳转播放头";
    case "studio_add_animation":
      return "添加动效";
    case "studio_update_animation":
      return "调整动效";
    case "studio_add_keyframe":
      return "添加关键帧";
    case "studio_delete_animation":
      return "移除动效";
    case "studio_timeline_markers":
      return "写入时间轴标记";
    case "studio_export":
      return "导出成片";
    default:
      return fallbackVerb;
  }
}

export function localizeRehearsalTargetLabel(label: string, locale: CutLocale): string {
  if (locale !== "zh-CN") return label;
  if (label === "Timeline") return "时间轴";
  if (label === "Render Queue") return "渲染队列";
  if (label === "element") return "元素";
  return label;
}

export function localizeRehearsalChipLabel(label: string, locale: CutLocale): string {
  if (locale !== "zh-CN") return label;
  const map: Record<string, string> = {
    text: "文本",
    move: "位移",
    size: "尺寸",
    rotate: "旋转",
    target: "目标",
    time: "时间",
    gsap: "动效",
    dur: "时长",
    ease: "缓动",
    at: "起点",
    kf: "关键帧",
    remove: "移除",
    action: "操作",
    markers: "标记数",
    audio: "音频",
    format: "格式",
    quality: "质量",
    fps: "帧率",
    res: "分辨率",
  };
  return map[label] ?? label;
}

export function localizeRehearsalSummary(desc: RehearsalDescriptor, locale: CutLocale): string {
  if (locale !== "zh-CN") return desc.summary;
  const target = localizeRehearsalTargetLabel(desc.targetLabel, locale);
  switch (desc.toolName) {
    case "studio_select":
      return `选中 ${target}${desc.target?.tagName ? ` <${desc.target.tagName}>` : ""}`;
    case "studio_seek":
      if (desc.seek) {
        return `播放头 ${desc.seek.fromTime.toFixed(2)}s → ${desc.seek.toTime.toFixed(2)}s`;
      }
      return desc.summary;
    case "studio_set_style":
      return desc.summary.endsWith(" style") ? `${target} 样式` : desc.summary;
    case "studio_transform":
      return desc.summary.endsWith("→ transform") ? `${target} → 几何变换` : desc.summary;
    case "studio_update_animation":
      return desc.summary.endsWith("· motion")
        ? `${target} · 调整动效`
        : desc.summary
            .replace(/\bdur /g, "时长 ")
            .replace(/\bease /g, "缓动 ")
            .replace(/\bat /g, "起点 ");
    case "studio_add_keyframe":
      return desc.summary.replace("· KF @ ", "· 关键帧 @ ");
    case "studio_delete_animation":
      return `移除 ${target} 上的动效`;
    default:
      return desc.summary;
  }
}

export function localizeRehearsalTelemetryLabel(label: string, locale: CutLocale): string {
  if (locale !== "zh-CN") return label;
  const lower = label.toLowerCase();
  if (lower.includes("scan") || lower.includes("look")) return "正在扫描画布";
  if (lower.includes("inspect")) return "正在检视元素";
  if (lower.includes("diagnos")) return "正在体检画面与字体";
  if (lower.includes("layout")) return "正在检测排版碰撞";
  if (lower.includes("preview") || lower.includes("render")) return "正在快渲动态片段";
  if (lower.includes("audio") || lower.includes("beat")) return "正在分析音频节拍";
  if (lower.includes("media")) return "正在检视素材库";
  if (lower.includes("seek")) return label.replace(/^Seeking to /i, "跳转至 ");
  if (lower.includes("select")) return label.replace(/^Selected /i, "已选中 ");
  if (lower.includes("loop") || lower.includes("play")) return label.replace(/^Playback:\s*/i, "审片播放：");
  if (lower.includes("frame") || lower.includes("captur") || lower.includes("contact")) {
    return "正在截取画面";
  }
  return label;
}
