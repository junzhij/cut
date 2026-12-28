import type { CreateProjectRequest, ProjectRecord, SkillInfo } from "@cut/shared";
import { create } from "zustand";
import { api, type StudioFileItem } from "../lib/api";
import { getLocale, L, localizeServerError } from "../lib/i18n";

interface ProjectState {
  projects: ProjectRecord[];
  skills: SkillInfo[];
  projectFiles: StudioFileItem[];
  loading: boolean;
  error: string | null;

  loadProjects: () => Promise<ProjectRecord[]>;
  loadSkills: () => Promise<SkillInfo[]>;
  loadProjectFiles: (projectId: string) => Promise<StudioFileItem[]>;
  createProject: (
    req: CreateProjectRequest,
  ) => Promise<{ project: ProjectRecord; initialPrompt?: string }>;
  importProject: (dir: string, name?: string) => Promise<ProjectRecord>;
  deleteProject: (id: string, deleteFiles?: boolean) => Promise<void>;
  updateProject: (id: string, name: string) => Promise<ProjectRecord>;
}

export const useProjectStore = create<ProjectState>((set) => ({
  projects: [],
  skills: [],
  projectFiles: [],
  loading: false,
  error: null,

  loadProjects: async () => {
    set({ loading: true, error: null });
    try {
      const { projects } = await api.listProjects();
      set({ projects, loading: false });
      return projects;
    } catch (err) {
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
    const files = await api.listProjectFiles(projectId);
    set({ projectFiles: files });
    return files;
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

  updateProject: async (id: string, name: string) => {
    const { project } = await api.updateProject(id, { name });
    set((s) => ({
      projects: s.projects.map((p) => (p.id === id ? project : p)),
    }));
    return project;
  },
}));
