import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCutServer, type CutRunningServer } from "../index.js";

describe("project undo", () => {
  let workDir: string;
  let srv: CutRunningServer;
  const headers = { Authorization: "Bearer undo-token", "Content-Type": "application/json" };

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), "cut-undo-"));
    srv = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: "undo-token",
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir: join(workDir, "projects"),
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
    });
  });
  afterAll(async () => {
    await srv.stop();
    rmSync(workDir, { recursive: true, force: true });
  });

  async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; json: T }> {
    const res = await fetch(`${srv.origin}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as T };
  }

  async function newSession(projectId: string, permissionMode: string): Promise<string> {
    const res = await call<{ session: { id: string } }>("POST", `/api/projects/${projectId}/sessions`, {
      agentId: "sandbox",
      permissionMode,
    });
    return res.json.session.id;
  }

  async function waitForTurn(turnId: string, status: string): Promise<void> {
    for (let i = 0; i < 100; i++) {
      if (srv.appHandle.context.sessionsRepo.getTurnById(turnId)?.status === status) return;
      await Bun.sleep(50);
    }
    throw new Error(`Turn ${turnId} never became ${status}`);
  }

  async function send(sessionId: string, prompt: string): Promise<string> {
    const res = await call<{ turnId: string }>("POST", `/api/sessions/${sessionId}/messages`, { prompt });
    expect(res.status).toBe(200);
    return res.json.turnId;
  }

  it("refuses while a sibling session runs, then reports every turn it rolled back", async () => {
    const created = await call<{ project: { id: string; dir: string } }>("POST", "/api/cut/projects", {
      name: "Undo",
      mode: "blank",
    });
    const { id: projectId, dir } = created.json.project;
    const original = readFileSync(join(dir, "index.html"), "utf8");

    const main = await newSession(projectId, "auto");
    const first = await send(main, "Change color to #3b82f6");
    await waitForTurn(first, "completed");
    const second = await send(main, "Change color to #f5c542");
    await waitForTurn(second, "completed");
    const edited = readFileSync(join(dir, "index.html"), "utf8");
    expect(edited).not.toBe(original);

    // "ask" mode parks the sibling turn on its permission request
    const sibling = await newSession(projectId, "ask");
    await send(sibling, "Change color to #ef4444");

    const blocked = await call<{ error: string }>("POST", `/api/sessions/${main}/turns/${first}/undo`);
    expect(blocked.status).toBe(409);
    expect(blocked.json.error).toContain("another session");
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe(edited);

    await call("POST", `/api/sessions/${sibling}/cancel`);
    const undone = await call<{ rolledBackTurnIds: string[] }>(
      "POST",
      `/api/sessions/${main}/turns/${first}/undo`,
    );
    expect(undone.status).toBe(200);
    expect([...undone.json.rolledBackTurnIds].sort()).toEqual([first, second].sort());
    expect(readFileSync(join(dir, "index.html"), "utf8")).toBe(original);

    const stored = srv.appHandle.context.sessionsRepo
      .listStreamEventsAfterSeq(main)
      .find((e) => e.type === "turn_rolled_back");
    expect(stored?.payload.rolledBackTurnIds).toEqual(undone.json.rolledBackTurnIds);
  });
});
