import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let home = "";
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Probes an `agy` that keeps its sign-in outside the file system, as on macOS. */
async function probeWith(statusExitCode: number): Promise<Record<string, unknown>> {
  home = mkdtempSync(join(tmpdir(), "cut-agy-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "agy"),
    `#!/bin/sh
case "$*" in
  --version) echo 9.9.9 ;;
  "login --status") exit ${statusExitCode} ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
  // A process of its own: PATH and HOME are read when Bun starts
  const probe = JSON.stringify(join(import.meta.dir, "../probe.ts"));
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { probeAntigravityStatus } = await import(${probe}); console.log(JSON.stringify(await probeAntigravityStatus()));`,
    ],
    { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, NODE_ENV: "test" }, stdout: "pipe" },
  );
  return JSON.parse(await new Response(proc.stdout).text());
}

describe("probeAntigravityStatus", () => {
  test("a sign-in that leaves no token file is found by asking agy", async () => {
    expect(await probeWith(0)).toMatchObject({
      installed: true,
      version: "9.9.9",
      authenticated: true,
    });
  });

  test("signed out stays signed out", async () => {
    expect(await probeWith(1)).toMatchObject({ installed: true, authenticated: false });
  });
});
