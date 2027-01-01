import {
  BUNDLED_TEMPLATE_SOURCE_ID,
  OFFICIAL_TEMPLATE_SOURCE_ID,
  type MarketTemplate,
  type TemplateInspection,
  type TemplateIssue,
  type TemplateSourceRecord,
  type TemplateUpdateCheck,
} from "@cut/shared";
import type { RegistryItem } from "@cut/core/registry";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import {
  installOfflineRegistryBlock,
  listOfflineRegistryCatalog,
  readOfflineRegistryItem,
} from "../projects/offlineRegistry.js";
import { atomicWriteFileSync } from "../projects/projectStatePaths.js";
import { TemplateMarketError } from "./errors.js";
import {
  COMMIT_RE,
  downloadGithubFile,
  forEachLimited,
  gitBlobSha,
  listGithubFiles,
  parseGithubRepo,
  resolveGithubCommit,
  type FetchLike,
  type RepoFile,
} from "./githubRepo.js";
import { installTemplateFiles } from "./installTemplate.js";
import {
  checkTemplateFiles,
  REFERENCE_FILE,
  readTemplateCatalog,
  type CatalogItem,
  type CatalogTemplate,
  type TemplateCatalog,
} from "./validateTemplates.js";

const FILE_DOWNLOADS = 6;
/** Raised when a catalog holds more than before, so that a saved one is read from its commit again. */
const CATALOG_FORMAT = 2;
const OFFICIAL_REPO = { owner: "junzhij", repo: "cut-template" } as const;

/** One GitHub source as saved in sources.json. */
interface StoredSource {
  id: string;
  owner: string;
  repo: string;
  ref: string | null;
  commit: string | null;
  enabled: boolean;
  updatedAt: number | null;
}

interface StoredState {
  version: 1;
  bundledEnabled: boolean;
  sources: StoredSource[];
}

/** What one commit offers. Saved per commit; templates are downloaded beside it when selected. */
interface SavedCatalog extends TemplateCatalog {
  format?: number;
  /** Templates whose files were downloaded and did not pass, by name. */
  rejected: Record<string, TemplateIssue>;
}

interface FoundTemplate {
  source: StoredSource;
  commit: string;
  template: CatalogTemplate;
}

/** One template with the contents an agent reads before using it. */
export interface TemplateContents {
  template: MarketTemplate;
  item: CatalogItem;
  /** The composition page; empty for a recipe. */
  html: string;
  /** The text files of a recipe other than its method, such as example code. */
  examples: { path: string; content: string }[];
  /** The designer's notes: REFERENCE.md, or the comment a page opens with. */
  reference: string | null;
  /** Paths inside the template; the composition, or a recipe's text, comes first. */
  files: string[];
}

export interface TemplateMarketOptions {
  dir?: string;
  registryDir?: string;
  fetchImpl?: FetchLike;
}

export function resolveTemplateSourcesDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_TEMPLATE_SOURCES_DIR) return resolve(process.env.CUT_TEMPLATE_SOURCES_DIR);
  return join(defaultCutHomeDir(), "template-sources");
}

/** `~` cannot appear in GitHub names, so two repositories never share an id. */
function githubSourceId(owner: string, repo: string): string {
  if (
    owner.toLowerCase() === OFFICIAL_REPO.owner &&
    repo.toLowerCase() === OFFICIAL_REPO.repo
  ) {
    return OFFICIAL_TEMPLATE_SOURCE_ID;
  }
  return `${owner}~${repo}`.toLowerCase();
}

function officialSource(): StoredSource {
  return {
    id: OFFICIAL_TEMPLATE_SOURCE_ID,
    ...OFFICIAL_REPO,
    ref: null,
    commit: null,
    enabled: true,
    updatedAt: null,
  };
}

/** A bundled item's name, or a market id such as `owner~repo/name`. */
function parseTemplateId(id: string): { sourceId: string; name: string } {
  const slash = id.indexOf("/");
  return {
    sourceId: slash === -1 ? BUNDLED_TEMPLATE_SOURCE_ID : id.slice(0, slash),
    name: id.slice(slash + 1),
  };
}

function leadingComment(html: string): string | null {
  return /^\s*(?:<!doctype[^>]*>\s*)?<!--([\s\S]*?)-->/i.exec(html)?.[1]?.trim() || null;
}

function rejectedError(issue: TemplateIssue): TemplateMarketError {
  return new TemplateMarketError(
    "template_rejected",
    `This template did not pass the checks (${issue.code}${issue.detail ? `: ${issue.detail}` : ""})`,
    422,
  );
}

function toMarketTemplate(
  source: { id: string; name: string },
  item: CatalogItem,
  state: { poster: boolean; video: boolean; downloaded: boolean; issue: TemplateIssue | null },
): MarketTemplate {
  const previewBase = `/api/cut/market/templates/${encodeURIComponent(source.id)}/${item.name}`;
  return {
    id: `${source.id}/${item.name}`,
    name: item.name,
    sourceId: source.id,
    sourceName: source.name,
    type:
      item.type === "hyperframes:block"
        ? "block"
        : item.type === "hyperframes:recipe"
          ? "recipe"
          : "component",
    title: item.title,
    description: item.description ?? "",
    tags: item.tags ?? [],
    author: item.author ?? null,
    license: item.license ?? null,
    dimensions: item.dimensions ?? null,
    duration: item.duration ?? null,
    needs: item.type === "hyperframes:recipe" ? item.needs : [],
    params: (item.type === "hyperframes:block" ? (item.params ?? []) : []).map(
      ({ key, label, type }) => ({ key, label, type }),
    ),
    fileCount: item.files.length,
    posterUrl: state.poster ? `${previewBase}/poster` : null,
    videoUrl: state.video ? `${previewBase}/video` : null,
    downloaded: state.downloaded,
    issue: state.issue,
  };
}

const EXAMPLE_RE = /\.(?:html|css|m?js|json|svg|glsl|txt|md)$/;

const describeBundled = (item: RegistryItem): MarketTemplate =>
  toMarketTemplate({ id: BUNDLED_TEMPLATE_SOURCE_ID, name: "Cut" }, item, {
    poster: false,
    video: false,
    downloaded: true,
    issue: null,
  });

export class TemplateMarketService {
  readonly dir: string;
  private readonly registryDir?: string;
  private readonly fetchImpl: FetchLike;
  private readonly catalogs = new Map<string, SavedCatalog>();
  private readonly downloads = new Map<string, Promise<Buffer>>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: TemplateMarketOptions = {}) {
    this.dir = resolveTemplateSourcesDir(options.dir);
    this.registryDir = options.registryDir;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  }

  // ── Saved state ─────────────────────────────────────────────────────────

  private readState(): StoredState {
    const state: StoredState = { version: 1, bundledEnabled: true, sources: [] };
    const path = join(this.dir, "sources.json");
    if (existsSync(path)) {
      // An unreadable file must stop here: writing defaults over it would drop the person's sources
      const saved = JSON.parse(readFileSync(path, "utf8")) as Partial<StoredState>;
      state.bundledEnabled = saved.bundledEnabled !== false;
      state.sources = Array.isArray(saved.sources) ? saved.sources : [];
    }
    if (!state.sources.some((s) => s.id === OFFICIAL_TEMPLATE_SOURCE_ID)) {
      state.sources.unshift(officialSource());
    }
    return state;
  }

  private writeState(state: StoredState): void {
    atomicWriteFileSync(join(this.dir, "sources.json"), `${JSON.stringify(state, null, 2)}\n`);
  }

  /** Downloads and changes run one at a time so that two windows cannot overwrite each other. */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private findSource(state: StoredState, id: string): StoredSource {
    const source = state.sources.find((s) => s.id === id);
    if (!source) throw new TemplateMarketError("source_not_found", "Template source not found", 404);
    return source;
  }

  // ── Catalogs and files of a commit ──────────────────────────────────────

  private commitDir(sourceId: string, commit: string): string {
    return join(this.dir, "cache", sourceId, commit);
  }

  private catalogPath(sourceId: string, commit: string): string {
    return join(this.commitDir(sourceId, commit), "catalog.json");
  }

  private readCatalog(sourceId: string, commit: string | null): SavedCatalog | null {
    if (!commit) return null;
    const path = this.catalogPath(sourceId, commit);
    if (!existsSync(path)) {
      this.catalogs.delete(path);
      return null;
    }
    const cached = this.catalogs.get(path);
    if (cached) return cached;
    try {
      const catalog = JSON.parse(readFileSync(path, "utf8")) as SavedCatalog;
      this.catalogs.set(path, catalog);
      return catalog;
    } catch {
      return null;
    }
  }

  private writeCatalog(sourceId: string, commit: string, catalog: SavedCatalog): void {
    const path = this.catalogPath(sourceId, commit);
    atomicWriteFileSync(path, JSON.stringify(catalog));
    this.catalogs.set(path, catalog);
  }

  /** Fetches the file list and the manifests of a commit, and nothing else. */
  private async ensureCatalog(
    source: Pick<StoredSource, "id" | "owner" | "repo">,
    commit: string,
  ): Promise<SavedCatalog> {
    // The commit becomes a folder name below
    if (!COMMIT_RE.test(commit)) throw new TemplateMarketError("invalid_ref", "Invalid commit");
    const existing = this.readCatalog(source.id, commit);
    if (existing?.format === CATALOG_FORMAT) return existing;
    const catalog = await readTemplateCatalog(
      await listGithubFiles(source, commit, this.fetchImpl),
      (file) => downloadGithubFile(source, commit, file, this.fetchImpl),
      `${source.owner}/${source.repo}`,
    );
    const saved: SavedCatalog = {
      ...catalog,
      format: CATALOG_FORMAT,
      rejected: existing?.rejected ?? {},
    };
    this.writeCatalog(source.id, commit, saved);
    return saved;
  }

  private localPath({ source, commit, template }: FoundTemplate, file: RepoFile): string {
    return join(
      this.commitDir(source.id, commit),
      "templates",
      template.item.name,
      ...file.path.split("/"),
    );
  }

  /** A template's file at the saved commit: the local copy while intact, else a new download. */
  private loadFile(found: FoundTemplate, file: RepoFile): Promise<Buffer> {
    const path = this.localPath(found, file);
    const running = this.downloads.get(path);
    if (running) return running;
    const load = (async () => {
      if (existsSync(path)) {
        const local = readFileSync(path);
        if (gitBlobSha(local) === file.sha) return local;
      }
      const data = await downloadGithubFile(
        found.source,
        found.commit,
        { ...file, path: `${found.template.folder}/${file.path}` },
        this.fetchImpl,
      );
      atomicWriteFileSync(path, data);
      return data;
    })().finally(() => this.downloads.delete(path));
    this.downloads.set(path, load);
    return load;
  }

  /** Fetches a template's files and checks their content. Insertion goes through here as well. */
  private async loadTemplate(
    found: FoundTemplate,
  ): Promise<{ files: Map<string, Buffer>; issue: TemplateIssue | null }> {
    const { source, commit, template } = found;
    const name = template.item.name;
    const loaded = new Map<string, Buffer>();
    await forEachLimited(template.files, FILE_DOWNLOADS, async (file) => {
      loaded.set(file.path, await this.loadFile(found, file));
    });
    const files = new Map(template.files.map(({ path }) => [path, loaded.get(path)!]));
    const issue = checkTemplateFiles(template.item, files);
    // The source may have moved on to another commit meanwhile
    const catalog = this.readCatalog(source.id, commit);
    if (catalog && JSON.stringify(catalog.rejected[name] ?? null) !== JSON.stringify(issue)) {
      const rejected = { ...catalog.rejected };
      if (issue) rejected[name] = issue;
      else delete rejected[name];
      this.writeCatalog(source.id, commit, { ...catalog, rejected });
    }
    return { files, issue };
  }

  /** Removes downloads that no saved source uses, such as a repository that was looked at only. */
  private pruneCache(state: StoredState, keep?: { id: string; commit: string }): void {
    const cacheDir = join(this.dir, "cache");
    if (!existsSync(cacheDir)) return;
    for (const id of readdirSync(cacheDir)) {
      const saved = state.sources.find((s) => s.id === id);
      for (const commit of readdirSync(join(cacheDir, id))) {
        if (commit === saved?.commit || (keep?.id === id && keep.commit === commit)) continue;
        rmSync(join(cacheDir, id, commit), { recursive: true, force: true });
      }
      if (readdirSync(join(cacheDir, id)).length === 0) {
        rmSync(join(cacheDir, id), { recursive: true, force: true });
      }
    }
  }

  // ── Sources ─────────────────────────────────────────────────────────────

  private describe(source: StoredSource): TemplateSourceRecord {
    const catalog = this.readCatalog(source.id, source.commit);
    return {
      id: source.id,
      kind: source.id === OFFICIAL_TEMPLATE_SOURCE_ID ? "official" : "github",
      name: catalog?.name ?? `${source.owner}/${source.repo}`,
      owner: source.owner,
      repo: source.repo,
      ref: source.ref,
      commit: source.commit,
      enabled: source.enabled,
      templateCount: catalog
        ? catalog.templates.length - Object.keys(catalog.rejected).length
        : 0,
      issues: catalog ? [...catalog.issues, ...Object.values(catalog.rejected)] : [],
      ready: catalog !== null,
      updatedAt: source.updatedAt,
    };
  }

  listSources(): TemplateSourceRecord[] {
    const state = this.readState();
    const bundled: TemplateSourceRecord = {
      id: BUNDLED_TEMPLATE_SOURCE_ID,
      kind: "bundled",
      name: "Cut",
      owner: null,
      repo: null,
      ref: null,
      commit: null,
      enabled: state.bundledEnabled,
      templateCount: listOfflineRegistryCatalog(this.registryDir).length,
      issues: [],
      ready: true,
      updatedAt: null,
    };
    const described = state.sources.map((source) => this.describe(source));
    return [
      ...described.filter((s) => s.kind === "official"),
      bundled,
      ...described.filter((s) => s.kind === "github"),
    ];
  }

  /** Reads what a repository offers without adding it. */
  inspect(input: { repo: string; ref?: string | null }): Promise<TemplateInspection> {
    return this.exclusive(async () => {
      const target = parseGithubRepo(input.repo, input.ref);
      const id = githubSourceId(target.owner, target.repo);
      const commit = await resolveGithubCommit(target, this.fetchImpl);
      const catalog = await this.ensureCatalog({ id, ...target }, commit);
      const state = this.readState();
      this.pruneCache(state, { id, commit });
      return {
        sourceId: id,
        owner: target.owner,
        repo: target.repo,
        ref: target.ref,
        commit,
        name: catalog.name,
        templates: catalog.templates.map(({ item }) => ({
          name: item.name,
          title: item.title,
          license: item.license ?? null,
        })),
        issues: catalog.issues,
        alreadyAdded: state.sources.some((s) => s.id === id),
      };
    });
  }

  /** Adds a repository at exactly the commit the person was shown. */
  addSource(input: {
    repo: string;
    ref?: string | null;
    commit: string;
  }): Promise<TemplateSourceRecord> {
    return this.exclusive(async () => {
      const target = parseGithubRepo(input.repo, input.ref);
      const id = githubSourceId(target.owner, target.repo);
      if (this.readState().sources.some((s) => s.id === id)) {
        throw new TemplateMarketError("source_exists", "This repository is already added", 409);
      }
      const catalog = await this.ensureCatalog({ id, ...target }, input.commit);
      if (catalog.templates.length === 0) {
        throw new TemplateMarketError(
          "no_templates",
          "This repository has no template that can be used",
          422,
        );
      }
      const source: StoredSource = {
        id,
        ...target,
        commit: input.commit,
        enabled: true,
        updatedAt: Date.now(),
      };
      const state = this.readState();
      state.sources.push(source);
      this.writeState(state);
      this.pruneCache(state);
      return this.describe(source);
    });
  }

  checkUpdate(id: string): Promise<TemplateUpdateCheck> {
    return this.exclusive(async () => {
      const source = this.findSource(this.readState(), id);
      const latestCommit = await resolveGithubCommit(source, this.fetchImpl);
      const current = this.readCatalog(id, source.commit);
      const latest = await this.ensureCatalog(source, latestCommit);
      this.pruneCache(this.readState(), { id, commit: latestCommit });

      const before = new Map(current?.templates.map((t) => [t.item.name, t]) ?? []);
      const after = new Map(latest.templates.map((t) => [t.item.name, t]));
      const changed: TemplateUpdateCheck["changed"] = [];
      for (const [name, next] of after) {
        const previous = before.get(name);
        if (!previous) continue;
        const old = new Map(previous.files.map((f) => [f.path, f.sha]));
        const now = new Map(next.files.map((f) => [f.path, f.sha]));
        const files = [...new Set([...old.keys(), ...now.keys()])].filter(
          (path) => old.get(path) !== now.get(path),
        );
        if (files.length > 0) changed.push({ name, files });
      }
      return {
        sourceId: id,
        currentCommit: source.commit,
        latestCommit,
        upToDate: current !== null && latestCommit === source.commit,
        added: [...after.keys()].filter((name) => !before.has(name)),
        removed: [...before.keys()].filter((name) => !after.has(name)),
        changed,
        templateCount: latest.templates.length,
        issues: latest.issues,
      };
    });
  }

  /** Switches a source to a commit, or reads its current one again. */
  applyUpdate(id: string, commit?: string): Promise<TemplateSourceRecord> {
    return this.exclusive(async () => {
      const source = this.findSource(this.readState(), id);
      const target =
        commit ?? source.commit ?? (await resolveGithubCommit(source, this.fetchImpl));
      await this.ensureCatalog(source, target);
      const state = this.readState();
      const saved = this.findSource(state, id);
      saved.commit = target;
      saved.updatedAt = Date.now();
      this.writeState(state);
      this.pruneCache(state);
      return this.describe(saved);
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<TemplateSourceRecord> {
    return this.exclusive(async () => {
      const state = this.readState();
      if (id === BUNDLED_TEMPLATE_SOURCE_ID) state.bundledEnabled = enabled;
      else this.findSource(state, id).enabled = enabled;
      this.writeState(state);
      return this.listSources().find((s) => s.id === id)!;
    });
  }

  removeSource(id: string): Promise<void> {
    return this.exclusive(async () => {
      if (id === BUNDLED_TEMPLATE_SOURCE_ID || id === OFFICIAL_TEMPLATE_SOURCE_ID) {
        throw new TemplateMarketError(
          "builtin_source",
          "Built-in sources can be turned off but not removed",
          409,
        );
      }
      const state = this.readState();
      this.findSource(state, id);
      state.sources = state.sources.filter((s) => s.id !== id);
      this.writeState(state);
      this.pruneCache(state);
    });
  }

  // ── Templates ───────────────────────────────────────────────────────────

  private describeTemplate(found: FoundTemplate, catalog: SavedCatalog): MarketTemplate {
    const { source, template } = found;
    return toMarketTemplate({ id: source.id, name: catalog.name }, template.item, {
      poster: template.poster !== null,
      video: template.video !== null,
      downloaded: template.files.every((file) => existsSync(this.localPath(found, file))),
      issue: catalog.rejected[template.item.name] ?? null,
    });
  }

  listTemplates(): MarketTemplate[] {
    const state = this.readState();
    const fromRepos = state.sources
      .filter((source) => source.enabled)
      .flatMap((source) => {
        const catalog = this.readCatalog(source.id, source.commit);
        return (catalog?.templates ?? []).map((template) =>
          this.describeTemplate({ source, commit: source.commit!, template }, catalog!),
        );
      });
    const bundled = state.bundledEnabled
      ? listOfflineRegistryCatalog(this.registryDir).map(describeBundled)
      : [];
    return [...fromRepos, ...bundled];
  }

  /** Reads a template for someone who has to decide on it or learn from it; downloads it if needed. */
  async read(id: string): Promise<TemplateContents> {
    const { sourceId, name } = parseTemplateId(id.trim());
    if (sourceId === BUNDLED_TEMPLATE_SOURCE_ID) {
      const bundled = readOfflineRegistryItem(name, this.registryDir);
      if (!bundled || bundled.item.type === "hyperframes:example") {
        throw new TemplateMarketError("template_not_found", "Template not found", 404);
      }
      const { item, html } = bundled;
      return {
        template: describeBundled(item),
        item,
        html,
        examples: [],
        reference: leadingComment(html),
        files: item.files.map((file) => file.path),
      };
    }
    const found = this.findTemplate(sourceId, name);
    const { files, issue } = await this.loadTemplate(found);
    if (issue) throw rejectedError(issue);
    const recipe = found.template.item.type === "hyperframes:recipe";
    const html = recipe ? "" : [...files.values()][0]!.toString("utf8");
    return {
      template: this.describeTemplate(found, this.readCatalog(sourceId, found.commit)!),
      item: found.template.item,
      html,
      examples: recipe
        ? [...files]
            .filter(([path]) => path !== REFERENCE_FILE && EXAMPLE_RE.test(path))
            .map(([path, data]) => ({ path, content: data.toString("utf8") }))
        : [],
      reference: files.get(REFERENCE_FILE)?.toString("utf8") ?? leadingComment(html),
      files: [...files.keys()],
    };
  }

  private findTemplate(sourceId: string, name: string): FoundTemplate {
    const source = this.findSource(this.readState(), sourceId);
    if (!source.enabled) {
      throw new TemplateMarketError("source_disabled", "This template source is turned off", 409);
    }
    const catalog = this.readCatalog(sourceId, source.commit);
    if (!catalog) {
      throw new TemplateMarketError(
        "source_not_ready",
        "This template source has to be downloaded again",
        409,
      );
    }
    const template = catalog.templates.find((t) => t.item.name === name);
    if (!template) {
      throw new TemplateMarketError("template_not_found", "Template not found", 404);
    }
    return { source, commit: source.commit!, template };
  }

  /** Downloads and checks one template. Resolves to what is wrong with it, and to a recipe's text. */
  async prepare(
    sourceId: string,
    name: string,
  ): Promise<{ issue: TemplateIssue | null; recipe: string | null }> {
    if (sourceId === BUNDLED_TEMPLATE_SOURCE_ID) return { issue: null, recipe: null };
    const found = this.findTemplate(sourceId, name);
    const { files, issue } = await this.loadTemplate(found);
    const isRecipe = found.template.item.type === "hyperframes:recipe";
    const recipe = isRecipe && !issue ? files.get(REFERENCE_FILE)!.toString("utf8") : null;
    return { issue, recipe };
  }

  async resolvePreviewFile(
    sourceId: string,
    name: string,
    kind: "poster" | "video",
  ): Promise<string> {
    const found = this.findTemplate(sourceId, name);
    const file = found.template[kind];
    if (!file) {
      throw new TemplateMarketError("template_not_found", "This template has no preview", 404);
    }
    const path = this.localPath(found, file);
    if (!existsSync(path)) await this.loadFile(found, file);
    return path;
  }

  /**
   * `name` is a bundled item's name or a market id such as `owner~repo/name`. `editPage` changes the
   * composition before it is copied; a copy another scene already uses is never changed.
   */
  async install(
    projectDir: string,
    name: string,
    editPage: (html: string, item: RegistryItem) => string = (html) => html,
  ): Promise<{ written: string[]; block: RegistryItem }> {
    const id = name.trim();
    const { sourceId, name: templateName } = parseTemplateId(id);
    if (sourceId === BUNDLED_TEMPLATE_SOURCE_ID) {
      return installOfflineRegistryBlock({
        projectDir,
        blockName: templateName,
        registryDir: this.registryDir,
        editPage,
      });
    }
    const found = this.findTemplate(sourceId, templateName);
    const { source, commit, template } = found;
    const { item } = template;
    if (item.type === "hyperframes:recipe") {
      throw new TemplateMarketError(
        "invalid_request",
        "This is a recipe, not a scene: read it with motion_get and build the motion by its steps",
      );
    }
    const { files, issue } = await this.loadTemplate(found);
    if (issue) throw rejectedError(issue);
    const written = installTemplateFiles({
      projectDir,
      sourceId,
      name: templateName,
      files: [...files].map(([path, data], index) => ({
        path,
        data: index === 0 ? Buffer.from(editPage(data.toString("utf8"), item)) : data,
      })),
      origin: {
        template: id,
        repository: `https://github.com/${source.owner}/${source.repo}`,
        commit,
        ...(item.author ? { author: item.author } : {}),
        ...(item.license ? { license: item.license } : {}),
      },
    });
    return { written, block: item };
  }
}
