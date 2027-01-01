import {
  AgentOrchestrator,
  isSandboxEnabled,
  probeAllAgents,
  resolveDefaultAgentId,
  type AgentOrchestratorOptions,
  type SessionStoreAdapter,
  type SnapshotAdapter,
} from "@cut/agent-bridge";
import {
  BRAND_KIT_PRESETS,
  getSessionScope,
  type AgentProviderId,
  type AgentStreamEvent,
  type ChatSession,
  type DispatchedSubtaskTelemetry,
  type PendingVideoEdit,
  type PermissionDecision,
  type PermissionMode,
  type SendMessageRequest,
  type SessionClientWsMessage,
  type SessionServerWsMessage,
  type ThinkingEffort,
} from "@cut/shared";
import type { ServerWebSocket } from "bun";
import { Hono } from "hono";
import { existsSync } from "node:fs";
import type { CutServerContext, CutWsData, CutWsRouteHandler } from "../app.js";
import { ensureAppAgentWorkspace } from "../mcp/appAgentWorkspace.js";
import type { AppMcpHandlers } from "../mcp/appMcpHandlers.js";
import type { AppUndoJournalService } from "../mcp/appUndoJournal.js";
import type { HeadlessStudioExecutor } from "../mcp/headlessStudioExecutor.js";
import type { McpRouter } from "../mcp/mcpRouter.js";
import {
  getBoundProjectBrandKitPointer,
  getProjectReferenceSummariesReadOnly,
  PROJECT_MEDIA_INDEX_PATH,
  syncLibraryMediaManifest,
} from "../media/index.js";
import { syncAgentGuide } from "../projects/agentGuide.js";

interface SessionSubscriber {
  ws: ServerWebSocket<CutWsData>;
  sessionId: string;
  projectId: string | null;
  buffering: boolean;
  buffer: AgentStreamEvent[];
}

export interface SessionRoutesDeps {
  ctx: CutServerContext;
  mcpRouter: McpRouter;
  headlessExecutor: HeadlessStudioExecutor;
  appUndoJournal?: AppUndoJournalService;
  orchestratorOptions?: Partial<AgentOrchestratorOptions>;
}

const PERMISSION_RANK: Record<PermissionMode, number> = { ask: 0, auto: 1, full_access: 2 };

export interface SessionDispatchTaskInput {
  projectId: string;
  prompt: string;
  sessionId?: string;
  title?: string;
  agentId?: AgentProviderId;
  model?: string;
  permissionMode?: PermissionMode;
  thinkingEffort?: ThinkingEffort;
  activeSkills?: string[];
  mode?: "enqueue" | "steer";
  callerSessionId?: string;
  callerTurnId?: string;
  dispatchDepth?: number;
}

export interface SessionTurnOverview {
  id: string;
  status: string;
  prompt: string;
  assistantText?: string;
  toolSummary?: string[];
  diffSummary?: unknown;
  usage?: unknown;
  error: string | null;
  createdAt: number;
  completedAt?: number | null;
}

export interface SessionController {
  app: Hono;
  wsHandler: CutWsRouteHandler;
  getOrchestrator: () => AgentOrchestrator;
  setAppMcpHandlers: (handlers: AppMcpHandlers | null) => void;
  listAppSessions: () => Promise<ChatSession[]>;
  listProjectSessions: (projectId: string) => Promise<ChatSession[]>;
  getSessionDetail: (
    sessionId: string,
    opts?: { includeTurns?: boolean; turnLimit?: number },
  ) => Promise<{
    session: ChatSession;
    queue: unknown[];
    pendingPermissions: unknown[];
    turns?: SessionTurnOverview[];
  } | null>;
  /** True once the session has nothing left to run, or waits for the user's permission. */
  isSessionSettled: (sessionId: string) => boolean;
  dispatchTask: (input: SessionDispatchTaskInput) => Promise<{
    session: ChatSession;
    action: "started" | "steered" | "queued";
    turnId?: string;
    queuedItem?: unknown;
  }>;
  shutdown: () => Promise<void>;
}

function sendWsMessage(ws: ServerWebSocket<CutWsData>, msg: SessionServerWsMessage): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // ignore closed socket
  }
}

function unwrapCleanToolName(rawName: string, rawArgs?: unknown): string {
  let name = rawName.trim() || "tool";
  if (
    /^call_mcp_tool$/i.test(name) &&
    rawArgs &&
    typeof rawArgs === "object" &&
    !Array.isArray(rawArgs)
  ) {
    const rec = rawArgs as Record<string, unknown>;
    const inner =
      typeof rec.ToolName === "string"
        ? rec.ToolName
        : typeof rec.toolName === "string"
          ? rec.toolName
          : null;
    if (inner && inner.trim()) name = inner.trim();
  }
  const prefixed =
    /^(?:mcp__cut_(?:studio|app|library)__|cut_(?:studio|app|library)[:/.])((?:studio|library|brand|project)_[a-z0-9_]+)$/i.exec(
      name,
    );
  return prefixed?.[1] ?? name;
}

interface DispatchedSubtaskLink {
  telemetry: DispatchedSubtaskTelemetry;
  expectedPrompt: string;
  thinkingBuf: string;
  textBuf: string;
  lastDeltaEmitAt: number;
  deltaTimer: ReturnType<typeof setTimeout> | null;
}

export function createSessionController(deps: SessionRoutesDeps): SessionController {
  const { ctx, mcpRouter, headlessExecutor, appUndoJournal } = deps;
  const { db, projectsRepo, sessionsRepo, pendingEditsRepo, shadowGit, skillsService, tokenStore } =
    ctx;

  let appMcpHandlersRef: AppMcpHandlers | null = null;
  const subscribersBySession = new Map<string, Set<SessionSubscriber>>();
  const touchedSessionIds = new Set<string>();
  const dispatchedByChildTurnId = new Map<string, DispatchedSubtaskLink>();
  const pendingDispatchedByChildSession = new Map<string, DispatchedSubtaskLink[]>();
  let shuttingDown = false;

  const broadcastEventRaw = (event: AgentStreamEvent) => {
    const subs = subscribersBySession.get(event.sessionId);
    if (!subs || subs.size === 0) return;
    for (const sub of subs) {
      if (sub.buffering) {
        sub.buffer.push(event);
      } else {
        sendWsMessage(sub.ws, { type: "event", event });
      }
    }
  };

  const emitSubtaskTelemetry = (link: DispatchedSubtaskLink, immediate: boolean) => {
    if (shuttingDown) {
      if (link.deltaTimer) {
        clearTimeout(link.deltaTimer);
        link.deltaTimer = null;
      }
      return;
    }
    if (!immediate) {
      if (link.deltaTimer) return;
      const elapsed = Date.now() - link.lastDeltaEmitAt;
      const waitMs = Math.max(25, 240 - elapsed);
      link.deltaTimer = setTimeout(() => {
        link.deltaTimer = null;
        emitSubtaskTelemetry(link, true);
      }, waitMs);
      return;
    }
    if (link.deltaTimer) {
      clearTimeout(link.deltaTimer);
      link.deltaTimer = null;
    }
    const parentSession = sessionsRepo.getById(link.telemetry.parentSessionId);
    if (!parentSession) return;
    link.lastDeltaEmitAt = Date.now();
    link.telemetry.updatedAt = link.lastDeltaEmitAt;
    try {
      const ev = sessionsRepo.appendStreamEvent(
        link.telemetry.parentSessionId,
        link.telemetry.parentTurnId,
        "subtask_progress",
        { ...link.telemetry } as unknown as Record<string, unknown>,
      );
      broadcastEventRaw(ev);
    } catch {
      // ignore if parent session deleted mid-flight
    }
  };

  const forwardChildTelemetryIfLinked = (event: AgentStreamEvent) => {
    if (event.type === "subtask_progress") return;

    let link = event.turnId ? dispatchedByChildTurnId.get(event.turnId) : undefined;
    if (!link && event.type === "turn_started" && event.turnId) {
      const queue = pendingDispatchedByChildSession.get(event.sessionId);
      if (queue && queue.length > 0) {
        const startedPrompt =
          typeof event.payload.prompt === "string" ? event.payload.prompt.trim() : "";
        let matchIdx = startedPrompt
          ? queue.findIndex((item) => item.expectedPrompt === startedPrompt)
          : -1;
        if (matchIdx < 0 && !startedPrompt) {
          matchIdx = 0;
        }
        if (matchIdx >= 0) {
          [link] = queue.splice(matchIdx, 1);
          if (queue.length === 0) pendingDispatchedByChildSession.delete(event.sessionId);
          if (link) {
            link.telemetry.childTurnId = event.turnId;
            dispatchedByChildTurnId.set(event.turnId, link);
          }
        }
      }
    }
    if (!link) return;

    switch (event.type) {
      case "turn_started": {
        link.telemetry.status = "running";
        emitSubtaskTelemetry(link, true);
        break;
      }
      case "thinking_delta": {
        const delta =
          typeof event.payload.text === "string"
            ? event.payload.text
            : typeof event.payload.delta === "string"
              ? event.payload.delta
              : "";
        if (delta) {
          link.thinkingBuf = `${link.thinkingBuf}${delta}`.slice(-400);
          link.telemetry.thinkingPreview = link.thinkingBuf.trim().slice(-140);
          emitSubtaskTelemetry(link, false);
        }
        break;
      }
      case "text_delta": {
        const delta =
          typeof event.payload.text === "string"
            ? event.payload.text
            : typeof event.payload.delta === "string"
              ? event.payload.delta
              : "";
        if (delta) {
          link.textBuf = `${link.textBuf}${delta}`.slice(-600);
          link.telemetry.assistantPreview = link.textBuf.trim().slice(-180);
          emitSubtaskTelemetry(link, false);
        }
        break;
      }
      case "tool_call_start": {
        const rawTool =
          typeof event.payload.toolName === "string"
            ? event.payload.toolName
            : typeof event.payload.name === "string"
              ? event.payload.name
              : "tool";
        link.telemetry.activeToolName = unwrapCleanToolName(
          rawTool,
          event.payload.args ?? event.payload.input,
        );
        link.telemetry.toolCount = (link.telemetry.toolCount ?? 0) + 1;
        emitSubtaskTelemetry(link, true);
        break;
      }
      case "tool_call_result": {
        link.telemetry.activeToolName = null;
        emitSubtaskTelemetry(link, false);
        break;
      }
      case "permission_request": {
        link.telemetry.status = "waiting_permission";
        link.telemetry.pendingPermission = {
          requestId: String(event.payload.requestId ?? ""),
          toolName: String(event.payload.toolName ?? "tool"),
          description: typeof event.payload.description === "string" ? event.payload.description : "",
          riskLevel: event.payload.riskLevel === "high" ? "high" : "medium",
        };
        emitSubtaskTelemetry(link, true);
        break;
      }
      case "permission_resolved": {
        link.telemetry.pendingPermission = null;
        if (link.telemetry.status === "waiting_permission") {
          link.telemetry.status = "running";
        }
        emitSubtaskTelemetry(link, true);
        break;
      }
      case "turn_diff": {
        if (event.payload.diffSummary) {
          link.telemetry.diffSummary =
            event.payload.diffSummary as DispatchedSubtaskTelemetry["diffSummary"];
          emitSubtaskTelemetry(link, true);
        }
        break;
      }
      case "turn_completed": {
        link.telemetry.status = "completed";
        link.telemetry.activeToolName = null;
        link.telemetry.pendingPermission = null;
        if (event.payload.diffSummary) {
          link.telemetry.diffSummary =
            event.payload.diffSummary as DispatchedSubtaskTelemetry["diffSummary"];
        }
        emitSubtaskTelemetry(link, true);
        if (event.turnId) dispatchedByChildTurnId.delete(event.turnId);
        break;
      }
      case "turn_failed": {
        link.telemetry.status = "failed";
        link.telemetry.activeToolName = null;
        link.telemetry.pendingPermission = null;
        link.telemetry.error =
          typeof event.payload.error === "string" ? event.payload.error : "Subtask failed";
        emitSubtaskTelemetry(link, true);
        if (event.turnId) dispatchedByChildTurnId.delete(event.turnId);
        break;
      }
      case "turn_cancelled": {
        link.telemetry.status = "cancelled";
        link.telemetry.activeToolName = null;
        link.telemetry.pendingPermission = null;
        emitSubtaskTelemetry(link, true);
        if (event.turnId) dispatchedByChildTurnId.delete(event.turnId);
        break;
      }
      default:
        break;
    }
  };

  const broadcastEvent = (event: AgentStreamEvent) => {
    broadcastEventRaw(event);
    forwardChildTelemetryIfLinked(event);
  };

  const unsubMcpStatus = mcpRouter.onStatusChange((projectId, status) => {
    for (const subs of subscribersBySession.values()) {
      for (const sub of subs) {
        if (sub.projectId === projectId && !sub.buffering) {
          sendWsMessage(sub.ws, { type: "mcp_status", status });
        }
      }
    }
  });

  const storeAdapter: SessionStoreAdapter = {
    getSession: (id) => (shuttingDown ? null : sessionsRepo.getById(id)),
    updateSession: (id, patch) => {
      if (shuttingDown) return;
      sessionsRepo.update(id, {
        title: patch.title,
        agentId: patch.agentId,
        model: patch.model,
        permissionMode: patch.permissionMode,
        thinkingEffort: patch.thinkingEffort,
        cliSessionId: patch.cliSessionId,
        activeSkills: patch.activeSkills,
        isRunning: patch.isRunning,
      });
    },
    createTurn: (turn) =>
      sessionsRepo.createTurn({
        id: turn.id,
        sessionId: turn.sessionId,
        seqStart: turn.seqStart,
        prompt: turn.prompt,
        pendingEdits: turn.pendingEdits,
        mentions: turn.mentions,
        preSnapshotOid: turn.preSnapshotOid,
        agentId: turn.agentId,
        model: turn.model,
      }),
    updateTurn: (turnId, patch) => {
      if (typeof patch.seqStart === "number") {
        db.query("UPDATE agent_turns SET seq_start = ? WHERE id = ?").run(patch.seqStart, turnId);
      }
      if (
        patch.status === "completed" ||
        patch.status === "failed" ||
        patch.status === "cancelled"
      ) {
        sessionsRepo.finishTurn(turnId, {
          status: patch.status,
          seqEnd: patch.seqEnd ?? 0,
          postSnapshotOid: patch.postSnapshotOid,
          diffSummary: patch.diffSummary,
          appSummary: patch.appSummary,
          usage: patch.usage,
          error: patch.error,
        });
      }
    },
    appendEvent: (sessionId, turnId, type, payload) =>
      sessionsRepo.appendStreamEvent(sessionId, turnId, type, payload),
    getPermissionRule: (sessionId, toolName, commandPattern) => {
      const rules = sessionsRepo.listPermissionRules(sessionId);
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i]!;
        if (r.toolName !== toolName) continue;
        if (!r.commandPattern || r.commandPattern === (commandPattern ?? undefined)) {
          return r.decision;
        }
      }
      return null;
    },
    savePermissionRule: (sessionId, toolName, commandPattern, decision) => {
      sessionsRepo.addPermissionRule(sessionId, toolName, decision, commandPattern ?? undefined);
    },
    createPermissionRequest: (sessionId, payload) => {
      sessionsRepo.createPermissionRequest(sessionId, payload);
    },
    resolvePermissionRequest: (requestId, decision) => {
      sessionsRepo.resolvePermissionRequest(requestId, decision);
    },
    getConversationHistory: (sessionId, limit = 8) => {
      const turns = sessionsRepo
        .listTurns(sessionId)
        .filter((t) => t.status !== "rolled_back")
        .slice(-Math.max(1, limit));
      if (turns.length === 0) return [];

      const minSeq = Math.max(0, (turns[0]?.seqStart ?? 1) - 1);
      const events = sessionsRepo.listStreamEventsAfterSeq(sessionId, minSeq);
      const eventsByTurn = new Map<string, AgentStreamEvent[]>();
      for (const ev of events) {
        if (!ev.turnId) continue;
        const list = eventsByTurn.get(ev.turnId);
        if (list) list.push(ev);
        else eventsByTurn.set(ev.turnId, [ev]);
      }

      return turns.map((turn) => {
        const turnEvents = eventsByTurn.get(turn.id) ?? [];
        const textParts: string[] = [];
        const tools: string[] = [];
        for (const ev of turnEvents) {
          if (ev.type === "text_delta") {
            const delta =
              typeof ev.payload.text === "string"
                ? ev.payload.text
                : typeof ev.payload.delta === "string"
                  ? ev.payload.delta
                  : "";
            if (delta) textParts.push(delta);
          } else if (ev.type === "tool_call_start") {
            const name =
              typeof ev.payload.toolName === "string"
                ? ev.payload.toolName
                : typeof ev.payload.name === "string"
                  ? ev.payload.name
                  : "";
            if (name && !tools.includes(name)) tools.push(name);
          }
        }
        return {
          prompt: turn.prompt,
          assistantText: textParts.join("").trim() || undefined,
          toolSummary: tools.length > 0 ? tools : undefined,
          status: turn.status,
          error: turn.error ?? null,
        };
      });
    },
  };

  const snapshotAdapter: SnapshotAdapter = {
    capturePreTurnSnapshot: (projectId, projectDir) =>
      shadowGit.capturePreTurnSnapshot(projectId, projectDir),
    capturePostTurnSnapshot: (projectId, projectDir, preOid) =>
      shadowGit.capturePostTurnSnapshot(projectId, projectDir, preOid ?? ""),
    rollbackToSnapshot: async (projectId, projectDir, targetOid) => {
      const res = await shadowGit.rollbackToSnapshot(projectId, projectDir, targetOid);
      ctx.studioHandle.invalidateProjectSignature(projectDir);
      ctx.studioHandle.emitFileChange(projectId, ".");
      return res;
    },
  };

  let orchestrator: AgentOrchestrator | null = null;
  const getOrchestrator = (): AgentOrchestrator => {
    if (!orchestrator) {
      orchestrator = new AgentOrchestrator({
        store: storeAdapter,
        snapshots: snapshotAdapter,
        mcpInvoker: {
          invoke: (projectId, toolName, args, signal) =>
            mcpRouter.invoke(projectId, toolName, args, signal),
        },
        appMcpInvoker: {
          invoke: async (toolName, args, invCtx) => {
            if (!appMcpHandlersRef) {
              return { ok: false, error: "Application MCP service is not mounted" };
            }
            return appMcpHandlersRef.invoke(toolName, args, {
              callerSessionId: invCtx.callerSessionId,
              turnId: invCtx.turnId,
              dispatchDepth: 0,
              signal: invCtx.signal,
            });
          },
        },
        getProjectContext: (projectId) => {
          const p = projectsRepo.getById(projectId);
          if (!p) return null;
          syncAgentGuide(p.dir);
          // Also lists files imported before Cut recorded them, and picks up edited library metadata.
          const libraryMedia = syncLibraryMediaManifest(ctx.libraryRepo, projectId, p.dir);
          return {
            projectDir: p.dir,
            playhead: headlessExecutor.getPlayhead(projectId),
            compositionPath: "index.html",
            boundBrandKit: getBoundProjectBrandKitPointer(p.dir),
            projectReferences: getProjectReferenceSummariesReadOnly(projectId, p.dir),
            libraryMedia: {
              count: libraryMedia.count,
              indexPath: libraryMedia.inventoryReady ? PROJECT_MEDIA_INDEX_PATH : null,
            },
          };
        },
        getAppContext: () => {
          const appAgentDir = ensureAppAgentWorkspace({
            appAgentDir: ctx.appAgentDir,
            skillsService,
          });
          const allProjects = ctx.projectService.listProjects();
          const recentProjects = allProjects.slice(0, 12).map((p) => {
            const onDisk = existsSync(p.dir);
            const brand = onDisk ? getBoundProjectBrandKitPointer(p.dir) : null;
            const refs = onDisk ? getProjectReferenceSummariesReadOnly(p.id, p.dir) : [];
            const projSessions = sessionsRepo.listByProject(p.id);
            return {
              id: p.id,
              name: p.name,
              aspectRatio: p.aspectRatio,
              duration: p.duration,
              source: p.source,
              boundBrandName: brand?.name ?? null,
              referenceCount: refs.length,
              hasRunningSession: projSessions.some(
                (s) => Boolean(orchestrator?.isRunning(s.id) || s.isRunning),
              ),
              updatedAt: p.updatedAt,
            };
          });
          const brandKits = ctx.globalBrandKitService.listBrandKits().map((k) => ({
            id: k.id,
            name: k.name,
            tagline: k.tagline,
            version: k.version,
            primaryHexes: k.colors.slice(0, 4).map((c) => c.hex),
            displayFont: k.typography.displayFont,
          }));
          const roots = ctx.globalLibraryService.listRoots().map((r) => ({
            id: r.id,
            name: r.name,
            kind: r.kind,
            readOnly: r.readOnly,
            itemCount: r.itemCount,
          }));
          const audit = ctx.globalLibraryService.auditLibrary({ sampleLimit: 4 });
          return {
            appAgentDir,
            totalProjects: allProjects.length,
            recentProjects,
            brandKits,
            library: {
              roots,
              totalItems: audit.totals.items,
              totalFolders: audit.totals.folders,
              auditGaps: {
                uncategorized: audit.gaps.uncategorizedManagedCount,
                missingDescription: audit.gaps.missingDescriptionCount,
                untagged: audit.gaps.untaggedCount,
                duplicates: audit.gaps.duplicateGroupCount,
              },
            },
            resolveMentionDetail: (mention) => {
              if (mention.kind === "project") {
                const p = projectsRepo.getById(mention.value);
                if (!p) return null;
                const brand = existsSync(p.dir) ? getBoundProjectBrandKitPointer(p.dir) : null;
                return `${p.aspectRatio} (${p.width}x${p.height} @ ${p.fps}fps, ${p.duration}s) · dir=${p.dir}${brand ? ` · boundBrand="${brand.name}"` : ""}`;
              }
              if (mention.kind === "library") {
                const item = ctx.globalLibraryService.repo.getItemById(mention.value, false);
                if (!item) return null;
                const specs = [
                  item.kind,
                  item.width && item.height ? `${item.width}x${item.height}` : "",
                  item.duration ? `${item.duration.toFixed(1)}s` : "",
                  item.folderPath ? `folder="${item.folderPath}"` : "uncategorized",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `${specs}${item.description ? ` · desc="${item.description.slice(0, 120)}"` : ""}`;
              }
              if (mention.kind === "library_folder") {
                const fld = ctx.globalLibraryService.repo.getFolderById(mention.value);
                if (!fld) return null;
                return `path="${fld.relativePath}"${fld.description ? ` · desc="${fld.description.slice(0, 120)}"` : ""}`;
              }
              if (mention.kind === "brand_kit") {
                if (mention.value.startsWith("preset:")) {
                  const pid = mention.value.slice("preset:".length);
                  const preset = BRAND_KIT_PRESETS.find((x) => x.id === pid);
                  return preset
                    ? `official preset "${preset.name}" · colors=${preset.colors.map((c) => c.hex).join(",")}`
                    : null;
                }
                const kit = ctx.globalBrandKitService.getBrandKit(mention.value);
                return kit
                  ? `Global Brand Kit v${kit.version} · colors=${kit.colors.map((c) => `${c.role}:${c.hex}`).join(", ")} · font=${kit.typography.displayFont}`
                  : null;
              }
              return null;
            },
          };
        },
        onAppTurnSettled: ({ turnId }) => appUndoJournal?.finalizeTurnSummary(turnId) ?? null,
        getSkills: () => skillsService.listSkills(),
        getEnvOverrides: () => ctx.settingsRepo.getDecryptedEnvOverrides(),
        mcpServerUrl: ctx.getServerOrigin() ?? "http://127.0.0.1:4310",
        mcpSecret: tokenStore.internalMcpSecret,
        onSessionEvent: broadcastEvent,
        onProjectAbort: (projectId, reason) => mcpRouter.cancelProjectCalls(projectId, reason),
        ...deps.orchestratorOptions,
      });
    }
    return orchestrator;
  };

  const sandboxAllowed = () => deps.orchestratorOptions?.enableSandbox ?? isSandboxEnabled();
  const sandboxDisabledError =
    "Cut Sandbox is only available in development mode (start with bun run dev or set CUT_ENABLE_SANDBOX=1).";

  const probeAgentsList = async (forceRefresh = false) => {
    const envOverrides = ctx.settingsRepo.getDecryptedEnvOverrides();
    return orchestrator
      ? orchestrator.probeAgents({ forceRefresh, envOverrides })
      : probeAllAgents({ includeSandbox: sandboxAllowed(), forceRefresh, envOverrides });
  };

  const resolveDefaultAgent = async (): Promise<AgentProviderId> => {
    const agents = await probeAgentsList();
    return resolveDefaultAgentId(agents, { sandboxEnabled: sandboxAllowed() });
  };

  const normalizeSession = async (session: ChatSession): Promise<ChatSession> => {
    if (!sandboxAllowed() && session.agentId === "sandbox") {
      const fallbackAgent = await resolveDefaultAgent();
      return (
        sessionsRepo.update(session.id, {
          agentId: fallbackAgent,
          model: "default",
          cliSessionId: null,
        }) ?? {
          ...session,
          agentId: fallbackAgent,
          model: "default",
          cliSessionId: null,
        }
      );
    }
    if (session.agentId !== "sandbox" && session.cliSessionId?.startsWith("sandbox-")) {
      return (
        sessionsRepo.update(session.id, { cliSessionId: null }) ?? {
          ...session,
          cliSessionId: null,
        }
      );
    }
    return session;
  };

  const app = new Hono();

  app.get("/api/agents/status", async (c) => {
    const refreshParam = c.req.query("refresh")?.toLowerCase();
    const forceRefresh = refreshParam === "1" || refreshParam === "true";
    const agents = await probeAgentsList(forceRefresh);
    return c.json({ agents });
  });

  // ── Application-Level Producer Sessions (`scope = "app"`) ───────────────
  const handleListAppSessions = async (ensureDefault: boolean) => {
    let rawSessions = sessionsRepo.listAppSessions();
    if (rawSessions.length === 0 && ensureDefault) {
      const agentId = await resolveDefaultAgent();
      const created = sessionsRepo.create({
        scope: "app",
        projectId: null,
        title: "总制片会话",
        agentId,
        model: "default",
        permissionMode: "auto",
        thinkingEffort: "medium",
        activeSkills: [],
      });
      rawSessions = [created];
    }
    const normalized = await Promise.all(rawSessions.map(normalizeSession));
    const orch = orchestrator;
    return normalized.map((s) => ({
      ...s,
      isRunning: Boolean(orch?.isRunning(s.id) || s.isRunning),
    }));
  };

  for (const appSessionsPath of ["/api/cut/app/sessions", "/api/app/sessions"]) {
    app.get(appSessionsPath, async (c) => {
      const ensureParam = c.req.query("ensureDefault");
      const ensureDefault = ensureParam !== "0" && ensureParam !== "false";
      const sessions = await handleListAppSessions(ensureDefault);
      return c.json({ sessions });
    });

    app.post(appSessionsPath, async (c) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        title?: string;
        agentId?: AgentProviderId;
        model?: string;
        permissionMode?: PermissionMode;
        thinkingEffort?: ThinkingEffort;
        activeSkills?: string[];
      };

      if (body.agentId === "sandbox" && !sandboxAllowed()) {
        return c.json({ error: sandboxDisabledError }, 400);
      }

      const agentId = body.agentId ?? (await resolveDefaultAgent());
      const session = sessionsRepo.create({
        scope: "app",
        projectId: null,
        title:
          typeof body.title === "string" && body.title.trim()
            ? body.title.trim()
            : "总制片会话",
        agentId,
        model: body.model ?? "default",
        permissionMode: body.permissionMode ?? "auto",
        thinkingEffort: body.thinkingEffort ?? "medium",
        activeSkills: Array.isArray(body.activeSkills) ? body.activeSkills : [],
      });

      return c.json({ session }, 201);
    });
  }

  app.get("/api/projects/:id/sessions", async (c) => {
    const projectId = decodeURIComponent(c.req.param("id"));
    const project = projectsRepo.getById(projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);
    const rawSessions = sessionsRepo.listByProject(projectId);
    const sessions = await Promise.all(rawSessions.map(normalizeSession));
    return c.json({ sessions });
  });

  app.post("/api/projects/:id/sessions", async (c) => {
    const projectId = decodeURIComponent(c.req.param("id"));
    const project = projectsRepo.getById(projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      agentId?: AgentProviderId;
      model?: string;
      permissionMode?: PermissionMode;
      thinkingEffort?: ThinkingEffort;
      activeSkills?: string[];
    };

    if (body.agentId === "sandbox" && !sandboxAllowed()) {
      return c.json({ error: sandboxDisabledError }, 400);
    }

    const agentId = body.agentId ?? (await resolveDefaultAgent());
    const session = sessionsRepo.create({
      projectId,
      title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : "New Session",
      agentId,
      model: body.model ?? "default",
      permissionMode: body.permissionMode ?? "auto",
      thinkingEffort: body.thinkingEffort ?? "medium",
      activeSkills: Array.isArray(body.activeSkills) ? body.activeSkills : [],
    });

    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:sessionId", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const existing = sessionsRepo.getById(sessionId);
    if (!existing) return c.json({ error: "Session not found" }, 404);

    const body = (await c.req.json().catch(() => null)) as {
      title?: string;
      agentId?: AgentProviderId;
      model?: string;
      permissionMode?: PermissionMode;
      thinkingEffort?: ThinkingEffort;
      activeSkills?: string[];
    } | null;

    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    if (body.agentId === "sandbox" && !sandboxAllowed()) {
      return c.json({ error: sandboxDisabledError }, 400);
    }

    const agentChanged = body.agentId !== undefined && body.agentId !== existing.agentId;
    const session = sessionsRepo.update(sessionId, {
      title: typeof body.title === "string" ? body.title : undefined,
      agentId: body.agentId,
      model: body.model,
      permissionMode: body.permissionMode,
      thinkingEffort: body.thinkingEffort,
      cliSessionId: agentChanged ? null : undefined,
      activeSkills: Array.isArray(body.activeSkills) ? body.activeSkills : undefined,
    });
    return c.json({ session });
  });

  app.get("/api/sessions/:sessionId/history", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const rawSession = sessionsRepo.getById(sessionId);
    if (!rawSession) return c.json({ error: "Session not found" }, 404);
    const session = await normalizeSession(rawSession);

    const afterSeqRaw = Number(c.req.query("afterSeq") ?? "0");
    const afterSeq =
      Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;

    const orch = getOrchestrator();
    const turns = sessionsRepo.listTurns(sessionId);
    let events = sessionsRepo.listStreamEventsAfterSeq(sessionId, afterSeq);
    if (getSessionScope(session) === "app" && events.length > 0) {
      // Reconcile any orphaned running/queued/waiting_permission subtask_progress telemetry
      // (e.g. after a server restart where child turns were marked failed by reconcileRunningTurns)
      const latestByKey = new Map<string, DispatchedSubtaskTelemetry>();
      for (const ev of events) {
        if (ev.type !== "subtask_progress") continue;
        const p = ev.payload as unknown as DispatchedSubtaskTelemetry;
        if (!p || typeof p.childSessionId !== "string" || typeof p.projectId !== "string") continue;
        const key = p.dispatchId
          ? `disp:${p.dispatchId}`
          : `${p.childSessionId}:${p.projectId}:${
              String(p.childTurnId ?? "").startsWith("pending_") ? "head" : p.childTurnId
            }`;
        latestByKey.set(key, p);
      }
      let appendedReconcile = false;
      for (const sub of latestByKey.values()) {
        if (
          sub.status !== "running" &&
          sub.status !== "queued" &&
          sub.status !== "waiting_permission"
        ) {
          continue;
        }
        const childActive =
          orch.isRunning(sub.childSessionId) ||
          orch.getQueue(sub.childSessionId).length > 0 ||
          pendingDispatchedByChildSession.has(sub.childSessionId) ||
          (!sub.childTurnId.startsWith("pending_") &&
            dispatchedByChildTurnId.has(sub.childTurnId));
        if (childActive) continue;

        const childTurn = !sub.childTurnId.startsWith("pending_")
          ? sessionsRepo.getTurnById(sub.childTurnId)
          : null;
        const resolvedStatus: DispatchedSubtaskTelemetry["status"] =
          childTurn?.status === "completed"
            ? "completed"
            : childTurn?.status === "cancelled"
              ? "cancelled"
              : "failed";
        sessionsRepo.appendStreamEvent(sessionId, sub.parentTurnId, "subtask_progress", {
          ...sub,
          status: resolvedStatus,
          activeToolName: null,
          pendingPermission: null,
          diffSummary: childTurn?.diffSummary ?? sub.diffSummary ?? null,
          error:
            resolvedStatus === "failed"
              ? (childTurn?.error ?? sub.error ?? "Server restarted while subtask was in progress")
              : null,
          updatedAt: Date.now(),
        } as unknown as Record<string, unknown>);
        appendedReconcile = true;
      }
      if (appendedReconcile) {
        events = sessionsRepo.listStreamEventsAfterSeq(sessionId, afterSeq);
      }
    }
    const queue = orch.getQueue(sessionId);
    const pendingPermissions = sessionsRepo.listPendingPermissions(sessionId);

    return c.json({
      session: {
        ...session,
        isRunning: orch.isRunning(sessionId) || session.isRunning,
      },
      turns,
      events,
      queue,
      pendingPermissions,
    });
  });

  const handleSendMessage = async (
    sessionId: string,
    body: SendMessageRequest,
    forcedMode?: "steer",
  ) => {
    const rawSession = sessionsRepo.getById(sessionId);
    if (shuttingDown) {
      return { status: 503 as const, body: { error: "Server is shutting down" } };
    }
    if (!rawSession) {
      return { status: 404 as const, body: { error: "Session not found" } };
    }
    if (body.agentId === "sandbox" && !sandboxAllowed()) {
      return { status: 400 as const, body: { error: sandboxDisabledError } };
    }
    const session = await normalizeSession(rawSession);

    const scope = getSessionScope(session);
    const editIds =
      scope === "project" && Array.isArray(body.pendingEditIds) ? body.pendingEditIds : [];
    const dbEdits: PendingVideoEdit[] =
      scope === "project" && session.projectId && editIds.length > 0
        ? pendingEditsRepo.getByIds(editIds).filter((e) => e.projectId === session.projectId)
        : [];

    const inlineEdits =
      scope === "project" && Array.isArray(body.pendingEdits) ? body.pendingEdits : [];
    const seenIds = new Set<string>();
    const combinedEdits: PendingVideoEdit[] = [];
    for (const edit of [...dbEdits, ...inlineEdits]) {
      if (seenIds.has(edit.id)) continue;
      seenIds.add(edit.id);
      combinedEdits.push(edit);
    }

    const orch = getOrchestrator();
    touchedSessionIds.add(sessionId);
    const effectiveMode = forcedMode ?? body.mode;
    try {
      const result = await orch.send(sessionId, {
        ...body,
        mode: effectiveMode,
        pendingEdits: combinedEdits,
        playheadTime:
          scope === "project" && session.projectId
            ? headlessExecutor.getPlayhead(session.projectId)
            : undefined,
      });
      // Only consume persisted pending edits AFTER send/steer/queue succeeds
      if (dbEdits.length > 0) {
        pendingEditsRepo.deleteByIds(dbEdits.map((e) => e.id));
      }
      return { status: 200 as const, body: result };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.includes("already has a running turn")) {
        return { status: 409 as const, body: { error: message } };
      }
      return { status: 400 as const, body: { error: message } };
    }
  };

  for (const sessionBase of ["/api/sessions", "/api/cut/sessions"]) {
    if (sessionBase === "/api/cut/sessions") {
      app.patch(`${sessionBase}/:sessionId`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.get(`${sessionBase}/:sessionId/history`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.post(`${sessionBase}/:sessionId/messages`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.post(`${sessionBase}/:sessionId/steer`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.post(`${sessionBase}/:sessionId/cancel`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.post(`${sessionBase}/:sessionId/turns/:turnId/undo`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
      app.post(`${sessionBase}/:sessionId/permission`, (c) =>
        app.fetch(
          new Request(c.req.url.replace("/api/cut/sessions/", "/api/sessions/"), c.req.raw),
        ),
      );
    }
  }

  app.post("/api/sessions/:sessionId/messages", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const body = (await c.req.json().catch(() => null)) as SendMessageRequest | null;
    if (!body || typeof body.prompt !== "string") {
      return c.json({ error: "prompt is required" }, 400);
    }
    const res = await handleSendMessage(sessionId, body);
    return c.json(res.body, res.status);
  });

  app.post("/api/sessions/:sessionId/steer", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const body = (await c.req.json().catch(() => null)) as SendMessageRequest | null;
    if (!body || typeof body.prompt !== "string") {
      return c.json({ error: "prompt is required" }, 400);
    }
    const res = await handleSendMessage(sessionId, body, "steer");
    return c.json(res.body, res.status);
  });

  app.post("/api/sessions/:sessionId/cancel", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const session = sessionsRepo.getById(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);
    const cancelled = await getOrchestrator().cancel(sessionId);
    if (!cancelled && session.projectId) {
      // Clear any orphaned standalone/external Studio rehearsal calls if no active orchestrator run owned them
      mcpRouter.cancelProjectCalls(session.projectId, "Turn cancelled");
    }
    return c.json({ ok: true, cancelled });
  });

  app.post("/api/sessions/:sessionId/turns/:turnId/undo", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const turnId = decodeURIComponent(c.req.param("turnId"));

    const session = sessionsRepo.getById(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const turn = sessionsRepo.getTurnById(turnId);
    if (!turn || turn.sessionId !== sessionId) {
      return c.json({ error: "Turn not found" }, 404);
    }

    const orch = getOrchestrator();
    if (orch.isRunning(sessionId)) {
      return c.json({ error: "Cannot undo while a turn is running; cancel it first" }, 409);
    }

    if (getSessionScope(session) === "app") {
      if (!appUndoJournal) {
        return c.json({ error: "Application undo journal is not enabled" }, 503);
      }
      try {
        const undoRes = await appUndoJournal.undoTurn(sessionId, turnId);
        const ev = sessionsRepo.appendStreamEvent(sessionId, turnId, "turn_rolled_back", {
          turnId,
          rolledBackTurnIds: undoRes.rolledBackTurnIds,
          restoredCount: undoRes.restoredCount,
          preservedNonReversibleCount: undoRes.preservedNonReversibleCount,
          summary: undoRes.summary,
        });
        broadcastEvent(ev);
        return c.json({
          ok: true,
          turnId,
          rolledBackTurnIds: undoRes.rolledBackTurnIds,
          restoredCount: undoRes.restoredCount,
          preservedNonReversibleCount: undoRes.preservedNonReversibleCount,
          summary: undoRes.summary,
          turns: undoRes.turns,
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : String(err) },
          400,
        );
      }
    }

    if (!turn.preSnapshotOid) {
      return c.json({ error: "Turn has no pre-turn snapshot to restore" }, 400);
    }

    const project = session.projectId ? projectsRepo.getById(session.projectId) : null;
    if (!project) return c.json({ error: "Project not found" }, 404);

    // The snapshot covers the whole project, so a turn running in any sibling session would have
    // its files rewritten underneath it.
    const busySibling = sessionsRepo
      .listByProject(project.id)
      .some((s) => s.id !== sessionId && orch.isRunning(s.id));
    if (busySibling) {
      return c.json(
        { error: "Cannot undo while another session in this project is running; cancel it first" },
        409,
      );
    }

    const sessionTurns = sessionsRepo.listTurns(sessionId);
    const alreadyRolledBack = new Set(
      sessionTurns.filter((t) => t.status === "rolled_back").map((t) => t.id),
    );
    // Library, brand and other-project changes go first: where they overlap this project's files, the
    // snapshot holds the older state and must win.
    const outside = await appUndoJournal?.rewindTurns(
      sessionId,
      sessionTurns
        .slice(sessionTurns.findIndex((t) => t.id === turnId))
        .filter((t) => !alreadyRolledBack.has(t.id))
        .map((t) => t.id),
    );
    const rollback = await shadowGit.rollbackToSnapshot(
      project.id,
      project.dir,
      turn.preSnapshotOid,
    );
    const turns = sessionsRepo.markTurnsRolledBackFrom(sessionId, turnId);
    const rolledBackTurnIds = turns
      .filter((t) => t.status === "rolled_back" && !alreadyRolledBack.has(t.id))
      .map((t) => t.id);

    // Ensure studio signature & SSE are notified
    ctx.studioHandle.invalidateProjectSignature(project.dir);
    ctx.studioHandle.emitFileChange(project.id, ".");

    const ev = sessionsRepo.appendStreamEvent(sessionId, turnId, "turn_rolled_back", {
      turnId,
      rolledBackTurnIds,
      restoredOid: rollback.restoredOid,
      removedFiles: rollback.removedFiles,
    });
    broadcastEvent(ev);

    return c.json({
      ok: true,
      turnId,
      rolledBackTurnIds,
      restoredOid: rollback.restoredOid,
      removedFiles: rollback.removedFiles,
      ...(outside ?? {}),
      turns,
    });
  });

  app.post("/api/sessions/:sessionId/permission", async (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const session = sessionsRepo.getById(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const body = (await c.req.json().catch(() => null)) as {
      requestId?: unknown;
      decision?: unknown;
    } | null;

    if (
      !body ||
      typeof body.requestId !== "string" ||
      (body.decision !== "allow_once" &&
        body.decision !== "allow_session" &&
        body.decision !== "deny")
    ) {
      return c.json(
        { error: "requestId and valid decision ('allow_once' | 'allow_session' | 'deny') required" },
        400,
      );
    }

    const resolved = await getOrchestrator().resolvePermission(
      sessionId,
      body.requestId,
      body.decision as PermissionDecision,
    );
    if (!resolved) {
      return c.json({ error: "Pending permission request not found" }, 404);
    }
    return c.json({ ok: true });
  });

  const subByWs = new WeakMap<ServerWebSocket<CutWsData>, SessionSubscriber>();

  const wsHandler: CutWsRouteHandler = {
    key: "session",
    pattern: /^(?:\/api\/cut)?\/ws\/sessions?\/([^/]+)$/,
    extractParams: (match) => ({ sessionId: decodeURIComponent(match[1] ?? "") }),
    open(ws) {
      const sessionId = ws.data.params.sessionId;
      const session = sessionId ? sessionsRepo.getById(sessionId) : null;
      if (!session) {
        sendWsMessage(ws, { type: "error", message: `Session not found: ${sessionId}` });
        ws.close(1008, "Session not found");
        return;
      }

      const afterSeqRaw = Number(ws.data.query.get("afterSeq") ?? "0");
      const afterSeq =
        Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;

      // Subscribe BEFORE querying DB so zero live events emitted during replay are missed
      const subscriber: SessionSubscriber = {
        ws,
        sessionId,
        projectId: session.projectId,
        buffering: true,
        buffer: [],
      };
      let set = subscribersBySession.get(sessionId);
      if (!set) {
        set = new Set();
        subscribersBySession.set(sessionId, set);
      }
      set.add(subscriber);
      subByWs.set(ws, subscriber);

      const snapshotSession = sessionsRepo.getById(sessionId) ?? session;
      const latestSeq = snapshotSession.lastSeq;
      sendWsMessage(ws, {
        type: "replay_start",
        fromSeq: afterSeq + 1,
        latestSeq,
      });

      const replayed = sessionsRepo.listStreamEventsAfterSeq(sessionId, afterSeq);
      let maxSentSeq = afterSeq;
      for (const ev of replayed) {
        sendWsMessage(ws, { type: "event", event: ev });
        if (ev.seq > maxSentSeq) maxSentSeq = ev.seq;
      }

      for (const buffered of subscriber.buffer) {
        if (buffered.seq > maxSentSeq) {
          sendWsMessage(ws, { type: "event", event: buffered });
          maxSentSeq = buffered.seq;
        }
      }
      subscriber.buffering = false;
      subscriber.buffer = [];

      const orch = getOrchestrator();
      sendWsMessage(ws, {
        type: "replay_end",
        latestSeq: Math.max(latestSeq, maxSentSeq),
        isRunning: orch.isRunning(sessionId) || snapshotSession.isRunning,
        queue: orch.getQueue(sessionId),
      });

      if (session.projectId) {
        sendWsMessage(ws, {
          type: "mcp_status",
          status: mcpRouter.getStatus(session.projectId),
        });
      }
    },
    message(ws, raw) {
      const sub = subByWs.get(ws);
      if (!sub) return;
      let msg: SessionClientWsMessage;
      try {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        msg = JSON.parse(text) as SessionClientWsMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

      if (msg.type === "ping") {
        sendWsMessage(ws, { type: "pong", ts: typeof msg.ts === "number" ? msg.ts : Date.now() });
      } else if (msg.type === "cancel") {
        void getOrchestrator()
          .cancel(sub.sessionId)
          .then((cancelled) => {
            if (!cancelled && sub.projectId) {
              mcpRouter.cancelProjectCalls(sub.projectId, "Turn cancelled");
            }
          });
      } else if (
        msg.type === "permission_decision" &&
        typeof msg.requestId === "string" &&
        (msg.decision === "allow_once" ||
          msg.decision === "allow_session" ||
          msg.decision === "deny")
      ) {
        void getOrchestrator().resolvePermission(sub.sessionId, msg.requestId, msg.decision);
      }
    },
    close(ws) {
      const sub = subByWs.get(ws);
      if (!sub) return;
      subByWs.delete(ws);
      const set = subscribersBySession.get(sub.sessionId);
      if (set) {
        set.delete(sub);
        if (set.size === 0) subscribersBySession.delete(sub.sessionId);
      }
    },
  };

  const listProjectSessions = async (projectId: string): Promise<ChatSession[]> => {
    const rawSessions = sessionsRepo.listByProject(projectId);
    const normalized = await Promise.all(rawSessions.map(normalizeSession));
    const orch = orchestrator;
    return normalized.map((s) => ({
      ...s,
      isRunning: Boolean(orch?.isRunning(s.id) || s.isRunning),
    }));
  };

  const getSessionDetail = async (
    sessionId: string,
    opts?: { includeTurns?: boolean; turnLimit?: number },
  ) => {
    const rawSession = sessionsRepo.getById(sessionId);
    if (!rawSession) return null;
    const normalized = await normalizeSession(rawSession);
    const orch = getOrchestrator();
    const session: ChatSession = {
      ...normalized,
      isRunning: orch.isRunning(sessionId) || normalized.isRunning,
    };
    const queue = orch.getQueue(sessionId);
    const pendingPermissions = sessionsRepo.listPendingPermissions(sessionId);

    if (opts?.includeTurns === false) {
      return { session, queue, pendingPermissions };
    }

    const limit = Math.max(1, Math.min(50, Math.floor(opts?.turnLimit ?? 10)));
    const allTurns = sessionsRepo.listTurns(sessionId);
    const slice = allTurns.slice(-limit);
    const minSeq = slice.length > 0 ? Math.max(0, (slice[0]!.seqStart ?? 1) - 1) : 0;
    const events = slice.length > 0 ? sessionsRepo.listStreamEventsAfterSeq(sessionId, minSeq) : [];
    const eventsByTurn = new Map<string, AgentStreamEvent[]>();
    for (const ev of events) {
      if (!ev.turnId) continue;
      const list = eventsByTurn.get(ev.turnId);
      if (list) list.push(ev);
      else eventsByTurn.set(ev.turnId, [ev]);
    }

    const turns: SessionTurnOverview[] = slice.map((turn) => {
      const turnEvents = eventsByTurn.get(turn.id) ?? [];
      const textParts: string[] = [];
      const tools: string[] = [];
      for (const ev of turnEvents) {
        if (ev.type === "text_delta") {
          const delta =
            typeof ev.payload.text === "string"
              ? ev.payload.text
              : typeof ev.payload.delta === "string"
                ? ev.payload.delta
                : "";
          if (delta) textParts.push(delta);
        } else if (ev.type === "tool_call_start") {
          const name =
            typeof ev.payload.toolName === "string"
              ? ev.payload.toolName
              : typeof ev.payload.name === "string"
                ? ev.payload.name
                : "";
          if (name && !tools.includes(name)) tools.push(name);
        }
      }
      const fullText = textParts.join("").trim();
      return {
        id: turn.id,
        status: turn.status,
        prompt: turn.prompt,
        assistantText: fullText
          ? fullText.length > 1600
            ? `${fullText.slice(0, 1597)}...`
            : fullText
          : undefined,
        toolSummary: tools.length > 0 ? tools : undefined,
        diffSummary: turn.diffSummary ?? undefined,
        usage: turn.usage ?? undefined,
        error: turn.error ?? null,
        createdAt: turn.createdAt,
        completedAt: turn.completedAt ?? null,
      };
    });

    return { session, queue, pendingPermissions, turns };
  };

  const dispatchTask = async (input: SessionDispatchTaskInput) => {
    const depth = input.dispatchDepth ?? 0;
    if (depth >= 1) {
      throw new Error(
        "RECURSIVE_DISPATCH_BLOCKED: Nested project_dispatch_task from an already-dispatched background turn is prohibited.",
      );
    }

    const project = projectsRepo.getById(input.projectId);
    if (!project) {
      throw new Error(`Project not found: ${input.projectId}`);
    }
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("prompt must be a non-empty string");
    }
    if (input.agentId === "sandbox" && !sandboxAllowed()) {
      throw new Error(sandboxDisabledError);
    }

    const parentSession = input.callerSessionId
      ? sessionsRepo.getById(input.callerSessionId)
      : null;

    // A task never gets more access than the agent that starts it
    const ceiling = parentSession?.permissionMode ?? null;
    const exceedsCeiling = (mode: PermissionMode) =>
      ceiling !== null && PERMISSION_RANK[mode] > PERMISSION_RANK[ceiling];
    const permissionMode =
      input.permissionMode && exceedsCeiling(input.permissionMode)
        ? ceiling!
        : input.permissionMode;

    let targetSession: ChatSession;
    if (input.sessionId) {
      if (input.callerSessionId && input.sessionId === input.callerSessionId) {
        throw new Error(
          "RECURSIVE_DISPATCH_BLOCKED: Cannot dispatch a background task onto the calling session itself.",
        );
      }
      const existing = sessionsRepo.getById(input.sessionId);
      if (!existing || existing.projectId !== project.id) {
        throw new Error(`Session ${input.sessionId} not found on project ${project.id}`);
      }
      targetSession = await normalizeSession(existing);
      if (exceedsCeiling(permissionMode ?? targetSession.permissionMode)) {
        throw new Error(
          `Session ${input.sessionId} runs with more access (${targetSession.permissionMode}) than this session (${ceiling}). Leave out sessionId to start a new one.`,
        );
      }
    } else {
      const inheritedAgentId =
        parentSession && (parentSession.agentId !== "sandbox" || sandboxAllowed())
          ? parentSession.agentId
          : undefined;
      const agentId = input.agentId ?? inheritedAgentId ?? (await resolveDefaultAgent());
      const model =
        input.model ??
        (parentSession && parentSession.agentId === agentId
          ? parentSession.model
          : "default");
      targetSession = sessionsRepo.create({
        projectId: project.id,
        title:
          (input.title && input.title.trim()) ||
          prompt.replace(/\s+/g, " ").slice(0, 48) ||
          "MCP Task Session",
        agentId,
        model,
        permissionMode: permissionMode ?? ceiling ?? "auto",
        thinkingEffort: input.thinkingEffort ?? parentSession?.thinkingEffort ?? "medium",
        activeSkills: Array.isArray(input.activeSkills) ? input.activeSkills : [],
      });
    }

    const orch = getOrchestrator();
    const currentlyRunning = orch.isRunning(targetSession.id);
    const sendMode =
      input.mode === "steer" ? "steer" : currentlyRunning ? "queue" : "send";

    // Register parent telemetry link BEFORE launching turn so zero fast child events are missed
    let pendingLink: DispatchedSubtaskLink | null = null;
    if (parentSession) {
      const parentTurnId =
        input.callerTurnId ?? orch.getActiveTurnId(parentSession.id) ?? null;
      const origin = ctx.getServerOrigin() ?? "";
      const workspaceUrl = origin
        ? `${origin}/#project/${encodeURIComponent(project.id)}`
        : `/#project/${encodeURIComponent(project.id)}`;
      const dispatchId = `disp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      pendingLink = {
        telemetry: {
          dispatchId,
          childTurnId: `pending_${dispatchId}`,
          childSessionId: targetSession.id,
          parentSessionId: parentSession.id,
          parentTurnId,
          projectId: project.id,
          projectName: project.name,
          aspectRatio: project.aspectRatio,
          prompt: prompt.slice(0, 260),
          status: currentlyRunning && sendMode === "queue" ? "queued" : "running",
          activeToolName: null,
          toolCount: 0,
          thinkingPreview: null,
          assistantPreview: null,
          pendingPermission: null,
          diffSummary: null,
          error: null,
          workspaceUrl,
          updatedAt: Date.now(),
        },
        expectedPrompt: prompt,
        thinkingBuf: "",
        textBuf: "",
        lastDeltaEmitAt: 0,
        deltaTimer: null,
      };
      const existingQueue = pendingDispatchedByChildSession.get(targetSession.id) ?? [];
      existingQueue.push(pendingLink);
      pendingDispatchedByChildSession.set(targetSession.id, existingQueue);
    }

    const sendRes = await handleSendMessage(
      targetSession.id,
      {
        prompt,
        mode: sendMode,
        agentId: input.agentId,
        model: input.model,
        permissionMode,
        thinkingEffort: input.thinkingEffort,
        activeSkills: input.activeSkills,
        dispatchDepth: depth + 1,
      } as SendMessageRequest,
      input.mode === "steer" ? "steer" : undefined,
    );

    if (sendRes.status !== 200 || "error" in sendRes.body) {
      if (pendingLink) {
        const list = pendingDispatchedByChildSession.get(targetSession.id);
        if (list) {
          const idx = list.indexOf(pendingLink);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) pendingDispatchedByChildSession.delete(targetSession.id);
        }
      }
      const errMsg =
        "error" in sendRes.body && typeof sendRes.body.error === "string"
          ? sendRes.body.error
          : `Failed to dispatch task (HTTP ${sendRes.status})`;
      throw new Error(errMsg);
    }

    if (pendingLink) {
      if (sendRes.body.turnId) {
        const list = pendingDispatchedByChildSession.get(targetSession.id);
        const stillUnclaimed = list ? list.includes(pendingLink) : false;
        if (stillUnclaimed && list) {
          list.splice(list.indexOf(pendingLink), 1);
          if (list.length === 0) pendingDispatchedByChildSession.delete(targetSession.id);
          pendingLink.telemetry.childTurnId = sendRes.body.turnId;
          dispatchedByChildTurnId.set(sendRes.body.turnId, pendingLink);
          emitSubtaskTelemetry(pendingLink, true);
        }
      } else if (sendRes.body.queuedItem) {
        pendingLink.telemetry.childTurnId = `pending_${sendRes.body.queuedItem.id}`;
        pendingLink.telemetry.status = "queued";
        emitSubtaskTelemetry(pendingLink, true);
      }
    }

    const refreshed = sessionsRepo.getById(targetSession.id) ?? targetSession;
    return {
      session: {
        ...refreshed,
        isRunning: orch.isRunning(refreshed.id) || refreshed.isRunning,
      },
      action: sendRes.body.action,
      turnId: sendRes.body.turnId,
      queuedItem: sendRes.body.queuedItem,
    };
  };

  return {
    app,
    wsHandler,
    getOrchestrator,
    setAppMcpHandlers: (handlers) => {
      appMcpHandlersRef = handlers;
    },
    listAppSessions: () => handleListAppSessions(false),
    listProjectSessions,
    getSessionDetail,
    isSessionSettled: (sessionId) => {
      const orch = getOrchestrator();
      return (
        sessionsRepo.listPendingPermissions(sessionId).length > 0 ||
        (!orch.isRunning(sessionId) && orch.getQueue(sessionId).length === 0)
      );
    },
    dispatchTask,
    shutdown: async () => {
      shuttingDown = true;
      for (const link of dispatchedByChildTurnId.values()) {
        if (link.deltaTimer) clearTimeout(link.deltaTimer);
      }
      dispatchedByChildTurnId.clear();
      pendingDispatchedByChildSession.clear();
      unsubMcpStatus();
      if (orchestrator) {
        for (const sid of touchedSessionIds) {
          await orchestrator.cancel(sid).catch(() => undefined);
          await orchestrator.waitForSessionIdle(sid).catch(() => undefined);
        }
      }
      for (const subs of subscribersBySession.values()) {
        for (const sub of subs) {
          try {
            sub.ws.close(1001, "Server shutting down");
          } catch {
            // ignore
          }
        }
      }
      subscribersBySession.clear();
    },
  };
}
