import type { Server } from "bun";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MAX_UPLOAD_FILE_BYTES } from "@cut/shared";
import {
  createCutApp,
  type CreateCutAppOptions,
  type CutAppHandle,
  type CutServerContext,
  type CutWsData,
} from "./app.js";

export {
  createCutApp,
  type CreateCutAppOptions,
  type CutAppHandle,
  type CutServerContext,
  type CutWsData,
  type CutWsRouteHandler,
} from "./app.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** One 512 MiB file plus the rest of its form. */
export const MAX_REQUEST_BODY_SIZE = MAX_UPLOAD_FILE_BYTES + 1024 * 1024;

export interface StartCutServerOptions extends Omit<CreateCutAppOptions, "getPort"> {
  host?: string;
  port?: number;
}

export interface CutRunningServer {
  server: Server<CutWsData>;
  appHandle: CutAppHandle;
  port: number;
  host: string;
  origin: string;
  stop: () => Promise<void>;
}

async function loadOptionalMilestone2Hooks(
  app: CutAppHandle["app"],
  ctx: CutServerContext,
): Promise<(() => Promise<void>) | undefined> {
  // Allows Milestone 2 modules to auto-register when present on disk without modifying Milestone 1 files.
  const pluginCandidates = [
    join(__dirname, "routes", "milestone2.ts"),
    join(__dirname, "routes", "sessions.ts"),
    join(__dirname, "routes", "mcp.ts"),
  ];
  const cleanups: Array<() => void | Promise<void>> = [];

  for (const candidate of pluginCandidates) {
    if (!existsSync(candidate)) continue;
    try {
      const mod = (await import(pathToFileURL(candidate).href)) as Record<string, unknown>;
      if (typeof mod.registerWithCutServer === "function") {
        const cleanup = await (
          mod.registerWithCutServer as (app: CutAppHandle["app"], ctx: CutServerContext) => unknown
        )(app, ctx);
        if (typeof cleanup === "function") {
          cleanups.push(cleanup as () => void | Promise<void>);
        }
      }
    } catch (err) {
      console.warn(`[cut] Failed to load optional module ${candidate}:`, err);
    }
  }

  if (cleanups.length === 0) return undefined;
  return async () => {
    await Promise.allSettled(cleanups.map((fn) => fn()));
  };
}

export async function startCutServer(options: StartCutServerOptions = {}): Promise<CutRunningServer> {
  const host = options.host ?? options.bindHost ?? process.env.CUT_HOST ?? "127.0.0.1";
  const requestedPort =
    options.port ?? (process.env.CUT_PORT ? Number(process.env.CUT_PORT) : 4310);

  let activePort = requestedPort;
  let extraCleanup: (() => Promise<void>) | undefined;

  const appHandle = await createCutApp({
    ...options,
    bindHost: host,
    getPort: () => activePort,
    mountExtraRoutes: async (app, ctx) => {
      if (options.mountExtraRoutes) {
        await options.mountExtraRoutes(app, ctx);
      } else {
        extraCleanup = await loadOptionalMilestone2Hooks(app, ctx);
      }
    },
    onShutdown: async (ctx) => {
      await extraCleanup?.();
      await options.onShutdown?.(ctx);
    },
  });

  const server = Bun.serve<CutWsData>({
    hostname: host,
    port: requestedPort,
    maxRequestBodySize: MAX_REQUEST_BODY_SIZE,
    idleTimeout: 255,
    fetch(req, srv) {
      // Allow long-lived Approval-mode MCP tool calls (up to rehearsalTimeoutMs) without hitting Bun's 255s idle timeout cap
      try {
        if (new URL(req.url).pathname.startsWith("/internal/mcp/")) {
          srv.timeout(req, 0);
        }
      } catch {
        // ignore malformed URLs
      }
      return appHandle.handleFetch(req, srv);
    },
    websocket: appHandle.websocket,
  });

  activePort = server.port ?? requestedPort;
  const originHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const origin = `http://${originHost}:${activePort}`;

  return {
    server,
    appHandle,
    port: activePort,
    host,
    origin,
    stop: async () => {
      server.stop(true);
      await appHandle.shutdown();
    },
  };
}

if (import.meta.main) {
  const running = await startCutServer();
  const { tokenStore } = running.appHandle.context;
  console.log(`[cut] Server listening at ${running.origin}`);
  if (tokenStore.tokenGeneratedOnBoot) {
    console.log(`[cut] Generated auth token (saved to ${tokenStore.tokenFileHint}):`);
    console.log(`[cut]   ${tokenStore.masterToken}`);
  } else {
    console.log(`[cut] Auth token source: ${tokenStore.tokenFileHint}`);
  }

  const handleSignal = () => {
    void running.stop().finally(() => process.exit(0));
  };
  process.on("SIGINT", handleSignal);
  process.on("SIGTERM", handleSignal);
}
