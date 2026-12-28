export interface StudioMcpToolDefinition {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
}

export type StudioToolName =
  | "studio_look"
  | "studio_select"
  | "studio_seek"
  | "studio_frame"
  | "studio_inspect"
  | "studio_set_text"
  | "studio_set_style"
  | "studio_transform"
  | "studio_add_animation"
  | "studio_update_animation"
  | "studio_add_keyframe"
  | "studio_delete_animation";

export const STUDIO_TOOL_NAMES: readonly StudioToolName[] = [
  "studio_look",
  "studio_select",
  "studio_seek",
  "studio_frame",
  "studio_inspect",
  "studio_set_text",
  "studio_set_style",
  "studio_transform",
  "studio_add_animation",
  "studio_update_animation",
  "studio_add_keyframe",
  "studio_delete_animation",
];

export const STUDIO_TOOL_DEFINITIONS: readonly StudioMcpToolDefinition[] = [
  {
    name: "studio_look",
    title: "Look at the composition",
    readOnly: true,
    description:
      "Read HyperFrames Studio's live state in one call: open project and composition, playhead and duration, current selection, nested scene elements with source-safe handles, and all timeline clips.",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "string",
          maxLength: 128,
          description: "Case-insensitive substring matched against element label, tag, and handle.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Cap the returned elements and clips (default and max 200).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_select",
    title: "Select an element",
    readOnly: false,
    description:
      "Select an element in HyperFrames Studio using its handle from studio_look so the human sees the same selection box and inspector.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "An element handle from studio_look." },
      },
      required: ["handle"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_seek",
    title: "Move the playhead",
    readOnly: false,
    description: "Move the Studio playhead to a specific time in seconds and pause playback.",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Playhead position in seconds." },
      },
      required: ["time"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_frame",
    title: "See the composition",
    readOnly: true,
    description:
      "Render the composition to a PNG at a given time (or current playhead) and return its URL so you can inspect the rendered visual output.",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "number", minimum: 0, description: "Seconds. Omit to capture at current playhead." },
        settleMs: {
          type: "integer",
          minimum: 0,
          maximum: 5000,
          description: "Milliseconds to wait before capturing so recent edits are included.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_inspect",
    title: "Inspect one element",
    readOnly: true,
    description:
      "Inspect one element's resolved styles, inline styles, text fields, bounding box, GSAP animations, and editing capabilities.",
    inputSchema: {
      type: "object",
      properties: {
        handle: {
          type: "string",
          description: "An element handle from studio_look. Omit to inspect the current selection.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "studio_set_text",
    title: "Set an element's text",
    readOnly: false,
    description: "Set one element's text content using its source-safe handle from studio_look.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        text: { type: "string", description: "The new text content." },
        field: { type: "string", description: "Optional text field key from studio_inspect." },
      },
      required: ["handle", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_set_style",
    title: "Set an element's styles",
    readOnly: false,
    description:
      'Set inline CSS styles on one element using its handle, e.g. {"color": "#3ce6ac", "font-size": "64px"}.',
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        styles: {
          type: "object",
          description: "CSS property to value map.",
          additionalProperties: { type: "string" },
        },
      },
      required: ["handle", "styles"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_transform",
    title: "Move, resize or rotate",
    readOnly: false,
    description:
      "Move (x, y), resize (width, height), or rotate (degrees) an element using its handle from studio_look.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        x: { type: "number", description: "New x offset in pixels (must pair with y)." },
        y: { type: "number", description: "New y offset in pixels (must pair with x)." },
        width: { type: "number", minimum: 0, description: "New width (must pair with height)." },
        height: { type: "number", minimum: 0, description: "New height (must pair with width)." },
        rotate: { type: "number", description: "Rotation in degrees." },
      },
      required: ["handle"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_add_animation",
    title: "Add an animation",
    readOnly: false,
    description: "Add a GSAP animation (to/from/set/fromTo) to an element at the current playhead.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        method: { type: "string", enum: ["to", "from", "set", "fromTo"], description: "GSAP method." },
      },
      required: ["handle", "method"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_update_animation",
    title: "Change an animation",
    readOnly: false,
    description: "Update an existing GSAP animation's duration, ease, or start position.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        animationId: { type: "string", description: "An animation id from studio_inspect." },
        duration: { type: "number", minimum: 0, description: "Duration in seconds." },
        ease: { type: "string", description: "GSAP ease string, e.g. power2.out." },
        position: { type: "number", description: "Start position in seconds." },
      },
      required: ["handle", "animationId"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_add_keyframe",
    title: "Add a keyframe",
    readOnly: false,
    description: "Add a keyframe at percent (0-100) to an existing GSAP animation.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        animationId: { type: "string", description: "An animation id from studio_inspect." },
        percent: { type: "number", minimum: 0, maximum: 100, description: "Position 0..100." },
        properties: { type: "object", description: "GSAP properties to animate." },
      },
      required: ["handle", "animationId", "percent", "properties"],
      additionalProperties: false,
    },
  },
  {
    name: "studio_delete_animation",
    title: "Remove an animation",
    readOnly: false,
    description: "Delete a GSAP animation from the target element.",
    inputSchema: {
      type: "object",
      properties: {
        handle: { type: "string", description: "A source-safe element handle from studio_look." },
        animationId: { type: "string", description: "An animation id from studio_inspect." },
      },
      required: ["handle", "animationId"],
      additionalProperties: false,
    },
  },
];

export interface McpBridgeStatus {
  projectId: string;
  mode: "browser" | "headless";
  connectedClients: number;
  registeredTools: string[];
  lastToolCallAt?: number;
}

export interface McpInvokeResult {
  origin: "browser" | "headless";
  result: unknown;
  durationMs: number;
}

export type ToolRehearsalMode = "turbo" | "approve";

const STUDIO_READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(
  STUDIO_TOOL_DEFINITIONS.filter((t) => t.readOnly).map((t) => t.name),
);

const STUDIO_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>(STUDIO_TOOL_NAMES);

export function isKnownStudioTool(toolName: string): toolName is StudioToolName {
  return STUDIO_TOOL_NAME_SET.has(toolName);
}

export function isStudioReadOnlyTool(toolName: string): boolean {
  return STUDIO_READ_ONLY_TOOL_SET.has(toolName);
}
