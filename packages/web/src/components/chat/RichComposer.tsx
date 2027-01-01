import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  APP_WORKFLOW_TOOLS,
  BRAND_KIT_PRESETS,
  CUT_RESOURCES_MIME,
  WORKFLOW_TOOLS,
  type ActiveAppViewContext,
  type ContextMention,
  type CutDraggedResource,
  type LibraryFolderRecord,
  type LibraryItemRecord,
  type ProjectReferenceRecord,
} from "@cut/shared";
import { setGlobalResourceDragging, usePlayerStore } from "@cut/studio";
import {
  ArrowBendDownLeft,
  Books,
  Clock,
  Command,
  File,
  FilmSlate,
  FilmStrip,
  FolderOpen,
  Hash,
  Palette,
  PaperPlaneRight,
  Sparkle,
  Stack,
  Stop,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import {
  isImeComposing,
  localizeBrandPreset,
  localizeServerError,
  localizeSkillDescription,
  skillDisplayName,
  localizeWorkflowTool,
  useI18n,
} from "../../lib/i18n";
import { callLocalStudioTool } from "../../lib/webmcpBridge";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { useAppSessionStore } from "../../stores/appSessionStore";
import { useBrandKitStore } from "../../stores/brandKitStore";
import {
  composerDraftKey,
  EMPTY_DRAFT,
  mergeMentions,
  useComposerDraftStore,
} from "../../stores/composerDraftStore";
import { useLibraryStore } from "../../stores/libraryStore";
import { useProjectStore } from "../../stores/projectStore";
import { useReferencesStore } from "../../stores/referencesStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import { PendingEditsTray } from "./PendingEditsTray";

interface TriggerMatch {
  trigger: "@" | "#" | "/";
  query: string;
  startIndex: number;
  endIndex: number;
}

interface AutocompleteCandidate {
  id: string;
  trigger: "@" | "#" | "/";
  kind: ContextMention["kind"] | "command";
  label: string;
  value: string;
  detail: string;
  meta?: Record<string, unknown>;
}

interface StudioLookLayer {
  handle: string;
  label: string;
  tag: string;
  sourceFile: string;
}

/**
 * Symbol-aware trigger detection supporting CJK typing without spaces:
 * - `@` triggers at start, after whitespace, punctuation `(（【「，。：、`, OR CJK characters (`把背景换成@hero`),
 *   while rejecting email local-parts (`user@example.com`).
 * - `#` triggers at start, after whitespace, CJK/opening punctuation, or CJK characters.
 * - `/` strictly requires start, whitespace, or CJK/opening punctuation so paths (`assets/hero.mp4`) and URLs never false-trigger.
 */
export function findTriggerAtCursor(text: string, cursor: number): TriggerMatch | null {
  const before = text.slice(0, cursor);
  // Check `@lib <query>` or `@库 <query>` allowing one space inside explicit global library queries
  const libMatch = /(^|[\s(（【「，。：、]|\p{Script=Han})@((?:lib|库)(?:\s+[^\n@]*)?)$/iu.exec(before);
  if (libMatch) {
    const query = libMatch[2] ?? "";
    const startIndex = before.length - query.length - 1;
    return { trigger: "@", query, startIndex, endIndex: cursor };
  }

  const atMatch = /(^|[\s(（【「，。：、]|\p{Script=Han})(@)([^\s]*)$/u.exec(before);
  if (atMatch) {
    const query = atMatch[3] ?? "";
    const startIndex = before.length - query.length - 1;
    return { trigger: "@", query, startIndex, endIndex: cursor };
  }

  const hashMatch = /(^|[\s(（【「，。：、]|\p{Script=Han})(#)([^\s]*)$/u.exec(before);
  if (hashMatch) {
    const query = hashMatch[3] ?? "";
    const startIndex = before.length - query.length - 1;
    return { trigger: "#", query, startIndex, endIndex: cursor };
  }

  const slashMatch = /(^|[\s(（【「，。：、])(\/)([^\s]*)$/.exec(before);
  if (slashMatch) {
    const query = slashMatch[3] ?? "";
    const startIndex = before.length - query.length - 1;
    return { trigger: "/", query, startIndex, endIndex: cursor };
  }

  return null;
}

const RESOURCE_CATEGORY_ALIASES: Record<string, string> = {
  video: "video 视频 镜头 影片",
  audio: "audio 音频 音乐 bgm sfx 音效",
  image: "image 图片 贴图 图像",
  svg: "svg 图标 矢量",
  font: "font 字体",
  composition: "composition 合成 场景 html",
  code: "code 代码 脚本 样式",
  render: "render 导出 成片",
  other: "file 文件",
};

function parseExplicitLibraryQuery(query: string): string | null {
  const trimmed = query.trim();
  if (/^lib(?:\b|\s|:|$)/i.test(trimmed)) {
    return trimmed.replace(/^lib[:\s]*/i, "").trim();
  }
  if (/^库(?:\s|:|$)/.test(trimmed) || trimmed.startsWith("库")) {
    return trimmed.replace(/^库[:\s]*/, "").trim();
  }
  return null;
}

const VIDEO_EXT_RE = /\.(?:mp4|mov|webm|mkv|avi|m4v)$/i;

function flattenFilePaths(
  items: Array<{ name: string; path: string; type: string; children?: unknown[] }>,
  acc: string[] = [],
): string[] {
  for (const item of items) {
    if (item.type === "file") acc.push(item.path);
    if (Array.isArray(item.children)) {
      flattenFilePaths(item.children as typeof items, acc);
    }
  }
  return acc;
}

function mentionAccent(mention: ContextMention): {
  color: string;
  bg: string;
  border: string;
} {
  if (mention.kind === "layer" || mention.kind === "script") {
    return {
      color: "var(--cut-accent-green)",
      bg: "var(--cut-accent-green-light)",
      border: "var(--cut-accent-green-border)",
    };
  }
  if (mention.kind === "playhead" || mention.kind === "reference" || mention.kind === "library_folder") {
    return {
      color: "var(--cut-accent-amber)",
      bg: "var(--cut-accent-amber-light)",
      border: "var(--cut-accent-amber-border)",
    };
  }
  if (mention.kind === "skill" || mention.kind === "brand_kit" || mention.kind === "library") {
    return {
      color: "var(--cut-accent-purple)",
      bg: "var(--cut-accent-purple-light)",
      border: "var(--cut-accent-purple-border)",
    };
  }
  return {
    color: "var(--cut-accent-blue)",
    bg: "var(--cut-accent-blue-light)",
    border: "var(--cut-accent-blue-border)",
  };
}

const EMPTY_REFERENCES: ProjectReferenceRecord[] = [];

export interface RichComposerProps {
  scope?: "project" | "app";
  appViewContext?: ActiveAppViewContext | null;
}

function summarizeAppViewContext(
  view: ActiveAppViewContext | null | undefined,
  l: (zh: string, en: string) => string,
): { key: string; text: string; kind: "library" | "brand" | "project" } | null {
  if (!view) return null;
  if (view.surface === "library_modal" && view.libraryContext) {
    const lc = view.libraryContext;
    const selectedCount = lc.selectedItemIds?.length ?? 0;
    const folderLabel = lc.folderPath || lc.rootName || l("全局资源库", "Global Library");
    const uncat = lc.auditGaps?.uncategorized ?? 0;
    const extra =
      selectedCount > 0
        ? l(` · 已选 ${selectedCount} 项`, ` · ${selectedCount} selected`)
        : uncat > 0
          ? l(` · 未归类 ${uncat} 项`, ` · ${uncat} uncategorized`)
          : "";
    const key = `lib:${lc.rootId ?? ""}:${lc.folderId ?? ""}:${(lc.selectedItemIds ?? []).join(",")}`;
    return {
      key,
      kind: "library",
      text: `${l("当前视图", "Active View")}：${folderLabel}${extra}`,
    };
  }
  if (view.surface === "brand_modal" && view.brandContext?.selectedBrandName) {
    const bc = view.brandContext;
    return {
      key: `brand:${bc.selectedBrandKitId ?? bc.selectedPresetId ?? bc.selectedBrandName}`,
      kind: "brand",
      text: `${l("当前品牌", "Active Brand")}：${bc.selectedBrandName}`,
    };
  }
  if (view.surface === "studio_workspace" && (view.activeProjectName || view.activeProjectId)) {
    return {
      key: `proj:${view.activeProjectId ?? ""}`,
      kind: "project",
      text: `${l("所处工程", "Current Project")}：${view.activeProjectName || view.activeProjectId}`,
    };
  }
  return null;
}

export function RichComposer({
  scope = "project",
  appViewContext = null,
}: RichComposerProps = {}) {
  const isAppScope = scope === "app";
  const { locale, l } = useI18n();
  const projStore = usePicked(
    useSessionStore,
    "activeSessionId",
    "cancelActiveTurn",
    "clearThreadView",
    "pendingEdits",
    "projectId",
    "sendMessage",
    "sending",
    "sessions",
  );
  const appStore = usePicked(
    useAppSessionStore,
    "activeSessionId",
    "cancelActiveTurn",
    "clearThreadView",
    "composerDraftInsert",
    "consumeComposerDraftInsert",
    "consumeComposerMentions",
    "pendingComposerMentions",
    "sendMessage",
    "sending",
    "sessions",
  );

  const projectId = isAppScope ? null : projStore.projectId;
  const sessions = isAppScope ? appStore.sessions : projStore.sessions;
  const activeSessionId = isAppScope ? appStore.activeSessionId : projStore.activeSessionId;
  const pendingEdits = isAppScope ? [] : projStore.pendingEdits;
  const sending = isAppScope ? appStore.sending : projStore.sending;
  const clearThreadView = isAppScope ? appStore.clearThreadView : projStore.clearThreadView;
  const cancelActiveTurn = isAppScope ? appStore.cancelActiveTurn : projStore.cancelActiveTurn;

  const {
    projects,
    skills,
    projectFiles,
    projectResources,
    projectWritable,
    loadProjects,
    loadProjectResources,
  } = useProjectStore();
  const { globalKits, loadGlobalKits } = useBrandKitStore();
  const libraryStoreFolders = useLibraryStore((s) => s.folders);
  const libraryStoreItems = useLibraryStore((s) => s.items);
  const references = useReferencesStore((s) =>
    projectId ? (s.byProjectId[projectId]?.references ?? EMPTY_REFERENCES) : EMPTY_REFERENCES,
  );
  const linkAssetsAsReferences = useReferencesStore((s) => s.linkAssets);
  const brandBoundInStore = useBrandKitStore((s) =>
    projectId ? s.activeProjectBoundMap[projectId] : undefined,
  );
  const uiStore = useUiStore();
  const composerDraftInsert = isAppScope
    ? appStore.composerDraftInsert
    : uiStore.composerDraftInsert;
  const consumeComposerDraftInsert = isAppScope
    ? appStore.consumeComposerDraftInsert
    : uiStore.consumeComposerDraftInsert;
  const pendingComposerMentions = isAppScope
    ? appStore.pendingComposerMentions
    : uiStore.pendingComposerMentions;
  const consumeComposerMentions = isAppScope
    ? appStore.consumeComposerMentions
    : uiStore.consumeComposerMentions;

  const draftKey = composerDraftKey(scope, projectId);
  const { prompt, mentions } = useComposerDraftStore((s) => s.drafts[draftKey] ?? EMPTY_DRAFT);
  const { setPrompt, setMentions } = useMemo(() => {
    const store = useComposerDraftStore.getState();
    return {
      setPrompt: (next: Parameters<typeof store.setPrompt>[1]) => store.setPrompt(draftKey, next),
      setMentions: (next: Parameters<typeof store.setMentions>[1]) =>
        store.setMentions(draftKey, next),
    };
  }, [draftKey]);
  const [cursorPos, setCursorPos] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [liveLayers, setLiveLayers] = useState<StudioLookLayer[]>([]);
  const [libraryHits, setLibraryHits] = useState<LibraryItemRecord[]>([]);
  const [appFoldersCache, setAppFoldersCache] = useState<LibraryFolderRecord[]>([]);
  const [loadingLibraryHits, setLoadingLibraryHits] = useState(false);
  const [dismissedViewKey, setDismissedViewKey] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const vp = useViewportMetrics();
  const composerDensity = vp.isTinyHeight ? "tiny" : vp.isCompactHeight ? "compact" : "normal";
  const textareaRows = vp.isTinyHeight
    ? composerFocused && prompt.includes("\n")
      ? 2
      : 1
    : vp.isCompactHeight
      ? 2
      : 3;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Cursor and menu state belong to the draft on screen
  useEffect(() => {
    setCursorPos(useComposerDraftStore.getState().drafts[draftKey]?.prompt.length ?? 0);
    setMenuDismissed(true);
  }, [draftKey]);

  // Auto-grow textarea up to a viewport-aware ceiling without breaking compact/tiny density
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxPx = vp.isTinyHeight ? 58 : vp.isCompactHeight ? 92 : 148;
    const minPx = textareaRows * 20;
    const nextH = Math.max(minPx, Math.min(el.scrollHeight, maxPx));
    el.style.height = `${nextH}px`;
  }, [prompt, textareaRows, vp.isTinyHeight, vp.isCompactHeight]);

  useEffect(() => {
    if (!composerDraftInsert) return;
    const nextText = composerDraftInsert;
    consumeComposerDraftInsert();
    setPrompt(nextText);
    setCursorPos(nextText.length);
    setMenuDismissed(true);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      if (el.value === nextText) {
        el.setSelectionRange(nextText.length, nextText.length);
      }
    });
  }, [composerDraftInsert, consumeComposerDraftInsert, setPrompt]);

  useEffect(() => {
    if (pendingComposerMentions.length === 0) return;
    const incoming = consumeComposerMentions();
    if (incoming.length === 0) return;
    setMentions((prev) => mergeMentions(prev, incoming));
    textareaRef.current?.focus();
  }, [pendingComposerMentions, consumeComposerMentions, setMentions]);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isRunning = activeSession?.isRunning ?? false;

  const triggerMatch = useMemo(
    () => (menuDismissed ? null : findTriggerAtCursor(prompt, cursorPos)),
    [prompt, cursorPos, menuDismissed],
  );

  const explicitLibQuery = useMemo(
    () => (triggerMatch?.trigger === "@" ? parseExplicitLibraryQuery(triggerMatch.query) : null),
    [triggerMatch],
  );

  const appLibraryQuery = useMemo(() => {
    if (!isAppScope || triggerMatch?.trigger !== "@") return null;
    if (explicitLibQuery !== null) return explicitLibQuery;
    return triggerMatch.query
      .trim()
      .replace(/^(?:proj|project|folder|dir|brand|asset|项目|目录|文件夹|品牌|素材)[:\s]*/i, "")
      .trim();
  }, [isAppScope, triggerMatch, explicitLibQuery]);

  // Fetch Global Library candidates:
  // - Project scope: ONLY when user explicitly types `@lib` or `@库`
  // - App scope: ALWAYS when `@` menu is open!
  useEffect(() => {
    const activeQuery = isAppScope ? appLibraryQuery : explicitLibQuery;
    if (activeQuery === null) {
      setLibraryHits([]);
      setLoadingLibraryHits(false);
      return;
    }
    let cancelled = false;
    setLoadingLibraryHits(true);
    const timer = window.setTimeout(() => {
      void api
        .searchLibraryItems({ query: activeQuery || undefined, limit: 14 })
        .then((res) => {
          if (!cancelled) {
            setLibraryHits(res.items);
            setLoadingLibraryHits(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLibraryHits([]);
            setLoadingLibraryHits(false);
          }
        });
    }, isAppScope && !activeQuery ? 20 : 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAppScope, appLibraryQuery, explicitLibQuery]);

  // Hydrate global entities in app scope OR live WebMCP layers in project scope when `@` opens
  useEffect(() => {
    if (triggerMatch?.trigger !== "@") return;
    let cancelled = false;
    if (isAppScope) {
      if (projects.length === 0) void loadProjects();
      if (globalKits.length === 0) void loadGlobalKits();
      if (libraryStoreFolders.length === 0) {
        void api
          .listLibraryFolders()
          .then((res) => {
            if (!cancelled) setAppFoldersCache(res.folders);
          })
          .catch(() => {});
      }
      return () => {
        cancelled = true;
      };
    }
    if (projectId && projectResources.length === 0) {
      void loadProjectResources(projectId);
    }
    void callLocalStudioTool<{ ok?: boolean; elements?: StudioLookLayer[] }>("studio_look", {
      limit: 40,
    }).then((res) => {
      if (!cancelled && res?.ok && Array.isArray(res.elements)) {
        setLiveLayers(res.elements);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    isAppScope,
    triggerMatch?.trigger,
    projectId,
    projects.length,
    globalKits.length,
    libraryStoreFolders.length,
    projectResources.length,
    loadProjects,
    loadGlobalKits,
    loadProjectResources,
  ]);

  const candidates = useMemo<AutocompleteCandidate[]>(() => {
    if (!triggerMatch) return [];
    const q = triggerMatch.query.trim().toLowerCase();

    if (triggerMatch.trigger === "@") {
      // ── Application-Level Global `@` Entity Search (Projects · Folders · Library Assets · Brand Kits) ──
      if (isAppScope) {
        const effectiveFolders =
          libraryStoreFolders.length > 0 ? libraryStoreFolders : appFoldersCache;
        const effectiveLibItems =
          libraryHits.length > 0 || appLibraryQuery ? libraryHits : libraryStoreItems;

        const projCands: AutocompleteCandidate[] = projects.map((proj) => ({
          id: `proj-${proj.id}`,
          trigger: "@",
          kind: "project",
          label: proj.name,
          value: proj.id,
          detail: `${l("项目", "Project")} · ${proj.aspectRatio} · ${proj.duration}s`,
          meta: { aspectRatio: proj.aspectRatio, duration: proj.duration },
        }));

        const folderCands: AutocompleteCandidate[] = effectiveFolders.map((fld) => ({
          id: `fld-${fld.id}`,
          trigger: "@",
          kind: "library_folder",
          label: fld.relativePath,
          value: fld.id,
          detail: fld.description || l("全局资源库目录", "Global Library Folder"),
          meta: { rootId: fld.rootId, relativePath: fld.relativePath },
        }));

        const libCands: AutocompleteCandidate[] = effectiveLibItems.map((item) => ({
          id: `lib-${item.id}`,
          trigger: "@",
          kind: "library",
          label: item.title,
          value: item.id,
          detail: item.description || item.folderPath || item.filename,
          meta: {
            kind: item.kind,
            filename: item.filename,
            folderPath: item.folderPath,
            duration: item.duration,
            width: item.width,
            height: item.height,
          },
        }));

        const brandCands: AutocompleteCandidate[] = [
          ...globalKits.map((kit) => ({
            id: `brand-${kit.id}`,
            trigger: "@" as const,
            kind: "brand_kit" as const,
            label: kit.name,
            value: kit.id,
            detail: `${l("全局品牌", "Brand Kit")} v${kit.version}${kit.tagline ? ` · ${kit.tagline}` : ""}`,
            meta: { scope: "global", version: kit.version },
          })),
          ...BRAND_KIT_PRESETS.map((preset) => {
            const loc = localizeBrandPreset(preset, locale);
            return {
              id: `brand-preset-${preset.id}`,
              trigger: "@" as const,
              kind: "brand_kit" as const,
              label: loc.name,
              value: `preset:${preset.id}`,
              detail: l("官方品牌预设", "Official Brand Preset"),
              meta: { scope: "preset" },
            };
          }),
        ];

        if (!q) {
          return [
            ...projCands.slice(0, 4),
            ...folderCands.slice(0, 3),
            ...libCands.slice(0, 5),
            ...brandCands.slice(0, 4),
          ];
        }

        let pool: AutocompleteCandidate[];
        let searchTerm = q;
        if (explicitLibQuery !== null) {
          pool = [...folderCands, ...libCands];
          searchTerm = explicitLibQuery.toLowerCase();
        } else if (/^(?:proj|project|项目)(?::|\s|$)/i.test(q)) {
          pool = projCands;
          searchTerm = q.replace(/^(?:proj|project|项目)[:\s]*/i, "").trim();
        } else if (/^(?:folder|dir|目录|文件夹)(?::|\s|$)/i.test(q)) {
          pool = folderCands;
          searchTerm = q.replace(/^(?:folder|dir|目录|文件夹)[:\s]*/i, "").trim();
        } else if (/^(?:brand|品牌)(?::|\s|$)/i.test(q)) {
          pool = brandCands;
          searchTerm = q.replace(/^(?:brand|品牌)[:\s]*/i, "").trim();
        } else {
          pool = [...projCands, ...folderCands, ...libCands, ...brandCands];
        }

        const scored: Array<{ item: AutocompleteCandidate; score: number }> = [];
        for (const item of pool) {
          if (!searchTerm) {
            scored.push({ item, score: 1 });
            continue;
          }
          const labelLower = item.label.toLowerCase();
          const kindAlias =
            item.kind === "project"
              ? "project 项目 工程"
              : item.kind === "library_folder"
                ? "folder dir 目录 文件夹"
                : item.kind === "brand_kit"
                  ? "brand palette 品牌 色板 配色 规范"
                  : "library asset 素材 视频 图片 音频";
          const hay = `${labelLower} ${item.detail.toLowerCase()} ${item.value.toLowerCase()} ${kindAlias}`;
          // Also include server-returned library hits directly when searching via FTS5
          const isDirectServerHit =
            item.kind === "library" && libraryHits.some((h) => `lib-${h.id}` === item.id);
          if (!hay.includes(searchTerm) && !isDirectServerHit) continue;
          let score = isDirectServerHit ? 40 : 15;
          if (labelLower === searchTerm) score = 100;
          else if (labelLower.startsWith(searchTerm)) score = 85;
          else if (labelLower.includes(searchTerm)) score = 65;
          scored.push({ item, score });
        }

        scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
        return scored.slice(0, 18).map((s) => s.item);
      }

      // Explicit `@lib` / `@库` opt-in Global Library search in project scope (never pollutes default `@`!)
      if (explicitLibQuery !== null) {
        return libraryHits.map((item) => ({
          id: `lib-${item.id}`,
          trigger: "@",
          kind: "library" as const,
          label: item.title,
          value: item.id,
          detail: item.description || item.folderPath || item.filename,
          meta: {
            kind: item.kind,
            filename: item.filename,
            folderPath: item.folderPath,
            duration: item.duration,
            width: item.width,
            height: item.height,
          },
        }));
      }

      const playhead = usePlayerStore.getState().currentTime;
      const playheadCandidate: AutocompleteCandidate = {
        id: "playhead-now",
        trigger: "@",
        kind: "playhead",
        label: l(`播放头 (${playhead.toFixed(2)}s)`, `Playhead (${playhead.toFixed(2)}s)`),
        value: `${playhead.toFixed(2)}s`,
        detail: l("当前预览时间戳", "Current preview timestamp"),
        meta: { time: playhead },
      };

      const refCandidates: AutocompleteCandidate[] = references.map((ref) => ({
        id: `ref-${ref.id}`,
        trigger: "@",
        kind: "reference",
        label: ref.roleTag ? `${ref.label} [${ref.roleTag}]` : ref.label,
        value: `cut-ref://${ref.id}`,
        detail: ref.notes || `${l("参考视频", "Reference")} #${ref.index} · ${ref.relativePath}`,
        meta: {
          referenceId: ref.id,
          roleTag: ref.roleTag,
          relativePath: ref.relativePath,
          duration: ref.duration,
        },
      }));

      const mediaCandidates: AutocompleteCandidate[] = [];
      const fileAndCompCandidates: AutocompleteCandidate[] = [];

      if (projectResources.length > 0) {
        for (const r of projectResources) {
          const isMedia =
            r.category === "video" ||
            r.category === "audio" ||
            r.category === "image" ||
            r.category === "svg" ||
            r.category === "font" ||
            r.category === "render";
          const kind: ContextMention["kind"] =
            r.category === "composition" ? "composition" : isMedia ? "asset" : "file";
          const cand: AutocompleteCandidate = {
            id: `${kind}-${r.path}`,
            trigger: "@",
            kind,
            label: r.path,
            value: r.path,
            detail: `${r.category}${r.meta?.duration ? ` · ${r.meta.duration.toFixed(1)}s` : ""}${
              r.isReference ? ` · ${l("参考", "ref")}` : ""
            }`,
            meta: {
              category: r.category,
              ...(r.meta ?? {}),
            },
          };
          if (isMedia) mediaCandidates.push(cand);
          else fileAndCompCandidates.push(cand);
        }
      } else {
        for (const p of flattenFilePaths(projectFiles)) {
          const isMedia = /\.(mp4|mov|webm|mp3|wav|m4a|png|jpe?g|webp|svg|woff2?|ttf|otf)$/i.test(p);
          const cand: AutocompleteCandidate = {
            id: `asset-${p}`,
            trigger: "@",
            kind: isMedia ? "asset" : "file",
            label: p,
            value: p,
            detail: isMedia ? l("项目素材", "Project asset") : l("项目文件", "Project file"),
          };
          if (isMedia) mediaCandidates.push(cand);
          else fileAndCompCandidates.push(cand);
        }
      }

      const layerCandidates: AutocompleteCandidate[] = liveLayers.map((layer) => ({
        id: `layer-${layer.handle}`,
        trigger: "@",
        kind: "layer",
        label: `${layer.label} <${layer.tag}>`,
        value: layer.handle,
        detail: layer.sourceFile,
        meta: { tag: layer.tag, sourceFile: layer.sourceFile },
      }));

      const docCandidates: AutocompleteCandidate[] = [];
      const hasBoundBrandKit =
        brandBoundInStore === true ||
        (brandBoundInStore !== false && projectFiles.some((f) => f.path === "frame.md"));
      if (hasBoundBrandKit) {
        docCandidates.push({
          id: "brand-kit-doc",
          trigger: "@",
          kind: "brand_kit",
          label: l("品牌规范 (frame.md)", "Brand Kit (frame.md)"),
          value: "frame.md",
          detail: l("色彩、字体、Logo 与动效规范", "Colors, typography, logo & motion tokens"),
        });
      }
      docCandidates.push({
        id: "script-transcript-doc",
        trigger: "@",
        kind: "script",
        label: l("脚本字幕 (transcript.json)", "Script (transcript.json)"),
        value: "transcript.json",
        detail: l("词级转写文稿与剪辑标记", "Word-level transcript & cut markers"),
      });

      // Empty query: quota-balanced grouping so media assets & references are NEVER buried behind live layers!
      if (!q) {
        return [
          playheadCandidate,
          ...refCandidates.slice(0, 3),
          ...mediaCandidates.slice(0, 5),
          ...fileAndCompCandidates.slice(0, 3),
          ...layerCandidates.slice(0, 3),
          ...docCandidates,
        ];
      }

      // Optional category filter prefix (`@ref`, `@asset`, `@file`, `@layer`)
      let pool: AutocompleteCandidate[];
      let searchTerm = q;
      if (q === "ref" || q.startsWith("ref:")) {
        pool = refCandidates;
        searchTerm = q.replace(/^ref:?/, "").trim();
      } else if (q === "asset" || q.startsWith("asset:")) {
        pool = mediaCandidates;
        searchTerm = q.replace(/^asset:?/, "").trim();
      } else if (q === "file" || q.startsWith("file:")) {
        pool = fileAndCompCandidates;
        searchTerm = q.replace(/^file:?/, "").trim();
      } else if (q === "layer" || q.startsWith("layer:")) {
        pool = layerCandidates;
        searchTerm = q.replace(/^layer:?/, "").trim();
      } else {
        pool = [
          playheadCandidate,
          ...refCandidates,
          ...mediaCandidates,
          ...fileAndCompCandidates,
          ...layerCandidates,
          ...docCandidates,
          ...projects
            .filter((proj) => proj.id !== projectId)
            .map((proj) => ({
              id: `proj-${proj.id}`,
              trigger: "@" as const,
              kind: "project" as const,
              label: proj.name,
              value: proj.id,
              detail: `${proj.aspectRatio} · ${proj.dir}`,
            })),
        ];
      }

      const scored: Array<{ item: AutocompleteCandidate; score: number }> = [];
      for (const item of pool) {
        if (!searchTerm) {
          scored.push({ item, score: 1 });
          continue;
        }
        const labelLower = item.label.toLowerCase();
        const baseName = labelLower.includes("/")
          ? labelLower.slice(labelLower.lastIndexOf("/") + 1)
          : labelLower;
        const catAlias =
          typeof item.meta?.category === "string"
            ? RESOURCE_CATEGORY_ALIASES[item.meta.category] ?? ""
            : item.kind === "reference"
              ? "reference 参考 视频"
              : "";
        const hay = `${labelLower} ${item.detail.toLowerCase()} ${catAlias}`;
        if (!hay.includes(searchTerm)) continue;
        let score = 10;
        if (baseName === searchTerm || labelLower === searchTerm) score = 100;
        else if (baseName.startsWith(searchTerm)) score = 80;
        else if (labelLower.startsWith(searchTerm)) score = 70;
        else if (baseName.includes(searchTerm)) score = 55;
        else if (item.kind === "asset" || item.kind === "reference") score = 35;
        scored.push({ item, score });
      }

      scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
      return scored.slice(0, 16).map((s) => s.item);
    }

    if (triggerMatch.trigger === "#") {
      const toolSource = isAppScope ? APP_WORKFLOW_TOOLS : WORKFLOW_TOOLS;
      return toolSource.map((t) => {
        const loc = localizeWorkflowTool(t, locale);
        return {
          id: `tool-${t.id}`,
          trigger: "#" as const,
          kind: "tool" as const,
          label: t.id,
          value: t.id,
          detail: `${loc.label} · ${loc.description}`,
        };
      }).filter(
        (item) =>
          !q ||
          item.label.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q),
      );
    }

    // `/` commands + skills
    const slashItems: AutocompleteCandidate[] = [
      {
        id: "cmd-clear",
        trigger: "/",
        kind: "command",
        label: "clear",
        value: "clear",
        detail: l("开启全新的空白对话会话", "Start a fresh conversation session"),
      },
      {
        id: "cmd-compact",
        trigger: "/",
        kind: "command",
        label: "compact",
        value: "compact",
        detail: l("请智能体精简总结当前上下文", "Ask the agent to summarize current context concisely"),
      },
      ...skills.map((s) => ({
        id: `skill-${s.name}`,
        trigger: "/" as const,
        kind: "skill" as const,
        label: skillDisplayName(s.name),
        value: s.name,
        detail: localizeSkillDescription(s.name, s.description, locale),
      })),
    ];

    return slashItems
      .filter(
        (item) =>
          !q ||
          item.label.toLowerCase().includes(q) ||
          item.value.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q),
      )
      .slice(0, 30);
  }, [
    isAppScope,
    triggerMatch,
    explicitLibQuery,
    appLibraryQuery,
    libraryHits,
    libraryStoreItems,
    libraryStoreFolders,
    appFoldersCache,
    globalKits,
    liveLayers,
    projectFiles,
    projectResources,
    references,
    brandBoundInStore,
    projects,
    projectId,
    skills,
    locale,
    l,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [triggerMatch?.trigger, triggerMatch?.query]);

  // Candidates shrink when async results arrive; the highlighted row must stay on a real option
  const activeIndex = Math.min(selectedIndex, Math.max(0, candidates.length - 1));

  // Keep active keyboard-selected autocomplete option visible inside scrollable popover
  useEffect(() => {
    if (!triggerMatch || candidates.length === 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, triggerMatch, candidates.length]);

  const applyCandidate = (item: AutocompleteCandidate) => {
    if (!triggerMatch) return;

    if (item.kind === "command" && item.value === "clear") {
      setPrompt("");
      setMentions([]);
      clearThreadView();
      return;
    }

    const before = prompt.slice(0, triggerMatch.startIndex);
    const after = prompt.slice(triggerMatch.endIndex);

    if (item.kind === "command" && item.value === "compact") {
      const nextText = `${before}/compact ${after}`.trimStart();
      setPrompt(nextText);
      setCursorPos(nextText.length);
      setMenuDismissed(true);
      textareaRef.current?.focus();
      return;
    }

    const cleanBefore = before.endsWith(" ") && after.startsWith(" ") ? before.slice(0, -1) : before;
    const combined = `${cleanBefore}${after}`;
    const trimmedLeading = combined.replace(/^\s+/, "");
    const strippedLeadingCount = combined.length - trimmedLeading.length;
    const nextCursor = Math.max(0, cleanBefore.length - strippedLeadingCount);
    setPrompt(trimmedLeading);
    setCursorPos(nextCursor);
    setMenuDismissed(true);

    const mention: ContextMention = {
      id: `${item.id}-${Date.now()}`,
      trigger: item.trigger,
      kind: item.kind === "command" ? "skill" : item.kind,
      label: item.label,
      value: item.value,
      detail: item.detail,
      meta: item.meta,
    };

    setMentions((prev) =>
      prev.some((m) => m.trigger === mention.trigger && m.value === mention.value)
        ? prev
        : [...prev, mention],
    );

    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      if (el.value === trimmedLeading) {
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const viewSummary = useMemo(
    () => (isAppScope ? summarizeAppViewContext(appViewContext, l) : null),
    [isAppScope, appViewContext, l],
  );
  const isViewContextAttached = Boolean(viewSummary && dismissedViewKey !== viewSummary.key);

  const handleSubmit = async (explicitMode?: "send" | "steer" | "queue") => {
    const trimmed = prompt.trim();
    if (!trimmed && pendingEdits.length === 0 && mentions.length === 0) return;
    // Enter bypasses the disabled button, so check here too and keep the text
    if (sending) return;

    if (trimmed === "/clear") {
      setPrompt("");
      setMentions([]);
      clearThreadView();
      return;
    }

    const mode = explicitMode ?? (isRunning ? "steer" : "send");
    const sentMentions = [...mentions];
    setPrompt("");
    setMentions([]);
    setMenuDismissed(false);

    const sent = isAppScope
      ? await appStore.sendMessage(trimmed, {
          mode,
          mentions: sentMentions,
          appViewContext: isViewContextAttached ? appViewContext : null,
        })
      : await projStore.sendMessage(trimmed, {
          mode,
          mentions: sentMentions,
          includePendingEdits: true,
        });
    if (!sent) {
      useComposerDraftStore
        .getState()
        .restore(draftKey, { prompt: trimmed, mentions: sentMentions });
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return;
    if (triggerMatch && candidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((activeIndex + 1) % candidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((activeIndex - 1 + candidates.length) % candidates.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const item = candidates[activeIndex];
        if (item) applyCandidate(item);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    } else if (triggerMatch && e.key === "Escape") {
      e.preventDefault();
      setMenuDismissed(true);
      return;
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (isRunning && (e.metaKey || e.ctrlKey)) {
        void handleSubmit("queue");
      } else {
        void handleSubmit(isRunning ? "steer" : "send");
      }
    }
  };

  const handleTriggerButtonClick = (sym: "@" | "#" | "/") => {
    const el = textareaRef.current;
    el?.focus();
    // If an empty trigger is already open: clicking the same symbol toggles it off;
    // clicking a different symbol swaps it cleanly in-place (never leaving "@ #").
    if (triggerMatch && triggerMatch.query === "") {
      if (triggerMatch.trigger === sym) {
        const next = `${prompt.slice(0, triggerMatch.startIndex)}${prompt.slice(triggerMatch.endIndex)}`;
        setPrompt(next);
        setCursorPos(triggerMatch.startIndex);
        setMenuDismissed(true);
        window.requestAnimationFrame(() => {
          if (!el) return;
          el.focus();
          if (el.value === next) {
            el.setSelectionRange(triggerMatch.startIndex, triggerMatch.startIndex);
          }
        });
        return;
      }
      const next = `${prompt.slice(0, triggerMatch.startIndex)}${sym}${prompt.slice(triggerMatch.endIndex)}`;
      const nextPos = triggerMatch.startIndex + 1;
      setPrompt(next);
      setCursorPos(nextPos);
      setMenuDismissed(false);
      window.requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        if (el.value === next) {
          el.setSelectionRange(nextPos, nextPos);
        }
      });
      return;
    }

    const pos = el?.selectionStart ?? prompt.length;
    const prefix = pos > 0 && !/\s/.test(prompt[pos - 1]!) ? " " : "";
    const next = `${prompt.slice(0, pos)}${prefix}${sym}${prompt.slice(pos)}`;
    const nextPos = pos + prefix.length + 1;
    setPrompt(next);
    setCursorPos(nextPos);
    setMenuDismissed(false);
    window.requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      if (el.value === next) {
        el.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const showAutocomplete = Boolean(triggerMatch && (candidates.length > 0 || triggerMatch.query.length > 0 || loadingLibraryHits));
  const canSubmit = (prompt.trim().length > 0 || pendingEdits.length > 0 || mentions.length > 0) && !sending;

  const describeError = (err: unknown) =>
    localizeServerError(err instanceof Error ? err.message : String(err), locale);

  const flashDropNotice = (msg: string) => {
    setDropNotice(msg);
    window.setTimeout(() => setDropNotice((prev) => (prev === msg ? null : prev)), 3200);
  };

  const attachMentionsDeduped = (incoming: ContextMention[]) => {
    if (incoming.length === 0) return;
    setMentions((prev) => mergeMentions(prev, incoming));
    textareaRef.current?.focus();
  };

  const handleComposerDrop = async (e: React.DragEvent) => {
    setDropActive(false);
    setGlobalResourceDragging(false);

    // 1. Cut Resource Explorer / FileTree / ReferencePanel drag
    const rawCut = e.dataTransfer.getData(CUT_RESOURCES_MIME);
    if (rawCut) {
      e.preventDefault();
      e.stopPropagation();
      try {
        const items = JSON.parse(rawCut) as CutDraggedResource[];
        const nextMentions: ContextMention[] = items.map((item) => ({
          id: `${item.kind}:${item.referenceId ?? item.libraryItemId ?? item.path}`,
          trigger: "@",
          kind: item.kind,
          label: item.label || item.path,
          value: item.kind === "reference" && item.referenceId ? `cut-ref://${item.referenceId}` : item.path,
          detail: item.detail ?? item.mediaKind,
          meta: {
            ...(item.referenceId ? { referenceId: item.referenceId } : {}),
            ...(item.duration ? { duration: item.duration } : {}),
            ...(item.width ? { width: item.width, height: item.height } : {}),
          },
        }));
        attachMentionsDeduped(nextMentions);
        return;
      } catch {
        // fall through
      }
    }

    // 2. Legacy HyperFrames asset drag
    const rawHfAsset = e.dataTransfer.getData("application/x-hyperframes-asset");
    if (rawHfAsset) {
      e.preventDefault();
      e.stopPropagation();
      try {
        const parsed = JSON.parse(rawHfAsset) as { path?: string };
        if (parsed.path) {
          attachMentionsDeduped([
            { id: `asset:${parsed.path}`, trigger: "@", kind: "asset", label: parsed.path, value: parsed.path },
          ]);
          return;
        }
      } catch {
        // ignore
      }
    }

    // 3a. OS local files dropped onto App-Scope RichComposer -> upload directly into Global Library!
    if (e.dataTransfer.files.length > 0 && isAppScope) {
      e.preventDefault();
      e.stopPropagation();
      const files = Array.from(e.dataTransfer.files);
      try {
        const targetFolderId =
          appViewContext?.libraryContext?.folderId &&
          appViewContext.libraryContext.folderId !== "__root__"
            ? appViewContext.libraryContext.folderId
            : null;
        const res = await api.uploadLibraryFiles({ files, folderId: targetFolderId });
        if (res.items.length > 0) {
          attachMentionsDeduped(
            res.items.map((it) => ({
              id: `lib-${it.id}`,
              trigger: "@",
              kind: "library",
              label: it.title,
              value: it.id,
              detail: it.filename,
              meta: { kind: it.kind, duration: it.duration },
            })),
          );
          void useLibraryStore.getState().notifyMutated("item_created");
        }
        const rejected = res.skipped?.[0];
        if (rejected) {
          flashDropNotice(
            `${l("未能导入", "Not imported")} ${rejected.filename}: ${localizeServerError(rejected.reason, locale)}`,
          );
        }
      } catch (err) {
        flashDropNotice(describeError(err));
      }
      return;
    }

    // 3b. OS local files dropped onto Project-Scope RichComposer -> upload to assets/ on writable project
    if (e.dataTransfer.files.length > 0 && projectId) {
      e.preventDefault();
      e.stopPropagation();
      if (!projectWritable) {
        flashDropNotice(
          l(
            "当前导入项目为只读目录，无法写入 assets/；如需作为参考视频，请直接拖到右侧「参考视频」面板。",
            "Project directory is read-only; drop videos onto the Reference Panel instead.",
          ),
        );
        return;
      }
      const files = Array.from(e.dataTransfer.files);
      const uploadedMentions: ContextMention[] = [];
      for (const file of files) {
        try {
          const res = await api.uploadMediaAsset(projectId, file);
          uploadedMentions.push({
            id: `asset:${res.asset.relativePath}`,
            trigger: "@",
            kind: "asset",
            label: res.asset.relativePath,
            value: res.asset.relativePath,
            detail: res.asset.kind,
            meta: { kind: res.asset.kind, duration: res.asset.duration },
          });
        } catch (err) {
          flashDropNotice(describeError(err));
        }
      }
      if (uploadedMentions.length > 0) {
        attachMentionsDeduped(uploadedMentions);
        void loadProjectResources(projectId, { force: true });
      }
      return;
    }

    // 4. Plain-text path fallback if it matches an exact project resource
    const plain = e.dataTransfer.getData("text/plain").trim();
    if (plain && projectResources.some((r) => r.path === plain)) {
      e.preventDefault();
      e.stopPropagation();
      attachMentionsDeduped([
        { id: `asset:${plain}`, trigger: "@", kind: "asset", label: plain, value: plain },
      ]);
    }
  };

  return (
    <div
      data-testid="rich-composer-dropzone"
      className="cut-composer-box pt-2 shrink-0 relative"
      style={{
        background: "var(--cut-surface)",
        borderTop: `1px solid ${dropActive ? "var(--cut-accent-green)" : "var(--cut-border)"}`,
      }}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes(CUT_RESOURCES_MIME) ||
          e.dataTransfer.types.includes("application/x-hyperframes-asset") ||
          e.dataTransfer.types.includes("Files") ||
          e.dataTransfer.types.includes("text/plain")
        ) {
          e.preventDefault();
          setDropActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDropActive(false);
        }
      }}
      onDrop={(e) => void handleComposerDrop(e)}
    >
      {/* Pending Video Edits Queue (project scope only) */}
      {!isAppScope && (
        <PendingEditsTray
          disabled={!canSubmit}
          onSendEdits={() => void handleSubmit(isRunning ? "steer" : "send")}
        />
      )}

      {/* Floating @ / # / / Autocomplete Menu */}
      {showAutocomplete && triggerMatch && (
        <div
          data-testid="composer-autocomplete"
          className="cut-popover absolute left-3 right-3 bottom-full mb-1.5 z-50 rounded-xl overflow-hidden"
        >
          <div
            className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10.5px] cut-mono"
            style={{
              background: "var(--cut-surface2)",
              borderBottom: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span className="truncate">
              {triggerMatch.trigger === "@"
                ? isAppScope
                  ? l(
                      "全局实体直引（项目 · 目录 · 素材 · 品牌规范）",
                      "Global entities (Projects · Folders · Library Assets · Brand Kits)",
                    )
                  : explicitLibQuery !== null
                    ? l("全局资源库检索 (@lib / @库)", "Global Library Search (@lib)")
                    : l(
                        "引用本项目上下文（素材、参考、图层、文件 · 输入 @lib 搜全局库）",
                        "Reference context (layers, assets, playhead, projects)",
                      )
                : triggerMatch.trigger === "#"
                  ? isAppScope
                    ? l("总制片工作流指令", "Application Producer workflows")
                    : l("工作流工具", "Workflow tools")
                  : l("斜杠指令与技能", "Commands & skills")}
            </span>
            <span className="cut-autocomplete-hint shrink-0 whitespace-nowrap opacity-80">
              {l("↑↓ 选择 · Enter 插入 · Esc", "↑↓ · Enter · Esc")}
            </span>
          </div>

          {candidates.length === 0 ? (
            <div
              className="px-3 py-3 text-[11.5px] text-center"
              style={{ color: "var(--cut-text-tertiary)" }}
            >
              {l(`没有匹配「${triggerMatch.trigger}${triggerMatch.query}」的项`, `No matches for "${triggerMatch.trigger}${triggerMatch.query}"`)}
            </div>
          ) : (
            <div
              role="listbox"
              aria-label={l("上下文补全建议", "Context autocomplete suggestions")}
              className="max-h-[220px] overflow-y-auto cut-scroll p-1"
            >
              {candidates.map((item, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={item.id}
                    ref={(node) => {
                      optionRefs.current[idx] = node;
                    }}
                    role="option"
                    aria-selected={active}
                    type="button"
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyCandidate(item);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between gap-2 transition-colors"
                    style={{
                      background: active ? "var(--cut-surface2)" : "transparent",
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {item.kind === "layer" ? (
                        <Stack size={12} className="shrink-0" style={{ color: "var(--cut-accent-green)" }} />
                      ) : item.kind === "playhead" ? (
                        <Clock size={12} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
                      ) : item.kind === "reference" ? (
                        <FilmStrip size={12} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
                      ) : item.kind === "library_folder" ? (
                        <FolderOpen size={12} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
                      ) : item.kind === "library" ? (
                        <Books size={12} className="shrink-0" style={{ color: "var(--cut-accent-purple)" }} />
                      ) : item.kind === "brand_kit" ? (
                        <Palette size={12} className="shrink-0" style={{ color: "var(--cut-accent-purple)" }} />
                      ) : item.kind === "project" ? (
                        <FilmSlate size={12} className="shrink-0" style={{ color: "var(--cut-accent-blue)" }} />
                      ) : item.trigger === "#" ? (
                        <Hash size={12} className="shrink-0" style={{ color: "var(--cut-accent-blue)" }} />
                      ) : item.trigger === "/" ? (
                        item.kind === "skill" ? (
                          <Sparkle size={12} className="shrink-0" style={{ color: "var(--cut-accent-purple)" }} />
                        ) : (
                          <Command size={12} className="shrink-0" style={{ color: "var(--cut-text-secondary)" }} />
                        )
                      ) : (
                        <File size={12} className="shrink-0" style={{ color: "var(--cut-text-secondary)" }} />
                      )}
                      <span
                        className="text-[12px] cut-mono font-medium truncate"
                        style={{ color: "var(--cut-heading)" }}
                      >
                        {item.trigger}
                        {item.label}
                      </span>
                    </div>
                    <span
                      className="text-[10.5px] truncate max-w-[140px] shrink-0"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {item.detail}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Composer Box */}
      <div
        data-composer-density={composerDensity}
        className={
          vp.isTinyHeight
            ? "px-2 pb-1.5 space-y-1"
            : vp.isCompactHeight
              ? "px-2.5 pb-2 space-y-1.5"
              : "px-3 pb-3 space-y-2"
        }
      >
        {/* Active App View Context Capsule (scope="app") */}
        {isAppScope && viewSummary && isViewContextAttached && (
          <div
            data-testid="app-view-context-pill"
            className="flex items-center justify-between gap-2 px-2 py-1 rounded-md text-[11px]"
            style={{
              background: "var(--cut-surface2)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
              {viewSummary.kind === "library" ? (
                <FolderOpen size={12} className="shrink-0" style={{ color: "var(--cut-accent-amber)" }} />
              ) : viewSummary.kind === "brand" ? (
                <Palette size={12} className="shrink-0" style={{ color: "var(--cut-accent-purple)" }} />
              ) : (
                <FilmSlate size={12} className="shrink-0" style={{ color: "var(--cut-accent-green)" }} />
              )}
              <span className="truncate">{viewSummary.text}</span>
            </span>
            <button
              type="button"
              onClick={() => setDismissedViewKey(viewSummary.key)}
              className="shrink-0 p-0.5 rounded hover:opacity-80"
              title={l("下一条指令暂不附带当前视图上下文", "Detach current view context")}
              aria-label={l("移除视图上下文", "Detach view context")}
            >
              <X size={11} />
            </button>
          </div>
        )}

        {/* Active Mention Chips */}
        {dropNotice && (
          <div
            className="px-2 py-1 rounded text-[11px]"
            style={{
              background: "var(--cut-accent-amber-light)",
              border: "1px solid var(--cut-accent-amber-border)",
              color: "var(--cut-accent-amber)",
            }}
          >
            {dropNotice}
          </div>
        )}
        {mentions.length > 0 && (
          <div className="flex flex-wrap gap-1" data-testid="composer-mentions">
            {mentions.map((m) => {
              const accent = mentionAccent(m);
              const canPromoteToRef =
                Boolean(projectId) && m.kind === "asset" && VIDEO_EXT_RE.test(m.value);
              return (
                <span
                  key={m.id}
                  className="inline-flex items-center gap-1 text-[11px] cut-mono px-2 py-0.5 rounded-md"
                  style={{
                    background: accent.bg,
                    border: `1px solid ${accent.border}`,
                    color: "var(--cut-heading)",
                  }}
                >
                  <span style={{ color: accent.color, fontWeight: 600 }}>
                    {!isAppScope && m.kind === "library"
                      ? "@lib:"
                      : m.kind === "library_folder"
                        ? "@dir:"
                        : m.trigger}
                  </span>
                  <span className="max-w-[150px] truncate">{m.label}</span>
                  {canPromoteToRef && (
                    <button
                      type="button"
                      onClick={() => {
                        if (!projectId) return;
                        void linkAssetsAsReferences(projectId, [m.value])
                          .then(({ added, skipped }) => {
                            flashDropNotice(
                              added.length === 0 && skipped[0]
                                ? `${l("未设为参考视频：", "Not linked as reference: ")}${localizeServerError(skipped[0].reason, locale)}`
                                : l(`已设为参考视频：${m.label}`, `Linked as reference: ${m.label}`),
                            );
                          })
                          .catch((err: unknown) => {
                            flashDropNotice(describeError(err));
                          });
                      }}
                      className="px-1 py-px rounded text-[9.5px] font-sans hover:opacity-85"
                      style={{
                        background: "var(--cut-accent-amber-light)",
                        color: "var(--cut-accent-amber)",
                      }}
                      title={l("零拷贝设为参考视频", "Link as Reference Video (0 copy)")}
                    >
                      {l("设为参考", "Set Ref")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMentions((prev) => prev.filter((x) => x.id !== m.id))}
                    className="hover:opacity-75 transition-opacity"
                    aria-label={l(`移除 ${m.label}`, `Remove ${m.label}`)}
                  >
                    <X size={10} />
                  </button>
                </span>
              );
            })}
          </div>
        )}

        <div
          className={`cut-composer-shell ${vp.isTinyHeight ? "p-1.5 space-y-1" : "p-2.5 space-y-2"}`}
        >
          <textarea
            ref={textareaRef}
            rows={textareaRows}
            value={prompt}
            aria-label={
              isAppScope
                ? l("输入跨项目统筹、套片建项或全局素材整理指令", "Describe cross-project planning or asset curation instructions")
                : l("输入视频修改或创作指令", "Describe video edits or creative instructions")
            }
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            onChange={(e) => {
              setPrompt(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
              setMenuDismissed(false);
            }}
            onClick={(e) => {
              setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0);
            }}
            onKeyUp={(e) => {
              setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              isRunning
                ? l(
                    "执行中 — Enter 实时纠偏 · ⌘/Ctrl+Enter 排队…",
                    "Agent is running — Enter to steer, Cmd+Enter to queue…",
                  )
                : isAppScope
                  ? l(
                      "统筹规划套片、整理全局素材库或创建品牌规范…（输入 @ 引用项目/素材/目录/品牌）",
                      "Plan 1→N suites, curate global assets, or architect brand kits… (@ to mention)",
                    )
                  : l("描述需要修改的画面或动效…", "Describe edits…")
            }
            className="w-full bg-transparent text-[12.5px] leading-relaxed resize-none focus:outline-none cut-scroll overflow-y-auto"
            style={{ color: "var(--cut-text)" }}
          />

          <div
            className={`flex flex-wrap items-center justify-between gap-1.5 ${vp.isTinyHeight ? "pt-0" : "pt-0.5"}`}
          >
            <div className="flex items-center gap-1 shrink-0">
              {(
                [
                  {
                    sym: "@" as const,
                    tip: l("引用上下文（图层/素材/播放头）", "Reference context (layers, assets, playhead)"),
                  },
                  {
                    sym: "#" as const,
                    tip: l("调用工作流工具", "Insert workflow tool"),
                  },
                  {
                    sym: "/" as const,
                    tip: l("启用斜杠指令或技能", "Insert command or skill"),
                  },
                ] as const
              ).map(({ sym, tip }) => {
                const isActive = triggerMatch?.trigger === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    data-composer-trigger={sym}
                    aria-expanded={isActive}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleTriggerButtonClick(sym)}
                    className="cut-btn-ghost h-6 min-w-6 px-1.5 text-[11px] cut-mono font-medium inline-flex items-center justify-center"
                    style={{
                      background: isActive ? "var(--cut-accent-green-light)" : "var(--cut-surface)",
                      borderColor: isActive ? "var(--cut-accent-green-border)" : "var(--cut-border)",
                      color: isActive ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                    }}
                    title={tip}
                  >
                    {sym}
                  </button>
                );
              })}

              {!isRunning && !vp.isTinyHeight && (
                <span
                  className="cut-composer-shortcut-hint ml-1 text-[10px] cut-mono select-none"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {l("Enter 发送 · ⇧↵ 换行", "↵ Send · ⇧↵ Newline")}
                </span>
              )}
            </div>

            <div className="cut-composer-actions flex items-center gap-1.5 ml-auto">
              {isRunning && (
                <>
                  <button
                    type="button"
                    onClick={() => void cancelActiveTurn()}
                    className={`${vp.isCompactHeight ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-[11.5px]"} rounded-md font-medium inline-flex items-center gap-1 whitespace-nowrap transition-opacity hover:opacity-90`}
                    style={{
                      background: "var(--cut-accent-red-light)",
                      border: "1px solid var(--cut-accent-red-border)",
                      color: "var(--cut-accent-red)",
                    }}
                  >
                    <Stop size={12} weight="fill" />
                    {l("停止", "Stop")}
                  </button>
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit("queue")}
                    className={`cut-btn-secondary ${vp.isCompactHeight ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-[11.5px]"} inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40`}
                    title={l(
                      "排入当前轮次之后执行 (Cmd/Ctrl+Enter)",
                      "Queue after current turn (Cmd/Ctrl+Enter)",
                    )}
                  >
                    {l("排队", "Queue")}
                  </button>
                </>
              )}

              <button
                type="button"
                data-testid="composer-send-btn"
                disabled={!canSubmit}
                onClick={() => void handleSubmit(isRunning ? "steer" : "send")}
                className={`cut-btn-primary ${vp.isCompactHeight ? "h-6 px-2.5 text-[11px]" : "h-7 px-3 text-[11.5px]"} inline-flex items-center gap-1.5 whitespace-nowrap`}
              >
                {isRunning ? (
                  <>
                    <ArrowBendDownLeft size={12} />
                    {l("实时纠偏", "Steer")}
                  </>
                ) : (
                  <>
                    <PaperPlaneRight size={12} weight="fill" />
                    {l("发送", "Send")}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
