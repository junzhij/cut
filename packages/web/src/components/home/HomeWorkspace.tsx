import { useEffect, useRef, useState } from "react";
import {
  BRAND_KIT_PRESETS,
  type AspectRatioPreset,
  type ProjectCreationMode,
  type ProjectRecord,
} from "@cut/shared";
import {
  ArrowRight,
  CheckCircle,
  FilmSlate,
  FolderOpen,
  Gear,
  Moon,
  Plus,
  SignOut,
  Sparkle,
  SpinnerGap,
  Sun,
  TextAlignLeft,
  Trash,
  UploadSimple,
  VideoCamera,
  WarningCircle,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import { useAuthStore } from "../../stores/authStore";
import { useProjectStore } from "../../stores/projectStore";
import { useSessionStore } from "../../stores/sessionStore";
import { useUiStore } from "../../stores/uiStore";
import { ImportDirectoryModal } from "./ImportDirectoryModal";

interface HomeWorkspaceProps {
  onOpenProject: (projectId: string, initialPrompt?: string) => void;
}

const ASPECT_OPTIONS: Array<{ id: AspectRatioPreset; label: string; sub: string }> = [
  { id: "16:9", label: "16:9", sub: "1920×1080" },
  { id: "9:16", label: "9:16", sub: "1080×1920" },
  { id: "1:1", label: "1:1", sub: "1080×1080" },
];

const DURATION_OPTIONS = [5, 10, 15, 30];

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

function deriveProjectName(input: string, fallback: string): string {
  const clean = input
    .trim()
    .split(/\s+/)
    .slice(0, 5)
    .join(" ")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim();
  return clean.length >= 2 ? clean.slice(0, 42) : fallback;
}

export function HomeWorkspace({ onOpenProject }: HomeWorkspaceProps) {
  const { status, logout } = useAuthStore();
  const { projects, loading, loadProjects, createProject, deleteProject } = useProjectStore();
  const { agents, loadAgentsStatus } = useSessionStore();
  const { theme, toggleTheme, setSettingsOpen, importModalOpen, setImportModalOpen } = useUiStore();

  const [mode, setMode] = useState<Exclude<ProjectCreationMode, "blank">>("make");
  const [nameInput, setNameInput] = useState("");
  const [promptInput, setPromptInput] = useState("");
  const [scriptInput, setScriptInput] = useState("");
  const [aspectRatio, setAspectRatio] = useState<AspectRatioPreset>("16:9");
  const [duration, setDuration] = useState<number>(10);
  const [brandPresetId, setBrandPresetId] = useState<string>("obsidian-studio");
  const [referenceStrategy, setReferenceStrategy] = useState<"copy_style" | "motion_brief">("copy_style");
  const [refFile, setRefFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [creating, setCreating] = useState(false);
  const [createStatus, setCreateStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void loadProjects();
    void loadAgentsStatus();
  }, [loadProjects, loadAgentsStatus]);

  const readyAgentsCount = agents.filter((a) => a.authenticated).length;

  const handleCreate = async () => {
    if (creating) return;
    setError(null);

    if (mode === "make" && !promptInput.trim()) {
      setError("Describe the video you want to create, or use Blank Project.");
      return;
    }
    if (mode === "reference" && !refFile && !promptInput.trim()) {
      setError("Upload a reference video or describe the motion style to replicate.");
      return;
    }
    if (mode === "script" && !scriptInput.trim()) {
      setError("Paste a script or narration outline first.");
      return;
    }

    setCreating(true);
    try {
      const derivedName =
        nameInput.trim() ||
        (mode === "reference" && refFile
          ? deriveProjectName(refFile.name.replace(/\.[^.]+$/, ""), "Reference Cut")
          : deriveProjectName(promptInput || scriptInput, "Untitled Cut"));

      if (mode === "reference" && refFile) {
        setCreateStatus("Creating project workspace…");
        const { project } = await createProject({
          name: derivedName,
          mode: "reference",
          prompt: promptInput.trim() || undefined,
          referenceStrategy,
          brandPresetId,
          aspectRatio,
          duration,
        });

        setCreateStatus(`Uploading ${refFile.name}…`);
        const uploaded = await api.uploadReferenceVideo(project.id, refFile);
        void api.analyzeReferenceVideo(project.id).catch(() => {});

        const strategyText =
          referenceStrategy === "copy_style"
            ? "Copy its editing rhythm, cuts, captions, and visual hierarchy."
            : "Recreate its motion choreography, typography, and layout as a fresh brief.";
        const referencePrompt = [
          `/reverse-any-video Replicate the reference video saved at \`${uploaded.relativePath}\`.`,
          strategyText,
          promptInput.trim() ? `Additional direction: ${promptInput.trim()}` : "",
        ]
          .filter(Boolean)
          .join("\n\n");

        onOpenProject(project.id, referencePrompt);
        return;
      }

      setCreateStatus("Scaffolding HyperFrames project…");
      const { project, initialPrompt } = await createProject({
        name: derivedName,
        mode,
        prompt: promptInput.trim() || undefined,
        script: mode === "script" ? scriptInput.trim() : undefined,
        brandPresetId,
        aspectRatio,
        duration,
      });

      onOpenProject(project.id, initialPrompt);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project");
      setCreating(false);
      setCreateStatus(null);
    }
  };

  const handleBlankCreate = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    setCreateStatus("Creating blank project…");
    try {
      const { project } = await createProject({
        name: nameInput.trim() || `Composition ${projects.length + 1}`,
        mode: "blank",
        brandPresetId,
        aspectRatio,
        duration,
      });
      onOpenProject(project.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create project");
      setCreating(false);
      setCreateStatus(null);
    }
  };

  const handleDelete = async (project: ProjectRecord, deleteFiles: boolean) => {
    try {
      await deleteProject(project.id, deleteFiles);
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ background: "var(--cut-bg)", color: "var(--cut-text)" }}
    >
      {/* Top Bar */}
      <header
        className="h-12 px-5 flex items-center justify-between shrink-0"
        style={{
          background: "var(--cut-surface)",
          borderBottom: "1px solid var(--cut-border)",
        }}
      >
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="2.5" width="5" height="11" rx="1" fill="var(--cut-heading)" />
              <rect x="9.5" y="2.5" width="5" height="5" rx="1" fill="var(--cut-accent-green)" />
              <rect x="9.5" y="9.5" width="5" height="4" rx="1" fill="var(--cut-border-light)" />
            </svg>
            <span
              className="text-[14px] font-semibold tracking-[-0.02em]"
              style={{ color: "var(--cut-heading)" }}
            >
              Cut
            </span>
          </div>

          <span
            className="h-3.5 w-px"
            style={{ background: "var(--cut-border)" }}
            aria-hidden="true"
          />

          <span
            className="hidden sm:inline-flex items-center gap-1.5 text-[11px] cut-mono px-2 py-0.5 rounded"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full"
              style={{ background: "var(--cut-accent-green)" }}
            />
            {status ? `${status.host}:${status.port}` : "local"}
          </span>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="hidden md:inline-flex items-center gap-1.5 text-[11px] cut-mono px-2 py-0.5 rounded transition-colors hover:opacity-90"
            style={{
              background: "var(--cut-bg)",
              border: "1px solid var(--cut-border)",
              color: "var(--cut-text-secondary)",
            }}
          >
            <span>Agents:</span>
            <span style={{ color: "var(--cut-heading)" }}>
              {readyAgentsCount}/{agents.length || 4} ready
            </span>
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="cut-btn-ghost h-8 px-2.5 text-[12px] inline-flex items-center gap-1.5"
          >
            <Gear size={14} />
            <span className="hidden sm:inline">Settings</span>
          </button>

          <button
            type="button"
            onClick={toggleTheme}
            className="cut-btn-ghost h-8 w-8 inline-flex items-center justify-center"
            title={theme === "dark" ? "Switch to Warm Paper theme" : "Switch to Dark Studio theme"}
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
          </button>

          <button
            type="button"
            onClick={() => void logout()}
            className="cut-btn-ghost h-8 px-2.5 text-[12px] inline-flex items-center gap-1.5"
            title="Lock & sign out"
          >
            <SignOut size={14} />
            <span className="hidden sm:inline">Lock</span>
          </button>
        </div>
      </header>

      {/* Scrollable Main Content */}
      <main className="flex-1 overflow-y-auto cut-scroll">
        <div className="max-w-[1120px] mx-auto px-5 py-8 space-y-10">
          {/* Creation Hero */}
          <section
            className="rounded-xl overflow-hidden"
            style={{
              background: "var(--cut-surface)",
              border: "1px solid var(--cut-border)",
            }}
          >
            {/* Mode Switcher Bar */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              style={{
                background: "var(--cut-surface2)",
                borderBottom: "1px solid var(--cut-border)",
              }}
            >
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: "make", label: "Make", icon: Sparkle },
                    { id: "reference", label: "Reference", icon: VideoCamera },
                    { id: "script", label: "Script", icon: TextAlignLeft },
                  ] as const
                ).map((tab) => {
                  const Icon = tab.icon;
                  const active = mode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setMode(tab.id);
                        setError(null);
                      }}
                      className="h-7 px-3 rounded-md text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors"
                      style={{
                        background: active ? "var(--cut-surface)" : "transparent",
                        border: `1px solid ${active ? "var(--cut-border-light)" : "transparent"}`,
                        color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                      }}
                    >
                      <Icon size={13} weight={active ? "fill" : "regular"} />
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleBlankCreate()}
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
                >
                  <Plus size={12} />
                  Blank Project
                </button>
                <button
                  type="button"
                  onClick={() => setImportModalOpen(true)}
                  className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"
                >
                  <FolderOpen size={12} />
                  Import Directory
                </button>
              </div>
            </div>

            {/* Hero Body */}
            <div className="p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="flex-1">
                  <input
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    placeholder="Project title (optional — auto-named from prompt)"
                    className="cut-input w-full h-9 px-3 text-[12.5px]"
                  />
                </div>

                {/* Aspect Ratio Pills */}
                <div
                  className="inline-flex items-center rounded-md p-0.5 shrink-0"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                  }}
                >
                  {ASPECT_OPTIONS.map((opt) => {
                    const active = aspectRatio === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAspectRatio(opt.id)}
                        title={opt.sub}
                        className="h-7 px-2.5 rounded text-[11.5px] cut-mono transition-colors"
                        style={{
                          background: active ? "var(--cut-surface2)" : "transparent",
                          color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {/* Duration Pills */}
                <div
                  className="inline-flex items-center rounded-md p-0.5 shrink-0"
                  style={{
                    background: "var(--cut-bg)",
                    border: "1px solid var(--cut-border)",
                  }}
                >
                  {DURATION_OPTIONS.map((d) => {
                    const active = duration === d;
                    return (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setDuration(d)}
                        className="h-7 px-2 rounded text-[11.5px] cut-mono transition-colors"
                        style={{
                          background: active ? "var(--cut-surface2)" : "transparent",
                          color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                          fontWeight: active ? 600 : 400,
                        }}
                      >
                        {d}s
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mode-specific editor */}
              {mode === "reference" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-secondary)" }}>
                      Remake mode:
                    </span>
                    <div
                      className="inline-flex items-center rounded-md p-0.5"
                      style={{
                        background: "var(--cut-bg)",
                        border: "1px solid var(--cut-border)",
                      }}
                    >
                      {(
                        [
                          { id: "copy_style", label: "Copy Editing Style" },
                          { id: "motion_brief", label: "Motion Brief" },
                        ] as const
                      ).map((opt) => {
                        const active = referenceStrategy === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setReferenceStrategy(opt.id)}
                            className="h-6 px-2.5 rounded text-[11px] transition-colors"
                            style={{
                              background: active ? "var(--cut-surface2)" : "transparent",
                              color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                              fontWeight: active ? 600 : 400,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      const file = e.dataTransfer.files?.[0];
                      if (file) setRefFile(file);
                    }}
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-lg p-5 text-center cursor-pointer transition-colors"
                    style={{
                      background: dragActive ? "var(--cut-surface2)" : "var(--cut-bg)",
                      border: `1px dashed ${
                        dragActive || refFile ? "var(--cut-accent-green)" : "var(--cut-border-light)"
                      }`,
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="video/*,.mp4,.mov,.webm,.mkv"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0] ?? null;
                        if (file) setRefFile(file);
                      }}
                    />
                    {refFile ? (
                      <div className="flex items-center justify-center gap-3">
                        <FilmSlate size={18} style={{ color: "var(--cut-accent-green)" }} />
                        <span
                          className="text-[12.5px] font-medium"
                          style={{ color: "var(--cut-heading)" }}
                        >
                          {refFile.name}
                        </span>
                        <span
                          className="text-[11px] cut-mono"
                          style={{ color: "var(--cut-text-secondary)" }}
                        >
                          {(refFile.size / (1024 * 1024)).toFixed(1)} MB
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRefFile(null);
                          }}
                          className="cut-btn-ghost px-2 py-0.5 text-[11px]"
                        >
                          Clear
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex justify-center">
                          <UploadSimple size={20} style={{ color: "var(--cut-text-secondary)" }} />
                        </div>
                        <div className="text-[12.5px]" style={{ color: "var(--cut-text)" }}>
                          Drop a reference video here, or click to browse
                        </div>
                        <div className="text-[11px]" style={{ color: "var(--cut-text-tertiary)" }}>
                          MP4 / WebM / MOV up to 512 MB · Uploaded to assets/ before agent run
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {mode === "script" && (
                <textarea
                  rows={4}
                  value={scriptInput}
                  onChange={(e) => setScriptInput(e.target.value)}
                  placeholder="Paste your voiceover script, scene beats, or narration timestamps… (saved as script.md)"
                  className="cut-input w-full p-3 text-[13px] resize-y"
                />
              )}

              <textarea
                rows={mode === "make" ? 3 : 2}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                placeholder={
                  mode === "make"
                    ? "Describe the video to create — visual style, typography, kinetic beats, color palette…"
                    : mode === "reference"
                      ? "Optional notes on what to adapt or customize from the reference video…"
                      : "Optional pacing, aesthetic, or visual style notes…"
                }
                className="cut-input w-full p-3 text-[13px] resize-none"
              />

              {error && (
                <div
                  className="flex items-center gap-2 rounded-md px-3 py-2 text-[12px]"
                  style={{
                    background: "var(--cut-accent-red-light)",
                    border: "1px solid var(--cut-accent-red-border)",
                    color: "var(--cut-accent-red)",
                  }}
                >
                  <WarningCircle size={14} />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                    Brand:
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {BRAND_KIT_PRESETS.map((preset) => {
                      const active = brandPresetId === preset.id;
                      const acc = preset.colors.find((c) => c.role === "accent")?.hex ?? "#22c55e";
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => setBrandPresetId(preset.id)}
                          className="h-6 px-2 rounded text-[11px] inline-flex items-center gap-1.5 transition-colors"
                          style={{
                            background: active ? "var(--cut-surface2)" : "var(--cut-bg)",
                            border: `1px solid ${active ? "var(--cut-border-light)" : "var(--cut-border)"}`,
                            color: active ? "var(--cut-heading)" : "var(--cut-text-secondary)",
                          }}
                        >
                          <span className="w-2 h-2 rounded-full" style={{ background: acc }} />
                          {preset.name.split(" ")[0]}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreate()}
                  className="cut-btn-primary whitespace-nowrap shrink-0 min-h-9 px-4 py-2 text-[12.5px] inline-flex items-center justify-center gap-2"
                >
                  {creating ? (
                    <>
                      <SpinnerGap size={14} className="animate-spin" />
                      {createStatus ?? "Creating…"}
                    </>
                  ) : (
                    <>
                      Create & Open Studio
                      <ArrowRight size={14} />
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>

          {/* Projects Grid */}
          <section className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <h2
                  className="text-[14px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--cut-heading)" }}
                >
                  Projects
                </h2>
                <span
                  className="cut-mono text-[11px] px-2 py-0.5 rounded"
                  style={{
                    background: "var(--cut-surface)",
                    border: "1px solid var(--cut-border)",
                    color: "var(--cut-text-secondary)",
                  }}
                >
                  {projects.length}
                </span>
              </div>
            </div>

            {loading && projects.length === 0 ? (
              <div className="py-12 flex items-center justify-center gap-2 text-[12.5px]">
                <SpinnerGap size={15} className="animate-spin" />
                <span style={{ color: "var(--cut-text-secondary)" }}>Loading projects…</span>
              </div>
            ) : projects.length === 0 ? (
              <div
                className="rounded-xl p-10 text-center space-y-2"
                style={{
                  background: "var(--cut-surface)",
                  border: "1px dashed var(--cut-border)",
                }}
              >
                <div className="text-[13px] font-medium" style={{ color: "var(--cut-heading)" }}>
                  No projects yet
                </div>
                <p className="text-[12px]" style={{ color: "var(--cut-text-secondary)" }}>
                  Describe a video above, upload a reference clip, or import a HyperFrames directory.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {projects.map((p) => {
                  const confirming = confirmDeleteId === p.id;
                  return (
                    <div
                      key={p.id}
                      className="cut-card p-4 flex flex-col justify-between gap-3.5 cursor-pointer group"
                      onClick={() => {
                        if (!confirming) onOpenProject(p.id);
                      }}
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3
                              className="text-[13.5px] font-semibold truncate"
                              style={{ color: "var(--cut-heading)" }}
                            >
                              {p.name}
                            </h3>
                            <div
                              className="text-[11px] cut-mono truncate mt-0.5"
                              style={{ color: "var(--cut-text-tertiary)" }}
                              title={p.dir}
                            >
                              {p.dir}
                            </div>
                          </div>
                          <span
                            className="text-[10px] cut-mono px-1.5 py-0.5 rounded shrink-0"
                            style={{
                              background:
                                p.source === "imported"
                                  ? "var(--cut-accent-blue-light)"
                                  : "var(--cut-surface2)",
                              border: `1px solid ${
                                p.source === "imported"
                                  ? "var(--cut-accent-blue-border)"
                                  : "var(--cut-border)"
                              }`,
                              color:
                                p.source === "imported"
                                  ? "var(--cut-accent-blue)"
                                  : "var(--cut-text-secondary)",
                            }}
                          >
                            {p.source}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] cut-mono">
                          <span
                            className="px-1.5 py-0.5 rounded"
                            style={{
                              background: "var(--cut-bg)",
                              border: "1px solid var(--cut-border)",
                              color: "var(--cut-text-secondary)",
                            }}
                          >
                            {p.aspectRatio} · {p.width}×{p.height} · {p.fps}fps
                          </span>
                          {p.skillsLinked && (
                            <span
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded"
                              style={{
                                background: "var(--cut-accent-green-light)",
                                border: "1px solid var(--cut-accent-green-border)",
                                color: "var(--cut-accent-green)",
                              }}
                            >
                              <CheckCircle size={10} weight="fill" />
                              skills
                            </span>
                          )}
                        </div>
                      </div>

                      <div
                        className="flex items-center justify-between pt-2.5"
                        style={{ borderTop: "1px solid var(--cut-border)" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span
                          className="text-[11px] cut-mono"
                          style={{ color: "var(--cut-text-tertiary)" }}
                        >
                          {formatRelativeTime(p.updatedAt)}
                        </span>

                        {confirming ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="cut-btn-ghost px-2 py-1 text-[11px]"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(p, p.source === "managed")}
                              className="px-2 py-1 rounded text-[11px] font-medium"
                              style={{
                                background: "var(--cut-accent-red-light)",
                                border: "1px solid var(--cut-accent-red-border)",
                                color: "var(--cut-accent-red)",
                              }}
                            >
                              {p.source === "managed" ? "Delete Files" : "Unlink"}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(p.id)}
                              className="cut-btn-ghost p-1.5 opacity-60 group-hover:opacity-100"
                              title="Remove project"
                              aria-label={`Delete ${p.name}`}
                            >
                              <Trash size={13} />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenProject(p.id)}
                              className="cut-btn-secondary h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1"
                            >
                              Open
                              <ArrowRight size={12} />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </main>

      <ImportDirectoryModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={(id) => onOpenProject(id)}
      />
    </div>
  );
}
