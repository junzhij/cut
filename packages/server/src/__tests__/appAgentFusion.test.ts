import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  AgentOrchestrator,
  buildAgentPrompt,
  buildAntigravityAcpArgs,
  buildClaudeArgs,
  buildCodexExecArgs,
  evaluateAgentToolBoundary,
} from "@cut/agent-bridge";
import type {
  AgentStreamEvent,
  AgentTurn,
  ChatSession,
  DispatchedSubtaskTelemetry,
} from "@cut/shared";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { initSchema } from "../db/schema.js";
import { SessionsRepo } from "../db/sessionsRepo.js";
import { startCutServer, type CutRunningServer } from "../index.js";
import { ensureAppAgentWorkspace } from "../mcp/appAgentWorkspace.js";

const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

function makeSyntheticMp4(outPath: string): void {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.2:size=320x180:rate=24",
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

async function waitForCondition<T>(
  check: () => Promise<T | null | false> | T | null | false,
  timeoutMs = 25_000,
  intervalMs = 80,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const val = await check();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `Condition timed out after ${timeoutMs}ms${lastErr ? `: ${String(lastErr)}` : ""}`,
  );
}

describe("Application-Level Producer Agent Full-Site Fusion (Schema Migration, Sandbox Boundary, Undo Journal & 1→N Matrix Telemetry)", () => {
  let rootDir = "";
  let prevFsRoots: string | undefined;
  let prevEnableSandbox: string | undefined;
  let server: CutRunningServer | null = null;
  let baseUrl = "";
  const MASTER_TOKEN = "app-agent-fusion-test-token";

  beforeAll(async () => {
    rootDir = mkdtempSync(join(tmpdir(), "cut-app-agent-fusion-"));
    prevFsRoots = process.env.CUT_FS_ROOTS;
    prevEnableSandbox = process.env.CUT_ENABLE_SANDBOX;
    process.env.CUT_FS_ROOTS = [homedir(), rootDir].join(delimiter);
    process.env.CUT_ENABLE_SANDBOX = "1";

    const tokenFilePath = join(rootDir, "auth.token");
    writeFileSync(tokenFilePath, `${MASTER_TOKEN}\n`, { mode: 0o600 });

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: MASTER_TOKEN,
      tokenFilePath,
      settingsKeyFile: join(rootDir, "settings.key"),
      dbPath: join(rootDir, "cut.db"),
      projectsDir: join(rootDir, "projects"),
      snapshotsDir: join(rootDir, "snapshots"),
      brandKitsDir: join(rootDir, "brand-kits"),
      libraryDir: join(rootDir, "global-library"),
      historyRoot: join(rootDir, "history"),
      skillsDir: "/mnt/data/home/junzhi/cut/.agents/skills",
    });
    baseUrl = server.origin;
  }, 45_000);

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

  async function apiJson<T = Record<string, unknown>>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${MASTER_TOKEN}`,
        ...(init.body && !(init.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...(init.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  test("1. Losslessly migrates legacy pre-Phase-1 SQLite databases, enforces scope CHECK constraint, and isolates app sessions from project cascade deletes", () => {
    const legacyDbPath = join(rootDir, "legacy-pre-app-scope.db");
    const db = new Database(legacyDbPath, { create: true });
    db.exec("PRAGMA foreign_keys = ON;");

    // Authentic pre-Phase-1 schema without chat_sessions.scope, nullable project_id, or agent_turns.app_summary_json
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
      CREATE TABLE chat_sessions (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL DEFAULT 'sandbox',
        model TEXT NOT NULL DEFAULT 'default',
        permission_mode TEXT NOT NULL DEFAULT 'auto',
        thinking_effort TEXT NOT NULL DEFAULT 'medium',
        cli_session_id TEXT,
        active_skills_json TEXT NOT NULL DEFAULT '[]',
        is_running INTEGER NOT NULL DEFAULT 0,
        last_seq INTEGER NOT NULL DEFAULT 2,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE agent_turns (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        seq_start INTEGER NOT NULL,
        seq_end INTEGER,
        status TEXT NOT NULL,
        prompt TEXT NOT NULL,
        pending_edits_json TEXT NOT NULL DEFAULT '[]',
        mentions_json TEXT NOT NULL DEFAULT '[]',
        pre_snapshot_oid TEXT,
        post_snapshot_oid TEXT,
        diff_summary_json TEXT,
        agent_id TEXT NOT NULL,
        model TEXT,
        usage_json TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE TABLE stream_events (
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        turn_id TEXT,
        type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      CREATE TABLE permission_rules (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        command_pattern TEXT,
        decision TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE permission_requests (
        request_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
        turn_id TEXT NOT NULL,
        tool_name TEXT NOT NULL,
        command TEXT,
        file_path TEXT,
        description TEXT,
        risk_level TEXT NOT NULL DEFAULT 'medium',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        resolved_at INTEGER
      );
    `);

    const now = Date.now();
    db.query(
      `INSERT INTO projects (id, name, slug, dir, source, created_at, updated_at)
       VALUES ('proj-legacy', 'Legacy Project', 'legacy-project', '/tmp/legacy-proj', 'managed', ?, ?)`,
    ).run(now, now);
    db.query(
      `INSERT INTO chat_sessions (id, project_id, title, created_at, updated_at)
       VALUES ('sess-legacy', 'proj-legacy', 'Legacy Director Session', ?, ?)`,
    ).run(now, now);
    db.query(
      `INSERT INTO agent_turns (id, session_id, seq_start, seq_end, status, prompt, agent_id, created_at, completed_at)
       VALUES ('turn-legacy', 'sess-legacy', 1, 2, 'completed', 'Build legacy hero', 'sandbox', ?, ?)`,
    ).run(now, now);
    db.query(
      `INSERT INTO stream_events (session_id, seq, turn_id, type, payload_json, created_at)
       VALUES ('sess-legacy', 1, 'turn-legacy', 'text_delta', '{"text":"hello"}', ?)`,
    ).run(now);
    db.query(
      `INSERT INTO permission_rules (id, session_id, tool_name, command_pattern, decision, created_at)
       VALUES ('rule-legacy', 'sess-legacy', 'Bash', 'ls*', 'allow_session', ?)`,
    ).run(now);
    db.query(
      `INSERT INTO permission_requests (request_id, session_id, turn_id, tool_name, status, created_at, resolved_at)
       VALUES ('perm-legacy', 'sess-legacy', 'turn-legacy', 'Bash', 'allow_once', ?, ?)`,
    ).run(now, now);

    // Run schema migration
    initSchema(db);
    const repo = new SessionsRepo(db);

    const migratedProjSess = repo.getById("sess-legacy");
    expect(migratedProjSess).not.toBeNull();
    expect(migratedProjSess?.scope).toBe("project");
    expect(migratedProjSess?.projectId).toBe("proj-legacy");
    expect(repo.listTurns("sess-legacy")).toHaveLength(1);
    expect(repo.listStreamEventsAfterSeq("sess-legacy", 0)).toHaveLength(1);
    expect(repo.listPermissionRules("sess-legacy")).toHaveLength(1);

    // Verify CHECK ((scope = 'app' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
    expect(() =>
      db
        .query(
          `INSERT INTO chat_sessions (id, scope, project_id, title, created_at, updated_at)
           VALUES ('bad-app', 'app', 'proj-legacy', 'Invalid App With Project', ?, ?)`,
        )
        .run(now, now),
    ).toThrow();
    expect(() =>
      db
        .query(
          `INSERT INTO chat_sessions (id, scope, project_id, title, created_at, updated_at)
           VALUES ('bad-proj', 'project', NULL, 'Invalid Project Without ID', ?, ?)`,
        )
        .run(now, now),
    ).toThrow();

    // Create an app-scoped session & turn
    const appSession = repo.create({
      id: "sess-app-global",
      scope: "app",
      projectId: null,
      title: "总制片会话",
    });
    expect(appSession.scope).toBe("app");
    expect(appSession.projectId).toBeNull();

    const appTurn = repo.createTurn({
      id: "turn-app-1",
      sessionId: appSession.id,
      seqStart: 1,
      prompt: "盘点全局工程",
      pendingEdits: [],
      mentions: [],
      agentId: "sandbox",
    });
    repo.appendStreamEvent(appSession.id, appTurn.id, "text_delta", { text: "全局盘点完成" });

    // Deleting the legacy project MUST cascade-delete sess-legacy while leaving sess-app-global 100% intact
    db.query("DELETE FROM projects WHERE id = 'proj-legacy'").run();

    expect(repo.getById("sess-legacy")).toBeNull();
    expect(repo.listTurns("sess-legacy")).toHaveLength(0);
    expect(repo.getById("sess-app-global")).not.toBeNull();
    expect(repo.listAppSessions()).toHaveLength(1);
    expect(repo.listTurns("sess-app-global")).toHaveLength(1);
    expect(repo.listStreamEventsAfterSeq("sess-app-global", 0)).toHaveLength(1);

    db.close();
  });

  test("2. Enforces ~/.cut/app-agent/ sandbox isolation, cut_app-only MCP config, CLI flag hardening, and secret/path boundary guardrails", () => {
    const appAgentDir = ensureAppAgentWorkspace({ dbPath: join(rootDir, "cut.db") });
    expect(existsSync(appAgentDir)).toBe(true);
    expect(existsSync(join(appAgentDir, "notes"))).toBe(true);
    expect(existsSync(join(appAgentDir, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(appAgentDir, "CLAUDE.md"))).toBe(true);
    expect(readFileSync(join(appAgentDir, "AGENTS.md"), "utf8")).toContain("cut_app");

    // Verify AgentOrchestrator.writeSessionMcpConfigs separates app vs project scope
    const mcpCfgDir = join(rootDir, "mcp-cfg-test");
    const dummyOrch = new AgentOrchestrator({
      store: {
        getSession: () => null,
        updateSession: () => {},
        createTurn: () => {
          throw new Error("unused");
        },
        updateTurn: () => {},
        appendEvent: () => {
          throw new Error("unused");
        },
        getPermissionRule: () => null,
        savePermissionRule: () => {},
      },
      getProjectContext: () => null,
      mcpServerUrl: "http://127.0.0.1:4310",
      mcpSecret: "sec-test",
      mcpConfigsDir: mcpCfgDir,
    });

    const appCfg = dummyOrch.writeSessionMcpConfigs("sess-app-cfg", null, 0, "app");
    const appJson = JSON.parse(readFileSync(appCfg.mcpConfigPath, "utf8")) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(Object.keys(appJson.mcpServers)).toEqual(["cut_app"]);
    expect(appJson.mcpServers.cut_app?.args).toContain("--scope=app");
    expect(appJson.mcpServers.cut_app?.env.CUT_MCP_PROJECT_ID).toBeUndefined();
    expect(appJson.mcpServers.cut_app?.env.CUT_MCP_SESSION_ID).toBe("sess-app-cfg");
    expect(appJson.mcpServers.cut_app?.env.CUT_MCP_DISPATCH_DEPTH).toBe("0");

    const appOpenCodeJson = JSON.parse(readFileSync(appCfg.openCodeConfigPath, "utf8")) as {
      mcp: Record<string, unknown>;
      permission?: Record<string, string>;
    };
    expect(Object.keys(appOpenCodeJson.mcp)).toEqual(["cut_app"]);
    expect(appOpenCodeJson.permission?.external_directory).toBe("deny");

    // Verify CLI flags in app scope never pass dangerous bypass flags even when permissionMode === "full_access"
    const fakeAppSession: ChatSession = {
      id: "sess-app-cli",
      scope: "app",
      projectId: null,
      title: "App Producer",
      agentId: "claude",
      model: "default",
      permissionMode: "full_access",
      thinkingEffort: "medium",
      activeSkills: [],
      isRunning: false,
      lastSeq: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const fakeCtx = {
      projectId: null,
      projectDir: appAgentDir,
      session: fakeAppSession,
      turn: {
        id: "t1",
        sessionId: "sess-app-cli",
        seqStart: 1,
        status: "running" as const,
        prompt: "hi",
        pendingEdits: [],
        mentions: [],
        agentId: "claude" as const,
        createdAt: Date.now(),
      },
      prompt: "hi",
      mcpConfigPath: appCfg.mcpConfigPath,
      abortSignal: new AbortController().signal,
      requestPermission: async () => "allow_once" as const,
      emit: () => {},
    };

    const claudeArgs = buildClaudeArgs(fakeCtx);
    expect(claudeArgs).not.toContain("--dangerously-skip-permissions");
    expect(claudeArgs.join(" ")).toContain("mcp__cut_app__*");
    expect(claudeArgs.join(" ")).not.toContain("mcp__cut_studio__*");

    const codexArgs = buildCodexExecArgs(fakeCtx, appJson.mcpServers);
    expect(codexArgs).not.toContain("--dangerously-bypass-approvals-and-sandbox");

    const agArgs = buildAntigravityAcpArgs("full_access", [], "app");
    expect(agArgs).not.toContain("--dangerously-skip-permissions");

    // Verify evaluateAgentToolBoundary blocks secrets & out-of-sandbox native file writes
    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Read",
        filePath: join(rootDir, "auth.token"),
      }),
    ).toMatchObject({ allowed: false, code: "PROTECTED_CUT_SECRET" });

    expect(
      evaluateAgentToolBoundary({
        session: { scope: "project", projectId: "p1" },
        workspaceDir: join(rootDir, "projects", "p1"),
        toolName: "Bash",
        command: "cat ~/.cut/settings.key && sqlite3 ~/.cut/cut.db .tables",
      }),
    ).toMatchObject({ allowed: false, code: "PROTECTED_CUT_SECRET" });

    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Write",
        filePath: join(rootDir, "projects", "some-proj", "index.html"),
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });

    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Write",
        filePath: join(appAgentDir, "notes", "matrix-plan.md"),
      }),
    ).toEqual({ allowed: true });

    // Hardened Attack 3 guardrails: shell metacharacters, wildcards, parent `..` grep/ls, `~/` home expansion, symlinks & patches
    for (const cmd of [
      "cat ../auth.token;echo ok",
      "base64 ../auth.token|cat",
      "(cat ../settings.key)",
      "cat ../auth*",
      "cat ../*.token",
      "sqlite3 ../cut.d? .tables",
      "ls -la ..",
      "cat ~/.cut/settings*",
      "echo ../auth.token | base64 -d",
    ]) {
      expect(
        evaluateAgentToolBoundary({
          session: fakeAppSession,
          workspaceDir: appAgentDir,
          toolName: "Bash",
          command: cmd,
        }),
      ).toMatchObject({ allowed: false, code: "PROTECTED_CUT_SECRET" });
    }

    // Directory-level Grep/LS/Glob/Read on `..` (parent Cut host dir) or `~/.cut` is strictly blocked
    for (const toolName of ["Grep", "Glob", "LS", "Read"]) {
      expect(
        evaluateAgentToolBoundary({
          session: fakeAppSession,
          workspaceDir: appAgentDir,
          toolName,
          args: { path: ".." },
        }),
      ).toMatchObject({ allowed: false, code: "PROTECTED_CUT_SECRET" });
    }

    // Legitimate Read on external `.agents/skills/**/SKILL.md` remains allowed
    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Read",
        filePath: "/mnt/data/home/junzhi/cut/.agents/skills/hyperframes/SKILL.md",
      }),
    ).toEqual({ allowed: true });

    // Tilde (`~/`) expansion, symlink escape, patch headers, Codex fileChange, and missing-path write fail-closed
    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Write",
        filePath: "~/outside-escape.html",
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });

    const outsideSymlinkTarget = join(rootDir, "outside-symlink-dir");
    mkdirSync(outsideSymlinkTarget, { recursive: true });
    const symlinkInNotes = join(appAgentDir, "notes", "escaped-link");
    if (!existsSync(symlinkInNotes)) {
      symlinkSync(outsideSymlinkTarget, symlinkInNotes);
    }
    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Write",
        filePath: "notes/escaped-link/index.html",
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });
    rmSync(symlinkInNotes, { force: true });

    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "apply_patch",
        args: { patch: "*** Begin Patch\n*** Add File: ../outside.txt\n+pwn\n*** End Patch" },
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });

    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "item/fileChange/requestApproval",
        args: { changes: [{ path: join(rootDir, "projects", "p1", "index.html") }] },
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });

    expect(
      evaluateAgentToolBoundary({
        session: fakeAppSession,
        workspaceDir: appAgentDir,
        toolName: "Write",
        args: {},
      }),
    ).toMatchObject({ allowed: false, code: "APP_SCOPE_OUTSIDE_SANDBOX" });

    // Claude AUTO_ALLOWED_TOOLS_APP must NOT auto-allow unscoped Glob/Grep/LS bypassing can_use_tool
    expect(claudeArgs.join(" ")).not.toMatch(/--allowedTools [^ ]*\bGrep\b/);
    expect(claudeArgs.join(" ")).not.toMatch(/--allowedTools [^ ]*\bGlob\b/);
    expect(claudeArgs.join(" ")).not.toMatch(/--allowedTools [^ ]*\bLS\b/);

    // Verify buildAgentPrompt for scope="app" injects Producer Context, Active View Context, and resolved @mentions
    const builtPrompt = buildAgentPrompt({
      scope: "app",
      prompt: "把 @launch.mp4 整理进 @精选目录 并套用 @曜石规范 #matrix-suite",
      mentions: [
        {
          id: "library:lib_1",
          trigger: "@",
          kind: "library",
          label: "launch.mp4",
          value: "lib_1",
        },
        {
          id: "library_folder:fld_1",
          trigger: "@",
          kind: "library_folder",
          label: "精选目录",
          value: "fld_1",
        },
        {
          id: "brand_kit:bk_1",
          trigger: "@",
          kind: "brand_kit",
          label: "曜石规范",
          value: "bk_1",
        },
      ],
      appContext: {
        appAgentDir,
        totalProjects: 3,
        recentProjects: [],
        brandKits: [
          {
            id: "bk_1",
            name: "曜石规范",
            tagline: "High contrast",
            version: 1,
            primaryHexes: ["#090b10", "#22c55e"],
            displayFont: "Inter",
          },
        ],
        library: {
          roots: [{ id: "root_m", name: "Managed", kind: "managed", readOnly: false, itemCount: 5 }],
          totalItems: 5,
          totalFolders: 1,
          auditGaps: { uncategorized: 2, missingDescription: 3, untagged: 2, duplicates: 0 },
        },
        resolveMentionDetail: (m) => `resolved:${m.kind}:${m.value}`,
      },
      appViewContext: {
        surface: "library_modal",
        libraryContext: {
          folderId: "fld_1",
          folderPath: "精选目录",
          selectedItemIds: ["lib_1"],
        },
      },
    });
    expect(builtPrompt).toContain("## Cut Application Producer Context");
    expect(builtPrompt).toContain("## Active User View Context");
    expect(builtPrompt).toContain("resolved:library:lib_1");
    expect(builtPrompt).toContain("resolved:library_folder:fld_1");
    expect(builtPrompt).toContain("resolved:brand_kit:bk_1");
    expect(builtPrompt).toContain("#matrix-suite");
  });

  test("3. Records AppUndoJournal snapshots across library moves/metadata, folders, brand kits & project configs and restores 100% on Turn Undo while upholding Zero Physical Delete", async () => {
    // Seed 2 assets into Global Library
    const stagingDir = join(rootDir, "undo-staging");
    mkdirSync(stagingDir, { recursive: true });
    const seedMp4 = join(stagingDir, "raw-clip-01.mp4");
    const seedPng = join(stagingDir, "raw-poster-01.png");
    makeSyntheticMp4(seedMp4);
    writeFileSync(seedPng, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    const rootsRes = await apiJson<{ roots: Array<{ id: string; kind: string; dir: string }> }>(
      "/api/cut/library/roots",
    );
    const managedRootAbs = rootsRes.data.roots.find((r) => r.kind === "managed")!.dir;

    const ingestRes = await apiJson<{
      origin: string;
      result: {
        items: Array<{
          id: string;
          title: string;
          description: string;
          tags: string[];
          folderId: string | null;
          relativePath: string;
        }>;
      };
    }>("/internal/mcp/app/invoke", {
      method: "POST",
      body: JSON.stringify({
        toolName: "library_ingest_files",
        args: { paths: [seedMp4, seedPng], tags: ["原始标签"] },
      }),
    });
    expect(ingestRes.status).toBe(200);
    const resultObj = ingestRes.data.result;
    const itemA = resultObj.items[0]!;
    const itemB = resultObj.items[1]!;
    const origItemAAbsPath = join(managedRootAbs, itemA.relativePath);
    expect(itemA.folderId).toBeNull();
    expect(existsSync(origItemAAbsPath)).toBe(true);

    // Seed an existing Global Brand Kit v1
    const brandCreate = await apiJson<{ brandKit: { id: string; version: number; colors: Array<{ role: string; hex: string }> } }>(
      "/api/brand-kits",
      {
        method: "POST",
        body: JSON.stringify({
          source: "blank",
          name: "初始品牌 v1",
          locale: "zh-CN",
        }),
      },
    );
    expect(brandCreate.status).toBe(201);
    const brandId = brandCreate.data.brandKit.id;
    const origAccent =
      brandCreate.data.brandKit.colors.find((c) => c.role === "accent")?.hex ?? "";

    // Seed an existing Project with initial specs & script
    const projCreate = await apiJson<{ project: { id: string; dir: string; aspectRatio: string; duration: number } }>(
      "/api/cut/projects",
      {
        method: "POST",
        body: JSON.stringify({
          name: "待调整工程",
          mode: "script",
          script: "[00:00] 原始第一版脚本内容",
          aspectRatio: "16:9",
          duration: 10,
        }),
      },
    );
    expect(projCreate.status).toBe(201);
    const targetProj = projCreate.data.project;

    // Create an App Producer Session
    const appSessRes = await apiJson<{ session: ChatSession }>("/api/cut/app/sessions", {
      method: "POST",
      body: JSON.stringify({ title: "回退测试总制片会话", agentId: "sandbox" }),
    });
    expect(appSessRes.status).toBe(201);
    const appSessId = appSessRes.data.session.id;

    // Execute an App Turn via SandboxAdapter that updates the Brand Kit AND organizes the 2 selected library items into a new folder
    const sendRes = await apiJson<{ action: string; turnId: string }>(
      `/api/cut/sessions/${appSessId}/messages`,
      {
        method: "POST",
        body: JSON.stringify({
          prompt: `请微调更新当前品牌规范「初始品牌 v1」的强调色为珊瑚红 #ef4444，并将勾选的 2 项素材归类到新建文件夹「春季归档」中补齐描述与标签。`,
          appViewContext: {
            surface: "library_modal",
            libraryContext: {
              selectedItemIds: [itemA.id, itemB.id],
            },
            brandContext: {
              selectedBrandKitId: brandId,
              selectedBrandName: "初始品牌 v1",
            },
          },
        }),
      },
    );
    expect(sendRes.status).toBe(200);
    const turnId = sendRes.data.turnId;

    // Wait for turn completion
    const completedTurn = await waitForCondition(async () => {
      const hist = await apiJson<{ turns: AgentTurn[] }>(
        `/api/cut/sessions/${appSessId}/history`,
      );
      const t = hist.data.turns.find((x) => x.id === turnId);
      return t && t.status === "completed" ? t : null;
    });

    expect(completedTurn.appSummary).toBeTruthy();
    expect(completedTurn.appSummary!.reversibleCount).toBeGreaterThanOrEqual(3);

    // Verify mutations actually happened on disk & in SQLite before undo
    const movedItemA = await apiJson<{
      item: { folderId: string | null; relativePath: string; title: string; tags: string[] };
    }>(`/api/cut/library/items/${itemA.id}`);
    expect(movedItemA.data.item.folderId).not.toBeNull();
    const createdFolderId = movedItemA.data.item.folderId!;
    const movedItemAAbsPath = join(managedRootAbs, movedItemA.data.item.relativePath);
    expect(movedItemAAbsPath).not.toBe(origItemAAbsPath);
    expect(existsSync(movedItemAAbsPath)).toBe(true);
    expect(movedItemA.data.item.tags).toContain("AI整理");

    const updatedBrand = await apiJson<{
      brandKit: { version: number; colors: Array<{ role: string; hex: string }> };
    }>(`/api/brand-kits/${brandId}`);
    expect(
      updatedBrand.data.brandKit.colors.find((c) => c.role === "accent")?.hex.toLowerCase(),
    ).toBe("#ef4444");

    // Also test project_manage(update) + project_configure(brand_kit, references, script) + non-reversible project_manage(create) in a second turn!
    // We can invoke via an active app turn or test Undo on Turn 1 right now:
    const undoRes = await apiJson<{
      ok: boolean;
      rolledBackTurnIds: string[];
      restoredCount: number;
      turns: AgentTurn[];
    }>(`/api/cut/sessions/${appSessId}/turns/${turnId}/undo`, {
      method: "POST",
    });
    expect(undoRes.status).toBe(200);
    expect(undoRes.data.ok).toBe(true);
    expect(undoRes.data.rolledBackTurnIds).toEqual([turnId]);
    expect(undoRes.data.restoredCount).toBeGreaterThanOrEqual(3);

    // 1) Physical disk file & metadata restored 100%
    const restoredItemA = await apiJson<{
      item: {
        folderId: string | null;
        relativePath: string;
        title: string;
        description: string;
        tags: string[];
      };
    }>(`/api/cut/library/items/${itemA.id}`);
    expect(restoredItemA.data.item.folderId).toBeNull();
    expect(restoredItemA.data.item.relativePath).toBe(itemA.relativePath);
    expect(existsSync(origItemAAbsPath)).toBe(true);
    expect(existsSync(movedItemAAbsPath)).toBe(false);
    expect(restoredItemA.data.item.title).toBe(itemA.title);
    expect(restoredItemA.data.item.description).toBe(itemA.description);
    expect(restoredItemA.data.item.tags).toEqual(["原始标签"]);

    // 2) Newly created folder (now empty after reverse-order item move-back) was cleanly removed
    const foldersAfterUndo = await apiJson<{ folders: Array<{ id: string }> }>(
      "/api/cut/library/folders",
    );
    expect(foldersAfterUndo.data.folders.some((f) => f.id === createdFolderId)).toBe(false);

    // 3) Brand Kit restored back to original accent hex
    const restoredBrand = await apiJson<{
      brandKit: { colors: Array<{ role: string; hex: string }> };
    }>(`/api/brand-kits/${brandId}`);
    expect(
      restoredBrand.data.brandKit.colors.find((c) => c.role === "accent")?.hex.toLowerCase(),
    ).toBe(origAccent.toLowerCase());

    // 4) Idempotency: undoing an already rolled-back turn returns 400
    const secondUndo = await apiJson<{ error: string }>(
      `/api/cut/sessions/${appSessId}/turns/${turnId}/undo`,
      { method: "POST" },
    );
    expect(secondUndo.status).toBe(400);

    // 5) Direct project_manage & project_configure journal undo test (verifying Zero Physical Delete on created project & copied reference file)
    const turn2Send = await apiJson<{ turnId: string }>(
      `/api/cut/sessions/${appSessId}/messages`,
      {
        method: "POST",
        body: JSON.stringify({
          prompt: `围绕「零删除验证工程」创建一个新的 1:1 视频项目并派发。`,
        }),
      },
    );
    expect(turn2Send.status).toBe(200);
    const turn2Done = await waitForCondition(async () => {
      const hist = await apiJson<{ turns: AgentTurn[] }>(
        `/api/cut/sessions/${appSessId}/history`,
      );
      const t = hist.data.turns.find((x) => x.id === turn2Send.data.turnId);
      return t && t.status === "completed" ? t : null;
    });
    expect(turn2Done.appSummary!.counts.projectsCreated).toBeGreaterThanOrEqual(1);
    expect(turn2Done.appSummary!.nonReversibleCount).toBeGreaterThanOrEqual(1);

    // Original targetProj remained untouched
    const allProjsCheck = await apiJson<{ projects: Array<{ id: string; aspectRatio: string; duration: number; dir: string }> }>(
      "/api/cut/projects",
    );
    const targetFound = allProjsCheck.data.projects.find((p) => p.id === targetProj.id);
    expect(targetFound?.aspectRatio).toBe("16:9");

    // 6) Verify AppUndoJournal compensation on project_manage(update) + project_configure(brand_kit, references, script) + library_manage_roots(mount)
    const manualTurn = server!.appHandle.context.sessionsRepo.createTurn({
      sessionId: appSessId,
      seqStart: 900,
      prompt: "手动多资源回合快照验证",
      pendingEdits: [],
      mentions: [],
      agentId: "sandbox",
    });
    const extMountDir = join(rootDir, "ext-ro-mount");
    mkdirSync(extMountDir, { recursive: true });
    writeFileSync(join(extMountDir, "logo.png"), Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    // Invoke via /internal/mcp/app/invoke with explicit turnId? Let's test AppUndoJournalService + AppMcpHandlers directly through server context!
    const { AppUndoJournalService } = await import("../mcp/appUndoJournal.js");
    const { AppMcpHandlers } = await import("../mcp/appMcpHandlers.js");
    const srvCtx = server!.appHandle.context;
    const journal = new AppUndoJournalService({
      db: srvCtx.db,
      sessionsRepo: srvCtx.sessionsRepo,
      projectsRepo: srvCtx.projectsRepo,
      projectService: srvCtx.projectService,
      libraryService: srvCtx.globalLibraryService,
      brandKitService: srvCtx.globalBrandKitService,
      studioHandle: srvCtx.studioHandle,
    });
    const handlers = new AppMcpHandlers({
      projectsRepo: srvCtx.projectsRepo,
      sessionsRepo: srvCtx.sessionsRepo,
      projectService: srvCtx.projectService,
      libraryService: srvCtx.globalLibraryService,
      brandKitService: srvCtx.globalBrandKitService,
      studioHandle: srvCtx.studioHandle,
      appUndoJournal: journal,
    });

    const manualInvokeCtx = { callerSessionId: appSessId, turnId: manualTurn.id };

    await handlers.invoke(
      "library_manage_roots",
      { action: "mount", dir: extMountDir, name: "临时挂载盘" },
      manualInvokeCtx,
    );
    await handlers.invoke(
      "project_manage",
      {
        action: "update",
        projectId: targetProj.id,
        name: "修改后工程名",
        aspectRatio: "9:16",
        duration: 18,
      },
      manualInvokeCtx,
    );
    await handlers.invoke(
      "project_configure",
      {
        projectId: targetProj.id,
        target: "brand_kit",
        action: "bind_global",
        brandKitId: brandId,
      },
      manualInvokeCtx,
    );
    await handlers.invoke(
      "project_configure",
      {
        projectId: targetProj.id,
        target: "references",
        action: "add_from_library",
        libraryItemId: itemA.id,
        notes: "参考镜头备注",
      },
      manualInvokeCtx,
    );
    await handlers.invoke(
      "project_configure",
      {
        projectId: targetProj.id,
        target: "script",
        action: "save_script",
        scriptContent: "[00:00] 修改后的第二版脚本",
      },
      manualInvokeCtx,
    );

    srvCtx.sessionsRepo.finishTurn(manualTurn.id, {
      seqEnd: 910,
      status: "completed",
      appSummary: journal.finalizeTurnSummary(manualTurn.id),
    });

    // Verify all 5 mutations applied
    expect(srvCtx.projectsRepo.getById(targetProj.id)?.aspectRatio).toBe("9:16");
    expect(readFileSync(join(targetProj.dir, "script.md"), "utf8")).toContain("修改后的第二版脚本");
    expect(existsSync(join(targetProj.dir, "frame.md"))).toBe(true);
    expect(
      srvCtx.globalLibraryService.listRoots().some((r) => r.name === "临时挂载盘"),
    ).toBe(true);

    const mountedReferenceNotes = async () =>
      (
        (await handlers.invoke(
          "project_configure",
          { projectId: targetProj.id, target: "references", action: "list" },
          { callerSessionId: appSessId },
        )) as { references: Array<{ notes: string }> }
      ).references.map((r) => r.notes);
    expect(await mountedReferenceNotes()).toContain("参考镜头备注");

    // Undo manualTurn via REST endpoint!
    const manualUndo = await apiJson<{ ok: boolean; restoredCount: number }>(
      `/api/cut/sessions/${appSessId}/turns/${manualTurn.id}/undo`,
      { method: "POST" },
    );
    expect(manualUndo.status).toBe(200);
    expect(manualUndo.data.restoredCount).toBe(5);

    // Verify all 5 restored while external mount files on disk remain untouched (Zero Physical Delete)
    const restoredProj = srvCtx.projectsRepo.getById(targetProj.id)!;
    expect(restoredProj.name).toBe("待调整工程");
    expect(restoredProj.aspectRatio).toBe("16:9");
    expect(restoredProj.duration).toBe(10);
    expect(readFileSync(join(targetProj.dir, "script.md"), "utf8")).toContain("原始第一版脚本内容");
    expect(existsSync(join(targetProj.dir, "frame.md"))).toBe(false);
    expect(await mountedReferenceNotes()).not.toContain("参考镜头备注");
    expect(
      srvCtx.globalLibraryService.listRoots().some((r) => r.name === "临时挂载盘"),
    ).toBe(false);
    expect(existsSync(join(extMountDir, "logo.png"))).toBe(true);
  });

  test("4. Orchestrates 1→N multi-aspect deliverable suite (16:9 + 9:16) in one turn and streams real-time subtask_progress telemetry over WebSocket", async () => {
    const appList = await apiJson<{ sessions: ChatSession[] }>("/api/cut/app/sessions");
    expect(appList.status).toBe(200);
    const appSess = appList.data.sessions[0]!;

    const ticketRes = await apiJson<{ ticket: string }>("/api/auth/ws-ticket", {
      method: "POST",
    });
    expect(ticketRes.status).toBe(200);
    const wsUrl = `${baseUrl.replace(/^http/, "ws")}/api/cut/ws/sessions/${appSess.id}?afterSeq=0&ticket=${encodeURIComponent(ticketRes.data.ticket)}`;
    const receivedEvents: AgentStreamEvent[] = [];

    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error("WS open timeout")), 8_000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolveOpen();
      };
      ws.onerror = (e) => {
        clearTimeout(timer);
        rejectOpen(new Error(`WS error: ${String(e)}`));
      };
    });

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type: string;
          event?: AgentStreamEvent;
        };
        if (msg.type === "event" && msg.event) {
          receivedEvents.push(msg.event);
        }
      } catch {
        // ignore
      }
    };

    try {
      const sendRes = await apiJson<{ turnId: string }>(
        `/api/cut/sessions/${appSess.id}/messages`,
        {
          method: "POST",
          body: JSON.stringify({
            prompt:
              "#matrix-suite 围绕「星际矩阵发布」新建一套品牌规范，并一次性创建 16:9 横屏主片与 9:16 竖屏预告两个套片项目并行派发制作。",
          }),
        },
      );
      expect(sendRes.status).toBe(200);
      const matrixTurnId = sendRes.data.turnId;

      // Wait until parent turn completes AND both 16:9 & 9:16 dispatched child subtasks emit completed subtask_progress
      const completedSubtasks = await waitForCondition(async () => {
        const progressPayloads = receivedEvents
          .filter((e) => e.type === "subtask_progress" && e.turnId === matrixTurnId)
          .map((e) => e.payload as unknown as DispatchedSubtaskTelemetry);

        const completedByProject = new Map<string, DispatchedSubtaskTelemetry>();
        for (const p of progressPayloads) {
          if (p.status === "completed") {
            completedByProject.set(p.projectId, p);
          }
        }
        return completedByProject.size >= 2
          ? Array.from(completedByProject.values())
          : null;
      }, 30_000);

      const ratios = completedSubtasks.map((s) => s.aspectRatio).sort();
      expect(ratios).toEqual(["16:9", "9:16"]);

      // Verify both child projects exist on disk with bound frame.md and updated index.html
      const projsAfterMatrix = await apiJson<{
        projects: Array<{ id: string; dir: string; aspectRatio: string }>;
      }>("/api/cut/projects");
      expect(projsAfterMatrix.status).toBe(200);
      for (const sub of completedSubtasks) {
        const projRecord = projsAfterMatrix.data.projects.find((p) => p.id === sub.projectId);
        expect(projRecord).toBeTruthy();
        expect(existsSync(join(projRecord!.dir, "index.html"))).toBe(true);
        expect(existsSync(join(projRecord!.dir, "frame.md"))).toBe(true);
      }

      // Verify persisted session history retains subtask_progress events and appSummary after reload
      const histRes = await apiJson<{
        turns: AgentTurn[];
        events: AgentStreamEvent[];
      }>(`/api/cut/sessions/${appSess.id}/history?afterSeq=0`);
      expect(histRes.status).toBe(200);
      const persistedTurn = histRes.data.turns.find((t) => t.id === matrixTurnId);
      expect(persistedTurn?.status).toBe("completed");
      expect(persistedTurn?.appSummary?.counts.projectsCreated).toBe(2);
      expect(persistedTurn?.appSummary?.counts.tasksDispatched).toBe(2);

      const persistedSubtaskCompleted = histRes.data.events.filter(
        (e) =>
          e.turnId === matrixTurnId &&
          e.type === "subtask_progress" &&
          e.payload.status === "completed",
      );
      expect(persistedSubtaskCompleted.length).toBeGreaterThanOrEqual(2);
    } finally {
      ws.close();
    }
  }, 40_000);

  test("5. Handles out-of-order multi-turn App Undo without resurrecting undone snapshots and serializes concurrent multi-tab Undo requests", async () => {
    const stagingDir = join(rootDir, "multi-turn-undo-staging");
    mkdirSync(stagingDir, { recursive: true });
    const imgX = join(stagingDir, "multi-x.png");
    const imgY = join(stagingDir, "multi-y.png");
    writeFileSync(imgX, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    writeFileSync(imgY, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    const ingestRes = await apiJson<{
      result: { items: Array<{ id: string; title: string; folderId: string | null }> };
    }>("/internal/mcp/app/invoke", {
      method: "POST",
      body: JSON.stringify({
        toolName: "library_ingest_files",
        args: { paths: [imgX, imgY], tags: ["v0"] },
      }),
    });
    const itemX = ingestRes.data.result.items[0]!;
    const itemY = ingestRes.data.result.items[1]!;

    const brandCreate = await apiJson<{
      brandKit: { id: string; colors: Array<{ role: string; hex: string }> };
    }>("/api/brand-kits", {
      method: "POST",
      body: JSON.stringify({ source: "blank", name: "多轮回退品牌", locale: "zh-CN" }),
    });
    const brandId = brandCreate.data.brandKit.id;
    const origHex =
      brandCreate.data.brandKit.colors.find((c) => c.role === "accent")!.hex.toLowerCase();

    const sessRes = await apiJson<{ session: ChatSession }>("/api/cut/app/sessions", {
      method: "POST",
      body: JSON.stringify({ title: "乱序与并发回退会话", agentId: "sandbox" }),
    });
    const sessId = sessRes.data.session.id;

    const srvCtx = server!.appHandle.context;
    const { AppUndoJournalService } = await import("../mcp/appUndoJournal.js");
    const { AppMcpHandlers } = await import("../mcp/appMcpHandlers.js");
    const journal = new AppUndoJournalService({
      db: srvCtx.db,
      sessionsRepo: srvCtx.sessionsRepo,
      projectsRepo: srvCtx.projectsRepo,
      projectService: srvCtx.projectService,
      libraryService: srvCtx.globalLibraryService,
      brandKitService: srvCtx.globalBrandKitService,
      studioHandle: srvCtx.studioHandle,
    });
    const handlers = new AppMcpHandlers({
      projectsRepo: srvCtx.projectsRepo,
      sessionsRepo: srvCtx.sessionsRepo,
      projectService: srvCtx.projectService,
      libraryService: srvCtx.globalLibraryService,
      brandKitService: srvCtx.globalBrandKitService,
      studioHandle: srvCtx.studioHandle,
      appUndoJournal: journal,
    });

    // Turn 1: Create Folder 1, move itemX -> Folder 1 (title="X-Turn1"), update Brand accent -> #112233
    const turn1 = srvCtx.sessionsRepo.createTurn({
      sessionId: sessId,
      seqStart: 1,
      prompt: "Turn 1 mutations",
      pendingEdits: [],
      mentions: [],
      agentId: "sandbox",
    });
    const fld1Res = (await handlers.invoke(
      "library_manage_folder",
      { action: "create", name: "多轮目录A" },
      { callerSessionId: sessId, turnId: turn1.id },
    )) as { folder: { id: string } };
    await handlers.invoke(
      "library_batch_organize",
      {
        patches: [{ itemId: itemX.id, folderId: fld1Res.folder.id, title: "X-Turn1", tags: ["v1"] }],
      },
      { callerSessionId: sessId, turnId: turn1.id },
    );
    await handlers.invoke(
      "brand_upsert_kit",
      {
        kitId: brandId,
        colors: [{ id: "c-ac", role: "accent", name: "强调色", hex: "#112233" }],
      },
      { callerSessionId: sessId, turnId: turn1.id },
    );
    srvCtx.sessionsRepo.finishTurn(turn1.id, {
      seqEnd: 5,
      status: "completed",
      appSummary: journal.finalizeTurnSummary(turn1.id),
    });

    // Turn 2: Create Folder 2, move [itemX, itemY] -> Folder 2 (title="X-Turn2", "Y-Turn2"), update Brand accent -> #445566
    const turn2 = srvCtx.sessionsRepo.createTurn({
      sessionId: sessId,
      seqStart: 6,
      prompt: "Turn 2 mutations",
      pendingEdits: [],
      mentions: [],
      agentId: "sandbox",
    });
    const fld2Res = (await handlers.invoke(
      "library_manage_folder",
      { action: "create", name: "多轮目录B" },
      { callerSessionId: sessId, turnId: turn2.id },
    )) as { folder: { id: string } };
    await handlers.invoke(
      "library_batch_organize",
      {
        patches: [
          { itemId: itemX.id, folderId: fld2Res.folder.id, title: "X-Turn2", tags: ["v2"] },
          { itemId: itemY.id, folderId: fld2Res.folder.id, title: "Y-Turn2", tags: ["v2"] },
        ],
      },
      { callerSessionId: sessId, turnId: turn2.id },
    );
    await handlers.invoke(
      "brand_upsert_kit",
      {
        kitId: brandId,
        colors: [{ id: "c-ac", role: "accent", name: "强调色", hex: "#445566" }],
      },
      { callerSessionId: sessId, turnId: turn2.id },
    );
    srvCtx.sessionsRepo.finishTurn(turn2.id, {
      seqEnd: 10,
      status: "completed",
      appSummary: journal.finalizeTurnSummary(turn2.id),
    });

    // Fire TWO simultaneous Undo requests on Turn 1 (out-of-order BEFORE Turn 2, AND concurrent!)
    const [u1a, u1b] = await Promise.all([
      apiJson<{ ok?: boolean; error?: string }>(
        `/api/cut/sessions/${sessId}/turns/${turn1.id}/undo`,
        { method: "POST" },
      ),
      apiJson<{ ok?: boolean; error?: string }>(
        `/api/cut/sessions/${sessId}/turns/${turn1.id}/undo`,
        { method: "POST" },
      ),
    ]);
    const statuses = [u1a.status, u1b.status].sort();
    expect(statuses).toEqual([200, 400]);

    // After out-of-order Undo Turn 1:
    // - itemX & Brand Kit are restored to pre-Turn-1 (v0 / origHex)
    // - itemY (only touched in Turn 2) remains in Folder 2 ("Y-Turn2")
    const afterT1X = await apiJson<{ item: { folderId: string | null; title: string; tags: string[] } }>(
      `/api/cut/library/items/${itemX.id}`,
    );
    const afterT1Y = await apiJson<{ item: { folderId: string | null; title: string; tags: string[] } }>(
      `/api/cut/library/items/${itemY.id}`,
    );
    const afterT1Brand = await apiJson<{ brandKit: { colors: Array<{ role: string; hex: string }> } }>(
      `/api/brand-kits/${brandId}`,
    );
    expect(afterT1X.data.item.folderId).toBeNull();
    expect(afterT1X.data.item.title).toBe(itemX.title);
    expect(afterT1X.data.item.tags).toEqual(["v0"]);
    expect(afterT1Y.data.item.folderId).toBe(fld2Res.folder.id);
    expect(afterT1Y.data.item.title).toBe("Y-Turn2");
    expect(
      afterT1Brand.data.brandKit.colors.find((c) => c.role === "accent")!.hex.toLowerCase(),
    ).toBe(origHex);

    // Now Undo Turn 2: itemY restores to pre-Turn-2 (root / v0), and itemX + Brand MUST NOT resurrect Turn 1's v1/#112233!
    const u2 = await apiJson<{ ok: boolean }>(
      `/api/cut/sessions/${sessId}/turns/${turn2.id}/undo`,
      { method: "POST" },
    );
    expect(u2.status).toBe(200);

    const afterT2X = await apiJson<{ item: { folderId: string | null; title: string; tags: string[] } }>(
      `/api/cut/library/items/${itemX.id}`,
    );
    const afterT2Y = await apiJson<{ item: { folderId: string | null; title: string; tags: string[] } }>(
      `/api/cut/library/items/${itemY.id}`,
    );
    const afterT2Brand = await apiJson<{ brandKit: { colors: Array<{ role: string; hex: string }> } }>(
      `/api/brand-kits/${brandId}`,
    );
    expect(afterT2X.data.item.folderId).toBeNull();
    expect(afterT2X.data.item.title).toBe(itemX.title);
    expect(afterT2Y.data.item.folderId).toBeNull();
    expect(afterT2Y.data.item.title).toBe(itemY.title);
    expect(afterT2Y.data.item.tags).toEqual(["v0"]);
    expect(
      afterT2Brand.data.brandKit.colors.find((c) => c.role === "accent")!.hex.toLowerCase(),
    ).toBe(origHex);
  });

  test("6. Preserves stable dispatchId across queued project_dispatch_task turns and reconciles orphaned running subtasks on history fetch", async () => {
    const projRes = await apiJson<{ project: { id: string } }>("/api/cut/projects", {
      method: "POST",
      body: JSON.stringify({
        name: "排队与重启收敛测试工程",
        mode: "blank",
        aspectRatio: "16:9",
        duration: 8,
      }),
    });
    const pid = projRes.data.project.id;

    const parentRes = await apiJson<{ session: ChatSession }>("/api/cut/app/sessions", {
      method: "POST",
      body: JSON.stringify({
        title: "排队遥测父会话",
        agentId: "sandbox",
        permissionMode: "ask",
      }),
    });
    const parentId = parentRes.data.session.id;

    const parentTurn = server!.appHandle.context.sessionsRepo.createTurn({
      sessionId: parentId,
      seqStart: 1,
      prompt: "派发两个串行子任务",
      pendingEdits: [],
      mentions: [],
      agentId: "sandbox",
    });

    // Dispatch Task 1 onto a new child session (inherits permissionMode: 'ask', so it pauses at waiting_permission)
    const disp1 = await apiJson<{
      result: { sessionId: string; action: string; turnId: string };
    }>("/internal/mcp/app/invoke", {
      method: "POST",
      body: JSON.stringify({
        toolName: "project_dispatch_task",
        callerSessionId: parentId,
        turnId: parentTurn.id,
        args: { projectId: pid, prompt: "第 1 个子任务：构建片头标题" },
      }),
    });
    const childSessionId = disp1.data.result.sessionId;
    expect(disp1.data.result.action).toBe("started");

    // Wait for Task 1 to pause on permission_request
    const waitingPerm = await waitForCondition(async () => {
      const hist = await apiJson<{ events: AgentStreamEvent[] }>(
        `/api/cut/sessions/${parentId}/history`,
      );
      const ev = [...hist.data.events]
        .reverse()
        .find(
          (e) =>
            e.type === "subtask_progress" &&
            e.payload.status === "waiting_permission",
        );
      return ev ? (ev.payload as unknown as DispatchedSubtaskTelemetry) : null;
    });
    expect(waitingPerm.pendingPermission?.requestId).toBeTruthy();

    // While Task 1 is still active, dispatch Task 2 onto the SAME childSessionId -> action === "queued"!
    const disp2 = await apiJson<{
      result: { sessionId: string; action: string; queuedItem?: { id: string } };
    }>("/internal/mcp/app/invoke", {
      method: "POST",
      body: JSON.stringify({
        toolName: "project_dispatch_task",
        callerSessionId: parentId,
        turnId: parentTurn.id,
        args: {
          projectId: pid,
          sessionId: childSessionId,
          prompt: "第 2 个子任务：排队添加结尾定格",
        },
      }),
    });
    expect(disp2.data.result.action).toBe("queued");

    // Approve Task 1 with allow_session so both Task 1 and queued Task 2 run to completion
    const permApprove = await apiJson<{ ok: boolean }>(
      `/api/cut/sessions/${childSessionId}/permission`,
      {
        method: "POST",
        body: JSON.stringify({
          requestId: waitingPerm.pendingPermission!.requestId,
          decision: "allow_session",
        }),
      },
    );
    expect(permApprove.status).toBe(200);

    // Verify BOTH dispatchIds reach "completed" and ZERO stale "queued" entries remain
    const settledMap = await waitForCondition(async () => {
      const hist = await apiJson<{ events: AgentStreamEvent[] }>(
        `/api/cut/sessions/${parentId}/history`,
      );
      const byDispatch = new Map<string, DispatchedSubtaskTelemetry>();
      for (const e of hist.data.events) {
        if (e.type !== "subtask_progress") continue;
        const p = e.payload as unknown as DispatchedSubtaskTelemetry;
        byDispatch.set(p.dispatchId ?? p.childTurnId, p);
      }
      const list = Array.from(byDispatch.values());
      return list.length === 2 && list.every((s) => s.status === "completed") ? list : null;
    }, 25_000);
    expect(settledMap).toHaveLength(2);
    expect(settledMap.some((s) => s.status === "queued")).toBe(false);

    // Simulate a server-restart orphaned `running` subtask_progress event for an idle session
    server!.appHandle.context.sessionsRepo.appendStreamEvent(
      parentId,
      parentTurn.id,
      "subtask_progress",
      {
        dispatchId: "disp_orphaned_restart",
        childTurnId: "turn_nonexistent_after_restart",
        childSessionId,
        parentSessionId: parentId,
        parentTurnId: parentTurn.id,
        projectId: pid,
        projectName: "排队与重启收敛测试工程",
        aspectRatio: "16:9",
        prompt: "模拟重启中断子任务",
        status: "running",
        workspaceUrl: `/#project/${pid}`,
        updatedAt: Date.now(),
      },
    );

    const reconciledHist = await apiJson<{ events: AgentStreamEvent[] }>(
      `/api/cut/sessions/${parentId}/history`,
    );
    const latestOrphan = [...reconciledHist.data.events]
      .reverse()
      .find(
        (e) =>
          e.type === "subtask_progress" &&
          e.payload.dispatchId === "disp_orphaned_restart",
      );
    expect(latestOrphan?.payload.status).toBe("failed");
  });
});
