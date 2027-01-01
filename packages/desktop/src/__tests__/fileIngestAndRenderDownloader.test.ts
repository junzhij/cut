import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultLocalProfile } from "@cut/shared";
import { FileIngestor } from "../main/fileIngest.js";
import { RenderDownloader } from "../main/renderDownloader.js";

const tempDirs: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cut-desktop-io-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (servers.length > 0) {
    servers.pop()!.stop(true);
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("FileIngestor & RenderDownloader", () => {
  test("uploads library/reference under 'files' and project_asset sequentially under 'file' with auth", async () => {
    const tmp = makeTempDir();
    const f1 = join(tmp, "clip1.mp4");
    const f2 = join(tmp, "clip2.mp4");
    writeFileSync(f1, "fake-mp4-one");
    writeFileSync(f2, "fake-mp4-two");

    const recordedRequests: Array<{
      path: string;
      auth: string | null;
      fieldKeys: string[];
      folderId: string | null;
    }> = [];

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const form = await req.formData();
        const keys: string[] = [];
        for (const [k, v] of form.entries()) {
          const val = v as unknown as { name?: string };
          if (val && typeof val === "object" && typeof val.name === "string") {
            keys.push(`${k}:${val.name}`);
          }
        }
        recordedRequests.push({
          path: url.pathname,
          auth: req.headers.get("authorization"),
          fieldKeys: keys,
          folderId: typeof form.get("folderId") === "string" ? String(form.get("folderId")) : null,
        });
        return Response.json({ ok: true }, { status: 201 });
      },
    });
    servers.push(srv);

    const origin = `http://127.0.0.1:${srv.port}`;
    const ingestor = new FileIngestor({
      getActiveOrigin: () => origin,
      getAuthToken: () => "tok-ingest-1",
      getFetchFn: () => fetch,
    });

    const libRes = await ingestor.ingestLocalFiles([f1, f2], {
      scope: "library",
      folderId: "fld-1",
    });
    expect(libRes).toEqual({ ok: true, uploadedCount: 2 });

    const refRes = await ingestor.ingestLocalFiles([f1, f2], {
      scope: "project_reference",
      projectId: "proj-1",
    });
    expect(refRes).toEqual({ ok: true, uploadedCount: 2 });

    const assetRes = await ingestor.ingestLocalFiles([f1, f2], {
      scope: "project_asset",
      projectId: "proj-1",
    });
    expect(assetRes).toEqual({ ok: true, uploadedCount: 2 });

    // Library files share a request; references and assets go one by one
    expect(recordedRequests.length).toBe(5);
    expect(recordedRequests[0]).toEqual({
      path: "/api/cut/library/items/upload",
      auth: "Bearer tok-ingest-1",
      fieldKeys: ["files:clip1.mp4", "files:clip2.mp4"],
      folderId: "fld-1",
    });
    expect(recordedRequests[1]).toEqual({
      path: "/api/cut/projects/proj-1/references",
      auth: "Bearer tok-ingest-1",
      fieldKeys: ["files:clip1.mp4"],
      folderId: null,
    });
    expect(recordedRequests[2]?.fieldKeys).toEqual(["files:clip2.mp4"]);
    expect(recordedRequests[3]).toEqual({
      path: "/api/cut/projects/proj-1/media-upload",
      auth: "Bearer tok-ingest-1",
      fieldKeys: ["file:clip1.mp4"],
      folderId: null,
    });
    expect(recordedRequests[4]).toEqual({
      path: "/api/cut/projects/proj-1/media-upload",
      auth: "Bearer tok-ingest-1",
      fieldKeys: ["file:clip2.mp4"],
      folderId: null,
    });
  });

  test("one bad file does not stop the others, and every file left out is reported", async () => {
    const tmp = makeTempDir();
    const good = join(tmp, "good.mp4");
    const refused = join(tmp, "notes.txt");
    writeFileSync(good, "video");
    writeFileSync(refused, "text");
    const ingestor = new FileIngestor({
      getActiveOrigin: () => "http://127.0.0.1:1",
      getAuthToken: () => null,
      getFetchFn: () => async () =>
        Response.json({ items: [{}], skipped: [{ filename: "notes.txt", reason: "Unsupported" }] }),
    });
    expect(
      await ingestor.ingestLocalFiles([join(tmp, "gone.mp4"), good, refused, tmp], { scope: "library" }),
    ).toMatchObject({
      ok: true,
      uploadedCount: 1,
      skipped: [
        { filename: "gone.mp4", reason: "文件不存在" },
        { reason: "不是有效的文件" },
        { filename: "notes.txt", reason: "Unsupported" },
      ],
    });
  });

  test("downloads renders atomically, deduplicates filenames, persists history, and triggers Finder notification", async () => {
    const tmp = makeTempDir();
    const userDataDir = join(tmp, "userData");
    const exportsDir = join(tmp, "exports");

    const srv = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (req.headers.get("authorization") !== "Bearer tok-render-1") {
          return new Response("unauthorized", { status: 401 });
        }
        return new Response("MP4_BYTES_123456", {
          status: 200,
          headers: { "Content-Type": "video/mp4" },
        });
      },
    });
    servers.push(srv);

    const origin = `http://127.0.0.1:${srv.port}`;
    const shownInFinder: string[] = [];
    const openedPaths: string[] = [];
    let clickHandler: (() => void) | null = null;
    let shownNotifications = 0;

    const downloader = new RenderDownloader({
      userDataDir,
      defaultDownloadsDir: exportsDir,
      getActiveOrigin: () => origin,
      getActiveProfile: () => ({
        ...createDefaultLocalProfile(),
        rendersDownloadDir: exportsDir,
      }),
      getAuthToken: () => "tok-render-1",
      getFetchFn: () => fetch,
      shell: {
        showItemInFolder: (p) => shownInFinder.push(p),
        openPath: async (p) => {
          openedPaths.push(p);
          return "";
        },
      },
      createNotification: () => ({
        on: (_ev, cb) => {
          clickHandler = cb;
        },
        show: () => {
          shownNotifications += 1;
        },
      }),
    });

    // Cross-origin URL must be rejected
    await expect(
      downloader.downloadRenderToMac({ url: "https://evil.example.com/clip.mp4" }),
    ).rejects.toThrow("拒绝跨源下载渲染文件");

    const first = await downloader.downloadRenderToMac({
      url: "/api/cut/projects/p1/renders/file/clip.mp4",
      filename: "clip.mp4",
      projectName: "Demo Film",
    });
    expect(first.filename).toBe("clip.mp4");
    expect(first.byteLength).toBe(16);
    expect(readFileSync(first.savedPath, "utf8")).toBe("MP4_BYTES_123456");
    expect(shownNotifications).toBe(1);

    // Simulate clicking OS notification -> reveals in Finder
    expect(clickHandler).not.toBeNull();
    clickHandler!();
    expect(shownInFinder).toEqual([first.savedPath]);

    // Second download with same filename deduplicates to "clip (2).mp4"
    const second = await downloader.downloadRenderToMac({
      url: `${origin}/api/cut/projects/p1/renders/file/clip.mp4`,
      filename: "clip.mp4",
    });
    expect(second.filename).toBe("clip (2).mp4");
    expect(existsSync(second.savedPath)).toBe(true);

    // Recent downloads persisted cleanly
    const reloaded = new RenderDownloader({
      userDataDir,
      defaultDownloadsDir: exportsDir,
      getActiveOrigin: () => origin,
      getActiveProfile: () => createDefaultLocalProfile(),
      getAuthToken: () => null,
      getFetchFn: () => fetch,
    });
    expect(reloaded.getRecentDownloads().map((d) => d.filename)).toEqual([
      "clip (2).mp4",
      "clip.mp4",
    ]);

    expect(downloader.revealInFinder(second.savedPath)).toBe(true);
    expect(downloader.revealInFinder(join(exportsDir, "missing.mp4"))).toBe(false);
    expect(await downloader.openDownloadsDir()).toBe(exportsDir);
    expect(openedPaths).toEqual([exportsDir]);
  });
});
