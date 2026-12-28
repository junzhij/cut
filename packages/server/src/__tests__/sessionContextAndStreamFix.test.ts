import { describe, expect, it } from "bun:test";
import { Readable } from "node:stream";
import { responseBody } from "@cut/core/failed-response";
import {
  AgentOrchestrator,
  buildAgentPrompt,
  type AgentExecutionContext,
  type CodingAgentAdapter,
  type ConversationHistoryTurn,
  type SessionStoreAdapter,
} from "@cut/agent-bridge";
import type { AgentStreamEvent, AgentTurn, ChatSession } from "@cut/shared";

describe("Bun readonly stream error & SQLite session context recovery", () => {
  it("responseBody never throws when stream emits an Error with readonly message/stack/path", async () => {
    const stream = new Readable({
      read() {
        // controlled push
      },
    });
    const webStream = responseBody(stream);
    const reader = webStream.getReader();

    const readonlyErr = new Error("raw \x1b[31merror\x1b[0m") as NodeJS.ErrnoException;
    Object.defineProperty(readonlyErr, "message", {
      value: "raw \x1b[31merror\x1b[0m",
      writable: false,
      configurable: false,
    });
    Object.defineProperty(readonlyErr, "stack", {
      value: "Error: readonly stack",
      writable: false,
      configurable: false,
    });
    Object.defineProperty(readonlyErr, "path", {
      value: "/tmp/file\x1b[0m.mp4",
      writable: false,
      configurable: false,
    });

    // Emitting error must NOT throw TypeError: Attempted to assign to readonly property
    expect(() => stream.destroy(readonlyErr)).not.toThrow();

    await expect(reader.read()).rejects.toThrow(/error/);
  });

  it("persists cliSessionId immediately mid-turn via onCliSessionId even if turn fails before completion", async () => {
    let savedSession: ChatSession = {
      id: "sess-eager-1",
      projectId: "proj-1",
      title: "Test",
      agentId: "claude",
      model: "default",
      permissionMode: "auto",
      thinkingEffort: "medium",
      cliSessionId: null,
      activeSkills: [],
      isRunning: false,
      lastSeq: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    let seq = 0;

    const store: SessionStoreAdapter = {
      getSession: () => savedSession,
      updateSession: (_id, patch) => {
        savedSession = { ...savedSession, ...patch };
      },
      createTurn: (t) => ({ ...t, seqEnd: null }),
      updateTurn: () => {},
      appendEvent: (sessionId, turnId, type, payload): AgentStreamEvent => ({
        seq: ++seq,
        sessionId,
        turnId,
        type,
        payload,
        createdAt: Date.now(),
      }),
      getPermissionRule: () => null,
      savePermissionRule: () => {},
    };

    const crashingClaude: CodingAgentAdapter = {
      id: "claude",
      probeStatus: async () => ({
        id: "claude",
        name: "Claude",
        tagline: "",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [{ id: "default", label: "Default" }],
        installCommand: "",
        loginCommand: "",
      }),
      runTurn: async (ctx: AgentExecutionContext) => {
        ctx.onCliSessionId?.("550e8400-e29b-41d4-a716-446655440000");
        // Simulate server crash / mid-turn error right after init event
        throw new Error("Simulated mid-turn interruption");
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      getProjectContext: () => ({ projectDir: "/tmp", playhead: 0, compositionPath: "index.html" }),
      adapters: { claude: crashingClaude },
      enableSandbox: false,
    });

    await orchestrator.send(savedSession.id, { prompt: "Start editing clips" });
    await orchestrator.waitForSessionIdle(savedSession.id);

    expect(savedSession.cliSessionId).toBe("550e8400-e29b-41d4-a716-446655440000");
  });

  it("injects prior SQLite conversation history into prompt when cliSessionId is absent, and omits it once cliSessionId exists", async () => {
    const receivedPrompts: string[] = [];
    let savedSession: ChatSession = {
      id: "sess-hist-1",
      projectId: "proj-1",
      title: "Test",
      agentId: "claude",
      model: "default",
      permissionMode: "auto",
      thinkingEffort: "medium",
      cliSessionId: null,
      activeSkills: [],
      isRunning: false,
      lastSeq: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const priorHistory: ConversationHistoryTurn[] = [
      {
        prompt: "帮我用理发工作室的7段clips做1分钟宣传片",
        assistantText: "已检查素材，等待确认授权后继续。",
        toolSummary: ["studio_look"],
        status: "failed",
        error: "Server restarted while turn was in progress",
      },
    ];
    let seq = 0;

    const store: SessionStoreAdapter = {
      getSession: () => savedSession,
      updateSession: (_id, patch) => {
        savedSession = { ...savedSession, ...patch };
      },
      createTurn: (t): AgentTurn => ({ ...t, seqEnd: null }),
      updateTurn: () => {},
      appendEvent: (sessionId, turnId, type, payload): AgentStreamEvent => ({
        seq: ++seq,
        sessionId,
        turnId,
        type,
        payload,
        createdAt: Date.now(),
      }),
      getPermissionRule: () => null,
      savePermissionRule: () => {},
      getConversationHistory: () => priorHistory,
    };

    const spyClaude: CodingAgentAdapter = {
      id: "claude",
      probeStatus: async () => ({
        id: "claude",
        name: "Claude",
        tagline: "",
        installed: true,
        authenticated: true,
        authDetail: "ok",
        models: [{ id: "default", label: "Default" }],
        installCommand: "",
        loginCommand: "",
      }),
      runTurn: async (ctx: AgentExecutionContext) => {
        receivedPrompts.push(ctx.prompt);
        ctx.onCliSessionId?.("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
        return { cliSessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", usage: null };
      },
    };

    const orchestrator = new AgentOrchestrator({
      store,
      getProjectContext: () => ({ projectDir: "/tmp", playhead: 0, compositionPath: "index.html" }),
      adapters: { claude: spyClaude },
      enableSandbox: false,
    });

    // Turn with cliSessionId === null -> restores prior conversation history
    await orchestrator.send(savedSession.id, { prompt: "现在已经授权" });
    await orchestrator.waitForSessionIdle(savedSession.id);
    expect(receivedPrompts[0]).toContain("Prior Conversation History");
    expect(receivedPrompts[0]).toContain("帮我用理发工作室的7段clips做1分钟宣传片");
    expect(receivedPrompts[0]).toContain("现在已经授权");

    // Next turn now has cliSessionId -> uses native --resume without duplicating history
    await orchestrator.send(savedSession.id, { prompt: "把字幕改成金色" });
    await orchestrator.waitForSessionIdle(savedSession.id);
    expect(receivedPrompts[1]).not.toContain("Prior Conversation History");
    expect(receivedPrompts[1]).toContain("把字幕改成金色");

    // Direct promptBuilder smoke check
    const built = buildAgentPrompt({
      prompt: "Continue",
      conversationHistory: priorHistory,
    });
    expect(built).toContain("Prior Turn 1 (failed)");
    expect(built).toContain("Tools used: studio_look");
  });
});
