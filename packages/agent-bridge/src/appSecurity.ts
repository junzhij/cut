import { getSessionScope, type ChatSession } from "@cut/shared";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

/**
 * Matches direct or wildcarded references to Cut's host credential & database files
 * (`auth.token`, `settings.key`, `cut.db*`), regardless of surrounding shell metacharacters
 * (`;`, `|`, `&`, `(`, `)`, `<`, `>`, quotes, whitespace, or path separators).
 */
const PROTECTED_CUT_HOST_FILE_RE =
  /(?:^|[^a-z0-9_-])(?:auth(?:\.token|\.[*?a-z0-9[\]]+|\*[a-z0-9._-]*)|\*\.token|settings(?:\.key|\.[*?a-z0-9[\]]+|\*[a-z0-9._-]*)|\*\.key|cut(?:\.db(?:-(?:wal|shm|journal)|[*?a-z0-9_-]*)?|\.d[?*\w[\]]+))(?:$|[^a-z0-9_-])/i;

/**
 * Matches shell access to `~/.cut` / `$HOME/.cut` outside `~/.cut/app-agent`.
 */
const SHELL_CUT_HOME_OUTSIDE_APP_AGENT_RE =
  /(?:~|\$HOME|\$\{HOME\})\/\.cut(?:\/(?!app-agent(?:\/|$|\s|["'`;|&><)]))|(?:$|[\s"'`;|&><)]))/i;

/**
 * Matches shell parent-directory traversal (`..`) from inside `~/.cut/app-agent/`
 * which lands directly in `~/.cut/` where host credentials & SQLite DB live.
 */
const APP_SCOPE_SHELL_PARENT_TRAVERSAL_RE =
  /(?:^|[\s"'`(=<>|;&])\.\.(?:\/|\\|$|[\s"'`);|&><])/i;

/**
 * Matches dynamic decode/eval one-liners paired with `.cut` or credential keywords.
 */
const SHELL_OBFUSCATED_SECRET_PROBE_RE =
  /\b(?:base64\s+(?:-d|--decode)|xxd\s+-r|openssl\s+enc|eval\b|python3?\s+-c|node\s+-e|bun\s+-e)\b/i;

const NATIVE_FILE_WRITE_TOOL_RE =
  /^(?:write|edit|multiedit|notebookedit|write_file|edit_file|create_file|replace_in_file|apply_patch|filechange|delete_file|remove_file|rename_file|move_file|item\/filechange\/requestapproval)$/i;

const NATIVE_FILE_READ_OR_SEARCH_TOOL_RE =
  /^(?:read|read_file|view_file|glob|grep|grep_search|find_by_name|ls|list_dir|list_directory)$/i;

const PROTECTED_BASENAMES = new Set([
  "auth.token",
  "settings.key",
  "cut.db",
  "cut.db-wal",
  "cut.db-shm",
  "cut.db-journal",
]);

export interface ToolBoundaryCheckInput {
  session: Pick<ChatSession, "scope" | "projectId">;
  workspaceDir: string;
  toolName: string;
  args?: Record<string, unknown>;
  filePath?: string;
  command?: string;
}

export type ToolBoundaryDecision =
  | { allowed: true }
  | { allowed: false; code: "PROTECTED_CUT_SECRET" | "APP_SCOPE_OUTSIDE_SANDBOX"; reason: string };

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  const home = homedir();
  if (trimmed === "~" || trimmed === "$HOME" || trimmed === "${HOME}") {
    return home;
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return join(home, trimmed.slice(2));
  }
  if (trimmed.startsWith("$HOME/") || trimmed.startsWith("$HOME\\")) {
    return join(home, trimmed.slice(6));
  }
  if (trimmed.startsWith("${HOME}/") || trimmed.startsWith("${HOME}\\")) {
    return join(home, trimmed.slice(8));
  }
  return trimmed;
}

/**
 * Resolves a target path relative to `baseDir`, expanding `~` / `$HOME` AND resolving
 * symlinks on the deepest existing ancestor so symlinked subdirectories cannot escape `baseDir`.
 */
export function resolveRealPathSafe(candidatePath: string, baseDir?: string): string {
  const expanded = expandHomePath(candidatePath);
  const abs =
    baseDir && !isAbsolute(expanded)
      ? resolve(expandHomePath(baseDir), expanded)
      : resolve(expanded);

  const tailSegments: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tailSegments.unshift(basename(cursor));
    cursor = parent;
  }

  let realCursor = cursor;
  if (existsSync(cursor)) {
    try {
      realCursor = realpathSync(cursor);
    } catch {
      realCursor = cursor;
    }
  }

  return tailSegments.length > 0 ? join(realCursor, ...tailSegments) : realCursor;
}

function extractPatchFilePaths(patchText: string): string[] {
  const paths: string[] = [];
  const lines = patchText.split(/\r?\n/);
  for (const line of lines) {
    const codexHdr = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+)$/.exec(line.trim());
    if (codexHdr?.[1]?.trim()) {
      paths.push(codexHdr[1].trim());
      continue;
    }
    const moveHdr = /^\*\*\*\s+Move\s+to:\s*(.+)$/.exec(line.trim());
    if (moveHdr?.[1]?.trim()) {
      paths.push(moveHdr[1].trim());
      continue;
    }
    const diffHdr = /^(?:\+\+\+|---)\s+(?:[ab]\/)?([^\t\r\n]+)$/.exec(line.trim());
    if (diffHdr?.[1]) {
      const p = diffHdr[1].trim();
      if (p && p !== "/dev/null") {
        paths.push(p);
      }
    }
  }
  return paths;
}

function extractCandidateFilePaths(
  args: Record<string, unknown> | undefined,
  explicitPath?: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (val: unknown) => {
    if (typeof val !== "string") return;
    const t = val.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };

  push(explicitPath);
  if (!args) return out;

  const scalarKeys = [
    "file_path",
    "filePath",
    "path",
    "Path",
    "target",
    "target_file",
    "TargetFile",
    "notebook_path",
    "destination",
    "to",
    "from",
    "source",
    "directory",
    "dir",
    "cwd",
    "SearchPath",
    "DirectoryPath",
  ];
  for (const key of scalarKeys) {
    push(args[key]);
  }

  for (const listKey of ["paths", "files", "edits", "locations", "changes"]) {
    const collection = args[listKey];
    if (Array.isArray(collection)) {
      for (const item of collection) {
        if (typeof item === "string") {
          push(item);
        } else if (isRecord(item)) {
          for (const k of ["path", "file_path", "filePath", "target", "new_path", "old_path"]) {
            push(item[k]);
          }
        }
      }
    } else if (isRecord(collection)) {
      for (const k of Object.keys(collection)) {
        push(k);
      }
    }
  }

  for (const patchKey of ["patch", "diff", "input", "rawInput"]) {
    const patchVal = args[patchKey];
    if (typeof patchVal === "string" && patchVal.includes("***") || (typeof patchVal === "string" && (patchVal.includes("+++ ") || patchVal.includes("--- ")))) {
      for (const p of extractPatchFilePaths(patchVal)) {
        push(p);
      }
    }
  }

  return out;
}

export function isProtectedCutHostPathOrCommand(text: string | undefined | null): boolean {
  if (!text || !text.trim()) return false;
  if (PROTECTED_CUT_HOST_FILE_RE.test(text)) return true;
  if (SHELL_CUT_HOME_OUTSIDE_APP_AGENT_RE.test(text)) return true;
  return false;
}

export function isPathContainedInDir(candidatePath: string, baseDir: string): boolean {
  const resolvedBase = resolveRealPathSafe(baseDir);
  const resolvedTarget = resolveRealPathSafe(candidatePath, resolvedBase);
  return resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + sep);
}

function getProtectedCutHostDirs(realWorkspaceDir: string, scope: "app" | "project"): string[] {
  const dirs = new Set<string>();
  dirs.add(resolveRealPathSafe(join(homedir(), ".cut")));
  if (scope === "app" && basename(realWorkspaceDir) === "app-agent") {
    dirs.add(dirname(realWorkspaceDir));
  }
  return Array.from(dirs);
}

function touchesProtectedCutHostLocation(
  candidatePath: string,
  realWorkspaceDir: string,
  scope: "app" | "project",
): boolean {
  const resolvedTarget = resolveRealPathSafe(candidatePath, realWorkspaceDir);
  const baseName = basename(resolvedTarget).toLowerCase();
  if (PROTECTED_BASENAMES.has(baseName)) {
    return true;
  }

  const hostDirs = getProtectedCutHostDirs(realWorkspaceDir, scope);
  for (const hostDir of hostDirs) {
    // Exact host directory itself (e.g. `..` from `app-agent` or `~/.cut`) exposes auth.token & settings.key to Grep/LS/Glob
    if (resolvedTarget === hostDir) {
      return true;
    }
    const mcpConfigsDir = join(hostDir, "mcp-configs");
    if (resolvedTarget === mcpConfigsDir || resolvedTarget.startsWith(mcpConfigsDir + sep)) {
      return true;
    }
  }
  return false;
}

export function sanitizeSpawnEnv(
  env?: Record<string, string | null | undefined>,
): Record<string, string> {
  if (!env) return {};
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") {
      clean[k] = v;
    }
  }
  return clean;
}

export function evaluateAgentToolBoundary(input: ToolBoundaryCheckInput): ToolBoundaryDecision {
  const { session, workspaceDir, toolName, args, filePath, command } = input;
  const scope = getSessionScope(session);
  const realWorkspaceDir = resolveRealPathSafe(workspaceDir);
  const candidatePaths = extractCandidateFilePaths(args, filePath);
  const cmdText =
    command ??
    (typeof args?.command === "string"
      ? args.command
      : typeof args?.CommandLine === "string"
        ? args.CommandLine
        : typeof args?.cmd === "string"
          ? args.cmd
          : undefined);

  // 1. Unconditional guardrail: NEVER allow reading, searching, listing, or mutating Cut host credentials or SQLite DB
  for (const p of candidatePaths) {
    if (
      isProtectedCutHostPathOrCommand(p) ||
      touchesProtectedCutHostLocation(p, realWorkspaceDir, scope)
    ) {
      return {
        allowed: false,
        code: "PROTECTED_CUT_SECRET",
        reason:
          "Access to Cut host credential and database files (auth.token, settings.key, cut.db*, ~/.cut host root) is strictly prohibited.",
      };
    }
  }

  if (cmdText) {
    if (isProtectedCutHostPathOrCommand(cmdText)) {
      return {
        allowed: false,
        code: "PROTECTED_CUT_SECRET",
        reason:
          "Shell access to Cut host credential and database files (auth.token, settings.key, cut.db*) is strictly prohibited.",
      };
    }
    if (scope === "app") {
      const hostDirs = getProtectedCutHostDirs(realWorkspaceDir, "app");
      const mentionsHostDirDirectly = hostDirs.some((hd) => {
        const idx = cmdText.indexOf(hd);
        if (idx === -1) return false;
        const after = cmdText.slice(idx + hd.length);
        return !after.startsWith(`${sep}app-agent`);
      });
      if (
        mentionsHostDirDirectly ||
        (basename(realWorkspaceDir) === "app-agent" &&
          APP_SCOPE_SHELL_PARENT_TRAVERSAL_RE.test(cmdText)) ||
        SHELL_OBFUSCATED_SECRET_PROBE_RE.test(cmdText)
      ) {
        return {
          allowed: false,
          code: "PROTECTED_CUT_SECRET",
          reason:
            "Shell escape or obfuscated probe outside ~/.cut/app-agent/ into Cut host state is strictly prohibited. Use cut_app MCP tools instead.",
        };
      }
    }
  }

  // 2. App-scope sandbox containment: native file writes cannot escape ~/.cut/app-agent/
  if (scope === "app") {
    const cleanTool = toolName.trim();
    const isMcpCall =
      /^mcp__cut_app__/i.test(cleanTool) ||
      /^cut_app[:/.]/i.test(cleanTool) ||
      (/^call_mcp_tool$/i.test(cleanTool) &&
        typeof (args?.ServerName ?? args?.serverName) === "string");

    if (!isMcpCall && NATIVE_FILE_WRITE_TOOL_RE.test(cleanTool)) {
      if (candidatePaths.length === 0) {
        return {
          allowed: false,
          code: "APP_SCOPE_OUTSIDE_SANDBOX",
          reason:
            "Application Producer Agent runs in isolated ~/.cut/app-agent/ and requires an explicit sandbox-relative target path for file writes.",
        };
      }
      for (const p of candidatePaths) {
        if (!isPathContainedInDir(p, realWorkspaceDir)) {
          return {
            allowed: false,
            code: "APP_SCOPE_OUTSIDE_SANDBOX",
            reason:
              "Application Producer Agent runs in isolated ~/.cut/app-agent/ and cannot directly write files outside its sandbox. Use cut_app MCP tools (library_batch_organize, brand_upsert_kit, project_manage, project_references, project_brand, project_script) or delegate canvas authoring via project_dispatch_task.",
          };
        }
      }
    }

    // Also ensure native directory/search tools with default empty path don't sneak outside when explicit path IS passed
    if (!isMcpCall && NATIVE_FILE_READ_OR_SEARCH_TOOL_RE.test(cleanTool)) {
      for (const p of candidatePaths) {
        if (touchesProtectedCutHostLocation(p, realWorkspaceDir, "app")) {
          return {
            allowed: false,
            code: "PROTECTED_CUT_SECRET",
            reason:
              "Application Producer Agent cannot read or search Cut's protected host directory.",
          };
        }
      }
    }
  }

  return { allowed: true };
}
