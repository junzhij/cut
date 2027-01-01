import type {
  LibraryAssetKind,
  LibraryBatchOrganizePatch,
  LibraryImportMode,
  LibraryImportTarget,
  LibrarySearchQuery,
} from "@cut/shared";
import { getMimeType } from "@cut/studio-server";
import { Hono } from "hono";
import { openSync, readFileSync, readSync, closeSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GlobalLibraryService, LibraryServiceError } from "../media/libraryService.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export interface LibraryRoutesDeps {
  libraryService: GlobalLibraryService;
  getServerOrigin: () => string | undefined;
}

function handleLibraryError(c: { json: (body: unknown, status: number) => Response }, err: unknown): Response {
  if (err instanceof LibraryServiceError) {
    return c.json({ error: err.message, code: err.code }, err.status);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return c.json({ error: msg }, 500);
}

export function streamFileWithRange(req: Request, filePath: string, mimeType: string): Response {
  const st = statSync(filePath);
  const total = st.size;
  const rangeHeader = req.headers.get("range");

  if (!rangeHeader) {
    const body = readFileSync(filePath);
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        "Content-Type": mimeType,
        "Content-Length": String(total),
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=60",
      },
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return new Response("Invalid Range", {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  const startStr = match[1];
  const endStr = match[2];
  let start: number;
  let end: number;
  if (startStr === "" && endStr !== "") {
    const suffix = Math.min(total, Number(endStr));
    start = Math.max(0, total - suffix);
    end = Math.max(0, total - 1);
  } else {
    start = Number(startStr);
    end = endStr ? Math.min(total - 1, Number(endStr)) : total - 1;
  }

  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: { "Content-Range": `bytes */${total}` },
    });
  }

  const chunkSize = end - start + 1;
  const buf = Buffer.allocUnsafe(chunkSize);
  const fd = openSync(filePath, "r");
  try {
    readSync(fd, buf, 0, chunkSize, start);
  } finally {
    closeSync(fd);
  }

  return new Response(new Uint8Array(buf), {
    status: 206,
    headers: {
      "Content-Type": mimeType,
      "Content-Length": String(chunkSize),
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=60",
    },
  });
}

function parseOptionalNumber(val: string | undefined): number | undefined {
  if (!val || !val.trim()) return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

export function createLibraryRoutes(deps: LibraryRoutesDeps): Hono {
  const app = new Hono();
  const { libraryService } = deps;

  // ── Roots & Mounting ──

  app.get("/api/cut/library/roots", (c) => {
    return c.json({ roots: libraryService.listRoots() });
  });

  app.post("/api/cut/library/roots/mount", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      dir?: string;
      name?: string;
      description?: string;
    } | null;
    if (!body?.dir) {
      return c.json({ error: "dir is required" }, 400);
    }
    try {
      const result = await libraryService.mountExternalDirectory({
        dir: body.dir,
        name: body.name,
        description: body.description,
      });
      return c.json(result, 201);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.patch("/api/cut/library/roots/:rootId", async (c) => {
    const rootId = decodeURIComponent(c.req.param("rootId"));
    const body = (await c.req.json().catch(() => null)) as {
      name?: string;
      description?: string;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    try {
      const root = libraryService.updateRoot(rootId, body);
      return c.json({ root });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.post("/api/cut/library/roots/:rootId/rescan", async (c) => {
    const rootId = decodeURIComponent(c.req.param("rootId"));
    try {
      const scan = await libraryService.rescanRoot(rootId);
      return c.json({ scan, root: libraryService.repo.getRootById(rootId) });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.delete("/api/cut/library/roots/:rootId", (c) => {
    const rootId = decodeURIComponent(c.req.param("rootId"));
    try {
      const result = libraryService.unmountRoot(rootId);
      return c.json(result);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  // ── Folders ──

  app.get("/api/cut/library/folders", (c) => {
    const rootId = c.req.query("rootId") || undefined;
    const parentIdParam = c.req.query("parentId");
    const includeEmpty = c.req.query("includeEmpty") !== "false";
    const resp = libraryService.listFoldersResponse({
      rootId,
      parentId: parentIdParam === undefined ? undefined : parentIdParam || null,
      includeEmpty,
    });
    return c.json(resp);
  });

  app.post("/api/cut/library/folders", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      rootId?: string;
      parentId?: string | null;
      name?: string;
      description?: string;
      notes?: string;
      color?: string | null;
    } | null;
    if (!body?.name) return c.json({ error: "name is required" }, 400);
    try {
      const folder = libraryService.createFolder({
        rootId: body.rootId,
        parentId: body.parentId,
        name: body.name,
        description: body.description,
        notes: body.notes,
        color: body.color,
      });
      return c.json({ folder }, 201);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.patch("/api/cut/library/folders/:folderId", async (c) => {
    const folderId = decodeURIComponent(c.req.param("folderId"));
    const body = (await c.req.json().catch(() => null)) as {
      name?: string;
      parentId?: string | null;
      description?: string;
      notes?: string;
      color?: string | null;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    try {
      const folder = libraryService.updateFolder(folderId, body);
      return c.json({ folder });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.delete("/api/cut/library/folders/:folderId", (c) => {
    const folderId = decodeURIComponent(c.req.param("folderId"));
    try {
      const res = libraryService.deleteManagedFolder(folderId);
      return c.json(res);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  // ── Audit & Batch Curation ──

  app.get("/api/cut/library/audit", (c) => {
    const rootId = c.req.query("rootId") || undefined;
    const sampleLimit = parseOptionalNumber(c.req.query("sampleLimit"));
    try {
      return c.json(libraryService.auditLibrary({ rootId, sampleLimit }));
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.post("/api/cut/library/items/batch-organize", (c) => {
    return c.req
      .json()
      .catch(() => null)
      .then((body: {
        itemIds?: string[];
        folderId?: string | null;
        addTags?: string[];
        removeTags?: string[];
        setTags?: string[];
        kind?: LibraryAssetKind;
        defaultRoleTag?: string;
        patches?: LibraryBatchOrganizePatch[];
      } | null) => {
        if (!body) return c.json({ error: "Invalid JSON body" }, 400);
        try {
          return c.json(libraryService.batchOrganizeItems(body));
        } catch (err) {
          return handleLibraryError(c as never, err);
        }
      });
  });

  // ── Items ──

  app.get("/api/cut/library/items", (c) => {
    const tagsRaw = c.req.query("tags");
    const folderIdParam = c.req.query("folderId");
    const searchQuery: LibrarySearchQuery = {
      query: c.req.query("query") || undefined,
      rootId: c.req.query("rootId") || undefined,
      folderId:
        folderIdParam === undefined
          ? undefined
          : folderIdParam === "__root__"
            ? null
            : folderIdParam || undefined,
      recursive: c.req.query("recursive") !== "false",
      kind: (c.req.query("kind") as LibraryAssetKind | "all" | undefined) || "all",
      tags: tagsRaw ? tagsRaw.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
      minDuration: parseOptionalNumber(c.req.query("minDuration")),
      maxDuration: parseOptionalNumber(c.req.query("maxDuration")),
      aspectRatio: (c.req.query("aspectRatio") as LibrarySearchQuery["aspectRatio"]) || undefined,
      status: (c.req.query("status") as LibrarySearchQuery["status"]) || "all",
      sortBy: (c.req.query("sortBy") as LibrarySearchQuery["sortBy"]) || undefined,
      sortDir: (c.req.query("sortDir") as LibrarySearchQuery["sortDir"]) || undefined,
      limit: parseOptionalNumber(c.req.query("limit")),
      offset: parseOptionalNumber(c.req.query("offset")),
    };
    return c.json(libraryService.searchItems(searchQuery));
  });

  app.post("/api/cut/library/items/upload", async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) return c.json({ error: "Expected multipart form data" }, 400);

    const files: File[] = [];
    for (const entry of formData.getAll("files")) {
      if (entry instanceof File) files.push(entry);
    }
    const single = formData.get("file");
    if (single instanceof File) files.push(single);
    if (files.length === 0) {
      return c.json({ error: "At least one file is required" }, 400);
    }

    const folderIdRaw = formData.get("folderId");
    const descriptionRaw = formData.get("description");
    const tagsRaw = formData.get("tags");
    const kindRaw = formData.get("kind");

    let tags: string[] | undefined;
    if (typeof tagsRaw === "string" && tagsRaw.trim()) {
      try {
        const parsed = JSON.parse(tagsRaw);
        if (Array.isArray(parsed)) tags = parsed.map(String);
        else tags = tagsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      } catch {
        tags = tagsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      }
    }

    try {
      const result = await libraryService.uploadFiles({
        files,
        folderId: typeof folderIdRaw === "string" && folderIdRaw.trim() ? folderIdRaw.trim() : null,
        description: typeof descriptionRaw === "string" ? descriptionRaw : undefined,
        tags,
        kindOverride:
          typeof kindRaw === "string" && kindRaw.trim()
            ? (kindRaw.trim() as LibraryAssetKind)
            : undefined,
      });
      return c.json(result, 201);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.get("/api/cut/library/items/:itemId", (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    try {
      const item = libraryService.getItem(itemId);
      return c.json({ item });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.patch("/api/cut/library/items/:itemId", async (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    const body = (await c.req.json().catch(() => null)) as {
      title?: string;
      description?: string;
      tags?: string[];
      addTags?: string[];
      removeTags?: string[];
      notes?: string;
      defaultRoleTag?: string;
      kind?: LibraryAssetKind;
      folderId?: string | null;
    } | null;
    if (!body) return c.json({ error: "Invalid JSON body" }, 400);
    try {
      const item = libraryService.updateItem(itemId, body);
      return c.json({ item });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.delete("/api/cut/library/items/:itemId", (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    try {
      const res = libraryService.deleteManagedItem(itemId);
      return c.json(res);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  // ── Streaming, Thumbnails & Contact Sheet ──

  app.get("/api/cut/library/items/:itemId/stream", (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    try {
      const item = libraryService.getItem(itemId);
      const absPath = libraryService.resolveItemAbsPath(item);
      return streamFileWithRange(c.req.raw, absPath, item.mimeType || getMimeType(absPath));
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.get("/api/cut/library/items/:itemId/thumbnail", async (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    try {
      const item = libraryService.getItem(itemId);
      const absPath = libraryService.resolveItemAbsPath(item);
      const thumb = await libraryService.probeService.ensureThumbnail(
        item.id,
        absPath,
        item.kind,
        item.duration,
      );
      if (!thumb) return c.json({ error: "No thumbnail available for this asset kind" }, 404);
      const body = readFileSync(thumb.imagePath);
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": thumb.mimeType,
          "Cache-Control": "private, max-age=300",
        },
      });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.get("/api/cut/library/items/:itemId/contact-sheet", async (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    const frames = parseOptionalNumber(c.req.query("frames")) ?? 6;
    try {
      const item = libraryService.getItem(itemId);
      const absPath = libraryService.resolveItemAbsPath(item);
      const sheet = await libraryService.probeService.ensureContactSheet(
        item.id,
        absPath,
        item.kind,
        item.duration,
        frames,
      );
      if (!sheet) return c.json({ error: "No contact sheet available for this asset kind" }, 404);
      const body = readFileSync(sheet.imagePath);
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": sheet.mimeType,
          "Cache-Control": "private, max-age=300",
        },
      });
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  // ── Library <-> Project Bidirectional Flow ──

  app.post("/api/cut/library/items/:itemId/import", async (c) => {
    const itemId = decodeURIComponent(c.req.param("itemId"));
    const body = (await c.req.json().catch(() => null)) as {
      projectId?: string;
      target?: LibraryImportTarget;
      destSubdir?: string;
      filename?: string;
      importMode?: LibraryImportMode;
      roleTag?: string;
      notes?: string;
    } | null;
    if (!body?.projectId) {
      return c.json({ error: "projectId is required" }, 400);
    }
    try {
      const result = await libraryService.importToProject({
        itemId,
        projectId: body.projectId,
        target: body.target,
        destSubdir: body.destSubdir,
        filename: body.filename,
        importMode: body.importMode,
        roleTag: body.roleTag,
        notes: body.notes,
      });
      return c.json(result, 200);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.post("/api/cut/library/import-batch", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      itemIds?: unknown;
      projectId?: string;
      target?: LibraryImportTarget;
      destSubdir?: string;
      importMode?: LibraryImportMode;
    } | null;
    if (!body?.projectId || !Array.isArray(body.itemIds)) {
      return c.json({ error: "projectId and itemIds are required" }, 400);
    }
    try {
      const result = await libraryService.importManyToProject({
        itemIds: body.itemIds.filter((id): id is string => typeof id === "string"),
        projectId: body.projectId,
        target: body.target,
        destSubdir: body.destSubdir,
        importMode: body.importMode,
      });
      return c.json(result, 200);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  app.post("/api/cut/library/save-from-project", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      projectId?: string;
      projectPath?: string;
      folderId?: string | null;
      title?: string;
      description?: string;
      tags?: string[];
      notes?: string;
      kind?: LibraryAssetKind;
    } | null;
    if (!body?.projectId || !body?.projectPath) {
      return c.json({ error: "projectId and projectPath are required" }, 400);
    }
    try {
      const item = await libraryService.saveFromProject({
        projectId: body.projectId,
        projectPath: body.projectPath,
        folderId: body.folderId,
        title: body.title,
        description: body.description,
        tags: body.tags,
        notes: body.notes,
        kind: body.kind,
      });
      return c.json({ item }, 201);
    } catch (err) {
      return handleLibraryError(c as never, err);
    }
  });

  // ── External MCP Client Config Snippet ──

  app.get("/api/cut/library/mcp-snippet", (c) => {
    const mcpCliPath = resolve(__dirname, "..", "..", "..", "mcp-studio", "dist", "cli.js");
    const serverUrl = deps.getServerOrigin() ?? "http://127.0.0.1:4310";
    const snippet = {
      mcpServers: {
        cut_library: {
          command: "bun",
          args: [mcpCliPath, "--scope=library"],
          env: {
            CUT_MCP_SERVER_URL: serverUrl,
            CUT_MCP_SECRET: "<YOUR_CUT_INTERNAL_MCP_SECRET>",
          },
        },
      },
    };
    return c.json({
      serverName: "cut_library",
      scope: "library",
      mcpCliPath,
      serverUrl,
      snippet,
    });
  });

  return app;
}
