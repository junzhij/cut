import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getSessionScope,
  type AgentProviderId,
  type AgentStatusInfo,
  type AgentStreamEvent,
  type AgentStreamEventType,
  type AgentTurn,
  type AppTurnActionSummary,
  type ChatSession,
  type PendingVideoEdit,
  type PermissionDecision,
  type PermissionRequestPayload,
  type QueuedTurnItem,
  type SessionScope,
  type SkillInfo,
} from "@cut/shared";
import { AntigravityAcpAdapter } from "./adapters/antigravity.js";
import { ClaudeAdapter } from "./adapters/claude.js";
import { CodexAdapter } from "./adapters/codex.js";
import { OpenCodeAdapter } from "./adapters/opencode.js";
import { SandboxAdapter } from "./adapters/sandbox.js";
import { isSandboxEnabled, probeAllAgents, resolveBinaryPath } from "./probe.js";
import { buildAgentPrompt, buildAppAgentPrompt } from "./promptBuilder.js";
import { sanitizeStreamEventPayload } from "./sanitizeStreamEvent.js";
import type {
  AgentOrchestratorOptions,
  AppExecutionContext,
  CodingAgentAdapter,
  EnqueueOrRunResult,
  OrchestratorSendInput,
  ProbeAgentOptions,
  ProjectExecutionContext,
} from "./types.js";

interface ActiveRun {
  turnId: string;
  projectId: string | null;
  abortController: AbortController;
  cancelReason?: "cancelled" | "steered";
  done: Promise<void>;
}

interface PendingPermissionEntry {
  sessionId: string;
  turnId: string;
  toolName: string;
  commandPattern: string | null;
  resolve: (decision: PermissionDecision) => void;
  reject: (err: Error) => void;
}

function defaultMcpCliPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "../../mcp-studio/dist/cli.js");
}

function defaultMcpConfigsDir(): string {
  return join(homedir(), ".cut", "mcp-configs");
}

function normalizeDispatchDepth(depth: number | undefined): number {
  return typeof depth === "number" && Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : 0;
}

export class AgentOrchestrator {
  private readonly adapters: Map<AgentProviderId, CodingAgentAdapter>;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, QueuedTurnItem[]>();
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>();
  private readonly sessionLocks = new Map<string, Promise<unknown>>();
  private readonly pendingDrains = new Map<string, Promise<void>>();
  /** Dispatch depth belongs to one turn; queued turns keep theirs here until they start. */
  private readonly queuedDispatchDepths = new Map<string, number>();
  private readonly options: AgentOrchestratorOptions;

  constructor(options: AgentOrchestratorOptions) {
    this.options = options;
    this.adapters = new Map<AgentProviderId, CodingAgentAdapter>([
      ["sandbox", options.adapters?.sandbox ?? new SandboxAdapter()],
      ["antigravity", options.adapters?.antigravity ?? new AntigravityAcpAdapter()],
      ["claude", options.adapters?.claude ?? new ClaudeAdapter()],
      ["codex", options.adapters?.codex ?? new CodexAdapter()],
      ["opencode", options.adapters?.opencode ?? new OpenCodeAdapter()],
    ]);
  }

  isSandboxAllowed(): boolean {
    return this.options.enableSandbox ?? isSandboxEnabled();
  }

  getAdapter(id: AgentProviderId): CodingAgentAdapter {
    if (id === "sandbox" && !this.isSandboxAllowed()) {
      throw new Error(
        "Cut Sandbox is only available in development mode (start with bun run dev or set CUT_ENABLE_SANDBOX=1).",
      );
    }
    const adapter = this.adapters.get(id);
    if (!adapter) {
      throw new Error(`Unknown agent provider: ${id}`);
    }
    return adapter;
  }

  async probeAgents(options: ProbeAgentOptions = {}): Promise<AgentStatusInfo[]> {
    const includeSandbox = this.isSandboxAllowed();
    const probeOpts: ProbeAgentOptions = {
      forceRefresh: options.forceRefresh,
      envOverrides: options.envOverrides ?? this.options.getEnvOverrides?.(),
    };
    const probes = [
      this.getAdapter("antigravity").probeStatus(probeOpts),
      this.getAdapter("claude").probeStatus(probeOpts),
      this.getAdapter("codex").probeStatus(probeOpts),
      this.getAdapter("opencode").probeStatus(probeOpts),
    ];
    if (includeSandbox) {
      probes.unshift(this.getAdapter("sandbox").probeStatus(probeOpts));
    }
    const list = await Promise.all(probes);
    return list.length > 0 ? list : probeAllAgents({ ...probeOpts, includeSandbox });
  }

  isRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId);
  }

  getQueue(sessionId: string): QueuedTurnItem[] {
    return [...(this.queues.get(sessionId) ?? [])];
  }

  getActiveTurnId(sessionId: string): string | null {
    return this.activeRuns.get(sessionId)?.turnId ?? null;
  }

  private withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.sessionLocks.get(sessionId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.sessionLocks.set(sessionId, tail);
    return next;
  }

  async waitForSessionIdle(sessionId: string): Promise<void> {
    while (true) {
      const lock = this.sessionLocks.get(sessionId);
      if (lock) {
        await lock;
      }
      const active = this.activeRuns.get(sessionId);
      if (active) {
        await active.done;
        continue;
      }
      const drain = this.pendingDrains.get(sessionId);
      if (drain) {
        await drain;
        continue;
      }
      if (!this.sessionLocks.get(sessionId) || this.sessionLocks.get(sessionId) === lock) {
        return;
      }
    }
  }

  private async emitEvent(
    sessionId: string,
    turnId: string | null,
    type: AgentStreamEventType,
    payload: Record<string, unknown>,
  ): Promise<AgentStreamEvent> {
    const cleanPayload = sanitizeStreamEventPayload(type, payload);
    const event = await this.options.store.appendEvent(sessionId, turnId, type, cleanPayload);
    this.options.onSessionEvent?.(event);
    return event;
  }

  public writeSessionMcpConfigs(
    sessionId: string,
    projectId: string | null,
    dispatchDepth = 0,
    scope: SessionScope = "project",
  ): { mcpConfigPath: string; openCodeConfigPath: string; mcpEnv: Record<string, string> } {
    const dir = this.options.mcpConfigsDir ?? defaultMcpConfigsDir();
    mkdirSync(dir, { recursive: true });

    const mcpCliPath = this.options.mcpCliPath ?? defaultMcpCliPath();
    const bunCmd = resolveBinaryPath("bun") ?? "bun";
    const mcpServerUrl = this.options.mcpServerUrl ?? "http://127.0.0.1:4310";
    const mcpSecret = this.options.mcpSecret ?? "";

    const mcpEnv: Record<string, string> =
      scope === "app"
        ? {
            CUT_MCP_SESSION_ID: sessionId,
            CUT_MCP_DISPATCH_DEPTH: "0",
            CUT_MCP_SERVER_URL: mcpServerUrl,
            CUT_MCP_SECRET: mcpSecret,
          }
        : {
            CUT_MCP_PROJECT_ID: projectId ?? "",
            CUT_MCP_SESSION_ID: sessionId,
            CUT_MCP_DISPATCH_DEPTH: String(Math.max(0, Math.floor(dispatchDepth))),
            CUT_MCP_SERVER_URL: mcpServerUrl,
            CUT_MCP_SECRET: mcpSecret,
          };

    const mcpConfigPath = join(dir, `${sessionId}.json`);
    const mcpServers =
      scope === "app"
        ? {
            cut_app: {
              command: bunCmd,
              args: [mcpCliPath, "--scope=app"],
              env: mcpEnv,
            },
          }
        : {
            cut_studio: {
              command: bunCmd,
              args: [mcpCliPath],
              env: mcpEnv,
            },
            cut_app: {
              command: bunCmd,
              args: [mcpCliPath, "--scope=app"],
              env: mcpEnv,
            },
          };

    writeFileSync(
      mcpConfigPath,
      JSON.stringify({ mcpServers }, null, 2),
      "utf8",
    );

    const openCodeConfigPath = join(dir, `${sessionId}.opencode.json`);
    const openCodeMcp =
      scope === "app"
        ? {
            cut_app: {
              type: "local",
              command: [bunCmd, mcpCliPath, "--scope=app"],
              environment: mcpEnv,
              enabled: true,
            },
          }
        : {
            cut_studio: {
              type: "local",
              command: [bunCmd, mcpCliPath],
              environment: mcpEnv,
              enabled: true,
            },
            cut_app: {
              type: "local",
              command: [bunCmd, mcpCliPath, "--scope=app"],
              environment: mcpEnv,
              enabled: true,
            },
          };

    writeFileSync(
      openCodeConfigPath,
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: openCodeMcp,
          ...(scope === "app"
            ? { permission: { external_directory: "deny" } }
            : {}),
        },
        null,
        2,
      ),
      "utf8",
    );

    return { mcpConfigPath, openCodeConfigPath, mcpEnv };
  }

  async send(sessionId: string, input: OrchestratorSendInput): Promise<EnqueueOrRunResult> {
    return this.withSessionLock(sessionId, async () => {
      const session = await this.options.store.getSession(sessionId);
      if (!session) {
        throw new Error(`Session not found: ${sessionId}`);
      }

      // Apply optional session configuration overrides
      const targetAgentId = input.agentId ?? session.agentId;
      if (targetAgentId === "sandbox" && !this.isSandboxAllowed()) {
        throw new Error(
          "Cut Sandbox is only available in development mode (start with bun run dev or set CUT_ENABLE_SANDBOX=1).",
        );
      }

      const sessionPatch: Partial<ChatSession> = {};
      if (input.agentId && input.agentId !== session.agentId) {
        sessionPatch.agentId = input.agentId;
        sessionPatch.cliSessionId = null;
      } else if (targetAgentId !== "sandbox" && session.cliSessionId?.startsWith("sandbox-")) {
        sessionPatch.cliSessionId = null;
      }
      if (input.model && input.model !== session.model) {
        sessionPatch.model = input.model;
      }
      if (input.permissionMode && input.permissionMode !== session.permissionMode) {
        sessionPatch.permissionMode = input.permissionMode;
      }
      if (input.thinkingEffort && input.thinkingEffort !== session.thinkingEffort) {
        sessionPatch.thinkingEffort = input.thinkingEffort;
      }
      if (input.activeSkills) {
        sessionPatch.activeSkills = input.activeSkills;
      }

      if (Object.keys(sessionPatch).length > 0) {
        sessionPatch.updatedAt = Date.now();
        await this.options.store.updateSession(sessionId, sessionPatch);
      }

      let updatedSession: ChatSession = { ...session, ...sessionPatch };
      const mode = input.mode ?? "send";
      const active = this.activeRuns.get(sessionId);

      if (active) {
        if (mode === "queue") {
          const queuedItem: QueuedTurnItem = {
            id: crypto.randomUUID(),
            prompt: input.prompt,
            pendingEdits: input.pendingEdits ?? [],
            mentions: input.mentions ?? [],
            appViewContext: input.appViewContext ?? null,
            createdAt: Date.now(),
          };
          const list = this.queues.get(sessionId) ?? [];
          list.push(queuedItem);
          const queuedDepth = normalizeDispatchDepth(input.dispatchDepth);
          if (queuedDepth > 0) this.queuedDispatchDepths.set(queuedItem.id, queuedDepth);
          this.queues.set(sessionId, list);
          await this.emitEvent(sessionId, null, "queue_updated", {
            queue: [...list],
          });
          return {
            action: "queued",
            queuedItem,
            queue: [...list],
          };
        }

        if (mode === "steer") {
          while (this.activeRuns.has(sessionId)) {
            const current = this.activeRuns.get(sessionId)!;
            current.cancelReason = "steered";
            current.abortController.abort();
            if (current.projectId) {
              this.options.onProjectAbort?.(current.projectId, "Turn steered");
            }
            await current.done;
          }
          // Re-fetch latest session so cliSessionId / lastSeq reflect the cancelled turn
          const refreshed = await this.options.store.getSession(sessionId);
          if (refreshed) {
            updatedSession = { ...refreshed, ...sessionPatch };
          }
          const turnId = await this.startTurn(updatedSession, input);
          return {
            action: "steered",
            turnId,
            queue: this.getQueue(sessionId),
          };
        }

        throw new Error(
          `Session ${sessionId} already has a running turn. Use mode "steer" or "queue".`,
        );
      }

      const turnId = await this.startTurn(updatedSession, input);
      return {
        action: "started",
        turnId,
        queue: this.getQueue(sessionId),
      };
    });
  }

  async cancel(sessionId: string): Promise<boolean> {
    return this.withSessionLock(sessionId, async () => {
      const active = this.activeRuns.get(sessionId);
      if (!active) return false;
      active.cancelReason = "cancelled";
      active.abortController.abort();
      if (active.projectId) {
        this.options.onProjectAbort?.(active.projectId, "Turn cancelled");
      }
      await active.done;
      return true;
    });
  }

  async resolvePermission(
    sessionId: string,
    requestId: string,
    decision: PermissionDecision,
  ): Promise<boolean> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending || pending.sessionId !== sessionId) {
      return false;
    }

    this.pendingPermissions.delete(requestId);

    if (decision === "allow_session" || decision === "deny") {
      await this.options.store.savePermissionRule(
        sessionId,
        pending.toolName,
        pending.commandPattern,
        decision,
      );
    }

    await this.options.store.resolvePermissionRequest?.(requestId, decision, Date.now());
    await this.emitEvent(sessionId, pending.turnId, "permission_resolved", {
      requestId,
      turnId: pending.turnId,
      decision,
    });

    pending.resolve(decision);
    return true;
  }

  private async startTurn(session: ChatSession, input: OrchestratorSendInput): Promise<string> {
    const turnId = crypto.randomUUID();
    const abortController = new AbortController();
    let emitQueue: Promise<unknown> = Promise.resolve();
    let cliSessionPersistQueue: Promise<unknown> = Promise.resolve();
    const unresolvedPermissionIds = new Set<string>();
    let shouldDrainOnSettle = false;

    const enqueueEmit = (type: AgentStreamEventType, payload: Record<string, unknown>) => {
      emitQueue = emitQueue
        .then(() => this.emitEvent(session.id, turnId, type, payload))
        .catch(() => {});
    };

    const scope = getSessionScope(session);

    const runPromise = (async () => {
      let postSnapshotOid: string | null = null;
      let diffSummary = null;
      let appSummary: AppTurnActionSummary | null = null;
      let finalSeq = session.lastSeq;
      let preSnapshotOid: string | null = null;
      let projectCtx: ProjectExecutionContext | null = null;
      let appCtx: AppExecutionContext | null = null;
      let workspaceDir = "";

      try {
        if (scope === "app") {
          appCtx =
            (await this.options.getAppContext?.()) ?? {
              appAgentDir: join(homedir(), ".cut", "app-agent"),
              totalProjects: 0,
              recentProjects: [],
              brandKits: [],
              library: { roots: [], totalItems: 0, totalFolders: 0 },
            };
          mkdirSync(appCtx.appAgentDir, { recursive: true });
          workspaceDir = appCtx.appAgentDir;
        } else {
          if (!session.projectId) {
            throw new Error(`Project session ${session.id} is missing projectId`);
          }
          projectCtx = await this.options.getProjectContext(session.projectId);
          if (!projectCtx) {
            throw new Error(`Project not found: ${session.projectId}`);
          }
          workspaceDir = projectCtx.projectDir;
        }

        const { mcpConfigPath, mcpEnv } = this.writeSessionMcpConfigs(
          session.id,
          scope === "app" ? null : session.projectId,
          scope === "app" ? 0 : normalizeDispatchDepth(input.dispatchDepth),
          scope,
        );
        const pendingEdits: PendingVideoEdit[] = scope === "app" ? [] : (input.pendingEdits ?? []);
        const mentions = input.mentions ?? [];
        const skillsCatalog: SkillInfo[] = (await this.options.getSkills?.()) ?? [];

        // Fetch prior conversation history BEFORE creating the current turn when CLI native resume
        // is unavailable (e.g. first turn after an interrupted turn or after switching agent providers).
        const conversationHistory =
          !session.cliSessionId && this.options.store.getConversationHistory
            ? await this.options.store.getConversationHistory(session.id, 8)
            : undefined;

        preSnapshotOid =
          scope === "project" && session.projectId && projectCtx && this.options.snapshots
            ? await this.options.snapshots.capturePreTurnSnapshot(
                session.projectId,
                projectCtx.projectDir,
              )
            : null;

        const now = Date.now();
        await this.options.store.updateSession(session.id, {
          isRunning: true,
          updatedAt: now,
        });

        const turn: AgentTurn = await this.options.store.createTurn({
          id: turnId,
          sessionId: session.id,
          seqStart: session.lastSeq + 1,
          status: "running",
          prompt: input.prompt,
          pendingEdits,
          mentions,
          preSnapshotOid,
          agentId: session.agentId,
          model: session.model,
          createdAt: now,
        });

        const startedEvent = await this.emitEvent(session.id, turnId, "turn_started", {
          turnId,
          prompt: input.prompt,
          agentId: session.agentId,
          model: session.model,
          preSnapshotOid,
          pendingEdits,
          mentions,
        });
        finalSeq = startedEvent.seq;
        await this.options.store.updateTurn(turnId, { seqStart: startedEvent.seq });

        if (abortController.signal.aborted) {
          throw new DOMException("Turn aborted", "AbortError");
        }

        const assembledPrompt =
          scope === "app"
            ? buildAppAgentPrompt({
                prompt: input.prompt,
                mentions,
                activeSkills: session.activeSkills,
                skillsCatalog,
                appContext: appCtx,
                appViewContext: input.appViewContext ?? null,
                conversationHistory,
              })
            : buildAgentPrompt({
                prompt: input.prompt,
                pendingEdits,
                mentions,
                activeSkills: session.activeSkills,
                skillsCatalog,
                playheadTime: input.playheadTime ?? projectCtx?.playhead,
                compositionPath: input.compositionPath ?? projectCtx?.compositionPath,
                boundBrandKit: projectCtx?.boundBrandKit ?? null,
                projectReferences: projectCtx?.projectReferences,
                libraryMedia: projectCtx?.libraryMedia,
                conversationHistory,
              });

        const adapter = this.getAdapter(session.agentId);

        const requestPermission = async (
          req: Omit<PermissionRequestPayload, "requestId" | "turnId" | "status">,
        ): Promise<PermissionDecision> => {
          if (abortController.signal.aborted) {
            throw new DOMException("Turn aborted", "AbortError");
          }

          const commandPattern = req.command ?? null;
          const cached = await this.options.store.getPermissionRule(
            session.id,
            req.toolName,
            commandPattern,
          );
          if (cached === "allow_session" || cached === "deny") {
            return cached;
          }

          const requestId = crypto.randomUUID();
          const payload: PermissionRequestPayload = {
            requestId,
            turnId,
            toolName: req.toolName,
            command: req.command,
            filePath: req.filePath,
            description: req.description,
            riskLevel: req.riskLevel,
            status: "pending",
          };

          await this.options.store.createPermissionRequest?.(session.id, payload);
          unresolvedPermissionIds.add(requestId);
          await this.emitEvent(
            session.id,
            turnId,
            "permission_request",
            payload as unknown as Record<string, unknown>,
          );

          return new Promise<PermissionDecision>((resolveDecision, rejectDecision) => {
            const onAbort = () => {
              this.pendingPermissions.delete(requestId);
              rejectDecision(new DOMException("Turn aborted", "AbortError"));
            };

            abortController.signal.addEventListener("abort", onAbort, { once: true });

            this.pendingPermissions.set(requestId, {
              sessionId: session.id,
              turnId,
              toolName: req.toolName,
              commandPattern,
              resolve: (decision) => {
                unresolvedPermissionIds.delete(requestId);
                abortController.signal.removeEventListener("abort", onAbort);
                resolveDecision(decision);
              },
              reject: (err) => {
                abortController.signal.removeEventListener("abort", onAbort);
                rejectDecision(err);
              },
            });
          });
        };

        const invokeMcpTool =
          scope === "app"
            ? this.options.appMcpInvoker
              ? (toolName: string, args: Record<string, unknown>) =>
                  this.options.appMcpInvoker!.invoke(toolName, args, {
                    callerSessionId: session.id,
                    turnId,
                    signal: abortController.signal,
                  })
              : undefined
            : session.projectId && this.options.mcpInvoker
              ? (toolName: string, args: Record<string, unknown>) =>
                  this.options.mcpInvoker!.invoke(
                    session.projectId!,
                    toolName,
                    args,
                    abortController.signal,
                  )
              : undefined;

        let persistedCliSessionId: string | null = session.cliSessionId ?? null;
        const persistCliSessionId = (nextId: string) => {
          const clean = nextId.trim();
          if (!clean || clean === persistedCliSessionId) return;
          persistedCliSessionId = clean;
          cliSessionPersistQueue = cliSessionPersistQueue
            .then(() =>
              this.options.store.updateSession(session.id, {
                cliSessionId: clean,
                updatedAt: Date.now(),
              }),
            )
            .catch(() => {});
        };

        const envOverrides = this.options.getEnvOverrides?.();
        const result = await adapter.runTurn({
          projectId: session.projectId,
          projectDir: workspaceDir,
          session,
          turn,
          prompt: assembledPrompt,
          rawPrompt: input.prompt,
          pendingEdits,
          mentions,
          appViewContext: input.appViewContext ?? null,
          activeSkillsInfo: skillsCatalog.filter((s) => session.activeSkills.includes(s.name)),
          mcpConfigPath,
          mcpEnv,
          envOverrides,
          abortSignal: abortController.signal,
          invokeMcpTool,
          requestPermission,
          emit: enqueueEmit,
          onCliSessionId: persistCliSessionId,
        });

        await emitQueue;
        if (result.cliSessionId && result.cliSessionId !== persistedCliSessionId) {
          persistCliSessionId(result.cliSessionId);
        }
        await cliSessionPersistQueue;

        if (scope === "project" && session.projectId && projectCtx && this.options.snapshots) {
          const snap = await this.options.snapshots.capturePostTurnSnapshot(
            session.projectId,
            projectCtx.projectDir,
            preSnapshotOid,
          );
          postSnapshotOid = snap.postOid;
          diffSummary = snap.diffSummary;
          if (diffSummary) {
            const diffEv = await this.emitEvent(session.id, turnId, "turn_diff", {
              turnId,
              diffSummary,
            });
            finalSeq = diffEv.seq;
          }
        }

        if (scope === "app" && this.options.onAppTurnSettled) {
          appSummary = await this.options.onAppTurnSettled({
            sessionId: session.id,
            turnId,
            status: "completed",
          });
          if (appSummary && appSummary.totalActions > 0) {
            const summaryEv = await this.emitEvent(session.id, turnId, "app_turn_summary", {
              turnId,
              summary: appSummary,
            });
            finalSeq = summaryEv.seq;
          }
        }

        if (result.usage) {
          const usageEv = await this.emitEvent(session.id, turnId, "usage", {
            turnId,
            usage: result.usage,
          });
          finalSeq = usageEv.seq;
        }

        const doneEv = await this.emitEvent(session.id, turnId, "turn_completed", {
          turnId,
          status: "completed",
          postSnapshotOid,
          diffSummary,
          appSummary,
          usage: result.usage ?? null,
        });
        finalSeq = doneEv.seq;

        await this.options.store.updateTurn(turnId, {
          status: "completed",
          seqEnd: finalSeq,
          postSnapshotOid,
          diffSummary,
          appSummary,
          usage: result.usage ?? null,
          completedAt: Date.now(),
        });
      } catch (err) {
        await emitQueue;
        await cliSessionPersistQueue;

        const isAborted =
          abortController.signal.aborted ||
          (err instanceof DOMException && err.name === "AbortError");

        if (scope === "project" && session.projectId && this.options.snapshots && projectCtx) {
          try {
            const snap = await this.options.snapshots.capturePostTurnSnapshot(
              session.projectId,
              projectCtx.projectDir,
              preSnapshotOid,
            );
            postSnapshotOid = snap.postOid;
            diffSummary = snap.diffSummary;
          } catch {
            // ignore snapshot error on failure/cancel
          }
        }

        if (scope === "app" && this.options.onAppTurnSettled) {
          try {
            appSummary = await this.options.onAppTurnSettled({
              sessionId: session.id,
              turnId,
              status: isAborted ? "cancelled" : "failed",
            });
            if (appSummary && appSummary.totalActions > 0) {
              const summaryEv = await this.emitEvent(session.id, turnId, "app_turn_summary", {
                turnId,
                summary: appSummary,
              });
              finalSeq = summaryEv.seq;
            }
          } catch {
            // ignore summary aggregation error on failure/cancel
          }
        }

        if (isAborted) {
          const reason = this.activeRuns.get(session.id)?.cancelReason ?? "cancelled";
          let autoRolledBack = false;
          if (
            reason === "cancelled" &&
            scope === "project" &&
            session.projectId &&
            projectCtx &&
            preSnapshotOid &&
            diffSummary &&
            diffSummary.files.length > 0 &&
            this.options.snapshots?.rollbackToSnapshot
          ) {
            try {
              await this.options.snapshots.rollbackToSnapshot(
                session.projectId,
                projectCtx.projectDir,
                preSnapshotOid,
              );
              autoRolledBack = true;
            } catch {
              // ignore rollback error so cancellation still settles cleanly
            }
          }
          const cancelEv = await this.emitEvent(session.id, turnId, "turn_cancelled", {
            turnId,
            reason,
            postSnapshotOid: autoRolledBack ? preSnapshotOid : postSnapshotOid,
            diffSummary,
            appSummary,
            autoRolledBack,
          });
          finalSeq = cancelEv.seq;

          await this.options.store.updateTurn(turnId, {
            status: "cancelled",
            seqEnd: finalSeq,
            postSnapshotOid: autoRolledBack ? preSnapshotOid : postSnapshotOid,
            diffSummary,
            appSummary,
            completedAt: Date.now(),
          });
        } else {
          const message = err instanceof Error ? err.message : String(err);
          const failEv = await this.emitEvent(session.id, turnId, "turn_failed", {
            turnId,
            error: message,
            postSnapshotOid,
            diffSummary,
            appSummary,
          });
          finalSeq = failEv.seq;

          await this.options.store.updateTurn(turnId, {
            status: "failed",
            error: message,
            seqEnd: finalSeq,
            postSnapshotOid,
            diffSummary,
            appSummary,
            completedAt: Date.now(),
          });
        }
      } finally {
        const activeEntry = this.activeRuns.get(session.id);
        const cancelReason = activeEntry?.cancelReason;
        shouldDrainOnSettle = cancelReason !== "steered" && cancelReason !== "cancelled";
        this.activeRuns.delete(session.id);

        // Reject & resolve any orphaned/aborted permission requests for this turn
        for (const [reqId, entry] of this.pendingPermissions.entries()) {
          if (entry.turnId === turnId) {
            this.pendingPermissions.delete(reqId);
            entry.reject(new DOMException("Turn ended", "AbortError"));
          }
        }
        for (const reqId of unresolvedPermissionIds) {
          unresolvedPermissionIds.delete(reqId);
          await this.options.store.resolvePermissionRequest?.(reqId, "deny", Date.now());
          try {
            await this.emitEvent(session.id, turnId, "permission_resolved", {
              requestId: reqId,
              turnId,
              decision: "deny",
            });
          } catch {
            // ignore if session no longer active
          }
        }

        await this.options.store.updateSession(session.id, {
          isRunning: false,
          updatedAt: Date.now(),
        });
      }
    })();

    const drainAfterTurn = runPromise
      .then(async () => {
        if (!shouldDrainOnSettle) return;
        await this.withSessionLock(session.id, async () => {
          if (this.activeRuns.has(session.id)) return;
          const queue = this.queues.get(session.id);
          if (!queue || queue.length === 0) return;
          const nextItem = queue.shift()!;
          if (queue.length === 0) {
            this.queues.delete(session.id);
          }
          await this.emitEvent(session.id, null, "queue_updated", {
            queue: [...(this.queues.get(session.id) ?? [])],
          });
          const latestSession = await this.options.store.getSession(session.id);
          if (latestSession) {
            const dispatchDepth = this.queuedDispatchDepths.get(nextItem.id);
            this.queuedDispatchDepths.delete(nextItem.id);
            await this.startTurn(latestSession, {
              dispatchDepth,
              prompt: nextItem.prompt,
              pendingEdits: nextItem.pendingEdits,
              mentions: nextItem.mentions,
              appViewContext: nextItem.appViewContext,
            });
          }
        });
      })
      .catch(() => undefined)
      .finally(() => {
        if (this.pendingDrains.get(session.id) === drainAfterTurn) {
          this.pendingDrains.delete(session.id);
        }
      });

    this.pendingDrains.set(session.id, drainAfterTurn);

    this.activeRuns.set(session.id, {
      turnId,
      projectId: session.projectId,
      abortController,
      done: runPromise,
    });

    return turnId;
  }
}
