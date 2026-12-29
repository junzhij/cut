import { randomBytes, randomUUID } from "node:crypto";
import {
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DesktopDownloadedArtifact, DesktopWorkstationProfile } from "@cut/shared";
import type { FetchLike } from "./fileIngest.js";

const MAX_RECENT_DOWNLOADS = 50;

export interface ShellLike {
  showItemInFolder(fullPath: string): void;
  openPath(path: string): Promise<string>;
}

export interface NotificationLike {
  on(event: "click", listener: () => void): void;
  show(): void;
}

export type NotificationFactory = (options: {
  title: string;
  body: string;
}) => NotificationLike | null;

function getElectronApi(): {
  shell?: ShellLike;
  Notification?: (new (opts: { title: string; body: string }) => NotificationLike) & {
    isSupported?: () => boolean;
  };
} | null {
  try {
    const req = typeof require === "function" ? require : createRequire(process.cwd() + "/package.json");
    const mod = req("electron") as unknown;
    if (mod && typeof mod === "object") {
      return mod as {
        shell?: ShellLike;
        Notification?: (new (opts: { title: string; body: string }) => NotificationLike) & {
          isSupported?: () => boolean;
        };
      };
    }
  } catch {
    // not inside Electron
  }
  return null;
}

function defaultNotificationFactory(options: {
  title: string;
  body: string;
}): NotificationLike | null {
  try {
    const api = getElectronApi();
    const Notif = api?.Notification;
    if (!Notif) return null;
    if (typeof Notif.isSupported === "function" && !Notif.isSupported()) {
      return null;
    }
    return new Notif(options);
  } catch {
    return null;
  }
}

function sanitizeFilename(rawName: string): string {
  const base = basename(rawName.trim())
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_")
    .replace(/^\.+/, "");
  return base || `cut-render-${Date.now()}.mp4`;
}

function pathExistsOrSymlink(filePath: string): boolean {
  if (existsSync(filePath)) return true;
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function allocateUniqueFilePath(
  dir: string,
  filename: string,
  reservedPaths?: ReadonlySet<string>,
): string {
  const clean = sanitizeFilename(filename);
  const ext = extname(clean);
  const stem = ext ? clean.slice(0, clean.length - ext.length) : clean;

  let candidate = join(dir, clean);
  if (!pathExistsOrSymlink(candidate) && !reservedPaths?.has(candidate)) {
    return candidate;
  }

  for (let i = 2; i < 10_000; i++) {
    candidate = join(dir, `${stem} (${i})${ext}`);
    if (!pathExistsOrSymlink(candidate) && !reservedPaths?.has(candidate)) {
      return candidate;
    }
  }
  return join(dir, `${stem}-${Date.now()}-${randomBytes(3).toString("hex")}${ext}`);
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  try {
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

export interface RenderDownloaderDeps {
  userDataDir: string;
  defaultDownloadsDir: string;
  getActiveOrigin: () => string | null;
  getActiveProfile: () => DesktopWorkstationProfile;
  getAuthToken: () => string | null;
  getFetchFn: () => FetchLike;
  shell?: ShellLike;
  createNotification?: NotificationFactory;
  onDownloadsChange?: (downloads: DesktopDownloadedArtifact[]) => void;
}

export class RenderDownloader {
  readonly historyPath: string;
  private recentDownloads: DesktopDownloadedArtifact[] = [];
  private readonly reservedPaths = new Set<string>();

  constructor(private readonly deps: RenderDownloaderDeps) {
    this.historyPath = join(deps.userDataDir, "recent-downloads.json");
    this.loadHistory();
  }

  private getShell(): ShellLike | undefined {
    return this.deps.shell ?? getElectronApi()?.shell;
  }

  private loadHistory(): void {
    if (!existsSync(this.historyPath)) {
      this.recentDownloads = [];
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.historyPath, "utf8")) as unknown;
      if (Array.isArray(raw)) {
        this.recentDownloads = raw
          .filter(
            (item): item is DesktopDownloadedArtifact =>
              Boolean(item) &&
              typeof item === "object" &&
              typeof (item as DesktopDownloadedArtifact).id === "string" &&
              typeof (item as DesktopDownloadedArtifact).filename === "string" &&
              typeof (item as DesktopDownloadedArtifact).savedPath === "string",
          )
          .slice(0, MAX_RECENT_DOWNLOADS);
      }
    } catch {
      this.recentDownloads = [];
    }
  }

  private saveHistory(): void {
    atomicWriteJson(this.historyPath, this.recentDownloads);
  }

  getRecentDownloads(): DesktopDownloadedArtifact[] {
    return [...this.recentDownloads];
  }

  resolveTargetDir(): string {
    const profileDir = this.deps.getActiveProfile().rendersDownloadDir?.trim();
    const candidates = [
      profileDir,
      this.deps.defaultDownloadsDir,
      join(this.deps.userDataDir, "exports"),
    ].filter((d): d is string => Boolean(d));

    for (const dir of candidates) {
      try {
        mkdirSync(dir, { recursive: true });
        return dir;
      } catch {
        // try next fallback dir
      }
    }
    const lastResort = join(this.deps.userDataDir, "exports");
    mkdirSync(lastResort, { recursive: true });
    return lastResort;
  }

  async downloadRenderToMac(options: {
    url: string;
    filename?: string;
    projectName?: string;
    revealAfter?: boolean;
  }): Promise<DesktopDownloadedArtifact> {
    const activeOrigin = this.deps.getActiveOrigin();
    if (!activeOrigin) {
      throw new Error("当前未连接到工作站，无法下载渲染文件");
    }

    let activeParsed: URL;
    let targetUrl: URL;
    try {
      activeParsed = new URL(activeOrigin);
      targetUrl = new URL(options.url, activeOrigin);
    } catch {
      throw new Error("无效的渲染下载地址");
    }

    if (targetUrl.origin !== activeParsed.origin) {
      throw new Error("拒绝跨源下载渲染文件");
    }

    const fetchFn = this.deps.getFetchFn();
    const token = this.deps.getAuthToken();
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetchFn(targetUrl.toString(), {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      throw new Error(`下载渲染文件失败: HTTP ${res.status} ${res.statusText}`);
    }

    const urlFilename = targetUrl.pathname.split("/").filter(Boolean).pop() ?? "render.mp4";
    let decodedUrlFilename = urlFilename;
    try {
      decodedUrlFilename = decodeURIComponent(urlFilename);
    } catch {
      decodedUrlFilename = urlFilename;
    }
    const resolvedFilename = sanitizeFilename(options.filename?.trim() || decodedUrlFilename);
    const targetDir = this.resolveTargetDir();
    const savedPath = allocateUniqueFilePath(targetDir, resolvedFilename, this.reservedPaths);
    this.reservedPaths.add(savedPath);
    const partPath = `${savedPath}.part.${process.pid}.${randomBytes(4).toString("hex")}`;

    try {
      if (res.body) {
        const nodeReadable = Readable.fromWeb(res.body as unknown as import("node:stream/web").ReadableStream);
        await pipeline(nodeReadable, createWriteStream(partPath));
      } else {
        const ab = await res.arrayBuffer();
        const { writeFile } = await import("node:fs/promises");
        await writeFile(partPath, new Uint8Array(ab));
      }
      renameSync(partPath, savedPath);
    } catch (err) {
      try {
        rmSync(partPath, { force: true });
      } catch {
        // ignore
      }
      throw err;
    } finally {
      this.reservedPaths.delete(savedPath);
    }

    const stat = statSync(savedPath);
    const artifact: DesktopDownloadedArtifact = {
      id: randomUUID(),
      filename: basename(savedPath),
      savedPath,
      sourceUrl: targetUrl.toString(),
      ...(options.projectName ? { projectName: options.projectName } : {}),
      byteLength: stat.size,
      completedAt: Date.now(),
    };

    this.recentDownloads = [artifact, ...this.recentDownloads].slice(0, MAX_RECENT_DOWNLOADS);
    this.saveHistory();
    this.deps.onDownloadsChange?.(this.getRecentDownloads());

    if (options.revealAfter) {
      this.revealInFinder(savedPath);
    } else {
      this.emitExportNotification(artifact);
    }

    return artifact;
  }

  private emitExportNotification(artifact: DesktopDownloadedArtifact): void {
    const factory = this.deps.createNotification ?? defaultNotificationFactory;
    const notif = factory({
      title: "视频渲染已导出",
      body: `${artifact.filename} · 点击在访达中显示`,
    });
    if (!notif) return;
    try {
      notif.on("click", () => {
        this.revealInFinder(artifact.savedPath);
      });
      notif.show();
    } catch {
      // ignore headless notification errors
    }
  }

  revealInFinder(localPath: string): boolean {
    if (!localPath || !existsSync(localPath)) {
      return false;
    }
    const sh = this.getShell();
    if (!sh) return false;
    sh.showItemInFolder(localPath);
    return true;
  }

  async openDownloadsDir(): Promise<string> {
    const dir = this.resolveTargetDir();
    const sh = this.getShell();
    if (sh) {
      await sh.openPath(dir);
    }
    return dir;
  }
}
