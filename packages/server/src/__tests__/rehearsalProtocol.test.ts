import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { STUDIO_TOOL_NAMES } from "@cut/shared";
import { SandboxAdapter } from "@cut/agent-bridge";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCutServer, type CutRunningServer } from "../index.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

function sampleHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Rehearsal Protocol Test</title>
  <style>
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #0a0a0a; color: #ffffff; }
    #headline { position: absolute; left: 120px; top: 200px; font-size: 64px; color: #ffffff; }
  </style>
</head>
<body>
  <section id="stage" data-composition-id="main" data-hf-root data-hf-id="hf-stage" data-width="1920" data-height="1080" data-fps="30" data-duration="8">
    <h1 id="headline" class="clip" data-hf-id="hf-headline" data-start="0" data-duration="8" data-track-index="0">Original Safe Text</h1>
  </section>
</body>
</html>
`;
}

async function openMockBrowserWs(url: string) {
  const received: Array<Record<string, unknown>> = [];
  const waiters: Array<{
    pred: (m: Record<string, unknown>) => boolean;
    resolve: (m: Record<string, unknown>) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("WS open timeout")), 3000);
    ws.addEventListener("open", () => {
      clearTimeout(t);
      resolve();
    });
    ws.addEventListener("error", () => {
      clearTimeout(t);
      reject(new Error("WS open error"));
    });
  });

  ws.addEventListener("message", (ev) => {
    try {
      const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
      received.push(parsed);
      for (let i = 0; i < waiters.length; i++) {
        const w = waiters[i]!;
        if (w.pred(parsed)) {
          waiters.splice(i, 1);
          clearTimeout(w.timer);
          w.resolve(parsed);
          break;
        }
      }
    } catch {
      // ignore
    }
  });

  const waitFor = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 3000) => {
    const existing = received.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS message timeout")), timeoutMs);
      waiters.push({ pred, resolve, timer });
    });
  };

  return {
    ws,
    received,
    waitFor,
    send: (obj: unknown) => ws.send(JSON.stringify(obj)),
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.addEventListener("close", () => resolve(), { once: true });
        ws.close();
      }),
  };
}

describe("Rehearsal Protocol: McpRouter timeout extension, safe disconnect, cancel, and Sandbox decline", () => {
  let tmpRoot: string;
  let srv: CutRunningServer;
  let projectId: string;
  let projectDir: string;
  let masterToken: string;
  let internalSecret: string;
  let m2: ReturnType<typeof mountMilestone2Routes>;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "cut-rehearsal-proto-"));
    const projectsDir = join(tmpRoot, "projects");
    const snapshotsDir = join(tmpRoot, "snapshots");
    const historyRoot = join(tmpRoot, "history");
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(snapshotsDir, { recursive: true });
    mkdirSync(historyRoot, { recursive: true });

    srv = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: join(tmpRoot, "cut.db"),
      tokenFilePath: join(tmpRoot, "auth.token"),
      settingsKeyFile: join(tmpRoot, "settings.key"),
      projectsDir,
      snapshotsDir,
      historyRoot,
      mountExtraRoutes: (app, ctx) => {
        m2 = mountMilestone2Routes(app, ctx, {
          mcpBrowserTimeoutMs: 280,
        });
      },
      onShutdown: async () => {
        await m2?.cleanup();
      },
    });

    masterToken = srv.appHandle.context.tokenStore.masterToken;
    internalSecret = srv.appHandle.context.tokenStore.internalMcpSecret;

    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${masterToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Proto Film", mode: "blank", duration: 8 }),
    });
    const created = (await createRes.json()) as { project: { id: string; dir: string } };
    projectId = created.project.id;
    projectDir = created.project.dir;
    writeFileSync(join(projectDir, "index.html"), sampleHtml(), "utf8");
  });

  afterAll(async () => {
    await srv.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function wsTicket(): Promise<string> {
    const res = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    const json = (await res.json()) as { ticket: string };
    return json.ticket;
  }

  it("extends short browser timeout when browser acknowledges tool_rehearsing", async () => {
    const ticket = await wsTicket();
    const wsUrl = srv.origin.replace(/^http/, "ws") + `/ws/studio-mcp/${projectId}?ticket=${ticket}`;
    const client = await openMockBrowserWs(wsUrl);
    client.send({ type: "register_tools", projectId, tools: [...STUDIO_TOOL_NAMES] });
    await client.waitFor((m) => m.type === "registered");

    const invokePromise = m2.mcpRouter.invoke(projectId, "studio_set_text", {
      handle: "hf:v2:proj:index.html:index.html:hf-headline",
      text: "Approved Text",
    });

    const inv = await client.waitFor((m) => m.type === "tool_invoke");
    const callId = String(inv.callId);

    // Acknowledge rehearsal immediately -> switches from 280ms short timeout to generous rehearsal timeout
    client.send({ type: "tool_rehearsing", callId, mode: "approve" });

    // Wait longer than the 280ms unacknowledged browser timeout
    await new Promise((r) => setTimeout(r, 450));

    client.send({
      type: "tool_result",
      callId,
      ok: true,
      result: { ok: true, text: "Approved Text", changed: true },
    });

    const out = await invokePromise;
    expect(out.origin).toBe("browser");
    expect((out.result as Record<string, unknown>).ok).toBe(true);
    expect((out.result as Record<string, unknown>).text).toBe("Approved Text");

    await client.close();
  });

  it("does NOT silently execute headlessly if Studio tab disconnects while awaiting rehearsal confirmation", async () => {
    const ticket = await wsTicket();
    const wsUrl = srv.origin.replace(/^http/, "ws") + `/ws/studio-mcp/${projectId}?ticket=${ticket}`;
    const client = await openMockBrowserWs(wsUrl);
    client.send({ type: "register_tools", projectId, tools: [...STUDIO_TOOL_NAMES] });
    await client.waitFor((m) => m.type === "registered");

    const invokePromise = m2.mcpRouter.invoke(projectId, "studio_set_text", {
      handle: `hf:v2:${encodeURIComponent(projectId)}:index.html:index.html:hf-headline`,
      text: "UNAPPROVED MUTATION",
    });

    const inv = await client.waitFor((m) => m.type === "tool_invoke");
    client.send({ type: "tool_rehearsing", callId: String(inv.callId), mode: "approve" });
    await new Promise((r) => setTimeout(r, 40));

    // Tab unexpectedly closes while rehearsing
    await client.close();

    const out = await invokePromise;
    const res = out.result as Record<string, unknown>;
    expect(res.ok).toBe(false);
    expect(res.declined).toBe(true);
    expect(res.kind).toBe("cancelled");

    // Crucial: disk file was NOT silently mutated!
    const html = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(html).toContain("Original Safe Text");
    expect(html).not.toContain("UNAPPROVED MUTATION");
  });

  it("forwards AbortSignal to send tool_cancel to browser immediately", async () => {
    const ticket = await wsTicket();
    const wsUrl = srv.origin.replace(/^http/, "ws") + `/ws/studio-mcp/${projectId}?ticket=${ticket}`;
    const client = await openMockBrowserWs(wsUrl);
    client.send({ type: "register_tools", projectId, tools: [...STUDIO_TOOL_NAMES] });
    await client.waitFor((m) => m.type === "registered");

    const ac = new AbortController();
    const invokePromise = m2.mcpRouter.invoke(
      projectId,
      "studio_seek",
      { time: 4.5 },
      ac.signal,
    );

    const inv = await client.waitFor((m) => m.type === "tool_invoke");
    client.send({ type: "tool_rehearsing", callId: String(inv.callId), mode: "approve" });
    await new Promise((r) => setTimeout(r, 40));

    ac.abort();

    const cancelMsg = await client.waitFor((m) => m.type === "tool_cancel");
    expect(cancelMsg.callId).toBe(inv.callId);

    const out = await invokePromise;
    expect((out.result as Record<string, unknown>).kind).toBe("cancelled");
    await client.close();
    void internalSecret;
  });

  it("SandboxAdapter respects declined rehearsal tool results and does NOT overwrite index.html via fallback", async () => {
    const adapter = new SandboxAdapter();
    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const htmlBefore = readFileSync(join(projectDir, "index.html"), "utf8");

    const handle = `hf:v2:${encodeURIComponent(projectId)}:index.html:index.html:hf-headline`;
    await adapter.runTurn({
      projectId,
      projectDir,
      session: {
        id: "sess-decline-test",
        projectId,
        title: "Test",
        agentId: "sandbox",
        model: "default",
        permissionMode: "auto",
        thinkingEffort: "medium",
        activeSkills: [],
        isRunning: true,
        lastSeq: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      turn: {
        id: "turn-decline-test",
        sessionId: "sess-decline-test",
        seqStart: 1,
        status: "running",
        prompt: 'Set text to "Should Not Write" and make color #ef4444',
        pendingEdits: [],
        mentions: [],
        agentId: "sandbox",
        createdAt: Date.now(),
      },
      prompt: 'Set text to "Should Not Write" and make color #ef4444',
      rawPrompt: 'Set text to "Should Not Write" and make color #ef4444',
      pendingEdits: [],
      mentions: [],
      mcpConfigPath: join(tmpRoot, "unused.json"),
      abortSignal: new AbortController().signal,
      invokeMcpTool: async (toolName) => {
        if (toolName === "studio_look") {
          return {
            ok: true,
            elements: [{ handle, label: "#headline", tag: "h1" }],
          };
        }
        if (toolName === "studio_set_text" || toolName === "studio_set_style") {
          return {
            ok: false,
            kind: "declined",
            declined: true,
            error: "Declined by user during rehearsal preview",
          };
        }
        return { ok: true };
      },
      requestPermission: async () => "allow_once",
      emit: (type, payload) => {
        emitted.push({ type, payload });
      },
    });

    const htmlAfter = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(htmlAfter).toBe(htmlBefore);
    expect(htmlAfter).not.toContain("Should Not Write");
    expect(htmlAfter).not.toContain("#ef4444");

    const textOut = emitted
      .filter((e) => e.type === "text_delta")
      .map((e) => String(e.payload.text ?? ""))
      .join("");
    expect(textOut).toContain("declined during rehearsal");
  });

  it("sends tool_cancel on unacknowledged browser timeout and when /api/sessions/:id/cancel aborts an external HTTP MCP call", async () => {
    const ticket = await wsTicket();
    const wsUrl = srv.origin.replace(/^http/, "ws") + `/ws/studio-mcp/${projectId}?ticket=${ticket}`;
    const client = await openMockBrowserWs(wsUrl);
    client.send({ type: "register_tools", projectId, tools: [...STUDIO_TOOL_NAMES] });
    await client.waitFor((m) => m.type === "registered");

    // 1. Unacknowledged browser timeout (>280ms) must send tool_cancel so slow browser never pops stale overlay
    const timeoutInvoke = m2.mcpRouter.invoke(projectId, "studio_seek", { time: 2.0 });
    const inv1 = await client.waitFor((m) => m.type === "tool_invoke");
    const cancelOnTimeout = await client.waitFor(
      (m) => m.type === "tool_cancel" && m.callId === inv1.callId,
      2000,
    );
    expect(cancelOnTimeout.callId).toBe(inv1.callId);
    const out1 = await timeoutInvoke;
    expect((out1.result as Record<string, unknown>).kind).toBe("timeout");

    // 2. External HTTP /internal/mcp/:projectId/invoke waiting in Approval mode cancels immediately on POST /api/sessions/:id/cancel
    const sessRes = await fetch(`${srv.origin}/api/projects/${encodeURIComponent(projectId)}/sessions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Cancel Test" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const httpInvokePromise = fetch(
      `${srv.origin}/internal/mcp/${encodeURIComponent(projectId)}/invoke`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Cut-Mcp-Secret": internalSecret,
        },
        body: JSON.stringify({
          toolName: "studio_set_text",
          args: { handle: `hf:v2:${projectId}:index.html:index.html:hf-headline`, text: "External CLI Wait" },
        }),
      },
    ).then((r) => r.json() as Promise<{ result: Record<string, unknown> }>);

    const inv2 = await client.waitFor(
      (m) => m.type === "tool_invoke" && m.callId !== inv1.callId,
      3000,
    );
    client.send({ type: "tool_rehearsing", callId: String(inv2.callId), mode: "approve" });
    await new Promise((r) => setTimeout(r, 40));

    // User clicks Stop on the session -> immediately clears pending external CLI call!
    const cancelRes = await fetch(`${srv.origin}/api/sessions/${encodeURIComponent(session.id)}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    expect(cancelRes.status).toBe(200);

    const cancelMsg = await client.waitFor(
      (m) => m.type === "tool_cancel" && m.callId === inv2.callId,
      2000,
    );
    expect(cancelMsg.callId).toBe(inv2.callId);

    const httpOut = await httpInvokePromise;
    expect(httpOut.result.ok).toBe(false);
    expect(httpOut.result.kind).toBe("cancelled");

    await client.close();
  });

  it("SandboxAdapter does not leak declined text into disk fallback when a sibling style call errors", async () => {
    const adapter = new SandboxAdapter();
    const htmlBefore = readFileSync(join(projectDir, "index.html"), "utf8");
    const handle = `hf:v2:${encodeURIComponent(projectId)}:index.html:index.html:hf-headline`;

    await adapter.runTurn({
      projectId,
      projectDir,
      session: {
        id: "sess-mixed-fallback",
        projectId,
        title: "Mixed Fallback",
        agentId: "sandbox",
        model: "default",
        permissionMode: "auto",
        thinkingEffort: "medium",
        activeSkills: [],
        isRunning: true,
        lastSeq: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      turn: {
        id: "turn-mixed-fallback",
        sessionId: "sess-mixed-fallback",
        seqStart: 1,
        status: "running",
        prompt: 'Set text to "NEVER WRITE THIS" and make color #22c55e',
        pendingEdits: [],
        mentions: [],
        agentId: "sandbox",
        createdAt: Date.now(),
      },
      prompt: 'Set text to "NEVER WRITE THIS" and make color #22c55e',
      rawPrompt: 'Set text to "NEVER WRITE THIS" and make color #22c55e',
      pendingEdits: [],
      mentions: [],
      mcpConfigPath: join(tmpRoot, "unused.json"),
      abortSignal: new AbortController().signal,
      invokeMcpTool: async (toolName) => {
        if (toolName === "studio_look") {
          return { ok: true, elements: [{ handle, label: "#headline", tag: "h1" }] };
        }
        if (toolName === "studio_set_text") {
          return { ok: false, kind: "declined", declined: true, error: "Declined" };
        }
        if (toolName === "studio_set_style") {
          return { ok: false, kind: "failed", error: "Simulated transient style error" };
        }
        return { ok: true };
      },
      requestPermission: async () => "allow_once",
      emit: () => {},
    });

    const htmlAfter = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(htmlAfter).not.toContain("NEVER WRITE THIS");
    expect(htmlAfter).toContain("Original Safe Text");
    expect(htmlAfter).toContain("#22c55e");
    // Restore original sample HTML for cleanliness
    writeFileSync(join(projectDir, "index.html"), htmlBefore, "utf8");
  });
});
