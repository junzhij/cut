import {
  WORKFLOW_TOOLS,
  type ContextMention,
  type DrawStroke,
  type PendingVideoEdit,
  type SkillInfo,
} from "@cut/shared";
import type { ConversationHistoryTurn } from "./types.js";

export interface PromptBuildInput {
  prompt: string;
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  activeSkills?: string[];
  skillsCatalog?: SkillInfo[];
  playheadTime?: number;
  compositionPath?: string;
  /** Recent prior turns injected as fallback when CLI native resume ID is absent (e.g. after restart or agent switch). */
  conversationHistory?: ConversationHistoryTurn[];
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "0.00s";
  return `${seconds.toFixed(2)}s`;
}

function computeStrokeBoundingBox(strokes: DrawStroke[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
  strokeCount: number;
} | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let hasPoint = false;

  for (const stroke of strokes) {
    for (const pt of stroke.points) {
      hasPoint = true;
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  if (!hasPoint) return null;
  return {
    minX: Math.round(minX),
    minY: Math.round(minY),
    maxX: Math.round(maxX),
    maxY: Math.round(maxY),
    width: Math.round(maxX - minX),
    height: Math.round(maxY - minY),
    strokeCount: strokes.length,
  };
}

function formatPendingEdit(edit: PendingVideoEdit, index: number): string {
  const header = `### Edit #${index + 1} (${edit.kind} @ ${formatTime(edit.time)} in \`${edit.compositionPath}\`)`;
  const lines: string[] = [header];

  if (edit.kind === "select" && edit.element) {
    const el = edit.element;
    lines.push(`- Element: \`<${el.tagName}>\` label="${el.label}"`);
    if (el.handle) lines.push(`- MCP Handle: \`${el.handle}\``);
    if (el.hfId) lines.push(`- data-hf-id: \`${el.hfId}\``);
    if (el.id) lines.push(`- DOM id: \`${el.id}\``);
    if (el.selector) {
      lines.push(
        `- Selector: \`${el.selector}\`${typeof el.selectorIndex === "number" ? ` (occurrence ${el.selectorIndex})` : ""}`,
      );
    }
    lines.push(`- Source file: \`${el.sourceFile}\``);
    lines.push(
      `- Bounding box: x=${Math.round(el.boundingBox.x)}, y=${Math.round(el.boundingBox.y)}, width=${Math.round(el.boundingBox.width)}, height=${Math.round(el.boundingBox.height)}`,
    );
    if (el.textContent !== undefined && el.textContent !== null && el.textContent.trim() !== "") {
      lines.push(`- Current text: ${JSON.stringify(el.textContent)}`);
    }
    if (el.inlineStyles && Object.keys(el.inlineStyles).length > 0) {
      lines.push(`- Inline styles: ${JSON.stringify(el.inlineStyles)}`);
    }
  } else if (edit.kind === "draw") {
    const box = edit.strokes ? computeStrokeBoundingBox(edit.strokes) : null;
    if (box) {
      lines.push(
        `- Drawn stroke region: x=${box.minX}..${box.maxX}, y=${box.minY}..${box.maxY} (${box.width}x${box.height}px across ${box.strokeCount} stroke(s))`,
      );
    }
    if (edit.annotationImagePath) {
      lines.push(`- Annotated frame PNG (inspect visually): \`${edit.annotationImagePath}\``);
    }
    if (edit.annotationImageUrl) {
      lines.push(`- Annotation URL: ${edit.annotationImageUrl}`);
    }
  } else if (edit.kind === "comment") {
    if (edit.pin) {
      lines.push(
        `- Pin coordinates: normalized (${edit.pin.normX.toFixed(3)}, ${edit.pin.normY.toFixed(3)}) | px (${Math.round(edit.pin.x)}, ${Math.round(edit.pin.y)})`,
      );
    }
  } else if (edit.kind === "timeline_range") {
    const end = typeof edit.endTime === "number" ? edit.endTime : edit.time;
    lines.push(`- Timeline range: ${formatTime(edit.time)} to ${formatTime(end)}`);
  } else if (edit.kind === "script_edit" && edit.scriptEdit) {
    const se = edit.scriptEdit;
    const end = typeof edit.endTime === "number" ? edit.endTime : edit.time;
    lines.push(`- Script action: \`${se.action}\``);
    lines.push(`- Time range: ${formatTime(edit.time)} to ${formatTime(end)}`);
    if (se.wordIds.length > 0) {
      lines.push(`- Word IDs: ${se.wordIds.map((id) => `\`${id}\``).join(", ")}`);
    }
    if (se.textSnippet) {
      lines.push(`- Selected transcript text: ${JSON.stringify(se.textSnippet)}`);
    }
    if (se.replacementText) {
      lines.push(`- Replacement text: ${JSON.stringify(se.replacementText)}`);
    }
    if (se.sourceAsset) {
      lines.push(`- Source media asset: \`${se.sourceAsset}\``);
    }
  }

  if (edit.note && edit.note.trim()) {
    lines.push(`- User note: ${edit.note.trim()}`);
  }

  return lines.join("\n");
}

export function buildAgentPrompt(input: PromptBuildInput): string {
  const sections: string[] = [];

  const mentions = input.mentions ?? [];
  const skillNames = new Set<string>(input.activeSkills ?? []);
  for (const mention of mentions) {
    if (mention.kind === "skill" || mention.trigger === "/") {
      const cleanName = mention.value.replace(/^\/+/, "").trim();
      if (cleanName && cleanName !== "clear" && cleanName !== "compact") {
        skillNames.add(cleanName);
      }
    }
  }

  // 0. Prior Conversation History fallback (only supplied when CLI --resume ID was absent)
  const history = (input.conversationHistory ?? []).filter(
    (h) => h.prompt.trim().length > 0 || (h.assistantText && h.assistantText.trim().length > 0),
  );
  if (history.length > 0) {
    const MAX_HISTORY_CHARS = 8000;
    const clip = (text: string, max: number) => {
      const t = text.trim();
      return t.length > max ? `${t.slice(0, max - 1)}…` : t;
    };
    const formatted: string[] = [];
    let totalChars = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const turn = history[i]!;
      const lines: string[] = [`### Prior Turn ${i + 1} (${turn.status})`];
      if (turn.prompt.trim()) {
        lines.push(`User: ${clip(turn.prompt, 900)}`);
      }
      if (turn.toolSummary && turn.toolSummary.length > 0) {
        lines.push(`Tools used: ${turn.toolSummary.slice(0, 12).join(", ")}`);
      }
      if (turn.assistantText && turn.assistantText.trim()) {
        lines.push(`Assistant: ${clip(turn.assistantText, 1200)}`);
      } else if (turn.error) {
        lines.push(`Status note: interrupted (${clip(turn.error, 200)})`);
      }
      const chunk = lines.join("\n");
      if (totalChars + chunk.length > MAX_HISTORY_CHARS && formatted.length > 0) break;
      formatted.unshift(chunk);
      totalChars += chunk.length;
    }
    if (formatted.length > 0) {
      sections.push(
        [
          "## Prior Conversation History (Restored from Cut Session)",
          "The CLI session was started fresh (for example after a server restart or agent switch). Continue seamlessly from the prior turns below:",
          ...formatted,
        ].join("\n\n"),
      );
    }
  }

  // 1. Active Skills & # Workflow Tool Directives
  const skillDirectives: string[] = [];
  if (skillNames.size > 0) {
    const catalogMap = new Map((input.skillsCatalog ?? []).map((s) => [s.name, s]));
    for (const name of skillNames) {
      const info = catalogMap.get(name);
      if (info) {
        skillDirectives.push(
          `- Skill \`${info.name}\` (${info.path}): ${info.description}`,
        );
      } else {
        skillDirectives.push(
          `- Skill \`${name}\`: Follow instructions in \`.agents/skills/${name}/SKILL.md\`.`,
        );
      }
    }
  }

  const workflowDirectives: string[] = [];
  const workflowMap = new Map(WORKFLOW_TOOLS.map((w) => [w.id, w]));
  for (const mention of mentions) {
    if (mention.kind === "tool" || mention.trigger === "#") {
      const toolId = mention.value.replace(/^#+/, "").trim();
      const def = workflowMap.get(toolId);
      if (def) {
        workflowDirectives.push(`- #${def.id} (${def.label}): ${def.promptDirective}`);
      } else {
        workflowDirectives.push(
          `- #${toolId}${mention.detail ? `: ${mention.detail}` : ""}`,
        );
      }
    }
  }

  if (skillDirectives.length > 0 || workflowDirectives.length > 0) {
    const block: string[] = ["## Active Skills & Workflow Directives"];
    if (skillDirectives.length > 0) {
      block.push("### Active HyperFrames Skills", ...skillDirectives);
    }
    if (workflowDirectives.length > 0) {
      block.push("### Requested Workflow Tools", ...workflowDirectives);
    }
    sections.push(block.join("\n"));
  }

  // 2. @ Context Mentions & Current Studio Context
  const contextMentions = mentions.filter(
    (m) => m.trigger === "@" || (m.kind !== "tool" && m.kind !== "skill"),
  );
  if (
    contextMentions.length > 0 ||
    typeof input.playheadTime === "number" ||
    input.compositionPath
  ) {
    const block: string[] = ["## Studio Context"];
    if (input.compositionPath) {
      block.push(`- Active composition: \`${input.compositionPath}\``);
    }
    if (typeof input.playheadTime === "number") {
      block.push(`- Current playhead: ${formatTime(input.playheadTime)}`);
    }
    for (const mention of contextMentions) {
      const metaText =
        mention.meta && Object.keys(mention.meta).length > 0
          ? ` ${JSON.stringify(mention.meta)}`
          : "";
      const roleHint =
        mention.kind === "brand_kit"
          ? " (follow colors, fonts, logo & motion tokens in this file)"
          : mention.kind === "script"
            ? " (word-level timestamps transcript file)"
            : "";
      block.push(
        `- @${mention.kind} (${mention.label}): \`${mention.value}\`${roleHint}${mention.detail ? ` — ${mention.detail}` : ""}${metaText}`,
      );
    }
    sections.push(block.join("\n"));
  }

  // 3. Pending Video Edits
  const edits = input.pendingEdits ?? [];
  if (edits.length > 0) {
    const formattedEdits = edits.map((edit, idx) => formatPendingEdit(edit, idx));
    sections.push(["## Pending Video Edits", ...formattedEdits].join("\n\n"));
  }

  // 4. User Request
  const trimmedPrompt = input.prompt.trim();
  sections.push(`## User Request\n${trimmedPrompt || "(Apply the pending video edits above.)"}`);

  return sections.join("\n\n");
}
