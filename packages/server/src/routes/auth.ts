import { CUT_VERSION, type AuthStatusResponse, type LocalToolsStatus, type LoginRequest } from "@cut/shared";
import { findFfBinary } from "@cut/parsers/ff-binaries";
import { Hono } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import {
  AUTH_COOKIE_NAME,
  AUTH_SESSION_TTL_MS,
  isRequestAuthenticated,
  isRequestHttps,
  type TokenStore,
} from "../auth/index.js";
import { resolveChromiumExecutablePath } from "../projects/studioAdapter.js";

export function probeLocalTools(): LocalToolsStatus {
  const ffmpeg = Boolean(findFfBinary("ffmpeg", { configuredMustExist: true }) ?? Bun.which("ffmpeg"));
  const ffprobe = Boolean(findFfBinary("ffprobe", { configuredMustExist: true }) ?? Bun.which("ffprobe"));
  const chromium = Boolean(resolveChromiumExecutablePath());
  const git = Boolean(Bun.which("git"));
  return { ffmpeg, ffprobe, chromium, git };
}

export interface AuthRoutesOptions {
  tokenStore: TokenStore;
  getBindHost: () => string;
  getPort: () => number;
  version?: string;
}

export function createAuthRoutes(opts: AuthRoutesOptions): Hono {
  const app = new Hono();
  const version = opts.version ?? CUT_VERSION;

  app.get("/api/health", (c) => {
    return c.json({ ok: true, version });
  });

  app.get("/api/auth/status", (c) => {
    const authenticated = isRequestAuthenticated(c, opts.tokenStore);
    const body: AuthStatusResponse = {
      authenticated,
      host: opts.getBindHost(),
      port: opts.getPort(),
      version,
      tokenFileHint: opts.tokenStore.tokenFileHint,
      environment: probeLocalTools(),
    };
    return c.json(body, 200, { "Cache-Control": "no-store" });
  });

  app.post("/api/auth/login", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Partial<LoginRequest> | null;
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    if (!token || !opts.tokenStore.verifyMasterToken(token)) {
      return c.json({ ok: false, error: "Invalid authentication token" }, 401);
    }

    const session = opts.tokenStore.createSession();
    const secure = isRequestHttps(c.req.raw);
    setCookie(c, AUTH_COOKIE_NAME, session.id, {
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
      secure,
      maxAge: Math.floor(AUTH_SESSION_TTL_MS / 1000),
    });
    return c.json({ ok: true }, 200, { "Cache-Control": "no-store" });
  });

  app.post("/api/auth/logout", (c) => {
    const cookieHeader = c.req.header("cookie");
    if (cookieHeader) {
      for (const part of cookieHeader.split(";")) {
        const idx = part.indexOf("=");
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === AUTH_COOKIE_NAME) {
          opts.tokenStore.deleteSession(part.slice(idx + 1).trim());
        }
      }
    }
    deleteCookie(c, AUTH_COOKIE_NAME, { path: "/" });
    return c.json({ ok: true });
  });

  app.post("/api/auth/ws-ticket", (c) => {
    if (!isRequestAuthenticated(c, opts.tokenStore)) {
      return c.json({ error: "Authentication required" }, 401);
    }
    const ticket = opts.tokenStore.issueWsTicket();
    return c.json(ticket, 200, { "Cache-Control": "no-store" });
  });

  return app;
}
