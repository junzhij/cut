import { getMimeType } from "@cut/studio-server";
import { Hono, type Context } from "hono";
import { TemplateMarketError } from "../templates/errors.js";
import type { TemplateMarketService } from "../templates/templateMarketService.js";
import { streamFileWithRange } from "./library.js";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
  const body: unknown = await c.req.json().catch(() => null);
  return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export function createTemplateMarketRoutes(market: TemplateMarketService): Hono {
  const app = new Hono();
  const base = "/api/cut/market";

  app.onError((err, c) => {
    if (err instanceof TemplateMarketError) {
      return c.json({ error: err.message, code: err.code }, err.status);
    }
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
  });

  app.get(`${base}/sources`, (c) => c.json({ sources: market.listSources() }));

  app.get(`${base}/templates`, (c) => c.json({ templates: market.listTemplates() }));

  app.get(`${base}/templates/:sourceId/:name/:kind`, async (c) => {
    const kind = c.req.param("kind");
    if (kind !== "poster" && kind !== "video") return c.json({ error: "Not found" }, 404);
    const file = await market.resolvePreviewFile(c.req.param("sourceId"), c.req.param("name"), kind);
    const res = streamFileWithRange(c.req.raw, file, getMimeType(file));
    res.headers.set("X-Content-Type-Options", "nosniff");
    res.headers.set("Content-Security-Policy", "default-src 'none'; sandbox");
    return res;
  });

  app.post(`${base}/templates/:sourceId/:name/prepare`, async (c) =>
    c.json({ issue: await market.prepare(c.req.param("sourceId"), c.req.param("name")) }),
  );

  app.post(`${base}/sources/inspect`, async (c) => {
    const body = await readBody(c);
    return c.json({ inspection: await market.inspect({ repo: text(body.repo), ref: text(body.ref) }) });
  });

  app.post(`${base}/sources`, async (c) => {
    const body = await readBody(c);
    const source = await market.addSource({
      repo: text(body.repo),
      ref: text(body.ref),
      commit: text(body.commit),
    });
    return c.json({ source });
  });

  app.post(`${base}/sources/:id/check`, async (c) =>
    c.json({ check: await market.checkUpdate(c.req.param("id")) }),
  );

  app.post(`${base}/sources/:id/update`, async (c) => {
    const body = await readBody(c);
    const source = await market.applyUpdate(c.req.param("id"), text(body.commit) || undefined);
    return c.json({ source });
  });

  app.patch(`${base}/sources/:id`, async (c) => {
    const body = await readBody(c);
    if (typeof body.enabled !== "boolean") {
      throw new TemplateMarketError("invalid_request", "enabled must be true or false");
    }
    return c.json({ source: await market.setEnabled(c.req.param("id"), body.enabled) });
  });

  app.delete(`${base}/sources/:id`, async (c) => {
    await market.removeSource(c.req.param("id"));
    return c.json({ ok: true });
  });

  return app;
}
