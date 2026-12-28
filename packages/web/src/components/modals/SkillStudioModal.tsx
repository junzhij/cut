import { useCallback, useEffect, useMemo, useState } from "react";
import type { SkillDetail, SkillLintIssue, SkillReferenceFile } from "@cut/shared";
import {
  CheckCircle,
  FileCode,
  FilePlus,
  MagnifyingGlass,
  Plus,
  Sparkle,
  SpinnerGap,
  Trash,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { api, ApiError } from "../../lib/api";
import {
  isImeComposing,
  localizeServerError,
  localizeSkillDescription,
  localizeSkillLintMessage,
  useI18n,
} from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";

interface SkillStudioModalProps {
  open: boolean;
  onClose: () => void;
}

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function buildNewSkillTemplate(name: string, isZh: boolean): string {
  const safeName = SKILL_NAME_RE.test(name) ? name : "my-custom-skill";
  if (isZh) {
    return `---
name: ${safeName}
description: 描述 ${safeName} 在 Cut Studio 中要构建或改造的视频内容，以及智能体何时应触发此技能。
---

# ${safeName}

## 目标

明确本技能会创建或更新的项目文件（例如 \`index.html\`、\`compositions/*.html\`、\`transcript.json\` 或 \`frame.md\`）。

## 工作流程

1. 修改前先调用 \`studio_look\` 检查当前合成状态并核对现有项目文件。
2. 遵循 Cut 的 HTML/CSS/GSAP 契约以及 \`frame.md\` 中的品牌规范进行精准修改。
3. 使用 \`studio_seek\` 和 \`studio_frame\` 在关键时间点校验画面效果。

## 护栏约束

- 所有素材均应保存在本地 \`assets/\` 目录下。
- 完成前确保合成校验零错误。
`;
  }
  return `---
name: ${safeName}
description: Describe what ${safeName} builds or transforms in Cut Studio and when the agent should trigger it.
---

# ${safeName}

## Objective

State the concrete project artifacts this skill creates or updates (for example \`index.html\`, \`compositions/*.html\`, \`transcript.json\`, or \`frame.md\`).

## Workflow

1. Inspect the active composition with \`studio_look\` and check existing project files before making changes.
2. Apply focused edits following Cut's HTML/CSS/GSAP contract and any brand tokens in \`frame.md\`.
3. Verify visual output at key timestamps using \`studio_seek\` and \`studio_frame\`.

## Guardrails

- Keep all assets local under \`assets/\`.
- Leave zero composition lint errors before finishing.
`;
}

export function SkillStudioModal({ open, onClose }: SkillStudioModalProps) {
  const { locale, isZh, l } = useI18n();
  const { skills, loadSkills } = useProjectStore();
  const { sessions, activeSessionId, updateActiveSessionConfig } = useSessionStore();
  const { requestComposerDraftInsert, setLeftSidebarCollapsed } = useUiStore();

  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [newSkillName, setNewSkillName] = useState("");

  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [draftContent, setDraftContent] = useState("");
  const [draftRefs, setDraftRefs] = useState<SkillReferenceFile[]>([]);
  const [activeTab, setActiveTab] = useState<"SKILL.md" | string>("SKILL.md");
  const [newRefPromptOpen, setNewRefPromptOpen] = useState(false);
  const [newRefName, setNewRefName] = useState("");

  const [lintIssues, setLintIssues] = useState<SkillLintIssue[]>([]);
  const [lintValid, setLintValid] = useState(true);
  const [linting, setLinting] = useState(false);

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "ok" | "error";
    text: string;
    zhText?: string;
  } | null>(null);

  // Close on Escape (cancel inline reference prompt first before closing modal)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (newRefPromptOpen) {
        e.preventDefault();
        setNewRefPromptOpen(false);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, newRefPromptOpen]);

  const loadSkillDetail = useCallback(async (name: string) => {
    setLoadingDetail(true);
    setStatusMessage(null);
    try {
      const { skill } = await api.getSkillDetail(name);
      setDetail(skill);
      setDraftContent(skill.content);
      setDraftRefs(skill.references);
      setActiveTab("SKILL.md");
      setLintValid(skill.lint.valid);
      setLintIssues(skill.lint.issues);
    } catch (err) {
      const zh = useUiStore.getState().locale === "zh-CN";
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : zh ? "加载技能失败" : "Failed to load skill",
      });
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  // Load skill list + auto-select first skill on open
  useEffect(() => {
    if (!open) return;
    void loadSkills().then((loaded) => {
      if (loaded.length > 0 && !selectedName && !isCreatingNew) {
        const preferred = loaded.find((s) => s.name === "skill-creator") ?? loaded[0]!;
        setSelectedName(preferred.name);
        void loadSkillDetail(preferred.name);
      }
    });
  }, [open, loadSkills, selectedName, isCreatingNew, loadSkillDetail]);

  // Debounced live lint validation against POST /api/skills/lint
  useEffect(() => {
    if (!open) return;
    if (!draftContent.trim()) {
      setLinting(false);
      setLintValid(false);
      setLintIssues([
        {
          line: 1,
          severity: "error",
          message: l("SKILL.md 内容不能为空。", "SKILL.md content must be non-empty."),
        },
      ]);
      return;
    }
    let cancelled = false;
    setLinting(true);
    const timer = window.setTimeout(() => {
      void api
        .lintSkill(draftContent)
        .then(({ report, frontmatter }) => {
          if (cancelled) return;
          const issues = [...report.issues];
          const targetName = isCreatingNew ? newSkillName.trim() : selectedName;
          const fmName =
            typeof frontmatter?.name === "string" ? frontmatter.name.trim() : "";
          if (targetName && fmName && fmName !== targetName) {
            issues.push({
              line: 1,
              severity: "error",
              message: isZh
                ? `头部元数据 name "${fmName}" 必须与目标技能名称 "${targetName}" 一致。`
                : `Frontmatter name "${fmName}" must match target skill name "${targetName}".`,
            });
          }
          setLintValid(issues.every((i) => i.severity !== "error"));
          setLintIssues(issues);
        })
        .catch(() => {
          // keep previous lint state
        })
        .finally(() => {
          if (!cancelled) setLinting(false);
        });
    }, 240);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, draftContent, isCreatingNew, newSkillName, selectedName, isZh]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter((s) => {
      const locDesc = localizeSkillDescription(s.name, s.description, locale).toLowerCase();
      return (
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        locDesc.includes(q)
      );
    });
  }, [skills, search, locale]);

  if (!open) return null;

  const handleSelectSkill = (name: string) => {
    setIsCreatingNew(false);
    setSelectedName(name);
    setNewRefPromptOpen(false);
    void loadSkillDetail(name);
  };

  const handleStartNewSkill = () => {
    const initialSlug = "script-designer";
    setIsCreatingNew(true);
    setSelectedName(null);
    setDetail(null);
    setNewSkillName(initialSlug);
    setDraftContent(buildNewSkillTemplate(initialSlug, isZh));
    setDraftRefs([]);
    setActiveTab("SKILL.md");
    setStatusMessage(null);
    setNewRefPromptOpen(false);
  };

  const handleNewSkillNameChange = (raw: string) => {
    const slug = raw.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    const prevName = newSkillName;
    setNewSkillName(slug);
    if (SKILL_NAME_RE.test(slug)) {
      setDraftContent((prev) => {
        if (!prev.trim()) return buildNewSkillTemplate(slug, isZh);
        if (prevName && prev.includes(`name: ${prevName}`)) {
          return prev.replace(`name: ${prevName}`, `name: ${slug}`);
        }
        return prev.replace(/^name:\s*.*$/m, `name: ${slug}`);
      });
    }
  };

  const handleAddReference = () => {
    const raw = newRefName.trim().replace(/^references\//, "");
    if (!raw) return;
    const filename = raw.endsWith(".md") ? raw : `${raw}.md`;
    if (draftRefs.some((r) => r.path === filename)) {
      setActiveTab(filename);
      setNewRefPromptOpen(false);
      setNewRefName("");
      return;
    }
    setDraftRefs((prev) => [
      ...prev,
      {
        path: filename,
        content: isZh
          ? `# ${filename.replace(/\.md$/, "")}\n\n在此补充领域 Schema、检查清单或参考模板。\n`
          : `# ${filename.replace(/\.md$/, "")}\n\nAdd domain schemas, checklists, or templates here.\n`,
      },
    ]);
    setActiveTab(filename);
    setNewRefPromptOpen(false);
    setNewRefName("");
  };

  const handleRemoveReference = (refPath: string) => {
    setDraftRefs((prev) => prev.filter((r) => r.path !== refPath));
    if (activeTab === refPath) setActiveTab("SKILL.md");
  };

  const handleSave = async () => {
    const targetName = isCreatingNew ? newSkillName.trim() : selectedName;
    if (!targetName || !SKILL_NAME_RE.test(targetName)) {
      setStatusMessage({
        tone: "error",
        text: l(
          "技能名必须为小写连字符格式（例如 script-designer）。",
          "Skill name must be lowercase kebab-case (e.g. script-designer).",
        ),
      });
      return;
    }

    setSaving(true);
    setStatusMessage(null);
    try {
      const { skill } = await api.upsertSkill(targetName, {
        content: draftContent,
        references: draftRefs,
      });
      setDetail(skill);
      setSelectedName(skill.name);
      setIsCreatingNew(false);
      setLintValid(skill.lint.valid);
      setLintIssues(skill.lint.issues);
      await loadSkills();
      setStatusMessage({
        tone: "ok",
        text: `Saved /${skill.name} — available immediately in slash autocomplete.`,
        zhText: `已保存 /${skill.name} — 已立即热更新到输入框斜杠补全中。`,
      });
    } catch (err) {
      if (err instanceof ApiError) {
        setStatusMessage({ tone: "error", text: err.message });
      } else {
        setStatusMessage({
          tone: "error",
          text: err instanceof Error ? err.message : l("保存技能失败", "Failed to save skill"),
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!selectedName || detail?.isSystem) return;
    setDeleting(true);
    setStatusMessage(null);
    try {
      await api.deleteSkill(selectedName);
      const updated = await loadSkills();
      setStatusMessage({
        tone: "ok",
        text: `Deleted /${selectedName}.`,
        zhText: `已删除 /${selectedName}。`,
      });
      if (updated.length > 0) {
        const next = updated[0]!;
        setSelectedName(next.name);
        void loadSkillDetail(next.name);
      } else {
        setSelectedName(null);
        setDetail(null);
        setDraftContent("");
        setDraftRefs([]);
      }
    } catch (err) {
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : l("删除技能失败", "Failed to delete skill"),
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleLaunchSkillCreator = () => {
    const activeSession = sessions.find((s) => s.id === activeSessionId);
    if (activeSession && !activeSession.activeSkills.includes("skill-creator")) {
      void updateActiveSessionConfig({
        activeSkills: [...activeSession.activeSkills, "skill-creator"],
      });
    }
    setLeftSidebarCollapsed(false);
    requestComposerDraftInsert(
      isZh
        ? "/skill-creator 帮我创建一个专用于以下场景的领域技能："
        : "/skill-creator build a domain skill for ",
    );
    onClose();
  };

  const currentRef =
    activeTab !== "SKILL.md" ? draftRefs.find((r) => r.path === activeTab) ?? null : null;
  const errorCount = lintIssues.filter((i) => i.severity === "error").length;
  const warningCount = lintIssues.filter((i) => i.severity === "warning").length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={l("Cut 技能工作坊", "Cut Skills Studio")}
      data-testid="skill-studio-modal"
      data-cut-web-ui="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-[980px] h-[min(82vh,680px)] rounded-xl overflow-hidden flex flex-col"
        style={{
          background: "var(--cut-surface)",
          border: "1px solid var(--cut-border-light)",
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.55)",
          color: "var(--cut-text)",
        }}
      >
        {/* Top Modal Header */}
        <div
          className="h-12 px-4 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className="w-7 h-7 rounded-lg inline-flex items-center justify-center shrink-0"
              style={{
                background: "var(--cut-accent-purple-light)",
                border: "1px solid var(--cut-accent-purple-border)",
                color: "var(--cut-accent-purple)",
              }}
            >
              <Sparkle size={15} weight="fill" />
            </span>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold leading-tight" style={{ color: "var(--cut-heading)" }}>
                {l("Cut 技能工作坊", "Cut Skills Studio")}
              </div>
              <div className="text-[10.5px] cut-mono truncate" style={{ color: "var(--cut-text-tertiary)" }}>
                {l(
                  ".agents/skills · 热加载至输入框斜杠命令与所有项目",
                  ".agents/skills · Hot-reloaded into composer slash commands & every project",
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleLaunchSkillCreator}
              data-testid="launch-skill-creator-btn"
              className="cut-btn-secondary h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
              style={{
                borderColor: "var(--cut-accent-purple-border)",
                color: "var(--cut-accent-purple)",
              }}
            >
              <Sparkle size={12} weight="fill" />
              {l("用 /skill-creator 辅助编写", "Author with /skill-creator")}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label={l("关闭技能工作坊", "Close Cut Skills Studio")}
              className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Sidebar: Skill Directory */}
          <aside
            className="w-[250px] shrink-0 flex flex-col min-h-0"
            style={{
              background: "var(--cut-bg)",
              borderRight: "1px solid var(--cut-border)",
            }}
          >
            <div className="p-2.5 space-y-2 shrink-0" style={{ borderBottom: "1px solid var(--cut-border)" }}>
              <div className="relative">
                <MagnifyingGlass
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: "var(--cut-text-tertiary)" }}
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={l("筛选技能…", "Filter skills…")}
                  aria-label={l("筛选技能", "Filter skills")}
                  className="cut-input w-full h-7 pl-7 pr-2 text-[11.5px]"
                />
              </div>

              <button
                type="button"
                onClick={handleStartNewSkill}
                data-testid="new-skill-btn"
                className="cut-btn-primary w-full h-7 px-2.5 text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Plus size={12} weight="bold" />
                {l("新建自定义技能", "New Custom Skill")}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto cut-scroll p-1.5 space-y-0.5">
              {filteredSkills.map((sk) => {
                const active = !isCreatingNew && selectedName === sk.name;
                return (
                  <button
                    key={sk.name}
                    type="button"
                    onClick={() => handleSelectSkill(sk.name)}
                    className="w-full text-left px-2.5 py-2 rounded-lg transition-colors space-y-0.5"
                    style={{
                      background: active ? "var(--cut-surface2)" : "transparent",
                      border: `1px solid ${active ? "var(--cut-border-light)" : "transparent"}`,
                    }}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="text-[11.5px] cut-mono font-medium truncate"
                        style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                      >
                        /{sk.name}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {sk.isSystem && (
                          <span
                            className="text-[9px] cut-mono px-1 py-px rounded"
                            style={{
                              background: "var(--cut-surface)",
                              border: "1px solid var(--cut-border)",
                              color: "var(--cut-text-tertiary)",
                            }}
                          >
                            {l("内置", "core")}
                          </span>
                        )}
                        <span
                          className="w-1.5 h-1.5 rounded-full"
                          title={
                            sk.lintValid !== false
                              ? l("SKILL.md 校验通过", "Valid SKILL.md")
                              : l("存在校验错误", "Lint errors")
                          }
                          style={{
                            background:
                              sk.lintValid !== false
                                ? "var(--cut-accent-green)"
                                : "var(--cut-accent-red)",
                          }}
                        />
                      </div>
                    </div>
                    <p
                      className="text-[10.5px] line-clamp-2 leading-snug"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      {localizeSkillDescription(sk.name, sk.description, locale) ||
                        l("暂无描述", "No description")}
                    </p>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Pane: Editor + References + Live Lint */}
          <div className="flex-1 min-w-0 flex flex-col min-h-0">
            {/* Editor Toolbar */}
            <div
              className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0"
              style={{ borderBottom: "1px solid var(--cut-border)" }}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {isCreatingNew ? (
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[12px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                      /
                    </span>
                    <input
                      type="text"
                      value={newSkillName}
                      onChange={(e) => handleNewSkillNameChange(e.target.value)}
                      placeholder="script-designer"
                      aria-label={l("新技能名称", "New skill name")}
                      data-testid="new-skill-name-input"
                      className="cut-input h-7 px-2 text-[12px] cut-mono w-[210px]"
                    />
                  </div>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode size={14} style={{ color: "var(--cut-accent-purple)" }} />
                    <span className="text-[12.5px] font-semibold cut-mono truncate" style={{ color: "var(--cut-heading)" }}>
                      /{selectedName ?? "—"}
                    </span>
                    {detail?.isSystem && (
                      <span
                        className="text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap"
                        style={{
                          background: "var(--cut-surface2)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {l("系统技能", "System Skill")}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isCreatingNew && selectedName && !detail?.isSystem && (
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                    data-testid="delete-skill-btn"
                    className="h-7 px-2.5 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    style={{
                      background: "var(--cut-accent-red-light)",
                      border: "1px solid var(--cut-accent-red-border)",
                      color: "var(--cut-accent-red)",
                    }}
                  >
                    {deleting ? <SpinnerGap size={11} className="animate-spin" /> : <Trash size={12} />}
                    {l("删除", "Delete")}
                  </button>
                )}

                <button
                  type="button"
                  disabled={saving || !lintValid || (isCreatingNew && !SKILL_NAME_RE.test(newSkillName.trim()))}
                  onClick={() => void handleSave()}
                  data-testid="save-skill-btn"
                  className="cut-btn-primary h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap"
                >
                  {saving && <SpinnerGap size={12} className="animate-spin" />}
                  {isCreatingNew ? l("创建技能", "Create Skill") : l("保存修改", "Save Changes")}
                </button>
              </div>
            </div>

            {/* File Tabs: SKILL.md + references/*.md */}
            <div
              className="px-3 py-1.5 flex items-center gap-1 overflow-x-auto shrink-0"
              style={{
                background: "var(--cut-bg)",
                borderBottom: "1px solid var(--cut-border)",
              }}
            >
              <button
                type="button"
                onClick={() => setActiveTab("SKILL.md")}
                className="h-6 px-2.5 rounded text-[11px] cut-mono shrink-0 transition-colors"
                style={{
                  background: activeTab === "SKILL.md" ? "var(--cut-surface2)" : "transparent",
                  border: `1px solid ${activeTab === "SKILL.md" ? "var(--cut-border-light)" : "transparent"}`,
                  color: activeTab === "SKILL.md" ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                }}
              >
                SKILL.md
              </button>

              {draftRefs.map((ref) => {
                const active = activeTab === ref.path;
                return (
                  <div
                    key={ref.path}
                    className="inline-flex items-center rounded shrink-0"
                    style={{
                      background: active ? "var(--cut-surface2)" : "transparent",
                      border: `1px solid ${active ? "var(--cut-border-light)" : "transparent"}`,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setActiveTab(ref.path)}
                      className="h-6 pl-2 pr-1 text-[11px] cut-mono"
                      style={{
                        color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                    >
                      references/{ref.path}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveReference(ref.path)}
                      aria-label={isZh ? `移除 ${ref.path}` : `Remove ${ref.path}`}
                      className="h-6 px-1 hover:opacity-80"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      <X size={10} />
                    </button>
                  </div>
                );
              })}

              {newRefPromptOpen ? (
                <div className="inline-flex items-center gap-1 ml-1 shrink-0">
                  <input
                    type="text"
                    value={newRefName}
                    onChange={(e) => setNewRefName(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === "Enter") handleAddReference();
                      if (e.key === "Escape") setNewRefPromptOpen(false);
                    }}
                    placeholder="schema.md"
                    className="cut-input h-6 px-1.5 text-[11px] cut-mono w-[120px]"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={handleAddReference}
                    className="cut-btn-secondary h-6 px-2 text-[10.5px] whitespace-nowrap"
                  >
                    {l("添加", "Add")}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setNewRefPromptOpen(true)}
                  className="cut-btn-ghost h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  <FilePlus size={11} />
                  {l("+ 参考文档", "+ Reference")}
                </button>
              )}
            </div>

            {/* Code Editor Area */}
            <div className="flex-1 min-h-0 flex flex-col relative">
              {loadingDetail ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-[12px]">
                  <SpinnerGap size={15} className="animate-spin" />
                  <span style={{ color: "var(--cut-text-secondary)" }}>
                    {l("正在加载技能…", "Loading skill…")}
                  </span>
                </div>
              ) : (
                <textarea
                  value={activeTab === "SKILL.md" ? draftContent : (currentRef?.content ?? "")}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (activeTab === "SKILL.md") {
                      setDraftContent(val);
                    } else if (currentRef) {
                      setDraftRefs((prev) =>
                        prev.map((r) => (r.path === currentRef.path ? { ...r, content: val } : r)),
                      );
                    }
                  }}
                  spellCheck={false}
                  aria-label={
                    activeTab === "SKILL.md"
                      ? l("SKILL.md 编辑器", "SKILL.md editor")
                      : isZh
                        ? `参考文档 ${activeTab} 编辑器`
                        : `Reference ${activeTab} editor`
                  }
                  data-testid="skill-markdown-editor"
                  className="flex-1 w-full p-4 bg-transparent text-[12px] leading-[1.6] cut-mono resize-none focus:outline-none cut-scroll"
                  style={{ color: "var(--cut-text)" }}
                />
              )}
            </div>

            {/* Live Lint Diagnostics & Status Footer */}
            <div
              className="px-4 py-2.5 space-y-1.5 shrink-0"
              style={{
                background: "var(--cut-bg)",
                borderTop: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[11px] cut-mono">
                <div className="flex items-center gap-1.5">
                  {linting ? (
                    <SpinnerGap size={12} className="animate-spin" style={{ color: "var(--cut-text-tertiary)" }} />
                  ) : lintValid ? (
                    <CheckCircle size={13} weight="fill" style={{ color: "var(--cut-accent-green)" }} />
                  ) : (
                    <WarningCircle size={13} weight="fill" style={{ color: "var(--cut-accent-red)" }} />
                  )}
                  <span
                    data-testid="skill-lint-status"
                    style={{
                      color: lintValid ? "var(--cut-accent-green)" : "var(--cut-accent-red)",
                    }}
                  >
                    {lintValid
                      ? isZh
                        ? `SKILL.md 校验通过 · 0 错误${warningCount > 0 ? `，${warningCount} 条警告` : ""}`
                        : `Valid SKILL.md · 0 errors${warningCount > 0 ? `, ${warningCount} warning(s)` : ""}`
                      : isZh
                        ? `存在 ${errorCount} 处校验错误 — 请修复后再保存`
                        : `${errorCount} lint error(s) — fix before saving`}
                  </span>
                </div>

                {statusMessage && (
                  <span
                    className="truncate max-w-[380px]"
                    style={{
                      color:
                        statusMessage.tone === "ok"
                          ? "var(--cut-accent-green)"
                          : "var(--cut-accent-red)",
                    }}
                  >
                    {statusMessage.tone === "error"
                      ? localizeServerError(statusMessage.text, locale)
                      : isZh
                        ? (statusMessage.zhText ?? statusMessage.text)
                        : statusMessage.text}
                  </span>
                )}
              </div>

              {lintIssues.length > 0 && (
                <div className="max-h-[78px] overflow-y-auto cut-scroll space-y-1">
                  {lintIssues.map((issue, idx) => (
                    <div
                      key={`${issue.line}-${idx}`}
                      className="text-[10.5px] cut-mono px-2 py-1 rounded flex items-start gap-2"
                      style={{
                        background:
                          issue.severity === "error"
                            ? "var(--cut-accent-red-light)"
                            : "var(--cut-accent-amber-light)",
                        color:
                          issue.severity === "error"
                            ? "var(--cut-accent-red)"
                            : "var(--cut-accent-amber)",
                      }}
                    >
                      <span className="shrink-0 font-semibold">L{issue.line}</span>
                      <span className="leading-snug">{localizeSkillLintMessage(issue.message, locale)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
