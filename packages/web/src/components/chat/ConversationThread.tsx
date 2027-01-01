import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentStreamEvent,
  AgentTurn,
  AppTurnActionSummary,
  DispatchedSubtaskTelemetry,
  PendingVideoEdit,
  PermissionDecision,
  PermissionRequestPayload,
} from "@cut/shared";
import { usePlayerStore } from "@cut/studio";
import {
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUpRight,
  Books,
  Brain,
  CaretDown,
  CaretRight,
  Check,
  CheckCircle,
  Clock,
  Copy,
  Cursor,
  FileCode,
  FilmSlate,
  FolderOpen,
  GitDiff,
  GlobeHemisphereWest,
  Lightning,
  Pause,
  Play,
  Prohibit,
  ShieldCheck,
  ShieldWarning,
  Sparkle,
  SpinnerGap,
  Swatches,
  Terminal,
  WarningCircle,
  Wrench,
  X,
  XCircle,
} from "@phosphor-icons/react";
import { copyTextSafe } from "../../lib/clipboard";
import {
  APP_CHAT_STARTERS_EN,
  APP_CHAT_STARTERS_ZH,
  CHAT_STARTERS_EN,
  CHAT_STARTERS_ZH,
  localizePermissionDecision,
  localizePermissionDescription,
  localizeServerError,
  localizeTurnStatus,
  useI18n,
} from "../../lib/i18n";
import {
  localizeRehearsalChipLabel,
  localizeRehearsalTargetLabel,
  localizeRehearsalVerb,
} from "../../lib/rehearsalDescriptor";
import {
  navigateToWorkspaceResource,
  type ResourceNavigationOptions,
} from "../../lib/resourceNavigation";
import { broadcastPlayheadSeek } from "../../lib/windowSync";
import { useAppSessionStore } from "../../stores/appSessionStore";
import { useBrandKitStore } from "../../stores/brandKitStore";
import { useProjectStore } from "../../stores/projectStore";
import { useRehearsalStore } from "../../stores/rehearsalStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { groupEventsByTurn } from "../../lib/turnEvents";
import { useUiStore } from "../../stores/uiStore";
import {
  extractCutAppEntityLinks,
  parseToolObject,
  summarizeToolCallArgs,
} from "../panels/panelUtils";
import { MarkdownView } from "./MarkdownView";
import { classifyWorkspaceLink } from "./workspaceLinkUtils";

interface ToolMediaPreview {
  kind: "image" | "video";
  url: string;
  label?: string;
  width?: number;
  height?: number;
}

interface ToolCallItem {
  key: string;
  name: string;
  args?: unknown;
  status: "running" | "done" | "error" | "declined";
  output?: unknown;
  durationMs?: number;
  mediaPreviews?: ToolMediaPreview[];
}

function unwrapCliToolCall(
  rawName: string,
  rawArgs: unknown,
): { name: string; args: unknown } {
  let name = rawName.trim() || "tool";
  let args = rawArgs;

  // Unwrap Antigravity / generic wrapper calls like call_mcp_tool({ ServerName: "cut_studio", ToolName: "studio_frames", Arguments: {...} })
  if (
    /^call_mcp_tool$/i.test(name) &&
    args &&
    typeof args === "object" &&
    !Array.isArray(args)
  ) {
    const rec = args as Record<string, unknown>;
    const toolName =
      typeof rec.ToolName === "string"
        ? rec.ToolName
        : typeof rec.toolName === "string"
          ? rec.toolName
          : typeof rec.tool === "string"
            ? rec.tool
            : null;
    if (toolName && toolName.trim()) {
      name = toolName.trim();
      args = rec.Arguments ?? rec.arguments ?? rec.args ?? args;
    }
  }

  // Strip CLI MCP server prefixes: mcp__cut_studio__studio_X, mcp__cut_app__project_X, mcp__cut_library__library_X, etc.
  const prefixed =
    /^(?:mcp__cut_(?:studio|app|library)__|cut_(?:studio|app|library)[:/.]|cut_(?:studio|app|library)_(?=(?:studio|library|brand|project)_))((?:studio|library|brand|project)_[a-z0-9_]+)$/i.exec(
      name,
    );
  if (prefixed?.[1]) {
    name = prefixed[1];
  }
  return { name, args };
}

function parseMediaPreviewsFromPayload(
  payload: Record<string, unknown>,
  output: unknown,
): ToolMediaPreview[] {
  const out: ToolMediaPreview[] = [];
  const seen = new Set<string>();
  const add = (item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return;
    const rec = item as Record<string, unknown>;
    const kind = rec.kind === "video" ? "video" : rec.kind === "image" ? "image" : null;
    const url = typeof rec.url === "string" ? rec.url.trim() : "";
    if (!kind || !url || seen.has(url)) return;
    seen.add(url);
    out.push({
      kind,
      url,
      label: typeof rec.label === "string" ? rec.label : undefined,
      width: typeof rec.width === "number" ? rec.width : undefined,
      height: typeof rec.height === "number" ? rec.height : undefined,
    });
  };
  if (Array.isArray(payload.mediaPreviews)) {
    for (const item of payload.mediaPreviews) add(item);
  }
  // Fallback extraction for legacy persisted events without pre-extracted mediaPreviews
  if (out.length === 0 && output !== undefined && output !== null) {
    const rec = parseToolObject(output);
    if (rec) {
      const vid = rec.video as Record<string, unknown> | undefined;
      if (vid && typeof vid.streamUrl === "string") {
        add({ kind: "video", url: vid.streamUrl, label: "Preview clip" });
      }
      const sheet = rec.contactSheet as Record<string, unknown> | undefined;
      if (sheet && typeof sheet.streamUrl === "string") {
        add({ kind: "image", url: sheet.streamUrl, label: "Contact sheet" });
      }
      if (
        typeof rec.previewUrl === "string" &&
        rec.previewUrl.startsWith("/api/cut/library/items/")
      ) {
        add({
          kind: "image",
          url: rec.previewUrl,
          label: typeof rec.title === "string" ? rec.title : "Library preview",
        });
      }
      if (
        typeof rec.streamUrl === "string" &&
        /\.(?:jpg|jpeg|png|webp|gif|svg)(?:[?#]|$)/i.test(rec.streamUrl)
      ) {
        add({ kind: "image", url: rec.streamUrl });
      }
    }
  }
  return out;
}

function isDeclinedPayload(output: unknown): boolean {
  if (!output) return false;
  if (typeof output === "string") {
    const trimmed = output.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return isDeclinedPayload(JSON.parse(trimmed));
      } catch {
        // fall through to marker check
      }
    }
    return (
      trimmed.includes('"declined":true') ||
      trimmed.includes('"kind":"declined"') ||
      /declined by user during rehearsal/i.test(trimmed)
    );
  }
  if (Array.isArray(output)) {
    return output.some((item) => isDeclinedPayload(item));
  }
  if (typeof output === "object") {
    const rec = output as Record<string, unknown>;
    if (rec.declined === true || rec.kind === "declined") return true;
    if (typeof rec.text === "string" && isDeclinedPayload(rec.text)) return true;
    if (rec.content !== undefined && isDeclinedPayload(rec.content)) return true;
    if (rec.result !== undefined && isDeclinedPayload(rec.result)) return true;
  }
  return false;
}

interface TurnRenderData {
  thinking: string;
  text: string;
  toolCalls: ToolCallItem[];
  permissions: PermissionRequestPayload[];
  subtasks: DispatchedSubtaskTelemetry[];
  appSummary: AppTurnActionSummary | null;
}

function buildTurnData(
  turn: AgentTurn,
  turnEvents: AgentStreamEvent[],
  globalPermissions: PermissionRequestPayload[],
): TurnRenderData {
  let thinking = "";
  let text = "";
  const toolCalls: ToolCallItem[] = [];
  const toolMap = new Map<string, ToolCallItem>();
  const permMap = new Map<string, PermissionRequestPayload>();
  const subtaskMap = new Map<string, DispatchedSubtaskTelemetry>();
  let appSummary: AppTurnActionSummary | null = turn.appSummary ?? null;

  for (const ev of turnEvents) {
    if (ev.type === "thinking_delta") {
      const delta = typeof ev.payload.delta === "string"
        ? ev.payload.delta
        : typeof ev.payload.text === "string"
          ? ev.payload.text
          : "";
      thinking += delta;
    } else if (ev.type === "text_delta") {
      const delta = typeof ev.payload.delta === "string"
        ? ev.payload.delta
        : typeof ev.payload.text === "string"
          ? ev.payload.text
          : "";
      text += delta;
    } else if (ev.type === "tool_call_start") {
      const key = String(
        ev.payload.toolCallId ?? ev.payload.callId ?? ev.payload.id ?? `seq-${ev.seq}`,
      );
      const unwrapped = unwrapCliToolCall(
        String(ev.payload.toolName ?? ev.payload.name ?? "tool"),
        ev.payload.args ?? ev.payload.input,
      );
      const item: ToolCallItem = {
        key,
        name: unwrapped.name,
        args: unwrapped.args,
        status: "running",
      };
      toolMap.set(key, item);
      toolCalls.push(item);
    } else if (ev.type === "tool_call_result") {
      const key = String(
        ev.payload.toolCallId ?? ev.payload.callId ?? ev.payload.id ?? "",
      );
      const unwrapped = unwrapCliToolCall(
        String(ev.payload.toolName ?? ev.payload.name ?? "tool"),
        undefined,
      );
      const name = unwrapped.name;
      const ok = ev.payload.ok !== false && !ev.payload.isError;
      const output = ev.payload.result ?? ev.payload.output ?? ev.payload.error;
      const mediaPreviews = parseMediaPreviewsFromPayload(ev.payload, output);
      const declined = !ok && isDeclinedPayload(output);
      const resolvedStatus: ToolCallItem["status"] = ok
        ? "done"
        : declined
          ? "declined"
          : "error";
      const existing =
        (key && toolMap.get(key)) ||
        [...toolCalls].reverse().find((t) => t.name === name && t.status === "running");
      if (existing) {
        existing.status = resolvedStatus;
        existing.output = output;
        existing.durationMs =
          typeof ev.payload.durationMs === "number" ? ev.payload.durationMs : undefined;
        if (mediaPreviews.length > 0) existing.mediaPreviews = mediaPreviews;
      } else {
        toolCalls.push({
          key: key || `res-${ev.seq}`,
          name,
          status: resolvedStatus,
          output,
          durationMs:
            typeof ev.payload.durationMs === "number" ? ev.payload.durationMs : undefined,
          ...(mediaPreviews.length > 0 ? { mediaPreviews } : {}),
        });
      }
    } else if (ev.type === "permission_request") {
      const reqId = String(ev.payload.requestId ?? "");
      if (reqId) {
        permMap.set(reqId, {
          requestId: reqId,
          turnId: turn.id,
          toolName: String(ev.payload.toolName ?? "tool"),
          command: typeof ev.payload.command === "string" ? ev.payload.command : undefined,
          filePath: typeof ev.payload.filePath === "string" ? ev.payload.filePath : undefined,
          description: typeof ev.payload.description === "string" ? ev.payload.description : "",
          riskLevel: ev.payload.riskLevel === "high" ? "high" : "medium",
          status: "pending",
        });
      }
    } else if (ev.type === "permission_resolved") {
      const reqId = String(ev.payload.requestId ?? "");
      const existing = permMap.get(reqId);
      if (existing && ev.payload.decision) {
        existing.status = ev.payload.decision as PermissionDecision;
      }
    } else if (ev.type === "subtask_progress") {
      const sub = ev.payload as unknown as DispatchedSubtaskTelemetry;
      if (sub && typeof sub.projectId === "string" && typeof sub.childSessionId === "string") {
        if (sub.dispatchId) {
          subtaskMap.set(`disp:${sub.dispatchId}`, sub);
        } else {
          const pendingKey = `${sub.childSessionId}:${sub.projectId}:head`;
          const concreteKey = `${sub.childSessionId}:${sub.projectId}:${
            String(sub.childTurnId ?? "").startsWith("pending_") ? "head" : sub.childTurnId
          }`;
          if (concreteKey !== pendingKey && subtaskMap.has(pendingKey)) {
            subtaskMap.delete(pendingKey);
          }
          subtaskMap.set(concreteKey, sub);
        }
      }
    } else if (ev.type === "app_turn_summary") {
      const sum = (ev.payload.summary ?? ev.payload) as AppTurnActionSummary | undefined;
      if (sum && typeof sum.totalActions === "number") {
        appSummary = turn.appSummary?.rolledBack ? turn.appSummary : sum;
      }
    }
  }

  // Fallback synthesis if project_dispatch_task completed before any subtask_progress event was stored
  if (subtaskMap.size === 0) {
    for (const tc of toolCalls) {
      if (tc.name !== "project_dispatch_task" || tc.status !== "done") continue;
      const out = parseToolObject(tc.output);
      if (!out || typeof out.projectId !== "string" || typeof out.sessionId !== "string") continue;
      const sessObj =
        out.session && typeof out.session === "object"
          ? (out.session as Record<string, unknown>)
          : null;
      const key = `${out.sessionId}:${out.projectId}:${String(out.turnId ?? "head")}`;
      subtaskMap.set(key, {
        childTurnId: String(out.turnId ?? key),
        childSessionId: out.sessionId,
        parentSessionId: turn.sessionId,
        parentTurnId: turn.id,
        projectId: out.projectId,
        projectName: String(sessObj?.title ?? out.projectId),
        aspectRatio: "16:9",
        prompt: "",
        status: sessObj?.isRunning ? "running" : "completed",
        workspaceUrl:
          typeof out.workspaceUrl === "string"
            ? out.workspaceUrl
            : `/#project/${encodeURIComponent(out.projectId)}`,
        updatedAt: turn.createdAt,
      });
    }
  }

  // Merge authoritative globalPermissions (in case resolved via REST before stream catches up)
  for (const gp of globalPermissions) {
    if (gp.turnId === turn.id) {
      permMap.set(gp.requestId, gp);
    }
  }

  if (turn.status === "rolled_back" && appSummary && !appSummary.rolledBack) {
    appSummary = { ...appSummary, rolledBack: true };
  }

  return {
    thinking,
    text,
    toolCalls,
    permissions: Array.from(permMap.values()),
    subtasks: Array.from(subtaskMap.values()),
    appSummary,
  };
}

const TOOL_ARG_PATH_KEYS = [
  "path",
  "file_path",
  "filePath",
  "projectPath",
  "targetPath",
  "target",
  "assetPath",
  "relPath",
  "sourcePath",
  "file",
] as const;

function extractToolArgFilePaths(
  args: unknown,
  projectDir: string | null | undefined,
  filePaths: readonly string[],
): string[] {
  let obj: Record<string, unknown> | null = null;
  if (args && typeof args === "object" && !Array.isArray(args)) {
    obj = args as Record<string, unknown>;
  } else if (typeof args === "string" && args.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = null;
    }
  }
  if (!obj) return [];

  const found: string[] = [];
  const seen = new Set<string>();
  const ctx = { projectDir, filePaths };
  for (const key of TOOL_ARG_PATH_KEYS) {
    const val = obj[key];
    if (typeof val !== "string" || !val.trim()) continue;
    const classified = classifyWorkspaceLink(val.trim(), ctx);
    if (classified.status === "project_file" && !seen.has(classified.relativePath)) {
      seen.add(classified.relativePath);
      found.push(classified.relativePath);
    }
  }
  return found.slice(0, 3);
}

function ToolCallCapsule({
  item,
  projectId,
  projectDir,
  filePaths,
  onNavigateResource,
  onOpenProject,
}: {
  item: ToolCallItem;
  projectId: string | null;
  projectDir: string | null;
  filePaths: readonly string[];
  onNavigateResource: (opts: Omit<ResourceNavigationOptions, "projectId" | "standalone">) => void;
  onOpenProject?: (projectId: string) => void;
}) {
  const { l } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const argPreview = useMemo(() => summarizeToolCallArgs(item.args), [item.args]);
  const argFilePaths = useMemo(
    () => (projectId ? extractToolArgFilePaths(item.args, projectDir, filePaths) : []),
    [item.args, projectId, projectDir, filePaths],
  );
  const appLinks = useMemo(
    () => extractCutAppEntityLinks(item.name, item.args, item.output, projectId, item.status),
    [item.name, item.args, item.output, projectId, item.status],
  );
  const hasActionChips =
    argFilePaths.length > 0 ||
    Boolean(appLinks.libraryItemId || appLinks.brandKitId || appLinks.targetProject);

  return (
    <div
      className="rounded-md overflow-hidden transition-colors"
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border)",
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--cut-surface2)]"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {item.status === "running" ? (
            <SpinnerGap
              size={12}
              className="animate-spin shrink-0"
              style={{ color: "var(--cut-accent-blue)" }}
            />
          ) : item.status === "declined" ? (
            <Prohibit
              size={12}
              weight="bold"
              className="shrink-0"
              style={{ color: "var(--cut-accent-amber)" }}
            />
          ) : item.status === "error" ? (
            <XCircle
              size={12}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-red)" }}
            />
          ) : (
            <CheckCircle
              size={12}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-green)" }}
            />
          )}
          <Wrench size={11} style={{ color: "var(--cut-text-tertiary)" }} className="shrink-0" />
          <span
            className="text-[11.5px] cut-mono font-medium shrink-0"
            style={{ color: "var(--cut-heading)" }}
          >
            {item.name}
          </span>
          {!expanded && argPreview && (
            <span
              className="text-[10.5px] cut-mono truncate"
              style={{ color: "var(--cut-text-tertiary)" }}
              title={argPreview}
            >
              {argPreview}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {item.status === "declined" && (
            <span
              className="text-[9.5px] cut-mono uppercase px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
                color: "var(--cut-accent-amber)",
              }}
            >
              {l("已拒绝", "declined")}
            </span>
          )}
          {typeof item.durationMs === "number" && (
            <span className="text-[10px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
              {item.durationMs}ms
            </span>
          )}
          {expanded ? (
            <CaretDown size={11} style={{ color: "var(--cut-text-tertiary)" }} />
          ) : (
            <CaretRight size={11} style={{ color: "var(--cut-text-tertiary)" }} />
          )}
        </div>
      </button>

      {hasActionChips && (
        <div
          className="px-2.5 py-1 flex flex-wrap items-center gap-1"
          style={{ borderTop: "1px solid var(--cut-border)" }}
        >
          {argFilePaths.map((relPath) => (
            <button
              key={relPath}
              type="button"
              data-tool-file-chip={relPath}
              onClick={() => onNavigateResource({ path: relPath })}
              title={l(`定位文件：${relPath}`, `Reveal file: ${relPath}`)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] cut-mono transition-colors hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border-light)",
                color: "var(--cut-accent-blue)",
              }}
            >
              <FileCode size={10} className="shrink-0" />
              <span className="truncate max-w-[200px]">{relPath}</span>
            </button>
          ))}
          {appLinks.libraryItemId && (
            <button
              type="button"
              data-tool-library-chip={appLinks.libraryItemId}
              onClick={() =>
                useUiStore.getState().openLibraryStudio({ initialItemId: appLinks.libraryItemId })
              }
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] cut-mono transition-colors hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
                color: "var(--cut-accent-amber)",
              }}
            >
              <Books size={10} className="shrink-0" />
              <span>{l("在全局库查看", "View in Library")}</span>
            </button>
          )}
          {appLinks.brandKitId && (
            <button
              type="button"
              data-tool-brand-chip={appLinks.brandKitId}
              onClick={() => useUiStore.getState().openBrandKitStudio(appLinks.brandKitId)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] cut-mono transition-colors hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border-light)",
                color: "var(--cut-accent-purple)",
              }}
            >
              <Swatches size={10} className="shrink-0" />
              <span>{l("查看品牌规范", "View Brand Kit")}</span>
            </button>
          )}
          {appLinks.targetProject && (
            <button
              type="button"
              data-tool-project-chip={appLinks.targetProject.id}
              onClick={() => {
                const ui = useUiStore.getState();
                if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
                if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
                if (onOpenProject) {
                  onOpenProject(appLinks.targetProject!.id);
                } else {
                  window.location.hash = `#project/${encodeURIComponent(appLinks.targetProject!.id)}`;
                }
              }}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] cut-mono transition-colors hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--cut-accent-green-light)",
                border: "1px solid var(--cut-accent-green-border)",
                color: "var(--cut-accent-green)",
              }}
            >
              <ArrowUpRight size={10} className="shrink-0" />
              <span className="truncate max-w-[180px]">
                {appLinks.targetProject.name
                  ? l(`打开工程：${appLinks.targetProject.name}`, `Open: ${appLinks.targetProject.name}`)
                  : l("打开目标工程", "Open Project")}
              </span>
            </button>
          )}
        </div>
      )}

      {item.mediaPreviews && item.mediaPreviews.length > 0 && (
        <div
          className="px-2.5 py-2 flex flex-col gap-2"
          style={{ borderTop: "1px solid var(--cut-border)" }}
          data-tool-media-previews={item.name}
        >
          {item.mediaPreviews.map((media, idx) => {
            const mediaClassified = projectId
              ? classifyWorkspaceLink(media.url, { projectDir, filePaths })
              : null;
            const revealRelPath =
              mediaClassified?.status === "project_file" ? mediaClassified.relativePath : null;

            return media.kind === "video" ? (
              <div key={`${media.url}-${idx}`} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  {media.label && (
                    <div
                      className="text-[10px] cut-mono truncate"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {media.label}
                    </div>
                  )}
                  {revealRelPath && (
                    <button
                      type="button"
                      data-tool-media-reveal={revealRelPath}
                      onClick={() => onNavigateResource({ path: revealRelPath, kind: "media" })}
                      className="inline-flex items-center gap-1 text-[10px] cut-mono hover:underline shrink-0 cursor-pointer"
                      style={{ color: "var(--cut-accent-blue)" }}
                    >
                      <FolderOpen size={10} />
                      {l("定位", "Reveal")}
                    </button>
                  )}
                </div>
                <video
                  src={media.url}
                  controls
                  playsInline
                  preload="metadata"
                  className="w-full max-h-[220px] rounded border bg-black"
                  style={{ borderColor: "var(--cut-border)" }}
                />
              </div>
            ) : (
              <div key={`${media.url}-${idx}`} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  {media.label && (
                    <div
                      className="text-[10px] cut-mono truncate"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {media.label}
                    </div>
                  )}
                  {revealRelPath && (
                    <button
                      type="button"
                      data-tool-media-reveal={revealRelPath}
                      onClick={() => onNavigateResource({ path: revealRelPath, kind: "media" })}
                      className="inline-flex items-center gap-1 text-[10px] cut-mono hover:underline shrink-0 cursor-pointer"
                      style={{ color: "var(--cut-accent-blue)" }}
                    >
                      <FolderOpen size={10} />
                      {l("定位", "Reveal")}
                    </button>
                  )}
                </div>
                <a
                  href={media.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block group"
                >
                  <img
                    src={media.url}
                    alt={media.label ?? item.name}
                    loading="lazy"
                    className="w-full max-h-[260px] object-contain rounded border bg-black/60 transition-opacity group-hover:opacity-95"
                    style={{ borderColor: "var(--cut-border)" }}
                  />
                </a>
              </div>
            );
          })}
        </div>
      )}

      {expanded && (
        <div
          className="px-2.5 py-2 text-[11px] cut-mono space-y-1.5 overflow-x-auto"
          style={{
            borderTop: "1px solid var(--cut-border)",
            color: "var(--cut-text-secondary)",
          }}
        >
          {item.args !== undefined && (
            <div>
              <div className="text-[10px] uppercase mb-0.5" style={{ color: "var(--cut-text-tertiary)" }}>
                {l("输入参数", "Input")}
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all">
                {typeof item.args === "string" ? item.args : JSON.stringify(item.args, null, 2)}
              </pre>
            </div>
          )}
          {item.output !== undefined && (
            <div>
              <div className="text-[10px] uppercase mb-0.5" style={{ color: "var(--cut-text-tertiary)" }}>
                {l("返回结果", "Output")}
              </div>
              <pre className="m-0 whitespace-pre-wrap break-all max-h-[160px] overflow-y-auto cut-scroll">
                {typeof item.output === "string"
                  ? item.output
                  : JSON.stringify(item.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PermissionApprovalCard({
  req,
  onResolve,
}: {
  req: PermissionRequestPayload;
  onResolve: (decision: PermissionDecision) => void;
}) {
  const { locale, l } = useI18n();
  const isPending = req.status === "pending";
  const isHigh = req.riskLevel === "high";

  return (
    <div
      className="rounded-lg p-3 space-y-2.5"
      style={{
        background: isPending ? "var(--cut-surface2)" : "var(--cut-bg)",
        border: `1px solid ${
          isPending
            ? isHigh
              ? "var(--cut-accent-red-border)"
              : "var(--cut-accent-amber-border)"
            : "var(--cut-border)"
        }`,
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldWarning
            size={15}
            weight="fill"
            className="shrink-0"
            style={{
              color: isHigh ? "var(--cut-accent-red)" : "var(--cut-accent-amber)",
            }}
          />
          <span
            className="text-[12px] font-semibold truncate"
            style={{ color: "var(--cut-heading)" }}
          >
            {l("需要权限审批", "Permission Required")} ·{" "}
            <span className="cut-mono">{req.toolName}</span>
          </span>
        </div>

        <span
          className="text-[10px] cut-mono px-1.5 py-0.5 rounded uppercase shrink-0"
          style={{
            background: isPending
              ? isHigh
                ? "var(--cut-accent-red-light)"
                : "var(--cut-accent-amber-light)"
              : "var(--cut-surface2)",
            color: isPending
              ? isHigh
                ? "var(--cut-accent-red)"
                : "var(--cut-accent-amber)"
              : "var(--cut-text-secondary)",
          }}
        >
          {isPending
            ? isHigh
              ? l("高风险", "high risk")
              : l("中风险", "medium risk")
            : localizePermissionDecision(req.status, locale)}
        </span>
      </div>

      <p className="text-[12px]" style={{ color: "var(--cut-text)" }}>
        {localizePermissionDescription(req.description, locale)}
      </p>

      {(req.command || req.filePath) && (
        <div
          className="px-2.5 py-1.5 rounded text-[11px] cut-mono break-all flex items-center gap-1.5"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
            color: "var(--cut-text-secondary)",
          }}
        >
          <Terminal size={12} className="shrink-0" />
          <span>{req.command || req.filePath}</span>
        </div>
      )}

      {isPending && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={() => onResolve("allow_once")}
            className="cut-btn-primary h-7 px-2.5 text-[11.5px]"
          >
            {l("允许本次", "Allow Once")}
          </button>
          <button
            type="button"
            onClick={() => onResolve("allow_session")}
            className="cut-btn-secondary h-7 px-2.5 text-[11.5px]"
          >
            {l("本会话允许", "Allow for Session")}
          </button>
          <button
            type="button"
            onClick={() => onResolve("deny")}
            className="h-7 px-2.5 rounded-md text-[11.5px] font-medium"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            {l("拒绝", "Deny")}
          </button>
        </div>
      )}
    </div>
  );
}

function AttachedEditPreview({
  edit,
  index,
  projectId,
}: {
  edit: PendingVideoEdit;
  index: number;
  projectId: string | null;
}) {
  const { l } = useI18n();
  const kindLabel =
    edit.kind === "select"
      ? l("元素", "select")
      : edit.kind === "draw"
        ? l("涂鸦", "draw")
        : edit.kind === "comment"
          ? l("批注", "comment")
          : edit.kind === "timeline_range"
            ? l("时间段", "timeline_range")
            : l("脚本剪辑", "script_edit");
  return (
    <div
      className="flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px]"
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border)",
      }}
    >
      {edit.annotationImageUrl && (
        <img
          src={edit.annotationImageUrl}
          alt={l(`画面批注 ${index + 1}`, `Annotation ${index + 1}`)}
          className="w-10 h-7 rounded object-cover shrink-0"
          style={{ border: "1px solid var(--cut-border)" }}
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="cut-mono font-medium shrink-0" style={{ color: "var(--cut-accent-green)" }}>
            #{index + 1} {kindLabel}
          </span>
          <button
            type="button"
            onClick={() => {
              usePlayerStore.getState().requestSeek(edit.time);
              if (projectId) broadcastPlayheadSeek(projectId, edit.time);
            }}
            title={l(`跳转到 ${edit.time.toFixed(2)}s`, `Seek to ${edit.time.toFixed(2)}s`)}
            className="cut-mono text-[10px] hover:underline shrink-0"
            style={{ color: "var(--cut-text-tertiary)" }}
          >
            @ {edit.time.toFixed(2)}s
            {edit.kind === "timeline_range" && typeof edit.endTime === "number"
              ? `–${edit.endTime.toFixed(2)}s`
              : ""}
          </button>
          {edit.element && (
            <span className="cut-mono truncate" style={{ color: "var(--cut-text-secondary)" }}>
              &lt;{edit.element.tagName}&gt; {edit.element.label}
            </span>
          )}
        </div>
        {edit.note && (
          <div className="truncate mt-0.5" style={{ color: "var(--cut-text)" }}>
            {edit.note}
          </div>
        )}
      </div>
    </div>
  );
}

function InlineRehearsalCard() {
  const { locale, l } = useI18n();
  const {
    mode,
    queue,
    remoteQueuedCount,
    paused,
    remainingMs,
    totalDelayMs,
    acceptActive,
    declineActive,
    togglePause,
  } = useRehearsalStore();
  const active = queue[0];
  if (!active) return null;

  const isApplying = active.status === "applying";
  const queuedCount = Math.max(0, queue.length - 1, remoteQueuedCount);
  const ratio =
    mode === "turbo" && totalDelayMs > 0
      ? Math.max(0, Math.min(1, remainingMs / totalDelayMs))
      : 1;
  const countdownSec = (Math.max(0, remainingMs) / 1000).toFixed(1);
  const localizedVerb = localizeRehearsalVerb(active.descriptor.toolName, active.descriptor.verb, locale);

  return (
    <div
      data-thread-rehearsal-card="true"
      className="rounded-lg overflow-hidden"
      style={{
        background: "var(--cut-surface2)",
        border: `1px solid ${
          isApplying
            ? "var(--cut-accent-green-border)"
            : mode === "approve"
              ? "var(--cut-accent-amber-border)"
              : "var(--cut-accent-blue-border)"
        }`,
      }}
    >
      <div className="px-2.5 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            {mode === "turbo" ? (
              <Lightning
                size={12}
                weight="fill"
                className="shrink-0"
                style={{ color: "var(--cut-accent-green)" }}
              />
            ) : (
              <Cursor
                size={12}
                weight="fill"
                className="shrink-0"
                style={{ color: "var(--cut-accent-amber)" }}
              />
            )}
            <span
              className="text-[11px] font-semibold truncate"
              style={{ color: "var(--cut-heading)" }}
            >
              {localizedVerb}
            </span>
            <span
              className="text-[10px] cut-mono truncate"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              {localizeRehearsalTargetLabel(active.descriptor.targetLabel, locale)}
            </span>
            {queuedCount > 0 && (
              <span
                className="text-[9.5px] cut-mono px-1 py-0.5 rounded shrink-0"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
                title={l(`队列中还有 ${queuedCount} 项操作等待预演`, `${queuedCount} more operation(s) queued`)}
              >
                +{queuedCount}
              </span>
            )}
          </div>

          <span
            className="text-[9.5px] cut-mono uppercase px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
            style={{
              background:
                !isApplying && (mode === "approve" || paused)
                  ? "var(--cut-accent-amber-light)"
                  : "var(--cut-accent-green-light)",
              color:
                !isApplying && (mode === "approve" || paused)
                  ? "var(--cut-accent-amber)"
                  : "var(--cut-accent-green)",
            }}
          >
            {isApplying
              ? l("应用中…", "Applying…")
              : mode === "approve"
                ? l("等待按 A 确认", "Awaiting A")
                : paused
                  ? l(`已暂停 ${countdownSec}s`, `Paused ${countdownSec}s`)
                  : l(`极速 ${countdownSec}s`, `Turbo ${countdownSec}s`)}
          </span>
        </div>

        {active.descriptor.chips.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {active.descriptor.chips.slice(0, 4).map((chip, idx) => (
              <span
                key={idx}
                className="inline-flex items-center gap-1 text-[10px] cut-mono px-1.5 py-0.5 rounded"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                <span style={{ color: "var(--cut-text-tertiary)" }}>
                  {localizeRehearsalChipLabel(chip.label, locale)}
                </span>
                {chip.swatch && (
                  <span
                    className="w-2.5 h-2.5 rounded-full inline-block border border-white/30"
                    style={{ background: chip.swatch }}
                  />
                )}
                {chip.after && <span style={{ color: "var(--cut-heading)" }}>{chip.after}</span>}
              </span>
            ))}
          </div>
        )}

        {!isApplying && (
          <div className="flex flex-wrap items-center gap-1.5">
            {mode === "turbo" && (
              <button
                type="button"
                data-thread-rehearsal-pause="true"
                data-paused={paused ? "true" : "false"}
                onClick={() => togglePause()}
                title={paused ? l("恢复倒计时 (P)", "Resume countdown (P)") : l("暂停倒计时 (P)", "Pause countdown (P)")}
                aria-label={paused ? l("恢复极速倒计时", "Resume turbo countdown") : l("暂停极速倒计时", "Pause turbo countdown")}
                className="cut-rehearsal-pause-btn h-6 px-1.5 rounded text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition-colors"
              >
                {paused ? <Play size={11} weight="fill" /> : <Pause size={11} weight="fill" />}
                <kbd className={paused ? "cut-kbd-amber" : "cut-kbd"}>P</kbd>
              </button>
            )}
            <button
              type="button"
              data-thread-rehearsal-accept="true"
              onClick={() => acceptActive()}
              className="cut-rehearsal-accept-btn h-6 px-2.5 rounded text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity hover:opacity-90"
            >
              <Check size={11} weight="bold" />
              <span>{mode === "turbo" ? l("立即应用", "Apply Now") : l("接受", "Accept")}</span>
              <kbd className="cut-kbd-accept">A</kbd>
            </button>
            <button
              type="button"
              data-thread-rehearsal-decline="true"
              onClick={() => declineActive()}
              className="cut-rehearsal-decline-btn h-6 px-2.5 rounded text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-opacity hover:opacity-90"
            >
              <X size={11} weight="bold" />
              <span>{l("拒绝", "Decline")}</span>
              <kbd className="cut-kbd-decline">D</kbd>
            </button>
          </div>
        )}
      </div>

      {/* Synchronized countdown bar */}
      <div className="h-[2px] w-full" style={{ background: "var(--cut-border)" }}>
        {mode === "turbo" && !isApplying ? (
          <div
            className="h-full"
            style={{
              width: `${(ratio * 100).toFixed(1)}%`,
              background: paused ? "var(--cut-accent-amber)" : "var(--cut-accent-green)",
              transition: paused ? "none" : "width 60ms linear",
            }}
          />
        ) : (
          <div
            className={`h-full w-full ${isApplying ? "" : "cut-rehearsal-shimmer"}`}
            style={{
              background: isApplying ? "var(--cut-accent-green)" : "var(--cut-accent-amber)",
            }}
          />
        )}
      </div>
    </div>
  );
}

function DispatchedTaskCard({
  subtask,
  onOpenProject,
}: {
  subtask: DispatchedSubtaskTelemetry;
  onOpenProject?: (projectId: string) => void;
}) {
  const { locale, isZh, l } = useI18n();
  const [resolvingPermId, setResolvingPermId] = useState<string | null>(null);
  const projects = useProjectStore((s) => s.projects);
  const liveProject = projects.find((p) => p.id === subtask.projectId);
  const displayName = liveProject?.name ?? subtask.projectName ?? subtask.projectId;
  const aspect = liveProject?.aspectRatio ?? subtask.aspectRatio ?? "16:9";

  const isRunning = subtask.status === "running" || subtask.status === "queued";
  const isWaitingPerm = subtask.status === "waiting_permission";
  const isDone = subtask.status === "completed";
  const isFailed = subtask.status === "failed";

  const handleOpen = () => {
    const ui = useUiStore.getState();
    if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
    if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
    if (onOpenProject) {
      onOpenProject(subtask.projectId);
    } else {
      window.location.hash = `#project/${encodeURIComponent(subtask.projectId)}`;
    }
  };

  return (
    <div
      data-testid={`dispatched-subtask-card-${subtask.projectId}`}
      data-subtask-status={subtask.status}
      className="rounded-lg p-2.5 space-y-2 transition-colors"
      style={{
        background: "var(--cut-surface2)",
        border: `1px solid ${
          isWaitingPerm
            ? "var(--cut-accent-amber-border)"
            : isFailed
              ? "var(--cut-accent-red-border)"
              : isDone
                ? "var(--cut-accent-green-border)"
                : "var(--cut-border-light)"
        }`,
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {isRunning ? (
            <SpinnerGap
              size={13}
              className="animate-spin shrink-0"
              style={{ color: "var(--cut-accent-blue)" }}
            />
          ) : isWaitingPerm ? (
            <ShieldWarning
              size={13}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-amber)" }}
            />
          ) : isFailed ? (
            <XCircle
              size={13}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-red)" }}
            />
          ) : (
            <CheckCircle
              size={13}
              weight="fill"
              className="shrink-0"
              style={{ color: "var(--cut-accent-green)" }}
            />
          )}
          <span
            className="text-[10px] cut-mono px-1.5 py-0.5 rounded font-semibold shrink-0"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-heading)",
            }}
          >
            {aspect}
          </span>
          <span
            className="text-[12px] font-semibold truncate"
            style={{ color: "var(--cut-heading)" }}
            title={displayName}
          >
            {displayName}
          </span>
        </div>

        <span
          className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
          style={{
            background: isWaitingPerm
              ? "var(--cut-accent-amber-light)"
              : isFailed
                ? "var(--cut-accent-red-light)"
                : isDone
                  ? "var(--cut-accent-green-light)"
                  : "var(--cut-accent-blue-light)",
            color: isWaitingPerm
              ? "var(--cut-accent-amber)"
              : isFailed
                ? "var(--cut-accent-red)"
                : isDone
                  ? "var(--cut-accent-green)"
                  : "var(--cut-accent-blue)",
          }}
        >
          {subtask.status === "queued"
            ? l("排队待执行", "Queued")
            : subtask.status === "running"
              ? l("导演制作中…", "Directing…")
              : subtask.status === "waiting_permission"
                ? l("等待权限确认", "Awaiting Approval")
                : subtask.status === "completed"
                  ? l("制作完成", "Completed")
                  : subtask.status === "failed"
                    ? l("执行失败", "Failed")
                    : l("已取消", "Cancelled")}
        </span>
      </div>

      {/* Live Tool / Diff / Preview Telemetry */}
      {(subtask.activeToolName ||
        (subtask.toolCount ?? 0) > 0 ||
        subtask.diffSummary ||
        subtask.assistantPreview ||
        subtask.thinkingPreview ||
        subtask.error) && (
        <div
          className="px-2 py-1.5 rounded text-[11px] space-y-1"
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 cut-mono text-[10.5px]">
            <span className="inline-flex items-center gap-1 min-w-0" style={{ color: "var(--cut-text-secondary)" }}>
              <Wrench size={10} className="shrink-0" style={{ color: "var(--cut-text-tertiary)" }} />
              <span className="truncate">
                {subtask.activeToolName
                  ? l(`正在调用 ${subtask.activeToolName}`, `Running ${subtask.activeToolName}`)
                  : (subtask.toolCount ?? 0) > 0
                    ? l(`已执行 ${subtask.toolCount} 次画布工具`, `${subtask.toolCount} tool call(s)`)
                    : l("子项目导演会话已就绪", "Director session active")}
              </span>
            </span>

            {subtask.diffSummary && subtask.diffSummary.files.length > 0 && (
              <span className="inline-flex items-center gap-1.5 shrink-0">
                <span style={{ color: "var(--cut-text-tertiary)" }}>
                  {isZh ? `${subtask.diffSummary.files.length} 文件` : `${subtask.diffSummary.files.length}f`}
                </span>
                <span style={{ color: "var(--cut-accent-green)" }}>
                  +{subtask.diffSummary.totalAdditions}
                </span>
                <span style={{ color: "var(--cut-accent-red)" }}>
                  -{subtask.diffSummary.totalDeletions}
                </span>
              </span>
            )}
          </div>

          {subtask.error ? (
            <div className="text-[11px] line-clamp-2" style={{ color: "var(--cut-accent-red)" }}>
              {subtask.error}
            </div>
          ) : subtask.assistantPreview || subtask.thinkingPreview ? (
            <div
              className="text-[11px] line-clamp-2 leading-snug"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              {subtask.assistantPreview || subtask.thinkingPreview}
            </div>
          ) : null}
        </div>
      )}

      {/* Child Subtask Inline Permission Banner */}
      {isWaitingPerm && subtask.pendingPermission && (
        <div
          data-testid={`subtask-permission-banner-${subtask.projectId}`}
          className="px-2.5 py-2 rounded-md space-y-1.5 text-[11px]"
          style={{
            background: "var(--cut-accent-amber-light)",
            border: "1px solid var(--cut-accent-amber-border)",
            color: "var(--cut-accent-amber)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold">
              {l(
                `子项目请求执行 ${subtask.pendingPermission.toolName}`,
                `Child project requests ${subtask.pendingPermission.toolName}`,
              )}
            </span>
            <span className="text-[10px] cut-mono uppercase shrink-0">
              {subtask.pendingPermission.riskLevel === "high"
                ? l("高风险", "high risk")
                : l("中风险", "medium risk")}
            </span>
          </div>
          {subtask.pendingPermission.description && (
            <div className="text-[11px] leading-snug" style={{ color: "var(--cut-text)" }}>
              {localizePermissionDescription(subtask.pendingPermission.description, locale)}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            {(
              [
                {
                  decision: "allow_once" as const,
                  label: l("允许本次", "Allow Once"),
                  testId: "subtask-perm-allow-once",
                  primary: true,
                },
                {
                  decision: "allow_session" as const,
                  label: l("本会话允许", "Allow Session"),
                  testId: "subtask-perm-allow-session",
                  primary: false,
                },
                {
                  decision: "deny" as const,
                  label: l("拒绝", "Deny"),
                  testId: "subtask-perm-deny",
                  primary: false,
                },
              ] as const
            ).map((btn) => {
              const reqId = subtask.pendingPermission!.requestId;
              const busy = resolvingPermId === reqId;
              return (
                <button
                  key={btn.decision}
                  type="button"
                  data-testid={btn.testId}
                  disabled={busy}
                  onClick={() => {
                    if (busy) return;
                    setResolvingPermId(reqId);
                    void useAppSessionStore
                      .getState()
                      .resolveChildSubtaskPermission(
                        subtask.childSessionId,
                        reqId,
                        btn.decision,
                      )
                      .finally(() => {
                        setResolvingPermId((cur) => (cur === reqId ? null : cur));
                      });
                  }}
                  className={`${
                    btn.primary ? "cut-btn-primary" : "cut-btn-secondary"
                  } h-6 px-2 text-[10.5px] disabled:opacity-50`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center justify-end">
        <button
          type="button"
          data-testid={`dispatched-open-project-${subtask.projectId}`}
          onClick={handleOpen}
          className="cut-btn-secondary h-6 px-2.5 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
          style={{ color: "var(--cut-heading)" }}
        >
          <FilmSlate size={11} style={{ color: "var(--cut-accent-green)" }} />
          <span>{l("进入工作台预览", "Open in Studio")}</span>
          <ArrowUpRight size={11} />
        </button>
      </div>
    </div>
  );
}

function MatrixDeliverableGroup({
  subtasks,
  onOpenProject,
}: {
  subtasks: DispatchedSubtaskTelemetry[];
  onOpenProject?: (projectId: string) => void;
}) {
  const { l } = useI18n();
  if (subtasks.length === 0) return null;
  if (subtasks.length === 1) {
    return <DispatchedTaskCard subtask={subtasks[0]!} onOpenProject={onOpenProject} />;
  }

  const completedCount = subtasks.filter((s) => s.status === "completed").length;
  const pct = Math.round((completedCount / subtasks.length) * 100);

  return (
    <div
      data-testid="matrix-deliverable-group"
      className="rounded-xl p-2.5 space-y-2"
      style={{
        background: "var(--cut-bg)",
        border: "1px solid var(--cut-border-light)",
      }}
    >
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span
          className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold"
          style={{ color: "var(--cut-heading)" }}
        >
          <FilmSlate size={13} weight="fill" style={{ color: "var(--cut-accent-green)" }} />
          <span>
            {l(
              `1→${subtasks.length} 多规格套片交付矩阵`,
              `1→${subtasks.length} Multi-Aspect Deliverable Suite`,
            )}
          </span>
        </span>
        <span className="text-[10.5px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
          {l(`已完成 ${completedCount}/${subtasks.length}`, `${completedCount}/${subtasks.length} done`)}
        </span>
      </div>

      <div className="h-1 rounded-full overflow-hidden" style={{ background: "var(--cut-surface2)" }}>
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${Math.max(8, pct)}%`,
            background: "var(--cut-accent-green)",
          }}
        />
      </div>

      <div className="space-y-2">
        {subtasks.map((sub) => (
          <DispatchedTaskCard
            key={
              sub.dispatchId
                ? `disp:${sub.dispatchId}`
                : `${sub.childSessionId}:${sub.projectId}:${sub.childTurnId}`
            }
            subtask={sub}
            onOpenProject={onOpenProject}
          />
        ))}
      </div>
    </div>
  );
}

function AppTurnActionSummaryCard({
  scope,
  summary,
  isRunning,
  isRolledBack,
  undoing,
  onUndo,
}: {
  scope: "project" | "app";
  summary: AppTurnActionSummary;
  isRunning: boolean;
  isRolledBack: boolean;
  undoing: boolean;
  onUndo: () => void;
}) {
  const { isZh, l } = useI18n();
  const rolledBack = isRolledBack || Boolean(summary.rolledBack);
  // A project turn has its own undo button, which covers these changes too
  const canRollback = scope === "app" && !isRunning && !rolledBack && summary.reversibleCount > 0;
  const c = summary.counts;

  const chips: string[] = [];
  if (c.libraryItemsOrganized > 0) {
    chips.push(l(`整理 ${c.libraryItemsOrganized} 项素材`, `${c.libraryItemsOrganized} assets organized`));
  }
  if (c.foldersCreated > 0) {
    chips.push(l(`新建 ${c.foldersCreated} 个目录`, `${c.foldersCreated} folders created`));
  }
  if (c.foldersUpdated > 0) {
    chips.push(l(`调整 ${c.foldersUpdated} 个目录`, `${c.foldersUpdated} folders updated`));
  }
  if (c.brandKitsCreated > 0) {
    chips.push(l(`新建 ${c.brandKitsCreated} 套品牌`, `${c.brandKitsCreated} brand kit created`));
  }
  if (c.brandKitsUpdated > 0) {
    chips.push(l(`更新 ${c.brandKitsUpdated} 套品牌`, `${c.brandKitsUpdated} brand kit updated`));
  }
  if (c.projectsCreated > 0) {
    chips.push(l(`新建 ${c.projectsCreated} 个工程`, `${c.projectsCreated} projects created`));
  }
  if (c.projectsUpdated > 0) {
    chips.push(l(`更新 ${c.projectsUpdated} 个工程`, `${c.projectsUpdated} projects updated`));
  }
  if (c.projectsConfigured > 0) {
    chips.push(l(`配置 ${c.projectsConfigured} 项工程资产`, `${c.projectsConfigured} project configs`));
  }
  if (c.tasksDispatched > 0) {
    chips.push(l(`派发 ${c.tasksDispatched} 个子任务`, `${c.tasksDispatched} tasks dispatched`));
  }
  if (c.filesIngested > 0) {
    chips.push(l(`入库 ${c.filesIngested} 项文件`, `${c.filesIngested} files ingested`));
  }

  // The entries name what was touched, e.g. which other project
  const shown =
    scope === "project" && isZh
      ? [
          ...summary.entries.slice(0, 6).map((entry) => entry.label),
          ...(summary.entries.length > 6 ? [`等 ${summary.entries.length} 项`] : []),
        ]
      : chips;

  return (
    <div
      data-testid="app-turn-summary-card"
      data-rolled-back={rolledBack ? "true" : "false"}
      className="rounded-lg p-2.5 space-y-2"
      style={{
        background: rolledBack ? "var(--cut-accent-amber-light)" : "var(--cut-bg)",
        border: `1px solid ${
          rolledBack ? "var(--cut-accent-amber-border)" : "var(--cut-border)"
        }`,
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold"
          style={{ color: rolledBack ? "var(--cut-accent-amber)" : "var(--cut-heading)" }}
        >
          <ShieldCheck
            size={13}
            weight="fill"
            style={{
              color: rolledBack ? "var(--cut-accent-amber)" : "var(--cut-accent-green)",
            }}
          />
          <span>
            {rolledBack
              ? l("已回退此轮可逆变更", "Reversible actions rolled back")
              : scope === "project"
                ? l("本轮还改动了资料库、品牌或项目配置", "Library, brand & project settings changed")
                : l("本轮统筹变更记录", "App Turn Action Journal")}
          </span>
        </span>

        {canRollback && (
          <button
            type="button"
            data-testid="app-turn-undo-btn"
            disabled={undoing}
            onClick={onUndo}
            className="cut-btn-secondary h-6 px-2.5 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
            style={{ color: "var(--cut-heading)" }}
          >
            <ArrowCounterClockwise size={11} />
            <span>{undoing ? l("正在回退…", "Rolling back…") : l("回退此轮操作", "Undo This Turn")}</span>
          </button>
        )}
      </div>

      {shown.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {shown.map((chip, idx) => (
            <span
              key={idx}
              className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded"
              style={{
                background: "var(--cut-surface2)",
                border: "1px solid var(--cut-border)",
                color: "var(--cut-text-secondary)",
              }}
            >
              {chip}
            </span>
          ))}
        </div>
      )}

      {rolledBack && summary.nonReversibleCount > 0 && (
        <div className="text-[10.5px]" style={{ color: "var(--cut-text-secondary)" }}>
          {l(
            "注：新建工程与新入库文件已按「物理零删除」原则安全保留。",
            "Note: Newly created projects and ingested files were safely preserved under Zero Physical Delete.",
          )}
        </div>
      )}
    </div>
  );
}

/** Memoized: while one turn streams, the finished ones above it must not be drawn again. */
const TurnItem = memo(function TurnItem({
  turn,
  scope = "project",
  projectId,
  projectDir,
  filePaths,
  standalone,
  events,
  pendingPermissions,
  showInlineRehearsal,
  onUndo,
  onResolvePermission,
  onReusePrompt,
  onOpenProject,
  onNotice,
}: {
  turn: AgentTurn;
  scope?: "project" | "app";
  projectId: string | null;
  projectDir: string | null;
  filePaths: readonly string[];
  standalone?: boolean;
  events: AgentStreamEvent[];
  pendingPermissions: PermissionRequestPayload[];
  showInlineRehearsal: boolean;
  onUndo: (turnId: string) => Promise<void>;
  onResolvePermission: (requestId: string, decision: PermissionDecision) => Promise<void>;
  onReusePrompt: (prompt: string) => void;
  onOpenProject?: (projectId: string) => void;
  onNotice: (message: string) => void;
}) {
  const { locale, isZh, l } = useI18n();
  const handleNavigateResource = useCallback(
    (opts: Omit<ResourceNavigationOptions, "projectId" | "standalone">) => {
      if (!projectId) return;
      void navigateToWorkspaceResource({
        ...opts,
        projectId,
        standalone,
      }).then((outcome) => {
        if (outcome.message) onNotice(outcome.message);
      });
    },
    [projectId, standalone, onNotice],
  );
  const data = useMemo(
    () => buildTurnData(turn, events, pendingPermissions),
    [turn, events, pendingPermissions],
  );
  const [thinkingOpen, setThinkingOpen] = useState(turn.status === "running");
  const thinkingManualRef = useRef(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [copiedReply, setCopiedReply] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const isRunning = turn.status === "running";
  const isRolledBack = turn.status === "rolled_back";
  const isCancelledAutoRolledBack =
    turn.status === "cancelled" &&
    Boolean(turn.preSnapshotOid) &&
    turn.postSnapshotOid === turn.preSnapshotOid &&
    Boolean(turn.diffSummary && turn.diffSummary.files.length > 0);
  const canUndoProject =
    !isRunning && !isRolledBack && !isCancelledAutoRolledBack && Boolean(turn.preSnapshotOid);
  const canUndoApp =
    scope === "app" &&
    !isRunning &&
    !isRolledBack &&
    Boolean(data.appSummary && !data.appSummary.rolledBack && data.appSummary.reversibleCount > 0);
  const canUndo = scope === "app" ? canUndoApp : canUndoProject;

  // Auto-collapse Thinking once a running turn finishes unless user manually toggled it
  useEffect(() => {
    if (!thinkingManualRef.current) {
      setThinkingOpen(isRunning);
    }
  }, [isRunning]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopyReply = () => {
    if (!data.text) return;
    void copyTextSafe(data.text).then((ok) => {
      if (!ok) return;
      setCopiedReply(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedReply(false);
        copyTimerRef.current = null;
      }, 1500);
    });
  };

  return (
    <div className="space-y-2.5" data-turn-status={turn.status}>
      {/* User Prompt Card */}
      <div
        className="group rounded-lg p-3 space-y-2 relative"
        style={{
          background: "var(--cut-surface2)",
          border: "1px solid var(--cut-border)",
          boxShadow: "var(--cut-shadow-sm)",
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span
            className="text-[10px] cut-mono uppercase tracking-wider font-medium"
            style={{ color: "var(--cut-text-tertiary)" }}
          >
            {scope === "app" ? l("总制片指令", "Producer Brief") : l("导演指令", "Prompt")}
          </span>
          {turn.prompt && (
            <button
              type="button"
              onClick={() => onReusePrompt(turn.prompt)}
              className="cut-btn-ghost h-5 px-1.5 text-[10px] inline-flex items-center gap-1 opacity-75 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
              title={l("填入输入框再次编辑发送", "Load prompt back into composer")}
            >
              <ArrowUpRight size={10} />
              {l("复用", "Reuse")}
            </button>
          )}
        </div>

        {turn.mentions.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {turn.mentions.map((m) => {
              const isLibrary = m.kind === "library";
              const isLibraryFolder = m.kind === "library_folder";
              const isGlobalBrand = m.kind === "brand_kit" && m.value !== "frame.md";
              const isTargetProject = m.kind === "project";
              const isReference = m.kind === "reference";
              const isProjectResource =
                m.kind === "asset" || m.kind === "file" || m.kind === "composition";
              if (isLibrary && m.value) {
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind="library"
                    onClick={() =>
                      useUiStore
                        .getState()
                        .openLibraryStudio({ mode: "manage", initialItemId: m.value })
                    }
                    title={l("在全局资源库中查看", "Inspect in Global Library")}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-purple)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              if (isLibraryFolder && m.value) {
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind="library_folder"
                    onClick={() =>
                      useUiStore
                        .getState()
                        .openLibraryStudio({ mode: "manage", initialFolderId: m.value })
                    }
                    title={l("在全局资源库中打开此目录", "Open folder in Global Library")}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-amber)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              if (isGlobalBrand && m.value) {
                const cleanBrandId = m.value.startsWith("preset:") ? null : m.value;
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind="brand_kit"
                    onClick={() => useUiStore.getState().openBrandKitStudio(cleanBrandId)}
                    title={l("在全局品牌库中查看", "Inspect in Brand Kit Studio")}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-purple)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              if (isTargetProject && m.value) {
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind="project"
                    onClick={() => {
                      const ui = useUiStore.getState();
                      if (ui.libraryStudioOpen) ui.setLibraryStudioOpen(false);
                      if (ui.brandKitStudioOpen) ui.setBrandKitStudioOpen(false);
                      if (onOpenProject) onOpenProject(m.value);
                      else window.location.hash = `#project/${encodeURIComponent(m.value)}`;
                    }}
                    title={l("打开视频工程", "Open video project")}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-green)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              if (isReference && m.value && projectId) {
                const refId = m.value.replace(/^cut-ref:\/\//, "").trim();
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind="reference"
                    onClick={() =>
                      handleNavigateResource({
                        path: "",
                        kind: "reference",
                        referenceId: refId || undefined,
                      })
                    }
                    title={l("在参考视频面板中定位", "Focus in Reference Video panel")}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-blue)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              if (isProjectResource && m.value && projectId) {
                return (
                  <button
                    key={m.id}
                    type="button"
                    data-mention-chip-kind={m.kind}
                    onClick={() =>
                      handleNavigateResource({
                        path: m.value,
                        kind: m.kind === "asset" ? "media" : "auto",
                      })
                    }
                    title={l(`定位到项目资源：${m.value}`, `Reveal project resource: ${m.value}`)}
                    className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded transition-colors hover:brightness-110 cursor-pointer"
                    style={{
                      background: "var(--cut-surface)",
                      border: "1px solid var(--cut-border-light)",
                      color: "var(--cut-accent-blue)",
                    }}
                  >
                    {m.trigger}
                    {m.label}
                  </button>
                );
              }
              return (
                <span
                  key={m.id}
                  className="text-[10.5px] cut-mono px-1.5 py-0.5 rounded"
                  style={{
                    background: "var(--cut-surface)",
                    border: "1px solid var(--cut-border)",
                    color: "var(--cut-accent-blue)",
                  }}
                >
                  {m.trigger}
                  {m.label}
                </span>
              );
            })}
          </div>
        )}

        <div
          className="text-[13px] whitespace-pre-wrap leading-relaxed break-words"
          style={{ color: "var(--cut-heading)" }}
        >
          {turn.prompt ||
            (scope === "app"
              ? l("（已提交总制片工作流指令）", "(Submitted application workflow)")
              : l("（已提交待处理的视频编辑指令）", "(Applied pending video edits)"))}
        </div>

        {turn.pendingEdits.length > 0 && (
          <div className="space-y-1 pt-1">
            {turn.pendingEdits.map((ed, idx) => (
              <AttachedEditPreview key={ed.id || idx} edit={ed} index={idx} projectId={projectId} />
            ))}
          </div>
        )}
      </div>

      {/* Assistant Output */}
      <div className="cut-thread-rail space-y-2">
        {/* Thinking block */}
        {data.thinking && (
          <div
            className="rounded-md overflow-hidden"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <button
              type="button"
              aria-expanded={thinkingOpen}
              onClick={() => {
                thinkingManualRef.current = true;
                setThinkingOpen((v) => !v);
              }}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] transition-colors hover:bg-[var(--cut-surface2)]"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              <span className="inline-flex items-center gap-1.5 cut-mono min-w-0">
                <Brain size={12} className="shrink-0" />
                <span className="truncate">{l("思考过程", "Thinking")}</span>
                {isRunning && (
                  <span
                    className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
                    style={{ background: "var(--cut-accent-green)" }}
                  />
                )}
              </span>
              {thinkingOpen ? <CaretDown size={11} /> : <CaretRight size={11} />}
            </button>
            {thinkingOpen && (
              <div
                className="px-2.5 py-2 text-[11.5px] whitespace-pre-wrap leading-relaxed max-h-[180px] overflow-y-auto cut-scroll"
                style={{
                  borderTop: "1px solid var(--cut-border)",
                  color: "var(--cut-text-secondary)",
                }}
              >
                {data.thinking}
              </div>
            )}
          </div>
        )}

        {/* Tool Calls */}
        {data.toolCalls.length > 0 && (
          <div className="space-y-1">
            {data.toolCalls.map((tc) => (
              <ToolCallCapsule
                key={tc.key}
                item={tc}
                projectId={projectId}
                projectDir={projectDir}
                filePaths={filePaths}
                onNavigateResource={handleNavigateResource}
                onOpenProject={onOpenProject}
              />
            ))}
          </div>
        )}

        {/* Dispatched Child Project Progress Cards / 1→N Deliverable Matrix */}
        {data.subtasks.length > 0 && (
          <MatrixDeliverableGroup subtasks={data.subtasks} onOpenProject={onOpenProject} />
        )}

        {/* Live Rehearsal Preview Action Card while turn is executing Studio MCP calls */}
        {showInlineRehearsal && <InlineRehearsalCard />}

        {/* Permission Cards */}
        {data.permissions.map((perm) => (
          <PermissionApprovalCard
            key={perm.requestId}
            req={perm}
            onResolve={(d) => onResolvePermission(perm.requestId, d)}
          />
        ))}

        {/* Assistant Markdown Text */}
        {data.text ? (
          <div className="px-0.5">
            <MarkdownView
              content={data.text}
              projectId={projectId}
              projectDir={projectDir}
              standalone={standalone}
              onNotice={onNotice}
            />
          </div>
        ) : isRunning ? (
          <div className="flex items-center gap-2 text-[12px] py-1" style={{ color: "var(--cut-text-secondary)" }}>
            <SpinnerGap size={13} className="animate-spin" style={{ color: "var(--cut-accent-green)" }} />
            <span className="cut-mono">
              {scope === "app"
                ? l("总制片正在统筹调度中…", "Producer orchestrating…")
                : l("智能体正在创作中…", "Agent working…")}
            </span>
          </div>
        ) : null}

        {/* App Turn Action Summary & One-Click Undo Journal Card */}
        {data.appSummary && data.appSummary.totalActions > 0 && (
          <AppTurnActionSummaryCard
            scope={scope}
            summary={data.appSummary}
            isRunning={isRunning}
            isRolledBack={isRolledBack}
            undoing={undoing}
            onUndo={() => {
              setUndoing(true);
              void onUndo(turn.id).finally(() => setUndoing(false));
            }}
          />
        )}

        {/* Error */}
        {turn.error && (
          <div
            className="flex items-start gap-2 rounded-md px-2.5 py-2 text-[12px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            <WarningCircle size={14} className="shrink-0 mt-0.5" />
            <span>{localizeServerError(turn.error, locale)}</span>
          </div>
        )}

        {/* Turn Diff Summary */}
        {turn.diffSummary && turn.diffSummary.files.length > 0 && (
          <div
            className="rounded-md overflow-hidden"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <button
              type="button"
              aria-expanded={diffOpen}
              onClick={() => setDiffOpen((v) => !v)}
              className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] cut-mono transition-colors hover:bg-[var(--cut-surface2)]"
            >
              <span className="inline-flex items-center gap-1.5" style={{ color: "var(--cut-text)" }}>
                <GitDiff size={12} style={{ color: "var(--cut-text-secondary)" }} />
                {isCancelledAutoRolledBack
                  ? isZh
                    ? `已自动回滚 ${turn.diffSummary.files.length} 个未完成改动文件`
                    : `Auto-reverted ${turn.diffSummary.files.length} temporary file${turn.diffSummary.files.length === 1 ? "" : "s"}`
                  : isZh
                    ? `已修改 ${turn.diffSummary.files.length} 个文件`
                    : `${turn.diffSummary.files.length} file${turn.diffSummary.files.length === 1 ? "" : "s"} changed`}
              </span>
              <span className="flex items-center gap-2">
                <span style={{ color: "var(--cut-accent-green)" }}>
                  +{turn.diffSummary.totalAdditions}
                </span>
                <span style={{ color: "var(--cut-accent-red)" }}>
                  -{turn.diffSummary.totalDeletions}
                </span>
                {diffOpen ? <CaretDown size={11} /> : <CaretRight size={11} />}
              </span>
            </button>
            {diffOpen && (
              <div
                className="px-2.5 py-1.5 space-y-1 text-[11px] cut-mono"
                style={{ borderTop: "1px solid var(--cut-border)" }}
              >
                {turn.diffSummary.files.map((f) => (
                  <div key={f.path} className="flex items-center justify-between gap-2">
                    {projectId ? (
                      <button
                        type="button"
                        data-turn-diff-file={f.path}
                        onClick={() => handleNavigateResource({ path: f.path, kind: "code" })}
                        title={l(`在代码编辑器中打开：${f.path}`, `Open in Code Editor: ${f.path}`)}
                        className="truncate text-left hover:underline cursor-pointer"
                        style={{ color: "var(--cut-accent-blue)" }}
                      >
                        {f.path}
                      </button>
                    ) : (
                      <span className="truncate" style={{ color: "var(--cut-text-secondary)" }}>
                        {f.path}
                      </span>
                    )}
                    <span className="shrink-0 flex items-center gap-1.5">
                      <span style={{ color: "var(--cut-accent-green)" }}>+{f.additions}</span>
                      <span style={{ color: "var(--cut-accent-red)" }}>-{f.deletions}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Turn Footer: Usage + Status + Copy + Undo Turn */}
        {!isRunning && (
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[10.5px] cut-mono">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0" style={{ color: "var(--cut-text-tertiary)" }}>
              <span
                className="px-1.5 py-0.5 rounded shrink-0"
                style={{
                  background: isRolledBack
                    ? "var(--cut-accent-amber-light)"
                    : "var(--cut-surface2)",
                  color: isRolledBack
                    ? "var(--cut-accent-amber)"
                    : turn.status === "failed"
                      ? "var(--cut-accent-red)"
                      : "var(--cut-text-secondary)",
                }}
              >
                {isCancelledAutoRolledBack
                  ? l("已取消 · 已自动回滚", "Cancelled · Auto-reverted")
                  : localizeTurnStatus(turn.status, locale)}
              </span>
              {turn.usage?.inputTokens !== undefined && (
                <span className="whitespace-nowrap">
                  {turn.usage.inputTokens}↑ {turn.usage.outputTokens ?? 0}↓
                </span>
              )}
              {typeof turn.usage?.costUsd === "number" && (
                <span className="whitespace-nowrap">${turn.usage.costUsd.toFixed(4)}</span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {data.text && (
                <button
                  type="button"
                  onClick={handleCopyReply}
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                  title={l("复制智能体回复内容", "Copy assistant reply")}
                  aria-label={l("复制回复", "Copy reply")}
                  style={copiedReply ? { color: "var(--cut-accent-green)" } : undefined}
                >
                  {copiedReply ? <Check size={11} weight="bold" /> : <Copy size={11} />}
                </button>
              )}

              {canUndo && !(scope === "app" && data.appSummary) && (
                <button
                  type="button"
                  disabled={undoing}
                  onClick={() => {
                    setUndoing(true);
                    void onUndo(turn.id).finally(() => setUndoing(false));
                  }}
                  className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                  title={
                    scope === "app"
                      ? l("回退本轮应用级整理操作（遵循物理零删除）", "Undo reversible actions from this turn")
                      : l(
                          "把项目文件、资料库和品牌等改动恢复到本轮之前",
                          "Restore project files, library and brand changes to before this turn",
                        )
                  }
                >
                  <ArrowCounterClockwise size={11} />
                  {undoing
                    ? l("撤销中…", "Undoing…")
                    : scope === "app"
                      ? l("回退此轮操作", "Undo Turn")
                      : l("撤销本轮", "Undo Turn")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export interface ConversationThreadProps {
  scope?: "project" | "app";
  standalone?: boolean;
  hideEmptyStarters?: boolean;
  onOpenProject?: (projectId: string) => void;
}

const NO_EVENTS: AgentStreamEvent[] = [];

export function ConversationThread({
  scope = "project",
  standalone,
  hideEmptyStarters = false,
  onOpenProject,
}: ConversationThreadProps = {}) {
  const isAppScope = scope === "app";
  const { locale, isZh, l } = useI18n();
  const projStore = usePicked(
    useSessionStore,
    "activeSessionId",
    "clearError",
    "error",
    "events",
    "loadingHistory",
    "pendingPermissions",
    "projectId",
    "queue",
    "resolvePermission",
    "turns",
    "undoTurn",
  );
  const appStore = usePicked(
    useAppSessionStore,
    "activeSessionId",
    "clearError",
    "error",
    "events",
    "loadingHistory",
    "pendingPermissions",
    "queue",
    "resolvePermission",
    "turns",
    "undoTurn",
  );

  const projectId = isAppScope ? null : projStore.projectId;
  const activeSessionId = isAppScope ? appStore.activeSessionId : projStore.activeSessionId;
  const turns = isAppScope ? appStore.turns : projStore.turns;
  const events = isAppScope ? appStore.events : projStore.events;
  const eventsByTurnRef = useRef<Map<string, AgentStreamEvent[]>>(new Map());
  const eventsByTurn = useMemo(
    () => (eventsByTurnRef.current = groupEventsByTurn(turns, events, eventsByTurnRef.current)),
    [turns, events],
  );
  const queue = isAppScope ? appStore.queue : projStore.queue;
  const pendingPermissions = isAppScope
    ? appStore.pendingPermissions
    : projStore.pendingPermissions;
  const loadingHistory = isAppScope ? appStore.loadingHistory : projStore.loadingHistory;
  const sessionError = isAppScope ? appStore.error : projStore.error;
  const undoTurn = isAppScope ? appStore.undoTurn : projStore.undoTurn;
  const resolvePermission = isAppScope ? appStore.resolvePermission : projStore.resolvePermission;
  const clearError = isAppScope ? appStore.clearError : projStore.clearError;
  const projects = useProjectStore((s) => s.projects);
  const projectResources = useProjectStore((s) => s.projectResources);
  const projectResourcesProjectId = useProjectStore((s) => s.projectResourcesProjectId);
  const projectFiles = useProjectStore((s) => s.projectFiles);
  const projectDir = useMemo(
    () => projects.find((p) => p.id === projectId)?.dir ?? null,
    [projects, projectId],
  );
  const filePaths = useMemo(() => {
    const set = new Set<string>();
    if (!projectId || projectResourcesProjectId === projectId) {
      for (const r of projectResources) set.add(r.path);
    }
    for (const f of projectFiles) set.add(f.path);
    return Array.from(set);
  }, [projectId, projectResources, projectResourcesProjectId, projectFiles]);

  const [navNotice, setNavNotice] = useState<string | null>(null);
  const navNoticeTimerRef = useRef<number | null>(null);
  const showNavNotice = useCallback((message: string) => {
    setNavNotice(message);
    if (navNoticeTimerRef.current !== null) window.clearTimeout(navNoticeTimerRef.current);
    navNoticeTimerRef.current = window.setTimeout(() => {
      setNavNotice(null);
      navNoticeTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (navNoticeTimerRef.current !== null) window.clearTimeout(navNoticeTimerRef.current);
    };
  }, []);
  const uiDraftInsert = useUiStore((s) => s.requestComposerDraftInsert);
  const appDraftInsert = useAppSessionStore((s) => s.requestComposerDraftInsert);
  const requestComposerDraftInsert = isAppScope ? appDraftInsert : uiDraftInsert;
  const rehearsalQueueLength = useRehearsalStore((s) => s.queue.length);
  const activeRunningTurnId = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i]?.status === "running") return turns[i]!.id;
    }
    return null;
  }, [turns]);
  const showStandaloneRehearsalCard =
    !isAppScope && rehearsalQueueLength > 0 && activeRunningTurnId === null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const autoScrollingToBottomRef = useRef(false);
  const autoScrollTimerRef = useRef<number | null>(null);
  const prevTurnCountRef = useRef(turns.length);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const activeProjectId = useSessionStore((s) => s.projectId);
  const projectBrandBound = useBrandKitStore((s) =>
    activeProjectId ? s.activeProjectBoundMap[activeProjectId] : undefined,
  );
  const starters = useMemo(() => {
    if (isAppScope) {
      return isZh ? APP_CHAT_STARTERS_ZH : APP_CHAT_STARTERS_EN;
    }
    const base = isZh ? CHAT_STARTERS_ZH : CHAT_STARTERS_EN;
    if (projectBrandBound !== false) return base;
    return base.map((item) =>
      item.id === "apply-brand"
        ? {
            id: "refine-palette",
            label: isZh ? "优化配色与视觉氛围" : "Refine color palette & mood",
            prompt: isZh
              ? "先用 studio_look 检查当前画面，然后自由设计一套高对比度、富有电影感的配色与字体层次并应用到合成中。"
              : "Inspect the current composition with studio_look, then design a cohesive, high-contrast color palette and typography hierarchy and apply it.",
          }
        : item,
    );
  }, [isAppScope, isZh, projectBrandBound]);

  useEffect(() => {
    return () => {
      if (autoScrollTimerRef.current !== null) window.clearTimeout(autoScrollTimerRef.current);
    };
  }, []);

  // Reset scroll latch when switching chat sessions
  useEffect(() => {
    isNearBottomRef.current = true;
    autoScrollingToBottomRef.current = false;
    if (autoScrollTimerRef.current !== null) {
      window.clearTimeout(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
    prevTurnCountRef.current = 0;
    setShowScrollBottom(false);
  }, [activeSessionId]);

  const cancelAutoScrollGuard = useCallback(() => {
    if (!autoScrollingToBottomRef.current) return;
    autoScrollingToBottomRef.current = false;
    if (autoScrollTimerRef.current !== null) {
      window.clearTimeout(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 72;
    if (near) {
      cancelAutoScrollGuard();
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
      return;
    }
    // While smooth-scrolling toward the bottom via the Jump pill, do not flicker the pill back on
    if (autoScrollingToBottomRef.current) return;
    isNearBottomRef.current = false;
    setShowScrollBottom(el.scrollHeight > el.clientHeight + 80);
  }, [cancelAutoScrollGuard]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowScrollBottom(false);
    if (smooth && typeof el.scrollTo === "function") {
      autoScrollingToBottomRef.current = true;
      if (autoScrollTimerRef.current !== null) window.clearTimeout(autoScrollTimerRef.current);
      autoScrollTimerRef.current = window.setTimeout(() => {
        autoScrollingToBottomRef.current = false;
        autoScrollTimerRef.current = null;
      }, 650);
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      cancelAutoScrollGuard();
      el.scrollTop = el.scrollHeight;
    }
  }, [cancelAutoScrollGuard]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const addedTurn = turns.length > prevTurnCountRef.current;
    prevTurnCountRef.current = turns.length;
    if (isNearBottomRef.current || addedTurn) {
      cancelAutoScrollGuard();
      el.scrollTop = el.scrollHeight;
      isNearBottomRef.current = true;
      setShowScrollBottom(false);
    } else if (el.scrollHeight > el.clientHeight + 80) {
      setShowScrollBottom(true);
    }
  }, [
    turns.length,
    events.length,
    queue.length,
    pendingPermissions.length,
    rehearsalQueueLength > 0,
    showStandaloneRehearsalCard,
    sessionError,
    cancelAutoScrollGuard,
  ]);

  return (
    <div className="flex-1 min-h-0 relative flex flex-col">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) cancelAutoScrollGuard();
        }}
        onTouchStart={cancelAutoScrollGuard}
        onPointerDown={cancelAutoScrollGuard}
        className="flex-1 overflow-y-auto cut-scroll px-3 py-3 space-y-5"
      >
        {sessionError && (
          <div
            role="alert"
            data-testid="session-error-banner"
            className="flex items-start justify-between gap-2 rounded-md px-2.5 py-2 text-[12px]"
            style={{
              background: "var(--cut-accent-red-light)",
              border: "1px solid var(--cut-accent-red-border)",
              color: "var(--cut-accent-red)",
            }}
          >
            <div className="flex items-start gap-2 min-w-0">
              <WarningCircle size={14} className="shrink-0 mt-0.5" />
              <span className="break-words">{localizeServerError(sessionError, locale)}</span>
            </div>
            <button
              type="button"
              onClick={clearError}
              aria-label={l("关闭错误提示", "Dismiss error")}
              className="shrink-0 p-0.5 rounded hover:opacity-80"
            >
              <X size={12} />
            </button>
          </div>
        )}
        {loadingHistory && turns.length === 0 ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
            <SpinnerGap size={14} className="animate-spin" />
            <span style={{ color: "var(--cut-text-secondary)" }}>
              {l("正在加载对话记录…", "Loading thread…")}
            </span>
          </div>
        ) : turns.length === 0 ? (
          <div className="min-h-full flex flex-col justify-center py-3">
            <div className="space-y-3.5">
              <div className="text-center space-y-2 px-1">
                <div
                  className="mx-auto w-9 h-9 rounded-xl flex items-center justify-center"
                  style={{
                    background: isAppScope
                      ? "var(--cut-accent-blue-light)"
                      : "var(--cut-accent-green-light)",
                    border: `1px solid ${
                      isAppScope
                        ? "var(--cut-accent-blue-border)"
                        : "var(--cut-accent-green-border)"
                    }`,
                    boxShadow: "var(--cut-shadow-sm)",
                  }}
                >
                  {isAppScope ? (
                    <GlobeHemisphereWest
                      size={18}
                      weight="fill"
                      style={{ color: "var(--cut-accent-blue)" }}
                    />
                  ) : (
                    <Sparkle size={17} weight="fill" style={{ color: "var(--cut-accent-green)" }} />
                  )}
                </div>
                <div
                  className="text-[13px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {isAppScope
                    ? l("总制片智能体 · 跨项目统筹与资产治理", "App Producer · Cross-Project & Asset Governance")
                    : l("随时准备执导你的视频", "Ready to direct your video")}
                </div>
                <p
                  className="text-[11.5px] leading-relaxed"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  {isAppScope ? (
                    isZh ? (
                      <>
                        用 <kbd className="cut-kbd">@</kbd> 直引项目/全局素材/目录/品牌，
                        <kbd className="cut-kbd">#</kbd> 套片矩阵与巡检，物理零删除且支持一键回退
                      </>
                    ) : (
                      <>
                        Use <kbd className="cut-kbd">@</kbd> for projects/library/folders/brands &{" "}
                        <kbd className="cut-kbd">#</kbd> for 1→N suites & curation
                      </>
                    )
                  ) : isZh ? (
                    <>
                      用 <kbd className="cut-kbd">@</kbd> 引用图层素材、
                      <kbd className="cut-kbd">#</kbd> 工具、<kbd className="cut-kbd">/</kbd> 技能，或在画布涂鸦批注
                    </>
                  ) : (
                    <>
                      Use <kbd className="cut-kbd">@</kbd> for layers/assets,{" "}
                      <kbd className="cut-kbd">#</kbd> tools, <kbd className="cut-kbd">/</kbd> skills,
                      or annotate right on canvas
                    </>
                  )}
                </p>
              </div>
              {!hideEmptyStarters && (
                <div
                  className="grid grid-cols-1 gap-1.5"
                  data-testid={isAppScope ? "app-chat-starter-prompts" : "chat-starter-prompts"}
                >
                  {starters.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => requestComposerDraftInsert(st.prompt)}
                      className="cut-starter-card group w-full text-left px-3 py-2 text-[11.5px] flex items-center justify-between gap-2"
                      style={{ color: "var(--cut-text)" }}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <Sparkle
                          size={11}
                          weight="fill"
                          className="shrink-0"
                          style={{
                            color: isAppScope
                              ? "var(--cut-accent-blue)"
                              : "var(--cut-accent-green)",
                          }}
                        />
                        <span className="truncate font-medium group-hover:text-[var(--cut-heading)]">
                          {st.label}
                        </span>
                      </span>
                      <ArrowUpRight
                        size={12}
                        className="shrink-0 opacity-0 group-hover:opacity-80 transition-opacity"
                        style={{ color: "var(--cut-text-secondary)" }}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          turns.map((turn) => (
            <TurnItem
              key={turn.id}
              turn={turn}
              scope={scope}
              projectId={projectId}
              projectDir={projectDir}
              filePaths={filePaths}
              standalone={standalone}
              events={eventsByTurn.get(turn.id) ?? NO_EVENTS}
              pendingPermissions={pendingPermissions}
              showInlineRehearsal={!isAppScope && turn.id === activeRunningTurnId}
              onUndo={undoTurn}
              onResolvePermission={resolvePermission}
              onReusePrompt={requestComposerDraftInsert}
              onOpenProject={onOpenProject}
              onNotice={showNavNotice}
            />
          ))
        )}

        {/* Queued Turns */}
        {queue.length > 0 && (
          <div
            className="rounded-lg p-2.5 space-y-1.5"
            style={{
              background: "var(--cut-surface2)",
              border: "1px solid var(--cut-border)",
            }}
          >
            <div
              className="flex items-center gap-1.5 text-[10.5px] cut-mono uppercase"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              <Clock size={11} />
              {l(`排队待执行（${queue.length}）`, `Queued (${queue.length})`)}
            </div>
            {queue.map((q) => (
              <div
                key={q.id}
                className="px-2 py-1 rounded text-[11.5px] truncate"
                style={{
                  background: "var(--cut-bg)",
                  border: "1px solid var(--cut-border)",
                  color: "var(--cut-text)",
                }}
              >
                {q.prompt}
              </div>
            ))}
          </div>
        )}

        {/* Fallback live rehearsal card when Studio MCP is driven externally (e.g. Web PTY terminal) */}
        {showStandaloneRehearsalCard && (
          <div data-thread-rehearsal-fallback="true">
            <InlineRehearsalCard />
          </div>
        )}
      </div>

      {/* Non-blocking navigation toast (e.g., deleted/moved file fallback to parent dir) */}
      {navNotice && (
        <div
          role="status"
          data-testid="resource-nav-notice"
          className="cut-popover absolute top-2.5 left-3 right-3 z-20 px-2.5 py-1.5 rounded-md text-[11px] flex items-center justify-between gap-2"
          style={{
            background: "var(--cut-surface2)",
            border: "1px solid var(--cut-accent-amber-border)",
            color: "var(--cut-accent-amber)",
          }}
        >
          <span className="truncate">{navNotice}</span>
          <button
            type="button"
            onClick={() => setNavNotice(null)}
            aria-label={l("关闭提示", "Dismiss notice")}
            className="shrink-0 p-0.5 hover:opacity-80"
          >
            <X size={11} />
          </button>
        </div>
      )}

      {/* Floating Jump-to-Latest Pill when user scrolls up */}
      {showScrollBottom && (
        <button
          type="button"
          data-testid="thread-scroll-bottom"
          onClick={() => scrollToBottom(true)}
          className="cut-popover absolute bottom-2.5 left-1/2 -translate-x-1/2 z-20 h-7 px-3 rounded-full text-[11px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-transform hover:scale-[1.02]"
          style={{ color: "var(--cut-heading)" }}
        >
          {activeRunningTurnId && (
            <span
              className="w-1.5 h-1.5 rounded-full cut-pulse-dot"
              style={{ background: "var(--cut-accent-green)" }}
            />
          )}
          <ArrowDown size={11} weight="bold" style={{ color: "var(--cut-accent-green)" }} />
          <span>{l("回到底部", "Jump to latest")}</span>
        </button>
      )}
    </div>
  );
}
