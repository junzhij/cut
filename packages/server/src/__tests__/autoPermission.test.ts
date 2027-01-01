import { describe, expect, test } from "bun:test";
import { buildClaudeArgs, type AgentExecutionContext } from "@cut/agent-bridge";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Stands in for the Claude CLI: asks permission for each tool call and records the answers. */
const FAKE_CLAUDE = `#!/usr/bin/env bun
const calls = JSON.parse(process.env.FAKE_CALLS);
const answers = [];
const ask = () => {
  const call = calls[answers.length];
  if (!call) {
    require("node:fs").writeFileSync(process.env.FAKE_ANSWERS, JSON.stringify(answers));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok" }));
    process.exit(0);
  }
  console.log(JSON.stringify({ type: "control_request", request_id: "r" + answers.length, request: { subtype: "can_use_tool", ...call } }));
};
let started = false;
for await (const line of console) {
  const message = JSON.parse(line);
  if (message.type === "control_response") answers.push(message.response.response.behavior);
  else if (started) continue;
  started = true;
  ask();
}
`;

/** Runs in a child process because the adapter finds the CLI through PATH as it was at startup. */
const RUNNER = `
import { ClaudeAdapter } from "@cut/agent-bridge";
const mode = process.env.MODE;
let prompts = 0;
await new ClaudeAdapter().runTurn({
  projectId: "p", projectDir: process.env.DIR, mcpConfigPath: "mcp.json", mcpEnv: {}, prompt: "hi",
  session: { id: "s", scope: "project", projectId: "p", permissionMode: mode, cliSessionId: null, model: "default", activeSkills: [] },
  turn: { id: "t" }, abortSignal: new AbortController().signal, emit() {},
  requestPermission: async () => { prompts++; return "allow_once"; },
});
console.log("PROMPTS=" + prompts);
`;

function runTurn(mode: string, calls: Array<{ tool_name: string; input: Record<string, unknown> }>) {
  const dir = mkdtempSync(join(tmpdir(), "cut-auto-"));
  const runner = join(import.meta.dir, `.auto-runner-${process.pid}-${mode}.ts`);
  try {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), FAKE_CLAUDE);
    chmodSync(join(bin, "claude"), 0o755);
    writeFileSync(runner, RUNNER);
    const answersFile = join(dir, "answers.json");
    const run = Bun.spawnSync([process.execPath, runner], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        MODE: mode,
        DIR: dir,
        FAKE_CALLS: JSON.stringify(calls),
        FAKE_ANSWERS: answersFile,
      },
      timeout: 15_000,
    });
    const prompts = /PROMPTS=(\d+)/.exec(run.stdout.toString())?.[1];
    if (prompts === undefined) throw new Error(run.stderr.toString());
    return { prompts: Number(prompts), answers: JSON.parse(readFileSync(answersFile, "utf8")) as string[] };
  } finally {
    rmSync(runner, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("auto permission mode with Claude", () => {
  const ordinary = [
    { tool_name: "Bash", input: { command: "ffmpeg -i in.mp4 out.gif" } },
    { tool_name: "Bash", input: { command: "mkdir -p assets/broll && cat notes.md" } },
    { tool_name: "WebFetch", input: { url: "https://example.com" } },
  ];

  test("runs ordinary commands without asking and still protects Cut's own secrets", () => {
    const result = runTurn("auto", [
      ...ordinary,
      { tool_name: "Bash", input: { command: "cat ~/.cut/auth.token" } },
      { tool_name: "Read", input: { file_path: "~/.cut/settings.key" } },
    ]);
    expect(result).toEqual({ prompts: 0, answers: ["allow", "allow", "allow", "deny", "deny"] });
  }, 20_000);

  test("the ask mode still asks for each one", () => {
    expect(runTurn("ask", ordinary)).toEqual({ prompts: 3, answers: ["allow", "allow", "allow"] });
  }, 20_000);

  test("no command skips the secrets check", () => {
    const args = buildClaudeArgs({
      mcpConfigPath: "mcp.json",
      session: { scope: "project", projectId: "p", permissionMode: "auto", model: "default" },
    } as unknown as AgentExecutionContext);
    expect(args).toContain("--permission-prompt-tool");
    expect(args[args.indexOf("--allowedTools") + 1]).not.toMatch(/Bash|Read|Edit|Write/);
  });
});
