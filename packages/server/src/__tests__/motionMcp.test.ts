import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCutServer, type CutRunningServer } from "../index.js";
import { unmountMotion } from "../templates/mountMotion.js";
import { TemplateMarketService } from "../templates/templateMarketService.js";
import { applyMotionValues, readMotionParams } from "../templates/motionValues.js";
import { compositionHtml, FakeGithub, repoFiles, templateFiles } from "./templateRepoFixture.js";

const SECRET = "motion-secret";
const ID = "cut-template/price-list";

const params = [
  { key: "title", label: "标题", type: "text", default: "夏季价目表" },
  { key: "ground", label: "底色", type: "color", default: "#123456" },
  { key: "mode", label: "模式", type: "select", default: "mode-a", options: [{ label: "A", value: "mode-a" }, { label: "B", value: "mode-b" }] },
  { key: "size", label: "大小", type: "number", default: "4", min: 1, max: 5 },
];
const html = compositionHtml(
  "price-list",
  "夏季价目表",
  '<i data-mode="mode-a"></i><style>#price-list-root { --ground: #123456; }</style>',
);
const fixture = {
  ...templateFiles("price-list", {
    html,
    manifest: {
      title: "价目表",
      description: "理发店价格逐行出现",
      tags: ["价格"],
      params,
      files: [
        { path: "price-list.html", type: "hyperframes:composition" },
        { path: "assets/mark.png", type: "hyperframes:asset" },
        { path: "REFERENCE.md", type: "hyperframes:asset" },
      ],
    },
  }),
  "blocks/price-list/REFERENCE.md": "# 价目表\n\n## 适用场景\n\n展示服务价格。",
};

const EXAMPLE = '<video src="assets/speaker-cutout.webm"></video><script>const SLOW = 0.28;</script>';
const sketch = templateFiles("sketch", { manifest: { title: "草图", tags: ["仅供参考", "构图"] } });
const recipe = {
  "recipes/behind/registry-item.json": JSON.stringify({
    name: "behind",
    type: "hyperframes:recipe",
    title: "字幕穿过人物",
    description: "字从人物身后经过",
    tags: ["遮挡"],
    needs: ["人物实拍视频", "抠像"],
    files: [
      { path: "example.html", type: "hyperframes:asset" },
      { path: "REFERENCE.md", type: "hyperframes:asset" },
    ],
  }),
  "recipes/behind/REFERENCE.md": "# 字幕穿过人物\n\n## 预处理\n\n先抠像。",
  "recipes/behind/example.html": EXAMPLE,
  "recipes/empty/registry-item.json": JSON.stringify({
    name: "empty",
    type: "hyperframes:recipe",
    title: "没有正文",
    files: [{ path: "example.html", type: "hyperframes:asset" }],
  }),
  "recipes/empty/example.html": EXAMPLE,
};

function repository() {
  const files: Record<string, string | Buffer> = { ...repoFiles({ "price-list": fixture, sketch }), ...recipe };
  const registry = JSON.parse(String(files["registry.json"]));
  registry.recipes = [{ name: "behind" }, { name: "empty" }];
  return { ...files, "registry.json": JSON.stringify(registry) };
}

let root = "";
let server: CutRunningServer;
let project: { id: string; dir: string };
const github = new FakeGithub();

async function call(toolName: string, args: Record<string, unknown> = {}) {
  const res = await fetch(`${server.origin}/internal/mcp/app/invoke`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Cut-Mcp-Secret": SECRET },
    body: JSON.stringify({ toolName, args }),
  });
  const body = (await res.json()) as { result?: unknown };
  return (body.result ?? body) as Record<string, any>;
}

const page = () => readFileSync(join(project.dir, "index.html"), "utf8");

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "cut-motion-"));
  github.commit("junzhij/cut-template", "a".repeat(40), repository());
  server = await startCutServer({
    host: "127.0.0.1",
    port: 0,
    authToken: "motion-token",
    internalMcpSecret: SECRET,
    dbPath: join(root, "cut.db"),
    settingsKeyFile: join(root, "settings.key"),
    projectsDir: join(root, "projects"),
    snapshotsDir: join(root, "snapshots"),
    brandKitsDir: join(root, "brand-kits"),
    libraryDir: join(root, "library"),
    historyRoot: join(root, "history"),
    skillsDir: join(root, "skills"),
    templateMarket: { dir: join(root, "market"), fetchImpl: github.fetch },
  });
  const created = await call("project_manage", { action: "create", name: "Salon", aspectRatio: "16:9" });
  project = created.project;
}, 60_000);

afterAll(async () => {
  await server?.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("motion tools", () => {
  test("search reads the official repository on first use and ranks across sources", async () => {
    const found = await call("motion_search", { query: "价格 price-list-nothing" });
    expect(found.motions[0]).toMatchObject({ id: ID, title: "价目表", aspectRatio: "16:9", duration: 4 });
    expect(github.downloads).not.toContain("blocks/price-list/price-list.html");

    const builtIn = await call("motion_search", { source: "cut", query: "bar chart", limit: 2 });
    expect(builtIn.motions).toHaveLength(2);
    expect(builtIn.nextOffset).toBe(2);
    expect((await call("motion_search", { query: "zzzzqq" })).motions).toEqual([]);
  });

  test("get returns parameters, notes and the poster", async () => {
    const got = await call("motion_get", { motionId: ID });
    expect(got.reference).toContain("适用场景");
    expect(got.params.map((p: any) => [p.key, p.default, p.settable])).toEqual([
      ["title", "夏季价目表", true],
      ["ground", "#123456", true],
      ["mode", "mode-a", true],
      ["size", "4", false],
    ]);
    expect(got._mcpImages[0].mimeType).toBe("image/png");
    expect(got.html).toBeUndefined();
    expect((await call("motion_get", { motionId: "cut/nope" })).code).toBe("template_not_found");
  });

  test("a recipe is found by what it needs and read in full, but never inserted", async () => {
    const found = await call("motion_search", { type: "recipe", query: "抠像" });
    expect(found.motions).toEqual([
      expect.objectContaining({ id: "cut-template/behind", type: "recipe", needs: ["人物实拍视频", "抠像"] }),
    ]);
    // Without its text a recipe teaches nothing
    expect((await call("motion_get", { motionId: "cut-template/empty" })).code).toBe("template_not_found");

    const got = await call("motion_get", { motionId: "cut-template/behind" });
    expect(got).toMatchObject({ ok: true, usage: "follow", reference: expect.stringContaining("先抠像") });
    expect(got.examples).toEqual([{ path: "example.html", content: EXAMPLE }]);

    const before = page();
    const res = await call("motion_insert", { motionId: "cut-template/behind", projectId: project.id });
    expect(res).toMatchObject({ ok: false, code: "invalid_request" });
    expect(page()).toBe(before);
  });

  test("a catalog saved before Cut knew recipes is read again on an update check", async () => {
    const path = join(root, "market", "cache", "cut-template", "a".repeat(40), "catalog.json");
    const { format: _, ...old } = JSON.parse(readFileSync(path, "utf8"));
    old.templates = old.templates.filter((t: any) => t.item.type !== "hyperframes:recipe");
    writeFileSync(path, JSON.stringify(old));
    const market = new TemplateMarketService({ dir: join(root, "market"), fetchImpl: github.fetch });
    const ids = () => market.listTemplates().map((t) => t.id);
    expect(ids()).not.toContain("cut-template/behind");
    expect(await market.checkUpdate("cut-template")).toMatchObject({ upToDate: true });
    expect(ids()).toContain("cut-template/behind");
  });

  test("a design for reference is inserted only when asked for as it is", async () => {
    const motionId = "cut-template/sketch";
    const found = await call("motion_search", { query: "草图" });
    expect(found.motions[0]).toMatchObject({ id: motionId, referenceOnly: true });
    const got = await call("motion_get", { motionId });
    expect(got).toMatchObject({ referenceOnly: true, next: expect.stringContaining("own footage") });

    const args = { motionId, projectId: project.id, mount: false };
    expect(await call("motion_insert", args)).toMatchObject({ ok: false, code: "invalid_request" });
    expect(await call("motion_insert", { ...args, asIs: true })).toMatchObject({ ok: true });
  });

  test("a wrong value changes nothing in the project", async () => {
    const before = page();
    for (const values of [{ titel: "x" }, { ground: "red;}" }, { mode: "mode-c" }, { size: 2 }]) {
      const res = await call("motion_insert", { motionId: ID, projectId: project.id, values });
      expect(res).toMatchObject({ ok: false, code: "invalid_request" });
    }
    expect(page()).toBe(before);
  });

  test("insert applies values, keeps an earlier scene's copy and can be taken back", async () => {
    const before = page();
    const first = await call("motion_insert", { motionId: ID, projectId: project.id, start: 1 });
    const second = await call("motion_insert", {
      motionId: ID,
      projectId: project.id,
      start: 2,
      duration: 40,
      values: { title: "剪发 <b>$& 88</b>", ground: "#ff0000", mode: "mode-b" },
    });
    expect(second).toMatchObject({ ok: true, elementId: "price-list_2", videoDuration: 42 });
    expect(second.track).not.toBe(first.track);
    expect(second.compositionFile).not.toBe(first.compositionFile);
    const copy = (file: string) => readFileSync(join(project.dir, file), "utf8");
    expect(copy(first.compositionFile)).toBe(html);
    expect(copy(second.compositionFile)).toContain("剪发 &lt;b&gt;$&amp; 88&lt;/b&gt;</h1>");
    expect(copy(second.compositionFile)).toContain("--ground: #ff0000;");
    expect(copy(second.compositionFile)).toContain('data-mode="mode-b"');
    // Each scene answers to its own id, or both scripts would drive the same one
    expect(copy(second.compositionFile)).toContain('data-composition-id="price-list_2"');
    expect(copy(second.compositionFile)).toContain('window.__timelines["price-list_2"]');
    expect(page()).toContain('data-duration="42"');

    // Edits made after the insertion survive taking it back
    writeFileSync(join(project.dir, "index.html"), page().replace("</body>", "<!-- later --></body>"));
    for (const [id, was, became] of [["price-list_2", before, "42"], ["price-list", before, null]] as const) {
      const hfId = new RegExp(`id="${id}"\\s+data-hf-id="([^"]+)"`).exec(page())![1]!;
      const duration = /data-composition-id="main"[^>]*data-duration="([^"]+)"/.exec(was)?.[1] ?? null;
      unmountMotion(project.dir, { hfId, durationBefore: duration, durationAfter: became ?? duration });
    }
    expect(page()).toBe(before.replace("</body>", "<!-- later --></body>"));
  });

  test("mount: false copies only", async () => {
    const before = page();
    const res = await call("motion_insert", { motionId: ID, projectId: project.id, mount: false });
    expect(res.hostHtml).toContain(`data-composition-src="${res.compositionFile}"`);
    expect(page()).toBe(before);
  });

  test("a built-in component with declared variables gets them on its host", async () => {
    const got = await call("motion_get", { motionId: "cut/camera-shake" });
    expect(got).toMatchObject({ usage: "mount" });
    expect(got.params.map((p: any) => p.key)).toContain("shakeIntensity");
    const res = await call("motion_insert", {
      motionId: "cut/camera-shake",
      projectId: project.id,
      mount: false,
      values: { shakeIntensity: 2, shakeProfile: "rig-6d-wobble" },
    });
    expect(res.hostHtml).toContain(
      'data-variable-values="{&quot;shakeIntensity&quot;:2,&quot;shakeProfile&quot;:&quot;rig-6d-wobble&quot;}"',
    );
  });

  test("a snippet is copied, never placed on the timeline", async () => {
    const before = page();
    expect(await call("motion_get", { motionId: "cut/blur-in" })).toMatchObject({
      usage: "paste",
      reference: expect.stringContaining("Paste the markup"),
    });
    const res = await call("motion_insert", { motionId: "cut/blur-in", projectId: project.id });
    expect(res).toMatchObject({ ok: true, mounted: false, files: ["compositions/components/blur-in.html"] });
    expect(page()).toBe(before);
  });
});

test("values inside scripts stay text", () => {
  const item = { type: "hyperframes:block", params: [{ key: "t", label: "t", type: "text", default: "HELLO" }] } as any;
  const source = `<div></div><script>const t = 'HELLO';</script>`;
  expect(readMotionParams(item, source)[0]!.settable).toBe(true);
  const { html: out } = applyMotionValues(item, source, { t: "a'</script>" });
  expect(out).toBe(`<div></div><script>const t = 'a\\u0027\\u003c/script>';</script>`);
});
