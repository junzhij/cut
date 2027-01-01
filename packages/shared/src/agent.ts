import type { ContextMention, PendingVideoEdit } from "./edits.js";

export type SessionScope = "app" | "project";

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
  scope?: SessionScope;
  projectId: string | null;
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

export function getSessionScope(session: Pick<ChatSession, "scope" | "projectId">): SessionScope {
  if (session.scope === "app" || session.scope === "project") {
    return session.scope;
  }
  return session.projectId === null ? "app" : "project";
}

export function isProjectScopedSession(
  session: ChatSession,
): session is ChatSession & { scope: "project"; projectId: string } {
  return getSessionScope(session) === "project" && typeof session.projectId === "string";
}

export interface ActiveAppViewContext {
  surface: "home" | "library_modal" | "brand_modal" | "studio_workspace";
  libraryContext?: {
    rootId?: string | null;
    rootName?: string | null;
    folderId?: string | null;
    folderPath?: string | null;
    selectedItemIds?: string[];
    activeFilter?: string | null;
    auditGaps?: {
      uncategorized: number;
      missingDescription: number;
      untagged: number;
      duplicates: number;
    };
  };
  brandContext?: {
    selectedBrandKitId?: string | null;
    selectedBrandName?: string | null;
    selectedPresetId?: string | null;
  };
  activeProjectId?: string | null;
  activeProjectName?: string | null;
}

export type AppTurnActionKind =
  | "library_item_update"
  | "library_batch_organize"
  | "library_folder_create"
  | "library_folder_update"
  | "library_root_mount"
  | "library_root_update"
  | "library_root_unmount"
  | "library_ingest"
  | "brand_create"
  | "brand_update"
  | "project_create"
  | "project_import_dir"
  | "project_update"
  | "project_unregister"
  | "project_configure_references"
  | "project_configure_brand_kit"
  | "project_configure_script"
  | "project_import_assets"
  | "project_insert_motion"
  | "project_dispatch_task";

export interface AppTurnActionEntry {
  id: string;
  toolName: string;
  actionKind: AppTurnActionKind;
  reversible: boolean;
  label: string;
  targetId?: string | null;
  targetName?: string | null;
  count?: number;
}

export interface AppTurnActionSummary {
  turnId: string;
  totalActions: number;
  reversibleCount: number;
  nonReversibleCount: number;
  rolledBack?: boolean;
  rolledBackAt?: number | null;
  counts: {
    libraryItemsOrganized: number;
    foldersCreated: number;
    foldersUpdated: number;
    filesIngested: number;
    rootsMutated: number;
    brandKitsCreated: number;
    brandKitsUpdated: number;
    projectsCreated: number;
    projectsUpdated: number;
    projectsConfigured: number;
    tasksDispatched: number;
  };
  entries: AppTurnActionEntry[];
}

export interface DispatchedSubtaskTelemetry {
  dispatchId?: string;
  childTurnId: string;
  childSessionId: string;
  parentSessionId: string;
  parentTurnId: string | null;
  projectId: string;
  projectName: string;
  aspectRatio: string;
  prompt: string;
  status: "queued" | "running" | "waiting_permission" | "completed" | "failed" | "cancelled";
  activeToolName?: string | null;
  toolCount?: number;
  thinkingPreview?: string | null;
  assistantPreview?: string | null;
  pendingPermission?: {
    requestId: string;
    toolName: string;
    description: string;
    riskLevel: "medium" | "high";
  } | null;
  diffSummary?: SnapshotDiffSummary | null;
  error?: string | null;
  workspaceUrl: string;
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
  appSummary?: AppTurnActionSummary | null;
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
  appViewContext?: ActiveAppViewContext | null;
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
  | "queue_updated"
  | "app_turn_summary"
  | "subtask_progress";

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
  appViewContext?: ActiveAppViewContext | null;
}
