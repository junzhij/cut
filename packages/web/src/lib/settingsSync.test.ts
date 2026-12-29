import type { SettingsResponse } from "@cut/shared";
import { describe, expect, it } from "vitest";
import {
  createSettingsPreferenceQueue,
  formatAppMcpTokenPath,
  type SettingsPreferencePatch,
} from "./settingsSync";

function makeResponse(patch: SettingsPreferencePatch): SettingsResponse {
  return {
    theme: patch.theme ?? "dark",
    locale: patch.locale ?? "zh-CN",
    defaultAgent: "claude",
    anthropicApiKeySet: false,
    openaiApiKeySet: false,
    geminiApiKeySet: false,
    heygenApiKeySet: false,
    localTools: { ffmpeg: true, ffprobe: true, chromium: true, git: true },
  };
}

describe("createSettingsPreferenceQueue", () => {
  it("coalesces rapid theme/locale updates strictly in latest-wins order", async () => {
    const sent: SettingsPreferencePatch[] = [];
    const resolvers: Array<() => void> = [];

    const queue = createSettingsPreferenceQueue((patch) => {
      sent.push({ ...patch });
      return new Promise<SettingsResponse>((resolve) => {
        resolvers.push(() => resolve(makeResponse(patch)));
      });
    });

    const applied: SettingsResponse[] = [];
    const p1 = queue.enqueue({ theme: "paper" }, (res) => applied.push(res));
    // While request #1 is still in flight, rapidly toggle locale and revert theme to dark
    const p2 = queue.enqueue({ locale: "en" });
    const p3 = queue.enqueue({ theme: "dark" }, (res) => applied.push(res));

    // Only the first request should be in flight; the later ones are coalesced
    expect(sent).toEqual([{ theme: "paper" }]);
    expect(resolvers).toHaveLength(1);

    // Resolve request #1 -> supersedes callback because newer patch is pending, flushes merged #2
    resolvers[0]!();
    await new Promise((r) => setTimeout(r, 0));

    expect(sent).toEqual([{ theme: "paper" }, { locale: "en", theme: "dark" }]);
    expect(applied).toHaveLength(0);
    expect(resolvers).toHaveLength(2);

    // Resolve final coalesced request -> callback fires with final state and all waiters settle
    resolvers[1]!();
    await Promise.all([p1, p2, p3]);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.theme).toBe("dark");
    expect(applied[0]?.locale).toBe("en");
  });

  it("recovers cleanly after a rejected request and still flushes pending updates", async () => {
    let calls = 0;
    const sent: SettingsPreferencePatch[] = [];
    let rejectFirst!: (err: Error) => void;

    const queue = createSettingsPreferenceQueue((patch) => {
      calls += 1;
      sent.push({ ...patch });
      if (calls === 1) {
        return new Promise<SettingsResponse>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return Promise.resolve(makeResponse(patch));
    });

    const p1 = queue.enqueue({ locale: "en" });
    const p2 = queue.enqueue({ locale: "zh-CN" });

    rejectFirst(new Error("transient 503"));
    await Promise.all([p1, p2]);

    expect(sent).toEqual([{ locale: "en" }, { locale: "zh-CN" }]);
  });
});

describe("formatAppMcpTokenPath", () => {
  it("shortens default home .cut/auth.token path when no custom CUT_AUTH_TOKEN_FILE env is active", () => {
    expect(formatAppMcpTokenPath("/mnt/data/home/junzhi/.cut/auth.token")).toBe(
      "~/.cut/auth.token",
    );
    expect(formatAppMcpTokenPath("~/.cut/auth.token")).toBe("~/.cut/auth.token");
    expect(formatAppMcpTokenPath("")).toBe("~/.cut/auth.token");
  });

  it("displays custom CUT_AUTH_TOKEN_FILE path truthfully instead of hardcoding ~/.cut/auth.token", () => {
    expect(
      formatAppMcpTokenPath(
        "/tmp/cut-app-mcp-e2e-eMtCU6/auth.token",
        "/tmp/cut-app-mcp-e2e-eMtCU6/auth.token",
      ),
    ).toBe("/tmp/cut-app-mcp-e2e-eMtCU6/auth.token");
    expect(
      formatAppMcpTokenPath("/tmp/sandbox/.cut/auth.token", "/tmp/sandbox/.cut/auth.token"),
    ).toBe("/tmp/sandbox/.cut/auth.token");
    expect(formatAppMcpTokenPath("/var/run/cut/custom.token")).toBe("/var/run/cut/custom.token");
  });
});
