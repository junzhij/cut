import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHttpToolInvoker } from "@cut/mcp-studio";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCutApp, type CutAppHandle } from "../app.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

const TOKEN = "guardrails-token-1234567890";
const SECRET = "guardrails-secret-1234567890";

type Result = Record<string, any>;

describe("MCP guardrails", () => {
  let root: string;
  let cut: CutAppHandle;
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let home: { id: string; dir: string };
  let other: { id: string; dir: string };

  const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
  const post = async (path: string, body?: unknown): Promise<Result> => {
    const res = await fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) });
    return { httpStatus: res.status, ...((await res.json()) as Result) };
  };
  const createSession = async (permissionMode: string): Promise<string> =>
    (await post(`/api/projects/${home.id}/sessions`, { agentId: "sandbox", permissionMode })).session.id;
  const toolsFor = (sessionId = "") => {
    const env = {
      CUT_MCP_SERVER_URL: origin,
      CUT_MCP_PROJECT_ID: home.id,
      CUT_MCP_SECRET: SECRET,
      CUT_MCP_SESSION_ID: sessionId,
    };
    const unwrap = async (raw: Promise<unknown>) => ((await raw) as { result: Result }).result;
    const studio = createHttpToolInvoker(env, "studio");
    const app = createHttpToolInvoker(env, "app");
    return {
      studio: (name: string, args: Record<string, unknown> = {}) => unwrap(studio(name, args)),
      app: (name: string, args: Record<string, unknown> = {}) => unwrap(app(name, args)),
    };
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "cut-guardrails-"));
    let port = 0;
    cut = await createCutApp({
      dbPath: join(root, "cut.db"),
      authToken: TOKEN,
      internalMcpSecret: SECRET,
      settingsKeyFile: join(root, "settings.key"),
      projectsDir: join(root, "projects"),
      snapshotsDir: join(root, "snapshots"),
      skillsDir: join(root, "skills"),
      brandKitsDir: join(root, "brand-kits"),
      libraryDir: join(root, "library"),
      getPort: () => port,
      mountExtraRoutes: (app, ctx) => {
        mountMilestone2Routes(app, ctx, { orchestratorOptions: { enableSandbox: true } } as never);
      },
    });
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req, srv) => cut.handleFetch(req, srv),
      websocket: cut.websocket,
    });
    port = server.port ?? 0;
    origin = `http://127.0.0.1:${port}`;
    home = (await post("/api/cut/projects", { name: "Home", mode: "blank" })).project;
    other = (await post("/api/cut/projects", { name: "Other", mode: "blank" })).project;
  });
  afterAll(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("a dispatched task never gets more access than the session that starts it", async () => {
    const asking = toolsFor(await createSession("ask"));
    const task = { projectId: other.id, prompt: "hello", agentId: "sandbox" };
    const raised = await asking.app("project_dispatch_task", { ...task, permissionMode: "full_access" });
    expect(raised.ok).toBe(true);
    expect(raised.session.permissionMode).toBe("ask");

    const powerful = (
      await post(`/api/projects/${other.id}/sessions`, { agentId: "sandbox", permissionMode: "full_access" })
    ).session.id;
    const reused = await asking.app("project_dispatch_task", { ...task, sessionId: powerful });
    expect(reused.ok).toBe(false);
    expect(reused.error).toContain("more access");

    const full = toolsFor(await createSession("full_access"));
    const kept = await full.app("project_dispatch_task", { ...task, permissionMode: "full_access" });
    expect(kept.session.permissionMode).toBe("full_access");
  });

  test("bad arguments are refused with the fix, in both servers", async () => {
    const { studio, app } = toolsFor();
    expect(await app("library_search", { kind: "vidio" })).toMatchObject({
      ok: false,
      code: "INVALID_ARGS",
      error: expect.stringContaining('"video"'),
    });
    expect(await app("project_list", { aspectRatio: "4:3" })).toMatchObject({ ok: false });
    expect(await studio("studio_look", { filtr: "x" })).toMatchObject({
      ok: false,
      kind: "invalid",
      error: expect.stringContaining('"filter"'),
    });
  });

  test("without Studio open, scenes stay visible and the agent knows nobody is watching", async () => {
    mkdirSync(join(home.dir, "compositions"), { recursive: true });
    writeFileSync(
      join(home.dir, "compositions/scene.html"),
      `<template id="scene-template"><div id="root" data-composition-id="scene" data-width="1920" data-height="1080"><h2 id="headline" class="clip" data-start="1" data-duration="2">Hello</h2></div></template>`,
    );
    const index = join(home.dir, "index.html");
    writeFileSync(
      index,
      readFileSync(index, "utf8").replace(
        '<h1 id="title"',
        `<div id="host" class="clip" data-composition-id="scene" data-composition-src="compositions/scene.html" data-start="3" data-duration="4"></div><h1 id="title"`,
      ),
    );
    const { studio } = toolsFor();
    const look = await studio("studio_look");
    expect(look.studioOpen).toBe(false);
    const headline = look.elements.find((el: Result) => el.label.includes("headline"));
    expect(headline).toMatchObject({
      sourceFile: "compositions/scene.html",
      timeline: { start: 4, duration: 2 },
    });
    expect(look.clips.map((c: Result) => c.label).join()).not.toContain("headline");

    expect(await studio("studio_set_text", { handle: headline.handle, text: "你好" })).toMatchObject({ ok: true });
    expect(readFileSync(join(home.dir, "compositions/scene.html"), "utf8")).toContain("你好");
    await studio("studio_select", { handle: headline.handle });
    expect((await studio("studio_look")).selection).toMatchObject({ text: "你好" });
    expect(await studio("studio_playback", { action: "play" })).toMatchObject({
      ok: true,
      studioOpen: false,
      note: expect.stringContaining("did not see"),
    });
  });

  test("a change the user confirms is refused once Studio is closed, also after a restart", async () => {
    const { studio } = toolsFor();
    const connect = async (rehearsalMode: string) => {
      const { ticket } = await post("/api/auth/ws-ticket");
      const ws = new WebSocket(`${origin.replace("http", "ws")}/ws/studio-mcp/${home.id}?ticket=${ticket}`);
      await new Promise<void>((resolve) => {
        ws.onopen = () =>
          ws.send(JSON.stringify({ type: "register_tools", projectId: home.id, tools: [], rehearsalMode }));
        ws.onmessage = () => resolve();
      });
      const closed = new Promise<void>((resolve) => (ws.onclose = () => resolve()));
      ws.close();
      await closed;
      await Bun.sleep(50);
    };
    const handle = (await studio("studio_look")).elements.find((el: Result) => el.label.includes("title")).handle;
    const before = readFileSync(join(home.dir, "index.html"), "utf8");

    await connect("approve");
    expect(cut.context.settingsRepo.getRehearsalMode()).toBe("approve");
    expect(await studio("studio_set_text", { handle, text: "No" })).toMatchObject({
      ok: false,
      kind: "needs-approval",
    });
    expect(
      await studio("studio_timeline_markers", { action: "set", markers: [{ time: 1 }] }),
    ).toMatchObject({ ok: false, kind: "needs-approval" });
    expect((await studio("studio_timeline_markers", { action: "list" })).ok).toBe(true);
    expect(readFileSync(join(home.dir, "index.html"), "utf8")).toBe(before);

    await connect("turbo");
    expect(await studio("studio_set_text", { handle, text: "Yes" })).toMatchObject({ ok: true });
  });

  test("waiting for a dispatched task returns how it ended", async () => {
    const { app } = toolsFor(await createSession("auto"));
    const done = await app("project_dispatch_task", {
      projectId: other.id,
      prompt: "Change color to #3b82f6",
      agentId: "sandbox",
      waitSeconds: 30,
    });
    expect(done).toMatchObject({ ok: true, outcome: { status: "completed" }, pendingPermissions: [] });
    expect(done.timedOut).toBeUndefined();
  }, 40_000);

  test("a render file without a finish record is not reported as complete", async () => {
    const { studio } = toolsFor();
    mkdirSync(join(home.dir, "renders"), { recursive: true });
    writeFileSync(join(home.dir, "renders/cut-off.mp4"), "partial");
    writeFileSync(join(home.dir, "renders/done.mp4"), "whole");
    writeFileSync(join(home.dir, "renders/done.meta.json"), JSON.stringify({ status: "complete" }));

    const all = await studio("studio_export", { action: "status" });
    expect(all.completedFiles.map((f: Result) => f.jobId)).toEqual(["done"]);
    expect(all.unfinishedFiles.map((f: Result) => f.jobId)).toEqual(["cut-off"]);
    const one = await studio("studio_export", { action: "status", jobId: "cut-off" });
    expect(one.status).toBe("unknown");
    expect(one.streamUrl).toBeUndefined();
  });

  test("rotating keeps the element's transform and refuses one that GSAP rotates", async () => {
    const { studio } = toolsFor();
    const index = join(home.dir, "index.html");
    const original = readFileSync(index, "utf8");
    writeFileSync(
      index,
      original
        .replace(
          /<h1\b/,
          `<div id="plain" class="clip" style="transform: scale(1.2)" data-start="0" data-duration="10">plain</div><div id="spun" class="clip" data-start="0" data-duration="10">spun</div>$&`,
        )
        .replace("const tl = gsap.timeline({ paused: true });", '$&\n      tl.to("#spun", { rotation: 90, duration: 1 }, 0);'),
    );
    const { elements } = await studio("studio_look");
    const handleOf = (id: string) => elements.find((el: Result) => el.label.includes(id)).handle;

    expect(await studio("studio_transform", { handle: handleOf("plain"), rotate: 12 })).toMatchObject({ ok: true });
    const html = readFileSync(index, "utf8");
    expect(html).toContain("scale(1.2)");
    expect(html).toContain("rotate: 12deg");

    expect(
      await studio("studio_transform", { handle: handleOf("spun"), x: 10, y: 20, rotate: 12 }),
    ).toMatchObject({ ok: false, kind: "blocked" });
    expect(readFileSync(index, "utf8")).toBe(html);
    writeFileSync(index, original);
  });

  test("library and resource lists are short and say where the next page starts", async () => {
    const { app } = toolsFor();
    const form = new FormData();
    for (const n of [1, 2, 3]) form.append("files", new File([`<svg id="p${n}"/>`], `page-${n}.svg`));
    form.append("tags", JSON.stringify(["paging"]));
    await fetch(`${origin}/api/cut/library/items/upload`, {
      method: "POST",
      headers: { Authorization: headers.Authorization },
      body: form,
    });
    const first = await app("library_search", { tags: ["paging"], limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextOffset).toBe(2);
    expect(first.items[0].sha256).toBeUndefined();
    const rest = await app("library_search", { tags: ["paging"], limit: 2, offset: first.nextOffset, detail: "full" });
    expect(rest.items).toHaveLength(1);
    expect(rest.nextOffset).toBeUndefined();
    expect(Object.keys(rest.items[0]).length).toBeGreaterThan(Object.keys(first.items[0]).length);

    const page = await app("project_list_resources", { projectId: home.id, limit: 1 });
    expect(page.resources).toHaveLength(1);
    const next = await app("project_list_resources", { projectId: home.id, limit: 1, offset: page.nextOffset });
    expect(next.resources[0].path).not.toBe(page.resources[0].path);
  });

  test("the project tools that replaced project_configure do the same work", async () => {
    const { app } = toolsFor(await createSession("auto"));
    expect(
      await app("project_script", { projectId: other.id, action: "save", scriptContent: "新脚本" }),
    ).toMatchObject({ ok: true });
    expect(readFileSync(join(other.dir, "script.md"), "utf8")).toBe("新脚本\n");
    for (const [name, action] of [["project_script", "get"], ["project_brand", "get"], ["project_references", "list"]]) {
      expect(await app(name!, { projectId: other.id, action })).toMatchObject({ ok: true });
    }
    expect(
      await app("project_configure", { projectId: other.id, target: "script", action: "get" }),
    ).toMatchObject({ ok: true });
    rmSync(join(other.dir, "script.md"));
  });

  test("undoing a project turn also restores the library and other projects", async () => {
    const { sessionsRepo, globalLibraryService } = cut.context;
    const sessionId = await createSession("auto");
    const sendTurn = async (prompt: string) => {
      const { turnId } = await post(`/api/sessions/${sessionId}/messages`, { prompt });
      for (let i = 0; i < 200 && sessionsRepo.getTurnById(turnId)?.status !== "completed"; i++) await Bun.sleep(50);
      expect(sessionsRepo.getTurnById(turnId)?.status).toBe("completed");
      return turnId as string;
    };
    const upload = new FormData();
    upload.append("files", new File([`<svg xmlns="http://www.w3.org/2000/svg"/>`], "Original.svg"));
    const uploaded = await fetch(`${origin}/api/cut/library/items/upload`, {
      method: "POST",
      headers: { Authorization: headers.Authorization },
      body: upload,
    });
    const itemId = ((await uploaded.json()) as Result).items[0].id as string;
    const otherScript = join(other.dir, "script.md");
    const homeScript = join(home.dir, "script.md");
    writeFileSync(homeScript, "before\n");

    // The turn is over by the time the tools run, so name it the way the orchestrator does
    const invokeIn = async (turnId: string, toolName: string, args: Record<string, unknown>) => {
      const res = await fetch(`${origin}/internal/mcp/app/invoke`, {
        method: "POST",
        headers: { "X-Cut-Mcp-Secret": SECRET, "Content-Type": "application/json" },
        body: JSON.stringify({ toolName, args, projectId: home.id, callerSessionId: sessionId, turnId }),
      });
      expect(((await res.json()) as { result: Result }).result.ok).toBe(true);
    };
    const first = await sendTurn("Change color to #3b82f6");
    await invokeIn(first, "library_update_item", { itemId, title: "First" });
    writeFileSync(homeScript, "mid-turn\n");
    await invokeIn(first, "project_configure", { target: "script", action: "save_script", scriptContent: "after" });
    const second = await sendTurn("Change color to #f5c542");
    await invokeIn(second, "library_update_item", { itemId, title: "Second" });
    await invokeIn(second, "project_configure", {
      projectId: other.id,
      target: "script",
      action: "save_script",
      scriptContent: "overwritten",
    });
    expect(readFileSync(otherScript, "utf8")).toBe("overwritten\n");

    const undo = await post(`/api/sessions/${sessionId}/turns/${first}/undo`);
    expect(undo).toMatchObject({ httpStatus: 200, restoredCount: 4, failed: [] });
    expect(undo.rolledBackTurnIds).toEqual([first, second]);
    expect(globalLibraryService.getItem(itemId).title).toBe("Original");
    expect(existsSync(otherScript)).toBe(false);
    expect(readFileSync(homeScript, "utf8")).toBe("before\n");
  }, 30_000);
});
