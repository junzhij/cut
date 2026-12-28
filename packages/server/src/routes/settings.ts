import type { UpdateSettingsRequest } from "@cut/shared";
import { Hono } from "hono";
import type { SettingsRepo } from "../db/settingsRepo.js";
import { probeMediaTooling } from "../media/mediaProbe.js";
import { probeLocalTools } from "./auth.js";

function buildSettingsPayload(settingsRepo: SettingsRepo) {
  const localTools = probeLocalTools();
  const base = settingsRepo.getPublicSettings(localTools);
  return {
    ...base,
    mediaTooling: probeMediaTooling({
      anthropicApiKeySet: base.anthropicApiKeySet,
      openaiApiKeySet: base.openaiApiKeySet,
      geminiApiKeySet: base.geminiApiKeySet,
      heygenApiKeySet: base.heygenApiKeySet,
    }),
  };
}

export function createSettingsRoutes(settingsRepo: SettingsRepo): Hono {
  const app = new Hono();

  app.get("/api/settings", (c) => {
    return c.json(buildSettingsPayload(settingsRepo), 200, {
      "Cache-Control": "no-store",
    });
  });

  app.put("/api/settings", async (c) => {
    const body = (await c.req.json().catch(() => null)) as UpdateSettingsRequest | null;
    if (!body || typeof body !== "object") {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    settingsRepo.update(body);
    return c.json(buildSettingsPayload(settingsRepo), 200, {
      "Cache-Control": "no-store",
    });
  });

  app.post("/api/settings/media-probe", (c) => {
    return c.json(buildSettingsPayload(settingsRepo), 200, {
      "Cache-Control": "no-store",
    });
  });

  return app;
}
