import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Copy,
  FileCode,
  FileText,
  FilmStrip,
  Image as ImageIcon,
  SpeakerHigh,
  TextT,
  WarningCircle,
} from "@phosphor-icons/react";
import { copyTextSafe } from "../../lib/clipboard";
import { useI18n } from "../../lib/i18n";
import {
  navigateToWorkspaceResource,
  type ResourceNavigationOptions,
} from "../../lib/resourceNavigation";
import { useProjectStore } from "../../stores/projectStore";
import {
  isExternalHref,
  parseMarkdownBlocks,
  tokenizeInlineMarkdown,
} from "./markdownUtils";
import {
  classifyWorkspaceLink,
  resolveInlineCodeWorkspaceLink,
} from "./workspaceLinkUtils";

export interface MarkdownViewProps {
  content: string;
  projectId?: string | null;
  projectDir?: string | null;
  standalone?: boolean;
  onNotice?: (message: string) => void;
}

interface RenderInlineContext {
  projectId?: string | null;
  projectDir?: string | null;
  filePaths: readonly string[];
  inLink?: boolean;
  onNavigate: (opts: Omit<ResourceNavigationOptions, "projectId" | "standalone">) => void;
  l: (zh: string, en: string) => string;
}

function buildMediaStreamUrl(projectId: string, relativePath: string): string {
  const encodedPath = relativePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
  return `/api/cut/projects/${encodeURIComponent(projectId)}/media-stream/${encodedPath}`;
}

function renderFileGlyph(relPath: string, exists: boolean): React.ReactNode {
  if (!exists) {
    return <WarningCircle size={11} className="shrink-0" />;
  }
  const lower = relPath.toLowerCase();
  if (/\.(?:mp4|mov|webm|mkv|m4v|avi|mxf)$/.test(lower)) {
    return <FilmStrip size={11} className="shrink-0" />;
  }
  if (/\.(?:png|jpe?g|webp|gif|avif|bmp|ico|svg)$/.test(lower)) {
    return <ImageIcon size={11} className="shrink-0" />;
  }
  if (/\.(?:mp3|wav|m4a|aac|ogg|oga|opus|flac)$/.test(lower)) {
    return <SpeakerHigh size={11} className="shrink-0" />;
  }
  if (/\.(?:woff2?|ttf|otf)$/.test(lower)) {
    return <TextT size={11} className="shrink-0" />;
  }
  if (/\.(?:html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|json|yaml|yml)$/.test(lower)) {
    return <FileCode size={11} className="shrink-0" />;
  }
  return <FileText size={11} className="shrink-0" />;
}

function renderInline(
  text: string,
  depth: number,
  ctx: RenderInlineContext,
): React.ReactNode[] {
  const tokens = tokenizeInlineMarkdown(text);
  return tokens.map((tok, idx) => {
    switch (tok.type) {
      case "code": {
        if (!ctx.inLink && ctx.projectId) {
          const hit = resolveInlineCodeWorkspaceLink(tok.value, {
            projectDir: ctx.projectDir,
            filePaths: ctx.filePaths,
          });
          if (hit) {
            return (
              <button
                key={idx}
                type="button"
                data-workspace-inline-code-link={hit.relativePath}
                data-workspace-file-line={hit.line !== undefined ? String(hit.line) : undefined}
                onClick={() =>
                  ctx.onNavigate({
                    path: hit.relativePath,
                    line: hit.line,
                    endLine: hit.endLine,
                    col: hit.col,
                  })
                }
                title={ctx.l(
                  `定位到项目文件：${hit.relativePath}${hit.line ? ` (第 ${hit.line} 行)` : ""}`,
                  `Reveal project file: ${hit.relativePath}${hit.line ? ` (line ${hit.line})` : ""}`,
                )}
                className="inline align-baseline p-0 m-0 border-0 bg-transparent cursor-pointer hover:underline"
                style={{ color: "var(--cut-accent-blue)" }}
              >
                <code style={{ color: "var(--cut-accent-blue)" }}>{tok.value}</code>
              </button>
            );
          }
        }
        return <code key={idx}>{tok.value}</code>;
      }
      case "bold_italic":
        return (
          <strong key={idx} style={{ color: "var(--cut-heading)", fontWeight: 600 }}>
            <em>{depth < 2 ? renderInline(tok.value, depth + 1, ctx) : tok.value}</em>
          </strong>
        );
      case "bold":
        return (
          <strong key={idx} style={{ color: "var(--cut-heading)", fontWeight: 600 }}>
            {depth < 2 ? renderInline(tok.value, depth + 1, ctx) : tok.value}
          </strong>
        );
      case "italic":
        return (
          <em key={idx}>{depth < 2 ? renderInline(tok.value, depth + 1, ctx) : tok.value}</em>
        );
      case "strike":
        return (
          <del key={idx}>{depth < 2 ? renderInline(tok.value, depth + 1, ctx) : tok.value}</del>
        );
      case "image": {
        if (ctx.projectId) {
          const classified = classifyWorkspaceLink(tok.rawSrc, {
            projectDir: ctx.projectDir,
            filePaths: ctx.filePaths,
          });
          if (classified.status === "project_file") {
            const streamUrl = buildMediaStreamUrl(ctx.projectId, classified.relativePath);
            return (
              <button
                key={idx}
                type="button"
                data-workspace-image-link={classified.relativePath}
                onClick={() =>
                  ctx.onNavigate({
                    path: classified.relativePath,
                    kind: "media",
                  })
                }
                title={ctx.l(
                  `在资源管理器中定位并预览：${classified.relativePath}`,
                  `Reveal & preview in Explorer: ${classified.relativePath}`,
                )}
                className="block my-1.5 rounded-md overflow-hidden border transition-opacity hover:opacity-90 cursor-pointer bg-transparent p-0"
                style={{ borderColor: "var(--cut-border)" }}
              >
                <img
                  src={streamUrl}
                  alt={tok.alt || classified.relativePath}
                  loading="lazy"
                  className="max-w-full max-h-[220px] object-contain bg-black/40 block"
                />
              </button>
            );
          }
          if (classified.status === "cache_media") {
            const streamUrl = buildMediaStreamUrl(ctx.projectId, classified.relativePath);
            return (
              <a
                key={idx}
                href={streamUrl}
                target="_blank"
                rel="noreferrer noopener"
                data-workspace-cache-media={classified.relativePath}
                className="block my-1.5"
              >
                <img
                  src={streamUrl}
                  alt={tok.alt || classified.relativePath}
                  loading="lazy"
                  className="max-w-full max-h-[220px] rounded-md border object-contain bg-black/40 block"
                  style={{ borderColor: "var(--cut-border)" }}
                />
              </a>
            );
          }
          if (classified.status === "app_route" && classified.href.startsWith("/api/")) {
            return (
              <img
                key={idx}
                src={classified.href}
                alt={tok.alt}
                loading="lazy"
                className="my-1.5 max-w-full max-h-[220px] rounded-md border object-contain bg-black/40 block"
                style={{ borderColor: "var(--cut-border)" }}
              />
            );
          }
          if (classified.status !== "external") {
            return (
              <span
                key={idx}
                data-workspace-blocked-link={classified.status}
                title={"reason" in classified ? classified.reason : undefined}
                className="text-[11.5px] opacity-75"
              >
                {tok.alt || tok.rawSrc}
              </span>
            );
          }
        }
        if (isExternalHref(tok.src)) {
          return (
            <img
              key={idx}
              src={tok.src}
              alt={tok.alt}
              loading="lazy"
              className="my-1.5 max-w-full max-h-[220px] rounded-md border object-contain block"
              style={{ borderColor: "var(--cut-border)" }}
            />
          );
        }
        return <Fragment key={idx}>{tok.alt}</Fragment>;
      }
      case "link": {
        const innerCtx: RenderInlineContext = { ...ctx, inLink: true };
        const renderedLabel =
          depth < 2 ? renderInline(tok.label, depth + 1, innerCtx) : tok.label;

        if (ctx.projectId) {
          const classified = classifyWorkspaceLink(tok.rawHref, {
            projectDir: ctx.projectDir,
            filePaths: ctx.filePaths,
          });
          if (classified.status === "project_file") {
            const lineBadge =
              classified.line !== undefined
                ? `L${classified.line}${classified.endLine ? `-${classified.endLine}` : ""}`
                : null;
            const labelAlreadyHasLine =
              lineBadge !== null &&
              (tok.label.includes(`#L${classified.line}`) ||
                tok.label.includes(`:${classified.line}`));
            return (
              <button
                key={idx}
                type="button"
                data-workspace-file-link={classified.relativePath}
                data-workspace-file-exists={classified.exists ? "true" : "false"}
                data-workspace-file-line={
                  classified.line !== undefined ? String(classified.line) : undefined
                }
                onClick={() =>
                  ctx.onNavigate({
                    path: classified.relativePath,
                    line: classified.line,
                    endLine: classified.endLine,
                    col: classified.col,
                  })
                }
                title={
                  classified.exists
                    ? ctx.l(
                        `在资源管理器中打开：${classified.relativePath}${lineBadge ? ` (${lineBadge})` : ""}`,
                        `Open in Explorer: ${classified.relativePath}${lineBadge ? ` (${lineBadge})` : ""}`,
                      )
                    : ctx.l(
                        `文件已移动或删除：${classified.relativePath}（点击定位上级目录）`,
                        `File moved or deleted: ${classified.relativePath} (click to reveal parent folder)`,
                      )
                }
                className="inline-flex items-center gap-1 px-1.5 py-[1px] mx-[1px] rounded text-[11.5px] align-baseline transition-colors hover:brightness-110 cursor-pointer"
                style={{
                  background: classified.exists
                    ? "var(--cut-surface2)"
                    : "var(--cut-accent-amber-light)",
                  border: `1px solid ${
                    classified.exists
                      ? "var(--cut-border-light)"
                      : "var(--cut-accent-amber-border)"
                  }`,
                  color: classified.exists
                    ? "var(--cut-accent-blue)"
                    : "var(--cut-accent-amber)",
                }}
              >
                {renderFileGlyph(classified.relativePath, classified.exists)}
                <span className={classified.exists ? undefined : "line-through opacity-85"}>
                  {renderedLabel}
                </span>
                {lineBadge && !labelAlreadyHasLine && (
                  <span className="cut-mono text-[10px] opacity-80">{lineBadge}</span>
                )}
              </button>
            );
          }

          if (classified.status === "reference") {
            return (
              <button
                key={idx}
                type="button"
                data-workspace-ref-link={classified.referenceId}
                onClick={() =>
                  ctx.onNavigate({
                    path: "",
                    kind: "reference",
                    referenceId: classified.referenceId,
                  })
                }
                title={ctx.l("在参考视频面板中定位", "Focus in Reference Video panel")}
                className="inline-flex items-center gap-1 px-1.5 py-[1px] mx-[1px] rounded text-[11.5px] align-baseline transition-colors hover:brightness-110 cursor-pointer"
                style={{
                  background: "var(--cut-surface2)",
                  border: "1px solid var(--cut-border-light)",
                  color: "var(--cut-accent-blue)",
                }}
              >
                <FilmStrip size={11} className="shrink-0" />
                <span>{renderedLabel}</span>
              </button>
            );
          }

          if (classified.status === "cache_media") {
            const streamUrl = buildMediaStreamUrl(ctx.projectId, classified.relativePath);
            return (
              <a
                key={idx}
                href={streamUrl}
                target="_blank"
                rel="noreferrer noopener"
                data-workspace-cache-media={classified.relativePath}
              >
                {renderedLabel}
              </a>
            );
          }

          if (
            classified.status === "blocked_protocol" ||
            classified.status === "blocked_outside_project" ||
            classified.status === "blocked_traversal" ||
            classified.status === "blocked_private"
          ) {
            return (
              <span
                key={idx}
                data-workspace-blocked-link={classified.status}
                title={classified.reason}
                className="opacity-75"
              >
                {renderedLabel}
              </span>
            );
          }
        }

        const external = isExternalHref(tok.href);
        return (
          <a
            key={idx}
            href={tok.href}
            target={external ? "_blank" : undefined}
            rel={external ? "noreferrer noopener" : undefined}
          >
            {renderedLabel}
          </a>
        );
      }
      default:
        return <Fragment key={idx}>{tok.value}</Fragment>;
    }
  });
}

function CodeBlock({
  lang,
  code,
  streaming,
}: {
  lang: string;
  code: string;
  streaming?: boolean;
}) {
  const { l } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = () => {
    void copyTextSafe(code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1600);
    });
  };

  return (
    <div
      data-testid="markdown-code-block"
      className="my-2 rounded-lg overflow-hidden"
      style={{
        background: "var(--cut-code-bg)",
        border: "1px solid var(--cut-border)",
      }}
    >
      <div
        className="flex items-center justify-between gap-2 px-2.5 py-1 text-[10.5px] cut-mono"
        style={{
          background: "var(--cut-surface2)",
          borderBottom: "1px solid var(--cut-border)",
          color: "var(--cut-text-secondary)",
        }}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          <span className="truncate">{lang || l("代码", "code")}</span>
          {streaming && (
            <span
              className="w-1.5 h-1.5 rounded-full cut-pulse-dot shrink-0"
              style={{ background: "var(--cut-accent-green)" }}
              aria-hidden="true"
            />
          )}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? l("已复制代码", "Code copied") : l("复制代码", "Copy code")}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded transition-colors hover:bg-[var(--cut-surface3)] shrink-0"
          style={{
            color: copied ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
          }}
        >
          {copied ? <Check size={11} weight="bold" /> : <Copy size={11} />}
          {copied ? l("已复制", "Copied") : l("复制", "Copy")}
        </button>
      </div>
      <pre className="m-0 border-0 rounded-none cut-scroll">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownView({
  content,
  projectId,
  projectDir,
  standalone,
  onNotice,
}: MarkdownViewProps) {
  const { l } = useI18n();
  const projectResources = useProjectStore((s) => s.projectResources);
  const projectResourcesProjectId = useProjectStore((s) => s.projectResourcesProjectId);
  const projectFiles = useProjectStore((s) => s.projectFiles);

  const filePaths = useMemo(() => {
    const set = new Set<string>();
    if (!projectId || projectResourcesProjectId === projectId) {
      for (const r of projectResources) set.add(r.path);
    }
    for (const f of projectFiles) set.add(f.path);
    return Array.from(set);
  }, [projectId, projectResources, projectResourcesProjectId, projectFiles]);

  const handleNavigate = useCallback(
    (opts: Omit<ResourceNavigationOptions, "projectId" | "standalone">) => {
      if (!projectId) return;
      void navigateToWorkspaceResource({
        ...opts,
        projectId,
        standalone,
      }).then((outcome) => {
        if (outcome.message && onNotice) {
          onNotice(outcome.message);
        }
      });
    },
    [projectId, standalone, onNotice],
  );

  const inlineCtx = useMemo<RenderInlineContext>(
    () => ({
      projectId,
      projectDir,
      filePaths,
      onNavigate: handleNavigate,
      l,
    }),
    [projectId, projectDir, filePaths, handleNavigate, l],
  );

  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  if (blocks.length === 0) return null;

  return (
    <div className="cut-markdown">
      {blocks.map((block, key) => {
        switch (block.type) {
          case "code":
            return (
              <CodeBlock
                key={key}
                lang={block.lang}
                code={block.code}
                streaming={block.streaming}
              />
            );
          case "heading": {
            const body = renderInline(block.text, 0, inlineCtx);
            if (block.level === 1) return <h1 key={key}>{body}</h1>;
            if (block.level === 2) return <h2 key={key}>{body}</h2>;
            if (block.level === 3) return <h3 key={key}>{body}</h3>;
            return <h4 key={key}>{body}</h4>;
          }
          case "hr":
            return <hr key={key} />;
          case "blockquote":
            return (
              <blockquote key={key}>
                {block.lines.map((ql, idx) => (
                  <Fragment key={idx}>
                    {idx > 0 && <br />}
                    {ql ? renderInline(ql, 0, inlineCtx) : "\u00A0"}
                  </Fragment>
                ))}
              </blockquote>
            );
          case "table":
            return (
              <div key={key} className="cut-md-table-wrap cut-scroll" data-testid="markdown-table">
                <table>
                  <thead>
                    <tr>
                      {block.headers.map((h, ci) => (
                        <th key={ci} style={{ textAlign: block.alignments[ci] ?? "left" }}>
                          {renderInline(h, 0, inlineCtx)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci} style={{ textAlign: block.alignments[ci] ?? "left" }}>
                            {renderInline(cell, 0, inlineCtx)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "ul": {
            const hasTasks = block.items.some((item) => item.checked !== null);
            return (
              <ul key={key} className={hasTasks ? "cut-md-task-list" : undefined}>
                {block.items.map((item, idx) =>
                  item.checked !== null ? (
                    <li
                      key={idx}
                      className="cut-md-task-item"
                      style={item.indent > 0 ? { marginLeft: `${item.indent * 14}px` } : undefined}
                    >
                      <span
                        aria-hidden="true"
                        className="mt-[3px] w-3.5 h-3.5 rounded-[3px] shrink-0 inline-flex items-center justify-center"
                        style={{
                          background: item.checked
                            ? "var(--cut-accent-green-light)"
                            : "var(--cut-bg)",
                          border: `1px solid ${
                            item.checked
                              ? "var(--cut-accent-green-border)"
                              : "var(--cut-border-light)"
                          }`,
                          color: "var(--cut-accent-green)",
                        }}
                      >
                        {item.checked && <Check size={9} weight="bold" />}
                      </span>
                      <span className={item.checked ? "line-through opacity-70" : undefined}>
                        {renderInline(item.text, 0, inlineCtx)}
                      </span>
                    </li>
                  ) : (
                    <li
                      key={idx}
                      style={item.indent > 0 ? { marginLeft: `${item.indent * 14}px` } : undefined}
                    >
                      {renderInline(item.text, 0, inlineCtx)}
                    </li>
                  ),
                )}
              </ul>
            );
          }
          case "ol":
            return (
              <ol key={key}>
                {block.items.map((item, idx) => (
                  <li
                    key={idx}
                    style={item.indent > 0 ? { marginLeft: `${item.indent * 14}px` } : undefined}
                  >
                    {renderInline(item.text, 0, inlineCtx)}
                  </li>
                ))}
              </ol>
            );
          case "paragraph":
            return (
              <p key={key}>
                {block.lines.map((pl, idx) => (
                  <Fragment key={idx}>
                    {idx > 0 && <br />}
                    {renderInline(pl, 0, inlineCtx)}
                  </Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
