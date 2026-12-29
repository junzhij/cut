import type {
  AspectRatioPreset,
  CutLocale,
  ProjectCreationMode,
  ProjectRecord,
  ProjectSource,
} from "@cut/shared";

export type ProjectSourceFilter = "all" | ProjectSource;
export type ProjectAspectFilter = "all" | AspectRatioPreset;
export type ProjectSortOption = "updated_desc" | "created_desc" | "name_asc" | "duration_desc";
export type ProjectViewMode = "grid" | "list";

export interface ProjectFilterState {
  query: string;
  source: ProjectSourceFilter;
  aspectRatio: ProjectAspectFilter;
  sortBy: ProjectSortOption;
}

export interface ScriptEstimate {
  unitCount: number;
  unitLabel: string;
  estimatedSeconds: number;
  isEmpty: boolean;
}

export interface PathBreadcrumb {
  label: string;
  path: string;
  clickable: boolean;
}

const SCRIPT_TIMECODE_PATTERN =
  /\[\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:\s*[-–—~]\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?)?\s*\]/g;
const SRT_CUE_LINE_PATTERN =
  /^\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*(?:-->|[-–—])\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*$/gm;
const LINE_LEADING_TIMECODE_PATTERN =
  /^\s*\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\s*[-–—:]?\s*/gm;

/**
 * Strip timestamp markers (`[00:00]`, SRT cue lines, leading `00:04`) and markdown heading hashes
 * so spoken-duration estimates and derived titles reflect actual narration text.
 */
export function stripScriptMetadata(input: string): string {
  return input
    .replace(SRT_CUE_LINE_PATTERN, " ")
    .replace(SCRIPT_TIMECODE_PATTERN, " ")
    .replace(LINE_LEADING_TIMECODE_PATTERN, "")
    .replace(/^\s*#+\s+/gm, "")
    .trim();
}

/**
 * Derive a clean short project name from freeform user prompt/script/filename.
 */
export function deriveProjectName(input: string, fallback: string): string {
  const cleanedSource = stripScriptMetadata(input);
  const firstLine =
    cleanedSource
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  const clean = firstLine
    .split(/\s+/)
    .slice(0, 5)
    .join(" ")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim();
  return clean.length >= 2 ? clean.slice(0, 42) : fallback;
}

/**
 * Compact an absolute project directory path to its last two meaningful segments
 * for calm card typography while preserving the full path in `title`.
 */
export function formatCompactProjectPath(dir: string): string {
  const trimmed = dir.trim().replace(/[\\/]+/g, "/");
  if (!trimmed) return "";
  if (trimmed === "/") return "/";
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized) return "/";
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `…/${parts.slice(-2).join("/")}`;
}

/**
 * Format byte counts cleanly for upload cards (KB below 1 MB, MB above).
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const ACCEPTED_VIDEO_EXTENSIONS = /\.(mp4|mov|webm|mkv|m4v)$/i;

/**
 * Client-side check for reference video files (covers both file picker & drag-and-drop).
 */
export function isAcceptedReferenceVideoFile(file: { name: string; type?: string }): boolean {
  const mime = (file.type ?? "").toLowerCase();
  if (mime.startsWith("video/")) return true;
  return ACCEPTED_VIDEO_EXTENSIONS.test(file.name.trim());
}

/**
 * Estimate reading length & speaking time for voiceover scripts (supports CJK + Latin).
 */
export function estimateScriptStats(script: string, locale: CutLocale): ScriptEstimate {
  const trimmed = stripScriptMetadata(script);
  if (!trimmed) {
    return {
      unitCount: 0,
      unitLabel: locale === "zh-CN" ? "字" : "words",
      estimatedSeconds: 0,
      isEmpty: true,
    };
  }

  const cjkChars = (trimmed.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) ?? []).length;
  const latinWords = trimmed
    .replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, " ")
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length;

  // Typical broadcast narration pace: ~3.8 CJK chars/sec, ~2.5 English words/sec
  const seconds = Math.max(1, Math.round(cjkChars / 3.8 + latinWords / 2.5));

  if (locale === "zh-CN" && cjkChars >= latinWords) {
    return {
      unitCount: cjkChars + latinWords,
      unitLabel: "字",
      estimatedSeconds: seconds,
      isEmpty: false,
    };
  }

  const totalUnits = cjkChars > 0 ? cjkChars + latinWords : latinWords || trimmed.length;
  return {
    unitCount: totalUnits,
    unitLabel: locale === "zh-CN" ? "字" : totalUnits === 1 ? "word" : "words",
    estimatedSeconds: seconds,
    isEmpty: false,
  };
}

/**
 * Filter and sort projects deterministically without mutating the source array.
 */
export function filterAndSortProjects(
  projects: readonly ProjectRecord[],
  filter: ProjectFilterState,
): ProjectRecord[] {
  const q = filter.query.trim().toLowerCase();

  const filtered = projects.filter((p) => {
    if (filter.source !== "all" && p.source !== filter.source) return false;
    if (filter.aspectRatio !== "all" && p.aspectRatio !== filter.aspectRatio) return false;
    if (!q) return true;

    const localizedSourceZh = p.source === "imported" ? "本地挂载 挂载" : "托管项目 托管";
    const localizedModeZh = localizeProjectMode(p.mode, "zh-CN") ?? "";
    const localizedModeEn = localizeProjectMode(p.mode, "en") ?? "";
    const haystacks = [
      p.name,
      p.dir,
      p.slug,
      p.description ?? "",
      p.aspectRatio,
      p.mode ?? "",
      p.source,
      localizedSourceZh,
      localizedModeZh,
      localizedModeEn,
    ];
    return haystacks.some((h) => h.toLowerCase().includes(q));
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (filter.sortBy) {
      case "created_desc": {
        const diff = b.createdAt - a.createdAt;
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      case "name_asc": {
        const cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
        return cmp !== 0 ? cmp : b.updatedAt - a.updatedAt;
      }
      case "duration_desc": {
        const diff = (b.duration ?? 0) - (a.duration ?? 0);
        return diff !== 0 ? diff : b.updatedAt - a.updatedAt;
      }
      case "updated_desc":
      default: {
        const diff = b.updatedAt - a.updatedAt;
        return diff !== 0 ? diff : b.createdAt - a.createdAt;
      }
    }
  });

  return sorted;
}

export function hasActiveProjectFilters(filter: ProjectFilterState): boolean {
  return (
    filter.query.trim().length > 0 ||
    filter.source !== "all" ||
    filter.aspectRatio !== "all"
  );
}

export function localizeProjectMode(
  mode: ProjectCreationMode | undefined,
  locale: CutLocale,
): string | null {
  if (!mode) return null;
  if (locale === "zh-CN") {
    switch (mode) {
      case "make":
        return "创意";
      case "reference":
        return "复刻";
      case "script":
        return "脚本";
      case "blank":
        return "空白";
    }
  }
  switch (mode) {
    case "make":
      return "Make";
    case "reference":
      return "Ref";
    case "script":
      return "Script";
    case "blank":
      return "Blank";
  }
}

/**
 * Determine which allowed root contains `targetPath` (longest-prefix match).
 */
export function findContainingRoot(targetPath: string, roots: readonly string[]): string | null {
  const normTarget = targetPath.replace(/\/+$/, "") || "/";
  let best: string | null = null;
  for (const root of roots) {
    const normRoot = root.replace(/\/+$/, "") || "/";
    const matches =
      normTarget === normRoot ||
      (normRoot === "/" ? normTarget.startsWith("/") : normTarget.startsWith(`${normRoot}/`));
    if (matches && (!best || normRoot.length > best.length)) {
      best = normRoot;
    }
  }
  return best;
}

/**
 * Build interactive breadcrumb segments starting at the deepest matching allowed root.
 */
export function buildPathBreadcrumbs(
  currentPath: string,
  roots: readonly string[],
): PathBreadcrumb[] {
  const normCurrent = currentPath.trim().replace(/\/+$/, "") || "/";
  const root = findContainingRoot(normCurrent, roots);
  if (!root) {
    return [{ label: normCurrent, path: normCurrent, clickable: false }];
  }

  const rootLabel = root === "/" ? "/" : root.split("/").filter(Boolean).pop() ?? root;
  const crumbs: PathBreadcrumb[] = [
    {
      label: rootLabel,
      path: root,
      clickable: normCurrent !== root,
    },
  ];

  if (normCurrent === root) return crumbs;

  const remainder = root === "/" ? normCurrent.slice(1) : normCurrent.slice(root.length + 1);
  const segments = remainder.split("/").filter(Boolean);
  let acc = root === "/" ? "" : root;
  segments.forEach((seg, idx) => {
    acc = `${acc}/${seg}`;
    crumbs.push({
      label: seg,
      path: acc,
      clickable: idx < segments.length - 1,
    });
  });

  return crumbs;
}
