import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentModelInfo, AgentModelSource } from "@cut/shared";

export interface ModelCatalogResolution {
  models: AgentModelInfo[];
  source: AgentModelSource;
  updatedAt: number;
}

export type ModelCatalogFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface ModelCatalogOptions {
  forceRefresh?: boolean;
  envOverrides?: Record<string, string>;
  homeDir?: string;
  fetchImpl?: ModelCatalogFetch;
  execCmd?: (
    cmd: string[],
    timeoutMs?: number,
  ) => Promise<{ exitCode: number; stdout: string; stderr: string } | null>;
  binaryPath?: string;
  /** Override network gating in tests; defaults to true outside NODE_ENV=test. */
  allowNetwork?: boolean;
}

const CATALOG_TTL_MS = 10 * 60 * 1000;
const NETWORK_TIMEOUT_MS = 3500;
const MODELS_DEV_URL = "https://models.dev/api.json";

interface ModelsDevModelEntry {
  id?: string;
  name?: string;
  release_date?: string;
  status?: string;
  tool_call?: boolean;
  reasoning?: boolean;
  limit?: {
    context?: number;
    output?: number;
  };
}

interface ModelsDevProviderEntry {
  id?: string;
  name?: string;
  models?: Record<string, ModelsDevModelEntry>;
}

type ModelsDevPayload = Record<string, ModelsDevProviderEntry>;

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

let modelsDevCache: CacheEntry<ModelsDevPayload> | null = null;
let modelsDevInFlight: Promise<ModelsDevPayload | null> | null = null;
const providerCache = new Map<string, CacheEntry<ModelCatalogResolution>>();

export function clearModelCatalogCache(): void {
  modelsDevCache = null;
  modelsDevInFlight = null;
  providerCache.clear();
}

function shouldAllowNetwork(opts: ModelCatalogOptions): boolean {
  if (typeof opts.allowNetwork === "boolean") return opts.allowNetwork;
  if (opts.fetchImpl) return true;
  if (process.env.NODE_ENV === "test") return false;
  return true;
}

function readEnvKey(key: string, opts: ModelCatalogOptions): string | undefined {
  const fromOverride = opts.envOverrides?.[key]?.trim();
  if (fromOverride) return fromOverride;
  const fromProcess = process.env[key]?.trim();
  return fromProcess || undefined;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit,
  fetchFn: ModelCatalogFetch,
  timeoutMs = NETWORK_TIMEOUT_MS,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchModelsDev(opts: ModelCatalogOptions): Promise<ModelsDevPayload | null> {
  if (!shouldAllowNetwork(opts)) return null;
  const now = Date.now();
  if (!opts.forceRefresh && modelsDevCache && now - modelsDevCache.fetchedAt < CATALOG_TTL_MS) {
    return modelsDevCache.value;
  }
  if (!opts.forceRefresh && modelsDevInFlight) {
    return modelsDevInFlight;
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const req = fetchJsonWithTimeout<ModelsDevPayload>(
    MODELS_DEV_URL,
    { headers: { Accept: "application/json" } },
    fetchFn,
    NETWORK_TIMEOUT_MS,
  ).then((data) => {
    if (data && typeof data === "object") {
      modelsDevCache = { value: data, fetchedAt: Date.now() };
      return data;
    }
    return modelsDevCache?.value ?? null;
  });

  modelsDevInFlight = req;
  try {
    return await req;
  } finally {
    if (modelsDevInFlight === req) {
      modelsDevInFlight = null;
    }
  }
}

function dedupeModels(models: AgentModelInfo[]): AgentModelInfo[] {
  const seen = new Set<string>();
  const out: AgentModelInfo[] = [];
  for (const m of models) {
    const id = m.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ ...m, id });
  }
  return out;
}

function humanizeModelId(id: string): string {
  const short = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
  return short
    .replace(/-\d{8}$/, "")
    .split("-")
    .map((part) => {
      if (/^(gpt|o\d|llm)$/i.test(part)) return part.toUpperCase();
      if (/^\d/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function formatClaudeDisplayLabel(id: string, rawName?: string): string {
  const name = rawName?.trim();
  if (name) {
    return /^claude\b/i.test(name) ? name : `Claude ${name}`;
  }
  return humanizeModelId(id);
}

// ── Claude Code Model Discovery ──────────────────────────────────────────────

interface ClaudeCatalogFileModel {
  id?: string;
  name?: string;
  short_name?: string;
  description?: string;
  section?: string;
  disabled?: boolean;
  quick_select?: boolean;
  runtime?: {
    max_input_tokens?: number;
    max_output_tokens?: number;
  };
}

interface ClaudeCatalogFile {
  fetchedAt?: number;
  catalog?: {
    config?: {
      models?: ClaudeCatalogFileModel[];
    };
  };
}

function readClaudeLocalCatalog(home: string): { models: AgentModelInfo[]; updatedAt: number } | null {
  const catalogDir = join(home, ".claude", "cache", "model-catalog");
  if (!existsSync(catalogDir)) return null;

  let files: string[];
  try {
    files = readdirSync(catalogDir).filter(
      (f) => f.endsWith("-cc.json") && !f.endsWith(".badges.json"),
    );
  } catch {
    return null;
  }
  if (files.length === 0) return null;

  // Prefer the most recently modified catalog file
  files.sort((a, b) => {
    try {
      return statSync(join(catalogDir, b)).mtimeMs - statSync(join(catalogDir, a)).mtimeMs;
    } catch {
      return 0;
    }
  });

  for (const file of files) {
    try {
      const fullPath = join(catalogDir, file);
      const parsed = JSON.parse(readFileSync(fullPath, "utf8")) as ClaudeCatalogFile;
      const rawModels = parsed.catalog?.config?.models;
      if (!Array.isArray(rawModels) || rawModels.length === 0) continue;

      const active: AgentModelInfo[] = [];
      for (const item of rawModels) {
        if (!item.id || item.disabled || item.section === "deprecated") continue;
        const section: "main" | "more" = item.section === "main" ? "main" : "more";
        active.push({
          id: item.id,
          label: formatClaudeDisplayLabel(item.id, item.name),
          description: item.description?.trim() || undefined,
          contextWindow:
            typeof item.runtime?.max_input_tokens === "number"
              ? item.runtime.max_input_tokens
              : undefined,
          maxOutputTokens:
            typeof item.runtime?.max_output_tokens === "number"
              ? item.runtime.max_output_tokens
              : undefined,
          section,
        });
      }

      if (active.length === 0) continue;

      const updatedAt =
        typeof parsed.fetchedAt === "number"
          ? parsed.fetchedAt
          : Math.round(statSync(fullPath).mtimeMs);
      return { models: dedupeModels(active), updatedAt };
    } catch {
      continue;
    }
  }
  return null;
}

function readClaudeSettingsModel(home: string): string | null {
  try {
    const settingsPath = join(home, ".claude", "settings.json");
    if (!existsSync(settingsPath)) return null;
    const parsed = JSON.parse(readFileSync(settingsPath, "utf8")) as { model?: unknown };
    if (typeof parsed.model === "string" && parsed.model.trim()) {
      return parsed.model.trim();
    }
  } catch {
    // ignore
  }
  return null;
}

async function fetchAnthropicApiModels(
  apiKey: string,
  fetchFn: ModelCatalogFetch,
): Promise<AgentModelInfo[] | null> {
  const payload = await fetchJsonWithTimeout<{
    data?: Array<{ id?: string; display_name?: string; created_at?: string }>;
  }>(
    "https://api.anthropic.com/v1/models?limit=30",
    {
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
    },
    fetchFn,
  );
  if (!payload || !Array.isArray(payload.data) || payload.data.length === 0) return null;

  const list: AgentModelInfo[] = [];
  for (const item of payload.data) {
    if (!item.id) continue;
    list.push({
      id: item.id,
      label: formatClaudeDisplayLabel(item.id, item.display_name),
      releaseDate: item.created_at?.slice(0, 10),
      section: list.length < 4 ? "main" : "more",
    });
  }
  return list.length > 0 ? dedupeModels(list) : null;
}

function extractModelsDevProvider(
  data: ModelsDevPayload | null,
  providerKey: string,
  options: {
    idPrefix?: string;
    excludeRegex?: RegExp;
    mainLimit?: number;
    totalLimit?: number;
  } = {},
): AgentModelInfo[] {
  const provider = data?.[providerKey];
  if (!provider?.models || typeof provider.models !== "object") return [];

  const mainLimit = options.mainLimit ?? 4;
  const totalLimit = options.totalLimit ?? 12;
  const entries = Object.values(provider.models)
    .filter((m): m is ModelsDevModelEntry & { id: string } => {
      if (!m || typeof m.id !== "string" || !m.id.trim()) return false;
      if (m.status === "deprecated") return false;
      if (m.tool_call === false) return false;
      if (options.excludeRegex && options.excludeRegex.test(m.id)) return false;
      return true;
    })
    .sort((a, b) => (b.release_date ?? "").localeCompare(a.release_date ?? ""))
    .slice(0, totalLimit);

  return dedupeModels(
    entries.map((m, idx) => ({
      id: options.idPrefix ? `${options.idPrefix}${m.id}` : m.id,
      label: m.name?.trim() || humanizeModelId(m.id),
      contextWindow: typeof m.limit?.context === "number" ? m.limit.context : undefined,
      maxOutputTokens: typeof m.limit?.output === "number" ? m.limit.output : undefined,
      releaseDate: m.release_date,
      section: idx < mainLimit ? "main" : "more",
    })),
  );
}

const CLAUDE_FALLBACK_MODELS: AgentModelInfo[] = [
  { id: "claude-opus-5-6", label: "Claude Opus 5.6", section: "main" },
  { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", section: "main" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", section: "main" },
];

export async function resolveClaudeModels(
  opts: ModelCatalogOptions = {},
): Promise<ModelCatalogResolution> {
  const home = opts.homeDir ?? homedir();
  const cacheKey = `claude:${home}`;
  const now = Date.now();
  const cached = providerCache.get(cacheKey);
  if (!opts.forceRefresh && cached && now - cached.fetchedAt < CATALOG_TTL_MS) {
    return cached.value;
  }

  let discovered: AgentModelInfo[] = [];
  let source: AgentModelSource = "fallback";
  let updatedAt = now;

  // 1. Official Claude Code CLI local model catalog (~/.claude/cache/model-catalog/*-cc.json)
  const localCatalog = readClaudeLocalCatalog(home);
  if (localCatalog && localCatalog.models.length > 0) {
    discovered = localCatalog.models;
    source = "cli_catalog";
    updatedAt = localCatalog.updatedAt;
  }

  // 2. Live Anthropic /v1/models when API key is configured & no local CLI catalog
  if (discovered.length === 0 && shouldAllowNetwork(opts)) {
    const apiKey = readEnvKey("ANTHROPIC_API_KEY", opts);
    if (apiKey) {
      const apiModels = await fetchAnthropicApiModels(apiKey, opts.fetchImpl ?? fetch);
      if (apiModels && apiModels.length > 0) {
        discovered = apiModels;
        source = "provider_api";
        updatedAt = Date.now();
      }
    }
  }

  // 3. Live models.dev community registry
  if (discovered.length === 0 && shouldAllowNetwork(opts)) {
    const md = await fetchModelsDev(opts);
    const fromMd = extractModelsDevProvider(md, "anthropic", { mainLimit: 4, totalLimit: 12 });
    if (fromMd.length > 0) {
      discovered = fromMd;
      source = "models_dev";
      updatedAt = Date.now();
    }
  }

  if (discovered.length === 0) {
    discovered = CLAUDE_FALLBACK_MODELS;
    source = "fallback";
  }

  // Include user's configured default model from ~/.claude/settings.json if non-standard
  const configuredModel = readClaudeSettingsModel(home);
  if (configuredModel && !discovered.some((m) => m.id === configuredModel)) {
    discovered = [
      {
        id: configuredModel,
        label: formatClaudeDisplayLabel(configuredModel),
        description: "Configured in ~/.claude/settings.json",
        section: "main",
      },
      ...discovered,
    ];
  }

  const primaryMain = discovered.find((m) => m.section === "main") ?? discovered[0];
  const defaultEntry: AgentModelInfo = {
    id: "default",
    label: configuredModel
      ? `Default (${configuredModel})`
      : primaryMain
        ? `Default (${primaryMain.label.replace(/^Claude\s+/i, "")})`
        : "Default (Claude Auto)",
    description: "Use Claude Code's active default model",
    recommended: true,
    section: "main",
  };

  const result: ModelCatalogResolution = {
    models: dedupeModels([defaultEntry, ...discovered]),
    source,
    updatedAt,
  };
  providerCache.set(cacheKey, { value: result, fetchedAt: now });
  return result;
}

// ── Codex CLI Model Discovery ────────────────────────────────────────────────

const OPENAI_NON_CODING_RE =
  /healthcare|audio|realtime|tts|whisper|embed|image|dall-e|moderation|search|transcribe|babbage|davinci|sora|omni-moderation/i;

function readCodexLocalCache(home: string): { models: AgentModelInfo[]; updatedAt: number } | null {
  const candidates = [
    join(home, ".codex", "models_cache.json"),
    join(home, ".codex", "cache", "models.json"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as {
        models?: Array<{
          slug?: string;
          id?: string;
          display_name?: string;
          name?: string;
          description?: string;
          visibility?: string;
          context_window?: number;
        }>;
      };
      if (!Array.isArray(parsed.models) || parsed.models.length === 0) continue;
      const list: AgentModelInfo[] = [];
      for (const m of parsed.models) {
        const id = (m.slug ?? m.id ?? "").trim();
        if (!id || m.visibility === "hide") continue;
        list.push({
          id,
          label: (m.display_name ?? m.name)?.trim() || humanizeModelId(id),
          description: m.description?.trim() || undefined,
          contextWindow: typeof m.context_window === "number" ? m.context_window : undefined,
          section: list.length < 4 ? "main" : "more",
        });
      }
      if (list.length > 0) {
        return { models: dedupeModels(list), updatedAt: Math.round(statSync(file).mtimeMs) };
      }
    } catch {
      continue;
    }
  }
  return null;
}

function readCodexConfigModel(home: string): string | null {
  try {
    const configPath = join(home, ".codex", "config.toml");
    if (!existsSync(configPath)) return null;
    const raw = readFileSync(configPath, "utf8");
    const match = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(raw);
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

async function fetchOpenAiApiModels(
  apiKey: string,
  fetchFn: ModelCatalogFetch,
): Promise<AgentModelInfo[] | null> {
  const payload = await fetchJsonWithTimeout<{
    data?: Array<{ id?: string; created?: number }>;
  }>(
    "https://api.openai.com/v1/models",
    {
      headers: { Authorization: `Bearer ${apiKey}` },
    },
    fetchFn,
  );
  if (!payload || !Array.isArray(payload.data)) return null;

  const filtered = payload.data
    .filter((m): m is { id: string; created?: number } => {
      if (!m.id) return false;
      if (OPENAI_NON_CODING_RE.test(m.id)) return false;
      return /^(gpt-|o[1-9]|codex)/i.test(m.id);
    })
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
    .slice(0, 12);

  if (filtered.length === 0) return null;
  return dedupeModels(
    filtered.map((m, idx) => ({
      id: m.id,
      label: humanizeModelId(m.id),
      releaseDate: m.created ? new Date(m.created * 1000).toISOString().slice(0, 10) : undefined,
      section: idx < 4 ? "main" : "more",
    })),
  );
}

const CODEX_FALLBACK_MODELS: AgentModelInfo[] = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra", section: "main" },
  { id: "gpt-5.4", label: "GPT-5.4", section: "main" },
  { id: "gpt-5-codex", label: "GPT-5 Codex", section: "main" },
];

export async function resolveCodexModels(
  opts: ModelCatalogOptions = {},
): Promise<ModelCatalogResolution> {
  const home = opts.homeDir ?? homedir();
  const cacheKey = `codex:${home}`;
  const now = Date.now();
  const cached = providerCache.get(cacheKey);
  if (!opts.forceRefresh && cached && now - cached.fetchedAt < CATALOG_TTL_MS) {
    return cached.value;
  }

  let discovered: AgentModelInfo[] = [];
  let source: AgentModelSource = "fallback";
  let updatedAt = now;

  // 1. Local Codex CLI models cache
  const localCache = readCodexLocalCache(home);
  if (localCache && localCache.models.length > 0) {
    discovered = localCache.models;
    source = "cli_catalog";
    updatedAt = localCache.updatedAt;
  }

  // 2. Live OpenAI /v1/models when OPENAI_API_KEY is available
  if (discovered.length === 0 && shouldAllowNetwork(opts)) {
    const apiKey = readEnvKey("OPENAI_API_KEY", opts);
    if (apiKey) {
      const apiModels = await fetchOpenAiApiModels(apiKey, opts.fetchImpl ?? fetch);
      if (apiModels && apiModels.length > 0) {
        discovered = apiModels;
        source = "provider_api";
        updatedAt = Date.now();
      }
    }
  }

  // 3. Live models.dev OpenAI catalog
  if (discovered.length === 0 && shouldAllowNetwork(opts)) {
    const md = await fetchModelsDev(opts);
    const fromMd = extractModelsDevProvider(md, "openai", {
      excludeRegex: OPENAI_NON_CODING_RE,
      mainLimit: 4,
      totalLimit: 12,
    });
    if (fromMd.length > 0) {
      discovered = fromMd;
      source = "models_dev";
      updatedAt = Date.now();
    }
  }

  if (discovered.length === 0) {
    discovered = CODEX_FALLBACK_MODELS;
    source = "fallback";
  }

  const configuredModel = readCodexConfigModel(home);
  if (configuredModel && !discovered.some((m) => m.id === configuredModel)) {
    discovered = [
      {
        id: configuredModel,
        label: humanizeModelId(configuredModel),
        description: "Configured in ~/.codex/config.toml",
        section: "main",
      },
      ...discovered,
    ];
  }

  const primaryMain = discovered.find((m) => m.section === "main") ?? discovered[0];
  const defaultEntry: AgentModelInfo = {
    id: "default",
    label: configuredModel
      ? `Default (${configuredModel})`
      : primaryMain
        ? `Default (${primaryMain.label})`
        : "Default (Codex Auto)",
    description: "Use Codex CLI's configured default model",
    recommended: true,
    section: "main",
  };

  const result: ModelCatalogResolution = {
    models: dedupeModels([defaultEntry, ...discovered]),
    source,
    updatedAt,
  };
  providerCache.set(cacheKey, { value: result, fetchedAt: now });
  return result;
}

// ── OpenCode Model Discovery ─────────────────────────────────────────────────

const OPENCODE_FALLBACK_MODELS: AgentModelInfo[] = [
  { id: "anthropic/claude-opus-5-6", label: "Anthropic · Claude Opus 5.6", section: "main" },
  { id: "anthropic/claude-sonnet-5-6", label: "Anthropic · Claude Sonnet 5.6", section: "main" },
  { id: "openai/gpt-6.3-astra", label: "OpenAI · GPT-6.3 Astra", section: "main" },
  { id: "google/gemini-helium", label: "Google · Gemini Helium", section: "main" },
];

export async function resolveOpenCodeModels(
  opts: ModelCatalogOptions = {},
): Promise<ModelCatalogResolution> {
  const cacheKey = `opencode:${opts.binaryPath ?? "none"}`;
  const now = Date.now();
  const cached = providerCache.get(cacheKey);
  if (!opts.forceRefresh && cached && now - cached.fetchedAt < CATALOG_TTL_MS) {
    return cached.value;
  }

  let discovered: AgentModelInfo[] = [];
  let source: AgentModelSource = "fallback";
  let updatedAt = now;

  // 1. Live `opencode models` command if CLI is installed
  if (opts.binaryPath && opts.execCmd) {
    const res = await opts.execCmd([opts.binaryPath, "models"], 3000);
    if (res && res.exitCode === 0 && res.stdout) {
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => /^[a-z0-9_-]+\/[a-z0-9._:@-]+$/i.test(l));
      if (lines.length > 0) {
        discovered = dedupeModels(
          lines.slice(0, 30).map((id, idx) => {
            const [prov, ...rest] = id.split("/");
            const provLabel = prov ? prov.charAt(0).toUpperCase() + prov.slice(1) : "";
            return {
              id,
              label: `${provLabel} · ${humanizeModelId(rest.join("/"))}`,
              section: idx < 6 ? "main" : "more",
            };
          }),
        );
        source = "cli_command";
        updatedAt = Date.now();
      }
    }
  }

  // 2. Live models.dev across Anthropic / OpenAI / Google
  if (discovered.length === 0 && shouldAllowNetwork(opts)) {
    const md = await fetchModelsDev(opts);
    const anthropic = extractModelsDevProvider(md, "anthropic", {
      idPrefix: "anthropic/",
      mainLimit: 2,
      totalLimit: 4,
    }).map((m) => ({ ...m, label: `Anthropic · ${m.label}` }));
    const openai = extractModelsDevProvider(md, "openai", {
      idPrefix: "openai/",
      excludeRegex: OPENAI_NON_CODING_RE,
      mainLimit: 2,
      totalLimit: 4,
    }).map((m) => ({ ...m, label: `OpenAI · ${m.label}` }));
    const google = extractModelsDevProvider(md, "google", {
      idPrefix: "google/",
      excludeRegex: /embed|imagen|veo|tts|audio|live/i,
      mainLimit: 2,
      totalLimit: 4,
    }).map((m) => ({ ...m, label: `Google · ${m.label}` }));

    const combined = [
      ...anthropic.filter((m) => m.section === "main"),
      ...openai.filter((m) => m.section === "main"),
      ...google.filter((m) => m.section === "main"),
      ...anthropic.filter((m) => m.section !== "main"),
      ...openai.filter((m) => m.section !== "main"),
      ...google.filter((m) => m.section !== "main"),
    ];

    if (combined.length > 0) {
      discovered = dedupeModels(combined);
      source = "models_dev";
      updatedAt = Date.now();
    }
  }

  if (discovered.length === 0) {
    discovered = OPENCODE_FALLBACK_MODELS;
    source = "fallback";
  }

  const defaultEntry: AgentModelInfo = {
    id: "default",
    label: "Default (Configured Provider)",
    description: "Use OpenCode's active provider & model",
    recommended: true,
    section: "main",
  };

  const result: ModelCatalogResolution = {
    models: dedupeModels([defaultEntry, ...discovered]),
    source,
    updatedAt,
  };
  providerCache.set(cacheKey, { value: result, fetchedAt: now });
  return result;
}

// ── Antigravity CLI (ACP) Model Discovery ────────────────────────────────────

const ANSI_ESCAPE_RE = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\))/g;
const ANTIGRAVITY_MODEL_LINE_RE = /^([a-z0-9][a-z0-9._-]*)(?:\t+|\s{2,})(.+)$/i;
const ANTIGRAVITY_MAIN_MODEL_RE =
  /^(gemini-4-(neon|carbon|hydrogen)-high|gemini-helium-high|claude-(opus|sonnet)-5-5-high)$/i;

const ANTIGRAVITY_FALLBACK_MODELS: AgentModelInfo[] = [
  { id: "gemini-4-neon-high", label: "Gemini Neon (High)", section: "main" },
  { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)", section: "main" },
  { id: "gemini-4-carbon-high", label: "Gemini Carbon (High)", section: "main" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)", section: "main" },
  { id: "gemini-4-hydrogen-high", label: "Gemini Hydrogen (High)", section: "main" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)", section: "main" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)", section: "main" },
];

export function parseAntigravityModelsOutput(raw: string): AgentModelInfo[] {
  const stripped = raw.replace(ANSI_ESCAPE_RE, "");
  const parsed: AgentModelInfo[] = [];

  for (const rawLine of stripped.split("\n")) {
    const afterCr = rawLine.includes("\r")
      ? rawLine.slice(rawLine.lastIndexOf("\r") + 1)
      : rawLine;
    const clean = afterCr.trim();
    if (!clean) continue;

    const match = ANTIGRAVITY_MODEL_LINE_RE.exec(clean);
    if (!match) continue;
    const id = match[1]!.trim();
    const label = match[2]!.trim();
    if (!id || !label) continue;
    if (/^(id|model|model_id|name)$/i.test(id) || /^[A-Z][A-Z0-9_]*$/.test(id) || /^-+$/.test(label)) continue;

    parsed.push({
      id,
      label,
      section: ANTIGRAVITY_MAIN_MODEL_RE.test(id) ? "main" : "more",
    });
  }

  const deduped = dedupeModels(parsed);
  if (deduped.length > 0 && !deduped.some((m) => m.section === "main")) {
    return deduped.map((m, idx) => ({ ...m, section: idx < 6 ? "main" : "more" }));
  }
  return deduped;
}

export async function resolveAntigravityModels(
  opts: ModelCatalogOptions = {},
): Promise<ModelCatalogResolution> {
  const cacheKey = `antigravity:${opts.binaryPath ?? "none"}`;
  const now = Date.now();
  const cached = providerCache.get(cacheKey);
  if (!opts.forceRefresh && cached && now - cached.fetchedAt < CATALOG_TTL_MS) {
    return cached.value;
  }

  let discovered: AgentModelInfo[] = [];
  let source: AgentModelSource = "fallback";
  let updatedAt = now;

  if (opts.binaryPath && opts.execCmd) {
    const res = await opts.execCmd([opts.binaryPath, "models"], 6000);
    if (res && res.exitCode === 0 && res.stdout) {
      const parsed = parseAntigravityModelsOutput(res.stdout);
      if (parsed.length > 0) {
        discovered = parsed;
        source = "cli_command";
        updatedAt = Date.now();
      }
    }
  }

  if (discovered.length === 0) {
    discovered = ANTIGRAVITY_FALLBACK_MODELS;
    source = "fallback";
  }

  const defaultEntry: AgentModelInfo = {
    id: "default",
    label: "Default (Gemini Neon)",
    description: "Use Antigravity's active default model",
    recommended: true,
    section: "main",
  };

  const result: ModelCatalogResolution = {
    models: dedupeModels([defaultEntry, ...discovered]),
    source,
    updatedAt,
  };
  providerCache.set(cacheKey, { value: result, fetchedAt: now });
  return result;
}
