/**
 * Undo an optimistic patch after its request failed. Only keys that still hold the patched value
 * are restored, so a newer change made while the request was in flight is kept.
 */
export function revertOptimisticPatch<T extends object>(
  current: T,
  before: T,
  patch: Partial<NoInfer<T>>,
): T {
  const next = { ...current };
  for (const key of Object.keys(patch) as Array<keyof T>) {
    if (Object.is(current[key], patch[key])) next[key] = before[key];
  }
  return next;
}
