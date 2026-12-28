#!/usr/bin/env bun
/**
 * Deterministic codemod that migrates `@hyperframes/<pkg>` package names,
 * dependencies, imports, exports, and tsconfig paths to `@cut/<pkg>` across
 * `/packages/*`, while strictly preserving runtime DOM attributes
 * (`data-hyperframes-*`, `data-hf-*`), global hooks (`window.__hf`), and
 * `hyperframes.json` composition contract filenames.
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const PACKAGES_DIR = join(REPO_ROOT, "packages");

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".css",
  ".json",
  ".md",
  ".html",
  ".txt",
]);

const SKIP_DIRS = new Set(["node_modules", "dist", ".git", ".thumbnails", ".cut-cache"]);

const DROPPED_PACKAGES = new Set([
  "@hyperframes/aws-lambda",
  "@hyperframes/gcp-cloud-run",
  "@hyperframes/cli",
  "@hyperframes/inspector",
  "@hyperframes/sdk-playground",
]);

let filesScanned = 0;
let filesChanged = 0;

function rewritePackageJson(filePath: string): void {
  const raw = readFileSync(filePath, "utf8");
  const pkg = JSON.parse(raw) as Record<string, unknown>;
  let mutated = false;

  if (typeof pkg.name === "string" && pkg.name.startsWith("@hyperframes/")) {
    pkg.name = pkg.name.replace(/^@hyperframes\//, "@cut/");
    mutated = true;
  }

  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = pkg[field];
    if (!deps || typeof deps !== "object" || Array.isArray(deps)) continue;
    const next: Record<string, unknown> = {};
    let fieldMutated = false;
    for (const [k, v] of Object.entries(deps as Record<string, unknown>)) {
      if (DROPPED_PACKAGES.has(k)) {
        fieldMutated = true;
        continue;
      }
      if (k.startsWith("@hyperframes/")) {
        next[k.replace(/^@hyperframes\//, "@cut/")] = v;
        fieldMutated = true;
      } else {
        next[k] = v;
      }
    }
    if (fieldMutated) {
      pkg[field] = next;
      mutated = true;
    }
  }

  if (pkg.scripts && typeof pkg.scripts === "object" && !Array.isArray(pkg.scripts)) {
    const scripts = pkg.scripts as Record<string, string>;
    for (const [k, v] of Object.entries(scripts)) {
      if (typeof v === "string" && v.includes("@hyperframes/")) {
        scripts[k] = v.replaceAll("@hyperframes/", "@cut/");
        mutated = true;
      }
    }
  }

  if (mutated) {
    writeFileSync(filePath, JSON.stringify(pkg, null, 2) + "\n", "utf8");
    filesChanged++;
  }
}

function rewriteTextFile(filePath: string): void {
  const raw = readFileSync(filePath, "utf8");
  if (!raw.includes("@hyperframes/")) return;

  // Rewrite all `@hyperframes/<pkg>` module specifiers, JSDoc imports, CSS @imports,
  // tsconfig paths, and comments referring to the internal workspace packages.
  // Runtime HTML contracts (`data-hyperframes-*`, `data-hf-*`, `window.__hf`,
  // `hyperframes.json`, `hyperframes:block`) do not contain `@hyperframes/` and are
  // therefore 100% preserved.
  const updated = raw.replace(/@hyperframes\//g, "@cut/");
  if (updated !== raw) {
    writeFileSync(filePath, updated, "utf8");
    filesChanged++;
  }
}

function walk(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!entry.isFile()) continue;
    filesScanned++;
    if (entry.name === "package.json") {
      rewritePackageJson(full);
      continue;
    }
    const ext = extname(entry.name).toLowerCase();
    if (TEXT_EXTENSIONS.has(ext)) {
      rewriteTextFile(full);
    }
  }
}

walk(PACKAGES_DIR);
console.log(
  JSON.stringify({
    event: "internalize_codemod_complete",
    filesScanned,
    filesChanged,
  }),
);
