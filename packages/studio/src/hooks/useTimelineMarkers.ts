import { useEffect, useRef, useState } from "react";
import { useFileManagerContextOptional } from "../contexts/FileManagerContext";
import { useStudioShellContextOptional } from "../contexts/StudioContext";
import { readStudioFileChangePath } from "../components/editor/manualEdits";
import { onExternalFileChange } from "./fileChangeFanout";

export interface TimelineRulerMarker {
  id: string;
  time: number;
  endTime?: number;
  label: string;
  kind: "chapter" | "cue" | "todo";
  color?: string;
  note?: string;
}

const MARKERS_PATH = "markers.json";

function parseMarkersJson(raw: string): TimelineRulerMarker[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as { markers?: unknown };
    if (!Array.isArray(parsed?.markers)) return [];
    const items: TimelineRulerMarker[] = [];
    for (const entry of parsed.markers) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const t = Number(rec.time);
      if (!Number.isFinite(t) || t < 0) continue;
      const kind = rec.kind === "cue" || rec.kind === "todo" ? rec.kind : "chapter";
      items.push({
        id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `${kind}-${t}`,
        time: t,
        ...(typeof rec.endTime === "number" && Number.isFinite(rec.endTime) && rec.endTime > t
          ? { endTime: rec.endTime }
          : {}),
        label:
          typeof rec.label === "string" && rec.label.trim()
            ? rec.label.trim()
            : `${kind} @ ${t.toFixed(1)}s`,
        kind,
        ...(typeof rec.color === "string" && rec.color.trim() ? { color: rec.color.trim() } : {}),
        ...(typeof rec.note === "string" && rec.note.trim() ? { note: rec.note.trim() } : {}),
      });
    }
    return items.sort((a, b) => a.time - b.time);
  } catch {
    return [];
  }
}

/**
 * Loads project-root `markers.json` (chapter / cue / todo flags) and hot-refreshes
 * immediately on SSE `file-change` events without triggering preview reloads.
 */
export function useTimelineMarkers(): TimelineRulerMarker[] {
  const fileManager = useFileManagerContextOptional();
  const studioShell = useStudioShellContextOptional();
  const projectId = studioShell?.projectId ?? null;
  const readOptionalProjectFile = fileManager?.readOptionalProjectFile;
  const [markers, setMarkers] = useState<TimelineRulerMarker[]>([]);
  const [reloadTick, setReloadTick] = useState(0);

  const readRef = useRef(readOptionalProjectFile);
  readRef.current = readOptionalProjectFile;

  useEffect(() => {
    return onExternalFileChange((payload) => {
      const changed = readStudioFileChangePath(payload);
      if (!changed) return;
      const norm = changed.replace(/\\/g, "/").replace(/^\/+/, "");
      if (norm === "." || norm === MARKERS_PATH) {
        setReloadTick((n) => n + 1);
      }
    });
  }, []);

  useEffect(() => {
    const read = readRef.current;
    if (!read || !projectId) {
      setMarkers([]);
      return;
    }
    let cancelled = false;
    void read(MARKERS_PATH)
      .then((content) => {
        if (!cancelled) setMarkers(parseMarkersJson(content));
      })
      .catch(() => {
        if (!cancelled) setMarkers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, reloadTick]);

  return markers;
}
