import type {
  BrandKitAsset,
  CreateGlobalBrandKitRequest,
  GlobalBrandKitRecord,
  UpdateGlobalBrandKitRequest,
} from "@cut/shared";
import { create } from "zustand";
import { api } from "../lib/api";
import { broadcastBrandKitSync } from "../lib/windowSync";

export interface BrandKitUndoSnapshot {
  oid: string;
  kind: "detach" | "pull";
}

interface BrandKitLibraryState {
  globalKits: GlobalBrandKitRecord[];
  loading: boolean;
  loadedOnce: boolean;
  /** Monotonic revision incremented on global library mutations so mounted panels re-check drift while preserving unsaved project drafts. */
  revision: number;
  /** Per-project revision incremented when a project's mounted Brand Kit is replaced externally (e.g. from BrandKitStudioModal or another window). */
  projectMountRevision: Record<string, number>;
  /** Tracks whether each open project has a bound Brand Kit (`frame.md`), used by RichComposer @ autocomplete. */
  activeProjectBoundMap: Record<string, boolean>;
  /** Persisted per-project ShadowGit undo OID across panel close/reopen for Detach and Pull actions. */
  undoSnapshotByProject: Record<string, BrandKitUndoSnapshot | null>;

  loadGlobalKits: () => Promise<GlobalBrandKitRecord[]>;
  createGlobalKit: (req: CreateGlobalBrandKitRequest) => Promise<GlobalBrandKitRecord>;
  updateGlobalKit: (
    kitId: string,
    req: UpdateGlobalBrandKitRequest,
  ) => Promise<GlobalBrandKitRecord>;
  deleteGlobalKit: (kitId: string) => Promise<void>;
  uploadGlobalAsset: (
    kitId: string,
    file: File,
    role: "logo" | "font" | "media",
  ) => Promise<{ asset: BrandKitAsset; brandKit: GlobalBrandKitRecord }>;
  deleteGlobalAsset: (kitId: string, filename: string) => Promise<GlobalBrandKitRecord>;
  bumpRevision: (options?: { broadcast?: boolean }) => void;
  notifyProjectMounted: (
    projectId: string,
    bound?: boolean,
    options?: { broadcast?: boolean },
  ) => void;
  setProjectBound: (projectId: string, bound: boolean) => void;
  setUndoSnapshot: (projectId: string, snapshot: BrandKitUndoSnapshot | null) => void;
}

export const useBrandKitStore = create<BrandKitLibraryState>((set) => ({
  globalKits: [],
  loading: false,
  loadedOnce: false,
  revision: 0,
  projectMountRevision: {},
  activeProjectBoundMap: {},
  undoSnapshotByProject: {},

  loadGlobalKits: async () => {
    set({ loading: true });
    try {
      const { brandKits } = await api.listGlobalBrandKits();
      set({ globalKits: brandKits, loading: false, loadedOnce: true });
      return brandKits;
    } catch {
      set({ loading: false });
      return [];
    }
  },

  createGlobalKit: async (req) => {
    const { brandKit } = await api.createGlobalBrandKit(req);
    set((s) => ({
      globalKits: [brandKit, ...s.globalKits.filter((k) => k.id !== brandKit.id)],
      revision: s.revision + 1,
    }));
    broadcastBrandKitSync({ scope: "global" });
    return brandKit;
  },

  updateGlobalKit: async (kitId, req) => {
    const { brandKit } = await api.updateGlobalBrandKit(kitId, req);
    set((s) => ({
      globalKits: [
        brandKit,
        ...s.globalKits.filter((k) => k.id !== kitId),
      ],
      revision: s.revision + 1,
    }));
    broadcastBrandKitSync({ scope: "global" });
    return brandKit;
  },

  deleteGlobalKit: async (kitId) => {
    await api.deleteGlobalBrandKit(kitId);
    set((s) => ({
      globalKits: s.globalKits.filter((k) => k.id !== kitId),
      revision: s.revision + 1,
    }));
    broadcastBrandKitSync({ scope: "global" });
  },

  uploadGlobalAsset: async (kitId, file, role) => {
    const res = await api.uploadGlobalBrandAsset(kitId, file, role);
    set((s) => ({
      globalKits: [
        res.brandKit,
        ...s.globalKits.filter((k) => k.id !== kitId),
      ],
      revision: s.revision + 1,
    }));
    broadcastBrandKitSync({ scope: "global" });
    return res;
  },

  deleteGlobalAsset: async (kitId, filename) => {
    const { brandKit } = await api.deleteGlobalBrandAsset(kitId, filename);
    set((s) => ({
      globalKits: [
        brandKit,
        ...s.globalKits.filter((k) => k.id !== kitId),
      ],
      revision: s.revision + 1,
    }));
    broadcastBrandKitSync({ scope: "global" });
    return brandKit;
  },

  bumpRevision: (options) => {
    set((s) => ({ revision: s.revision + 1 }));
    if (options?.broadcast !== false) {
      broadcastBrandKitSync({ scope: "global" });
    }
  },

  notifyProjectMounted: (projectId, bound = true, options) => {
    set((s) => ({
      projectMountRevision: {
        ...s.projectMountRevision,
        [projectId]: (s.projectMountRevision[projectId] ?? 0) + 1,
      },
      activeProjectBoundMap: {
        ...s.activeProjectBoundMap,
        [projectId]: bound,
      },
      undoSnapshotByProject: {
        ...s.undoSnapshotByProject,
        [projectId]: null,
      },
    }));
    if (options?.broadcast !== false) {
      broadcastBrandKitSync({ scope: "project", projectId, bound, replaced: true });
    }
  },

  setProjectBound: (projectId, bound) =>
    set((s) => {
      if (s.activeProjectBoundMap[projectId] === bound) return s;
      return {
        activeProjectBoundMap: {
          ...s.activeProjectBoundMap,
          [projectId]: bound,
        },
      };
    }),

  setUndoSnapshot: (projectId, snapshot) =>
    set((s) => ({
      undoSnapshotByProject: {
        ...s.undoSnapshotByProject,
        [projectId]: snapshot,
      },
    })),
}));
