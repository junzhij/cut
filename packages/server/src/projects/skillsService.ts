import type {
  SkillDetail,
  SkillInfo,
  SkillLintIssue,
  SkillReferenceFile,
  UpsertSkillRequest,
} from "@cut/shared";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { lintAllSkills, lintSkillMarkdown, SKILL_NAME_REGEX } from "./skillLinter.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

/** Bundled core skills protected against accidental deletion unless `force: true`. */
export const SYSTEM_SKILL_NAMES: ReadonlySet<string> = new Set([
  "skill-creator",
  "hyperframes",
  "media-use",
  "hyperframes-registry",
  "reverse-any-video",
  "style-sampling",
  "figma",
  "remotion-to-hyperframes",
  "slideshow",
  "agent-wrapped",
  "hyperframes-cli",
  "hyperframes-docs",
]);

export class SkillInvalidNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillInvalidNameError";
  }
}

export class SkillValidationError extends Error {
  constructor(
    message: string,
    public readonly issues: SkillLintIssue[],
  ) {
    super(message);
    this.name = "SkillValidationError";
  }
}

export class SkillProtectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillProtectedError";
  }
}

export function resolveWorkspaceSkillsDir(overrideDir?: string): string {
  if (overrideDir) return resolve(overrideDir);
  if (process.env.CUT_SKILLS_DIR) return resolve(process.env.CUT_SKILLS_DIR);
  const repoSkills = resolve(__dirname, "..", "..", "..", "..", ".agents", "skills");
  if (existsSync(repoSkills)) return repoSkills;
  return "/mnt/data/home/junzhi/cut/.agents/skills";
}

function writeFileAtomically(targetPath: string, content: string): void {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tempPath, content, "utf8");
    renameSync(tempPath, targetPath);
  } finally {
    if (existsSync(tempPath)) {
      rmSync(tempPath, { force: true });
    }
  }
}

function assertValidSkillName(name: string): string {
  const clean = name.trim();
  if (!SKILL_NAME_REGEX.test(clean)) {
    throw new SkillInvalidNameError(
      `Invalid skill name "${name}". Must be lowercase kebab-case matching ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
    );
  }
  return clean;
}

function normalizeReferencePath(rawPath: string): string {
  const clean = rawPath.replace(/\\/g, "/").replace(/^\/+/, "").trim();
  if (!clean || clean.includes("\0")) {
    throw new SkillInvalidNameError(`Invalid reference path "${rawPath}"`);
  }
  const withoutPrefix = clean.startsWith("references/") ? clean.slice("references/".length) : clean;
  if (!withoutPrefix || withoutPrefix.includes("..") || withoutPrefix.startsWith("/")) {
    throw new SkillInvalidNameError(`Reference path escapes references/ directory: "${rawPath}"`);
  }
  const segments = withoutPrefix.split("/");
  if (segments.some((s) => !s || s === "." || s === "..")) {
    throw new SkillInvalidNameError(`Invalid reference path segment in "${rawPath}"`);
  }
  return withoutPrefix;
}

function listReferenceFiles(skillDir: string): SkillReferenceFile[] {
  const refsRoot = join(skillDir, "references");
  if (!existsSync(refsRoot)) return [];
  const results: SkillReferenceFile[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.(?:md|txt|json)$/i.test(entry.name)) {
        try {
          const rel = relative(refsRoot, full).split(sep).join("/");
          results.push({
            path: rel,
            content: readFileSync(full, "utf8"),
          });
        } catch {
          // skip unreadable reference
        }
      }
    }
  };

  walk(refsRoot, 0);
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

function findSkillMdPath(skillDir: string): string | null {
  const upper = join(skillDir, "SKILL.md");
  if (existsSync(upper)) return upper;
  const lower = join(skillDir, "skill.md");
  if (existsSync(lower)) return lower;
  return null;
}

export class SkillsService {
  readonly skillsDir: string;

  constructor(skillsDir?: string) {
    this.skillsDir = resolveWorkspaceSkillsDir(skillsDir);
  }

  private resolveContainedSkillDir(name: string): { cleanName: string; skillDir: string } {
    const cleanName = assertValidSkillName(name);
    mkdirSync(this.skillsDir, { recursive: true });
    const rootReal = realpathSync(this.skillsDir);
    const skillDir = resolve(rootReal, cleanName);
    if (!skillDir.startsWith(rootReal + sep)) {
      throw new SkillInvalidNameError(`Skill path escapes skills directory: "${name}"`);
    }
    return { cleanName, skillDir };
  }

  listSkills(): SkillInfo[] {
    if (!existsSync(this.skillsDir)) return [];
    let entries;
    try {
      entries = readdirSync(this.skillsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const skills: SkillInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillDir = join(this.skillsDir, entry.name);
      const targetMd = findSkillMdPath(skillDir);
      if (!targetMd) continue;
      try {
        const content = readFileSync(targetMd, "utf8");
        const lint = lintSkillMarkdown(content);
        const fmName = typeof lint.frontmatter.name === "string" ? lint.frontmatter.name.trim() : "";
        const fmDesc =
          typeof lint.frontmatter.description === "string" ? lint.frontmatter.description.trim() : "";
        const refsDir = join(skillDir, "references");
        const hasReferences =
          existsSync(refsDir) &&
          (() => {
            try {
              return readdirSync(refsDir).some((f) => !f.startsWith("."));
            } catch {
              return false;
            }
          })();
        const updatedAt = Math.round(statSync(targetMd).mtimeMs);
        const name = fmName || entry.name;
        skills.push({
          name,
          description: fmDesc,
          path: skillDir,
          hasReferences,
          lintValid: lint.valid,
          updatedAt,
          isSystem: SYSTEM_SKILL_NAMES.has(entry.name) || SYSTEM_SKILL_NAMES.has(name),
        });
      } catch {
        // skip unreadable skill
      }
    }
    return skills.sort((a, b) => a.name.localeCompare(b.name));
  }

  getSkillDetail(name: string): SkillDetail | null {
    const { cleanName, skillDir } = this.resolveContainedSkillDir(name);
    if (!existsSync(skillDir)) return null;
    const mdPath = findSkillMdPath(skillDir);
    if (!mdPath) return null;

    const content = readFileSync(mdPath, "utf8");
    const parsed = lintSkillMarkdown(content);
    const references = listReferenceFiles(skillDir);
    const updatedAt = Math.round(statSync(mdPath).mtimeMs);
    const fmName =
      typeof parsed.frontmatter.name === "string" ? parsed.frontmatter.name.trim() : cleanName;
    const fmDesc =
      typeof parsed.frontmatter.description === "string"
        ? parsed.frontmatter.description.trim()
        : "";

    return {
      name: fmName || cleanName,
      description: fmDesc,
      path: skillDir,
      hasReferences: references.length > 0,
      lintValid: parsed.valid,
      updatedAt,
      isSystem: SYSTEM_SKILL_NAMES.has(cleanName) || SYSTEM_SKILL_NAMES.has(fmName),
      content,
      frontmatter: parsed.frontmatter,
      references,
      lint: {
        valid: parsed.valid,
        issues: parsed.issues,
      },
    };
  }

  upsertSkill(name: string, input: UpsertSkillRequest): SkillDetail {
    const { cleanName, skillDir } = this.resolveContainedSkillDir(name);
    if (typeof input.content !== "string" || !input.content.trim()) {
      throw new SkillValidationError("SKILL.md content must be non-empty.", [
        { line: 1, severity: "error", message: "SKILL.md content must be non-empty." },
      ]);
    }

    const parsed = lintSkillMarkdown(input.content);
    const issues = [...parsed.issues];
    const fmName = typeof parsed.frontmatter.name === "string" ? parsed.frontmatter.name.trim() : "";
    if (fmName && fmName !== cleanName) {
      issues.push({
        line: 1,
        severity: "error",
        message: `Frontmatter name "${fmName}" does not match target skill directory "${cleanName}".`,
      });
    }

    const hasErrors = issues.some((i) => i.severity === "error");
    if (hasErrors) {
      throw new SkillValidationError(
        `SKILL.md failed validation (${issues.filter((i) => i.severity === "error").length} error(s)).`,
        issues,
      );
    }

    // Pre-validate every reference path and ensure no symlink escape BEFORE writing any file
    const validatedRefs: Array<{ rel: string; content: string }> = [];
    if (Array.isArray(input.references)) {
      const refsRoot = resolve(skillDir, "references");
      for (const ref of input.references) {
        if (!ref || typeof ref.path !== "string" || typeof ref.content !== "string") {
          throw new SkillInvalidNameError("Each reference must include string path and content.");
        }
        const rel = normalizeReferencePath(ref.path);
        const absRef = resolve(refsRoot, rel);
        if (!absRef.startsWith(refsRoot + sep)) {
          throw new SkillInvalidNameError(`Reference path escapes references/: "${ref.path}"`);
        }
        // Check any existing parent directories inside references/ against symlink escape
        if (existsSync(refsRoot)) {
          const refsReal = realpathSync(refsRoot);
          if (!refsReal.startsWith(realpathSync(this.skillsDir) + sep)) {
            throw new SkillInvalidNameError(`references/ symlink escapes skills directory.`);
          }
          let probe = dirname(absRef);
          while (probe.startsWith(refsRoot) && probe !== refsRoot) {
            if (existsSync(probe)) {
              const probeReal = realpathSync(probe);
              if (probeReal !== refsReal && !probeReal.startsWith(refsReal + sep)) {
                throw new SkillInvalidNameError(
                  `Reference directory symlink escapes references/: "${ref.path}"`,
                );
              }
              break;
            }
            probe = dirname(probe);
          }
        }
        validatedRefs.push({
          rel,
          content: ref.content.endsWith("\n") ? ref.content : `${ref.content}\n`,
        });
      }
    }

    mkdirSync(skillDir, { recursive: true });
    const skillMdPath = join(skillDir, "SKILL.md");
    const normalizedContent = input.content.endsWith("\n") ? input.content : `${input.content}\n`;
    writeFileAtomically(skillMdPath, normalizedContent);

    if (Array.isArray(input.references)) {
      const refsRoot = resolve(skillDir, "references");
      const desiredRelPaths = new Set<string>();
      for (const ref of validatedRefs) {
        desiredRelPaths.add(ref.rel);
        const absRef = resolve(refsRoot, ref.rel);
        writeFileAtomically(absRef, ref.content);
      }

      // Remove stale .md references that were deleted in the editor
      if (existsSync(refsRoot)) {
        for (const existing of listReferenceFiles(skillDir)) {
          if (!desiredRelPaths.has(existing.path)) {
            const absOld = resolve(refsRoot, existing.path);
            if (absOld.startsWith(refsRoot + sep)) {
              rmSync(absOld, { force: true });
            }
          }
        }
      }
    }

    const detail = this.getSkillDetail(cleanName);
    if (!detail) {
      throw new Error(`Failed to read back saved skill "${cleanName}"`);
    }
    return detail;
  }

  deleteSkill(name: string, options?: { force?: boolean }): boolean {
    const { cleanName, skillDir } = this.resolveContainedSkillDir(name);
    if (!existsSync(skillDir)) return false;
    if (SYSTEM_SKILL_NAMES.has(cleanName) && !options?.force) {
      throw new SkillProtectedError(
        `Core system skill "${cleanName}" is protected from deletion. Pass force=true to override.`,
      );
    }
    rmSync(skillDir, { recursive: true, force: true });
    return true;
  }

  lintAllSkills() {
    return lintAllSkills(this.skillsDir);
  }

  linkIntoProject(projectDir: string): boolean {
    if (!existsSync(this.skillsDir)) return false;
    const agentsDir = join(projectDir, ".agents");
    const targetLink = join(agentsDir, "skills");
    try {
      mkdirSync(agentsDir, { recursive: true });
    } catch {
      return false;
    }
    try {
      const stat = lstatSync(targetLink);
      if (stat.isSymbolicLink() || stat.isDirectory()) {
        try {
          const resolved = realpathSync(targetLink);
          if (existsSync(resolved)) return true;
        } catch {
          // broken symlink
        }
        return false;
      }
      return false;
    } catch {
      // Does not exist — create symlink
    }
    try {
      symlinkSync(this.skillsDir, targetLink, "dir");
      return true;
    } catch {
      return false;
    }
  }
}
