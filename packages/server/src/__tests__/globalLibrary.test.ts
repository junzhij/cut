import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  buildAcpMcpServers,
  buildAgentPrompt,
  buildClaudeArgs,
  buildCodexExecArgs,
  isCutLibraryMcpToolCall,
  isCutLibraryReadOnlyMcpToolCall,
  readCutMcpEntries,
} from "@cut/agent-bridge";
import {
  createHttpToolInvoker,
  createHttpToolLister,
  createMcpStudioServer,
  MCP_LIBRARY_SERVER_INFO,
  parseMcpScope,
} from "@cut/mcp-studio";
import {
  APP_TOOL_NAMES,
  LIBRARY_TOOL_NAMES,
  STUDIO_TOOL_NAMES,
  type LibraryBatchImportResult,
} from "@cut/shared";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCutApp, type CutAppHandle } from "../app.js";
import { syncLibraryMediaManifest } from "../media/index.js";
import { syncAgentGuide } from "../projects/agentGuide.js";
import { mountMilestone2Routes } from "../routes/milestone2.js";

const AUTH_TOKEN = "test-global-library-token-123456";
const INTERNAL_SECRET = "test-internal-library-secret-789";

function createTestPngBuffer(): Buffer {
  // Valid 1x1 red PNG
  return Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082",
    "hex",
  );
}

function createSyntheticMp4(outPath: string): boolean {
  const ffmpeg = Bun.which("ffmpeg");
  if (!ffmpeg) return false;
  const proc = Bun.spawnSync(
    [
      ffmpeg,
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x1e3a5f:s=320x180:d=1.5:r=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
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

describe("Global Library Storage, Hybrid FTS5 Search & Standalone cut_library MCP", () => {
  let rootTmp: string;
  let externalFootageDir: string;
  let cutApp: CutAppHandle;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let projectId: string;
  let projectDir: string;
  let prevFsRoots: string | undefined;

  beforeAll(async () => {
    rootTmp = mkdtempSync(join(tmpdir(), "cut-global-lib-"));
    externalFootageDir = join(rootTmp, "external-footage");
    mkdirSync(join(externalFootageDir, "科技转场"), { recursive: true });
    mkdirSync(join(externalFootageDir, ".git"), { recursive: true });
    writeFileSync(join(externalFootageDir, ".env"), "SECRET_KEY=topsecret\n");
    writeFileSync(join(externalFootageDir, ".git", "config"), "[core]\n");
    writeFileSync(join(externalFootageDir, "科技转场", "glow-card.png"), createTestPngBuffer());
    createSyntheticMp4(join(externalFootageDir, "科技转场", "cyber-whoosh.mp4"));

    prevFsRoots = process.env.CUT_FS_ROOTS;
    process.env.CUT_FS_ROOTS = rootTmp;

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
      headers: {
        Authorization: `Bearer ${AUTH_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Library Consumer Project", mode: "blank" }),
    });
    expect(projRes.status).toBe(201);
    const projJson = (await projRes.json()) as { project: { id: string; dir: string } };
    projectId = projJson.project.id;
    projectDir = projJson.project.dir;
  });

  afterAll(async () => {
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
    try {
      rmSync(rootTmp, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  const authHeaders = {
    Authorization: `Bearer ${AUTH_TOKEN}`,
  };

  test("preserves 16 studio tools & exposes 8 dedicated library tools", () => {
    expect(STUDIO_TOOL_NAMES).toHaveLength(16);
    expect(LIBRARY_TOOL_NAMES).toHaveLength(8);
    expect(parseMcpScope(["--scope=library"], {})).toBe("library");
    expect(parseMcpScope([], { CUT_MCP_SCOPE: "library" })).toBe("library");
    expect(parseMcpScope([], {})).toBe("studio");
  });

  test("supports managed folder hierarchy, descriptions, upload, Chinese FTS5 trigram + 2-char search, and import/save", async () => {
    // 1. Create parent & child folders with descriptions
    const f1Res = await fetch(`${baseUrl}/api/cut/library/folders`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "发布会动效",
        description: "高端产品发布会专用开场与转场资源",
        notes: "保持暖石墨高对比基调",
        color: "amber",
      }),
    });
    expect(f1Res.status).toBe(201);
    const { folder: parentFolder } = (await f1Res.json()) as { folder: { id: string; relativePath: string } };
    expect(parentFolder.relativePath).toBe("发布会动效");

    const f2Res = await fetch(`${baseUrl}/api/cut/library/folders`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        parentId: parentFolder.id,
        name: "背景视觉",
        description: "科技粒子与霓虹渐变背景",
      }),
    });
    expect(f2Res.status).toBe(201);
    const { folder: childFolder } = (await f2Res.json()) as { folder: { id: string; relativePath: string } };
    expect(childFolder.relativePath).toBe("发布会动效/背景视觉");

    // 2. Upload SVG + PNG + MP4 into child folder
    const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#d4a35a"/></svg>`;
    const form = new FormData();
    form.append("folderId", childFolder.id);
    form.append("description", "金色科技光环标徽，适合主标题开场");
    form.append("tags", JSON.stringify(["科技", "whoosh", "金标"]));
    form.append("files", new File([svgContent], "gold-ring.svg", { type: "image/svg+xml" }));
    form.append("files", new File([new Uint8Array(createTestPngBuffer())], "hero-poster.png", { type: "image/png" }));

    const uploadRes = await fetch(`${baseUrl}/api/cut/library/items/upload`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = (await uploadRes.json()) as { items: Array<{ id: string; kind: string; filename: string }> };
    expect(uploaded.items).toHaveLength(2);
    const svgItem = uploaded.items.find((i) => i.filename === "gold-ring.svg")!;
    const pngItem = uploaded.items.find((i) => i.filename === "hero-poster.png")!;
    expect(svgItem.kind).toBe("svg");
    expect(pngItem.kind).toBe("image");

    // 3. Verify 2-char Chinese search ("科技"), 3+ char trigram ("发布会"), mixed query ("科技 whoosh"), and inherited folder description search ("霓虹渐变")
    const s2 = await fetch(`${baseUrl}/api/cut/library/items?query=${encodeURIComponent("科技")}`, { headers: authHeaders });
    const s2Json = (await s2.json()) as { items: Array<{ id: string }>; total: number };
    expect(s2Json.total).toBeGreaterThanOrEqual(2);

    const sFolderDesc = await fetch(`${baseUrl}/api/cut/library/items?query=${encodeURIComponent("霓虹渐变")}`, { headers: authHeaders });
    const sFolderJson = (await sFolderDesc.json()) as { items: Array<{ id: string }> };
    expect(sFolderJson.items.some((i) => i.id === svgItem.id)).toBe(true);

    const sMixed = await fetch(`${baseUrl}/api/cut/library/items?query=${encodeURIComponent("发布会 whoosh")}`, { headers: authHeaders });
    const sMixedJson = (await sMixed.json()) as { items: Array<{ id: string }> };
    expect(sMixedJson.items.some((i) => i.id === svgItem.id)).toBe(true);

    // 4. Smart import SVG into project (must be safe copy, never hardlink) & record provenance
    const impRes = await fetch(`${baseUrl}/api/cut/library/items/${svgItem.id}/import`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, target: "asset", destSubdir: "icons", importMode: "hardlink" }),
    });
    expect(impRes.status).toBe(200);
    const impJson = (await impRes.json()) as {
      ok: boolean;
      projectRelativePath: string;
      importMode: string;
      item: { projectUsages?: Array<{ projectId: string }> };
    };
    expect(impJson.ok).toBe(true);
    expect(impJson.importMode).toBe("copy");
    expect(impJson.projectRelativePath).toBe("assets/icons/gold-ring.svg");
    expect(existsSync(join(projectDir, "assets/icons/gold-ring.svg"))).toBe(true);
    expect(impJson.item.projectUsages?.some((u) => u.projectId === projectId)).toBe(true);

    // 5. Save back from project into Global Library
    writeFileSync(join(projectDir, "assets", "project-badge.png"), createTestPngBuffer());
    const saveRes = await fetch(`${baseUrl}/api/cut/library/save-from-project`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        projectPath: "assets/project-badge.png",
        folderId: parentFolder.id,
        title: "项目徽章",
        description: "从项目反哺回全局库的复用贴图",
        tags: ["反哺", "贴图"],
      }),
    });
    expect(saveRes.status).toBe(201);
    const savedJson = (await saveRes.json()) as { item: { id: string; title: string } };
    expect(savedJson.item.title).toBe("项目徽章");
  });

  test("lists imported library files in the media inventory agents read", async () => {
    const { libraryRepo, globalLibraryService } = cutApp.context;
    const form = new FormData();
    form.append("description", "清晨海边的金色天空");
    form.append("tags", JSON.stringify(["日出", "片头"]));
    form.append("files", new File([new Uint8Array(createTestPngBuffer())], "sunrise.png", { type: "image/png" }));
    const uploadRes = await fetch(`${baseUrl}/api/cut/library/items/upload`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    const item = ((await uploadRes.json()) as { items: Array<{ id: string; title: string }> }).items[0]!;
    const projRes = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Inventory Project", mode: "blank" }),
    });
    const { project } = (await projRes.json()) as { project: { id: string; dir: string } };
    const manifest = join(project.dir, ".media", "manifest.jsonl");
    const index = join(project.dir, ".media", "index.md");
    const rows = () =>
      readFileSync(manifest, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    const sync = () => syncLibraryMediaManifest(libraryRepo, project.id, project.dir);

    // A project without library files gets no inventory
    expect(sync()).toEqual({ count: 0, inventoryReady: false });
    expect(existsSync(join(project.dir, ".media"))).toBe(false);

    await globalLibraryService.importToProject({ itemId: item.id, projectId: project.id });
    expect(rows()).toEqual([
      expect.objectContaining({
        id: item.id,
        type: "image",
        path: "assets/sunrise.png",
        source: "library",
        description: `${item.title}: 清晨海边的金色天空`,
        tags: ["日出", "片头"],
        provenance: expect.objectContaining({ provider: "cut.library", libraryItemId: item.id }),
      }),
    ]);
    expect(readFileSync(index, "utf8")).toContain("清晨海边的金色天空");

    // The Studio tool returns the same library metadata
    const info = (await createHttpToolInvoker({
      CUT_MCP_SERVER_URL: baseUrl,
      CUT_MCP_PROJECT_ID: project.id,
      CUT_MCP_SECRET: INTERNAL_SECRET,
    })("studio_media_info", { path: "assets/sunrise.png" })) as unknown;
    expect(JSON.stringify(info)).toContain("清晨海边的金色天空");

    // Files imported before Cut kept the inventory are added on the next sync, and repeats change nothing
    rmSync(join(project.dir, ".media"), { recursive: true });
    expect(sync()).toEqual({ count: 1, inventoryReady: true });
    sync();
    expect(rows()).toHaveLength(1);

    // Edited metadata adds a newer row; the index shows only the current one
    globalLibraryService.updateItem(item.id, { description: "改成黄昏" });
    sync();
    expect(rows()).toHaveLength(2);
    expect(readFileSync(index, "utf8")).toContain("改成黄昏");
    expect(readFileSync(index, "utf8")).not.toContain("清晨海边的金色天空");

    // A path another writer recorded later is theirs
    appendFileSync(
      manifest,
      JSON.stringify({ id: "image_001", type: "image", path: "assets/sunrise.png", source: "generated", description: "new" }) + "\n",
    );
    sync();
    expect(rows()).toHaveLength(3);

    // A planted link never carries the write out of the project, and importing still works
    const outside = join(rootTmp, "outside-media");
    mkdirSync(outside);
    rmSync(join(project.dir, ".media"), { recursive: true });
    symlinkSync(outside, join(project.dir, ".media"));
    const second = await globalLibraryService.importToProject({ itemId: item.id, projectId: project.id });
    expect(existsSync(join(project.dir, second.projectRelativePath))).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("links many library items into a project in one call", async () => {
    const form = new FormData();
    const png = () => new Uint8Array(createTestPngBuffer());
    form.append("files", new File([png()], "batch-a.png", { type: "image/png" }));
    form.append("files", new File([png()], "batch-b.png", { type: "image/png" }));
    form.append("files", new File(["<svg xmlns='http://www.w3.org/2000/svg'/>"], "batch-c.svg", { type: "image/svg+xml" }));
    const uploadRes = await fetch(`${baseUrl}/api/cut/library/items/upload`, { method: "POST", headers: authHeaders, body: form });
    const items = ((await uploadRes.json()) as { items: Array<{ id: string; relativePath: string }> }).items;
    const projRes = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Batch Project", mode: "blank" }),
    });
    const { project } = (await projRes.json()) as { project: { id: string; dir: string } };
    const { globalLibraryService } = cutApp.context;
    const libraryFile = (i: number) => join(globalLibraryService.managedFilesDir, items[i]!.relativePath);

    const importBatch = async (body: unknown) => {
      const res = await fetch(`${baseUrl}/api/cut/library/import-batch`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as LibraryBatchImportResult };
    };
    const { status, body } = await importBatch({
      projectId: project.id,
      itemIds: [items[0]!.id, "lib-does-not-exist", items[1]!.id, items[2]!.id, items[0]!.id],
    });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.imported.map((i) => [i.projectRelativePath, i.importMode])).toEqual([
      ["assets/batch-a.png", "hardlink"],
      ["assets/batch-b.png", "hardlink"],
      ["assets/batch-c.svg", "copy"],
    ]);
    expect(body.failed.map((f) => f.itemId)).toEqual(["lib-does-not-exist"]);

    const projectFile = join(project.dir, "assets/batch-a.png");
    expect(statSync(projectFile).ino).toBe(statSync(libraryFile(0)).ino);
    expect(readFileSync(join(project.dir, ".media/index.md"), "utf8")).toContain("3 assets");

    expect((await importBatch({ projectId: project.id, itemIds: [] })).status).toBe(400);
    expect((await importBatch({ projectId: "missing", itemIds: [items[0]!.id] })).status).toBe(404);
    const tooMany = Array.from({ length: 101 }, (_, i) => `lib-${i}`);
    expect((await importBatch({ projectId: project.id, itemIds: tooMany })).status).toBe(400);

    // Agents get the same batch through the MCP tool
    const invoke = createHttpToolInvoker(
      { CUT_MCP_SERVER_URL: baseUrl, CUT_MCP_PROJECT_ID: project.id, CUT_MCP_SECRET: INTERNAL_SECRET },
      "library",
    );
    const viaMcp = (await invoke("library_import_to_project", {
      itemIds: [items[1]!.id, items[2]!.id],
      destSubdir: "broll",
    })) as unknown;
    expect(JSON.stringify(viaMcp)).toContain("assets/broll/batch-b.png");
    expect(existsSync(join(project.dir, "assets/broll/batch-c.svg"))).toBe(true);
    const both = (await invoke("library_import_to_project", { itemId: items[1]!.id, itemIds: [items[2]!.id] })) as unknown;
    expect(JSON.stringify(both)).toContain("either itemId");
  });

  test("media info says when it lists only part of the project", async () => {
    const res = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Many Assets", mode: "blank" }),
    });
    const { project } = (await res.json()) as { project: { id: string; dir: string } };
    mkdirSync(join(project.dir, "assets"), { recursive: true });
    for (let i = 0; i < 70; i++) writeFileSync(join(project.dir, `assets/n${i}.png`), createTestPngBuffer());
    const invoke = createHttpToolInvoker(
      { CUT_MCP_SERVER_URL: baseUrl, CUT_MCP_PROJECT_ID: project.id, CUT_MCP_SECRET: INTERNAL_SECRET },
      "studio",
    );
    const { result } = (await invoke("studio_media_info", {})) as {
      result: { assetCount: number; assets: unknown[]; truncated?: boolean };
    };
    expect(result.assetCount).toBe(70);
    expect(result.assets).toHaveLength(64);
    expect(result.truncated).toBe(true);
  });

  test("links a batch of videos as references", async () => {
    const source = join(rootTmp, "ref-src.mp4");
    if (!createSyntheticMp4(source)) return;
    const { globalLibraryService } = cutApp.context;
    const { items } = await globalLibraryService.ingestLocalFiles({ files: [{ path: source }] });
    const result = await globalLibraryService.importManyToProject({
      itemIds: [items[0]!.id],
      projectId,
      target: "reference",
    });
    expect(result.imported[0]).toMatchObject({ importMode: "hardlink", referenceId: expect.any(String) });
  });

  test("updates the agent guide Cut wrote, never one the user changed", () => {
    const dir = mkdtempSync(join(rootTmp, "guide-"));
    syncAgentGuide(dir);
    expect(readdirSync(dir)).toEqual([]);

    syncAgentGuide(dir, { create: true });
    const agents = join(dir, "AGENTS.md");
    const claude = join(dir, "CLAUDE.md");
    const guide = readFileSync(agents, "utf8");
    expect(readFileSync(claude, "utf8")).toBe(guide);
    // Every tool named in the guide exists
    const known = new Set<string>([...STUDIO_TOOL_NAMES, ...APP_TOOL_NAMES]);
    const named = [...guide.matchAll(/`((?:studio|library|brand|project)_[a-z_]+)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(30);
    expect(named.filter((name) => !known.has(name))).toEqual([]);

    const older = "# Older guide\n";
    writeFileSync(agents, `<!-- cut-agent-guide ${new Bun.CryptoHasher("sha256").update(older).digest("hex")} -->\n${older}`);
    const edited = guide + "\nAlways use blue.\n";
    writeFileSync(claude, edited);
    syncAgentGuide(dir, { create: true });
    expect(readFileSync(agents, "utf8")).toBe(guide);
    expect(readFileSync(claude, "utf8")).toBe(edited);
  });

  test("points the agent at the inventory only when the project has library files", () => {
    const withFiles = buildAgentPrompt({ prompt: "p", libraryMedia: { count: 2, indexPath: ".media/index.md" } });
    expect(withFiles).toContain("Library files in this project (2): read `.media/index.md`");
    const readOnly = buildAgentPrompt({ prompt: "p", libraryMedia: { count: 2, indexPath: null } });
    expect(readOnly).toContain("call `studio_media_info`");
    expect(readOnly).not.toContain(".media/index.md");
    expect(buildAgentPrompt({ prompt: "p", libraryMedia: { count: 0, indexPath: null } })).not.toContain("Library files");
  });

  test("mounts external directory read-only, filters secrets, heals renames via inode, and unmounts without touching disk", async () => {
    const mountRes = await fetch(`${baseUrl}/api/cut/library/roots/mount`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        dir: externalFootageDir,
        name: "本地实拍盘",
        description: "外部只读高清素材库",
      }),
    });
    expect(mountRes.status).toBe(201);
    const mounted = (await mountRes.json()) as {
      root: { id: string; readOnly: boolean; itemCount: number };
      scan: { added: number; foldersAdded: number };
    };
    expect(mounted.root.readOnly).toBe(true);
    expect(mounted.scan.foldersAdded).toBe(1);
    expect(mounted.scan.added).toBeGreaterThanOrEqual(1);

    // Verify .env & .git/config were NEVER indexed
    const searchAll = await fetch(`${baseUrl}/api/cut/library/items?rootId=${mounted.root.id}`, {
      headers: authHeaders,
    });
    const { items } = (await searchAll.json()) as { items: Array<{ id: string; filename: string }> };
    expect(items.some((i) => i.filename === ".env" || i.filename === "config")).toBe(false);
    const glowItem = items.find((i) => i.filename === "glow-card.png")!;
    expect(glowItem).toBeTruthy();

    // Editing description & tags on mounted item works (SQLite-only), while deleting is blocked (403)
    const patchRes = await fetch(`${baseUrl}/api/cut/library/items/${glowItem.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ description: "外部只读卡片贴图", tags: ["外部实拍", "卡片"] }),
    });
    expect(patchRes.status).toBe(200);

    const delBlocked = await fetch(`${baseUrl}/api/cut/library/items/${glowItem.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(delBlocked.status).toBe(403);

    // Rename file on external disk & rescan -> inode+size auto-heal preserves description & tags!
    renameSync(
      join(externalFootageDir, "科技转场", "glow-card.png"),
      join(externalFootageDir, "科技转场", "glow-card-v2.png"),
    );
    const rescanRes = await fetch(`${baseUrl}/api/cut/library/roots/${mounted.root.id}/rescan`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(rescanRes.status).toBe(200);
    const rescanJson = (await rescanRes.json()) as { scan: { healed: number } };
    expect(rescanJson.scan.healed).toBe(1);

    const detailRes = await fetch(`${baseUrl}/api/cut/library/items/${glowItem.id}`, { headers: authHeaders });
    const { item: healedItem } = (await detailRes.json()) as { item: { filename: string; description: string; tags: string[] } };
    expect(healedItem.filename).toBe("glow-card-v2.png");
    expect(healedItem.description).toBe("外部只读卡片贴图");
    expect(healedItem.tags).toContain("外部实拍");

    // Unmount external root -> MUST NOT touch external files on disk!
    const unmountRes = await fetch(`${baseUrl}/api/cut/library/roots/${mounted.root.id}`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(unmountRes.status).toBe(200);
    expect(existsSync(join(externalFootageDir, "科技转场", "glow-card-v2.png"))).toBe(true);
    expect(existsSync(join(externalFootageDir, ".env"))).toBe(true);
  });

  test("standalone cut_library MCP server serves 8 tools, works without projectId, returns _mcpImages on preview, and blocks deletion", async () => {
    const responses: Array<Record<string, unknown>> = [];
    const env = {
      CUT_MCP_SERVER_URL: baseUrl,
      CUT_MCP_SECRET: INTERNAL_SECRET,
      // Deliberately omit CUT_MCP_PROJECT_ID to verify standalone external MCP client mode!
    };
    const mcp = createMcpStudioServer({
      scope: "library",
      listTools: createHttpToolLister(env, "library"),
      invokeTool: createHttpToolInvoker(env, "library"),
      writeLine: (line) => responses.push(JSON.parse(line) as Record<string, unknown>),
      logError: () => {},
    });

    await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }));
    const initResp = responses.pop()!;
    expect((initResp.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
      MCP_LIBRARY_SERVER_INFO.name,
    );

    await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    const listResp = responses.pop()!;
    const tools = (listResp.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name)).toEqual([...LIBRARY_TOOL_NAMES]);

    // 1. library_manage_folder create + disallow delete
    await mcp.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "library_manage_folder",
          arguments: { action: "create", name: "MCP新建目录", description: "由 Agent 创建的片头音频库" },
        },
      }),
    );
    const createResp = responses.pop()!;
    expect((createResp.result as { isError: boolean }).isError).toBe(false);

    await mcp.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "library_manage_folder",
          arguments: { action: "delete", folderId: "any" },
        },
      }),
    );
    const delResp = responses.pop()!;
    expect((delResp.result as { isError: boolean }).isError).toBe(true);

    // 2. library_search + library_preview returning inline _mcpImages
    await mcp.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "library_search", arguments: { query: "项目徽章" } },
      }),
    );
    const searchResp = responses.pop()!;
    const searchPayload = JSON.parse(
      ((searchResp.result as { content: Array<{ text: string }> }).content[0]?.text) ?? "{}",
    ) as { items: Array<{ id: string }> };
    const badgeId = searchPayload.items[0]!.id;

    await mcp.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "library_preview", arguments: { itemId: badgeId, mode: "thumbnail" } },
      }),
    );
    const previewResp = responses.pop()!;
    const blocks = (previewResp.result as { content: Array<{ type: string; data?: string; mimeType?: string }> }).content;
    const imgBlock = blocks.find((b) => b.type === "image");
    expect(imgBlock).toBeTruthy();
    expect(imgBlock?.data?.length).toBeGreaterThan(20);

    // 3. library_import_to_project with explicit projectId
    await mcp.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "library_import_to_project",
          arguments: { itemId: badgeId, projectId, destSubdir: "from-mcp" },
        },
      }),
    );
    const importResp = responses.pop()!;
    expect((importResp.result as { isError: boolean }).isError).toBe(false);
    expect(existsSync(join(projectDir, "assets", "from-mcp", "project-badge.png"))).toBe(true);
  });

  test("wires dual cut_studio + cut_library MCP configs across all 4 adapters and enriches @library prompts", () => {
    const cfgPath = join(rootTmp, "dual-mcp.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          cut_studio: { command: "bun", args: ["/tmp/cli.js"], env: { CUT_MCP_PROJECT_ID: "p1" } },
          cut_library: { command: "bun", args: ["/tmp/cli.js", "--scope=library"], env: { CUT_MCP_PROJECT_ID: "p1" } },
        },
      }),
    );

    const entries = readCutMcpEntries(cfgPath);
    expect(Object.keys(entries).sort()).toEqual(["cut_library", "cut_studio"]);

    const acpServers = buildAcpMcpServers(entries);
    expect(acpServers.map((s) => s.name).sort()).toEqual(["cut_library", "cut_studio"]);
    expect(acpServers.find((s) => s.name === "cut_library")?.args).toContain("--scope=library");

    expect(isCutLibraryMcpToolCall({ title: "MCP Tool library_search" }, "call_mcp_tool", {})).toBe(true);
    expect(isCutLibraryReadOnlyMcpToolCall({ title: "MCP Tool library_search" }, "call_mcp_tool", {})).toBe(true);
    expect(isCutLibraryReadOnlyMcpToolCall({ title: "MCP Tool library_import_to_project" }, "call_mcp_tool", {})).toBe(false);

    const fakeCtx = {
      session: { permissionMode: "auto", model: "default", cliSessionId: null },
      mcpConfigPath: cfgPath,
    } as never;
    const claudeArgs = buildClaudeArgs(fakeCtx);
    const allowedIdx = claudeArgs.indexOf("--allowedTools");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__cut_library__*");

    const codexArgs = buildCodexExecArgs(fakeCtx);
    expect(codexArgs.join(" ")).toContain("mcp_servers.cut_library.command");
    expect(codexArgs.join(" ")).toContain("mcp_servers.cut_studio.command");

    const prompt = buildAgentPrompt({
      prompt: "把全局素材放进开场",
      mentions: [
        {
          id: "m1",
          trigger: "@",
          kind: "library",
          label: "金色光环",
          value: "lib-123",
          detail: "科技开场图标",
        },
      ],
    });
    expect(prompt).toContain("library_list_folders");
    expect(prompt).toContain("library_import_to_project");
    expect(prompt).toContain("@library (金色光环): `lib-123`");
  });
});
