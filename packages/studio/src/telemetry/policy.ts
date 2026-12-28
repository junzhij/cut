// ---------------------------------------------------------------------------
// Browser telemetry policy — permanently disabled in self-hosted Cut Studio.
// Preserves exported signatures so callers require no conditional plumbing.
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    __HF_CLI_TELEMETRY_DISABLED?: boolean;
    __HF_CLI_TELEMETRY_CONSENT?: boolean;
  }
}

/**
 * Self-hosted Cut Studio never transmits telemetry or enrols users in remote
 * experiments. Always returns `false`.
 */
export function browserTelemetryAllowed(): boolean {
  return false;
}
