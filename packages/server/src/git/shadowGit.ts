import type { SnapshotDiffFile, SnapshotDiffSummary } from "@cut/shared";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultCutHomeDir } from "../db/client.js";

const EXCLUDE_PATTERNS = [
  ".git/",
  ".agents/",
  "renders/",
  "assets/references/",
  "node_modules/",
  ".cut-cache/",
  ".hf-versions/",
  ".thumbnails/",
  ".transcode-cache/",
  ".waveform-cache/",
  ".hyperframes/*",
  "!.hyperframes/studio-manual-edits.json",
  "!.hyperframes/studio-motion.json",
].join("\n") + "\n";

const MAX_PATCH_PREVIEW_BYTES = 16 * 1024;

export function resolveSnapshotsDir(overrideDir?: string): string {
  if (overrideDir) return overrideDir;
  if (process.env.CUT_SNAPSHOTS_DIR) return process.env.CUT_SNAPSHOTS_DIR;
  return join(defaultCutHomeDir(), "snapshots");
}

export interface ShadowGitHooks {
  onRollback?: (projectId: string, projectDir: string) => void;
}

interface GitResult {
  exitCode: number;
  stdout: Buffer;
  stderr: string;
}

export class ShadowGitService {
  private readonly snapshotsDir: string;
  private readonly locks = new Map<string, Promise<unknown>>();
  private onRollbackHook?: (projectId: string, projectDir: string) => void;

  constructor(options: { snapshotsDir?: string; hooks?: ShadowGitHooks } = {}) {
    this.snapshotsDir = resolveSnapshotsDir(options.snapshotsDir);
    this.onRollbackHook = options.hooks?.onRollback;
  }

  setOnRollback(fn: (projectId: string, projectDir: string) => void): void {
    this.onRollbackHook = fn;
  }

  getSnapshotRepoDir(projectId: string): string {
    const safeId = projectId.replace(/[^a-zA-Z0-9._-]/g, "_");
    return join(this.snapshotsDir, `${safeId}.git`);
  }

  private withProjectLock<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(
      projectId,
      next.catch(() => undefined),
    );
    return next;
  }

  private async runGit(
    args: string[],
    envExtra: Record<string, string> = {},
  ): Promise<GitResult> {
    const proc = Bun.spawn(["git", ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        ...envExtra,
      },
    });
    const [stdoutBuf, stderrText, exitCode] = await Promise.all([
      new Response(proc.stdout).arrayBuffer().then((b) => Buffer.from(b)),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      exitCode,
      stdout: stdoutBuf,
      stderr: stderrText.trim(),
    };
  }

  private async runProjectGit(
    projectId: string,
    projectDir: string,
    args: string[],
  ): Promise<GitResult> {
    const gitDir = this.getSnapshotRepoDir(projectId);
    const indexFile = join(gitDir, "index");
    return this.runGit(
      ["--git-dir", gitDir, "--work-tree", projectDir, ...args],
      {
        GIT_INDEX_FILE: indexFile,
      },
    );
  }

  private async ensureInitializedUnlocked(projectId: string, projectDir: string): Promise<string> {
    const gitDir = this.getSnapshotRepoDir(projectId);
    mkdirSync(this.snapshotsDir, { recursive: true, mode: 0o700 });
    if (!existsSync(join(gitDir, "HEAD"))) {
      const init = await this.runGit(["init", "--bare", gitDir]);
      if (init.exitCode !== 0) {
        throw new Error(`Shadow git init failed: ${init.stderr}`);
      }
    }
    const infoDir = join(gitDir, "info");
    mkdirSync(infoDir, { recursive: true });
    writeFileSync(join(infoDir, "exclude"), EXCLUDE_PATTERNS, "utf8");
    void projectDir;
    return gitDir;
  }

  async ensureInitialized(projectId: string, projectDir: string): Promise<string> {
    return this.withProjectLock(projectId, () => this.ensureInitializedUnlocked(projectId, projectDir));
  }

  private async writeTreeUnlocked(projectId: string, projectDir: string): Promise<string> {
    const addRes = await this.runProjectGit(projectId, projectDir, ["add", "-A"]);
    if (addRes.exitCode !== 0) {
      throw new Error(`Shadow git add failed: ${addRes.stderr}`);
    }
    // Always track Studio manual-edits & motion manifests even if a legacy project's
    // .gitignore excludes the whole `.hyperframes/` directory.
    const studioManifests = [
      ".hyperframes/studio-manual-edits.json",
      ".hyperframes/studio-motion.json",
    ].filter((rel) => existsSync(join(projectDir, rel)));
    if (studioManifests.length > 0) {
      const forceAdd = await this.runProjectGit(projectId, projectDir, [
        "add",
        "-f",
        "--",
        ...studioManifests,
      ]);
      if (forceAdd.exitCode !== 0) {
        throw new Error(`Shadow git force-add manifests failed: ${forceAdd.stderr}`);
      }
    }
    const treeRes = await this.runProjectGit(projectId, projectDir, ["write-tree"]);
    if (treeRes.exitCode !== 0) {
      throw new Error(`Shadow git write-tree failed: ${treeRes.stderr}`);
    }
    return treeRes.stdout.toString("utf8").trim();
  }

  async capturePreTurnSnapshot(projectId: string, projectDir: string): Promise<string> {
    return this.withProjectLock(projectId, async () => {
      await this.ensureInitializedUnlocked(projectId, projectDir);
      return this.writeTreeUnlocked(projectId, projectDir);
    });
  }

  async capturePostTurnSnapshot(
    projectId: string,
    projectDir: string,
    preOid: string,
  ): Promise<{ postOid: string; diffSummary: SnapshotDiffSummary }> {
    return this.withProjectLock(projectId, async () => {
      await this.ensureInitializedUnlocked(projectId, projectDir);
      const postOid = await this.writeTreeUnlocked(projectId, projectDir);

      if (preOid === postOid) {
        return {
          postOid,
          diffSummary: {
            fromOid: preOid,
            toOid: postOid,
            files: [],
            totalAdditions: 0,
            totalDeletions: 0,
            patchPreview: "",
          },
        };
      }

      const [nameStatusRes, numstatRes, patchRes] = await Promise.all([
        this.runProjectGit(projectId, projectDir, [
          "diff-tree",
          "-r",
          "--name-status",
          "-M",
          "-z",
          preOid,
          postOid,
        ]),
        this.runProjectGit(projectId, projectDir, [
          "diff-tree",
          "-r",
          "--numstat",
          "-M",
          "-z",
          preOid,
          postOid,
        ]),
        this.runProjectGit(projectId, projectDir, [
          "diff-tree",
          "-p",
          "-M",
          preOid,
          postOid,
        ]),
      ]);

      const statusMap = parseNameStatusZ(nameStatusRes.stdout.toString("utf8"));
      const numstatEntries = parseNumstatZ(numstatRes.stdout.toString("utf8"));

      const files: SnapshotDiffFile[] = [];
      let totalAdditions = 0;
      let totalDeletions = 0;

      for (const entry of numstatEntries) {
        const status = statusMap.get(entry.path) ?? "modified";
        totalAdditions += entry.additions;
        totalDeletions += entry.deletions;
        files.push({
          path: entry.path,
          status,
          additions: entry.additions,
          deletions: entry.deletions,
        });
      }

      // Include any files in statusMap missed by numstat (edge cases)
      for (const [path, status] of statusMap) {
        if (!files.some((f) => f.path === path)) {
          files.push({ path, status, additions: 0, deletions: 0 });
        }
      }

      let patchPreview = "";
      if (patchRes.exitCode === 0 && patchRes.stdout.length > 0) {
        if (patchRes.stdout.length > MAX_PATCH_PREVIEW_BYTES) {
          patchPreview =
            patchRes.stdout.subarray(0, MAX_PATCH_PREVIEW_BYTES).toString("utf8") +
            "\n... [truncated]";
        } else {
          patchPreview = patchRes.stdout.toString("utf8");
        }
      }

      return {
        postOid,
        diffSummary: {
          fromOid: preOid,
          toOid: postOid,
          files,
          totalAdditions,
          totalDeletions,
          patchPreview,
        },
      };
    });
  }

  async rollbackToSnapshot(
    projectId: string,
    projectDir: string,
    targetOid: string,
  ): Promise<{ removedFiles: string[]; restoredOid: string }> {
    const result = await this.withProjectLock(projectId, async () => {
      await this.ensureInitializedUnlocked(projectId, projectDir);
      const currentOid = await this.writeTreeUnlocked(projectId, projectDir);
      const removedFiles: string[] = [];

      if (currentOid !== targetOid) {
        const addedRes = await this.runProjectGit(projectId, projectDir, [
          "diff-tree",
          "-r",
          "--name-only",
          "-z",
          "--diff-filter=A",
          targetOid,
          currentOid,
        ]);
        if (addedRes.exitCode !== 0) {
          throw new Error(`Shadow git diff-tree failed: ${addedRes.stderr}`);
        }
        const rootAbs = resolve(projectDir);
        const relPaths = addedRes.stdout
          .toString("utf8")
          .split("\0")
          .filter((p) => p.length > 0);
        for (const relPath of relPaths) {
          const abs = resolve(rootAbs, relPath);
          if (abs.startsWith(rootAbs + "/") || abs === rootAbs) {
            rmSync(abs, { force: true });
            removedFiles.push(relPath);
          }
        }
      }

      const readRes = await this.runProjectGit(projectId, projectDir, ["read-tree", targetOid]);
      if (readRes.exitCode !== 0) {
        throw new Error(`Shadow git read-tree failed: ${readRes.stderr}`);
      }

      const checkoutRes = await this.runProjectGit(projectId, projectDir, [
        "checkout-index",
        "-a",
        "-f",
      ]);
      if (checkoutRes.exitCode !== 0) {
        throw new Error(`Shadow git checkout-index failed: ${checkoutRes.stderr}`);
      }

      return { removedFiles, restoredOid: targetOid };
    });

    this.onRollbackHook?.(projectId, projectDir);
    return result;
  }

  /**
   * Selectively restore specific relative paths (e.g. `frame.md`, `assets/brand-kit`) from a
   * previously captured ShadowGit tree OID without disturbing unrelated files like `index.html`.
   */
  async restorePathsFromSnapshot(
    projectId: string,
    projectDir: string,
    targetOid: string,
    relPaths: string[],
  ): Promise<{ restoredPaths: string[]; restoredOid: string }> {
    if (!/^[0-9a-f]{40}$/i.test(targetOid.trim())) {
      throw new Error("Invalid ShadowGit snapshot OID");
    }
    const cleanPaths = relPaths
      .map((p) => p.replace(/^\/+/, "").trim())
      .filter((p) => p.length > 0 && !p.includes(".."));
    if (cleanPaths.length === 0) {
      return { restoredPaths: [], restoredOid: targetOid };
    }

    const result = await this.withProjectLock(projectId, async () => {
      await this.ensureInitializedUnlocked(projectId, projectDir);
      const currentOid = await this.writeTreeUnlocked(projectId, projectDir);

      // Verify which files exist inside the snapshot tree under the requested pathspecs
      const [lsTargetRes, lsCurrentRes] = await Promise.all([
        this.runProjectGit(projectId, projectDir, [
          "ls-tree",
          "-r",
          "--name-only",
          "-z",
          targetOid,
          "--",
          ...cleanPaths,
        ]),
        this.runProjectGit(projectId, projectDir, [
          "ls-tree",
          "-r",
          "--name-only",
          "-z",
          currentOid,
          "--",
          ...cleanPaths,
        ]),
      ]);
      if (lsTargetRes.exitCode !== 0) {
        throw new Error(`Shadow git ls-tree failed: ${lsTargetRes.stderr}`);
      }
      if (lsCurrentRes.exitCode !== 0) {
        throw new Error(`Shadow git ls-tree (current) failed: ${lsCurrentRes.stderr}`);
      }

      const existingInTree = lsTargetRes.stdout
        .toString("utf8")
        .split("\0")
        .filter((p) => p.length > 0);
      const existingSet = new Set(existingInTree);

      const currentInTree = lsCurrentRes.stdout
        .toString("utf8")
        .split("\0")
        .filter((p) => p.length > 0);

      // Remove files under requested pathspecs that were added after targetOid
      const rootAbs = resolve(projectDir);
      for (const relPath of currentInTree) {
        if (existingSet.has(relPath)) continue;
        const abs = resolve(rootAbs, relPath);
        if (abs.startsWith(rootAbs + "/") || abs === rootAbs) {
          rmSync(abs, { force: true });
        }
      }

      if (existingInTree.length > 0) {
        const checkoutRes = await this.runProjectGit(projectId, projectDir, [
          "checkout",
          targetOid,
          "--",
          ...existingInTree,
        ]);
        if (checkoutRes.exitCode !== 0) {
          throw new Error(`Shadow git checkout failed: ${checkoutRes.stderr}`);
        }
      }

      return { restoredPaths: existingInTree, restoredOid: targetOid };
    });

    this.onRollbackHook?.(projectId, projectDir);
    return result;
  }
}

function parseNameStatusZ(raw: string): Map<string, SnapshotDiffFile["status"]> {
  const map = new Map<string, SnapshotDiffFile["status"]>();
  const tokens = raw.split("\0").filter((t) => t.length > 0);
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i++]!;
    const kind = code[0];
    if (kind === "R" || kind === "C") {
      const _oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (newPath) map.set(newPath, "modified");
    } else {
      const filePath = tokens[i++];
      if (!filePath) continue;
      if (kind === "A") map.set(filePath, "added");
      else if (kind === "D") map.set(filePath, "deleted");
      else map.set(filePath, "modified");
    }
  }
  return map;
}

function parseNumstatZ(
  raw: string,
): Array<{ path: string; additions: number; deletions: number }> {
  const results: Array<{ path: string; additions: number; deletions: number }> = [];
  const tokens = raw.split("\0");
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    if (!token) continue;
    const parts = token.split("\t");
    if (parts.length < 3) continue;
    const additions = parts[0] === "-" ? 0 : Number.parseInt(parts[0] ?? "0", 10) || 0;
    const deletions = parts[1] === "-" ? 0 : Number.parseInt(parts[1] ?? "0", 10) || 0;
    let filePath = parts.slice(2).join("\t");
    if (filePath === "") {
      // With -M -z, renames leave the 3rd field empty and put old\0new\0 in next two tokens
      const _oldPath = tokens[i++] ?? "";
      const newPath = tokens[i++] ?? "";
      filePath = newPath;
    }
    if (filePath) {
      results.push({ path: filePath, additions, deletions });
    }
  }
  return results;
}
