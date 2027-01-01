import type { ContextMention, CutLocale, ToolRehearsalMode } from "@cut/shared";
import { setStudioLocale } from "@cut/studio";
import { create } from "zustand";
import { broadcastLocaleChange } from "../lib/windowSync";

export type CutTheme = "dark" | "paper";
export type OverlayToolMode = "select" | "draw" | "comment" | "range";
export type RightCreativePanel = "script" | "brand_kit" | "reference" | null;
export type DetachablePanelId = "chat" | "creative" | "terminal";
export type PanelPlacement = "docked" | "floating";
export type WorkspacePreset = "studio" | "agent_preview" | "canvas_focus" | "clean_preview";
export type DragCursor = "col-resize" | "row-resize" | "nwse-resize" | "nesw-resize" | "grabbing" | null;
export type LibraryStudioMode = "manage" | "pick_asset" | "pick_reference";
export type HomeCreationTab = "make" | "reference" | "script" | "producer";
export type StudioChatScope = "project" | "app";

export interface FloatingRect {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

const LAYOUT_STORAGE_KEY = "cut.layout.v2";

const DEFAULT_FLOATING_RECTS: Record<DetachablePanelId, FloatingRect> = {
  chat: { x: 20, y: 52, width: 360, height: 540, zIndex: 51 },
  creative: { x: 1036, y: 52, width: 380, height: 540, zIndex: 52 },
  terminal: { x: 260, y: 612, width: 756, height: 264, zIndex: 53 },
};

interface PersistedLayout {
  leftSidebarWidth: number;
  rightCreativeWidth: number;
  terminalHeight: number;
  terminalMinimized: boolean;
  pendingTrayHeight: number;
  chatPlacement: PanelPlacement;
  creativePlacement: PanelPlacement;
  terminalPlacement: PanelPlacement;
  timelineVisible: boolean;
  studioLeftDockVisible: boolean;
  studioRightDockVisible: boolean;
  workspacePreset: WorkspacePreset;
  floatingRects: Record<DetachablePanelId, FloatingRect>;
}

const DEFAULT_LAYOUT: PersistedLayout = {
  leftSidebarWidth: 360,
  rightCreativeWidth: 360,
  terminalHeight: 220,
  terminalMinimized: false,
  pendingTrayHeight: 164,
  chatPlacement: "docked",
  creativePlacement: "docked",
  terminalPlacement: "docked",
  timelineVisible: true,
  studioLeftDockVisible: true,
  studioRightDockVisible: true,
  workspacePreset: "studio",
  floatingRects: {
    chat: { ...DEFAULT_FLOATING_RECTS.chat },
    creative: { ...DEFAULT_FLOATING_RECTS.creative },
    terminal: { ...DEFAULT_FLOATING_RECTS.terminal },
  },
};

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function clampFloatingRect(rect: FloatingRect, vw: number, vh: number): FloatingRect {
  const safeVw = Math.max(320, vw);
  const safeVh = Math.max(240, vh);
  const maxWidth = Math.max(280, safeVw - 16);
  const maxHeight = Math.max(160, safeVh - 52);
  const width = clampNumber(rect.width, 280, maxWidth);
  const height = clampNumber(rect.height, 160, maxHeight);
  const maxX = Math.max(8, safeVw - Math.min(width, safeVw - 16) - 8);
  const x = clampNumber(rect.x, 8, Math.max(8, Math.min(maxX, safeVw - 120)));
  const y = clampNumber(rect.y, 44, Math.max(44, safeVh - 48));
  return {
    x,
    y,
    width,
    height,
    zIndex: Math.max(50, Math.round(rect.zIndex || 51)),
  };
}

function readInitialTheme(): CutTheme {
  try {
    const saved = localStorage.getItem("cut.theme");
    return saved === "paper" ? "paper" : "dark";
  } catch {
    return "dark";
  }
}

function parseLocaleParam(raw: string | null): CutLocale | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "en" || lower === "en-us" || lower === "en-gb") return "en";
  if (lower === "zh" || lower === "zh-cn" || lower === "zh-hans") return "zh-CN";
  return null;
}

function readInitialLocale(): CutLocale {
  try {
    if (typeof window !== "undefined") {
      const searchLang = parseLocaleParam(new URLSearchParams(window.location.search).get("lang"));
      if (searchLang) return searchLang;
      const hash = window.location.hash;
      const qIdx = hash.indexOf("?");
      if (qIdx >= 0) {
        const hashLang = parseLocaleParam(new URLSearchParams(hash.slice(qIdx + 1)).get("lang"));
        if (hashLang) return hashLang;
      }
    }
    const saved = localStorage.getItem("cut.locale");
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // ignore storage errors
  }
  return "zh-CN";
}

function readPersistedLayout(): PersistedLayout {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return cloneDefaultLayout();
    const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    const safePlacement = (val: unknown): PanelPlacement =>
      val === "floating" ? "floating" : "docked";
    const safePreset = (val: unknown): WorkspacePreset =>
      val === "agent_preview" || val === "canvas_focus" || val === "clean_preview"
        ? val
        : "studio";
    const rects = parsed.floatingRects;
    return {
      leftSidebarWidth: clampNumber(parsed.leftSidebarWidth ?? 360, 260, 560),
      rightCreativeWidth: clampNumber(parsed.rightCreativeWidth ?? 360, 280, 560),
      terminalHeight: clampNumber(parsed.terminalHeight ?? 220, 96, 520),
      terminalMinimized: Boolean(parsed.terminalMinimized),
      pendingTrayHeight: clampNumber(parsed.pendingTrayHeight ?? 164, 72, 320),
      chatPlacement: safePlacement(parsed.chatPlacement),
      creativePlacement: safePlacement(parsed.creativePlacement),
      terminalPlacement: safePlacement(parsed.terminalPlacement),
      timelineVisible: parsed.timelineVisible !== false,
      studioLeftDockVisible: parsed.studioLeftDockVisible !== false,
      studioRightDockVisible: parsed.studioRightDockVisible !== false,
      workspacePreset: safePreset(parsed.workspacePreset),
      floatingRects: normalizeFloatingZOrder({
        chat: clampFloatingRect(rects?.chat ?? DEFAULT_FLOATING_RECTS.chat, vw, vh),
        creative: clampFloatingRect(rects?.creative ?? DEFAULT_FLOATING_RECTS.creative, vw, vh),
        terminal: clampFloatingRect(rects?.terminal ?? DEFAULT_FLOATING_RECTS.terminal, vw, vh),
      }),
    };
  } catch {
    return cloneDefaultLayout();
  }
}

function cloneDefaultLayout(): PersistedLayout {
  return {
    ...DEFAULT_LAYOUT,
    floatingRects: {
      chat: { ...DEFAULT_FLOATING_RECTS.chat },
      creative: { ...DEFAULT_FLOATING_RECTS.creative },
      terminal: { ...DEFAULT_FLOATING_RECTS.terminal },
    },
  };
}

function saveLayout(state: PersistedLayout): void {
  try {
    const payload: PersistedLayout = {
      leftSidebarWidth: state.leftSidebarWidth,
      rightCreativeWidth: state.rightCreativeWidth,
      terminalHeight: state.terminalHeight,
      terminalMinimized: state.terminalMinimized,
      pendingTrayHeight: state.pendingTrayHeight,
      chatPlacement: state.chatPlacement,
      creativePlacement: state.creativePlacement,
      terminalPlacement: state.terminalPlacement,
      timelineVisible: state.timelineVisible,
      studioLeftDockVisible: state.studioLeftDockVisible,
      studioRightDockVisible: state.studioRightDockVisible,
      workspacePreset: state.workspacePreset,
      floatingRects: state.floatingRects,
    };
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function applyDocumentTheme(theme: CutTheme): void {
  if (typeof document === "undefined") return;
  if (theme === "paper") {
    document.documentElement.setAttribute("data-theme", "paper");
  } else {
    document.documentElement.removeAttribute("data-theme");
  }
  try {
    localStorage.setItem("cut.theme", theme);
  } catch {
    // ignore storage errors
  }
}

export function applyDocumentLocale(locale: CutLocale, persist = true): void {
  setStudioLocale(locale);
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
    document.documentElement.setAttribute("data-locale", locale);
    document.title =
      locale === "zh-CN"
        ? "Cut — AI 视频工作台"
        : "Cut — AI Video Studio";
  }
  if (persist) {
    try {
      localStorage.setItem("cut.locale", locale);
    } catch {
      // ignore storage errors
    }
  }
}

interface UiState extends PersistedLayout {
  theme: CutTheme;
  locale: CutLocale;
  leftSidebarCollapsed: boolean;
  rightCreativePanel: RightCreativePanel;
  terminalOpen: boolean;
  overlayTool: OverlayToolMode;
  settingsOpen: boolean;
  skillStudioOpen: boolean;
  brandKitStudioOpen: boolean;
  brandKitStudioInitialId: string | null;
  brandAiOpen: boolean;
  templateMarketOpen: boolean;
  libraryStudioOpen: boolean;
  libraryStudioMode: LibraryStudioMode;
  libraryStudioInitialItemId: string | null;
  libraryStudioInitialFolderId: string | null;
  libraryAiOpen: boolean;
  homeCreationTab: HomeCreationTab;
  homeProducerSidebarOpen: boolean;
  studioChatScope: StudioChatScope;
  importModalOpen: boolean;
  commandPaletteOpen: boolean;
  workstationCenterOpen: boolean;
  composerDraftInsert: string | null;
  pendingComposerMentions: ContextMention[];
  isDraggingLayout: boolean;
  dragCursor: DragCursor;

  setTheme: (theme: CutTheme) => void;
  toggleTheme: () => void;
  setLocale: (locale: CutLocale, options?: { broadcast?: boolean; persist?: boolean }) => void;
  toggleLocale: () => void;
  setLeftSidebarWidth: (width: number) => void;
  setLeftSidebarCollapsed: (collapsed: boolean) => void;
  setRightCreativePanel: (panel: RightCreativePanel) => void;
  toggleRightCreativePanel: (panel: Exclude<RightCreativePanel, null>) => void;
  setRightCreativeWidth: (width: number) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  setTerminalHeight: (height: number) => void;
  setTerminalMinimized: (minimized: boolean) => void;
  toggleTerminalMinimized: () => void;
  setPendingTrayHeight: (height: number) => void;
  setChatPlacement: (placement: PanelPlacement) => void;
  setCreativePlacement: (placement: PanelPlacement) => void;
  setTerminalPlacement: (placement: PanelPlacement) => void;
  setTimelineVisible: (visible: boolean) => void;
  setStudioLeftDockVisible: (visible: boolean) => void;
  setStudioRightDockVisible: (visible: boolean) => void;
  bringFloatingToFront: (id: DetachablePanelId) => void;
  updateFloatingRect: (id: DetachablePanelId, patch: Partial<FloatingRect>) => void;
  clampAllFloatingRects: (vw: number, vh: number) => void;
  applyWorkspacePreset: (preset: WorkspacePreset) => void;
  resetWorkspaceLayout: () => void;
  setDraggingLayout: (active: boolean, cursor?: DragCursor) => void;
  setOverlayTool: (tool: OverlayToolMode) => void;
  setSettingsOpen: (open: boolean) => void;
  setSkillStudioOpen: (open: boolean) => void;
  setBrandKitStudioOpen: (open: boolean) => void;
  openBrandKitStudio: (initialKitId?: string | null, opts?: { openAi?: boolean }) => void;
  setBrandAiOpen: (open: boolean) => void;
  toggleBrandAiOpen: () => void;
  setTemplateMarketOpen: (open: boolean) => void;
  setLibraryStudioOpen: (open: boolean) => void;
  openLibraryStudio: (opts?: {
    mode?: LibraryStudioMode;
    initialItemId?: string | null;
    initialFolderId?: string | null;
    openAi?: boolean;
  }) => void;
  setLibraryAiOpen: (open: boolean) => void;
  toggleLibraryAiOpen: () => void;
  setHomeCreationTab: (tab: HomeCreationTab) => void;
  setHomeProducerSidebarOpen: (open: boolean) => void;
  toggleHomeProducerSidebar: () => void;
  setStudioChatScope: (scope: StudioChatScope) => void;
  toggleStudioChatScope: () => void;
  setImportModalOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setWorkstationCenterOpen: (open: boolean) => void;
  requestComposerDraftInsert: (text: string) => void;
  consumeComposerDraftInsert: () => void;
  queueComposerMentions: (mentions: ContextMention[]) => void;
  consumeComposerMentions: () => ContextMention[];
}

const initialLayout = readPersistedLayout();

function normalizeFloatingZOrder(
  rects: Record<DetachablePanelId, FloatingRect>,
  frontId?: DetachablePanelId,
): Record<DetachablePanelId, FloatingRect> {
  const order: DetachablePanelId[] = ["chat", "creative", "terminal"];
  order.sort((a, b) => {
    if (frontId && a === frontId) return 1;
    if (frontId && b === frontId) return -1;
    return rects[a].zIndex - rects[b].zIndex;
  });
  return {
    chat: { ...rects.chat, zIndex: 51 + order.indexOf("chat") },
    creative: { ...rects.creative, zIndex: 51 + order.indexOf("creative") },
    terminal: { ...rects.terminal, zIndex: 51 + order.indexOf("terminal") },
  };
}

export const useUiStore = create<UiState>((set, get) => ({
  ...initialLayout,
  theme: readInitialTheme(),
  locale: readInitialLocale(),
  leftSidebarCollapsed: false,
  rightCreativePanel: null,
  terminalOpen: false,
  overlayTool: "select",
  settingsOpen: false,
  skillStudioOpen: false,
  brandKitStudioOpen: false,
  brandKitStudioInitialId: null,
  brandAiOpen: false,
  templateMarketOpen: false,
  libraryStudioOpen: false,
  libraryStudioMode: "manage",
  libraryStudioInitialItemId: null,
  libraryStudioInitialFolderId: null,
  libraryAiOpen: false,
  homeCreationTab: "make",
  homeProducerSidebarOpen: false,
  studioChatScope: "project",
  importModalOpen: false,
  commandPaletteOpen: false,
  workstationCenterOpen: false,
  composerDraftInsert: null,
  pendingComposerMentions: [],
  isDraggingLayout: false,
  dragCursor: null,

  setTheme: (theme) => {
    applyDocumentTheme(theme);
    set({ theme });
  },
  toggleTheme: () => {
    const next: CutTheme = get().theme === "dark" ? "paper" : "dark";
    applyDocumentTheme(next);
    set({ theme: next });
  },
  setLocale: (locale, options) => {
    const shouldPersist = options?.persist !== false;
    const shouldBroadcast = options?.broadcast !== false;
    applyDocumentLocale(locale, shouldPersist);
    set({ locale });
    if (shouldBroadcast) {
      broadcastLocaleChange(locale);
    }
  },
  toggleLocale: () => {
    const next: CutLocale = get().locale === "zh-CN" ? "en" : "zh-CN";
    get().setLocale(next);
  },

  setLeftSidebarWidth: (width) => {
    const clamped = clampNumber(width, 260, 560);
    set((s) => {
      const next = { ...s, leftSidebarWidth: clamped };
      saveLayout(next);
      return { leftSidebarWidth: clamped };
    });
  },
  setLeftSidebarCollapsed: (collapsed) => set({ leftSidebarCollapsed: collapsed }),

  setRightCreativePanel: (panel) => set({ rightCreativePanel: panel }),
  toggleRightCreativePanel: (panel) =>
    set((s) => ({ rightCreativePanel: s.rightCreativePanel === panel ? null : panel })),
  setRightCreativeWidth: (width) => {
    const clamped = clampNumber(width, 280, 560);
    set((s) => {
      const next = { ...s, rightCreativeWidth: clamped };
      saveLayout(next);
      return { rightCreativeWidth: clamped };
    });
  },

  setTerminalOpen: (open) =>
    set((s) => (open && s.terminalMinimized ? { terminalOpen: true, terminalMinimized: false } : { terminalOpen: open })),
  toggleTerminal: () =>
    set((s) =>
      s.terminalOpen
        ? { terminalOpen: false }
        : { terminalOpen: true, terminalMinimized: false },
    ),
  setTerminalHeight: (height) => {
    const clamped = clampNumber(height, 96, 520);
    set((s) => {
      const next = { ...s, terminalHeight: clamped };
      saveLayout(next);
      return { terminalHeight: clamped };
    });
  },
  setTerminalMinimized: (minimized) => {
    set((s) => {
      const next = { ...s, terminalMinimized: minimized };
      saveLayout(next);
      return { terminalMinimized: minimized };
    });
  },
  toggleTerminalMinimized: () => {
    set((s) => {
      const minimized = !s.terminalMinimized;
      const next = { ...s, terminalMinimized: minimized };
      saveLayout(next);
      return { terminalMinimized: minimized };
    });
  },

  setPendingTrayHeight: (height) => {
    const clamped = clampNumber(height, 72, 320);
    set((s) => {
      const next = { ...s, pendingTrayHeight: clamped };
      saveLayout(next);
      return { pendingTrayHeight: clamped };
    });
  },

  setChatPlacement: (placement) => {
    set((s) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const vh = typeof window !== "undefined" ? window.innerHeight : 900;
      const floatingRects =
        placement === "floating"
          ? normalizeFloatingZOrder(
              {
                ...s.floatingRects,
                chat: clampFloatingRect(s.floatingRects.chat, vw, vh),
              },
              "chat",
            )
          : s.floatingRects;
      const next = { ...s, chatPlacement: placement, floatingRects };
      saveLayout(next);
      return { chatPlacement: placement, floatingRects };
    });
  },
  setCreativePlacement: (placement) => {
    set((s) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const vh = typeof window !== "undefined" ? window.innerHeight : 900;
      const floatingRects =
        placement === "floating"
          ? normalizeFloatingZOrder(
              {
                ...s.floatingRects,
                creative: clampFloatingRect(s.floatingRects.creative, vw, vh),
              },
              "creative",
            )
          : s.floatingRects;
      const next = { ...s, creativePlacement: placement, floatingRects };
      saveLayout(next);
      return { creativePlacement: placement, floatingRects };
    });
  },
  setTerminalPlacement: (placement) => {
    set((s) => {
      const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
      const vh = typeof window !== "undefined" ? window.innerHeight : 900;
      const floatingRects =
        placement === "floating"
          ? normalizeFloatingZOrder(
              {
                ...s.floatingRects,
                terminal: clampFloatingRect(s.floatingRects.terminal, vw, vh),
              },
              "terminal",
            )
          : s.floatingRects;
      const next = {
        ...s,
        terminalPlacement: placement,
        terminalMinimized: placement === "floating" ? false : s.terminalMinimized,
        floatingRects,
      };
      saveLayout(next);
      return {
        terminalPlacement: placement,
        terminalMinimized: next.terminalMinimized,
        floatingRects,
      };
    });
  },

  setTimelineVisible: (visible) => {
    set((s) => {
      const next = { ...s, timelineVisible: visible };
      saveLayout(next);
      return { timelineVisible: visible };
    });
  },
  setStudioLeftDockVisible: (visible) => {
    set((s) => {
      const next = { ...s, studioLeftDockVisible: visible };
      saveLayout(next);
      return { studioLeftDockVisible: visible };
    });
  },
  setStudioRightDockVisible: (visible) => {
    set((s) => {
      const next = { ...s, studioRightDockVisible: visible };
      saveLayout(next);
      return { studioRightDockVisible: visible };
    });
  },

  bringFloatingToFront: (id) => {
    set((s) => {
      const top = Math.max(
        s.floatingRects.chat.zIndex,
        s.floatingRects.creative.zIndex,
        s.floatingRects.terminal.zIndex,
      );
      if (s.floatingRects[id].zIndex === top && top <= 53) return s;
      const floatingRects = normalizeFloatingZOrder(s.floatingRects, id);
      saveLayout({ ...s, floatingRects });
      return { floatingRects };
    });
  },

  updateFloatingRect: (id, patch) => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
    const vh = typeof window !== "undefined" ? window.innerHeight : 900;
    set((s) => {
      const merged = { ...s.floatingRects[id], ...patch };
      const floatingRects = {
        ...s.floatingRects,
        [id]: clampFloatingRect(merged, vw, vh),
      };
      saveLayout({ ...s, floatingRects });
      return { floatingRects };
    });
  },

  clampAllFloatingRects: (vw, vh) => {
    set((s) => {
      const floatingRects = {
        chat: clampFloatingRect(s.floatingRects.chat, vw, vh),
        creative: clampFloatingRect(s.floatingRects.creative, vw, vh),
        terminal: clampFloatingRect(s.floatingRects.terminal, vw, vh),
      };
      const changed =
        floatingRects.chat.x !== s.floatingRects.chat.x ||
        floatingRects.chat.y !== s.floatingRects.chat.y ||
        floatingRects.chat.width !== s.floatingRects.chat.width ||
        floatingRects.chat.height !== s.floatingRects.chat.height ||
        floatingRects.creative.x !== s.floatingRects.creative.x ||
        floatingRects.creative.y !== s.floatingRects.creative.y ||
        floatingRects.creative.width !== s.floatingRects.creative.width ||
        floatingRects.creative.height !== s.floatingRects.creative.height ||
        floatingRects.terminal.x !== s.floatingRects.terminal.x ||
        floatingRects.terminal.y !== s.floatingRects.terminal.y ||
        floatingRects.terminal.width !== s.floatingRects.terminal.width ||
        floatingRects.terminal.height !== s.floatingRects.terminal.height;
      if (!changed) return s;
      saveLayout({ ...s, floatingRects });
      return { floatingRects };
    });
  },

  applyWorkspacePreset: (preset) => {
    set((s) => {
      let patch: Partial<UiState> = { workspacePreset: preset };
      if (preset === "studio") {
        patch = {
          workspacePreset: preset,
          leftSidebarCollapsed: false,
          chatPlacement: "docked",
          timelineVisible: true,
          studioLeftDockVisible: true,
          studioRightDockVisible: true,
        };
      } else if (preset === "agent_preview") {
        patch = {
          workspacePreset: preset,
          leftSidebarCollapsed: false,
          chatPlacement: "docked",
          rightCreativePanel: null,
          timelineVisible: true,
          studioLeftDockVisible: false,
          studioRightDockVisible: false,
        };
      } else if (preset === "canvas_focus") {
        patch = {
          workspacePreset: preset,
          leftSidebarCollapsed: true,
          rightCreativePanel: null,
          terminalOpen: false,
          timelineVisible: true,
          studioLeftDockVisible: false,
          studioRightDockVisible: false,
        };
      } else if (preset === "clean_preview") {
        patch = {
          workspacePreset: preset,
          leftSidebarCollapsed: true,
          rightCreativePanel: null,
          terminalOpen: false,
          timelineVisible: false,
          studioLeftDockVisible: false,
          studioRightDockVisible: false,
        };
      }
      saveLayout({ ...s, ...patch });
      return patch;
    });
  },

  resetWorkspaceLayout: () => {
    try {
      localStorage.removeItem(LAYOUT_STORAGE_KEY);
    } catch {
      // ignore
    }
    set({
      ...cloneDefaultLayout(),
      leftSidebarCollapsed: false,
      rightCreativePanel: null,
      terminalOpen: false,
    });
  },

  setDraggingLayout: (active, cursor = null) =>
    set({ isDraggingLayout: active, dragCursor: active ? cursor : null }),

  setOverlayTool: (tool) => set({ overlayTool: tool }),
  setSettingsOpen: (open) => set({ settingsOpen: open }),
  setSkillStudioOpen: (open) => set({ skillStudioOpen: open }),
  setBrandKitStudioOpen: (open) =>
    set((s) => ({
      brandKitStudioOpen: open,
      brandKitStudioInitialId: open ? s.brandKitStudioInitialId : null,
    })),
  openBrandKitStudio: (initialKitId = null, opts) =>
    set((s) => ({
      brandKitStudioOpen: true,
      brandKitStudioInitialId: initialKitId,
      brandAiOpen: opts?.openAi ?? s.brandAiOpen,
    })),
  setBrandAiOpen: (open) => set({ brandAiOpen: open }),
  toggleBrandAiOpen: () => set((s) => ({ brandAiOpen: !s.brandAiOpen })),
  setTemplateMarketOpen: (open) => set({ templateMarketOpen: open }),
  setLibraryStudioOpen: (open) =>
    set((s) => ({
      libraryStudioOpen: open,
      libraryStudioMode: open ? s.libraryStudioMode : "manage",
      libraryStudioInitialItemId: open ? s.libraryStudioInitialItemId : null,
      libraryStudioInitialFolderId: open ? s.libraryStudioInitialFolderId : null,
    })),
  openLibraryStudio: (opts) =>
    set((s) => ({
      libraryStudioOpen: true,
      libraryStudioMode: opts?.mode ?? "manage",
      libraryStudioInitialItemId: opts?.initialItemId ?? null,
      libraryStudioInitialFolderId: opts?.initialFolderId ?? null,
      libraryAiOpen: opts?.openAi ?? s.libraryAiOpen,
    })),
  setLibraryAiOpen: (open) => set({ libraryAiOpen: open }),
  toggleLibraryAiOpen: () => set((s) => ({ libraryAiOpen: !s.libraryAiOpen })),
  setHomeCreationTab: (tab) => set({ homeCreationTab: tab }),
  setHomeProducerSidebarOpen: (open) => set({ homeProducerSidebarOpen: open }),
  toggleHomeProducerSidebar: () =>
    set((s) => ({ homeProducerSidebarOpen: !s.homeProducerSidebarOpen })),
  setStudioChatScope: (scope) => set({ studioChatScope: scope }),
  toggleStudioChatScope: () =>
    set((s) => ({ studioChatScope: s.studioChatScope === "app" ? "project" : "app" })),
  setImportModalOpen: (open) => set({ importModalOpen: open }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setWorkstationCenterOpen: (open) => set({ workstationCenterOpen: open }),
  requestComposerDraftInsert: (text) => set({ composerDraftInsert: text }),
  consumeComposerDraftInsert: () => set({ composerDraftInsert: null }),
  queueComposerMentions: (mentions) =>
    set((s) => ({
      pendingComposerMentions: [...s.pendingComposerMentions, ...mentions],
    })),
  consumeComposerMentions: () => {
    const items = get().pendingComposerMentions;
    if (items.length > 0) set({ pendingComposerMentions: [] });
    return items;
  },
}));
