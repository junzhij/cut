import { useState } from "react";
import type { TemplateSourceRecord, TemplateUpdateCheck } from "@cut/shared";
import { ArrowsClockwise, Plus, SpinnerGap, Trash } from "@phosphor-icons/react";
import { api } from "../../../lib/api";
import { useI18n } from "../../../lib/i18n";
import { IssueList } from "./IssueList";
import { marketErrorText } from "./marketText";

interface SourceManagerProps {
  sources: TemplateSourceRecord[];
  /** The official source is being downloaded for the first time. */
  syncingId: string | null;
  syncError: { text: string; isError: boolean } | null;
  onAdd: () => void;
  onChanged: () => Promise<void>;
}

function UpdateSummary({ check }: { check: TemplateUpdateCheck }) {
  const { l } = useI18n();
  const sep = l("、", ", ");
  const rows = [
    [l("新增", "Added"), check.added.join(sep)],
    [l("移除", "Removed"), check.removed.join(sep)],
    ...check.changed.map(
      ({ name, files }) => [l(`改动 ${name}`, `Changed ${name}`), files.join(sep)] as const,
    ),
  ].filter(([, value]) => value);
  return (
    <div className="space-y-1 text-[11.5px]">
      {rows.length === 0 ? (
        <p style={{ color: "var(--cut-text-secondary)" }}>
          {l("仓库有新提交，模板内容没有变化。", "There are new commits, but no template changed.")}
        </p>
      ) : (
        <ul className="max-h-[160px] overflow-y-auto cut-scroll space-y-0.5">
          {rows.map(([label, value]) => (
            <li key={label} className="break-words" style={{ color: "var(--cut-text-secondary)" }}>
              <span style={{ color: "var(--cut-text)" }}>{label}</span> {value}
            </li>
          ))}
        </ul>
      )}
      <IssueList issues={check.issues} />
      <p style={{ color: "var(--cut-text-tertiary)" }}>
        {l(
          "更新不会改动已经插入项目的模板。",
          "Updating does not touch templates already in your projects.",
        )}
      </p>
    </div>
  );
}

function SourceRow({
  source,
  syncing,
  syncError,
  onChanged,
}: {
  source: TemplateSourceRecord;
  syncing: boolean;
  syncError: { text: string; isError: boolean } | null;
  onChanged: () => Promise<void>;
}) {
  const { locale, l } = useI18n();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const [check, setCheck] = useState<TemplateUpdateCheck | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const working = busy || syncing;

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await task();
    } catch (err) {
      setMessage({ text: marketErrorText(err, locale), isError: true });
    } finally {
      setBusy(false);
    }
  };

  const handleCheck = () =>
    run(async () => {
      if (!source.ready) {
        await api.updateTemplateSource(source.id);
        await onChanged();
        return;
      }
      const res = await api.checkTemplateSource(source.id);
      if (res.check.upToDate) {
        setMessage({ text: l("已经是最新版本", "Already up to date"), isError: false });
      } else {
        setCheck(res.check);
      }
    });

  const handleUpdate = (commit: string) =>
    run(async () => {
      await api.updateTemplateSource(source.id, commit);
      setCheck(null);
      await onChanged();
      setMessage({ text: l("已更新", "Updated"), isError: false });
    });

  const kindLabel =
    source.kind === "bundled"
      ? l("随 Cut 安装", "Ships with Cut")
      : source.kind === "official"
        ? l("官方仓库", "Official")
        : l("第三方仓库", "Third party");
  const shownMessage = message ?? syncError;

  return (
    <li
      data-testid="market-source-row"
      data-source-id={source.id}
      className="rounded-lg p-3 space-y-2"
      style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-0.5">
          <div
            className="text-[12.5px] font-medium truncate"
            style={{ color: "var(--cut-heading)" }}
          >
            {source.kind === "official" && !source.ready
              ? l("官方模板", "Official templates")
              : source.name}
          </div>
          <div className="text-[11.5px] break-words" style={{ color: "var(--cut-text-secondary)" }}>
            {kindLabel}
            {source.owner && (
              <>
                {" · "}
                <a
                  href={`https://github.com/${source.owner}/${source.repo}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  {source.owner}/{source.repo}
                </a>
                {source.ref ? ` (${source.ref})` : ""}
              </>
            )}
            {source.commit && <span className="cut-mono"> @ {source.commit.slice(0, 7)}</span>}
            {" · "}
            {syncing
              ? l("正在下载…", "Downloading…")
              : source.ready
                ? l(`${source.templateCount} 个模板`, `${source.templateCount} template(s)`)
                : l("还没有下载", "Not downloaded yet")}
          </div>
        </div>
        <label
          className="inline-flex items-center gap-1.5 text-[11.5px] shrink-0 cursor-pointer"
          style={{ color: "var(--cut-text)" }}
        >
          <input
            type="checkbox"
            checked={source.enabled}
            disabled={working}
            aria-label={l(`启用 ${source.name}`, `Enable ${source.name}`)}
            onChange={(e) => {
              const enabled = e.target.checked;
              void run(async () => {
                await api.setTemplateSourceEnabled(source.id, enabled);
                await onChanged();
              });
            }}
          />
          {l("启用", "Enabled")}
        </label>
      </div>

      {!check && <IssueList issues={source.issues} />}
      {check && <UpdateSummary check={check} />}
      {shownMessage && (
        <p
          role="status"
          className="text-[11.5px]"
          style={{
            color: shownMessage.isError ? "var(--cut-accent-red)" : "var(--cut-text-secondary)",
          }}
        >
          {shownMessage.text}
        </p>
      )}

      {source.kind !== "bundled" && (
        <div className="flex flex-wrap items-center gap-2">
          {check ? (
            <button
              type="button"
              disabled={working}
              onClick={() => void handleUpdate(check.latestCommit)}
              className="cut-btn-primary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
            >
              {working && <SpinnerGap size={12} className="animate-spin" />}
              {l(
                `更新到 ${check.latestCommit.slice(0, 7)}`,
                `Update to ${check.latestCommit.slice(0, 7)}`,
              )}
            </button>
          ) : (
            <button
              type="button"
              disabled={working}
              onClick={() => void handleCheck()}
              className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
            >
              {working ? (
                <SpinnerGap size={12} className="animate-spin" />
              ) : (
                <ArrowsClockwise size={12} />
              )}
              {source.ready ? l("检查更新", "Check for updates") : l("下载", "Download")}
            </button>
          )}
          {source.kind === "github" &&
            (confirmRemove ? (
              <>
                <span className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                  {l("已插入项目的模板会保留。", "Templates already in projects stay.")}
                </span>
                <button
                  type="button"
                  disabled={working}
                  onClick={() =>
                    void run(async () => {
                      await api.removeTemplateSource(source.id);
                      await onChanged();
                    })
                  }
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px]"
                  style={{ color: "var(--cut-accent-red)" }}
                >
                  {l("确认移除", "Remove")}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRemove(false)}
                  className="cut-btn-ghost h-7 px-2 text-[11.5px]"
                >
                  {l("取消", "Cancel")}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={working}
                onClick={() => setConfirmRemove(true)}
                className="cut-btn-ghost h-7 px-2 text-[11.5px] inline-flex items-center gap-1.5"
              >
                <Trash size={12} />
                {l("移除", "Remove")}
              </button>
            ))}
        </div>
      )}
    </li>
  );
}

export function SourceManager({
  sources,
  syncingId,
  syncError,
  onAdd,
  onChanged,
}: SourceManagerProps) {
  const { l } = useI18n();
  return (
    <div className="flex-1 min-h-0 overflow-y-auto cut-scroll p-4">
      <div className="max-w-[720px] mx-auto space-y-3">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
            {l(
              "每个仓库都固定在你看过的那个版本，只有你点了更新才会变。",
              "Each repository stays at the version you reviewed until you update it.",
            )}
          </p>
          <button
            type="button"
            data-testid="market-add-source-btn"
            onClick={onAdd}
            className="cut-btn-primary h-8 px-3 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus size={13} />
            {l("添加仓库", "Add repository")}
          </button>
        </div>
        <ul className="space-y-2.5">
          {sources.map((source) => (
            <SourceRow
              key={source.id}
              source={source}
              syncing={syncingId === source.id}
              syncError={source.kind === "official" ? syncError : null}
              onChanged={onChanged}
            />
          ))}
        </ul>
      </div>
    </div>
  );
}
