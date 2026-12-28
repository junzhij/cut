import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Vitest globalSetup: provides an isolated temporary root directory for each
 * test run via `VITEST_RUN_TMPDIR` and cleans it up cleanly on teardown.
 */
export default function setup() {
  const runTmp = mkdtempSync(join(tmpdir(), "cut-vitest-run-"));
  process.env.VITEST_RUN_TMPDIR = runTmp;

  return () => {
    try {
      rmSync(runTmp, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  };
}
