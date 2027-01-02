export type ProjectSource = "managed" | "imported";

export type ProjectCreationMode = "make" | "reference" | "script" | "blank";

export type AspectRatioPreset = "16:9" | "9:16" | "1:1";

export interface ProjectRecord {
  id: string;
  name: string;
  slug: string;
  dir: string;
  source: ProjectSource;
  description?: string;
  mode?: ProjectCreationMode;
  aspectRatio: AspectRatioPreset;
  width: number;
  height: number;
  fps: number;
  duration: number;
  skillsLinked: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CreateProjectRequest {
  name: string;
  mode: ProjectCreationMode;
  prompt?: string;
  script?: string;
  referenceFilename?: string;
  referenceStrategy?: "copy_style" | "motion_brief";
  /** Optional global Brand Kit ID from ~/.cut/brand-kits/ to mount on creation. */
  brandKitId?: string;
  /** Optional official template preset ID to materialize on creation. */
  brandPresetId?: string;
  aspectRatio?: AspectRatioPreset;
  fps?: number;
  duration?: number;
  description?: string;
}

export interface ImportProjectRequest {
  dir: string;
  name?: string;
}

export interface UpdateProjectRequest {
  name?: string;
  description?: string;
  aspectRatio?: AspectRatioPreset;
  fps?: number;
  duration?: number;
}

/** Limits for the project details people and agents can edit. */
export const PROJECT_DETAIL_LIMITS = {
  nameLength: 160,
  descriptionLength: 2000,
  minFps: 1,
  maxFps: 120,
  minDuration: 0.5,
  maxDuration: 3600,
} as const;

export interface ReferenceUploadResponse {
  filename: string;
  relativePath: string;
  size: number;
}

export interface AnnotationUploadResponse {
  filename: string;
  path: string;
  url: string;
}

export interface FsBrowseEntry {
  name: string;
  path: string;
  isDir: boolean;
  hasIndexHtml: boolean;
  hasHyperframesConfig: boolean;
}

export interface FsBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  roots: string[];
  entries: FsBrowseEntry[];
}

export interface SkillLintIssue {
  line: number;
  severity: "error" | "warning";
  message: string;
}

export interface SkillLintReport {
  valid: boolean;
  issues: SkillLintIssue[];
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  hasReferences?: boolean;
  lintValid?: boolean;
  updatedAt?: number;
  isSystem?: boolean;
}

export interface SkillReferenceFile {
  path: string;
  content: string;
}

export interface SkillDetail extends SkillInfo {
  content: string;
  frontmatter: Record<string, unknown>;
  references: SkillReferenceFile[];
  lint: SkillLintReport;
}

export interface UpsertSkillRequest {
  content: string;
  references?: SkillReferenceFile[];
}

export const ASPECT_RATIO_DIMENSIONS: Record<AspectRatioPreset, { width: number; height: number }> = {
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
};
