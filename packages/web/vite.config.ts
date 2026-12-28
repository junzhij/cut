import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverOrigin = process.env.CUT_SERVER_ORIGIN ?? "http://127.0.0.1:4310";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __STUDIO_VERSION__: JSON.stringify("1.0.0-cut"),
    "import.meta.env.VITE_STUDIO_API_SAME_ORIGIN_CREDENTIALS": JSON.stringify("true"),
  },
  resolve: {
    alias: {
      canvas: resolve(here, "src/shims/canvasBrowserStub.js"),
      "@cut/core/runtime-script": resolve(here, "src/shims/runtimeScriptFromStudio.ts"),
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: serverOrigin,
        changeOrigin: false,
      },
      "/ws": {
        target: serverOrigin,
        ws: true,
        changeOrigin: false,
      },
    },
  },
});
