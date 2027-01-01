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
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";
import {
  installOfflineRegistryBlock,
  listOfflineRegistryCatalog,
} from "../projects/offlineRegistry.js";
import { atomicWriteFileSync } from "../projects/projectStatePaths.js";
import { TemplateMarketError } from "./errors.js";
import {
  COMMIT_RE,
  downloadGithubFiles,
  parseGithubRepo,
  resolveGithubCommit,
  type FetchLike,
} from "./githubArchive.js";
import { installTemplateFiles } from "./installTemplate.js";
import { validateTemplateRepo, type ValidatedTemplate } from "./validateTemplates.js";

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

/** What one downloaded commit holds, written beside its files. */
interface SourceIndex {
  name: string;
  templates: ValidatedTemplate[];
  issues: TemplateIssue[];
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

function toMarketTemplate(
  source: { id: string; name: string },
  item: RegistryItem,
  preview: { poster: string | null; video: string | null },
): MarketTemplate {
  const previewBase = `/api/cut/market/templates/${encodeURIComponent(source.id)}/${item.name}`;
  return {
    id: `${source.id}/${item.name}`,
    name: item.name,
    sourceId: source.id,
    sourceName: source.name,
    type: item.type === "hyperframes:block" ? "block" : "component",
    title: item.title,
    description: item.description ?? "",
    tags: item.tags ?? [],
    author: item.author ?? null,
    license: item.license ?? null,
    dimensions: item.dimensions ?? null,
    duration: item.duration ?? null,
    params: (item.type === "hyperframes:block" ? (item.params ?? []) : []).map(
      ({ key, label, type }) => ({ key, label, type }),
    ),
    fileCount: item.files.length,
    posterUrl: preview.poster ? `${previewBase}/poster` : null,
    videoUrl: preview.video ? `${previewBase}/video` : null,
  };
}

export class TemplateMarketService {
  readonly dir: string;
  private readonly registryDir?: string;
  private readonly fetchImpl: FetchLike;
  private readonly indexes = new Map<string, SourceIndex>();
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

  // ── Downloaded commits ──────────────────────────────────────────────────

  private commitDir(sourceId: string, commit: string): string {
    return join(this.dir, "cache", sourceId, commit);
  }

  private readIndex(sourceId: string, commit: string | null): SourceIndex | null {
    if (!commit) return null;
    const path = join(this.commitDir(sourceId, commit), "index.json");
    if (!existsSync(path)) {
      this.indexes.delete(path);
      return null;
    }
    const cached = this.indexes.get(path);
    if (cached) return cached;
    try {
      const index = JSON.parse(readFileSync(path, "utf8")) as SourceIndex;
      this.indexes.set(path, index);
      return index;
    } catch {
      return null;
    }
  }

  private async ensureCommit(
    source: Pick<StoredSource, "id" | "owner" | "repo">,
    commit: string,
  ): Promise<SourceIndex> {
    // The commit becomes a folder name below
    if (!COMMIT_RE.test(commit)) throw new TemplateMarketError("invalid_ref", "Invalid commit");
    const existing = this.readIndex(source.id, commit);
    if (existing) return existing;
    const files = await downloadGithubFiles(source, commit, this.fetchImpl);
    const repo = validateTemplateRepo(files, `${source.owner}/${source.repo}`);
    const index: SourceIndex = {
      name: repo.name,
      templates: repo.templates,
      issues: repo.issues,
    };
    const target = this.commitDir(source.id, commit);
    const staging = `${target}.tmp-${randomBytes(4).toString("hex")}`;
    try {
      for (const [path, data] of repo.contents) {
        const file = join(staging, "templates", ...path.split("/"));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, data);
      }
      mkdirSync(staging, { recursive: true });
      writeFileSync(join(staging, "index.json"), JSON.stringify(index));
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      throw err;
    }
    return index;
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
    const index = this.readIndex(source.id, source.commit);
    return {
      id: source.id,
      kind: source.id === OFFICIAL_TEMPLATE_SOURCE_ID ? "official" : "github",
      name: index?.name ?? `${source.owner}/${source.repo}`,
      owner: source.owner,
      repo: source.repo,
      ref: source.ref,
      commit: source.commit,
      enabled: source.enabled,
      templateCount: index?.templates.length ?? 0,
      issues: index?.issues ?? [],
      ready: index !== null,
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

  /** Downloads and checks a repository without adding it. */
  inspect(input: { repo: string; ref?: string | null }): Promise<TemplateInspection> {
    return this.exclusive(async () => {
      const target = parseGithubRepo(input.repo, input.ref);
      const id = githubSourceId(target.owner, target.repo);
      const commit = await resolveGithubCommit(target, this.fetchImpl);
      const index = await this.ensureCommit({ id, ...target }, commit);
      const state = this.readState();
      this.pruneCache(state, { id, commit });
      return {
        sourceId: id,
        owner: target.owner,
        repo: target.repo,
        ref: target.ref,
        commit,
        name: index.name,
        templates: index.templates.map(({ item }) => ({
          name: item.name,
          title: item.title,
          license: item.license ?? null,
        })),
        issues: index.issues,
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
      const index = await this.ensureCommit({ id, ...target }, input.commit);
      if (index.templates.length === 0) {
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
      const current = this.readIndex(id, source.commit);
      const latest = await this.ensureCommit(source, latestCommit);
      this.pruneCache(this.readState(), { id, commit: latestCommit });

      const before = new Map(current?.templates.map((t) => [t.item.name, t]) ?? []);
      const after = new Map(latest.templates.map((t) => [t.item.name, t]));
      const changed: TemplateUpdateCheck["changed"] = [];
      for (const [name, next] of after) {
        const previous = before.get(name);
        if (!previous) continue;
        const old = new Map(previous.files.map((f) => [f.path, f.sha256]));
        const now = new Map(next.files.map((f) => [f.path, f.sha256]));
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

  /** Switches a source to a commit, or downloads its current one again. */
  applyUpdate(id: string, commit?: string): Promise<TemplateSourceRecord> {
    return this.exclusive(async () => {
      const source = this.findSource(this.readState(), id);
      const target =
        commit ?? source.commit ?? (await resolveGithubCommit(source, this.fetchImpl));
      await this.ensureCommit(source, target);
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

  listTemplates(): MarketTemplate[] {
    const state = this.readState();
    const fromRepos = state.sources
      .filter((source) => source.enabled)
      .flatMap((source) => {
        const index = this.readIndex(source.id, source.commit);
        return (index?.templates ?? []).map((t) =>
          toMarketTemplate({ id: source.id, name: index!.name }, t.item, t),
        );
      });
    const bundled = state.bundledEnabled
      ? listOfflineRegistryCatalog(this.registryDir).map((item) =>
          toMarketTemplate({ id: BUNDLED_TEMPLATE_SOURCE_ID, name: "Cut" }, item, {
            poster: null,
            video: null,
          }),
        )
      : [];
    return [...fromRepos, ...bundled];
  }

  private findTemplate(
    sourceId: string,
    name: string,
  ): { source: StoredSource; index: SourceIndex; template: ValidatedTemplate; dir: string } {
    const source = this.findSource(this.readState(), sourceId);
    if (!source.enabled) {
      throw new TemplateMarketError("source_disabled", "This template source is turned off", 409);
    }
    const index = this.readIndex(sourceId, source.commit);
    if (!index) {
      throw new TemplateMarketError(
        "source_not_ready",
        "This template source has to be downloaded again",
        409,
      );
    }
    const template = index.templates.find((t) => t.item.name === name);
    if (!template) {
      throw new TemplateMarketError("template_not_found", "Template not found", 404);
    }
    return {
      source,
      index,
      template,
      dir: join(this.commitDir(sourceId, source.commit!), "templates", name),
    };
  }

  resolvePreviewFile(sourceId: string, name: string, kind: "poster" | "video"): string {
    const { template, dir } = this.findTemplate(sourceId, name);
    const path = template[kind];
    const file = path ? join(dir, ...path.split("/")) : null;
    if (!file || !existsSync(file)) {
      throw new TemplateMarketError("template_not_found", "This template has no preview", 404);
    }
    return file;
  }

  /** `name` is a bundled item's name or a market id such as `owner~repo/name`. */
  install(projectDir: string, name: string): { written: string[]; block: RegistryItem } {
    const id = name.trim();
    const slash = id.indexOf("/");
    const sourceId = slash === -1 ? BUNDLED_TEMPLATE_SOURCE_ID : id.slice(0, slash);
    const templateName = id.slice(slash + 1);
    if (sourceId === BUNDLED_TEMPLATE_SOURCE_ID) {
      return installOfflineRegistryBlock({
        projectDir,
        blockName: templateName,
        registryDir: this.registryDir,
      });
    }
    const { source, template, dir } = this.findTemplate(sourceId, templateName);
    const written = installTemplateFiles({
      projectDir,
      sourceId,
      name: templateName,
      files: template.files.map(({ path }) => ({
        path,
        data: readFileSync(join(dir, ...path.split("/"))),
      })),
      origin: {
        template: id,
        repository: `https://github.com/${source.owner}/${source.repo}`,
        commit: source.commit,
        ...(template.item.author ? { author: template.item.author } : {}),
        ...(template.item.license ? { license: template.item.license } : {}),
      },
    });
    return { written, block: template.item };
  }
}
