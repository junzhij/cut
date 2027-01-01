import type {
  ActiveAppViewContext,
  AgentProviderId,
  AgentStatusInfo,
  AgentStreamEvent,
  AgentStreamEventType,
  AgentTurn,
  AppTurnActionSummary,
  ChatSession,
  ContextMention,
  McpInvokeResult,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
  QueuedTurnItem,
  SendMessageRequest,
  SkillInfo,
  SnapshotDiffSummary,
  TurnUsage,
} from "@cut/shared";

export interface ConversationHistoryTurn {
  prompt: string;
  assistantText?: string;
  toolSummary?: string[];
  status: AgentTurn["status"];
  error?: string | null;
}

export interface AgentExecutionContext {
  projectId: string | null;
  projectDir: string;
  session: ChatSession;
  turn: AgentTurn;
  prompt: string;
  rawPrompt?: string;
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  appViewContext?: ActiveAppViewContext | null;
  activeSkillsInfo?: SkillInfo[];
  mcpConfigPath: string;
  mcpEnv?: Record<string, string | null | undefined>;
  envOverrides?: Record<string, string>;
  abortSignal: AbortSignal;
  invokeMcpTool?: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  requestPermission: (
    req: Omit<PermissionRequestPayload, "requestId" | "turnId" | "status">,
  ) => Promise<PermissionDecision>;
  emit: (type: AgentStreamEventType, payload: Record<string, unknown>) => void;
  /** Called immediately when the CLI emits its native session/thread ID so it survives mid-turn crashes or restarts. */
  onCliSessionId?: (cliSessionId: string) => void;
}

export interface AgentTurnResult {
  cliSessionId?: string | null;
  usage?: TurnUsage | null;
}

export interface ProbeAgentOptions {
  forceRefresh?: boolean;
  envOverrides?: Record<string, string>;
}

export interface CodingAgentAdapter {
  readonly id: AgentProviderId;
  probeStatus(options?: ProbeAgentOptions): Promise<AgentStatusInfo>;
  runTurn(ctx: AgentExecutionContext): Promise<AgentTurnResult>;
}

export interface SessionStoreAdapter {
  getSession(sessionId: string): Promise<ChatSession | null> | ChatSession | null;
  updateSession(
    sessionId: string,
    patch: Partial<
      Pick<
        ChatSession,
        | "title"
        | "agentId"
        | "model"
        | "permissionMode"
        | "thinkingEffort"
        | "cliSessionId"
        | "activeSkills"
        | "isRunning"
        | "updatedAt"
      >
    >,
  ): Promise<void> | void;
  createTurn(
    turn: Omit<
      AgentTurn,
      "seqStart" | "seqEnd" | "postSnapshotOid" | "diffSummary" | "usage" | "error" | "completedAt"
    > & { seqStart: number },
  ): Promise<AgentTurn> | AgentTurn;
  updateTurn(turnId: string, patch: Partial<AgentTurn>): Promise<void> | void;
  appendEvent(
    sessionId: string,
    turnId: string | null,
    type: AgentStreamEventType,
    payload: Record<string, unknown>,
  ): Promise<AgentStreamEvent> | AgentStreamEvent;
  getPermissionRule(
    sessionId: string,
    toolName: string,
    commandPattern?: string | null,
  ): Promise<"allow_session" | "deny" | null> | ("allow_session" | "deny" | null);
  savePermissionRule(
    sessionId: string,
    toolName: string,
    commandPattern: string | null,
    decision: "allow_session" | "deny",
  ): Promise<void> | void;
  createPermissionRequest?(
    sessionId: string,
    payload: PermissionRequestPayload,
  ): Promise<void> | void;
  resolvePermissionRequest?(
    requestId: string,
    decision: PermissionDecision,
    resolvedAt: number,
  ): Promise<void> | void;
  /** Returns recent prior turns (user prompt + assistant summary) for fallback context when CLI --resume ID is unavailable. */
  getConversationHistory?(
    sessionId: string,
    limit?: number,
  ): Promise<ConversationHistoryTurn[]> | ConversationHistoryTurn[];
}

export interface SnapshotAdapter {
  capturePreTurnSnapshot(projectId: string, projectDir: string): Promise<string | null>;
  capturePostTurnSnapshot(
    projectId: string,
    projectDir: string,
    preOid: string | null,
  ): Promise<{
    postOid: string | null;
    diffSummary: SnapshotDiffSummary | null;
  }>;
  rollbackToSnapshot?(
    projectId: string,
    projectDir: string,
    targetOid: string,
  ): Promise<{ restoredOid?: string | null } | void>;
}

export interface McpInvoker {
  invoke(
    projectId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpInvokeResult | unknown>;
}

export interface ProjectBrandKitPointer {
  name: string;
  filePath: "frame.md" | "DESIGN.md";
}

export interface ProjectReferenceSummaryPointer {
  id: string;
  index: number;
  label: string;
  roleTag: string;
  relativePath: string;
  storageLocation: "project" | "cut_home";
  status: "ready" | "missing";
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  syncOffsetSec: number;
  notes: string;
  keyframeCount: number;
}

export interface ProjectLibraryMediaPointer {
  count: number;
  /** Project-relative inventory listing each file, or null when it couldn't be written. */
  indexPath: string | null;
}

export interface ProjectExecutionContext {
  projectDir: string;
  playhead?: number;
  compositionPath?: string;
  /** Present ONLY when the project has a bound Brand Kit (`frame.md`). Null/undefined when unbound. */
  boundBrandKit?: ProjectBrandKitPointer | null;
  /** Compact summary of project reference videos (zero injection when empty). */
  projectReferences?: ProjectReferenceSummaryPointer[];
  /** Files in the project that came from the global library (zero injection when count is 0). */
  libraryMedia?: ProjectLibraryMediaPointer;
}

export interface AppProjectOverviewItem {
  id: string;
  name: string;
  aspectRatio: string;
  duration: number;
  source: string;
  boundBrandName?: string | null;
  referenceCount?: number;
  hasRunningSession?: boolean;
  updatedAt: number;
}

export interface AppBrandOverviewItem {
  id: string;
  name: string;
  tagline: string;
  version: number;
  primaryHexes: string[];
  displayFont: string;
}

export interface AppLibraryOverview {
  roots: Array<{ id: string; name: string; kind: string; readOnly: boolean; itemCount: number }>;
  totalItems: number;
  totalFolders: number;
  auditGaps?: {
    uncategorized: number;
    missingDescription: number;
    untagged: number;
    duplicates: number;
  };
}

export interface AppExecutionContext {
  appAgentDir: string;
  totalProjects: number;
  recentProjects: AppProjectOverviewItem[];
  brandKits: AppBrandOverviewItem[];
  library: AppLibraryOverview;
  resolveMentionDetail?: (mention: ContextMention) => string | null;
}

export interface AppMcpInvoker {
  invoke(
    toolName: string,
    args: Record<string, unknown>,
    ctx: { callerSessionId: string; turnId: string; signal?: AbortSignal },
  ): Promise<unknown>;
}

export interface AgentOrchestratorOptions {
  store: SessionStoreAdapter;
  snapshots?: SnapshotAdapter;
  mcpInvoker?: McpInvoker;
  appMcpInvoker?: AppMcpInvoker;
  getProjectContext: (
    projectId: string,
  ) => Promise<ProjectExecutionContext | null> | ProjectExecutionContext | null;
  getAppContext?: () => Promise<AppExecutionContext> | AppExecutionContext;
  onAppTurnSettled?: (info: {
    sessionId: string;
    turnId: string;
    status: "completed" | "failed" | "cancelled";
  }) => Promise<AppTurnActionSummary | null> | AppTurnActionSummary | null;
  getSkills?: () => Promise<SkillInfo[]> | SkillInfo[];
  adapters?: Partial<Record<AgentProviderId, CodingAgentAdapter>>;
  mcpServerUrl?: string;
  mcpSecret?: string;
  mcpCliPath?: string;
  mcpConfigsDir?: string;
  getEnvOverrides?: () => Record<string, string>;
  onSessionEvent?: (event: AgentStreamEvent) => void;
  onProjectAbort?: (projectId: string, reason: string) => void;
  enableSandbox?: boolean;
}

export interface EnqueueOrRunResult {
  action: "started" | "steered" | "queued";
  turnId?: string;
  queuedItem?: QueuedTurnItem;
  queue: QueuedTurnItem[];
}

export type OrchestratorSendInput = SendMessageRequest & {
  pendingEdits?: PendingVideoEdit[];
  playheadTime?: number;
  compositionPath?: string;
  dispatchDepth?: number;
};
