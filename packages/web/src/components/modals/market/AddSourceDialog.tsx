import { useEffect, useRef, useState } from "react";
import type { TemplateInspection } from "@cut/shared";
import { SpinnerGap, Warning, X } from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../../hooks/useModalFocusTrap";
import { api } from "../../../lib/api";
import { isImeComposing, useI18n } from "../../../lib/i18n";
import { IssueList } from "./IssueList";
import { marketErrorText } from "./marketText";

interface AddSourceDialogProps {
  onClose: () => void;
  onAdded: () => void;
}

/** First shows what a repository holds, then adds exactly that commit once confirmed. */
export function AddSourceDialog({ onClose, onAdded }: AddSourceDialogProps) {
  const { locale, l } = useI18n();
  const [repo, setRepo] = useState("");
  const [ref, setRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<TemplateInspection | null>(null);
  const dialogRef = useRef<HTMLFormElement | null>(null);
  const repoRef = useRef<HTMLInputElement | null>(null);

  useModalFocusTrap({ open: true, containerRef: dialogRef, initialFocusRef: repoRef });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.defaultPrevented || e.key !== "Escape") return;
      e.preventDefault();
      if (!busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const usable = inspection && inspection.templates.length > 0 && !inspection.alreadyAdded;

  const submit = async () => {
    if (busy || !repo.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (inspection) {
        await api.addTemplateSource({
          repo: `${inspection.owner}/${inspection.repo}`,
          ref: inspection.ref,
          commit: inspection.commit,
        });
        onAdded();
        return;
      }
      const res = await api.inspectTemplateRepo({ repo, ref: ref.trim() || undefined });
      setInspection(res.inspection);
    } catch (err) {
      setError(marketErrorText(err, locale));
    } finally {
      setBusy(false);
    }
  };

  const edit = (apply: () => void) => {
    apply();
    setInspection(null);
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.56)", backdropFilter: "blur(4px)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <form
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={l("添加模板仓库", "Add template repository")}
        data-testid="market-add-source-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="w-full max-w-[540px] rounded-xl overflow-hidden flex flex-col max-h-[86vh]"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
          boxShadow: "var(--cut-shadow-lg)",
        }}
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <h3 className="text-[13.5px] font-semibold" style={{ color: "var(--cut-heading)" }}>
            {l("添加模板仓库", "Add template repository")}
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
            aria-label={l("关闭", "Close")}
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto cut-scroll">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_160px] gap-2.5">
            <label className="space-y-1 block">
              <span
                className="text-[11.5px] font-medium"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("GitHub 公开仓库", "Public GitHub repository")}
              </span>
              <input
                ref={repoRef}
                type="text"
                data-testid="market-repo-input"
                value={repo}
                disabled={busy}
                onChange={(e) => edit(() => setRepo(e.target.value))}
                placeholder="owner/repo"
                spellCheck={false}
                autoCapitalize="off"
                className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
              />
            </label>
            <label className="space-y-1 block">
              <span
                className="text-[11.5px] font-medium"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                {l("分支或标签（可选）", "Branch or tag (optional)")}
              </span>
              <input
                type="text"
                value={ref}
                disabled={busy}
                onChange={(e) => edit(() => setRef(e.target.value))}
                placeholder={l("默认分支", "Default branch")}
                spellCheck={false}
                autoCapitalize="off"
                className="cut-input w-full h-8 px-2.5 text-[12px] cut-mono"
              />
            </label>
          </div>

          {inspection && (
            <div
              data-testid="market-inspection"
              className="rounded-lg p-3 space-y-2 text-[12px]"
              style={{ background: "var(--cut-bg)", border: "1px solid var(--cut-border)" }}
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="font-medium truncate" style={{ color: "var(--cut-heading)" }}>
                  {inspection.name}
                </span>
                <span
                  className="cut-mono text-[11px] shrink-0"
                  style={{ color: "var(--cut-text-tertiary)" }}
                >
                  {inspection.owner}/{inspection.repo} @ {inspection.commit.slice(0, 7)}
                </span>
              </div>
              <p style={{ color: "var(--cut-text)" }}>
                {inspection.alreadyAdded
                  ? l(
                      "这个仓库已经添加过了。要更新它，请在来源列表里点「检查更新」。",
                      "Already added. Use Check for updates in the source list to update it.",
                    )
                  : l(
                      `目录里有 ${inspection.templates.length} 个模板。模板文件会在你选中它时下载，通过检查后才能插入。`,
                      `${inspection.templates.length} template(s) listed. A template's files are downloaded when you select it, and it can be inserted once they pass the checks.`,
                    )}
              </p>
              {inspection.templates.length > 0 && (
                <p className="text-[11.5px]" style={{ color: "var(--cut-text-secondary)" }}>
                  {inspection.templates
                    .slice(0, 8)
                    .map((t) => t.title)
                    .join(l("、", ", "))}
                  {inspection.templates.length > 8 ? "…" : ""}
                </p>
              )}
              <IssueList issues={inspection.issues} />
            </div>
          )}

          {usable && (
            <div
              className="px-3 py-2.5 rounded-lg text-[11.5px] leading-relaxed flex items-start gap-2"
              style={{
                background: "var(--cut-accent-amber-light)",
                border: "1px solid var(--cut-accent-amber-border)",
                color: "var(--cut-text)",
              }}
            >
              <Warning
                size={15}
                className="shrink-0 mt-0.5"
                style={{ color: "var(--cut-accent-amber)" }}
              />
              <span>
                {l(
                  "模板里有别人写的代码，预览和导出时会运行。Cut 的检查能挡住常见的联网写法，但不能保证代码安全。插入后，Agent 也会读到这些文件；在自动模式下，Agent 会直接执行普通命令。请只添加你信任的仓库。",
                  "Templates contain code written by others, and it runs in previews and exports. Cut's checks catch common network calls but cannot prove the code is safe. Once inserted, agents read these files too, and in auto mode they run ordinary commands directly. Only add repositories you trust.",
                )}
              </span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3 py-2 rounded-lg text-[11.5px]"
              style={{
                background: "var(--cut-accent-red-light)",
                border: "1px solid var(--cut-accent-red-border)",
                color: "var(--cut-accent-red)",
              }}
            >
              {error}
            </div>
          )}
        </div>

        <div
          className="px-4 py-3 flex items-center justify-end gap-2 shrink-0"
          style={{ borderTop: "1px solid var(--cut-border)" }}
        >
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="cut-btn-ghost h-8 px-3 text-[12px]"
          >
            {l("取消", "Cancel")}
          </button>
          <button
            type="submit"
            data-testid="market-add-source-submit"
            disabled={busy || !repo.trim() || (inspection !== null && !usable)}
            className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5"
          >
            {busy && <SpinnerGap size={13} className="animate-spin" />}
            {inspection
              ? l("信任并添加", "Trust and add")
              : busy
                ? l("正在读取目录…", "Reading catalog…")
                : l("查看仓库", "Look up")}
          </button>
        </div>
      </form>
    </div>
  );
}
