import type { AgentStreamEvent, PermissionDecision, QueuedTurnItem } from "./agent.js";
import type { McpBridgeStatus, StudioMcpToolDefinition, ToolRehearsalMode } from "./mcp.js";

// Session WebSocket (/ws/session/:sessionId)
export type SessionServerWsMessage =
  | { type: "replay_start"; fromSeq: number; latestSeq: number }
  | { type: "event"; event: AgentStreamEvent }
  | { type: "replay_end"; latestSeq: number; isRunning: boolean; queue: QueuedTurnItem[] }
  | { type: "mcp_status"; status: McpBridgeStatus }
  | { type: "pong"; ts: number }
  | { type: "error"; message: string };

export type SessionClientWsMessage =
  | { type: "ping"; ts: number }
  | { type: "cancel" }
  | { type: "permission_decision"; requestId: string; decision: PermissionDecision };

// Studio WebMCP Bridge WebSocket (/ws/studio-mcp/:projectId)
export type StudioMcpClientWsMessage =
  | {
      type: "register_tools";
      projectId: string;
      tools: string[];
      toolDefinitions?: StudioMcpToolDefinition[];
      compositionPath?: string | null;
      /** Whether the user confirms each change; the server remembers it for when Studio is closed. */
      rehearsalMode?: ToolRehearsalMode;
    }
  | {
      type: "tool_rehearsing";
      callId: string;
      mode: ToolRehearsalMode;
      delayMs?: number;
    }
  | { type: "tool_result"; callId: string; ok: boolean; result?: unknown; error?: string }
  | {
      type: "server_mutation_decision";
      callId: string;
      decision: "accept" | "decline" | "cancel";
    }
  | { type: "selection_snapshot"; selection: Record<string, unknown> | null }
  | { type: "ping"; ts: number };

export type StudioMcpServerWsMessage =
  | { type: "registered"; projectId: string; mode: "browser"; toolCount: number }
  | { type: "tool_invoke"; callId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_cancel"; callId?: string; reason?: string }
  | {
      type: "server_telemetry_pulse";
      toolName: string;
      kind: "scan" | "inspect" | "capture";
      label: string;
      time?: number;
      box?: { x: number; y: number; width: number; height: number };
    }
  | {
      type: "server_mutation_gate";
      callId: string;
      toolName: string;
      args: Record<string, unknown>;
      summary?: string;
    }
  | {
      type: "server_mutation_finished";
      callId: string;
      outcome: "applied" | "declined" | "error";
    }
  | { type: "pong"; ts: number };

// Terminal PTY WebSocket (/ws/terminal/:projectId)
export type TerminalClientWsMessage =
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "ping"; ts: number };

export type TerminalServerWsMessage =
  | { type: "output"; data: string }
  | { type: "ready"; cwd: string; shell: string }
  | { type: "exit"; code: number }
  | { type: "error"; message: string }
  | { type: "pong"; ts: number };
