import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentStreamEvent,
  AgentStreamEventType,
  AgentTurn,
  ChatSession,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
  StudioToolName,
} from "@cut/shared";
import {
  AgentOrchestrator,
  buildAgentPrompt,
  buildClaudeArgs,
  buildCodexExecArgs,
  buildOpenCodeArgs,
  getOpenCodeConfigPath,
  mapCodexPermissionArgs,
  probeAllAgents,
  type AgentExecutionContext,
  type CodingAgentAdapter,
  type McpInvoker,
  type SessionStoreAdapter,
  type SnapshotAdapter,
} from "../index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createInMemoryStore(initialSession: ChatSession) {
  const sessions = new Map<string, ChatSession>([[initialSession.id, { ...initialSession }]]);
  const turns = new Map<string, AgentTurn>();
  const events: AgentStreamEvent[] = [];
  const rules = new Map<string, "allow_session" | "deny">();
  const permissionRequests = new Map<string, PermissionRequestPayload>();

  const store: SessionStoreAdapter = {
    getSession(id) {
      const s = sessions.get(id);
      return s ? { ...s } : null;
    },
    updateSession(id, patch) {
      const cur = sessions.get(id);
      if (!cur) return;
      sessions.set(id, { ...cur, ...patch });
    },
    createTurn(turn) {
      const full: AgentTurn = { ...turn };
      turns.set(full.id, full);
      return full;
    },
    updateTurn(id, patch) {
      const cur = turns.get(id);
      if (!cur) return;
      turns.set(id, { ...cur, ...patch });
    },
    appendEvent(sessionId, turnId, type, payload) {
      const s = sessions.get(sessionId)!;
      const nextSeq = s.lastSeq + 1;
      s.lastSeq = nextSeq;
      const ev: AgentStreamEvent = {
        seq: nextSeq,
        sessionId,
        turnId,
        type,
        payload,
        createdAt: Date.now(),
      };
      events.push(ev);
      return ev;
    },
    getPermissionRule(sessionId, toolName, commandPattern) {
      return (
        rules.get(`${sessionId}:${toolName}:${commandPattern ?? ""}`) ??
        rules.get(`${sessionId}:${toolName}:`) ??
        null
      );
    },
    savePermissionRule(sessionId, toolName, commandPattern, decision) {
      rules.set(`${sessionId}:${toolName}:${commandPattern ?? ""}`, decision);
    },
    createPermissionRequest(_sessionId, payload) {
      permissionRequests.set(payload.requestId, { ...payload });
    },
    resolvePermissionRequest(requestId, decision, resolvedAt) {
      const req = permissionRequests.get(requestId);
      if (req) {
        req.status = decision;
        req.resolvedAt = resolvedAt;
      }
    },
  };

  return { store, sessions, turns, events, rules, permissionRequests };
}

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  const now = Date.now();
  return {
    id: "sess-1",
    projectId: "proj-1",
    title: "Test Session",
    agentId: "sandbox",
    model: "default",
    permissionMode: "auto",
    thinkingEffort: "medium",
    cliSessionId: null,
    activeSkills: ["hyperframes"],
    isRunning: false,
    lastSeq: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("promptBuilder", () => {
  it("formats skills, # workflow tools, @ mentions, all pending edit kinds, and user prompt", () => {
    const edits: PendingVideoEdit[] = [
      {
        id: "e1",
        projectId: "proj-1",
        kind: "select",
        compositionPath: "index.html",
        time: 1.5,
        note: "Make this headline gold",
        element: {
          handle: "hf:v2:proj-1:index.html:index.html:hf-headline",
          hfId: "hf-headline",
          selector: "#headline",
          selectorIndex: 0,
          tagName: "h1",
          label: "headline",
          sourceFile: "index.html",
          boundingBox: { x: 100, y: 200, width: 600, height: 90 },
          textContent: "Hello World",
          inlineStyles: { color: "#ffffff" },
        },
        createdAt: 1,
      },
      {
        id: "e2",
        projectId: "proj-1",
        kind: "draw",
        compositionPath: "index.html",
        time: 2.25,
        note: "Circle this region",
        strokes: [{ color: "#22c55e", width: 4, points: [{ x: 10, y: 20 }, { x: 110, y: 120 }] }],
        annotationImagePath: "/tmp/proj/.cut-cache/annotations/a1.png",
        annotationImageUrl: "/api/cut/projects/proj-1/annotations/a1.png",
        createdAt: 2,
      },
      {
        id: "e3",
        projectId: "proj-1",
        kind: "comment",
        compositionPath: "index.html",
        time: 3.0,
        note: "Add sparkle here",
        pin: { x: 960, y: 540, normX: 0.5, normY: 0.5 },
        createdAt: 3,
      },
      {
        id: "e4",
        projectId: "proj-1",
        kind: "timeline_range",
        compositionPath: "index.html",
        time: 4.0,
        endTime: 6.5,
        note: "Speed up transition",
        createdAt: 4,
      },
    ];

    const built = buildAgentPrompt({
      prompt: "Apply these updates smoothly.",
      activeSkills: ["hyperframes"],
      skillsCatalog: [
        {
          name: "hyperframes",
          description: "HTML rendered to video",
          path: ".agents/skills/hyperframes/SKILL.md",
        },
      ],
      mentions: [
        { id: "m1", trigger: "#", kind: "tool", label: "Storyboard", value: "storyboard" },
        { id: "m2", trigger: "@", kind: "asset", label: "logo.svg", value: "assets/logo.svg" },
        { id: "m3", trigger: "/", kind: "skill", label: "media-use", value: "media-use" },
      ],
      pendingEdits: edits,
      playheadTime: 1.5,
      compositionPath: "index.html",
    });

    expect(built).toContain("Skill `hyperframes`");
    expect(built).toContain("Skill `media-use`");
    expect(built).toContain("#storyboard (Storyboard)");
    expect(built).toContain("@asset (logo.svg): `assets/logo.svg`");
    expect(built).toContain("Current playhead: 1.50s");
    expect(built).toContain("hf:v2:proj-1:index.html:index.html:hf-headline");
    expect(built).toContain("x=10..110, y=20..120 (100x100px across 1 stroke(s))");
    expect(built).toContain("/tmp/proj/.cut-cache/annotations/a1.png");
    expect(built).toContain("normalized (0.500, 0.500)");
    expect(built).toContain("4.00s to 6.50s");
    expect(built).toContain("Apply these updates smoothly.");
  });
});

describe("probeAllAgents", () => {
  it("always returns built-in sandbox as installed and authenticated along with CLI descriptors", async () => {
    const statuses = await probeAllAgents();
    expect(statuses.map((s) => s.id)).toEqual(["sandbox", "claude", "codex", "opencode"]);
    const sandbox = statuses.find((s) => s.id === "sandbox")!;
    expect(sandbox.installed).toBe(true);
    expect(sandbox.authenticated).toBe(true);
    expect(sandbox.isBuiltInDemo).toBe(true);
  });
});

describe("CLI adapter argument & config builders", () => {
  it("builds Claude Code flags accurately for permission modes, resume, model, and mcp config", () => {
    const baseCtx: AgentExecutionContext = {
      projectId: "p1",
      projectDir: "/tmp/p1",
      session: makeSession({ agentId: "claude", model: "claude-sonnet-4-5", cliSessionId: "cs-9" }),
      turn: {
        id: "t1",
        sessionId: "sess-1",
        seqStart: 1,
        status: "running",
        prompt: "hi",
        pendingEdits: [],
        mentions: [],
        agentId: "claude",
        createdAt: 1,
      },
      prompt: "hi",
      mcpConfigPath: "/tmp/mcp/sess-1.json",
      abortSignal: new AbortController().signal,
      requestPermission: async () => "allow_once",
      emit: () => {},
    };

    const autoArgs = buildClaudeArgs(baseCtx);
    expect(autoArgs).toContain("--mcp-config");
    expect(autoArgs).toContain("/tmp/mcp/sess-1.json");
    expect(autoArgs).toContain("--resume");
    expect(autoArgs).toContain("cs-9");
    expect(autoArgs).toContain("--model");
    expect(autoArgs).toContain("claude-sonnet-4-5");
    expect(autoArgs).toContain("--allowedTools");

    const fullArgs = buildClaudeArgs({
      ...baseCtx,
      session: { ...baseCtx.session, permissionMode: "full_access" },
    });
    expect(fullArgs).toContain("--dangerously-skip-permissions");

    const askArgs = buildClaudeArgs({
      ...baseCtx,
      session: { ...baseCtx.session, permissionMode: "ask" },
    });
    expect(askArgs).toContain("--permission-prompt-tool");
    expect(askArgs).toContain("stdio");
  });

  it("builds Codex flags accurately and maps permission modes", () => {
    expect(mapCodexPermissionArgs("auto")).toEqual(["--sandbox", "workspace-write"]);
    expect(mapCodexPermissionArgs("ask")).toEqual([
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "on-request",
    ]);
    expect(mapCodexPermissionArgs("full_access")).toEqual(["--sandbox", "danger-full-access"]);

    const mcpDir = makeTempDir("cut-codex-mcp-");
    const mcpCfg = join(mcpDir, "s1.json");
    writeFileSync(
      mcpCfg,
      JSON.stringify({
        mcpServers: {
          cut_studio: {
            command: "bun",
            args: ["/repo/packages/mcp-studio/dist/cli.js"],
            env: { CUT_MCP_PROJECT_ID: "p1" },
          },
        },
      }),
    );

    const args = buildCodexExecArgs({
      projectId: "p1",
      projectDir: "/tmp/p1",
      session: makeSession({ agentId: "codex", permissionMode: "full_access", cliSessionId: "th-7" }),
      turn: {
        id: "t1",
        sessionId: "sess-1",
        seqStart: 1,
        status: "running",
        prompt: "hi",
        pendingEdits: [],
        mentions: [],
        agentId: "codex",
        createdAt: 1,
      },
      prompt: "hi",
      mcpConfigPath: mcpCfg,
      abortSignal: new AbortController().signal,
      requestPermission: async () => "allow_once",
      emit: () => {},
    });

    expect(args.slice(0, 4)).toEqual(["exec", "resume", "th-7", "--json"]);
    expect(args).toContain("danger-full-access");
    expect(args.some((a) => a.includes("mcp_servers.cut_studio.command"))).toBe(true);
  });

  it("builds OpenCode args and derives isolated OPENCODE_CONFIG path outside projectDir", () => {
    expect(getOpenCodeConfigPath("/home/u/.cut/mcp-configs/sess-1.json")).toBe(
      "/home/u/.cut/mcp-configs/sess-1.opencode.json",
    );
    const args = buildOpenCodeArgs({
      projectId: "p1",
      projectDir: "/tmp/p1",
      session: makeSession({
        agentId: "opencode",
        cliSessionId: "oc-2",
        model: "anthropic/claude-sonnet-4-5",
      }),
      turn: {
        id: "t1",
        sessionId: "sess-1",
        seqStart: 1,
        status: "running",
        prompt: "edit title",
        pendingEdits: [],
        mentions: [],
        agentId: "opencode",
        createdAt: 1,
      },
      prompt: "edit title",
      mcpConfigPath: "/home/u/.cut/mcp-configs/sess-1.json",
      abortSignal: new AbortController().signal,
      requestPermission: async () => "allow_once",
      emit: () => {},
    });
    expect(args).toEqual([
      "run",
      "--format",
      "json",
      "--session",
      "oc-2",
      "--model",
      "anthropic/claude-sonnet-4-5",
      "edit title",
    ]);
  });
});

describe("AgentOrchestrator + SandboxAdapter end-to-end", () => {
  it("runs a real sandbox turn calling MCP tools, editing index.html, writing isolated MCP configs, and capturing snapshots", async () => {
    const projectDir = makeTempDir("cut-proj-");
    const mcpConfigsDir = makeTempDir("cut-mcpcfg-");
    const session = makeSession();
    const { store, turns, events } = createInMemoryStore(session);

    const mcpCalls: Array<{ toolName: string; args: Record<string, unknown> }> = [];
    const mcpInvoker: McpInvoker = {
      async invoke(_projectId, toolName, args) {
        mcpCalls.push({ toolName, args });
        if (toolName === "studio_look") {
          const hasFile = existsSync(join(projectDir, "index.html"));
          return {
            origin: "headless",
            durationMs: 2,
            result: {
              ok: true,
              elements: hasFile
                ? [
                    {
                      handle: "hf:v2:proj-1:index.html:index.html:hf-headline",
                      label: "headline",
                      tag: "h1",
                    },
                  ]
                : [],
            },
          };
        }
        return { origin: "headless", durationMs: 2, result: { ok: true } };
      },
    };

    const snapshots: SnapshotAdapter = {
      async capturePreTurnSnapshot() {
        return "tree-pre-001";
      },
      async capturePostTurnSnapshot() {
        return {
          postOid: "tree-post-002",
          diffSummary: {
            fromOid: "tree-pre-001",
            toOid: "tree-post-002",
            files: [{ path: "index.html", status: "added", additions: 110, deletions: 0 }],
            totalAdditions: 110,
            totalDeletions: 0,
          },
        };
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      snapshots,
      mcpInvoker,
      mcpConfigsDir,
      mcpServerUrl: "http://127.0.0.1:4310",
      mcpSecret: "sec-123",
      getProjectContext: () => ({ projectDir, playhead: 0, compositionPath: "index.html" }),
    });

    const res = await orchestrator.send(session.id, {
      prompt: 'Make a launch video for "Cut Studio" and change color to #f5c542',
    });

    expect(res.action).toBe("started");
    await orchestrator.waitForSessionIdle(session.id);

    // Check MCP configs isolated in mcpConfigsDir and NOT in projectDir
    expect(existsSync(join(mcpConfigsDir, `${session.id}.json`))).toBe(true);
    expect(existsSync(join(mcpConfigsDir, `${session.id}.opencode.json`))).toBe(true);
    expect(existsSync(join(projectDir, ".opencode.json"))).toBe(false);

    // Check real HTML/GSAP composition written to disk
    const html = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(html).toContain('data-composition-id="main"');
    expect(html).toContain("window.__timelines");
    expect(html).toContain("#f5c542");

    // Check real MCP tool calls executed
    const calledTools = mcpCalls.map((c) => c.toolName as StudioToolName);
    expect(calledTools).toContain("studio_look");
    expect(calledTools).toContain("studio_seek");
    expect(calledTools).toContain("studio_frame");

    // Check turn and streamed events
    const turn = turns.get(res.turnId!)!;
    expect(turn.status).toBe("completed");
    expect(turn.preSnapshotOid).toBe("tree-pre-001");
    expect(turn.postSnapshotOid).toBe("tree-post-002");
    expect(turn.diffSummary?.totalAdditions).toBe(110);

    const eventTypes = events.map((e) => e.type);
    expect(eventTypes).toContain("turn_started");
    expect(eventTypes).toContain("thinking_delta");
    expect(eventTypes).toContain("text_delta");
    expect(eventTypes).toContain("tool_call_start");
    expect(eventTypes).toContain("tool_call_result");
    expect(eventTypes).toContain("turn_diff");
    expect(eventTypes).toContain("usage");
    expect(eventTypes).toContain("turn_completed");
  });

  it("pauses on ask-mode permission_request, caches allow_session, and handles deny cleanly", async () => {
    const projectDir = makeTempDir("cut-perm-");
    const mcpConfigsDir = makeTempDir("cut-perm-mcp-");
    writeFileSync(join(projectDir, "index.html"), '<h1 id="headline">Hi</h1>');

    const session = makeSession({ permissionMode: "ask" });
    const { store, events } = createInMemoryStore(session);
    const streamed: AgentStreamEvent[] = [];

    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir,
      getProjectContext: () => ({ projectDir }),
      onSessionEvent: (ev) => streamed.push(ev),
    });

    // 1. Turn with allow_session
    await orchestrator.send(session.id, { prompt: "Update color to gold" });
    await Bun.sleep(40);

    const permReq = streamed.find((e) => e.type === "permission_request");
    expect(permReq).toBeDefined();
    const requestId = permReq!.payload.requestId as string;
    const resolved = await orchestrator.resolvePermission(session.id, requestId, "allow_session");
    expect(resolved).toBe(true);
    await orchestrator.waitForSessionIdle(session.id);

    // 2. Second turn should reuse cached allow_session and NOT emit another permission_request
    const beforeCount = events.filter((e) => e.type === "permission_request").length;
    await orchestrator.send(session.id, { prompt: "Update color to blue" });
    await orchestrator.waitForSessionIdle(session.id);
    const afterCount = events.filter((e) => e.type === "permission_request").length;
    expect(afterCount).toBe(beforeCount);

    // 3. High-risk "render" prompt triggers new permission request; deny prevents file mutation
    const htmlBeforeDeny = readFileSync(join(projectDir, "index.html"), "utf8");
    await orchestrator.send(session.id, { prompt: 'render and change headline to "Blocked"' });
    await Bun.sleep(40);

    const denyReq = streamed.filter((e) => e.type === "permission_request").at(-1)!;
    expect(denyReq).toBeDefined();
    expect(denyReq.payload.riskLevel).toBe("high");
    await orchestrator.resolvePermission(
      session.id,
      denyReq.payload.requestId as string,
      "deny",
    );
    await orchestrator.waitForSessionIdle(session.id);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(htmlBeforeDeny);
  });

  it("supports queue auto-drain (FIFO), steer cancellation, and explicit cancel", async () => {
    const projectDir = makeTempDir("cut-steer-");
    const mcpConfigsDir = makeTempDir("cut-steer-mcp-");
    mkdirSync(projectDir, { recursive: true });
    const session = makeSession();
    const { store, turns, events } = createInMemoryStore(session);

    const startedPrompts: string[] = [];
    const customSandbox: CodingAgentAdapter = {
      id: "sandbox",
      probeStatus: async () => ({
        id: "sandbox",
        name: "Mock Sandbox",
        tagline: "Test",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [],
        installCommand: "",
        loginCommand: "",
      }),
      async runTurn(ctx) {
        startedPrompts.push(ctx.rawPrompt ?? ctx.prompt);
        ctx.emit("text_delta", { text: `Start: ${ctx.rawPrompt}` });
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 60);
          ctx.abortSignal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        return { usage: { inputTokens: 10, outputTokens: 5 } };
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir,
      adapters: { sandbox: customSandbox },
      getProjectContext: () => ({ projectDir }),
    });

    // Queue test: Turn 1 running -> queue Turn 2 -> both run FIFO
    await orchestrator.send(session.id, { prompt: "first" });
    const qRes = await orchestrator.send(session.id, { prompt: "second", mode: "queue" });
    expect(qRes.action).toBe("queued");
    expect(qRes.queue).toHaveLength(1);
    await orchestrator.waitForSessionIdle(session.id);
    expect(startedPrompts).toEqual(["first", "second"]);

    // Steer test: Turn 3 running -> steer with Turn 4 -> Turn 3 cancelled, Turn 4 runs
    const t3 = await orchestrator.send(session.id, { prompt: "third" });
    await Bun.sleep(10);
    const steerRes = await orchestrator.send(session.id, { prompt: "fourth", mode: "steer" });
    expect(steerRes.action).toBe("steered");
    await orchestrator.waitForSessionIdle(session.id);

    expect(turns.get(t3.turnId!)?.status).toBe("cancelled");
    expect(turns.get(steerRes.turnId!)?.status).toBe("completed");
    expect(startedPrompts.slice(-2)).toEqual(["third", "fourth"]);

    // Cancel test
    const t5 = await orchestrator.send(session.id, { prompt: "fifth" });
    await Bun.sleep(10);
    const cancelled = await orchestrator.cancel(session.id);
    expect(cancelled).toBe(true);
    expect(turns.get(t5.turnId!)?.status).toBe("cancelled");
    expect(events.some((e) => e.turnId === t5.turnId && e.type === "turn_cancelled")).toBe(true);
  });

  it("does not overwrite existing composition on 'Make headline color #3b82f6' and cleans up pending permissions on cancel", async () => {
    const projectDir = makeTempDir("cut-noscaffold-");
    const mcpConfigsDir = makeTempDir("cut-noscaffold-mcp-");
    const existingHtml = `<!DOCTYPE html><html><body><section id="stage" data-composition-id="main" data-hf-root data-hf-id="hf-stage" data-duration="5"><h1 id="headline" class="clip" data-hf-id="hf-headline" data-start="0" data-duration="5" style="color: #ffffff">Keep Custom Markup</h1><div id="custom-marker">PRESERVE_ME</div></section></body></html>`;
    writeFileSync(join(projectDir, "index.html"), existingHtml, "utf8");

    const session = makeSession({ permissionMode: "auto" });
    const { store, events, permissionRequests } = createInMemoryStore(session);

    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir,
      getProjectContext: () => ({ projectDir }),
      getEnvOverrides: () => ({ ANTHROPIC_API_KEY: "test-key" }),
    });

    await orchestrator.send(session.id, { prompt: "Make headline color #3b82f6" });
    await orchestrator.waitForSessionIdle(session.id);

    const updatedHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(updatedHtml).toContain("PRESERVE_ME");
    expect(updatedHtml).toContain("#3b82f6");
    expect(events.some((e) => e.type === "tool_call_start" && e.payload.toolName === "Write")).toBe(
      false,
    );

    // Ask mode: cancel while waiting on permission_request -> resolves row to 'deny' and emits permission_resolved
    await orchestrator.send(session.id, {
      prompt: "Update color to #22c55e",
      permissionMode: "ask",
    });
    await Bun.sleep(40);
    const pendingReq = [...permissionRequests.values()].find((r) => r.status === "pending");
    expect(pendingReq).toBeDefined();

    await orchestrator.cancel(session.id);
    expect(permissionRequests.get(pendingReq!.requestId)?.status).toBe("deny");
    expect(
      events.some(
        (e) =>
          e.type === "permission_resolved" &&
          e.payload.requestId === pendingReq!.requestId &&
          e.payload.decision === "deny",
      ),
    ).toBe(true);
  });
});
