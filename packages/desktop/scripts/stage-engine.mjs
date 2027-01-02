#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(__dirname, "..");
const REPO_ROOT = resolve(DESKTOP_DIR, "..", "..");
const BUNDLE_DIR = join(DESKTOP_DIR, ".engine-bundle");

const PRUNED_EXACT_PACKAGES = new Set([
  "electron",
  "electron-builder",
  "electron-builder-squirrel-windows",
  "electron-publish",
  "electron-to-chromium",
  "electron-winstaller",
  "app-builder-lib",
  "app-builder-bin",
  "builder-util",
  "builder-util-runtime",
  "dmg-builder",
  "vitest",
  "typescript",
  "typescript-native",
  "bun-types",
  "tsup",
  "tsx",
  "esbuild",
  "happy-dom",
  "jsdom",
  "puppeteer",
  "aws-cdk-lib",
  "constructs",
  "onnxruntime-node",
  "ffprobe-static",
  "ffmpeg-static",
]);

const PRUNED_SCOPES = new Set([
  "@electron",
  "@vitest",
  "@typescript",
  "@playwright",
  "@esbuild",
  "@types",
  "@aws-cdk",
  "@sparticuz",
]);

const EXTRA_RUNTIME_DEV_PACKAGES = new Set([
  "gsap",
  "@fontsource/noto-sans-sc",
]);

function isPrunedPackageName(pkgName) {
  if (!pkgName) return false;
  if (PRUNED_EXACT_PACKAGES.has(pkgName)) return true;
  if (pkgName.startsWith("@")) {
    const scope = pkgName.split("/")[0];
    if (PRUNED_SCOPES.has(scope)) return true;
  }
  return false;
}

function parseBunStoreEntryName(entryName) {
  if (entryName.startsWith("@")) {
    const plusIdx = entryName.indexOf("+");
    const atIdx = entryName.indexOf("@", 1);
    if (plusIdx > 0 && atIdx > plusIdx) {
      const scope = entryName.slice(0, plusIdx);
      const name = entryName.slice(plusIdx + 1, atIdx);
      return `${scope}/${name}`;
    }
    return atIdx > 0 ? entryName.slice(0, atIdx) : entryName;
  }
  const atIdx = entryName.indexOf("@");
  return atIdx > 0 ? entryName.slice(0, atIdx) : entryName;
}

function resolveBunExecutable() {
  const explicit = process.env.CUT_STAGE_BUN_BIN?.trim() || process.env.CUT_BUN_PATH?.trim();
  if (explicit && existsSync(explicit)) {
    return explicit;
  }
  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(process.platform === "win32" ? ";" : ":")) {
    if (!dir) continue;
    const candidate = join(dir, process.platform === "win32" ? "bun.exe" : "bun");
    if (existsSync(candidate)) return candidate;
  }
  const home = process.env.HOME ?? "";
  const fallbacks = [
    join(home, ".bun", "bin", "bun"),
    join(home, ".local", "bin", "bun"),
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
  ];
  for (const candidate of fallbacks) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function copyTree(src, dest, options = {}) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    const target = readlinkSync(src);
    mkdirSync(dirname(dest), { recursive: true });
    symlinkSync(target, dest);
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    const entries = readdirSync(src);
    for (const entry of entries) {
      if (options.skipNames?.has(entry)) continue;
      const srcChild = join(src, entry);
      if (options.shouldSkip?.(srcChild, entry)) continue;
      copyTree(srcChild, join(dest, entry), options);
    }
    return;
  }
  if (stat.isFile()) {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    const mode = stat.mode & 0o777;
    if (mode & 0o111) {
      chmodSync(dest, mode);
    }
  }
}

function readPackageRuntimeAllowlist(pkgJsonPath) {
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  const allowed = new Set([
    ...Object.keys(pkgJson.dependencies ?? {}),
    ...Object.keys(pkgJson.optionalDependencies ?? {}),
    ...Object.keys(pkgJson.peerDependencies ?? {}),
  ]);
  for (const extra of EXTRA_RUNTIME_DEV_PACKAGES) {
    if (pkgJson.devDependencies?.[extra]) {
      allowed.add(extra);
    }
  }
  return allowed;
}

function computeReachableBunEntries(repoRoot, stagedPackages) {
  const bunDir = join(repoRoot, "node_modules", ".bun");
  const reachable = new Set();
  const queue = [];

  const enqueueTarget = (targetPath) => {
    if (!existsSync(targetPath)) return;
    let real;
    try {
      real = realpathSync(targetPath);
    } catch {
      return;
    }
    const rel = relative(bunDir, real);
    if (!rel || rel.startsWith("..") || rel.startsWith(sep)) return;
    const bunEntry = rel.split(sep)[0];
    if (!bunEntry) return;
    const pkgName = parseBunStoreEntryName(bunEntry);
    if (isPrunedPackageName(pkgName)) return;
    if (!reachable.has(bunEntry)) {
      reachable.add(bunEntry);
      queue.push(bunEntry);
    }
  };

  // Seed from root package.json dependencies
  const rootPkgPath = join(repoRoot, "package.json");
  if (existsSync(rootPkgPath)) {
    const rootAllowed = readPackageRuntimeAllowlist(rootPkgPath);
    const rootNm = join(repoRoot, "node_modules");
    for (const dep of rootAllowed) {
      if (isPrunedPackageName(dep)) continue;
      enqueueTarget(join(rootNm, ...dep.split("/")));
    }
  }

  // Seed from every staged workspace package
  for (const pkgName of stagedPackages) {
    const pkgDir = join(repoRoot, "packages", pkgName);
    const pkgJsonPath = join(pkgDir, "package.json");
    const allowed = readPackageRuntimeAllowlist(pkgJsonPath);
    const pkgNm = join(pkgDir, "node_modules");
    if (!existsSync(pkgNm)) continue;

    for (const entry of readdirSync(pkgNm)) {
      if (entry === ".bin" || entry === "@cut" || entry.startsWith(".vite")) continue;
      const srcEntry = join(pkgNm, entry);
      if (entry.startsWith("@")) {
        let st;
        try {
          st = lstatSync(srcEntry);
        } catch {
          continue;
        }
        if (!st.isDirectory()) continue;
        for (const sub of readdirSync(srcEntry)) {
          const fullName = `${entry}/${sub}`;
          if (!allowed.has(fullName) || isPrunedPackageName(fullName)) continue;
          enqueueTarget(join(srcEntry, sub));
        }
      } else {
        if (!allowed.has(entry) || isPrunedPackageName(entry)) continue;
        enqueueTarget(srcEntry);
      }
    }
  }

  // BFS transitive runtime dependencies inside .bun
  while (queue.length > 0) {
    const bunEntry = queue.shift();
    const entryNm = join(bunDir, bunEntry, "node_modules");
    if (!existsSync(entryNm)) continue;
    for (const item of readdirSync(entryNm)) {
      if (item === ".bin") continue;
      const full = join(entryNm, item);
      if (item.startsWith("@")) {
        let st;
        try {
          st = lstatSync(full);
        } catch {
          continue;
        }
        if (!st.isDirectory()) continue;
        for (const sub of readdirSync(full)) {
          const fullName = `${item}/${sub}`;
          if (isPrunedPackageName(fullName)) continue;
          enqueueTarget(join(full, sub));
        }
      } else {
        if (isPrunedPackageName(item)) continue;
        enqueueTarget(full);
      }
    }
  }

  return reachable;
}

function copyPackageNodeModules(srcDir, destDir, allowedNames) {
  if (!existsSync(srcDir)) return;
  mkdirSync(destDir, { recursive: true });

  for (const entry of readdirSync(srcDir)) {
    if (entry === ".vite" || entry === ".vite-temp" || entry === ".cache" || entry === ".bin") {
      continue;
    }

    const srcEntry = join(srcDir, entry);
    const destEntry = join(destDir, entry);

    if (entry === "@cut") {
      copyTree(srcEntry, destEntry, { skipNames: new Set([".git", ".DS_Store"]) });
      continue;
    }

    if (entry.startsWith("@")) {
      if (PRUNED_SCOPES.has(entry)) continue;
      let st;
      try {
        st = lstatSync(srcEntry);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      for (const scopedPkg of readdirSync(srcEntry)) {
        const fullName = `${entry}/${scopedPkg}`;
        if (isPrunedPackageName(fullName)) continue;
        if (allowedNames && !allowedNames.has(fullName)) continue;
        copyTree(join(srcEntry, scopedPkg), join(destEntry, scopedPkg), {
          skipNames: new Set([".git", ".DS_Store"]),
        });
      }
      continue;
    }

    if (isPrunedPackageName(entry)) continue;
    if (allowedNames && !allowedNames.has(entry)) continue;

    copyTree(srcEntry, destEntry, {
      skipNames: new Set([".git", ".DS_Store"]),
    });
  }
}

function copyRootNodeModules(srcDir, destDir, reachableBunEntries, rootAllowed) {
  if (!existsSync(srcDir)) return;
  mkdirSync(destDir, { recursive: true });

  for (const entry of readdirSync(srcDir)) {
    if (entry === ".vite" || entry === ".vite-temp" || entry === ".cache" || entry === ".bin") {
      continue;
    }

    const srcEntry = join(srcDir, entry);
    const destEntry = join(destDir, entry);

    if (entry === ".bun") {
      mkdirSync(destEntry, { recursive: true });
      for (const bunEntry of readdirSync(srcEntry)) {
        if (!reachableBunEntries.has(bunEntry)) continue;
        copyTree(join(srcEntry, bunEntry), join(destEntry, bunEntry), {
          skipNames: new Set([".git", ".DS_Store"]),
        });
      }
      continue;
    }

    if (entry.startsWith("@")) {
      if (PRUNED_SCOPES.has(entry)) continue;
      let st;
      try {
        st = lstatSync(srcEntry);
      } catch {
        continue;
      }
      if (!st.isDirectory()) continue;
      for (const scopedPkg of readdirSync(srcEntry)) {
        const fullName = `${entry}/${scopedPkg}`;
        if (isPrunedPackageName(fullName)) continue;
        if (!rootAllowed.has(fullName)) continue;
        copyTree(join(srcEntry, scopedPkg), join(destEntry, scopedPkg), {
          skipNames: new Set([".git", ".DS_Store"]),
        });
      }
      continue;
    }

    if (isPrunedPackageName(entry)) continue;
    if (!rootAllowed.has(entry)) continue;

    copyTree(srcEntry, destEntry, {
      skipNames: new Set([".git", ".DS_Store"]),
    });
  }
}

function pruneBrokenSymlinks(dir) {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(current, entry);
      let st;
      try {
        st = lstatSync(fullPath);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        if (!existsSync(fullPath)) {
          rmSync(fullPath, { force: true });
          removed += 1;
        }
      } else if (st.isDirectory()) {
        stack.push(fullPath);
      }
    }
  }
  return removed;
}

function runRootBuilds(bunPath) {
  if (process.env.CUT_STAGE_SKIP_BUILD === "1") {
    console.log("[stage-engine] CUT_STAGE_SKIP_BUILD=1; skipping root build:engine & build.");
    return;
  }
  console.log("[stage-engine] Building core runtime, engine packages, and web frontend...");
  for (const args of [
    ["run", "build:runtime"],
    ["run", "build:engine"],
    ["run", "build"],
  ]) {
    const res = spawnSync(bunPath, args, {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });
    if (res.status !== 0) {
      throw new Error(`Command "${bunPath} ${args.join(" ")}" failed with exit code ${String(res.status)}`);
    }
  }
}

async function smokeTestStagedBundle(bunPath) {
  if (process.env.CUT_STAGE_SKIP_SMOKE === "1") {
    console.log("[stage-engine] CUT_STAGE_SKIP_SMOKE=1; skipping bundle smoke test.");
    return;
  }

  const entryPath = join(BUNDLE_DIR, "engine", "packages", "server", "src", "index.ts");
  const cwd = join(BUNDLE_DIR, "engine", "packages", "server");
  const webDistDir = join(BUNDLE_DIR, "web-dist");
  const skillsDir = join(BUNDLE_DIR, "skills");
  const registryDir = join(BUNDLE_DIR, "registry");

  const tempHome = mkdtempSync(join(tmpdir(), "cut-stage-smoke-"));
  const historyRoot = join(tempHome, "studio-history");
  mkdirSync(historyRoot, { recursive: true, mode: 0o700 });

  console.log("[stage-engine] Running isolated smoke test against staged bundle...");
  const child = spawn(bunPath, [entryPath], {
    cwd,
    env: {
      ...process.env,
      CUT_PORT: "0",
      CUT_HOST: "127.0.0.1",
      CUT_HOME_DIR: tempHome,
      HYPERFRAMES_HISTORY_ROOT: historyRoot,
      CUT_WEB_DIST_DIR: webDistDir,
      CUT_SKILLS_DIR: skillsDir,
      CUT_REGISTRY_DIR: registryDir,
      NODE_ENV: "production",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logs = [];
  const listeningRe = /\[cut\]\s+Server listening at\s+(https?:\/\/[^\s]+)/;

  try {
    const origin = await new Promise((resolveOrigin, rejectOrigin) => {
      const timeout = setTimeout(() => {
        rejectOrigin(
          new Error(`Staged engine smoke test timed out after 30s.\nLogs:\n${logs.join("")}`),
        );
      }, 30_000);

      const onData = (buf) => {
        const text = buf.toString("utf8");
        logs.push(text);
        for (const line of text.split(/\r?\n/)) {
          const m = listeningRe.exec(line);
          if (m?.[1]) {
            clearTimeout(timeout);
            resolveOrigin(m[1].trim());
            return;
          }
        }
      };

      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("error", (err) => {
        clearTimeout(timeout);
        rejectOrigin(err);
      });
      child.on("exit", (code, signal) => {
        clearTimeout(timeout);
        rejectOrigin(
          new Error(
            `Staged engine exited before listening (code=${String(code)}, signal=${String(signal)}).\nLogs:\n${logs.join("")}`,
          ),
        );
      });
    });

    const healthRes = await fetch(`${origin}/api/health`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!healthRes.ok) {
      throw new Error(`GET ${origin}/api/health returned HTTP ${healthRes.status}`);
    }
    const healthBody = await healthRes.json();
    if (!healthBody?.ok) {
      throw new Error(`Unexpected /api/health payload: ${JSON.stringify(healthBody)}`);
    }

    const { version } = JSON.parse(readFileSync(join(DESKTOP_DIR, "package.json"), "utf8"));
    if (healthBody.version !== version) {
      throw new Error(`Staged engine reports version ${healthBody.version}, expected ${version}`);
    }

    const indexRes = await fetch(`${origin}/`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!indexRes.ok) {
      throw new Error(`GET ${origin}/ returned HTTP ${indexRes.status}`);
    }
    const html = await indexRes.text();
    if (!html.includes("<div id=\"root\">") || !html.includes("Cut")) {
      throw new Error(`GET ${origin}/ did not return expected Cut web HTML`);
    }

    console.log(
      `[stage-engine] Smoke test passed at ${origin}: /api/health={ok:true}, / served ${html.length} bytes HTML`,
    );
  } finally {
    if (child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
      await new Promise((resolveKill) => {
        const forceTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolveKill();
        }, 3_000);
        child.once("exit", () => {
          clearTimeout(forceTimer);
          resolveKill();
        });
      });
    }
    rmSync(tempHome, { recursive: true, force: true });
  }
}

async function main() {
  const bunPath = resolveBunExecutable();
  if (!bunPath) {
    throw new Error("Unable to locate `bun` executable on PATH or CUT_STAGE_BUN_BIN");
  }

  runRootBuilds(bunPath);

  console.log(`[stage-engine] Staging engine bundle into ${BUNDLE_DIR}...`);
  rmSync(BUNDLE_DIR, { recursive: true, force: true });

  const engineDir = join(BUNDLE_DIR, "engine");
  const enginePackagesDir = join(engineDir, "packages");
  mkdirSync(enginePackagesDir, { recursive: true });

  writeFileSync(
    join(engineDir, "package.json"),
    JSON.stringify(
      {
        name: "cut-engine-bundle",
        private: true,
        type: "module",
        workspaces: ["packages/*"],
      },
      null,
      2,
    ) + "\n",
  );

  // Discover all workspace packages except desktop and web
  const packagesRoot = join(REPO_ROOT, "packages");
  const stagedPackages = [];
  for (const pkgName of readdirSync(packagesRoot).sort()) {
    if (pkgName === "desktop" || pkgName === "web") continue;
    const srcPkgDir = join(packagesRoot, pkgName);
    if (!statSync(srcPkgDir).isDirectory()) continue;
    if (!existsSync(join(srcPkgDir, "package.json"))) continue;
    stagedPackages.push(pkgName);
  }

  const reachableBunEntries = computeReachableBunEntries(REPO_ROOT, stagedPackages);

  for (const pkgName of stagedPackages) {
    const srcPkgDir = join(packagesRoot, pkgName);
    const destPkgDir = join(enginePackagesDir, pkgName);
    mkdirSync(destPkgDir, { recursive: true });

    const pkgJsonPath = join(srcPkgDir, "package.json");
    copyFileSync(pkgJsonPath, join(destPkgDir, "package.json"));
    if (existsSync(join(srcPkgDir, "tsconfig.json"))) {
      copyFileSync(join(srcPkgDir, "tsconfig.json"), join(destPkgDir, "tsconfig.json"));
    }
    if (existsSync(join(srcPkgDir, "src"))) {
      copyTree(join(srcPkgDir, "src"), join(destPkgDir, "src"), {
        skipNames: new Set(["__tests__", ".DS_Store"]),
        shouldSkip: (_path, name) => name.endsWith(".test.ts") || name.endsWith(".test.tsx"),
      });
    }
    if (existsSync(join(srcPkgDir, "dist"))) {
      copyTree(join(srcPkgDir, "dist"), join(destPkgDir, "dist"), {
        skipNames: new Set([".DS_Store"]),
      });
    }
    if (existsSync(join(srcPkgDir, "node_modules"))) {
      const allowed = readPackageRuntimeAllowlist(pkgJsonPath);
      copyPackageNodeModules(join(srcPkgDir, "node_modules"), join(destPkgDir, "node_modules"), allowed);
    }
  }

  // @cut/shared reads Cut's version from here
  mkdirSync(join(enginePackagesDir, "desktop"), { recursive: true });
  copyFileSync(join(DESKTOP_DIR, "package.json"), join(enginePackagesDir, "desktop", "package.json"));

  const rootPkgPath = join(REPO_ROOT, "package.json");
  const rootAllowed = existsSync(rootPkgPath) ? readPackageRuntimeAllowlist(rootPkgPath) : new Set();
  copyRootNodeModules(join(REPO_ROOT, "node_modules"), join(engineDir, "node_modules"), reachableBunEntries, rootAllowed);

  const removedLinks = pruneBrokenSymlinks(engineDir);

  // Stage web-dist, skills, and registry
  const srcWebDist = join(REPO_ROOT, "packages", "web", "dist");
  if (!existsSync(join(srcWebDist, "index.html"))) {
    throw new Error(`Built web frontend missing at ${srcWebDist}`);
  }
  copyTree(srcWebDist, join(BUNDLE_DIR, "web-dist"));

  const srcSkills = join(REPO_ROOT, ".agents", "skills");
  if (existsSync(srcSkills)) {
    copyTree(srcSkills, join(BUNDLE_DIR, "skills"), {
      skipNames: new Set([".git", ".DS_Store"]),
    });
  }

  const srcRegistry = join(REPO_ROOT, "registry");
  if (existsSync(srcRegistry)) {
    copyTree(srcRegistry, join(BUNDLE_DIR, "registry"), {
      skipNames: new Set([".git", ".DS_Store"]),
    });
  }

  // Stage arch-matched bun binary when CUT_STAGE_BUN_BIN is set or on darwin
  let stagedBunPath = null;
  const shouldStageBun =
    Boolean(process.env.CUT_STAGE_BUN_BIN?.trim()) || process.platform === "darwin";
  if (shouldStageBun) {
    const binDir = join(BUNDLE_DIR, "bin");
    mkdirSync(binDir, { recursive: true });
    stagedBunPath = join(binDir, process.platform === "win32" ? "bun.exe" : "bun");
    copyFileSync(bunPath, stagedBunPath);
    chmodSync(stagedBunPath, 0o755);
  }

  console.log(
    `[stage-engine] Staged ${stagedPackages.length} workspace packages (${stagedPackages.join(", ")}), ${reachableBunEntries.size} runtime .bun packages, removed ${removedLinks} dangling symlinks${stagedBunPath ? `, staged bun -> ${stagedBunPath}` : ""}.`,
  );

  await smokeTestStagedBundle(stagedBunPath ?? bunPath);
}

main().catch((err) => {
  console.error("[stage-engine] Failed:", err);
  process.exit(1);
});
