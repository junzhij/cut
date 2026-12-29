import { getHyperframeRuntimeScript, loadHyperframeRuntimeSource } from "@cut/core";
import { createStudioApi, getMimeType } from "@cut/studio-server";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GlobalLibraryService } from "../media/libraryService.js";
import {
  GSAP_VENDOR_FILES,
  type CutStudioAdapterHandle,
} from "../projects/studioAdapter.js";
import {
  getNotoSansScCombinedCss,
  readNotoSansScFontFile,
} from "../projects/localFonts.js";
import { probeLocalTools } from "./auth.js";

export interface StudioRoutesDeps {
  studioHandle: CutStudioAdapterHandle;
  allowedHosts: string[];
  libraryService?: GlobalLibraryService;
}

export function createStudioRoutes(deps: StudioRoutesDeps): Hono {
  const app = new Hono();
  const { studioHandle, allowedHosts } = deps;

  app.get("/api/runtime.js", async (c) => {
    let source: string | null = null;
    try {
      source = loadHyperframeRuntimeSource() ?? null;
    } catch {
      source = null;
    }
    if (!source) {
      try {
        source = getHyperframeRuntimeScript() ?? null;
      } catch {
        source = null;
      }
    }
    if (!source) {
      return c.text("runtime not available", 404);
    }
    return c.body(source, 200, {
      "Content-Type": getMimeType("runtime.js"),
      "Cache-Control": "no-store",
    });
  });

  app.get("/api/vendor/npm/:pkg/dist/:file", (c) => {
    const pkg = c.req.param("pkg");
    const file = c.req.param("file");
    const isBundledGsap =
      pkg === `gsap@${studioHandle.gsapCdnVersion}` || /^gsap(?:@3(?:\.\d+)*)?$/.test(pkg);
    if (
      !studioHandle.gsapVendorDir ||
      !isBundledGsap ||
      !GSAP_VENDOR_FILES.has(file)
    ) {
      return c.text("not found", 404);
    }
    try {
      const body = readFileSync(join(studioHandle.gsapVendorDir, file));
      return c.body(body, 200, {
        "Content-Type": getMimeType(file),
        "Cache-Control": "public, max-age=31536000, immutable",
      });
    } catch {
      return c.text("not found", 404);
    }
  });

  app.get("/api/vendor/fonts/noto-sans-sc/combined.css", (c) => {
    const css = getNotoSansScCombinedCss();
    if (!css) return c.text("not found", 404);
    return c.body(css, 200, {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
  });

  app.get("/api/vendor/fonts/noto-sans-sc/files/:file", (c) => {
    const file = c.req.param("file");
    const bytes = readNotoSansScFontFile(file);
    if (!bytes) return c.text("not found", 404);
    const contentType = file.endsWith(".woff2") ? "font/woff2" : "font/woff";
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
  });

  app.get("/api/events", (c) => {
    return streamSSE(c, async (stream) => {
      const unsub = studioHandle.addSseListener((event) => {
        void stream
          .writeSSE({
            event: "file-change",
            data: JSON.stringify(event),
          })
          .catch(() => undefined);
      });
      const unsubRef = studioHandle.addReferencesChangeListener((event) => {
        void stream
          .writeSSE({
            event: "references-change",
            data: JSON.stringify(event),
          })
          .catch(() => undefined);
      });
      const unsubLib = deps.libraryService?.addChangeListener((event) => {
        void stream
          .writeSSE({
            event: "library-change",
            data: JSON.stringify(event),
          })
          .catch(() => undefined);
      });
      const unsubProj = studioHandle.addProjectsChangeListener((event) => {
        void stream
          .writeSSE({
            event: "projects-change",
            data: JSON.stringify(event),
          })
          .catch(() => undefined);
      });
      const unsubBrand = studioHandle.addBrandKitsChangeListener((event) => {
        void stream
          .writeSSE({
            event: "brand-kits-change",
            data: JSON.stringify(event),
          })
          .catch(() => undefined);
      });
      try {
        if (!stream.aborted) {
          await new Promise<void>((resolve) => stream.onAbort(resolve));
        }
      } finally {
        unsub();
        unsubRef();
        unsubLib?.();
        unsubProj();
        unsubBrand();
      }
    });
  });

  let ffmpegReady = false;
  app.get("/api/environment/ffmpeg", (c) => {
    if (ffmpegReady) return c.json({ ok: true });
    const tools = probeLocalTools();
    if (tools.ffmpeg && tools.ffprobe) {
      ffmpegReady = true;
      return c.json({ ok: true });
    }
    const missing = [!tools.ffmpeg && "ffmpeg", !tools.ffprobe && "ffprobe"].filter(Boolean);
    return c.json({
      ok: false,
      title: `${missing.join(" and ")} not found`,
      detail: `Required media binary missing: ${missing.join(", ")}`,
      hint: "Install FFmpeg and ensure both ffmpeg and ffprobe are on PATH.",
      command:
        process.platform === "darwin"
          ? "brew install ffmpeg"
          : process.platform === "linux"
            ? "sudo apt-get install -y ffmpeg"
            : undefined,
    });
  });

  app.get("/api/telemetry-identity", (c) => {
    return c.json({ distinctId: null });
  });

  app.get("/api/open-in-desktop", (c) => {
    return c.json({
      available: false,
      handoff: false,
      downloadUrl: null,
      os: process.platform,
      installed: false,
    });
  });

  const studioApi = createStudioApi(studioHandle.adapter, {
    allowedHosts,
    sandboxThumbnailCaptures: true,
    sandboxDirectOpens: true,
    refuseOtherSitesPlainFileLoads: true,
    onFrameTokensReady: (tokenFor) => studioHandle.setFrameTokenResolver(tokenFor),
  });

  app.all("/api/*", async (c) => {
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/api(?=\/|$)/, "") || "/";
    const method = c.req.method;
    const forwardReq = new Request(url.toString(), {
      method,
      headers: c.req.raw.headers,
      body: method === "GET" || method === "HEAD" ? undefined : c.req.raw.body,
    });
    return studioApi.fetch(forwardReq);
  });

  return app;
}
