import { accessSync, constants, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  batchUploads,
  MAX_UPLOAD_FILE_BYTES,
  sendUploadBatches,
  UPLOAD_BATCH_FILES,
  type DesktopIngestResult,
  type DesktopIngestTarget,
  type UploadSkip,
} from "@cut/shared";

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

interface LocalFile {
  path: string;
  name: string;
  size: number;
}

/** Returns the size, or throws the reason this file cannot be uploaded. */
function checkLocalFile(filePath: string): number {
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st) throw new Error("文件不存在");
  if (!st.isFile()) throw new Error("不是有效的文件");
  if (st.size > MAX_UPLOAD_FILE_BYTES) throw new Error("文件大小超出 512 MiB 上限");
  accessSync(filePath, constants.R_OK);
  return st.size;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface UploadPlan {
  url: string;
  field: "file" | "files";
  filesPerRequest: number;
}

function uploadPlan(target: DesktopIngestTarget, origin: string): UploadPlan | null {
  switch (target.scope) {
    case "library":
      return {
        url: `${origin}/api/cut/library/items/upload`,
        field: "files",
        filesPerRequest: UPLOAD_BATCH_FILES,
      };
    case "project_asset":
      return {
        url: `${origin}/api/cut/projects/${encodeURIComponent(target.projectId)}/media-upload`,
        field: "file",
        filesPerRequest: 1,
      };
    case "project_reference":
      // One at a time: the server stops at the first file over the project's quota
      return {
        url: `${origin}/api/cut/projects/${encodeURIComponent(target.projectId)}/references`,
        field: "files",
        filesPerRequest: 1,
      };
    default:
      return null;
  }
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

    const plan = uploadPlan(target, activeOrigin);
    if (!plan) return { ok: false, uploadedCount: 0, error: "不支持的导入目标类型" };

    const readable: LocalFile[] = [];
    const skipped: UploadSkip[] = [];
    for (const path of cleanPaths) {
      const name = basename(path) || "file.bin";
      try {
        readable.push({ path, name, size: checkLocalFile(path) });
      } catch (err) {
        skipped.push({ filename: name, reason: errorText(err) });
      }
    }

    let uploadedCount = 0;
    const batches = batchUploads(readable, { files: plan.filesPerRequest });
    try {
      // A batch is read from disk only when its turn comes, so a large import is never all in memory
      const sent = await sendUploadBatches(batches, async (batch) => {
        const form = new FormData();
        for (const file of batch) {
          form.append(
            plan.field,
            new File([await readFile(file.path)], file.name, { type: guessMimeType(file.path) }),
          );
        }
        if (target.scope === "library" && target.folderId) form.append("folderId", target.folderId);
        const res = await fetchFn(plan.url, { method: "POST", headers, body: form });
        if (!res.ok) throw new Error(await extractErrorMessage(res));
        const body = (await res.json().catch(() => null)) as { skipped?: UploadSkip[] } | null;
        const refused = Array.isArray(body?.skipped) ? body.skipped : [];
        uploadedCount += batch.length - refused.length;
        return refused;
      });
      skipped.push(...sent.results.flat(), ...sent.skipped);
    } catch (err) {
      return { ok: false, uploadedCount: 0, error: errorText(err) };
    }

    if (uploadedCount === 0) {
      return { ok: false, uploadedCount: 0, error: skipped[0]?.reason ?? "没有文件被导入" };
    }
    return { ok: true, uploadedCount, ...(skipped.length > 0 ? { skipped } : {}) };
  }
}
