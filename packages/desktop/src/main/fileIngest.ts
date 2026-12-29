import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import type { DesktopIngestResult, DesktopIngestTarget } from "@cut/shared";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".m4v": "video/x-m4v",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

function guessMimeType(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function readLocalFileAsFile(filePath: string): File {
  const st = statSync(filePath);
  if (!st.isFile()) {
    throw new Error(`不是有效的文件: ${filePath}`);
  }
  const buf = readFileSync(filePath);
  const name = basename(filePath) || "file.bin";
  return new File([buf], name, { type: guessMimeType(filePath) });
}

async function extractErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string };
      if (parsed.error) return parsed.error;
      if (parsed.message) return parsed.message;
    } catch {
      return text.slice(0, 240);
    }
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

export interface FileIngestDeps {
  getActiveOrigin: () => string | null;
  getAuthToken: () => string | null;
  getFetchFn: () => FetchLike;
}

export class FileIngestor {
  constructor(private readonly deps: FileIngestDeps) {}

  async ingestLocalFiles(
    filePaths: string[],
    target: DesktopIngestTarget,
  ): Promise<DesktopIngestResult> {
    const activeOrigin = this.deps.getActiveOrigin();
    if (!activeOrigin) {
      return { ok: false, uploadedCount: 0, error: "当前未连接到工作站" };
    }

    const cleanPaths = Array.isArray(filePaths)
      ? filePaths.map((p) => (typeof p === "string" ? p.trim() : "")).filter(Boolean)
      : [];
    if (cleanPaths.length === 0) {
      return { ok: false, uploadedCount: 0, error: "未提供有效的本地文件路径" };
    }

    const fetchFn = this.deps.getFetchFn();
    const token = this.deps.getAuthToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      if (target.scope === "project_asset") {
        const url = `${activeOrigin}/api/cut/projects/${encodeURIComponent(target.projectId)}/media-upload`;
        let uploadedCount = 0;
        for (const filePath of cleanPaths) {
          const file = readLocalFileAsFile(filePath);
          const form = new FormData();
          form.append("file", file);

          const res = await fetchFn(url, {
            method: "POST",
            headers,
            body: form,
          });
          if (!res.ok) {
            const msg = await extractErrorMessage(res);
            return { ok: false, uploadedCount, error: msg };
          }
          uploadedCount += 1;
        }
        return { ok: true, uploadedCount };
      }

      if (target.scope === "library") {
        const url = `${activeOrigin}/api/cut/library/items/upload`;
        const form = new FormData();
        for (const filePath of cleanPaths) {
          form.append("files", readLocalFileAsFile(filePath));
        }
        if (target.folderId) {
          form.append("folderId", target.folderId);
        }
        const res = await fetchFn(url, {
          method: "POST",
          headers,
          body: form,
        });
        if (!res.ok) {
          return { ok: false, uploadedCount: 0, error: await extractErrorMessage(res) };
        }
        return { ok: true, uploadedCount: cleanPaths.length };
      }

      if (target.scope === "project_reference") {
        const url = `${activeOrigin}/api/cut/projects/${encodeURIComponent(target.projectId)}/references`;
        const form = new FormData();
        for (const filePath of cleanPaths) {
          form.append("files", readLocalFileAsFile(filePath));
        }
        const res = await fetchFn(url, {
          method: "POST",
          headers,
          body: form,
        });
        if (!res.ok) {
          return { ok: false, uploadedCount: 0, error: await extractErrorMessage(res) };
        }
        return { ok: true, uploadedCount: cleanPaths.length };
      }

      return { ok: false, uploadedCount: 0, error: "不支持的导入目标类型" };
    } catch (err) {
      return {
        ok: false,
        uploadedCount: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
