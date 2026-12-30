import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPT_URL = pathToFileURL(resolve(import.meta.dir, "../../scripts/sign-mac-app.mjs")).href;
const { findSignTargets } = (await import(SCRIPT_URL)) as {
  findSignTargets: (appPath: string) => Promise<string[]>;
};

const THIN = Buffer.from("cffaedfe0c000001", "hex");
const FAT = Buffer.from("cafebabe00000002", "hex");
const JAVA_CLASS = Buffer.from("cafebabe00000034", "hex");
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe("findSignTargets", () => {
  test("finds each binary and bundle once, inner ones first, without following symlinks", async () => {
    dir = mkdtempSync(join(tmpdir(), "cut-sign-"));
    const app = join(dir, "Cut.app");
    const add = (path: string, content: Buffer | string) => {
      const full = join(app, "Contents", path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    };
    add("MacOS/Cut", THIN);
    add("Frameworks/Core.framework/Versions/A/Core", FAT);
    add("Resources/engine/node_modules/.bun/sharp/lib/sharp.node", THIN);
    add("Resources/engine/node_modules/.bun/sharp/logo.png", PNG);
    add("Resources/engine/Main.class", JAVA_CLASS);
    add("Resources/engine/empty", "");
    // Bun's node_modules link packages to each other, including in cycles
    symlinkSync("..", join(app, "Contents/Resources/engine/node_modules/.bun/loop"));
    symlinkSync("A", join(app, "Contents/Frameworks/Core.framework/Versions/Current"));

    const found = (await findSignTargets(app)).map((p) => relative(join(app, "Contents"), p));

    expect([...found].sort()).toEqual([
      "Frameworks/Core.framework",
      "Frameworks/Core.framework/Versions/A/Core",
      "MacOS/Cut",
      "Resources/engine/node_modules/.bun/sharp/lib/sharp.node",
    ]);
    expect(found.indexOf("Frameworks/Core.framework/Versions/A/Core")).toBeLessThan(
      found.indexOf("Frameworks/Core.framework"),
    );
  });
});
