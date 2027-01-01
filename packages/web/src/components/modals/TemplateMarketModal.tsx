import { useCallback, useEffect, useRef, useState } from "react";
import type { MarketTemplate, TemplateSourceRecord } from "@cut/shared";
import { SpinnerGap, Storefront, X } from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api, ApiError } from "../../lib/api";
import { isImeComposing, useI18n } from "../../lib/i18n";
import { AddSourceDialog } from "./market/AddSourceDialog";
import { marketErrorText } from "./market/marketText";
import { SourceManager } from "./market/SourceManager";
import { TemplateBrowser } from "./market/TemplateBrowser";

interface TemplateMarketModalProps {
  open: boolean;
  inProject: boolean;
  /** Null while no editor is ready to receive a template. */
  onInsert: ((templateId: string) => void) | null;
  /** Puts a request into the chat box for the person to complete and send. */
  onAskAgent: (prompt: string) => void;
  onClose: () => void;
}

function agentRequest(template: MarketTemplate, l: (zh: string, en: string) => string): string {
  const name = `「${template.title}」（${template.id}）`;
  const nameEn = `"${template.title}" (${template.id})`;
  return template.type === "recipe"
    ? l(
        `按照做法${name}，用我的素材做这个效果。素材和文字是：`,
        `Follow the recipe ${nameEn} and build it with my material. The footage and text are: `,
      )
    : l(
        `参考动效${name}的节奏、构图和做法，用我的素材重做一版，不要原样插入。素材和文字是：`,
        `Take the timing, composition and method of ${nameEn} and rebuild it with my material instead of inserting it. The footage and text are: `,
      );
}

export function TemplateMarketModal(props: TemplateMarketModalProps) {
  return props.open ? <TemplateMarketDialog {...props} /> : null;
}

function TemplateMarketDialog({ inProject, onInsert, onAskAgent, onClose }: TemplateMarketModalProps) {
  const { locale, l } = useI18n();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [tab, setTab] = useState<"browse" | "sources">("browse");
  const [sources, setSources] = useState<TemplateSourceRecord[]>([]);
  const [templates, setTemplates] = useState<MarketTemplate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<{ text: string; isError: boolean } | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;

  useModalFocusTrap({ open: !adding, containerRef: dialogRef });

  useEffect(() => {
    if (adding) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.defaultPrevented || e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [adding, onClose]);

  const load = useCallback(async (): Promise<TemplateSourceRecord[]> => {
    try {
      const [s, t] = await Promise.all([api.listTemplateSources(), api.listMarketTemplates()]);
      setSources(s.sources);
      setTemplates(t.templates);
      setError(null);
      return s.sources;
    } catch (err) {
      setError(marketErrorText(err, localeRef.current));
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await load();
      // The official repository is fetched the first time the market is opened
      const official = loaded.find((s) => s.kind === "official" && s.enabled && !s.commit);
      if (!official || cancelled) return;
      setSyncingId(official.id);
      try {
        await api.updateTemplateSource(official.id);
        if (!cancelled) await load();
      } catch (err) {
        if (!cancelled) {
          // An official repository without templates yet is not a fault the person can fix
          const isError = !(err instanceof ApiError && err.code === "repo_empty");
          setSyncError({ text: marketErrorText(err, localeRef.current), isError });
        }
      } finally {
        if (!cancelled) setSyncingId(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const tabs = [
    { id: "browse" as const, label: l("浏览", "Browse") },
    { id: "sources" as const, label: l("来源", "Sources") },
  ];

  return (
    <>
      <div
        data-cut-web-ui="true"
        className="fixed inset-0 z-[110] flex items-center justify-center p-2 sm:p-5"
        style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          data-testid="template-market-modal"
          aria-label={l("模板市场", "Template Market")}
          className="w-full max-w-[1160px] h-[86vh] rounded-2xl overflow-hidden flex flex-col"
          style={{
            background: "var(--cut-surface)",
            border: "1px solid var(--cut-border-light)",
            boxShadow: "var(--cut-shadow-lg)",
          }}
        >
          <header
            className="px-4 py-3 flex items-center justify-between gap-3 shrink-0"
            style={{ borderBottom: "1px solid var(--cut-border)" }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Storefront
                size={18}
                className="shrink-0"
                style={{ color: "var(--cut-accent-green)" }}
              />
              <h2
                className="text-[14px] font-semibold truncate"
                style={{ color: "var(--cut-heading)" }}
              >
                {l("模板市场", "Template Market")}
              </h2>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="cut-segmented flex items-center gap-1" role="group">
                {tabs.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    data-testid={`market-tab-${id}`}
                    data-active={tab === id}
                    aria-pressed={tab === id}
                    onClick={() => setTab(id)}
                    className="cut-segmented-item h-7 px-3 text-[12px] font-medium"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={onClose}
                className="cut-btn-ghost h-8 w-8 inline-flex items-center justify-center"
                aria-label={l("关闭", "Close")}
              >
                <X size={15} />
              </button>
            </div>
          </header>

          {error ? (
            <div
              role="alert"
              className="flex-1 flex flex-col items-center justify-center gap-3 text-[12.5px]"
              style={{ color: "var(--cut-accent-red)" }}
            >
              {error}
              <button
                type="button"
                onClick={() => void load()}
                className="cut-btn-secondary h-8 px-3 text-[12px]"
              >
                {l("重试", "Retry")}
              </button>
            </div>
          ) : templates === null ? (
            <div
              className="flex-1 flex items-center justify-center gap-2 text-[12.5px]"
              style={{ color: "var(--cut-text-secondary)" }}
            >
              <SpinnerGap size={15} className="animate-spin" />
              {l("正在读取模板…", "Loading templates…")}
            </div>
          ) : tab === "browse" ? (
            <TemplateBrowser
              templates={templates}
              sources={sources}
              inProject={inProject}
              canInsert={onInsert !== null}
              onInsert={(template) => {
                onInsert?.(template.id);
                onClose();
              }}
              onAskAgent={(template) => {
                onAskAgent(agentRequest(template, l));
                onClose();
              }}
              onPrepared={load}
              onOpenSources={() => setTab("sources")}
            />
          ) : (
            <SourceManager
              sources={sources}
              syncingId={syncingId}
              syncError={syncError}
              onAdd={() => setAdding(true)}
              onChanged={async () => {
                setSyncError(null);
                await load();
              }}
            />
          )}
        </div>
      </div>
      {adding && (
        <AddSourceDialog
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            void load();
          }}
        />
      )}
    </>
  );
}
