import type { AgentOrchestratorOptions } from "@cut/agent-bridge";
import type { Hono } from "hono";
import type { CutServerContext } from "../app.js";
import { AppMcpHandlers } from "../mcp/appMcpHandlers.js";
import { AppUndoJournalService } from "../mcp/appUndoJournal.js";
import { ArtifactCacheManager } from "../mcp/artifactCache.js";
import { HeadlessStudioExecutor } from "../mcp/headlessStudioExecutor.js";
import { McpRouter } from "../mcp/mcpRouter.js";
import { MediaAnalysisToolsService } from "../mcp/mediaAnalysisTools.js";
import { PerceptionPagePool } from "../mcp/perceptionPagePool.js";
import { PerceptionToolsService } from "../mcp/perceptionTools.js";
import { WorkflowToolsService } from "../mcp/workflowTools.js";
import { createMcpRoutes, createStudioMcpWsHandler } from "./mcp.js";
import { createSessionController, type SessionController } from "./sessions.js";

export interface MountMilestone2Options {
  mcpBrowserTimeoutMs?: number;
  orchestratorOptions?: Partial<AgentOrchestratorOptions>;
}

export interface Milestone2Handle {
  headlessExecutor: HeadlessStudioExecutor;
  mcpRouter: McpRouter;
  pagePool: PerceptionPagePool;
  artifactCache: ArtifactCacheManager;
  appUndoJournal: AppUndoJournalService;
  appHandlers: AppMcpHandlers;
  sessionController: SessionController;
  cleanup: () => Promise<void>;
}

export function mountMilestone2Routes(
  app: Hono,
  ctx: CutServerContext,
  options: MountMilestone2Options = {},
): Milestone2Handle {
  const headlessExecutor = new HeadlessStudioExecutor({
    projectsRepo: ctx.projectsRepo,
    studioHandle: ctx.studioHandle,
    tokenStore: ctx.tokenStore,
    getServerOrigin: ctx.getServerOrigin,
  });

  const mcpRouter = new McpRouter({
    headlessExecutor,
    browserTimeoutMs: options.mcpBrowserTimeoutMs,
    rehearsalModeStore: {
      get: () => ctx.settingsRepo.getRehearsalMode(),
      set: (mode) => ctx.settingsRepo.setRehearsalMode(mode),
    },
  });

  const artifactCache = new ArtifactCacheManager();
  const pagePool = new PerceptionPagePool({
    studioHandle: ctx.studioHandle,
    getServerOrigin: ctx.getServerOrigin,
  });

  const perceptionTools = new PerceptionToolsService({
    projectsRepo: ctx.projectsRepo,
    studioHandle: ctx.studioHandle,
    pagePool,
    artifactCache,
    mcpRouter,
    getHeadlessPlayhead: (projectId) => headlessExecutor.getPlayhead(projectId),
  });

  const mediaAnalysisTools = new MediaAnalysisToolsService({
    projectsRepo: ctx.projectsRepo,
    artifactCache,
    libraryRepo: ctx.libraryRepo,
    mcpRouter,
  });

  const workflowTools = new WorkflowToolsService({
    projectsRepo: ctx.projectsRepo,
    studioHandle: ctx.studioHandle,
    mcpRouter,
  });

  headlessExecutor.setServerToolDelegate(async (projectId, toolName, args, signal) => {
    switch (toolName) {
      case "studio_frames":
        return perceptionTools.studioFrames(projectId, args, signal);
      case "studio_contact_sheet":
        return perceptionTools.studioContactSheet(projectId, args, signal);
      case "studio_frame":
        return perceptionTools.studioFrameCompat(projectId, args, signal);
      case "studio_diagnose":
        return perceptionTools.studioDiagnose(projectId, args, signal);
      case "studio_layout_snapshot":
        return perceptionTools.studioLayoutSnapshot(projectId, args, signal);
      case "studio_render_preview":
        return mediaAnalysisTools.studioRenderPreview(projectId, args, signal);
      case "studio_media_info":
        return mediaAnalysisTools.studioMediaInfo(projectId, args, signal);
      case "studio_audio_markers":
        return mediaAnalysisTools.studioAudioMarkers(projectId, args, signal);
      case "studio_timeline_markers":
        return workflowTools.studioTimelineMarkers(projectId, args, signal);
      case "studio_export":
        return workflowTools.studioExport(projectId, args, signal);
      default:
        return {
          ok: false,
          kind: "invalid",
          error: `Unsupported server-authoritative tool: ${toolName}`,
        };
    }
  });

  const appUndoJournal = new AppUndoJournalService({
    db: ctx.db,
    sessionsRepo: ctx.sessionsRepo,
    projectsRepo: ctx.projectsRepo,
    projectService: ctx.projectService,
    libraryService: ctx.globalLibraryService,
    brandKitService: ctx.globalBrandKitService,
    studioHandle: ctx.studioHandle,
  });

  const sessionController = createSessionController({
    ctx,
    mcpRouter,
    headlessExecutor,
    appUndoJournal,
    orchestratorOptions: options.orchestratorOptions,
  });

  const appHandlers = new AppMcpHandlers({
    projectsRepo: ctx.projectsRepo,
    sessionsRepo: ctx.sessionsRepo,
    appUndoJournal,
    projectService: ctx.projectService,
    libraryService: ctx.globalLibraryService,
    brandKitService: ctx.globalBrandKitService,
    templateMarket: ctx.templateMarket,
    studioHandle: ctx.studioHandle,
    sessionController,
    getServerOrigin: ctx.getServerOrigin,
  });
  sessionController.setAppMcpHandlers(appHandlers);

  app.route(
    "/",
    createMcpRoutes({
      mcpRouter,
      projectsRepo: ctx.projectsRepo,
      sessionsRepo: ctx.sessionsRepo,
      appUndoJournal,
      appHandlers,
      projectService: ctx.projectService,
      libraryService: ctx.globalLibraryService,
      brandKitService: ctx.globalBrandKitService,
      studioHandle: ctx.studioHandle,
      sessionController,
      getServerOrigin: ctx.getServerOrigin,
      tokenFilePath: ctx.tokenStore.resolvedTokenFilePath,
      getAutoReadableTokenFile: () => ctx.tokenStore.getAutoReadableTokenFile(),
    }),
  );
  app.route("/", sessionController.app);

  ctx.registerWsHandler(
    createStudioMcpWsHandler({
      mcpRouter,
      projectsRepo: ctx.projectsRepo,
    }),
  );
  ctx.registerWsHandler(sessionController.wsHandler);

  const cleanup = async () => {
    await sessionController.shutdown();
    mcpRouter.shutdown();
    await pagePool.shutdown();
  };

  return {
    headlessExecutor,
    mcpRouter,
    pagePool,
    artifactCache,
    appUndoJournal,
    appHandlers,
    sessionController,
    cleanup,
  };
}

export function registerWithCutServer(app: Hono, ctx: CutServerContext): () => Promise<void> {
  const handle = mountMilestone2Routes(app, ctx);
  return handle.cleanup;
}
