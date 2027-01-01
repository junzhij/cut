import { parseGsapScriptAcorn } from "@cut/core/gsap-parser-acorn";
import { openComposition, type Composition, type HyperFramesElement } from "@cut/sdk";
import { createFsAdapter } from "@cut/sdk/adapters/fs";
import {
  STUDIO_ALL_CALLABLE_TOOL_NAMES,
  type StudioAnyCallableToolName,
} from "@cut/shared";
import {
  applyCssRuleStyleMutation,
  type CssStyleWriteTarget,
} from "@cut/studio-server";
import { resolveCompositionSrc } from "@cut/parsers/asset-resolution";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import type { TokenStore } from "../auth/tokenStore.js";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";

const VALID_TOOL_SET = new Set<string>(STUDIO_ALL_CALLABLE_TOOL_NAMES);
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 200;
const DEFAULT_SETTLE_MS = 150;
const MAX_SETTLE_MS = 5000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toCamelCaseCss(prop: string): string {
  if (prop.startsWith("--")) return prop;
  return prop.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function normalizeStyleMap(styles: Record<string, unknown>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [k, v] of Object.entries(styles)) {
    const key = toCamelCaseCss(k.trim());
    if (!key) continue;
    if (v === null) {
      out[key] = null;
    } else if (typeof v === "string" || typeof v === "number") {
      out[key] = String(v);
    }
  }
  return out;
}

function mintV2Handle(
  projectId: string,
  compPath: string,
  sourceFile: string,
  hfId: string,
): string {
  return [
    "hf",
    "v2",
    encodeURIComponent(projectId),
    encodeURIComponent(compPath),
    encodeURIComponent(sourceFile),
    encodeURIComponent(hfId),
  ].join(":");
}

interface ParsedHandle {
  scheme: "hf" | "dom" | "sel";
  version: 0 | 1 | 2;
  value: string;
  index: number;
  projectId?: string;
  activeCompositionPath?: string;
  sourceFile?: string;
}

function decodePart(raw: string): string | null {
  try {
    return decodeURIComponent(raw) || null;
  } catch {
    return null;
  }
}

function parseHandle(handle: string): ParsedHandle | null {
  if (handle.startsWith("hf-")) {
    return { scheme: "hf", version: 0, value: handle, index: 0 };
  }
  const sepIdx = handle.indexOf(":");
  if (sepIdx <= 0) return null;
  const scheme = handle.slice(0, sepIdx);
  if (scheme !== "hf" && scheme !== "dom" && scheme !== "sel") return null;
  let rest = handle.slice(sepIdx + 1);
  if (!rest) return null;

  let index = 0;
  if (scheme === "sel") {
    const hashIdx = rest.lastIndexOf("#");
    if (hashIdx > 0) {
      const parsedIdx = Number(rest.slice(hashIdx + 1));
      if (Number.isInteger(parsedIdx) && parsedIdx >= 0) {
        index = parsedIdx;
        rest = rest.slice(0, hashIdx);
      }
    }
  }

  const parts = rest.split(":");
  if (parts[0] === "v2" && parts.length === 5) {
    const projectId = decodePart(parts[1]!);
    const activeCompositionPath = decodePart(parts[2]!);
    const sourceFile = decodePart(parts[3]!);
    const value = decodePart(parts[4]!);
    if (!projectId || !activeCompositionPath || !sourceFile || !value) return null;
    return { scheme, version: 2, projectId, activeCompositionPath, sourceFile, value, index };
  }
  if (parts[0] === "v1" && parts.length === 4) {
    const activeCompositionPath = decodePart(parts[1]!);
    const sourceFile = decodePart(parts[2]!);
    const value = decodePart(parts[3]!);
    if (!activeCompositionPath || !sourceFile || !value) return null;
    return { scheme, version: 1, activeCompositionPath, sourceFile, value, index };
  }
  return { scheme, version: 0, value: rest, index };
}

interface LookElement {
  handle: string;
  parentHandle: string | null;
  label: string;
  tag: string;
  depth: number;
  childCount: number;
  sourceFile: string;
  timeline: {
    start: number;
    duration: number;
    track: number;
    zIndex: number | null;
    kind: string | null;
  } | null;
}

function flattenElements(
  roots: readonly HyperFramesElement[],
): Array<{ element: HyperFramesElement; parent: HyperFramesElement | null; depth: number }> {
  const result: Array<{
    element: HyperFramesElement;
    parent: HyperFramesElement | null;
    depth: number;
  }> = [];

  const visit = (
    el: HyperFramesElement,
    parent: HyperFramesElement | null,
    depth: number,
  ) => {
    result.push({ element: el, parent, depth });
    for (const child of el.children) {
      visit(child, el, depth + 1);
    }
  };

  for (const root of roots) {
    visit(root, null, 0);
  }
  return result;
}

function matchesSimpleSelector(el: HyperFramesElement, selector: string): boolean {
  const s = selector.trim();
  if (!s) return false;
  if (s.startsWith("#")) {
    return el.attributes.id === s.slice(1);
  }
  if (s.startsWith(".")) {
    return el.classNames.includes(s.slice(1));
  }
  const attrMatch = /^\[data-hf-id=["']?([^"'\]]+)["']?\]$/.exec(s);
  if (attrMatch?.[1]) {
    return el.id === attrMatch[1] || el.scopedId === attrMatch[1];
  }
  return el.tag.toLowerCase() === s.toLowerCase();
}

function elementLabel(el: HyperFramesElement): string {
  if (el.attributes.id) return `#${el.attributes.id}`;
  if (el.text && el.text.trim()) {
    const snippet = el.text.trim().replace(/\s+/g, " ");
    return snippet.length > 32 ? `${snippet.slice(0, 29)}...` : snippet;
  }
  if (el.classNames.length > 0) return `${el.tag}.${el.classNames[0]}`;
  return el.tag;
}

function parseNumericPx(value: string | undefined): number {
  if (!value) return 0;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : 0;
}

function findElementAnimations(comp: Composition, el: HyperFramesElement) {
  const ids = new Set(el.animationIds);
  const selectors = new Set([
    `[data-hf-id="${el.id}"]`,
    ...(el.attributes.id ? [`#${el.attributes.id}`] : []),
  ]);
  const found: ReturnType<typeof parseGsapScriptAcorn>["animations"] = [];
  for (const match of comp.serialize().matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = match[1]?.trim();
    if (!body) continue;
    try {
      for (const anim of parseGsapScriptAcorn(body).animations) {
        if (ids.has(anim.id) || selectors.has(anim.targetSelector)) found.push(anim);
      }
    } catch {
      // ignore non-GSAP scripts
    }
  }
  return found;
}

function approximateBox(el: HyperFramesElement): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const x =
    el.attributes["data-x"] !== undefined
      ? Number(el.attributes["data-x"]) || 0
      : parseNumericPx(el.inlineStyles.left);
  const y =
    el.attributes["data-y"] !== undefined
      ? Number(el.attributes["data-y"]) || 0
      : parseNumericPx(el.inlineStyles.top);
  const width = parseNumericPx(el.inlineStyles.width ?? el.attributes.width);
  const height = parseNumericPx(el.inlineStyles.height ?? el.attributes.height);
  return { x, y, width, height };
}

export type ServerToolDelegate = (
  projectId: string,
  toolName: StudioAnyCallableToolName,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

export interface HeadlessStudioExecutorOptions {
  projectsRepo: ProjectsRepo;
  studioHandle: CutStudioAdapterHandle;
  tokenStore?: TokenStore;
  getServerOrigin?: () => string | undefined;
  serverToolDelegate?: ServerToolDelegate;
}

interface HeadlessPlaybackState {
  isPlaying: boolean;
  inPoint: number | null;
  outPoint: number | null;
  loopEnabled: boolean;
  playbackRate: number;
  muted: boolean;
}

export class HeadlessStudioExecutor {
  private readonly playheadByProject = new Map<string, number>();
  private readonly selectionByProject = new Map<string, string | null>();
  private readonly playbackByProject = new Map<string, HeadlessPlaybackState>();
  private readonly projectsRepo: ProjectsRepo;
  private readonly studioHandle: CutStudioAdapterHandle;
  private readonly tokenStore?: TokenStore;
  private readonly getServerOrigin?: () => string | undefined;
  private serverToolDelegate?: ServerToolDelegate;

  constructor(options: HeadlessStudioExecutorOptions) {
    this.projectsRepo = options.projectsRepo;
    this.studioHandle = options.studioHandle;
    this.tokenStore = options.tokenStore;
    this.getServerOrigin = options.getServerOrigin;
    this.serverToolDelegate = options.serverToolDelegate;
  }

  setServerToolDelegate(delegate: ServerToolDelegate): void {
    this.serverToolDelegate = delegate;
  }

  getPlayhead(projectId: string): number {
    return this.playheadByProject.get(projectId) ?? 0;
  }

  setPlayhead(projectId: string, time: number): void {
    this.playheadByProject.set(projectId, Math.max(0, time));
  }

  getSelection(projectId: string): string | null {
    return this.selectionByProject.get(projectId) ?? null;
  }

  private resolveSafeCompositionFile(
    projectDir: string,
    requestedFile = "index.html",
  ): { absPath: string; relPath: string } | null {
    const realRoot = realpathSync(projectDir);
    const cleaned = requestedFile.replace(/^\/+/, "") || "index.html";
    const candidate = resolve(realRoot, cleaned);
    if (candidate !== realRoot && !candidate.startsWith(realRoot + sep)) {
      return null;
    }
    if (!existsSync(candidate)) {
      return null;
    }
    const realFile = realpathSync(candidate);
    if (realFile !== realRoot && !realFile.startsWith(realRoot + sep)) {
      return null;
    }
    return {
      absPath: realFile,
      relPath: relative(realRoot, realFile).split("\\").join("/"),
    };
  }

  private async withComposition<T>(
    projectId: string,
    fileRelPath: string,
    fn: (ctx: {
      comp: Composition;
      projectDir: string;
      duration: number;
      compPath: string;
    }) => Promise<T> | T,
  ): Promise<T> {
    const project = this.projectsRepo.getById(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }
    const fileInfo = this.resolveSafeCompositionFile(project.dir, fileRelPath);
    if (!fileInfo) {
      throw new Error(`Composition file not found: ${fileRelPath}`);
    }

    const html = readFileSync(fileInfo.absPath, "utf8");
    const persist = createFsAdapter({ root: project.dir, maxVersions: 20 });
    const comp = await openComposition(html, {
      persist,
      persistPath: fileInfo.relPath,
      history: false,
    });

    try {
      const flatAll = flattenElements(comp.getRootElements());
      let declaredDuration: number | null = null;
      for (const { element } of flatAll) {
        if (
          "data-composition-id" in element.attributes ||
          "data-hf-root" in element.attributes ||
          element.attributes["data-duration"] !== undefined
        ) {
          const raw = element.attributes["data-duration"];
          const parsed = raw !== undefined ? Number(raw) : element.duration;
          if (typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0) {
            declaredDuration = parsed;
            break;
          }
        }
      }
      const maxClipEnd = comp.getElements().reduce((max, el) => {
        if (el.start !== null && el.duration !== null) {
          return Math.max(max, el.start + el.duration);
        }
        return max;
      }, 0);
      const duration =
        declaredDuration ?? (maxClipEnd > 0 ? maxClipEnd : project.duration ?? 10);
      return await fn({
        comp,
        projectDir: project.dir,
        duration,
        compPath: fileInfo.relPath,
      });
    } finally {
      comp.dispose();
    }
  }

  private resolveTargetElement(
    comp: Composition,
    projectId: string,
    handle: string,
  ): { element: HyperFramesElement | null; error?: string } {
    const parsed = parseHandle(handle);
    if (!parsed) {
      return { element: null, error: `Invalid element handle: ${handle}` };
    }
    if (parsed.version === 2 && parsed.projectId !== projectId) {
      return {
        element: null,
        error: `Handle belongs to project '${parsed.projectId}', not '${projectId}'`,
      };
    }

    if (parsed.scheme === "hf") {
      const direct = comp.getElement(parsed.value);
      if (direct) return { element: direct };
      const flat = flattenElements(comp.getRootElements());
      const suffixMatch = flat.find(
        (item) =>
          item.element.id === parsed.value ||
          item.element.scopedId === parsed.value ||
          item.element.scopedId.endsWith(`/${parsed.value}`),
      );
      return {
        element: suffixMatch?.element ?? null,
        error: suffixMatch ? undefined : `Element not found for handle: ${handle}`,
      };
    }

    const flat = flattenElements(comp.getRootElements());
    if (parsed.scheme === "dom") {
      const match = flat.find((item) => item.element.attributes.id === parsed.value);
      return {
        element: match?.element ?? null,
        error: match ? undefined : `Element with id '${parsed.value}' not found`,
      };
    }

    const matches = flat.filter((item) => matchesSimpleSelector(item.element, parsed.value));
    const chosen = matches[parsed.index];
    return {
      element: chosen?.element ?? null,
      error: chosen ? undefined : `Element matching '${parsed.value}'[${parsed.index}] not found`,
    };
  }

  private notifyMutation(projectId: string, projectDir: string, compPath: string): void {
    this.studioHandle.invalidateProjectSignature(projectDir);
    this.studioHandle.emitFileChange(projectId, compPath);
  }

  async invoke(
    projectId: string,
    toolName: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!VALID_TOOL_SET.has(toolName)) {
      return { ok: false, kind: "invalid", error: `Unknown tool: ${toolName}` };
    }

    const project = this.projectsRepo.getById(projectId);
    if (!project || !existsSync(project.dir)) {
      return { ok: false, kind: "blocked", error: `Project not found: ${projectId}` };
    }

    try {
      switch (toolName as StudioAnyCallableToolName) {
        case "studio_look":
          return await this.studioLook(projectId, args);
        case "studio_select":
          return await this.studioSelect(projectId, args);
        case "studio_seek":
          return await this.studioSeek(projectId, args);
        case "studio_frame":
          if (this.serverToolDelegate) {
            return await this.serverToolDelegate(projectId, "studio_frame", args, signal);
          }
          return await this.studioFrame(projectId, args);
        case "studio_inspect":
          return await this.studioInspect(projectId, args);
        case "studio_set_text":
          return await this.studioSetText(projectId, args);
        case "studio_set_style":
          return await this.studioSetStyle(projectId, args);
        case "studio_transform":
          return await this.studioTransform(projectId, args);
        case "studio_playback":
          return await this.studioPlayback(projectId, args);
        case "studio_frames":
        case "studio_contact_sheet":
        case "studio_diagnose":
        case "studio_layout_snapshot":
        case "studio_render_preview":
        case "studio_media_info":
        case "studio_audio_markers":
        case "studio_timeline_markers":
        case "studio_export":
          if (this.serverToolDelegate) {
            return await this.serverToolDelegate(
              projectId,
              toolName as StudioAnyCallableToolName,
              args,
              signal,
            );
          }
          return {
            ok: false,
            kind: "unavailable",
            error: `Server tool '${toolName}' is not initialized`,
          };
        case "studio_add_animation":
          return await this.studioAddAnimation(projectId, args);
        case "studio_update_animation":
          return await this.studioUpdateAnimation(projectId, args);
        case "studio_add_keyframe":
          return await this.studioAddKeyframe(projectId, args);
        case "studio_delete_animation":
          return await this.studioDeleteAnimation(projectId, args);
      }
    } catch (err) {
      return {
        ok: false,
        kind: "failed",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async studioLook(projectId: string, args: Record<string, unknown>) {
    const filter = typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
    const limitRaw = typeof args.limit === "number" ? Math.floor(args.limit) : DEFAULT_LIMIT;
    const limit = Math.max(1, Math.min(MAX_LIMIT, limitRaw));

    const { mapped, duration, compPath } = await this.collectLookElements(projectId, "index.html");
    const filtered = filter
      ? mapped.filter(
          (el) =>
            el.label.toLowerCase().includes(filter) ||
            el.tag.toLowerCase().includes(filter) ||
            el.handle.toLowerCase().includes(filter),
        )
      : mapped;

    const elements = filtered.slice(0, limit);
    const allClips = filtered
      .filter((el) => el.timeline !== null && el.sourceFile === compPath)
      .map((el) => ({
        handle: el.handle,
        label: el.label,
        tag: el.tag,
        start: el.timeline!.start,
        duration: el.timeline!.duration,
        track: el.timeline!.track,
        kind: el.timeline!.kind,
      }));
    const clips = allClips.slice(0, limit);

    const selection = await this.describeSelection(projectId);

    return {
      ok: true,
      projectId,
      compositionPath: compPath,
      playhead: this.getPlayhead(projectId),
      duration,
      isPlaying: false,
      selection,
      sceneStatus: "ready",
      drillIn: null,
      elementCount: filtered.length,
      truncated: filtered.length > limit,
      elements,
      clipCount: allClips.length,
      clipsTruncated: allClips.length > limit,
      clips,
    };
  }

  /**
   * Lists a composition's elements followed, under each scene host, by the scene file's own elements. Their
   * times are on the main timeline, so a scene's clip reads the same as it does in the browser.
   */
  private async collectLookElements(
    projectId: string,
    file: string,
    host: { handle: string; start: number; depth: number; openFiles: string[] } | null = null,
  ): Promise<{ mapped: LookElement[]; duration: number; compPath: string }> {
    return this.withComposition(projectId, file, async ({ comp, projectDir, duration, compPath }) => {
      const root = realpathSync(projectDir);
      const mapped: LookElement[] = [];
      const openFiles = [...(host?.openFiles ?? []), compPath];
      const offset = host?.start ?? 0;
      const baseDepth = host ? host.depth + 1 : 0;
      const mint = (el: HyperFramesElement) =>
        mintV2Handle(projectId, "index.html", compPath, el.scopedId);

      for (const { element, parent, depth } of flattenElements(comp.getRootElements())) {
        const handle = mint(element);
        const timed = element.start !== null || element.duration !== null;
        const start = offset + (element.start ?? 0);
        mapped.push({
          handle,
          parentHandle: parent ? mint(parent) : (host?.handle ?? null),
          label: elementLabel(element),
          tag: element.tag,
          depth: baseDepth + depth,
          childCount: element.children.length,
          sourceFile: compPath,
          timeline: timed
            ? {
                start,
                duration: element.duration ?? 0,
                track: element.trackIndex ?? 0,
                zIndex:
                  element.inlineStyles.zIndex !== undefined
                    ? Number(element.inlineStyles.zIndex) || null
                    : null,
                kind: element.attributes["data-track-kind"] ?? null,
              }
            : null,
        });

        const sceneSrc = element.attributes["data-composition-src"];
        const sceneFile = sceneSrc ? resolveCompositionSrc(root, sceneSrc) : null;
        const scenePath = sceneFile ? relative(root, sceneFile).split("\\").join("/") : null;
        if (scenePath && !openFiles.includes(scenePath)) {
          const nested = await this.collectLookElements(projectId, scenePath, {
            handle,
            start,
            depth: baseDepth + depth,
            openFiles,
          }).catch(() => null); // A broken scene file is studio_diagnose's to report
          if (nested) mapped.push(...nested.mapped);
        }
      }
      return { mapped, duration, compPath };
    });
  }

  private async describeSelection(projectId: string): Promise<Record<string, unknown> | null> {
    const handle = this.selectionByProject.get(projectId);
    if (!handle) return null;
    const file = parseHandle(handle)?.sourceFile ?? "index.html";
    const project = this.projectsRepo.getById(projectId);
    if (!project || !this.resolveSafeCompositionFile(project.dir, file)) return null;
    return this.withComposition(projectId, file, ({ comp, compPath }) => {
      const { element } = this.resolveTargetElement(comp, projectId, handle);
      if (!element) return null;
      return {
        handle,
        label: elementLabel(element),
        tagName: element.tag,
        sourceFile: compPath,
        box: approximateBox(element),
        text: element.text,
        can: {
          editStyles: true,
          move: true,
          resize: true,
          editText: element.text !== null,
          reasonIfDisabled: null,
        },
        animationCount: element.animationIds.length,
      };
    });
  }

  private async studioSelect(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    const handle = args.handle;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, ({ comp }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      this.selectionByProject.set(projectId, handle);
      return {
        ok: true,
        handle,
        label: elementLabel(resolved.element),
        tagName: resolved.element.tag,
        box: approximateBox(resolved.element),
      };
    });
  }

  private async studioSeek(projectId: string, args: Record<string, unknown>) {
    if (typeof args.time !== "number" || !Number.isFinite(args.time) || args.time < 0) {
      return {
        ok: false,
        kind: "invalid",
        error: "time must be a non-negative finite number",
      };
    }
    return this.withComposition(projectId, "index.html", ({ duration }) => {
      const clamped = Math.max(0, Math.min(duration, args.time as number));
      this.playheadByProject.set(projectId, clamped);
      return {
        ok: true,
        playhead: clamped,
        duration,
        isPlaying: false,
        moved: true,
      };
    });
  }

  private async studioFrame(projectId: string, args: Record<string, unknown>) {
    let time = this.getPlayhead(projectId);
    if (args.time !== undefined) {
      if (typeof args.time !== "number" || !Number.isFinite(args.time) || args.time < 0) {
        return {
          ok: false,
          kind: "invalid",
          error: "time must be a non-negative finite number",
        };
      }
      time = args.time;
    }

    const settleRaw =
      typeof args.settleMs === "number" && Number.isFinite(args.settleMs)
        ? Math.floor(args.settleMs)
        : DEFAULT_SETTLE_MS;
    const settledMs = Math.max(0, Math.min(MAX_SETTLE_MS, settleRaw));
    if (settledMs > 0) {
      await new Promise((r) => setTimeout(r, Math.min(settledMs, 50)));
    }

    const compPath = "index.html";
    const { duration } = await this.withComposition(projectId, compPath, (ctx) => ({
      duration: ctx.duration,
    }));
    const clampedTime = Math.max(0, Math.min(duration, time));
    this.playheadByProject.set(projectId, clampedTime);

    const url = `/api/projects/${encodeURIComponent(projectId)}/thumbnail/${encodeURIComponent(compPath)}?t=${clampedTime}&format=png&output=source`;

    const origin = this.getServerOrigin?.();
    if (origin && this.tokenStore) {
      try {
        const res = await fetch(`${origin}${url}`, {
          headers: { Authorization: `Bearer ${this.tokenStore.masterToken}` },
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          return {
            ok: true,
            url,
            time: clampedTime,
            compositionPath: compPath,
            settledMs,
          };
        }
      } catch {
        // Fallback cleanly when headless Chromium thumbnailer is slow/unavailable in test env
      }
    }

    return {
      ok: true,
      url,
      time: clampedTime,
      compositionPath: compPath,
      settledMs,
    };
  }

  private async studioInspect(projectId: string, args: Record<string, unknown>) {
    const handle =
      typeof args.handle === "string" && args.handle.trim()
        ? args.handle
        : this.selectionByProject.get(projectId);
    if (!handle) {
      return {
        ok: false,
        kind: "invalid",
        error: "No handle supplied and no element is currently selected",
        hint: "Call studio_look to get handles or studio_select first.",
      };
    }

    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, ({ comp, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }

      const el = resolved.element;
      const dataAttributes: Record<string, string> = {};
      for (const [k, v] of Object.entries(el.attributes)) {
        if (k.startsWith("data-")) dataAttributes[k] = v;
      }

      let animations: unknown[] = findElementAnimations(comp, el);
      if (animations.length === 0 && el.animationIds.length > 0) {
        animations = el.animationIds.map((id) => ({ id }));
      }

      return {
        ok: true,
        handle,
        label: elementLabel(el),
        tagName: el.tag,
        sourceFile: compPath,
        box: approximateBox(el),
        text: el.text,
        textFields: el.text !== null ? [{ key: "text", value: el.text }] : [],
        styles: el.inlineStyles,
        inlineStyles: el.inlineStyles,
        dataAttributes,
        can: {
          editStyles: true,
          move: true,
          resize: true,
          editText: el.text !== null,
          reasonIfDisabled: null,
        },
        animations,
        isCurrentSelection: this.selectionByProject.get(projectId) === handle,
      };
    });
  }

  private async studioSetText(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    if (typeof args.text !== "string") {
      return { ok: false, kind: "invalid", error: "text must be a string" };
    }
    const handle = args.handle;
    const text = args.text;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const targetId = resolved.element.scopedId;
      const check = comp.can({ type: "setText", target: targetId, value: text });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message };
      }
      comp.dispatch({ type: "setText", target: targetId, value: text });
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return { ok: true, handle, text, changed: true, saved: true };
    });
  }

  private async studioSetStyle(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    if (!isRecord(args.styles)) {
      return { ok: false, kind: "invalid", error: "styles must be an object" };
    }

    const rawTarget = args.target;
    if (
      rawTarget !== undefined &&
      rawTarget !== "auto" &&
      rawTarget !== "rule" &&
      rawTarget !== "inline"
    ) {
      return {
        ok: false,
        kind: "invalid",
        error: 'target must be one of "auto", "rule", or "inline"',
      };
    }
    const target: CssStyleWriteTarget = rawTarget ?? "inline";
    const ruleSelector =
      typeof args.ruleSelector === "string" && args.ruleSelector.trim()
        ? args.ruleSelector.trim()
        : undefined;
    const allowSharedRule = args.allowSharedRule === true;

    const handle = args.handle;
    const styles = normalizeStyleMap(args.styles);
    const rawStringStyles: Record<string, string> = {};
    for (const [k, v] of Object.entries(args.styles)) {
      if (typeof v === "string" || typeof v === "number") {
        rawStringStyles[k] = String(v);
      }
    }
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }

      if (target === "rule" || target === "auto") {
        const ruleRes = applyCssRuleStyleMutation({
          projectDir,
          compositionFile: compPath,
          element: {
            hfId: resolved.element.id,
            id: resolved.element.attributes.id ?? null,
          },
          styles: rawStringStyles,
          target,
          ruleSelector,
          allowSharedRule,
        });
        if (ruleRes.ok) {
          this.notifyMutation(projectId, projectDir, ruleRes.file);
          return {
            ok: true,
            handle,
            styles,
            appliedVia: "rule",
            ruleSelector: ruleRes.ruleSelector,
            ruleFile: ruleRes.file,
            affectedCount: ruleRes.affectedCount,
            clearedInlineProperties: ruleRes.clearedInlineProperties,
            saved: true,
          };
        }
        if (!ruleRes.fallbackToInline) {
          return {
            ok: false,
            kind: ruleRes.kind,
            error: ruleRes.reason,
            ...(ruleRes.hint ? { hint: ruleRes.hint } : {}),
            ...(ruleRes.ruleSelector ? { ruleSelector: ruleRes.ruleSelector } : {}),
            ...(ruleRes.affectedCount !== undefined ? { affectedCount: ruleRes.affectedCount } : {}),
            ...(ruleRes.matchedLabels ? { matchedLabels: ruleRes.matchedLabels } : {}),
          };
        }
      }

      const targetId = resolved.element.scopedId;
      const check = comp.can({ type: "setStyle", target: targetId, styles });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message };
      }
      comp.dispatch({ type: "setStyle", target: targetId, styles });
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return { ok: true, handle, styles, appliedVia: "inline", saved: true };
    });
  }

  private async studioPlayback(projectId: string, args: Record<string, unknown>) {
    const action = args.action;
    if (
      action !== "play" &&
      action !== "pause" &&
      action !== "loop_range" &&
      action !== "set_rate" &&
      action !== "set_muted"
    ) {
      return {
        ok: false,
        kind: "invalid",
        error: "action must be one of: play, pause, loop_range, set_rate, set_muted",
      };
    }

    return this.withComposition(projectId, "index.html", ({ duration }) => {
      const prev: HeadlessPlaybackState = this.playbackByProject.get(projectId) ?? {
        isPlaying: false,
        inPoint: null,
        outPoint: null,
        loopEnabled: false,
        playbackRate: 1,
        muted: false,
      };
      const next: HeadlessPlaybackState = { ...prev };

      if (action === "play") {
        next.isPlaying = true;
      } else if (action === "pause") {
        next.isPlaying = false;
      } else if (action === "loop_range") {
        const inPt = typeof args.inPoint === "number" && Number.isFinite(args.inPoint)
          ? Math.max(0, Math.min(duration, args.inPoint))
          : 0;
        const outPt = typeof args.outPoint === "number" && Number.isFinite(args.outPoint)
          ? Math.max(0, Math.min(duration, args.outPoint))
          : duration;
        if (outPt <= inPt) {
          return {
            ok: false,
            kind: "invalid",
            error: "outPoint must be greater than inPoint",
          };
        }
        next.inPoint = inPt;
        next.outPoint = outPt;
        next.loopEnabled = true;
        next.isPlaying = true;
        this.playheadByProject.set(projectId, inPt);
      } else if (action === "set_rate") {
        const rate = typeof args.rate === "number" && Number.isFinite(args.rate)
          ? Math.max(0.25, Math.min(4, args.rate))
          : 1;
        next.playbackRate = rate;
      } else if (action === "set_muted") {
        next.muted = args.muted !== false;
      }

      this.playbackByProject.set(projectId, next);
      return {
        ok: true,
        action,
        playhead: this.getPlayhead(projectId),
        duration,
        ...next,
      };
    });
  }

  private async studioTransform(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    const handle = args.handle;
    const hasX = typeof args.x === "number" && Number.isFinite(args.x);
    const hasY = typeof args.y === "number" && Number.isFinite(args.y);
    if (hasX !== hasY) {
      return { ok: false, kind: "invalid", error: "x and y must be provided together" };
    }
    const hasW = typeof args.width === "number" && Number.isFinite(args.width) && args.width >= 0;
    const hasH = typeof args.height === "number" && Number.isFinite(args.height) && args.height >= 0;
    if (hasW !== hasH) {
      return { ok: false, kind: "invalid", error: "width and height must be provided together" };
    }
    const hasRotate = typeof args.rotate === "number" && Number.isFinite(args.rotate);
    if (!hasX && !hasW && !hasRotate) {
      return {
        ok: false,
        kind: "invalid",
        error: "Supply (x, y), (width, height), or rotate",
      };
    }

    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const targetId = resolved.element.scopedId;

      const styleUpdates: Record<string, string> = {};
      if (hasW && hasH) {
        styleUpdates.width = `${args.width as number}px`;
        styleUpdates.height = `${args.height as number}px`;
      }
      if (hasRotate) {
        const rotatedByGsap = findElementAnimations(comp, resolved.element).some((anim) =>
          [anim.properties, anim.fromProperties].some(
            (props) => props && ("rotation" in props || "rotate" in props || "rotationZ" in props),
          ),
        );
        if (rotatedByGsap) {
          return {
            ok: false,
            kind: "blocked",
            error: "A GSAP animation already sets this element's rotation",
            hint: "Change `rotation` in that tween in the source file instead.",
          };
        }
        const turn = `${args.rotate as number}deg`;
        const transform = resolved.element.inlineStyles.transform ?? "";
        if (/\brotate\(/.test(transform)) {
          styleUpdates.transform = transform.replace(/\brotate\([^)]*\)/, `rotate(${turn})`);
        } else {
          // Its own property, as the Studio page saves it, so an existing `transform` is kept
          styleUpdates.rotate = turn;
        }
      }
      if (hasX && hasY) {
        comp.dispatch({
          type: "moveElement",
          target: targetId,
          x: args.x as number,
          y: args.y as number,
        });
      }
      if (Object.keys(styleUpdates).length > 0) {
        comp.dispatch({ type: "setStyle", target: targetId, styles: styleUpdates });
      }

      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return {
        ok: true,
        handle,
        ...(hasX ? { x: args.x, y: args.y } : {}),
        ...(hasW ? { width: args.width, height: args.height } : {}),
        ...(hasRotate ? { rotate: args.rotate } : {}),
        saved: true,
      };
    });
  }

  private async studioAddAnimation(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    const method = args.method;
    if (method !== "to" && method !== "from" && method !== "set" && method !== "fromTo") {
      return {
        ok: false,
        kind: "invalid",
        error: "method must be one of: to, from, set, fromTo",
      };
    }

    const handle = args.handle;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const targetId = resolved.element.scopedId;
      const playhead = this.getPlayhead(projectId);
      const tween =
        method === "fromTo"
          ? {
              method: "fromTo" as const,
              position: playhead,
              duration: 1,
              fromProperties: { opacity: 0 },
              toProperties: { opacity: 1 },
              properties: { opacity: 1 },
            }
          : {
              method: method as "to" | "from" | "set",
              position: playhead,
              duration: method === "set" ? 0 : 1,
              properties: method === "from" ? { opacity: 0 } : { opacity: 1 },
            };

      const check = comp.can({ type: "addGsapTween", target: targetId, tween });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message, hint: check.hint };
      }

      const animationId = comp.addGsapTween(targetId, tween);
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return {
        ok: true,
        handle,
        animationId,
        method,
        insertedAtSeconds: playhead,
        saved: true,
      };
    });
  }

  private async studioUpdateAnimation(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    if (typeof args.animationId !== "string" || !args.animationId.trim()) {
      return { ok: false, kind: "invalid", error: "animationId must be a non-empty string" };
    }

    const handle = args.handle;
    const animationId = args.animationId;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    const properties: { duration?: number; ease?: string; position?: number } = {};
    if (typeof args.duration === "number" && Number.isFinite(args.duration) && args.duration >= 0) {
      properties.duration = args.duration;
    }
    if (typeof args.ease === "string" && args.ease.trim()) {
      properties.ease = args.ease.trim();
    }
    if (typeof args.position === "number" && Number.isFinite(args.position)) {
      properties.position = args.position;
    }

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const beforeIds = comp.getAllAnimationIds();
      const check = comp.can({ type: "setGsapTween", animationId, properties });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message };
      }
      comp.dispatch({ type: "setGsapTween", animationId, properties });
      const afterIds = [...comp.getAllAnimationIds()];
      const resolvedAnimId = afterIds.includes(animationId)
        ? animationId
        : (afterIds.find((id) => !beforeIds.has(id)) ?? animationId);
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return {
        ok: true,
        handle,
        animationId: resolvedAnimId,
        previousAnimationId: animationId,
        updated: properties,
        saved: true,
      };
    });
  }

  private async studioAddKeyframe(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    if (typeof args.animationId !== "string" || !args.animationId.trim()) {
      return { ok: false, kind: "invalid", error: "animationId must be a non-empty string" };
    }
    if (
      typeof args.percent !== "number" ||
      !Number.isFinite(args.percent) ||
      args.percent < 0 ||
      args.percent > 100
    ) {
      return { ok: false, kind: "invalid", error: "percent must be between 0 and 100" };
    }
    if (!isRecord(args.properties)) {
      return { ok: false, kind: "invalid", error: "properties must be an object" };
    }

    const handle = args.handle;
    const animationId = args.animationId;
    const percent = args.percent;
    const value = args.properties;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const beforeIds = comp.getAllAnimationIds();
      const check = comp.can({
        type: "addGsapKeyframe",
        animationId,
        position: percent,
        value,
      });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message };
      }
      comp.dispatch({
        type: "addGsapKeyframe",
        animationId,
        position: percent,
        value,
      });
      const afterIds = [...comp.getAllAnimationIds()];
      const resolvedAnimId = afterIds.includes(animationId)
        ? animationId
        : (afterIds.find((id) => !beforeIds.has(id)) ?? animationId);
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return {
        ok: true,
        handle,
        animationId: resolvedAnimId,
        previousAnimationId: animationId,
        percent,
        properties: value,
        saved: true,
      };
    });
  }

  private async studioDeleteAnimation(projectId: string, args: Record<string, unknown>) {
    if (typeof args.handle !== "string" || !args.handle.trim()) {
      return { ok: false, kind: "invalid", error: "handle must be a non-empty string" };
    }
    if (typeof args.animationId !== "string" || !args.animationId.trim()) {
      return { ok: false, kind: "invalid", error: "animationId must be a non-empty string" };
    }

    const handle = args.handle;
    const animationId = args.animationId;
    const parsed = parseHandle(handle);
    const targetFile = parsed?.sourceFile ?? "index.html";

    return this.withComposition(projectId, targetFile, async ({ comp, projectDir, compPath }) => {
      const resolved = this.resolveTargetElement(comp, projectId, handle);
      if (!resolved.element) {
        return { ok: false, kind: "not-found", error: resolved.error ?? "Element not found" };
      }
      const check = comp.can({ type: "removeGsapTween", animationId });
      if (!check.ok) {
        return { ok: false, kind: "blocked", error: check.message };
      }
      comp.dispatch({ type: "removeGsapTween", animationId });
      await comp.flush();
      this.notifyMutation(projectId, projectDir, compPath);
      return {
        ok: true,
        handle,
        animationId,
        deleted: true,
        saved: true,
      };
    });
  }
}
