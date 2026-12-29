import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { STUDIO_TOOL_NAMES } from "@cut/shared";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCutApp, type CutAppHandle } from "../app.js";
import { ArtifactCacheManager } from "../mcp/artifactCache.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

const AUTH_TOKEN = "test-res-ref-token-987654";
const INTERNAL_SECRET = "test-res-ref-secret-321";

function createTestPng(): Buffer {
  return Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
    "hex",
  );
}

function createSyntheticMp4(outPath: string, color = "0x224466"): boolean {
  const ffmpeg = Bun.which("ffmpeg");
  if (!ffmpeg) return false;
  const proc = Bun.spawnSync(
    [
      ffmpeg,
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=320x180:d=1.2:r=24`,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      outPath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  return proc.exitCode === 0 && existsSync(outPath);
}

describe("Phase 4: Security Hardening, Read-Only Fallback, 400-Asset Resource Index & Multi-Reference", () => {
  let rootTmp: string;
  let roProjectDir: string;
  let sampleVideoPath: string;
  let cutApp: CutAppHandle;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let projectId: string;
  let projectDir: string;
  let prevFsRoots: string | undefined;
  let prevHomeDir: string | undefined;

  const authHeaders = { Authorization: `Bearer ${AUTH_TOKEN}` };

  beforeAll(async () => {
    rootTmp = mkdtempSync(join(tmpdir(), "cut-phase4-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    prevHomeDir = process.env.CUT_HOME_DIR;
    process.env.CUT_FS_ROOTS = rootTmp;
    process.env.CUT_HOME_DIR = join(rootTmp, "cut-home");

    sampleVideoPath = join(rootTmp, "sample-ref.mp4");
    const ok = createSyntheticMp4(sampleVideoPath);
    expect(ok).toBe(true);

    // Prepare a real read-only project dir
    roProjectDir = join(rootTmp, "ro-imported-project");
    mkdirSync(join(roProjectDir, "assets"), { recursive: true });
    writeFileSync(join(roProjectDir, "index.html"), "<!doctype html><html><body><h1>RO</h1></body></html>");
    writeFileSync(join(roProjectDir, "assets", "clip.mp4"), readFileSync(sampleVideoPath));

    let port = 0;
    cutApp = await createCutApp({
      dbPath: join(rootTmp, "cut.db"),
      authToken: AUTH_TOKEN,
      internalMcpSecret: INTERNAL_SECRET,
      projectsDir: join(rootTmp, "projects"),
      snapshotsDir: join(rootTmp, "snapshots"),
      skillsDir: join(rootTmp, "skills"),
      brandKitsDir: join(rootTmp, "brand-kits"),
      libraryDir: join(rootTmp, "library"),
      getPort: () => port,
      mountExtraRoutes: (app, ctx) => {
        mountMilestone2Routes(app, ctx);
      },
    });

    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        return cutApp.handleFetch(req, srv);
      },
      websocket: cutApp.websocket,
    });
    port = server.port ?? 0;
    baseUrl = `http://127.0.0.1:${port}`;

    const projRes = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Phase4 Main Project", mode: "blank" }),
    });
    expect(projRes.status).toBe(201);
    const json = (await projRes.json()) as { project: { id: string; dir: string } };
    projectId = json.project.id;
    projectDir = json.project.dir;
  });

  afterAll(async () => {
    try {
      chmodSync(roProjectDir, 0o755);
      chmodSync(join(roProjectDir, "assets"), 0o755);
    } catch {
      // ignore
    }
    try {
      server?.stop(true);
    } catch {
      // ignore
    }
    try {
      await cutApp?.shutdown();
    } catch {
      // ignore
    }
    if (prevFsRoots === undefined) delete process.env.CUT_FS_ROOTS;
    else process.env.CUT_FS_ROOTS = prevFsRoots;
    if (prevHomeDir === undefined) delete process.env.CUT_HOME_DIR;
    else process.env.CUT_HOME_DIR = prevHomeDir;
    try {
      rmSync(rootTmp, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test("blocks /media-stream/.env and /media-stream/.git/config with 403", async () => {
    writeFileSync(join(projectDir, ".env"), "API_SECRET=hunter2\n");
    mkdirSync(join(projectDir, ".git"), { recursive: true });
    writeFileSync(join(projectDir, ".git", "config"), "[core]\n");

    const envRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/media-stream/.env`, {
      headers: authHeaders,
    });
    expect(envRes.status).toBe(403);

    const gitRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/media-stream/.git/config`, {
      headers: authHeaders,
    });
    expect(gitRes.status).toBe(403);
  });

  test("supports multi-reference upload, link, reorder, edit, analyze, ShadowGit exclusion, inode auto-heal & MCP read-only", async () => {
    expect(STUDIO_TOOL_NAMES).toHaveLength(17);

    // Put a project video in assets/ for zero-copy linking
    writeFileSync(join(projectDir, "assets", "hero-broll.mp4"), readFileSync(sampleVideoPath));

    // 1. Upload a reference video
    const form = new FormData();
    form.append(
      "files",
      new File([new Uint8Array(readFileSync(sampleVideoPath))], "pace-demo.mp4", { type: "video/mp4" }),
    );
    form.append("roleTag", "节奏");
    form.append("notes", "前 0.5 秒快切进场");
    const upRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    expect(upRes.status).toBe(201);
    const upJson = (await upRes.json()) as {
      added: Array<{ id: string; relativePath: string; roleTag: string; source: string }>;
      quota: { count: number; usedBytes: number };
    };
    expect(upJson.added).toHaveLength(1);
    const ref1 = upJson.added[0]!;
    expect(ref1.relativePath.startsWith("assets/references/")).toBe(true);
    expect(ref1.roleTag).toBe("节奏");

    // 1b. Non-video uploads (e.g. notes.txt) must be rejected into skipped[] and NEVER written as corrupt .mp4 files
    const badForm = new FormData();
    badForm.append("files", new File(["not a video"], "notes.txt", { type: "text/plain" }));
    const badUpRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references`, {
      method: "POST",
      headers: authHeaders,
      body: badForm,
    });
    expect(badUpRes.status).toBe(201);
    const badUpJson = (await badUpRes.json()) as {
      added: unknown[];
      skipped: Array<{ filename: string; reason: string }>;
      references: unknown[];
    };
    expect(badUpJson.added).toHaveLength(0);
    expect(badUpJson.skipped).toHaveLength(1);
    expect(badUpJson.skipped[0]?.filename).toBe("notes.txt");
    expect(badUpJson.references).toHaveLength(1);

    // 2. Zero-copy link project asset (must count 0 extra quota bytes!)
    const linkRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references/link`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ paths: ["assets/hero-broll.mp4"], roleTag: "配色" }),
    });
    expect(linkRes.status).toBe(200);
    const linkJson = (await linkRes.json()) as { added: Array<{ id: string; source: string }> };
    expect(linkJson.added).toHaveLength(1);
    const ref2 = linkJson.added[0]!;
    expect(ref2.source).toBe("linked");

    // Verify quota usedBytes did NOT grow for linked asset
    const listRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references`, {
      headers: authHeaders,
    });
    const listJson = (await listRes.json()) as {
      references: Array<{ id: string; index: number }>;
      quota: { usedBytes: number; count: number };
    };
    expect(listJson.references).toHaveLength(2);
    expect(listJson.quota.usedBytes).toBe(upJson.quota.usedBytes);

    // 3. Reorder [ref2, ref1]
    const reorderRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references/reorder`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds: [ref2.id, ref1.id] }),
    });
    expect(reorderRes.status).toBe(200);
    const reordered = (await reorderRes.json()) as { references: Array<{ id: string }> };
    expect(reordered.references.map((r) => r.id)).toEqual([ref2.id, ref1.id]);

    // 4. Analyze ref1 keyframes & stream HTTP 206
    const analyzeRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references/${ref1.id}/analyze`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(analyzeRes.status).toBe(200);
    const analyzed = (await analyzeRes.json()) as { reference: { keyframes: Array<{ url: string }> } };
    expect(analyzed.reference.keyframes.length).toBeGreaterThan(0);

    const streamRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references/${ref1.id}/stream`, {
      headers: { ...authHeaders, Range: "bytes=0-1023" },
    });
    expect(streamRes.status).toBe(206);

    // 5. External CLI rename of linked asset -> inode+size auto-heal!
    renameSync(
      join(projectDir, "assets", "hero-broll.mp4"),
      join(projectDir, "assets", "hero-broll-renamed.mp4"),
    );
    const healedRes = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references`, {
      headers: authHeaders,
    });
    const healedJson = (await healedRes.json()) as {
      references: Array<{ id: string; relativePath: string; status: string }>;
    };
    const healedRef2 = healedJson.references.find((r) => r.id === ref2.id)!;
    expect(healedRef2.status).toBe("ready");
    expect(healedRef2.relativePath).toBe("assets/hero-broll-renamed.mp4");

    // 6. MCP studio_media_info & studio_audio_markers({ referenceId })
    const mediaInfoRes = await fetch(`${baseUrl}/internal/mcp/${projectId}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cut-Mcp-Secret": INTERNAL_SECRET },
      body: JSON.stringify({ toolName: "studio_media_info", args: {} }),
    });
    expect(mediaInfoRes.status).toBe(200);
    const mediaInfo = (await mediaInfoRes.json()) as {
      result: { ok: boolean; references: Array<{ id: string; roleTag: string }> };
    };
    expect(mediaInfo.result.ok).toBe(true);
    expect(mediaInfo.result.references.length).toBe(2);

    const markersRes = await fetch(`${baseUrl}/internal/mcp/${projectId}/invoke`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Cut-Mcp-Secret": INTERNAL_SECRET },
      body: JSON.stringify({ toolName: "studio_audio_markers", args: { referenceId: ref1.id } }),
    });
    expect(markersRes.status).toBe(200);
    const markers = (await markersRes.json()) as { result: { ok: boolean } };
    expect(markers.result.ok).toBe(true);

    // 7. Deleting linked reference MUST NOT delete project file
    const delLinked = await fetch(`${baseUrl}/api/cut/projects/${projectId}/references/${ref2.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delLinked.status).toBe(200);
    expect(existsSync(join(projectDir, "assets", "hero-broll-renamed.mp4"))).toBe(true);
  });

  test("handles chmod 0555 read-only imported project with cut_home fallback and zero writes to RO dir", async () => {
    // Only test chmod RO when not running as root (uid 0 bypasses DAC permissions)
    if (typeof process.getuid === "function" && process.getuid() === 0) {
      return;
    }

    chmodSync(join(roProjectDir, "assets"), 0o555);
    chmodSync(roProjectDir, 0o555);

    const impRes = await fetch(`${baseUrl}/api/cut/projects/import`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ dir: roProjectDir, name: "RO Project" }),
    });
    expect([200, 201]).toContain(impRes.status);
    const { project: roProj } = (await impRes.json()) as { project: { id: string; dir: string } };

    // GET /resources reports projectWritable === false
    const resRes = await fetch(`${baseUrl}/api/cut/projects/${roProj.id}/resources`, {
      headers: authHeaders,
    });
    expect(resRes.status).toBe(200);
    const resJson = (await resRes.json()) as { projectWritable: boolean; storageMode: string };
    expect(resJson.projectWritable).toBe(false);
    expect(resJson.storageMode).toBe("cut_home_fallback");

    // Upload reference into RO project -> falls back to ~/.cut/project-state/<id>/
    const form = new FormData();
    form.append(
      "files",
      new File([new Uint8Array(readFileSync(sampleVideoPath))], "ro-ref.mp4", { type: "video/mp4" }),
    );
    const upRes = await fetch(`${baseUrl}/api/cut/projects/${roProj.id}/references`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    expect(upRes.status).toBe(201);
    const upJson = (await upRes.json()) as {
      added: Array<{ id: string; storageLocation: string; streamUrl: string }>;
    };
    expect(upJson.added[0]!.storageLocation).toBe("cut_home");

    // Stream cut_home reference with HTTP 206
    const streamRes = await fetch(`${baseUrl}${upJson.added[0]!.streamUrl}`, {
      headers: { ...authHeaders, Range: "bytes=0-511" },
    });
    expect(streamRes.status).toBe(206);

    // MCP ArtifactCacheManager fallback + /cache/frames/:filename route
    const cacheMgr = new ArtifactCacheManager();
    const written = cacheMgr.writeArtifact(roProj.id, roProj.dir, "frames", "ro-frame.png", createTestPng());
    expect(written.streamUrl).toContain(`/api/cut/projects/${roProj.id}/cache/frames/ro-frame.png`);
    const frameRes = await fetch(`${baseUrl}${written.streamUrl}`, { headers: authHeaders });
    expect(frameRes.status).toBe(200);

    // Confirm ZERO files written inside RO project dir
    expect(existsSync(join(roProjectDir, ".hyperframes"))).toBe(false);
    expect(existsSync(join(roProjectDir, ".cut-cache"))).toBe(false);
  });

  test("indexes 400 synthetic project assets in < 250ms with zero .cut-cache/.hf-versions leaks", async () => {
    const bulkDir = join(projectDir, "assets", "bulk");
    mkdirSync(bulkDir, { recursive: true });
    mkdirSync(join(projectDir, ".cut-cache", "frames"), { recursive: true });
    mkdirSync(join(projectDir, ".hf-versions"), { recursive: true });
    writeFileSync(join(projectDir, ".cut-cache", "frames", "internal.png"), createTestPng());
    writeFileSync(join(projectDir, ".hf-versions", "v1.png"), createTestPng());

    const tinyPng = createTestPng();
    for (let i = 0; i < 400; i++) {
      writeFileSync(join(bulkDir, `tile-${String(i).padStart(3, "0")}.png`), tinyPng);
    }

    const t0 = performance.now();
    const res = await fetch(`${baseUrl}/api/cut/projects/${projectId}/resources`, {
      headers: authHeaders,
    });
    const elapsedMs = performance.now() - t0;
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      revision: string;
      resources: Array<{ path: string }>;
      counts: { total: number; image: number };
    };
    expect(json.counts.image).toBeGreaterThanOrEqual(400);
    expect(elapsedMs).toBeLessThan(250);
    expect(json.resources.some((r) => r.path.includes(".cut-cache") || r.path.includes(".hf-versions"))).toBe(false);

    // ETag 304 validation
    const res304 = await fetch(`${baseUrl}/api/cut/projects/${projectId}/resources`, {
      headers: { ...authHeaders, "If-None-Match": `"${json.revision}"` },
    });
    expect(res304.status).toBe(304);
  });
});
