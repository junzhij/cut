import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { initSchema, reconcileRunningTurns } from "./schema.js";

export function defaultCutHomeDir(): string {
  return process.env.CUT_HOME_DIR || join(homedir(), ".cut");
}

export function resolveDbPath(overridePath?: string): string {
  if (overridePath) return overridePath;
  if (process.env.CUT_DB_PATH) return process.env.CUT_DB_PATH;
  return join(defaultCutHomeDir(), "cut.db");
}

export function openDatabase(overridePath?: string): Database {
  const dbPath = resolveDbPath(overridePath);
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  }
  const db = new Database(dbPath, { create: true });
  initSchema(db);
  reconcileRunningTurns(db);
  return db;
}
