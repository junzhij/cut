import type { TemplateIssue, TemplateIssueCode, TemplateMarketErrorCode } from "@cut/shared";
import { ApiError } from "../../../lib/api";
import { localizeServerError, type CutLocale } from "../../../lib/i18n";

type Pair = readonly [zh: string, en: string];

const ERROR_TEXT: Partial<Record<TemplateMarketErrorCode, Pair>> = {
  invalid_repo: [
    "请输入 owner/repo，或 github.com 上的仓库地址",
    "Enter owner/repo or a github.com repository address",
  ],
  invalid_ref: ["分支或标签的写法无效", "Invalid branch or tag"],
  repo_not_found: [
    "找不到这个仓库，或者它不是公开仓库",
    "Repository not found, or it is not public",
  ],
  ref_not_found: ["仓库里没有这个分支或标签", "The repository has no such branch or tag"],
  repo_empty: ["这个仓库还没有内容", "This repository is still empty"],
  network: [
    "连不上 GitHub，请检查运行 Cut 的电脑的网络",
    "Could not reach GitHub. Check the network of the computer running Cut",
  ],
  too_large: ["仓库或文件太大，超过了下载上限", "Over the download size limit"],
  bad_download: ["下载的文件已损坏，请重试", "The download is damaged. Try again"],
  rate_limited: [
    "GitHub 对当前网络的每小时访问次数已用完，请过一会儿再试",
    "GitHub's hourly limit for this network is used up. Try again later",
  ],
  no_registry: [
    "仓库里没有可用的 registry.json，它不是模板仓库",
    "No usable registry.json here, so this is not a template repository",
  ],
  no_templates: ["仓库里没有可用的模板", "This repository has no usable template"],
  source_not_found: ["这个来源已被移除", "This source has been removed"],
  source_exists: ["这个仓库已经添加过了", "This repository is already added"],
  source_disabled: ["这个来源已停用", "This source is turned off"],
  source_not_ready: [
    "这个来源的目录不在了，请在「来源」里重新读取",
    "This source's catalog is missing. Read it again under Sources",
  ],
};

const ISSUE_TEXT: Record<TemplateIssueCode, Pair> = {
  invalid_manifest: ["说明文件缺失或无法读取", "Manifest missing or unreadable"],
  invalid_name: ["名称不符合规则", "Invalid name"],
  invalid_type: ["不支持的类型", "Unsupported type"],
  invalid_field: ["说明文件里有字段无效", "Invalid field in the manifest"],
  duplicate_name: ["名称重复", "Duplicate name"],
  no_composition: ["没有画面文件", "No composition file"],
  has_dependencies: ["依赖其他模板，暂不支持", "Depends on other templates, which is not supported"],
  unsafe_path: ["文件路径不安全", "Unsafe file path"],
  missing_file: ["缺少文件", "Missing file"],
  unsupported_file: ["不支持的文件类型", "Unsupported file type"],
  file_too_large: ["文件太大", "File too large"],
  too_many_files: ["文件太多", "Too many files"],
  external_url: ["会访问外部地址", "Uses an external address"],
  network_code: ["包含联网或内嵌网页的代码", "Contains network or embedding code"],
  unlisted_reference: ["引用了清单之外的文件", "Uses a file that is not in its file list"],
};

export function marketErrorText(err: unknown, locale: CutLocale): string {
  const pair =
    err instanceof ApiError && err.code
      ? ERROR_TEXT[err.code as TemplateMarketErrorCode]
      : undefined;
  if (pair) return locale === "zh-CN" ? pair[0] : pair[1];
  return localizeServerError(err instanceof Error ? err.message : String(err), locale);
}

export function marketIssueText(issue: TemplateIssue, locale: CutLocale): string {
  const pair = ISSUE_TEXT[issue.code];
  const reason = pair ? (locale === "zh-CN" ? pair[0] : pair[1]) : issue.code;
  if (!issue.detail) return reason;
  return locale === "zh-CN" ? `${reason}：${issue.detail}` : `${reason}: ${issue.detail}`;
}
