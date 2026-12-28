import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearModelCatalogCache,
  parseAntigravityModelsOutput,
  resolveAntigravityModels,
  resolveClaudeModels,
  resolveCodexModels,
  resolveOpenCodeModels,
} from "../modelCatalog.js";

const tempDirs: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-model-catalog-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearModelCatalogCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("modelCatalog dynamic discovery", () => {
  it("reads Claude Code local model-catalog cache, skips deprecated/disabled entries, and merges settings.json", async () => {
    const home = makeTempHome();
    const catDir = join(home, ".claude", "cache", "model-catalog");
    mkdirSync(catDir, { recursive: true });
    writeFileSync(
      join(catDir, "org-123-cc.json"),
      JSON.stringify({
        fetchedAt: 1798467732767,
        catalog: {
          config: {
            models: [
              {
                id: "claude-opus-5-6",
                name: "Opus 5.6",
                description: "For complex work",
                section: "main",
                runtime: { max_input_tokens: 1000000, max_output_tokens: 128000 },
              },
              {
                id: "claude-sonnet-5-6",
                name: "Sonnet 5.6",
                description: "Most efficient",
                section: "main",
                runtime: { max_input_tokens: 1000000, max_output_tokens: 128000 },
              },
              {
                id: "claude-opus-5-5",
                name: "Opus 5.5",
                section: "overflow",
              },
              {
                id: "claude-sonnet-4-6",
                name: "Sonnet 4.6",
                section: "deprecated",
                disabled: true,
              },
            ],
          },
        },
      }),
    );
    writeFileSync(
      join(home, ".claude", "settings.json"),
      JSON.stringify({ model: "claude-custom-preview" }),
    );

    const res = await resolveClaudeModels({ homeDir: home, allowNetwork: false });
    expect(res.source).toBe("cli_catalog");
    expect(res.models[0]?.id).toBe("default");
    expect(res.models[0]?.label).toContain("claude-custom-preview");
    expect(res.models.some((m) => m.id === "claude-custom-preview")).toBe(true);
    const opus = res.models.find((m) => m.id === "claude-opus-5-6");
    expect(opus?.label).toBe("Claude Opus 5.6");
    expect(opus?.section).toBe("main");
    expect(opus?.contextWindow).toBe(1000000);
    expect(opus?.maxOutputTokens).toBe(128000);
    expect(res.models.find((m) => m.id === "claude-opus-5-5")?.section).toBe("more");
    expect(res.models.some((m) => m.id === "claude-sonnet-4-6")).toBe(false);
  });

  it("fetches live models from Anthropic /v1/models when API key is set and local catalog is absent", async () => {
    const home = makeTempHome();
    let requestedUrl = "";
    const mockFetch = async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [
            { id: "claude-opus-5-6", display_name: "Claude Opus 5.6", created_at: "2026-12-21T00:00:00Z" },
            { id: "claude-sonnet-5-6", display_name: "Claude Sonnet 5.6", created_at: "2026-12-21T00:00:00Z" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const res = await resolveClaudeModels({
      homeDir: home,
      envOverrides: { ANTHROPIC_API_KEY: "sk-ant-test" },
      fetchImpl: mockFetch,
    });
    expect(requestedUrl).toContain("api.anthropic.com/v1/models");
    expect(res.source).toBe("provider_api");
    expect(res.models.map((m) => m.id)).toEqual(["default", "claude-opus-5-6", "claude-sonnet-5-6"]);
  });

  it("pulls Codex & OpenCode latest coding models from models.dev, filters non-coding models, and respects forceRefresh", async () => {
    const home = makeTempHome();
    let fetchCount = 0;
    const mockFetch = async () => {
      fetchCount += 1;
      return new Response(
        JSON.stringify({
          openai: {
            models: {
              "gpt-6.3-astra": {
                id: "gpt-6.3-astra",
                name: "GPT-6.3 Astra",
                release_date: "2026-12-11",
                tool_call: true,
                limit: { context: 1050000, output: 128000 },
              },
              "gpt-6.3-astra-healthcare": {
                id: "gpt-6.3-astra-healthcare",
                name: "GPT-6.3 Astra Healthcare",
                release_date: "2026-12-11",
                tool_call: true,
              },
              "gpt-old-deprecated": {
                id: "gpt-old-deprecated",
                name: "Old",
                release_date: "2025-01-01",
                status: "deprecated",
              },
            },
          },
          anthropic: {
            models: {
              "claude-opus-5-6": {
                id: "claude-opus-5-6",
                name: "Claude Opus 5.6",
                release_date: "2026-12-21",
                tool_call: true,
              },
            },
          },
          google: {
            models: {
              "gemini-helium": {
                id: "gemini-helium",
                name: "Gemini Helium",
                release_date: "2026-12-18",
                tool_call: true,
              },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const codex = await resolveCodexModels({
      homeDir: home,
      envOverrides: { OPENAI_API_KEY: "" },
      fetchImpl: mockFetch,
    });
    expect(codex.source).toBe("models_dev");
    expect(codex.models.map((m) => m.id)).toEqual(["default", "gpt-6.3-astra"]);
    expect(codex.models[1]?.contextWindow).toBe(1050000);

    // Cached call shares models.dev payload without re-fetching
    const opencode = await resolveOpenCodeModels({
      homeDir: home,
      fetchImpl: mockFetch,
    });
    expect(fetchCount).toBe(1);
    expect(opencode.source).toBe("models_dev");
    expect(opencode.models.map((m) => m.id)).toContain("anthropic/claude-opus-5-6");
    expect(opencode.models.map((m) => m.id)).toContain("openai/gpt-6.3-astra");
    expect(opencode.models.map((m) => m.id)).toContain("google/gemini-helium");

    // forceRefresh triggers a fresh fetch
    await resolveCodexModels({
      homeDir: home,
      forceRefresh: true,
      fetchImpl: mockFetch,
    });
    expect(fetchCount).toBe(2);
  });

  it("discovers OpenCode models directly via `opencode models` CLI when binary exists", async () => {
    const res = await resolveOpenCodeModels({
      binaryPath: "/usr/local/bin/opencode",
      allowNetwork: false,
      execCmd: async () => ({
        exitCode: 0,
        stdout: "anthropic/claude-opus-5-6\nopenai/gpt-6.3-astra\nnot a valid line\n",
        stderr: "",
      }),
    });
    expect(res.source).toBe("cli_command");
    expect(res.models.map((m) => m.id)).toEqual([
      "default",
      "anthropic/claude-opus-5-6",
      "openai/gpt-6.3-astra",
    ]);
  });

  it("parses Antigravity `agy models` output with ANSI codes and spinner carriage returns", async () => {
    const rawOutput = [
      "\u001b[2K\r⠋ Fetching available models...\r⠙ Fetching available models...\r   gemini-4-neon-high   Gemini Neon (High)",
      "gemini-4-carbon-high\tGemini Carbon (High)",
      "gemini-4-hydrogen-low\tGemini Hydrogen (Low)",
      "claude-sonnet-5-5-high  Claude Sonnet 5.5 (High)",
      "MODEL_ID  LABEL",
      "not-a-model-row",
    ].join("\n");

    const parsed = parseAntigravityModelsOutput(rawOutput);
    expect(parsed.map((m) => m.id)).toEqual([
      "gemini-4-neon-high",
      "gemini-4-carbon-high",
      "gemini-4-hydrogen-low",
      "claude-sonnet-5-5-high",
    ]);
    expect(parsed.find((m) => m.id === "gemini-4-neon-high")?.section).toBe("main");
    expect(parsed.find((m) => m.id === "gemini-4-hydrogen-low")?.section).toBe("more");

    const res = await resolveAntigravityModels({
      binaryPath: "/home/u/.local/bin/agy",
      execCmd: async () => ({
        exitCode: 0,
        stdout: rawOutput,
        stderr: "",
      }),
    });
    expect(res.source).toBe("cli_command");
    expect(res.models[0]?.id).toBe("default");
    expect(res.models[0]?.label).toBe("Default (Gemini Neon)");
    expect(res.models.some((m) => m.id === "gemini-4-carbon-high")).toBe(true);
  });
});
