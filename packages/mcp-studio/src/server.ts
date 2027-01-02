import {
  APP_LEGACY_TOOL_NAMES,
  APP_TOOL_DEFINITIONS,
  APP_TOOL_NAMES,
  CUT_VERSION,
  LIBRARY_TOOL_DEFINITIONS,
  LIBRARY_TOOL_NAMES,
  normalizeToolFailure,
  STUDIO_ALL_CALLABLE_TOOL_NAMES,
  STUDIO_TOOL_DEFINITIONS,
  type McpInvokeResult,
  type StudioMcpToolDefinition,
} from "@cut/shared";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type McpServerScope = "studio" | "app" | "library";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const MCP_SERVER_INFO = {
  name: "cut-studio-mcp",
  version: CUT_VERSION,
} as const;
export const MCP_APP_SERVER_INFO = {
  name: "cut-app-mcp",
  version: CUT_VERSION,
} as const;
export const MCP_LIBRARY_SERVER_INFO = {
  name: "cut-library-mcp",
  version: CUT_VERSION,
} as const;

export function parseMcpScope(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): McpServerScope {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--scope=app" || (arg === "--scope" && argv[i + 1] === "app")) {
      return "app";
    }
    if (arg === "--scope=library" || (arg === "--scope" && argv[i + 1] === "library")) {
      return "library";
    }
    if (arg === "--scope=studio" || (arg === "--scope" && argv[i + 1] === "studio")) {
      return "studio";
    }
  }
  const envScope = (env.CUT_MCP_SCOPE ?? "").trim().toLowerCase();
  if (envScope === "app") return "app";
  if (envScope === "library") return "library";
  return "studio";
}

function isLoopbackUrl(urlStr: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(urlStr);
}

/**
 * Resolves authentication headers for internal/external MCP HTTP calls:
 * 1. In-session ephemeral secret (`CUT_MCP_SECRET` -> `X-Cut-Mcp-Secret`)
 * 2. Explicit persistent master token (`CUT_AUTH_TOKEN` -> `Authorization: Bearer`)
 * 3. Zero-config local token file discovery (`CUT_AUTH_TOKEN_FILE` / `~/.cut/auth.token`) on loopback
 */
export function resolveMcpAuthHeaders(
  env: Record<string, string | undefined>,
  baseUrl: string,
): Record<string, string> {
  const secret = (env.CUT_MCP_SECRET ?? "").trim();
  if (secret) {
    return { "X-Cut-Mcp-Secret": secret };
  }
  const explicitToken = (env.CUT_AUTH_TOKEN ?? "").trim();
  if (explicitToken) {
    return { Authorization: `Bearer ${explicitToken}` };
  }
  if (isLoopbackUrl(baseUrl)) {
    const cutHome = (env.CUT_HOME ?? "").trim() || join(homedir(), ".cut");
    const tokenFile =
      (env.CUT_AUTH_TOKEN_FILE ?? "").trim() ||
      (env.CUT_TOKEN_FILE ?? "").trim() ||
      join(cutHome, "auth.token");
    try {
      if (existsSync(tokenFile)) {
        const diskToken = readFileSync(tokenFile, "utf8").trim();
        if (diskToken) {
          return { Authorization: `Bearer ${diskToken}` };
        }
      }
    } catch {
      // ignore unreadable token file
    }
  }
  return {};
}

export type ToolInvoker = (
  toolName: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;

export type ToolLister = () => Promise<readonly StudioMcpToolDefinition[]>;

export interface McpStudioServerOptions {
  scope?: McpServerScope;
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

const VALID_STUDIO_TOOL_NAME_SET = new Set<string>(STUDIO_ALL_CALLABLE_TOOL_NAMES);
const VALID_APP_TOOL_NAME_SET = new Set<string>([...APP_TOOL_NAMES, ...APP_LEGACY_TOOL_NAMES]);
const VALID_LIBRARY_TOOL_NAME_SET = new Set<string>(LIBRARY_TOOL_NAMES);

interface McpImageBlock {
  type: "image";
  data: string;
  mimeType: string;
}

function splitMcpToolResultContent(unwrapped: unknown): {
  content: Array<{ type: "text"; text: string } | McpImageBlock>;
} {
  if (isRecord(unwrapped) && Array.isArray(unwrapped._mcpImages)) {
    const images: McpImageBlock[] = [];
    for (const rawImg of unwrapped._mcpImages) {
      if (
        isRecord(rawImg) &&
        typeof rawImg.data === "string" &&
        rawImg.data.length > 0 &&
        typeof rawImg.mimeType === "string" &&
        rawImg.mimeType.startsWith("image/")
      ) {
        images.push({
          type: "image",
          data: rawImg.data,
          mimeType: rawImg.mimeType,
        });
      }
    }
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(unwrapped)) {
      if (k !== "_mcpImages") rest[k] = v;
    }
    return {
      content: [
        { type: "text", text: JSON.stringify(rest) },
        ...images,
      ],
    };
  }
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(unwrapped ?? null),
      },
    ],
  };
}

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
  scope: McpServerScope = "studio",
): ToolLister {
  const rawUrl = (env.CUT_MCP_SERVER_URL ?? "").replace(/\/+$/, "");
  const baseUrl = rawUrl || (scope !== "studio" ? "http://127.0.0.1:4310" : "");
  const projectId = env.CUT_MCP_PROJECT_ID ?? "";
  const fallbackDefs =
    scope === "app"
      ? APP_TOOL_DEFINITIONS
      : scope === "library"
        ? LIBRARY_TOOL_DEFINITIONS
        : STUDIO_TOOL_DEFINITIONS;

  return async () => {
    if (!baseUrl) return fallbackDefs;
    if (scope === "studio" && !projectId) return fallbackDefs;
    const endpoint =
      scope === "app"
        ? `${baseUrl}/internal/mcp/app/tools`
        : scope === "library"
          ? `${baseUrl}/internal/mcp/library/tools`
          : `${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/tools`;
    const headers = resolveMcpAuthHeaders(env, baseUrl);
    try {
      const response = await fetch(endpoint, { method: "GET", headers });
      if (!response.ok) return fallbackDefs;
      const parsed = (await response.json()) as { tools?: unknown };
      if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
        return parsed.tools as StudioMcpToolDefinition[];
      }
      return fallbackDefs;
    } catch {
      return fallbackDefs;
    }
  };
}

export function createHttpToolInvoker(
  env: Record<string, string | undefined> = process.env,
  scope: McpServerScope = "studio",
): ToolInvoker {
  const rawUrl = (env.CUT_MCP_SERVER_URL ?? "").replace(/\/+$/, "");
  const baseUrl = rawUrl || (scope !== "studio" ? "http://127.0.0.1:4310" : "");
  const projectId = (env.CUT_MCP_PROJECT_ID ?? "").trim();
  const callerSessionId = (env.CUT_MCP_SESSION_ID ?? "").trim();
  const rawDepth = Number.parseInt(env.CUT_MCP_DISPATCH_DEPTH ?? "0", 10);
  const dispatchDepth = Number.isFinite(rawDepth) && rawDepth > 0 ? rawDepth : 0;

  return async (
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => {
    if (!baseUrl) {
      throw new Error("CUT_MCP_SERVER_URL is not configured");
    }
    if (scope === "studio" && !projectId) {
      throw new Error("CUT_MCP_PROJECT_ID is not configured");
    }

    const endpoint =
      scope === "app"
        ? `${baseUrl}/internal/mcp/app/invoke`
        : scope === "library"
          ? `${baseUrl}/internal/mcp/library/invoke`
          : `${baseUrl}/internal/mcp/${encodeURIComponent(projectId)}/invoke`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...resolveMcpAuthHeaders(env, baseUrl),
    };

    const bodyPayload =
      scope === "app"
        ? {
            toolName,
            args,
            ...(projectId ? { projectId } : {}),
            ...(callerSessionId ? { callerSessionId } : {}),
            ...(dispatchDepth > 0 ? { dispatchDepth } : {}),
          }
        : scope === "library"
          ? { toolName, args, ...(projectId ? { projectId } : {}) }
          : { toolName, args };

    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyPayload),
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
  const scope: McpServerScope = options.scope ?? "studio";
  const serverInfo =
    scope === "app"
      ? MCP_APP_SERVER_INFO
      : scope === "library"
        ? MCP_LIBRARY_SERVER_INFO
        : MCP_SERVER_INFO;
  const fallbackToolDefinitions =
    scope === "app"
      ? APP_TOOL_DEFINITIONS
      : scope === "library"
        ? LIBRARY_TOOL_DEFINITIONS
        : STUDIO_TOOL_DEFINITIONS;
  const staticValidToolSet =
    scope === "app"
      ? VALID_APP_TOOL_NAME_SET
      : scope === "library"
        ? VALID_LIBRARY_TOOL_NAME_SET
        : VALID_STUDIO_TOOL_NAME_SET;
  const {
    invokeTool,
    listTools,
    writeLine,
    logError = (msg) => process.stderr.write(`${msg}\n`),
  } = options;
  const inFlightControllers = new Map<string, AbortController>();
  const dynamicToolNames = new Set<string>();

  async function resolveToolDefinitions(): Promise<readonly StudioMcpToolDefinition[]> {
    if (!listTools) return fallbackToolDefinitions;
    try {
      const defs = await listTools();
      dynamicToolNames.clear();
      for (const def of defs) {
        if (def && typeof def.name === "string" && def.name.trim()) {
          dynamicToolNames.add(def.name);
        }
      }
      return defs.length > 0 ? defs : fallbackToolDefinitions;
    } catch {
      return fallbackToolDefinitions;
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
            serverInfo,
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
          if (!staticValidToolSet.has(toolName) && !dynamicToolNames.has(toolName)) {
            if (listTools) {
              await resolveToolDefinitions();
            }
          }
          if (!staticValidToolSet.has(toolName) && !dynamicToolNames.has(toolName)) {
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
            const unwrapped = normalizeToolFailure(unwrapMcpInvokeResult(rawResult));
            const isError = extractIsError(unwrapped);
            const { content } = splitMcpToolResultContent(unwrapped);
            sendResult(id, {
              content,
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
                      : { ok: false, kind: "failed", error: message },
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
