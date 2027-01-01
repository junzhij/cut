import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SkillDetail, SkillLintIssue, SkillReferenceFile } from "@cut/shared";
import {
  ArrowCounterClockwise,
  ArrowLeft,
  Check,
  CheckCircle,
  Copy,
  FileCode,
  FilePlus,
  MagnifyingGlass,
  Plus,
  Sparkle,
  SpinnerGap,
  Trash,
  Warning,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { api, ApiError } from "../../lib/api";
import { copyTextSafe } from "../../lib/clipboard";
import {
  isImeComposing,
  localizeServerError,
  localizeSkillDescription,
  localizeSkillLintMessage,
  skillDisplayName,
  useI18n,
} from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { usePicked } from "../../stores/usePicked";
import { useUiStore } from "../../stores/uiStore";
import {
  computeTextMetrics,
  isSkillDraftDirty,
  normalizeReferenceFilename,
  pickDefaultNewSkillSlug,
  sanitizeSkillSlug,
  SKILL_NAME_RE,
  syncSkillFrontmatterName,
  validateSkillSlug,
} from "./skillStudioUtils";

interface SkillStudioModalProps {
  open: boolean;
  onClose: () => void;
}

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
3. 使用 \`studio_frames\`、\`studio_diagnose\` 和 \`studio_layout_snapshot\` 在关键时间点校验画面效果、字体与排版。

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
3. Verify visual output, fonts, and layout at key timestamps using \`studio_frames\`, \`studio_diagnose\`, and \`studio_layout_snapshot\`.

## Guardrails

- Keep all assets local under \`assets/\`.
- Leave zero composition lint errors before finishing.
`;
}

export function SkillStudioModal({ open, onClose }: SkillStudioModalProps) {
  const { locale, isZh, l } = useI18n();
  const { skills, loadSkills } = useProjectStore();
  const { sessions, activeSessionId, updateActiveSessionConfig } = usePicked(
    useSessionStore,
    "sessions",
    "activeSessionId",
    "updateActiveSessionConfig",
  );
  const { requestComposerDraftInsert, setLeftSidebarCollapsed } = useUiStore();

  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [newSkillName, setNewSkillName] = useState("");
  const [mobilePane, setMobilePane] = useState<"list" | "editor">("list");

  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const [draftContent, setDraftContent] = useState("");
  const [draftRefs, setDraftRefs] = useState<SkillReferenceFile[]>([]);
  const [activeTab, setActiveTab] = useState<"SKILL.md" | string>("SKILL.md");
  const [newRefPromptOpen, setNewRefPromptOpen] = useState(false);
  const [newRefName, setNewRefName] = useState("");
  const [refError, setRefError] = useState<string | null>(null);

  const [lintIssues, setLintIssues] = useState<SkillLintIssue[]>([]);
  const [lintValid, setLintValid] = useState(true);
  const [linting, setLinting] = useState(false);

  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<
    { kind: "select"; name: string } | { kind: "new" } | null
  >(null);
  const [copied, setCopied] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: "ok" | "error";
    text: string;
    zhText?: string;
  } | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sidebarListRef = useRef<HTMLDivElement | null>(null);
  const shouldRestoreFocusRef = useRef(true);
  const detailSeqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);
  const selectedNameRef = useRef<string | null>(selectedName);
  selectedNameRef.current = selectedName;

  useModalFocusTrap({
    open,
    containerRef: dialogRef,
    initialFocusRef: searchInputRef,
    shouldRestoreFocusRef,
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const loadSkillDetail = useCallback(
    async (name: string, options?: { preserveStatus?: boolean }) => {
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      if (!options?.preserveStatus) {
        setStatusMessage(null);
      }
      setConfirmDelete(false);
      setRefError(null);
    try {
      const { skill } = await api.getSkillDetail(name);
      if (seq !== detailSeqRef.current) return;
      setDetail(skill);
      setDraftContent(skill.content);
      setDraftRefs(skill.references);
      setActiveTab("SKILL.md");
      setLintValid(skill.lint.valid);
      setLintIssues(skill.lint.issues);
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      const zh = useUiStore.getState().locale === "zh-CN";
      setStatusMessage({
        tone: "error",
        text: err instanceof Error ? err.message : zh ? "加载技能失败" : "Failed to load skill",
      });
    } finally {
      if (seq === detailSeqRef.current) {
        setLoadingDetail(false);
      }
    }
  }, []);

  // Load skill list + hydrate fresh active skill once per open transition
  useEffect(() => {
    if (!open) {
      detailSeqRef.current += 1;
      setLoadingDetail(false);
      return;
    }
    let cancelled = false;
    setConfirmDelete(false);
    setPendingSwitch(null);
    setRefError(null);
    setNewRefPromptOpen(false);
    setNewRefName("");
    setStatusMessage(null);
    setSearch("");
    setIsCreatingNew(false);
    setMobilePane("list");

    void loadSkills().then((loaded) => {
      if (cancelled || loaded.length === 0) return;
      const current = selectedNameRef.current;
      const next =
        (current && loaded.find((s) => s.name === current)) ||
        loaded.find((s) => s.name === "skill-creator") ||
        loaded[0]!;
      setSelectedName(next.name);
      void loadSkillDetail(next.name);
    });
    return () => {
      cancelled = true;
    };
  }, [open, loadSkills, loadSkillDetail]);

  // Keep the active skill highlighted inside the visible scroll window of the sidebar
  useEffect(() => {
    if (!open || !selectedName || isCreatingNew) return;
    const scrollActive = () => {
      const activeBtn = sidebarListRef.current?.querySelector<HTMLElement>('[data-active="true"]');
      activeBtn?.scrollIntoView({ block: "nearest" });
    };
    scrollActive();
    const raf = window.requestAnimationFrame(scrollActive);
    return () => window.cancelAnimationFrame(raf);
  }, [open, selectedName, isCreatingNew, skills.length]);

  // Debounced live lint validation against POST /api/skills/lint
  useEffect(() => {
    if (!open || loadingDetail) return;
    if (!isCreatingNew && detail && draftContent === detail.content) {
      setLinting(false);
      setLintValid(detail.lint.valid);
      setLintIssues(detail.lint.issues);
      return;
    }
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
  }, [open, loadingDetail, draftContent, isCreatingNew, detail, newSkillName, selectedName, isZh, l]);

  const filteredSkills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter((s) => {
      const locDesc = localizeSkillDescription(s.name, s.description, locale).toLowerCase();
      return (
        s.name.toLowerCase().includes(q) ||
        skillDisplayName(s.name).includes(q) ||
        s.description.toLowerCase().includes(q) ||
        locDesc.includes(q)
      );
    });
  }, [skills, search, locale]);

  const slugCheck = useMemo(() => validateSkillSlug(newSkillName), [newSkillName]);
  const existingSkillMatch = useMemo(
    () => (isCreatingNew ? skills.find((s) => s.name === newSkillName.trim()) ?? null : null),
    [isCreatingNew, skills, newSkillName],
  );
  const isDirty = useMemo(
    () => isSkillDraftDirty({ isCreatingNew, detail, draftContent, draftRefs }),
    [isCreatingNew, detail, draftContent, draftRefs],
  );
  const canSave =
    !saving &&
    lintValid &&
    (!isCreatingNew || (slugCheck.valid && !existingSkillMatch?.isSystem));

  const handleSave = useCallback(async () => {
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
    if (isCreatingNew && existingSkillMatch?.isSystem) {
      setStatusMessage({
        tone: "error",
        text: l("不能使用内置系统技能的名称。", "Cannot overwrite a built-in system skill name."),
      });
      return;
    }

    setSaving(true);
    setStatusMessage(null);
    setPendingSwitch(null);
    try {
      const { skill } = await api.upsertSkill(targetName, {
        content: draftContent,
        references: draftRefs,
      });
      setDetail(skill);
      setSelectedName(skill.name);
      setIsCreatingNew(false);
      setConfirmDelete(false);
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
  }, [
    isCreatingNew,
    newSkillName,
    selectedName,
    existingSkillMatch,
    draftContent,
    draftRefs,
    loadSkills,
    l,
  ]);

  // Modal keyboard shortcuts: Escape cascade + Cmd/Ctrl+S save
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canSave) void handleSave();
        return;
      }
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (pendingSwitch) {
        setPendingSwitch(null);
        return;
      }
      if (confirmDelete) {
        setConfirmDelete(false);
        return;
      }
      if (newRefPromptOpen) {
        setNewRefPromptOpen(false);
        setNewRefName("");
        setRefError(null);
        return;
      }
      if (document.activeElement === searchInputRef.current && search.length > 0) {
        setSearch("");
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, pendingSwitch, newRefPromptOpen, confirmDelete, search, canSave, handleSave]);

  if (!open) return null;

  const commitSelectSkill = (name: string) => {
    setPendingSwitch(null);
    setIsCreatingNew(false);
    setSelectedName(name);
    setNewRefPromptOpen(false);
    setNewRefName("");
    setConfirmDelete(false);
    setRefError(null);
    setMobilePane("editor");
    void loadSkillDetail(name);
  };

  const commitStartNewSkill = () => {
    const initialSlug = pickDefaultNewSkillSlug(skills.map((s) => s.name));
    detailSeqRef.current += 1;
    setPendingSwitch(null);
    setLoadingDetail(false);
    setIsCreatingNew(true);
    setSelectedName(null);
    setDetail(null);
    setNewSkillName(initialSlug);
    setDraftContent(buildNewSkillTemplate(initialSlug, isZh));
    setDraftRefs([]);
    setActiveTab("SKILL.md");
    setStatusMessage(null);
    setNewRefPromptOpen(false);
    setNewRefName("");
    setConfirmDelete(false);
    setRefError(null);
    setMobilePane("editor");
  };

  const handleSelectSkill = (name: string) => {
    if (!isCreatingNew && selectedName === name) {
      setMobilePane("editor");
      return;
    }
    if (!isCreatingNew && isDirty) {
      setPendingSwitch({ kind: "select", name });
      setMobilePane("editor");
      return;
    }
    commitSelectSkill(name);
  };

  const handleStartNewSkill = () => {
    if (!isCreatingNew && isDirty) {
      setPendingSwitch({ kind: "new" });
      setMobilePane("editor");
      return;
    }
    commitStartNewSkill();
  };

  const handleNewSkillNameChange = (raw: string) => {
    const slug = sanitizeSkillSlug(raw);
    setNewSkillName(slug);
    if (SKILL_NAME_RE.test(slug)) {
      setDraftContent((prev) => {
        if (!prev.trim()) return buildNewSkillTemplate(slug, isZh);
        return syncSkillFrontmatterName(prev, slug);
      });
    }
  };

  const handleAddReference = () => {
    const parsed = normalizeReferenceFilename(newRefName);
    if (!parsed.ok) {
      if (parsed.reason === "invalid") {
        setRefError(
          l(
            "文件名仅支持字母、数字、点、横线和下划线（禁止路径分隔符）",
            "Use letters, numbers, dots, hyphens, or underscores only",
          ),
        );
      }
      return;
    }
    setRefError(null);
    const { filename } = parsed;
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
          ? `# ${filename.replace(/\.md$/i, "")}\n\n在此补充领域 Schema、检查清单或参考模板。\n`
          : `# ${filename.replace(/\.md$/i, "")}\n\nAdd domain schemas, checklists, or templates here.\n`,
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

  const handleRevert = () => {
    if (!detail) return;
    setDraftContent(detail.content);
    setDraftRefs(detail.references);
    setActiveTab("SKILL.md");
    setStatusMessage(null);
    setRefError(null);
  };

  const handleCopyActiveFile = async () => {
    const text = activeTab === "SKILL.md" ? draftContent : (currentRef?.content ?? "");
    const ok = await copyTextSafe(text);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const handleDelete = async () => {
    if (!selectedName || detail?.isSystem) return;
    setDeleting(true);
    setStatusMessage(null);
    try {
      await api.deleteSkill(selectedName);
      const deletedName = selectedName;
      const updated = await loadSkills();
      setConfirmDelete(false);
      setStatusMessage({
        tone: "ok",
        text: `Deleted /${deletedName}.`,
        zhText: `已删除 /${deletedName}。`,
      });
      if (updated.length > 0) {
        const next = updated[0]!;
        setSelectedName(next.name);
        void loadSkillDetail(next.name, { preserveStatus: true });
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
    shouldRestoreFocusRef.current = false;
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
  const activeText = activeTab === "SKILL.md" ? draftContent : (currentRef?.content ?? "");
  const textMetrics = computeTextMetrics(activeText);
  const errorCount = lintIssues.filter((i) => i.severity === "error").length;
  const warningCount = lintIssues.filter((i) => i.severity === "warning").length;

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-2.5 sm:p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={l("Cut 技能工作坊", "Cut Skills Studio")}
        data-testid="skill-studio-modal"
        className="cut-modal-panel w-full max-w-[980px] h-[min(86dvh,700px)] rounded-xl overflow-hidden flex flex-col focus:outline-none"
        style={{ color: "var(--cut-text)" }}
      >
        {/* Top Modal Header */}
        <div
          className="min-h-12 px-3.5 sm:px-4 py-2 flex items-center justify-between gap-2 sm:gap-3 shrink-0"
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
              <div className="flex items-center gap-2">
                <span
                  className="text-[13.5px] font-semibold leading-tight truncate"
                  style={{ color: "var(--cut-heading)" }}
                >
                  {l("Cut 技能工作坊", "Cut Skills Studio")}
                </span>
                <span
                  className="hidden sm:inline-block text-[10px] cut-mono px-1.5 py-px rounded"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                    color: "var(--cut-text-tertiary)",
                  }}
                >
                  {skills.length}
                </span>
              </div>
              <div
                className="hidden sm:block text-[10.5px] cut-mono truncate"
                style={{ color: "var(--cut-text-tertiary)" }}
              >
                {l(
                  ".agents/skills · 热加载至输入框斜杠命令与所有项目",
                  ".agents/skills · Hot-reloaded into composer slash commands & every project",
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={handleLaunchSkillCreator}
              data-testid="launch-skill-creator-btn"
              className="cut-btn-secondary h-7 px-2 sm:px-2.5 text-[11px] inline-flex items-center gap-1.5 whitespace-nowrap"
              style={{
                borderColor: "var(--cut-accent-purple-border)",
                color: "var(--cut-accent-purple)",
              }}
            >
              <Sparkle size={12} weight="fill" />
              <span className="hidden sm:inline">
                {l("用 /skill-creator 辅助编写", "Author with /skill-creator")}
              </span>
              <span className="sm:hidden cut-mono">/skill-creator</span>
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

        {/* Mobile Pane Switcher (< 768px) so both Directory & Editor get 100% width cleanly */}
        <div
          className="md:hidden px-3 py-1.5 flex items-center justify-between gap-2 shrink-0"
          style={{
            background: "var(--cut-bg)",
            borderBottom: "1px solid var(--cut-border)",
          }}
        >
          {mobilePane === "editor" ? (
            <button
              type="button"
              data-testid="skill-mobile-back-list"
              onClick={() => setMobilePane("list")}
              className="cut-btn-ghost h-7 px-2 text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft size={13} />
              {l(`技能目录 (${skills.length})`, `All Skills (${skills.length})`)}
            </button>
          ) : (
            <span className="text-[11.5px] font-medium" style={{ color: "var(--cut-text-secondary)" }}>
              {l(`技能目录 (${filteredSkills.length}/${skills.length})`, `Skills (${filteredSkills.length}/${skills.length})`)}
            </span>
          )}

          {mobilePane === "list" && (selectedName || isCreatingNew) && (
            <button
              type="button"
              data-testid="skill-mobile-open-editor"
              onClick={() => setMobilePane("editor")}
              className="cut-btn-secondary h-7 px-2.5 text-[11px] cut-mono inline-flex items-center gap-1 whitespace-nowrap"
            >
              <FileCode size={12} style={{ color: "var(--cut-accent-purple)" }} />
              {isCreatingNew ? l("返回编辑", "Editor") : `/${skillDisplayName(selectedName ?? "")}`}
            </button>
          )}
        </div>

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Left Sidebar: Skill Directory */}
          <aside
            className={`${
              mobilePane === "list" ? "flex" : "hidden"
            } md:flex w-full md:w-[258px] shrink-0 flex-col min-h-0`}
            style={{
              background: "var(--cut-bg)",
              borderRight: "1px solid var(--cut-border)",
            }}
          >
            <div
              className="p-2.5 space-y-2 shrink-0"
              style={{ borderBottom: "1px solid var(--cut-border)" }}
            >
              <div className="relative">
                <MagnifyingGlass
                  size={12}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: "var(--cut-text-tertiary)" }}
                />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={l("筛选技能…", "Filter skills…")}
                  aria-label={l("筛选技能", "Filter skills")}
                  className="cut-input w-full h-7 pl-7 pr-6 text-[11.5px]"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label={l("清空筛选", "Clear filter")}
                    className="cut-btn-ghost absolute right-1 top-1/2 -translate-y-1/2 h-5 w-5 inline-flex items-center justify-center"
                  >
                    <X size={11} />
                  </button>
                )}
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

            <div
              ref={sidebarListRef}
              className="flex-1 overflow-y-auto cut-scroll p-1.5 space-y-0.5"
            >
              {filteredSkills.length === 0 ? (
                <div className="py-10 px-3 text-center space-y-2">
                  <p className="text-[11.5px]" style={{ color: "var(--cut-text-tertiary)" }}>
                    {l("未找到匹配的技能", "No matching skills")}
                  </p>
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch("")}
                      className="cut-btn-secondary h-6 px-2.5 text-[11px]"
                    >
                      {l("清空筛选", "Reset filter")}
                    </button>
                  )}
                </div>
              ) : (
                filteredSkills.map((sk) => {
                  const active = !isCreatingNew && selectedName === sk.name;
                  return (
                    <button
                      key={sk.name}
                      type="button"
                      data-active={active ? "true" : "false"}
                      onClick={() => handleSelectSkill(sk.name)}
                      className="cut-skill-item w-full text-left px-2.5 py-2 rounded-lg space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span
                          className="text-[11.5px] cut-mono font-medium truncate"
                          style={{ color: active ? "var(--cut-heading)" : "var(--cut-text)" }}
                        >
                          /{skillDisplayName(sk.name)}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {sk.isSystem ? (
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
                          ) : (
                            <span
                              className="text-[9px] cut-mono px-1 py-px rounded"
                              style={{
                                background: "var(--cut-accent-purple-light)",
                                border: "1px solid var(--cut-accent-purple-border)",
                                color: "var(--cut-accent-purple)",
                              }}
                            >
                              {l("自定义", "custom")}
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
                })
              )}
            </div>
          </aside>

          {/* Right Pane: Editor + References + Live Lint */}
          <div
            className={`${
              mobilePane === "editor" ? "flex" : "hidden"
            } md:flex flex-1 min-w-0 flex-col min-h-0`}
          >
            {/* Editor Toolbar */}
            <div
              className="px-3.5 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0"
              style={{ borderBottom: "1px solid var(--cut-border)" }}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {isCreatingNew ? (
                  <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span
                      className="text-[12px] cut-mono"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    >
                      /
                    </span>
                    <input
                      type="text"
                      value={newSkillName}
                      onChange={(e) => handleNewSkillNameChange(e.target.value)}
                      placeholder="script-designer"
                      aria-label={l("新技能名称", "New skill name")}
                      aria-invalid={!slugCheck.valid}
                      data-testid="new-skill-name-input"
                      className="cut-input h-7 px-2 text-[12px] cut-mono w-[180px] sm:w-[210px]"
                    />
                    {!slugCheck.valid ? (
                      <span
                        data-testid="skill-slug-error"
                        className="text-[10.5px] cut-mono"
                        style={{ color: "var(--cut-accent-red)" }}
                      >
                        {l("仅限小写字母、数字和连字符", "Lowercase kebab-case only")}
                      </span>
                    ) : existingSkillMatch?.isSystem ? (
                      <span
                        data-testid="skill-slug-collision-error"
                        className="text-[10.5px] cut-mono"
                        style={{ color: "var(--cut-accent-red)" }}
                      >
                        {l("不可覆盖内置系统技能", "Cannot overwrite system skill")}
                      </span>
                    ) : existingSkillMatch ? (
                      <span
                        className="text-[10.5px] cut-mono"
                        style={{ color: "var(--cut-accent-amber)" }}
                      >
                        {l("已存在同名技能（保存将更新）", "Existing skill (save updates)")}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode
                      size={14}
                      className="shrink-0"
                      style={{ color: "var(--cut-accent-purple)" }}
                    />
                    <span
                      className="text-[12.5px] font-semibold cut-mono truncate"
                      style={{ color: "var(--cut-heading)" }}
                    >
                      /{selectedName ? skillDisplayName(selectedName) : "—"}
                    </span>
                    {detail?.isSystem && (
                      <span
                        className="text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
                        style={{
                          background: "var(--cut-surface2)",
                          border: "1px solid var(--cut-border)",
                          color: "var(--cut-text-secondary)",
                        }}
                      >
                        {l("系统技能", "System Skill")}
                      </span>
                    )}
                    {isDirty && (
                      <span
                        data-testid="skill-unsaved-badge"
                        className="text-[10px] cut-mono px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
                        style={{
                          background: "var(--cut-accent-amber-light)",
                          border: "1px solid var(--cut-accent-amber-border)",
                          color: "var(--cut-accent-amber)",
                        }}
                      >
                        {l("未保存", "Unsaved")}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isCreatingNew && isDirty && detail && (
                  <button
                    type="button"
                    onClick={handleRevert}
                    data-testid="revert-skill-btn"
                    className="cut-btn-ghost h-7 px-2 text-[11px] inline-flex items-center gap-1 whitespace-nowrap"
                    title={l("还原为已保存版本", "Revert unsaved changes")}
                  >
                    <ArrowCounterClockwise size={12} />
                    {l("还原", "Revert")}
                  </button>
                )}

                {!isCreatingNew && selectedName && !detail?.isSystem && (
                  confirmDelete ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => void handleDelete()}
                        data-testid="confirm-delete-skill-btn"
                        className="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap"
                        style={{
                          background: "var(--cut-accent-red)",
                          color: "#ffffff",
                        }}
                      >
                        {deleting && <SpinnerGap size={11} className="animate-spin" />}
                        {l("确认删除", "Confirm Delete")}
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => setConfirmDelete(false)}
                        className="cut-btn-ghost h-7 px-2 text-[11px] whitespace-nowrap"
                      >
                        {l("取消", "Cancel")}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(true)}
                      data-testid="delete-skill-btn"
                      className="h-7 px-2.5 rounded-md text-[11px] inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                      style={{
                        background: "var(--cut-accent-red-light)",
                        border: "1px solid var(--cut-accent-red-border)",
                        color: "var(--cut-accent-red)",
                      }}
                    >
                      <Trash size={12} />
                      {l("删除", "Delete")}
                    </button>
                  )
                )}

                <button
                  type="button"
                  disabled={!canSave}
                  onClick={() => void handleSave()}
                  data-testid="save-skill-btn"
                  title={l("保存修改 (⌘/Ctrl+S)", "Save changes (⌘/Ctrl+S)")}
                  className={`${
                    isCreatingNew || isDirty ? "cut-btn-primary" : "cut-btn-secondary"
                  } h-7 px-3 text-[11.5px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap`}
                >
                  {saving && <SpinnerGap size={12} className="animate-spin" />}
                  {isCreatingNew ? l("创建技能", "Create Skill") : l("保存修改", "Save Changes")}
                </button>
              </div>
            </div>

            {pendingSwitch && (
              <div
                role="alert"
                data-testid="skill-unsaved-switch-bar"
                className="px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] shrink-0"
                style={{
                  background: "var(--cut-accent-amber-light)",
                  borderBottom: "1px solid var(--cut-accent-amber-border)",
                  color: "var(--cut-accent-amber)",
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Warning size={13} className="shrink-0" />
                  {pendingSwitch.kind === "new"
                    ? l(
                        "当前技能有未保存修改，确定放弃并新建自定义技能？",
                        "You have unsaved changes. Discard and start a new skill?",
                      )
                    : isZh
                      ? `当前技能有未保存修改，确定放弃并切换至 /${pendingSwitch.name}？`
                      : `You have unsaved changes. Discard and switch to /${pendingSwitch.name}?`}
                </span>
                <div className="inline-flex items-center gap-1.5 ml-auto">
                  <button
                    type="button"
                    data-testid="confirm-discard-switch-btn"
                    onClick={() => {
                      if (pendingSwitch.kind === "new") commitStartNewSkill();
                      else commitSelectSkill(pendingSwitch.name);
                    }}
                    className="cut-btn-amber h-6 px-2.5 text-[11px] whitespace-nowrap"
                  >
                    {l("放弃并切换", "Discard & Switch")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingSwitch(null)}
                    className="cut-btn-ghost h-6 px-2 text-[11px] whitespace-nowrap"
                  >
                    {l("继续编辑", "Keep Editing")}
                  </button>
                </div>
              </div>
            )}

            {/* File Tabs: SKILL.md + references/*.md + Pinned Add Reference & Editor Meta */}
            <div
              className="px-3 py-1.5 flex items-center justify-between gap-2 shrink-0"
              style={{
                background: "var(--cut-bg)",
                borderBottom: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <div
                  role="tablist"
                  aria-label={l("技能文件标签", "Skill files")}
                  className="cut-segmented inline-flex items-center gap-0.5 overflow-x-auto cut-scroll min-w-0"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "SKILL.md"}
                    data-active={activeTab === "SKILL.md" ? "true" : "false"}
                    onClick={() => setActiveTab("SKILL.md")}
                    className="cut-segmented-item h-6 px-2.5 text-[11px] cut-mono shrink-0"
                  >
                    SKILL.md
                  </button>

                  {draftRefs.map((ref) => {
                    const active = activeTab === ref.path;
                    return (
                      <div
                        key={ref.path}
                        data-active={active ? "true" : "false"}
                        className="cut-segmented-item inline-flex items-center shrink-0"
                      >
                        <button
                          type="button"
                          role="tab"
                          aria-selected={active}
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
                </div>

                {/* Pinned outside scrollable tablist so adding a reference is always reachable even with many tabs */}
                <div
                  className="pl-1.5 shrink-0 flex items-center"
                  style={{ borderLeft: "1px solid var(--cut-border)" }}
                >
                  {newRefPromptOpen ? (
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <input
                        type="text"
                        value={newRefName}
                        onChange={(e) => {
                          setNewRefName(e.target.value);
                          if (refError) setRefError(null);
                        }}
                        onKeyDown={(e) => {
                          if (isImeComposing(e)) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddReference();
                          }
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setNewRefPromptOpen(false);
                            setNewRefName("");
                            setRefError(null);
                          }
                        }}
                        placeholder="schema.md"
                        aria-label={l("参考文档文件名", "Reference filename")}
                        data-testid="skill-new-ref-input"
                        className="cut-input h-6 px-1.5 text-[11px] cut-mono w-[108px] sm:w-[116px]"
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
                      data-testid="skill-add-ref-btn"
                      onClick={() => {
                        setNewRefPromptOpen(true);
                        setRefError(null);
                      }}
                      className="cut-btn-ghost h-6 px-2 text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                    >
                      <FilePlus size={11} />
                      <span className="hidden sm:inline">{l("+ 参考文档", "+ Reference")}</span>
                      <span className="sm:hidden">{l("+ 参考", "+ Ref")}</span>
                    </button>
                  )}
                </div>
              </div>

              <div
                className="flex items-center gap-1.5 sm:gap-2 pl-2 sm:pl-2.5 shrink-0 text-[10px] cut-mono"
                style={{
                  color: "var(--cut-text-tertiary)",
                  borderLeft: "1px solid var(--cut-border)",
                }}
              >
                <span className="hidden md:inline">
                  {isZh
                    ? `${textMetrics.lines} 行 · ${textMetrics.words} 词`
                    : `${textMetrics.lines}L · ${textMetrics.words}W`}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyActiveFile()}
                  className="cut-btn-ghost h-6 px-1.5 text-[10.5px] inline-flex items-center gap-1 whitespace-nowrap"
                  title={l("复制当前文件内容", "Copy active file content")}
                  aria-label={l("复制当前文件内容", "Copy active file content")}
                >
                  {copied ? (
                    <Check size={11} style={{ color: "var(--cut-accent-green)" }} />
                  ) : (
                    <Copy size={11} />
                  )}
                  <span className="hidden sm:inline">{copied ? l("已复制", "Copied") : l("复制", "Copy")}</span>
                </button>
              </div>
            </div>

            {refError && (
              <div
                role="alert"
                data-testid="skill-ref-error"
                className="px-3.5 py-1.5 text-[11px] flex items-center justify-between gap-2 shrink-0"
                style={{
                  background: "var(--cut-accent-red-light)",
                  borderBottom: "1px solid var(--cut-accent-red-border)",
                  color: "var(--cut-accent-red)",
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <WarningCircle size={12} className="shrink-0" />
                  {refError}
                </span>
                <button
                  type="button"
                  onClick={() => setRefError(null)}
                  className="hover:opacity-80"
                  aria-label={l("关闭错误提示", "Dismiss error")}
                >
                  <X size={11} />
                </button>
              </div>
            )}

            {/* Code Editor Area */}
            <div className="flex-1 min-h-0 flex flex-col relative">
              {loadingDetail ? (
                <div className="flex-1 flex items-center justify-center gap-2 text-[12px]">
                  <SpinnerGap
                    size={15}
                    className="animate-spin"
                    style={{ color: "var(--cut-accent-purple)" }}
                  />
                  <span style={{ color: "var(--cut-text-secondary)" }}>
                    {l("正在加载技能…", "Loading skill…")}
                  </span>
                </div>
              ) : (
                <textarea
                  value={activeText}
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
                  className="flex-1 w-full p-3.5 sm:p-4 bg-transparent text-[12px] leading-[1.65] cut-mono resize-none focus:outline-none cut-scroll"
                  style={{ color: "var(--cut-text)" }}
                />
              )}
            </div>

            {/* Live Lint Diagnostics & Status Footer */}
            <div
              className="px-3.5 sm:px-4 py-2.5 space-y-1.5 shrink-0"
              style={{
                background: "var(--cut-bg)",
                borderTop: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] cut-mono">
                <div className="flex items-center gap-1.5 min-w-0">
                  {linting ? (
                    <SpinnerGap
                      size={12}
                      className="animate-spin shrink-0"
                      style={{ color: "var(--cut-text-tertiary)" }}
                    />
                  ) : lintValid ? (
                    <CheckCircle
                      size={13}
                      weight="fill"
                      className="shrink-0"
                      style={{ color: "var(--cut-accent-green)" }}
                    />
                  ) : (
                    <WarningCircle
                      size={13}
                      weight="fill"
                      className="shrink-0"
                      style={{ color: "var(--cut-accent-red)" }}
                    />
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

                {statusMessage ? (
                  <span
                    className="truncate max-w-full sm:max-w-[380px]"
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
                ) : (
                  <span className="hidden sm:inline-flex items-center gap-1" style={{ color: "var(--cut-text-tertiary)" }}>
                    <kbd className="cut-kbd">⌘S</kbd>
                    <span>{l("保存", "Save")}</span>
                  </span>
                )}
              </div>

              {lintIssues.length > 0 && (
                <div className="max-h-[82px] overflow-y-auto cut-scroll space-y-1">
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
                      {issue.severity === "error" ? (
                        <WarningCircle size={12} className="shrink-0 mt-0.5" />
                      ) : (
                        <Warning size={12} className="shrink-0 mt-0.5" />
                      )}
                      <span className="shrink-0 font-semibold">L{issue.line}</span>
                      <span className="leading-snug">
                        {localizeSkillLintMessage(issue.message, locale)}
                      </span>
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
