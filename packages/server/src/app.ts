import type { Database } from "bun:sqlite";
import type { ServerWebSocket } from "bun";
import { getMimeType, type StudioApiAdapter } from "@cut/studio-server";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthMiddleware,
  isWebSocketRequestAuthenticated,
  seedAllowedHosts,
  TokenStore,
} from "./auth/index.js";
import {
  LibraryRepo,
  openDatabase,
  PendingEditsRepo,
  ProjectsRepo,
  SessionsRepo,
  SettingsRepo,
} from "./db/index.js";
import { ShadowGitService } from "./git/index.js";
import { ensureAppAgentWorkspace } from "./mcp/appAgentWorkspace.js";
import {
  GlobalBrandKitService,
  GlobalLibraryService,
  importLibraryFileAsReference,
} from "./media/index.js";
import {
  createCutStudioAdapter,
  ProjectService,
  SkillsService,
  type CutStudioAdapterHandle,
} from "./projects/index.js";
import { PtyService, type PtySessionHandle } from "./pty/index.js";
import { createAuthRoutes } from "./routes/auth.js";
import { createFsRoutes } from "./routes/fs.js";
import { createLibraryRoutes } from "./routes/library.js";
import { createMediaRoutes } from "./routes/media.js";
import { createProjectRoutes } from "./routes/projects.js";
import { createSettingsRoutes } from "./routes/settings.js";
import { createStudioRoutes } from "./routes/studio.js";
import { createTemplateMarketRoutes } from "./routes/templateMarket.js";
import {
  TemplateMarketService,
  type TemplateMarketOptions,
} from "./templates/templateMarketService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface CutWsData {
  routeKey: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  state?: Record<string, unknown>;
}

export interface CutWsRouteHandler {
  key: string;
  pattern: RegExp;
  extractParams?: (match: RegExpMatchArray) => Record<string, string>;
  open?: (ws: ServerWebSocket<CutWsData>, ctx: CutServerContext) => void | Promise<void>;
  message?: (
    ws: ServerWebSocket<CutWsData>,
    message: string | Buffer,
    ctx: CutServerContext,
  ) => void | Promise<void>;
  close?: (
    ws: ServerWebSocket<CutWsData>,
    code: number,
    reason: string,
    ctx: CutServerContext,
  ) => void | Promise<void>;
}

export interface CutServerContext {
  db: Database;
  projectsRepo: ProjectsRepo;
  sessionsRepo: SessionsRepo;
  pendingEditsRepo: PendingEditsRepo;
  settingsRepo: SettingsRepo;
  libraryRepo: LibraryRepo;
  tokenStore: TokenStore;
  skillsService: SkillsService;
  shadowGit: ShadowGitService;
  globalBrandKitService: GlobalBrandKitService;
  globalLibraryService: GlobalLibraryService;
  projectService: ProjectService;
  appAgentDir: string;
  templateMarket: TemplateMarketService;
  studioHandle: CutStudioAdapterHandle;
  studioAdapter: StudioApiAdapter;
  emitSseFileChange: (projectId: string, relPath?: string) => void;
  ptyService: PtyService;
  allowedHosts: string[];
  getBindHost: () => string;
  getPort: () => number;
  getServerOrigin: () => string | undefined;
  wsHandlers: CutWsRouteHandler[];
  registerWsHandler: (handler: CutWsRouteHandler) => void;
}

export interface CreateCutAppOptions {
  dbPath?: string;
  authToken?: string;
  tokenFilePath?: string;
  internalMcpSecret?: string;
  settingsKeyFile?: string;
  projectsDir?: string;
  snapshotsDir?: string;
  skillsDir?: string;
  brandKitsDir?: string;
  libraryDir?: string;
  templateMarket?: TemplateMarketOptions;
  appAgentDir?: string;
  historyRoot?: string;
  webDistDir?: string;
  extraAllowedHosts?: string[];
  bindHost?: string;
  getPort?: () => number;
  mountExtraRoutes?: (app: Hono, ctx: CutServerContext) => void | Promise<void>;
  wsHandlers?: CutWsRouteHandler[];
  onShutdown?: (ctx: CutServerContext) => void | Promise<void>;
}

export interface CutAppHandle {
  app: Hono;
  context: CutServerContext;
  handleFetch: (req: Request, server?: { upgrade: (req: Request, opts: { data: CutWsData }) => boolean }) => Promise<Response | undefined> | Response | undefined;
  websocket: {
    open: (ws: ServerWebSocket<CutWsData>) => void;
    message: (ws: ServerWebSocket<CutWsData>, message: string | Buffer) => void;
    close: (ws: ServerWebSocket<CutWsData>, code: number, reason: string) => void;
  };
  shutdown: () => Promise<void>;
}

function resolveWebDistDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_WEB_DIST_DIR) return resolve(process.env.CUT_WEB_DIST_DIR);
  return resolve(__dirname, "..", "..", "web", "dist");
}

function createTerminalWsHandler(): CutWsRouteHandler {
  const ptyByWs = new WeakMap<ServerWebSocket<CutWsData>, PtySessionHandle>();

  return {
    key: "terminal",
    pattern: /^\/ws\/terminal\/([^/]+)$/,
    extractParams: (match) => ({ projectId: decodeURIComponent(match[1] ?? "") }),
    open(ws, ctx) {
      const projectId = ws.data.params.projectId;
      const project = projectId ? ctx.projectsRepo.getById(projectId) : null;
      if (!project || !existsSync(project.dir)) {
        ws.send(JSON.stringify({ type: "error", message: `Project not found: ${projectId}` }));
        ws.close(1008, "Project not found");
        return;
      }
      const colsRaw = Number(ws.data.query.get("cols"));
      const rowsRaw = Number(ws.data.query.get("rows"));
      const session = ctx.ptyService.openSession({
        id: randomUUID(),
        cwd: project.dir,
        cols: Number.isFinite(colsRaw) && colsRaw > 0 ? colsRaw : undefined,
        rows: Number.isFinite(rowsRaw) && rowsRaw > 0 ? rowsRaw : undefined,
        env: ctx.settingsRepo.getDecryptedEnvOverrides(),
        sink: {
          send: (data) => ws.send(data),
          close: (code, reason) => ws.close(code, reason),
        },
      });
      ptyByWs.set(ws, session);
    },
    message(ws, msg) {
      const session = ptyByWs.get(ws);
      session?.handleClientMessage(msg);
    },
    close(ws) {
      const session = ptyByWs.get(ws);
      if (session) {
        ptyByWs.delete(ws);
        void session.close();
      }
    },
  };
}

export async function createCutApp(options: CreateCutAppOptions = {}): Promise<CutAppHandle> {
  const db = openDatabase(options.dbPath);
  const projectsRepo = new ProjectsRepo(db);
  const sessionsRepo = new SessionsRepo(db);
  const pendingEditsRepo = new PendingEditsRepo(db);
  const settingsRepo = new SettingsRepo(db, options.settingsKeyFile);
  const libraryRepo = new LibraryRepo(db);

  const tokenStore = new TokenStore(db, {
    authToken: options.authToken,
    tokenFilePath: options.tokenFilePath,
    internalMcpSecret: options.internalMcpSecret,
  });

  const skillsService = new SkillsService(options.skillsDir);
  const appAgentDir = ensureAppAgentWorkspace({
    appAgentDir: options.appAgentDir,
    dbPath: options.dbPath,
    skillsService,
  });
  const shadowGit = new ShadowGitService({ snapshotsDir: options.snapshotsDir });
  const globalBrandKitService = new GlobalBrandKitService(options.brandKitsDir);
  const projectService = new ProjectService(
    projectsRepo,
    skillsService,
    shadowGit,
    options.projectsDir,
    globalBrandKitService,
  );
  const ptyService = new PtyService();

  const bindHost = options.bindHost ?? process.env.CUT_HOST ?? "127.0.0.1";
  const getBindHost = () => bindHost;
  const getPort = options.getPort ?? (() => Number(process.env.CUT_PORT || 4310));
  const getServerOrigin = () => {
    const port = getPort();
    if (!port || port <= 0) return undefined;
    const hostForLoopback = bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost;
    return `http://${hostForLoopback}:${port}`;
  };

  const templateMarket = new TemplateMarketService(options.templateMarket);
  const studioHandle = createCutStudioAdapter({
    projectsRepo,
    templateMarket,
    getServerOrigin,
    historyRoot: options.historyRoot,
  });

  const globalLibraryService = new GlobalLibraryService({
    libraryDir: options.libraryDir,
    libraryRepo,
    projectsRepo,
    projectService,
    onProjectFileMutated: (id, dir, relPath) => {
      studioHandle.invalidateProjectSignature(dir);
      studioHandle.emitFileChange(id, relPath);
    },
  });
  globalLibraryService.setReferenceImporter(async (opts) => {
    const imported = await importLibraryFileAsReference(opts);
    studioHandle.emitReferencesChange(opts.projectId, "updated");
    return imported;
  });

  shadowGit.setOnRollback((projectId, projectDir) => {
    studioHandle.invalidateProjectSignature(projectDir);
    studioHandle.emitFileChange(projectId, ".");
  });

  const allowedHosts = seedAllowedHosts(options.extraAllowedHosts);

  const wsHandlers: CutWsRouteHandler[] = [
    createTerminalWsHandler(),
    ...(options.wsHandlers ?? []),
  ];

  const context: CutServerContext = {
    db,
    projectsRepo,
    sessionsRepo,
    pendingEditsRepo,
    settingsRepo,
    libraryRepo,
    tokenStore,
    skillsService,
    shadowGit,
    globalBrandKitService,
    globalLibraryService,
    projectService,
    appAgentDir,
    templateMarket,
    studioHandle,
    studioAdapter: studioHandle.adapter,
    emitSseFileChange: studioHandle.emitFileChange,
    ptyService,
    allowedHosts,
    getBindHost,
    getPort,
    getServerOrigin,
    wsHandlers,
    registerWsHandler: (handler) => {
      const idx = wsHandlers.findIndex((h) => h.key === handler.key);
      if (idx >= 0) wsHandlers[idx] = handler;
      else wsHandlers.push(handler);
    },
  };

  const app = new Hono();

  // Auth middleware (exempts public endpoints, static frontend, opaque-origin preview paths, and enforces internal MCP secret)
  app.use("*", createAuthMiddleware(tokenStore, allowedHosts));

  // Lets the desktop app log the JavaScript a frozen page is running
  app.use("*", async (c, next) => {
    await next();
    if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
      c.header("Document-Policy", "include-js-call-stacks-in-crash-reports");
    }
  });

  // Core Cut routes
  app.route("/", createAuthRoutes({ tokenStore, getBindHost, getPort }));
  app.route(
    "/",
    createProjectRoutes({
      projectService,
      skillsService,
      pendingEditsRepo,
      onProjectCreated: (id, dir, reason = "created") => {
        studioHandle.ensureProjectWatched(id, dir);
        studioHandle.emitProjectsChange(reason, id);
      },
      onProjectUpdated: (id, indexHtmlChanged) => {
        const project = indexHtmlChanged ? projectsRepo.getById(id) : null;
        if (project) {
          studioHandle.invalidateProjectSignature(project.dir);
          studioHandle.emitFileChange(id, "index.html");
        }
        studioHandle.emitProjectsChange("updated", id);
      },
      onProjectDeleted: (id, dir) => {
        studioHandle.unwatchProject(dir);
        studioHandle.emitProjectsChange("deleted", id);
      },
      onReferencesMutated: (id, reason) => studioHandle.emitReferencesChange(id, reason),
    }),
  );
  app.route("/", createFsRoutes());
  app.route(
    "/",
    createLibraryRoutes({
      libraryService: globalLibraryService,
      getServerOrigin,
    }),
  );
  app.route("/", createTemplateMarketRoutes(templateMarket));
  app.route(
    "/",
    createMediaRoutes({
      projectService,
      settingsRepo,
      globalBrandKitService,
      libraryRepo,
      shadowGit,
      onProjectFileMutated: (id, dir, relPath) => {
        studioHandle.invalidateProjectSignature(dir);
        studioHandle.emitFileChange(id, relPath);
      },
      onReferencesMutated: (id, reason) => studioHandle.emitReferencesChange(id, reason),
    }),
  );
  app.route("/", createSettingsRoutes(settingsRepo));

  // Hook for Milestone 2 routes (sessions, mcp, internal mcp RPC)
  if (options.mountExtraRoutes) {
    await options.mountExtraRoutes(app, context);
  }

  // HyperFrames Studio routes + /api/* fallback
  app.route("/", createStudioRoutes({ studioHandle, allowedHosts, libraryService: globalLibraryService }));

  // Built frontend static serving + SPA fallback
  const webDistDir = resolveWebDistDir(options.webDistDir);
  app.get("*", (c) => {
    const reqPath = c.req.path;
    if (
      reqPath.startsWith("/api/") ||
      reqPath.startsWith("/ws/") ||
      reqPath.startsWith("/internal/")
    ) {
      return c.json({ error: "Not found" }, 404);
    }

    if (!existsSync(webDistDir)) {
      return c.text("Cut server running (web frontend not built yet)", 404);
    }

    const realDist = realpathSync(webDistDir);
    const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const candidate = resolve(realDist, rel);
    if (candidate.startsWith(realDist + sep) && existsSync(candidate)) {
      try {
        const realFile = realpathSync(candidate);
        if (realFile.startsWith(realDist + sep) && statSync(realFile).isFile()) {
          const isImmutable = reqPath.startsWith("/assets/");
          return new Response(new Uint8Array(readFileSync(realFile)), {
            status: 200,
            headers: {
              "Content-Type": getMimeType(realFile),
              "Cache-Control": isImmutable ? "public, max-age=31536000, immutable" : "no-cache",
            },
          });
        }
      } catch {
        // fall through to SPA index.html
      }
    }

    const indexPath = join(realDist, "index.html");
    if (!existsSync(indexPath)) {
      return c.text("Not found", 404);
    }
    return new Response(new Uint8Array(readFileSync(indexPath)), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  });

  const handlerMap = () => {
    const map = new Map<string, CutWsRouteHandler>();
    for (const h of wsHandlers) map.set(h.key, h);
    return map;
  };

  const handleFetch = (
    req: Request,
    server?: { upgrade: (req: Request, opts: { data: CutWsData }) => boolean },
  ) => {
    const url = new URL(req.url);
    if ((url.pathname.startsWith("/ws/") || url.pathname.startsWith("/api/cut/ws/")) && server) {
      if (!isWebSocketRequestAuthenticated(req, url, tokenStore)) {
        return new Response(JSON.stringify({ error: "Unauthorized WebSocket connection" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      for (const handler of wsHandlers) {
        const match = handler.pattern.exec(url.pathname);
        if (!match) continue;
        const params = handler.extractParams ? handler.extractParams(match) : {};
        const upgraded = server.upgrade(req, {
          data: {
            routeKey: handler.key,
            path: url.pathname,
            params,
            query: url.searchParams,
          },
        });
        if (upgraded) return undefined;
        return new Response("WebSocket upgrade failed", { status: 400 });
      }
      return new Response(JSON.stringify({ error: "WebSocket route not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return app.fetch(req);
  };

  const websocket = {
    open(ws: ServerWebSocket<CutWsData>) {
      const handler = handlerMap().get(ws.data.routeKey);
      void Promise.resolve(handler?.open?.(ws, context)).catch((err) => {
        console.error("[cut] WS open error:", err);
      });
    },
    message(ws: ServerWebSocket<CutWsData>, message: string | Buffer) {
      const handler = handlerMap().get(ws.data.routeKey);
      void Promise.resolve(handler?.message?.(ws, message, context)).catch((err) => {
        console.error("[cut] WS message error:", err);
      });
    },
    close(ws: ServerWebSocket<CutWsData>, code: number, reason: string) {
      const handler = handlerMap().get(ws.data.routeKey);
      void Promise.resolve(handler?.close?.(ws, code, reason, context)).catch((err) => {
        console.error("[cut] WS close error:", err);
      });
    },
  };

  const shutdown = async () => {
    if (options.onShutdown) {
      await options.onShutdown(context);
    }
    await ptyService.closeAll();
    await studioHandle.shutdown();
    db.close();
  };

  return {
    app,
    context,
    handleFetch,
    websocket,
    shutdown,
  };
}
