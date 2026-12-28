import type {
  AgentProviderId,
  AgentStatusInfo,
  AgentStreamEvent,
  AgentStreamEventType,
  AgentTurn,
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
  projectId: string;
  projectDir: string;
  session: ChatSession;
  turn: AgentTurn;
  prompt: string;
  rawPrompt?: string;
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  activeSkillsInfo?: SkillInfo[];
  mcpConfigPath: string;
  mcpEnv?: Record<string, string>;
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
}

export interface McpInvoker {
  invoke(
    projectId: string,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<McpInvokeResult | unknown>;
}

export interface ProjectExecutionContext {
  projectDir: string;
  playhead?: number;
  compositionPath?: string;
}

export interface AgentOrchestratorOptions {
  store: SessionStoreAdapter;
  snapshots?: SnapshotAdapter;
  mcpInvoker?: McpInvoker;
  getProjectContext: (
    projectId: string,
  ) => Promise<ProjectExecutionContext | null> | ProjectExecutionContext | null;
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
};
