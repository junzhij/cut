import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BrandKitDocument,
  GlobalBrandKitRecord,
  ProjectBrandKitResponse,
} from "@cut/shared";
import { startCutServer, type CutRunningServer } from "../index.js";
import { getBoundProjectBrandKitPointer } from "../media/index.js";

const SAMPLE_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
// Minimal WOFF2 signature bytes for upload/copy/streaming/MIME tests
const SAMPLE_WOFF2_BYTES = Buffer.from("wOF2\x00\x01\x00\x00test-brand-font-payload", "binary");
const SAMPLE_TTF_BYTES = Buffer.from("\x00\x01\x00\x00test-ttf-font-payload", "binary");

let workDir: string;
let brandKitsDir: string;
let server: CutRunningServer;
let baseUrl: string;
let authCookie: string;

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), "cut-brand-decoupling-"));
  brandKitsDir = join(workDir, "brand-kits");

  server = await startCutServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "brand-decouple-secret",
    dbPath: join(workDir, "cut.db"),
    tokenFilePath: join(workDir, "auth.token"),
    settingsKeyFile: join(workDir, "settings.key"),
    projectsDir: join(workDir, "projects"),
    snapshotsDir: join(workDir, "snapshots"),
    brandKitsDir,
    historyRoot: join(workDir, "history"),
    skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
  });
  baseUrl = `http://127.0.0.1:${server.port}`;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: "brand-decouple-secret" }),
  });
  expect(loginRes.status).toBe(200);
  authCookie = (loginRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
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

describe("Decoupled Global Brand Kit Library, Materialization, Drift/Sync, ShadowGit Detach & Prompt Linkage", () => {
  it("Decision 1 & 3: creates projects UNBOUND by default (no frame.md, zero Agent pointer)", async () => {
    const createRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Free Creation Film", mode: "blank" }),
    });
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    // Must NOT materialize frame.md when no brand is selected
    expect(existsSync(join(project.dir, "frame.md"))).toBe(false);
    expect(getBoundProjectBrandKitPointer(project.dir)).toBeNull();

    const stateRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`);
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as ProjectBrandKitResponse;
    expect(state.bound).toBe(false);
    expect(state.brandKit).toBeNull();
    expect(state.syncStatus).toBe("unbound");
    expect(state.globalBrandKit).toBeNull();

    // Importing an unbound project into Global Brand Library must fail cleanly with 400
    const badImport = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "project", projectId: project.id }),
    });
    expect(badImport.status).toBe(400);
  });

  it("Decision 1, 5 & 6: manages global Brand Kits (blank, preset fork, logo + custom fonts), materializes onto project with @font-face & Agent pointer", async () => {
    // 1. Create blank neutral Brand Kit in global library
    const blankRes = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "blank", name: "Acme Motion", locale: "en" }),
    });
    expect(blankRes.status).toBe(201);
    const { brandKit: acmeV1 } = (await blankRes.json()) as { brandKit: GlobalBrandKitRecord };
    expect(acmeV1.version).toBe(1);
    expect(acmeV1.name).toBe("Acme Motion");
    expect(existsSync(join(brandKitsDir, acmeV1.id, "brand-kit.json"))).toBe(true);

    // 2. Upload Logo & Custom Font (.woff2) into global kit -> bumps version & streams with proper MIME
    const logoForm = new FormData();
    logoForm.append("file", new File([SAMPLE_PNG_BYTES], "acme-mark.png", { type: "image/png" }));
    logoForm.append("role", "logo");
    const logoUp = await apiFetch(`/api/brand-kits/${acmeV1.id}/assets`, {
      method: "POST",
      body: logoForm,
    });
    expect(logoUp.status).toBe(201);
    const logoPayload = (await logoUp.json()) as {
      asset: { name: string; relativePath: string; url: string };
      brandKit: GlobalBrandKitRecord;
    };
    expect(logoPayload.brandKit.version).toBe(2);
    expect(logoPayload.brandKit.logoPath).toBe(logoPayload.asset.relativePath);

    const fontForm = new FormData();
    fontForm.append(
      "file",
      new File([SAMPLE_WOFF2_BYTES], "AcmeDisplay-Bold.woff2", { type: "font/woff2" }),
    );
    fontForm.append("role", "font");
    const fontUp = await apiFetch(`/api/brand-kits/${acmeV1.id}/assets`, {
      method: "POST",
      body: fontForm,
    });
    expect(fontUp.status).toBe(201);
    const fontPayload = (await fontUp.json()) as {
      asset: { name: string; kind: string; fontFamily?: string; url: string };
      brandKit: GlobalBrandKitRecord;
    };
    expect(fontPayload.brandKit.version).toBe(3);
    expect(fontPayload.asset.kind).toBe("font");
    expect(fontPayload.asset.fontFamily).toBe("AcmeDisplay Bold");
    expect(fontPayload.brandKit.rawMarkdown).toContain("@font-face {");
    expect(fontPayload.brandKit.rawMarkdown).toContain("assets/brand-kit/AcmeDisplay-Bold.woff2");

    // Stream font from global endpoint with font/woff2 MIME
    const fontStream = await apiFetch(fontPayload.asset.url);
    expect(fontStream.status).toBe(200);
    expect(fontStream.headers.get("content-type")).toBe("font/woff2");

    // Reject path traversal & unsupported extensions on global kit assets
    const badFontForm = new FormData();
    badFontForm.append("file", new File([Buffer.from("x")], "evil.exe", { type: "application/octet-stream" }));
    badFontForm.append("role", "font");
    const badExtRes = await apiFetch(`/api/brand-kits/${acmeV1.id}/assets`, {
      method: "POST",
      body: badFontForm,
    });
    expect(badExtRes.status).toBe(400);

    const traversalGet = await apiFetch(`/api/brand-kits/..%2Fetc/assets/passwd`);
    expect([400, 403, 404]).toContain(traversalGet.status);

    // 3. Fork from official preset
    const forkRes = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "preset",
        presetId: "biennale-yellow",
        name: "Biennale House",
      }),
    });
    expect(forkRes.status).toBe(201);
    const { brandKit: forked } = (await forkRes.json()) as { brandKit: GlobalBrandKitRecord };
    expect(forked.colors.some((c) => c.hex === "#f5c542")).toBe(true);

    // 4. Create project bound directly to Acme Motion via brandKitId -> materializes frame.md + Logo + Font!
    const createBoundRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Acme Product Launch",
        mode: "blank",
        brandKitId: acmeV1.id,
      }),
    });
    expect(createBoundRes.status).toBe(201);
    const { project } = (await createBoundRes.json()) as { project: { id: string; dir: string } };

    expect(existsSync(join(project.dir, "frame.md"))).toBe(true);
    expect(existsSync(join(project.dir, "assets", "brand-kit", logoPayload.asset.name))).toBe(true);
    expect(existsSync(join(project.dir, "assets", "brand-kit", "AcmeDisplay-Bold.woff2"))).toBe(true);

    const frameMd = readFileSync(join(project.dir, "frame.md"), "utf8");
    expect(frameMd).toContain("@font-face {");
    expect(frameMd).toContain('src: url("assets/brand-kit/AcmeDisplay-Bold.woff2") format("woff2");');
    expect(frameMd).toContain(logoPayload.asset.relativePath);

    // Decision 6: bound project returns lightweight pointer
    expect(getBoundProjectBrandKitPointer(project.dir)).toEqual({
      name: "Acme Motion",
      filePath: "frame.md",
    });

    // Verify syncStatus is "synced" at v3
    const stateRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`);
    const state = (await stateRes.json()) as ProjectBrandKitResponse;
    expect(state.bound).toBe(true);
    expect(state.syncStatus).toBe("synced");
    expect(state.brandKit?.sourceBrandKitId).toBe(acmeV1.id);
    expect(state.brandKit?.sourceVersion).toBe(3);
    expect(state.globalBrandKit?.version).toBe(3);

    // 5. Drift Detection: update global kit (v3 -> v4) -> project detects update_available!
    const updateGlobalRes = await apiFetch(`/api/brand-kits/${acmeV1.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Acme Motion Studio",
        tagline: "Refined v4 identity",
        colors: acmeV1.colors.map((c) =>
          c.role === "accent" ? { ...c, hex: "#ec4899" } : c,
        ),
        typography: { ...acmeV1.typography, displayFont: "AcmeDisplay Bold" },
        motion: acmeV1.motion,
        logoPath: logoPayload.asset.relativePath,
        rules: ["Always pair magenta accents with charcoal grounds."],
      }),
    });
    expect(updateGlobalRes.status).toBe(200);
    const { brandKit: acmeV4 } = (await updateGlobalRes.json()) as { brandKit: GlobalBrandKitRecord };
    expect(acmeV4.version).toBe(4);

    const driftedRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`);
    const drifted = (await driftedRes.json()) as ProjectBrandKitResponse;
    expect(drifted.syncStatus).toBe("update_available");
    expect(drifted.brandKit?.sourceVersion).toBe(3);
    expect(drifted.globalBrandKit?.version).toBe(4);

    // 6. One-click Pull Sync -> updates project frame.md to v4 & syncStatus becomes "synced"
    const pullRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/pull`, {
      method: "POST",
    });
    expect(pullRes.status).toBe(200);
    const pulled = (await pullRes.json()) as ProjectBrandKitResponse;
    expect(pulled.syncStatus).toBe("synced");
    expect(pulled.brandKit?.sourceVersion).toBe(4);
    expect(pulled.brandKit?.name).toBe("Acme Motion Studio");
    expect(readFileSync(join(project.dir, "frame.md"), "utf8")).toContain("#ec4899");

    // 7. In-project edit ("Save Project Only") -> local_modified/diverged, global stays v4
    const saveLocalRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Acme Campaign Variant",
        tagline: "Campaign specific override",
        colors: pulled.brandKit!.colors.map((c) =>
          c.role === "accent" ? { ...c, hex: "#f59e0b" } : c,
        ),
        typography: pulled.brandKit!.typography,
        motion: pulled.brandKit!.motion,
        logoPath: pulled.brandKit!.logoPath,
        rules: ["Campaign amber highlight"],
      }),
    });
    expect(saveLocalRes.status).toBe(200);
    const savedLocal = (await saveLocalRes.json()) as ProjectBrandKitResponse;
    expect(savedLocal.syncStatus).toBe("diverged");
    expect(savedLocal.brandKit?.localModified).toBe(true);

    const checkGlobalStillV4 = await apiFetch(`/api/brand-kits/${acmeV1.id}`);
    const gStillV4 = (await checkGlobalStillV4.json()) as { brandKit: GlobalBrandKitRecord };
    expect(gStillV4.brandKit.version).toBe(4);
    expect(gStillV4.brandKit.colors.find((c) => c.role === "accent")?.hex).toBe("#ec4899");

    // Upload a new .ttf font directly inside project -> immediately written into frame.md
    const projFontForm = new FormData();
    projFontForm.append("file", new File([SAMPLE_TTF_BYTES], "CampaignMono.ttf", { type: "font/ttf" }));
    projFontForm.append("role", "font");
    const projFontRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/assets`, {
      method: "POST",
      body: projFontForm,
    });
    expect(projFontRes.status).toBe(201);
    expect(readFileSync(join(project.dir, "frame.md"), "utf8")).toContain(
      'src: url("assets/brand-kit/CampaignMono.ttf") format("truetype");',
    );

    // 8. Push back ("Sync update to global library") -> global kit bumps to v5 WITH CampaignMono.ttf!
    const pushUpdateRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "update_source" }),
    });
    expect(pushUpdateRes.status).toBe(200);
    const pushedUpdate = (await pushUpdateRes.json()) as ProjectBrandKitResponse & {
      savedGlobalKit: GlobalBrandKitRecord;
    };
    expect(pushedUpdate.savedGlobalKit.version).toBe(5);
    expect(pushedUpdate.savedGlobalKit.assets.some((a) => a.name === "CampaignMono.ttf")).toBe(true);
    expect(pushedUpdate.syncStatus).toBe("synced");
    expect(pushedUpdate.brandKit?.sourceVersion).toBe(5);

    // 9. Push "Save as New Brand" -> creates fresh v1 global kit & re-links project to it
    const pushNewRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "save_as_new", newName: "Acme Amber Edition" }),
    });
    expect(pushNewRes.status).toBe(201);
    const pushedNew = (await pushNewRes.json()) as ProjectBrandKitResponse & {
      savedGlobalKit: GlobalBrandKitRecord;
    };
    expect(pushedNew.savedGlobalKit.id).not.toBe(acmeV1.id);
    expect(pushedNew.savedGlobalKit.name).toBe("Acme Amber Edition");
    expect(pushedNew.savedGlobalKit.version).toBe(1);
    expect(pushedNew.brandKit?.sourceBrandKitId).toBe(pushedNew.savedGlobalKit.id);
    expect(pushedNew.syncStatus).toBe("synced");

    // 10. Import from Project starting point (#3) into global library
    const importProjRes = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "project",
        projectId: project.id,
        name: "Imported From Launch",
      }),
    });
    expect(importProjRes.status).toBe(201);
    const { brandKit: importedFromProj } = (await importProjRes.json()) as {
      brandKit: GlobalBrandKitRecord;
    };
    expect(importedFromProj.name).toBe("Imported From Launch");
    expect(importedFromProj.assets.some((a) => a.name === "CampaignMono.ttf")).toBe(true);

    // 11. Decision 4: Detach removes frame.md & captures ShadowGit snapshot; concurrent index.html edits survive Undo Detach!
    const detachRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`, {
      method: "DELETE",
    });
    expect(detachRes.status).toBe(200);
    const detached = (await detachRes.json()) as ProjectBrandKitResponse & { ok: boolean };
    expect(detached.ok).toBe(true);
    expect(detached.bound).toBe(false);
    expect(detached.syncStatus).toBe("unbound");
    expect(detached.undoSnapshotOid).toMatch(/^[0-9a-f]{40}$/i);
    expect(existsSync(join(project.dir, "frame.md"))).toBe(false);
    expect(getBoundProjectBrandKitPointer(project.dir)).toBeNull();

    // Edit index.html AFTER detaching to verify selective ShadowGit restore doesn't clobber index.html
    const indexPath = join(project.dir, "index.html");
    const markerHtml = readFileSync(indexPath, "utf8") + "\n<!-- concurrent-edit-preserved -->";
    writeFileSync(indexPath, markerHtml, "utf8");

    // Restore via ShadowGit Undo Detach
    const restoreRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotOid: detached.undoSnapshotOid }),
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as ProjectBrandKitResponse;
    expect(restored.bound).toBe(true);
    expect(restored.brandKit?.name).toBe("Acme Amber Edition");
    expect(restored.brandKit?.sourceBrandKitId).toBe(pushedNew.savedGlobalKit.id);
    expect(existsSync(join(project.dir, "frame.md"))).toBe(true);
    // Concurrent index.html edit is 100% preserved!
    expect(readFileSync(indexPath, "utf8")).toContain("<!-- concurrent-edit-preserved -->");

    // 12. Deleting the global source kit leaves project self-contained with syncStatus = "source_deleted"
    const delGlobal = await apiFetch(`/api/brand-kits/${pushedNew.savedGlobalKit.id}`, {
      method: "DELETE",
    });
    expect(delGlobal.status).toBe(200);

    const afterDelStateRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`);
    const afterDelState = (await afterDelStateRes.json()) as ProjectBrandKitResponse;
    expect(afterDelState.bound).toBe(true);
    expect(afterDelState.syncStatus).toBe("source_deleted");
    expect(afterDelState.brandKit?.name).toBe("Acme Amber Edition");
    expect(existsSync(join(project.dir, "frame.md"))).toBe(true);
  });

  it("Decision 4: supports mounting official preset & blank custom kit onto an unbound project, plus asset deletion", async () => {
    const createRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mount Test", mode: "blank" }),
    });
    const { project } = (await createRes.json()) as { project: { id: string; dir: string } };

    // Mount blank custom
    const mountBlankRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/mount`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "blank", locale: "zh-CN" }),
    });
    expect(mountBlankRes.status).toBe(200);
    const blankState = (await mountBlankRes.json()) as ProjectBrandKitResponse;
    expect(blankState.bound).toBe(true);
    expect(blankState.syncStatus).toBe("local_only");

    // Upload and delete project font asset
    const fontForm = new FormData();
    fontForm.append("file", new File([SAMPLE_WOFF2_BYTES], "TempFont.woff2", { type: "font/woff2" }));
    fontForm.append("role", "font");
    const upRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/assets`, {
      method: "POST",
      body: fontForm,
    });
    expect(upRes.status).toBe(201);
    const upData = (await upRes.json()) as { brandKit: BrandKitDocument };
    expect(upData.brandKit.assets.some((a) => a.name === "TempFont.woff2")).toBe(true);

    const delAssetRes = await apiFetch(
      `/api/cut/projects/${project.id}/brand-kit/assets/TempFont.woff2`,
      { method: "DELETE" },
    );
    expect(delAssetRes.status).toBe(200);
    const afterDelAsset = (await delAssetRes.json()) as ProjectBrandKitResponse;
    expect(afterDelAsset.brandKit?.assets.some((a) => a.name === "TempFont.woff2")).toBe(false);
    expect(readFileSync(join(project.dir, "frame.md"), "utf8")).not.toContain("TempFont.woff2");
  });

  it("reconciles direct hand/Agent edits to frame.md while preserving sourceBrandKitId & version", async () => {
    const kitRes = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "blank", name: "HandEdit Brand", locale: "en" }),
    });
    const { brandKit: kit } = (await kitRes.json()) as { brandKit: GlobalBrandKitRecord };

    const projRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Agent Edit Film", mode: "blank", brandKitId: kit.id }),
    });
    const { project } = (await projRes.json()) as { project: { id: string; dir: string } };

    // Simulate Coding Agent or user directly editing visible markdown in frame.md without touching hidden meta JSON
    const fPath = join(project.dir, "frame.md");
    const original = readFileSync(fPath, "utf8");
    const edited = original
      .replace("# HandEdit Brand — frame.md", "# Agent Refined Brand — frame.md")
      .replace("`#3b82f6`", "`#ef4444`")
      .replace("| Display Font | `Inter` |", "| Display Font | `Space Grotesk` |")
      .replace(
        "- Keep compositions crisp, flat, and deterministic.",
        "- Enforce 16px safe broadcast margins.",
      );
    writeFileSync(fPath, edited, "utf8");

    // Pointer immediately reflects the hand-edited heading
    expect(getBoundProjectBrandKitPointer(project.dir)).toEqual({
      name: "Agent Refined Brand",
      filePath: "frame.md",
    });

    // API reconciles hand-edits AND preserves global link + marks localModified/diverged
    const stateRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`);
    const state = (await stateRes.json()) as ProjectBrandKitResponse;
    expect(state.bound).toBe(true);
    expect(state.syncStatus).toBe("diverged");
    expect(state.brandKit?.name).toBe("Agent Refined Brand");
    expect(state.brandKit?.colors.find((c) => c.role === "accent")?.hex).toBe("#ef4444");
    expect(state.brandKit?.typography.displayFont).toBe("Space Grotesk");
    expect(state.brandKit?.rules).toEqual(["Enforce 16px safe broadcast margins."]);
    expect(state.brandKit?.sourceBrandKitId).toBe(kit.id);
    expect(state.brandKit?.sourceVersion).toBe(1);
    expect(state.brandKit?.localModified).toBe(true);
  });

  it("preserves non-ASCII CJK font filenames without collision, cleans replaced logos, clears stale assets on blank mount, restores exact assets on Undo Pull, and avoids orphan dirs on invalid brandKitId", async () => {
    // 1. Invalid brandKitId on project creation must fail cleanly WITHOUT creating an orphan project directory
    const projectsRoot = join(workDir, "projects");
    const dirsBefore = existsSync(projectsRoot) ? readdirSync(projectsRoot) : [];
    const badCreate = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Should Not Exist",
        mode: "blank",
        brandKitId: "bk_nonexistent_999",
      }),
    });
    expect(badCreate.status).toBe(400);
    const dirsAfter = existsSync(projectsRoot) ? readdirSync(projectsRoot) : [];
    expect(dirsAfter).toEqual(dirsBefore);

    // 2. Create Chinese blank kit -> localized color names + non-colliding CJK fonts + logo replace cleanup
    const zhKitRes = await apiFetch("/api/brand-kits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "blank", name: "中文品牌", locale: "zh-CN" }),
    });
    expect(zhKitRes.status).toBe(201);
    const { brandKit: zhKit } = (await zhKitRes.json()) as { brandKit: GlobalBrandKitRecord };
    expect(zhKit.colors.map((c) => c.name)).toContain("主底色");
    expect(zhKit.colors.map((c) => c.name)).toContain("强调色");

    const font1Form = new FormData();
    font1Form.append("file", new File([SAMPLE_WOFF2_BYTES], "思源黑体.woff2", { type: "font/woff2" }));
    font1Form.append("role", "font");
    const f1Res = await apiFetch(`/api/brand-kits/${zhKit.id}/assets`, { method: "POST", body: font1Form });
    expect(f1Res.status).toBe(201);
    const f1Data = (await f1Res.json()) as { asset: { name: string; fontFamily?: string; url: string } };
    expect(f1Data.asset.name).toBe("思源黑体.woff2");
    expect(f1Data.asset.fontFamily).toBe("思源黑体");
    expect(f1Data.asset.url).toContain("?v=");

    const font2Form = new FormData();
    font2Form.append("file", new File([SAMPLE_TTF_BYTES], "站酷快乐体.ttf", { type: "font/ttf" }));
    font2Form.append("role", "font");
    const f2Res = await apiFetch(`/api/brand-kits/${zhKit.id}/assets`, { method: "POST", body: font2Form });
    expect(f2Res.status).toBe(201);
    const f2Data = (await f2Res.json()) as { brandKit: GlobalBrandKitRecord };
    // Both Chinese fonts coexist without colliding!
    expect(f2Data.brandKit.assets.filter((a) => a.kind === "font").map((a) => a.name).sort()).toEqual([
      "思源黑体.woff2",
      "站酷快乐体.ttf",
    ]);

    // Stream Chinese font with no-cache header
    const streamRes = await apiFetch(f1Data.asset.url);
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toBe("font/woff2");
    expect(streamRes.headers.get("cache-control")).toBe("no-cache");

    // Replacing Logo with a different filename cleans up the previous primary logo file
    const logo1Form = new FormData();
    logo1Form.append("file", new File([SAMPLE_PNG_BYTES], "first-mark.png", { type: "image/png" }));
    logo1Form.append("role", "logo");
    const l1 = await apiFetch(`/api/brand-kits/${zhKit.id}/assets`, { method: "POST", body: logo1Form });
    expect(l1.status).toBe(201);
    const logo2Form = new FormData();
    logo2Form.append("file", new File([SAMPLE_PNG_BYTES], "second-mark.png", { type: "image/png" }));
    logo2Form.append("role", "logo");
    const l2 = await apiFetch(`/api/brand-kits/${zhKit.id}/assets`, { method: "POST", body: logo2Form });
    expect(l2.status).toBe(201);
    const l2Data = (await l2.json()) as { brandKit: GlobalBrandKitRecord };
    const logoNames = l2Data.brandKit.assets.filter((a) => a.kind === "logo").map((a) => a.name);
    expect(logoNames).toEqual(["logo-second-mark.png"]);

    // 3. Mount onto project -> swap font in global -> Pull -> Undo Pull must REMOVE newly added font!
    const projRes = await apiFetch("/api/cut/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Undo Pull Exactness", mode: "blank", brandKitId: zhKit.id }),
    });
    const { project } = (await projRes.json()) as { project: { id: string; dir: string } };
    expect(existsSync(join(project.dir, "assets", "brand-kit", "思源黑体.woff2"))).toBe(true);

    // Global removes 思源黑体.woff2 and adds NewGlobalFont.woff2
    const delGlobalFont = await apiFetch(
      `/api/brand-kits/${zhKit.id}/assets/${encodeURIComponent("思源黑体.woff2")}`,
      { method: "DELETE" },
    );
    expect(delGlobalFont.status).toBe(200);
    const f3Form = new FormData();
    f3Form.append("file", new File([SAMPLE_WOFF2_BYTES], "NewGlobalFont.woff2", { type: "font/woff2" }));
    f3Form.append("role", "font");
    const f3Res = await apiFetch(`/api/brand-kits/${zhKit.id}/assets`, { method: "POST", body: f3Form });
    expect(f3Res.status).toBe(201);

    // Pull into project -> NewGlobalFont.woff2 appears, 思源黑体.woff2 disappears
    const pullRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/pull`, { method: "POST" });
    expect(pullRes.status).toBe(200);
    const pulled = (await pullRes.json()) as ProjectBrandKitResponse;
    expect(pulled.undoSnapshotOid).toMatch(/^[0-9a-f]{40}$/i);
    expect(existsSync(join(project.dir, "assets", "brand-kit", "NewGlobalFont.woff2"))).toBe(true);
    expect(existsSync(join(project.dir, "assets", "brand-kit", "思源黑体.woff2"))).toBe(false);

    // Undo Pull via ShadowGit restore -> 思源黑体.woff2 returns AND NewGlobalFont.woff2 is removed!
    const undoPullRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotOid: pulled.undoSnapshotOid }),
    });
    expect(undoPullRes.status).toBe(200);
    expect(existsSync(join(project.dir, "assets", "brand-kit", "思源黑体.woff2"))).toBe(true);
    expect(existsSync(join(project.dir, "assets", "brand-kit", "NewGlobalFont.woff2"))).toBe(false);

    // 4. Detach -> then Mount fresh Blank custom brand -> must NOT inherit old logo or fonts!
    const detachRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit`, { method: "DELETE" });
    expect(detachRes.status).toBe(200);
    const freshBlankRes = await apiFetch(`/api/cut/projects/${project.id}/brand-kit/mount`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "blank", locale: "zh-CN" }),
    });
    expect(freshBlankRes.status).toBe(200);
    const freshBlank = (await freshBlankRes.json()) as ProjectBrandKitResponse;
    expect(freshBlank.bound).toBe(true);
    expect(freshBlank.brandKit?.logoPath).toBeNull();
    expect(freshBlank.brandKit?.assets).toEqual([]);
    expect(freshBlank.brandKit?.colors.map((c) => c.name)).toContain("主底色");
    expect(readFileSync(join(project.dir, "frame.md"), "utf8")).not.toContain("@font-face");
  });
});
