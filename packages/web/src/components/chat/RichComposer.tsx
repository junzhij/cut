import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { WORKFLOW_TOOLS, type ContextMention } from "@cut/shared";
import { usePlayerStore } from "@cut/studio";
import {
  ArrowBendDownLeft,
  Clock,
  Command,
  File,
  FilmSlate,
  Hash,
  PaperPlaneRight,
  Sparkle,
  Stack,
  Stop,
  X,
} from "@phosphor-icons/react";
import {
  isImeComposing,
  localizeSkillDescription,
  localizeWorkflowTool,
  useI18n,
} from "../../lib/i18n";
import { callLocalStudioTool } from "../../lib/webmcpBridge";
import { useViewportMetrics } from "../../hooks/useViewportMetrics";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { PendingEditsTray } from "./PendingEditsTray";

interface TriggerMatch {
  trigger: "@" | "#" | "/";
  query: string;
  startIndex: number;
  endIndex: number;
}

interface AutocompleteCandidate {
  id: string;
  trigger: "@" | "#" | "/";
  kind: ContextMention["kind"] | "command";
  label: string;
  value: string;
  detail: string;
  meta?: Record<string, unknown>;
}

interface StudioLookLayer {
  handle: string;
  label: string;
  tag: string;
  sourceFile: string;
}

function findTriggerAtCursor(text: string, cursor: number): TriggerMatch | null {
  const before = text.slice(0, cursor);
  const match = /(^|[\s(])([@#/])([^\s]*)$/.exec(before);
  if (!match) return null;
  const trigger = match[2] as "@" | "#" | "/";
  const query = match[3] ?? "";
  const startIndex = before.length - query.length - 1;
  return { trigger, query, startIndex, endIndex: cursor };
}

function flattenFilePaths(
  items: Array<{ name: string; path: string; type: string; children?: unknown[] }>,
  acc: string[] = [],
): string[] {
  for (const item of items) {
    if (item.type === "file") acc.push(item.path);
    if (Array.isArray(item.children)) {
      flattenFilePaths(item.children as typeof items, acc);
    }
  }
  return acc;
}

export function RichComposer() {
  const { locale, l } = useI18n();
  const {
    projectId,
    sessions,
    activeSessionId,
    pendingEdits,
    sending,
    sendMessage,
    cancelActiveTurn,
    clearThreadView,
  } = useSessionStore();
  const { projects, skills, projectFiles } = useProjectStore();
  const { composerDraftInsert, consumeComposerDraftInsert } = useUiStore();

  const [prompt, setPrompt] = useState("");
  const [mentions, setMentions] = useState<ContextMention[]>([]);
  const [cursorPos, setCursorPos] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [liveLayers, setLiveLayers] = useState<StudioLookLayer[]>([]);
  const [menuDismissed, setMenuDismissed] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const vp = useViewportMetrics();
  const composerDensity = vp.isTinyHeight ? "tiny" : vp.isCompactHeight ? "compact" : "normal";
  const textareaRows = vp.isTinyHeight
    ? composerFocused && prompt.includes("\n")
      ? 2
      : 1
    : vp.isCompactHeight
      ? 2
      : 3;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!composerDraftInsert) return;
    const nextText = composerDraftInsert;
    consumeComposerDraftInsert();
    setPrompt(nextText);
    setCursorPos(nextText.length);
    setMenuDismissed(true);
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(nextText.length, nextText.length);
    });
  }, [composerDraftInsert, consumeComposerDraftInsert]);

  const activeSession = sessions.find((s) => s.id === activeSessionId);
  const isRunning = activeSession?.isRunning ?? false;

  const triggerMatch = useMemo(
    () => (menuDismissed ? null : findTriggerAtCursor(prompt, cursorPos)),
    [prompt, cursorPos, menuDismissed],
  );

  // Refresh WebMCP live scene layers when `@` menu opens
  useEffect(() => {
    if (triggerMatch?.trigger !== "@") return;
    let cancelled = false;
    void callLocalStudioTool<{ ok?: boolean; elements?: StudioLookLayer[] }>("studio_look", {
      limit: 40,
    }).then((res) => {
      if (!cancelled && res?.ok && Array.isArray(res.elements)) {
        setLiveLayers(res.elements);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [triggerMatch?.trigger]);

  const candidates = useMemo<AutocompleteCandidate[]>(() => {
    if (!triggerMatch) return [];
    const q = triggerMatch.query.toLowerCase();

    if (triggerMatch.trigger === "@") {
      const items: AutocompleteCandidate[] = [];
      const playhead = usePlayerStore.getState().currentTime;
      items.push({
        id: "playhead-now",
        trigger: "@",
        kind: "playhead",
        label: l(`播放头 (${playhead.toFixed(2)}s)`, `Playhead (${playhead.toFixed(2)}s)`),
        value: `${playhead.toFixed(2)}s`,
        detail: l("当前预览时间戳", "Current preview timestamp"),
        meta: { time: playhead },
      });

      items.push({
        id: "brand-kit-doc",
        trigger: "@",
        kind: "brand_kit",
        label: l("品牌规范 (frame.md)", "Brand Kit (frame.md)"),
        value: "frame.md",
        detail: l("色彩、字体、Logo 与动效规范", "Colors, typography, logo & motion tokens"),
      });

      items.push({
        id: "script-transcript-doc",
        trigger: "@",
        kind: "script",
        label: l("脚本字幕 (transcript.json)", "Script (transcript.json)"),
        value: "transcript.json",
        detail: l("词级转写文稿与剪辑标记", "Word-level transcript & cut markers"),
      });

      for (const layer of liveLayers) {
        items.push({
          id: `layer-${layer.handle}`,
          trigger: "@",
          kind: "layer",
          label: `${layer.label} <${layer.tag}>`,
          value: layer.handle,
          detail: layer.sourceFile,
          meta: { tag: layer.tag, sourceFile: layer.sourceFile },
        });
      }

      const filePaths = flattenFilePaths(projectFiles);
      for (const p of filePaths) {
        items.push({
          id: `asset-${p}`,
          trigger: "@",
          kind: "asset",
          label: p,
          value: p,
          detail: l("项目文件", "Project file"),
        });
      }

      for (const proj of projects) {
        if (proj.id === projectId) continue;
        items.push({
          id: `proj-${proj.id}`,
          trigger: "@",
          kind: "project",
          label: proj.name,
          value: proj.id,
          detail: `${proj.aspectRatio} · ${proj.dir}`,
        });
      }

      return items
        .filter(
          (item) =>
            !q ||
            item.label.toLowerCase().includes(q) ||
            item.detail.toLowerCase().includes(q),
        )
        .slice(0, 12);
    }

    if (triggerMatch.trigger === "#") {
      return WORKFLOW_TOOLS.map((t) => {
        const loc = localizeWorkflowTool(t, locale);
        return {
          id: `tool-${t.id}`,
          trigger: "#" as const,
          kind: "tool" as const,
          label: t.id,
          value: t.id,
          detail: loc.description,
        };
      }).filter(
        (item) =>
          !q ||
          item.label.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q),
      );
    }

    // `/` commands + HyperFrames skills
    const slashItems: AutocompleteCandidate[] = [
      {
        id: "cmd-clear",
        trigger: "/",
        kind: "command",
        label: "clear",
        value: "clear",
        detail: l("开启全新的空白对话会话", "Start a fresh conversation session"),
      },
      {
        id: "cmd-compact",
        trigger: "/",
        kind: "command",
        label: "compact",
        value: "compact",
        detail: l("请智能体精简总结当前上下文", "Ask the agent to summarize current context concisely"),
      },
      ...skills.map((s) => ({
        id: `skill-${s.name}`,
        trigger: "/" as const,
        kind: "skill" as const,
        label: s.name,
        value: s.name,
        detail: localizeSkillDescription(s.name, s.description, locale),
      })),
    ];

    return slashItems
      .filter(
        (item) =>
          !q ||
          item.label.toLowerCase().includes(q) ||
          item.detail.toLowerCase().includes(q),
      )
      .slice(0, 30);
  }, [triggerMatch, liveLayers, projectFiles, projects, projectId, skills, locale, l]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [triggerMatch?.trigger, triggerMatch?.query]);

  const applyCandidate = (item: AutocompleteCandidate) => {
    if (!triggerMatch) return;

    if (item.kind === "command" && item.value === "clear") {
      setPrompt("");
      setMentions([]);
      clearThreadView();
      return;
    }

    const before = prompt.slice(0, triggerMatch.startIndex);
    const after = prompt.slice(triggerMatch.endIndex);

    if (item.kind === "command" && item.value === "compact") {
      const nextText = `${before}/compact ${after}`.trimStart();
      setPrompt(nextText);
      setMenuDismissed(true);
      textareaRef.current?.focus();
      return;
    }

    const nextText = `${before}${after}`.replace(/^\s+/, "");
    setPrompt(nextText);
    setMenuDismissed(true);

    const mention: ContextMention = {
      id: `${item.id}-${Date.now()}`,
      trigger: item.trigger,
      kind: item.kind === "command" ? "skill" : item.kind,
      label: item.label,
      value: item.value,
      detail: item.detail,
      meta: item.meta,
    };

    setMentions((prev) =>
      prev.some((m) => m.trigger === mention.trigger && m.value === mention.value)
        ? prev
        : [...prev, mention],
    );

    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  };

  const handleSubmit = async (explicitMode?: "send" | "steer" | "queue") => {
    const trimmed = prompt.trim();
    if (!trimmed && pendingEdits.length === 0) return;

    if (trimmed === "/clear") {
      setPrompt("");
      setMentions([]);
      clearThreadView();
      return;
    }

    const mode = explicitMode ?? (isRunning ? "steer" : "send");
    const sentMentions = [...mentions];
    setPrompt("");
    setMentions([]);
    setMenuDismissed(false);

    await sendMessage(trimmed, {
      mode,
      mentions: sentMentions,
      includePendingEdits: true,
    });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposing(e)) return;
    if (triggerMatch && candidates.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((idx) => (idx + 1) % candidates.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((idx) => (idx - 1 + candidates.length) % candidates.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const item = candidates[selectedIndex];
        if (item) applyCandidate(item);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuDismissed(true);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (isRunning && (e.metaKey || e.ctrlKey)) {
        void handleSubmit("queue");
      } else {
        void handleSubmit(isRunning ? "steer" : "send");
      }
    }
  };

  const canSubmit = (prompt.trim().length > 0 || pendingEdits.length > 0) && !sending;

  return (
    <div
      className="pt-2 shrink-0 relative"
      style={{
        background: "var(--cut-surface)",
        borderTop: "1px solid var(--cut-border)",
      }}
    >
      {/* Pending Video Edits Queue */}
      <PendingEditsTray
        disabled={!canSubmit}
        onSendEdits={() => void handleSubmit(isRunning ? "steer" : "send")}
      />

      {/* Floating @ / # / / Autocomplete Menu */}
      {triggerMatch && candidates.length > 0 && (
        <div
          className="absolute left-3 right-3 bottom-full mb-1.5 z-50 rounded-lg overflow-hidden"
          style={{
            background: "var(--cut-surface)",
            border: "1px solid var(--cut-border-light)",
            boxShadow: "0 -12px 32px rgba(0, 0, 0, 0.45)",
          }}
        >
          <div
            className="px-2.5 py-1.5 flex items-center justify-between text-[10.5px] cut-mono"
            style={{
              background: "var(--cut-surface2)",
              borderBottom: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span>
              {triggerMatch.trigger === "@"
                ? l("引用上下文（图层、素材、播放头、项目）", "Reference context (layers, assets, playhead, projects)")
                : triggerMatch.trigger === "#"
                  ? l("工作流工具", "Workflow tools")
                  : l("斜杠指令与 HyperFrames 技能", "Commands & HyperFrames skills")}
            </span>
            <span>{l("↑↓ 选择 · Enter 插入 · Esc 关闭", "↑↓ select · Enter insert · Esc close")}</span>
          </div>
          <div className="max-h-[220px] overflow-y-auto cut-scroll p-1">
            {candidates.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCandidate(item);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded-md flex items-center justify-between gap-2 transition-colors"
                  style={{
                    background: active ? "var(--cut-surface2)" : "transparent",
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {item.kind === "layer" ? (
                      <Stack size={12} style={{ color: "var(--cut-accent-green)" }} />
                    ) : item.kind === "playhead" ? (
                      <Clock size={12} style={{ color: "var(--cut-accent-amber)" }} />
                    ) : item.kind === "project" ? (
                      <FilmSlate size={12} style={{ color: "var(--cut-accent-blue)" }} />
                    ) : item.trigger === "#" ? (
                      <Hash size={12} style={{ color: "var(--cut-accent-blue)" }} />
                    ) : item.trigger === "/" ? (
                      item.kind === "skill" ? (
                        <Sparkle size={12} style={{ color: "var(--cut-accent-purple)" }} />
                      ) : (
                        <Command size={12} style={{ color: "var(--cut-text-secondary)" }} />
                      )
                    ) : (
                      <File size={12} style={{ color: "var(--cut-text-secondary)" }} />
                    )}
                    <span
                      className="text-[12px] cut-mono font-medium truncate"
                      style={{ color: "var(--cut-heading)" }}
                    >
                      {item.trigger}
                      {item.label}
                    </span>
                  </div>
                  <span
                    className="text-[10.5px] truncate max-w-[160px]"
                    style={{ color: "var(--cut-text-tertiary)" }}
                  >
                    {item.detail}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Composer Box */}
      <div
        data-composer-density={composerDensity}
        className={vp.isTinyHeight ? "px-2 pb-1.5 space-y-1" : vp.isCompactHeight ? "px-2.5 pb-2 space-y-1.5" : "px-3 pb-3 space-y-2"}
      >
        {/* Active Mention Chips */}
        {mentions.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {mentions.map((m) => (
              <span
                key={m.id}
                className="inline-flex items-center gap-1 text-[11px] cut-mono px-2 py-0.5 rounded"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border-light)",
                  color: "var(--cut-heading)",
                }}
              >
                <span style={{ color: "var(--cut-accent-blue)" }}>{m.trigger}</span>
                <span className="max-w-[150px] truncate">{m.label}</span>
                <button
                  type="button"
                  onClick={() => setMentions((prev) => prev.filter((x) => x.id !== m.id))}
                  className="hover:opacity-75"
                  aria-label={l(`移除 ${m.label}`, `Remove ${m.label}`)}
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div
          className={`rounded-lg ${vp.isTinyHeight ? "p-1.5 space-y-1" : "p-2 space-y-2"} transition-colors`}
          style={{
            background: "var(--cut-bg)",
            border: "1px solid var(--cut-border)",
          }}
        >
          <textarea
            ref={textareaRef}
            rows={textareaRows}
            value={prompt}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            onChange={(e) => {
              setPrompt(e.target.value);
              setCursorPos(e.target.selectionStart ?? e.target.value.length);
              setMenuDismissed(false);
            }}
            onClick={(e) => {
              setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0);
            }}
            onKeyUp={(e) => {
              setCursorPos((e.target as HTMLTextAreaElement).selectionStart ?? 0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              isRunning
                ? l(
                    "智能体执行中 — 按 Enter 实时纠偏，Cmd/Ctrl+Enter 排队执行…",
                    "Agent is running — Enter to steer, Cmd+Enter to queue…",
                  )
                : l(
                    "描述需要修改的画面或动效…（@ 引用上下文，# 工具，/ 技能）",
                    "Describe edits… (@ context, # tools, / skills)",
                  )
            }
            className="w-full bg-transparent text-[12.5px] leading-relaxed resize-none focus:outline-none"
            style={{ color: "var(--cut-text)" }}
          />

          <div className={`flex items-center justify-between gap-2 ${vp.isTinyHeight ? "pt-0" : "pt-1"}`}>
            <div className="flex items-center gap-1">
              {(["@", "#", "/"] as const).map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => {
                    const el = textareaRef.current;
                    const pos = el?.selectionStart ?? prompt.length;
                    const prefix = pos > 0 && !/\s/.test(prompt[pos - 1]!) ? " " : "";
                    const next = `${prompt.slice(0, pos)}${prefix}${sym}${prompt.slice(pos)}`;
                    const nextPos = pos + prefix.length + 1;
                    setPrompt(next);
                    setCursorPos(nextPos);
                    setMenuDismissed(false);
                    window.requestAnimationFrame(() => {
                      el?.focus();
                      el?.setSelectionRange(nextPos, nextPos);
                    });
                  }}
                  className="cut-btn-ghost h-6 px-1.5 text-[11px] cut-mono"
                  title={l(`插入 ${sym} 触发符`, `Insert ${sym} trigger`)}
                >
                  {sym}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              {isRunning && (
                <>
                  <button
                    type="button"
                    onClick={() => void cancelActiveTurn()}
                    className="h-7 px-2.5 rounded-md text-[11.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                    style={{
                      background: "var(--cut-accent-red-light)",
                      border: "1px solid var(--cut-accent-red-border)",
                      color: "var(--cut-accent-red)",
                    }}
                  >
                    <Stop size={12} weight="fill" />
                    {l("停止", "Stop")}
                  </button>
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmit("queue")}
                    className={`cut-btn-secondary ${vp.isCompactHeight ? "h-6 px-2 text-[11px]" : "h-7 px-2.5 text-[11.5px]"} inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40`}
                    title={l("排入当前轮次之后执行 (Cmd/Ctrl+Enter)", "Queue after current turn (Cmd/Ctrl+Enter)")}
                  >
                    {l("排队", "Queue")}
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => void handleSubmit(isRunning ? "steer" : "send")}
                className={`cut-btn-primary ${vp.isCompactHeight ? "h-6 px-2.5 text-[11px]" : "h-7 px-3 text-[11.5px]"} inline-flex items-center gap-1.5 whitespace-nowrap`}
              >
                {isRunning ? (
                  <>
                    <ArrowBendDownLeft size={12} />
                    {l("实时纠偏", "Steer")}
                  </>
                ) : (
                  <>
                    <PaperPlaneRight size={12} weight="fill" />
                    {l("发送", "Send")}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
