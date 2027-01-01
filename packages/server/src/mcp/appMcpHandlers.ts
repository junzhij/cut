import {
  APP_LEGACY_TOOL_DEFINITIONS,
  APP_TOOL_DEFINITIONS,
  BRAND_KIT_PRESETS,
  checkToolArgs,
  isKnownAppTool,
  isKnownLibraryTool,
  type AgentProviderId,
  type AppLegacyToolName,
  type AppToolName,
  type AspectRatioPreset,
  type BrandColorToken,
  type BrandKitDocument,
  type LibraryAssetKind,
  type LibraryBatchOrganizePatch,
  type PermissionMode,
  type ProjectCreationMode,
  type ThinkingEffort,
} from "@cut/shared";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { SessionsRepo } from "../db/sessionsRepo.js";
import {
  analyzeProjectReferenceById,
  deleteProjectReference,
  detachProjectBrandKit,
  getBoundProjectBrandKitPointer,
  getProjectBrandKitState,
  getProjectReferenceIdsByPathReadOnly,
  getProjectReferenceSummariesReadOnly,
  getProjectTranscript,
  GlobalBrandKitService,
  GlobalLibraryService,
  LibraryServiceError,
  linkProjectAssetsAsReferences,
  listProjectReferences,
  listProjectResources,
  MediaRouteError,
  mountProjectBrandKit,
  pullProjectBrandKitFromGlobal,
  pushProjectBrandKitToGlobal,
  reorderProjectReferences,
  seedBrandKitFromPreset,
  updateProjectReference,
} from "../media/index.js";
import { FsAccessDeniedError, FsNotFoundError } from "../projects/fsBrowse.js";
import {
  getReferencesManifestPaths,
  isProjectDirWritable,
  readNewestExistingPath,
} from "../projects/projectStatePaths.js";
import type { ProjectService } from "../projects/projectService.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";
import type { SessionController } from "../routes/sessions.js";
import { TemplateMarketError } from "../templates/errors.js";
import type { TemplateMarketService } from "../templates/templateMarketService.js";
import {
  AppUndoJournalService,
  captureFileMirror,
  type LibraryItemUndoSnapshot,
} from "./appUndoJournal.js";
import { LibraryMcpHandlers } from "./libraryMcpHandlers.js";
import { MotionMcpHandlers } from "./motionMcpHandlers.js";
import { waitUntil } from "./waitUntil.js";

export interface AppMcpInvokeContext {
  projectId?: string | null;
  callerSessionId?: string | null;
  turnId?: string | null;
  dispatchDepth?: number;
  signal?: AbortSignal;
}

export interface AppMcpHandlersDeps {
  projectsRepo: ProjectsRepo;
  sessionsRepo?: SessionsRepo | null;
  appUndoJournal?: AppUndoJournalService | null;
  projectService: ProjectService;
  libraryService: GlobalLibraryService;
  brandKitService: GlobalBrandKitService;
  templateMarket?: TemplateMarketService | null;
  studioHandle: CutStudioAdapterHandle;
  sessionController?: SessionController | null;
  getServerOrigin?: () => string | undefined;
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
  return value
    .filter((v): v is string => typeof v === "string")
    .map((s) => s.trim())
    .filter(Boolean);
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function captureReferenceMirrors(project: { id: string; dir: string }) {
  const { primary, fallback } = getReferencesManifestPaths(project.id, project.dir);
  // The newest file is the one read, so undo must restore the active one last.
  const active = readNewestExistingPath(primary, fallback)?.location;
  return (active === "cut_home" ? [primary, fallback] : [fallback, primary]).map(captureFileMirror);
}

const APP_DEFINITION_BY_NAME = new Map(
  [...APP_TOOL_DEFINITIONS, ...APP_LEGACY_TOOL_DEFINITIONS].map((d) => [d.name, d]),
);

const CONFIG_TARGET_BY_TOOL: Record<string, string> = {
  project_references: "references",
  project_brand: "brand_kit",
  project_script: "script",
};

export class AppMcpHandlers {
  private readonly libraryHandlers: LibraryMcpHandlers;
  private readonly motionHandlers: MotionMcpHandlers | null;

  constructor(private readonly deps: AppMcpHandlersDeps) {
    this.libraryHandlers = new LibraryMcpHandlers(deps.libraryService);
    this.motionHandlers = deps.templateMarket
      ? new MotionMcpHandlers(deps.templateMarket, deps.studioHandle)
      : null;
  }

  private buildWorkspaceUrl(projectId: string): string {
    const origin = this.deps.getServerOrigin?.() ?? "";
    const hash = `#project/${encodeURIComponent(projectId)}`;
    return origin ? `${origin}/${hash}` : `/${hash}`;
  }

  private resolveAppJournalContext(
    ctx: AppMcpInvokeContext,
  ): {
    sessionId: string;
    projectId: string | null;
    turnId: string;
    journal: AppUndoJournalService;
  } | null {
    const callerSessionId = asOptionalString(ctx.callerSessionId);
    const { sessionsRepo, appUndoJournal, sessionController } = this.deps;
    if (!callerSessionId || !sessionsRepo || !appUndoJournal) return null;
    const session = sessionsRepo.getById(callerSessionId);
    if (!session) return null;
    const turnId =
      asOptionalString(ctx.turnId) ??
      sessionController?.getOrchestrator().getActiveTurnId(session.id) ??
      null;
    if (!turnId) return null;
    const turn = sessionsRepo.getTurnById(turnId);
    if (!turn || turn.sessionId !== session.id) return null;
    return {
      sessionId: session.id,
      projectId: session.projectId ?? null,
      turnId,
      journal: appUndoJournal,
    };
  }

  private resolveTargetProject(
    explicitProjectId: unknown,
    ctx: AppMcpInvokeContext,
  ) {
    const pid = asOptionalString(explicitProjectId) ?? (ctx.projectId || undefined);
    if (!pid) {
      throw new MediaRouteError(
        400,
        "PROJECT_ID_REQUIRED",
        "projectId is required when invoking this tool outside an active Cut project session",
      );
    }
    const project = this.deps.projectsRepo.getById(pid);
    if (!project) {
      throw new MediaRouteError(404, "PROJECT_NOT_FOUND", `Project not found: ${pid}`);
    }
    return project;
  }

  async invoke(
    toolName: string,
    rawArgs: Record<string, unknown>,
    ctx: AppMcpInvokeContext = {},
  ): Promise<unknown> {
    if (!isKnownAppTool(toolName)) {
      return {
        ok: false,
        code: "UNKNOWN_TOOL",
        error: `Unknown cut_app MCP tool: ${toolName}`,
      };
    }

    const checked = checkToolArgs(APP_DEFINITION_BY_NAME.get(toolName)!, rawArgs);
    if (!checked.ok) return { ok: false, code: "INVALID_ARGS", error: checked.error };
    const { args } = checked;

    // Delegate the 8 core library_* tools directly to LibraryMcpHandlers (with App Undo Journal wrapping)
    if (isKnownLibraryTool(toolName)) {
      const jCtx = this.resolveAppJournalContext(ctx);
      const preItemSnap =
        jCtx && toolName === "library_update_item" && asOptionalString(args.itemId)
          ? jCtx.journal.captureLibraryItemSnapshot(asOptionalString(args.itemId)!)
          : null;
      const folderAction = toolName === "library_manage_folder" ? asOptionalString(args.action) : undefined;
      const preFolderSnap =
        jCtx &&
        toolName === "library_manage_folder" &&
        (folderAction === "update" || folderAction === "move") &&
        asOptionalString(args.folderId)
          ? jCtx.journal.captureLibraryFolderSnapshot(asOptionalString(args.folderId)!)
          : null;

      const importTarget =
        jCtx && toolName === "library_import_to_project"
          ? this.deps.projectsRepo.getById(asOptionalString(args.projectId) ?? ctx.projectId ?? "")
          : null;
      const preReferences =
        importTarget && args.target === "reference" ? captureReferenceMirrors(importTarget) : null;

      const res = await this.libraryHandlers.invoke(toolName, args, {
        projectId: ctx.projectId,
        signal: ctx.signal,
      });

      if (jCtx && isRecord(res) && res.ok !== false) {
        if (toolName === "library_update_item" && preItemSnap && isRecord(res.item)) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "library_item_update",
            reversible: true,
            label: `更新素材「${String(res.item.title ?? preItemSnap.title)}」`,
            targetId: preItemSnap.itemId,
            targetName: String(res.item.title ?? preItemSnap.title),
            undoPayload: { before: preItemSnap },
          });
        } else if (
          toolName === "library_manage_folder" &&
          folderAction === "create" &&
          isRecord(res.folder) &&
          typeof res.folder.id === "string"
        ) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "library_folder_create",
            reversible: true,
            label: `新建目录「${String(res.folder.relativePath ?? res.folder.name ?? res.folder.id)}」`,
            targetId: res.folder.id,
            targetName: String(res.folder.relativePath ?? res.folder.name ?? ""),
            undoPayload: { folderId: res.folder.id },
          });
        } else if (
          toolName === "library_manage_folder" &&
          (folderAction === "update" || folderAction === "move") &&
          preFolderSnap
        ) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "library_folder_update",
            reversible: true,
            label: `修改目录「${preFolderSnap.relativePath}」`,
            targetId: preFolderSnap.folderId,
            targetName: preFolderSnap.relativePath,
            undoPayload: { before: preFolderSnap },
          });
        } else if (importTarget && (preReferences || importTarget.id !== jCtx.projectId)) {
          // Assets added to the session's own project are already in the turn's file snapshot
          const count = Array.isArray(res.imported) ? res.imported.length : 1;
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: preReferences ? "project_configure_references" : "project_import_assets",
            reversible: preReferences !== null,
            label: `向「${importTarget.name}」导入 ${count} 项${preReferences ? "参考视频" : "素材"}`,
            itemCount: count,
            targetId: importTarget.id,
            targetName: importTarget.name,
            ...(preReferences
              ? { undoPayload: { projectId: importTarget.id, mirrors: preReferences } }
              : {}),
          });
        } else if (toolName === "library_save_from_project" && isRecord(res.item)) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "library_ingest",
            reversible: false,
            label: `沉淀项目素材至全局库「${String(res.item.title ?? "")}」`,
            targetId: typeof res.item.id === "string" ? res.item.id : null,
            targetName: typeof res.item.title === "string" ? res.item.title : null,
          });
        }
      }
      return res;
    }

    try {
      return await this.dispatch(toolName, args, ctx);
    } catch (err) {
      if (err instanceof LibraryServiceError) {
        return { ok: false, code: err.code, status: err.status, error: err.message };
      }
      if (err instanceof MediaRouteError || err instanceof TemplateMarketError) {
        return { ok: false, code: err.code, status: err.status, error: err.message };
      }
      if (err instanceof FsAccessDeniedError) {
        return { ok: false, code: "ACCESS_DENIED", status: 403, error: err.message };
      }
      if (err instanceof FsNotFoundError) {
        return { ok: false, code: "NOT_FOUND", status: 404, error: err.message };
      }
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith("RECURSIVE_DISPATCH_BLOCKED:")) {
        return {
          ok: false,
          code: "RECURSIVE_DISPATCH_BLOCKED",
          status: 409,
          error: message,
        };
      }
      return {
        ok: false,
        code: "APP_MCP_ERROR",
        error: message,
      };
    }
  }

  private async dispatch(
    toolName: Exclude<AppToolName | AppLegacyToolName, import("@cut/shared").LibraryToolName>,
    args: Record<string, unknown>,
    ctx: AppMcpInvokeContext,
  ): Promise<unknown> {
    const {
      projectService,
      libraryService,
      brandKitService,
      studioHandle,
      sessionController,
    } = this.deps;

    switch (toolName) {
      // ── Domain A+: Global Asset Library Curation & Organization ───────────
      case "library_audit": {
        const report = libraryService.auditLibrary({
          rootId: asOptionalString(args.rootId),
          sampleLimit: asOptionalNumber(args.sampleLimit),
        });
        return { ok: true, ...report };
      }

      case "library_batch_organize": {
        const jCtx = this.resolveAppJournalContext(ctx);
        const rawPatches = Array.isArray(args.patches) ? args.patches : [];
        const patches: LibraryBatchOrganizePatch[] = [];
        for (const raw of rawPatches) {
          if (!isRecord(raw) || typeof raw.itemId !== "string" || !raw.itemId.trim()) continue;
          patches.push({
            itemId: raw.itemId.trim(),
            ...(typeof raw.title === "string" ? { title: raw.title } : {}),
            ...(typeof raw.description === "string" ? { description: raw.description } : {}),
            ...(Array.isArray(raw.tags) ? { tags: asOptionalStringArray(raw.tags) } : {}),
            ...(Array.isArray(raw.addTags) ? { addTags: asOptionalStringArray(raw.addTags) } : {}),
            ...(Array.isArray(raw.removeTags)
              ? { removeTags: asOptionalStringArray(raw.removeTags) }
              : {}),
            ...(typeof raw.notes === "string" ? { notes: raw.notes } : {}),
            ...(typeof raw.defaultRoleTag === "string"
              ? { defaultRoleTag: raw.defaultRoleTag }
              : {}),
            ...(typeof raw.kind === "string" ? { kind: raw.kind as LibraryAssetKind } : {}),
            ...(raw.folderId !== undefined
              ? { folderId: asOptionalNullableString(raw.folderId) }
              : {}),
          });
        }
        const preSnapMap = new Map<string, LibraryItemUndoSnapshot>();
        if (jCtx) {
          const candidateIds = new Set<string>([
            ...(asOptionalStringArray(args.itemIds) ?? []),
            ...patches.map((p) => p.itemId),
          ]);
          for (const id of candidateIds) {
            const snap = jCtx.journal.captureLibraryItemSnapshot(id);
            if (snap) preSnapMap.set(id, snap);
          }
        }
        const batchRes = libraryService.batchOrganizeItems({
          itemIds: asOptionalStringArray(args.itemIds),
          ...(args.folderId !== undefined
            ? { folderId: asOptionalNullableString(args.folderId) }
            : {}),
          addTags: asOptionalStringArray(args.addTags),
          removeTags: asOptionalStringArray(args.removeTags),
          setTags: asOptionalStringArray(args.setTags),
          kind: asOptionalString(args.kind) as LibraryAssetKind | undefined,
          defaultRoleTag: typeof args.defaultRoleTag === "string" ? args.defaultRoleTag : undefined,
          patches,
        });
        if (jCtx && batchRes.updatedIds.length > 0) {
          const beforeItems = batchRes.updatedIds
            .map((id) => preSnapMap.get(id))
            .filter((s): s is LibraryItemUndoSnapshot => Boolean(s));
          if (beforeItems.length > 0) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "library_batch_organize",
              reversible: true,
              label: `批量整理 ${beforeItems.length} 项全局库素材`,
              itemCount: beforeItems.length,
              undoPayload: { beforeItems },
            });
          }
        }
        return batchRes;
      }

      case "library_ingest_files": {
        const rawFiles = Array.isArray(args.files) ? args.files : [];
        const shorthandPaths = asOptionalStringArray(args.paths) ?? [];
        const topLevelRoleTag =
          typeof args.defaultRoleTag === "string" ? args.defaultRoleTag : undefined;
        const combinedSharedTags = [
          ...(asOptionalStringArray(args.sharedTags) ?? []),
          ...(asOptionalStringArray(args.tags) ?? []),
        ];
        const files = [
          ...rawFiles.filter(isRecord).map((f) => ({
            path: typeof f.path === "string" ? f.path : "",
            ...(f.folderId !== undefined
              ? { folderId: asOptionalNullableString(f.folderId) }
              : {}),
            title: asOptionalString(f.title),
            description: typeof f.description === "string" ? f.description : undefined,
            tags: asOptionalStringArray(f.tags),
            notes: typeof f.notes === "string" ? f.notes : undefined,
            defaultRoleTag:
              typeof f.defaultRoleTag === "string" ? f.defaultRoleTag : topLevelRoleTag,
            kind: asOptionalString(f.kind) as LibraryAssetKind | undefined,
          })),
          ...shorthandPaths.map((p) => ({
            path: p,
            defaultRoleTag: topLevelRoleTag,
          })),
        ];
        const ingested = await libraryService.ingestLocalFiles({
          files,
          ...(args.folderId !== undefined
            ? { folderId: asOptionalNullableString(args.folderId) }
            : {}),
          ...(combinedSharedTags.length > 0 ? { sharedTags: combinedSharedTags } : {}),
        });
        const jCtx = this.resolveAppJournalContext(ctx);
        if (jCtx && ingested.ingestedCount > 0) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "library_ingest",
            reversible: false,
            label: `入库 ${ingested.ingestedCount} 项本地素材`,
            itemCount: ingested.ingestedCount,
          });
        }
        return ingested;
      }

      case "library_manage_roots": {
        const jCtx = this.resolveAppJournalContext(ctx);
        const action = asOptionalString(args.action);
        if (action === "list") {
          return { ok: true, roots: libraryService.listRoots() };
        }
        if (action === "mount") {
          const dir = asOptionalString(args.dir);
          if (!dir) {
            return { ok: false, code: "INVALID_ARGS", error: "dir is required for action='mount'" };
          }
          const mounted = await libraryService.mountExternalDirectory({
            dir,
            name: asOptionalString(args.name),
            description: typeof args.description === "string" ? args.description : undefined,
          });
          if (jCtx) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "library_root_mount",
              reversible: true,
              label: `挂载外部素材目录「${mounted.root.name}」`,
              targetId: mounted.root.id,
              targetName: mounted.root.name,
              undoPayload: { rootId: mounted.root.id },
            });
          }
          return { ok: true, action: "mount", ...mounted };
        }
        if (action === "rescan") {
          const rootId = asOptionalString(args.rootId);
          if (!rootId) {
            return { ok: false, code: "INVALID_ARGS", error: "rootId is required for action='rescan'" };
          }
          const scan = await libraryService.rescanRoot(rootId);
          return { ok: true, action: "rescan", scan, root: libraryService.repo.getRootById(rootId) };
        }
        if (action === "update_meta") {
          const rootId = asOptionalString(args.rootId);
          if (!rootId) {
            return { ok: false, code: "INVALID_ARGS", error: "rootId is required for action='update_meta'" };
          }
          const beforeRoot = jCtx ? libraryService.repo.getRootById(rootId) : null;
          const root = libraryService.updateRoot(rootId, {
            name: asOptionalString(args.name),
            description: typeof args.description === "string" ? args.description : undefined,
          });
          if (jCtx && beforeRoot) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "library_root_update",
              reversible: true,
              label: `修改挂载目录信息「${root.name}」`,
              targetId: root.id,
              targetName: root.name,
              undoPayload: {
                before: {
                  rootId: beforeRoot.id,
                  name: beforeRoot.name,
                  description: beforeRoot.description,
                },
              },
            });
          }
          return { ok: true, action: "update_meta", root };
        }
        if (action === "unmount") {
          const rootId = asOptionalString(args.rootId);
          if (!rootId) {
            return { ok: false, code: "INVALID_ARGS", error: "rootId is required for action='unmount'" };
          }
          const beforeRoot = jCtx ? libraryService.repo.getRootById(rootId) : null;
          const res = libraryService.unmountRoot(rootId);
          if (jCtx && beforeRoot) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "library_root_unmount",
              reversible: true,
              label: `卸载外部目录索引「${beforeRoot.name}」`,
              targetId: beforeRoot.id,
              targetName: beforeRoot.name,
              undoPayload: {
                before: {
                  dir: beforeRoot.dir,
                  name: beforeRoot.name,
                  description: beforeRoot.description,
                },
              },
            });
          }
          return { ...res, action: "unmount", diskFilesPreserved: true };
        }
        return {
          ok: false,
          code: "INVALID_ACTION",
          error: "action must be one of 'list', 'mount', 'rescan', 'update_meta', or 'unmount'",
        };
      }

      // ── Motion catalog ─────────────────────────────────────────────────────
      case "motion_search":
      case "motion_get":
      case "motion_insert": {
        const motions = this.motionHandlers;
        if (!motions) {
          return { ok: false, code: "UNAVAILABLE", error: "The motion catalog is not available here" };
        }
        if (toolName === "motion_search") return motions.search(args);
        if (toolName === "motion_get") return motions.get(args);

        const jCtx = this.resolveAppJournalContext(ctx);
        const project = this.resolveTargetProject(args.projectId, ctx);
        const { result, insertion, title } = await motions.insert(project, args);
        // The session's own project is already in the turn's file snapshot
        if (jCtx && insertion && project.id !== jCtx.projectId) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "project_insert_motion",
            reversible: true,
            label: `向「${project.name}」插入动效「${title}」`,
            targetId: project.id,
            targetName: project.name,
            undoPayload: { projectId: project.id, insertion },
          });
        }
        return result;
      }

      // ── Domain B: Global Brand Kit Library ────────────────────────────────
      case "brand_list_kits": {
        const includePresets = asOptionalBoolean(args.includePresets) ?? true;
        const kits = brandKitService.listBrandKits().map((k) => ({
          id: k.id,
          name: k.name,
          tagline: k.tagline,
          colors: k.colors,
          typography: k.typography,
          motion: k.motion,
          version: k.version,
          assetCount: k.assets.length,
          updatedAt: k.updatedAt,
        }));
        return {
          ok: true,
          kits,
          ...(includePresets ? { presets: BRAND_KIT_PRESETS } : {}),
        };
      }

      case "brand_get_kit": {
        const kitId = asOptionalString(args.kitId);
        const presetId = asOptionalString(args.presetId);
        if (kitId) {
          const kit = brandKitService.getBrandKit(kitId);
          if (!kit) {
            return { ok: false, code: "BRAND_KIT_NOT_FOUND", error: `Global Brand Kit not found: ${kitId}` };
          }
          return { ok: true, kind: "global", brandKit: kit };
        }
        if (presetId) {
          const preset = BRAND_KIT_PRESETS.find((p) => p.id === presetId);
          if (!preset) {
            return { ok: false, code: "PRESET_NOT_FOUND", error: `Official Brand Preset not found: ${presetId}` };
          }
          return { ok: true, kind: "preset", preset };
        }
        return {
          ok: false,
          code: "INVALID_ARGS",
          error: "Provide either kitId (Global Brand Kit) or presetId (Official Preset)",
        };
      }

      case "brand_upsert_kit": {
        const kitId = asOptionalString(args.kitId);
        const colors = Array.isArray(args.colors)
          ? (args.colors as BrandColorToken[])
          : undefined;
        let typography: Partial<BrandKitDocument["typography"]> | undefined;
        if (isRecord(args.typography)) {
          const t = args.typography;
          typography = {
            ...(typeof t.displayFont === "string" && t.displayFont.trim()
              ? { displayFont: t.displayFont.trim() }
              : {}),
            ...(typeof t.bodyFont === "string" && t.bodyFont.trim()
              ? { bodyFont: t.bodyFont.trim() }
              : {}),
            ...(typeof t.monoFont === "string" && t.monoFont.trim()
              ? { monoFont: t.monoFont.trim() }
              : {}),
            ...(typeof t.headlineWeight === "number" && Number.isFinite(t.headlineWeight)
              ? { headlineWeight: String(Math.round(t.headlineWeight)) }
              : typeof t.headlineWeight === "string" && t.headlineWeight.trim()
                ? { headlineWeight: t.headlineWeight.trim() }
                : {}),
            ...(typeof t.letterSpacing === "string" && t.letterSpacing.trim()
              ? { letterSpacing: t.letterSpacing.trim() }
              : {}),
          };
        }

        let motion: Partial<BrandKitDocument["motion"]> | undefined;
        if (isRecord(args.motion)) {
          const m = args.motion;
          const tempoMap: Record<string, BrandKitDocument["motion"]["pacing"]> = {
            snappy: "snappy",
            kinetic: "snappy",
            editorial: "editorial",
            balanced: "editorial",
            cinematic: "cinematic",
            calm: "cinematic",
            playful: "playful",
          };
          const rawPacing =
            typeof m.pacing === "string"
              ? m.pacing.trim().toLowerCase()
              : typeof m.tempo === "string"
                ? m.tempo.trim().toLowerCase()
                : "";
          const mappedPacing = tempoMap[rawPacing];
          const mappedEase =
            typeof m.defaultEase === "string" && m.defaultEase.trim()
              ? m.defaultEase.trim()
              : typeof m.primaryEase === "string" && m.primaryEase.trim()
                ? m.primaryEase.trim()
                : undefined;
          motion = {
            ...(mappedPacing ? { pacing: mappedPacing } : {}),
            ...(mappedEase ? { defaultEase: mappedEase } : {}),
            ...(typeof m.notes === "string" ? { notes: m.notes } : {}),
          };
        }
        const rules = asOptionalStringArray(args.rules);

        const jCtx = this.resolveAppJournalContext(ctx);
        if (kitId) {
          const existing = brandKitService.getBrandKit(kitId);
          if (!existing) {
            return { ok: false, code: "BRAND_KIT_NOT_FOUND", error: `Global Brand Kit not found: ${kitId}` };
          }
          const beforeBrand = jCtx ? structuredClone(existing) : null;
          const updated = brandKitService.updateBrandKit(kitId, {
            name: asOptionalString(args.name) ?? existing.name,
            tagline: typeof args.tagline === "string" ? args.tagline : existing.tagline,
            colors: colors ?? existing.colors,
            typography: typography ? { ...existing.typography, ...typography } : existing.typography,
            motion: motion ? { ...existing.motion, ...motion } : existing.motion,
            logoPath: existing.logoPath,
            rules: rules ?? existing.rules,
          });
          studioHandle.emitBrandKitsChange("updated", { kitId: updated.id });
          if (jCtx && beforeBrand) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "brand_update",
              reversible: true,
              label: `更新品牌规范「${updated.name}」`,
              targetId: updated.id,
              targetName: updated.name,
              undoPayload: { before: beforeBrand },
            });
          }
          return { ok: true, action: "updated", brandKit: updated };
        }

        const sourcePresetId = asOptionalString(args.sourcePresetId);
        const fromProjectId = asOptionalString(args.fromProjectId);
        const created = brandKitService.createBrandKit(
          {
            name: asOptionalString(args.name),
            tagline: typeof args.tagline === "string" ? args.tagline : undefined,
            presetId: sourcePresetId,
            projectId: fromProjectId,
            source: sourcePresetId
              ? "preset"
              : fromProjectId
                ? "project"
                : colors && colors.length > 0
                  ? "custom"
                  : "blank",
            colors,
            typography: typography as BrandKitDocument["typography"] | undefined,
            motion: motion as BrandKitDocument["motion"] | undefined,
            rules,
          },
          (pid) => {
            const p = projectService.getProject(pid);
            return p ? { name: p.name, dir: p.dir } : null;
          },
        );
        studioHandle.emitBrandKitsChange("created", { kitId: created.id });
        if (jCtx) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "brand_create",
            reversible: false,
            label: `新建全局品牌规范「${created.name}」`,
            targetId: created.id,
            targetName: created.name,
          });
        }
        return { ok: true, action: "created", brandKit: created };
      }

      // ── Domain C: Project Lifecycle, Creative Config & Resources ──────────
      case "project_list": {
        const query = asOptionalString(args.query)?.toLowerCase() ?? "";
        const sourceFilter = asOptionalString(args.source) ?? "all";
        const aspectFilter = asOptionalString(args.aspectRatio) ?? "all";
        const sortBy = asOptionalString(args.sortBy) ?? "updatedAt";
        const limit = Math.max(1, Math.min(200, Math.floor(asOptionalNumber(args.limit) ?? 50)));

        let list = projectService.listProjects();
        if (sourceFilter === "managed" || sourceFilter === "imported") {
          list = list.filter((p) => p.source === sourceFilter);
        }
        if (aspectFilter === "16:9" || aspectFilter === "9:16" || aspectFilter === "1:1") {
          list = list.filter((p) => p.aspectRatio === aspectFilter);
        }
        if (query) {
          list = list.filter(
            (p) =>
              p.name.toLowerCase().includes(query) ||
              p.slug.toLowerCase().includes(query) ||
              (p.description ?? "").toLowerCase().includes(query) ||
              p.dir.toLowerCase().includes(query),
          );
        }
        if (sortBy === "name") {
          list = [...list].sort((a, b) => a.name.localeCompare(b.name));
        } else if (sortBy === "createdAt") {
          list = [...list].sort((a, b) => b.createdAt - a.createdAt);
        } else {
          list = [...list].sort((a, b) => b.updatedAt - a.updatedAt);
        }

        const total = list.length;
        const projects = await Promise.all(
          list.slice(0, limit).map(async (p) => {
            const existsOnDisk = existsSync(p.dir);
            const brandPointer = existsOnDisk ? getBoundProjectBrandKitPointer(p.dir) : null;
            const refs = existsOnDisk ? getProjectReferenceSummariesReadOnly(p.id, p.dir) : [];
            const sessions = sessionController
              ? await sessionController.listProjectSessions(p.id)
              : [];
            return {
              ...p,
              existsOnDisk,
              boundBrandKit: brandPointer,
              referenceCount: refs.length,
              sessionCount: sessions.length,
              hasRunningSession: sessions.some((s) => s.isRunning),
              workspaceUrl: this.buildWorkspaceUrl(p.id),
            };
          }),
        );

        return { ok: true, total, projects };
      }

      case "project_get": {
        const project = this.resolveTargetProject(args.projectId, ctx);
        const existsOnDisk = existsSync(project.dir);
        if (!existsOnDisk) {
          return {
            ok: true,
            project,
            existsOnDisk: false,
            workspaceUrl: this.buildWorkspaceUrl(project.id),
          };
        }

        const refIdsByPath = getProjectReferenceIdsByPathReadOnly(project.id, project.dir);
        const libLinks = libraryService.repo.getProjectLibraryLinkMap(project.id);
        const resourcesResp = await listProjectResources(project.id, project.dir, {
          referenceIdsByPath: refIdsByPath,
          libraryItemIdByPath: libLinks,
        });
        const totalBytes = resourcesResp.resources.reduce((acc, r) => acc + r.size, 0);
        const compositions = resourcesResp.resources
          .filter((r) => r.category === "composition")
          .map((r) => r.path);
        const renders = resourcesResp.resources
          .filter((r) => r.category === "render")
          .map((r) => ({
            path: r.path,
            size: r.size,
            mtimeMs: r.mtimeMs,
            streamUrl: r.streamUrl,
          }));

        const brandState = getProjectBrandKitState(
          project.id,
          project.name,
          project.dir,
          brandKitService,
        );
        const referencesState = listProjectReferences(project.id, project.dir);

        const scriptMdPath = join(project.dir, "script.md");
        const scriptContent = existsSync(scriptMdPath)
          ? readFileSync(scriptMdPath, "utf8")
          : null;
        const transcript = await getProjectTranscript(project.id, project.dir);
        const sessions = sessionController
          ? await sessionController.listProjectSessions(project.id)
          : [];

        return {
          ok: true,
          project,
          existsOnDisk: true,
          projectWritable: resourcesResp.projectWritable,
          storageMode: resourcesResp.storageMode,
          workspaceUrl: this.buildWorkspaceUrl(project.id),
          compositions,
          resourceCounts: resourcesResp.counts,
          totalResourceBytes: totalBytes,
          renders,
          brandKit: {
            bound: brandState.bound,
            syncStatus: brandState.syncStatus,
            name: brandState.brandKit?.name ?? null,
            sourceBrandKitId:
              brandState.brandKit?.sourceBrandKitId ?? brandState.globalBrandKit?.id ?? null,
            colors: brandState.brandKit?.colors ?? [],
            typography: brandState.brandKit?.typography ?? null,
          },
          references: {
            count: referencesState.references.length,
            quota: referencesState.quota,
            items: referencesState.references,
          },
          script: {
            hasScriptMd: scriptContent !== null,
            scriptPreview: scriptContent ? scriptContent.slice(0, 1200) : null,
            hasTranscript: transcript.exists,
            transcriptWordCount: transcript.words.length,
          },
          sessions: sessions.map((s) => ({
            id: s.id,
            title: s.title,
            agentId: s.agentId,
            model: s.model,
            permissionMode: s.permissionMode,
            isRunning: s.isRunning,
            updatedAt: s.updatedAt,
          })),
        };
      }

      case "project_manage": {
        const jCtx = this.resolveAppJournalContext(ctx);
        const action = asOptionalString(args.action);
        if (action === "create") {
          const name = asOptionalString(args.name);
          if (!name) {
            return { ok: false, code: "INVALID_ARGS", error: "name is required for action='create'" };
          }
          const created = await projectService.createProject({
            name,
            description: typeof args.description === "string" ? args.description : undefined,
            mode: (asOptionalString(args.mode) as ProjectCreationMode | undefined) ?? "blank",
            aspectRatio: (asOptionalString(args.aspectRatio) as AspectRatioPreset | undefined) ?? "16:9",
            fps: asOptionalNumber(args.fps),
            duration: asOptionalNumber(args.duration),
            brandKitId: asOptionalString(args.brandKitId),
            brandPresetId: asOptionalString(args.brandPresetId),
            script: typeof args.script === "string" ? args.script : undefined,
            prompt: typeof args.prompt === "string" ? args.prompt : undefined,
          });
          studioHandle.ensureProjectWatched(created.project.id, created.project.dir);

          const importedAssets: string[] = [];
          const importedReferences: Array<{ referenceId?: string; relativePath: string }> = [];
          const importErrors: Array<{ itemId: string; error: string }> = [];

          for (const itemId of asOptionalStringArray(args.importLibraryItemIds) ?? []) {
            try {
              const res = await libraryService.importToProject({
                itemId,
                projectId: created.project.id,
                target: "asset",
              });
              importedAssets.push(res.projectRelativePath);
            } catch (err) {
              importErrors.push({
                itemId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          for (const itemId of asOptionalStringArray(args.referenceLibraryItemIds) ?? []) {
            try {
              const res = await libraryService.importToProject({
                itemId,
                projectId: created.project.id,
                target: "reference",
              });
              importedReferences.push({
                referenceId: res.referenceId,
                relativePath: res.projectRelativePath,
              });
            } catch (err) {
              importErrors.push({
                itemId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          if (importedReferences.length > 0) {
            studioHandle.emitReferencesChange(created.project.id, "updated");
          }
          studioHandle.emitProjectsChange("created", created.project.id);

          if (jCtx) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_create",
              reversible: false,
              label: `新建 ${created.project.aspectRatio} 工程「${created.project.name}」`,
              targetId: created.project.id,
              targetName: created.project.name,
            });
          }

          let dispatchedTask: unknown = undefined;
          const promptToRun = created.initialPrompt ?? asOptionalString(args.prompt);
          if (asOptionalBoolean(args.autoDispatchPrompt) && promptToRun && sessionController) {
            dispatchedTask = await sessionController.dispatchTask({
              projectId: created.project.id,
              prompt: promptToRun,
              callerSessionId: ctx.callerSessionId ?? undefined,
              callerTurnId: jCtx?.turnId ?? ctx.turnId ?? undefined,
              dispatchDepth: ctx.dispatchDepth,
            });
            if (jCtx) {
              jCtx.journal.recordEntry({
                sessionId: jCtx.sessionId,
                turnId: jCtx.turnId,
                toolName: "project_dispatch_task",
                actionKind: "project_dispatch_task",
                reversible: false,
                label: `派发子项目制作「${created.project.name}」`,
                targetId: created.project.id,
                targetName: created.project.name,
              });
            }
          }

          return {
            ok: true,
            action: "create",
            project: created.project,
            initialPrompt: created.initialPrompt,
            workspaceUrl: this.buildWorkspaceUrl(created.project.id),
            importedAssets,
            importedReferences,
            ...(importErrors.length > 0 ? { importErrors } : {}),
            ...(dispatchedTask ? { dispatchedTask } : {}),
          };
        }

        if (action === "import_dir") {
          const dir = asOptionalString(args.dir);
          if (!dir) {
            return { ok: false, code: "INVALID_ARGS", error: "dir is required for action='import_dir'" };
          }
          const project = await projectService.importProject({
            dir,
            name: asOptionalString(args.name),
          });
          studioHandle.ensureProjectWatched(project.id, project.dir);
          studioHandle.emitProjectsChange("imported", project.id);
          if (jCtx) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_import_dir",
              reversible: true,
              label: `导入本地工程目录「${project.name}」`,
              targetId: project.id,
              targetName: project.name,
              undoPayload: { projectId: project.id },
            });
          }
          return {
            ok: true,
            action: "import_dir",
            project,
            projectWritable: isProjectDirWritable(project.dir),
            workspaceUrl: this.buildWorkspaceUrl(project.id),
          };
        }

        if (action === "update") {
          const target = this.resolveTargetProject(args.projectId, ctx);
          const beforeProject = jCtx ? structuredClone(target) : null;
          const indexMirror = jCtx ? captureFileMirror(join(target.dir, "index.html")) : null;
          const syncIndexHtml = asOptionalBoolean(args.syncIndexHtml) ?? true;
          const updated = projectService.updateProject(
            target.id,
            {
              name: asOptionalString(args.name),
              description: typeof args.description === "string" ? args.description : undefined,
              aspectRatio: asOptionalString(args.aspectRatio) as AspectRatioPreset | undefined,
              fps: asOptionalNumber(args.fps),
              duration: asOptionalNumber(args.duration),
            },
            { syncIndexHtml },
          );
          if (!updated) {
            return { ok: false, code: "PROJECT_NOT_FOUND", error: `Project not found: ${target.id}` };
          }
          const specsChanged =
            updated.width !== target.width ||
            updated.height !== target.height ||
            updated.duration !== target.duration ||
            updated.fps !== target.fps;
          if (syncIndexHtml && specsChanged) {
            studioHandle.invalidateProjectSignature(updated.dir);
            studioHandle.emitFileChange(updated.id, "index.html");
          }
          studioHandle.emitProjectsChange("updated", updated.id);
          if (jCtx && beforeProject) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_update",
              reversible: true,
              label: `更新工程规格「${updated.name}」`,
              targetId: updated.id,
              targetName: updated.name,
              undoPayload: { beforeProject, indexMirror },
            });
          }
          return {
            ok: true,
            action: "update",
            project: updated,
            workspaceUrl: this.buildWorkspaceUrl(updated.id),
          };
        }

        if (action === "unregister") {
          const pid = asOptionalString(args.projectId);
          if (!pid) {
            return {
              ok: false,
              code: "INVALID_ARGS",
              error: "Explicit projectId is required for action='unregister'",
            };
          }
          const before = jCtx ? this.deps.projectsRepo.getById(pid) : null;
          const removed = projectService.unregisterImportedProject(pid);
          studioHandle.unwatchProject(removed.dir);
          studioHandle.emitProjectsChange("unregistered", removed.id);
          if (jCtx && before) {
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_unregister",
              reversible: true,
              label: `解除挂载工程「${before.name}」`,
              targetId: before.id,
              targetName: before.name,
              undoPayload: { before: { dir: before.dir, name: before.name } },
            });
          }
          return {
            ok: true,
            action: "unregister",
            projectId: removed.id,
            dir: removed.dir,
            diskFilesPreserved: true,
          };
        }

        return {
          ok: false,
          code: "INVALID_ACTION",
          error:
            "action must be one of 'create', 'import_dir', 'update', or 'unregister' (physical deletion is prohibited via MCP)",
        };
      }

      case "project_list_resources": {
        const project = this.resolveTargetProject(args.projectId, ctx);
        const category = asOptionalString(args.category) ?? "all";
        const query = asOptionalString(args.query)?.toLowerCase() ?? "";

        const refIdsByPath = getProjectReferenceIdsByPathReadOnly(project.id, project.dir);
        const libLinks = libraryService.repo.getProjectLibraryLinkMap(project.id);
        const resp = await listProjectResources(project.id, project.dir, {
          referenceIdsByPath: refIdsByPath,
          libraryItemIdByPath: libLinks,
        });

        let resources = resp.resources;
        if (category === "media") {
          resources = resources.filter(
            (r) =>
              r.category === "video" ||
              r.category === "audio" ||
              r.category === "image" ||
              r.category === "svg" ||
              r.category === "font",
          );
        } else if (category !== "all") {
          resources = resources.filter((r) => r.category === category);
        }
        if (query) {
          resources = resources.filter(
            (r) => r.path.toLowerCase().includes(query) || r.name.toLowerCase().includes(query),
          );
        }

        const offset = asOptionalNumber(args.offset) ?? 0;
        const page = resources.slice(offset, offset + (asOptionalNumber(args.limit) ?? 50));
        const nextOffset = offset + page.length;
        return {
          ok: true,
          projectId: project.id,
          projectWritable: resp.projectWritable,
          storageMode: resp.storageMode,
          counts: resp.counts,
          filteredCount: resources.length,
          offset,
          ...(nextOffset < resources.length ? { nextOffset } : {}),
          // `path` already has the name, folder and extension
          resources: page.map(({ name: _name, dir: _dir, ext: _ext, streamUrl: _url, ...r }) => r),
        };
      }

      case "project_references":
      case "project_brand":
      case "project_script":
      case "project_configure": {
        const jCtx = this.resolveAppJournalContext(ctx);
        const project = this.resolveTargetProject(args.projectId, ctx);
        const target = CONFIG_TARGET_BY_TOOL[toolName] ?? asOptionalString(args.target);
        const action = asOptionalString(args.action);

        if (target === "references") {
          if (action === "list" || action === "get") {
            return { ok: true, target: "references", ...listProjectReferences(project.id, project.dir) };
          }
          const captureRefMirrors = () => captureReferenceMirrors(project);
          const recordRefJournal = (label: string, mirrors: ReturnType<typeof captureRefMirrors>) => {
            if (!jCtx) return;
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_configure_references",
              reversible: true,
              label,
              targetId: project.id,
              targetName: project.name,
              undoPayload: { projectId: project.id, mirrors },
            });
          };

          if (action === "add_from_library") {
            const libraryItemId = asOptionalString(args.libraryItemId);
            if (!libraryItemId) {
              return { ok: false, code: "INVALID_ARGS", error: "libraryItemId is required for add_from_library" };
            }
            const mirrors = jCtx ? captureRefMirrors() : [];
            const res = await libraryService.importToProject({
              itemId: libraryItemId,
              projectId: project.id,
              target: "reference",
              roleTag: asOptionalString(args.roleTag),
              notes: typeof args.notes === "string" ? args.notes : undefined,
            });
            studioHandle.emitReferencesChange(project.id, "updated");
            recordRefJournal(`为「${project.name}」挂载参考视频`, mirrors);
            return {
              ok: true,
              target: "references",
              action: "add_from_library",
              imported: res,
              ...listProjectReferences(project.id, project.dir),
            };
          }
          if (action === "link_asset") {
            const assetPaths = asOptionalStringArray(args.assetPaths);
            if (!assetPaths || assetPaths.length === 0) {
              return { ok: false, code: "INVALID_ARGS", error: "assetPaths array is required for link_asset" };
            }
            const mirrors = jCtx ? captureRefMirrors() : [];
            const res = await linkProjectAssetsAsReferences(project.id, project.dir, assetPaths, {
              roleTag: asOptionalString(args.roleTag),
              notes: typeof args.notes === "string" ? args.notes : undefined,
            });
            studioHandle.emitReferencesChange(project.id, "updated");
            recordRefJournal(`为「${project.name}」关联参考视频`, mirrors);
            return { ok: true, target: "references", action: "link_asset", ...res };
          }
          if (action === "update") {
            const referenceId = asOptionalString(args.referenceId);
            if (!referenceId) {
              return { ok: false, code: "INVALID_ARGS", error: "referenceId is required for update" };
            }
            const mirrors = jCtx ? captureRefMirrors() : [];
            const updated = await updateProjectReference(project.id, project.dir, referenceId, {
              label: asOptionalString(args.label),
              roleTag: typeof args.roleTag === "string" ? args.roleTag : undefined,
              notes: typeof args.notes === "string" ? args.notes : undefined,
              syncOffsetSec: asOptionalNumber(args.syncOffsetSec),
            });
            studioHandle.emitReferencesChange(project.id, "updated");
            recordRefJournal(`更新「${project.name}」参考片备注`, mirrors);
            return { ok: true, target: "references", action: "update", reference: updated };
          }
          if (action === "reorder") {
            const orderedIds = asOptionalStringArray(args.orderedReferenceIds);
            if (!orderedIds || orderedIds.length === 0) {
              return { ok: false, code: "INVALID_ARGS", error: "orderedReferenceIds is required for reorder" };
            }
            const mirrors = jCtx ? captureRefMirrors() : [];
            const reordered = reorderProjectReferences(project.id, project.dir, orderedIds);
            studioHandle.emitReferencesChange(project.id, "reordered");
            recordRefJournal(`重排「${project.name}」参考片顺序`, mirrors);
            return { ok: true, target: "references", action: "reorder", ...reordered };
          }
          if (action === "analyze_keyframes") {
            const referenceId = asOptionalString(args.referenceId);
            if (!referenceId) {
              return { ok: false, code: "INVALID_ARGS", error: "referenceId is required for analyze_keyframes" };
            }
            const analyzed = await analyzeProjectReferenceById(project.id, project.dir, referenceId);
            studioHandle.emitReferencesChange(project.id, "analyzed");
            return { ok: true, target: "references", action: "analyze_keyframes", reference: analyzed };
          }
          if (action === "unlink") {
            const referenceId = asOptionalString(args.referenceId);
            if (!referenceId) {
              return { ok: false, code: "INVALID_ARGS", error: "referenceId is required for unlink" };
            }
            const mirrors = jCtx ? captureRefMirrors() : [];
            // Pass preserveUnderlyingFile: true so NO disk files are ever deleted via MCP!
            const after = deleteProjectReference(project.id, project.dir, referenceId, {
              preserveUnderlyingFile: true,
            });
            studioHandle.emitReferencesChange(project.id, "updated");
            recordRefJournal(`解绑「${project.name}」参考片`, mirrors);
            return {
              ok: true,
              target: "references",
              action: "unlink",
              diskFilesPreserved: true,
              ...after,
            };
          }
          return {
            ok: false,
            code: "INVALID_ACTION",
            error:
              "Unsupported references action; expected list | add_from_library | link_asset | update | reorder | analyze_keyframes | unlink",
          };
        }

        if (target === "brand_kit") {
          if (action === "get" || action === "list") {
            return {
              ok: true,
              target: "brand_kit",
              ...getProjectBrandKitState(project.id, project.name, project.dir, brandKitService),
            };
          }
          const captureBrandMirrors = () => ({
            frameMirror: captureFileMirror(join(project.dir, "frame.md")),
            cacheMirror: captureFileMirror(join(project.dir, ".cut-cache", "brand-kit.json")),
          });
          const recordBrandConfigJournal = (
            label: string,
            mirrors: ReturnType<typeof captureBrandMirrors>,
          ) => {
            if (!jCtx) return;
            jCtx.journal.recordEntry({
              sessionId: jCtx.sessionId,
              turnId: jCtx.turnId,
              toolName,
              actionKind: "project_configure_brand_kit",
              reversible: true,
              label,
              targetId: project.id,
              targetName: project.name,
              undoPayload: {
                projectId: project.id,
                projectDir: project.dir,
                ...mirrors,
              },
            });
          };

          if (action === "bind_global") {
            const brandKitId = asOptionalString(args.brandKitId);
            if (!brandKitId) {
              return { ok: false, code: "INVALID_ARGS", error: "brandKitId is required for bind_global" };
            }
            const mirrors = jCtx ? captureBrandMirrors() : null;
            const mounted = mountProjectBrandKit(
              project.id,
              project.name,
              project.dir,
              { brandKitId },
              brandKitService,
            );
            for (const p of mounted.mutatedPaths) studioHandle.emitFileChange(project.id, p);
            studioHandle.emitBrandKitsChange("project_bound", { kitId: brandKitId, projectId: project.id });
            if (mirrors) recordBrandConfigJournal(`为「${project.name}」绑定全局品牌规范`, mirrors);
            return { ok: true, target: "brand_kit", action: "bind_global", ...mounted.state };
          }
          if (action === "apply_preset") {
            const brandPresetId = asOptionalString(args.brandPresetId);
            if (!brandPresetId) {
              return { ok: false, code: "INVALID_ARGS", error: "brandPresetId is required for apply_preset" };
            }
            const mirrors = jCtx ? captureBrandMirrors() : null;
            const state = seedBrandKitFromPreset(project.id, project.name, project.dir, brandPresetId);
            studioHandle.emitFileChange(project.id, "frame.md");
            studioHandle.emitBrandKitsChange("project_bound", { projectId: project.id });
            if (mirrors) recordBrandConfigJournal(`为「${project.name}」应用品牌预设`, mirrors);
            return { ok: true, target: "brand_kit", action: "apply_preset", ...state };
          }
          if (action === "detach") {
            const mirrors = jCtx ? captureBrandMirrors() : null;
            const detached = detachProjectBrandKit(project.dir);
            if (detached) {
              studioHandle.emitFileChange(project.id, "frame.md");
              studioHandle.emitBrandKitsChange("project_detached", { projectId: project.id });
              if (mirrors) recordBrandConfigJournal(`解绑「${project.name}」品牌规范`, mirrors);
            }
            return {
              ok: true,
              target: "brand_kit",
              action: "detach",
              detached,
              ...getProjectBrandKitState(project.id, project.name, project.dir, brandKitService),
            };
          }
          if (action === "pull_from_global") {
            const mirrors = jCtx ? captureBrandMirrors() : null;
            const pulled = pullProjectBrandKitFromGlobal(
              project.id,
              project.name,
              project.dir,
              brandKitService,
            );
            for (const p of pulled.mutatedPaths) studioHandle.emitFileChange(project.id, p);
            studioHandle.emitBrandKitsChange("project_bound", { projectId: project.id });
            if (mirrors) recordBrandConfigJournal(`同步全局品牌规范至「${project.name}」`, mirrors);
            return { ok: true, target: "brand_kit", action: "pull_from_global", ...pulled.state };
          }
          if (action === "push_to_global") {
            const newName = asOptionalString(args.newGlobalKitName);
            const targetBrandKitId = asOptionalString(args.brandKitId);
            const currentState = getProjectBrandKitState(
              project.id,
              project.name,
              project.dir,
              brandKitService,
            );
            const hasLinkedGlobal = Boolean(currentState.brandKit?.sourceBrandKitId);
            const willUpdateId = newName
              ? null
              : targetBrandKitId ?? currentState.brandKit?.sourceBrandKitId ?? null;
            const beforeGlobal =
              jCtx && willUpdateId ? brandKitService.getBrandKit(willUpdateId) : null;
            const pushed = pushProjectBrandKitToGlobal(
              project.id,
              project.name,
              project.dir,
              newName
                ? { mode: "save_as_new", newName }
                : targetBrandKitId
                  ? { mode: "update_source", targetBrandKitId }
                  : hasLinkedGlobal
                    ? { mode: "update_source" }
                    : { mode: "save_as_new" },
              brandKitService,
            );
            studioHandle.emitFileChange(project.id, "frame.md");
            studioHandle.emitBrandKitsChange("updated", {
              kitId: pushed.savedGlobalKit.id,
              projectId: project.id,
            });
            if (jCtx) {
              if (beforeGlobal) {
                jCtx.journal.recordEntry({
                  sessionId: jCtx.sessionId,
                  turnId: jCtx.turnId,
                  toolName,
                  actionKind: "brand_update",
                  reversible: true,
                  label: `从工程推送更新品牌「${pushed.savedGlobalKit.name}」`,
                  targetId: pushed.savedGlobalKit.id,
                  targetName: pushed.savedGlobalKit.name,
                  undoPayload: { before: structuredClone(beforeGlobal) },
                });
              } else {
                jCtx.journal.recordEntry({
                  sessionId: jCtx.sessionId,
                  turnId: jCtx.turnId,
                  toolName,
                  actionKind: "brand_create",
                  reversible: false,
                  label: `从工程沉淀全局品牌「${pushed.savedGlobalKit.name}」`,
                  targetId: pushed.savedGlobalKit.id,
                  targetName: pushed.savedGlobalKit.name,
                });
              }
            }
            return {
              ok: true,
              target: "brand_kit",
              action: "push_to_global",
              savedGlobalKit: pushed.savedGlobalKit,
              ...pushed.state,
            };
          }
          return {
            ok: false,
            code: "INVALID_ACTION",
            error:
              "Unsupported brand_kit action; expected get | bind_global | apply_preset | detach | pull_from_global | push_to_global",
          };
        }

        if (target === "script") {
          const scriptPath = join(project.dir, "script.md");
          if (action === "get" || action === "list") {
            const scriptContent = existsSync(scriptPath) ? readFileSync(scriptPath, "utf8") : null;
            const transcript = await getProjectTranscript(project.id, project.dir);
            return {
              ok: true,
              target: "script",
              hasScriptMd: scriptContent !== null,
              scriptContent,
              transcript: {
                exists: transcript.exists,
                sourceAsset: transcript.sourceAsset,
                wordCount: transcript.words.length,
                wordsPreview: transcript.words.slice(0, 80),
              },
            };
          }
          if (action === "save" || action === "save_script") {
            if (typeof args.scriptContent !== "string") {
              return { ok: false, code: "INVALID_ARGS", error: "scriptContent string is required to save the script" };
            }
            if (!isProjectDirWritable(project.dir)) {
              return {
                ok: false,
                code: "PROJECT_READ_ONLY",
                error: "Project directory is read-only; cannot write script.md",
              };
            }
            const scriptMirror = jCtx ? captureFileMirror(scriptPath) : null;
            const normalized = args.scriptContent.endsWith("\n")
              ? args.scriptContent
              : `${args.scriptContent}\n`;
            writeFileSync(scriptPath, normalized, "utf8");
            studioHandle.invalidateProjectSignature(project.dir);
            studioHandle.emitFileChange(project.id, "script.md");
            if (jCtx && scriptMirror) {
              jCtx.journal.recordEntry({
                sessionId: jCtx.sessionId,
                turnId: jCtx.turnId,
                toolName,
                actionKind: "project_configure_script",
                reversible: true,
                label: `写入「${project.name}」脚本 script.md`,
                targetId: project.id,
                targetName: project.name,
                undoPayload: {
                  projectId: project.id,
                  projectDir: project.dir,
                  scriptMirror,
                },
              });
            }
            return {
              ok: true,
              target: "script",
              action,
              path: "script.md",
              byteLength: Buffer.byteLength(normalized, "utf8"),
            };
          }
          return {
            ok: false,
            code: "INVALID_ACTION",
            error: "Unsupported script action; expected get | save",
          };
        }

        return {
          ok: false,
          code: "INVALID_TARGET",
          error: "target must be one of 'references', 'brand_kit', or 'script'",
        };
      }

      // ── Domain D: Project Agent Sessions & Task Dispatch ──────────────────
      case "project_list_sessions": {
        if (!sessionController) {
          return { ok: false, code: "SESSIONS_UNAVAILABLE", error: "Session controller is not mounted" };
        }
        const sessionId = asOptionalString(args.sessionId);
        const turnLimit = asOptionalNumber(args.turnLimit) ?? 10;

        if (sessionId) {
          const includeTurns = asOptionalBoolean(args.includeTurns) ?? true;
          const settled = await waitUntil(
            // A session that asks about itself is running, so waiting could only time out
            () =>
              sessionId === ctx.callerSessionId || sessionController.isSessionSettled(sessionId),
            args.waitSeconds,
            ctx.signal,
          );
          const detail = await sessionController.getSessionDetail(sessionId, {
            includeTurns,
            turnLimit,
          });
          if (!detail) {
            return { ok: false, code: "SESSION_NOT_FOUND", error: `Session not found: ${sessionId}` };
          }
          return {
            ok: true,
            projectId: detail.session.projectId,
            workspaceUrl: detail.session.projectId
              ? this.buildWorkspaceUrl(detail.session.projectId)
              : null,
            ...detail,
            ...(!settled && args.waitSeconds ? { timedOut: true } : {}),
          };
        }

        const project = this.resolveTargetProject(args.projectId, ctx);
        const sessions = await sessionController.listProjectSessions(project.id);
        const includeTurns = asOptionalBoolean(args.includeTurns) ?? false;
        if (!includeTurns) {
          return {
            ok: true,
            projectId: project.id,
            workspaceUrl: this.buildWorkspaceUrl(project.id),
            sessions,
          };
        }

        const detailed = await Promise.all(
          sessions.map((s) =>
            sessionController.getSessionDetail(s.id, { includeTurns: true, turnLimit }),
          ),
        );
        return {
          ok: true,
          projectId: project.id,
          workspaceUrl: this.buildWorkspaceUrl(project.id),
          sessions: detailed.filter(Boolean),
        };
      }

      case "project_dispatch_task": {
        if (!sessionController) {
          return { ok: false, code: "SESSIONS_UNAVAILABLE", error: "Session controller is not mounted" };
        }
        const projectId = asOptionalString(args.projectId);
        const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
        if (!projectId || !prompt) {
          return {
            ok: false,
            code: "INVALID_ARGS",
            error: "Both projectId and non-empty prompt are required for project_dispatch_task",
          };
        }
        const jCtx = this.resolveAppJournalContext(ctx);
        const targetProj = this.deps.projectsRepo.getById(projectId);
        const dispatched = await sessionController.dispatchTask({
          projectId,
          prompt,
          sessionId: asOptionalString(args.sessionId),
          title: asOptionalString(args.title),
          agentId: asOptionalString(args.agentId) as AgentProviderId | undefined,
          model: asOptionalString(args.model),
          permissionMode: asOptionalString(args.permissionMode) as PermissionMode | undefined,
          thinkingEffort: asOptionalString(args.thinkingEffort) as ThinkingEffort | undefined,
          activeSkills: asOptionalStringArray(args.activeSkills),
          mode: (asOptionalString(args.mode) as "enqueue" | "steer" | undefined) ?? "enqueue",
          callerSessionId: ctx.callerSessionId ?? undefined,
          callerTurnId: jCtx?.turnId ?? ctx.turnId ?? undefined,
          dispatchDepth: ctx.dispatchDepth,
        });
        studioHandle.emitProjectsChange("updated", projectId);
        if (jCtx) {
          jCtx.journal.recordEntry({
            sessionId: jCtx.sessionId,
            turnId: jCtx.turnId,
            toolName,
            actionKind: "project_dispatch_task",
            reversible: false,
            label: `派发子项目制作「${targetProj?.name ?? projectId}」`,
            targetId: projectId,
            targetName: targetProj?.name ?? projectId,
          });
        }
        return {
          ok: true,
          projectId,
          sessionId: dispatched.session.id,
          action: dispatched.action,
          turnId: dispatched.turnId,
          queuedItem: dispatched.queuedItem,
          session: dispatched.session,
          workspaceUrl: this.buildWorkspaceUrl(projectId),
          ...(await this.waitForTask(sessionController, dispatched.session.id, args, ctx.signal)),
        };
      }
    }
  }

  private async waitForTask(
    sessionController: SessionController,
    sessionId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!args.waitSeconds) return {};
    const settled = await waitUntil(
      () => sessionController.isSessionSettled(sessionId),
      args.waitSeconds,
      signal,
    );
    if (!settled) return { timedOut: true };
    const detail = await sessionController.getSessionDetail(sessionId, { turnLimit: 1 });
    return {
      outcome: detail?.turns?.at(-1) ?? null,
      pendingPermissions: detail?.pendingPermissions ?? [],
    };
  }
}
