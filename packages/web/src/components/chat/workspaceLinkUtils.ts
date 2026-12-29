export interface WorkspaceLinkContext {
  projectDir?: string | null;
  filePaths: readonly string[];
}

export type ClassifiedWorkspaceLink =
  | { status: "external"; href: string }
  | { status: "app_route"; href: string }
  | { status: "reference"; referenceId: string }
  | {
      status: "project_file";
      relativePath: string;
      exists: boolean;
      line?: number;
      endLine?: number;
      col?: number;
    }
  | { status: "cache_media"; relativePath: string }
  | {
      status:
        | "blocked_protocol"
        | "blocked_outside_project"
        | "blocked_traversal"
        | "blocked_private";
      reason: string;
    };

const BLOCKED_PROTOCOLS = /^(?:javascript|vbscript|data|blob):/i;
const EXTERNAL_PROTOCOLS = /^(?:https?:|mailto:)/i;
const ALLOWED_CACHE_MEDIA_PREFIXES = [
  ".cut-cache/frames/",
  ".cut-cache/previews/",
  ".cut-cache/reference-frames/",
  ".cut-cache/annotations/",
];

const PRIVATE_SEGMENT_RE =
  /^(?:\.git|\.env(?:\..+)?|\.npmrc|\.yarnrc(?:\.yml)?|\.pypirc|\.netrc|_netrc|\.git-credentials|\.gitconfig|\.mcp\.json|\.ssh|\.aws|\.gnupg|\.docker|\.kube|\.azure|\.claude|\.codex|\.cursor|\.agents|\.gemini|\.hyperframes|node_modules)$/i;

const PRIVATE_EXT_RE = /\.(?:pem|key|p12|pfx|p8|ppk|jks|keystore|kdbx|tfstate)$/i;

function isPrivateProjectRelPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!norm) return true;
  if (ALLOWED_CACHE_MEDIA_PREFIXES.some((p) => norm.startsWith(p))) {
    return false;
  }
  const segments = norm.split("/");
  for (const seg of segments) {
    if (!seg) continue;
    if (PRIVATE_SEGMENT_RE.test(seg)) return true;
    if (PRIVATE_EXT_RE.test(seg)) return true;
    if (/^id_(?:rsa|dsa|ecdsa|ed25519)/i.test(seg)) return true;
  }
  if (segments.some((s) => s.startsWith("."))) {
    return !norm.startsWith(".media/");
  }
  return false;
}

function decodeSegmentsSafe(raw: string): string {
  return raw
    .split("/")
    .map((seg) => {
      try {
        return decodeURIComponent(seg);
      } catch {
        return seg;
      }
    })
    .join("/");
}

function normalizePosixPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+/g, "/");
}

function stripLocationSuffix(raw: string): {
  base: string;
  line?: number;
  endLine?: number;
  col?: number;
} {
  let base = raw;
  let line: number | undefined;
  let endLine: number | undefined;
  let col: number | undefined;

  // Match #L10 or #L10-L20 or #L10-20
  const hashMatch = /#L(\d+)(?:-L?(\d+))?$/i.exec(base);
  if (hashMatch) {
    line = Number(hashMatch[1]);
    if (hashMatch[2]) endLine = Number(hashMatch[2]);
    base = base.slice(0, hashMatch.index);
    return { base, line, endLine };
  }

  // Strip generic #fragment
  const hashIdx = base.indexOf("#");
  if (hashIdx >= 0) {
    base = base.slice(0, hashIdx);
  }

  // Match :line or :line:col or :line-endLine (guarding Windows drive letters like C:\foo)
  const colonMatch = /:(\d+)(?::(\d+)|-(\d+))?$/.exec(base);
  if (colonMatch && colonMatch.index > 1) {
    line = Number(colonMatch[1]);
    if (colonMatch[2]) col = Number(colonMatch[2]);
    if (colonMatch[3]) endLine = Number(colonMatch[3]);
    base = base.slice(0, colonMatch.index);
  }

  return { base, line, endLine, col };
}

function normalizeProjectDir(projectDir?: string | null): string | null {
  if (!projectDir || !projectDir.trim()) return null;
  let norm = normalizePosixPath(projectDir.trim()).replace(/\/+$/, "");
  // Strip leading slash on Windows drive paths like /C:/...
  if (/^\/[A-Za-z]:\//.test(norm)) {
    norm = norm.slice(1);
  }
  return norm;
}

function isWindowsAbsPath(p: string): boolean {
  return /^[A-Za-z]:\//.test(p);
}

export function classifyWorkspaceLink(
  rawHref: string,
  ctx: WorkspaceLinkContext,
): ClassifiedWorkspaceLink {
  const trimmed = rawHref.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) {
    return { status: "blocked_protocol", reason: "Invalid or control characters in URL" };
  }

  const unwrapped =
    trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1).trim() : trimmed;

  if (BLOCKED_PROTOCOLS.test(unwrapped) || unwrapped.startsWith("//")) {
    return { status: "blocked_protocol", reason: "Unsafe URL scheme" };
  }

  if (EXTERNAL_PROTOCOLS.test(unwrapped)) {
    return { status: "external", href: unwrapped };
  }

  if (unwrapped.startsWith("cut-ref://")) {
    const refId = unwrapped.slice("cut-ref://".length).split(/[?#]/)[0]?.trim() ?? "";
    if (refId) return { status: "reference", referenceId: refId };
    return { status: "blocked_protocol", reason: "Empty reference ID" };
  }

  if (unwrapped.startsWith("#")) {
    return { status: "app_route", href: unwrapped };
  }

  const normProjectDir = normalizeProjectDir(ctx.projectDir);
  const fileSet = new Set(ctx.filePaths);
  const { base: rawBase, line, endLine, col } = stripLocationSuffix(unwrapped);

  let relCandidate: string | null = null;

  // 1. file:// URLs (file:///mnt/... or file://localhost/... or file:///C:/...)
  if (/^file:\/\//i.test(rawBase)) {
    let rest = rawBase.replace(/^file:\/\//i, "");
    if (/^localhost\//i.test(rest)) {
      rest = rest.slice("localhost".length);
    } else if (!rest.startsWith("/")) {
      return { status: "blocked_outside_project", reason: "Remote file:// host is not allowed" };
    }
    let decoded = normalizePosixPath(decodeSegmentsSafe(rest));
    if (/^\/[A-Za-z]:\//.test(decoded)) {
      decoded = decoded.slice(1);
    }
    if (!normProjectDir) {
      return { status: "blocked_outside_project", reason: "Project root unknown" };
    }
    const prefix = `${normProjectDir}/`;
    if (!decoded.startsWith(prefix)) {
      return { status: "blocked_outside_project", reason: "Path is outside active project directory" };
    }
    relCandidate = decoded.slice(prefix.length);
  }
  // 2. App routes or absolute filesystem paths (/... or C:\...)
  else if (rawBase.startsWith("/") || isWindowsAbsPath(normalizePosixPath(rawBase))) {
    const decoded = normalizePosixPath(decodeSegmentsSafe(rawBase));
    if (decoded.startsWith("/api/cut/projects/") && decoded.includes("/media-stream/")) {
      const marker = "/media-stream/";
      const idx = decoded.indexOf(marker);
      relCandidate = decoded.slice(idx + marker.length).split("?")[0] ?? "";
    } else if (normProjectDir && decoded.startsWith(`${normProjectDir}/`)) {
      relCandidate = decoded.slice(normProjectDir.length + 1);
    } else if (decoded.startsWith("/api/") || decoded.startsWith("/docs/")) {
      return { status: "app_route", href: unwrapped };
    } else {
      return { status: "blocked_outside_project", reason: "Absolute path is outside active project" };
    }
  }
  // 3. Relative project path
  else {
    relCandidate = normalizePosixPath(decodeSegmentsSafe(rawBase)).replace(/^\.\//, "");
  }

  const cleanRel = relCandidate.replace(/^\/+/, "").split("?")[0] ?? "";
  if (!cleanRel) {
    return { status: "blocked_traversal", reason: "Empty relative path" };
  }
  if (cleanRel.split("/").some((seg) => seg === "..")) {
    return { status: "blocked_traversal", reason: "Path traversal segments are forbidden" };
  }

  if (ALLOWED_CACHE_MEDIA_PREFIXES.some((p) => cleanRel.startsWith(p))) {
    return { status: "cache_media", relativePath: cleanRel };
  }

  if (isPrivateProjectRelPath(cleanRel)) {
    return { status: "blocked_private", reason: "Private or secret file is blocked" };
  }

  return {
    status: "project_file",
    relativePath: cleanRel,
    exists: fileSet.has(cleanRel),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(col !== undefined ? { col } : {}),
  };
}

/**
 * Zero-false-positive inline code path matcher.
 * Never guesses by regex alone — strictly matches against live `filePaths`
 * (either exact relative path or unique extensioned basename).
 * Guarantees 0% FP on `0.5`, `v1.2`, `window.location`, `props.id`, `console.log`.
 */
export function resolveInlineCodeWorkspaceLink(
  codeText: string,
  ctx: WorkspaceLinkContext,
): Extract<ClassifiedWorkspaceLink, { status: "project_file" }> | null {
  const trimmed = codeText.trim();
  if (!trimmed || trimmed.length > 260 || /[\r\n]/.test(trimmed)) return null;
  if (ctx.filePaths.length === 0) return null;

  const { base, line, endLine, col } = stripLocationSuffix(trimmed);
  let candidate = normalizePosixPath(decodeSegmentsSafe(base)).replace(/^\.\//, "");

  const normProjectDir = normalizeProjectDir(ctx.projectDir);
  if (normProjectDir && candidate.startsWith(`${normProjectDir}/`)) {
    candidate = candidate.slice(normProjectDir.length + 1);
  }
  candidate = candidate.replace(/^\/+/, "");
  if (!candidate || candidate.includes("..") || isPrivateProjectRelPath(candidate)) {
    return null;
  }

  const fileSet = new Set(ctx.filePaths);
  if (fileSet.has(candidate)) {
    return {
      status: "project_file",
      relativePath: candidate,
      exists: true,
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      ...(col !== undefined ? { col } : {}),
    };
  }

  // Unique basename match ONLY when candidate has an explicit file extension and no slashes
  if (!candidate.includes("/") && /\.[a-z0-9]{1,8}$/i.test(candidate)) {
    const suffix = `/${candidate}`;
    const matches = ctx.filePaths.filter((p) => p === candidate || p.endsWith(suffix));
    if (matches.length === 1) {
      return {
        status: "project_file",
        relativePath: matches[0]!,
        exists: true,
        ...(line !== undefined ? { line } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
        ...(col !== undefined ? { col } : {}),
      };
    }
  }

  return null;
}

export function findNearestExistingParentDir(
  relPath: string,
  filePaths: readonly string[],
): string | null {
  const parts = relPath.replace(/\\/g, "/").split("/");
  parts.pop();
  while (parts.length > 0) {
    const dirPrefix = `${parts.join("/")}/`;
    if (filePaths.some((p) => p.startsWith(dirPrefix))) {
      return parts.join("/");
    }
    parts.pop();
  }
  return null;
}
