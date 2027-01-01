import { MAX_TOOL_WAIT_SECONDS } from "@cut/shared";

const POLL_MS = 250;

/**
 * Waits for `done` up to `waitSeconds`. Resolves true once done; false when the time is up or the
 * caller gave up.
 */
export async function waitUntil(
  done: () => boolean,
  waitSeconds: unknown,
  signal?: AbortSignal,
): Promise<boolean> {
  const seconds =
    typeof waitSeconds === "number" && waitSeconds > 0
      ? Math.min(MAX_TOOL_WAIT_SECONDS, waitSeconds)
      : 0;
  const deadline = Date.now() + seconds * 1000;
  while (!done()) {
    const left = deadline - Date.now();
    if (left <= 0 || signal?.aborted) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, left)));
  }
  return true;
}
