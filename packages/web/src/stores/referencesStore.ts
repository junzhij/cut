import type {
  ProjectReferenceRecord,
  ProjectReferencesResponse,
  ReferenceQuotaStatus,
} from "@cut/shared";
import { create } from "zustand";
import { api } from "../lib/api";
import { broadcastReferencesSync } from "../lib/windowSync";

export interface ProjectReferencesBucket {
  references: ProjectReferenceRecord[];
  quota: ReferenceQuotaStatus | null;
  projectWritable: boolean;
  storageMode: "project" | "cut_home_fallback";
  revision: number;
  loading: boolean;
  error: string | null;
}

const EMPTY_BUCKET: ProjectReferencesBucket = {
  references: [],
  quota: null,
  projectWritable: true,
  storageMode: "project",
  revision: 0,
  loading: false,
  error: null,
};

interface ReferencesStoreState {
  byProjectId: Record<string, ProjectReferencesBucket>;
  focusedRefIdByProject: Record<string, string | null>;

  loadReferences: (projectId: string) => Promise<ProjectReferencesResponse | null>;
  uploadReferences: (
    projectId: string,
    files: File[],
    opts?: { roleTag?: string; notes?: string },
  ) => Promise<{ added: ProjectReferenceRecord[]; skipped: Array<{ filename: string; reason: string }> }>;
  linkAssets: (
    projectId: string,
    paths: string[],
    opts?: { roleTag?: string; notes?: string },
  ) => Promise<{ added: ProjectReferenceRecord[]; skipped: Array<{ path: string; reason: string }> }>;
  reorder: (projectId: string, orderedIds: string[]) => Promise<void>;
  updateReference: (
    projectId: string,
    refId: string,
    patch: {
      label?: string;
      roleTag?: string;
      notes?: string;
      syncOffsetSec?: number;
      relinkPath?: string;
    },
  ) => Promise<ProjectReferenceRecord>;
  analyzeReference: (projectId: string, refId: string) => Promise<ProjectReferenceRecord>;
  deleteReference: (projectId: string, refId: string) => Promise<void>;
  setFocusedRefId: (projectId: string, refId: string | null) => void;
}

export const useReferencesStore = create<ReferencesStoreState>((set, get) => ({
  byProjectId: {},
  focusedRefIdByProject: {},

  loadReferences: async (projectId) => {
    set((s) => {
      const existing = s.byProjectId[projectId];
      return {
        byProjectId: {
          ...s.byProjectId,
          [projectId]: {
            ...(existing ?? EMPTY_BUCKET),
            // Only show blocking loading state before the first fetch completes;
            // background SSE/BroadcastChannel refreshes stay non-disruptive so active edits never lose focus.
            loading: existing ? existing.loading : true,
            error: null,
          },
        },
      };
    });
    try {
      const data = await api.getProjectReferences(projectId);
      set((s) => {
        const currentFocus = s.focusedRefIdByProject[projectId];
        const nextFocus =
          currentFocus && data.references.some((r) => r.id === currentFocus)
            ? currentFocus
            : (data.references[0]?.id ?? null);
        return {
          byProjectId: {
            ...s.byProjectId,
            [projectId]: {
              references: data.references,
              quota: data.quota,
              projectWritable: data.projectWritable,
              storageMode: data.storageMode,
              revision: data.revision,
              loading: false,
              error: null,
            },
          },
          focusedRefIdByProject: {
            ...s.focusedRefIdByProject,
            [projectId]: nextFocus,
          },
        };
      });
      return data;
    } catch (err) {
      set((s) => ({
        byProjectId: {
          ...s.byProjectId,
          [projectId]: {
            ...(s.byProjectId[projectId] ?? EMPTY_BUCKET),
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
        },
      }));
      return null;
    }
  },

  uploadReferences: async (projectId, files, opts) => {
    const res = await api.uploadProjectReferences(projectId, files, opts);
    set((s) => ({
      byProjectId: {
        ...s.byProjectId,
        [projectId]: {
          references: res.references,
          quota: res.quota,
          projectWritable: res.projectWritable,
          storageMode: res.storageMode,
          revision: (s.byProjectId[projectId]?.revision ?? 0) + 1,
          loading: false,
          error: null,
        },
      },
      focusedRefIdByProject: {
        ...s.focusedRefIdByProject,
        [projectId]: res.added[0]?.id ?? s.focusedRefIdByProject[projectId] ?? res.references[0]?.id ?? null,
      },
    }));
    broadcastReferencesSync(projectId);
    return { added: res.added, skipped: res.skipped };
  },

  linkAssets: async (projectId, paths, opts) => {
    const res = await api.linkProjectAssetsAsReferences(projectId, paths, opts);
    await get().loadReferences(projectId);
    if (res.added[0]) {
      set((s) => ({
        focusedRefIdByProject: { ...s.focusedRefIdByProject, [projectId]: res.added[0]!.id },
      }));
    }
    broadcastReferencesSync(projectId);
    return { added: res.added, skipped: res.skipped };
  },

  reorder: async (projectId, orderedIds) => {
    const data = await api.reorderProjectReferences(projectId, orderedIds);
    set((s) => ({
      byProjectId: {
        ...s.byProjectId,
        [projectId]: {
          references: data.references,
          quota: data.quota,
          projectWritable: data.projectWritable,
          storageMode: data.storageMode,
          revision: data.revision,
          loading: false,
          error: null,
        },
      },
    }));
    broadcastReferencesSync(projectId);
  },

  updateReference: async (projectId, refId, patch) => {
    const { reference } = await api.updateProjectReference(projectId, refId, patch);
    set((s) => {
      const bucket = s.byProjectId[projectId] ?? EMPTY_BUCKET;
      return {
        byProjectId: {
          ...s.byProjectId,
          [projectId]: {
            ...bucket,
            references: bucket.references.map((r) => (r.id === refId ? reference : r)),
          },
        },
      };
    });
    broadcastReferencesSync(projectId);
    return reference;
  },

  analyzeReference: async (projectId, refId) => {
    const { reference } = await api.analyzeProjectReference(projectId, refId);
    set((s) => {
      const bucket = s.byProjectId[projectId] ?? EMPTY_BUCKET;
      return {
        byProjectId: {
          ...s.byProjectId,
          [projectId]: {
            ...bucket,
            references: bucket.references.map((r) => (r.id === refId ? reference : r)),
          },
        },
      };
    });
    broadcastReferencesSync(projectId);
    return reference;
  },

  deleteReference: async (projectId, refId) => {
    const data = await api.deleteProjectReference(projectId, refId);
    set((s) => {
      const prevFocus = s.focusedRefIdByProject[projectId];
      const nextFocus =
        prevFocus === refId ? (data.references[0]?.id ?? null) : prevFocus ?? data.references[0]?.id ?? null;
      return {
        byProjectId: {
          ...s.byProjectId,
          [projectId]: {
            references: data.references,
            quota: data.quota,
            projectWritable: data.projectWritable,
            storageMode: data.storageMode,
            revision: data.revision,
            loading: false,
            error: null,
          },
        },
        focusedRefIdByProject: {
          ...s.focusedRefIdByProject,
          [projectId]: nextFocus,
        },
      };
    });
    broadcastReferencesSync(projectId);
  },

  setFocusedRefId: (projectId, refId) =>
    set((s) => ({
      focusedRefIdByProject: { ...s.focusedRefIdByProject, [projectId]: refId },
    })),
}));
