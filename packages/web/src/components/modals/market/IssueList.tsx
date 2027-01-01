import type { TemplateIssue } from "@cut/shared";
import { useI18n } from "../../../lib/i18n";
import { marketIssueText } from "./marketText";

export function IssueList({ issues }: { issues: TemplateIssue[] }) {
  const { locale, l } = useI18n();
  if (issues.length === 0) return null;
  return (
    <details className="text-[11.5px]" data-testid="market-issues">
      <summary className="cursor-pointer" style={{ color: "var(--cut-accent-amber)" }}>
        {l(`${issues.length} 个模板没有通过检查`, `${issues.length} template(s) did not pass`)}
      </summary>
      <ul className="mt-1.5 space-y-1 max-h-[140px] overflow-y-auto cut-scroll">
        {issues.map((issue, i) => (
          <li
            key={`${issue.name}-${i}`}
            className="break-words"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <span className="cut-mono">{issue.name || l("（无名称）", "(no name)")}</span>{" "}
            {marketIssueText(issue, locale)}
          </li>
        ))}
      </ul>
    </details>
  );
}
