import { Hono } from "hono";
import { browseDirectory, FsAccessDeniedError, FsNotFoundError } from "../projects/fsBrowse.js";

export function createFsRoutes(): Hono {
  const app = new Hono();

  app.get("/api/fs/browse", (c) => {
    const requestedPath = c.req.query("path");
    try {
      const result = browseDirectory(requestedPath);
      return c.json(result);
    } catch (err) {
      if (err instanceof FsAccessDeniedError) {
        return c.json({ error: err.message }, 403);
      }
      if (err instanceof FsNotFoundError) {
        return c.json({ error: err.message }, 404);
      }
      const msg = err instanceof Error ? err.message : String(err);
      return c.json({ error: msg }, 400);
    }
  });

  return app;
}
