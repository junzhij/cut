import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { STUDIO_TOOL_DEFINITIONS, STUDIO_TOOL_NAMES } from "@cut/shared";
import { createMcpStudioServer, MCP_PROTOCOL_VERSION, MCP_SERVER_INFO } from "../index.js";

describe("createMcpStudioServer", () => {
  it("handles initialize, notifications/initialized, ping, and tools/list", async () => {
    const lines: string[] = [];
    const server = createMcpStudioServer({
      invokeTool: async () => ({ ok: true }),
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }));
    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }));

    expect(lines).toHaveLength(3);

    const initResp = JSON.parse(lines[0]!);
    expect(initResp).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      },
    });

    const pingResp = JSON.parse(lines[1]!);
    expect(pingResp).toEqual({ jsonrpc: "2.0", id: 2, result: {} });

    const listResp = JSON.parse(lines[2]!);
    expect(listResp.id).toBe(3);
    expect(listResp.result.tools).toHaveLength(16);
    expect(listResp.result.tools.map((t: { name: string }) => t.name)).toEqual([...STUDIO_TOOL_NAMES]);
    for (const def of STUDIO_TOOL_DEFINITIONS) {
      const listed = listResp.result.tools.find((t: { name: string }) => t.name === def.name);
      expect(listed.annotations.readOnlyHint).toBe(def.readOnly);
    }
  });

  it("extracts _mcpImages into native MCP image content blocks and still allows calling hidden legacy tools", async () => {
    const lines: string[] = [];
    const server = createMcpStudioServer({
      invokeTool: async (name) => {
        if (name === "studio_contact_sheet") {
          return {
            origin: "headless",
            result: {
              ok: true,
              streamUrl: "/api/cut/projects/p1/media-stream/.cut-cache/frames/sheet.jpg",
              _mcpImages: [{ mimeType: "image/jpeg", data: "ZmFrZWpwZWc=" }],
            },
            durationMs: 12,
          };
        }
        return { origin: "headless", result: { ok: true, legacy: name }, durationMs: 2 };
      },
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 50,
        method: "tools/call",
        params: { name: "studio_contact_sheet", arguments: {} },
      }),
    );
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 51,
        method: "tools/call",
        params: { name: "studio_add_animation", arguments: { handle: "hf:1", method: "to" } },
      }),
    );

    const imgResp = JSON.parse(lines[0]!);
    expect(imgResp.result.isError).toBe(false);
    expect(imgResp.result.content).toHaveLength(2);
    expect(JSON.parse(imgResp.result.content[0].text)).toEqual({
      ok: true,
      streamUrl: "/api/cut/projects/p1/media-stream/.cut-cache/frames/sheet.jpg",
    });
    expect(imgResp.result.content[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: "ZmFrZWpwZWc=",
    });

    const legacyResp = JSON.parse(lines[1]!);
    expect(legacyResp.result.isError).toBe(false);
    expect(JSON.parse(legacyResp.result.content[0].text)).toEqual({
      ok: true,
      legacy: "studio_add_animation",
    });
  });

  it("validates unknown tools and forwards valid tools/call", async () => {
    const lines: string[] = [];
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const server = createMcpStudioServer({
      invokeTool: async (name, args) => {
        calls.push({ name, args });
        if (name === "studio_seek") {
          return { origin: "headless", result: { ok: true, playhead: args.time }, durationMs: 4 };
        }
        return { origin: "browser", result: { ok: false, error: "element missing" }, durationMs: 3 };
      },
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "studio_unknown", arguments: {} },
      }),
    );
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "studio_seek", arguments: { time: 2.5 } },
      }),
    );
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: { name: "studio_set_text", arguments: { handle: "hf:1", text: "Hi" } },
      }),
    );

    expect(calls).toEqual([
      { name: "studio_seek", args: { time: 2.5 } },
      { name: "studio_set_text", args: { handle: "hf:1", text: "Hi" } },
    ]);

    const unknownResp = JSON.parse(lines[0]!);
    expect(unknownResp.error.code).toBe(-32602);

    const seekResp = JSON.parse(lines[1]!);
    expect(seekResp.result.isError).toBe(false);
    expect(JSON.parse(seekResp.result.content[0].text)).toEqual({ ok: true, playhead: 2.5 });

    const failResp = JSON.parse(lines[2]!);
    expect(failResp.result.isError).toBe(true);
    expect(JSON.parse(failResp.result.content[0].text)).toEqual({
      ok: false,
      kind: "failed",
      error: "element missing",
    });
  });

  it("returns JSON-RPC parse error on malformed JSON", async () => {
    const lines: string[] = [];
    const server = createMcpStudioServer({
      invokeTool: async () => ({ ok: true }),
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    await server.handleLine("{bad json");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).error.code).toBe(-32700);
  });

  it("aborts in-flight tool invocation when notifications/cancelled arrives", async () => {
    const lines: string[] = [];
    let aborted = false;
    const server = createMcpStudioServer({
      invokeTool: async (_name, _args, signal) => {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("Cancelled", "AbortError"));
          });
        });
      },
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    const pendingCall = server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 77,
        method: "tools/call",
        params: { name: "studio_set_text", arguments: { handle: "hf:1", text: "Wait" } },
      }),
    );

    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 77, reason: "User stopped turn" },
      }),
    );

    await pendingCall;
    expect(aborted).toBe(true);
    expect(lines).toHaveLength(1);
    const resp = JSON.parse(lines[0]!);
    expect(resp.id).toBe(77);
    expect(resp.result.isError).toBe(true);
    expect(JSON.parse(resp.result.content[0].text)).toMatchObject({
      ok: false,
      kind: "cancelled",
    });
  });

  it("discovers and invokes dynamic custom tools via listTools while rejecting unknown tools", async () => {
    const lines: string[] = [];
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const customTool = {
      name: "cut_custom_ping",
      title: "Custom Ping",
      description: "Host-registered custom WebMCP tool",
      readOnly: true,
      inputSchema: { type: "object", properties: { echo: { type: "string" } } },
    };

    const server = createMcpStudioServer({
      listTools: async () => [...STUDIO_TOOL_DEFINITIONS, customTool],
      invokeTool: async (name, args) => {
        calls.push({ name, args });
        return { origin: "browser", result: { ok: true, echoed: args.echo }, durationMs: 2 };
      },
      writeLine: (line) => lines.push(line),
      logError: () => {},
    });

    // Call dynamic custom tool even BEFORE calling tools/list (lazy discovery)
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: { name: "cut_custom_ping", arguments: { echo: "hi" } },
      }),
    );
    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 21, method: "tools/list" }));
    await server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: { name: "not_registered_anywhere", arguments: {} },
      }),
    );

    expect(calls).toEqual([{ name: "cut_custom_ping", args: { echo: "hi" } }]);
    const callResp = JSON.parse(lines[0]!);
    expect(callResp.result.isError).toBe(false);
    expect(JSON.parse(callResp.result.content[0].text)).toEqual({ ok: true, echoed: "hi" });

    const listResp = JSON.parse(lines[1]!);
    expect(listResp.result.tools).toHaveLength(17);
    expect(listResp.result.tools.some((t: { name: string }) => t.name === "cut_custom_ping")).toBe(
      true,
    );

    const unknownResp = JSON.parse(lines[2]!);
    expect(unknownResp.error.code).toBe(-32602);
  });
});

describe("dist/cli.js stdio end-to-end", () => {
  it("runs over stdio and invokes internal HTTP endpoint with secret header", async () => {
    const receivedRequests: Array<{
      path: string;
      secret: string | null;
      body: unknown;
    }> = [];

    const mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname.endsWith("/tools")) {
          return Response.json({
            tools: [
              ...STUDIO_TOOL_DEFINITIONS,
              {
                name: "cut_custom_stdio",
                title: "Custom Stdio Tool",
                description: "Dynamic tool discovered over HTTP",
                readOnly: true,
                inputSchema: { type: "object", properties: {} },
              },
            ],
          });
        }
        const body = await req.json();
        receivedRequests.push({
          path: url.pathname,
          secret: req.headers.get("x-cut-mcp-secret"),
          body,
        });
        return Response.json({
          origin: "headless",
          result: { ok: true, projectId: "proj-1", playhead: 1.5, elements: [] },
          durationMs: 2,
        });
      },
    });

    try {
      const cliPath = resolve(import.meta.dir, "../../dist/cli.js");
      const proc = Bun.spawn(["bun", cliPath], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          CUT_MCP_SERVER_URL: `http://127.0.0.1:${mockServer.port}`,
          CUT_MCP_PROJECT_ID: "proj-1",
          CUT_MCP_SECRET: "super-secret-token",
        },
      });

      const requests = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "studio_look", arguments: { limit: 10 } },
        },
      ];

      proc.stdin.write(requests.map((r) => JSON.stringify(r)).join("\n") + "\n");
      proc.stdin.end();

      const [stdoutText, stderrText, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);

      expect(exitCode).toBe(0);
      expect(stderrText).toBe("");

      const responses = stdoutText
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));

      expect(responses).toHaveLength(3);
      expect(responses[0].id).toBe(1);
      expect(responses[0].result.serverInfo.name).toBe("cut-studio-mcp");
      expect(responses[1].id).toBe(2);
      expect(responses[1].result.tools).toHaveLength(17);
      expect(
        responses[1].result.tools.some((t: { name: string }) => t.name === "cut_custom_stdio"),
      ).toBe(true);
      expect(responses[2].id).toBe(3);
      expect(responses[2].result.isError).toBe(false);
      expect(JSON.parse(responses[2].result.content[0].text)).toEqual({
        ok: true,
        projectId: "proj-1",
        playhead: 1.5,
        elements: [],
      });

      expect(receivedRequests).toHaveLength(1);
      expect(receivedRequests[0]).toEqual({
        path: "/internal/mcp/proj-1/invoke",
        secret: "super-secret-token",
        body: { toolName: "studio_look", args: { limit: 10 } },
      });
    } finally {
      mockServer.stop(true);
    }
  });

  it("exits cleanly on SIGTERM while waiting on a long Approval-mode HTTP tool call", async () => {
    let requestSeen = false;
    let requestAborted = false;
    const mockServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        requestSeen = true;
        return new Promise<Response>((resolve) => {
          const timer = setTimeout(() => resolve(Response.json({ ok: true })), 30_000);
          req.signal.addEventListener("abort", () => {
            requestAborted = true;
            clearTimeout(timer);
          });
        });
      },
    });

    try {
      const cliPath = resolve(import.meta.dir, "../../dist/cli.js");
      const proc = Bun.spawn(["bun", cliPath], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: {
          ...process.env,
          CUT_MCP_SERVER_URL: `http://127.0.0.1:${mockServer.port}`,
          CUT_MCP_PROJECT_ID: "proj-wait",
          CUT_MCP_SECRET: "secret",
        },
      });

      proc.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "studio_set_text", arguments: { handle: "hf:1", text: "Wait" } },
        }) + "\n",
      );

      // Wait until mock HTTP server receives the long-held Approval request
      for (let i = 0; i < 40 && !requestSeen; i++) {
        await Bun.sleep(25);
      }
      expect(requestSeen).toBe(true);

      const t0 = Date.now();
      proc.kill("SIGTERM");
      const exitCode = await proc.exited;
      const elapsed = Date.now() - t0;

      expect(exitCode).toBe(0);
      expect(elapsed).toBeLessThan(2000);
      // Give TCP socket brief tick to observe client abort
      await Bun.sleep(40);
      expect(requestAborted).toBe(true);
    } finally {
      mockServer.stop(true);
    }
  });
});
