import { gzipSync } from "node:zlib";
import type { FetchLike } from "../templates/githubArchive.js";

export interface TarEntry {
  path: string;
  data?: string | Buffer;
  /** Tar type flag: "0" file, "2" symbolic link. */
  type?: string;
  link?: string;
}

export function makeTar(entries: TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    const header = Buffer.alloc(512);
    header.write(entry.path, 0, 100);
    header.write("0000644\0", 100);
    header.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write(entry.type ?? "0", 156);
    if (entry.link) header.write(entry.link, 157, 100);
    header.write("ustar\0", 257);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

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

/** Stands in for github.com and codeload.github.com. */
export class FakeGithub {
  readonly requests: string[] = [];
  private readonly repos = new Map<
    string,
    { head: string | null; refs: Map<string, string>; archives: Map<string, Buffer> }
  >();

  addRepo(slug: string): void {
    this.repos.set(slug.toLowerCase(), { head: null, refs: new Map(), archives: new Map() });
  }

  commit(
    slug: string,
    sha: string,
    files: Record<string, string | Buffer>,
    options: { ref?: string; extra?: TarEntry[] } = {},
  ): void {
    if (!this.repos.has(slug.toLowerCase())) this.addRepo(slug);
    const repo = this.repos.get(slug.toLowerCase())!;
    const top = `${slug.split("/")[1]}-${sha}`;
    repo.archives.set(
      sha,
      gzipSync(
        makeTar([
          ...Object.entries(files).map(([path, data]) => ({ path: `${top}/${path}`, data })),
          ...(options.extra ?? []).map((entry) => ({ ...entry, path: `${top}/${entry.path}` })),
        ]),
      ),
    );
    repo.refs.set(options.ref ?? "refs/heads/main", sha);
    if (!options.ref) repo.head = sha;
  }

  readonly fetch: FetchLike = async (url) => {
    this.requests.push(url);
    const refs = /^https:\/\/github\.com\/([^/]+\/[^/]+)\.git\/info\/refs/.exec(url);
    const tar = /^https:\/\/codeload\.github\.com\/([^/]+\/[^/]+)\/tar\.gz\/([0-9a-f]{40})$/.exec(url);
    const repo = this.repos.get((refs?.[1] ?? tar?.[1] ?? "").toLowerCase());
    if (!repo) return new Response("", { status: 401 });
    if (refs) {
      const lines = [
        repo.head ? `${repo.head} HEAD\0caps` : `${"0".repeat(40)} capabilities^{}\0caps`,
        ...[...repo.refs].map(([name, sha]) => `${sha} ${name}`),
      ];
      const packed = lines.map((line) => `${(line.length + 5).toString(16).padStart(4, "0")}${line}\n`);
      return new Response(`001e# service=git-upload-pack\n0000${packed.join("")}0000`);
    }
    const archive = repo.archives.get(tar![2]!);
    return archive ? new Response(new Uint8Array(archive)) : new Response("", { status: 404 });
  };
}
