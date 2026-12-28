import type { Database } from "bun:sqlite";

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  dir TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('managed', 'imported')),
  description TEXT DEFAULT '',
  mode TEXT DEFAULT 'blank' CHECK (mode IN ('make', 'reference', 'script', 'blank')),
  aspect_ratio TEXT NOT NULL DEFAULT '16:9',
  width INTEGER NOT NULL DEFAULT 1920,
  height INTEGER NOT NULL DEFAULT 1080,
  fps INTEGER NOT NULL DEFAULT 30,
  duration REAL NOT NULL DEFAULT 10,
  skills_linked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT 'sandbox',
  model TEXT NOT NULL DEFAULT 'default',
  permission_mode TEXT NOT NULL DEFAULT 'auto' CHECK (permission_mode IN ('auto', 'ask', 'full_access')),
  thinking_effort TEXT NOT NULL DEFAULT 'medium' CHECK (thinking_effort IN ('low', 'medium', 'high')),
  cli_session_id TEXT,
  active_skills_json TEXT NOT NULL DEFAULT '[]',
  is_running INTEGER NOT NULL DEFAULT 0,
  last_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_project ON chat_sessions(project_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  seq_start INTEGER NOT NULL,
  seq_end INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'cancelled', 'rolled_back')),
  prompt TEXT NOT NULL,
  pending_edits_json TEXT NOT NULL DEFAULT '[]',
  mentions_json TEXT NOT NULL DEFAULT '[]',
  pre_snapshot_oid TEXT,
  post_snapshot_oid TEXT,
  diff_summary_json TEXT,
  agent_id TEXT NOT NULL,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agent_turns_session ON agent_turns(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS stream_events (
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  turn_id TEXT,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, seq)
);

CREATE TABLE IF NOT EXISTS pending_edits (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  session_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('select', 'draw', 'comment', 'timeline_range', 'script_edit')),
  composition_path TEXT NOT NULL,
  time REAL NOT NULL,
  end_time REAL,
  note TEXT NOT NULL DEFAULT '',
  element_json TEXT,
  pin_json TEXT,
  strokes_json TEXT,
  script_edit_json TEXT,
  annotation_image_path TEXT,
  annotation_image_url TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_edits_project ON pending_edits(project_id, created_at ASC);

CREATE TABLE IF NOT EXISTS permission_rules (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  tool_name TEXT NOT NULL,
  command_pattern TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('allow_session', 'deny')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS permission_requests (
  request_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  command TEXT,
  file_path TEXT,
  description TEXT NOT NULL,
  risk_level TEXT NOT NULL CHECK (risk_level IN ('medium', 'high')),
  status TEXT NOT NULL CHECK (status IN ('pending', 'allow_once', 'allow_session', 'deny')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_encrypted TEXT NOT NULL,
  iv TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`;

function migratePendingEditsTable(db: Database): void {
  const row = db
    .query<{ sql: string | null }, []>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pending_edits'",
    )
    .get();
  const sql = row?.sql ?? "";
  if (!sql || (sql.includes("'script_edit'") && sql.includes("script_edit_json"))) {
    return;
  }

  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    const tx = db.transaction(() => {
      db.exec(`
        CREATE TABLE pending_edits_v4 (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
          session_id TEXT,
          kind TEXT NOT NULL CHECK (kind IN ('select', 'draw', 'comment', 'timeline_range', 'script_edit')),
          composition_path TEXT NOT NULL,
          time REAL NOT NULL,
          end_time REAL,
          note TEXT NOT NULL DEFAULT '',
          element_json TEXT,
          pin_json TEXT,
          strokes_json TEXT,
          script_edit_json TEXT,
          annotation_image_path TEXT,
          annotation_image_url TEXT,
          created_at INTEGER NOT NULL
        );
      `);
      const hasScriptCol = sql.includes("script_edit_json");
      if (hasScriptCol) {
        db.exec(`
          INSERT INTO pending_edits_v4 (
            id, project_id, session_id, kind, composition_path, time, end_time,
            note, element_json, pin_json, strokes_json, script_edit_json,
            annotation_image_path, annotation_image_url, created_at
          )
          SELECT
            id, project_id, session_id, kind, composition_path, time, end_time,
            note, element_json, pin_json, strokes_json, script_edit_json,
            annotation_image_path, annotation_image_url, created_at
          FROM pending_edits;
        `);
      } else {
        db.exec(`
          INSERT INTO pending_edits_v4 (
            id, project_id, session_id, kind, composition_path, time, end_time,
            note, element_json, pin_json, strokes_json, script_edit_json,
            annotation_image_path, annotation_image_url, created_at
          )
          SELECT
            id, project_id, session_id, kind, composition_path, time, end_time,
            note, element_json, pin_json, strokes_json, NULL,
            annotation_image_path, annotation_image_url, created_at
          FROM pending_edits;
        `);
      }
      db.exec("DROP TABLE pending_edits;");
      db.exec("ALTER TABLE pending_edits_v4 RENAME TO pending_edits;");
      db.exec(
        "CREATE INDEX IF NOT EXISTS idx_pending_edits_project ON pending_edits(project_id, created_at ASC);",
      );
    });
    tx();
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

export function initSchema(db: Database): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  migratePendingEditsTable(db);
}

export function reconcileRunningTurns(db: Database, now = Date.now()): { turnsReconciled: number; sessionsReset: number } {
  const tx = db.transaction(() => {
    const turnRes = db
      .query(
        `UPDATE agent_turns
         SET status = 'failed',
             error = COALESCE(error, 'Server restarted while turn was in progress'),
             completed_at = COALESCE(completed_at, ?)
         WHERE status = 'running'`,
      )
      .run(now);
    const sessionRes = db
      .query(
        `UPDATE chat_sessions
         SET is_running = 0,
             updated_at = ?
         WHERE is_running = 1`,
      )
      .run(now);
    const permRes = db
      .query(
        `UPDATE permission_requests
         SET status = 'deny',
             resolved_at = ?
         WHERE status = 'pending'`,
      )
      .run(now);
    void permRes;
    return {
      turnsReconciled: turnRes.changes,
      sessionsReset: sessionRes.changes,
    };
  });
  return tx();
}
