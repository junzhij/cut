import {
  APP_WORKFLOW_TOOLS,
  WORKFLOW_TOOLS,
  type ActiveAppViewContext,
  type ContextMention,
  type DrawStroke,
  type PendingVideoEdit,
  type SessionScope,
  type SkillInfo,
} from "@cut/shared";
import type {
  AppExecutionContext,
  ConversationHistoryTurn,
  ProjectLibraryMediaPointer,
  ProjectReferenceSummaryPointer,
} from "./types.js";

export interface PromptBuildInput {
  scope?: SessionScope;
  prompt: string;
  pendingEdits?: PendingVideoEdit[];
  mentions?: ContextMention[];
  activeSkills?: string[];
  skillsCatalog?: SkillInfo[];
  playheadTime?: number;
  compositionPath?: string;
  /** Present ONLY when the project has a bound Brand Kit (`frame.md`). Omitted/null when unbound (zero injection). */
  boundBrandKit?: { name: string; filePath?: string } | null;
  /** Compact summary of project reference videos (zero injection when empty). */
  projectReferences?: ProjectReferenceSummaryPointer[];
  /** Files in the project that came from the global library (zero injection when count is 0). */
  libraryMedia?: ProjectLibraryMediaPointer;
  /** Application-level context when scope === "app". */
  appContext?: AppExecutionContext | null;
  /** Active user UI surface & selection context when scope === "app". */
  appViewContext?: ActiveAppViewContext | null;
  /** Recent prior turns injected as fallback when CLI native resume ID is absent (e.g. after restart or agent switch). */
  conversationHistory?: ConversationHistoryTurn[];
}

export interface AppPromptBuildInput {
  prompt: string;
  mentions?: ContextMention[];
  activeSkills?: string[];
  skillsCatalog?: SkillInfo[];
  appContext?: AppExecutionContext | null;
  appViewContext?: ActiveAppViewContext | null;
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

export function buildAppAgentPrompt(input: AppPromptBuildInput): string {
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

  // 0. Prior Conversation History fallback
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
      if (turn.prompt.trim()) lines.push(`User: ${clip(turn.prompt, 900)}`);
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
          "## Prior Conversation History (Restored from Cut App Session)",
          "Continue seamlessly from the prior turns below:",
          ...formatted,
        ].join("\n\n"),
      );
    }
  }

  // 1. Active Skills & # App Workflow Tool Directives
  const skillDirectives: string[] = [];
  if (skillNames.size > 0) {
    const catalogMap = new Map((input.skillsCatalog ?? []).map((s) => [s.name, s]));
    for (const name of skillNames) {
      const info = catalogMap.get(name);
      if (info) {
        skillDirectives.push(`- Skill \`${info.name}\` (${info.path}): ${info.description}`);
      } else {
        skillDirectives.push(`- Skill \`${name}\`: Follow instructions in \`.agents/skills/${name}/SKILL.md\`.`);
      }
    }
  }

  const workflowDirectives: string[] = [];
  const allWorkflows = [...APP_WORKFLOW_TOOLS, ...WORKFLOW_TOOLS];
  const workflowMap = new Map(allWorkflows.map((w) => [w.id, w]));
  for (const mention of mentions) {
    if (mention.kind === "tool" || mention.trigger === "#") {
      const toolId = mention.value.replace(/^#+/, "").trim();
      const def = workflowMap.get(toolId);
      if (def) {
        workflowDirectives.push(`- #${def.id} (${def.label}): ${def.promptDirective}`);
      } else {
        workflowDirectives.push(`- #${toolId}${mention.detail ? `: ${mention.detail}` : ""}`);
      }
    }
  }

  if (skillDirectives.length > 0 || workflowDirectives.length > 0) {
    const block: string[] = ["## Active Skills & App Workflow Directives"];
    if (skillDirectives.length > 0) {
      block.push("### Active Skills", ...skillDirectives);
    }
    if (workflowDirectives.length > 0) {
      block.push("### Requested App Workflows", ...workflowDirectives);
    }
    sections.push(block.join("\n"));
  }

  // 2. Cut Application Producer Context
  const producerLines: string[] = [
    "## Cut Application Producer Context",
    "- Role: You are Cut's **Application-Level Producer Agent** (`scope='app'`), operating in isolated workspace `~/.cut/app-agent/` with `cut_app` MCP.",
    "- Boundary & Collaboration: Govern cross-project planning, Global Asset Library curation (`library_*`), Global Brand Kit architecture (`brand_*`), ready-made motion designs (`motion_search`, `motion_get`, `motion_insert`), and 1→N multi-aspect project creation/configuration (`project_manage`, `project_references`, `project_brand`, `project_script`). Do NOT write project `index.html`/CSS directly in `~/.cut/app-agent/`; always delegate concrete canvas HTML/CSS/GSAP coding to project-level sessions via `project_dispatch_task`.",
    "- Safety Policy: Strictly Zero Physical Delete. All reversible mutations are recorded in Cut's App Undo Journal so the user can roll back a turn in one click.",
  ];

  const appCtx = input.appContext;
  if (appCtx) {
    producerLines.push(`### Workspace Overview (${appCtx.totalProjects} project(s))`);
    if (appCtx.recentProjects.length > 0) {
      for (const p of appCtx.recentProjects.slice(0, 12)) {
        const brandPart = p.boundBrandName ? ` · brand="${p.boundBrandName}"` : "";
        const refPart = p.referenceCount ? ` · refs=${p.referenceCount}` : "";
        const runPart = p.hasRunningSession ? " · [RUNNING]" : "";
        producerLines.push(
          `- Project "${p.name}" (\`${p.id}\` · ${p.aspectRatio} · ${p.duration}s · ${p.source}${brandPart}${refPart}${runPart})`,
        );
      }
    } else {
      producerLines.push("- No projects created yet.");
    }

    producerLines.push(
      `### Global Brand Kit Library (${appCtx.brandKits.length} custom kit(s))`,
    );
    if (appCtx.brandKits.length > 0) {
      for (const k of appCtx.brandKits.slice(0, 10)) {
        const palette = k.primaryHexes.length > 0 ? ` · palette=[${k.primaryHexes.join(", ")}]` : "";
        producerLines.push(
          `- Brand Kit "${k.name}" (\`${k.id}\` v${k.version}${palette} · font=${k.displayFont})`,
        );
      }
    } else {
      producerLines.push("- No custom Global Brand Kits yet (official presets remain available via `brand_list_kits`).");
    }

    const lib = appCtx.library;
    const gaps = lib.auditGaps;
    producerLines.push(
      `### Global Asset Library (${lib.totalItems} item(s) across ${lib.roots.length} root(s), ${lib.totalFolders} folder(s))`,
    );
    if (gaps) {
      producerLines.push(
        `- Health gaps: uncategorized=${gaps.uncategorized}, missingDescription=${gaps.missingDescription}, untagged=${gaps.untagged}, duplicateGroups=${gaps.duplicates}`,
      );
    }
  }
  sections.push(producerLines.join("\n"));

  // 3. Active User View Context (surface-aware injection)
  const view = input.appViewContext;
  if (view) {
    const viewLines: string[] = ["## Active User View Context", `- Active UI Surface: \`${view.surface}\``];
    if (view.activeProjectId) {
      viewLines.push(
        `- User's currently open project in Studio Workspace: \`${view.activeProjectId}\`${view.activeProjectName ? ` ("${view.activeProjectName}")` : ""}`,
      );
    }
    if (view.libraryContext) {
      const lc = view.libraryContext;
      if (lc.rootId) {
        viewLines.push(`- Active Library Root: \`${lc.rootId}\`${lc.rootName ? ` ("${lc.rootName}")` : ""}`);
      }
      if (lc.folderId !== undefined) {
        viewLines.push(
          `- Active Library Folder: \`${lc.folderId ?? "__root__"}\`${lc.folderPath ? ` (path: \`${lc.folderPath}\`)` : ""}`,
        );
      }
      if (lc.selectedItemIds && lc.selectedItemIds.length > 0) {
        viewLines.push(
          `- Selected Library Item IDs (${lc.selectedItemIds.length}): ${lc.selectedItemIds.map((id) => `\`${id}\``).join(", ")}`,
        );
      }
      if (lc.activeFilter) {
        viewLines.push(`- Active Library Filter/Search: ${lc.activeFilter}`);
      }
      if (lc.auditGaps) {
        viewLines.push(
          `- Current Library Audit Gaps: uncategorized=${lc.auditGaps.uncategorized}, missingDescription=${lc.auditGaps.missingDescription}, untagged=${lc.auditGaps.untagged}, duplicates=${lc.auditGaps.duplicates}`,
        );
      }
    }
    if (view.brandContext) {
      const bc = view.brandContext;
      if (bc.selectedBrandKitId) {
        viewLines.push(
          `- Selected Global Brand Kit: \`${bc.selectedBrandKitId}\`${bc.selectedBrandName ? ` ("${bc.selectedBrandName}")` : ""}`,
        );
      } else if (bc.selectedPresetId) {
        viewLines.push(
          `- Viewing Official Brand Preset: \`${bc.selectedPresetId}\`${bc.selectedBrandName ? ` ("${bc.selectedBrandName}")` : ""}`,
        );
      }
    }
    sections.push(viewLines.join("\n"));
  }

  // 4. Explicit Global @ Mentions
  const contextMentions = mentions.filter(
    (m) => m.trigger === "@" || (m.kind !== "tool" && m.kind !== "skill"),
  );
  if (contextMentions.length > 0) {
    const mentionLines: string[] = ["## Referenced Global Entities (@ Mentions)"];
    for (const mention of contextMentions) {
      const resolvedDetail = appCtx?.resolveMentionDetail?.(mention);
      const metaText =
        mention.meta && Object.keys(mention.meta).length > 0
          ? ` ${JSON.stringify(mention.meta)}`
          : "";
      const hint =
        mention.kind === "project"
          ? " (Cut project — inspect with `project_get`, configure with `project_references`, `project_brand` and `project_script`, or delegate canvas work with `project_dispatch_task`)"
          : mention.kind === "library_folder"
            ? " (Global Library folder — list or target via `folderId` in `library_search`, `library_manage_folder`, or `library_batch_organize`)"
            : mention.kind === "library"
              ? " (Global Library asset — inspect via `library_get_item` / `library_preview`, curate via `library_batch_organize`, or pass to `importLibraryItemIds` / `referenceLibraryItemIds`)"
              : mention.kind === "brand_kit"
                ? " (Global Brand Kit — inspect with `brand_get_kit`, refine with `brand_upsert_kit`, or bind via `brandKitId`)"
                : "";
      mentionLines.push(
        `- @${mention.kind} (${mention.label}): \`${mention.value}\`${hint}${
          resolvedDetail
            ? ` — ${resolvedDetail}`
            : mention.detail
              ? ` — ${mention.detail}`
              : ""
        }${metaText}`,
      );
    }
    sections.push(mentionLines.join("\n"));
  }

  // 5. User Request
  const trimmedPrompt = input.prompt.trim();
  sections.push(`## User Request\n${trimmedPrompt || "(Execute the requested application workflow.)"}`);

  return sections.join("\n\n");
}

export function buildAgentPrompt(input: PromptBuildInput): string {
  if (input.scope === "app") {
    return buildAppAgentPrompt(input);
  }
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
  const workflowMap = new Map([...WORKFLOW_TOOLS, ...APP_WORKFLOW_TOOLS].map((w) => [w.id, w]));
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
      block.push("### Active Skills", ...skillDirectives);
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
  const boundBrandKit =
    input.boundBrandKit && input.boundBrandKit.name.trim().length > 0
      ? {
          name: input.boundBrandKit.name.trim(),
          filePath: input.boundBrandKit.filePath?.trim() || "frame.md",
        }
      : null;
  const hasExplicitBrandMention =
    boundBrandKit !== null &&
    contextMentions.some(
      (m) => m.kind === "brand_kit" && m.value.trim() === boundBrandKit.filePath,
    );
  const injectBrandPointer = boundBrandKit !== null && !hasExplicitBrandMention;
  const projectRefs = (input.projectReferences ?? []).filter(Boolean);
  const libraryMedia = input.libraryMedia && input.libraryMedia.count > 0 ? input.libraryMedia : null;

  if (
    contextMentions.length > 0 ||
    typeof input.playheadTime === "number" ||
    input.compositionPath ||
    injectBrandPointer ||
    projectRefs.length > 0 ||
    libraryMedia
  ) {
    const block: string[] = ["## Studio Context"];
    if (input.compositionPath) {
      block.push(`- Active composition: \`${input.compositionPath}\``);
    }
    if (typeof input.playheadTime === "number") {
      block.push(`- Current playhead: ${formatTime(input.playheadTime)}`);
    }
    block.push(
      '- Authoring & QA workflow: Edit HTML/CSS architecture and GSAP timelines directly in project source files (`Edit`/`Write`); use `studio_set_text`, `studio_set_style` (`target: "auto" | "rule"`), and `studio_transform` for fast surgical tweaks. Inspect visually and structurally with `studio_frames`, `studio_diagnose`, `studio_layout_snapshot`, `studio_render_preview`, `studio_media_info`, and `studio_audio_markers`; drive review with `studio_playback` and `studio_timeline_markers`; deliver with `studio_export`.',
      '- Footage Inspection & Video Decoder Safety (CRITICAL): NEVER overwrite `index.html` or any composition HTML with a temporary footage review/contact-sheet grid, and NEVER mount more than 4–6 simultaneous `<video>` elements at the same timestamp (dozens of concurrent 4K `<video>` tags exhaust macOS VideoToolbox hardware decoders and cause OOM). To inspect multiple footage clips, ALWAYS use `studio_media_info`, `library_preview` (`mode: "contact_sheet"`), or generate static JPEG contact sheets via `ffmpeg` inside `.cut-cache/` / `.thumbnails/` and read those images directly.',
      '- Application & Global Library (`cut_app` MCP): Browse/search/audit/organize cross-project assets (`library_list_folders`, `library_search`, `library_preview`, `library_audit`, `library_batch_organize`, `library_ingest_files`, `library_manage_roots`, `library_manage_folder`, `library_update_item`), bring into or archive from projects (`library_import_to_project`, several items in one call with `itemIds`; `library_save_from_project`), manage global brand profiles (`brand_list_kits`, `brand_get_kit`, `brand_upsert_kit`), find, read and insert ready-made motion designs (`motion_search`, `motion_get`, `motion_insert`; use these before hand-building a scene, title, transition, chart or effect, and instead of reading template files with shell commands; items of type `recipe` are written methods to follow, and `referenceOnly` designs are to be rebuilt with footage the user has, not inserted), and inspect or configure projects (`project_list`, `project_get`, `project_manage`, `project_list_resources`, `project_references`, `project_brand`, `project_script`, `project_list_sessions`, `project_dispatch_task`).',
    );
    if (injectBrandPointer && boundBrandKit) {
      block.push(
        `- Brand Kit (${boundBrandKit.name}): \`${boundBrandKit.filePath}\` (follow palette, typography, logo, motion pacing & rules in this file)`,
      );
    }
    if (libraryMedia) {
      const where = libraryMedia.indexPath
        ? `read \`${libraryMedia.indexPath}\` for each file's path, title, description, duration & dimensions (full records with tags & notes: \`.media/manifest.jsonl\`; hidden folder, so search tools skip it), or call \`studio_media_info\``
        : "call `studio_media_info` for each file's path, title, description, tags & notes";
      block.push(`- Library files in this project (${libraryMedia.count}): ${where}`);
    }
    if (projectRefs.length > 0) {
      const explicitRefIds = new Set(
        contextMentions
          .filter((m) => m.kind === "reference")
          .map((m) => m.value.replace(/^cut-ref:\/\//, "").trim()),
      );
      const summaryRefs = projectRefs.filter((r) => !explicitRefIds.has(r.id)).slice(0, 8);
      if (summaryRefs.length > 0) {
        block.push(`### Reference Videos (${projectRefs.length})`);
        for (const r of summaryRefs) {
          const pathOrUri = r.storageLocation === "project" ? r.relativePath : `cut-ref://${r.id}`;
          const specs = [
            r.width && r.height ? `${r.width}x${r.height}` : "",
            r.fps ? `${r.fps}fps` : "",
            r.duration ? `${r.duration.toFixed(1)}s` : "",
            r.syncOffsetSec ? `offset=${r.syncOffsetSec}s` : "",
          ]
            .filter(Boolean)
            .join(" ");
          const flags = [
            r.roleTag ? `role=${r.roleTag}` : "",
            r.status === "missing" ? "[MISSING]" : "",
            r.keyframeCount > 0 ? `${r.keyframeCount} keyframes` : "",
          ]
            .filter(Boolean)
            .join(", ");
          block.push(
            `- #${r.index} ${r.label} (\`${r.id}\`, \`${pathOrUri}\`${specs ? ` · ${specs}` : ""}${flags ? ` · ${flags}` : ""})${r.notes ? `: ${r.notes.slice(0, 180)}` : ""}`,
          );
        }
        if (projectRefs.length > 8) {
          block.push(`- …call \`studio_media_info\` to inspect all ${projectRefs.length} reference videos.`);
        }
      }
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
            : mention.kind === "library"
              ? " (global library asset — inspect with `library_get_item`/`library_preview` and materialize via `library_import_to_project` before referencing in HTML)"
              : mention.kind === "library_folder"
                ? " (global library folder — browse assets inside via `library_search` with `folderId`)"
                : mention.kind === "reference"
                ? " (project reference video — inspect details via `studio_media_info` or beats via `studio_audio_markers`)"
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
