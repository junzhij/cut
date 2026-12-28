// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { browserTelemetryAllowed } from "./policy";

describe("browserTelemetryAllowed (self-hosted Cut Studio zero-telemetry policy)", () => {
  it("unconditionally returns false regardless of window flags or localStorage", () => {
    window.__HF_CLI_TELEMETRY_DISABLED = false;
    window.__HF_CLI_TELEMETRY_CONSENT = true;
    expect(browserTelemetryAllowed()).toBe(false);

    delete window.__HF_CLI_TELEMETRY_DISABLED;
    delete window.__HF_CLI_TELEMETRY_CONSENT;
    expect(browserTelemetryAllowed()).toBe(false);
  });
});
