import { isSandboxEnabled } from "@cut/agent-bridge";
import type { Database } from "bun:sqlite";
import type {
  AgentProviderId,
  AgentStreamEvent,
  AgentStreamEventType,
  AgentTurn,
  AppTurnActionSummary,
  ChatSession,
  ContextMention,
  PendingVideoEdit,
  PermissionDecision,
  PermissionMode,
  PermissionRequestPayload,
  SessionScope,
  SnapshotDiffSummary,
  ThinkingEffort,
  TurnUsage,
} from "@cut/shared";
import { randomUUID } from "node:crypto";

interface ChatSessionRow {
  id: string;
  scope?: SessionScope;
  project_id: string | null;
  title: string;
  agent_id: AgentProviderId;
  model: string;
  permission_mode: PermissionMode;
  thinking_effort: ThinkingEffort;
  cli_session_id: string | null;
  active_skills_json: string;
  is_running: number;
  last_seq: number;
  created_at: number;
  updated_at: number;
}

interface AgentTurnRow {
  id: string;
  session_id: string;
  seq_start: number;
  seq_end: number | null;
  status: AgentTurn["status"];
  prompt: string;
  pending_edits_json: string;
  mentions_json: string;
  pre_snapshot_oid: string | null;
  post_snapshot_oid: string | null;
  diff_summary_json: string | null;
  app_summary_json?: string | null;
  agent_id: AgentProviderId;
  model: string | null;
  usage_json: string | null;
  error: string | null;
  created_at: number;
  completed_at: number | null;
}

interface StreamEventRow {
  session_id: string;
  seq: number;
  turn_id: string | null;
  type: AgentStreamEventType;
  payload_json: string;
  created_at: number;
}

interface PermissionRequestRow {
  request_id: string;
  session_id: string;
  turn_id: string;
  tool_name: string;
  command: string | null;
  file_path: string | null;
  description: string;
  risk_level: "medium" | "high";
  status: "pending" | PermissionDecision;
  created_at: number;
  resolved_at: number | null;
}

interface PermissionRuleRow {
  id: string;
  session_id: string;
  tool_name: string;
  command_pattern: string | null;
  decision: "allow_session" | "deny";
  created_at: number;
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToSession(row: ChatSessionRow): ChatSession {
  const scope: SessionScope =
    row.scope === "app" || row.project_id === null ? "app" : "project";
  return {
    id: row.id,
    scope,
    projectId: scope === "app" ? null : row.project_id,
    title: row.title,
    agentId: row.agent_id,
    model: row.model,
    permissionMode: row.permission_mode,
    thinkingEffort: row.thinking_effort,
    cliSessionId: row.cli_session_id,
    activeSkills: safeJsonParse<string[]>(row.active_skills_json, []),
    isRunning: row.is_running === 1,
    lastSeq: row.last_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToTurn(row: AgentTurnRow): AgentTurn {
  return {
    id: row.id,
    sessionId: row.session_id,
    seqStart: row.seq_start,
    seqEnd: row.seq_end,
    status: row.status,
    prompt: row.prompt,
    pendingEdits: safeJsonParse<PendingVideoEdit[]>(row.pending_edits_json, []),
    mentions: safeJsonParse<ContextMention[]>(row.mentions_json, []),
    preSnapshotOid: row.pre_snapshot_oid,
    postSnapshotOid: row.post_snapshot_oid,
    diffSummary: safeJsonParse<SnapshotDiffSummary | null>(row.diff_summary_json, null),
    appSummary: safeJsonParse<AppTurnActionSummary | null>(row.app_summary_json, null),
    agentId: row.agent_id,
    model: row.model,
    usage: safeJsonParse<TurnUsage | null>(row.usage_json, null),
    error: row.error,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

function rowToStreamEvent(row: StreamEventRow): AgentStreamEvent {
  return {
    seq: row.seq,
    sessionId: row.session_id,
    turnId: row.turn_id,
    type: row.type,
    payload: safeJsonParse<Record<string, unknown>>(row.payload_json, {}),
    createdAt: row.created_at,
  };
}

function rowToPermissionRequest(row: PermissionRequestRow): PermissionRequestPayload {
  return {
    requestId: row.request_id,
    turnId: row.turn_id,
    toolName: row.tool_name,
    command: row.command ?? undefined,
    filePath: row.file_path ?? undefined,
    description: row.description,
    riskLevel: row.risk_level,
    status: row.status,
    resolvedAt: row.resolved_at ?? undefined,
  };
}

export interface CreateSessionInput {
  id?: string;
  scope?: SessionScope;
  projectId?: string | null;
  title?: string;
  agentId?: AgentProviderId;
  model?: string;
  permissionMode?: PermissionMode;
  thinkingEffort?: ThinkingEffort;
  activeSkills?: string[];
}

export interface UpdateSessionInput {
  title?: string;
  agentId?: AgentProviderId;
  model?: string;
  permissionMode?: PermissionMode;
  thinkingEffort?: ThinkingEffort;
  cliSessionId?: string | null;
  activeSkills?: string[];
  isRunning?: boolean;
}

export interface CreateTurnInput {
  id?: string;
  sessionId: string;
  seqStart: number;
  prompt: string;
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  preSnapshotOid?: string | null;
  agentId: AgentProviderId;
  model?: string | null;
}

export interface FinishTurnInput {
  status: "completed" | "failed" | "cancelled";
  seqEnd: number;
  postSnapshotOid?: string | null;
  diffSummary?: SnapshotDiffSummary | null;
  appSummary?: AppTurnActionSummary | null;
  usage?: TurnUsage | null;
  error?: string | null;
}

export interface PermissionRuleRecord {
  id: string;
  sessionId: string;
  toolName: string;
  commandPattern?: string;
  decision: "allow_session" | "deny";
  createdAt: number;
}

export class SessionsRepo {
  private readonly appendEventImmediate: (
    sessionId: string,
    turnId: string | null,
    type: AgentStreamEventType,
    payloadJson: string,
    createdAt: number,
  ) => AgentStreamEvent;

  constructor(private readonly db: Database) {
    const appendTx = this.db.transaction(
      (
        sessionId: string,
        turnId: string | null,
        type: AgentStreamEventType,
        payloadJson: string,
        createdAt: number,
      ): AgentStreamEvent => {
        const updated = this.db
          .query<{ last_seq: number }, [number, string]>(
            `UPDATE chat_sessions
             SET last_seq = last_seq + 1,
                 updated_at = ?
             WHERE id = ?
             RETURNING last_seq`,
          )
          .get(createdAt, sessionId);
        if (!updated) {
          throw new Error(`Session not found: ${sessionId}`);
        }
        const seq = updated.last_seq;
        this.db
          .query(
            `INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(sessionId, seq, turnId, type, payloadJson, createdAt);
        return {
          seq,
          sessionId,
          turnId,
          type,
          payload: safeJsonParse<Record<string, unknown>>(payloadJson, {}),
          createdAt,
        };
      },
    );
    this.appendEventImmediate = (sessionId, turnId, type, payloadJson, createdAt) =>
      appendTx.immediate(sessionId, turnId, type, payloadJson, createdAt);
  }

  listByProject(projectId: string): ChatSession[] {
    const rows = this.db
      .query<ChatSessionRow, [string]>(
        "SELECT * FROM chat_sessions WHERE scope = 'project' AND project_id = ? ORDER BY updated_at DESC, created_at DESC",
      )
      .all(projectId);
    return rows.map(rowToSession);
  }

  listAppSessions(): ChatSession[] {
    const rows = this.db
      .query<ChatSessionRow, []>(
        "SELECT * FROM chat_sessions WHERE scope = 'app' ORDER BY updated_at DESC, created_at DESC",
      )
      .all();
    return rows.map(rowToSession);
  }

  getById(sessionId: string): ChatSession | null {
    const row = this.db
      .query<ChatSessionRow, [string]>("SELECT * FROM chat_sessions WHERE id = ?")
      .get(sessionId);
    return row ? rowToSession(row) : null;
  }

  create(input: CreateSessionInput): ChatSession {
    const scope: SessionScope =
      input.scope === "app" || input.projectId === null ? "app" : "project";
    if (scope === "project" && (!input.projectId || !input.projectId.trim())) {
      throw new Error("projectId is required when creating a project-scoped session");
    }
    const projectId = scope === "app" ? null : input.projectId!.trim();
    const defaultTitle = scope === "app" ? "总制片会话" : "New Session";
    const id = input.id ?? `sess_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO chat_sessions (
          id, scope, project_id, title, agent_id, model, permission_mode,
          thinking_effort, cli_session_id, active_skills_json, is_running, last_seq,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 0, 0, ?, ?)`,
      )
      .run(
        id,
        scope,
        projectId,
        input.title ?? defaultTitle,
        input.agentId ?? (isSandboxEnabled() ? "sandbox" : "claude"),
        input.model ?? "default",
        input.permissionMode ?? "auto",
        input.thinkingEffort ?? "medium",
        JSON.stringify(input.activeSkills ?? []),
        now,
        now,
      );
    return this.getById(id)!;
  }

  update(sessionId: string, patch: UpdateSessionInput): ChatSession | null {
    const existing = this.getById(sessionId);
    if (!existing) return null;
    const updatedAt = Date.now();
    const nextAgentId = patch.agentId ?? existing.agentId;
    const agentChanged = patch.agentId !== undefined && patch.agentId !== existing.agentId;
    const nextCliSessionId =
      patch.cliSessionId !== undefined
        ? patch.cliSessionId
        : agentChanged
          ? null
          : (existing.cliSessionId ?? null);
    this.db
      .query(
        `UPDATE chat_sessions
         SET title = ?,
             agent_id = ?,
             model = ?,
             permission_mode = ?,
             thinking_effort = ?,
             cli_session_id = ?,
             active_skills_json = ?,
             is_running = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.title ?? existing.title,
        nextAgentId,
        patch.model ?? existing.model,
        patch.permissionMode ?? existing.permissionMode,
        patch.thinkingEffort ?? existing.thinkingEffort,
        nextCliSessionId,
        JSON.stringify(patch.activeSkills ?? existing.activeSkills),
        (patch.isRunning ?? existing.isRunning) ? 1 : 0,
        updatedAt,
        sessionId,
      );
    return this.getById(sessionId);
  }

  setRunning(sessionId: string, isRunning: boolean): void {
    this.db
      .query("UPDATE chat_sessions SET is_running = ?, updated_at = ? WHERE id = ?")
      .run(isRunning ? 1 : 0, Date.now(), sessionId);
  }

  delete(sessionId: string): boolean {
    const res = this.db.query("DELETE FROM chat_sessions WHERE id = ?").run(sessionId);
    return res.changes > 0;
  }

  // ── Stream Events (Atomic Sequence Allocation) ──────────────────────────

  appendStreamEvent(
    sessionId: string,
    turnId: string | null,
    type: AgentStreamEventType,
    payload: Record<string, unknown>,
  ): AgentStreamEvent {
    return this.appendEventImmediate(
      sessionId,
      turnId,
      type,
      JSON.stringify(payload),
      Date.now(),
    );
  }

  listStreamEventsAfterSeq(sessionId: string, afterSeq = 0): AgentStreamEvent[] {
    const rows = this.db
      .query<StreamEventRow, [string, number]>(
        "SELECT * FROM stream_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC",
      )
      .all(sessionId, afterSeq);
    return rows.map(rowToStreamEvent);
  }

  // ── Turns ───────────────────────────────────────────────────────────────

  createTurn(input: CreateTurnInput): AgentTurn {
    const id = input.id ?? `turn_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO agent_turns (
          id, session_id, seq_start, seq_end, status, prompt,
          pending_edits_json, mentions_json, pre_snapshot_oid,
          post_snapshot_oid, diff_summary_json, agent_id, model,
          usage_json, error, created_at, completed_at
        ) VALUES (?, ?, ?, NULL, 'running', ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL, ?, NULL)`,
      )
      .run(
        id,
        input.sessionId,
        input.seqStart,
        input.prompt,
        JSON.stringify(input.pendingEdits ?? []),
        JSON.stringify(input.mentions ?? []),
        input.preSnapshotOid ?? null,
        input.agentId,
        input.model ?? null,
        now,
      );
    return this.getTurnById(id)!;
  }

  getTurnById(turnId: string): AgentTurn | null {
    const row = this.db
      .query<AgentTurnRow, [string]>("SELECT * FROM agent_turns WHERE id = ?")
      .get(turnId);
    return row ? rowToTurn(row) : null;
  }

  listTurns(sessionId: string): AgentTurn[] {
    const rows = this.db
      .query<AgentTurnRow, [string]>(
        "SELECT * FROM agent_turns WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
      )
      .all(sessionId);
    return rows.map(rowToTurn);
  }

  finishTurn(turnId: string, input: FinishTurnInput): AgentTurn | null {
    const now = Date.now();
    this.db
      .query(
        `UPDATE agent_turns
         SET status = ?,
             seq_end = ?,
             post_snapshot_oid = ?,
             diff_summary_json = ?,
             app_summary_json = COALESCE(?, app_summary_json),
             usage_json = ?,
             error = ?,
             completed_at = ?
         WHERE id = ?`,
      )
      .run(
        input.status,
        input.seqEnd,
        input.postSnapshotOid ?? null,
        input.diffSummary ? JSON.stringify(input.diffSummary) : null,
        input.appSummary ? JSON.stringify(input.appSummary) : null,
        input.usage ? JSON.stringify(input.usage) : null,
        input.error ?? null,
        now,
        turnId,
      );
    return this.getTurnById(turnId);
  }

  setTurnAppSummary(turnId: string, summary: AppTurnActionSummary): void {
    this.db
      .query("UPDATE agent_turns SET app_summary_json = ? WHERE id = ?")
      .run(JSON.stringify(summary), turnId);
  }

  markSingleTurnRolledBack(
    sessionId: string,
    turnId: string,
    updatedSummary?: AppTurnActionSummary,
  ): AgentTurn[] {
    const tx = this.db.transaction(() => {
      if (updatedSummary) {
        this.db
          .query(
            "UPDATE agent_turns SET status = 'rolled_back', app_summary_json = ? WHERE id = ? AND session_id = ?",
          )
          .run(JSON.stringify(updatedSummary), turnId, sessionId);
      } else {
        this.db
          .query(
            "UPDATE agent_turns SET status = 'rolled_back' WHERE id = ? AND session_id = ?",
          )
          .run(turnId, sessionId);
      }
      return this.listTurns(sessionId);
    });
    return tx();
  }

  setTurnPreSnapshot(turnId: string, preSnapshotOid: string): void {
    this.db
      .query("UPDATE agent_turns SET pre_snapshot_oid = ? WHERE id = ?")
      .run(preSnapshotOid, turnId);
  }

  markTurnsRolledBackFrom(sessionId: string, targetTurnId: string): AgentTurn[] {
    const target = this.db
      .query<{ rowid: number; created_at: number }, [string, string]>(
        "SELECT rowid, created_at FROM agent_turns WHERE id = ? AND session_id = ?",
      )
      .get(targetTurnId, sessionId);
    if (!target) return [];
    const tx = this.db.transaction(() => {
      this.db
        .query(
          `UPDATE agent_turns
           SET status = 'rolled_back'
           WHERE session_id = ?
             AND status != 'rolled_back'
             AND (created_at > ? OR (created_at = ? AND rowid >= ?) OR id = ?)`,
        )
        .run(sessionId, target.created_at, target.created_at, target.rowid, targetTurnId);
      return this.listTurns(sessionId);
    });
    return tx();
  }

  // ── Permissions ─────────────────────────────────────────────────────────

  createPermissionRequest(
    sessionId: string,
    payload: Omit<PermissionRequestPayload, "status" | "resolvedAt">,
  ): PermissionRequestPayload {
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO permission_requests (
          request_id, session_id, turn_id, tool_name, command, file_path,
          description, risk_level, status, created_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`,
      )
      .run(
        payload.requestId,
        sessionId,
        payload.turnId,
        payload.toolName,
        payload.command ?? null,
        payload.filePath ?? null,
        payload.description,
        payload.riskLevel,
        now,
      );
    return { ...payload, status: "pending" };
  }

  resolvePermissionRequest(requestId: string, decision: PermissionDecision): PermissionRequestPayload | null {
    const now = Date.now();
    this.db
      .query(
        `UPDATE permission_requests
         SET status = ?, resolved_at = ?
         WHERE request_id = ?`,
      )
      .run(decision, now, requestId);
    const row = this.db
      .query<PermissionRequestRow, [string]>("SELECT * FROM permission_requests WHERE request_id = ?")
      .get(requestId);
    return row ? rowToPermissionRequest(row) : null;
  }

  listPendingPermissions(sessionId: string): PermissionRequestPayload[] {
    const rows = this.db
      .query<PermissionRequestRow, [string]>(
        "SELECT * FROM permission_requests WHERE session_id = ? AND status = 'pending' ORDER BY created_at ASC",
      )
      .all(sessionId);
    return rows.map(rowToPermissionRequest);
  }

  addPermissionRule(
    sessionId: string,
    toolName: string,
    decision: "allow_session" | "deny",
    commandPattern?: string,
  ): PermissionRuleRecord {
    const id = `rule_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO permission_rules (id, session_id, tool_name, command_pattern, decision, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, sessionId, toolName, commandPattern ?? null, decision, now);
    return {
      id,
      sessionId,
      toolName,
      commandPattern,
      decision,
      createdAt: now,
    };
  }

  listPermissionRules(sessionId: string): PermissionRuleRecord[] {
    const rows = this.db
      .query<PermissionRuleRow, [string]>(
        "SELECT * FROM permission_rules WHERE session_id = ? ORDER BY created_at ASC",
      )
      .all(sessionId);
    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      toolName: row.tool_name,
      commandPattern: row.command_pattern ?? undefined,
      decision: row.decision,
      createdAt: row.created_at,
    }));
  }
}
