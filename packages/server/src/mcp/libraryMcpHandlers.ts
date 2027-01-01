import {
  checkToolArgs,
  LIBRARY_TOOL_DEFINITIONS,
  isKnownLibraryTool,
  type LibraryAssetKind,
  type LibraryImportMode,
  type LibraryImportTarget,
  type LibraryItemRecord,
  type LibrarySearchQuery,
  type LibraryToolName,
} from "@cut/shared";
import { readFileSync } from "node:fs";
import { GlobalLibraryService, LibraryServiceError } from "../media/libraryService.js";

export interface LibraryMcpInvokeContext {
  projectId?: string | null;
  signal?: AbortSignal;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asOptionalNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "__root__") return null;
    return trimmed;
  }
  return undefined;
}

function asOptionalStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((v): v is string => typeof v === "string").map((s) => s.trim()).filter(Boolean);
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

const COMPACT_DESCRIPTION_CHARS = 160;

/** What an agent needs to choose an item; library_get_item has the rest. */
function compactLibraryItem(item: LibraryItemRecord): Record<string, unknown> {
  const description =
    item.description.length > COMPACT_DESCRIPTION_CHARS
      ? `${item.description.slice(0, COMPACT_DESCRIPTION_CHARS)}…`
      : item.description;
  return {
    id: item.id,
    title: item.title,
    filename: item.filename,
    kind: item.kind,
    ...(item.folderPath ? { folderPath: item.folderPath } : {}),
    ...(description ? { description } : {}),
    ...(item.tags.length > 0 ? { tags: item.tags } : {}),
    ...(item.duration !== null ? { duration: item.duration } : {}),
    ...(item.width !== null && item.height !== null
      ? { width: item.width, height: item.height }
      : {}),
    ...(item.status !== "ready" ? { status: item.status } : {}),
  };
}

const LIBRARY_DEFINITION_BY_NAME = new Map(LIBRARY_TOOL_DEFINITIONS.map((d) => [d.name, d]));

export class LibraryMcpHandlers {
  constructor(private readonly libraryService: GlobalLibraryService) {}

  async invoke(
    toolName: string,
    args: Record<string, unknown>,
    ctx: LibraryMcpInvokeContext = {},
  ): Promise<unknown> {
    if (!isKnownLibraryTool(toolName)) {
      return {
        ok: false,
        code: "UNKNOWN_TOOL",
        error: `Unknown global library MCP tool: ${toolName}`,
      };
    }

    const checked = checkToolArgs(LIBRARY_DEFINITION_BY_NAME.get(toolName)!, args);
    if (!checked.ok) return { ok: false, code: "INVALID_ARGS", error: checked.error };

    try {
      return await this.dispatch(toolName, checked.args, ctx);
    } catch (err) {
      if (err instanceof LibraryServiceError) {
        return {
          ok: false,
          code: err.code,
          status: err.status,
          error: err.message,
        };
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        code: "LIBRARY_MCP_ERROR",
        error: message,
      };
    }
  }

  private async dispatch(
    toolName: LibraryToolName,
    args: Record<string, unknown>,
    ctx: LibraryMcpInvokeContext,
  ): Promise<unknown> {
    switch (toolName) {
      case "library_list_folders": {
        const rootId = asOptionalString(args.rootId);
        const parentId = args.parentId !== undefined ? asOptionalNullableString(args.parentId) : undefined;
        const includeEmpty = asOptionalBoolean(args.includeEmpty) ?? true;
        const resp = this.libraryService.listFoldersResponse({ rootId, parentId, includeEmpty });
        return {
          ok: true,
          ...resp,
        };
      }

      case "library_search": {
        const query: LibrarySearchQuery = {
          query: asOptionalString(args.query),
          rootId: asOptionalString(args.rootId),
          folderId: args.folderId !== undefined ? asOptionalNullableString(args.folderId) : undefined,
          recursive: asOptionalBoolean(args.recursive) ?? true,
          kind: (asOptionalString(args.kind) as LibraryAssetKind | "all" | undefined) ?? "all",
          tags: asOptionalStringArray(args.tags),
          minDuration: asOptionalNumber(args.minDuration),
          maxDuration: asOptionalNumber(args.maxDuration),
          aspectRatio: asOptionalString(args.aspectRatio) as LibrarySearchQuery["aspectRatio"],
          limit: asOptionalNumber(args.limit) ?? 24,
          offset: asOptionalNumber(args.offset) ?? 0,
        };
        const { items, availableTags, ...page } = this.libraryService.searchItems(query);
        const nextOffset = page.offset + items.length;
        const paging = nextOffset < page.total ? { nextOffset } : {};
        if (args.detail === "full") {
          return { ok: true, ...page, ...paging, items, availableTags };
        }
        return {
          ok: true,
          ...page,
          ...paging,
          items: items.map(compactLibraryItem),
          availableTags: availableTags.slice(0, 20).map(({ tag }) => tag),
        };
      }

      case "library_get_item": {
        const itemId = asOptionalString(args.itemId);
        if (!itemId) {
          return { ok: false, code: "INVALID_ARGS", error: "itemId is required" };
        }
        const item = this.libraryService.getItem(itemId);
        return {
          ok: true,
          item,
        };
      }

      case "library_preview": {
        const itemId = asOptionalString(args.itemId);
        if (!itemId) {
          return { ok: false, code: "INVALID_ARGS", error: "itemId is required" };
        }
        const item = this.libraryService.getItem(itemId);
        const absPath = this.libraryService.resolveItemAbsPath(item);
        const mode =
          (asOptionalString(args.mode) as "contact_sheet" | "thumbnail" | undefined) ??
          (item.kind === "video" || item.kind === "reference" ? "contact_sheet" : "thumbnail");
        const frames = asOptionalNumber(args.frames) ?? 6;

        if (item.kind === "audio") {
          return {
            ok: true,
            itemId: item.id,
            kind: item.kind,
            title: item.title,
            description: item.description,
            tags: item.tags,
            duration: item.duration,
            codec: item.codec,
            hasAudio: item.hasAudio,
            fileSize: item.fileSize,
            streamUrl: item.streamUrl,
            note: "Audio asset — no visual frames. Use duration, description, tags, or import into project and inspect with studio_audio_markers.",
          };
        }

        if (item.kind === "font") {
          return {
            ok: true,
            itemId: item.id,
            kind: item.kind,
            title: item.title,
            filename: item.filename,
            description: item.description,
            tags: item.tags,
            fileSize: item.fileSize,
            streamUrl: item.streamUrl,
            note: "Font asset (.woff2/.woff/.ttf/.otf). Import into project assets/ to load via @font-face.",
          };
        }

        const preview =
          mode === "contact_sheet" && (item.kind === "video" || item.kind === "reference")
            ? await this.libraryService.probeService.ensureContactSheet(
                item.id,
                absPath,
                item.kind,
                item.duration,
                frames,
              )
            : await this.libraryService.probeService.ensureThumbnail(
                item.id,
                absPath,
                item.kind,
                item.duration,
              );

        if (!preview) {
          return {
            ok: true,
            itemId: item.id,
            kind: item.kind,
            title: item.title,
            description: item.description,
            tags: item.tags,
            duration: item.duration,
            width: item.width,
            height: item.height,
            note: "Visual thumbnail could not be generated (ffmpeg unavailable or unreadable media).",
          };
        }

        // Raster images / JPEG contact sheets return inline _mcpImages so multimodal Agents see the frames directly.
        const canInlineImage =
          preview.mimeType === "image/jpeg" ||
          preview.mimeType === "image/png" ||
          preview.mimeType === "image/webp";

        const basePayload: Record<string, unknown> = {
          ok: true,
          itemId: item.id,
          kind: item.kind,
          title: item.title,
          description: item.description,
          tags: item.tags,
          folderPath: item.folderPath,
          folderDescription: item.folderDescription,
          duration: item.duration,
          width: item.width,
          height: item.height,
          fps: item.fps,
          mode,
          frameTimestamps: preview.frameTimestamps,
          cached: preview.cached,
          previewUrl:
            mode === "contact_sheet" && (item.kind === "video" || item.kind === "reference")
              ? item.contactSheetUrl
              : item.thumbnailUrl,
        };

        if (canInlineImage) {
          const bytes = readFileSync(preview.imagePath);
          basePayload._mcpImages = [
            {
              data: bytes.toString("base64"),
              mimeType: preview.mimeType,
            },
          ];
        } else if (item.kind === "svg") {
          const svgText = readFileSync(preview.imagePath, "utf8");
          basePayload.svgExcerpt = svgText.slice(0, 4000);
        }

        return basePayload;
      }

      case "library_import_to_project": {
        const itemId = asOptionalString(args.itemId);
        const itemIds = asOptionalStringArray(args.itemIds);
        if (Boolean(itemId) === Boolean(itemIds?.length)) {
          return {
            ok: false,
            code: "INVALID_ARGS",
            error: "Pass either itemId (one item) or itemIds (up to 100 items in one call)",
          };
        }
        const projectId = asOptionalString(args.projectId) ?? (ctx.projectId || undefined);
        if (!projectId) {
          return {
            ok: false,
            code: "PROJECT_ID_REQUIRED",
            error:
              "projectId is required when calling library_import_to_project outside an active Cut project session",
          };
        }
        if (!itemId) {
          if (asOptionalString(args.filename)) {
            return { ok: false, code: "INVALID_ARGS", error: "filename works only with a single itemId" };
          }
          return this.libraryService.importManyToProject({
            itemIds: itemIds ?? [],
            projectId,
            target: asOptionalString(args.target) as LibraryImportTarget | undefined,
            destSubdir: asOptionalString(args.destSubdir),
            importMode: asOptionalString(args.importMode) as LibraryImportMode | undefined,
            roleTag: asOptionalString(args.roleTag),
            notes: asOptionalString(args.notes),
          });
        }
        const result = await this.libraryService.importToProject({
          itemId,
          projectId,
          target: asOptionalString(args.target) as LibraryImportTarget | undefined,
          destSubdir: asOptionalString(args.destSubdir),
          filename: asOptionalString(args.filename),
          importMode: asOptionalString(args.importMode) as LibraryImportMode | undefined,
          roleTag: asOptionalString(args.roleTag),
          notes: asOptionalString(args.notes),
        });
        return result;
      }

      case "library_save_from_project": {
        const projectPath = asOptionalString(args.projectPath);
        if (!projectPath) {
          return { ok: false, code: "INVALID_ARGS", error: "projectPath is required" };
        }
        const projectId = asOptionalString(args.projectId) ?? (ctx.projectId || undefined);
        if (!projectId) {
          return {
            ok: false,
            code: "PROJECT_ID_REQUIRED",
            error:
              "projectId is required when calling library_save_from_project outside an active Cut project session",
          };
        }
        const item = await this.libraryService.saveFromProject({
          projectId,
          projectPath,
          folderId: args.folderId !== undefined ? asOptionalNullableString(args.folderId) : undefined,
          title: asOptionalString(args.title),
          description: asOptionalString(args.description),
          tags: asOptionalStringArray(args.tags),
          notes: asOptionalString(args.notes),
          kind: asOptionalString(args.kind) as LibraryAssetKind | undefined,
        });
        return { ok: true, item };
      }

      case "library_manage_folder": {
        const action = asOptionalString(args.action);
        if (action === "create") {
          const name = asOptionalString(args.name);
          if (!name) {
            return { ok: false, code: "INVALID_ARGS", error: "name is required for action='create'" };
          }
          const folder = this.libraryService.createFolder({
            rootId: asOptionalString(args.rootId),
            parentId: args.parentId !== undefined ? asOptionalNullableString(args.parentId) : undefined,
            name,
            description: asOptionalString(args.description),
            notes: asOptionalString(args.notes),
            color: asOptionalNullableString(args.color),
          });
          return { ok: true, action: "create", folder };
        }

        if (action === "update" || action === "move") {
          const folderId = asOptionalString(args.folderId);
          if (!folderId) {
            return { ok: false, code: "INVALID_ARGS", error: `folderId is required for action='${action}'` };
          }
          const folder = this.libraryService.updateFolder(folderId, {
            name: asOptionalString(args.name),
            parentId: args.parentId !== undefined ? asOptionalNullableString(args.parentId) : undefined,
            description: typeof args.description === "string" ? args.description : undefined,
            notes: typeof args.notes === "string" ? args.notes : undefined,
            color: args.color !== undefined ? asOptionalNullableString(args.color) : undefined,
          });
          return { ok: true, action, folder };
        }

        return {
          ok: false,
          code: "INVALID_ACTION",
          error: "action must be one of 'create', 'update', or 'move' (deletion is intentionally disallowed via MCP)",
        };
      }

      case "library_update_item": {
        const itemId = asOptionalString(args.itemId);
        if (!itemId) {
          return { ok: false, code: "INVALID_ARGS", error: "itemId is required" };
        }
        const item = this.libraryService.updateItem(itemId, {
          title: typeof args.title === "string" ? args.title : undefined,
          description: typeof args.description === "string" ? args.description : undefined,
          tags: asOptionalStringArray(args.tags),
          addTags: asOptionalStringArray(args.addTags),
          removeTags: asOptionalStringArray(args.removeTags),
          notes: typeof args.notes === "string" ? args.notes : undefined,
          defaultRoleTag: typeof args.defaultRoleTag === "string" ? args.defaultRoleTag : undefined,
          kind: asOptionalString(args.kind) as LibraryAssetKind | undefined,
          folderId: args.folderId !== undefined ? asOptionalNullableString(args.folderId) : undefined,
        });
        return { ok: true, item };
      }
    }
  }
}
