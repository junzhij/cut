#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * electron-builder `afterSign` hook.
 * Submits the signed macOS .app bundle to Apple notarization only when
 * Apple Developer notarization credentials are configured in the environment.
 * Unsigned or local CI artifact builds no-op cleanly.
 */
export default async function afterSign(context) {
  const { electronPlatformName, appOutDir, packager } = context ?? {};
  if (electronPlatformName !== "darwin") {
    return;
  }

  const appleId = process.env.APPLE_ID?.trim();
  const appleIdPassword = process.env.APPLE_APP_SPECIFIC_PASSWORD?.trim();
  const teamId = process.env.APPLE_TEAM_ID?.trim();

  const apiKey = process.env.APPLE_API_KEY?.trim();
  const apiKeyId = process.env.APPLE_API_KEY_ID?.trim();
  const apiIssuer = process.env.APPLE_API_ISSUER?.trim();

  const hasAppleIdCreds = Boolean(appleId && appleIdPassword && teamId);
  const hasApiKeyCreds = Boolean(apiKey && apiKeyId && apiIssuer);

  if (!hasAppleIdCreds && !hasApiKeyCreds) {
    console.log(
      "[after-sign] Apple notarization credentials not set; skipping notarization.",
    );
    return;
  }

  const appName = packager?.appInfo?.productFilename ?? "Cut";
  const appPath = join(appOutDir, `${appName}.app`);
  if (!existsSync(appPath)) {
    throw new Error(`[after-sign] Expected signed app bundle not found: ${appPath}`);
  }

  console.log(`[after-sign] Notarizing ${appPath}...`);

  try {
    const mod = await import("@electron/notarize");
    if (typeof mod.notarize === "function") {
      if (hasApiKeyCreds) {
        await mod.notarize({
          tool: "notarytool",
          appPath,
          appleApiKey: apiKey,
          appleApiKeyId: apiKeyId,
          appleApiIssuer: apiIssuer,
        });
      } else {
        await mod.notarize({
          tool: "notarytool",
          appPath,
          appleId,
          appleIdPassword,
          teamId,
        });
      }
      console.log("[after-sign] Notarization completed via @electron/notarize.");
      return;
    }
  } catch (err) {
    console.warn(
      `[after-sign] @electron/notarize unavailable or failed (${err instanceof Error ? err.message : String(err)}); falling back to xcrun notarytool.`,
    );
  }

  const zipPath = join(tmpdir(), `cut-notarize-${process.pid}-${Date.now()}.zip`);
  try {
    execFileSync("ditto", ["-c", "-k", "--keepParent", appPath, zipPath], {
      stdio: "inherit",
    });

    const args = ["notarytool", "submit", zipPath, "--wait"];
    if (hasApiKeyCreds) {
      args.push("--key", apiKey, "--key-id", apiKeyId, "--issuer", apiIssuer);
    } else {
      args.push("--apple-id", appleId, "--password", appleIdPassword, "--team-id", teamId);
    }
    execFileSync("xcrun", args, { stdio: "inherit" });
    execFileSync("xcrun", ["stapler", "staple", appPath], { stdio: "inherit" });
    console.log("[after-sign] Notarization and stapling completed via xcrun notarytool.");
  } finally {
    rmSync(zipPath, { force: true });
  }
}
