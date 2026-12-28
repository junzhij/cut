import type { SkillLintIssue, SkillLintReport } from "@cut/shared";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml, YAMLParseError } from "yaml";

export const SKILL_NAME_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const REQUIRED_FRONTMATTER_KEYS = new Set(["name", "description"]);
const OPTIONAL_FRONTMATTER_KEYS = new Set(["license", "allowed-tools", "metadata"]);
const KNOWN_FRONTMATTER_KEYS = new Set([
  ...REQUIRED_FRONTMATTER_KEYS,
  ...OPTIONAL_FRONTMATTER_KEYS,
]);

const DANGEROUS_INLINE_PATTERNS: ReadonlyArray<{ pattern: RegExp; message: string }> = [
  {
    pattern: /`[^`\n]*![^`\n]*`/,
    message:
      'Inline backtick contains `!` — skill loaders interpret this as bash history expansion. Rephrase without `!` inside inline backticks or use a fenced code block.',
  },
  {
    pattern: /`[^`\n]*>\w[^`\n]*`/,
    message:
      'Inline backtick contains `>` followed by a word character — skill loaders may interpret this as shell output redirection. Rephrase (e.g., "150ms+" instead of ">150ms") or use a fenced code block.',
  },
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeLabel(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "list";
  return typeof value;
}

/**
 * Strip fenced code blocks while preserving exact 1-based line numbers so
 * inline backtick checks only inspect prose and inline code spans.
 */
function stripFencedCodeBlocks(content: string): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let inFence = false;
  let fenceChar = "";
  return lines
    .map((line) => {
      const fenceMatch = /^ {0,3}(```+|~~~+)/.exec(line);
      if (fenceMatch) {
        const marker = fenceMatch[1]![0]!;
        if (!inFence) {
          inFence = true;
          fenceChar = marker;
        } else if (marker === fenceChar) {
          inFence = false;
          fenceChar = "";
        }
        return "";
      }
      return inFence ? "" : line;
    })
    .join("\n");
}

export interface ParsedSkillLintResult extends SkillLintReport {
  frontmatter: Record<string, unknown>;
}

/**
 * Validate a `SKILL.md` document for YAML frontmatter conformance and
 * Claude Code / Codex inline-backtick shell traps (`!` and `>word`).
 */
export function lintSkillMarkdown(content: string): ParsedSkillLintResult {
  const normalized = content.replace(/\r\n/g, "\n");
  const issues: SkillLintIssue[] = [];
  let frontmatter: Record<string, unknown> = {};

  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (!fmMatch) {
    issues.push({
      line: 1,
      severity: "error",
      message: "Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.",
    });
  } else {
    const rawYaml = fmMatch[1] ?? "";
    let parsed: unknown;
    let parseFailed = false;
    try {
      parsed = parseYaml(rawYaml);
    } catch (err) {
      parseFailed = true;
      const msg = err instanceof YAMLParseError ? err.message : String(err);
      issues.push({
        line: 1,
        severity: "error",
        message: `Malformed YAML frontmatter: ${msg}`,
      });
    }

    if (!parseFailed) {
      if (!isPlainObject(parsed)) {
        issues.push({
          line: 1,
          severity: "error",
          message: `Frontmatter must be a YAML mapping at the top level (got ${typeLabel(parsed)}).`,
        });
      } else {
        frontmatter = parsed;

        // Required keys
        for (const reqKey of REQUIRED_FRONTMATTER_KEYS) {
          if (!(reqKey in parsed)) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Missing required frontmatter key "${reqKey}".`,
            });
          }
        }

        // Reject unsupported keys
        for (const key of Object.keys(parsed)) {
          if (!KNOWN_FRONTMATTER_KEYS.has(key)) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Unsupported frontmatter key "${key}". Allowed keys: name, description, license, allowed-tools, metadata.`,
            });
          }
        }

        // Validate `name`
        if ("name" in parsed) {
          if (typeof parsed.name !== "string" || parsed.name.trim().length === 0) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Frontmatter "name" must be a non-empty string (got ${typeLabel(parsed.name)}).`,
            });
          } else if (!SKILL_NAME_REGEX.test(parsed.name.trim())) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Frontmatter "name" ("${parsed.name}") must be lowercase kebab-case matching ^[a-z0-9]+(?:-[a-z0-9]+)*$.`,
            });
          }
        }

        // Validate `description`
        if ("description" in parsed) {
          if (typeof parsed.description !== "string" || parsed.description.trim().length === 0) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Frontmatter "description" must be a non-empty string (got ${typeLabel(parsed.description)}).`,
            });
          }
        }

        // Validate optional `license`
        if ("license" in parsed && typeof parsed.license !== "string") {
          issues.push({
            line: 1,
            severity: "error",
            message: `Frontmatter "license" must be a string (got ${typeLabel(parsed.license)}).`,
          });
        }

        // Validate optional `allowed-tools`
        if ("allowed-tools" in parsed) {
          const val = parsed["allowed-tools"];
          const ok =
            typeof val === "string" ||
            (Array.isArray(val) && val.every((item) => typeof item === "string"));
          if (!ok) {
            issues.push({
              line: 1,
              severity: "error",
              message: `Frontmatter "allowed-tools" must be a string or a list of strings.`,
            });
          }
        }

        // Validate optional `metadata`
        if ("metadata" in parsed && !isPlainObject(parsed.metadata)) {
          issues.push({
            line: 1,
            severity: "error",
            message: `Frontmatter "metadata" must be a mapping/object (got ${typeLabel(parsed.metadata)}).`,
          });
        }
      }
    }
  }

  // Scan prose & inline backticks (outside fenced code blocks) for shell traps
  const stripped = stripFencedCodeBlocks(normalized);
  const lines = stripped.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (!line.includes("`")) continue;
    for (const rule of DANGEROUS_INLINE_PATTERNS) {
      if (rule.pattern.test(line)) {
        issues.push({
          line: i + 1,
          severity: "error",
          message: rule.message,
        });
      }
    }
  }

  // Soft warning if body after frontmatter is empty
  const body = fmMatch ? normalized.slice(fmMatch[0].length).trim() : normalized.trim();
  if (body.length === 0) {
    issues.push({
      line: fmMatch ? fmMatch[0].split("\n").length : 1,
      severity: "warning",
      message: "SKILL.md body is empty. Add concise procedure instructions for the agent.",
    });
  }

  return {
    valid: issues.every((issue) => issue.severity !== "error"),
    issues,
    frontmatter,
  };
}

export interface AllSkillsLintEntry {
  name: string;
  filePath: string;
  report: SkillLintReport;
}

/**
 * Lint every skill directory under `skillsDir` containing `SKILL.md` (or `skill.md`).
 */
export function lintAllSkills(skillsDir: string): {
  valid: boolean;
  results: AllSkillsLintEntry[];
} {
  if (!existsSync(skillsDir)) {
    return { valid: true, results: [] };
  }
  const results: AllSkillsLintEntry[] = [];
  for (const entry of readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const skillDir = join(skillsDir, entry.name);
    const mdPath = existsSync(join(skillDir, "SKILL.md"))
      ? join(skillDir, "SKILL.md")
      : existsSync(join(skillDir, "skill.md"))
        ? join(skillDir, "skill.md")
        : null;
    if (!mdPath) continue;
    const content = readFileSync(mdPath, "utf8");
    const { valid, issues } = lintSkillMarkdown(content);
    results.push({
      name: entry.name,
      filePath: mdPath,
      report: { valid, issues },
    });
  }
  results.sort((a, b) => a.name.localeCompare(b.name));
  return {
    valid: results.every((r) => r.report.valid),
    results,
  };
}
