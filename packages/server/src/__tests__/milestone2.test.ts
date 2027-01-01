import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { STUDIO_TOOL_NAMES, type AgentStreamEvent } from "@cut/shared";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCutServer, type CutRunningServer } from "../index.js";

function createTestCompositionHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Test Composition</title>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/gsap.min.js"></script>
  <style>
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #0a0a0a; color: #f5f5f5; }
    #headline { position: absolute; left: 120px; top: 200px; font-size: 64px; color: #ffffff; }
  </style>
</head>
<body>
  <section id="stage" data-composition-id="main" data-hf-root data-hf-id="hf-stage" data-width="1920" data-height="1080" data-fps="30" data-duration="8">
    <h1 id="headline" class="clip" data-hf-id="hf-headline" data-start="0" data-duration="8" data-track-index="0">Initial Title</h1>
  </section>
  <script>
    var tl = gsap.timeline({ paused: true });
    tl.from("#headline", { y: 24, opacity: 0, duration: 0.6 }, 0);
    window.__timelines = { main: tl };
  </script>
</body>
</html>
`;
}

async function openWs(url: string): Promise<{
  ws: WebSocket;
  messages: unknown[];
  nextMessage: (predicate?: (m: unknown) => boolean, timeoutMs?: number) => Promise<unknown>;
  close: () => Promise<void>;
}> {
  const messages: unknown[] = [];
  const waiters: Array<{
    predicate?: (m: unknown) => boolean;
    resolve: (m: unknown) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const ws = new WebSocket(url);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`WS connect timeout: ${url}`)), 4000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`WS connect error: ${url}`));
    });
  });

  ws.addEventListener("message", (event) => {
    let parsed: unknown = event.data;
    if (typeof event.data === "string") {
      try {
        parsed = JSON.parse(event.data);
      } catch {
        parsed = event.data;
      }
    }
    messages.push(parsed);

    for (let i = 0; i < waiters.length; i++) {
      const w = waiters[i]!;
      if (!w.predicate || w.predicate(parsed)) {
        waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(parsed);
        break;
      }
    }
  });

  const nextMessage = (predicate?: (m: unknown) => boolean, timeoutMs = 4000) => {
    // Check already-received messages? Caller uses this for future or filtered stream; check buffered only when predicate supplied:
    if (predicate) {
      const existing = messages.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
    }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for WebSocket message")),
        timeoutMs,
      );
      waiters.push({ predicate, resolve, reject, timer });
    });
  };

  const close = () =>
    new Promise<void>((resolve) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }
      ws.addEventListener("close", () => resolve(), { once: true });
      ws.close();
    });

  return { ws, messages, nextMessage, close };
}

describe("Milestone 2B: McpRouter, Headless Fallback & Agent Session Routes", () => {
  let tmpRoot: string;
  let projectsDir: string;
  let snapshotsDir: string;
  let dbPath: string;
  let tokenFilePath: string;
  let settingsKeyFile: string;
  let historyRoot: string;
  let srv: CutRunningServer;
  let masterToken: string;
  let internalSecret: string;
  let projectId: string;
  let projectDir: string;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "cut-m2-test-"));
    projectsDir = join(tmpRoot, "projects");
    snapshotsDir = join(tmpRoot, "snapshots");
    dbPath = join(tmpRoot, "cut.db");
    tokenFilePath = join(tmpRoot, "auth.token");
    settingsKeyFile = join(tmpRoot, "settings.key");
    historyRoot = join(tmpRoot, "history");

    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(snapshotsDir, { recursive: true });
    mkdirSync(historyRoot, { recursive: true });

    srv = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      dbPath,
      tokenFilePath,
      settingsKeyFile,
      projectsDir,
      snapshotsDir,
      historyRoot,
    });

    masterToken = srv.appHandle.context.tokenStore.masterToken;
    internalSecret = srv.appHandle.context.tokenStore.internalMcpSecret;

    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "M2 Test Film", mode: "blank", duration: 8 }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { project: { id: string; dir: string } };
    projectId = created.project.id;
    projectDir = created.project.dir;
    writeFileSync(join(projectDir, "index.html"), createTestCompositionHtml(), "utf8");
  });

  afterAll(async () => {
    await srv.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function invokeInternalMcp(toolName: string, args: Record<string, unknown> = {}) {
    const res = await fetch(`${srv.origin}/internal/mcp/${projectId}/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Cut-Mcp-Secret": internalSecret,
      },
      body: JSON.stringify({ toolName, args }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { origin: "browser" | "headless"; result: Record<string, unknown> };
  }

  it("guards /internal/mcp/* with X-Cut-Mcp-Secret and executes all 12 tools in headless fallback mode", async () => {
    // Rejects missing/bad secret
    const unauth = await fetch(`${srv.origin}/internal/mcp/${projectId}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ toolName: "studio_look", args: {} }),
    });
    expect(unauth.status).toBe(401);

    const statusRes = await fetch(`${srv.origin}/api/projects/${projectId}/mcp-status`, {
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as { mode: string; connectedClients: number };
    expect(statusJson.mode).toBe("headless");
    expect(statusJson.connectedClients).toBe(0);

    // 1. studio_look
    const lookRes = await invokeInternalMcp("studio_look", { limit: 50 });
    expect(lookRes.origin).toBe("headless");
    expect(lookRes.result.ok).toBe(true);
    const elements = lookRes.result.elements as Array<{ handle: string; label: string; tag: string }>;
    const headlineEl = elements.find((e) => e.label === "#headline" || e.tag === "h1");
    expect(headlineEl).toBeDefined();
    const handle = headlineEl!.handle;

    // 2. studio_select
    const selectRes = await invokeInternalMcp("studio_select", { handle });
    expect(selectRes.result.ok).toBe(true);
    expect(selectRes.result.handle).toBe(handle);

    // 3. studio_seek
    const seekRes = await invokeInternalMcp("studio_seek", { time: 2.25 });
    expect(seekRes.result.ok).toBe(true);
    expect(seekRes.result.playhead).toBe(2.25);

    // 4. studio_frame
    const frameRes = await invokeInternalMcp("studio_frame", { settleMs: 10 });
    expect(frameRes.result.ok).toBe(true);
    expect(String(frameRes.result.url)).toContain(`/api/projects/${projectId}/thumbnail/index.html`);
    expect(frameRes.result.time).toBe(2.25);

    // 5. studio_inspect (using stored selection when handle omitted)
    const inspectRes = await invokeInternalMcp("studio_inspect", {});
    expect(inspectRes.result.ok).toBe(true);
    expect(inspectRes.result.text).toBe("Initial Title");
    expect(inspectRes.result.isCurrentSelection).toBe(true);

    // 6. studio_set_text
    const setTextRes = await invokeInternalMcp("studio_set_text", {
      handle,
      text: "Updated Title",
    });
    expect(setTextRes.result.ok).toBe(true);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toContain("Updated Title");

    // 7. studio_set_style (normalizes kebab-case -> camelCase)
    const setStyleRes = await invokeInternalMcp("studio_set_style", {
      handle,
      styles: { color: "#f5c542", "font-size": "84px" },
    });
    expect(setStyleRes.result.ok).toBe(true);
    const afterStyleHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(afterStyleHtml).toContain("#f5c542");
    expect(afterStyleHtml).toContain("84px");

    // 8. studio_transform
    const transformRes = await invokeInternalMcp("studio_transform", {
      handle,
      x: 160,
      y: 240,
      width: 900,
      height: 180,
      rotate: 5,
    });
    expect(transformRes.result.ok).toBe(true);
    const afterTransformHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(afterTransformHtml).toContain('data-x="160"');
    expect(afterTransformHtml).toContain('data-y="240"');
    expect(afterTransformHtml).toContain("rotate: 5deg");

    // 9. studio_add_animation
    const addAnimRes = await invokeInternalMcp("studio_add_animation", {
      handle,
      method: "to",
    });
    expect(addAnimRes.result.ok).toBe(true);
    const animationId = addAnimRes.result.animationId as string;
    expect(typeof animationId).toBe("string");
    expect(animationId.length).toBeGreaterThan(0);

    // 10. studio_update_animation
    const updAnimRes = await invokeInternalMcp("studio_update_animation", {
      handle,
      animationId,
      duration: 1.8,
      ease: "power2.out",
      position: 0.5,
    });
    expect(updAnimRes.result.ok).toBe(true);
    const updatedAnimationId = (updAnimRes.result.animationId as string) || animationId;

    // 11. studio_add_keyframe
    const addKfRes = await invokeInternalMcp("studio_add_keyframe", {
      handle,
      animationId: updatedAnimationId,
      percent: 50,
      properties: { scale: 1.1 },
    });
    expect(addKfRes.result.ok).toBe(true);
    const kfAnimationId = (addKfRes.result.animationId as string) || updatedAnimationId;

    // 12. studio_delete_animation
    const delAnimRes = await invokeInternalMcp("studio_delete_animation", {
      handle,
      animationId: kfAnimationId,
    });
    expect(delAnimRes.result.ok).toBe(true);
  });

  it("routes MCP calls to active browser WS tab, falls back across tabs, and falls through to headless on mid-call disconnect", async () => {
    const ticketRes1 = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    const t1 = ((await ticketRes1.json()) as { ticket: string }).ticket;

    const ticketRes2 = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    const t2 = ((await ticketRes2.json()) as { ticket: string }).ticket;

    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const tab1 = await openWs(`${wsOrigin}/ws/studio-mcp/${projectId}?ticket=${t1}`);
    tab1.ws.send(
      JSON.stringify({
        type: "register_tools",
        projectId,
        tools: [...STUDIO_TOOL_NAMES],
        compositionPath: "index.html",
      }),
    );
    const reg1 = (await tab1.nextMessage((m) => (m as { type?: string }).type === "registered")) as {
      type: string;
      mode: string;
      toolCount: number;
    };
    expect(reg1.mode).toBe("browser");
    expect(reg1.toolCount).toBe(STUDIO_TOOL_NAMES.length);

    // Connect newer tab 2 — it should take priority
    const tab2 = await openWs(`${wsOrigin}/ws/studio-mcp/${projectId}?ticket=${t2}`);
    tab2.ws.send(
      JSON.stringify({
        type: "register_tools",
        projectId,
        tools: [...STUDIO_TOOL_NAMES],
      }),
    );
    await tab2.nextMessage((m) => (m as { type?: string }).type === "registered");

    const statusJson = (await (
      await fetch(`${srv.origin}/api/projects/${projectId}/mcp-status`, {
        headers: { Authorization: `Bearer ${masterToken}` },
      })
    ).json()) as { mode: string; connectedClients: number };
    expect(statusJson.mode).toBe("browser");
    expect(statusJson.connectedClients).toBe(2);

    // Auto-reply on tab 2
    tab2.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string; callId?: string; toolName?: string };
      if (msg.type === "tool_invoke" && msg.callId) {
        tab2.ws.send(
          JSON.stringify({
            type: "tool_result",
            callId: msg.callId,
            ok: true,
            result: { ok: true, fromTab: 2, toolName: msg.toolName },
          }),
        );
      }
    });

    const invoke2 = await invokeInternalMcp("studio_look", {});
    expect(invoke2.origin).toBe("browser");
    expect(invoke2.result.fromTab).toBe(2);

    // Close tab 2 -> tab 1 becomes active, and if tab 1 disconnects mid-call, falls back to headless!
    await tab2.close();

    // Let tab 1 intentionally close right when it receives tool_invoke (mid-call disconnect!)
    tab1.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as { type: string };
      if (msg.type === "tool_invoke") {
        tab1.ws.close();
      }
    });

    const fallbackRes = await invokeInternalMcp("studio_look", {});
    expect(fallbackRes.origin).toBe("headless");
    expect(fallbackRes.result.ok).toBe(true);

    const statusAfter = (await (
      await fetch(`${srv.origin}/api/projects/${projectId}/mcp-status`, {
        headers: { Authorization: `Bearer ${masterToken}` },
      })
    ).json()) as { mode: string; connectedClients: number };
    expect(statusAfter.mode).toBe("headless");
    expect(statusAfter.connectedClients).toBe(0);
  });

  it("runs SandboxAdapter turns over REST/WS with afterSeq replay, ask permissions, steer/queue, and Shadow Git undo", async () => {
    const authHeaders = {
      Authorization: `Bearer ${masterToken}`,
      "Content-Type": "application/json",
    };

    // Reset index.html to known clean state
    const originalHtml = createTestCompositionHtml();
    writeFileSync(join(projectDir, "index.html"), originalHtml, "utf8");

    // Probe agents
    const agentsRes = await fetch(`${srv.origin}/api/agents/status`, { headers: authHeaders });
    expect(agentsRes.status).toBe(200);
    const agentsJson = (await agentsRes.json()) as { agents: Array<{ id: string }> };
    expect(agentsJson.agents.some((a) => a.id === "sandbox")).toBe(true);

    // Create session
    const sessRes = await fetch(`${srv.origin}/api/projects/${projectId}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "E2E Film Session", agentId: "sandbox", permissionMode: "auto" }),
    });
    expect(sessRes.status).toBe(201);
    const sessionId = ((await sessRes.json()) as { session: { id: string } }).session.id;

    // Create a pending video edit and consume it via pendingEditIds
    const peRes = await fetch(`${srv.origin}/api/projects/${projectId}/pending-edits`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        kind: "comment",
        compositionPath: "index.html",
        time: 1.0,
        note: "Change color to #f5c542",
        pin: { x: 400, y: 300, normX: 0.2, normY: 0.3 },
      }),
    });
    expect(peRes.status).toBe(201);
    const editId = ((await peRes.json()) as { edit: { id: string } }).edit.id;

    // Connect session WS before sending message
    const ticket1 = ((await (await fetch(`${srv.origin}/api/auth/ws-ticket`, { method: "POST", headers: authHeaders })).json()) as { ticket: string }).ticket;
    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const ws1 = await openWs(`${wsOrigin}/ws/session/${sessionId}?afterSeq=0&ticket=${ticket1}`);
    await ws1.nextMessage((m) => (m as { type?: string }).type === "replay_end");

    const msgRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        prompt: 'Update headline text to "Gold Title" and change color to #f5c542',
        pendingEditIds: [editId],
      }),
    });
    expect(msgRes.status).toBe(200);
    const msgJson = (await msgRes.json()) as { action: string; turnId: string };
    expect(msgJson.action).toBe("started");
    const turn1Id = msgJson.turnId;

    await ws1.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn1Id,
      8000,
    );

    // Pending edit should have been consumed
    const remainingEdits = (await (
      await fetch(`${srv.origin}/api/projects/${projectId}/pending-edits`, { headers: authHeaders })
    ).json()) as { edits: unknown[] };
    expect(remainingEdits.edits).toHaveLength(0);

    // HTML on disk was edited
    const editedHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(editedHtml).toContain("Gold Title");
    expect(editedHtml).toContain("#f5c542");

    // Test afterSeq replay (no missing, no duplicate seqs)
    const ticket2 = ((await (await fetch(`${srv.origin}/api/auth/ws-ticket`, { method: "POST", headers: authHeaders })).json()) as { ticket: string }).ticket;
    const ws2 = await openWs(`${wsOrigin}/ws/session/${sessionId}?afterSeq=2&ticket=${ticket2}`);
    await ws2.nextMessage((m) => (m as { type?: string }).type === "replay_end");
    const replayedSeqs = ws2.messages
      .filter((m) => (m as { type?: string }).type === "event")
      .map((m) => (m as { event: AgentStreamEvent }).event.seq);
    expect(replayedSeqs.length).toBeGreaterThan(2);
    expect(replayedSeqs[0]).toBe(3);
    expect(new Set(replayedSeqs).size).toBe(replayedSeqs.length);
    await ws2.close();

    // Test ask permission flow via POST /permission
    await fetch(`${srv.origin}/api/sessions/${sessionId}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ permissionMode: "ask" }),
    });

    const askMsgRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Change color to #3b82f6" }),
    });
    expect(askMsgRes.status).toBe(200);
    const turn2Id = ((await askMsgRes.json()) as { turnId: string }).turnId;

    const permEv = (await ws1.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "permission_request" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn2Id,
      5000,
    )) as { event: AgentStreamEvent };

    const permPostRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/permission`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        requestId: permEv.event.payload.requestId,
        decision: "allow_session",
      }),
    });
    expect(permPostRes.status).toBe(200);

    await ws1.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn2Id,
      8000,
    );
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toContain("#3b82f6");

    // Test Shadow Git undo back to turn 1 pre-snapshot (reverts both turn 1 & turn 2!)
    const undoRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/turns/${turn1Id}/undo`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(undoRes.status).toBe(200);
    const undoJson = (await undoRes.json()) as {
      ok: boolean;
      turns: Array<{ id: string; status: string }>;
    };
    expect(undoJson.ok).toBe(true);
    expect(undoJson.turns.find((t) => t.id === turn1Id)?.status).toBe("rolled_back");
    expect(undoJson.turns.find((t) => t.id === turn2Id)?.status).toBe("rolled_back");
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(originalHtml);

    await ws1.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_rolled_back",
      4000,
    );

    // Test queue + steer
    const t3Res = await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Make a promo "First Draft"' }),
    });
    const t3Id = ((await t3Res.json()) as { turnId: string }).turnId;

    const queueRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Change color to #22c55e', mode: "queue" }),
    });
    expect(queueRes.status).toBe(200);
    expect(((await queueRes.json()) as { action: string }).action).toBe("queued");

    const steerRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/steer`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Make a promo "Steered Final"' }),
    });
    expect(steerRes.status).toBe(200);
    const steerJson = (await steerRes.json()) as { action: string; turnId: string };
    expect(steerJson.action).toBe("steered");

    await ws1.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
        (m as { event: AgentStreamEvent }).event.turnId === steerJson.turnId,
      8000,
    );

    const histRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/history`, {
      headers: authHeaders,
    });
    const histJson = (await histRes.json()) as {
      turns: Array<{ id: string; status: string }>;
    };
    expect(histJson.turns.find((t) => t.id === t3Id)?.status).toBe("cancelled");
    expect(histJson.turns.find((t) => t.id === steerJson.turnId)?.status).toBe("completed");
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toContain("Steered Final");

    // Test 409 conflict does NOT consume pendingEditIds
    const pe2Res = await fetch(`${srv.origin}/api/projects/${projectId}/pending-edits`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        kind: "comment",
        compositionPath: "index.html",
        time: 0.5,
        note: "Keep me on 409",
      }),
    });
    expect(pe2Res.status).toBe(201);
    const pe2Id = ((await pe2Res.json()) as { edit: { id: string } }).edit.id;

    // Start turn and immediately try mode: "send" while running -> 409, pending edit preserved
    await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Make headline color #ef4444" }),
    });
    const conflictRes = await fetch(`${srv.origin}/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Conflicting send", mode: "send", pendingEditIds: [pe2Id] }),
    });
    expect(conflictRes.status).toBe(409);

    const preservedEdits = (await (
      await fetch(`${srv.origin}/api/projects/${projectId}/pending-edits`, { headers: authHeaders })
    ).json()) as { edits: Array<{ id: string }> };
    expect(preservedEdits.edits.some((e) => e.id === pe2Id)).toBe(true);

    await fetch(`${srv.origin}/api/sessions/${sessionId}/cancel`, {
      method: "POST",
      headers: authHeaders,
    });

    await ws1.close();
  });
});
