import {
  appendWithoutFollowing,
  manifestPath,
  ownProjectDir,
  mediaDir,
  readJsonlValues,
  regenerateIndex,
} from "@cut/core/figma";
import type { LibraryItemRecord } from "@cut/shared";
import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import type { LibraryRepo } from "../db/libraryRepo.js";
import { isProjectDirWritable } from "../projects/projectStatePaths.js";

/** Marks rows Cut wrote for library files; media-use treats any unknown source as the person's own file. */
const LIBRARY_SOURCE = "library";

export const PROJECT_MEDIA_INDEX_PATH = ".media/index.md";

export interface LibraryAssetMetadata {
  itemId: string;
  title: string;
  description: string;
  tags: string[];
  notes: string;
  roleTag: string;
  folderPath: string | null;
}

export interface LibraryMediaManifestState {
  /** Files in the project that came from (or were saved to) the global library. */
  count: number;
  /** False when the project folder can't be written, so its inventory may be missing or out of date. */
  inventoryReady: boolean;
}

type ManifestRow = Record<string, unknown>;

export function toLibraryAssetMetadata(item: LibraryItemRecord): LibraryAssetMetadata {
  return {
    itemId: item.id,
    title: item.title,
    description: item.description,
    tags: item.tags,
    notes: item.notes,
    roleTag: item.defaultRoleTag,
    folderPath: item.folderPath ?? null,
  };
}

/** Maps a library kind to the type names media-use reads from the inventory. */
function mediaType(item: LibraryItemRecord): string {
  switch (item.kind) {
    case "video":
    case "reference":
      return "video";
    case "image":
    case "svg":
      return "image";
    case "font":
      return "font";
    case "audio": {
      const hints = [item.defaultRoleTag, ...item.tags, item.title, item.folderPath ?? ""]
        .join(" ")
        .toLowerCase();
      if (/音效|\bsfx\b|sound effect|whoosh/.test(hints)) return "sfx";
      if (/配音|旁白|人声|\bvoice|narration/.test(hints)) return "voice";
      if (/音乐|配乐|\bbgm\b|\bmusic\b/.test(hints)) return "bgm";
      return item.duration !== null && item.duration < 8 ? "sfx" : "bgm";
    }
  }
}

function describe(item: LibraryItemRecord): string {
  const description = item.description.trim();
  return description ? `${item.title}: ${description}` : item.title;
}

function buildRow(item: LibraryItemRecord, path: string): ManifestRow {
  return {
    // The library id: unique without media-use's id lock, and usable as is with `library_get_item`.
    id: item.id,
    type: mediaType(item),
    path,
    source: LIBRARY_SOURCE,
    description: describe(item),
    ...(item.duration !== null && { duration: Math.round(item.duration * 10) / 10 }),
    ...(item.width !== null && item.height !== null && { width: item.width, height: item.height }),
    ...(item.tags.length > 0 && { tags: item.tags }),
    ...(item.notes.trim() && { notes: item.notes.trim() }),
    provenance: {
      provider: "cut.library",
      libraryItemId: item.id,
      title: item.title,
      ...(item.defaultRoleTag && { roleTag: item.defaultRoleTag }),
    },
  };
}

function isFileInProject(projectDir: string, path: string): boolean {
  if (path.split("/").includes("..")) return false;
  return lstatSync(join(projectDir, path), { throwIfNoEntry: false })?.isFile() ?? false;
}

/**
 * Lists the project's library files in `.media/manifest.jsonl` and `.media/index.md`, the inventory the
 * media-use skill tells agents to read. Appends only rows that are missing or whose library metadata changed,
 * and leaves a path alone once another writer has recorded it. Never throws: the files stay usable without it.
 */
export function syncLibraryMediaManifest(
  libraryRepo: LibraryRepo,
  projectId: string,
  projectDir: string,
): LibraryMediaManifestState {
  const rows: ManifestRow[] = [];
  for (const [path, itemId] of libraryRepo.getProjectLibraryLinkMap(projectId)) {
    if (!isFileInProject(projectDir, path)) continue;
    const item = libraryRepo.getItemById(itemId);
    if (item) rows.push(buildRow(item, path));
  }
  if (rows.length === 0) return { count: 0, inventoryReady: false };
  if (!isProjectDirWritable(projectDir)) return { count: rows.length, inventoryReady: false };

  try {
    const latest = new Map<unknown, ManifestRow>();
    for (const value of readJsonlValues(manifestPath(projectDir))) {
      if (typeof value === "object" && value !== null) {
        latest.set((value as ManifestRow).path, value as ManifestRow);
      }
    }
    const changed = rows.filter((row) => {
      const current = latest.get(row.path);
      if (!current) return true;
      return current.source === LIBRARY_SOURCE && JSON.stringify(current) !== JSON.stringify(row);
    });
    if (changed.length > 0) {
      ownProjectDir(projectDir, mediaDir(projectDir));
      appendWithoutFollowing(
        manifestPath(projectDir),
        changed.map((row) => JSON.stringify(row) + "\n").join(""),
      );
    }
    if (changed.length > 0 || !existsSync(join(projectDir, PROJECT_MEDIA_INDEX_PATH))) {
      regenerateIndex(projectDir);
    }
    return { count: rows.length, inventoryReady: true };
  } catch (err) {
    console.warn(
      `[cut] Library files not recorded in the media inventory of project ${projectId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { count: rows.length, inventoryReady: false };
  }
}
