import { AUDIO_EXT, FONT_EXT, IMAGE_EXT, VIDEO_EXT } from "../../utils/mediaTypes";

export const CUT_RESOURCES_MIME = "application/x-cut-resources";

export type ExplorerFilterGroup = "all" | "media" | "composition" | "code" | "reference" | "render";

export interface ExplorerResourceItem {
  path: string;
  name: string;
  dir: string;
  ext: string;
  category: "video" | "audio" | "image" | "font" | "svg" | "composition" | "code" | "render" | "other";
  size: number;
  mtimeMs: number;
  streamUrl?: string;
  inUse?: boolean;
  isReference?: boolean;
  referenceIds: string[];
  libraryItemId?: string | null;
  meta?: {
    duration?: number;
    width?: number;
    height?: number;
    fps?: number;
  };
}

export interface ExplorerDragItem {
  kind: "asset" | "file" | "composition" | "reference";
  path: string;
  label: string;
  projectId?: string;
  mediaKind?: ExplorerResourceItem["category"];
  duration?: number;
  width?: number;
  height?: number;
}

const CODE_EXT = /\.(?:html|htm|css|js|mjs|cjs|ts|tsx|jsx|json|md|txt|yaml|yml|xml)$/i;

export function classifyPathFallback(path: string): ExplorerResourceItem["category"] {
  const norm = path.replace(/\\/g, "/");
  if (norm.startsWith("renders/") && (VIDEO_EXT.test(norm) || IMAGE_EXT.test(norm) || AUDIO_EXT.test(norm))) {
    return "render";
  }
  if (VIDEO_EXT.test(norm)) return "video";
  if (AUDIO_EXT.test(norm)) return "audio";
  if (/\.svg$/i.test(norm)) return "svg";
  if (IMAGE_EXT.test(norm)) return "image";
  if (FONT_EXT.test(norm)) return "font";
  if (/\.html$/i.test(norm) && (norm === "index.html" || norm.startsWith("compositions/"))) {
    return "composition";
  }
  if (CODE_EXT.test(norm)) return "code";
  return "other";
}

export function isMediaCategory(cat: ExplorerResourceItem["category"]): boolean {
  return cat === "video" || cat === "audio" || cat === "image" || cat === "svg" || cat === "font";
}

export function isVisualMediaCategory(cat: ExplorerResourceItem["category"]): boolean {
  return cat === "video" || cat === "image" || cat === "svg";
}

export function isSaveableToGlobalLibrary(cat: ExplorerResourceItem["category"]): boolean {
  return (
    cat === "video" ||
    cat === "audio" ||
    cat === "image" ||
    cat === "svg" ||
    cat === "font" ||
    cat === "render"
  );
}

const CATEGORY_ALIASES: Record<ExplorerResourceItem["category"], string> = {
  video: "video 视频 影片 镜头 mp4 mov webm",
  audio: "audio 音频 音乐 bgm sfx 音效 人声 mp3 wav",
  image: "image 图片 图像 贴图 png jpg webp",
  svg: "svg 矢量 图标 icon",
  font: "font 字体 woff2 ttf otf",
  composition: "composition 合成 html 场景",
  code: "code 代码 脚本 样式 css js json md",
  render: "render 导出 成片 输出",
  other: "file 文件",
};

export function matchesExplorerFilter(
  item: ExplorerResourceItem,
  group: ExplorerFilterGroup,
  query: string,
): boolean {
  if (group === "media" && !isMediaCategory(item.category)) return false;
  if (group === "composition" && item.category !== "composition") return false;
  if (group === "code" && item.category !== "code" && item.category !== "composition") return false;
  if (group === "reference" && !item.isReference && item.referenceIds.length === 0) return false;
  if (group === "render" && item.category !== "render") return false;

  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = `${item.path} ${item.name} ${CATEGORY_ALIASES[item.category] ?? ""} ${
    item.isReference ? "reference 参考 视频" : ""
  }`.toLowerCase();
  return q.split(/\s+/).every((token) => hay.includes(token));
}

export function toExplorerDragItem(item: ExplorerResourceItem, projectId: string): ExplorerDragItem {
  const kind: ExplorerDragItem["kind"] =
    item.category === "composition"
      ? "composition"
      : isMediaCategory(item.category) || item.category === "render"
        ? "asset"
        : "file";
  return {
    kind,
    path: item.path,
    label: item.name,
    projectId,
    mediaKind: item.category,
    duration: item.meta?.duration,
    width: item.meta?.width,
    height: item.meta?.height,
  };
}

export function formatExplorerBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatExplorerDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return m > 0 ? `${m}:${String(s).padStart(2, "0")}` : `${sec.toFixed(1)}s`;
}

export interface ExplorerTreeRow {
  type: "dir" | "file";
  key: string;
  depth: number;
  name: string;
  path: string;
  item?: ExplorerResourceItem;
  childCount?: number;
}

export function buildFlattenedExplorerTree(
  items: readonly ExplorerResourceItem[],
  collapsedDirs: ReadonlySet<string>,
): ExplorerTreeRow[] {
  interface DirBucket {
    path: string;
    name: string;
    dirs: Map<string, DirBucket>;
    files: ExplorerResourceItem[];
  }

  const root: DirBucket = { path: "", name: "", dirs: new Map(), files: [] };

  for (const item of items) {
    const parts = item.path.split("/");
    let cur = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      acc = acc ? `${acc}/${seg}` : seg;
      let next = cur.dirs.get(seg);
      if (!next) {
        next = { path: acc, name: seg, dirs: new Map(), files: [] };
        cur.dirs.set(seg, next);
      }
      cur = next;
    }
    cur.files.push(item);
  }

  const rows: ExplorerTreeRow[] = [];
  const walk = (bucket: DirBucket, depth: number) => {
    const sortedDirs = Array.from(bucket.dirs.values()).sort((a, b) => a.name.localeCompare(b.name));
    for (const dir of sortedDirs) {
      const countFiles = (b: DirBucket): number =>
        b.files.length + Array.from(b.dirs.values()).reduce((sum, d) => sum + countFiles(d), 0);
      rows.push({
        type: "dir",
        key: `dir:${dir.path}`,
        depth,
        name: dir.name,
        path: dir.path,
        childCount: countFiles(dir),
      });
      if (!collapsedDirs.has(dir.path)) {
        walk(dir, depth + 1);
      }
    }
    const sortedFiles = [...bucket.files].sort((a, b) => a.name.localeCompare(b.name));
    for (const file of sortedFiles) {
      rows.push({
        type: "file",
        key: `file:${file.path}`,
        depth,
        name: file.name,
        path: file.path,
        item: file,
      });
    }
  };

  walk(root, 0);
  return rows;
}
