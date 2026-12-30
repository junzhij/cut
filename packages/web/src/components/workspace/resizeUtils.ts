export interface SizeLimits {
  min: number;
  max: number;
}

/** The size actually on screen: the saved preference limited to what the viewport allows. */
export function limitSize(preferred: number, { min, max }: SizeLimits): number {
  return Math.max(min, Math.min(preferred, max));
}

/**
 * One splitter step. It starts from the size on screen rather than the saved preference: when the
 * viewport caps a larger preference, stepping the preference would make the drag appear dead.
 */
export function stepSize(
  preferred: number,
  delta: number,
  limits: SizeLimits,
): { size: number; applied: number } {
  const shown = limitSize(preferred, limits);
  const size = limitSize(shown + delta, limits);
  return { size, applied: size - shown };
}
