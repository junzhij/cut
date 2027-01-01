import { gitBlobSha, type FetchLike } from "../templates/githubRepo.js";

/** A 1x1 PNG. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

export function compositionHtml(name: string, heading: string, extra = ""): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
    <style>
      #${name}-root { position: relative; width: 1920px; height: 1080px; background: #123; color: #fff; }
      #${name}-root h1 { position: absolute; left: 160px; top: 420px; font: 700 140px sans-serif; }
      #${name}-root img { position: absolute; right: 160px; top: 340px; width: 400px; height: 400px; }
    </style>
  </head>
  <body>
    <div id="${name}-root" data-composition-id="${name}" data-start="0" data-duration="4" data-width="1920" data-height="1080">
      <h1 class="clip" data-start="0" data-duration="4" data-track-index="1">${heading}</h1>
      <img class="clip" data-start="0" data-duration="4" data-track-index="2" src="assets/mark.png" alt="" />
      ${extra}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
      tl.from("#${name}-root h1", { x: -300, opacity: 0, duration: 0.8 });
      window.__timelines["${name}"] = tl;
    </script>
  </body>
</html>
`;
}

export function templateFiles(
  name: string,
  options: { manifest?: Record<string, unknown>; html?: string; mark?: Buffer } = {},
): Record<string, string | Buffer> {
  const dir = `blocks/${name}`;
  return {
    [`${dir}/registry-item.json`]: JSON.stringify({
      name,
      type: "hyperframes:block",
      title: `Title of ${name}`,
      description: "Several layers arranged together",
      tags: ["composite"],
      license: "MIT",
      dimensions: { width: 1920, height: 1080 },
      duration: 4,
      files: [
        {
          path: `${name}.html`,
          // Written for the whole project on purpose: Cut must not follow it
          target: "index.html",
          type: "hyperframes:composition",
        },
        { path: "assets/mark.png", target: "assets/mark.png", type: "hyperframes:asset" },
      ],
      preview: { poster: "poster.png" },
      ...options.manifest,
    }),
    [`${dir}/${name}.html`]: options.html ?? compositionHtml(name, name),
    [`${dir}/assets/mark.png`]: options.mark ?? PNG,
    [`${dir}/poster.png`]: PNG,
  };
}

export function repoFiles(
  templates: Record<string, Record<string, string | Buffer>>,
): Record<string, string | Buffer> {
  return {
    "registry.json": JSON.stringify({
      name: "Demo motion kit",
      items: Object.keys(templates).map((name) => ({ name, type: "hyperframes:block" })),
    }),
    ...Object.assign({}, ...Object.values(templates)),
  };
}

/** Stands in for github.com, api.github.com and raw.githubusercontent.com. */
export class FakeGithub {
  readonly requests: string[] = [];
  /** Answers for paths that should not be served as committed. */
  readonly tampered = new Map<string, string>();
  private readonly repos = new Map<
    string,
    {
      head: string | null;
      refs: Map<string, string>;
      commits: Map<string, { files: Map<string, Buffer>; links: string[] }>;
    }
  >();

  /** Repository paths fetched as single files. */
  get downloads(): string[] {
    return this.requests.flatMap((url) => /^https:\/\/raw\.[^/]+\/(?:[^/]+\/){3}(.+)$/.exec(url)?.[1] ?? []);
  }

  addRepo(slug: string): void {
    this.repos.set(slug.toLowerCase(), { head: null, refs: new Map(), commits: new Map() });
  }

  commit(
    slug: string,
    sha: string,
    files: Record<string, string | Buffer>,
    options: { ref?: string; links?: string[] } = {},
  ): void {
    if (!this.repos.has(slug.toLowerCase())) this.addRepo(slug);
    const repo = this.repos.get(slug.toLowerCase())!;
    repo.commits.set(sha, {
      files: new Map(Object.entries(files).map(([path, data]) => [path, Buffer.from(data)])),
      links: options.links ?? [],
    });
    repo.refs.set(options.ref ?? "refs/heads/main", sha);
    if (!options.ref) repo.head = sha;
  }

  readonly fetch: FetchLike = async (url) => {
    this.requests.push(url);
    const refs = /^https:\/\/github\.com\/([^/]+\/[^/]+)\.git\/info\/refs/.exec(url);
    const tree = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]{40})\?recursive=1$/.exec(url);
    const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/.exec(url);
    const repo = this.repos.get((refs?.[1] ?? tree?.[1] ?? raw?.[1] ?? "").toLowerCase());
    if (!repo) return new Response("", { status: 401 });
    if (refs) {
      const lines = [
        repo.head ? `${repo.head} HEAD\0caps` : `${"0".repeat(40)} capabilities^{}\0caps`,
        ...[...repo.refs].map(([name, sha]) => `${sha} ${name}`),
      ];
      const packed = lines.map((line) => `${(line.length + 5).toString(16).padStart(4, "0")}${line}\n`);
      return new Response(`001e# service=git-upload-pack\n0000${packed.join("")}0000`);
    }
    const commit = repo.commits.get((tree ?? raw)![2]!);
    if (!commit) return new Response("", { status: 404 });
    if (tree) {
      return Response.json({
        tree: [
          ...[...commit.files].map(([path, data]) => ({
            path,
            mode: "100644",
            type: "blob",
            sha: gitBlobSha(data),
            size: data.length,
          })),
          ...commit.links.map((path) => ({ path, mode: "120000", sha: "c".repeat(40), size: 11 })),
        ],
        truncated: false,
      });
    }
    const path = decodeURIComponent(raw![3]!);
    const data = this.tampered.get(path) ?? commit.files.get(path);
    return data === undefined
      ? new Response("", { status: 404 })
      : new Response(typeof data === "string" ? data : new Uint8Array(data));
  };
}
