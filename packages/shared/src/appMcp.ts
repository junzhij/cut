import {
  LIBRARY_MUTATING_TOOL_NAMES,
  LIBRARY_READ_ONLY_TOOL_NAMES,
  LIBRARY_TOOL_DEFINITIONS,
  type LibraryToolName,
} from "./libraryMcp.js";
import { WAIT_SECONDS_SCHEMA, type StudioMcpToolDefinition } from "./mcp.js";

/**
 * 27 Application-Level MCP tools exposed by `cut_app` (`--scope=app`).
 * Unifies Global Asset Library curation (12 tools), Global Brand Kit library (3 tools),
 * the motion catalog (3 tools),
 * Project lifecycle & creative config management (7 tools), and Session / Task Dispatch (2 tools).
 *
 * Strictly enforces Zero Physical Delete: no tool in `cut_app` ever deletes files or folders on disk.
 */
export type AppExtraLibraryToolName =
  | "library_audit"
  | "library_batch_organize"
  | "library_ingest_files"
  | "library_manage_roots";

export type AppBrandToolName =
  | "brand_list_kits"
  | "brand_get_kit"
  | "brand_upsert_kit";

export type AppMotionToolName = "motion_search" | "motion_get" | "motion_insert";

export type AppProjectToolName =
  | "project_list"
  | "project_get"
  | "project_manage"
  | "project_list_resources"
  | "project_references"
  | "project_brand"
  | "project_script";

/** Still callable for saved skills and older sessions, but no longer listed. */
export type AppLegacyToolName = "project_configure";

export type AppSessionToolName =
  | "project_list_sessions"
  | "project_dispatch_task";

export type AppToolName =
  | LibraryToolName
  | AppExtraLibraryToolName
  | AppBrandToolName
  | AppMotionToolName
  | AppProjectToolName
  | AppSessionToolName;

export const APP_READ_ONLY_TOOL_NAMES: readonly AppToolName[] = [
  ...LIBRARY_READ_ONLY_TOOL_NAMES,
  "library_audit",
  "brand_list_kits",
  "brand_get_kit",
  "motion_search",
  "motion_get",
  "project_list",
  "project_get",
  "project_list_resources",
  "project_list_sessions",
];

export const APP_MUTATING_TOOL_NAMES: readonly AppToolName[] = [
  ...LIBRARY_MUTATING_TOOL_NAMES,
  "library_batch_organize",
  "library_ingest_files",
  "library_manage_roots",
  "brand_upsert_kit",
  "motion_insert",
  "project_manage",
  "project_references",
  "project_brand",
  "project_script",
  "project_dispatch_task",
];

export const APP_TOOL_NAMES: readonly AppToolName[] = [
  ...APP_READ_ONLY_TOOL_NAMES,
  ...APP_MUTATING_TOOL_NAMES,
];

/**
 * Extended `--scope=library` tool list (original 8 + 4 curation tools = 12 library tools).
 */
export const EXTENDED_LIBRARY_TOOL_NAMES: readonly (LibraryToolName | AppExtraLibraryToolName)[] = [
  ...LIBRARY_READ_ONLY_TOOL_NAMES,
  "library_audit",
  ...LIBRARY_MUTATING_TOOL_NAMES,
  "library_batch_organize",
  "library_ingest_files",
  "library_manage_roots",
];

export const APP_LEGACY_TOOL_NAMES: readonly AppLegacyToolName[] = ["project_configure"];

const APP_TOOL_SET = new Set<string>([...APP_TOOL_NAMES, ...APP_LEGACY_TOOL_NAMES]);
const APP_READ_ONLY_SET = new Set<string>(APP_READ_ONLY_TOOL_NAMES);

export function isKnownAppTool(name: string): name is AppToolName | AppLegacyToolName {
  return APP_TOOL_SET.has(name);
}

export function isReadOnlyAppTool(name: string): boolean {
  return APP_READ_ONLY_SET.has(name);
}

const CONFIG_PROJECT_ID = {
  type: "string",
  description: "Target project ID (defaults to active session CUT_MCP_PROJECT_ID).",
};

const REFERENCE_ACTIONS = [
  "list",
  "add_from_library",
  "link_asset",
  "update",
  "reorder",
  "analyze_keyframes",
  "unlink",
];

const REFERENCE_PROPERTIES = {
  libraryItemId: {
    type: "string",
    description: "Global Library video item ID for 'add_from_library'.",
  },
  assetPaths: {
    type: "array",
    items: { type: "string" },
    maxItems: 20,
    description: "Project-relative video paths (e.g. ['assets/sample.mp4']) for 'link_asset'.",
  },
  referenceId: {
    type: "string",
    description: "Reference ID for 'update', 'analyze_keyframes' and 'unlink'.",
  },
  orderedReferenceIds: {
    type: "array",
    items: { type: "string" },
    maxItems: 30,
    description: "Every reference ID in the new order, for 'reorder'.",
  },
  label: {
    type: "string",
    maxLength: 160,
    description: "Display label for 'update'.",
  },
  roleTag: {
    type: "string",
    maxLength: 64,
    description: "Reference role tag (e.g. '节奏', '转场', '配色', '构图', '人声/音频').",
  },
  notes: {
    type: "string",
    maxLength: 2000,
    description: "Director notes on what to borrow from this reference video.",
  },
  syncOffsetSec: {
    type: "number",
    description: "Playhead sync offset in seconds for 'update'.",
  },
};

const BRAND_ACTIONS = [
  "get",
  "bind_global",
  "apply_preset",
  "detach",
  "pull_from_global",
  "push_to_global",
];

const BRAND_PROPERTIES = {
  brandKitId: {
    type: "string",
    description: "Global Brand Kit ID for 'bind_global', or the kit to update for 'push_to_global'.",
  },
  brandPresetId: {
    type: "string",
    enum: ["obsidian-studio", "warm-paper", "biennale-yellow", "electric-cobalt"],
    description: "Official preset for 'apply_preset'.",
  },
  newGlobalKitName: {
    type: "string",
    maxLength: 120,
    description: "For 'push_to_global': save as a new Global Brand Kit with this name.",
  },
};

const SCRIPT_CONTENT = {
  type: "string",
  maxLength: 100000,
  description: "Markdown script content written to script.md.",
};

export const APP_LEGACY_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "project_configure",
    title: "Configure a project (legacy alias)",
    readOnly: false,
    description: "Legacy alias. Prefer project_references, project_brand or project_script.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: CONFIG_PROJECT_ID,
        target: { type: "string", enum: ["references", "brand_kit", "script"] },
        action: { type: "string", enum: [...REFERENCE_ACTIONS, ...BRAND_ACTIONS, "save_script"] },
        ...REFERENCE_PROPERTIES,
        ...BRAND_PROPERTIES,
        scriptContent: SCRIPT_CONTENT,
      },
      required: ["target", "action"],
      additionalProperties: false,
    },
  },
];

const APP_EXTRA_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  // ── Domain A+: Global Asset Library Curation & Organization (4 new tools) ──
  {
    name: "library_audit",
    title: "Audit global asset library health and curation gaps",
    readOnly: true,
    description:
      "Inspect the global asset library for curation opportunities and health issues: uncategorized items sitting in the managed root, items missing human descriptions or tags, duplicate file clusters (by SHA-256 or size+filename), and missing-on-disk items, along with per-kind/per-root totals and sample IDs ready for library_batch_organize.",
    inputSchema: {
      type: "object",
      properties: {
        rootId: {
          type: "string",
          description: "Optional root ID to scope the audit to a single managed or mounted root.",
        },
        sampleLimit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum sample items returned per gap category (default 20, max 100).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_batch_organize",
    title: "Batch categorize, move, tag, and describe library assets",
    readOnly: false,
    description:
      "Organize up to 100 global library assets in one atomic operation: move managed assets into a target folder, add/remove/replace tags, set asset kind or defaultRoleTag, or apply individual title/description/tag/folder patches per item. Never deletes files.",
    inputSchema: {
      type: "object",
      properties: {
        itemIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 100,
          description: "Target item IDs to apply shared batch updates to.",
        },
        folderId: {
          type: ["string", "null"],
          description: "Move targeted managed items into this managed folder ID (or null for managed root). Read-only mounted items keep their disk folder and only update metadata.",
        },
        addTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Append these tags to all targeted items.",
        },
        removeTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Remove these tags from all targeted items.",
        },
        setTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
          description: "Replace the tag list on all targeted items.",
        },
        kind: {
          type: "string",
          enum: ["video", "audio", "image", "font", "svg", "reference"],
          description: "Set asset category on all targeted items.",
        },
        defaultRoleTag: {
          type: "string",
          maxLength: 64,
          description: "Set default reference role tag (e.g. '节奏', '转场', '配色') on targeted items.",
        },
        patches: {
          type: "array",
          maxItems: 100,
          description: "Per-item metadata/folder patches for bespoke titles and descriptions.",
          items: {
            type: "object",
            properties: {
              itemId: { type: "string" },
              title: { type: "string", maxLength: 160 },
              description: { type: "string", maxLength: 2000 },
              tags: { type: "array", items: { type: "string" }, maxItems: 30 },
              addTags: { type: "array", items: { type: "string" }, maxItems: 30 },
              removeTags: { type: "array", items: { type: "string" }, maxItems: 30 },
              notes: { type: "string", maxLength: 2000 },
              defaultRoleTag: { type: "string", maxLength: 64 },
              kind: { type: "string", enum: ["video", "audio", "image", "font", "svg", "reference"] },
              folderId: { type: ["string", "null"] },
            },
            required: ["itemId"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_ingest_files",
    title: "Ingest local host media/font/SVG files into managed global library",
    readOnly: false,
    description:
      "Import one or more files from allowed local filesystem roots into Cut's managed global library (~/.cut/library/files/) using CoW reflink or safe copy, probe technical specs/thumbnails, and index titles, descriptions, and tags. Provide either `files` (per-file metadata objects) or `paths` (shorthand path list). Original host files are never modified or deleted.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          description: "Local files to ingest with optional per-file metadata.",
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Absolute local file path within allowed roots." },
              folderId: { type: ["string", "null"], description: "Optional managed folder ID override." },
              title: { type: "string", maxLength: 160 },
              description: { type: "string", maxLength: 2000 },
              tags: { type: "array", items: { type: "string" }, maxItems: 30 },
              notes: { type: "string", maxLength: 2000 },
              defaultRoleTag: { type: "string", maxLength: 64 },
              kind: { type: "string", enum: ["video", "audio", "image", "font", "svg", "reference"] },
            },
            required: ["path"],
            additionalProperties: false,
          },
        },
        paths: {
          type: "array",
          minItems: 1,
          maxItems: 50,
          items: { type: "string" },
          description: "Shorthand list of absolute local file paths to ingest (alternative to `files`).",
        },
        folderId: {
          type: ["string", "null"],
          description: "Default managed folder ID for ingested files.",
        },
        sharedTags: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Tags added to every ingested file in this batch.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Shorthand tags applied when using `paths`.",
        },
        defaultRoleTag: {
          type: "string",
          maxLength: 64,
          description: "Default reference role tag applied when using `paths`.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "library_manage_roots",
    title: "Mount, rescan, update, or unmount external asset directories",
    readOnly: false,
    description:
      "Manage global library storage roots: list all roots, mount an external local directory as a zero-copy read-only index, rescan a root with inode rename auto-healing, update root name/description, or unmount an external root index without touching any files on disk.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "mount", "rescan", "update_meta", "unmount"],
          description: "Root management operation.",
        },
        dir: {
          type: "string",
          description: "Absolute local directory path (required for action='mount', must be inside allowed roots).",
        },
        rootId: {
          type: "string",
          description: "Target root ID (required for 'rescan', 'update_meta', and 'unmount').",
        },
        name: {
          type: "string",
          maxLength: 120,
          description: "Display name for the root (optional for 'mount' and 'update_meta').",
        },
        description: {
          type: "string",
          maxLength: 2000,
          description: "Human/Agent description of what assets live in this root.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },

  // ── Domain B: Global Brand Kit Library (3 tools) ──────────────────────────
  {
    name: "brand_list_kits",
    title: "List Global Brand Kits and official brand presets",
    readOnly: true,
    description:
      "List all user-managed Global Brand Kits (~/.cut/brand-kits/) and Cut's 4 official Brand Presets, including color tokens, display/body/mono typography, version, and asset counts.",
    inputSchema: {
      type: "object",
      properties: {
        includePresets: {
          type: "boolean",
          description: "Include official starter presets alongside global kits (default true).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "brand_get_kit",
    title: "Get full Global Brand Kit or official preset specification",
    readOnly: true,
    description:
      "Inspect full palette colors, typography, motion choreography rules, uploaded brand assets, and rendered frame.md markdown for a Global Brand Kit (kitId) or official preset (presetId).",
    inputSchema: {
      type: "object",
      properties: {
        kitId: {
          type: "string",
          description: "Global Brand Kit ID.",
        },
        presetId: {
          type: "string",
          enum: ["obsidian-studio", "warm-paper", "biennale-yellow", "electric-cobalt"],
          description:
            "Official Brand Preset ID ('obsidian-studio' | 'warm-paper' | 'biennale-yellow' | 'electric-cobalt').",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "brand_upsert_kit",
    title: "Create or update a Global Brand Kit",
    readOnly: false,
    description:
      "Create a new Global Brand Kit (optionally seeded from an official preset or an existing project's brand tokens) or update an existing Global Brand Kit's name, tagline, hex color tokens, typography, motion profile, and brand rules. Never deletes brand kits.",
    inputSchema: {
      type: "object",
      properties: {
        kitId: {
          type: "string",
          description: "Existing Global Brand Kit ID to update. Omit to create a new Global Brand Kit.",
        },
        name: {
          type: "string",
          maxLength: 120,
          description: "Brand kit display name (required when creating unless seeded from preset/project).",
        },
        tagline: {
          type: "string",
          maxLength: 240,
        },
        sourcePresetId: {
          type: "string",
          enum: ["obsidian-studio", "warm-paper", "biennale-yellow", "electric-cobalt"],
          description:
            "Optional official preset ID ('obsidian-studio' | 'warm-paper' | 'biennale-yellow' | 'electric-cobalt') to seed initial tokens when creating.",
        },
        fromProjectId: {
          type: "string",
          description: "Optional project ID whose current bound Brand Kit should be promoted/saved as a Global Brand Kit.",
        },
        colors: {
          type: "array",
          maxItems: 16,
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              role: {
                type: "string",
                enum: [
                  "background",
                  "surface",
                  "main",
                  "secondary",
                  "accent",
                  "text",
                  "neutral",
                  "ground",
                  "ink",
                  "muted",
                  "accent2",
                  "custom",
                ],
                description:
                  "Canonical BrandColorRole: 'background' | 'surface' | 'main' | 'secondary' | 'accent' | 'text' | 'neutral'.",
              },
              hex: { type: "string", description: "Hex color like #10b981." },
            },
            required: ["role", "hex"],
            additionalProperties: false,
          },
        },
        typography: {
          type: "object",
          properties: {
            displayFont: { type: "string" },
            bodyFont: { type: "string" },
            monoFont: { type: "string" },
            headlineWeight: {
              type: ["string", "number"],
              description: "Headline font weight (e.g. '700' or 700).",
            },
            letterSpacing: { type: "string" },
          },
          additionalProperties: false,
        },
        motion: {
          type: "object",
          properties: {
            pacing: {
              type: "string",
              enum: ["snappy", "editorial", "cinematic", "playful"],
              description: "Brand motion pacing profile.",
            },
            defaultEase: {
              type: "string",
              description: "Default GSAP ease (e.g. 'power3.out', 'expo.out').",
            },
            notes: { type: "string" },
            tempo: {
              type: "string",
              enum: ["calm", "balanced", "snappy", "kinetic", "editorial", "cinematic", "playful"],
              description: "Alias for `pacing`.",
            },
            primaryEase: {
              type: "string",
              description: "Alias for `defaultEase`.",
            },
          },
          additionalProperties: false,
        },
        rules: {
          type: "array",
          items: { type: "string" },
          maxItems: 30,
        },
      },
      additionalProperties: false,
    },
  },

  // ── Domain C: Project Lifecycle, Creative Config & Resource Management (7 tools) ──
  {
    name: "project_list",
    title: "List and search Cut video projects",
    readOnly: true,
    description:
      "List all video projects managed or imported in Cut with filters for keyword query, source ('managed' | 'imported'), and aspect ratio ('16:9' | '9:16' | '1:1'). Returns specs, bound Brand Kit info, reference count, active session status, and Studio Web workspace URL (#project/<id>).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: 200,
          description: "Search project name, slug, description, or directory path.",
        },
        source: {
          type: "string",
          enum: ["all", "managed", "imported"],
          description: "Filter by project storage source (default 'all').",
        },
        aspectRatio: {
          type: "string",
          enum: ["all", "16:9", "9:16", "1:1"],
          description: "Filter by canvas aspect ratio (default 'all').",
        },
        sortBy: {
          type: "string",
          enum: ["updatedAt", "createdAt", "name"],
          description: "Sort order (default 'updatedAt' descending).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum projects to return (default 50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "project_get",
    title: "Get comprehensive project status and creative configuration",
    readOnly: true,
    description:
      "Return a complete application-level overview of a Cut project: metadata & canvas specs, writable vs read-only state, compositions, categorized resource counts & byte totals, bound Brand Kit & sync drift status, multi-reference videos & quota, script.md / transcript summary, exported renders, chat session summary, and direct Studio Web URL.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Project ID (defaults to active session CUT_MCP_PROJECT_ID when called inside a project session).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "project_manage",
    title: "Create, import, update, or unregister a Cut project",
    readOnly: false,
    description:
      "Manage video project lifecycle without physical deletion: create a new project (with aspectRatio, duration, fps, optional Brand Kit, initial script, and one-shot global library asset/reference imports), import an existing local project folder, update a project's details (name, description, aspect ratio, duration, fps; pass only what changes), or unregister an external imported project from Cut's list without touching disk files.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "import_dir", "update", "unregister"],
          description: "Project lifecycle operation.",
        },
        projectId: {
          type: "string",
          description: "Target project ID (required for 'update' and 'unregister'; defaults to active session project for 'update').",
        },
        name: {
          type: "string",
          maxLength: 160,
          description: "Project name (required for 'create'; optional for 'import_dir' and 'update').",
        },
        description: {
          type: "string",
          maxLength: 2000,
          description: "Project description or creative brief, shown on the project card. An empty string clears it on 'update'.",
        },
        dir: {
          type: "string",
          description: "Existing local directory path for action='import_dir' (must be within allowed filesystem roots).",
        },
        mode: {
          type: "string",
          enum: ["blank", "make", "script", "reference"],
          description: "Creation workflow mode for action='create' (default 'blank').",
        },
        aspectRatio: {
          type: "string",
          enum: ["16:9", "9:16", "1:1"],
          description: "Canvas aspect ratio: 1920x1080, 1080x1920 or 1080x1080 (default '16:9' on 'create'). On 'update' it resizes the canvas but does not lay out the scene again, so check the picture afterwards.",
        },
        fps: {
          type: "integer",
          minimum: 1,
          maximum: 120,
          description: "Frames per second (default 30 on 'create').",
        },
        duration: {
          type: "number",
          minimum: 0.5,
          maximum: 3600,
          description: "Composition duration in seconds (default 10 on 'create'). On 'update' it moves the end of the video; clips keep their own times.",
        },
        brandKitId: {
          type: "string",
          description: "Optional Global Brand Kit ID to bind on creation.",
        },
        brandPresetId: {
          type: "string",
          enum: ["obsidian-studio", "warm-paper", "biennale-yellow", "electric-cobalt"],
          description:
            "Optional official Brand Preset ID ('obsidian-studio' | 'warm-paper' | 'biennale-yellow' | 'electric-cobalt') to apply on creation (when brandKitId is not set).",
        },
        script: {
          type: "string",
          maxLength: 50000,
          description: "Optional voiceover/storyboard script written to script.md on creation.",
        },
        prompt: {
          type: "string",
          maxLength: 20000,
          description: "Optional creative direction prompt stored for initialPrompt (or dispatched immediately if autoDispatchPrompt=true).",
        },
        importLibraryItemIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 50,
          description: "Optional Global Library item IDs to materialize into project assets/ right upon creation.",
        },
        referenceLibraryItemIds: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Optional Global Library video item IDs to attach as project Reference Videos right upon creation.",
        },
        syncIndexHtml: {
          type: "boolean",
          description: "For action='update': also write size, duration and fps to the root element of index.html (default true; leave it on).",
        },
        autoDispatchPrompt: {
          type: "boolean",
          description: "For action='create': immediately create a session and dispatch initialPrompt/prompt in the background (default false).",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "project_list_resources",
    title: "List and filter a project's files, media assets, compositions, and renders",
    readOnly: true,
    description:
      "Inventory all files and assets inside a Cut project (filtered by category or search query), including file sizes, probed video/audio/image dimensions & durations, reference badges, writable status, and exported renders.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Project ID (defaults to active session CUT_MCP_PROJECT_ID).",
        },
        category: {
          type: "string",
          enum: [
            "all",
            "media",
            "video",
            "audio",
            "image",
            "svg",
            "font",
            "composition",
            "code",
            "render",
          ],
          description: "Resource category filter (default 'all').",
        },
        query: {
          type: "string",
          maxLength: 200,
          description: "Optional substring filter on relative path or filename.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Maximum files to return (default 50).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Files to skip; pass nextOffset from the previous answer.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "project_references",
    title: "Manage a project's reference videos",
    readOnly: false,
    description:
      "List, add, annotate, reorder, analyze or unlink the reference videos a project borrows from. Never deletes the video files. Use this instead of editing Cut's reference files by hand.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: CONFIG_PROJECT_ID,
        action: {
          type: "string",
          enum: REFERENCE_ACTIONS,
          description: "What to do.",
        },
        ...REFERENCE_PROPERTIES,
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "project_brand",
    title: "Read or change a project's brand",
    readOnly: false,
    description:
      "Read a project's brand, bind a global Brand Kit or preset, detach it, or sync changes with the global kit. Writes the project's frame.md.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: CONFIG_PROJECT_ID,
        action: {
          type: "string",
          enum: BRAND_ACTIONS,
          description:
            "'pull_from_global' updates the project from its kit; 'push_to_global' saves the project's brand to a kit.",
        },
        ...BRAND_PROPERTIES,
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "project_script",
    title: "Read or write a project's script",
    readOnly: false,
    description:
      "Read a project's script.md and transcript summary, or replace script.md. In your own project you can also edit script.md directly.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: CONFIG_PROJECT_ID,
        action: { type: "string", enum: ["get", "save"], description: "What to do." },
        scriptContent: SCRIPT_CONTENT,
      },
      required: ["action"],
      additionalProperties: false,
    },
  },

  // ── Domain D: Project Agent Sessions & Task Dispatch (2 tools) ────────────
  {
    name: "project_list_sessions",
    title: "List project Agent sessions and inspect turn history",
    readOnly: true,
    description:
      "List Coding Agent chat sessions for a project, or pass sessionId with includeTurns=true to inspect turn prompts, assistant summaries, tool calls, file diff summaries, queue status, and pending permissions. With sessionId, waitSeconds answers as soon as that session finishes or needs the user's permission.",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Project ID (defaults to active session CUT_MCP_PROJECT_ID when sessionId is omitted).",
        },
        sessionId: {
          type: "string",
          description: "Optional specific session ID to inspect in detail.",
        },
        includeTurns: {
          type: "boolean",
          description: "Include recent turn history and diff summaries (default true when sessionId is provided).",
        },
        turnLimit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum recent turns to return (default 10).",
        },
        waitSeconds: WAIT_SECONDS_SCHEMA,
      },
      additionalProperties: false,
    },
  },
  {
    name: "project_dispatch_task",
    title: "Dispatch or enqueue a background Agent task on a project",
    readOnly: false,
    description:
      "Create or reuse a Coding Agent session on a target Cut project and asynchronously run or enqueue a creative/editing prompt. Protected by recursion guards (blocks self-session dispatch and nested sub-dispatches). Set waitSeconds to get the outcome of a short task here; otherwise follow it with project_list_sessions (sessionId + waitSeconds).",
    inputSchema: {
      type: "object",
      properties: {
        projectId: {
          type: "string",
          description: "Target project ID (required unless called from a different session with explicit target).",
        },
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: 40000,
          description: "Task instructions to send to the project's Coding Agent.",
        },
        sessionId: {
          type: "string",
          description: "Optional existing session ID on that project to reuse. Omit to create a dedicated session.",
        },
        title: {
          type: "string",
          maxLength: 120,
          description: "Title when creating a new session (e.g. '自动套版与首版粗剪').",
        },
        agentId: {
          type: "string",
          enum: ["antigravity", "claude", "codex", "opencode", "sandbox"],
          description: "Optional Coding Agent provider override (defaults to the server's active authenticated agent).",
        },
        model: {
          type: "string",
          maxLength: 120,
          description: "Optional model identifier (defaults to 'default').",
        },
        permissionMode: {
          type: "string",
          enum: ["auto", "ask", "full_access"],
          description: "Permission mode for the dispatched session (default: same as this session). Never more than this session has; a higher value is lowered.",
        },
        thinkingEffort: {
          type: "string",
          enum: ["low", "medium", "high"],
          description: "Reasoning effort hint (default 'medium').",
        },
        activeSkills: {
          type: "array",
          items: { type: "string" },
          maxItems: 12,
          description: "Optional skill slugs (e.g. ['hyperframes', 'style-sampling']) to activate.",
        },
        mode: {
          type: "string",
          enum: ["enqueue", "steer"],
          description: "Queue behind active turn ('enqueue', default) or interrupt/steer ('steer').",
        },
        waitSeconds: WAIT_SECONDS_SCHEMA,
      },
      required: ["projectId", "prompt"],
      additionalProperties: false,
    },
  },
];

/** Motion catalog: Cut's built-in items, the official cut-template repository and linked repositories. */
const MOTION_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "motion_search",
    title: "Search ready-made motion designs",
    readOnly: true,
    description:
      "Find motion designs and recipes. Designs are full scenes, titles, transitions, charts, captions, overlays and effects. Recipes (type 'recipe') are written methods for effects that code alone can't carry, such as text passing behind a person, which needs a cutout of the footage first. They come from Cut's built-in catalog, the official template repository and repositories the user linked. Call it before building a motion by hand, and instead of reading registry or template files. Without `query` it lists everything, scene templates first. Returns id, use, tags, size and length per item, plus `needs` (material a recipe depends on) and `referenceOnly: true` for designs to learn from, not to insert; pass the id to motion_get next.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: 256,
          description:
            "What the motion should show or do. Built-in items are described in English and the official templates in Chinese, so include words in both languages, e.g. 'price list 价目表'. Results that match more words come first.",
        },
        source: {
          type: "string",
          maxLength: 200,
          description: "Only this source ID, from `sources` in an earlier answer.",
        },
        type: {
          type: "string",
          enum: ["block", "component", "recipe"],
          description:
            "'block': a complete scene with its own size and length. 'component': an effect or element that fills the host's size and length. 'recipe': a written method to follow with the user's own footage.",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 20,
          description: "Require all listed tags.",
        },
        aspectRatio: {
          type: "string",
          enum: ["16:9", "9:16", "1:1", "other"],
          description: "Only blocks designed for this aspect ratio.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum items to return (default 20, max 50).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Items to skip; pass nextOffset from the previous answer.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "motion_get",
    title: "Read one motion design's full description",
    readOnly: true,
    description:
      "Everything needed to choose, use or learn from one motion design or recipe: when to use it, every parameter with its type, default and options, its files, and a poster image if it has one. `reference` holds the designer's notes on timing, layers, easing and what may be changed; use them to adapt the motion or to build a new one in the same style. With usage 'follow' it is a recipe: `reference` is the method itself (material, preparation, layer order, steps, checks, fallbacks) and `examples` its code; do it step by step instead of calling motion_insert. With `referenceOnly: true`, rebuild the idea with the user's own material instead of inserting it. Downloads and checks the files if needed, and changes nothing in the project. Otherwise follow with motion_insert.",
    inputSchema: {
      type: "object",
      properties: {
        motionId: {
          type: "string",
          maxLength: 300,
          description: "ID from motion_search, e.g. 'cut-template/data-argument'.",
        },
        includeSource: {
          type: "boolean",
          description:
            "Also return the composition's HTML (default false; long). Only for studying how it is built: after motion_insert the file is in the project.",
        },
      },
      required: ["motionId"],
      additionalProperties: false,
    },
  },
  {
    name: "motion_insert",
    title: "Insert a motion design into a project",
    readOnly: false,
    description:
      "Copy a motion design into the project and place it on the index.html timeline in one call, with your texts, colors and options applied through `values`. Returns the composition file, the host element's id and the track; edit the copied file for deeper changes. Never overwrites existing files, and lengthens the video if the motion ends later. Items with usage 'paste' are only copied; the answer says how to add them to a scene. Recipes can't be inserted, and designs marked referenceOnly are refused unless `asIs` is set. Call motion_get first for the parameter keys, and check the result with studio_frames.",
    inputSchema: {
      type: "object",
      properties: {
        motionId: {
          type: "string",
          maxLength: 300,
          description: "ID from motion_search.",
        },
        projectId: CONFIG_PROJECT_ID,
        start: {
          type: "number",
          minimum: 0,
          description: "Start time in seconds on the timeline (default 0).",
        },
        duration: {
          type: "number",
          minimum: 0.1,
          maximum: 3600,
          description:
            "Seconds on the timeline. Default: the block's own length, or the rest of the video for a component. A shorter value cuts the end of the motion off.",
        },
        track: {
          type: "integer",
          minimum: 0,
          maximum: 999,
          description: "Timeline track (default: the first track that is free at that time).",
        },
        values: {
          type: "object",
          additionalProperties: { type: ["string", "number", "boolean"] },
          description:
            "Parameter values by key, e.g. { \"title1\": \"夏日新发型\", \"accent\": \"#f0541e\" }. Keys come from motion_get `params`; parameters left out keep their defaults. Plain text only, no HTML.",
        },
        asIs: {
          type: "boolean",
          description:
            "Insert a design marked referenceOnly unchanged. Only when the user asked for that design itself (default false).",
        },
        mount: {
          type: "boolean",
          description:
            "false copies the files without placing them, and returns `hostHtml` to put into index.html or another composition yourself (default true).",
        },
      },
      required: ["motionId"],
      additionalProperties: false,
    },
  },
];

export const APP_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  ...LIBRARY_TOOL_DEFINITIONS,
  ...MOTION_TOOL_DEFINITIONS,
  ...APP_EXTRA_TOOL_DEFINITIONS,
];

export const EXTENDED_LIBRARY_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  ...LIBRARY_TOOL_DEFINITIONS,
  ...APP_EXTRA_TOOL_DEFINITIONS.filter((d) => d.name.startsWith("library_")),
];

export interface AppMcpSnippetResponse {
  serverName: "cut_app";
  scope: "app";
  toolCount: number;
  mcpCliPath: string;
  serverUrl: string;
  tokenFilePath: string;
  localAutoAuth: boolean;
  snippets: {
    claudeDesktopJson: Record<string, unknown>;
    claudeCodeCli: string;
    codexToml: string;
    antigravityJson: Record<string, unknown>;
  };
}
