import type { ContextMention, PendingVideoEdit } from "./edits.js";

export type AgentProviderId = "antigravity" | "claude" | "codex" | "opencode" | "sandbox";

export type PermissionMode = "auto" | "ask" | "full_access";

export type ThinkingEffort = "low" | "medium" | "high";

export type PermissionDecision = "allow_once" | "allow_session" | "deny";

export type AgentModelSource =
  | "cli_catalog"
  | "provider_api"
  | "cli_command"
  | "models_dev"
  | "fallback";

export interface AgentModelInfo {
  id: string;
  label: string;
  recommended?: boolean;
  description?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  section?: "main" | "more";
  releaseDate?: string;
}

export interface AgentStatusInfo {
  id: AgentProviderId;
  name: string;
  tagline: string;
  installed: boolean;
  binaryPath?: string;
  version?: string;
  authenticated: boolean;
  authDetail: string;
  models: AgentModelInfo[];
  modelSource?: AgentModelSource;
  modelsUpdatedAt?: number;
  installCommand: string;
  loginCommand: string;
  isBuiltInDemo?: boolean;
}

export interface SnapshotDiffFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
}

export interface SnapshotDiffSummary {
  fromOid: string;
  toOid: string;
  files: SnapshotDiffFile[];
  totalAdditions: number;
  totalDeletions: number;
  patchPreview?: string;
}

export interface ChatSession {
  id: string;
  projectId: string;
  title: string;
  agentId: AgentProviderId;
  model: string;
  permissionMode: PermissionMode;
  thinkingEffort: ThinkingEffort;
  cliSessionId?: string | null;
  activeSkills: string[];
  isRunning: boolean;
  lastSeq: number;
  createdAt: number;
  updatedAt: number;
}

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface AgentTurn {
  id: string;
  sessionId: string;
  seqStart: number;
  seqEnd?: number | null;
  status: "running" | "completed" | "failed" | "cancelled" | "rolled_back";
  prompt: string;
  pendingEdits: PendingVideoEdit[];
  mentions: ContextMention[];
  preSnapshotOid?: string | null;
  postSnapshotOid?: string | null;
  diffSummary?: SnapshotDiffSummary | null;
  agentId: AgentProviderId;
  model?: string | null;
  usage?: TurnUsage | null;
  error?: string | null;
  createdAt: number;
  completedAt?: number | null;
}

export interface QueuedTurnItem {
  id: string;
  prompt: string;
  pendingEdits: PendingVideoEdit[];
  mentions: ContextMention[];
  createdAt: number;
}

export interface PermissionRequestPayload {
  requestId: string;
  turnId: string;
  toolName: string;
  command?: string;
  filePath?: string;
  description: string;
  riskLevel: "medium" | "high";
  status: "pending" | PermissionDecision;
  resolvedAt?: number;
}

export type AgentStreamEventType =
  | "turn_started"
  | "text_delta"
  | "thinking_delta"
  | "tool_call_start"
  | "tool_call_result"
  | "permission_request"
  | "permission_resolved"
  | "turn_diff"
  | "usage"
  | "turn_completed"
  | "turn_failed"
  | "turn_cancelled"
  | "turn_rolled_back"
  | "queue_updated";

export interface AgentStreamEvent {
  seq: number;
  sessionId: string;
  turnId: string | null;
  type: AgentStreamEventType;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface SendMessageRequest {
  prompt: string;
  mode?: "send" | "steer" | "queue";
  pendingEditIds?: string[];
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  agentId?: AgentProviderId;
  model?: string;
  permissionMode?: PermissionMode;
  thinkingEffort?: ThinkingEffort;
  activeSkills?: string[];
}
