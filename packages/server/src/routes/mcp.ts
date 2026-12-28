import { Hono } from "hono";
import type { CutWsRouteHandler } from "../app.js";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { McpRouter } from "../mcp/mcpRouter.js";

export interface McpRoutesDeps {
  mcpRouter: McpRouter;
  projectsRepo: ProjectsRepo;
}

export function createMcpRoutes(deps: McpRoutesDeps): Hono {
  const app = new Hono();
  const { mcpRouter, projectsRepo } = deps;

  app.get("/internal/mcp/:projectId/tools", (c) => {
    const projectId = decodeURIComponent(c.req.param("projectId"));
    const project = projectsRepo.getById(projectId);
    if (!project) {
      return c.json({ ok: false, error: `Project not found: ${projectId}` }, 404);
    }
    return c.json({ tools: mcpRouter.listTools(projectId) }, 200);
  });

  app.post("/internal/mcp/:projectId/invoke", async (c) => {
    const projectId = decodeURIComponent(c.req.param("projectId"));
    const project = projectsRepo.getById(projectId);
    if (!project) {
      return c.json({ ok: false, error: `Project not found: ${projectId}` }, 404);
    }

    const body = (await c.req.json().catch(() => null)) as {
      toolName?: unknown;
      args?: unknown;
    } | null;

    if (!body || typeof body.toolName !== "string" || !body.toolName.trim()) {
      return c.json({ ok: false, error: "toolName must be a non-empty string" }, 400);
    }

    const args =
      body.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};

    const result = await mcpRouter.invoke(projectId, body.toolName, args, c.req.raw.signal);
    return c.json(result, 200);
  });

  app.get("/api/projects/:id/mcp-status", (c) => {
    const projectId = decodeURIComponent(c.req.param("id"));
    const project = projectsRepo.getById(projectId);
    if (!project) {
      return c.json({ error: `Project not found: ${projectId}` }, 404);
    }
    return c.json(mcpRouter.getStatus(projectId));
  });

  return app;
}

export function createStudioMcpWsHandler(deps: McpRoutesDeps): CutWsRouteHandler {
  const { mcpRouter, projectsRepo } = deps;

  return {
    key: "studio-mcp",
    pattern: /^\/ws\/studio-mcp\/([^/]+)$/,
    extractParams: (match) => ({ projectId: decodeURIComponent(match[1] ?? "") }),
    open(ws) {
      const projectId = ws.data.params.projectId;
      const project = projectId ? projectsRepo.getById(projectId) : null;
      if (!project) {
        ws.send(JSON.stringify({ type: "error", message: `Project not found: ${projectId}` }));
        ws.close(1008, "Project not found");
        return;
      }
      mcpRouter.registerClient(projectId, ws);
    },
    message(ws, message) {
      const projectId = ws.data.params.projectId;
      if (!projectId) return;
      mcpRouter.handleClientMessage(projectId, ws, message);
    },
    close(ws) {
      const projectId = ws.data.params.projectId;
      if (!projectId) return;
      mcpRouter.unregisterClient(projectId, ws);
    },
  };
}
