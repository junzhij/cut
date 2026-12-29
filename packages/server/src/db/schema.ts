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
  scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('app', 'project')),
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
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
  updated_at INTEGER NOT NULL,
  CHECK ((scope = 'app' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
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
  app_summary_json TEXT,
  agent_id TEXT NOT NULL,
  model TEXT,
  usage_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agent_turns_session ON agent_turns(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS app_turn_journal (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL REFERENCES agent_turns(id) ON DELETE CASCADE,
  seq_order INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  action_kind TEXT NOT NULL,
  reversible INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL,
  target_id TEXT,
  target_name TEXT,
  item_count INTEGER NOT NULL DEFAULT 1,
  undo_payload_json TEXT NOT NULL DEFAULT '{}',
  rolled_back INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  rolled_back_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_app_turn_journal_turn ON app_turn_journal(turn_id, seq_order DESC);
CREATE INDEX IF NOT EXISTS idx_app_turn_journal_session ON app_turn_journal(session_id, created_at ASC);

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

CREATE TABLE IF NOT EXISTS library_roots (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('managed', 'mounted')),
  dir TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  read_only INTEGER NOT NULL DEFAULT 0,
  last_scanned_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS library_folders (
  id TEXT PRIMARY KEY,
  root_id TEXT NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES library_folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  color TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(root_id, relative_path)
);

CREATE INDEX IF NOT EXISTS idx_library_folders_root ON library_folders(root_id, parent_id, name);

CREATE TABLE IF NOT EXISTS library_items (
  id TEXT PRIMARY KEY,
  root_id TEXT NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
  folder_id TEXT REFERENCES library_folders(id) ON DELETE SET NULL,
  relative_path TEXT NOT NULL,
  filename TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  notes TEXT NOT NULL DEFAULT '',
  default_role_tag TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('video', 'audio', 'image', 'font', 'svg', 'reference')),
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  file_size INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  inode TEXT,
  sha256 TEXT,
  duration REAL,
  width INTEGER,
  height INTEGER,
  fps REAL,
  has_audio INTEGER,
  codec TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'missing')),
  search_blob TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(root_id, relative_path)
);

CREATE INDEX IF NOT EXISTS idx_library_items_root_folder ON library_items(root_id, folder_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_items_kind ON library_items(kind, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_items_inode ON library_items(root_id, inode, file_size);

CREATE VIRTUAL TABLE IF NOT EXISTS library_items_fts USING fts5(
  item_id UNINDEXED,
  title,
  description,
  tags,
  folder_context,
  filename,
  tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS library_project_links (
  id TEXT PRIMARY KEY,
  library_item_id TEXT NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('asset', 'reference')),
  project_relative_path TEXT NOT NULL,
  reference_id TEXT,
  import_mode TEXT NOT NULL CHECK (import_mode IN ('reflink', 'copy', 'hardlink', 'linked')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_library_project_links_item ON library_project_links(library_item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_project_links_project ON library_project_links(project_id, project_relative_path);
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

export function migrateChatSessionsForAppScope(db: Database): void {
  const row = db
    .query<{ sql: string | null }, []>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chat_sessions'",
    )
    .get();
  const sql = row?.sql ?? "";
  if (!sql) return;

  const hasScopeColumn = /\bscope\s+TEXT\b/i.test(sql);
  const projectStillNotNull = /\bproject_id\s+TEXT\s+NOT\s+NULL\b/i.test(sql);

  if (!hasScopeColumn || projectStillNotNull) {
    db.exec("PRAGMA foreign_keys = OFF;");
    try {
      const tx = db.transaction(() => {
        db.exec("DROP TABLE IF EXISTS chat_sessions_v2;");
        db.exec(`
          CREATE TABLE chat_sessions_v2 (
            id TEXT PRIMARY KEY,
            scope TEXT NOT NULL DEFAULT 'project' CHECK (scope IN ('app', 'project')),
            project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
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
            updated_at INTEGER NOT NULL,
            CHECK ((scope = 'app' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
          );
        `);
        if (hasScopeColumn) {
          db.exec(`
            INSERT INTO chat_sessions_v2 (
              id, scope, project_id, title, agent_id, model, permission_mode,
              thinking_effort, cli_session_id, active_skills_json, is_running, last_seq,
              created_at, updated_at
            )
            SELECT
              id,
              CASE WHEN project_id IS NULL THEN 'app' ELSE COALESCE(scope, 'project') END,
              project_id,
              title, agent_id, model, permission_mode,
              thinking_effort, cli_session_id, active_skills_json, is_running, last_seq,
              created_at, updated_at
            FROM chat_sessions;
          `);
        } else {
          db.exec(`
            INSERT INTO chat_sessions_v2 (
              id, scope, project_id, title, agent_id, model, permission_mode,
              thinking_effort, cli_session_id, active_skills_json, is_running, last_seq,
              created_at, updated_at
            )
            SELECT
              id, 'project', project_id, title, agent_id, model, permission_mode,
              thinking_effort, cli_session_id, active_skills_json, is_running, last_seq,
              created_at, updated_at
            FROM chat_sessions;
          `);
        }
        db.exec("DROP TABLE chat_sessions;");
        db.exec("ALTER TABLE chat_sessions_v2 RENAME TO chat_sessions;");
        db.exec(
          "CREATE INDEX IF NOT EXISTS idx_chat_sessions_project ON chat_sessions(project_id, updated_at DESC);",
        );
      });
      tx();
    } finally {
      db.exec("PRAGMA foreign_keys = ON;");
    }
  }

  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_chat_sessions_scope ON chat_sessions(scope, updated_at DESC);",
  );
}

function migrateAgentTurnsAppSummary(db: Database): void {
  const cols = db
    .query<{ name: string }, []>("PRAGMA table_info(agent_turns)")
    .all();
  if (cols.length > 0 && !cols.some((c) => c.name === "app_summary_json")) {
    db.exec("ALTER TABLE agent_turns ADD COLUMN app_summary_json TEXT;");
  }
}

export function initSchema(db: Database): void {
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);
  migrateChatSessionsForAppScope(db);
  migrateAgentTurnsAppSummary(db);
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
