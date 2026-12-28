import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, ProjectsRepo, SessionsRepo } from "../db/index.js";
import { startCutServer, type CutRunningServer } from "../index.js";

describe("Milestone 1: Cut Server Core", () => {
  let tmpRoot: string;
  let allowedRoot: string;
  let outsideRoot: string;
  let projectsDir: string;
  let snapshotsDir: string;
  let dbPath: string;
  let tokenFilePath: string;
  let settingsKeyFile: string;
  let historyRoot: string;
  let srv: CutRunningServer;
  let masterToken: string;
  let savedFsRoots: string | undefined;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "cut-m1-test-"));
    allowedRoot = join(tmpRoot, "allowed");
    outsideRoot = join(tmpRoot, "outside");
    projectsDir = join(allowedRoot, "projects");
    snapshotsDir = join(tmpRoot, "snapshots");
    dbPath = join(tmpRoot, "cut.db");
    tokenFilePath = join(tmpRoot, "auth.token");
    settingsKeyFile = join(tmpRoot, "settings.key");
    historyRoot = join(tmpRoot, "history");

    mkdirSync(allowedRoot, { recursive: true });
    mkdirSync(outsideRoot, { recursive: true });
    mkdirSync(projectsDir, { recursive: true });
    mkdirSync(snapshotsDir, { recursive: true });
    mkdirSync(historyRoot, { recursive: true });

    savedFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = `${allowedRoot}:${projectsDir}`;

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
  });

  afterAll(async () => {
    if (savedFsRoots === undefined) {
      delete process.env.CUT_FS_ROOTS;
    } else {
      process.env.CUT_FS_ROOTS = savedFsRoots;
    }
    await srv.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("initializes SQLite WAL, foreign keys, atomic appendStreamEvent, and crash reconciliation", () => {
    const db = srv.appHandle.context.db;
    const journal = db.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get();
    const fk = db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys;").get();
    expect(journal?.journal_mode.toLowerCase()).toBe("wal");
    expect(fk?.foreign_keys).toBe(1);

    // Separate DB to verify startup reconciliation of stale running turns
    const testDbPath = join(tmpRoot, "reconcile.db");
    const db1 = openDatabase(testDbPath);
    const pRepo = new ProjectsRepo(db1);
    const sRepo = new SessionsRepo(db1);

    const proj = pRepo.create({
      id: "proj_rec",
      name: "Reconcile",
      slug: "reconcile",
      dir: join(projectsDir, "reconcile-dummy"),
      source: "managed",
      aspectRatio: "16:9",
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 10,
      skillsLinked: true,
    });
    const sess = sRepo.create({ projectId: proj.id, title: "Crash Test" });
    sRepo.setRunning(sess.id, true);
    const ev1 = sRepo.appendStreamEvent(sess.id, "t1", "turn_started", { ok: true });
    const ev2 = sRepo.appendStreamEvent(sess.id, "t1", "text_delta", { text: "hi" });
    expect(ev1.seq).toBe(1);
    expect(ev2.seq).toBe(2);

    const turn = sRepo.createTurn({
      id: "t1",
      sessionId: sess.id,
      seqStart: 1,
      prompt: "test",
      agentId: "sandbox",
    });
    sRepo.createPermissionRequest(sess.id, {
      requestId: "req_1",
      turnId: turn.id,
      toolName: "Bash",
      description: "Run cmd",
      riskLevel: "high",
    });
    db1.close();

    // Reopen simulates server restart after crash
    const db2 = openDatabase(testDbPath);
    const sRepo2 = new SessionsRepo(db2);
    const reopenedSess = sRepo2.getById(sess.id)!;
    const reopenedTurn = sRepo2.getTurnById(turn.id)!;
    expect(reopenedSess.isRunning).toBe(false);
    expect(reopenedSess.lastSeq).toBe(2);
    expect(reopenedTurn.status).toBe("failed");
    expect(reopenedTurn.error).toContain("restarted");
    expect(sRepo2.listPendingPermissions(sess.id)).toHaveLength(0);
    expect(sRepo2.listStreamEventsAfterSeq(sess.id, 1).map((e) => e.seq)).toEqual([2]);

    // Same-millisecond turns rollback test (rowid tie-breaker)
    const sameTsSess = sRepo2.create({ projectId: proj.id, title: "Same-ms Rollback" });
    const fixedTs = 1_700_000_000_000;
    for (const tid of ["t_ms_1", "t_ms_2", "t_ms_3"]) {
      db2
        .query(
          `INSERT INTO agent_turns (
            id, session_id, seq_start, seq_end, status, prompt,
            pending_edits_json, mentions_json, agent_id, created_at
          ) VALUES (?, ?, 1, 1, 'completed', 'p', '[]', '[]', 'sandbox', ?)`,
        )
        .run(tid, sameTsSess.id, fixedTs);
    }
    const afterRollback = sRepo2.markTurnsRolledBackFrom(sameTsSess.id, "t_ms_2");
    expect(afterRollback.map((t) => [t.id, t.status])).toEqual([
      ["t_ms_1", "completed"],
      ["t_ms_2", "rolled_back"],
      ["t_ms_3", "rolled_back"],
    ]);

    db2.close();
  });

  it("enforces token file permissions, cookie/Bearer auth, exempt paths, WS tickets, and allowedHosts", async () => {
    const tokenMode = statSync(tokenFilePath).mode & 0o777;
    expect(tokenMode).toBe(0o600);
    expect(readFileSync(tokenFilePath, "utf8").trim()).toBe(masterToken);

    // Public endpoints work without auth
    const healthRes = await fetch(`${srv.origin}/api/health`);
    expect(healthRes.status).toBe(200);

    const statusUnauth = await fetch(`${srv.origin}/api/auth/status`);
    expect(statusUnauth.status).toBe(200);
    const statusJson = (await statusUnauth.json()) as { authenticated: boolean; environment: { git: boolean } };
    expect(statusJson.authenticated).toBe(false);
    expect(statusJson.environment.git).toBe(true);

    const runtimeRes = await fetch(`${srv.origin}/api/runtime.js`);
    expect(runtimeRes.status).toBe(200);
    expect(runtimeRes.headers.get("content-type")).toContain("javascript");

    // Protected endpoints reject unauthenticated callers
    const unauthProj = await fetch(`${srv.origin}/api/cut/projects`);
    expect(unauthProj.status).toBe(401);

    // Invalid login fails
    const badLogin = await fetch(`${srv.origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "wrong-token" }),
    });
    expect(badLogin.status).toBe(401);

    // Valid login sets HttpOnly SameSite=Lax cookie (without Secure on HTTP, with Secure on HTTPS proxy)
    const loginRes = await fetch(`${srv.origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: masterToken }),
    });
    expect(loginRes.status).toBe(200);
    const setCookieHeader = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookieHeader).toContain("cut_session=");
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    expect(setCookieHeader.toLowerCase()).toContain("samesite=lax");
    expect(setCookieHeader.toLowerCase()).not.toContain("secure");

    const cookiePair = setCookieHeader.split(";")[0]!;

    // Cookie auth works + dynamically adds non-cross-site forwarded host to allowedHosts
    const authedStatus = await fetch(`${srv.origin}/api/auth/status`, {
      headers: {
        Cookie: cookiePair,
        "X-Forwarded-Host": "studio-tunnel.example.com",
      },
    });
    expect(((await authedStatus.json()) as { authenticated: boolean }).authenticated).toBe(true);
    expect(srv.appHandle.context.allowedHosts).toContain("studio-tunnel.example.com");

    // Cross-site request must NOT register forwarded host
    await fetch(`${srv.origin}/api/auth/status`, {
      headers: {
        Authorization: `Bearer ${masterToken}`,
        "X-Forwarded-Host": "evil-cross-site.example.com",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(srv.appHandle.context.allowedHosts).not.toContain("evil-cross-site.example.com");

    // Dynamic allowedHosts caps at 64 entries
    for (let i = 0; i < 80; i++) {
      await fetch(`${srv.origin}/api/auth/status`, {
        headers: {
          Authorization: `Bearer ${masterToken}`,
          "X-Forwarded-Host": `host-${i}.example.com`,
        },
      });
    }
    expect(srv.appHandle.context.allowedHosts.length).toBeLessThanOrEqual(64);

    // HTTPS forwarded proto adds Secure attribute
    const httpsLogin = await fetch(`${srv.origin}/api/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
      },
      body: JSON.stringify({ token: masterToken }),
    });
    expect((httpsLogin.headers.get("set-cookie") ?? "").toLowerCase()).toContain("secure");

    // WS ticket issuance
    const ticketRes = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    expect(ticketRes.status).toBe(200);
    const ticketJson = (await ticketRes.json()) as { ticket: string; expiresAt: number };
    expect(ticketJson.ticket.length).toBeGreaterThan(16);
    expect(ticketJson.expiresAt).toBeGreaterThan(Date.now());
  });

  it("enforces realpath containment on fsBrowse & import (including symlink escapes)", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };

    const validSubdir = join(allowedRoot, "existing-hf");
    mkdirSync(validSubdir, { recursive: true });
    writeFileSync(join(validSubdir, "index.html"), "<html></html>", "utf8");
    writeFileSync(join(validSubdir, "hyperframes.json"), "{}", "utf8");

    const secretOutsideDir = join(outsideRoot, "secret-dir");
    mkdirSync(secretOutsideDir, { recursive: true });
    writeFileSync(join(secretOutsideDir, "index.html"), "<html></html>", "utf8");

    // Symlink inside allowedRoot pointing outside allowedRoot
    const escapeSymlink = join(allowedRoot, "escape-link");
    symlinkSync(secretOutsideDir, escapeSymlink, "dir");

    // Browse allowedRoot: should show existing-hf (with flags) and NOT expose escape-link
    const browseRes = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(allowedRoot)}`,
      { headers: authHeaders },
    );
    expect(browseRes.status).toBe(200);
    const browseBody = (await browseRes.json()) as {
      entries: Array<{ name: string; hasIndexHtml: boolean; hasHyperframesConfig: boolean }>;
    };
    const foundValid = browseBody.entries.find((e) => e.name === "existing-hf");
    expect(foundValid).toBeDefined();
    expect(foundValid?.hasIndexHtml).toBe(true);
    expect(foundValid?.hasHyperframesConfig).toBe(true);
    expect(browseBody.entries.find((e) => e.name === "escape-link")).toBeUndefined();

    // Direct browse of outsideRoot or symlink escape must 403
    const outsideBrowse = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(secretOutsideDir)}`,
      { headers: authHeaders },
    );
    expect(outsideBrowse.status).toBe(403);

    const symlinkBrowse = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(escapeSymlink)}`,
      { headers: authHeaders },
    );
    expect(symlinkBrowse.status).toBe(403);

    // Import of symlink escape or outsideRoot must 403
    const importEscape = await fetch(`${srv.origin}/api/cut/projects/import`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ dir: escapeSymlink }),
    });
    expect(importEscape.status).toBe(403);

    // Valid import succeeds without moving files, and deleteProject never deletes host files
    const importValid = await fetch(`${srv.origin}/api/cut/projects/import`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ dir: validSubdir, name: "Imported Demo" }),
    });
    expect(importValid.status).toBe(200);
    const imported = ((await importValid.json()) as { project: { id: string; source: string; dir: string } }).project;
    expect(imported.source).toBe("imported");
    expect(existsSync(join(imported.dir, "index.html"))).toBe(true);

    const delImported = await fetch(`${srv.origin}/api/cut/projects/${imported.id}?deleteFiles=true`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delImported.status).toBe(200);
    // Host directory must remain intact
    expect(existsSync(join(validSubdir, "index.html"))).toBe(true);
  });

  it("scaffolds projects, lists skills, uploads reference & annotations, and mounts Studio API", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };

    // Skills endpoint
    const skillsRes = await fetch(`${srv.origin}/api/skills`, { headers: authHeaders });
    expect(skillsRes.status).toBe(200);
    const skillsBody = (await skillsRes.json()) as { skills: Array<{ name: string }> };
    expect(skillsBody.skills.some((s) => s.name === "hyperframes")).toBe(true);

    // Create script project
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Launch Reel",
        mode: "script",
        script: "Scene 1: Hero title fades in.",
        aspectRatio: "16:9",
        fps: 30,
        duration: 8,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      project: { id: string; dir: string; skillsLinked: boolean };
      initialPrompt?: string;
    };
    const project = created.project;
    expect(project.skillsLinked).toBe(true);
    expect(created.initialPrompt).toContain("script.md");
    expect(existsSync(join(project.dir, "index.html"))).toBe(true);
    expect(existsSync(join(project.dir, "hyperframes.json"))).toBe(true);
    expect(existsSync(join(project.dir, "DESIGN.md"))).toBe(true);
    expect(existsSync(join(project.dir, "CLAUDE.md"))).toBe(true);
    expect(existsSync(join(project.dir, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(project.dir, "script.md"))).toBe(true);
    expect(lstatSync(join(project.dir, ".agents", "skills")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(snapshotsDir, `${project.id}.git`, "HEAD"))).toBe(true);

    // Reference video upload
    const form = new FormData();
    form.append("file", new File([new Uint8Array([0, 1, 2, 3])], "clip.mp4", { type: "video/mp4" }));
    const refRes = await fetch(`${srv.origin}/api/cut/projects/${project.id}/reference`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    expect(refRes.status).toBe(201);
    const refBody = (await refRes.json()) as { filename: string; relativePath: string };
    expect(refBody.relativePath.startsWith("assets/reference-")).toBe(true);
    expect(existsSync(join(project.dir, refBody.relativePath))).toBe(true);

    // Annotation PNG upload + read + traversal protection
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const annRes = await fetch(`${srv.origin}/api/cut/projects/${project.id}/annotations`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${pngHeader.toString("base64")}` }),
    });
    expect(annRes.status).toBe(201);
    const annBody = (await annRes.json()) as { filename: string; path: string; url: string };
    expect(existsSync(annBody.path)).toBe(true);

    const annGet = await fetch(`${srv.origin}${annBody.url}`, { headers: authHeaders });
    expect(annGet.status).toBe(200);
    expect(annGet.headers.get("content-type")).toBe("image/png");

    const traversalGet = await fetch(
      `${srv.origin}/api/cut/projects/${project.id}/annotations/..%2F..%2Findex.html`,
      { headers: authHeaders },
    );
    expect([403, 404]).toContain(traversalGet.status);

    // Studio API endpoints forwarded cleanly via /api/*
    const studioProjectsRes = await fetch(`${srv.origin}/api/projects`, { headers: authHeaders });
    expect(studioProjectsRes.status).toBe(200);
    const studioProjects = (await studioProjectsRes.json()) as { projects: Array<{ id: string }> };
    expect(studioProjects.projects.some((p) => p.id === project.id)).toBe(true);

    const studioTreeRes = await fetch(`${srv.origin}/api/projects/${project.id}`, {
      headers: authHeaders,
    });
    expect(studioTreeRes.status).toBe(200);

    const studioPreviewRes = await fetch(`${srv.origin}/api/projects/${project.id}/preview`, {
      headers: authHeaders,
    });
    expect(studioPreviewRes.status).toBe(200);
    const previewHtml = await studioPreviewRes.text();
    expect(previewHtml).toContain("/api/runtime.js");

    // Opaque frame token path works without auth cookie/Bearer ONLY for GET/HEAD
    const frameTokenRes = await fetch(`${srv.origin}/api/projects/${project.id}/frame-token`, {
      headers: authHeaders,
    });
    expect(frameTokenRes.status).toBe(200);
    const { token: frameToken } = (await frameTokenRes.json()) as { token: string };
    const tokenPreviewRes = await fetch(
      `${srv.origin}/api/projects/${project.id}/preview/~${frameToken}`,
    );
    expect(tokenPreviewRes.status).toBe(200);

    const tokenPreviewPostRes = await fetch(
      `${srv.origin}/api/projects/${project.id}/preview/~${frameToken}`,
      { method: "POST" },
    );
    expect(tokenPreviewPostRes.status).toBe(401);

    // /api/open-in-desktop stub matches CLI desktopRoutes shape
    const desktopRes = await fetch(`${srv.origin}/api/open-in-desktop`, { headers: authHeaders });
    expect(desktopRes.status).toBe(200);
    expect(await desktopRes.json()).toEqual({
      available: false,
      handoff: false,
      downloadUrl: null,
      os: process.platform,
      installed: false,
    });

    // Starter index.html keeps #title & #subtitle visible at t=0
    const starterHtml = readFileSync(join(project.dir, "index.html"), "utf8");
    expect(starterHtml).toContain("opacity: 1");
    expect(starterHtml).not.toContain("opacity: 0,");
    expect(starterHtml).toContain('data-composition-id="main"');

    const lintRes = await fetch(`${srv.origin}/api/projects/${project.id}/lint`, {
      headers: authHeaders,
    });
    expect(lintRes.status).toBe(200);

    const ffmpegEnv = await fetch(`${srv.origin}/api/environment/ffmpeg`, { headers: authHeaders });
    expect(ffmpegEnv.status).toBe(200);
    expect(((await ffmpegEnv.json()) as { ok: boolean }).ok).toBe(true);

    // Pending edits CRUD
    const addEdit = await fetch(`${srv.origin}/api/projects/${project.id}/pending-edits`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "comment",
        compositionPath: "index.html",
        time: 1.5,
        note: "Make title gold",
        pin: { x: 100, y: 200, normX: 0.1, normY: 0.2 },
      }),
    });
    expect(addEdit.status).toBe(201);
    const { edit } = (await addEdit.json()) as { edit: { id: string; note: string } };
    expect(edit.note).toBe("Make title gold");

    const listEdits = await fetch(`${srv.origin}/api/projects/${project.id}/pending-edits`, {
      headers: authHeaders,
    });
    expect(((await listEdits.json()) as { edits: unknown[] }).edits).toHaveLength(1);

    await fetch(`${srv.origin}/api/pending-edits/${edit.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    const listAfterDel = await fetch(`${srv.origin}/api/projects/${project.id}/pending-edits`, {
      headers: authHeaders,
    });
    expect(((await listAfterDel.json()) as { edits: unknown[] }).edits).toHaveLength(0);
  });

  it("encrypts API keys in settingsRepo and never echoes plaintext back", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };
    const putRes = await fetch(`${srv.origin}/api/settings`, {
      method: "PUT",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        anthropicApiKey: "sk-ant-secret-test-value-999",
        theme: "paper",
        defaultAgent: "claude",
      }),
    });
    expect(putRes.status).toBe(200);
    const body = (await putRes.json()) as {
      anthropicApiKeySet: boolean;
      theme: string;
      defaultAgent: string;
    };
    expect(body.anthropicApiKeySet).toBe(true);
    expect(body.theme).toBe("paper");
    expect(body.defaultAgent).toBe("claude");

    const rawBodyText = JSON.stringify(body);
    expect(rawBodyText).not.toContain("sk-ant-secret-test-value-999");

    // Verify DB row is encrypted
    const row = srv.appHandle.context.db
      .query<{ value_encrypted: string }, [string]>("SELECT value_encrypted FROM settings WHERE key = ?")
      .get("anthropic_api_key");
    expect(row?.value_encrypted).toBeDefined();
    expect(row?.value_encrypted).not.toContain("sk-ant-secret");
  });

  it("captures Shadow Git snapshots, computes diffs, and rolls back added & modified files", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Shadow Rollback Test", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };
    expect(existsSync(join(project.dir, ".git"))).toBe(false);

    const shadowGit = srv.appHandle.context.shadowGit;
    const originalHtml = readFileSync(join(project.dir, "index.html"), "utf8");

    const preOid = await shadowGit.capturePreTurnSnapshot(project.id, project.dir);

    // Mutate existing file, add a new file, and add an ignored cache file
    writeFileSync(join(project.dir, "index.html"), originalHtml + "\n<!-- modified -->\n", "utf8");
    writeFileSync(join(project.dir, "compositions", "scene2.html"), "<div>scene 2</div>", "utf8");
    mkdirSync(join(project.dir, ".cut-cache"), { recursive: true });
    writeFileSync(join(project.dir, ".cut-cache", "temp.txt"), "ignored", "utf8");

    const { postOid, diffSummary } = await shadowGit.capturePostTurnSnapshot(
      project.id,
      project.dir,
      preOid,
    );
    expect(postOid).not.toBe(preOid);
    expect(diffSummary.files.some((f) => f.path === "index.html" && f.status === "modified")).toBe(true);
    expect(
      diffSummary.files.some((f) => f.path === "compositions/scene2.html" && f.status === "added"),
    ).toBe(true);
    expect(diffSummary.files.some((f) => f.path.includes(".cut-cache"))).toBe(false);
    expect(diffSummary.patchPreview).toContain("<!-- modified -->");

    // Rollback must restore index.html and unlink compositions/scene2.html
    const rollback = await shadowGit.rollbackToSnapshot(project.id, project.dir, preOid);
    expect(rollback.removedFiles).toContain("compositions/scene2.html");
    expect(existsSync(join(project.dir, "compositions", "scene2.html"))).toBe(false);
    expect(readFileSync(join(project.dir, "index.html"), "utf8")).toBe(originalHtml);
    expect(existsSync(join(project.dir, ".git"))).toBe(false);
  });

  it("streams SSE file-change events on /api/events", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "SSE Test", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    const ac = new AbortController();
    const sseRes = await fetch(`${srv.origin}/api/events`, {
      headers: authHeaders,
      signal: ac.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();

    // Trigger emitSseFileChange
    setTimeout(() => {
      srv.appHandle.context.emitSseFileChange(project.id, "index.html");
    }, 30);

    const decoder = new TextDecoder();
    let buffer = "";
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes("event: file-change") && buffer.includes(project.id)) {
        break;
      }
    }
    ac.abort();
    expect(buffer).toContain("event: file-change");
    expect(buffer).toContain(project.id);
  });

  it("spawns Web PTY over /ws/terminal/:projectId with ticket auth, IO, resize, and clean teardown", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}` };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "PTY Test", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    // Unauthenticated WS fails
    const unauthWs = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${srv.origin.replace("http://", "ws://")}/ws/terminal/${project.id}`);
      ws.onerror = () => resolve(401);
      ws.onclose = (ev) => resolve(ev.code || 401);
      ws.onopen = () => {
        ws.close();
        resolve(200);
      };
    });
    expect(unauthWs).not.toBe(200);

    // Mint WS ticket
    const ticketRes = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: authHeaders,
    });
    const { ticket } = (await ticketRes.json()) as { ticket: string };

    const wsUrl = `${srv.origin.replace("http://", "ws://")}/ws/terminal/${project.id}?ticket=${encodeURIComponent(ticket)}`;
    const messages: Array<{ type: string; data?: string; ts?: number }> = [];

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`PTY timeout; got messages: ${JSON.stringify(messages)}`));
      }, 5000);

      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as { type: string; data?: string; ts?: number };
        messages.push(msg);
        if (msg.type === "ready") {
          ws.send(JSON.stringify({ type: "resize", cols: 120, rows: 40 }));
          ws.send(JSON.stringify({ type: "ping", ts: 42 }));
          ws.send(JSON.stringify({ type: "input", data: "echo __CUT_PTY_OK__\n" }));
        }
        const combinedOutput = messages
          .filter((m) => m.type === "output")
          .map((m) => m.data ?? "")
          .join("");
        const hasPong = messages.some((m) => m.type === "pong" && m.ts === 42);
        if (combinedOutput.includes("__CUT_PTY_OK__") && hasPong) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      };

      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    // Allow brief teardown tick
    await new Promise((r) => setTimeout(r, 250));
    expect(srv.appHandle.context.ptyService.activeCount).toBe(0);
  });
});
