import type { CutLocale, UploadSkip } from "@cut/shared";
import { localizeServerError } from "./i18n";

/** What to add to an upload message when some files did not make it; empty when all did. */
export function describeSkippedUploads(
  skipped: readonly UploadSkip[] | undefined,
  locale: CutLocale,
): string {
  const first = skipped?.[0];
  if (!first) return "";
  const count = skipped.length;
  const reason = localizeServerError(first.reason, locale);
  return locale === "zh-CN"
    ? `；${count} 个未导入：${first.filename}（${reason}）${count > 1 ? "等" : ""}`
    : `; ${count} not imported: ${first.filename} (${reason})${count > 1 ? " and others" : ""}`;
}
