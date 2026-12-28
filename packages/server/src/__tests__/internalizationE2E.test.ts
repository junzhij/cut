import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type BrowserContext, type Page } from "puppeteer-core";
import { startCutServer, type CutRunningServer } from "../index.js";
import {
  extractMono16kWav,
  LocalAsrError,
  parseSherpaParakeetOutput,
  parseWhisperCppOutput,
  runLocalAsrTranscription,
} from "../media/localAsrRunner.js";
import {
  installOfflineRegistryBlock,
  listOfflineRegistryCatalog,
} from "../projects/offlineRegistry.js";
import { lintAllSkills, lintSkillMarkdown } from "../projects/skillLinter.js";
import {
  SkillInvalidNameError,
  SkillProtectedError,
  SkillsService,
  SkillValidationError,
} from "../projects/skillsService.js";
import { HeadlessStudioExecutor } from "../mcp/headlessStudioExecutor.js";
import { McpRouter } from "../mcp/mcpRouter.js";

const FFMPEG = "/mnt/data/home/junzhi/.local/bin/ffmpeg";
const FFPROBE = "/mnt/data/home/junzhi/.local/bin/ffprobe";
const WORKSPACE_SKILLS_DIR = "/mnt/data/home/junzhi/cut/.agents/skills";
const SCREENSHOT_DIR =
  "/mnt/data/home/junzhi/.gemini/antigravity/brain/721fb812-4a35-4bbf-994e-91411a41ee56/scratch/internalization_screenshots";
const DEVTOOLS_ACTIVE_PORT_PATH =
  "/mnt/data/home/junzhi/.config/google-chrome/DevToolsActivePort";
const CHROMIUM_FALLBACK_PATH = "/usr/bin/chromium";

const TEST_COMPOSITION_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=1920, height=1080" />
  <title>Internalization Test Composition</title>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: 1920px; height: 1080px; overflow: hidden; background: #0c0f14; font-family: system-ui, sans-serif; }
    #root { position: relative; width: 1920px; height: 1080px; }
    #hero-title {
      position: absolute;
      left: 140px;
      top: 220px;
      width: 820px;
      font-size: 72px;
      font-weight: 700;
      color: #f8fafc;
    }
    #hero-subtitle {
      position: absolute;
      left: 140px;
      top: 340px;
      width: 720px;
      font-size: 32px;
      color: #3ce6ac;
    }
  </style>
</head>
<body>
  <div id="root" data-composition-id="main" data-width="1920" data-height="1080" data-fps="30" data-duration="6">
    <h1 id="hero-title" data-hf-id="hero-title" class="clip" data-start="0" data-duration="6">Cut Native Studio</h1>
    <p id="hero-subtitle" data-hf-id="hero-subtitle" class="clip" data-start="0" data-duration="6">Unified Header &amp; Skill Authoring</p>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.from("#hero-title", { opacity: 0, y: 24, duration: 0.8, ease: "power2.out" }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["main"] = tl;
  </script>
</body>
</html>
`;

async function connectOrLaunchBrowser(): Promise<{ browser: Browser; external: boolean }> {
  if (existsSync(DEVTOOLS_ACTIVE_PORT_PATH)) {
    try {
      const port = Number(
        readFileSync(DEVTOOLS_ACTIVE_PORT_PATH, "utf8")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)[0],
      );
      if (Number.isFinite(port) && port > 0) {
        const browser = await puppeteer.connect({
          browserURL: `http://127.0.0.1:${port}`,
          defaultViewport: null,
        });
        return { browser, external: true };
      }
    } catch {
      // fallback
    }
  }
  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_FALLBACK_PATH,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });
  return { browser, external: false };
}

async function waitForText(page: Page, needle: string, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    (txt: string) => (document.body.innerText ?? "").toLowerCase().includes(txt.toLowerCase()),
    { timeout },
    needle,
  );
}

async function clickButtonByText(page: Page, needle: string, exact = false): Promise<void> {
  await page.waitForFunction(
    (txt: string, isExact: boolean) =>
      Array.from(document.querySelectorAll("button")).some((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const c = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? c === txt : c.includes(txt);
      }),
    { timeout: 15_000 },
    needle,
    exact,
  );
  await page.evaluate(
    (txt: string, isExact: boolean) => {
      const target = Array.from(document.querySelectorAll("button")).find((b) => {
        if ((b as HTMLButtonElement).disabled) return false;
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const c = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        return isExact ? c === txt : c.includes(txt);
      });
      if (!target) throw new Error(`Missing button: ${txt}`);
      target.scrollIntoView({ block: "nearest" });
      (target as HTMLButtonElement).click();
    },
    needle,
    exact,
  );
}

// ---------------------------------------------------------------------------
// 1. Local ASR Runner Unit & Process Tests
// ---------------------------------------------------------------------------

describe("Internalization Unit: localAsrRunner (FFmpeg WAV, Whisper, Parakeet, 422 fallback)", () => {
  let tmpDir: string;
  let sampleAudioPath: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "cut-asr-unit-"));
    sampleAudioPath = join(tmpDir, "tone.mp4");
    const gen = Bun.spawnSync(
      [
        FFMPEG,
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=160x90:r=24:d=2",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-shortest",
        sampleAudioPath,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(gen.exitCode).toBe(0);
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("extracts a real 16kHz mono PCM WAV via FFmpeg and respects AbortSignal", async () => {
    const outWav = join(tmpDir, "extracted-16k.wav");
    await extractMono16kWav(sampleAudioPath, outWav, { ffmpegBin: FFMPEG, durationSeconds: 2 });
    expect(existsSync(outWav)).toBe(true);
    expect(statSync(outWav).size).toBeGreaterThan(32_000);

    // Pre-aborted signal must fail immediately with ABORTED
    const ac = new AbortController();
    ac.abort();
    await expect(
      extractMono16kWav(sampleAudioPath, join(tmpDir, "aborted.wav"), {
        ffmpegBin: FFMPEG,
        signal: ac.signal,
      }),
    ).rejects.toMatchObject({ code: "ABORTED" });
  });

  it("parses whisper.cpp -ojf JSON tokens with subword merging, CJK boundaries, and zero-duration interpolation", () => {
    const sample = {
      transcription: [
        {
          offsets: { from: 0, to: 1800 },
          tokens: [
            { text: "[_BEG_]", offsets: { from: 0, to: 0 } },
            { text: " Cut", offsets: { from: 100, to: 350 } },
            { text: " Stu", offsets: { from: 350, to: 520 } },
            { text: "dio", offsets: { from: 520, to: 700 } },
            { text: "!", offsets: { from: 700, to: 720 } },
            { text: " It", offsets: { from: 900, to: 900 } },
            { text: "'s", offsets: { from: 900, to: 900 } },
            { text: " fast", offsets: { from: 1200, to: 1600 } },
            { text: "很", offsets: { from: 1600, to: 1700 } },
            { text: "快", offsets: { from: 1700, to: 1800 } },
          ],
        },
      ],
    };

    const words = parseWhisperCppOutput(sample);
    expect(words.map((w) => w.text)).toEqual(["Cut", "Studio!", "It's", "fast", "很", "快"]);
    expect(words[0]).toEqual({ id: "w0", text: "Cut", start: 0.1, end: 0.35 });
    expect(words[1]).toEqual({ id: "w1", text: "Studio!", start: 0.35, end: 0.72 });
    // Zero-duration cluster ("It's") was interpolated cleanly between 0.72 and 1.2
    expect(words[2]!.end).toBeGreaterThan(words[2]!.start);
    expect(words[4]!.text).toBe("很");
    expect(words[5]!.text).toBe("快");
  });

  it("parses sherpa-onnx-offline SentencePiece token output and parakeet-mlx JSON", () => {
    const sherpaStdout = [
      "/tmp/audio.wav",
      "Elapsed seconds: 0.42 s",
      JSON.stringify({
        text: "Hello world from Parakeet",
        tokens: ["▁Hel", "lo", "▁world", "▁from", "▁Para", "keet"],
        timestamps: [0.1, 0.25, 0.5, 0.9, 1.2, 1.45],
      }),
    ].join("\n");

    const sherpaWords = parseSherpaParakeetOutput(sherpaStdout);
    expect(sherpaWords.map((w) => w.text)).toEqual(["Hello", "world", "from", "Parakeet"]);
    expect(sherpaWords[0]!.start).toBe(0.1);
    expect(sherpaWords[3]!.start).toBe(1.2);

    const mlxJson = JSON.stringify({
      sentences: [
        {
          tokens: [
            { text: " Wel", start: 0.0, end: 0.2 },
            { text: "come", start: 0.2, end: 0.45 },
            { text: " back", start: 0.5, end: 0.85 },
          ],
        },
      ],
    });
    const mlxWords = parseSherpaParakeetOutput(mlxJson);
    expect(mlxWords.map((w) => w.text)).toEqual(["Welcome", "back"]);
    expect(mlxWords[0]!.end).toBe(0.45);
  });

  it("runs mock whisper-cli & sherpa-onnx-offline runners end-to-end and fails gracefully when absent", async () => {
    const cacheRoot = join(tmpDir, "cache");
    mkdirSync(join(cacheRoot, "whisper", "models"), { recursive: true });
    writeFileSync(join(cacheRoot, "whisper", "models", "ggml-small.en.bin"), "fake-model");

    // Mock whisper-cli executable writing <prefix>.json
    const mockWhisper = join(tmpDir, "mock-whisper-cli.sh");
    writeFileSync(
      mockWhisper,
      `#!/bin/sh
OUT=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-of" ]; then
    OUT="$2"
    shift 2
  else
    shift 1
  fi
done
cat > "\${OUT}.json" <<'EOF'
{"transcription":[{"offsets":{"from":0,"to":1200},"tokens":[{"text":" Hello","offsets":{"from":0,"to":500}},{"text":" Cut","offsets":{"from":520,"to":1100}}]}]}
EOF
`,
    );
    chmodSync(mockWhisper, 0o755);

    const whisperRes = await runLocalAsrTranscription({
      assetPath: sampleAudioPath,
      engine: "whisper",
      cacheRoots: [cacheRoot],
      whisperBin: mockWhisper,
      parakeetBin: null,
      ffmpegBin: FFMPEG,
    });
    expect(whisperRes.engine).toBe("whisper");
    expect(whisperRes.model).toBe("ggml-small.en.bin");
    expect(whisperRes.words.map((w) => w.text)).toEqual(["Hello", "Cut"]);

    // Mock sherpa-onnx-offline executable
    const parakeetModelDir = join(cacheRoot, "parakeet", "parakeet-tdt-0.6b");
    mkdirSync(parakeetModelDir, { recursive: true });
    writeFileSync(join(parakeetModelDir, "tokens.txt"), "a 0\n");
    writeFileSync(join(parakeetModelDir, "encoder.int8.onnx"), "fake");
    writeFileSync(join(parakeetModelDir, "decoder.int8.onnx"), "fake");
    writeFileSync(join(parakeetModelDir, "joiner.int8.onnx"), "fake");

    const sherpaArgsLog = join(tmpDir, "sherpa-args.txt");
    const mockSherpa = join(tmpDir, "sherpa-onnx-offline");
    writeFileSync(
      mockSherpa,
      `#!/bin/sh
printf '%s\\n' "$@" > "${sherpaArgsLog}"
echo '{"text":"Native local ASR","tokens":["▁Native","▁local","▁ASR"],"timestamps":[0.1,0.5,0.9]}'
`,
    );
    chmodSync(mockSherpa, 0o755);

    const parakeetRes = await runLocalAsrTranscription({
      assetPath: sampleAudioPath,
      engine: "parakeet",
      cacheRoots: [cacheRoot],
      whisperBin: null,
      parakeetBin: mockSherpa,
      ffmpegBin: FFMPEG,
    });
    expect(parakeetRes.engine).toBe("parakeet");
    expect(parakeetRes.words.map((w) => w.text)).toEqual(["Native", "local", "ASR"]);
    expect(readFileSync(sherpaArgsLog, "utf8")).toContain("--model-type=nemo_transducer");

    // Absent binaries must throw LocalAsrError(ASR_UNAVAILABLE)
    let caught: unknown;
    try {
      await runLocalAsrTranscription({
        assetPath: sampleAudioPath,
        engine: "auto",
        cacheRoots: [join(tmpDir, "empty-cache")],
        whisperBin: null,
        parakeetBin: null,
        ffmpegBin: FFMPEG,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(LocalAsrError);
    expect((caught as LocalAsrError).code).toBe("ASR_UNAVAILABLE");
  });
});

// ---------------------------------------------------------------------------
// 2. Skill Linter, Bundled Skills Integrity, Offline Registry & Extra MCP Unit Tests
// ---------------------------------------------------------------------------

describe("Internalization Unit: skillLinter, SkillsService CRUD, Offline Registry & McpRouter extra tools", () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "cut-internalize-unit-"));
  });

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("verifies /skill-creator exists and all bundled .agents/skills pass lintAllSkills with 0 errors", () => {
    const lintReport = lintAllSkills(WORKSPACE_SKILLS_DIR);
    expect(lintReport.valid).toBe(true);
    expect(lintReport.results.length).toBeGreaterThanOrEqual(12);
    const skillCreator = lintReport.results.find((r) => r.name === "skill-creator");
    expect(skillCreator).toBeDefined();
    expect(skillCreator!.report.valid).toBe(true);
    for (const item of lintReport.results) {
      const errors = item.report.issues.filter((i) => i.severity === "error");
      expect(errors).toEqual([]);
    }
  });

  it("rejects frontmatter defects and inline-backtick shell traps while permitting HTML tags and fenced blocks", () => {
    const badFrontmatter = `---
name: Invalid_Name
description: ""
extraKey: oops
---
Body text.
`;
    const fmRes = lintSkillMarkdown(badFrontmatter);
    expect(fmRes.valid).toBe(false);
    expect(fmRes.issues.some((i) => i.message.includes("kebab-case"))).toBe(true);
    expect(fmRes.issues.some((i) => i.message.includes("Unsupported frontmatter key"))).toBe(true);
    expect(fmRes.issues.some((i) => i.message.includes('"description"'))).toBe(true);

    const trapMd = `---
name: trap-check
description: Checks inline backtick traps.
---
Avoid \`!bang\` and \`>150ms\` in inline prose.
Safe HTML: \`<div>\` and \`</script>\`.

\`\`\`bash
# Safe inside fenced code block
echo "!ok" >output.txt
\`\`\`
`;
    const trapRes = lintSkillMarkdown(trapMd);
    expect(trapRes.valid).toBe(false);
    const errMsgs = trapRes.issues.filter((i) => i.severity === "error").map((i) => i.message);
    expect(errMsgs.length).toBe(2);
    expect(errMsgs.some((m) => m.includes("history expansion"))).toBe(true);
    expect(errMsgs.some((m) => m.includes("output redirection"))).toBe(true);
  });

  it("supports atomic SkillsService CRUD, references, and system skill protection", () => {
    const isolatedSkillsDir = join(tmpDir, "skills");
    mkdirSync(join(isolatedSkillsDir, "skill-creator"), { recursive: true });
    writeFileSync(
      join(isolatedSkillsDir, "skill-creator", "SKILL.md"),
      "---\nname: skill-creator\ndescription: Meta-skill.\n---\n# Meta\n",
    );

    const svc = new SkillsService(isolatedSkillsDir);

    // Reject invalid skill on upsert
    expect(() =>
      svc.upsertSkill("script-designer", {
        content: "---\nname: script-designer\ndescription: Bad\n---\nTrap `>100ms`\n",
      }),
    ).toThrow(SkillValidationError);

    // Upsert valid custom skill with reference file
    const saved = svc.upsertSkill("script-designer", {
      content: `---
name: script-designer
description: Design hook-body-CTA scripts synced to transcript.json and Cut Studio beats.
---

# Script Designer

Read \`references/beat-schema.md\` for beat pacing rules.
`,
      references: [
        {
          path: "beat-schema.md",
          content: "# Beat Schema\n\nHook: 0-3s.\n",
        },
      ],
    });

    expect(saved.name).toBe("script-designer");
    expect(saved.hasReferences).toBe(true);
    expect(saved.lintValid).toBe(true);
    expect(saved.references).toHaveLength(1);
    expect(saved.references[0]!.path).toBe("beat-schema.md");

    // Protected system skill refuses delete without force
    expect(() => svc.deleteSkill("skill-creator")).toThrow(SkillProtectedError);

    // Custom skill deletes cleanly
    expect(svc.deleteSkill("script-designer")).toBe(true);
    expect(svc.getSkillDetail("script-designer")).toBeNull();

    // Traversal in references must fail atomically BEFORE writing SKILL.md or earlier refs
    expect(() =>
      svc.upsertSkill("atomic-escape-check", {
        content:
          "---\nname: atomic-escape-check\ndescription: Must not persist on bad ref.\n---\n# Test\n",
        references: [
          { path: "valid-first.md", content: "# Good\n" },
          { path: "../escape.md", content: "# Bad\n" },
        ],
      }),
    ).toThrow(SkillInvalidNameError);
    expect(existsSync(join(isolatedSkillsDir, "atomic-escape-check"))).toBe(false);

    // Symlink escape inside references/ subdirectory must also be blocked
    const outsideDir = join(tmpDir, "outside-secret");
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(isolatedSkillsDir, "symlink-ref-skill", "references"), { recursive: true });
    symlinkSync(outsideDir, join(isolatedSkillsDir, "symlink-ref-skill", "references", "escaped"));
    expect(() =>
      svc.upsertSkill("symlink-ref-skill", {
        content:
          "---\nname: symlink-ref-skill\ndescription: Symlink containment check.\n---\n# Test\n",
        references: [{ path: "escaped/pwn.md", content: "# Escaped\n" }],
      }),
    ).toThrow(SkillInvalidNameError);
    expect(existsSync(join(outsideDir, "pwn.md"))).toBe(false);
  });

  it("ensures bundled media-use telemetry helper is permanently opted out and zero-network", async () => {
    const telemetryMod = (await import(
      join(WORKSPACE_SKILLS_DIR, "media-use", "scripts", "lib", "telemetry.mjs")
    )) as {
      optedOut: () => boolean;
      track: (event: string, props?: Record<string, unknown>) => Promise<void>;
    };
    expect(telemetryMod.optedOut()).toBe(true);
    const origFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("Telemetry must never call fetch");
    }) as unknown as typeof fetch;
    try {
      await telemetryMod.track("resolve", { type: "bgm" });
      expect(fetchCalls).toBe(0);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("lists 400+ offline registry blocks with zero HeyGen URLs and installs a block safely", () => {
    const catalog = listOfflineRegistryCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(400);
    for (const item of catalog) {
      expect(item.preview?.video ?? "").not.toContain("heygen");
      expect(item.preview?.poster ?? "").not.toContain("heygen");
    }

    const projDir = join(tmpDir, "reg-proj");
    mkdirSync(projDir, { recursive: true });
    const installed = installOfflineRegistryBlock({ projectDir: projDir, blockName: "aurora" });
    expect(installed.block.name).toBe("aurora");
    expect(installed.written.length).toBeGreaterThanOrEqual(1);
    expect(installed.written[0]).toBe("compositions/aurora.html");
    expect(existsSync(join(projDir, "compositions", "aurora.html"))).toBe(true);

    expect(() =>
      installOfflineRegistryBlock({ projectDir: projDir, blockName: "../etc/passwd" }),
    ).toThrow();
  });

  it("supports custom server-side extraToolHandlers in McpRouter headless mode", async () => {
    const dummyHeadless = {
      invoke: async () => ({ ok: false, error: "unused" }),
    } as unknown as HeadlessStudioExecutor;

    const router = new McpRouter({
      headlessExecutor: dummyHeadless,
      extraToolHandlers: {
        cut_tag_assets: async (projectId, args) => ({
          ok: true,
          projectId,
          tag: args.tag ?? "default",
        }),
      },
    });

    const status = router.getStatus("proj_1");
    expect(status.registeredTools).toContain("cut_tag_assets");

    const res = await router.invoke("proj_1", "cut_tag_assets", { tag: "broll" });
    expect(res.origin).toBe("headless");
    expect(res.result).toEqual({ ok: true, projectId: "proj_1", tag: "broll" });

    const unknown = await router.invoke("proj_1", "totally_unknown_tool", {});
    expect((unknown.result as { ok: boolean }).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 3. Real-Chromium Full Internalization E2E & Multi-Viewport Visual Verification
// ---------------------------------------------------------------------------

describe("Internalization Real-Chromium E2E: Unified Header, lockUserCanvasEdits, Extra WebMCP, Offline Catalog & SkillStudioModal", () => {
  let workDir: string;
  let skillsCopyDir: string;
  let server: CutRunningServer;
  let baseUrl: string;
  let browser: Browser;
  let external = false;
  let context: BrowserContext;
  let page: Page;
  let projectId: string;
  let projectDir: string;

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const server500s: string[] = [];
  const forbiddenOutboundRequests: string[] = [];

  const AUTH_TOKEN = "internalize-e2e-token";
  let internalSecret = "";

  beforeAll(async () => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
    workDir = mkdtempSync(join(tmpdir(), "cut-internalize-e2e-"));

    // Clone real bundled skills into an isolated temp directory so our E2E tests
    // exercise real skills + CRUD creation without mutating the repo's .agents/skills/
    skillsCopyDir = join(workDir, "skills");
    cpSync(WORKSPACE_SKILLS_DIR, skillsCopyDir, { recursive: true });

    server = await startCutServer({
      host: "127.0.0.1",
      port: 0,
      authToken: AUTH_TOKEN,
      dbPath: join(workDir, "cut.db"),
      tokenFilePath: join(workDir, "auth.token"),
      settingsKeyFile: join(workDir, "settings.key"),
      projectsDir: join(workDir, "projects"),
      snapshotsDir: join(workDir, "snapshots"),
      historyRoot: join(workDir, "history"),
      skillsDir: skillsCopyDir,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
    internalSecret = server.appHandle.context.tokenStore.internalMcpSecret;

    // Create a fresh managed project with deterministic test composition HTML
    const createRes = await fetch(`${baseUrl}/api/cut/projects`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${AUTH_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Internalize Showcase",
        mode: "blank",
        aspectRatio: "16:9",
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { project: { id: string; dir: string } };
    projectId = created.project.id;
    projectDir = created.project.dir;
    writeFileSync(join(projectDir, "index.html"), TEST_COMPOSITION_HTML, "utf8");

    const launched = await connectOrLaunchBrowser();
    browser = launched.browser;
    external = launched.external;
    context = await browser.createBrowserContext();
    page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err instanceof Error ? err.message : String(err));
    });
    page.on("response", (res) => {
      if (res.status() >= 500) server500s.push(`${res.status()} ${res.url()}`);
    });
    page.on("request", (req) => {
      const url = req.url();
      if (/posthog\.com|heygen\.com|heygen\.ai/i.test(url)) {
        forbiddenOutboundRequests.push(url);
      }
    });
  }, 60_000);

  afterAll(async () => {
    await page?.close().catch(() => undefined);
    await context?.close().catch(() => undefined);
    if (browser) {
      if (external) await browser.disconnect();
      else await browser.close();
    }
    await server?.stop().catch(() => undefined);
    rmSync(workDir, { recursive: true, force: true });
  });

  async function invokeMcp(toolName: string, args: Record<string, unknown> = {}) {
    const res = await fetch(`${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Cut-Mcp-Secret": internalSecret,
      },
      body: JSON.stringify({ toolName, args }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as { origin: string; result: Record<string, unknown> };
  }

  it("verifies unified 40px header, lockUserCanvasEdits, extraAgentTools, offline Catalog, SkillStudioModal, and 6 multi-viewport screenshots", async () => {
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await page.goto(`${baseUrl}/?lang=en#project/${encodeURIComponent(projectId)}`, {
      waitUntil: "domcontentloaded",
    });

    // Authenticate
    await page.waitForSelector('input[type="password"]', { timeout: 15_000 });
    await page.type('input[type="password"]', AUTH_TOKEN);
    await page.click('button[type="submit"]');

    // Wait for embedded Studio & live WebMCP bridge
    await waitForText(page, "MCP: Browser", 25_000);
    await page.waitForSelector('[data-testid="header-capture"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="header-inspector"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="header-export"]', { timeout: 15_000 });
    await new Promise((r) => setTimeout(r, 800));

    // ── 1. Unified Single 40px Header + Zero Upsell/Duplicate Header Audit ───
    const headerAudit = await page.evaluate(() => {
      const headers = Array.from(document.querySelectorAll("header"));
      const mainHeader = headers[0];
      const rect = mainHeader?.getBoundingClientRect();
      const bodyText = document.body.innerText ?? "";
      return {
        headerCount: headers.length,
        headerHeight: rect ? Math.round(rect.height) : 0,
        exportButtonsCount: document.querySelectorAll('[data-testid="header-export"]').length,
        captureHref: document.querySelector('[data-testid="header-capture"]')?.getAttribute("href"),
        hasQuickShare: bodyText.includes("QuickShare") || Boolean(document.querySelector('[aria-label="Share"]')),
        hasOpenInDesktop:
          bodyText.includes("Open in Desktop") || bodyText.includes("Install the desktop app"),
        hasFeedbackCard: bodyText.includes("Send feedback"),
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });

    expect(headerAudit.headerCount).toBe(1);
    expect(headerAudit.headerHeight).toBe(40);
    expect(headerAudit.exportButtonsCount).toBe(1);
    expect(headerAudit.captureHref).toContain("/api/projects/");
    expect(headerAudit.hasQuickShare).toBe(false);
    expect(headerAudit.hasOpenInDesktop).toBe(false);
    expect(headerAudit.hasFeedbackCard).toBe(false);
    expect(headerAudit.horizontalOverflow).toBe(false);

    // Toggle Inspector from unified top bar (active -> hidden -> active)
    const initialInspectorPressed = await page.$eval(
      '[data-testid="header-inspector"]',
      (el) => el.getAttribute("aria-pressed"),
    );
    await page.click('[data-testid="header-inspector"]');
    await new Promise((r) => setTimeout(r, 250));
    const toggledInspectorPressed = await page.$eval(
      '[data-testid="header-inspector"]',
      (el) => el.getAttribute("aria-pressed"),
    );
    expect(toggledInspectorPressed).not.toBe(initialInspectorPressed);
    // Toggle back so workspace stays balanced
    await page.click('[data-testid="header-inspector"]');
    await new Promise((r) => setTimeout(r, 250));

    // Verify bridged Dock Window Menu inside View dropdown
    await page.click('button[aria-label="View layout menu"]');
    await page.waitForSelector('[data-testid="dock-panel-toggle-catalog"]', { timeout: 5_000 });
    await page.waitForSelector('[data-testid="dock-panel-toggle-renders"]', { timeout: 5_000 });
    await page.keyboard.press("Escape");
    await new Promise((r) => setTimeout(r, 150));

    // Real Frame Capture round-trip from unified header: click Capture and verify HTTP 200 valid PNG
    const captureRespPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}/thumbnail/`) &&
        res.url().includes("format=png"),
      { timeout: 25_000 },
    );
    await page.click('[data-testid="header-capture"]');
    const captureResp = await captureRespPromise;
    expect(captureResp.status()).toBe(200);
    expect(captureResp.headers()["content-type"] ?? "").toContain("image/png");
    const captureFetch = await fetch(captureResp.url(), {
      headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
    });
    expect(captureFetch.status).toBe(200);
    const captureBuf = new Uint8Array(await captureFetch.arrayBuffer());
    // Valid PNG magic header: 89 50 4E 47
    expect(captureBuf.length).toBeGreaterThan(1000);
    expect(captureBuf[0]).toBe(0x89);
    expect(captureBuf[1]).toBe(0x50);
    expect(captureBuf[2]).toBe(0x4e);
    expect(captureBuf[3]).toBe(0x47);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="header-capture"]')?.getAttribute("aria-disabled") === null,
      { timeout: 10_000 },
    );

    // Capture Screenshot 1: 1440x900 Dark Studio
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-01-dark-1440x900.png") });

    // ── 2. lockUserCanvasEdits + WebMCP studio_transform persistence ─────────
    const lookRes = await invokeMcp("studio_look", { limit: 30 });
    expect(lookRes.origin).toBe("browser");
    const elements = (lookRes.result.elements ?? []) as Array<{ handle: string; label?: string }>;
    const heroEl = elements.find((e) => (e.label ?? "").includes("Cut Native Studio") || e.handle.includes("hero-title"));
    expect(heroEl).toBeDefined();

    // Switch to Approve mode so the studio_transform call pauses in rehearsal
    await page.click('[data-rehearsal-mode-btn="approve"]');
    await new Promise((r) => setTimeout(r, 150));

    // Before rehearsal, user canvas is unlocked
    const lockedBefore = await page.$eval(
      "[data-user-canvas-locked]",
      (el) => el.getAttribute("data-user-canvas-locked"),
    );
    expect(lockedBefore).toBe("false");

    // Start a studio_transform call — it enters Rehearsal awaiting approval
    const transformPromise = invokeMcp("studio_transform", {
      handle: heroEl!.handle,
      x: 180,
      y: 95,
    });

    await page.waitForSelector('[data-rehearsal-ghost="studio_transform"]', { timeout: 12_000 });

    // While rehearsal is active, native lockUserCanvasEdits MUST lock BOTH canvas and timeline edits
    const lockStateDuring = await page.evaluate(() => ({
      canvasLocked: document
        .querySelector("[data-user-canvas-locked]")
        ?.getAttribute("data-user-canvas-locked"),
      timelineLocked: document
        .querySelector("[data-studio-timeline]")
        ?.getAttribute("data-timeline-edits-locked"),
    }));
    expect(lockStateDuring.canvasLocked).toBe("true");
    expect(lockStateDuring.timelineLocked).toBe("true");

    // Attempt manual canvas drag, double-click inline text, Delete/Backspace, and Ctrl+Z while locked
    // — NONE of them may mutate index.html or open inline text editing
    const htmlBeforeManualDrag = readFileSync(join(projectDir, "index.html"), "utf8");
    const canvasBox = await page.$eval('[aria-label="Composition canvas"]', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
    await page.mouse.move(canvasBox.x + canvasBox.w * 0.25, canvasBox.y + canvasBox.h * 0.25);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + canvasBox.w * 0.45, canvasBox.y + canvasBox.h * 0.4, {
      steps: 6,
    });
    await page.mouse.up();
    await page.mouse.click(canvasBox.x + canvasBox.w * 0.25, canvasBox.y + canvasBox.h * 0.25, {
      count: 2,
    });
    await page.keyboard.press("Delete");
    await page.keyboard.press("Backspace");
    await page.keyboard.down("Control");
    await page.keyboard.press("z");
    await page.keyboard.up("Control");
    await new Promise((r) => setTimeout(r, 250));
    const editingTextDuringLock = await page.evaluate(
      () => document.querySelector('[data-editing-text="true"]') !== null,
    );
    expect(editingTextDuringLock).toBe(false);
    expect(readFileSync(join(projectDir, "index.html"), "utf8")).toBe(htmlBeforeManualDrag);

    // Now accept the rehearsal (press 'A') — WebMCP commit MUST still succeed even while locked!
    await page.keyboard.press("a");
    const transformRes = await transformPromise;
    expect(transformRes.origin).toBe("browser");
    expect(transformRes.result.ok).toBe(true);

    // Wait briefly for disk save and verify transform persisted to index.html
    await new Promise((r) => setTimeout(r, 500));
    const htmlAfterCommit = readFileSync(join(projectDir, "index.html"), "utf8");
    expect(htmlAfterCommit).not.toBe(htmlBeforeManualDrag);
    // #hero-title has a GSAP tween at t=0, so Studio's GSAP-aware commit writes x: 180 / y: 119 (24+95)
    expect(htmlAfterCommit).toMatch(/x:\s*180|translate:\s*180px\s+95px/i);

    // After rehearsal completes, canvas unlocks cleanly
    await page.waitForFunction(
      () => document.querySelector("[data-user-canvas-locked]")?.getAttribute("data-user-canvas-locked") === "false",
      { timeout: 8_000 },
    );

    // ── 3. Custom extraAgentTools Round-Trip via McpRouter ───────────────────
    await page.evaluate(() => {
      const reg = (
        window as unknown as {
          __cutRegisterExtraAgentTool?: (tool: Record<string, unknown>) => () => void;
        }
      ).__cutRegisterExtraAgentTool;
      reg?.({
        name: "cut_custom_ping",
        title: "Custom Host Ping",
        description: "Test custom WebMCP tool registered via StudioApp extraAgentTools",
        inputSchema: {
          type: "object",
          properties: { echo: { type: "string" } },
          additionalProperties: false,
        },
        annotations: { readOnlyHint: true },
        execute: async (input: object) => {
          const echo = Reflect.get(input, "echo");
          return { ok: true, echoed: String(echo ?? ""), via: "extraAgentTools" };
        },
      });
    });

    // Wait until McpRouter sees the custom tool registered
    await page.waitForFunction(
      async (pid: string) => {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}/mcp-status`, {
          credentials: "same-origin",
        });
        if (!res.ok) return false;
        const data = (await res.json()) as { registeredTools?: string[] };
        return Array.isArray(data.registeredTools) && data.registeredTools.includes("cut_custom_ping");
      },
      { timeout: 10_000 },
      projectId,
    );

    const customRes = await invokeMcp("cut_custom_ping", { echo: "hello-cut-ext" });
    expect(customRes.origin).toBe("browser");
    expect(customRes.result).toEqual({
      ok: true,
      echoed: "hello-cut-ext",
      via: "extraAgentTools",
    });

    // Also verify /internal/mcp/:projectId/tools exposes the custom tool schema for @cut/mcp-studio stdio bridge
    const toolsListRes = await fetch(
      `${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/tools`,
      {
        headers: { "X-Cut-Mcp-Secret": internalSecret },
      },
    );
    expect(toolsListRes.status).toBe(200);
    const toolsListBody = (await toolsListRes.json()) as {
      tools: Array<{ name: string; title: string; readOnly: boolean }>;
    };
    const customToolDef = toolsListBody.tools.find((t) => t.name === "cut_custom_ping");
    expect(customToolDef).toMatchObject({
      name: "cut_custom_ping",
      title: "Custom Host Ping",
      readOnly: true,
    });

    // Cleanly unregister custom tool
    await page.evaluate(() => {
      const unreg = (
        window as unknown as { __cutUnregisterExtraAgentTool?: (name: string) => void }
      ).__cutUnregisterExtraAgentTool;
      unreg?.("cut_custom_ping");
    });

    // ── 4. Offline Catalog Tab + Block Install ───────────────────────────────
    const catalogTabPoint = await page.evaluate(() => {
      const candidates = Array.from(document.querySelectorAll(".dv-tab, [role='tab'], button"));
      const tab = candidates.find((el) => (el.textContent ?? "").trim() === "Catalog");
      if (!tab) return null;
      const r = tab.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    expect(catalogTabPoint).not.toBeNull();
    await page.mouse.click(catalogTabPoint!.x, catalogTabPoint!.y);
    await page.waitForSelector('input[aria-label="Search blocks"]', { timeout: 15_000 });
    await page.type('input[aria-label="Search blocks"]', "Aurora");
    await waitForText(page, "Aurora", 10_000);
    await new Promise((r) => setTimeout(r, 300));

    // Regression check: hovering an offline Catalog card (no remote preview video/poster)
    // must NOT render a solid black overlay over the Preview stage
    const cardBox = await page.evaluate(() => {
      const card = document.querySelector(".group\\/card");
      if (!card) return null;
      const r = card.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    expect(cardBox).not.toBeNull();
    await page.mouse.move(cardBox!.x, cardBox!.y);
    await new Promise((r) => setTimeout(r, 450));
    const blankPreviewOverlayShown = await page.evaluate(
      () => document.querySelector(".absolute.inset-0.z-30.bg-black.pointer-events-none") !== null,
    );
    expect(blankPreviewOverlayShown).toBe(false);
    await page.mouse.move(10, 10);

    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-08-offline-catalog.png") });

    // Install block via API (exact route Studio Catalog calls) and confirm files written
    const installRes = await fetch(
      `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/registry/install`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ blockName: "aurora" }),
      },
    );
    expect(installRes.status).toBe(200);
    const installBody = (await installRes.json()) as { written: string[]; block: { name: string } };
    expect(installBody.block.name).toBe("aurora");
    expect(installBody.written[0]).toBe("compositions/aurora.html");
    expect(existsSync(join(projectDir, "compositions", "aurora.html"))).toBe(true);

    // ── 5. Cut Skills Popover + SkillStudioModal CRUD + Slash Autocomplete ───
    await clickButtonByText(page, "Skills");
    await waitForText(page, "Cut Skills (.agents/skills)", 8_000);
    await page.click('[data-testid="manage-skills-btn"]');
    await page.waitForSelector('[data-testid="skill-studio-modal"]', { timeout: 8_000 });
    await waitForText(page, "/skill-creator", 8_000);

    // Capture SkillStudioModal screenshot
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-07-skill-studio-modal.png") });

    // Click New Custom Skill -> default name is `script-designer`
    await page.click('[data-testid="new-skill-btn"]');
    await page.waitForSelector('[data-testid="new-skill-name-input"]', { timeout: 5_000 });

    const originalDraft = await page.$eval(
      '[data-testid="skill-markdown-editor"]',
      (el) => (el as HTMLTextAreaElement).value,
    );

    // Inject empty content to confirm live lint invalidates empty draft (never stale valid)
    await page.evaluate(() => {
      const ta = document.querySelector('[data-testid="skill-markdown-editor"]') as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, "");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="skill-lint-status"]')?.textContent ?? "").includes("lint error") &&
        (document.querySelector('[data-testid="save-skill-btn"]') as HTMLButtonElement | null)?.disabled === true,
      { timeout: 5_000 },
    );

    // Inject an inline backtick trap (`>150ms`) to verify live lint rejects it
    await page.evaluate((bad: string) => {
      const ta = document.querySelector('[data-testid="skill-markdown-editor"]') as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, bad);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }, `${originalDraft}\nBad trap \`>150ms\`.\n`);

    await page.waitForFunction(
      () => (document.querySelector('[data-testid="skill-lint-status"]')?.textContent ?? "").includes("lint error"),
      { timeout: 6_000 },
    );

    // Restore clean template and save `/script-designer`
    await page.evaluate((good: string) => {
      const ta = document.querySelector('[data-testid="skill-markdown-editor"]') as HTMLTextAreaElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, good);
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }, originalDraft);

    await page.waitForFunction(
      () => (document.querySelector('[data-testid="skill-lint-status"]')?.textContent ?? "").includes("Valid SKILL.md"),
      { timeout: 6_000 },
    );

    await page.click('[data-testid="save-skill-btn"]');
    await waitForText(page, "Saved /script-designer", 8_000);

    // Close modal and confirm `/script-designer` appears even on bare `/` (>14 slash items)
    await page.click('button[aria-label="Close Cut Skills Studio"]');
    await page.waitForSelector('textarea[placeholder*="Describe edits"]', { timeout: 5_000 });
    await page.click('textarea[placeholder*="Describe edits"]');
    await page.type('textarea[placeholder*="Describe edits"]', "/");
    await waitForText(page, "/script-designer", 8_000);

    // Clear composer input
    await page.evaluate(() => {
      const ta = document.querySelector('textarea[placeholder*="Describe edits"]') as HTMLTextAreaElement | null;
      if (!ta) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, "");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // ── 5B. Real End-to-End MP4 Export from Unified WorkspaceHeader ──────────
    // Shorten duration to 1s for a fast, real Chromium + FFmpeg MP4 render check
    const curHtml = readFileSync(join(projectDir, "index.html"), "utf8");
    writeFileSync(
      join(projectDir, "index.html"),
      curHtml.replace(/data-duration="6"/g, 'data-duration="1"'),
      "utf8",
    );
    await new Promise((r) => setTimeout(r, 400));

    const exportStartPromise = page.waitForResponse(
      (res) =>
        res.request().method() === "POST" &&
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}/render`),
      { timeout: 20_000 },
    );
    await page.click('[data-testid="header-export"]');
    const exportStartResp = await exportStartPromise;
    expect(exportStartResp.status()).toBeLessThan(300);
    const startedRender = (await exportStartResp.json()) as { jobId?: string };
    expect(typeof startedRender.jobId).toBe("string");

    // Poll project renders until an MP4 finishes cleanly
    let renderedMp4Path: string | null = null;
    const renderDeadline = Date.now() + 90_000;
    while (Date.now() < renderDeadline) {
      const rendersDir = join(projectDir, "renders");
      if (existsSync(rendersDir)) {
        const files = readdirSync(rendersDir);
        const metaFiles = files.filter((f) => f.endsWith(".meta.json"));
        for (const mf of metaFiles) {
          try {
            const meta = JSON.parse(readFileSync(join(rendersDir, mf), "utf8")) as {
              status?: string;
              error?: string;
            };
            if (meta.status === "failed") {
              throw new Error(`Export render failed: ${meta.error ?? "unknown error"}`);
            }
            if (meta.status === "complete") {
              const mp4Name = mf.replace(/\.meta\.json$/, ".mp4");
              const candidate = join(rendersDir, mp4Name);
              if (existsSync(candidate) && statSync(candidate).size > 1000) {
                renderedMp4Path = candidate;
                break;
              }
            }
          } catch (err) {
            if (err instanceof Error && err.message.startsWith("Export render failed")) throw err;
          }
        }
      }
      if (renderedMp4Path) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(renderedMp4Path).not.toBeNull();

    // Regression check: @hono/node-server inside @cut/producer MUST NOT clobber Bun's global
    // Response; HTTP 206 streaming of the rendered MP4 and subsequent API routes must succeed!
    const viewRangeResp = await fetch(
      `${baseUrl}/api/render/${encodeURIComponent(startedRender.jobId!)}/view`,
      {
        headers: {
          Authorization: `Bearer ${AUTH_TOKEN}`,
          Range: "bytes=0-1023",
        },
      },
    );
    expect(viewRangeResp.status).toBe(206);
    expect((await viewRangeResp.arrayBuffer()).byteLength).toBe(1024);

    const postRenderHealth = await fetch(`${baseUrl}/api/cut/projects`, {
      headers: { Authorization: `Bearer ${AUTH_TOKEN}` },
    });
    expect(postRenderHealth.status).toBe(200);

    // Probe real rendered MP4 with ffprobe
    const probe = Bun.spawnSync(
      [
        FFPROBE,
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height",
        "-of",
        "json",
        renderedMp4Path!,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(probe.exitCode).toBe(0);
    const probeJson = JSON.parse(probe.stdout.toString("utf8")) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
    };
    const videoStream = (probeJson.streams ?? []).find((s) => s.codec_type === "video");
    expect(videoStream).toBeDefined();
    expect(Number.parseFloat(probeJson.format?.duration ?? "0")).toBeGreaterThan(0.5);

    // ── 6. Remaining Multi-Viewport Screenshots (Dark & Warm Paper) ──────────
    // Screenshot 2: 1024x600 Dark Studio
    await page.setViewport({ width: 1024, height: 600, deviceScaleFactor: 1 });
    await new Promise((r) => setTimeout(r, 350));
    const dark1024Overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(dark1024Overflow).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-02-dark-1024x600.png") });

    // Screenshot 3: 390x844 Dark Studio
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await new Promise((r) => setTimeout(r, 350));
    const dark390Overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(dark390Overflow).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-03-dark-390x844.png") });

    // Switch to Warm Paper theme
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    await new Promise((r) => setTimeout(r, 300));
    await page.click('button[aria-label="Toggle theme"]');
    await new Promise((r) => setTimeout(r, 350));
    const paperOverflow1440 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(paperOverflow1440).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-04-paper-1440x900.png") });

    // Capture SkillStudioModal in Warm Paper theme too
    await clickButtonByText(page, "Skills");
    await page.click('[data-testid="manage-skills-btn"]');
    await page.waitForSelector('[data-testid="skill-studio-modal"]', { timeout: 8_000 });
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-09-skill-studio-paper.png") });
    await page.click('button[aria-label="Close Cut Skills Studio"]');
    await new Promise((r) => setTimeout(r, 200));

    // Screenshot 5: 1024x600 Warm Paper
    await page.setViewport({ width: 1024, height: 600, deviceScaleFactor: 1 });
    await new Promise((r) => setTimeout(r, 350));
    const paperOverflow1024 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(paperOverflow1024).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-05-paper-1024x600.png") });

    // Screenshot 6: 390x844 Warm Paper
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2 });
    await new Promise((r) => setTimeout(r, 350));
    const paperOverflow390 = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(paperOverflow390).toBe(false);
    await page.screenshot({ path: join(SCREENSHOT_DIR, "int-06-paper-390x844.png") });

    // Final Zero-Error & Zero-Leak Assertions
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(server500s).toEqual([]);
    expect(forbiddenOutboundRequests).toEqual([]);
  }, 180_000);
});
