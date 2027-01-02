import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHttpToolInvoker } from "@cut/mcp-studio";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import desktopPackage from "../../../desktop/package.json";
import { createCutApp, type CutAppHandle } from "../app.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

const TOKEN = "project-details-token-1234567890";
const SECRET = "project-details-secret-1234567890";

type Json = Record<string, any>;

describe("project details", () => {
  let root: string;
  let cut: CutAppHandle;
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;

  const headers = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
  const request = async (method: string, path: string, body?: unknown): Promise<Json> => {
    const res = await fetch(`${origin}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { httpStatus: res.status, ...((await res.json()) as Json) };
  };
  const create = async (name: string): Promise<Json> =>
    (await request("POST", "/api/cut/projects", { name, mode: "blank" })).project;
  const patch = (id: string, body: Json) => request("PATCH", `/api/cut/projects/${id}`, body);
  const listed = async (id: string): Promise<Json> =>
    (await request("GET", "/api/cut/projects")).projects.find((p: Json) => p.id === id);
  /** Waits for the file watcher to pick up an edit made outside the API. */
  const listedWhen = async (id: string, ready: (p: Json) => boolean): Promise<Json> => {
    const deadline = Date.now() + 4_000;
    for (;;) {
      const project = await listed(id);
      if (ready(project) || Date.now() > deadline) return project;
      await Bun.sleep(50);
    }
  };
  const readIndex = (project: Json) => readFileSync(join(project.dir, "index.html"), "utf8");
  const writeIndex = (project: Json, html: string) => writeFileSync(join(project.dir, "index.html"), html, "utf8");

  const start = async () => {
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
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "cut-project-details-"));
    await start();
  });
  afterAll(() => {
    server.stop(true);
    rmSync(root, { recursive: true, force: true });
  });

  test("a person's edit reaches the record and index.html", async () => {
    const project = await create("Draft");
    const res = await patch(project.id, {
      name: "  新店开业  ",
      description: "理发店宣传片",
      aspectRatio: "9:16",
      duration: 24.5,
      fps: 60,
    });
    const expected = {
      name: "新店开业",
      description: "理发店宣传片",
      aspectRatio: "9:16",
      width: 1080,
      height: 1920,
      duration: 24.5,
      fps: 60,
    };
    expect(res.project).toMatchObject(expected);
    expect(await listed(project.id)).toMatchObject(expected);

    const html = readIndex(project);
    expect(html).toContain("width=1080, height=1920");
    expect(html).toContain("width: 1080px;\n        height: 1920px;");
    const rootTag = /<div\s+id="root"[^>]*>/.exec(html)![0];
    for (const attr of ['width="1080"', 'height="1920"', 'duration="24.5"', 'fps="60"']) {
      expect(rootTag).toContain(`data-${attr}`);
    }
    // Clips keep their own times
    expect(html).toContain('<h1 id="title" class="clip" data-start="0" data-duration="10"');

    expect((await patch(project.id, { description: "" })).project.description).toBe("");
  });

  test("a name change leaves index.html alone", async () => {
    const project = await create("Before");
    const html = readIndex(project);
    expect((await patch(project.id, { name: "After" })).project.name).toBe("After");
    expect(readIndex(project)).toBe(html);
  });

  test("values that can't be used are refused and change nothing", async () => {
    const project = await create("Strict");
    for (const bad of [
      { name: " " },
      { name: "x".repeat(161) },
      { name: 5 },
      { description: "x".repeat(2001) },
      { aspectRatio: "4:3" },
      { aspectRatio: "toString" },
      { fps: 0 },
      { fps: 29.97 },
      { fps: "30" },
      { duration: 0 },
      { duration: 3601 },
      { name: "Half", duration: -1 },
    ]) {
      expect((await patch(project.id, bad)).httpStatus).toBe(400);
    }
    expect(await listed(project.id)).toEqual(project);
    expect((await patch("proj_missing", { name: "x" })).httpStatus).toBe(404);
  });

  test("the record follows index.html when it is edited, without replacing it", async () => {
    const project = await create("Followed");
    writeIndex(
      project,
      readIndex(project)
        .replace('data-duration="10"\n', 'data-duration="25"\n')
        .replace('data-width="1920"', 'data-width="3840"')
        .replace('data-height="1080"', 'data-height="2160"'),
    );
    const followed = await listedWhen(project.id, (p) => p.duration === 25);
    expect(followed).toMatchObject({ duration: 25, width: 3840, height: 2160, aspectRatio: "16:9", fps: 30 });
    expect(followed.updatedAt).toBe(project.updatedAt);

    // Naming the ratio it already has keeps the custom size
    const same = await patch(project.id, { aspectRatio: "16:9", duration: 26 });
    expect(same.project).toMatchObject({ width: 3840, height: 2160, duration: 26 });

    // A broken or missing root keeps the last known values
    writeIndex(project, "<html></html>");
    await Bun.sleep(500);
    expect(await listed(project.id)).toMatchObject({ duration: 26, width: 3840 });
  });

  test("an agent edits details through project_manage", async () => {
    const project = await create("Agent");
    const invoke = createHttpToolInvoker(
      { CUT_MCP_SERVER_URL: origin, CUT_MCP_PROJECT_ID: project.id, CUT_MCP_SECRET: SECRET, CUT_MCP_SESSION_ID: "" },
      "app",
    );
    const call = async (args: Json) =>
      ((await invoke("project_manage", { action: "update", ...args })) as { result: Json }).result;
    expect(await call({ name: "AI 改名", description: "简介", duration: 15 })).toMatchObject({
      ok: true,
      project: { id: project.id, name: "AI 改名", description: "简介", duration: 15, width: 1920 },
    });
    expect(await call({ aspectRatio: "4:3" })).toMatchObject({ ok: false });
    expect(await listed(project.id)).toMatchObject({ name: "AI 改名", duration: 15 });
  });

  test("changes made while Cut was closed show up at the next start", async () => {
    const project = await create("Offline");
    server.stop(true);
    await cut.shutdown();
    writeIndex(project, readIndex(project).replace('data-duration="10"\n', 'data-duration="42"\n'));
    await start();
    expect((await listed(project.id)).duration).toBe(42);
  });

  test("the server reports the released version", async () => {
    expect((await request("GET", "/api/health")).version).toBe(desktopPackage.version);
    expect((await request("GET", "/api/auth/status")).version).toBe(desktopPackage.version);
  });
});
