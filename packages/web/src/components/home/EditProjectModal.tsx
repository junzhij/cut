import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ASPECT_RATIO_DIMENSIONS,
  PROJECT_DETAIL_LIMITS as LIMITS,
  type ProjectRecord,
  type UpdateProjectRequest,
} from "@cut/shared";
import { Check, SpinnerGap, WarningCircle, X } from "@phosphor-icons/react";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap";
import { isImeComposing, localizeServerError, useI18n } from "../../lib/i18n";
import { useProjectStore } from "../../stores/projectStore";
import { AspectRatioPicker } from "./AspectRatioPicker";

interface EditProjectModalProps {
  project: ProjectRecord;
  onClose: () => void;
}

const LABEL_CLASS = "block text-[11.5px] font-medium mb-1.5";

export function EditProjectModal({ project, onClose }: EditProjectModalProps) {
  const { locale, l } = useI18n();
  const updateProject = useProjectStore((s) => s.updateProject);
  // What the form started from: an agent may change the project while it is open
  const [initial] = useState(project);
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? "");
  const [aspectRatio, setAspectRatio] = useState(initial.aspectRatio);
  const [duration, setDuration] = useState(String(initial.duration));
  const [fps, setFps] = useState(String(initial.fps));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  useModalFocusTrap({ open: true, containerRef: dialogRef, initialFocusRef: nameRef });

  const requestClose = () => {
    if (!saving) onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e) || e.key !== "Escape") return;
      e.preventDefault();
      if (!saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const durationValue = Number(duration);
  const fpsValue = Number(fps);
  const durationValid = durationValue >= LIMITS.minDuration && durationValue <= LIMITS.maxDuration;
  const fpsValid =
    Number.isInteger(fpsValue) && fpsValue >= LIMITS.minFps && fpsValue <= LIMITS.maxFps;
  const valid = Boolean(name.trim()) && durationValid && fpsValid;

  const patch: UpdateProjectRequest = {};
  if (name.trim() !== initial.name) patch.name = name.trim();
  if (description.trim() !== (initial.description ?? "")) patch.description = description.trim();
  if (aspectRatio !== initial.aspectRatio) patch.aspectRatio = aspectRatio;
  if (durationValue !== initial.duration) patch.duration = durationValue;
  if (fpsValue !== initial.fps) patch.fps = fpsValue;

  const size = patch.aspectRatio ? ASPECT_RATIO_DIMENSIONS[aspectRatio] : initial;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await updateProject(project.id, patch);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? localizeServerError(err.message, locale)
          : l("保存项目信息失败", "Failed to save project details"),
      );
      setSaving(false);
    }
  };

  return (
    <div
      data-cut-web-ui="true"
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4"
      style={{ background: "rgba(0, 0, 0, 0.62)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={l("编辑项目信息", "Edit project details")}
        data-testid="edit-project-modal"
        className="cut-modal-panel w-full max-w-[480px] max-h-[86dvh] flex flex-col rounded-xl overflow-hidden focus:outline-none"
      >
        <div
          className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <h2
            className="text-[14.5px] font-semibold tracking-[-0.015em]"
            style={{ color: "var(--cut-heading)" }}
          >
            {l("编辑项目信息", "Edit project details")}
          </h2>
          <button
            type="button"
            disabled={saving}
            onClick={requestClose}
            className="cut-btn-ghost h-7 w-7 inline-flex items-center justify-center shrink-0"
            aria-label={l("关闭弹窗", "Close modal")}
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col min-h-0">
          <div
            className="px-4 sm:px-5 py-4 space-y-4 overflow-y-auto cut-scroll"
            style={{ color: "var(--cut-text-secondary)" }}
          >
            <div>
              <label htmlFor="edit-project-name" className={LABEL_CLASS}>
                {l("名称", "Name")}
              </label>
              <input
                ref={nameRef}
                id="edit-project-name"
                data-testid="edit-project-name"
                type="text"
                value={name}
                maxLength={LIMITS.nameLength}
                disabled={saving}
                onChange={(e) => setName(e.target.value)}
                className="cut-input w-full h-9 px-3 text-[12.5px]"
              />
            </div>

            <div>
              <label htmlFor="edit-project-description" className={LABEL_CLASS}>
                {l("简介", "Description")}
              </label>
              <textarea
                id="edit-project-description"
                data-testid="edit-project-description"
                rows={3}
                value={description}
                maxLength={LIMITS.descriptionLength}
                disabled={saving}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={l("这个视频讲什么、给谁看（可选）", "What the video is about and who it is for (optional)")}
                className="cut-input w-full px-3 py-2 text-[12.5px] resize-none"
              />
            </div>

            <div>
              <div className={LABEL_CLASS}>{l("画幅", "Aspect ratio")}</div>
              <div className="flex items-center gap-3">
                <AspectRatioPicker
                  testId="edit-project-aspect"
                  value={aspectRatio}
                  onChange={setAspectRatio}
                />
                <span className="text-[11px] cut-mono" style={{ color: "var(--cut-text-tertiary)" }}>
                  {size.width}×{size.height}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-project-duration" className={LABEL_CLASS}>
                  {l("时长（秒）", "Duration (seconds)")}
                </label>
                <input
                  id="edit-project-duration"
                  data-testid="edit-project-duration"
                  type="number"
                  step="any"
                  min={LIMITS.minDuration}
                  max={LIMITS.maxDuration}
                  required
                  value={duration}
                  disabled={saving}
                  onChange={(e) => setDuration(e.target.value)}
                  className="cut-input w-full h-9 px-3 text-[12.5px] cut-mono"
                />
              </div>
              <div>
                <label htmlFor="edit-project-fps" className={LABEL_CLASS}>
                  {l("帧率（fps）", "Frame rate (fps)")}
                </label>
                <input
                  id="edit-project-fps"
                  data-testid="edit-project-fps"
                  type="number"
                  step={1}
                  min={LIMITS.minFps}
                  max={LIMITS.maxFps}
                  required
                  value={fps}
                  disabled={saving}
                  onChange={(e) => setFps(e.target.value)}
                  className="cut-input w-full h-9 px-3 text-[12.5px] cut-mono"
                />
              </div>
            </div>

            {(patch.aspectRatio !== undefined || patch.duration !== undefined) && (
              <p data-testid="edit-project-note" className="text-[11.5px] leading-relaxed">
                {l(
                  "只改画布尺寸和视频结尾，画面不会自动重新排版，片段的起止时间也不变。需要调整时，可以让智能体来改。",
                  "This changes the canvas size and where the video ends. The layout and clip times stay as they are; ask an agent to adjust them if needed.",
                )}
              </p>
            )}

            {error && (
              <div
                role="alert"
                className="flex items-start gap-1.5 text-[12px]"
                style={{ color: "var(--cut-accent-red)" }}
              >
                <WarningCircle size={14} className="shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </div>

          <div
            className="flex items-center justify-end gap-2 px-4 sm:px-5 py-3 shrink-0"
            style={{ borderTop: "1px solid var(--cut-border)" }}
          >
            <button
              type="button"
              disabled={saving}
              onClick={requestClose}
              className="cut-btn-secondary h-8 px-3 text-[12px]"
            >
              {l("取消", "Cancel")}
            </button>
            <button
              type="submit"
              data-testid="edit-project-save"
              disabled={!valid || saving}
              className="cut-btn-primary h-8 px-3.5 text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {saving ? <SpinnerGap size={13} className="animate-spin" /> : <Check size={13} />}
              {l("保存", "Save")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
