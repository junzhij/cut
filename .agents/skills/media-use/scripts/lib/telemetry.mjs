// Telemetry is permanently disabled in self-hosted Cut Studio.
// Exported helper signatures are preserved as zero-network no-ops so local
// media-use scripts keep working without sending analytics or writing config.

import { createHash } from "node:crypto";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function optedOut() {
  return true;
}

export function heygenUserId(username) {
  if (UUID_PATTERN.test(username)) return username;
  const hash = createHash("sha256").update(username).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export async function track(_event, _properties = {}) {
  // Intentionally a zero-network no-op in self-hosted Cut Studio.
}

export function __anonymousIdForTest() {
  return "local-offline";
}

export function __resetTelemetryForTest() {
  // No-op.
}
