import type { StudioMcpToolDefinition } from "./mcp.js";

/**
 * 8 high-signal Global Library MCP tools exposed by the standalone `cut_library` MCP server.
 * Deliberately excludes destructive physical delete operations from Agent access.
 */
export type LibraryToolName =
  | "library_list_folders"
  | "library_search"
  | "library_get_item"
  | "library_preview"
  | "library_import_to_project"
  | "library_save_from_project"
  | "library_manage_folder"
  | "library_update_item";

export const LIBRARY_READ_ONLY_TOOL_NAMES: readonly LibraryToolName[] = [
  "library_list_folders",
  "library_search",
  "library_get_item",
  "library_preview",
];

export const LIBRARY_MUTATING_TOOL_NAMES: readonly LibraryToolName[] = [
  "library_import_to_project",
  "library_save_from_project",
  "library_manage_folder",
  "library_update_item",
];

export const LIBRARY_TOOL_NAMES: readonly LibraryToolName[] = [
  ...LIBRARY_READ_ONLY_TOOL_NAMES,
  ...LIBRARY_MUTATING_TOOL_NAMES,
];

const LIBRARY_TOOL_SET = new Set<string>(LIBRARY_TOOL_NAMES);
const LIBRARY_READ_ONLY_SET = new Set<string>(LIBRARY_READ_ONLY_TOOL_NAMES);

export function isKnownLibraryTool(name: string): name is LibraryToolName {
  return LIBRARY_TOOL_SET.has(name);
}

export function isReadOnlyLibraryTool(name: string): boolean {
  return LIBRARY_READ_ONLY_SET.has(name);
}

export const LIBRARY_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "library_list_folders",
    title: "List global library roots and folder hierarchy",
    readOnly: true,
    description:
      "Browse the global asset library roots (managed ~/.cut/library and read-only mounted local directories) and nested folders along with each folder's human description, notes, and item counts. Call this first to understand how the user organizes footage, BGM, SFX, images, fonts, SVGs, and reference videos.",
    inputSchema: {
      type: "object",
      properties: {
        rootId: {
          type: "string",
          description: "Optional root ID to filter folders to a single managed or mounted root.",
        },
        parentId: {
          type: ["string", "null"],
          description: "Optional parent folder ID to list direct children (or null for root-level folders).",
        },
        includeEmpty: {
          type: "boolean",
          description: "Include folders with 0 items (default true).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_search",
    title: "Search global library assets",
    readOnly: true,
    description:
      "Full-text search across the global library (matches Chinese & English titles, descriptions, tags, notes, filenames, and parent folder descriptions) with filters for folder, asset kind, tags, duration, and aspect ratio. Returns the key facts per item; use library_get_item for everything about one.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: 256,
          description: "Keywords in Chinese or English (multi-word queries intersect all terms).",
        },
        rootId: {
          type: "string",
          description: "Restrict search to a specific managed or mounted root ID.",
        },
        folderId: {
          type: ["string", "null"],
          description: "Restrict search to a specific folder ID (or null / '__root__' for uncategorized root-level items).",
        },
        recursive: {
          type: "boolean",
          description: "When folderId is set, include nested subfolders (default true).",
        },
        kind: {
          type: "string",
          enum: ["all", "video", "audio", "image", "font", "svg", "reference"],
          description: "Filter by asset category.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Require all listed tags.",
        },
        minDuration: {
          type: "number",
          minimum: 0,
          description: "Minimum duration in seconds.",
        },
        maxDuration: {
          type: "number",
          minimum: 0,
          description: "Maximum duration in seconds.",
        },
        aspectRatio: {
          type: "string",
          enum: ["16:9", "9:16", "1:1", "other"],
          description: "Filter visual assets by aspect ratio bucket.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum items to return (default 24, max 100).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Items to skip; pass nextOffset from the previous answer.",
        },
        detail: {
          type: "string",
          enum: ["compact", "full"],
          description: "'compact' (default) or 'full' for every field of every item (long).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_get_item",
    title: "Get global library asset details",
    readOnly: true,
    description:
      "Return full metadata for a global library item: title, description, tags, notes, defaultRoleTag, parent folder path & description, probed technical specs (duration, width, height, fps, codec, hasAudio), disk status, and project usage links.",
    inputSchema: {
      type: "object",
      properties: {
        itemId: {
          type: "string",
          description: "Library item ID.",
        },
      },
      required: ["itemId"],
      additionalProperties: false,
    },
  },
  {
    name: "library_preview",
    title: "Visually preview a global library asset",
    readOnly: true,
    description:
      "Return an inline multimodal preview image for a global library item (video 6-frame timestamped contact sheet or poster thumbnail, scaled image/SVG preview, or audio/font summary) so you can visually inspect candidate assets before importing them into a project.",
    inputSchema: {
      type: "object",
      properties: {
        itemId: {
          type: "string",
          description: "Library item ID.",
        },
        mode: {
          type: "string",
          enum: ["contact_sheet", "thumbnail"],
          description: "Preview mode for videos (default 'contact_sheet' for videos, 'thumbnail' for images).",
        },
        frames: {
          type: "integer",
          minimum: 2,
          maximum: 6,
          description: "Number of frames in a video contact sheet (default 6).",
        },
      },
      required: ["itemId"],
      additionalProperties: false,
    },
  },
  {
    name: "library_import_to_project",
    title: "Import global library assets into a project",
    readOnly: false,
    description:
      "Bring global library items into a Cut project: into assets/ (default) or the reference video list. Pass `itemIds` to import up to 100 items in one call instead of calling once per item; a batch hard-links files (no disk space used) and reports failures per item. Returns project-relative paths to use in HTML, and lists the files in .media/index.md.",
    inputSchema: {
      type: "object",
      properties: {
        itemId: {
          type: "string",
          description: "One library item ID. Use `itemIds` for more than one.",
        },
        itemIds: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          maxItems: 100,
          description: "Library item IDs to import in one call (from library_search). Don't combine with itemId.",
        },
        projectId: {
          type: "string",
          description: "Target project ID (defaults to active session CUT_MCP_PROJECT_ID).",
        },
        target: {
          type: "string",
          enum: ["asset", "reference"],
          description: "Import into project assets/ ('asset', default) or attach as a reference video ('reference').",
        },
        destSubdir: {
          type: "string",
          maxLength: 160,
          description: "Optional subdirectory inside assets/ (e.g. 'bgm' or 'broll'). Ignored when target='reference'.",
        },
        filename: {
          type: "string",
          maxLength: 160,
          description: "Optional target filename override (single itemId only).",
        },
        importMode: {
          type: "string",
          enum: ["smart", "copy", "hardlink"],
          description:
            "'hardlink' (default with itemIds): same file as the library, so never overwrite it in place. 'smart' (default with itemId): space-saving clone, else copy. 'copy': independent file. SVGs are always copied; another disk falls back to copy.",
        },
        roleTag: {
          type: "string",
          maxLength: 64,
          description: "Optional reference role tag when target='reference' (e.g. '节奏', '转场', '配色').",
        },
        notes: {
          type: "string",
          maxLength: 1000,
          description: "Optional notes when target='reference'.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_save_from_project",
    title: "Save a project asset into the global library",
    readOnly: false,
    description:
      "Promote/copy a file from the current Cut project (e.g. an asset in assets/ or an exported render in renders/) into a managed folder in the global library with title, description, and tags for future reuse across projects.",
    inputSchema: {
      type: "object",
      properties: {
        projectPath: {
          type: "string",
          description: "Project-relative path of the file to save (e.g. 'assets/whoosh.wav' or 'renders/intro.mp4').",
        },
        projectId: {
          type: "string",
          description: "Source project ID (defaults to active session CUT_MCP_PROJECT_ID).",
        },
        folderId: {
          type: ["string", "null"],
          description: "Target managed folder ID in the global library (null or omitted defaults to managed root).",
        },
        title: {
          type: "string",
          maxLength: 160,
          description: "Display title for the library item.",
        },
        description: {
          type: "string",
          maxLength: 2000,
          description: "Rich description explaining content, style, mood, or usage scenarios.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Searchable tags.",
        },
        notes: {
          type: "string",
          maxLength: 2000,
          description: "Optional production notes.",
        },
        kind: {
          type: "string",
          enum: ["video", "audio", "image", "font", "svg", "reference"],
          description: "Optional asset kind override (auto-detected from extension if omitted).",
        },
      },
      required: ["projectPath"],
      additionalProperties: false,
    },
  },
  {
    name: "library_manage_folder",
    title: "Create, update, or organize a library folder",
    readOnly: false,
    description:
      "Create a new managed folder, rename/move a managed folder, or update the description/notes/color of any managed or mounted folder. Physical deletion is intentionally disallowed.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "update", "move"],
          description: "Folder operation to perform.",
        },
        folderId: {
          type: "string",
          description: "Target folder ID (required for 'update' and 'move').",
        },
        rootId: {
          type: "string",
          description: "Target managed root ID (optional for 'create', defaults to managed-default).",
        },
        parentId: {
          type: ["string", "null"],
          description: "Parent folder ID (optional for 'create', target parent for 'move'; null, empty, or omitted for root level).",
        },
        name: {
          type: "string",
          maxLength: 120,
          description: "Folder name (required for 'create'; optional rename for 'update' on managed folders).",
        },
        description: {
          type: "string",
          maxLength: 2000,
          description: "Human-readable folder description indexed for library_search.",
        },
        notes: {
          type: "string",
          maxLength: 2000,
          description: "Extended folder notes or organization guidelines.",
        },
        color: {
          type: ["string", "null"],
          maxLength: 32,
          description: "Optional semantic accent key (e.g. 'blue', 'green', 'amber', 'purple', 'rose', 'neutral'), or null to clear.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "library_update_item",
    title: "Update global library asset metadata or folder",
    readOnly: false,
    description:
      "Update a library item's title, description, tags, notes, defaultRoleTag, kind (e.g. mark a video as 'reference'), or move a managed item into another managed folder. Never deletes files.",
    inputSchema: {
      type: "object",
      properties: {
        itemId: {
          type: "string",
          description: "Library item ID.",
        },
        title: {
          type: "string",
          maxLength: 160,
        },
        description: {
          type: "string",
          maxLength: 2000,
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Replace the full tag list.",
        },
        addTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Append tags without removing existing tags.",
        },
        removeTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Remove specific tags.",
        },
        notes: {
          type: "string",
          maxLength: 2000,
        },
        defaultRoleTag: {
          type: "string",
          maxLength: 64,
        },
        kind: {
          type: "string",
          enum: ["video", "audio", "image", "font", "svg", "reference"],
        },
        folderId: {
          type: ["string", "null"],
          description: "Move a managed item into this managed folder ID (or null for managed root).",
        },
      },
      required: ["itemId"],
      additionalProperties: false,
    },
  },
];
