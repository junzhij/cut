import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  REFERENCE_ONLY_TAG,
  type MarketTemplate,
  type TemplateIssue,
  type TemplateSourceRecord,
} from "@cut/shared";
import {
  ArrowLeft,
  ChatCircleText,
  FilmSlate,
  ListChecks,
  MagnifyingGlass,
  Plus,
  Sparkle,
  SpinnerGap,
} from "@phosphor-icons/react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { MarkdownView } from "../../chat/MarkdownView";
import { marketErrorText, marketIssueText } from "./marketText";
import {
  commonTags,
  EMPTY_MARKET_FILTER,
  filterMarketTemplates,
  templateUse,
  type AspectFilter,
  type DurationFilter,
  type MarketFilter,
  type TemplateUse,
} from "./marketFilter";

interface TemplateBrowserProps {
  templates: MarketTemplate[];
  sources: TemplateSourceRecord[];
  inProject: boolean;
  canInsert: boolean;
  onInsert: (template: MarketTemplate) => void;
  /** Hands the template to the agent of the open project, or to the producer outside one. */
  onAskAgent: (template: MarketTemplate) => void;
  /** Called after a template's files were fetched, so that lists and counts are read again. */
  onPrepared: () => Promise<unknown>;
  onOpenSources: () => void;
}

type Preparation =
  | { state: "loading" }
  | { state: "ready"; recipe: string | null }
  | { state: "rejected"; issue: TemplateIssue }
  | { state: "failed"; error: unknown };

/** Fetches and checks the selected template; it may be inserted only once that is done. */
function usePreparation(template: MarketTemplate | null, onPrepared: () => Promise<unknown>) {
  const [result, setResult] = useState<{ id: string; value: Preparation } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const onPreparedRef = useRef(onPrepared);
  onPreparedRef.current = onPrepared;
  const id = template?.id ?? null;
  const sourceId = template?.sourceId;
  const name = template?.name;

  useEffect(() => {
    if (!id || !sourceId || !name) return;
    let cancelled = false;
    const finish = (value: Preparation) => {
      if (!cancelled) setResult({ id, value });
    };
    setResult(null);
    api.prepareMarketTemplate(sourceId, name).then(
      ({ issue, recipe }) => {
        finish(issue ? { state: "rejected", issue } : { state: "ready", recipe });
        void onPreparedRef.current();
      },
      (error: unknown) => finish({ state: "failed", error }),
    );
    return () => {
      cancelled = true;
    };
  }, [id, sourceId, name, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const preparation: Preparation =
    result && result.id === id ? result.value : { state: "loading" };
  return { preparation, retry };
}

/** Plays pictures and films only; a template's own page is never run inside the market. */
function TemplatePreview({
  template,
  allowVideo,
  autoPlay,
}: {
  template: MarketTemplate;
  allowVideo: boolean;
  autoPlay: boolean;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [template.id]);
  if (!failed && allowVideo && template.videoUrl && (autoPlay || !template.posterUrl)) {
    return (
      <video
        src={template.videoUrl}
        poster={template.posterUrl ?? undefined}
        autoPlay={autoPlay}
        loop
        muted
        playsInline
        preload="metadata"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    );
  }
  if (!failed && template.posterUrl) {
    return (
      <img
        src={template.posterUrl}
        alt=""
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full h-full object-contain"
      />
    );
  }
  const Icon =
    template.type === "recipe" ? ListChecks : template.type === "block" ? FilmSlate : Sparkle;
  return (
    <div className="w-full h-full flex items-center justify-center">
      <Icon size={22} style={{ color: "var(--cut-text-tertiary)" }} />
    </div>
  );
}

function formatSeconds(value: number): string {
  return `${Number(value.toFixed(1))}s`;
}

const USE_TEXT: Record<TemplateUse, readonly [zh: string, en: string]> = {
  insert: ["可直接插入", "Ready to insert"],
  reference: ["仅供参考", "Reference only"],
  recipe: ["做法", "Recipe"],
};

const USE_HINT: Record<Exclude<TemplateUse, "insert">, readonly [zh: string, en: string]> = {
  reference: [
    "用来参考节奏、构图和做法，画面没有打磨到成品。让 Agent 用你的实拍素材重做。",
    "Shows timing, composition and method; its look is not finished. Have the agent rebuild it with your own footage.",
  ],
  recipe: [
    "写给 Agent 的文字步骤，没有可以直接插入的画面。",
    "Written steps for the agent. There is no scene to insert.",
  ],
};

export function TemplateBrowser({
  templates,
  sources,
  inProject,
  canInsert,
  onInsert,
  onAskAgent,
  onPrepared,
  onOpenSources,
}: TemplateBrowserProps) {
  const { locale, l } = useI18n();
  const [filter, setFilter] = useState<MarketFilter>(EMPTY_MARKET_FILTER);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);

  const visible = useMemo(() => filterMarketTemplates(templates, filter), [templates, filter]);
  const tags = useMemo(
    () =>
      commonTags(
        filter.sourceId === "all"
          ? templates
          : templates.filter((t) => t.sourceId === filter.sourceId),
      ),
    [templates, filter.sourceId],
  );
  const selected = visible.find((t) => t.id === selectedId) ?? null;
  const selectedUse = selected ? templateUse(selected) : "insert";
  const { preparation, retry } = usePreparation(selected, onPrepared);
  const enabledSources = sources.filter((s) => s.enabled && s.templateCount > 0);
  const patch = (next: Partial<MarketFilter>) => setFilter((f) => ({ ...f, ...next }));

  const selectClass = "cut-input h-8 px-2 text-[12px] min-w-0";

  return (
    <div className="flex-1 min-h-0 flex">
      <div className={`flex-1 min-w-0 flex-col ${selected ? "hidden md:flex" : "flex"}`}>
        <div
          className="px-4 py-2.5 flex flex-wrap items-center gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="relative flex-1 min-w-[160px]">
            <MagnifyingGlass
              size={13}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: "var(--cut-text-tertiary)" }}
            />
            <input
              type="search"
              data-testid="market-search"
              value={filter.query}
              onChange={(e) => patch({ query: e.target.value })}
              placeholder={l("搜索名称、说明或标签", "Search name, description or tag")}
              aria-label={l("搜索模板", "Search templates")}
              className="cut-input w-full h-8 pl-8 pr-2.5 text-[12px]"
            />
          </div>
          <select
            data-testid="market-source-filter"
            aria-label={l("来源", "Source")}
            value={filter.sourceId}
            onChange={(e) => patch({ sourceId: e.target.value, tag: "all" })}
            className={selectClass}
          >
            <option value="all">{l("全部来源", "All sources")}</option>
            {enabledSources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select
            data-testid="market-use-filter"
            aria-label={l("使用方式", "How to use")}
            value={filter.use}
            onChange={(e) => patch({ use: e.target.value as MarketFilter["use"] })}
            className={selectClass}
          >
            <option value="all">{l("全部使用方式", "Any use")}</option>
            {(Object.keys(USE_TEXT) as TemplateUse[]).map((use) => (
              <option key={use} value={use}>
                {l(...USE_TEXT[use])}
              </option>
            ))}
          </select>
          <select
            aria-label={l("用途", "Purpose")}
            value={filter.tag}
            onChange={(e) => patch({ tag: e.target.value })}
            className={selectClass}
          >
            <option value="all">{l("全部用途", "All purposes")}</option>
            {tags.map((tag) => (
              <option key={tag} value={tag}>
                {tag}
              </option>
            ))}
          </select>
          <select
            aria-label={l("画幅", "Aspect")}
            value={filter.aspect}
            onChange={(e) => patch({ aspect: e.target.value as AspectFilter })}
            className={selectClass}
          >
            <option value="all">{l("全部画幅", "Any aspect")}</option>
            <option value="landscape">{l("横屏", "Landscape")}</option>
            <option value="portrait">{l("竖屏", "Portrait")}</option>
            <option value="square">{l("方形", "Square")}</option>
          </select>
          <select
            aria-label={l("时长", "Length")}
            value={filter.duration}
            onChange={(e) => patch({ duration: e.target.value as DurationFilter })}
            className={selectClass}
          >
            <option value="all">{l("全部时长", "Any length")}</option>
            <option value="short">{l("5 秒以内", "Up to 5s")}</option>
            <option value="medium">{l("5 到 15 秒", "5 to 15s")}</option>
            <option value="long">{l("15 秒以上", "Over 15s")}</option>
          </select>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto cut-scroll p-4">
          {visible.length === 0 ? (
            <div
              className="h-full flex flex-col items-center justify-center gap-3 text-center text-[12.5px]"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              {templates.length === 0
                ? l("已启用的来源里还没有模板。", "The enabled sources have no templates yet.")
                : l("没有符合条件的模板。", "No template matches.")}
              {templates.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenSources}
                  className="cut-btn-secondary h-8 px-3 text-[12px]"
                >
                  {l("管理来源", "Manage sources")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setFilter(EMPTY_MARKET_FILTER)}
                  className="cut-btn-secondary h-8 px-3 text-[12px]"
                >
                  {l("清除筛选", "Clear filters")}
                </button>
              )}
            </div>
          ) : (
            <div
              className="grid gap-3"
              style={{ gridTemplateColumns: "repeat(auto-fill, minmax(168px, 1fr))" }}
            >
              {visible.map((template) => {
                const active = template.id === selectedId;
                const use = templateUse(template);
                return (
                  <button
                    key={template.id}
                    type="button"
                    data-testid="market-template-card"
                    data-template-id={template.id}
                    aria-pressed={active}
                    onClick={() => setSelectedId(template.id)}
                    onMouseEnter={() => setHoverId(template.id)}
                    onMouseLeave={() => setHoverId(null)}
                    onFocus={() => setHoverId(template.id)}
                    onBlur={() => setHoverId(null)}
                    className="text-left rounded-lg overflow-hidden"
                    style={{
                      background: "var(--cut-bg)",
                      border: `1px solid ${active ? "var(--cut-accent-green)" : "var(--cut-border)"}`,
                      contentVisibility: "auto",
                      containIntrinsicSize: "168px 158px",
                    }}
                  >
                    {/* A picture swapped for its film between press and release would swallow the click */}
                    <div
                      className="relative aspect-video [&>*]:pointer-events-none"
                      style={{ background: "var(--cut-code-bg)" }}
                    >
                      <TemplatePreview
                        template={template}
                        allowVideo={template.downloaded}
                        autoPlay={hoverId === template.id}
                      />
                      {use !== "insert" && (
                        <span
                          data-testid="market-use-badge"
                          className="absolute left-1.5 top-1.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                          style={{ background: "rgba(0, 0, 0, 0.72)", color: "#fff" }}
                        >
                          {l(...USE_TEXT[use])}
                        </span>
                      )}
                    </div>
                    <div className="px-2.5 py-2 space-y-0.5">
                      <div
                        className="text-[12px] font-medium truncate"
                        style={{ color: "var(--cut-heading)" }}
                      >
                        {template.title}
                      </div>
                      <div
                        className="text-[11px] flex items-center justify-between gap-2"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        <span className="truncate">{template.sourceName}</span>
                        {template.duration !== null && (
                          <span className="shrink-0">{formatSeconds(template.duration)}</span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {selected && (
        <aside
          data-testid="market-template-detail"
          className="w-full md:w-[340px] shrink-0 flex flex-col min-h-0"
          style={{ borderLeft: "1px solid var(--cut-border)" }}
        >
          <div className="flex-1 min-h-0 overflow-y-auto cut-scroll p-4 space-y-3">
            <button
              type="button"
              onClick={() => setSelectedId(null)}
              className="md:hidden cut-btn-ghost h-7 px-2 text-[11.5px] inline-flex items-center gap-1"
            >
              <ArrowLeft size={12} />
              {l("返回", "Back")}
            </button>
            <div
              className="aspect-video rounded-lg overflow-hidden"
              style={{ background: "var(--cut-code-bg)", border: "1px solid var(--cut-border)" }}
            >
              <TemplatePreview template={selected} allowVideo autoPlay />
            </div>
            <div className="space-y-1">
              <h3 className="text-[14px] font-semibold" style={{ color: "var(--cut-heading)" }}>
                {selected.title}
              </h3>
              <p
                className="text-[12px] leading-relaxed"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {selected.description}
              </p>
            </div>
            {selectedUse !== "insert" && (
              <p
                data-testid="market-use-hint"
                className="rounded-lg px-3 py-2 text-[12px] leading-relaxed"
                style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
              >
                <strong>{l(...USE_TEXT[selectedUse])}</strong>
                {l("：", ": ")}
                {l(...USE_HINT[selectedUse])}
              </p>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[11.5px]">
              {(
                [
                  [l("来源", "Source"), selected.sourceName],
                  [
                    l("类型", "Type"),
                    selected.type === "recipe"
                      ? null
                      : selected.type === "block"
                        ? l("画面片段", "Scene")
                        : l("叠加效果", "Overlay"),
                  ],
                  [
                    l("尺寸", "Size"),
                    selected.dimensions
                      ? `${selected.dimensions.width} × ${selected.dimensions.height}`
                      : selected.type === "recipe"
                        ? null
                        : l("跟随所在画面", "Follows the frame"),
                  ],
                  [
                    l("时长", "Length"),
                    selected.duration !== null
                      ? formatSeconds(selected.duration)
                      : selected.type === "recipe"
                        ? null
                        : l("跟随所在画面", "Follows the scene"),
                  ],
                  [l("需要", "Needs"), selected.needs.join(l("、", ", "))],
                  [l("作者", "Author"), selected.author],
                  [l("许可证", "License"), selected.license ?? l("未注明", "Not stated")],
                  [l("标签", "Tags"), selected.tags.filter((tag) => tag !== REFERENCE_ONLY_TAG).join(", ")],
                  [l("可调参数", "Parameters"), selected.params.map((p) => p.label).join(", ")],
                ] as const
              )
                .filter(([, value]) => value)
                .map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt style={{ color: "var(--cut-text-tertiary)" }}>{label}</dt>
                    <dd className="min-w-0 break-words" style={{ color: "var(--cut-text)" }}>
                      {value}
                    </dd>
                  </div>
                ))}
            </dl>
            {preparation.state === "ready" && preparation.recipe && (
              <div
                data-testid="market-recipe-text"
                className="pt-3 text-[12px]"
                style={{ borderTop: "1px solid var(--cut-border)" }}
              >
                <MarkdownView content={preparation.recipe} standalone />
              </div>
            )}
          </div>
          <div
            className="p-3 space-y-2 shrink-0"
            style={{ borderTop: "1px solid var(--cut-border)" }}
          >
            {preparation.state === "rejected" && (
              <p
                role="alert"
                data-testid="market-template-issue"
                className="text-[11.5px] break-words"
                style={{ color: "var(--cut-accent-red)" }}
              >
                {l("没有通过检查，不能插入。", "Did not pass the checks and cannot be inserted. ")}
                {marketIssueText(preparation.issue, locale)}
              </p>
            )}
            {preparation.state === "failed" && (
              <div
                role="alert"
                className="text-[11.5px] flex items-center justify-between gap-2"
                style={{ color: "var(--cut-accent-red)" }}
              >
                <span className="min-w-0">{marketErrorText(preparation.error, locale)}</span>
                <button
                  type="button"
                  onClick={retry}
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px] shrink-0"
                >
                  {l("重试", "Retry")}
                </button>
              </div>
            )}
            {selectedUse !== "insert" && (
              <button
                type="button"
                data-testid="market-ask-agent-btn"
                disabled={preparation.state !== "ready"}
                onClick={() => onAskAgent(selected)}
                className="cut-btn-primary w-full h-9 text-[12.5px] inline-flex items-center justify-center gap-1.5"
              >
                {preparation.state === "loading" ? (
                  <SpinnerGap size={13} className="animate-spin" />
                ) : (
                  <ChatCircleText size={13} />
                )}
                {preparation.state === "loading"
                  ? l("正在下载并检查…", "Downloading and checking…")
                  : l("让 Agent 来做", "Have the agent build it")}
              </button>
            )}
            {selectedUse !== "recipe" && !canInsert && (
              <p className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                {inProject
                  ? l("编辑器还在加载，稍等片刻就能插入。", "The editor is still loading.")
                  : l("打开一个项目后就能插入到时间轴。", "Open a project to insert this template.")}
              </p>
            )}
            {selectedUse !== "recipe" && (
              <button
                type="button"
                data-testid="market-insert-btn"
                disabled={!canInsert || preparation.state !== "ready"}
                onClick={() => onInsert(selected)}
                className={`${selectedUse === "insert" ? "cut-btn-primary" : "cut-btn-secondary"} w-full h-9 text-[12.5px] inline-flex items-center justify-center gap-1.5`}
              >
                {preparation.state === "loading" ? (
                  <SpinnerGap size={13} className="animate-spin" />
                ) : (
                  <Plus size={13} />
                )}
                {preparation.state === "loading"
                  ? l("正在下载并检查…", "Downloading and checking…")
                  : selectedUse === "reference"
                    ? l("仍然原样插入", "Insert as is anyway")
                    : l("插入到播放头位置", "Insert at playhead")}
              </button>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
