/** Cut's own offline registry, shipped with the app. */
export const BUNDLED_TEMPLATE_SOURCE_ID = "cut";
/** The official repository of ready-made motion templates, downloaded on first use. */
export const OFFICIAL_TEMPLATE_SOURCE_ID = "cut-template";

/**
 * The tag a repository puts on a design that is there to learn from: its timing, layout and method are
 * worth taking over, its look is not finished.
 */
export const REFERENCE_ONLY_TAG = "仅供参考";

export const isReferenceOnly = (template: { tags: readonly string[] }): boolean =>
  template.tags.includes(REFERENCE_ONLY_TAG);

export type TemplateSourceKind = "bundled" | "official" | "github";

/** Why a template in a repository is not offered. `detail` names the file, address or field. */
export type TemplateIssueCode =
  | "invalid_manifest"
  | "invalid_name"
  | "invalid_type"
  | "invalid_field"
  | "duplicate_name"
  | "no_composition"
  | "has_dependencies"
  | "unsafe_path"
  | "missing_file"
  | "unsupported_file"
  | "file_too_large"
  | "too_many_files"
  | "external_url"
  | "network_code"
  | "unlisted_reference";

export interface TemplateIssue {
  /** Template name as written in the repository; may be empty when unreadable. */
  name: string;
  code: TemplateIssueCode;
  detail?: string;
}

export interface TemplateSourceRecord {
  id: string;
  kind: TemplateSourceKind;
  name: string;
  owner: string | null;
  repo: string | null;
  /** Branch or tag to follow; null follows the repository's default branch. */
  ref: string | null;
  /** The exact commit whose templates are offered; null until it was first read. */
  commit: string | null;
  enabled: boolean;
  templateCount: number;
  issues: TemplateIssue[];
  /** False when the saved catalog is gone and has to be read again. */
  ready: boolean;
  updatedAt: number | null;
}

export interface TemplateInspection {
  sourceId: string;
  owner: string;
  repo: string;
  ref: string | null;
  commit: string;
  name: string;
  templates: { name: string; title: string; license: string | null }[];
  issues: TemplateIssue[];
  alreadyAdded: boolean;
}

export interface TemplateUpdateCheck {
  sourceId: string;
  currentCommit: string | null;
  latestCommit: string;
  upToDate: boolean;
  added: string[];
  removed: string[];
  changed: { name: string; files: string[] }[];
  templateCount: number;
  issues: TemplateIssue[];
}

export interface MarketTemplate {
  /** `<source id>/<name>` */
  id: string;
  name: string;
  sourceId: string;
  sourceName: string;
  /** A recipe is a written method for an agent; it has no scene to insert. */
  type: "block" | "component" | "recipe";
  title: string;
  description: string;
  tags: string[];
  author: string | null;
  license: string | null;
  dimensions: { width: number; height: number } | null;
  duration: number | null;
  /** What a recipe depends on, such as footage of a person or a cutout. */
  needs: string[];
  params: { key: string; label: string; type: string }[];
  fileCount: number;
  posterUrl: string | null;
  videoUrl: string | null;
  /** False until the files are fetched, which happens when the template is selected. */
  downloaded: boolean;
  /** Set when the downloaded files did not pass the checks. */
  issue: TemplateIssue | null;
}

export type TemplateMarketErrorCode =
  | "invalid_repo"
  | "invalid_ref"
  | "repo_not_found"
  | "ref_not_found"
  | "repo_empty"
  | "network"
  | "too_large"
  | "bad_download"
  | "rate_limited"
  | "no_registry"
  | "no_templates"
  | "source_not_found"
  | "source_exists"
  | "source_disabled"
  | "source_not_ready"
  | "builtin_source"
  | "template_not_found"
  | "template_rejected"
  | "unsafe_project_path"
  | "invalid_request";
