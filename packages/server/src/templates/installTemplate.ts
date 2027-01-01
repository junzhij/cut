import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { TemplateMarketError } from "./errors.js";

/** Where the copy came from, kept beside it for credit and licence questions. */
const ORIGIN_FILE = ".cut-template.json";

function listFiles(dir: string, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`],
  );
}

function hasSameContent(dir: string, files: { path: string; data: Buffer }[]): boolean {
  const present = listFiles(dir).filter((path) => path !== ORIGIN_FILE && !path.endsWith(".DS_Store"));
  return (
    present.length === files.length &&
    files.every(({ path, data }) => {
      const target = join(dir, ...path.split("/"));
      return existsSync(target) && lstatSync(target).isFile() && readFileSync(target).equals(data);
    })
  );
}

/** Creates folders one by one so that a link inside the project can never lead outside it. */
function ensureRealDir(projectRoot: string, segments: string[]): string {
  let dir = projectRoot;
  for (const segment of segments) {
    dir = join(dir, segment);
    if (!existsSync(dir)) mkdirSync(dir);
    const real = realpathSync(dir);
    if (!real.startsWith(projectRoot + sep) || !lstatSync(real).isDirectory()) {
      throw new TemplateMarketError(
        "unsafe_project_path",
        `The project's ${segments.join("/")} folder is a link that leaves the project`,
        409,
      );
    }
  }
  return dir;
}

/**
 * Copies a template into a folder of its own. An untouched earlier copy is used again; if that
 * copy was edited, or belongs to another version, a new numbered folder is made instead.
 */
export function installTemplateFiles(opts: {
  projectDir: string;
  sourceId: string;
  name: string;
  files: { path: string; data: Buffer }[];
  origin: Record<string, unknown>;
}): string[] {
  const projectRoot = realpathSync(opts.projectDir);
  const parentSegments = ["compositions", "templates", opts.sourceId];
  const parent = ensureRealDir(projectRoot, parentSegments);
  for (let copy = 1; ; copy++) {
    const folder = copy === 1 ? opts.name : `${opts.name}-${copy}`;
    const dir = join(parent, folder);
    const written = opts.files.map(({ path }) => [...parentSegments, folder, path].join("/"));
    if (lstatSync(dir, { throwIfNoEntry: false })) {
      if (lstatSync(dir).isDirectory() && hasSameContent(dir, opts.files)) return written;
      continue;
    }
    mkdirSync(dir);
    try {
      for (const { path, data } of opts.files) {
        const segments = path.split("/");
        const fileName = segments.pop()!;
        if (segments.length > 0) mkdirSync(join(dir, ...segments), { recursive: true });
        writeFileSync(join(dir, ...segments, fileName), data, { flag: "wx" });
      }
      writeFileSync(join(dir, ORIGIN_FILE), `${JSON.stringify(opts.origin, null, 2)}\n`, {
        flag: "wx",
      });
    } catch (err) {
      // A half-copied template would look installed next time
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    return written;
  }
}
