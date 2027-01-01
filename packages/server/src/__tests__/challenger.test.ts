import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { AgentStreamEvent } from "@cut/shared";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase, ProjectsRepo, SessionsRepo } from "../db/index.js";
import { startCutServer, type CutRunningServer } from "../index.js";

function createCleanCompositionHtml(title = "Challenger Title"): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${title}</title>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/gsap.min.js"></script>
  <style>
    [data-hf-root] { position: relative; width: 1920px; height: 1080px; background: #0a0a0a; color: #f5f5f5; }
    #headline { position: absolute; left: 100px; top: 180px; font-size: 64px; color: #ffffff; }
  </style>
</head>
<body>
  <section id="stage" data-composition-id="main" data-hf-root data-hf-id="hf-stage" data-width="1920" data-height="1080" data-fps="30" data-duration="8">
    <h1 id="headline" class="clip" data-hf-id="hf-headline" data-start="0" data-duration="8" data-track-index="0">${title}</h1>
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

async function openWs(url: string, headers?: Record<string, string>): Promise<{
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

  const ws = headers ? new WebSocket(url, { headers } as never) : new WebSocket(url);

  await new Promise<void>((resolveConn, rejectConn) => {
    const timer = setTimeout(() => rejectConn(new Error(`WS connect timeout: ${url}`)), 4000);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolveConn();
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      rejectConn(new Error(`WS connect error: ${url}`));
    });
    ws.addEventListener("close", (ev) => {
      if (ws.readyState !== WebSocket.OPEN) {
        clearTimeout(timer);
        rejectConn(new Error(`WS closed before open: ${ev.code} ${ev.reason}`));
      }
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

  const nextMessage = (predicate?: (m: unknown) => boolean, timeoutMs = 5000) => {
    if (predicate) {
      const existing = messages.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
    }
    return new Promise<unknown>((resolveMsg, rejectMsg) => {
      const timer = setTimeout(
        () => rejectMsg(new Error("Timed out waiting for WebSocket message")),
        timeoutMs,
      );
      waiters.push({ predicate, resolve: resolveMsg, reject: rejectMsg, timer });
    });
  };

  const close = () =>
    new Promise<void>((resolveClose) => {
      if (ws.readyState === WebSocket.CLOSED) {
        resolveClose();
        return;
      }
      ws.addEventListener("close", () => resolveClose(), { once: true });
      ws.close();
    });

  return { ws, messages, nextMessage, close };
}

async function runStdioMcp(
  cliPath: string,
  env: Record<string, string>,
  lines: string[],
  timeoutMs = 8000,
): Promise<{ stdoutLines: string[]; stderrText: string; exitCode: number }> {
  const proc = Bun.spawn(["bun", cliPath], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ...env },
  });

  proc.stdin.write(lines.join("\n") + "\n");
  proc.stdin.end();

  const timer = setTimeout(() => {
    proc.kill();
  }, timeoutMs);

  const [stdoutText, stderrText, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);

  const stdoutLines = stdoutText
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  return { stdoutLines, stderrText, exitCode };
}

describe("Gate 2 Challenger: Security, Concurrency, Crash Recovery, Shadow Git & MCP Probes", () => {
  let tmpRoot: string;
  let allowedRoot: string;
  let siblingOutsideRoot: string;
  let outsideRoot: string;
  let projectsDir: string;
  let snapshotsDir: string;
  let dbPath: string;
  let tokenFilePath: string;
  let settingsKeyFile: string;
  let historyRoot: string;
  let srv: CutRunningServer;
  let masterToken: string;
  let internalSecret: string;
  let savedFsRoots: string | undefined;

  beforeAll(async () => {
    tmpRoot = mkdtempSync(join(tmpdir(), "cut-challenger-"));
    allowedRoot = join(tmpRoot, "allowed");
    // Prefix-collision directory: starts with allowedRoot string but is NOT a child of allowedRoot
    siblingOutsideRoot = join(tmpRoot, "allowed-evil");
    outsideRoot = join(tmpRoot, "outside");
    projectsDir = join(allowedRoot, "projects");
    snapshotsDir = join(tmpRoot, "snapshots");
    dbPath = join(tmpRoot, "cut.db");
    tokenFilePath = join(tmpRoot, "auth.token");
    settingsKeyFile = join(tmpRoot, "settings.key");
    historyRoot = join(tmpRoot, "history");

    mkdirSync(allowedRoot, { recursive: true });
    mkdirSync(siblingOutsideRoot, { recursive: true });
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
    internalSecret = srv.appHandle.context.tokenStore.internalMcpSecret;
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

  // ── 1. Path Traversal & Security Boundaries ───────────────────────────────

  it("1A. blocks symlink escapes, nested symlink traversal, prefix siblings, and broken symlinks in fs/browse & import", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };

    const secretTarget = join(outsideRoot, "secret-target");
    const secretNested = join(secretTarget, "nested-hf");
    mkdirSync(secretNested, { recursive: true });
    writeFileSync(join(secretNested, "index.html"), "<html></html>", "utf8");

    const siblingDir = join(siblingOutsideRoot, "proj");
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(join(siblingDir, "index.html"), "<html></html>", "utf8");

    const symlinkEscape = join(allowedRoot, "link-to-outside");
    symlinkSync(secretTarget, symlinkEscape, "dir");

    const brokenSymlink = join(allowedRoot, "broken-link");
    symlinkSync(join(outsideRoot, "does-not-exist"), brokenSymlink, "dir");

    const regularFile = join(allowedRoot, "not-a-dir.txt");
    writeFileSync(regularFile, "hello", "utf8");

    // Browse allowedRoot succeeds and excludes escape-link and broken-link
    const browseOk = await fetch(`${srv.origin}/api/fs/browse?path=${encodeURIComponent(allowedRoot)}`, {
      headers: authHeaders,
    });
    expect(browseOk.status).toBe(200);
    const browseJson = (await browseOk.json()) as { entries: Array<{ name: string }> };
    expect(browseJson.entries.some((e) => e.name === "link-to-outside")).toBe(false);
    expect(browseJson.entries.some((e) => e.name === "broken-link")).toBe(false);

    // Nested traversal through symlink
    const nestedEscapeBrowse = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(join(symlinkEscape, "nested-hf"))}`,
      { headers: authHeaders },
    );
    expect(nestedEscapeBrowse.status).toBe(403);

    // Dot-dot traversal
    const dotDotBrowse = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(`${allowedRoot}/../outside/secret-target`)}`,
      { headers: authHeaders },
    );
    expect(dotDotBrowse.status).toBe(403);

    // Prefix sibling directory (allowed-evil vs allowed)
    const siblingBrowse = await fetch(
      `${srv.origin}/api/fs/browse?path=${encodeURIComponent(siblingDir)}`,
      { headers: authHeaders },
    );
    expect(siblingBrowse.status).toBe(403);

    // Import probes
    for (const badDir of [symlinkEscape, join(symlinkEscape, "nested-hf"), siblingDir, `${allowedRoot}/../outside/secret-target`]) {
      const res = await fetch(`${srv.origin}/api/cut/projects/import`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ dir: badDir }),
      });
      expect(res.status).toBe(403);
    }

    // Import a regular file must fail (404)
    const importFileRes = await fetch(`${srv.origin}/api/cut/projects/import`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ dir: regularFile }),
    });
    expect(importFileRes.status).toBe(404);
  });

  it("1B. blocks path traversal, invalid filenames, symlink escapes, and malformed annotation uploads", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Annotation Sec", mode: "blank" }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    // Malformed uploads
    for (const payload of [
      {},
      { dataUrl: "" },
      { dataUrl: "data:image/jpeg;base64,/9j/4AAQ" },
      { dataUrl: "data:image/png;base64,not!valid!base64" },
      { dataUrl: "data:image/png;base64,====" },
    ]) {
      const res = await fetch(`${srv.origin}/api/cut/projects/${project.id}/annotations`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }

    // Empty multipart upload
    const emptyForm = new FormData();
    emptyForm.append("file", new File([new Uint8Array(0)], "empty.png", { type: "image/png" }));
    const emptyFormRes = await fetch(`${srv.origin}/api/cut/projects/${project.id}/annotations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
      body: emptyForm,
    });
    expect(emptyFormRes.status).toBe(400);

    // Traversal and invalid filename probes on GET
    const badFilenames = [
      "..%2F..%2Findex.html",
      "..%2F..%2Findex.png",
      "sub%2Ffile.png",
      "evil.txt",
      "evil.html",
      "test%00.png",
    ];
    for (const badName of badFilenames) {
      const res = await fetch(
        `${srv.origin}/api/cut/projects/${project.id}/annotations/${badName}`,
        { headers: { Authorization: `Bearer ${masterToken}` } },
      );
      expect([403, 404]).toContain(res.status);
    }

    // Symlink inside annotations directory pointing outside
    const annotationsDir = join(project.dir, ".cut-cache", "annotations");
    mkdirSync(annotationsDir, { recursive: true });
    const outsideSecret = join(outsideRoot, "secret-ann.png");
    writeFileSync(outsideSecret, "SECRET_PNG_DATA", "utf8");
    symlinkSync(outsideSecret, join(annotationsDir, "escape.png"));

    const symlinkRead = await fetch(
      `${srv.origin}/api/cut/projects/${project.id}/annotations/escape.png`,
      { headers: { Authorization: `Bearer ${masterToken}` } },
    );
    expect(symlinkRead.status).toBe(403);

    // Same rule for the frames / previews buckets, for a linked file and for a linked bucket
    const cacheDir = join(project.dir, ".cut-cache");
    const readCache = (bucket: string) =>
      fetch(`${srv.origin}/api/cut/projects/${project.id}/cache/${bucket}/secret-ann.png`, {
        headers: { Authorization: `Bearer ${masterToken}` },
      });
    mkdirSync(join(cacheDir, "frames"), { recursive: true });
    symlinkSync(outsideSecret, join(cacheDir, "frames", "secret-ann.png"));
    rmSync(join(cacheDir, "previews"), { recursive: true, force: true });
    symlinkSync(outsideRoot, join(cacheDir, "previews"));
    expect((await readCache("frames")).status).toBe(403);
    expect((await readCache("previews")).status).toBe(403);

    // A regular cached file is still served
    rmSync(join(cacheDir, "frames", "secret-ann.png"));
    writeFileSync(join(cacheDir, "frames", "secret-ann.png"), "PNG", "utf8");
    const plainRead = await readCache("frames");
    expect(plainRead.status).toBe(200);
    expect(await plainRead.text()).toBe("PNG");
  });

  it("1C. rejects auth bypasses across REST/WS/internal MCP while keeping runtime.js and valid ~<43-char> preview token open", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Auth Boundary", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    const sessRes = await fetch(`${srv.origin}/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Auth Sess" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    // Login to get a real session cookie, then tamper with it
    const loginRes = await fetch(`${srv.origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: masterToken }),
    });
    const realCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const tamperedCookie = realCookie.slice(0, -1) + (realCookie.endsWith("a") ? "b" : "a");

    // Unauthenticated + tampered cookie + wrong bearer must fail on protected routes
    for (const [method, path] of [
      ["GET", "/api/cut/projects"],
      ["GET", "/api/settings"],
      ["PUT", "/api/settings"],
      ["POST", "/api/auth/ws-ticket"],
      ["GET", "/api/fs/browse"],
      ["GET", `/api/projects/${project.id}/sessions`],
      ["POST", `/api/sessions/${session.id}/messages`],
    ] as const) {
      const noAuth = await fetch(`${srv.origin}${path}`, { method });
      expect(noAuth.status).toBe(401);

      const badCookie = await fetch(`${srv.origin}${path}`, {
        method,
        headers: { Cookie: tamperedCookie },
      });
      expect(badCookie.status).toBe(401);

      const badBearer = await fetch(`${srv.origin}${path}`, {
        method,
        headers: { Authorization: `Bearer ${masterToken}x` },
      });
      expect(badBearer.status).toBe(401);
    }

    // Internal MCP endpoint must reject missing and wrong credentials
    const invalidMcpHeaders: Array<Record<string, string>> = [
      { "Content-Type": "application/json" },
      { "Content-Type": "application/json", "X-Cut-Mcp-Secret": "wrong-secret" },
      { "Content-Type": "application/json", "X-Cut-Mcp-Secret": internalSecret + "x" },
      { "Content-Type": "application/json", Authorization: `Bearer ${masterToken}x` },
    ];
    for (const headers of invalidMcpHeaders) {
      const res = await fetch(`${srv.origin}/internal/mcp/${project.id}/invoke`, {
        method: "POST",
        headers,
        body: JSON.stringify({ toolName: "studio_look", args: {} }),
      });
      expect(res.status).toBe(401);
    }

    // The master Bearer token is accepted on /internal/* by design (external MCP clients use it)
    const masterMcp = await fetch(`${srv.origin}/internal/mcp/${project.id}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${masterToken}` },
      body: JSON.stringify({ toolName: "studio_look", args: {} }),
    });
    expect(masterMcp.status).not.toBe(401);

    // WS auth bypasses on /ws/session/:id and /ws/terminal/:id
    const wsOrigin = srv.origin.replace(/^http/, "ws");
    const ticketRes = await fetch(`${srv.origin}/api/auth/ws-ticket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    const { ticket } = (await ticketRes.json()) as { ticket: string };

    // Redeem ticket once on /ws/session
    const wsOk = await openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=0&ticket=${ticket}`);
    await wsOk.nextMessage((m) => (m as { type?: string }).type === "replay_end");
    await wsOk.close();

    // Reusing single-use WS ticket MUST fail
    await expect(
      openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=0&ticket=${ticket}`),
    ).rejects.toThrow();

    // Missing auth & tampered cookie on WS endpoints MUST fail
    await expect(openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=0`)).rejects.toThrow();
    await expect(
      openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=0`, { Cookie: tamperedCookie }),
    ).rejects.toThrow();
    await expect(openWs(`${wsOrigin}/ws/terminal/${project.id}`)).rejects.toThrow();
    await expect(
      openWs(`${wsOrigin}/ws/terminal/${project.id}`, { Cookie: tamperedCookie }),
    ).rejects.toThrow();

    // Opaque-origin allowlist: /api/runtime.js and valid ~<43-char> preview token work WITHOUT cookies
    const runtimeRes = await fetch(`${srv.origin}/api/runtime.js`);
    expect(runtimeRes.status).toBe(200);
    expect(runtimeRes.headers.get("content-type")).toContain("javascript");

    const frameTokenRes = await fetch(`${srv.origin}/api/projects/${project.id}/frame-token`, {
      headers: { Authorization: `Bearer ${masterToken}` },
    });
    expect(frameTokenRes.status).toBe(200);
    const { token: frameToken } = (await frameTokenRes.json()) as { token: string };
    expect(frameToken).toHaveLength(43);

    const validOpaqueRes = await fetch(
      `${srv.origin}/api/projects/${project.id}/preview/~${frameToken}`,
    );
    expect(validOpaqueRes.status).toBe(200);
    expect(await validOpaqueRes.text()).toContain("/api/runtime.js");

    // Bogus 43-char token MUST be rejected by studioApi (not 200)
    const bogusToken = "a".repeat(43);
    const bogusOpaqueRes = await fetch(
      `${srv.origin}/api/projects/${project.id}/preview/~${bogusToken}`,
    );
    expect(bogusOpaqueRes.status).not.toBe(200);
    expect([401, 403, 404]).toContain(bogusOpaqueRes.status);
  });

  it("1D. enforces CSRF Origin/Host/Sec-Fetch-Site checks on POST /api/projects/:id/...", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "CSRF Probe", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };

    const loginRes = await fetch(`${srv.origin}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: masterToken }),
    });
    const cookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0]!;

    // Spoofed Origin on Studio API write endpoint -> 403 cross_origin_write
    const badOrigin = await fetch(`${srv.origin}/api/projects/${project.id}/selection`, {
      method: "PUT",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({ selection: null }),
    });
    expect(badOrigin.status).toBe(403);
    const badOriginBody = (await badOrigin.json()) as { why?: string };
    expect(badOriginBody.why).toBe("cross_origin_write");

    // Spoofed Origin on POST /api/projects/:id/render -> 403 cross_origin_write
    const badPostOrigin = await fetch(`${srv.origin}/api/projects/${project.id}/render`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({}),
    });
    expect(badPostOrigin.status).toBe(403);
    expect(((await badPostOrigin.json()) as { why?: string }).why).toBe("cross_origin_write");

    // Spoofed Host header -> 403 cross_origin_write
    const badHost = await fetch(`${srv.origin}/api/projects/${project.id}/render`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Host: "evil-host.example.com",
        Origin: "http://evil-host.example.com",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({}),
    });
    expect(badHost.status).toBe(403);
    expect(srv.appHandle.context.allowedHosts).not.toContain("evil-host.example.com");

    // Cross-site Sec-Fetch-Site even with loopback Origin -> 403
    const badFetchSite = await fetch(`${srv.origin}/api/projects/${project.id}/render`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Origin: srv.origin,
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({}),
    });
    expect(badFetchSite.status).toBe(403);

    // Same-origin write succeeds (200)
    const okWrite = await fetch(`${srv.origin}/api/projects/${project.id}/selection`, {
      method: "PUT",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/json",
        Origin: srv.origin,
        "Sec-Fetch-Site": "same-origin",
      },
      body: JSON.stringify({ selection: null }),
    });
    expect(okWrite.status).toBe(200);
  });

  // ── 2. Concurrency, Races & Crash Recovery ────────────────────────────────

  it("2A. concurrent appendStreamEvent burst + simultaneous WS afterSeq replay produces strictly monotonic seqs with zero gaps/duplicates", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Concurrency Replay", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };

    const sessRes = await fetch(`${srv.origin}/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Burst Session" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const sessionsRepo = srv.appHandle.context.sessionsRepo;
    const wsOrigin = srv.origin.replace(/^http/, "ws");

    // Seed initial 5 events
    for (let i = 1; i <= 5; i++) {
      sessionsRepo.appendStreamEvent(session.id, "t_seed", "text_delta", { n: i });
    }

    // Mint 3 tickets for concurrent WS connections (live afterSeq=0, replay afterSeq=2, replay afterSeq=5)
    const getTicket = async () =>
      ((await (await fetch(`${srv.origin}/api/auth/ws-ticket`, { method: "POST", headers: authHeaders })).json()) as { ticket: string }).ticket;

    const [t0, t2, t5] = await Promise.all([getTicket(), getTicket(), getTicket()]);

    const TOTAL_EVENTS = 60;

    // Open ws0 before burst
    const ws0 = await openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=0&ticket=${t0}`);
    await ws0.nextMessage((m) => (m as { type?: string }).type === "replay_end");

    // Fire 55 concurrent appendStreamEvent calls AND simultaneously open ws2 & ws5
    // Note: use REST /ws/session handler broadcast by emitting via session events? Wait:
    // direct sessionsRepo.appendStreamEvent writes to SQLite, while session controller broadcasts events emitted through orchestrator/broadcast.
    // To test BOTH SQLite atomic seq allocation AND WS replay/live buffering simultaneously, drive a real burst via DB + check WS replay!
    const appendTasks = Array.from({ length: TOTAL_EVENTS - 5 }, (_, idx) =>
      Promise.resolve().then(() =>
        sessionsRepo.appendStreamEvent(session.id, "t_burst", "text_delta", { n: idx + 6 }),
      ),
    );

    const [appended, ws2, ws5] = await Promise.all([
      Promise.all(appendTasks),
      openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=2&ticket=${t2}`),
      openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=5&ticket=${t5}`),
    ]);

    await Promise.all([
      ws2.nextMessage((m) => (m as { type?: string }).type === "replay_end"),
      ws5.nextMessage((m) => (m as { type?: string }).type === "replay_end"),
    ]);

    // Also append 10 more events AFTER ws2 and ws5 are open
    for (let i = 1; i <= 10; i++) {
      sessionsRepo.appendStreamEvent(session.id, "t_tail", "text_delta", { n: TOTAL_EVENTS + i });
    }

    // Verify SQLite atomic sequence invariants
    const allStored = sessionsRepo.listStreamEventsAfterSeq(session.id, 0);
    expect(allStored).toHaveLength(TOTAL_EVENTS + 10);
    for (let i = 0; i < allStored.length; i++) {
      expect(allStored[i]!.seq).toBe(i + 1);
    }
    expect(new Set(appended.map((e) => e.seq)).size).toBe(TOTAL_EVENTS - 5);

    // Verify ws2 (afterSeq=2) got strictly monotonic seqs starting at 3 with zero duplicates
    const ws2Events = ws2.messages
      .filter((m) => (m as { type?: string }).type === "event")
      .map((m) => (m as { event: AgentStreamEvent }).event.seq);
    expect(ws2Events[0]).toBe(3);
    for (let i = 1; i < ws2Events.length; i++) {
      expect(ws2Events[i]).toBe(ws2Events[i - 1]! + 1);
    }
    expect(new Set(ws2Events).size).toBe(ws2Events.length);

    // Verify ws5 (afterSeq=5) got strictly monotonic seqs starting at 6 with zero duplicates
    const ws5Events = ws5.messages
      .filter((m) => (m as { type?: string }).type === "event")
      .map((m) => (m as { event: AgentStreamEvent }).event.seq);
    expect(ws5Events[0]).toBe(6);
    for (let i = 1; i < ws5Events.length; i++) {
      expect(ws5Events[i]).toBe(ws5Events[i - 1]! + 1);
    }
    expect(new Set(ws5Events).size).toBe(ws5Events.length);

    // Also test WS replay + live fanout concurrency using a real running turn (where orchestrator emits while a late WS connects mid-turn)
    const tLate = await getTicket();
    const msgRes = await fetch(`${srv.origin}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Make a title "Concurrent Stream"' }),
    });
    expect(msgRes.status).toBe(200);
    const { turnId } = (await msgRes.json()) as { turnId: string };

    // Connect late WS right while turn is streaming
    const wsLate = await openWs(`${wsOrigin}/ws/session/${session.id}?afterSeq=${TOTAL_EVENTS}&ticket=${tLate}`);
    await wsLate.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
        (m as { event: AgentStreamEvent }).event.turnId === turnId,
      8000,
    );

    const lateSeqs = wsLate.messages
      .filter((m) => (m as { type?: string }).type === "event")
      .map((m) => (m as { event: AgentStreamEvent }).event.seq);
    expect(lateSeqs[0]).toBe(TOTAL_EVENTS + 1);
    for (let i = 1; i < lateSeqs.length; i++) {
      expect(lateSeqs[i]).toBe(lateSeqs[i - 1]! + 1);
    }
    expect(new Set(lateSeqs).size).toBe(lateSeqs.length);

    await Promise.all([ws0.close(), ws2.close(), ws5.close(), wsLate.close()]);
  });

  it("2B. steer invoked while a turn is blocked waiting on ask permission cleanly aborts Turn 1, clears stale pending permission, and completes Turn 2", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Steer Blocked Ask", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };

    const sessRes = await fetch(`${srv.origin}/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Ask Steer Session", agentId: "sandbox", permissionMode: "ask" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const ticket = ((await (await fetch(`${srv.origin}/api/auth/ws-ticket`, { method: "POST", headers: authHeaders })).json()) as { ticket: string }).ticket;
    const ws = await openWs(`${srv.origin.replace(/^http/, "ws")}/ws/session/${session.id}?afterSeq=0&ticket=${ticket}`);
    await ws.nextMessage((m) => (m as { type?: string }).type === "replay_end");

    // Start Turn 1 (blocks on permission_request)
    const t1Res = await fetch(`${srv.origin}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Change color to #ef4444" }),
    });
    expect(t1Res.status).toBe(200);
    const turn1Id = ((await t1Res.json()) as { turnId: string }).turnId;

    const permEv = (await ws.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "permission_request" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn1Id,
      5000,
    )) as { event: AgentStreamEvent };
    const staleRequestId = permEv.event.payload.requestId as string;

    // Steer while Turn 1 is blocked on permission_request!
    const steerRes = await fetch(`${srv.origin}/api/sessions/${session.id}/steer`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: 'Update headline text to "Steered Cleanly"', permissionMode: "auto" }),
    });
    expect(steerRes.status).toBe(200);
    const steerJson = (await steerRes.json()) as { action: string; turnId: string };
    expect(steerJson.action).toBe("steered");
    const turn2Id = steerJson.turnId;

    // Turn 1 must emit turn_cancelled and Turn 2 must complete
    await ws.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_cancelled" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn1Id,
      5000,
    );
    await ws.nextMessage(
      (m) =>
        (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
        (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
        (m as { event: AgentStreamEvent }).event.turnId === turn2Id,
      8000,
    );

    // Resolving the aborted Turn 1 permission request must 404
    const staleResolve = await fetch(`${srv.origin}/api/sessions/${session.id}/permission`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ requestId: staleRequestId, decision: "allow_once" }),
    });
    expect(staleResolve.status).toBe(404);

    // History MUST NOT return stale pendingPermissions for the aborted turn
    const histRes = await fetch(`${srv.origin}/api/sessions/${session.id}/history`, {
      headers: authHeaders,
    });
    const histJson = (await histRes.json()) as {
      turns: Array<{ id: string; status: string }>;
      pendingPermissions: Array<{ requestId: string; status: string }>;
    };
    expect(histJson.turns.find((t) => t.id === turn1Id)?.status).toBe("cancelled");
    expect(histJson.turns.find((t) => t.id === turn2Id)?.status).toBe("completed");
    expect(histJson.pendingPermissions).toHaveLength(0);

    await ws.close();
  });

  it("2C. server restart crash reconciliation recovers running turns/sessions on boot and accepts new messages", async () => {
    const crashRoot = mkdtempSync(join(tmpdir(), "cut-crash-boot-"));
    try {
      const cProjectsDir = join(crashRoot, "projects");
      const cSnapshotsDir = join(crashRoot, "snapshots");
      const cDbPath = join(crashRoot, "crash.db");
      const cTokenPath = join(crashRoot, "auth.token");
      const cKeyPath = join(crashRoot, "settings.key");
      const cHistoryRoot = join(crashRoot, "history");
      const projDir = join(cProjectsDir, "crash-film");
      mkdirSync(projDir, { recursive: true });
      mkdirSync(cSnapshotsDir, { recursive: true });
      mkdirSync(cHistoryRoot, { recursive: true });
      writeFileSync(join(projDir, "index.html"), createCleanCompositionHtml("Pre-Crash"), "utf8");

      // Seed DB with crashed state (running turn, is_running=1, pending permission)
      const seedDb = openDatabase(cDbPath);
      const pRepo = new ProjectsRepo(seedDb);
      const sRepo = new SessionsRepo(seedDb);
      const proj = pRepo.create({
        id: "proj_crash_1",
        name: "Crash Film",
        slug: "crash-film",
        dir: projDir,
        source: "managed",
        aspectRatio: "16:9",
        width: 1920,
        height: 1080,
        fps: 30,
        duration: 8,
        skillsLinked: false,
      });
      const sess = sRepo.create({ projectId: proj.id, title: "Crashed Session", agentId: "sandbox" });
      sRepo.setRunning(sess.id, true);
      const ev1 = sRepo.appendStreamEvent(sess.id, "turn_crashed", "turn_started", { turnId: "turn_crashed" });
      sRepo.createTurn({
        id: "turn_crashed",
        sessionId: sess.id,
        seqStart: ev1.seq,
        prompt: "in-flight before crash",
        agentId: "sandbox",
      });
      sRepo.createPermissionRequest(sess.id, {
        requestId: "req_crashed",
        turnId: "turn_crashed",
        toolName: "Bash",
        description: "Pending at crash",
        riskLevel: "high",
      });
      seedDb.close();

      // Boot full Cut server against crashed DB
      const restartedSrv = await startCutServer({
        host: "127.0.0.1",
        port: 0,
        dbPath: cDbPath,
        tokenFilePath: cTokenPath,
        settingsKeyFile: cKeyPath,
        projectsDir: cProjectsDir,
        snapshotsDir: cSnapshotsDir,
        historyRoot: cHistoryRoot,
      });

      try {
        const token = restartedSrv.appHandle.context.tokenStore.masterToken;
        const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

        const histRes = await fetch(`${restartedSrv.origin}/api/sessions/${sess.id}/history`, { headers });
        expect(histRes.status).toBe(200);
        const hist = (await histRes.json()) as {
          session: { isRunning: boolean };
          turns: Array<{ id: string; status: string; error: string | null }>;
          pendingPermissions: unknown[];
        };
        expect(hist.session.isRunning).toBe(false);
        expect(hist.turns[0]?.status).toBe("failed");
        expect(hist.turns[0]?.error).toContain("restarted");
        expect(hist.pendingPermissions).toHaveLength(0);

        // Session must accept new messages cleanly
        const ticket = ((await (await fetch(`${restartedSrv.origin}/api/auth/ws-ticket`, { method: "POST", headers })).json()) as { ticket: string }).ticket;
        const ws = await openWs(
          `${restartedSrv.origin.replace(/^http/, "ws")}/ws/session/${sess.id}?afterSeq=0&ticket=${ticket}`,
        );
        await ws.nextMessage((m) => (m as { type?: string }).type === "replay_end");

        const sendRes = await fetch(`${restartedSrv.origin}/api/sessions/${sess.id}/messages`, {
          method: "POST",
          headers,
          body: JSON.stringify({ prompt: 'Update headline text to "Recovered After Crash"' }),
        });
        expect(sendRes.status).toBe(200);
        const { turnId } = (await sendRes.json()) as { turnId: string };

        await ws.nextMessage(
          (m) =>
            (m as { type?: string; event?: AgentStreamEvent }).type === "event" &&
            (m as { event: AgentStreamEvent }).event.type === "turn_completed" &&
            (m as { event: AgentStreamEvent }).event.turnId === turnId,
          8000,
        );
        expect(readFileSync(join(projDir, "index.html"), "utf8")).toContain("Recovered After Crash");
        await ws.close();
      } finally {
        await restartedSrv.stop();
      }
    } finally {
      rmSync(crashRoot, { recursive: true, force: true });
    }
  });

  it("2D. does not delete pendingEditIds when POST /api/sessions/:id/messages is rejected with 409", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Pending Edit 409", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };

    const sessRes = await fetch(`${srv.origin}/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "409 Preserve Session", agentId: "sandbox", permissionMode: "ask" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const editRes = await fetch(`${srv.origin}/api/projects/${project.id}/pending-edits`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        kind: "comment",
        compositionPath: "index.html",
        time: 1.0,
        note: "Keep me if send fails",
        pin: { x: 10, y: 20, normX: 0.1, normY: 0.1 },
      }),
    });
    const { edit } = (await editRes.json()) as { edit: { id: string } };

    // Start turn 1 (blocks on ask permission)
    const t1Res = await fetch(`${srv.origin}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Change color to #ef4444" }),
    });
    expect(t1Res.status).toBe(200);

    // Try sending turn 2 with mode "send" (conflicts with 409)
    const conflictRes = await fetch(`${srv.origin}/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ prompt: "Second message", pendingEditIds: [edit.id] }),
    });
    expect(conflictRes.status).toBe(409);

    // Pending edit MUST still exist because the message was rejected!
    const listRes = await fetch(`${srv.origin}/api/projects/${project.id}/pending-edits`, {
      headers: authHeaders,
    });
    const listJson = (await listRes.json()) as { edits: Array<{ id: string }> };
    expect(listJson.edits.some((e) => e.id === edit.id)).toBe(true);

    // Clean up running turn
    await fetch(`${srv.origin}/api/sessions/${session.id}/cancel`, {
      method: "POST",
      headers: authHeaders,
    });
  });

  // ── 3. Shadow Git Edge Cases ──────────────────────────────────────────────

  it("3A. Shadow Git undo restores spaces/unicode/nested/deleted files byte-for-byte while preserving .agents/skills symlink and user .git/", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };

    // Create an imported project directory that ALREADY has a real user .git repo
    const userRepoDir = join(allowedRoot, "user-git-imported");
    mkdirSync(join(userRepoDir, "assets"), { recursive: true });
    mkdirSync(join(userRepoDir, "compositions"), { recursive: true });

    const initialHtml = createCleanCompositionHtml("User Git Film");
    const unicodeBytes = Buffer.from("Hello 世界 🎬\nLine 2\0binary-ish\n", "utf8");
    const nestedOriginal = Buffer.from("<div>Original (v1)</div>\n", "utf8");
    const toDeleteBytes = Buffer.from("Do not lose me on undo!\n", "utf8");

    writeFileSync(join(userRepoDir, "index.html"), initialHtml, "utf8");
    writeFileSync(join(userRepoDir, "assets", "hero shot 中文 🎬.txt"), unicodeBytes);
    writeFileSync(join(userRepoDir, "compositions", "intro (v1).html"), nestedOriginal);
    writeFileSync(join(userRepoDir, "to-delete.txt"), toDeleteBytes);

    // Initialize user .git repo and make a commit
    const runUserGit = async (args: string[]) => {
      const p = Bun.spawn(["git", "-C", userRepoDir, ...args], { stdout: "pipe", stderr: "pipe" });
      const out = await new Response(p.stdout).text();
      const err = await new Response(p.stderr).text();
      const code = await p.exited;
      if (code !== 0) throw new Error(`git ${args.join(" ")} failed: ${err}`);
      return out.trim();
    };
    await runUserGit(["init"]);
    await runUserGit(["config", "user.email", "user@example.com"]);
    await runUserGit(["config", "user.name", "User"]);
    await runUserGit(["add", "."]);
    await runUserGit(["commit", "-m", "initial user commit"]);
    const userHeadBefore = await runUserGit(["rev-parse", "HEAD"]);

    // Import into Cut
    const importRes = await fetch(`${srv.origin}/api/cut/projects/import`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ dir: userRepoDir, name: "User Git Imported" }),
    });
    expect(importRes.status).toBe(200);
    const { project } = (await importRes.json()) as {
      project: { id: string; dir: string; skillsLinked: boolean };
    };
    expect(project.skillsLinked).toBe(true);

    const skillsLinkPath = join(userRepoDir, ".agents", "skills");
    expect(lstatSync(skillsLinkPath).isSymbolicLink()).toBe(true);
    const skillsTargetBefore = readlinkSync(skillsLinkPath);

    // Capture pre-turn snapshot, then simulate turn edits (spaces, unicode, nested dirs, deletion, modification)
    const shadowGit = srv.appHandle.context.shadowGit;
    const preOid = await shadowGit.capturePreTurnSnapshot(project.id, project.dir);

    writeFileSync(join(userRepoDir, "index.html"), initialHtml + "\n<!-- mutated -->\n", "utf8");
    writeFileSync(join(userRepoDir, "assets", "hero shot 中文 🎬.txt"), Buffer.from("CORRUPTED", "utf8"));
    rmSync(join(userRepoDir, "to-delete.txt"));
    mkdirSync(join(userRepoDir, "nested", "deep dir"), { recursive: true });
    writeFileSync(join(userRepoDir, "nested", "deep dir", "新建文件 🎬.txt"), "new nested file", "utf8");
    writeFileSync(join(userRepoDir, "compositions", "new scene (final).html"), "<p>new</p>", "utf8");

    const { postOid, diffSummary } = await shadowGit.capturePostTurnSnapshot(
      project.id,
      project.dir,
      preOid,
    );
    expect(postOid).not.toBe(preOid);
    expect(diffSummary.files.some((f) => f.path === "to-delete.txt" && f.status === "deleted")).toBe(true);
    expect(diffSummary.files.some((f) => f.path.includes("新建文件") && f.status === "added")).toBe(true);

    // Create a turn record in DB and execute POST .../undo
    const sessRes = await fetch(`${srv.origin}/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ title: "Undo Edge Test" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };
    const turn = srv.appHandle.context.sessionsRepo.createTurn({
      sessionId: session.id,
      seqStart: 1,
      prompt: "edge case edits",
      preSnapshotOid: preOid,
      agentId: "sandbox",
    });
    srv.appHandle.context.sessionsRepo.finishTurn(turn.id, {
      status: "completed",
      seqEnd: 2,
      postSnapshotOid: postOid,
      diffSummary,
    });

    const undoRes = await fetch(`${srv.origin}/api/sessions/${session.id}/turns/${turn.id}/undo`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(undoRes.status).toBe(200);

    // Exact byte-for-byte restoration checks
    expect(readFileSync(join(userRepoDir, "index.html"), "utf8")).toBe(initialHtml);
    expect(Buffer.compare(readFileSync(join(userRepoDir, "assets", "hero shot 中文 🎬.txt")), unicodeBytes)).toBe(0);
    expect(Buffer.compare(readFileSync(join(userRepoDir, "compositions", "intro (v1).html")), nestedOriginal)).toBe(0);
    expect(Buffer.compare(readFileSync(join(userRepoDir, "to-delete.txt")), toDeleteBytes)).toBe(0);

    // Newly created files must be deleted
    expect(existsSync(join(userRepoDir, "nested", "deep dir", "新建文件 🎬.txt"))).toBe(false);
    expect(existsSync(join(userRepoDir, "compositions", "new scene (final).html"))).toBe(false);

    // .agents/skills symlink & user .git/ must remain untouched
    expect(lstatSync(skillsLinkPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(skillsLinkPath)).toBe(skillsTargetBefore);
    const userHeadAfter = await runUserGit(["rev-parse", "HEAD"]);
    expect(userHeadAfter).toBe(userHeadBefore);
    const userStatusAfter = await runUserGit(["status", "--porcelain"]);
    // Only Cut's CLAUDE.md/AGENTS.md (untracked) should appear in user git status, none of our rolled-back files
    expect(userStatusAfter).not.toContain("hero shot");
    expect(userStatusAfter).not.toContain("to-delete.txt");
    expect(userStatusAfter).not.toContain("index.html");
  });

  it("3B. markTurnsRolledBackFrom rolls back newer turns even when created in the same millisecond", () => {
    const sRepo = srv.appHandle.context.sessionsRepo;
    const proj = srv.appHandle.context.projectsRepo.list()[0]!;
    const sess = sRepo.create({ projectId: proj.id, title: "Same-ms Undo" });

    // Create two turns rapidly (often same Date.now() millisecond!)
    const t1 = sRepo.createTurn({
      sessionId: sess.id,
      seqStart: 1,
      prompt: "turn 1",
      preSnapshotOid: "oid1",
      agentId: "sandbox",
    });
    const t2 = sRepo.createTurn({
      sessionId: sess.id,
      seqStart: 2,
      prompt: "turn 2",
      preSnapshotOid: "oid2",
      agentId: "sandbox",
    });
    // Force identical created_at if clock ticked across the two calls
    srv.appHandle.context.db
      .query("UPDATE agent_turns SET created_at = ? WHERE id IN (?, ?)")
      .run(t1.createdAt, t1.id, t2.id);

    sRepo.finishTurn(t1.id, { status: "completed", seqEnd: 1 });
    sRepo.finishTurn(t2.id, { status: "completed", seqEnd: 2 });

    const turnsAfterUndo = sRepo.markTurnsRolledBackFrom(sess.id, t1.id);
    expect(turnsAfterUndo.find((t) => t.id === t1.id)?.status).toBe("rolled_back");
    expect(turnsAfterUndo.find((t) => t.id === t2.id)?.status).toBe("rolled_back");
  });

  // ── 4. Headless MCP & Stdio CLI Probes ────────────────────────────────────

  it("4A. packages/mcp-studio/dist/cli.js handles malformed args, unknown tools, unreachable server, and concurrent bursts", async () => {
    const cliPath = resolve(import.meta.dir, "../../../mcp-studio/dist/cli.js");
    expect(existsSync(cliPath)).toBe(true);

    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "CLI Probe Film", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string } };

    // 1. Unknown tool, malformed arguments, invalid tool-specific params
    const probe1 = await runStdioMcp(
      cliPath,
      {
        CUT_MCP_SERVER_URL: srv.origin,
        CUT_MCP_PROJECT_ID: project.id,
        CUT_MCP_SECRET: internalSecret,
      },
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "studio_unknown" } }),
        JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "studio_look", arguments: ["bad"] } }),
        JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "studio_seek", arguments: { time: -5 } } }),
        JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { noName: true } }),
      ],
    );
    expect(probe1.exitCode).toBe(0);
    const byId1 = new Map<number, Record<string, unknown>>();
    for (const line of probe1.stdoutLines) {
      const msg = JSON.parse(line) as { id: number };
      byId1.set(msg.id, msg);
    }
    expect((byId1.get(2)?.error as { code: number }).code).toBe(-32602);
    expect((byId1.get(3)?.error as { code: number }).code).toBe(-32602);
    expect((byId1.get(4)?.result as { isError: boolean }).isError).toBe(true);
    expect((byId1.get(5)?.error as { code: number }).code).toBe(-32602);

    // 2. Server unreachable error (must return structured isError without crashing)
    const unreachableProbe = await runStdioMcp(
      cliPath,
      {
        CUT_MCP_SERVER_URL: "http://127.0.0.1:1",
        CUT_MCP_PROJECT_ID: project.id,
        CUT_MCP_SECRET: internalSecret,
      },
      [
        JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "studio_look", arguments: {} } }),
        JSON.stringify({ jsonrpc: "2.0", id: 11, method: "ping" }),
      ],
    );
    expect(unreachableProbe.exitCode).toBe(0);
    const unreachableById = new Map<number, { id: number; result?: { isError?: boolean } }>();
    for (const line of unreachableProbe.stdoutLines) {
      const msg = JSON.parse(line) as { id: number; result?: { isError?: boolean } };
      unreachableById.set(msg.id, msg);
    }
    expect(unreachableById.get(10)?.result?.isError).toBe(true);
    expect(unreachableById.get(11)?.id).toBe(11);

    // 3. Concurrent tools/call burst (20 simultaneous calls)
    const burstRequests = Array.from({ length: 20 }, (_, i) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id: 100 + i,
        method: "tools/call",
        params: { name: "studio_look", arguments: { limit: 10 } },
      }),
    );
    const burstProbe = await runStdioMcp(
      cliPath,
      {
        CUT_MCP_SERVER_URL: srv.origin,
        CUT_MCP_PROJECT_ID: project.id,
        CUT_MCP_SECRET: internalSecret,
      },
      burstRequests,
    );
    expect(burstProbe.exitCode).toBe(0);
    expect(burstProbe.stdoutLines).toHaveLength(20);
    const seenIds = new Set<number>();
    for (const line of burstProbe.stdoutLines) {
      const parsed = JSON.parse(line) as { id: number; result?: { isError?: boolean } };
      seenIds.add(parsed.id);
      expect(parsed.result?.isError).toBe(false);
    }
    expect(seenIds.size).toBe(20);
  });

  it("4B. headlessStudioExecutor persists kebab-case styles, transforms, and full animation round-trip to disk", async () => {
    const authHeaders = { Authorization: `Bearer ${masterToken}`, "Content-Type": "application/json" };
    const createRes = await fetch(`${srv.origin}/api/cut/projects`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ name: "Headless Disk Persistence", mode: "blank", duration: 8 }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };
    const indexPath = join(project.dir, "index.html");
    writeFileSync(indexPath, createCleanCompositionHtml("Persistence Film"), "utf8");

    const invoke = async (toolName: string, args: Record<string, unknown> = {}) => {
      const res = await fetch(`${srv.origin}/internal/mcp/${project.id}/invoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Cut-Mcp-Secret": internalSecret,
        },
        body: JSON.stringify({ toolName, args }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as { origin: string; result: Record<string, unknown> };
    };

    const look = await invoke("studio_look");
    const elements = look.result.elements as Array<{ handle: string; label: string }>;
    const headlineHandle = elements.find((e) => e.label === "#headline")!.handle;

    // 1. studio_set_style kebab-case normalization + disk persistence
    const styleRes = await invoke("studio_set_style", {
      handle: headlineHandle,
      styles: {
        "background-color": "#112233",
        "font-size": "48px",
        "--accent-glow": "#ff00aa",
      },
    });
    expect(styleRes.result.ok).toBe(true);
    expect(styleRes.result.styles).toEqual({
      backgroundColor: "#112233",
      fontSize: "48px",
      "--accent-glow": "#ff00aa",
    });
    const afterStyleHtml = readFileSync(indexPath, "utf8");
    expect(afterStyleHtml).toContain("background-color: #112233");
    expect(afterStyleHtml).toContain("font-size: 48px");

    const inspectAfterStyle = await invoke("studio_inspect", { handle: headlineHandle });
    const inlineStyles = inspectAfterStyle.result.inlineStyles as Record<string, string>;
    expect(inlineStyles.backgroundColor).toBe("#112233");
    expect(inlineStyles.fontSize).toBe("48px");

    // 2. studio_transform validation & disk persistence
    const badTransform = await invoke("studio_transform", { handle: headlineHandle, x: 10 });
    expect(badTransform.result.ok).toBe(false);

    const txRes = await invoke("studio_transform", {
      handle: headlineHandle,
      x: 220,
      y: 340,
      width: 640,
      height: 160,
      rotate: 12,
    });
    expect(txRes.result.ok).toBe(true);
    const afterTxHtml = readFileSync(indexPath, "utf8");
    expect(afterTxHtml).toContain('data-x="220"');
    expect(afterTxHtml).toContain('data-y="340"');
    expect(afterTxHtml).toContain("640px");
    expect(afterTxHtml).toContain("160px");
    expect(afterTxHtml).toContain("rotate: 12deg");

    // 3. Full animation round-trip persisted to disk after EACH step
    await invoke("studio_seek", { time: 1.5 });
    const addAnim = await invoke("studio_add_animation", { handle: headlineHandle, method: "to" });
    expect(addAnim.result.ok).toBe(true);
    const animId1 = addAnim.result.animationId as string;

    const afterAddHtml = readFileSync(indexPath, "utf8");
    const inspectAfterAdd = await invoke("studio_inspect", { handle: headlineHandle });
    expect((inspectAfterAdd.result.animations as Array<{ id: string }>).length).toBeGreaterThanOrEqual(2);
    expect(afterAddHtml).toContain("1.5");

    const updAnim = await invoke("studio_update_animation", {
      handle: headlineHandle,
      animationId: animId1,
      duration: 2.75,
      ease: "elastic.out(1, 0.3)",
      position: 2.0,
    });
    expect(updAnim.result.ok).toBe(true);
    const animId2 = (updAnim.result.animationId as string) || animId1;
    const afterUpdHtml = readFileSync(indexPath, "utf8");
    expect(afterUpdHtml).toContain("2.75");
    expect(afterUpdHtml).toContain("elastic.out(1, 0.3)");

    const addKf = await invoke("studio_add_keyframe", {
      handle: headlineHandle,
      animationId: animId2,
      percent: 50,
      properties: { scale: 1.35, opacity: 0.7 },
    });
    expect(addKf.result.ok).toBe(true);
    const animId3 = (addKf.result.animationId as string) || animId2;
    const afterKfHtml = readFileSync(indexPath, "utf8");
    expect(afterKfHtml).toContain("1.35");

    const delAnim = await invoke("studio_delete_animation", {
      handle: headlineHandle,
      animationId: animId3,
    });
    expect(delAnim.result.ok).toBe(true);
    const afterDelHtml = readFileSync(indexPath, "utf8");
    expect(afterDelHtml).not.toContain("elastic.out(1, 0.3)");
    expect(afterDelHtml).not.toContain("1.35");
  });
});
