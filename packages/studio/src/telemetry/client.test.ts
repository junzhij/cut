// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { shouldTrack, trackEvent } from "./client";

describe("telemetry client (self-hosted Cut Studio zero-telemetry policy)", () => {
  it("always reports shouldTrack() === false", () => {
    expect(shouldTrack()).toBe(false);
  });

  it("never issues network fetch or sendBeacon calls on trackEvent()", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const beaconSpy = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", {
      value: beaconSpy,
      configurable: true,
    });

    trackEvent("studio_opened", { project: "test" });
    trackEvent("webmcp.native_present", { enabled: true });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(beaconSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
