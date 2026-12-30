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
  StudioAnyCallableToolName,
} from "@cut/shared";
import {
  AgentOrchestrator,
  buildAgentPrompt,
  buildClaudeArgs,
  buildCodexExecArgs,
  buildOpenCodeArgs,
  extractClaudeResultError,
  getOpenCodeConfigPath,
  isSandboxEnabled,
  isValidClaudeSessionId,
  isValidCodexSessionId,
  isValidOpenCodeSessionId,
  mapCodexPermissionArgs,
  probeAllAgents,
  resolveDefaultAgentId,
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

  it("injects lightweight Brand Kit pointer ONLY when project is bound, and zero constraints when unbound", () => {
    const unboundPrompt = buildAgentPrompt({
      prompt: "Create a vibrant opener.",
      compositionPath: "index.html",
      playheadTime: 0,
      boundBrandKit: null,
    });
    expect(unboundPrompt).toContain("## Studio Context");
    expect(unboundPrompt).not.toContain("Brand Kit");
    expect(unboundPrompt).not.toContain("frame.md");

    const boundPrompt = buildAgentPrompt({
      prompt: "Create a vibrant opener.",
      compositionPath: "index.html",
      playheadTime: 0,
      boundBrandKit: { name: "Acme Motion", filePath: "frame.md" },
    });
    expect(boundPrompt).toContain("## Studio Context");
    expect(boundPrompt).toContain(
      "- Brand Kit (Acme Motion): `frame.md` (follow palette, typography, logo, motion pacing & rules in this file)",
    );

    // Avoid duplicating Brand Kit line when user explicitly @-mentioned frame.md
    const explicitMentionPrompt = buildAgentPrompt({
      prompt: "Apply brand tokens.",
      compositionPath: "index.html",
      boundBrandKit: { name: "Acme Motion", filePath: "frame.md" },
      mentions: [
        {
          id: "m-bk",
          trigger: "@",
          kind: "brand_kit",
          label: "Brand Kit (frame.md)",
          value: "frame.md",
        },
      ],
    });
    const matches = explicitMentionPrompt.match(/frame\.md/g) ?? [];
    expect(matches.length).toBe(2); // once in label, once in value — no duplicate pointer line
    expect(explicitMentionPrompt).not.toContain("- Brand Kit (Acme Motion):");
    // Guardrail forbidding temporary multi-<video> review walls in index.html
    expect(unboundPrompt).toContain(
      "NEVER overwrite `index.html` or any composition HTML with a temporary footage review/contact-sheet grid",
    );
  });
});

describe("probeAllAgents & sandbox gating", () => {
  it("always returns built-in sandbox as installed and authenticated in test mode along with CLI descriptors", async () => {
    const statuses = await probeAllAgents();
    expect(statuses.map((s) => s.id)).toEqual([
      "sandbox",
      "antigravity",
      "claude",
      "codex",
      "opencode",
    ]);
    const sandbox = statuses.find((s) => s.id === "sandbox")!;
    expect(sandbox.installed).toBe(true);
    expect(sandbox.authenticated).toBe(true);
    expect(sandbox.isBuiltInDemo).toBe(true);

    const prodStatuses = await probeAllAgents({ includeSandbox: false });
    expect(prodStatuses.map((s) => s.id)).toEqual([
      "antigravity",
      "claude",
      "codex",
      "opencode",
    ]);
  });

  it("gates isSandboxEnabled strictly to development/test or explicit CUT_ENABLE_SANDBOX override", () => {
    expect(isSandboxEnabled({})).toBe(false);
    expect(isSandboxEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(isSandboxEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(isSandboxEnabled({ NODE_ENV: "test" })).toBe(true);
    expect(isSandboxEnabled({ CUT_ENV: "development" })).toBe(true);
    expect(isSandboxEnabled({ NODE_ENV: "production", CUT_ENABLE_SANDBOX: "1" })).toBe(true);
    expect(isSandboxEnabled({ NODE_ENV: "production", CUT_ENABLE_SANDBOX: "true" })).toBe(true);
    expect(isSandboxEnabled({ NODE_ENV: "development", CUT_ENABLE_SANDBOX: "0" })).toBe(false);
    expect(isSandboxEnabled({ NODE_ENV: "test", CUT_ENABLE_SANDBOX: "false" })).toBe(false);
  });

  it("resolveDefaultAgentId prefers authenticated real CLI outside test-sandbox mode", () => {
    const base = {
      tagline: "",
      authDetail: "",
      models: [],
      installCommand: "",
      loginCommand: "",
    };
    const agents = [
      { ...base, id: "sandbox" as const, name: "Sandbox", installed: true, authenticated: true },
      { ...base, id: "claude" as const, name: "Claude", installed: true, authenticated: false },
      { ...base, id: "codex" as const, name: "Codex", installed: true, authenticated: true },
      { ...base, id: "opencode" as const, name: "OpenCode", installed: false, authenticated: false },
    ];
    expect(resolveDefaultAgentId(agents, { sandboxEnabled: false, preferSandboxInTest: false })).toBe("codex");
    expect(resolveDefaultAgentId(agents, { sandboxEnabled: true, preferSandboxInTest: false })).toBe("codex");
    expect(resolveDefaultAgentId(agents, { sandboxEnabled: true, preferSandboxInTest: true })).toBe("sandbox");
    const onlyInstalled = agents.map((a) =>
      a.id === "codex" ? { ...a, authenticated: false } : a,
    );
    expect(
      resolveDefaultAgentId(onlyInstalled.filter((a) => a.id !== "sandbox"), {
        sandboxEnabled: false,
        preferSandboxInTest: false,
      }),
    ).toBe("claude");
  });
});

describe("CLI adapter argument & config builders", () => {
  it("builds Claude Code flags accurately, skips invalid/sandbox resume IDs, and extracts error details", () => {
    const validUuid = "550e8400-e29b-41d4-a716-446655440000";
    expect(isValidClaudeSessionId(validUuid)).toBe(true);
    expect(isValidClaudeSessionId("sandbox-sess_e6759b5372854fe1")).toBe(false);
    expect(isValidClaudeSessionId("cs-9")).toBe(false);
    expect(isValidClaudeSessionId(null)).toBe(false);

    const baseCtx: AgentExecutionContext = {
      projectId: "p1",
      projectDir: "/tmp/p1",
      session: makeSession({ agentId: "claude", model: "claude-sonnet-4-5", cliSessionId: validUuid }),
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
    expect(autoArgs).toContain(validUuid);
    expect(autoArgs).toContain("--model");
    expect(autoArgs).toContain("claude-sonnet-4-5");
    expect(autoArgs).toContain("--allowedTools");

    // Non-UUID and sandbox session IDs must never be passed to --resume
    for (const badId of ["sandbox-sess_e6759b5372854fe1", "cs-9", ""]) {
      const badArgs = buildClaudeArgs({
        ...baseCtx,
        session: { ...baseCtx.session, cliSessionId: badId },
      });
      expect(badArgs).not.toContain("--resume");
    }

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

    // extractClaudeResultError preserves result, errors[], subtype, and stderr
    expect(extractClaudeResultError({ result: "No conversation found" })).toBe(
      "No conversation found",
    );
    expect(
      extractClaudeResultError({
        subtype: "error_during_execution",
        errors: ["Invalid session id", "abort"],
      }),
    ).toBe("Invalid session id; abort");
    expect(
      extractClaudeResultError({ subtype: "error_during_execution" }, "stderr detail"),
    ).toBe("Claude Code execution failed (error_during_execution) (stderr detail)");
    expect(extractClaudeResultError({}, "CLI crashed on stderr")).toBe("CLI crashed on stderr");
    expect(extractClaudeResultError({})).toBe("Claude Code execution failed");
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

    // Sandbox session IDs must never trigger Codex exec resume
    expect(isValidCodexSessionId("sandbox-sess_1")).toBe(false);
    expect(isValidCodexSessionId("th-7")).toBe(true);
    const sandboxResumeCodexArgs = buildCodexExecArgs(
      {
        projectId: "p1",
        projectDir: "/tmp/p1",
        session: makeSession({ agentId: "codex", cliSessionId: "sandbox-sess_1" }),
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
      },
      null,
    );
    expect(sandboxResumeCodexArgs).not.toContain("resume");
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

    expect(isValidOpenCodeSessionId("sandbox-sess_1")).toBe(false);
    expect(isValidOpenCodeSessionId("oc-2")).toBe(true);
    const badOcArgs = buildOpenCodeArgs({
      projectId: "p1",
      projectDir: "/tmp/p1",
      session: makeSession({ agentId: "opencode", cliSessionId: "sandbox-sess_1" }),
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
    expect(badOcArgs).not.toContain("--session");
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
    const calledTools = mcpCalls.map((c) => c.toolName as StudioAnyCallableToolName);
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

  it("applies a dispatch depth to its own turn only, including when that turn was queued", async () => {
    const session = makeSession();
    const { store } = createInMemoryStore(session);
    const depths: Array<string | undefined> = [];
    const recorder: CodingAgentAdapter = {
      id: "sandbox",
      probeStatus: async () => ({
        id: "sandbox",
        name: "Recorder",
        tagline: "Test",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [],
        installCommand: "",
        loginCommand: "",
      }),
      async runTurn(ctx) {
        const config = JSON.parse(readFileSync(ctx.mcpConfigPath!, "utf8")) as {
          mcpServers: Record<string, { env?: Record<string, string> }>;
        };
        depths.push(Object.values(config.mcpServers)[0]?.env?.CUT_MCP_DISPATCH_DEPTH);
        await Bun.sleep(30);
        return { usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const projectDir = makeTempDir("cut-depth-");
    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir: makeTempDir("cut-depth-mcp-"),
      adapters: { sandbox: recorder },
      getProjectContext: () => ({ projectDir }),
    });

    await orchestrator.send(session.id, { prompt: "user turn" });
    await orchestrator.send(session.id, { prompt: "dispatched", mode: "queue", dispatchDepth: 1 });
    await orchestrator.send(session.id, { prompt: "user follow-up", mode: "queue" });
    await orchestrator.waitForSessionIdle(session.id);
    expect(depths).toEqual(["0", "1", "0"]);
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

  it("blocks sandbox when enableSandbox=false and clears stale cliSessionId when switching agentId", async () => {
    const projectDir = makeTempDir("cut-prod-gate-");
    const mcpConfigsDir = makeTempDir("cut-prod-gate-mcp-");
    mkdirSync(projectDir, { recursive: true });
    const session = makeSession({
      agentId: "sandbox",
      cliSessionId: "sandbox-sess_legacy",
    });
    const { store } = createInMemoryStore(session);

    let seenCliSessionId: string | null | undefined = "UNSET";
    const mockClaude: CodingAgentAdapter = {
      id: "claude",
      probeStatus: async () => ({
        id: "claude",
        name: "Claude Code",
        tagline: "",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [],
        installCommand: "",
        loginCommand: "",
      }),
      async runTurn(ctx) {
        seenCliSessionId = ctx.session.cliSessionId;
        return { cliSessionId: "550e8400-e29b-41d4-a716-446655440000" };
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir,
      enableSandbox: false,
      adapters: { claude: mockClaude },
      getProjectContext: () => ({ projectDir }),
    });

    const probed = await orchestrator.probeAgents();
    expect(probed.some((a) => a.id === "sandbox")).toBe(false);
    expect(probed.map((a) => a.id)).toEqual(["antigravity", "claude", "codex", "opencode"]);

    await expect(orchestrator.send(session.id, { prompt: "hi" })).rejects.toThrow(/development mode/i);

    await orchestrator.send(session.id, { prompt: "hi", agentId: "claude" });
    await orchestrator.waitForSessionIdle(session.id);
    expect(seenCliSessionId).toBeNull();
    expect((await store.getSession(session.id))?.cliSessionId).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
  });

  it("SandboxAdapter prefers hand-edited frame.md over stale .cut-cache/brand-kit.json and injects @font-face into index.html", async () => {
    const projectDir = makeTempDir("cut-sandbox-brand-");
    const mcpConfigsDir = makeTempDir("cut-sandbox-brand-mcp-");
    mkdirSync(join(projectDir, ".cut-cache"), { recursive: true });
    writeFileSync(
      join(projectDir, "index.html"),
      `<!doctype html><html><head><style>:root { --ground: #0a0a0a; --ink: #f5f5f5; --accent: #22c55e; --font-display: Inter, sans-serif; } html, body { background: #0a0a0a; }</style></head><body><div id="root"><h1 id="title">Hi</h1></div></body></html>`,
      "utf8",
    );
    // Write STALE cache JSON with old accent #111111
    writeFileSync(
      join(projectDir, ".cut-cache", "brand-kit.json"),
      JSON.stringify({
        name: "Stale Cache",
        colors: [{ role: "accent", hex: "#111111" }],
        typography: { displayFont: "OldFont" },
      }),
      "utf8",
    );
    // Write hand-edited frame.md with fresh accent #ff5500 and @font-face
    writeFileSync(
      join(projectDir, "frame.md"),
      `# Fresh Brand — frame.md

\`\`\`css
@font-face {
  font-family: "AcmeDisplay Bold";
  src: url("assets/brand-kit/AcmeDisplay-Bold.woff2") format("woff2");
  font-display: swap;
}

:root {
  --ground: #10141f;
  --ink: #ffffff;
  --accent: #ff5500;
}
\`\`\`

| Token | Value |
| --- | --- |
| Display Font | \`AcmeDisplay Bold\` |
`,
      "utf8",
    );

    const session = makeSession({ agentId: "sandbox" });
    const { store } = createInMemoryStore(session);
    const orchestrator = new AgentOrchestrator({
      store,
      mcpConfigsDir,
      enableSandbox: true,
      getProjectContext: () => ({
        projectDir,
        boundBrandKit: { name: "Fresh Brand", filePath: "frame.md" },
      }),
    });

    await orchestrator.send(session.id, {
      prompt: "Apply brand kit from frame.md",
      mentions: [
        {
          id: "m-brand",
          trigger: "@",
          kind: "brand_kit",
          label: "Brand Kit",
          value: "frame.md",
        },
      ],
    });
    await orchestrator.waitForSessionIdle(session.id);

    const html = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(html).toContain("--accent: #ff5500;");
    expect(html).toContain("--ground: #10141f;");
    expect(html).toContain('"AcmeDisplay Bold"');
    expect(html).toContain('@font-face {');
    expect(html).toContain('url("assets/brand-kit/AcmeDisplay-Bold.woff2")');
    expect(html).not.toContain("#111111");
  });

  it("auto-rolls back temporary project edits on explicit cancel, but NOT on steer", async () => {
    const projectDir = makeTempDir("cut-cancel-rb-");
    const mcpConfigsDir = makeTempDir("cut-cancel-rb-mcp-");
    const originalHtml = "<html><body>Original Composition</body></html>";
    const tempWallHtml = "<html><body><video src='a.mp4'></video>TEMP WALL</body></html>";
    writeFileSync(join(projectDir, "index.html"), originalHtml, "utf8");

    const session = makeSession();
    const { store, turns, events } = createInMemoryStore(session);

    const rollbacks: Array<{ projectId: string; snapshotOid: string }> = [];
    const snapshots: SnapshotAdapter = {
      async capturePreTurnSnapshot() {
        return "tree-pre-clean";
      },
      async capturePostTurnSnapshot() {
        const current = readFileSync(join(projectDir, "index.html"), "utf8");
        const changed = current !== originalHtml;
        return {
          postOid: changed ? "tree-dirty-temp" : "tree-pre-clean",
          diffSummary: changed
            ? {
                fromOid: "tree-pre-clean",
                toOid: "tree-dirty-temp",
                files: [{ path: "index.html", status: "modified", additions: 1, deletions: 1 }],
                totalAdditions: 1,
                totalDeletions: 1,
              }
            : null,
        };
      },
      async rollbackToSnapshot(projectId, dir, snapshotOid) {
        rollbacks.push({ projectId, snapshotOid });
        writeFileSync(join(dir, "index.html"), originalHtml, "utf8");
      },
    };

    const slowMutatingAdapter: CodingAgentAdapter = {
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
        writeFileSync(join(projectDir, "index.html"), tempWallHtml, "utf8");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 150);
          ctx.abortSignal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
        });
        return {};
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      snapshots,
      mcpConfigsDir,
      adapters: { sandbox: slowMutatingAdapter },
      getProjectContext: () => ({ projectDir }),
    });

    // 1. Explicit cancel rolls back index.html to preSnapshotOid
    const tCancel = await orchestrator.send(session.id, { prompt: "Inspect footage" });
    await Bun.sleep(25);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(tempWallHtml);
    await orchestrator.cancel(session.id);

    expect(rollbacks).toEqual([{ projectId: "proj-1", snapshotOid: "tree-pre-clean" }]);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(originalHtml);
    expect(turns.get(tCancel.turnId!)?.status).toBe("cancelled");
    expect(turns.get(tCancel.turnId!)?.postSnapshotOid).toBe("tree-pre-clean");
    const cancelEv = events.find(
      (e) => e.turnId === tCancel.turnId && e.type === "turn_cancelled",
    );
    expect(cancelEv?.payload.autoRolledBack).toBe(true);

    // 2. Steer keeps the in-progress edit instead of rolling back
    const tSteerBase = await orchestrator.send(session.id, { prompt: "First draft" });
    await Bun.sleep(25);
    await orchestrator.send(session.id, { prompt: "Continue with steering", mode: "steer" });
    await orchestrator.waitForSessionIdle(session.id);

    expect(rollbacks).toHaveLength(1); // still only from the explicit cancel
    expect(turns.get(tSteerBase.turnId!)?.status).toBe("cancelled");
    const steerCancelEv = events.find(
      (e) => e.turnId === tSteerBase.turnId && e.type === "turn_cancelled",
    );
    expect(steerCancelEv?.payload.autoRolledBack).toBe(false);
  });
});
