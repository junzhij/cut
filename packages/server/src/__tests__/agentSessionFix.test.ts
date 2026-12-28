import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentStatusInfo, ChatSession } from "@cut/shared";
import { startCutServer, type CutRunningServer } from "../index.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

describe("Claude Code Execution Failure & Production Sandbox Gating", () => {
  let workDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let authHeader: Record<string, string>;
  let projectId: string;

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "cut-agent-session-fix-"));
    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "session-fix-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir: join(workDir, "projects"),
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      mountExtraRoutes: async (app, ctx) => {
        mountMilestone2Routes(app, ctx, {
          orchestratorOptions: {
            enableSandbox: false,
          },
        });
      },
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    authHeader = {
      Authorization: "Bearer session-fix-token",
      "Content-Type": "application/json",
    };

    const createProjRes = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: authHeader,
      body: JSON.stringify({ name: "Session Fix Project" }),
    });
    expect(createProjRes.status).toBe(201);
    const projData = (await createProjRes.json()) as { project: { id: string } };
    projectId = projData.project.id;
  });

  afterAll(async () => {
    await server?.stop();
    if (workDir) rmSync(workDir, { recursive: true, force: true });
  });

  it("excludes sandbox from GET /api/agents/status when enableSandbox=false", async () => {
    const res = await fetch(`${baseUrl}/api/agents/status`, { headers: authHeader });
    expect(res.status).toBe(200);
    const data = (await res.json()) as { agents: AgentStatusInfo[] };
    expect(data.agents.some((a) => a.id === "sandbox")).toBe(false);
    expect(data.agents.map((a) => a.id)).toEqual(["antigravity", "claude", "codex", "opencode"]);
  });

  it("defaults new sessions to a real CLI and rejects sandbox creation/switching in production", async () => {
    const createRes = await fetch(
      `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/sessions`,
      {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({ title: "Prod Default Session" }),
      },
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { session: ChatSession };
    expect(["antigravity", "claude", "codex", "opencode"]).toContain(created.session.agentId);

    const rejectCreateRes = await fetch(
      `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/sessions`,
      {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({ title: "Blocked Sandbox", agentId: "sandbox" }),
      },
    );
    expect(rejectCreateRes.status).toBe(400);
    const rejectCreateBody = (await rejectCreateRes.json()) as { error: string };
    expect(rejectCreateBody.error).toMatch(/development mode/i);

    const rejectPatchRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(created.session.id)}`,
      {
        method: "PATCH",
        headers: authHeader,
        body: JSON.stringify({ agentId: "sandbox" }),
      },
    );
    expect(rejectPatchRes.status).toBe(400);
  });

  it("clears cliSessionId when switching agentId via PATCH and auto-heals legacy sandbox DB sessions", async () => {
    const repo = server.appHandle.context.sessionsRepo;

    // 1. Seed a legacy session stuck on sandbox with a sandbox-* cli_session_id
    const legacy = repo.create({
      projectId,
      title: "Legacy Sandbox Session",
      agentId: "sandbox",
    });
    repo.update(legacy.id, { cliSessionId: "sandbox-sess_legacy123" });

    // Listing sessions auto-heals agentId -> real CLI and clears cliSessionId
    const listRes = await fetch(
      `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/sessions`,
      { headers: authHeader },
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { sessions: ChatSession[] };
    const healed = listBody.sessions.find((s) => s.id === legacy.id)!;
    expect(healed).toBeDefined();
    expect(["antigravity", "claude", "codex", "opencode"]).toContain(healed.agentId);
    expect(healed.cliSessionId).toBeNull();

    // 2. Seed a real CLI session carrying a poisoned sandbox-* cli_session_id -> history endpoint heals it
    const poisoned = repo.create({
      projectId,
      title: "Poisoned Claude Session",
      agentId: "claude",
    });
    repo.update(poisoned.id, { cliSessionId: "sandbox-sess_e6759b5372854fe1" });

    const histRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(poisoned.id)}/history`,
      { headers: authHeader },
    );
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as { session: ChatSession };
    expect(histBody.session.agentId).toBe("claude");
    expect(histBody.session.cliSessionId).toBeNull();

    // 3. Switching agentId via PATCH always clears previous provider's cliSessionId
    repo.update(poisoned.id, { cliSessionId: "550e8400-e29b-41d4-a716-446655440000" });
    const patchRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(poisoned.id)}`,
      {
        method: "PATCH",
        headers: authHeader,
        body: JSON.stringify({ agentId: "codex" }),
      },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { session: ChatSession };
    expect(patched.session.agentId).toBe("codex");
    expect(patched.session.cliSessionId).toBeNull();
  });

  it("returns 400 when trying to send a message explicitly targeting sandbox in production", async () => {
    const repo = server.appHandle.context.sessionsRepo;
    const sess = repo.create({
      projectId,
      title: "Send Guard Session",
      agentId: "claude",
    });
    const sendRes = await fetch(
      `${baseUrl}/api/sessions/${encodeURIComponent(sess.id)}/messages`,
      {
        method: "POST",
        headers: authHeader,
        body: JSON.stringify({ prompt: "hello", agentId: "sandbox" }),
      },
    );
    expect(sendRes.status).toBe(400);
  });
});
