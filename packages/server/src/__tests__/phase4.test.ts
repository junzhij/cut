import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initSchema } from "../db/schema.js";
import { startCutServer, type CutRunningServer } from "../index.js";

const FFMPEG = "/mnt/data/home/junzhi/.local/bin/ffmpeg";
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let workDir: string;
let server: CutRunningServer;
let baseUrl: string;
let authCookie: string;
let sampleVideoPath: string;
let sampleVideoBytes: Buffer;

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), "cut-phase4-test-"));
  sampleVideoPath = join(workDir, "sample-talk.mp4");

  // Generate a tiny real 3-second MP4 with sine wave audio using ffmpeg
  const gen = Bun.spawnSync(
    [
      FFMPEG,
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=#141414:s=320x180:d=3:r=15",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=3",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      sampleVideoPath,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (gen.exitCode !== 0 || !existsSync(sampleVideoPath)) {
    throw new Error(`ffmpeg sample generation failed: ${gen.stderr.toString("utf8")}`);
  }
  sampleVideoBytes = Buffer.from(readFileSync(sampleVideoPath));

  server = await startCutServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "phase4-secret-token",
    dbPath: join(workDir, "cut.db"),
    tokenFilePath: join(workDir, "auth.token"),
    settingsKeyFile: join(workDir, "settings.key"),
    projectsDir: join(workDir, "projects"),
    snapshotsDir: join(workDir, "snapshots"),
    historyRoot: join(workDir, "history"),
    skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
  });
  baseUrl = `http://127.0.0.1:${server.port}`;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "phase4-secret-token" }),
  });
  expect(loginRes.status).toBe(200);
  const rawCookie = loginRes.headers.get("set-cookie") ?? "";
  authCookie = rawCookie.split(";")[0] ?? "";
  expect(authCookie).toContain("cut_session=");
});

afterAll(async () => {
  if (server) await server.stop();
  rmSync(workDir, { recursive: true, force: true });
});

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("Cookie", authCookie);
  return fetch(`${baseUrl}${path}`, { ...init, headers });
}

describe("Phase 4: DB migration, Media Health, Script, Brand Kit & Reference", () => {
  it("migrates a legacy P1-P3 pending_edits table to support script_edit without data loss", () => {
    const legacyDbPath = join(workDir, "legacy.db");
    const db = new Database(legacyDbPath);
    db.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        dir TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL CHECK (source IN ('managed', 'imported')),
        description TEXT DEFAULT '',
        mode TEXT DEFAULT 'blank',
        aspect_ratio TEXT NOT NULL DEFAULT '16:9',
        width INTEGER NOT NULL DEFAULT 1920,
        height INTEGER NOT NULL DEFAULT 1080,
        fps INTEGER NOT NULL DEFAULT 30,
        duration REAL NOT NULL DEFAULT 10,
        skills_linked INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE pending_edits (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        session_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('select', 'draw', 'comment', 'timeline_range')),
        composition_path TEXT NOT NULL,
        time REAL NOT NULL,
        end_time REAL,
        note TEXT NOT NULL DEFAULT '',
        element_json TEXT,
        pin_json TEXT,
        strokes_json TEXT,
        annotation_image_path TEXT,
        annotation_image_url TEXT,
        created_at INTEGER NOT NULL
      );
      INSERT INTO projects (id, name, slug, dir, source, created_at, updated_at)
      VALUES ('p_old', 'Legacy', 'legacy', '/tmp/legacy', 'managed', 1, 1);
      INSERT INTO pending_edits (id, project_id, kind, composition_path, time, note, created_at)
      VALUES ('e_old', 'p_old', 'comment', 'index.html', 2.5, 'keep me', 100);
    `);

    initSchema(db);

    const oldRow = db
      .query<{ id: string; note: string; script_edit_json: string | null }, []>(
        "SELECT id, note, script_edit_json FROM pending_edits WHERE id = 'e_old'",
      )
      .get();
    expect(oldRow?.id).toBe("e_old");
    expect(oldRow?.note).toBe("keep me");
    expect(oldRow?.script_edit_json).toBeNull();

    // Verify new script_edit kind is allowed
    db.query(
      `INSERT INTO pending_edits (id, project_id, kind, composition_path, time, note, script_edit_json, created_at)
       VALUES ('e_new', 'p_old', 'script_edit', 'index.html', 1.0, 'cut filler', '{"action":"cut"}', 200)`,
    ).run();
    const newRow = db
      .query<{ kind: string; script_edit_json: string }, []>(
        "SELECT kind, script_edit_json FROM pending_edits WHERE id = 'e_new'",
      )
      .get();
    expect(newRow?.kind).toBe("script_edit");
    expect(newRow?.script_edit_json).toContain("cut");
    db.close();
  });

  it("reports complete mediaTooling health center on GET /api/settings and POST /api/settings/media-probe", async () => {
    const res = await apiFetch("/api/settings");
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      mediaTooling?: { checkedAt: number; items: Array<{ id: string; status: string; category: string }> };
    };
    expect(data.mediaTooling).toBeDefined();
    const ids = data.mediaTooling!.items.map((i) => i.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "ffmpeg",
        "ffprobe",
        "chromium",
        "git",
        "whisper",
        "parakeet",
        "kokoro_tts",
        "remove_background",
        "openai_whisper",
        "heygen_api",
      ]),
    );
    const ffmpegItem = data.mediaTooling!.items.find((i) => i.id === "ffmpeg");
    expect(ffmpegItem?.status).toBe("ready");

    const refreshRes = await apiFetch("/api/settings/media-probe", { method: "POST" });
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { mediaTooling?: { checkedAt: number } };
    expect(refreshed.mediaTooling!.checkedAt).toBeGreaterThanOrEqual(data.mediaTooling!.checkedAt);
  });

  it("handles media upload, ffprobe, Range streaming, transcript import/fillers/fix/cut/export, and graceful 422 ASR fallback", async () => {
    const createRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phase4 Script Demo",
        mode: "blank",
        brandPresetId: "biennale-yellow",
      }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    // Verify brand preset seeded frame.md
    expect(existsSync(join(project.dir, "frame.md"))).toBe(true);
    expect(readFileSync(join(project.dir, "frame.md"), "utf8")).toContain("#f5c542");

    // Upload MP4 media asset
    const form = new FormData();
    form.append("file", new File([new Uint8Array(sampleVideoBytes)], "talking-head.mp4", { type: "video/mp4" }));
    const uploadRes = await apiFetch(`/api/cut/projects/${project.id}/media-upload`, {
      method: "POST",
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const { asset } = (await uploadRes.json()) as {
      asset: { relativePath: string; duration?: number; width?: number; height?: number; hasAudio?: boolean; streamUrl: string };
    };
    expect(asset.width).toBe(320);
    expect(asset.height).toBe(180);
    expect(asset.hasAudio).toBe(true);
    expect(asset.duration).toBeGreaterThan(2.5);

    // Byte-range 206 streaming test
    const rangeRes = await apiFetch(asset.streamUrl, {
      headers: { Range: "bytes=0-1023" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(rangeRes.headers.get("content-range")).toMatch(/^bytes 0-1023\/\d+$/);
    const rangeBytes = await rangeRes.arrayBuffer();
    expect(rangeBytes.byteLength).toBe(1024);

    // Path traversal & symlink escape blocked
    const traversalRes = await apiFetch(
      `/api/cut/projects/${project.id}/media-stream/..%2F..%2Fetc%2Fpasswd`,
    );
    expect([400, 403, 404]).toContain(traversalRes.status);

    const outsideSecret = join(workDir, "outside.txt");
    writeFileSync(outsideSecret, "TOP_SECRET", "utf8");
    mkdirSync(join(project.dir, "assets"), { recursive: true });
    symlinkSync(outsideSecret, join(project.dir, "assets", "escape.mp4"));
    const symRes = await apiFetch(
      `/api/cut/projects/${project.id}/media-stream/assets/escape.mp4`,
    );
    expect(symRes.status).toBe(403);

    // Transcribe gracefully returns 422 ASR_UNAVAILABLE on host with no local ASR / OpenAI key
    const asrRes = await apiFetch(`/api/cut/projects/${project.id}/transcript/transcribe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetPath: asset.relativePath, engine: "auto" }),
    });
    expect(asrRes.status).toBe(422);
    const asrBody = (await asrRes.json()) as { code: string; installCommand?: string };
    expect(asrBody.code).toBe("ASR_UNAVAILABLE");
    expect(asrBody.installCommand).toBeTruthy();

    // Import plain text transcript with fillers and repeats
    const importRes = await apiFetch(`/api/cut/projects/${project.id}/transcript/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "text",
        sourceAsset: asset.relativePath,
        content: "Hello um welcome to the the studio demo.",
      }),
    });
    expect(importRes.status).toBe(200);
    const imported = (await importRes.json()) as {
      exists: boolean;
      words: Array<{ id: string; text: string; start: number; end: number }>;
      fillerSuggestions: Array<{ reason: string; wordIds: string[]; label: string }>;
    };
    expect(imported.exists).toBe(true);
    expect(imported.words.length).toBeGreaterThanOrEqual(8);
    expect(imported.fillerSuggestions.some((s) => s.reason === "filler")).toBe(true);
    expect(imported.fillerSuggestions.some((s) => s.reason === "repeat")).toBe(true);

    // Fix a word and cut filler
    const umWord = imported.words.find((w) => w.text.toLowerCase() === "um")!;
    const demoWord = imported.words.find((w) => w.text.toLowerCase().includes("demo"))!;
    const patchRes = await apiFetch(`/api/cut/projects/${project.id}/transcript`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cutWordIds: [umWord.id],
        wordFixes: [{ wordId: demoWord.id, text: "film." }],
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      cutWordIds: string[];
      words: Array<{ id: string; text: string; cut?: boolean; correctedFrom?: string }>;
    };
    expect(patched.cutWordIds).toEqual([umWord.id]);
    expect(patched.words.find((w) => w.id === demoWord.id)?.text).toBe("film.");
    expect(patched.words.find((w) => w.id === demoWord.id)?.correctedFrom).toBe(demoWord.text);

    // Export SRT excluding cut words
    const srtRes = await apiFetch(
      `/api/cut/projects/${project.id}/transcript/export?format=srt&excludeCut=true`,
    );
    expect(srtRes.status).toBe(200);
    const srtText = await srtRes.text();
    expect(srtText).toContain("-->");
    expect(srtText).not.toMatch(/\bum\b/i);
    expect(srtText).toContain("film.");

    // Export VTT
    const vttRes = await apiFetch(
      `/api/cut/projects/${project.id}/transcript/export?format=vtt&excludeCut=true`,
    );
    expect(vttRes.status).toBe(200);
    expect(await vttRes.text()).toMatch(/^WEBVTT/);

    // Import SRT format round-trip
    const srtImportRes = await apiFetch(`/api/cut/projects/${project.id}/transcript/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "srt",
        sourceAsset: asset.relativePath,
        content: srtText,
      }),
    });
    expect(srtImportRes.status).toBe(200);
    const srtImported = (await srtImportRes.json()) as { words: Array<{ text: string }> };
    expect(srtImported.words.some((w) => w.text.includes("film"))).toBe(true);
  });

  it("persists Brand Kit edits, logo uploads, reference keyframes, and Sandbox script_edit + Undo Turn", async () => {
    const createRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Phase4 Brand & Ref", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };
    const originalIndexHtml = readFileSync(join(project.dir, "index.html"), "utf8");

    // Upload Brand Kit logo PNG
    const logoBytes = Buffer.from(SAMPLE_PNG_BASE64, "base64");
    const logoForm = new FormData();
    logoForm.append("file", new File([logoBytes], "brand-mark.png", { type: "image/png" }));
    logoForm.append("role", "logo");
    const logoRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/assets`, {
      method: "POST",
      body: logoForm,
    });
    expect(logoRes.status).toBe(201);
    const logoData = (await logoRes.json()) as {
      asset: { relativePath: string };
      brandKit: { logoPath: string | null };
    };
    expect(logoData.brandKit.logoPath).toBe(logoData.asset.relativePath);

    // Reject path traversal filename
    const badLogoForm = new FormData();
    badLogoForm.append("file", new File([logoBytes], "../evil.png", { type: "image/png" }));
    badLogoForm.append("role", "logo");
    const badLogoRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/assets`, {
      method: "POST",
      body: badLogoForm,
    });
    expect(badLogoRes.status).toBe(400);

    // Save custom Electric Cobalt palette
    const saveKitRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Phase4 Brand & Ref",
        tagline: "Cobalt test system",
        colors: [
          { id: "bg", name: "Midnight", role: "background", hex: "#091021" },
          { id: "sf", name: "Slate", role: "surface", hex: "#111b33" },
          { id: "tx", name: "Ice", role: "text", hex: "#f1f5ff" },
          { id: "ac", name: "Cobalt", role: "accent", hex: "#3b82f6" },
        ],
        typography: {
          displayFont: "Inter",
          bodyFont: "Inter",
          monoFont: "IBM Plex Mono",
          headlineWeight: "700",
          letterSpacing: "-0.03em",
        },
        motion: { pacing: "snappy", defaultEase: "power4.out", notes: "Crisp kinetic moves" },
        logoPath: logoData.asset.relativePath,
        rules: ["Use Cobalt only for primary accents."],
      }),
    });
    expect(saveKitRes.status).toBe(200);
    const frameMd = readFileSync(join(project.dir, "frame.md"), "utf8");
    expect(frameMd).toContain("#3b82f6");
    expect(frameMd).toContain("#091021");

    // Upload Reference Video & analyze keyframes via ffmpeg
    const refForm = new FormData();
    refForm.append("file", new File([new Uint8Array(sampleVideoBytes)], "ref.mp4", { type: "video/mp4" }));
    const refUploadRes = await apiFetch(`/api/cut/projects/${project.id}/reference`, {
      method: "POST",
      body: refForm,
    });
    expect(refUploadRes.status).toBe(201);

    const analyzeRes = await apiFetch(`/api/cut/projects/${project.id}/reference/analyze`, {
      method: "POST",
    });
    expect(analyzeRes.status).toBe(200);
    const analysis = (await analyzeRes.json()) as {
      exists: boolean;
      width?: number;
      keyframes: Array<{ time: number; url: string }>;
    };
    expect(analysis.exists).toBe(true);
    expect(analysis.width).toBe(320);
    expect(analysis.keyframes.length).toBeGreaterThanOrEqual(4);
    const kfFetch = await apiFetch(analysis.keyframes[0]!.url);
    expect(kfFetch.status).toBe(200);
    expect(kfFetch.headers.get("content-type")).toContain("image/jpeg");

    // Stage script_edit Pending Edit + create session + apply Brand Kit & Script Cut via Sandbox
    const editRes = await apiFetch(`/api/projects/${project.id}/pending-edits`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "script_edit",
        time: 0.4,
        endTime: 1.1,
        note: "Cut um filler phrase",
        scriptEdit: {
          action: "cut",
          wordIds: ["w1"],
          textSnippet: "um",
        },
      }),
    });
    expect(editRes.status).toBe(201);
    const { edit } = (await editRes.json()) as { edit: { id: string } };

    const sessRes = await apiFetch(`/api/projects/${project.id}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId: "sandbox" }),
    });
    const { session } = (await sessRes.json()) as { session: { id: string } };

    const msgRes = await apiFetch(`/api/sessions/${session.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Apply our #brand-kit from frame.md and execute pending script cut.",
        mode: "send",
        pendingEditIds: [edit.id],
        mentions: [{ id: "bk", trigger: "@", kind: "brand_kit", label: "Brand Kit", value: "frame.md" }],
      }),
    });
    expect(msgRes.status).toBe(200);
    const msgBody = (await msgRes.json()) as { turn?: { id: string }; turnId?: string };
    const turnId = msgBody.turn?.id ?? msgBody.turnId ?? "";
    expect(turnId).toBeTruthy();

    // Poll until completed
    let status = "running";
    for (let i = 0; i < 60 && status === "running"; i++) {
      await Bun.sleep(100);
      const histRes = await apiFetch(`/api/sessions/${session.id}/history`);
      const hist = (await histRes.json()) as { turns: Array<{ id: string; status: string }> };
      status = hist.turns.find((t) => t.id === turnId)?.status ?? "running";
    }
    expect(status).toBe("completed");

    const updatedHtml = readFileSync(join(project.dir, "index.html"), "utf8");
    expect(updatedHtml).toContain("#3b82f6");
    expect(updatedHtml).toContain("#091021");
    expect(updatedHtml).toContain('data-cut-ranges="0.40-1.10"');

    // Undo Turn restores original index.html byte-for-byte
    const undoRes = await apiFetch(`/api/sessions/${session.id}/turns/${turnId}/undo`, {
      method: "POST",
    });
    expect(undoRes.status).toBe(200);
    const restoredHtml = readFileSync(join(project.dir, "index.html"), "utf8");
    expect(restoredHtml).toBe(originalIndexHtml);
  });
});
