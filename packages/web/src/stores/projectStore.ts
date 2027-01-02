import type {
  CreateProjectRequest,
  ProjectRecord,
  ProjectResourceEntry,
  SkillInfo,
  UpdateProjectRequest,
} from "@cut/shared";
import { create } from "zustand";
import { api, type StudioFileItem } from "../lib/api";
import { getLocale, L, localizeServerError } from "../lib/i18n";

interface ProjectState {
  projects: ProjectRecord[];
  skills: SkillInfo[];
  projectFiles: StudioFileItem[];
  projectResources: ProjectResourceEntry[];
  projectResourcesProjectId: string | null;
  projectResourcesRevision: string | null;
  projectWritable: boolean;
  loading: boolean;
  error: string | null;

  loadProjects: () => Promise<ProjectRecord[]>;
  loadSkills: () => Promise<SkillInfo[]>;
  loadProjectFiles: (projectId: string) => Promise<StudioFileItem[]>;
  loadProjectResources: (projectId: string, opts?: { force?: boolean }) => Promise<ProjectResourceEntry[]>;
  createProject: (
    req: CreateProjectRequest,
  ) => Promise<{ project: ProjectRecord; initialPrompt?: string }>;
  importProject: (dir: string, name?: string) => Promise<ProjectRecord>;
  deleteProject: (id: string, deleteFiles?: boolean) => Promise<void>;
  updateProject: (id: string, patch: UpdateProjectRequest) => Promise<ProjectRecord>;
}

// The project whose files the UI currently wants; late responses for a previous project are dropped.
let wantedProjectId: string | null = null;
let resourcesRequestSeq = 0;
let resourcesAppliedSeq = 0;
let projectsRequestSeq = 0;

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  skills: [],
  projectFiles: [],
  projectResources: [],
  projectResourcesProjectId: null,
  projectResourcesRevision: null,
  projectWritable: true,
  loading: false,
  error: null,

  loadProjects: async () => {
    const seq = ++projectsRequestSeq;
    set({ loading: true, error: null });
    try {
      const { projects } = await api.listProjects();
      if (seq !== projectsRequestSeq) return projects;
      set({ projects, loading: false });
      return projects;
    } catch (err) {
      if (seq !== projectsRequestSeq) return [];
      const loc = getLocale();
      set({
        loading: false,
        error:
          err instanceof Error
            ? localizeServerError(err.message, loc)
            : L(loc, "加载项目列表失败", "Failed to load projects"),
      });
      return [];
    }
  },

  loadSkills: async () => {
    try {
      const { skills } = await api.listSkills();
      set({ skills });
      return skills;
    } catch {
      return [];
    }
  },

  loadProjectFiles: async (projectId: string) => {
    wantedProjectId = projectId;
    try {
      const files = await api.listProjectFiles(projectId);
      if (wantedProjectId === projectId) set({ projectFiles: files });
      return files;
    } catch {
      // Same data also arrives with loadProjectResources; keep what is shown
      return wantedProjectId === projectId ? get().projectFiles : [];
    }
  },

  loadProjectResources: async (projectId: string, opts) => {
    const prev = get();
    const sameProject = prev.projectResourcesProjectId === projectId;
    const seq = ++resourcesRequestSeq;
    wantedProjectId = projectId;
    if (!sameProject && prev.projectResourcesProjectId !== null) {
      // Never offer the previous project's files while the new list loads
      set({
        projectResources: [],
        projectResourcesProjectId: null,
        projectResourcesRevision: null,
        projectFiles: [],
      });
    }
    const etag = !opts?.force && sameProject ? prev.projectResourcesRevision : null;
    try {
      const res = await api.getProjectResources(projectId, etag);
      if (res.notModified) {
        return get().projectResources;
      }
      const resources = res.data.resources;
      if (wantedProjectId !== projectId || seq < resourcesAppliedSeq) return resources;
      resourcesAppliedSeq = seq;
      const flatFiles: StudioFileItem[] = resources.map((r) => ({
        name: r.name,
        path: r.path,
        type: "file",
      }));
      set({
        projectResources: resources,
        projectResourcesProjectId: projectId,
        projectResourcesRevision: res.data.revision,
        projectWritable: res.data.projectWritable,
        projectFiles: flatFiles,
      });
      return resources;
    } catch {
      return get().projectResourcesProjectId === projectId ? get().projectResources : [];
    }
  },

  createProject: async (req: CreateProjectRequest) => {
    const res = await api.createProject(req);
    set((s) => ({ projects: [res.project, ...s.projects.filter((p) => p.id !== res.project.id)] }));
    return res;
  },

  importProject: async (dir: string, name?: string) => {
    const { project } = await api.importProject({ dir, name });
    set((s) => ({ projects: [project, ...s.projects.filter((p) => p.id !== project.id)] }));
    return project;
  },

  deleteProject: async (id: string, deleteFiles = false) => {
    await api.deleteProject(id, deleteFiles);
    set((s) => ({ projects: s.projects.filter((p) => p.id !== id) }));
  },

  updateProject: async (id: string, patch: UpdateProjectRequest) => {
    const { project } = await api.updateProject(id, patch);
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? project : p)),
    }));
    return project;
  },
}));
