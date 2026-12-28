import { useCallback, useEffect, useRef, useState } from "react";
import type { ReferenceAnalysisResponse } from "@cut/shared";
import { usePlayerStore } from "@cut/studio";
import {
  AppWindow,
  ArrowsClockwise,
  ArrowSquareOut,
  FilmStrip,
  Link as LinkIcon,
  Plus,
  SpinnerGap,
  UploadSimple,
  X,
} from "@phosphor-icons/react";
import { api } from "../../lib/api";
import { broadcastPlayheadSeek } from "../../lib/windowSync";
import { useSessionStore } from "../../stores/sessionStore";

interface ReferencePanelProps {
  projectId: string;
  onClose: () => void;
  embeddedInFloating?: boolean;
  standalone?: boolean;
  onFloat?: () => void;
  onPopOut?: () => void;
}

export function ReferencePanel({
  projectId,
  onClose,
  embeddedInFloating = false,
  standalone = false,
  onFloat,
  onPopOut,
}: ReferencePanelProps) {
  const addPendingEdit = useSessionStore((s) => s.addPendingEdit);
  const currentTime = usePlayerStore((s) => s.currentTime);

  const [refData, setRefData] = useState<ReferenceAnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [syncPlayhead, setSyncPlayhead] = useState(true);
  const [noteDraft, setNoteDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadReference = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getReferenceAnalysis(projectId);
      setRefData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load reference video");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadReference();
  }, [loadReference]);

  // Keep reference video seek synchronized with Studio playhead when toggled on
  useEffect(() => {
    if (!syncPlayhead || !videoRef.current || !refData?.exists) return;
    const video = videoRef.current;
    const dur = refData.duration ?? video.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const target = Math.max(0, Math.min(dur - 0.05, currentTime));
    if (Math.abs(video.currentTime - target) > 0.25) {
      try {
        video.currentTime = target;
      } catch {
        // ignore seek before metadata ready
      }
    }
  }, [currentTime, syncPlayhead, refData]);

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      const data = await api.analyzeReferenceVideo(projectId);
      setRefData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to analyze reference video");
    } finally {
      setAnalyzing(false);
    }
  };

  const handleUpload = async (file: File) => {
    setUploading(true);
    setError(null);
    try {
      await api.uploadReferenceVideo(projectId, file);
      const analyzed = await api.analyzeReferenceVideo(projectId);
      setRefData(analyzed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  };

  const seekBoth = (time: number) => {
    usePlayerStore.getState().requestSeek(time);
    broadcastPlayheadSeek(projectId, time);
    if (videoRef.current) {
      try {
        videoRef.current.currentTime = time;
      } catch {
        // ignore
      }
    }
  };

  const handleStageNote = async () => {
    const text = noteDraft.trim() || `Match reference framing and motion beat around ${currentTime.toFixed(2)}s.`;
    await addPendingEdit({
      kind: "comment",
      time: currentTime,
      note: `[Reference] ${text}`,
    });
    setNoteDraft("");
  };

  return (
    <div
      className="h-full flex flex-col min-h-0"
      style={{ background: "var(--cut-surface)", color: "var(--cut-text)" }}
    >
      {/* Header (hidden when inside FloatingPanelWindow or StandalonePanelView) */}
      {!embeddedInFloating && !standalone && (
        <div
          className="h-10 px-3 flex items-center justify-between gap-2 shrink-0"
          style={{ borderBottom: "1px solid var(--cut-border)" }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <FilmStrip size={15} style={{ color: "var(--cut-accent-blue)" }} />
            <span className="text-[12.5px] font-semibold" style={{ color: "var(--cut-heading)" }}>
              Reference
            </span>
            {refData?.exists && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: "var(--cut-accent-green)" }}
              />
            )}
          </div>
          <div className="flex items-center gap-1">
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*,.mp4,.mov,.webm,.mkv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUpload(f);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
            >
              {uploading ? <SpinnerGap size={11} className="animate-spin" /> : <UploadSimple size={11} />}
              {refData?.exists ? "Replace" : "Upload"}
            </button>
            {onFloat && (
              <button
                type="button"
                onClick={onFloat}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title="Detach Reference as floating window"
                aria-label="Float Reference panel"
              >
                <AppWindow size={13} />
              </button>
            )}
            {onPopOut && (
              <button
                type="button"
                onClick={onPopOut}
                className="cut-btn-ghost h-6 w-6 hidden lg:inline-flex items-center justify-center"
                title="Pop out Reference to separate window"
                aria-label="Pop out Reference panel"
              >
                <ArrowSquareOut size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="cut-btn-ghost h-6 w-6 inline-flex items-center justify-center"
              aria-label="Close Reference panel"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
      {(embeddedInFloating || standalone) && (
        <input
          ref={fileInputRef}
          type="file"
          accept="video/*,.mp4,.mov,.webm,.mkv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleUpload(f);
            e.target.value = "";
          }}
        />
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto cut-scroll p-3 space-y-4">
        {loading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[12px]">
            <SpinnerGap size={14} className="animate-spin" />
            <span style={{ color: "var(--cut-text-secondary)" }}>Checking reference…</span>
          </div>
        ) : !refData?.exists ? (
          <div
            onClick={() => fileInputRef.current?.click()}
            className="rounded-lg p-6 text-center space-y-2.5 cursor-pointer hover:opacity-90 mt-2"
            style={{
              background: "var(--cut-bg)",
              border: "1px dashed var(--cut-border-light)",
            }}
          >
            <FilmStrip size={22} className="mx-auto" style={{ color: "var(--cut-text-tertiary)" }} />
            <div className="text-[12.5px] font-medium" style={{ color: "var(--cut-heading)" }}>
              No reference video yet
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: "var(--cut-text-secondary)" }}>
              Upload a reference clip to extract keyframe contact sheets and compare side by side on the same clock.
            </p>
            <button type="button" className="cut-btn-secondary h-7 px-3 text-[11.5px]">
              Upload Reference MP4
            </button>
          </div>
        ) : (
          <>
            {/* Streamed Video Player */}
            <div
              className="rounded-lg overflow-hidden"
              style={{
                background: "#000",
                border: "1px solid var(--cut-border)",
              }}
            >
              <video
                ref={videoRef}
                controls
                playsInline
                preload="metadata"
                src={refData.streamUrl}
                className="w-full max-h-[220px] object-contain"
              />
            </div>

            {/* Metadata + Sync toggle */}
            <div className="flex items-center justify-between gap-2">
              <div className="text-[10.5px] cut-mono truncate" style={{ color: "var(--cut-text-secondary)" }}>
                {refData.width && refData.height ? `${refData.width}×${refData.height}` : "video"}
                {refData.fps ? ` · ${refData.fps}fps` : ""}
                {refData.duration ? ` · ${refData.duration.toFixed(1)}s` : ""}
              </div>
              <button
                type="button"
                onClick={() => setSyncPlayhead((v) => !v)}
                className="h-6 px-2 rounded text-[10.5px] cut-mono inline-flex items-center gap-1 shrink-0"
                style={{
                  background: syncPlayhead ? "var(--cut-accent-green-light)" : "var(--cut-bg)",
                  border: `1px solid ${syncPlayhead ? "var(--cut-accent-green-border)" : "var(--cut-border)"}`,
                  color: syncPlayhead ? "var(--cut-accent-green)" : "var(--cut-text-secondary)",
                }}
              >
                <LinkIcon size={11} />
                Sync Playhead
              </button>
            </div>

            {/* Keyframe Contact Sheet */}
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <span
                  className="text-[10.5px] font-medium uppercase tracking-wider"
                  style={{ color: "var(--cut-text-secondary)" }}
                >
                  Keyframe Strip
                </span>
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => void handleAnalyze()}
                  className="cut-btn-ghost h-6 px-2 text-[10.5px] inline-flex items-center gap-1"
                >
                  <ArrowsClockwise size={11} className={analyzing ? "animate-spin" : ""} />
                  {refData.keyframes.length > 0 ? "Re-extract" : "Extract frames"}
                </button>
              </div>

              {refData.keyframes.length > 0 ? (
                <div className="grid grid-cols-3 gap-1.5">
                  {refData.keyframes.map((kf, idx) => (
                    <button
                      key={`${kf.time}-${idx}`}
                      type="button"
                      onClick={() => seekBoth(kf.time)}
                      className="rounded overflow-hidden group text-left transition-colors"
                      style={{
                        background: "var(--cut-bg)",
                        border: "1px solid var(--cut-border)",
                      }}
                    >
                      <img
                        src={kf.url}
                        alt={`Keyframe at ${kf.time.toFixed(1)}s`}
                        className="w-full aspect-video object-cover"
                      />
                      <div
                        className="px-1.5 py-0.5 text-[10px] cut-mono"
                        style={{ color: "var(--cut-text-secondary)" }}
                      >
                        {kf.time.toFixed(2)}s
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => void handleAnalyze()}
                  className="cut-btn-secondary w-full h-8 text-[11.5px] inline-flex items-center justify-center gap-1.5"
                >
                  {analyzing && <SpinnerGap size={12} className="animate-spin" />}
                  Extract 6 Keyframe Thumbnails
                </button>
              )}
            </section>

            {/* Quick Stage Remake Note */}
            <section className="space-y-1.5">
              <div
                className="text-[10.5px] font-medium uppercase tracking-wider"
                style={{ color: "var(--cut-text-secondary)" }}
              >
                Stage Comparison Note
              </div>
              <textarea
                rows={2}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder={`Note at ${currentTime.toFixed(2)}s (e.g. match title slam easing)…`}
                className="cut-input w-full p-2 text-[11.5px] resize-none"
              />
              <button
                type="button"
                onClick={() => void handleStageNote()}
                className="cut-btn-secondary w-full h-7 text-[11.5px] inline-flex items-center justify-center gap-1"
              >
                <Plus size={12} />
                Add to Pending Edits
              </button>
            </section>
          </>
        )}

        {error && (
          <div
            className="px-2.5 py-1.5 rounded text-[11px]"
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
    </div>
  );
}
