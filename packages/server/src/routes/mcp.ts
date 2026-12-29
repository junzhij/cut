import {
  APP_TOOL_DEFINITIONS,
  LIBRARY_TOOL_DEFINITIONS,
  type AppMcpSnippetResponse,
} from "@cut/shared";
import { Hono } from "hono";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { CutWsRouteHandler } from "../app.js";
import { resolveAuthTokenFile } from "../auth/index.js";
import type { ProjectsRepo } from "../db/projectsRepo.js";
import type { SessionsRepo } from "../db/sessionsRepo.js";
import { AppMcpHandlers } from "../mcp/appMcpHandlers.js";
import type { AppUndoJournalService } from "../mcp/appUndoJournal.js";
import { LibraryMcpHandlers } from "../mcp/libraryMcpHandlers.js";
import type { McpRouter } from "../mcp/mcpRouter.js";
import type { GlobalBrandKitService } from "../media/brandKitService.js";
import type { GlobalLibraryService } from "../media/libraryService.js";
import type { ProjectService } from "../projects/projectService.js";
import type { CutStudioAdapterHandle } from "../projects/studioAdapter.js";
import type { SessionController } from "./sessions.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface McpRoutesDeps {
  mcpRouter: McpRouter;
  projectsRepo: ProjectsRepo;
  sessionsRepo?: SessionsRepo;
  appUndoJournal?: AppUndoJournalService;
  appHandlers?: AppMcpHandlers | null;
  projectService?: ProjectService;
  libraryService?: GlobalLibraryService;
  brandKitService?: GlobalBrandKitService;
  studioHandle?: CutStudioAdapterHandle;
  sessionController?: SessionController;
  getServerOrigin?: () => string | undefined;
  tokenFilePath?: string;
  getAutoReadableTokenFile?: () => string | null;
}

function isExecutableFile(candidate: string | undefined): candidate is string {
  if (!candidate) return false;
  try {
    if (!existsSync(candidate)) return false;
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveBunExecutablePath(): string {
  if (isExecutableFile(process.env.CUT_BUN_PATH)) {
    return process.env.CUT_BUN_PATH;
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const bundledBun = join(resourcesPath, "bin", "bun");
    if (isExecutableFile(bundledBun)) return bundledBun;
  }
  const fromWhich = typeof Bun !== "undefined" ? Bun.which("bun") : null;
  if (fromWhich && isExecutableFile(fromWhich)) return fromWhich;
  const home = homedir();
  for (const candidate of [
    "/opt/homebrew/bin/bun",
    join(home, ".bun", "bin", "bun"),
    join(home, ".local", "bin", "bun"),
    "/usr/local/bin/bun",
    "/usr/bin/bun",
  ]) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return "bun";
}

export function buildAppMcpSnippetResponse(opts: {
  serverUrl: string;
  tokenFilePath: string;
  autoReadableTokenFile?: string | null;
  mcpCliPath?: string;
  bunCommand?: string;
}): AppMcpSnippetResponse {
  const mcpCliPath =
    opts.mcpCliPath ?? resolve(__dirname, "..", "..", "..", "mcp-studio", "dist", "cli.js");
  const bunCmd = opts.bunCommand ?? resolveBunExecutablePath();
  const serverUrl = opts.serverUrl.replace(/\/+$/, "");
  const isLoopback = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(serverUrl);
  const autoFile =
    opts.autoReadableTokenFile !== undefined
      ? opts.autoReadableTokenFile
      : opts.tokenFilePath && existsSync(opts.tokenFilePath)
        ? opts.tokenFilePath
        : null;
  const localAutoAuth = isLoopback && Boolean(autoFile);
  const defaultTokenFile = join(homedir(), ".cut", "auth.token");
  const needsCustomTokenFileEnv =
    Boolean(autoFile) && localAutoAuth && resolve(autoFile!) !== resolve(defaultTokenFile);

  const envBlock: Record<string, string> = localAutoAuth
    ? needsCustomTokenFileEnv
      ? {
          CUT_MCP_SERVER_URL: serverUrl,
          CUT_AUTH_TOKEN_FILE: autoFile!,
        }
      : {
          CUT_MCP_SERVER_URL: serverUrl,
        }
    : {
        CUT_MCP_SERVER_URL: serverUrl,
        CUT_AUTH_TOKEN: "<YOUR_CUT_MASTER_AUTH_TOKEN>",
      };

  const claudeDesktopJson = {
    mcpServers: {
      cut_app: {
        command: bunCmd,
        args: [mcpCliPath, "--scope=app"],
        env: envBlock,
      },
    },
  };

  const claudeCmdToken = bunCmd === "bun" ? "bun" : JSON.stringify(bunCmd);
  const claudeCodeCli = localAutoAuth
    ? needsCustomTokenFileEnv
      ? `claude mcp add cut_app -e CUT_MCP_SERVER_URL=${JSON.stringify(serverUrl)} -e CUT_AUTH_TOKEN_FILE=${JSON.stringify(autoFile!)} -- ${claudeCmdToken} ${JSON.stringify(mcpCliPath)} --scope=app`
      : `claude mcp add cut_app -e CUT_MCP_SERVER_URL=${JSON.stringify(serverUrl)} -- ${claudeCmdToken} ${JSON.stringify(mcpCliPath)} --scope=app`
    : `claude mcp add cut_app -e CUT_MCP_SERVER_URL=${JSON.stringify(serverUrl)} -e CUT_AUTH_TOKEN="<YOUR_CUT_MASTER_AUTH_TOKEN>" -- ${claudeCmdToken} ${JSON.stringify(mcpCliPath)} --scope=app`;

  const codexEnvLines = localAutoAuth
    ? needsCustomTokenFileEnv
      ? `env = { CUT_MCP_SERVER_URL = ${JSON.stringify(serverUrl)}, CUT_AUTH_TOKEN_FILE = ${JSON.stringify(autoFile!)} }`
      : `env = { CUT_MCP_SERVER_URL = ${JSON.stringify(serverUrl)} }`
    : `env = { CUT_MCP_SERVER_URL = ${JSON.stringify(serverUrl)}, CUT_AUTH_TOKEN = "<YOUR_CUT_MASTER_AUTH_TOKEN>" }`;
  const codexToml = [
    "[mcp_servers.cut_app]",
    `command = ${JSON.stringify(bunCmd)}`,
    `args = [${JSON.stringify(mcpCliPath)}, "--scope=app"]`,
    codexEnvLines,
  ].join("\n");

  const antigravityJson = {
    mcpServers: {
      cut_app: {
        command: bunCmd,
        args: [mcpCliPath, "--scope=app"],
        env: envBlock,
      },
    },
  };

  return {
    serverName: "cut_app",
    scope: "app",
    toolCount: APP_TOOL_DEFINITIONS.length,
    mcpCliPath,
    serverUrl,
    tokenFilePath: opts.tokenFilePath,
    localAutoAuth,
    snippets: {
      claudeDesktopJson,
      claudeCodeCli,
      codexToml,
      antigravityJson,
    },
  };
}

export function createMcpRoutes(deps: McpRoutesDeps): Hono {
  const app = new Hono();
  const { mcpRouter, projectsRepo } = deps;
  const appHandlers =
    deps.appHandlers !== undefined
      ? deps.appHandlers
      : deps.libraryService && deps.projectService && deps.brandKitService && deps.studioHandle
        ? new AppMcpHandlers({
            projectsRepo,
            sessionsRepo: deps.sessionsRepo,
            appUndoJournal: deps.appUndoJournal,
            projectService: deps.projectService,
            libraryService: deps.libraryService,
            brandKitService: deps.brandKitService,
            studioHandle: deps.studioHandle,
            sessionController: deps.sessionController,
            getServerOrigin: deps.getServerOrigin,
          })
        : null;
  const libraryHandlers = deps.libraryService ? new LibraryMcpHandlers(deps.libraryService) : null;

  // ── Application-Level `cut_app` MCP internal RPC ──

  app.get("/internal/mcp/app/tools", (c) => {
    return c.json({ tools: APP_TOOL_DEFINITIONS }, 200);
  });

  app.post("/internal/mcp/app/invoke", async (c) => {
    if (!appHandlers) {
      return c.json({ ok: false, error: "Application MCP service is not enabled" }, 503);
    }

    const body = (await c.req.json().catch(() => null)) as {
      toolName?: unknown;
      args?: unknown;
      projectId?: unknown;
      callerSessionId?: unknown;
      turnId?: unknown;
      dispatchDepth?: unknown;
    } | null;

    if (!body || typeof body.toolName !== "string" || !body.toolName.trim()) {
      return c.json({ ok: false, error: "toolName must be a non-empty string" }, 400);
    }

    const args =
      body.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    const projectId =
      typeof body.projectId === "string" && body.projectId.trim()
        ? body.projectId.trim()
        : undefined;
    const callerSessionId =
      typeof body.callerSessionId === "string" && body.callerSessionId.trim()
        ? body.callerSessionId.trim()
        : undefined;
    const turnId =
      typeof body.turnId === "string" && body.turnId.trim() ? body.turnId.trim() : undefined;
    const dispatchDepth =
      typeof body.dispatchDepth === "number" && Number.isFinite(body.dispatchDepth)
        ? Math.max(0, Math.floor(body.dispatchDepth))
        : 0;

    const result = await appHandlers.invoke(body.toolName, args, {
      projectId,
      callerSessionId,
      turnId,
      dispatchDepth,
      signal: c.req.raw.signal,
    });
    return c.json({ origin: "server", result }, 200);
  });

  // ── External `cut_app` MCP Config Snippet Endpoint ──

  app.get("/api/cut/mcp/app-snippet", (c) => {
    const serverUrl = deps.getServerOrigin?.() ?? "http://127.0.0.1:4310";
    const autoReadableTokenFile = deps.getAutoReadableTokenFile
      ? deps.getAutoReadableTokenFile()
      : undefined;
    const tokenFilePath =
      autoReadableTokenFile ?? deps.tokenFilePath ?? resolveAuthTokenFile();
    return c.json(
      buildAppMcpSnippetResponse({
        serverUrl,
        tokenFilePath,
        ...(autoReadableTokenFile !== undefined ? { autoReadableTokenFile } : {}),
      }),
    );
  });

  // ── Backward-compatible `cut_library` (`--scope=library`) MCP internal RPC ──

  app.get("/internal/mcp/library/tools", (c) => {
    return c.json({ tools: LIBRARY_TOOL_DEFINITIONS }, 200);
  });

  app.post("/internal/mcp/library/invoke", async (c) => {
    if (!libraryHandlers) {
      return c.json({ ok: false, error: "Global Library service is not enabled" }, 503);
    }

    const body = (await c.req.json().catch(() => null)) as {
      toolName?: unknown;
      args?: unknown;
      projectId?: unknown;
    } | null;

    if (!body || typeof body.toolName !== "string" || !body.toolName.trim()) {
      return c.json({ ok: false, error: "toolName must be a non-empty string" }, 400);
    }

    const args =
      body.args && typeof body.args === "object" && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    const projectId =
      typeof body.projectId === "string" && body.projectId.trim()
        ? body.projectId.trim()
        : undefined;

    const result = await libraryHandlers.invoke(body.toolName, args, {
      projectId,
      signal: c.req.raw.signal,
    });
    return c.json({ origin: "server", result }, 200);
  });

  // ── Project-scoped `cut_studio` MCP internal RPC ──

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
