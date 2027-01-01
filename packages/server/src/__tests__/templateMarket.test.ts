import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installOfflineRegistryBlock } from "../projects/offlineRegistry.js";
import { createTemplateMarketRoutes } from "../routes/templateMarket.js";
import { listGithubFiles, parseGithubRepo } from "../templates/githubRepo.js";
import { TemplateMarketService } from "../templates/templateMarketService.js";
import { findForbiddenAddress } from "../templates/validateTemplates.js";
import {
  compositionHtml,
  FakeGithub,
  PNG,
  repoFiles,
  templateFiles,
} from "./templateRepoFixture.js";

const A = "a".repeat(40);
const B = "b".repeat(40);
const REPO = "demo/motion-kit";
const SOURCE = "demo~motion-kit";

let root: string;
let project: string;
let github: FakeGithub;
let market: TemplateMarketService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cut-market-"));
  project = join(root, "project");
  mkdirSync(project);
  writeFileSync(join(project, "index.html"), "my page");
  github = new FakeGithub();
  github.commit(REPO, A, repoFiles({ intro: templateFiles("intro") }));
  market = new TemplateMarketService({ dir: join(root, "market"), fetchImpl: github.fetch });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  return promise.then(
    () => undefined,
    (err: { code?: string }) => err.code,
  );
}

let checked = 0;

/** The reason one template is refused, whether its catalog entry or its content is at fault. */
async function issueFor(
  options: Parameters<typeof templateFiles>[1],
  extra = {},
): Promise<string | undefined> {
  const commit = (++checked).toString(16).padStart(40, "0");
  github.commit(REPO, commit, { ...repoFiles({ x1: templateFiles("x1", options) }), ...extra });
  const seen = await market.inspect({ repo: REPO });
  expect(seen.templates.length + seen.issues.length).toBe(1);
  if (seen.issues[0]) return seen.issues[0].code;
  await market.addSource({ repo: REPO, commit });
  const { issue } = await market.prepare(SOURCE, "x1");
  await market.removeSource(SOURCE);
  return issue?.code;
}

describe("repository addresses", () => {
  test("accepts the usual ways of writing one", () => {
    const expected = { owner: "demo", repo: "motion-kit", ref: null };
    for (const input of [
      "demo/motion-kit",
      " https://github.com/demo/motion-kit.git ",
      "github.com/demo/motion-kit/",
      "git@github.com:demo/motion-kit.git",
    ]) {
      expect(parseGithubRepo(input)).toEqual(expected);
    }
    expect(parseGithubRepo("https://github.com/demo/motion-kit/tree/feat/x").ref).toBe("feat/x");
  });

  test("refuses other hosts, odd paths and unsafe refs", () => {
    for (const input of [
      "",
      "demo",
      "https://evil.example/demo/kit",
      "demo/..",
      "../x",
      "demo/kit/blob/main/a",
      "demo/a b",
    ]) {
      expect(() => parseGithubRepo(input)).toThrow();
    }
    expect(() => parseGithubRepo(REPO, "../../x")).toThrow();
    expect(() => parseGithubRepo(REPO, "-x")).toThrow();
  });
});

test("the file list keeps regular files with safe names only", async () => {
  github.commit(
    REPO,
    B,
    { "ok.txt": "ok", ".git/config": "x", "a\\b.txt": "x", "../up.txt": "x" },
    { links: ["link.txt"] },
  );
  const files = await listGithubFiles({ owner: "demo", repo: "motion-kit" }, B, github.fetch);
  expect([...files.keys()]).toEqual(["ok.txt"]);
});

describe("template checks", () => {
  test("a normal template passes", async () => {
    expect(await issueFor({})).toBeUndefined();
  });

  test("refuses what could reach outside the template", async () => {
    const html = (extra: string) => ({ html: compositionHtml("x1", "x", extra) });
    expect(await issueFor(html('<img src="https://evil.example/a.png">'))).toBe("external_url");
    expect(await issueFor(html('<script src="//evil.example/a.js"></script>'))).toBe("external_url");
    expect(
      await issueFor(html('<script src="https://cdn.jsdelivr.net/gh/a/b@1.0.0/x.js"></script>')),
    ).toBe("external_url");
    expect(await issueFor(html("<script>new WebSocket(u)</script>"))).toBe("network_code");
    expect(await issueFor(html('<iframe src="x1.html"></iframe>'))).toBe("network_code");
    expect(await issueFor(html('<img src="../../index.html">'))).toBe("unlisted_reference");
    expect(await issueFor(html('<img src="assets/gone.png">'))).toBe("unlisted_reference");
  });

  test("refuses broken or unsupported manifests", async () => {
    const files = (path: string) => ({ manifest: { files: [{ path }] } });
    expect(await issueFor(files("../../../etc/passwd"))).toBe("unsafe_path");
    expect(await issueFor(files("/etc/passwd"))).toBe("unsafe_path");
    expect(await issueFor(files("gone.html"))).toBe("missing_file");
    expect(await issueFor(files("run.sh"), { "blocks/x1/run.sh": "x" })).toBe("unsupported_file");
    expect(await issueFor(files("assets/mark.png"))).toBe("no_composition");
    expect(await issueFor({ manifest: { registryDependencies: ["y"] } })).toBe("has_dependencies");
    expect(await issueFor({ manifest: { duration: -1 } })).toBe("invalid_field");
    expect(await issueFor({ manifest: { name: "other" } })).toBe("invalid_manifest");
    expect(await issueFor({ manifest: { params: [{ key: "a;b", type: "text" }] } })).toBe("invalid_field");
  });

  test("licence links and namespaces are not addresses it loads", () => {
    for (const source of [
      'xmlns="http://www.w3.org/2000/svg"',
      "// see https://github.com/a/b",
      "//todo.fix later",
      "https://unpkg.com/three@0.170.0/build/three.module.js",
    ]) {
      expect(findForbiddenAddress(source)).toBeNull();
    }
    expect(findForbiddenAddress("https:\\/\\/evil.example\\/x")).not.toBeNull();
  });
});

describe("sources", () => {
  test("starts with the built-in sources and downloads nothing by itself", () => {
    expect(market.listSources().map((s) => [s.id, s.ready])).toEqual([
      ["cut-template", false],
      ["cut", true],
    ]);
    expect(market.listTemplates().every((t) => t.sourceId === "cut")).toBe(true);
    expect(github.requests).toEqual([]);
  });

  test("a repository is shown first and only added once confirmed", async () => {
    const seen = await market.inspect({ repo: REPO });
    expect(seen).toMatchObject({ commit: A, name: "Demo motion kit", alreadyAdded: false });
    expect(market.listSources()).toHaveLength(2);

    await market.addSource({ repo: REPO, commit: seen.commit });
    // Confirming used what was already read, and no template was downloaded
    expect(github.requests).toHaveLength(4);
    expect(github.downloads).toEqual(["registry.json", "blocks/intro/registry-item.json"]);
    expect(market.listTemplates().find((t) => t.id === `${SOURCE}/intro`)).toMatchObject({
      type: "block",
      license: "MIT",
      downloaded: false,
      issue: null,
      posterUrl: `/api/cut/market/templates/${SOURCE}/intro/poster`,
    });
    expect(await codeOf(market.addSource({ repo: REPO, commit: A }))).toBe("source_exists");

    const reopened = new TemplateMarketService({ dir: join(root, "market") });
    expect(reopened.listSources().map((s) => s.id)).toContain(SOURCE);
  });

  test("names each way a repository can be unusable", async () => {
    github.addRepo("demo/empty");
    github.commit("demo/plain", A, { "README.md": "hi" });
    expect(await codeOf(market.inspect({ repo: "demo/missing" }))).toBe("repo_not_found");
    expect(await codeOf(market.inspect({ repo: "demo/empty" }))).toBe("repo_empty");
    expect(await codeOf(market.inspect({ repo: "demo/plain" }))).toBe("no_registry");
    expect(await codeOf(market.inspect({ repo: REPO, ref: "nope" }))).toBe("ref_not_found");
    expect(await codeOf(market.addSource({ repo: REPO, commit: "../../.." }))).toBe("invalid_ref");
    const offline = new TemplateMarketService({
      dir: join(root, "offline"),
      fetchImpl: () => Promise.reject(new Error("down")),
    });
    expect(await codeOf(offline.inspect({ repo: REPO }))).toBe("network");
    const limited = new TemplateMarketService({
      dir: join(root, "limited"),
      fetchImpl: (url) =>
        url.startsWith("https://api.")
          ? Promise.resolve(
              new Response("", { status: 403, headers: { "x-ratelimit-remaining": "0" } }),
            )
          : github.fetch(url),
    });
    expect(await codeOf(limited.inspect({ repo: REPO }))).toBe("rate_limited");
  });

  test("stays at its commit until the person updates it", async () => {
    await market.addSource({ repo: REPO, commit: A });
    github.commit(
      REPO,
      B,
      repoFiles({
        intro: templateFiles("intro", { html: compositionHtml("intro", "new") }),
        outro: templateFiles("outro"),
      }),
    );
    const check = await market.checkUpdate(SOURCE);
    expect(check).toMatchObject({
      upToDate: false,
      latestCommit: B,
      added: ["outro"],
      removed: [],
      changed: [{ name: "intro", files: ["intro.html"] }],
    });
    expect(market.listTemplates().filter((t) => t.sourceId === SOURCE)).toHaveLength(1);

    await market.applyUpdate(SOURCE, B);
    expect(market.listTemplates().filter((t) => t.sourceId === SOURCE)).toHaveLength(2);
    expect(readdirSync(join(root, "market", "cache", SOURCE))).toEqual([B]);
    expect((await market.checkUpdate(SOURCE)).upToDate).toBe(true);
  });

  test("can be turned off, and only added ones can be removed", async () => {
    await market.addSource({ repo: REPO, commit: A });
    await market.setEnabled("cut", false);
    expect(market.listTemplates().map((t) => t.id)).toEqual([`${SOURCE}/intro`]);
    await market.setEnabled(SOURCE, false);
    expect(market.listTemplates()).toEqual([]);
    await expect(market.install(project, `${SOURCE}/intro`)).rejects.toThrow("turned off");
    expect(await codeOf(market.removeSource("cut-template"))).toBe("builtin_source");
    await market.removeSource(SOURCE);
    expect(existsSync(join(root, "market", "cache", SOURCE))).toBe(false);
  });

  test("an unreadable settings file is reported, never replaced", async () => {
    const path = join(root, "market", "sources.json");
    mkdirSync(join(root, "market"));
    writeFileSync(path, "{broken");
    await expect(market.setEnabled("cut", false)).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("{broken");
  });
});

describe("inserting", () => {
  const first = `compositions/templates/${SOURCE}/intro/intro.html`;
  beforeEach(() => market.addSource({ repo: REPO, commit: A }));

  test("writes inside the template's own folder whatever the manifest asks for", async () => {
    const { written, block } = await market.install(project, `${SOURCE}/intro`);
    expect(written).toEqual([first, `compositions/templates/${SOURCE}/intro/assets/mark.png`]);
    expect(block.name).toBe("intro");
    expect(readFileSync(join(project, "index.html"), "utf8")).toBe("my page");
    expect(existsSync(join(project, "assets"))).toBe(false);
    const origin = JSON.parse(
      readFileSync(join(project, `compositions/templates/${SOURCE}/intro/.cut-template.json`), "utf8"),
    );
    expect(origin).toMatchObject({ repository: "https://github.com/demo/motion-kit", commit: A });
  });

  test("reuses an untouched copy and never writes over an edited one", async () => {
    await market.install(project, `${SOURCE}/intro`);
    expect((await market.install(project, `${SOURCE}/intro`)).written[0]).toBe(first);
    writeFileSync(join(project, first), "my edit");
    expect((await market.install(project, `${SOURCE}/intro`)).written[0]).toBe(
      `compositions/templates/${SOURCE}/intro-2/intro.html`,
    );
    expect(readFileSync(join(project, first), "utf8")).toBe("my edit");
  });

  test("does not follow a project link that leads outside", async () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(project, "compositions"));
    await expect(market.install(project, `${SOURCE}/intro`)).rejects.toThrow("leaves the project");
    expect(() => installOfflineRegistryBlock({ projectDir: project, blockName: "aurora" })).toThrow(
      "leaves the project",
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  test("the bundled catalog keeps files that are already in the project", async () => {
    const { written } = await market.install(project, "aurora");
    expect((await market.install(project, "cut/aurora")).written).toEqual(written);
    writeFileSync(join(project, written[0]!), "my edit");
    await market.install(project, "aurora");
    expect(readFileSync(join(project, written[0]!), "utf8")).toBe("my edit");
  });

  test("every bundled item may still be installed", async () => {
    for (const { name } of market.listTemplates().filter((t) => t.sourceId === "cut")) {
      expect((await market.install(project, name)).written.length).toBeGreaterThan(0);
    }
    expect(readFileSync(join(project, "index.html"), "utf8")).toBe("my page");
  });

  test("fetches only the selected template, once, from the saved commit", async () => {
    await market.removeSource(SOURCE);
    github.commit(
      REPO,
      A,
      repoFiles({ intro: templateFiles("intro"), outro: templateFiles("outro") }),
    );
    await market.addSource({ repo: REPO, commit: A });
    github.commit(REPO, B, repoFiles({ intro: templateFiles("intro", { mark: Buffer.from("x") }) }));
    const before = github.requests.length;
    expect(await market.prepare(SOURCE, "intro")).toEqual({ issue: null, recipe: null });
    const base = `https://raw.githubusercontent.com/${REPO}/${A}/blocks/intro`;
    expect(github.requests.slice(before).sort()).toEqual([
      `${base}/assets/mark.png`,
      `${base}/intro.html`,
    ]);
    const ready = market.listTemplates().filter((t) => t.sourceId === SOURCE && t.downloaded);
    expect(ready.map((t) => t.name)).toEqual(["intro"]);
    await market.install(project, `${SOURCE}/intro`);
    expect(github.requests).toHaveLength(before + 2);
  });

  test("a template that fails the checks is never written to a project", async () => {
    await market.removeSource(SOURCE);
    const html = compositionHtml("intro", "x", "<script>new WebSocket(u)</script>");
    github.commit(REPO, A, repoFiles({ intro: templateFiles("intro", { html }) }));
    await market.addSource({ repo: REPO, commit: A });
    expect(await codeOf(market.install(project, `${SOURCE}/intro`))).toBe("template_rejected");
    expect(existsSync(join(project, "compositions"))).toBe(false);
    const source = market.listSources().find((s) => s.id === SOURCE)!;
    expect([source.templateCount, source.issues[0]?.code]).toEqual([0, "network_code"]);
    expect(market.listTemplates().find((t) => t.sourceId === SOURCE)?.issue?.code).toBe(
      "network_code",
    );
  });

  test("refuses a download that differs from the commit and replaces a changed local copy", async () => {
    github.tampered.set("blocks/intro/intro.html", "other");
    expect(await codeOf(market.install(project, `${SOURCE}/intro`))).toBe("bad_download");
    github.tampered.clear();
    await market.prepare(SOURCE, "intro");
    const local = join(root, "market", "cache", SOURCE, A, "templates", "intro", "intro.html");
    writeFileSync(local, "changed on disk");
    const { written } = await market.install(project, `${SOURCE}/intro`);
    expect(readFileSync(join(project, written[0]!), "utf8")).toBe(compositionHtml("intro", "intro"));
  });
});

test("the routes answer with a reason code and serve previews locked down", async () => {
  const app = createTemplateMarketRoutes(market);
  const post = (path: string, body: unknown) =>
    app.request(`/api/cut/market${path}`, { method: "POST", body: JSON.stringify(body) });

  const missing = await post("/sources/inspect", { repo: "demo/missing" });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ code: "repo_not_found" });

  expect((await post("/sources", { repo: REPO, commit: A })).status).toBe(200);
  expect(await (await post(`/templates/${SOURCE}/intro/prepare`, {})).json()).toEqual({ issue: null, recipe: null });
  const poster = await app.request(`/api/cut/market/templates/${SOURCE}/intro/poster`);
  expect(poster.headers.get("content-type")).toBe("image/png");
  expect(poster.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await poster.arrayBuffer()).equals(PNG)).toBe(true);
  expect((await app.request(`/api/cut/market/templates/${SOURCE}/intro/video`)).status).toBe(404);
  expect((await app.request(`/api/cut/market/templates/${SOURCE}/..%2F..%2Fx/poster`)).status).toBe(404);
});
