import {
  STUDIO_TOOL_DEFINITIONS,
  STUDIO_TOOL_NAMES,
  type McpInvokeResult,
  type StudioMcpToolDefinition,
} from "@cut/shared";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MCP_SERVER_INFO = {
  name: "cut-studio-mcp",
  version: "0.1.0",
} as const;

export type ToolInvoker = (
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

export type ToolLister = () => Promise<readonly StudioMcpToolDefinition[]>;

export interface McpStudioServerOptions {
  invokeTool: ToolInvoker;
  listTools?: ToolLister;
  writeLine: (line: string) => void;
  logError?: (message: string) => void;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

const VALID_TOOL_NAME_SET = new Set<string>(STUDIO_TOOL_NAMES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapMcpInvokeResult(raw: unknown): unknown {
  if (isRecord(raw) && "origin" in raw && "result" in raw) {
    return (raw as unknown as McpInvokeResult).result;
  }
  return raw;
}

function extractIsError(result: unknown): boolean {
  if (isRecord(result) && result.ok === false) {
    return true;
  }
  return false;
}

export function createHttpToolLister(
  env: Record<string, string | undefined> = process.env,
): ToolLister {
  const baseUrl = (env.CUT_MCP_SERVER_URL ?? "").replace(/\/+$/, "");
  const projectId = env.CUT_MCP_PROJECT_ID ?? "";
  const secret = env.CUT_MCP_SECRET ?? "";

  return async () => {
    if (!baseUrl || !projectId) return STUDIO_TOOL_DEFINITIONS;
    const endpoint = `${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/tools`;
    const headers: Record<string, string> = {};
    if (secret) {
      headers["X-Cut-Mcp-Secret"] = secret;
    }
    try {
      const response = await fetch(endpoint, { method: "GET", headers });
      if (!response.ok) return STUDIO_TOOL_DEFINITIONS;
      const parsed = (await response.json()) as { tools?: unknown };
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        return parsed.tools as StudioMcpToolDefinition[];
      }
      return STUDIO_TOOL_DEFINITIONS;
    } catch {
      return STUDIO_TOOL_DEFINITIONS;
    }
  };
}

export function createHttpToolInvoker(env: Record<string, string | undefined> = process.env): ToolInvoker {
  const baseUrl = (env.CUT_MCP_SERVER_URL ?? "").replace(/\/+$/, "");
  const projectId = env.CUT_MCP_PROJECT_ID ?? "";
  const secret = env.CUT_MCP_SECRET ?? "";

  return async (
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    if (!baseUrl) {
      throw new Error("CUT_MCP_SERVER_URL is not configured");
    }
    if (!projectId) {
      throw new Error("CUT_MCP_PROJECT_ID is not configured");
    }

    const endpoint = `${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/invoke`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (secret) {
      headers["X-Cut-Mcp-Secret"] = secret;
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ toolName, args }),
      signal,
    });

    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { ok: false, error: text || `HTTP ${response.status}` };
    }

    if (!response.ok) {
      const errorMsg =
        isRecord(parsed) && typeof parsed.error === "string"
          ? parsed.error
          : `MCP invoke HTTP ${response.status}`;
      return { ok: false, error: errorMsg, status: response.status };
    }

    return parsed;
  };
}

export function createMcpStudioServer(options: McpStudioServerOptions) {
  const {
    invokeTool,
    listTools,
    writeLine,
    logError = (msg) => process.stderr.write(`${msg}\n`),
  } = options;
  const inFlightControllers = new Map<string, AbortController>();
  const dynamicToolNames = new Set<string>();

  async function resolveToolDefinitions(): Promise<readonly StudioMcpToolDefinition[]> {
    if (!listTools) return STUDIO_TOOL_DEFINITIONS;
    try {
      const defs = await listTools();
      dynamicToolNames.clear();
      for (const def of defs) {
        if (def && typeof def.name === "string" && def.name.trim()) {
          dynamicToolNames.add(def.name);
        }
      }
      return defs.length > 0 ? defs : STUDIO_TOOL_DEFINITIONS;
    } catch {
      return STUDIO_TOOL_DEFINITIONS;
    }
  }

  function requestKey(id: string | number | null): string | null {
    if (id === null || id === undefined) return null;
    return `${typeof id}:${String(id)}`;
  }

  function cancelRequest(requestId: string | number | null, reason = "Cancelled by client"): boolean {
    const key = requestKey(requestId);
    if (!key) return false;
    const ac = inFlightControllers.get(key);
    if (!ac) return false;
    inFlightControllers.delete(key);
    ac.abort(new DOMException(reason, "AbortError"));
    return true;
  }

  function cancelAll(reason = "Server shutting down"): void {
    for (const [key, ac] of inFlightControllers.entries()) {
      inFlightControllers.delete(key);
      ac.abort(new DOMException(reason, "AbortError"));
    }
  }

  function sendResponse(response: JsonRpcResponse): void {
    writeLine(JSON.stringify(response));
  }

  function sendResult(id: string | number | null, result: unknown): void {
    sendResponse({ jsonrpc: "2.0", id, result });
  }

  function sendError(
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown,
  ): void {
    sendResponse({
      jsonrpc: "2.0",
      id,
      error: data === undefined ? { code, message } : { code, message, data },
    });
  }

  async function handleMessage(raw: unknown): Promise<void> {
    if (!isRecord(raw) || typeof raw.method !== "string") {
      const id = isRecord(raw) && ("id" in raw) ? (raw.id as string | number | null) : null;
      sendError(id, -32600, "Invalid Request");
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(raw, "id") && raw.id !== undefined;
    const id = hasId ? (raw.id as string | number | null) : null;
    const method = raw.method;
    const params = raw.params;

    // Notifications (no id) must not receive a JSON-RPC response.
    if (!hasId) {
      if (method === "notifications/initialized") {
        return;
      }
      if (method === "notifications/cancelled") {
        if (isRecord(params) && (typeof params.requestId === "string" || typeof params.requestId === "number")) {
          const reason = typeof params.reason === "string" ? params.reason : "Cancelled by client";
          cancelRequest(params.requestId, reason);
        }
        return;
      }
      logError(`[cut-studio-mcp] ignoring notification: ${method}`);
      return;
    }

    try {
      switch (method) {
        case "initialize": {
          sendResult(id, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: {
              tools: {},
            },
            serverInfo: MCP_SERVER_INFO,
          });
          return;
        }

        case "ping": {
          sendResult(id, {});
          return;
        }

        case "tools/list": {
          const definitions = await resolveToolDefinitions();
          const tools = definitions.map((t) => ({
            name: t.name,
            title: t.title,
            description: t.description,
            inputSchema: t.inputSchema,
            annotations: {
              readOnlyHint: t.readOnly,
            },
          }));
          sendResult(id, { tools });
          return;
        }

        case "tools/call": {
          if (!isRecord(params) || typeof params.name !== "string") {
            sendError(id, -32602, "Invalid params: tools/call requires a string 'name'");
            return;
          }

          const toolName = params.name;
          if (!VALID_TOOL_NAME_SET.has(toolName) && !dynamicToolNames.has(toolName)) {
            if (listTools) {
              await resolveToolDefinitions();
            }
          }
          if (!VALID_TOOL_NAME_SET.has(toolName) && !dynamicToolNames.has(toolName)) {
            sendError(id, -32602, `Invalid params: Unknown tool '${toolName}'`);
            return;
          }

          const args = params.arguments === undefined ? {} : params.arguments;
          if (!isRecord(args)) {
            sendError(id, -32602, "Invalid params: 'arguments' must be an object");
            return;
          }

          const ac = new AbortController();
          const key = requestKey(id);
          if (key) inFlightControllers.set(key, ac);
          try {
            const rawResult = await invokeTool(toolName, args, ac.signal);
            const unwrapped = unwrapMcpInvokeResult(rawResult);
            const isError = extractIsError(unwrapped);
            sendResult(id, {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(unwrapped ?? null),
                },
              ],
              isError,
            });
          } catch (err) {
            const isAborted =
              ac.signal.aborted || (err instanceof DOMException && err.name === "AbortError");
            const message = isAborted
              ? "Operation cancelled"
              : err instanceof Error
                ? err.message
                : String(err);
            if (!isAborted) {
              logError(`[cut-studio-mcp] tool '${toolName}' failed: ${message}`);
            }
            sendResult(id, {
              content: [
                {
                  type: "text",
                  text: JSON.stringify(
                    isAborted
                      ? { ok: false, kind: "cancelled", error: message }
                      : { ok: false, error: message },
                  ),
                },
              ],
              isError: true,
            });
          } finally {
            if (key && inFlightControllers.get(key) === ac) {
              inFlightControllers.delete(key);
            }
          }
          return;
        }

        default: {
          sendError(id, -32601, `Method not found: ${method}`);
          return;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logError(`[cut-studio-mcp] internal error handling '${method}': ${message}`);
      sendError(id, -32603, `Internal error: ${message}`);
    }
  }

  async function handleLine(line: string): Promise<void> {
    const trimmed = line.trim();
    if (!trimmed) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, "Parse error");
      return;
    }

    if (Array.isArray(parsed)) {
      if (parsed.length === 0) {
        sendError(null, -32600, "Invalid Request");
        return;
      }
      for (const item of parsed) {
        await handleMessage(item);
      }
      return;
    }

    await handleMessage(parsed);
  }

  return {
    handleMessage,
    handleLine,
    cancelRequest,
    cancelAll,
  };
}
