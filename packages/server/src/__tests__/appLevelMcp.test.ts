import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  buildAcpMcpServers,
  buildClaudeArgs,
  buildCodexExecArgs,
  buildAgentPrompt,
  isCutAppMcpToolCall,
  isCutAppReadOnlyMcpToolCall,
  readCutMcpEntries,
  sanitizeStreamEventPayload,
} from "@cut/agent-bridge";
import {
  createHttpToolInvoker,
  createHttpToolLister,
  createMcpStudioServer,
  MCP_APP_SERVER_INFO,
  resolveMcpAuthHeaders,
} from "@cut/mcp-studio";
import {
  APP_MUTATING_TOOL_NAMES,
  APP_READ_ONLY_TOOL_NAMES,
  APP_TOOL_NAMES,
  LIBRARY_TOOL_NAMES,
  STUDIO_TOOL_NAMES,
} from "@cut/shared";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { startCutServer, type CutRunningServer } from "../index.js";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

const SAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="#06b6d4"/>
</svg>`;

function makeSyntheticMp4(outPath: string): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.5:size=320x180:rate=24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      outPath,
    ],
    { stdio: "pipe" },
  );
  if (res.status !== 0 || !existsSync(outPath)) {
    throw new Error(`ffmpeg failed: ${res.stderr?.toString("utf8")}`);
  }
}

describe("cut_app Application-Level MCP Suite (27 Tools, Persistent Auth, Curation & Guardrails)", () => {
  let rootDir = "";
  let prevFsRoots: string | undefined;
  let prevEnableSandbox: string | undefined;
  let tokenFilePath = "";
  let stagingDir = "";
  let externalMountDir = "";
  let externalProjectDir = "";
  let mp4Path = "";
  let dupPngA = "";
  let dupPngB = "";
  let svgPath = "";
  let secretEnvPath = "";
  let server: CutRunningServer | null = null;
  let baseUrl = "";

  const MASTER_TOKEN = "cut-app-master-token-persistent";
  const INTERNAL_SECRET = "cut-app-ephemeral-secret-boot1";

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "cut-app-mcp-test-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    prevEnableSandbox = process.env.CUT_ENABLE_SANDBOX;
    process.env.CUT_FS_ROOTS = [homedir(), rootDir].join(delimiter);
    process.env.CUT_ENABLE_SANDBOX = "1";

    tokenFilePath = join(rootDir, "auth.token");
    writeFileSync(tokenFilePath, `${MASTER_TOKEN}\n`, "utf8");

    stagingDir = join(rootDir, "staging-ingest");
    externalMountDir = join(rootDir, "external-ro-footage");
    externalProjectDir = join(rootDir, "external-imported-proj");
    mkdirSync(stagingDir, { recursive: true });
    mkdirSync(externalMountDir, { recursive: true });
    mkdirSync(externalProjectDir, { recursive: true });

    mp4Path = join(stagingDir, "launch-teaser.mp4");
    dupPngA = join(stagingDir, "poster-a.png");
    dupPngB = join(stagingDir, "poster-copy.png");
    svgPath = join(stagingDir, "badge.svg");
    secretEnvPath = join(stagingDir, ".env");

    makeSyntheticMp4(mp4Path);
    makeSyntheticMp4(join(externalMountDir, "broll-city.mp4"));
    const pngBuf = Buffer.from(SAMPLE_PNG_BASE64, "base64");
    writeFileSync(dupPngA, pngBuf);
    writeFileSync(dupPngB, pngBuf);
    writeFileSync(svgPath, SAMPLE_SVG, "utf8");
    writeFileSync(secretEnvPath, "API_SECRET=never-ingest\n", "utf8");
    writeFileSync(
      join(externalProjectDir, "index.html"),
      `<div id="root" data-composition-id="main" data-width="1920" data-height="1080" data-duration="8">External</div>`,
      "utf8",
    );

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: MASTER_TOKEN,
      tokenFilePath,
      internalMcpSecret: INTERNAL_SECRET,
      dbPath: join(rootDir, "cut.db"),
      settingsKeyFile: join(rootDir, "settings.key"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      brandKitsDir: join(rootDir, "brand-kits"),
      libraryDir: join(rootDir, "library"),
      historyRoot: join(rootDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = server.origin;
  }, 60_000);

  afterAll(async () => {
    await server?.stop().catch(() => {});
    if (prevFsRoots === undefined) delete process.env.CUT_FS_ROOTS;
    else process.env.CUT_FS_ROOTS = prevFsRoots;
    if (prevEnableSandbox === undefined) delete process.env.CUT_ENABLE_SANDBOX;
    else process.env.CUT_ENABLE_SANDBOX = prevEnableSandbox;
    if (rootDir && existsSync(rootDir)) {
      rmSync(rootDir, { recursive: true, force: true });
    }
  });

  async function createAppMcpHarness(customEnv?: Record<string, string | undefined>) {
    const responses: Array<Record<string, unknown>> = [];
    const env = customEnv ?? {
      CUT_MCP_SERVER_URL: baseUrl,
      // Authenticate via persistent master token file (no ephemeral CUT_MCP_SECRET!)
      CUT_AUTH_TOKEN_FILE: tokenFilePath,
    };
    const mcp = createMcpStudioServer({
      scope: "app",
      listTools: createHttpToolLister(env, "app"),
      invokeTool: createHttpToolInvoker(env, "app"),
      writeLine: (line) => responses.push(JSON.parse(line) as Record<string, unknown>),
      logError: () => {},
    });
    let reqId = 1;
    const callTool = async <T = Record<string, unknown>>(
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<{ isError: boolean; data: T }> => {
      const id = reqId++;
      await mcp.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      );
      const resp = responses.pop()!;
      const resObj = resp.result as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
      };
      const firstText = resObj.content.find((c) => c.type === "text")?.text ?? "{}";
      return {
        isError: Boolean(resObj.isError),
        data: JSON.parse(firstText) as T,
      };
    };
    return { mcp, responses, callTool };
  }

  test("preserves 16 studio tools, exposes 27 cut_app tools (13 RO + 14 mutating), and keeps --scope=library compat", () => {
    expect(STUDIO_TOOL_NAMES.length).toBe(16);
    expect(APP_READ_ONLY_TOOL_NAMES.length).toBe(13);
    expect(APP_MUTATING_TOOL_NAMES.length).toBe(14);
    expect(APP_TOOL_NAMES.length).toBe(27);
    expect(LIBRARY_TOOL_NAMES.length).toBe(8);
    for (const libTool of LIBRARY_TOOL_NAMES) {
      expect(APP_TOOL_NAMES).toContain(libTool);
    }
  });

  test("external dist/cli.js --scope=app authenticates zero-config via local auth.token file without CUT_MCP_SECRET", async () => {
    const cliPath = resolve(__dirname, "../../../mcp-studio/dist/cli.js");
    expect(existsSync(cliPath)).toBe(true);

    const proc = Bun.spawn(["bun", cliPath, "--scope=app"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        CUT_MCP_SERVER_URL: baseUrl,
        CUT_AUTH_TOKEN_FILE: tokenFilePath,
        // Explicitly omit CUT_MCP_SECRET and CUT_AUTH_TOKEN!
        CUT_MCP_SECRET: "",
        CUT_AUTH_TOKEN: "",
      },
    });

    const requests = [
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "project_list", arguments: {} } },
    ];
    for (const r of requests) {
      proc.stdin.write(`${JSON.stringify(r)}\n`);
    }
    proc.stdin.end();

    const stdoutText = await new Response(proc.stdout).text();
    const exitCode = await proc.exited;
    expect(exitCode).toBe(0);

    const lines = stdoutText
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
    expect(lines.length).toBe(3);
    expect((lines[0]!.result.serverInfo as { name: string }).name).toBe(MCP_APP_SERVER_INFO.name);
    expect((lines[1]!.result.tools as unknown[]).length).toBe(27);

    const listCall = lines[2]!.result as { isError: boolean; content: Array<{ text: string }> };
    expect(listCall.isError).toBe(false);
    expect(JSON.parse(listCall.content[0]!.text).ok).toBe(true);

    // Also verify invalid token is rejected with 401
    const unauthRes = await fetch(`${baseUrl}/internal/mcp/app/tools`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(unauthRes.status).toBe(401);

    // Verify GET /api/cut/mcp/app-snippet returns 4 client snippets
    const snippetRes = await fetch(`${baseUrl}/api/cut/mcp/app-snippet`, {
      headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
    });
    expect(snippetRes.status).toBe(200);
    const snippetBody = (await snippetRes.json()) as {
      serverName: string;
      toolCount: number;
      localAutoAuth: boolean;
      snippets: Record<string, unknown>;
    };
    expect(snippetBody.serverName).toBe("cut_app");
    expect(snippetBody.toolCount).toBe(27);
    expect(snippetBody.localAutoAuth).toBe(true);
    expect(typeof snippetBody.snippets.claudeCodeCli).toBe("string");
    expect(typeof snippetBody.snippets.codexToml).toBe("string");

    // Verify CUT_TOKEN_FILE alias also works cleanly on loopback
    const aliasHeaders = resolveMcpAuthHeaders(
      { CUT_TOKEN_FILE: tokenFilePath },
      "http://127.0.0.1:4310",
    );
    expect(aliasHeaders.Authorization).toBe(`Bearer ${MASTER_TOKEN}`);
  });

  test("executes end-to-end app-level library curation, global brand kit upsert, project creation, config, and zero-delete guardrails", async () => {
    const { callTool } = await createAppMcpHarness();

    // 1. Ingest local files (valid media ingested; .env & /etc/passwd safely skipped!)
    const ingest = await callTool<{
      ok: boolean;
      ingestedCount: number;
      items: Array<{ id: string; filename: string; kind: string }>;
      skipped: Array<{ path: string; reason: string }>;
    }>("library_ingest_files", {
      files: [
        { path: mp4Path },
        { path: dupPngA },
        { path: dupPngB },
        { path: svgPath },
        { path: secretEnvPath },
        { path: "/etc/passwd" },
      ],
    });
    expect(ingest.isError).toBe(false);
    expect(ingest.data.ingestedCount).toBe(4);
    expect(ingest.data.skipped.length).toBe(2);

    // 2. Mount external read-only directory via library_manage_roots & block unmounting managed root
    const mountRes = await callTool<{
      ok: boolean;
      root: { id: string; readOnly: boolean };
      scan: { added: number };
    }>("library_manage_roots", {
      action: "mount",
      dir: externalMountDir,
      name: "城市空镜盘",
      description: "外部只读城市实拍空镜",
    });
    expect(mountRes.isError).toBe(false);
    expect(mountRes.data.root.readOnly).toBe(true);
    expect(mountRes.data.scan.added).toBe(1);

    const badUnmount = await callTool<{ ok: boolean; code: string }>("library_manage_roots", {
      action: "unmount",
      rootId: "managed-default",
    });
    expect(badUnmount.isError).toBe(true);
    expect(badUnmount.data.code).toBe("CANNOT_UNMOUNT_MANAGED");

    // 3. Audit library: detects uncategorized managed items, missing descriptions, untagged, and duplicate SHA-256 group
    const auditBefore = await callTool<{
      ok: boolean;
      gaps: {
        uncategorizedManagedCount: number;
        missingDescriptionCount: number;
        untaggedCount: number;
        duplicateGroupCount: number;
      };
    }>("library_audit", {});
    expect(auditBefore.isError).toBe(false);
    expect(auditBefore.data.gaps.uncategorizedManagedCount).toBe(4);
    expect(auditBefore.data.gaps.missingDescriptionCount).toBeGreaterThanOrEqual(4);
    expect(auditBefore.data.gaps.duplicateGroupCount).toBeGreaterThanOrEqual(1);

    // 4. Create managed folder & batch-organize all 4 ingested items in one atomic transaction
    const folderRes = await callTool<{ ok: boolean; folder: { id: string } }>(
      "library_manage_folder",
      {
        action: "create",
        name: "发布会精选",
        description: "产品发布会主视觉、参考片与图形资产",
      },
    );
    expect(folderRes.isError).toBe(false);
    const folderId = folderRes.data.folder.id;

    const ingestedIds = ingest.data.items.map((i) => i.id);
    const mp4Item = ingest.data.items.find((i) => i.filename.endsWith(".mp4"))!;
    const svgItem = ingest.data.items.find((i) => i.filename.endsWith(".svg"))!;

    const batchRes = await callTool<{ ok: boolean; updatedCount: number }>(
      "library_batch_organize",
      {
        itemIds: ingestedIds,
        folderId,
        addTags: ["发布会", "已整理"],
        patches: [
          {
            itemId: mp4Item.id,
            title: "发布会倒计时参考片",
            description: "高频快切节奏参考视频",
            defaultRoleTag: "节奏",
          },
          {
            itemId: svgItem.id,
            title: "品牌青色徽标",
            description: "青色圆角徽标矢量图",
          },
        ],
      },
    );
    expect(batchRes.isError).toBe(false);
    expect(batchRes.data.updatedCount).toBe(4);

    const auditAfter = await callTool<{
      ok: boolean;
      gaps: { uncategorizedManagedCount: number };
    }>("library_audit", {});
    expect(auditAfter.data.gaps.uncategorizedManagedCount).toBe(0);

    // 5. Global Brand Kit curation: list -> create -> update -> get
    const listBrands = await callTool<{ ok: boolean; presets: unknown[] }>("brand_list_kits", {});
    expect(listBrands.isError).toBe(false);
    expect(listBrands.data.presets.length).toBeGreaterThanOrEqual(4);

    const createdBrand = await callTool<{
      ok: boolean;
      brandKit: { id: string; version: number; name: string };
    }>("brand_upsert_kit", {
      name: "赛博青蓝工作室",
      tagline: "高对比科技发布视觉规范",
      sourcePresetId: "obsidian-studio",
      rules: ["主标题字重 700", "转场不超过 0.4s"],
    });
    expect(createdBrand.isError).toBe(false);
    const brandKitId = createdBrand.data.brandKit.id;
    expect(createdBrand.data.brandKit.version).toBe(1);

    const updatedBrand = await callTool<{
      ok: boolean;
      brandKit: { id: string; version: number; tagline: string };
    }>("brand_upsert_kit", {
      kitId: brandKitId,
      tagline: "升级版科技发布视觉规范 v2",
    });
    expect(updatedBrand.isError).toBe(false);
    expect(updatedBrand.data.brandKit.version).toBe(2);

    // 6. One-shot Project Creation with 9:16 aspect ratio, Global Brand Kit, script, imported SVG asset & reference MP4!
    const createdProj = await callTool<{
      ok: boolean;
      project: { id: string; dir: string; width: number; height: number; aspectRatio: string };
      workspaceUrl: string;
      importedAssets: string[];
      importedReferences: Array<{ referenceId: string; relativePath: string }>;
    }>("project_manage", {
      action: "create",
      name: "新品竖屏发布会",
      description: "9:16 竖屏短视频工程",
      mode: "script",
      aspectRatio: "9:16",
      duration: 15,
      fps: 30,
      brandKitId,
      script: "[00:00] 欢迎来到新品发布会\n[00:05] 全新应用级 MCP 架构登场",
      importLibraryItemIds: [svgItem.id],
      referenceLibraryItemIds: [mp4Item.id],
    });
    expect(createdProj.isError).toBe(false);
    expect(createdProj.data.project.width).toBe(1080);
    expect(createdProj.data.project.height).toBe(1920);
    expect(createdProj.data.importedAssets).toContain("assets/badge.svg");
    expect(createdProj.data.importedReferences.length).toBe(1);
    expect(createdProj.data.workspaceUrl).toContain(`#project/${createdProj.data.project.id}`);

    const projectId = createdProj.data.project.id;
    const projectDir = createdProj.data.project.dir;
    const refId = createdProj.data.importedReferences[0]!.referenceId;
    const refRelPath = createdProj.data.importedReferences[0]!.relativePath;

    // 7. Project Configure: update reference metadata, extract keyframes, update script, update canvas specs (syncing index.html), unlink reference non-destructively
    const refUpdate = await callTool<{
      ok: boolean;
      reference: { roleTag: string; syncOffsetSec: number };
    }>("project_configure", {
      projectId,
      target: "references",
      action: "update",
      referenceId: refId,
      roleTag: "主卡点",
      notes: "前 1.5s 鼓点切镜",
      syncOffsetSec: 0.25,
    });
    expect(refUpdate.isError).toBe(false);
    expect(refUpdate.data.reference.roleTag).toBe("主卡点");
    expect(refUpdate.data.reference.syncOffsetSec).toBe(0.25);

    const refKeyframes = await callTool<{
      ok: boolean;
      reference: { keyframes: unknown[] };
    }>("project_configure", {
      projectId,
      target: "references",
      action: "analyze_keyframes",
      referenceId: refId,
    });
    expect(refKeyframes.isError).toBe(false);
    expect(refKeyframes.data.reference.keyframes.length).toBeGreaterThan(0);

    const scriptSave = await callTool<{ ok: boolean; byteLength: number }>("project_configure", {
      projectId,
      target: "script",
      action: "save_script",
      scriptContent: "[00:00] 第二版精修口播词\n[00:06] 收尾定版",
    });
    expect(scriptSave.isError).toBe(false);

    const overview = await callTool<{
      ok: boolean;
      brandKit: { bound: boolean; sourceBrandKitId: string };
      references: { count: number };
      script: { hasScriptMd: boolean; scriptPreview: string };
      resourceCounts: { svg: number };
    }>("project_get", { projectId });
    expect(overview.isError).toBe(false);
    expect(overview.data.brandKit.bound).toBe(true);
    expect(overview.data.brandKit.sourceBrandKitId).toBe(brandKitId);
    expect(overview.data.references.count).toBe(1);
    expect(overview.data.script.hasScriptMd).toBe(true);
    expect(overview.data.script.scriptPreview).toContain("第二版精修口播词");
    expect(overview.data.resourceCounts.svg).toBe(1);

    // Unlink reference -> removes from manifest but NEVER deletes the video file on disk!
    const refUnlink = await callTool<{ ok: boolean; diskFilesPreserved: boolean }>(
      "project_configure",
      {
        projectId,
        target: "references",
        action: "unlink",
        referenceId: refId,
      },
    );
    expect(refUnlink.isError).toBe(false);
    expect(refUnlink.data.diskFilesPreserved).toBe(true);
    expect(existsSync(join(projectDir, refRelPath))).toBe(true);

    // Update project aspect ratio -> syncs index.html data-width/data-height/data-duration
    const projUpd = await callTool<{
      ok: boolean;
      project: { width: number; height: number; duration: number };
    }>("project_manage", {
      action: "update",
      projectId,
      aspectRatio: "1:1",
      duration: 12,
      syncIndexHtml: true,
    });
    expect(projUpd.isError).toBe(false);
    expect(projUpd.data.project.width).toBe(1080);
    expect(projUpd.data.project.height).toBe(1080);
    const updatedHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(updatedHtml).toContain('data-width="1080"');
    expect(updatedHtml).toContain('data-height="1080"');
    expect(updatedHtml).toContain('data-duration="12"');

    // 8. Zero Physical Delete Guardrails on Projects & Mounted Roots
    const forbidManagedUnreg = await callTool<{ ok: boolean; code: string }>("project_manage", {
      action: "unregister",
      projectId,
    });
    expect(forbidManagedUnreg.isError).toBe(true);
    expect(forbidManagedUnreg.data.code).toBe("ACCESS_DENIED");
    expect(existsSync(projectDir)).toBe(true);

    const importedProj = await callTool<{ ok: boolean; project: { id: string } }>("project_manage", {
      action: "import_dir",
      dir: externalProjectDir,
      name: "外部测试目录",
    });
    expect(importedProj.isError).toBe(false);

    const unregImported = await callTool<{ ok: boolean; diskFilesPreserved: boolean }>(
      "project_manage",
      {
        action: "unregister",
        projectId: importedProj.data.project.id,
      },
    );
    expect(unregImported.isError).toBe(false);
    expect(unregImported.data.diskFilesPreserved).toBe(true);
    expect(existsSync(join(externalProjectDir, "index.html"))).toBe(true);

    // Unmount external library root -> disk files preserved!
    const unmountExt = await callTool<{ ok: boolean; diskFilesPreserved: boolean }>(
      "library_manage_roots",
      {
        action: "unmount",
        rootId: mountRes.data.root.id,
      },
    );
    expect(unmountExt.isError).toBe(false);
    expect(unmountExt.data.diskFilesPreserved).toBe(true);
    expect(existsSync(join(externalMountDir, "broll-city.mp4"))).toBe(true);
  });

  test("dispatches background sandbox tasks via project_dispatch_task, inspects turns, and blocks recursive self/nested dispatch", async () => {
    const { callTool } = await createAppMcpHarness();

    const listRes = await callTool<{ ok: boolean; projects: Array<{ id: string }> }>(
      "project_list",
      {},
    );
    const projectId = listRes.data.projects[0]!.id;

    // Dispatch a real background sandbox task
    const dispatched = await callTool<{
      ok: boolean;
      sessionId: string;
      action: string;
      turnId?: string;
    }>("project_dispatch_task", {
      projectId,
      title: "MCP 自动改标题任务",
      agentId: "sandbox",
      prompt: 'Change headline text to "Powered by cut_app MCP"',
    });
    expect(dispatched.isError).toBe(false);
    expect(dispatched.data.sessionId).toBeTruthy();

    // Poll project_list_sessions until the sandbox turn completes
    let completedTurn: { status: string; assistantText?: string; diffSummary?: unknown } | null = null;
    for (let i = 0; i < 40; i++) {
      const sessDetail = await callTool<{
        ok: boolean;
        session: { isRunning: boolean };
        turns: Array<{ status: string; assistantText?: string; diffSummary?: unknown }>;
      }>("project_list_sessions", {
        sessionId: dispatched.data.sessionId,
        includeTurns: true,
      });
      const last = sessDetail.data.turns?.[sessDetail.data.turns.length - 1];
      if (last && last.status === "completed" && !sessDetail.data.session.isRunning) {
        completedTurn = last;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(completedTurn).not.toBeNull();
    expect(completedTurn!.status).toBe("completed");

    // Anti-recursion 1: Self-session dispatch MUST be blocked!
    const selfSessionHarness = await createAppMcpHarness({
      CUT_MCP_SERVER_URL: baseUrl,
      CUT_MCP_SECRET: INTERNAL_SECRET,
      CUT_MCP_PROJECT_ID: projectId,
      CUT_MCP_SESSION_ID: dispatched.data.sessionId,
      CUT_MCP_DISPATCH_DEPTH: "0",
    });
    const selfBlocked = await selfSessionHarness.callTool<{ ok: boolean; code: string }>(
      "project_dispatch_task",
      {
        projectId,
        sessionId: dispatched.data.sessionId,
        agentId: "sandbox",
        prompt: "Infinite self loop attempt",
      },
    );
    expect(selfBlocked.isError).toBe(true);
    expect(selfBlocked.data.code).toBe("RECURSIVE_DISPATCH_BLOCKED");

    // Anti-recursion 2: Nested dispatch from an already-dispatched turn (depth >= 1) MUST be blocked!
    const nestedHarness = await createAppMcpHarness({
      CUT_MCP_SERVER_URL: baseUrl,
      CUT_MCP_SECRET: INTERNAL_SECRET,
      CUT_MCP_PROJECT_ID: projectId,
      CUT_MCP_SESSION_ID: "other-session-id",
      CUT_MCP_DISPATCH_DEPTH: "1",
    });
    const nestedBlocked = await nestedHarness.callTool<{ ok: boolean; code: string }>(
      "project_dispatch_task",
      {
        projectId,
        agentId: "sandbox",
        prompt: "Fork bomb attempt at depth 1",
      },
    );
    expect(nestedBlocked.isError).toBe(true);
    expect(nestedBlocked.data.code).toBe("RECURSIVE_DISPATCH_BLOCKED");
  });

  test("wires dual cut_studio + cut_app MCP configs across all 4 Agent adapters with RO auto-allow", () => {
    const cfgPath = join(rootDir, "cut-app-dual.json");
    writeFileSync(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          cut_studio: { command: "bun", args: ["/tmp/cli.js"], env: { CUT_MCP_PROJECT_ID: "p1" } },
          cut_app: { command: "bun", args: ["/tmp/cli.js", "--scope=app"], env: { CUT_MCP_PROJECT_ID: "p1" } },
        },
      }),
    );

    const entries = readCutMcpEntries(cfgPath);
    expect(Object.keys(entries).sort()).toEqual(["cut_app", "cut_studio"]);

    const acpServers = buildAcpMcpServers(entries);
    expect(acpServers.map((s) => s.name).sort()).toEqual(["cut_app", "cut_studio"]);
    expect(acpServers.find((s) => s.name === "cut_app")?.args).toContain("--scope=app");

    expect(isCutAppMcpToolCall({ title: "MCP Tool project_list" }, "call_mcp_tool", {})).toBe(true);
    expect(isCutAppReadOnlyMcpToolCall({ title: "MCP Tool project_list" }, "call_mcp_tool", {})).toBe(true);
    expect(isCutAppReadOnlyMcpToolCall({ title: "MCP Tool library_audit" }, "call_mcp_tool", {})).toBe(true);
    expect(isCutAppReadOnlyMcpToolCall({ title: "MCP Tool project_manage" }, "call_mcp_tool", {})).toBe(false);
    expect(isCutAppReadOnlyMcpToolCall({ title: "MCP Tool project_dispatch_task" }, "call_mcp_tool", {})).toBe(false);

    const fakeCtx = {
      session: { permissionMode: "auto", model: "default", cliSessionId: null },
      mcpConfigPath: cfgPath,
    } as never;
    const claudeArgs = buildClaudeArgs(fakeCtx);
    const allowedIdx = claudeArgs.indexOf("--allowedTools");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__cut_app__*");
    expect(claudeArgs[allowedIdx + 1]).toContain("mcp__cut_studio__*");

    const codexArgs = buildCodexExecArgs(fakeCtx);
    expect(codexArgs.join(" ")).toContain("mcp_servers.cut_app.command");
    expect(codexArgs.join(" ")).toContain("mcp_servers.cut_studio.command");

    const prompt = buildAgentPrompt({ prompt: "整理全局素材库并检查当前项目配置", playheadTime: 1.5 });
    expect(prompt).toContain("cut_app");
    expect(prompt).toContain("library_batch_organize");
    expect(prompt).toContain("project_brand");
    expect(prompt).not.toContain("project_configure");
  });

  test("handles brand_upsert_kit numeric headlineWeight/motion/role aliases, blank-mode script.md, attribute-order-independent index.html sync, REST library audit/batch-organize, and library_preview stream sanitization", async () => {
    const { callTool } = await createAppMcpHarness();

    // 1. All 4 official presets in schema must resolve via brand_get_kit
    for (const presetId of [
      "obsidian-studio",
      "warm-paper",
      "biennale-yellow",
      "electric-cobalt",
    ]) {
      const presetRes = await callTool<{ ok: boolean; preset: { id: string } }>("brand_get_kit", {
        presetId,
      });
      expect(presetRes.isError).toBe(false);
      expect(presetRes.data.preset.id).toBe(presetId);
    }

    // 2. brand_upsert_kit with numeric headlineWeight, alias color roles, and canonical/alias motion specs
    const customBrand = await callTool<{
      ok: boolean;
      brandKit: {
        id: string;
        colors: Array<{ role: string; hex: string }>;
        typography: { headlineWeight: string; displayFont: string };
        motion: { pacing: string; defaultEase: string };
      };
    }>("brand_upsert_kit", {
      name: "Strict Schema Brand",
      colors: [
        { role: "ground", hex: "#0b0d12", name: "Ground" },
        { role: "ink", hex: "#f8fafc", name: "Ink" },
        { role: "muted", hex: "#94a3b8", name: "Muted" },
        { role: "accent", hex: "#10b981", name: "Emerald" },
      ],
      typography: {
        displayFont: "Noto Sans SC",
        headlineWeight: 800,
      },
      motion: {
        pacing: "cinematic",
        defaultEase: "expo.out",
        notes: "Deliberate editorial holds",
      },
    });
    expect(customBrand.isError).toBe(false);
    expect(customBrand.data.brandKit.typography.headlineWeight).toBe("800");
    expect(customBrand.data.brandKit.motion.pacing).toBe("cinematic");
    expect(customBrand.data.brandKit.motion.defaultEase).toBe("expo.out");
    expect(customBrand.data.brandKit.colors.map((c) => c.role)).toEqual([
      "background",
      "text",
      "neutral",
      "accent",
    ]);

    // Update motion via tempo/primaryEase aliases
    const aliasUpd = await callTool<{
      ok: boolean;
      brandKit: { motion: { pacing: string; defaultEase: string } };
    }>("brand_upsert_kit", {
      kitId: customBrand.data.brandKit.id,
      motion: {
        tempo: "kinetic",
        primaryEase: "power4.out",
      },
    });
    expect(aliasUpd.isError).toBe(false);
    expect(aliasUpd.data.brandKit.motion.pacing).toBe("snappy");
    expect(aliasUpd.data.brandKit.motion.defaultEase).toBe("power4.out");

    // 3. project_manage(create) in default 'blank' mode WITH script must persist script.md!
    const blankWithScript = await callTool<{
      ok: boolean;
      project: { id: string; dir: string };
    }>("project_manage", {
      action: "create",
      name: "Blank Mode With Script",
      aspectRatio: "16:9",
      script: "# Scene 1\nBlank mode still writes script.md reliably.",
    });
    expect(blankWithScript.isError).toBe(false);
    const bPid = blankWithScript.data.project.id;
    const bDir = blankWithScript.data.project.dir;
    expect(existsSync(join(bDir, "script.md"))).toBe(true);
    expect(readFileSync(join(bDir, "script.md"), "utf8")).toContain("Blank mode still writes script.md");

    // Also verify starter CLAUDE.md documents both cut_studio and cut_app
    expect(readFileSync(join(bDir, "CLAUDE.md"), "utf8")).toContain("cut_app");

    // Update starter 16:9 -> 9:16 and verify html/body CSS + viewport + #root all sync to 1080x1920!
    const sync916 = await callTool<{ ok: boolean }>("project_manage", {
      action: "update",
      projectId: bPid,
      aspectRatio: "9:16",
      duration: 20,
      syncIndexHtml: true,
    });
    expect(sync916.isError).toBe(false);
    const syncedStarterHtml = readFileSync(join(bDir, "index.html"), "utf8");
    expect(syncedStarterHtml).toContain('data-width="1080"');
    expect(syncedStarterHtml).toContain('data-height="1920"');
    expect(syncedStarterHtml).toContain('data-duration="20"');
    expect(syncedStarterHtml).toContain("width=1080, height=1920");
    expect(syncedStarterHtml).toContain("width: 1080px;");
    expect(syncedStarterHtml).toContain("height: 1920px;");

    // Write custom attribute order (data-width BEFORE data-composition-id="custom-hero") and update to 1:1
    writeFileSync(
      join(bDir, "index.html"),
      `<div id="root" data-width="1080" data-height="1920" data-duration="20" data-composition-id="custom-hero"></div>`,
      "utf8",
    );
    const sync11 = await callTool<{ ok: boolean }>("project_manage", {
      action: "update",
      projectId: bPid,
      aspectRatio: "1:1",
      duration: 9,
      syncIndexHtml: true,
    });
    expect(sync11.isError).toBe(false);
    const customAttrHtml = readFileSync(join(bDir, "index.html"), "utf8");
    expect(customAttrHtml).toContain('data-width="1080"');
    expect(customAttrHtml).toContain('data-height="1080"');
    expect(customAttrHtml).toContain('data-duration="9"');
    expect(customAttrHtml).toContain('data-composition-id="custom-hero"');

    // 4. REST /api/cut/library/audit & /api/cut/library/items/batch-organize endpoints
    const auditHttp = await fetch(`${baseUrl}/api/cut/library/audit`, {
      headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
    });
    expect(auditHttp.status).toBe(200);
    const auditJson = (await auditHttp.json()) as {
      totals: { items: number };
      gaps: { uncategorizedManagedCount: number };
    };
    expect(typeof auditJson.totals.items).toBe("number");
    expect(typeof auditJson.gaps.uncategorizedManagedCount).toBe("number");

    const itemsHttp = await fetch(`${baseUrl}/api/cut/library/items`, {
      headers: { Authorization: `Bearer ${MASTER_TOKEN}` },
    });
    const itemsJson = (await itemsHttp.json()) as { items: Array<{ id: string }> };
    expect(itemsJson.items.length).toBeGreaterThan(0);

    const batchHttp = await fetch(`${baseUrl}/api/cut/library/items/batch-organize`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${MASTER_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        itemIds: [itemsJson.items[0]!.id],
        addTags: ["REST批量标签"],
      }),
    });
    expect(batchHttp.status).toBe(200);
    const batchJson = (await batchHttp.json()) as { ok: boolean; updatedCount: number };
    expect(batchJson.ok).toBe(true);
    expect(batchJson.updatedCount).toBe(1);

    // 5. sanitizeStreamEventPayload extracts inline mediaPreviews from library_preview while stripping _mcpImages
    const sanitized = sanitizeStreamEventPayload("tool_call_result", {
      callId: "c1",
      toolName: "mcp__cut_app__library_preview",
      ok: true,
      result: {
        ok: true,
        itemId: "lib-abc123",
        title: "发布会开场镜头",
        previewUrl: "/api/cut/library/items/lib-abc123/contact-sheet",
        _mcpImages: [{ data: "A".repeat(2048), mimeType: "image/jpeg" }],
      },
    });
    const previews = sanitized.mediaPreviews as Array<{ kind: string; url: string; label?: string }>;
    expect(Array.isArray(previews)).toBe(true);
    expect(previews[0]?.kind).toBe("image");
    expect(previews[0]?.url).toBe("/api/cut/library/items/lib-abc123/contact-sheet");
    expect(previews[0]?.label).toBe("发布会开场镜头");
    expect((sanitized.result as Record<string, unknown>)._mcpImages).toBeUndefined();
  });

  test("covers nullable library schemas, root self-rename guard, batch filename collision suffixing + partial-failure disk rollback, preset push_to_global, files[] top-level tags, and data-fps sync", async () => {
    const { mcp, responses, callTool } = await createAppMcpHarness();

    // 1. Verify library_* JSON Schemas permit null on folderId / parentId / color for strict clients
    await mcp.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 900, method: "tools/list" }));
    const listResp = responses.pop()!.result as {
      tools: Array<{ name: string; inputSchema: { properties: Record<string, { type: unknown }> } }>;
    };
    const searchTool = listResp.tools.find((t) => t.name === "library_search")!;
    const manageFolderTool = listResp.tools.find((t) => t.name === "library_manage_folder")!;
    const saveFromProjTool = listResp.tools.find((t) => t.name === "library_save_from_project")!;
    expect(searchTool.inputSchema.properties.folderId?.type).toEqual(["string", "null"]);
    expect(manageFolderTool.inputSchema.properties.parentId?.type).toEqual(["string", "null"]);
    expect(manageFolderTool.inputSchema.properties.color?.type).toEqual(["string", "null"]);
    expect(saveFromProjTool.inputSchema.properties.folderId?.type).toEqual(["string", "null"]);

    // 2. library_ingest_files with files[] + top-level tags & defaultRoleTag, placed at managed root (folderId: null)
    const rootClipPath = join(stagingDir, "root-self-guard.png");
    writeFileSync(rootClipPath, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    const rootIngest = await callTool<{
      ok: boolean;
      items: Array<{ id: string; filename: string; relativePath: string; tags: string[]; defaultRoleTag: string }>;
    }>("library_ingest_files", {
      files: [{ path: rootClipPath, title: "Root Guard PNG" }],
      folderId: null,
      tags: ["顶层简写标签"],
      sharedTags: ["共享标签"],
      defaultRoleTag: "构图",
    });
    expect(rootIngest.isError).toBe(false);
    const rootItem = rootIngest.data.items[0]!;
    expect(rootItem.filename).toBe("root-self-guard.png");
    expect(rootItem.tags).toEqual(expect.arrayContaining(["顶层简写标签", "共享标签"]));
    expect(rootItem.defaultRoleTag).toBe("构图");

    // Both folderId: null and folderId: "__root__" in library_search find uncategorized root items
    const searchNull = await callTool<{ ok: boolean; items: Array<{ id: string }> }>(
      "library_search",
      { rootId: "managed-default", folderId: null },
    );
    expect(searchNull.isError).toBe(false);
    expect(searchNull.data.items.some((i) => i.id === rootItem.id)).toBe(true);

    const searchRootSentinel = await callTool<{ ok: boolean; items: Array<{ id: string }> }>(
      "library_search",
      { rootId: "managed-default", folderId: "__root__" },
    );
    expect(searchRootSentinel.isError).toBe(false);
    expect(searchRootSentinel.data.items.some((i) => i.id === rootItem.id)).toBe(true);

    // Passing folderId: "" or "__root__" via REST PATCH / batch-organize on a root item MUST NOT self-collide into root-self-guard-2.png!
    const patchRootRes = await fetch(`${baseUrl}/api/cut/library/items/${encodeURIComponent(rootItem.id)}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${MASTER_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ folderId: "", description: "保持原文件名的根目录更新" }),
    });
    expect(patchRootRes.status).toBe(200);
    const patchedRootJson = (await patchRootRes.json()) as { item: { filename: string; relativePath: string } };
    expect(patchedRootJson.item.filename).toBe("root-self-guard.png");
    expect(patchedRootJson.item.relativePath).toBe("root-self-guard.png");

    // 3. Batch filename collision suffixing (name-2.ext) + atomic disk & SQLite rollback on partial failure!
    const subSrcA = join(stagingDir, "col-src-a");
    const subSrcB = join(stagingDir, "col-src-b");
    mkdirSync(subSrcA, { recursive: true });
    mkdirSync(subSrcB, { recursive: true });
    const sameNameA = join(subSrcA, "collision-clip.png");
    const sameNameB = join(subSrcB, "collision-clip.png");
    writeFileSync(sameNameA, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    writeFileSync(sameNameB, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    const fldA = (
      await callTool<{ folder: { id: string } }>("library_manage_folder", {
        action: "create",
        name: "碰撞源目录A",
      })
    ).data.folder.id;
    const fldB = (
      await callTool<{ folder: { id: string } }>("library_manage_folder", {
        action: "create",
        name: "碰撞源目录B",
      })
    ).data.folder.id;
    const fldDest = (
      await callTool<{ folder: { id: string } }>("library_manage_folder", {
        action: "create",
        name: "碰撞合并目标目录",
      })
    ).data.folder.id;

    const ingA = await callTool<{ items: Array<{ id: string; relativePath: string }> }>(
      "library_ingest_files",
      { files: [{ path: sameNameA, folderId: fldA }] },
    );
    const ingB = await callTool<{ items: Array<{ id: string; relativePath: string }> }>(
      "library_ingest_files",
      { files: [{ path: sameNameB, folderId: fldB }] },
    );
    const itemA = ingA.data.items[0]!;
    const itemB = ingB.data.items[0]!;
    const managedFilesDir = join(rootDir, "library", "files");
    expect(existsSync(join(managedFilesDir, itemA.relativePath))).toBe(true);
    expect(existsSync(join(managedFilesDir, itemB.relativePath))).toBe(true);

    // Partial failure mid-batch: move itemA & itemB into fldDest, then fail on 3rd patch pointing to nonexistent folder!
    const failedBatch = await callTool<{ ok: boolean; code: string }>("library_batch_organize", {
      patches: [
        { itemId: itemA.id, folderId: fldDest },
        { itemId: itemB.id, folderId: fldDest },
        { itemId: rootItem.id, folderId: "fld-does-not-exist" },
      ],
    });
    expect(failedBatch.isError).toBe(true);
    expect(failedBatch.data.code).toBe("FOLDER_NOT_FOUND");
    // Verify BOTH disk files and SQLite records rolled back cleanly to fldA & fldB!
    expect(existsSync(join(managedFilesDir, itemA.relativePath))).toBe(true);
    expect(existsSync(join(managedFilesDir, itemB.relativePath))).toBe(true);
    expect(existsSync(join(managedFilesDir, "碰撞合并目标目录", "collision-clip.png"))).toBe(false);
    expect(existsSync(join(managedFilesDir, "碰撞合并目标目录", "collision-clip-2.png"))).toBe(false);
    const afterRollbackA = await callTool<{ item: { folderId: string; relativePath: string } }>(
      "library_get_item",
      { itemId: itemA.id },
    );
    expect(afterRollbackA.data.item.folderId).toBe(fldA);

    // Now run the valid collision batch: both identical filenames move into fldDest as collision-clip.png and collision-clip-2.png!
    const okCollisionBatch = await callTool<{ ok: boolean; updatedCount: number }>(
      "library_batch_organize",
      {
        itemIds: [itemA.id, itemB.id],
        folderId: fldDest,
      },
    );
    expect(okCollisionBatch.isError).toBe(false);
    expect(okCollisionBatch.data.updatedCount).toBe(2);
    expect(existsSync(join(managedFilesDir, "碰撞合并目标目录", "collision-clip.png"))).toBe(true);
    expect(existsSync(join(managedFilesDir, "碰撞合并目标目录", "collision-clip-2.png"))).toBe(true);

    // 4. project_configure(brand_kit, push_to_global) works on preset-seeded project WITHOUT newGlobalKitName AND supports explicit brandKitId target, plus data-fps sync
    const presetProj = await callTool<{ project: { id: string; dir: string } }>("project_manage", {
      action: "create",
      name: "预设品牌升级测试",
      brandPresetId: "biennale-yellow",
    });
    expect(presetProj.isError).toBe(false);
    const pPid = presetProj.data.project.id;
    const pDir = presetProj.data.project.dir;

    // Auto-promotes preset brand kit to a new Global Brand Kit without throwing NOT_LINKED_TO_GLOBAL
    const promoted = await callTool<{
      ok: boolean;
      savedGlobalKit: { id: string; name: string; version: number };
      syncStatus: string;
    }>("project_configure", {
      projectId: pPid,
      target: "brand_kit",
      action: "push_to_global",
    });
    expect(promoted.isError).toBe(false);
    expect(promoted.data.savedGlobalKit.id).toContain("bk_");
    expect(promoted.data.syncStatus).toBe("synced");

    // Also push into another explicit target Global Brand Kit via brandKitId
    const anotherGlobal = await callTool<{ brandKit: { id: string; version: number } }>(
      "brand_upsert_kit",
      { name: "显式目标全局品牌" },
    );
    const pushExplicit = await callTool<{
      ok: boolean;
      savedGlobalKit: { id: string; version: number };
    }>("project_configure", {
      projectId: pPid,
      target: "brand_kit",
      action: "push_to_global",
      brandKitId: anotherGlobal.data.brandKit.id,
    });
    expect(pushExplicit.isError).toBe(false);
    expect(pushExplicit.data.savedGlobalKit.id).toBe(anotherGlobal.data.brandKit.id);
    expect(pushExplicit.data.savedGlobalKit.version).toBe(2);

    // Updating fps writes data-fps="60" onto #root in index.html
    const fpsUpd = await callTool<{ ok: boolean; project: { fps: number } }>("project_manage", {
      action: "update",
      projectId: pPid,
      fps: 60,
      syncIndexHtml: true,
    });
    expect(fpsUpd.isError).toBe(false);
    expect(fpsUpd.data.project.fps).toBe(60);
    expect(readFileSync(join(pDir, "index.html"), "utf8")).toContain('data-fps="60"');
  });
});
