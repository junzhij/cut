import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { AUTH_COOKIE_NAME, type TokenStore } from "./tokenStore.js";

const FRAME_TOKEN_PREVIEW_PATH = /^\/api\/projects\/[^/]+\/preview\/~[\w-]{43}(\/|$)/;

const EXEMPT_EXACT_PATHS = new Set([
  "/api/auth/status",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/health",
  "/api/runtime.js",
  "/",
  "/index.html",
  "/favicon.svg",
  "/favicon.ico",
]);

const EXEMPT_PREFIXES = ["/api/vendor/", "/assets/", "/icons/"];

const NON_CROSS_SITE_FETCH_SITES = new Set(["same-origin", "none"]);
const MAX_ALLOWED_HOSTS = 64;

export function isAuthExemptPath(path: string, method = "GET"): boolean {
  if (EXEMPT_EXACT_PATHS.has(path)) return true;
  if (EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if ((method === "GET" || method === "HEAD") && FRAME_TOKEN_PREVIEW_PATH.test(path)) return true;
  // Non-API/non-WS/non-internal paths serve static frontend / SPA routes
  if (
    (method === "GET" || method === "HEAD") &&
    !path.startsWith("/api/") &&
    !path.startsWith("/ws/") &&
    !path.startsWith("/internal/")
  ) {
    return true;
  }
  return false;
}

export function extractBearerToken(authHeader: string | undefined | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() ?? null;
}

export function parseCookieHeader(cookieHeader: string | undefined | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const val = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function isRequestHttps(req: Request): boolean {
  const xfProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (xfProto === "https") return true;
  if (xfProto === "http") return false;
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeHostname(hostHeader: string | undefined | null): string | null {
  if (!hostHeader) return null;
  const first = hostHeader.split(",")[0]?.trim();
  if (!first) return null;
  const bracketed = /^\[([^\]]+)\]/.exec(first);
  const name = (bracketed ? bracketed[1] : first.split(":")[0])?.trim().toLowerCase() ?? "";
  if (!name || /[\s/\\]/.test(name)) return null;
  return name;
}

export function seedAllowedHosts(extraHosts: readonly string[] = []): string[] {
  const set = new Set<string>(["127.0.0.1", "localhost", "::1"]);
  const addCsv = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(",")) {
      const norm = normalizeHostname(part);
      if (norm) set.add(norm);
    }
  };
  addCsv(process.env.CUT_ALLOWED_HOSTS);
  addCsv(process.env.HYPERFRAMES_PREVIEW_ALLOWED_HOSTS);
  for (const h of extraHosts) {
    const norm = normalizeHostname(h);
    if (norm) set.add(norm);
  }
  return [...set];
}

export function maybeRecordAllowedHost(req: Request, allowedHosts: string[]): void {
  const fetchSite = req.headers.get("sec-fetch-site");
  if (fetchSite !== null && !NON_CROSS_SITE_FETCH_SITES.has(fetchSite)) {
    return;
  }
  const candidates = [req.headers.get("x-forwarded-host"), req.headers.get("host")];
  for (const raw of candidates) {
    const norm = normalizeHostname(raw);
    if (norm && !allowedHosts.includes(norm) && allowedHosts.length < MAX_ALLOWED_HOSTS) {
      allowedHosts.push(norm);
    }
  }
}

export function isRequestAuthenticated(c: Context, tokenStore: TokenStore): boolean {
  const bearer = extractBearerToken(c.req.header("authorization"));
  if (bearer && tokenStore.verifyMasterToken(bearer)) {
    return true;
  }
  const sessionCookie = getCookie(c, AUTH_COOKIE_NAME);
  if (sessionCookie && tokenStore.verifySessionId(sessionCookie)) {
    return true;
  }
  return false;
}

export function isWebSocketRequestAuthenticated(req: Request, url: URL, tokenStore: TokenStore): boolean {
  const ticket = url.searchParams.get("ticket");
  if (ticket && tokenStore.redeemWsTicket(ticket)) {
    return true;
  }
  const bearer = extractBearerToken(req.headers.get("authorization"));
  if (bearer && tokenStore.verifyMasterToken(bearer)) {
    return true;
  }
  const cookie = parseCookieHeader(req.headers.get("cookie"), AUTH_COOKIE_NAME);
  if (cookie && tokenStore.verifySessionId(cookie)) {
    return true;
  }
  return false;
}

export function createAuthMiddleware(tokenStore: TokenStore, allowedHosts: string[]) {
  return async function authMiddleware(c: Context, next: Next) {
    const path = c.req.path;

    // Internal MCP RPC accepts either ephemeral X-Cut-Mcp-Secret (in-session agents)
    // or persistent Authorization: Bearer <masterToken> (external CLI/IDE MCP clients across server restarts)
    if (path.startsWith("/internal/")) {
      const secret = c.req.header("x-cut-mcp-secret");
      const bearer = extractBearerToken(c.req.header("authorization"));
      const validSecret = tokenStore.verifyInternalMcpSecret(secret);
      const validBearer = Boolean(bearer && tokenStore.verifyMasterToken(bearer));
      if (!validSecret && !validBearer) {
        return c.json({ error: "Unauthorized internal request" }, 401);
      }
      return next();
    }

    const authenticated = isRequestAuthenticated(c, tokenStore);
    if (authenticated) {
      maybeRecordAllowedHost(c.req.raw, allowedHosts);
      return next();
    }

    if (isAuthExemptPath(path, c.req.method)) {
      return next();
    }

    return c.json({ error: "Authentication required" }, 401);
  };
}
