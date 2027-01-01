export type LibraryAssetKind =
  | "video"
  | "audio"
  | "image"
  | "font"
  | "svg"
  | "reference";

export type LibraryRootKind = "managed" | "mounted";

export type LibraryItemStatus = "ready" | "missing";

export type LibraryImportTarget = "asset" | "reference";

export type LibraryImportMode = "smart" | "copy" | "hardlink";

export type LibraryAppliedImportMode = "reflink" | "copy" | "hardlink" | "linked";

export interface LibraryRootRecord {
  id: string;
  name: string;
  kind: LibraryRootKind;
  dir: string;
  description: string;
  readOnly: boolean;
  lastScannedAt: number | null;
  itemCount: number;
  folderCount: number;
  totalBytes: number;
  existsOnDisk: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryFolderRecord {
  id: string;
  rootId: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  description: string;
  notes: string;
  color: string | null;
  readOnly: boolean;
  itemCount: number;
  totalBytes: number;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryFolderTreeNode extends LibraryFolderRecord {
  children: LibraryFolderTreeNode[];
}

export interface LibraryProjectUsageRecord {
  id: string;
  libraryItemId: string;
  projectId: string;
  projectName?: string;
  targetKind: LibraryImportTarget;
  projectRelativePath: string;
  referenceId: string | null;
  importMode: LibraryAppliedImportMode;
  createdAt: number;
}

export interface LibraryItemRecord {
  id: string;
  rootId: string;
  rootName?: string;
  rootKind?: LibraryRootKind;
  folderId: string | null;
  folderPath?: string;
  folderDescription?: string;
  relativePath: string;
  filename: string;
  title: string;
  description: string;
  tags: string[];
  notes: string;
  defaultRoleTag: string;
  kind: LibraryAssetKind;
  mimeType: string;
  fileSize: number;
  mtimeMs: number;
  inode: string | null;
  sha256: string | null;
  duration: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudio: boolean | null;
  codec: string | null;
  status: LibraryItemStatus;
  readOnly: boolean;
  streamUrl: string;
  thumbnailUrl: string;
  contactSheetUrl: string;
  projectUsages?: LibraryProjectUsageRecord[];
  createdAt: number;
  updatedAt: number;
}

export interface LibrarySearchQuery {
  query?: string;
  rootId?: string;
  folderId?: string | null;
  recursive?: boolean;
  kind?: LibraryAssetKind | "all";
  tags?: string[];
  minDuration?: number;
  maxDuration?: number;
  aspectRatio?: "16:9" | "9:16" | "1:1" | "other";
  status?: LibraryItemStatus | "all";
  sortBy?: "updatedAt" | "createdAt" | "title" | "fileSize" | "duration" | "relevance";
  sortDir?: "asc" | "desc";
  limit?: number;
  offset?: number;
}

export interface LibrarySearchResponse {
  items: LibraryItemRecord[];
  total: number;
  limit: number;
  offset: number;
  availableTags: Array<{ tag: string; count: number }>;
  countsByKind: Record<LibraryAssetKind, number>;
}

export interface LibraryFoldersResponse {
  roots: LibraryRootRecord[];
  folders: LibraryFolderRecord[];
  tree: Array<{
    root: LibraryRootRecord;
    folders: LibraryFolderTreeNode[];
  }>;
}

export interface LibraryImportResult {
  ok: true;
  libraryItemId: string;
  projectId: string;
  target: LibraryImportTarget;
  projectRelativePath: string;
  streamUrl: string;
  importMode: LibraryAppliedImportMode;
  referenceId?: string;
  item: LibraryItemRecord;
}

export interface LibraryBatchImportResult {
  /** True when at least one item was imported. */
  ok: boolean;
  projectId: string;
  target: LibraryImportTarget;
  imported: Array<{
    itemId: string;
    title: string;
    kind: LibraryAssetKind;
    projectRelativePath: string;
    importMode: LibraryAppliedImportMode;
    referenceId?: string;
  }>;
  failed: Array<{ itemId: string; error: string }>;
}

export interface LibraryRescanResult {
  rootId: string;
  added: number;
  updated: number;
  healed: number;
  missing: number;
  foldersAdded: number;
  scannedAt: number;
}

export interface LibraryChangeEvent {
  reason:
    | "root_mounted"
    | "root_updated"
    | "root_unmounted"
    | "root_rescanned"
    | "folder_created"
    | "folder_updated"
    | "folder_deleted"
    | "item_created"
    | "item_updated"
    | "item_deleted"
    | "item_imported"
    | "items_batch_organized";
  rootId?: string;
  folderId?: string | null;
  itemId?: string;
  projectId?: string;
  timestamp: number;
}

export interface LibraryAuditSampleItem {
  id: string;
  title: string;
  filename: string;
  kind: LibraryAssetKind;
  rootId: string;
  rootName?: string;
  folderId: string | null;
  folderPath?: string;
  relativePath: string;
  fileSize: number;
  readOnly: boolean;
  status: LibraryItemStatus;
}

export interface LibraryAuditDuplicateGroup {
  key: string;
  matchBy: "sha256" | "size_and_filename";
  fileSize: number;
  count: number;
  items: LibraryAuditSampleItem[];
}

export interface LibraryAuditReport {
  totals: {
    roots: number;
    folders: number;
    items: number;
    totalBytes: number;
    countsByKind: Record<LibraryAssetKind, number>;
  };
  gaps: {
    uncategorizedManagedCount: number;
    missingDescriptionCount: number;
    untaggedCount: number;
    missingOnDiskCount: number;
    duplicateGroupCount: number;
  };
  samples: {
    uncategorizedManaged: LibraryAuditSampleItem[];
    missingDescription: LibraryAuditSampleItem[];
    untagged: LibraryAuditSampleItem[];
    missingOnDisk: LibraryAuditSampleItem[];
    duplicates: LibraryAuditDuplicateGroup[];
  };
}

export interface LibraryBatchOrganizePatch {
  itemId: string;
  title?: string;
  description?: string;
  tags?: string[];
  addTags?: string[];
  removeTags?: string[];
  notes?: string;
  defaultRoleTag?: string;
  kind?: LibraryAssetKind;
  folderId?: string | null;
}

export interface LibraryBatchOrganizeResult {
  ok: true;
  updatedCount: number;
  updatedIds: string[];
  skipped: Array<{ itemId: string; reason: string }>;
}

export interface LibraryIngestFilesResult {
  ok: true;
  ingestedCount: number;
  items: LibraryItemRecord[];
  skipped: Array<{ path: string; reason: string }>;
}

export const CUT_RESOURCES_MIME = "application/x-cut-resources";
export const CUT_REFERENCE_REORDER_MIME = "application/x-cut-reference-reorder";

export interface CutDraggedResource {
  kind:
    | "asset"
    | "file"
    | "composition"
    | "reference"
    | "library"
    | "library_folder"
    | "project"
    | "brand_kit";
  path: string;
  label: string;
  detail?: string;
  projectId?: string;
  referenceId?: string;
  libraryItemId?: string;
  mediaKind?: "video" | "audio" | "image" | "font" | "svg" | "reference" | "code" | "render" | "other";
  duration?: number;
  width?: number;
  height?: number;
}
