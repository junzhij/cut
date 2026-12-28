import {
  AgentOrchestrator,
  probeAllAgents,
  type AgentOrchestratorOptions,
  type SessionStoreAdapter,
  type SnapshotAdapter,
} from "@cut/agent-bridge";
import type {
  AgentProviderId,
  AgentStreamEvent,
  PendingVideoEdit,
  PermissionDecision,
  PermissionMode,
  SendMessageRequest,
  SessionClientWsMessage,
  SessionServerWsMessage,
  ThinkingEffort,
} from "@cut/shared";
import type { ServerWebSocket } from "bun";
import { Hono } from "hono";
import type { CutServerContext, CutWsData, CutWsRouteHandler } from "../app.js";
import type { HeadlessStudioExecutor } from "../mcp/headlessStudioExecutor.js";
import type { McpRouter } from "../mcp/mcpRouter.js";

interface SessionSubscriber {
  ws: ServerWebSocket<CutWsData>;
  sessionId: string;
  projectId: string;
  buffering: boolean;
  buffer: AgentStreamEvent[];
}

export interface SessionRoutesDeps {
  ctx: CutServerContext;
  mcpRouter: McpRouter;
  headlessExecutor: HeadlessStudioExecutor;
  orchestratorOptions?: Partial<AgentOrchestratorOptions>;
}

export interface SessionController {
  app: Hono;
  wsHandler: CutWsRouteHandler;
  getOrchestrator: () => AgentOrchestrator;
  shutdown: () => Promise<void>;
}

function sendWsMessage(ws: ServerWebSocket<CutWsData>, msg: SessionServerWsMessage): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // ignore closed socket
  }
}

export function createSessionController(deps: SessionRoutesDeps): SessionController {
  const { ctx, mcpRouter, headlessExecutor } = deps;
  const { db, projectsRepo, sessionsRepo, pendingEditsRepo, shadowGit, skillsService, tokenStore } =
    ctx;

  const subscribersBySession = new Map<string, Set<SessionSubscriber>>();
  const touchedSessionIds = new Set<string>();
  let shuttingDown = false;

  const broadcastEvent = (event: AgentStreamEvent) => {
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
  };

  const snapshotAdapter: SnapshotAdapter = {
    capturePreTurnSnapshot: (projectId, projectDir) =>
      shadowGit.capturePreTurnSnapshot(projectId, projectDir),
    capturePostTurnSnapshot: (projectId, projectDir, preOid) =>
      shadowGit.capturePostTurnSnapshot(projectId, projectDir, preOid ?? ""),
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
        getProjectContext: (projectId) => {
          const p = projectsRepo.getById(projectId);
          if (!p) return null;
          return {
            projectDir: p.dir,
            playhead: headlessExecutor.getPlayhead(projectId),
            compositionPath: "index.html",
          };
        },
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

  const app = new Hono();

  app.get("/api/agents/status", async (c) => {
    const agents = orchestrator ? await orchestrator.probeAgents() : await probeAllAgents();
    return c.json({ agents });
  });

  app.get("/api/projects/:id/sessions", (c) => {
    const projectId = decodeURIComponent(c.req.param("id"));
    const project = projectsRepo.getById(projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);
    const sessions = sessionsRepo.listByProject(projectId);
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

    const session = sessionsRepo.create({
      projectId,
      title: typeof body.title === "string" && body.title.trim() ? body.title.trim() : "New Session",
      agentId: body.agentId ?? "sandbox",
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

    const session = sessionsRepo.update(sessionId, {
      title: typeof body.title === "string" ? body.title : undefined,
      agentId: body.agentId,
      model: body.model,
      permissionMode: body.permissionMode,
      thinkingEffort: body.thinkingEffort,
      activeSkills: Array.isArray(body.activeSkills) ? body.activeSkills : undefined,
    });
    return c.json({ session });
  });

  app.get("/api/sessions/:sessionId/history", (c) => {
    const sessionId = decodeURIComponent(c.req.param("sessionId"));
    const session = sessionsRepo.getById(sessionId);
    if (!session) return c.json({ error: "Session not found" }, 404);

    const afterSeqRaw = Number(c.req.query("afterSeq") ?? "0");
    const afterSeq =
      Number.isFinite(afterSeqRaw) && afterSeqRaw >= 0 ? Math.floor(afterSeqRaw) : 0;

    const orch = getOrchestrator();
    const turns = sessionsRepo.listTurns(sessionId);
    const events = sessionsRepo.listStreamEventsAfterSeq(sessionId, afterSeq);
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
    const session = sessionsRepo.getById(sessionId);
    if (shuttingDown) {
      return { status: 503 as const, body: { error: "Server is shutting down" } };
    }
    if (!session) {
      return { status: 404 as const, body: { error: "Session not found" } };
    }

    const editIds = Array.isArray(body.pendingEditIds) ? body.pendingEditIds : [];
    const dbEdits: PendingVideoEdit[] =
      editIds.length > 0
        ? pendingEditsRepo.getByIds(editIds).filter((e) => e.projectId === session.projectId)
        : [];

    const inlineEdits = Array.isArray(body.pendingEdits) ? body.pendingEdits : [];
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
        playheadTime: headlessExecutor.getPlayhead(session.projectId),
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
    if (!cancelled) {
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

    if (!turn.preSnapshotOid) {
      return c.json({ error: "Turn has no pre-turn snapshot to restore" }, 400);
    }

    const project = projectsRepo.getById(session.projectId);
    if (!project) return c.json({ error: "Project not found" }, 404);

    const rollback = await shadowGit.rollbackToSnapshot(
      project.id,
      project.dir,
      turn.preSnapshotOid,
    );
    const turns = sessionsRepo.markTurnsRolledBackFrom(sessionId, turnId);

    // Ensure studio signature & SSE are notified
    ctx.studioHandle.invalidateProjectSignature(project.dir);

    const ev = sessionsRepo.appendStreamEvent(sessionId, turnId, "turn_rolled_back", {
      turnId,
      restoredOid: rollback.restoredOid,
      removedFiles: rollback.removedFiles,
    });
    broadcastEvent(ev);

    return c.json({
      ok: true,
      turnId,
      restoredOid: rollback.restoredOid,
      removedFiles: rollback.removedFiles,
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
    pattern: /^\/ws\/session\/([^/]+)$/,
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

      sendWsMessage(ws, {
        type: "mcp_status",
        status: mcpRouter.getStatus(session.projectId),
      });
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
            if (!cancelled) mcpRouter.cancelProjectCalls(sub.projectId, "Turn cancelled");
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

  return {
    app,
    wsHandler,
    getOrchestrator,
    shutdown: async () => {
      shuttingDown = true;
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
