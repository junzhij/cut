#!/usr/bin/env node
import { execFile } from "node:child_process";
import { open, readdir } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const THIN_MACH_O_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe]);
const FAT_MACH_O_MAGICS = new Set([0xcafebabe, 0xcafebabf]);
const SIGNED_BUNDLE_EXTENSIONS = new Set([".app", ".framework"]);

async function isMachO(filePath) {
  const handle = await open(filePath, "r");
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(8), 0, 8, 0);
    if (bytesRead < 8) return false;
    const magic = buffer.readUInt32BE(0);
    if (THIN_MACH_O_MAGICS.has(magic)) return true;
    // Java class files share this magic; there the next field is a version >= 45
    return FAT_MACH_O_MAGICS.has(magic) && buffer.readUInt32BE(4) < 45;
  } finally {
    await handle.close();
  }
}

/** Everything inside the app that needs its own signature, deepest first. */
export async function findSignTargets(appPath) {
  const targets = [];
  const walk = async (dir) => {
    // Dirent types do not follow symlinks, so each real file is visited once
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        if (SIGNED_BUNDLE_EXTENSIONS.has(extname(entry.name))) targets.push(fullPath);
      } else if (entry.isFile() && (await isMachO(fullPath))) {
        targets.push(fullPath);
      }
    }
  };
  await walk(join(appPath, "Contents"));
  const depth = (p) => p.split(sep).length;
  return targets.sort((a, b) => depth(b) - depth(a));
}

/**
 * electron-builder `mac.sign` hook.
 * The default signer follows symlinks and opens every file at once. The bundled
 * engine's node_modules turns that into ~640k open files, which fails with EMFILE.
 */
export default async function signMacApp(options) {
  const { app, identity, keychain, optionsForFile } = options;
  if (!identity) throw new Error("[sign-mac-app] No signing identity was provided");

  const targets = [...(await findSignTargets(app)), app];
  console.log(`[sign-mac-app] Signing ${targets.length} binaries and bundles...`);
  for (const target of targets) {
    const { entitlements, hardenedRuntime, requirements, timestamp } =
      optionsForFile?.(target) ?? {};
    const args = ["--sign", identity, "--force"];
    if (keychain) args.push("--keychain", keychain);
    if (identity === "-") args.push("--timestamp=none");
    else args.push(timestamp ? `--timestamp=${timestamp}` : "--timestamp");
    if (hardenedRuntime !== false) args.push("--options", "runtime");
    if (requirements) args.push("--requirements", requirements);
    if (entitlements) args.push("--entitlements", entitlements);
    await run("codesign", [...args, target]);
  }
  await run("codesign", ["--verify", "--deep", "--strict", app]);
  console.log("[sign-mac-app] Signature verified.");
}
