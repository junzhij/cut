import { createHash } from "node:crypto";
import { TemplateMarketError } from "./errors.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GithubRepoRef {
  owner: string;
  repo: string;
  ref: string | null;
}

/** One file of a commit. `sha` is git's own hash of its content. */
export interface RepoFile {
  path: string;
  sha: string;
  size: number;
}

const MAX_LISTING_BYTES = 16 * 1024 * 1024;

const OWNER_RE = /^[a-z0-9](?:[a-z0-9_-]{0,38})$/i;
const REPO_RE = /^(?!\.{1,2}$)[a-z0-9._-]{1,100}$/i;
export const COMMIT_RE = /^[0-9a-f]{40}$/;

function isValidRef(ref: string): boolean {
  return (
    ref.length <= 200 &&
    /^[A-Za-z0-9][A-Za-z0-9._/+-]*$/.test(ref) &&
    !/\.\.|\/\/|\/$|\.lock$/.test(ref)
  );
}

/** Accepts `owner/repo` or a github.com address, optionally with `/tree/<branch>`. */
export function parseGithubRepo(input: string, refInput?: string | null): GithubRepoRef {
  const trimmed = input.trim();
  const path = trimmed
    .replace(/^git@github\.com:/i, "")
    .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const [owner = "", rawRepo = "", marker, ...rest] = path.split("/");
  const repo = rawRepo.replace(/\.git$/i, "");
  const isPlain = marker === undefined;
  const isTree = marker === "tree" && rest.length > 0;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || (!isPlain && !isTree)) {
    throw new TemplateMarketError(
      "invalid_repo",
      "Enter a GitHub repository as owner/repo or its github.com address",
    );
  }
  const ref = refInput?.trim() || (isTree ? rest.join("/") : "") || null;
  if (ref && !isValidRef(ref)) {
    throw new TemplateMarketError("invalid_ref", `Invalid branch or tag: ${ref}`);
  }
  return { owner, repo, ref };
}

async function githubGet(fetchImpl: FetchLike, url: string, timeoutMs: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      headers: { "User-Agent": "cut-template-market" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new TemplateMarketError("network", "Could not reach GitHub", 502);
  }
  if (res.ok) return res;
  await res.body?.cancel().catch(() => undefined);
  if (res.status === 429 || res.headers.get("x-ratelimit-remaining") === "0") {
    throw new TemplateMarketError(
      "rate_limited",
      "GitHub's hourly limit for this network is used up",
      429,
    );
  }
  // GitHub asks for a login instead of saying that a repository is private or missing
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    throw new TemplateMarketError(
      "repo_not_found",
      "Repository not found, or it is not public",
      404,
    );
  }
  throw new TemplateMarketError("network", `GitHub answered with HTTP ${res.status}`, 502);
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const tooLarge = () =>
    new TemplateMarketError(
      "too_large",
      "The download is larger than the limit",
      413,
    );
  if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = res.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof TemplateMarketError) throw err;
    throw new TemplateMarketError("network", "The download from GitHub was interrupted", 502);
  }
  return Buffer.concat(chunks, total);
}

/** Reads the ref list git itself uses, which has no hourly request limit and needs no login. */
export async function resolveGithubCommit(
  target: GithubRepoRef,
  fetchImpl: FetchLike,
): Promise<string> {
  if (target.ref && COMMIT_RE.test(target.ref)) return target.ref;
  const res = await githubGet(
    fetchImpl,
    `https://github.com/${target.owner}/${target.repo}.git/info/refs?service=git-upload-pack`,
    20_000,
  );
  const body = (await readCapped(res, MAX_LISTING_BYTES)).toString("utf8");
  const refs = new Map<string, string>();
  for (const match of body.matchAll(/([0-9a-f]{40}) ([^\0\n]+)/g)) {
    refs.set(match[2]!.trim(), match[1]!);
  }
  const commits = [...refs].filter(([name]) => name !== "capabilities^{}");
  if (commits.length === 0) {
    throw new TemplateMarketError("repo_empty", "This repository has no commits yet", 422);
  }
  if (!target.ref) {
    const head = refs.get("HEAD");
    if (head) return head;
    throw new TemplateMarketError("ref_not_found", "The repository has no default branch", 404);
  }
  const commit =
    refs.get(`refs/heads/${target.ref}`) ??
    refs.get(`refs/tags/${target.ref}^{}`) ??
    refs.get(`refs/tags/${target.ref}`);
  if (!commit) {
    throw new TemplateMarketError("ref_not_found", `Branch or tag not found: ${target.ref}`, 404);
  }
  return commit;
}

/** True for a relative path that stays below its folder and names no hidden file. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.length > 300 || /[\\\0-\x1f:*?"<>|]/.test(path)) return false;
  return path
    .split("/")
    .every((part) => part !== "" && !part.startsWith(".") && !/[. ]$/.test(part));
}

/** Lists the regular files of one commit; links, submodules and unsafe names are left out. */
export async function listGithubFiles(
  target: Pick<GithubRepoRef, "owner" | "repo">,
  commit: string,
  fetchImpl: FetchLike,
): Promise<Map<string, RepoFile>> {
  if (!COMMIT_RE.test(commit)) throw new TemplateMarketError("invalid_ref", "Invalid commit");
  const res = await githubGet(
    fetchImpl,
    `https://api.github.com/repos/${target.owner}/${target.repo}/git/trees/${commit}?recursive=1`,
    60_000,
  );
  const body = await readCapped(res, MAX_LISTING_BYTES);
  let listing: { tree?: unknown; truncated?: unknown };
  try {
    listing = JSON.parse(body.toString("utf8")) as typeof listing;
  } catch {
    throw new TemplateMarketError("bad_download", "GitHub's file list is damaged", 502);
  }
  // A shortened list would report files as missing that are there
  if (listing.truncated) {
    throw new TemplateMarketError("too_large", "Repository has too many files", 413);
  }
  if (!Array.isArray(listing.tree)) {
    throw new TemplateMarketError("bad_download", "GitHub's file list is damaged", 502);
  }
  const files = new Map<string, RepoFile>();
  for (const raw of listing.tree as unknown[]) {
    const { path, sha, size, mode } = (raw ?? {}) as Record<string, unknown>;
    if (mode !== "100644" && mode !== "100755") continue;
    if (typeof path !== "string" || !isSafeRelativePath(path)) continue;
    if (typeof sha !== "string" || !COMMIT_RE.test(sha) || typeof size !== "number") continue;
    files.set(path, { path, sha, size });
  }
  return files;
}

export function gitBlobSha(data: Buffer): string {
  return createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
}

/** Downloads one listed file and makes sure that it is the one the commit holds. */
export async function downloadGithubFile(
  target: Pick<GithubRepoRef, "owner" | "repo">,
  commit: string,
  file: RepoFile,
  fetchImpl: FetchLike,
): Promise<Buffer> {
  const path = file.path.split("/").map(encodeURIComponent).join("/");
  const res = await githubGet(
    fetchImpl,
    `https://raw.githubusercontent.com/${target.owner}/${target.repo}/${commit}/${path}`,
    120_000,
  );
  const data = await readCapped(res, file.size);
  if (gitBlobSha(data) !== file.sha) {
    throw new TemplateMarketError(
      "bad_download",
      `The downloaded file differs from the commit: ${file.path}`,
      502,
    );
  }
  return data;
}

/** Runs `task` for every item, at most `limit` at a time. */
export async function forEachLimited<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await task(item);
    }),
  );
}
