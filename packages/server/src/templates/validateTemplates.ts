import { posix } from "node:path";
import type { TemplateIssue, TemplateIssueCode } from "@cut/shared";
import type { BlockParam, RegistryItem } from "@cut/core/registry";
import { TemplateMarketError } from "./errors.js";
import { forEachLimited, isSafeRelativePath, type RepoFile } from "./githubRepo.js";

const MAX_TEMPLATES = 500;
const MAX_FILES_PER_TEMPLATE = 200;
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const MAX_TEXT_BYTES = 4 * 1024 * 1024;
const MAX_TEMPLATE_BYTES = 100 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MANIFEST_DOWNLOADS = 12;

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TYPE_DIRS = {
  "hyperframes:block": "blocks",
  "hyperframes:component": "components",
  "hyperframes:recipe": "recipes",
} as const;

/** What an agent reads first: the design notes of a motion, or the whole method of a recipe. */
export const REFERENCE_FILE = "REFERENCE.md";

const TEXT_EXT = new Set([".html", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".md", ".glsl"]);
const BINARY_EXT = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".avif", ".gif",
  ".woff2", ".woff", ".ttf", ".otf",
  ".mp4", ".webm", ".mp3", ".wav", ".m4a", ".ogg",
  ".glb", ".hdr",
]);
const POSTER_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".avif"]);
const VIDEO_EXT = new Set([".mp4", ".webm"]);

/** Hosts that only ever appear as names, licence links or namespaces, never as something loaded. */
const LINK_HOSTS = new Set([
  "www.w3.org",
  "gsap.com",
  "greensock.com",
  "github.com",
  "opensource.org",
  "www.apache.org",
  "scripts.sil.org",
  "openfontlicense.org",
  "creativecommons.org",
]);
const CDN_LIBRARY_RE =
  /^https:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/(?:gsap|three|d3|d3-[a-z-]+|topojson-client|lottie-web)@\d+\.\d+\.\d+\/[\w./-]+\.m?js$/;
const ADDRESS_RE = /(?:\b(?:https?|wss?|ftp):)?(?:\\?\/){2}[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s"'`<>)\\]*/gi;
const NETWORK_CODE_RE =
  /\b(WebSocket|WebTransport|EventSource|RTCPeerConnection|sendBeacon|importScripts|serviceWorker|SharedWorker)\b/;
const EMBED_RE = /<\s*(iframe|object|embed|base|portal)\b|http-equiv\s*=\s*["']?refresh/i;

/** A written method for an agent, with or without example code. It is followed, never inserted. */
export interface RecipeItem {
  type: "hyperframes:recipe";
  name: string;
  title: string;
  description: string;
  tags?: string[];
  author?: string;
  license?: string;
  /** Footage or preparation the method depends on. */
  needs: string[];
  files: RegistryItem["files"];
  dimensions?: never;
  duration?: never;
}

export type CatalogItem = RegistryItem | RecipeItem;

export interface CatalogTemplate {
  item: CatalogItem;
  /** The template's folder in the repository. */
  folder: string;
  /** Paths are relative to `folder`; the composition, or a recipe's text, comes first. */
  files: RepoFile[];
  poster: RepoFile | null;
  video: RepoFile | null;
}

/** What a commit offers according to its file list and manifests, before any template is fetched. */
export interface TemplateCatalog {
  name: string;
  templates: CatalogTemplate[];
  issues: TemplateIssue[];
}

class Rejected extends Error {
  constructor(
    readonly code: TemplateIssueCode,
    readonly detail?: string,
  ) {
    super(code);
  }
}

const isTemplateType = (type: unknown): type is keyof typeof TYPE_DIRS =>
  typeof type === "string" && Object.hasOwn(TYPE_DIRS, type);

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((entry: unknown) => text(entry, 40) ?? []).slice(0, 20)
    : [];
}

function positive(value: unknown, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > max) {
    throw new Rejected("invalid_field", field);
  }
  return value;
}

function parseJson(data: Buffer | undefined): Record<string, unknown> | null {
  if (!data || data.length > MAX_MANIFEST_BYTES) return null;
  try {
    const value: unknown = JSON.parse(data.toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The first address a template may not contain, or null. */
export function findForbiddenAddress(source: string): string | null {
  for (const [raw] of source.matchAll(ADDRESS_RE)) {
    const address = raw.replace(/\\\//g, "/");
    if (CDN_LIBRARY_RE.test(address)) continue;
    const host = /^(?:[a-z]+:)?\/\/([^/?#:]+)/i.exec(address)?.[1]?.toLowerCase();
    // `//` before a dotted word is usually a code comment; only known top-level shapes count
    if (!/^[a-z]+:/i.test(address) && !/^\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\//i.test(address)) {
      continue;
    }
    if (host && LINK_HOSTS.has(host) && /^https?:/i.test(address)) continue;
    return address.slice(0, 160);
  }
  return null;
}

/** Local files a page or stylesheet names literally, relative to the template folder. */
function literalReferences(path: string, source: string): string[] {
  const found: string[] = [];
  const add = (raw: string) => {
    const value = raw.trim().replace(/[?#].*$/, "");
    if (!value || /^[a-z][a-z0-9+.-]*:|^\/\/|[${}<>]/i.test(value)) return;
    let decoded = value;
    try {
      decoded = decodeURIComponent(value);
    } catch {
      // keep the written form
    }
    found.push(
      decoded.startsWith("/")
        ? decoded
        : posix.normalize(posix.join(posix.dirname(path), decoded)),
    );
  };
  const visible = source.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  if (path.endsWith(".html")) {
    for (const [tag] of visible.matchAll(/<(?!a\b)[a-z][^>]*>/gi)) {
      for (const m of tag.matchAll(
        /\s(?:src|href|poster|data-composition-src)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
      )) {
        add(m[1] ?? m[2] ?? "");
      }
    }
  }
  if (path.endsWith(".html") || path.endsWith(".css")) {
    for (const m of visible.matchAll(/\burl\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi)) {
      add(m[1] ?? m[2] ?? m[3] ?? "");
    }
  }
  return found;
}

function readParams(raw: unknown): BlockParam[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > 60) throw new Rejected("invalid_field", "params");
  return raw.map((entry: unknown) => {
    const param = (entry ?? {}) as Record<string, unknown>;
    const type = param.type;
    if (
      typeof param.key !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(param.key) ||
      (type !== "color" && type !== "text" && type !== "number" && type !== "select")
    ) {
      throw new Rejected("invalid_field", "params");
    }
    const options = Array.isArray(param.options)
      ? param.options.slice(0, 60).map((option: unknown) => {
          const o = (option ?? {}) as Record<string, unknown>;
          return { label: String(o.label ?? o.value ?? ""), value: String(o.value ?? "") };
        })
      : undefined;
    const numeric = (key: "min" | "max" | "step") =>
      typeof param[key] === "number" && Number.isFinite(param[key]) ? { [key]: param[key] } : {};
    return {
      key: param.key,
      label: text(param.label, 80) ?? param.key,
      type,
      default: String(param.default ?? "").slice(0, 2000),
      ...(options ? { options } : {}),
      ...numeric("min"),
      ...numeric("max"),
      ...numeric("step"),
    } as BlockParam;
  });
}

function previewFile(
  raw: unknown,
  allowed: Set<string>,
  own: Map<string, RepoFile>,
): RepoFile | null {
  if (typeof raw !== "string" || !raw) return null;
  const path = raw.replace(/^\.\//, "");
  if (!isSafeRelativePath(path) || !allowed.has(posix.extname(path).toLowerCase())) return null;
  const file = own.get(path);
  return file && file.size <= MAX_FILE_BYTES ? file : null;
}

/** Checks everything that the manifest and the file list tell. */
function readTemplate(
  name: string,
  type: keyof typeof TYPE_DIRS,
  folder: string,
  own: Map<string, RepoFile>,
  manifestData: Buffer | undefined,
): CatalogTemplate {
  const manifest = parseJson(manifestData);
  if (!manifest || manifest.name !== name || manifest.type !== type) {
    throw new Rejected("invalid_manifest", "registry-item.json");
  }
  const title = text(manifest.title, 120);
  if (!title) throw new Rejected("invalid_field", "title");
  if (Array.isArray(manifest.registryDependencies) && manifest.registryDependencies.length > 0) {
    throw new Rejected("has_dependencies");
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw new Rejected("invalid_field", "files");
  }
  if (manifest.files.length > MAX_FILES_PER_TEMPLATE) throw new Rejected("too_many_files");

  const declared = manifest.files.map((entry: unknown) => {
    const file = (entry ?? {}) as Record<string, unknown>;
    if (typeof file.path !== "string") throw new Rejected("invalid_field", "files");
    return { path: file.path.replace(/^\.\//, ""), type: file.type };
  });
  const listed = new Set(declared.map((file) => file.path));
  // macOS and Windows treat names that differ only in case as one file
  if (new Set([...listed].map((path) => path.toLowerCase())).size !== declared.length) {
    throw new Rejected("invalid_field", "files");
  }

  for (const { path } of declared) {
    if (!isSafeRelativePath(path)) throw new Rejected("unsafe_path", path.slice(0, 160));
    const ext = posix.extname(path).toLowerCase();
    if (!TEXT_EXT.has(ext) && !BINARY_EXT.has(ext)) throw new Rejected("unsupported_file", path);
    const file = own.get(path);
    if (!file) throw new Rejected("missing_file", path);
    if (file.size > (TEXT_EXT.has(ext) ? MAX_TEXT_BYTES : MAX_FILE_BYTES)) {
      throw new Rejected("file_too_large", path);
    }
  }
  if (declared.reduce((sum, { path }) => sum + own.get(path)!.size, 0) > MAX_TEMPLATE_BYTES) {
    throw new Rejected("file_too_large");
  }

  const recipe = type === "hyperframes:recipe";
  if (recipe && !listed.has(REFERENCE_FILE)) throw new Rejected("missing_file", REFERENCE_FILE);
  const main = recipe
    ? declared.find((f) => f.path === REFERENCE_FILE)
    : (declared.find((f) => f.type === "hyperframes:composition" && f.path.endsWith(".html")) ??
      declared.find((f) => f.path === `${name}.html`) ??
      declared.find((f) => f.path.endsWith(".html")));
  if (!main) throw new Rejected("no_composition");

  const base = {
    name,
    title,
    description: text(manifest.description, 600) ?? "",
    tags: textList(manifest.tags),
    ...(text(manifest.author, 80) ? { author: text(manifest.author, 80) } : {}),
    ...(text(manifest.license, 80) ? { license: text(manifest.license, 80) } : {}),
    files: declared.map((file) => ({ path: file.path, target: file.path, type: file.type })),
  };
  const dimensions = (manifest.dimensions ?? {}) as Record<string, unknown>;
  const item = (
    type === "hyperframes:block"
      ? {
          ...base,
          type,
          dimensions: {
            width: positive(dimensions.width, 16384, "dimensions"),
            height: positive(dimensions.height, 16384, "dimensions"),
          },
          duration: positive(manifest.duration, 3600, "duration"),
          params: readParams(manifest.params),
        }
      : recipe
        ? { ...base, type, needs: textList(manifest.needs) }
        : { ...base, type }
  ) as CatalogItem;

  const ordered = [main, ...declared.filter((file) => file !== main)];
  const preview = (manifest.preview ?? {}) as Record<string, unknown>;
  return {
    item,
    folder,
    files: ordered.map(({ path }) => own.get(path)!),
    poster: previewFile(preview.poster, POSTER_EXT, own),
    video: previewFile(preview.video, VIDEO_EXT, own),
  };
}

function rejection(name: string, err: unknown): TemplateIssue {
  if (!(err instanceof Rejected)) throw err;
  return { name: name.slice(0, 80), code: err.code, ...(err.detail ? { detail: err.detail } : {}) };
}

/**
 * Checks the content of a downloaded template. `files` holds every file its manifest lists. A recipe's
 * example names the footage the user will supply, so its references are not followed.
 */
export function checkTemplateFiles(
  item: Pick<CatalogItem, "name" | "type">,
  files: Map<string, Buffer>,
): TemplateIssue | null {
  try {
    for (const [path, data] of files) {
      const ext = posix.extname(path).toLowerCase();
      if (!TEXT_EXT.has(ext) || ext === ".md" || ext === ".txt") continue;
      const source = data.toString("utf8");
      const address = findForbiddenAddress(source);
      if (address) throw new Rejected("external_url", `${path}: ${address}`);
      const blocked = NETWORK_CODE_RE.exec(source) ?? EMBED_RE.exec(source);
      if (blocked) throw new Rejected("network_code", `${path}: ${blocked[0].trim()}`);
      if (item.type === "hyperframes:recipe") continue;
      for (const reference of literalReferences(path, source)) {
        if (!files.has(reference)) {
          throw new Rejected("unlisted_reference", `${path}: ${reference.slice(0, 120)}`);
        }
      }
    }
    return null;
  } catch (err) {
    return rejection(item.name, err);
  }
}

/**
 * Reads what a commit offers, fetching only registry.json and the manifests. Templates that fail
 * are listed in `issues` and left out.
 */
export async function readTemplateCatalog(
  files: Map<string, RepoFile>,
  fetchFile: (file: RepoFile) => Promise<Buffer>,
  fallbackName: string,
): Promise<TemplateCatalog> {
  const root = files.has("registry.json") ? "" : files.has("registry/registry.json") ? "registry/" : null;
  const fetchJson = async (path: string): Promise<Buffer | undefined> => {
    const file = files.get(path);
    return file && file.size <= MAX_MANIFEST_BYTES ? fetchFile(file) : undefined;
  };
  const registry = root === null ? null : parseJson(await fetchJson(`${root}registry.json`));
  if (root === null || !registry || !Array.isArray(registry.items)) {
    throw new TemplateMarketError(
      "no_registry",
      "No usable registry.json was found in this repository",
      422,
    );
  }

  const byFolder = new Map<string, Map<string, RepoFile>>();
  for (const [path, file] of files) {
    if (!path.startsWith(root)) continue;
    const [kind, name, ...rest] = path.slice(root.length).split("/");
    if (!name || rest.length === 0) continue;
    const folder = `${root}${kind}/${name}`;
    const own = byFolder.get(folder) ?? new Map<string, RepoFile>();
    own.set(rest.join("/"), { ...file, path: rest.join("/") });
    byFolder.set(folder, own);
  }

  const catalog: TemplateCatalog = {
    name: text(registry.name, 80) ?? fallbackName,
    templates: [],
    issues: [],
  };
  const wanted: { name: string; type: keyof typeof TYPE_DIRS; folder: string }[] = [];
  const seen = new Set<string>();
  // Recipes have a list of their own, which Cut versions that don't know them leave alone
  const recipes = (Array.isArray(registry.recipes) ? registry.recipes : []).map((raw: unknown) => ({
    ...(raw as object | null),
    type: "hyperframes:recipe",
  }));
  for (const raw of [...registry.items, ...recipes].slice(0, MAX_TEMPLATES) as unknown[]) {
    const entry = (raw ?? {}) as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name : "";
    try {
      if (!NAME_RE.test(name)) throw new Rejected("invalid_name");
      // Examples are whole projects, not something to put on a timeline
      if (entry.type === "hyperframes:example") continue;
      if (!isTemplateType(entry.type)) {
        throw new Rejected("invalid_type");
      }
      if (seen.has(name)) throw new Rejected("duplicate_name");
      seen.add(name);
      wanted.push({ name, type: entry.type, folder: `${root}${TYPE_DIRS[entry.type]}/${name}` });
    } catch (err) {
      catalog.issues.push(rejection(name, err));
    }
  }

  const manifests = new Map<string, Buffer | undefined>();
  await forEachLimited(wanted, MANIFEST_DOWNLOADS, async ({ folder }) => {
    manifests.set(folder, await fetchJson(`${folder}/registry-item.json`));
  });
  for (const { name, type, folder } of wanted) {
    try {
      const own = byFolder.get(folder) ?? new Map<string, RepoFile>();
      catalog.templates.push(readTemplate(name, type, folder, own, manifests.get(folder)));
    } catch (err) {
      catalog.issues.push(rejection(name, err));
    }
  }
  return catalog;
}
