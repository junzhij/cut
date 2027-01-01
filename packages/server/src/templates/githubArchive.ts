import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { TemplateMarketError } from "./errors.js";

const gunzipAsync = promisify(gunzip);

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface GithubRepoRef {
  owner: string;
  repo: string;
  ref: string | null;
}

export const ARCHIVE_LIMITS = {
  refsBytes: 16 * 1024 * 1024,
  compressedBytes: 64 * 1024 * 1024,
  unpackedBytes: 200 * 1024 * 1024,
  entries: 20_000,
} as const;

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
      `Repository is larger than the ${Math.round(maxBytes / 1024 / 1024)} MB limit`,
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
  const body = (await readCapped(res, ARCHIVE_LIMITS.refsBytes)).toString("utf8");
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

/** Downloads one commit and returns its regular files by repository path. Nothing touches the disk. */
export async function downloadGithubFiles(
  target: Pick<GithubRepoRef, "owner" | "repo">,
  commit: string,
  fetchImpl: FetchLike,
): Promise<Map<string, Buffer>> {
  if (!COMMIT_RE.test(commit)) {
    throw new TemplateMarketError("invalid_ref", "Invalid commit");
  }
  const res = await githubGet(
    fetchImpl,
    `https://codeload.github.com/${target.owner}/${target.repo}/tar.gz/${commit}`,
    180_000,
  );
  const compressed = await readCapped(res, ARCHIVE_LIMITS.compressedBytes);
  let tar: Buffer;
  try {
    tar = await gunzipAsync(compressed, { maxOutputLength: ARCHIVE_LIMITS.unpackedBytes });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
      throw new TemplateMarketError("too_large", "Repository is too large once unpacked", 413);
    }
    throw new TemplateMarketError("bad_archive", "The downloaded archive is damaged", 502);
  }
  return readTarFiles(tar);
}

const BLOCK = 512;

function tarString(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
}

function paxPath(data: Buffer): string | null {
  let offset = 0;
  let path: string | null = null;
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number.parseInt(data.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isInteger(length) || length <= space - offset) break;
    const record = data.subarray(space + 1, offset + length - 1).toString("utf8");
    if (record.startsWith("path=")) path = record.slice(5);
    offset += length;
  }
  return path;
}

/** True for a relative path that stays below its folder and names no hidden file. */
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.length > 300 || /[\\\0-\x1f:*?"<>|]/.test(path)) return false;
  return path
    .split("/")
    .every((part) => part !== "" && !part.startsWith(".") && !/[. ]$/.test(part));
}

/** Keeps regular files only: links, devices and submodules are left out. */
export function readTarFiles(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const damaged = () =>
    new TemplateMarketError("bad_archive", "The downloaded archive is damaged", 502);
  let offset = 0;
  let entries = 0;
  let longPath: string | null = null;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header[0] === 0) break;
    const sizeText = tarString(header, 124, 12).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw damaged();
    const size = Number.parseInt(sizeText, 8);
    const start = offset + BLOCK;
    if (start + size > tar.length) throw damaged();
    const data = tar.subarray(start, start + size);
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
    if (++entries > ARCHIVE_LIMITS.entries) {
      throw new TemplateMarketError("too_large", "Repository has too many files", 413);
    }

    const type = String.fromCharCode(header[156] || 0x30);
    if (type === "x") {
      longPath = paxPath(data) ?? longPath;
      continue;
    }
    if (type === "L") {
      longPath = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "g") continue;

    const prefix = tarString(header, 345, 155);
    const name = tarString(header, 0, 100);
    const fullPath = longPath ?? (prefix ? `${prefix}/${name}` : name);
    longPath = null;
    if (type !== "0") continue;
    // GitHub puts everything inside one `<repo>-<commit>/` folder
    const inner = fullPath.slice(fullPath.indexOf("/") + 1);
    if (fullPath.includes("/") && isSafeRelativePath(inner)) files.set(inner, data);
  }
  return files;
}
