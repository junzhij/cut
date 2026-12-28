// ---------------------------------------------------------------------------
// Telemetry client — permanently no-op in self-hosted Cut Studio.
// Preserves exported types and function signatures with zero network traffic,
// zero timers, zero event listeners, and zero console disclosures.
// ---------------------------------------------------------------------------

export type EventProperties = Record<string, string | number | boolean | undefined>;

export function shouldTrack(): boolean {
  return false;
}

export function trackEvent(_event: string, _properties: EventProperties = {}): void {
  // Intentionally a zero-allocation no-op.
}
