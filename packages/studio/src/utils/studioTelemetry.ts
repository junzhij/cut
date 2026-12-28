// ---------------------------------------------------------------------------
// Studio event telemetry — permanently no-op in self-hosted Cut Studio.
// Zero network traffic, zero timers, zero beacon listeners.
// ---------------------------------------------------------------------------

export interface EventProperties {
  [key: string]: string | number | boolean | null | undefined;
}

export function trackStudioEvent(_event: string, _properties: EventProperties = {}): void {
  // Intentionally a zero-allocation no-op.
}

export function flushViaBeacon(): void {
  // Intentionally a zero-allocation no-op.
}
