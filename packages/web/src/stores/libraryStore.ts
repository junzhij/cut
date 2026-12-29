import type {
  LibraryAssetKind,
  LibraryAuditReport,
  LibraryFolderRecord,
  LibraryFolderTreeNode,
  LibraryItemRecord,
  LibraryRootRecord,
  LibrarySearchQuery,
} from "@cut/shared";
import { create } from "zustand";
import { api } from "../lib/api";
import { broadcastLibrarySync } from "../lib/windowSync";

export interface LibraryState {
  roots: LibraryRootRecord[];
  folders: LibraryFolderRecord[];
  tree: Array<{ root: LibraryRootRecord; folders: LibraryFolderTreeNode[] }>;
  items: LibraryItemRecord[];
  total: number;
  availableTags: Array<{ tag: string; count: number }>;
  countsByKind: Record<LibraryAssetKind, number>;
  auditReport: LibraryAuditReport | null;

  selectedRootId: string | null;
  selectedFolderId: string | null;
  selectedItemId: string | null;
  selectedItemDetail: LibraryItemRecord | null;

  batchMode: boolean;
  batchSelectedIds: string[];

  query: string;
  kindFilter: LibraryAssetKind | "all";
  tagFilter: string | null;
  sortBy: NonNullable<LibrarySearchQuery["sortBy"]>;
  viewMode: "grid" | "list";

  loadingFolders: boolean;
  loadingItems: boolean;
  loadingDetail: boolean;
  error: string | null;
  revision: number;

  loadFolders: () => Promise<void>;
  loadItems: () => Promise<void>;
  refreshAll: () => Promise<void>;
  selectRoot: (rootId: string | null) => void;
  selectFolder: (rootId: string, folderId: string | null) => void;
  selectItem: (itemId: string | null) => Promise<void>;
  setQuery: (query: string) => void;
  setKindFilter: (kind: LibraryAssetKind | "all") => void;
  setTagFilter: (tag: string | null) => void;
  setSortBy: (sortBy: NonNullable<LibrarySearchQuery["sortBy"]>) => void;
  setViewMode: (mode: "grid" | "list") => void;
  setBatchMode: (enabled: boolean) => void;
  toggleBatchItem: (itemId: string) => void;
  selectAllVisibleBatch: () => void;
  clearBatchSelection: () => void;
  notifyMutated: (reason?: string, opts?: { broadcast?: boolean }) => Promise<void>;
}

const EMPTY_COUNTS: Record<LibraryAssetKind, number> = {
  video: 0,
  audio: 0,
  image: 0,
  font: 0,
  svg: 0,
  reference: 0,
};

export const useLibraryStore = create<LibraryState>((set, get) => ({
  roots: [],
  folders: [],
  tree: [],
  items: [],
  total: 0,
  availableTags: [],
  countsByKind: { ...EMPTY_COUNTS },
  auditReport: null,

  selectedRootId: null,
  selectedFolderId: null,
  selectedItemId: null,
  selectedItemDetail: null,

  batchMode: false,
  batchSelectedIds: [],

  query: "",
  kindFilter: "all",
  tagFilter: null,
  sortBy: "updatedAt",
  viewMode: "grid",

  loadingFolders: false,
  loadingItems: false,
  loadingDetail: false,
  error: null,
  revision: 0,

  loadFolders: async () => {
    set({ loadingFolders: true, error: null });
    try {
      const [res, audit] = await Promise.all([
        api.listLibraryFolders({ includeEmpty: true }),
        api.auditLibrary({ sampleLimit: 20 }).catch(() => null),
      ]);
      set({
        roots: res.roots,
        folders: res.folders,
        tree: res.tree,
        ...(audit ? { auditReport: audit } : {}),
        loadingFolders: false,
      });
    } catch (err) {
      set({
        loadingFolders: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  loadItems: async () => {
    const s = get();
    set({ loadingItems: true, error: null });
    try {
      const isUncategorizedRoot = s.selectedFolderId === "__root__";
      const res = await api.searchLibraryItems({
        query: s.query.trim() || undefined,
        rootId: s.selectedRootId || undefined,
        folderId: isUncategorizedRoot ? null : s.selectedFolderId || undefined,
        recursive: !isUncategorizedRoot,
        kind: s.kindFilter,
        tags: s.tagFilter ? [s.tagFilter] : undefined,
        sortBy: s.query.trim() ? "relevance" : s.sortBy,
        limit: 100,
      });
      set((prev) => {
        const stillExists =
          prev.selectedItemId && res.items.some((i) => i.id === prev.selectedItemId);
        const visibleIdSet = new Set(res.items.map((i) => i.id));
        const prunedBatch = prev.batchSelectedIds.filter((id) => visibleIdSet.has(id));
        return {
          items: res.items,
          total: res.total,
          availableTags: res.availableTags,
          countsByKind: res.countsByKind,
          batchSelectedIds: prunedBatch,
          loadingItems: false,
          ...(stillExists
            ? {}
            : prev.selectedItemId
              ? { selectedItemId: null, selectedItemDetail: null }
              : {}),
        };
      });
    } catch (err) {
      set({
        loadingItems: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  refreshAll: async () => {
    await Promise.all([get().loadFolders(), get().loadItems()]);
    const selectedId = get().selectedItemId;
    if (selectedId) {
      try {
        const { item } = await api.getLibraryItem(selectedId);
        set({ selectedItemDetail: item });
      } catch {
        set({ selectedItemId: null, selectedItemDetail: null });
      }
    }
  },

  selectRoot: (rootId) => {
    set({ selectedRootId: rootId, selectedFolderId: null });
    void get().loadItems();
  },

  selectFolder: (rootId, folderId) => {
    set({ selectedRootId: rootId, selectedFolderId: folderId });
    void get().loadItems();
  },

  selectItem: async (itemId) => {
    if (!itemId) {
      set({ selectedItemId: null, selectedItemDetail: null, loadingDetail: false });
      return;
    }
    const localHit = get().items.find((i) => i.id === itemId) ?? null;
    set({ selectedItemId: itemId, selectedItemDetail: localHit, loadingDetail: true });
    try {
      const { item } = await api.getLibraryItem(itemId);
      if (get().selectedItemId === itemId) {
        set({ selectedItemDetail: item, loadingDetail: false });
      }
    } catch {
      if (get().selectedItemId === itemId) {
        set({ loadingDetail: false });
      }
    }
  },

  setQuery: (query) => {
    set({ query });
  },

  setKindFilter: (kindFilter) => {
    set({ kindFilter });
    void get().loadItems();
  },

  setTagFilter: (tagFilter) => {
    set({ tagFilter });
    void get().loadItems();
  },

  setSortBy: (sortBy) => {
    set({ sortBy });
    void get().loadItems();
  },

  setViewMode: (viewMode) => {
    set({ viewMode });
  },

  setBatchMode: (enabled) => {
    set((s) => ({
      batchMode: enabled,
      batchSelectedIds: enabled ? s.batchSelectedIds : [],
    }));
  },

  toggleBatchItem: (itemId) => {
    set((s) => {
      const exists = s.batchSelectedIds.includes(itemId);
      return {
        batchMode: true,
        batchSelectedIds: exists
          ? s.batchSelectedIds.filter((id) => id !== itemId)
          : [...s.batchSelectedIds, itemId],
      };
    });
  },

  selectAllVisibleBatch: () => {
    set((s) => ({
      batchMode: true,
      batchSelectedIds: s.items.map((i) => i.id),
    }));
  },

  clearBatchSelection: () => {
    set({ batchSelectedIds: [] });
  },

  notifyMutated: async (reason, opts) => {
    set((s) => ({ revision: s.revision + 1 }));
    if (opts?.broadcast !== false) {
      broadcastLibrarySync(reason);
    }
    await get().refreshAll();
  },
}));
