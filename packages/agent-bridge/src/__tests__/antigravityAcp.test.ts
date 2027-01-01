import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStreamEventType, ChatSession, PermissionRequestPayload } from "@cut/shared";
import {
  AntigravityAcpAdapter,
  buildAcpMcpServers,
  buildAntigravityAcpArgs,
  extractAcpTextContent,
  isValidAntigravitySessionId,
  mapAntigravityPermissionMode,
  pickAcpPermissionOption,
  resolveBinaryPath,
  type AgentExecutionContext,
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

function makeSession(overrides: Partial<ChatSession> = {}): ChatSession {
  const now = Date.now();
  return {
    id: "sess-ag-1",
    projectId: "proj-ag-1",
    title: "Antigravity Session",
    agentId: "antigravity",
    model: "default",
    permissionMode: "auto",
    thinkingEffort: "medium",
    cliSessionId: null,
    activeSkills: [],
    isRunning: true,
    lastSeq: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeCtx(
  projectDir: string,
  mcpConfigPath: string,
  overrides: Omit<Partial<AgentExecutionContext>, "session"> & {
    session?: Partial<ChatSession>;
  } = {},
) {
  const events: Array<{ type: AgentStreamEventType; payload: Record<string, unknown> }> = [];
  const permissionRequests: Array<Omit<PermissionRequestPayload, "requestId" | "turnId" | "status">> = [];
  const cliSessionIds: string[] = [];
  const session = makeSession(overrides.session);

  const ctx: AgentExecutionContext = {
    projectId: session.projectId,
    projectDir,
    session,
    turn: {
      id: "turn-ag-1",
      sessionId: session.id,
      seqStart: 1,
      status: "running",
      prompt: overrides.prompt ?? "hello",
      pendingEdits: [],
      mentions: [],
      agentId: "antigravity",
      createdAt: Date.now(),
    },
    prompt: overrides.prompt ?? "hello",
    mcpConfigPath,
    mcpEnv: overrides.mcpEnv ?? {
      CUT_MCP_PROJECT_ID: session.projectId,
      CUT_MCP_SERVER_URL: "http://127.0.0.1:4310",
      CUT_MCP_SECRET: "secret-123",
    },
    envOverrides: overrides.envOverrides,
    abortSignal: overrides.abortSignal ?? new AbortController().signal,
    requestPermission:
      overrides.requestPermission ??
      (async (req) => {
        permissionRequests.push(req);
        return "allow_once";
      }),
    emit: (type, payload) => {
      events.push({ type, payload });
    },
    onCliSessionId: (id) => {
      cliSessionIds.push(id);
    },
  };

  return { ctx, events, permissionRequests, cliSessionIds };
}

function createMockAgyBinary(dir: string, logPath: string): string {
  const scriptPath = join(dir, "mock-agy.mjs");
  const wrapperPath = join(dir, "mock-agy");
  const bunPath = resolveBinaryPath("bun") ?? process.execPath;

  writeFileSync(
    scriptPath,
    `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const LOG = ${JSON.stringify(logPath)};
const MODE = process.env.MOCK_AGY_MODE || "normal";
const NEW_SESSION_ID = "11111111-2222-3333-4444-555555555555";
const FALLBACK_SESSION_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

log({ argv: process.argv.slice(2) });

let activeSessionId = NEW_SESSION_ID;
let pendingPromptId = null;

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ received: msg });

  if (msg.method === "initialize") {
    if (MODE === "crash_after_init") {
      process.stderr.write("mock agy fatal crash\\n");
      process.exit(2);
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "Mock Antigravity ACP", version: "1.6.4" },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {}, load: {} },
        },
      },
    });
    return;
  }

  if (msg.method === "session/new") {
    activeSessionId = MODE === "resume_error" ? FALLBACK_SESSION_ID : NEW_SESSION_ID;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: activeSessionId },
    });
    return;
  }

  if (msg.method === "session/resume") {
    if (MODE === "resume_error") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: "session not found" },
      });
      return;
    }
    activeSessionId = msg.params.sessionId;
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { sessionId: activeSessionId },
    });
    return;
  }

  if (
    msg.method === "session/set_mode" ||
    msg.method === "session/set_model" ||
    msg.method === "session/set_config_option"
  ) {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }

  if (msg.method === "session/cancel") {
    if (pendingPromptId !== null) {
      const id = pendingPromptId;
      pendingPromptId = null;
      send({
        jsonrpc: "2.0",
        id,
        result: { stopReason: "cancelled" },
      });
    }
    return;
  }

  if (msg.method === "session/prompt") {
    if (MODE === "wait_cancel") {
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: activeSessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "working..." },
          },
        },
      });
      return;
    }

    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: activeSessionId,
        update: { sessionUpdate: "available_commands_update", commands: [] },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Thinking..." },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc-1",
          name: "studio_look",
          args: { selector: "#headline" },
          status: "pending",
        },
      },
    });

    if (MODE === "auto_cut_studio_mcp") {
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: activeSessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "tc-cut-1",
            name: "call_mcp_tool",
            rawInput: {
              ServerName: "cut_studio",
              ToolName: "studio_set_style",
              Arguments: { handle: "hf-1", styles: { color: "#22c55e" } },
            },
            status: "pending",
          },
        },
      });
      // Real agy --acp permission packet often omits rawInput and only sends toolCallId + title
      send({
        jsonrpc: "2.0",
        id: 99,
        method: "session/request_permission",
        params: {
          sessionId: activeSessionId,
          toolCall: {
            toolCallId: "tc-cut-1",
            name: "call_mcp_tool",
            title: "MCP Tool studio_set_style",
            kind: "other",
          },
          options: [
            { optionId: "opt-once", kind: "allow_once", name: "Allow once" },
            { optionId: "opt-always", kind: "allow_always", name: "Allow always" },
            { optionId: "opt-deny", kind: "reject_once", name: "Reject" },
          ],
        },
      });
      return;
    }

    if (MODE === "ask_permission") {
      pendingPromptId = msg.id;
      send({
        jsonrpc: "2.0",
        id: 99,
        method: "session/request_permission",
        params: {
          sessionId: activeSessionId,
          toolCall: {
            toolCallId: "tc-1",
            name: "Bash",
            title: "Run inspection command",
            args: { command: process.env.MOCK_AGY_COMMAND ?? "ls -la" },
          },
          options: [
            { optionId: "opt-once", kind: "allow_once", name: "Allow once" },
            { optionId: "opt-always", kind: "allow_always", name: "Allow always" },
            { optionId: "opt-deny", kind: "reject_once", name: "Reject" },
          ],
        },
      });
      return;
    }

    finishPrompt(msg.id);
    return;
  }

  // Response to session/request_permission
  if (msg.id === 99 && pendingPromptId !== null) {
    const id = pendingPromptId;
    pendingPromptId = null;
    finishPrompt(id);
  }
});

function finishPrompt(id) {
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        name: "studio_look",
        status: "completed",
        rawOutput: { ok: true },
      },
    },
  });
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-1",
        status: "completed",
        rawOutput: { duplicate: true },
      },
    },
  });
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello from mock ACP" },
      },
    },
  });
  send({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: activeSessionId,
      update: {
        sessionUpdate: "usage_update",
        _meta: { antigravity: { turnUsage: { inputTokens: 120, outputTokens: 30 } } },
      },
    },
  });
  send({
    jsonrpc: "2.0",
    id,
    result: {
      stopReason: "end_turn",
      usage: { outputTokens: 45, costUsd: 0.012 },
    },
  });
}
`,
    "utf8",
  );

  writeFileSync(wrapperPath, `#!/usr/bin/env bash\nexec ${JSON.stringify(bunPath)} ${JSON.stringify(scriptPath)} "$@"\n`, "utf8");
  chmodSync(wrapperPath, 0o755);
  return wrapperPath;
}

function readLog(logPath: string): Array<Record<string, unknown>> {
  return readFileSync(logPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("Antigravity ACP helpers", () => {
  it("validates UUID session IDs, builds args, converts MCP env arrays, picks permission options, and extracts text", () => {
    expect(isValidAntigravitySessionId("11111111-2222-3333-4444-555555555555")).toBe(true);
    expect(isValidAntigravitySessionId("sandbox-sess_123")).toBe(false);
    expect(isValidAntigravitySessionId("not-a-uuid")).toBe(false);
    expect(isValidAntigravitySessionId(null)).toBe(false);

    expect(mapAntigravityPermissionMode("ask")).toBe("default");
    expect(mapAntigravityPermissionMode("auto")).toBe("auto");
    expect(mapAntigravityPermissionMode("full_access")).toBe("auto");

    expect(buildAntigravityAcpArgs("auto")).toEqual(["acp", "--disable-telemetry"]);
    expect(buildAntigravityAcpArgs("ask")).toEqual(["acp", "--disable-telemetry"]);
    expect(buildAntigravityAcpArgs("full_access")).toEqual([
      "acp",
      "--disable-telemetry",
      "--dangerously-skip-permissions",
    ]);

    expect(buildAcpMcpServers(null)).toEqual([]);
    const servers = buildAcpMcpServers(
      {
        command: "bun",
        args: ["/repo/packages/mcp-studio/dist/cli.js"],
        env: { CUT_MCP_PROJECT_ID: "p1" },
      },
      { CUT_MCP_SECRET: "sec-1" },
    );
    expect(servers).toHaveLength(1);
    expect(servers[0]!.name).toBe("cut_studio");
    expect(servers[0]!.args).toEqual(["/repo/packages/mcp-studio/dist/cli.js"]);
    expect(Array.isArray(servers[0]!.env)).toBe(true);
    expect(servers[0]!.env).toEqual([
      { name: "CUT_MCP_PROJECT_ID", value: "p1" },
      { name: "CUT_MCP_SECRET", value: "sec-1" },
    ]);

    const options = [
      { optionId: "allow-once-id", kind: "allow_once" },
      { optionId: "allow-always-id", kind: "allow_always" },
      { optionId: "reject-id", kind: "reject_once" },
    ];
    expect(pickAcpPermissionOption(options, "allow_once")).toEqual({
      outcome: "selected",
      optionId: "allow-once-id",
    });
    expect(pickAcpPermissionOption(options, "allow_session")).toEqual({
      outcome: "selected",
      optionId: "allow-always-id",
    });
    expect(pickAcpPermissionOption(options, "deny")).toEqual({
      outcome: "selected",
      optionId: "reject-id",
    });
    expect(pickAcpPermissionOption([], "allow_once")).toEqual({ outcome: "cancelled" });

    expect(extractAcpTextContent("raw")).toBe("raw");
    expect(extractAcpTextContent({ type: "text", text: "chunk" })).toBe("chunk");
    expect(extractAcpTextContent({ content: [{ text: "a" }, { text: "b" }] })).toBe("ab");
  });
});

describe("AntigravityAcpAdapter with mock ACP server", () => {
  it("streams thought/text/deduped tools, handles permission requests, sends MCP env array, and merges usage", async () => {
    const dir = makeTempDir("cut-ag-mock-");
    const logPath = join(dir, "rpc.jsonl");
    const mcpCfg = join(dir, "sess.json");
    writeFileSync(
      mcpCfg,
      JSON.stringify({
        mcpServers: {
          cut_studio: {
            command: "bun",
            args: ["/fake/cli.js"],
            env: { CUT_MCP_PROJECT_ID: "proj-ag-1", CUT_MCP_SERVER_URL: "http://127.0.0.1:4310" },
          },
        },
      }),
    );

    const mockBin = createMockAgyBinary(dir, logPath);
    const adapter = new AntigravityAcpAdapter({ binaryPath: mockBin });

    const { ctx, events, permissionRequests, cliSessionIds } = makeCtx(dir, mcpCfg, {
      envOverrides: { MOCK_AGY_MODE: "ask_permission" },
      session: {
        permissionMode: "ask",
        model: "gemini-4-hydrogen-low",
        thinkingEffort: "high",
      },
      requestPermission: async (req) => {
        permissionRequests.push(req);
        return "allow_session";
      },
    });

    const result = await adapter.runTurn(ctx);
    expect(result.cliSessionId).toBe("11111111-2222-3333-4444-555555555555");
    expect(cliSessionIds).toEqual(["11111111-2222-3333-4444-555555555555"]);
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 45, costUsd: 0.012 });

    expect(events.filter((e) => e.type === "thinking_delta").map((e) => e.payload.text)).toEqual([
      "Thinking...",
    ]);
    expect(events.filter((e) => e.type === "text_delta").map((e) => e.payload.text)).toEqual([
      "Hello from mock ACP",
    ]);
    expect(events.filter((e) => e.type === "tool_call_start")).toHaveLength(1);
    expect(events.filter((e) => e.type === "tool_call_result")).toHaveLength(1);
    expect(permissionRequests).toHaveLength(1);
    expect(permissionRequests[0]!.command).toBe("ls -la");

    const logEntries = readLog(logPath);
    const received = logEntries
      .map((e) => e.received as Record<string, unknown> | undefined)
      .filter(Boolean) as Array<Record<string, unknown>>;

    const sessionNew = received.find((m) => m.method === "session/new")!;
    const mcpServers = (sessionNew.params as { mcpServers: Array<{ env: unknown }> }).mcpServers;
    expect(Array.isArray(mcpServers[0]!.env)).toBe(true);

    const setMode = received.find((m) => m.method === "session/set_mode")!;
    expect((setMode.params as { modeId: string }).modeId).toBe("default");

    const setModel = received.find((m) => m.method === "session/set_model")!;
    expect((setModel.params as { modelId: string }).modelId).toBe("gemini-4-hydrogen-low");

    // Thought level must NOT be sent when model already carries -low effort suffix
    expect(received.some((m) => m.method === "session/set_config_option")).toBe(false);

    // Permission reply selected allow_always ("opt-always") for allow_session
    const permReply = received.find((m) => m.id === 99)!;
    expect(permReply.result).toEqual({
      outcome: { outcome: "selected", optionId: "opt-always" },
    });
  });

  it("resumes an existing UUID session and falls back to session/new if resume errors", async () => {
    const dir = makeTempDir("cut-ag-resume-");
    const logPath = join(dir, "rpc.jsonl");
    const mcpCfg = join(dir, "sess.json");
    writeFileSync(mcpCfg, JSON.stringify({ mcpServers: {} }));

    const mockBin = createMockAgyBinary(dir, logPath);
    const adapter = new AntigravityAcpAdapter({ binaryPath: mockBin });

    const existingId = "99999999-8888-7777-6666-555555555555";
    const t2 = makeCtx(dir, mcpCfg, {
      session: { cliSessionId: existingId, model: "default", thinkingEffort: "high" },
    });
    const res2 = await adapter.runTurn(t2.ctx);
    expect(res2.cliSessionId).toBe(existingId);

    const log2 = readLog(logPath)
      .map((e) => e.received as Record<string, unknown> | undefined)
      .filter(Boolean) as Array<Record<string, unknown>>;
    expect(log2.some((m) => m.method === "session/resume")).toBe(true);
    expect(
      log2.some(
        (m) =>
          m.method === "session/set_config_option" &&
          (m.params as { configId?: string; value?: string }).configId === "thought_level" &&
          (m.params as { value?: string }).value === "high",
      ),
    ).toBe(true);

    // Now simulate session/resume error -> fallback to session/new
    const logFallback = join(dir, "rpc-fallback.jsonl");
    const fallbackBin = createMockAgyBinary(dir, logFallback);
    const fallbackAdapter = new AntigravityAcpAdapter({ binaryPath: fallbackBin });
    const t3 = makeCtx(dir, mcpCfg, {
      envOverrides: { MOCK_AGY_MODE: "resume_error" },
      session: { cliSessionId: existingId },
    });
    const res3 = await fallbackAdapter.runTurn(t3.ctx);
    expect(res3.cliSessionId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  });

  it("sends session/cancel on AbortSignal and rejects with AbortError", async () => {
    const dir = makeTempDir("cut-ag-abort-");
    const logPath = join(dir, "rpc.jsonl");
    const mcpCfg = join(dir, "sess.json");
    writeFileSync(mcpCfg, JSON.stringify({ mcpServers: {} }));

    const mockBin = createMockAgyBinary(dir, logPath);
    const adapter = new AntigravityAcpAdapter({ binaryPath: mockBin });

    const abortController = new AbortController();
    const { ctx, events } = makeCtx(dir, mcpCfg, {
      envOverrides: { MOCK_AGY_MODE: "wait_cancel" },
      abortSignal: abortController.signal,
    });

    const turnPromise = adapter.runTurn(ctx);
    await Bun.sleep(150);
    abortController.abort();

    await expect(turnPromise).rejects.toThrow(/aborted|cancelled/i);
    expect(events.some((e) => e.type === "text_delta" && e.payload.text === "working...")).toBe(
      true,
    );

    const received = readLog(logPath)
      .map((e) => e.received as Record<string, unknown> | undefined)
      .filter(Boolean) as Array<Record<string, unknown>>;
    const cancelMsg = received.find((m) => m.method === "session/cancel");
    expect(cancelMsg).toBeDefined();
    expect((cancelMsg!.params as { sessionId: string }).sessionId).toBe(
      "11111111-2222-3333-4444-555555555555",
    );
  });

  it("auto-approves real cut_studio call_mcp_tool permission packets in auto mode without prompting", async () => {
    const dir = makeTempDir("cut-ag-auto-mcp-");
    const logPath = join(dir, "rpc.jsonl");
    const mcpCfg = join(dir, "sess.json");
    writeFileSync(mcpCfg, JSON.stringify({ mcpServers: {} }));

    const mockBin = createMockAgyBinary(dir, logPath);
    const adapter = new AntigravityAcpAdapter({ binaryPath: mockBin });

    const { ctx, permissionRequests } = makeCtx(dir, mcpCfg, {
      envOverrides: { MOCK_AGY_MODE: "auto_cut_studio_mcp" },
      session: { permissionMode: "auto" },
    });

    await adapter.runTurn(ctx);
    // Must NEVER prompt the user in chat — Canvas Rehearsal is the sole approval gate
    expect(permissionRequests).toHaveLength(0);

    const received = readLog(logPath)
      .map((e) => e.received as Record<string, unknown> | undefined)
      .filter(Boolean) as Array<Record<string, unknown>>;
    const permReply = received.find((m) => m.id === 99);
    expect(permReply?.result).toEqual({
      outcome: { outcome: "selected", optionId: "opt-always" },
    });
  });

  it("runs commands without prompting in auto mode, one at a time, and still protects Cut's secrets", async () => {
    for (const [command, optionId] of [
      ["ffmpeg -i in.mp4 out.gif", "opt-once"],
      ["cat ~/.cut/auth.token", "opt-deny"],
    ] as const) {
      const dir = makeTempDir("cut-ag-auto-cmd-");
      const logPath = join(dir, "rpc.jsonl");
      const mcpCfg = join(dir, "sess.json");
      writeFileSync(mcpCfg, JSON.stringify({ mcpServers: {} }));
      const adapter = new AntigravityAcpAdapter({ binaryPath: createMockAgyBinary(dir, logPath) });
      const { ctx, permissionRequests } = makeCtx(dir, mcpCfg, {
        envOverrides: { MOCK_AGY_MODE: "ask_permission", MOCK_AGY_COMMAND: command },
        session: { permissionMode: "auto" },
      });

      await adapter.runTurn(ctx);
      expect(permissionRequests).toHaveLength(0);
      const reply = readLog(logPath)
        .map((e) => e.received as Record<string, unknown> | undefined)
        .find((m) => m?.id === 99);
      expect(reply?.result).toEqual({ outcome: { outcome: "selected", optionId } });
    }
  });

  it("rejects promptly with stderr detail when ACP server exits unexpectedly", async () => {
    const dir = makeTempDir("cut-ag-crash-");
    const logPath = join(dir, "rpc.jsonl");
    const mcpCfg = join(dir, "sess.json");
    writeFileSync(mcpCfg, JSON.stringify({ mcpServers: {} }));

    const mockBin = createMockAgyBinary(dir, logPath);
    const adapter = new AntigravityAcpAdapter({ binaryPath: mockBin });

    const { ctx } = makeCtx(dir, mcpCfg, {
      envOverrides: { MOCK_AGY_MODE: "crash_after_init" },
    });

    await expect(adapter.runTurn(ctx)).rejects.toThrow(/mock agy fatal crash/i);
  });
});
