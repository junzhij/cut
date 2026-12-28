import type { AgentOrchestratorOptions } from "@cut/agent-bridge";
import type { Hono } from "hono";
import type { CutServerContext } from "../app.js";
import { HeadlessStudioExecutor } from "../mcp/headlessStudioExecutor.js";
import { McpRouter } from "../mcp/mcpRouter.js";
import { createMcpRoutes, createStudioMcpWsHandler } from "./mcp.js";
import { createSessionController, type SessionController } from "./sessions.js";

export interface MountMilestone2Options {
  mcpBrowserTimeoutMs?: number;
  orchestratorOptions?: Partial<AgentOrchestratorOptions>;
}

export interface Milestone2Handle {
  headlessExecutor: HeadlessStudioExecutor;
  mcpRouter: McpRouter;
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
  });

  const sessionController = createSessionController({
    ctx,
    mcpRouter,
    headlessExecutor,
    orchestratorOptions: options.orchestratorOptions,
  });

  app.route(
    "/",
    createMcpRoutes({
      mcpRouter,
      projectsRepo: ctx.projectsRepo,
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
  };

  return {
    headlessExecutor,
    mcpRouter,
    sessionController,
    cleanup,
  };
}

export function registerWithCutServer(app: Hono, ctx: CutServerContext): () => Promise<void> {
  const handle = mountMilestone2Routes(app, ctx);
  return handle.cleanup;
}
