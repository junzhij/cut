import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import { randomHex, timingSafeCompare } from "./crypto.js";

export const AUTH_COOKIE_NAME = "cut_session";
export const AUTH_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const WS_TICKET_TTL_MS = 60_000; // 60 seconds

export function resolveAuthTokenFile(overridePath?: string): string {
  if (overridePath) return overridePath;
  if (process.env.CUT_AUTH_TOKEN_FILE) return process.env.CUT_AUTH_TOKEN_FILE;
  return join(defaultCutHomeDir(), "auth.token");
}

export interface TokenStoreOptions {
  authToken?: string;
  tokenFilePath?: string;
  internalMcpSecret?: string;
}

interface AuthSessionRow {
  id: string;
  created_at: number;
  expires_at: number;
}

export class TokenStore {
  readonly masterToken: string;
  readonly tokenFileHint: string;
  readonly resolvedTokenFilePath: string;
  readonly tokenGeneratedOnBoot: boolean;
  readonly internalMcpSecret: string;
  private readonly wsTickets = new Map<string, number>();

  constructor(
    private readonly db: Database,
    options: TokenStoreOptions = {},
  ) {
    const envToken = options.authToken ?? process.env.CUT_AUTH_TOKEN;
    const tokenFile = resolveAuthTokenFile(options.tokenFilePath);
    this.resolvedTokenFilePath = tokenFile;
    if (envToken && envToken.trim().length > 0) {
      this.masterToken = envToken.trim();
      this.tokenFileHint = "CUT_AUTH_TOKEN (env)";
      this.tokenGeneratedOnBoot = false;
    } else if (existsSync(tokenFile)) {
      const existing = readFileSync(tokenFile, "utf8").trim();
      if (existing.length > 0) {
        this.masterToken = existing;
        this.tokenFileHint = tokenFile;
        this.tokenGeneratedOnBoot = false;
      } else {
        this.masterToken = randomHex(32);
        this.persistTokenFile(tokenFile, this.masterToken);
        this.tokenFileHint = tokenFile;
        this.tokenGeneratedOnBoot = true;
      }
    } else {
      this.masterToken = randomHex(32);
      this.persistTokenFile(tokenFile, this.masterToken);
      this.tokenFileHint = tokenFile;
      this.tokenGeneratedOnBoot = true;
    }

    this.internalMcpSecret =
      options.internalMcpSecret ?? process.env.CUT_INTERNAL_MCP_SECRET ?? randomHex(32);
  }

  /**
   * Returns the on-disk token file path if and only if it exists and matches `masterToken`.
   */
  getAutoReadableTokenFile(): string | null {
    try {
      if (!existsSync(this.resolvedTokenFilePath)) return null;
      const diskToken = readFileSync(this.resolvedTokenFilePath, "utf8").trim();
      return diskToken.length > 0 && timingSafeCompare(diskToken, this.masterToken)
        ? this.resolvedTokenFilePath
        : null;
    } catch {
      return null;
    }
  }

  private persistTokenFile(tokenFile: string, token: string): void {
    mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
    writeFileSync(tokenFile, token + "\n", { mode: 0o600 });
    try {
      chmodSync(tokenFile, 0o600);
    } catch {
      // ignore if unsupported
    }
  }

  verifyMasterToken(candidate: string | null | undefined): boolean {
    return timingSafeCompare(candidate, this.masterToken);
  }

  verifyInternalMcpSecret(candidate: string | null | undefined): boolean {
    return timingSafeCompare(candidate, this.internalMcpSecret);
  }

  createSession(): { id: string; createdAt: number; expiresAt: number } {
    const id = randomHex(32);
    const now = Date.now();
    const expiresAt = now + AUTH_SESSION_TTL_MS;
    this.db.query("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now);
    this.db
      .query("INSERT INTO auth_sessions (id, created_at, expires_at) VALUES (?, ?, ?)")
      .run(id, now, expiresAt);
    return { id, createdAt: now, expiresAt };
  }

  verifySessionId(sessionId: string | null | undefined): boolean {
    if (!sessionId || typeof sessionId !== "string") return false;
    const now = Date.now();
    const row = this.db
      .query<AuthSessionRow, [string]>("SELECT * FROM auth_sessions WHERE id = ?")
      .get(sessionId);
    if (!row) return false;
    if (row.expires_at <= now) {
      this.db.query("DELETE FROM auth_sessions WHERE id = ?").run(sessionId);
      return false;
    }
    return timingSafeCompare(sessionId, row.id);
  }

  deleteSession(sessionId: string | null | undefined): void {
    if (!sessionId) return;
    this.db.query("DELETE FROM auth_sessions WHERE id = ?").run(sessionId);
  }

  issueWsTicket(): { ticket: string; expiresAt: number } {
    const now = Date.now();
    for (const [k, exp] of this.wsTickets) {
      if (exp <= now) this.wsTickets.delete(k);
    }
    const ticket = randomHex(24);
    const expiresAt = now + WS_TICKET_TTL_MS;
    this.wsTickets.set(ticket, expiresAt);
    return { ticket, expiresAt };
  }

  redeemWsTicket(ticket: string | null | undefined): boolean {
    if (!ticket) return false;
    const now = Date.now();
    const exp = this.wsTickets.get(ticket);
    this.wsTickets.delete(ticket);
    return exp !== undefined && exp > now;
  }
}
