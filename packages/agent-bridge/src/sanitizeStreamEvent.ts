import type { AgentStreamEventType } from "@cut/shared";

export interface StreamMediaPreview {
  kind: "image" | "video";
  url: string;
  label?: string;
  width?: number;
  height?: number;
}

const MAX_STRING_BYTES = 32 * 1024;
const BASE64_DATA_URI_RE = /data:(image\/[a-zA-Z0-9.+-]+);base64,[A-Za-z0-9+/=\s]{256,}/g;
const RAW_BASE64_THRESHOLD = 1024;
const RAW_BASE64_RE = /^[A-Za-z0-9+/=\r\n]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function kbLabel(charLen: number): string {
  const approxBytes = Math.round((charLen * 3) / 4);
  return `${Math.max(1, Math.round(approxBytes / 1024))} KB`;
}

function classifyMediaUrl(url: string): "image" | "video" | null {
  const lower = url.toLowerCase();
  if (lower.startsWith("/api/cut/library/items/")) {
    if (lower.includes("/contact-sheet") || lower.includes("/thumbnail")) return "image";
    return null;
  }
  if (!lower.startsWith("/api/cut/projects/") && !lower.startsWith("/api/projects/")) {
    return null;
  }
  if (lower.includes("/thumbnail/")) return "image";
  if (lower.includes("/media-stream/")) {
    if (/\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i.test(lower)) return "video";
    if (/\.(?:jpg|jpeg|png|webp|gif|avif|svg)(?:[?#]|$)/i.test(lower)) return "image";
  }
  return null;
}

function pushPreview(
  previews: StreamMediaPreview[],
  seenUrls: Set<string>,
  url: unknown,
  hint?: { kind?: "image" | "video"; label?: string; width?: number; height?: number },
): void {
  if (typeof url !== "string" || !url.trim() || previews.length >= 6) return;
  const clean = url.trim();
  if (seenUrls.has(clean)) return;
  const kind = hint?.kind ?? classifyMediaUrl(clean);
  if (!kind) return;
  seenUrls.add(clean);
  previews.push({
    kind,
    url: clean,
    ...(hint?.label ? { label: hint.label } : {}),
    ...(typeof hint?.width === "number" ? { width: hint.width } : {}),
    ...(typeof hint?.height === "number" ? { height: hint.height } : {}),
  });
}

function extractPreviewsFromObject(
  obj: Record<string, unknown>,
  previews: StreamMediaPreview[],
  seenUrls: Set<string>,
): void {
  // 1. Sub-range preview video (studio_render_preview)
  if (isRecord(obj.video) && typeof obj.video.streamUrl === "string") {
    pushPreview(previews, seenUrls, obj.video.streamUrl, {
      kind: "video",
      label:
        typeof obj.start === "number" && typeof obj.end === "number"
          ? `Preview ${obj.start.toFixed(1)}s–${obj.end.toFixed(1)}s`
          : "Preview clip",
    });
  }

  // 2. Contact sheet (studio_frames / studio_contact_sheet / studio_render_preview)
  if (isRecord(obj.contactSheet) && typeof obj.contactSheet.streamUrl === "string") {
    pushPreview(previews, seenUrls, obj.contactSheet.streamUrl, {
      kind: "image",
      label: "Contact sheet",
      width: typeof obj.contactSheet.width === "number" ? obj.contactSheet.width : undefined,
      height: typeof obj.contactSheet.height === "number" ? obj.contactSheet.height : undefined,
    });
  }

  // 2b. Global Library previewUrl / contactSheetUrl (library_preview)
  if (typeof obj.previewUrl === "string") {
    pushPreview(previews, seenUrls, obj.previewUrl, {
      kind: "image",
      label: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "Library preview",
      width: typeof obj.width === "number" ? obj.width : undefined,
      height: typeof obj.height === "number" ? obj.height : undefined,
    });
  } else if (typeof obj.contactSheetUrl === "string" && typeof obj.itemId === "string") {
    pushPreview(previews, seenUrls, obj.contactSheetUrl, {
      kind: "image",
      label: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : "Contact sheet",
    });
  }

  // 3. Direct top-level streamUrl / url (studio_contact_sheet / studio_frame)
  if (typeof obj.streamUrl === "string") {
    pushPreview(previews, seenUrls, obj.streamUrl, {
      label:
        typeof obj.time === "number" ? `t=${obj.time.toFixed(2)}s` : undefined,
      width: typeof obj.width === "number" ? obj.width : undefined,
      height: typeof obj.height === "number" ? obj.height : undefined,
    });
  } else if (typeof obj.url === "string") {
    pushPreview(previews, seenUrls, obj.url, {
      label: typeof obj.time === "number" ? `t=${obj.time.toFixed(2)}s` : undefined,
    });
  }

  // 4. Individual frames array (only if no contactSheet already represents the batch)
  if (Array.isArray(obj.frames) && !isRecord(obj.contactSheet)) {
    for (const f of obj.frames.slice(0, 4)) {
      if (isRecord(f) && typeof f.streamUrl === "string") {
        pushPreview(previews, seenUrls, f.streamUrl, {
          kind: "image",
          label: typeof f.time === "number" ? `t=${f.time.toFixed(2)}s` : undefined,
          width: typeof f.width === "number" ? f.width : undefined,
          height: typeof f.height === "number" ? f.height : undefined,
        });
      }
    }
  }
}

function sanitizeValue(
  value: unknown,
  previews: StreamMediaPreview[],
  seenUrls: Set<string>,
  depth = 0,
): unknown {
  if (depth > 10) return "[truncated]";

  if (typeof value === "string") {
    const trimmed = value.trim();
    // Attempt to parse JSON envelopes emitted by MCP CLIs (Claude/Codex/Antigravity/OpenCode)
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        const cleaned = sanitizeValue(parsed, previews, seenUrls, depth + 1);
        const reserialized = JSON.stringify(cleaned);
        return reserialized.length > MAX_STRING_BYTES
          ? `${reserialized.slice(0, MAX_STRING_BYTES)}… [truncated]`
          : reserialized;
      } catch {
        // fall through to raw string sanitization
      }
    }

    let out = value.replace(BASE64_DATA_URI_RE, (_full, mime: string) => {
      return `[${mime} base64 stripped: ${kbLabel(_full.length)}]`;
    });

    if (out.length >= RAW_BASE64_THRESHOLD && RAW_BASE64_RE.test(out.slice(0, 512))) {
      return `[base64 data stripped: ${kbLabel(out.length)}]`;
    }

    if (out.length > MAX_STRING_BYTES) {
      out = `${out.slice(0, MAX_STRING_BYTES)}… [truncated]`;
    }
    return out;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, previews, seenUrls, depth + 1));
  }

  if (isRecord(value)) {
    extractPreviewsFromObject(value, previews, seenUrls);

    // MCP / Anthropic image content block: { type: "image", data: "<base64>", mimeType } or { type: "image", source: { type: "base64", data } }
    if (value.type === "image") {
      if (typeof value.data === "string" && value.data.length > 128) {
        return {
          type: "image",
          mimeType: typeof value.mimeType === "string" ? value.mimeType : "image/jpeg",
          stripped: true,
          summary: `[image base64 stripped: ${kbLabel(value.data.length)}]`,
        };
      }
      if (isRecord(value.source) && typeof value.source.data === "string" && value.source.data.length > 128) {
        return {
          type: "image",
          mimeType:
            typeof value.source.media_type === "string" ? value.source.media_type : "image/jpeg",
          stripped: true,
          summary: `[image base64 stripped: ${kbLabel(value.source.data.length)}]`,
        };
      }
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === "_mcpImages") continue;
      if (
        (k === "data" || k === "base64" || k === "imageBase64" || k === "b64_json") &&
        typeof v === "string" &&
        v.length > 256
      ) {
        out[k] = `[base64 stripped: ${kbLabel(v.length)}]`;
        continue;
      }
      out[k] = sanitizeValue(v, previews, seenUrls, depth + 1);
    }
    return out;
  }

  return value;
}

/**
 * Strips heavy Base64 image blobs before SQLite persistence and WebSocket broadcast,
 * while extracting lightweight `mediaPreviews` (streamUrl refs) for inline chat UI rendering.
 */
export function sanitizeStreamEventPayload(
  type: AgentStreamEventType,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (type !== "tool_call_result" && type !== "tool_call_start") {
    return payload;
  }

  const previews: StreamMediaPreview[] = [];
  const seenUrls = new Set<string>();
  const sanitized = sanitizeValue(payload, previews, seenUrls, 0) as Record<string, unknown>;

  if (type === "tool_call_result" && previews.length > 0) {
    return {
      ...sanitized,
      mediaPreviews: previews,
    };
  }
  return sanitized;
}
