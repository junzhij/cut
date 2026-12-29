import { describe, expect, test } from "bun:test";
import { createIpcHandlers, IPC_CHANNELS, isIpcOriginAllowed } from "../main/ipc.js";
import { classifyWindowOpenUrl, isNavigationUrlAllowed } from "../main/windowManager.js";
import type { ConnectionSupervisor } from "../main/connectionSupervisor.js";
import type { FileIngestor } from "../main/fileIngest.js";
import type { ProfileStore } from "../main/profileStore.js";
import type { RenderDownloader } from "../main/renderDownloader.js";
import type { WindowManager } from "../main/windowManager.js";

const SHELL_URL = "file:///app/dist/renderer/shell.html";
const ACTIVE_ORIGIN = "http://127.0.0.1:45123";

describe("IPC and Navigation Security", () => {
  test("validates senderFrame origins strictly, especially for getActiveSessionToken", async () => {
    expect(isIpcOriginAllowed(ACTIVE_ORIGIN + "/#project/1", ACTIVE_ORIGIN, SHELL_URL, false)).toBe(true);
    expect(isIpcOriginAllowed(SHELL_URL, ACTIVE_ORIGIN, SHELL_URL, false)).toBe(true);
    expect(isIpcOriginAllowed("file:///etc/passwd", ACTIVE_ORIGIN, SHELL_URL, false)).toBe(false);
    expect(isIpcOriginAllowed("https://evil.example.com", ACTIVE_ORIGIN, SHELL_URL, false)).toBe(false);
    expect(isIpcOriginAllowed("about:blank", ACTIVE_ORIGIN, SHELL_URL, false)).toBe(false);
    expect(isIpcOriginAllowed(null, ACTIVE_ORIGIN, SHELL_URL, false)).toBe(false);

    // Stricter token rule: ONLY exact activeOrigin
    expect(isIpcOriginAllowed(ACTIVE_ORIGIN + "/app", ACTIVE_ORIGIN, SHELL_URL, true)).toBe(true);
    expect(isIpcOriginAllowed(SHELL_URL, ACTIVE_ORIGIN, SHELL_URL, true)).toBe(false);
    expect(isIpcOriginAllowed("http://127.0.0.1:20106", ACTIVE_ORIGIN, SHELL_URL, true)).toBe(false);
    expect(isIpcOriginAllowed("http://localhost:45123", ACTIVE_ORIGIN, SHELL_URL, true)).toBe(false);
    expect(isIpcOriginAllowed(ACTIVE_ORIGIN, null, SHELL_URL, true)).toBe(false);

    const mockState = { isDesktop: true, activeOrigin: ACTIVE_ORIGIN } as unknown as ReturnType<
      ConnectionSupervisor["getState"]
    >;
    const handlers = createIpcHandlers({
      supervisor: {
        getActiveOrigin: () => ACTIVE_ORIGIN,
        getActiveToken: () => "secret-token-xyz",
        getState: () => mockState,
      } as unknown as ConnectionSupervisor,
      profileStore: { listProfiles: () => [] } as unknown as ProfileStore,
      fileIngestor: {} as unknown as FileIngestor,
      renderDownloader: {} as unknown as RenderDownloader,
      windowManager: { shellHtmlUrl: SHELL_URL } as unknown as WindowManager,
    });

    // Exact origin gets token
    await expect(
      handlers[IPC_CHANNELS.GET_ACTIVE_SESSION_TOKEN]({
        senderFrame: { url: `${ACTIVE_ORIGIN}/#home` },
      }),
    ).resolves.toBe("secret-token-xyz");

    // shell.html can call getState but CANNOT read active session token
    await expect(
      handlers[IPC_CHANNELS.GET_STATE]({ senderFrame: { url: SHELL_URL } }),
    ).resolves.toEqual(mockState);

    await expect(
      handlers[IPC_CHANNELS.GET_ACTIVE_SESSION_TOKEN]({ senderFrame: { url: SHELL_URL } }),
    ).rejects.toThrow("IPC origin denied");

    // Mismatched origin & opaque sandboxed frame are rejected everywhere
    await expect(
      handlers[IPC_CHANNELS.GET_ACTIVE_SESSION_TOKEN]({
        senderFrame: { url: "http://127.0.0.1:9999/" },
      }),
    ).rejects.toThrow("IPC origin denied");

    await expect(
      handlers[IPC_CHANNELS.GET_STATE]({ senderFrame: { url: "data:text/html,<h1>x</h1>" } }),
    ).rejects.toThrow("IPC origin denied");
  });

  test("classifies popout routes, render views, and external links safely", () => {
    // Cut standalone popout opens as managed authenticated child window
    expect(
      classifyWindowOpenUrl(`${ACTIVE_ORIGIN}/#project/p1?standalone=chat`, ACTIVE_ORIGIN),
    ).toEqual({ kind: "allow_child" });

    // Same-origin render view / download URLs stay inside managed child window (never openExternal!)
    expect(
      classifyWindowOpenUrl(
        `${ACTIVE_ORIGIN}/api/cut/projects/p1/renders/file/final.mp4`,
        ACTIVE_ORIGIN,
      ),
    ).toEqual({ kind: "allow_child" });
    expect(
      classifyWindowOpenUrl(
        `${ACTIVE_ORIGIN}/api/projects/p1/renders/file/final.mp4`,
        ACTIVE_ORIGIN,
      ),
    ).toEqual({ kind: "allow_child" });
    expect(
      classifyWindowOpenUrl(`${ACTIVE_ORIGIN}/api/render/job-1/view`, ACTIVE_ORIGIN),
    ).toEqual({ kind: "allow_child" });
    expect(
      classifyWindowOpenUrl(`${ACTIVE_ORIGIN}/api/render/job-1/download`, ACTIVE_ORIGIN),
    ).toEqual({ kind: "allow_child" });

    // Other same-origin links are denied rather than leaking to external browser
    expect(classifyWindowOpenUrl(`${ACTIVE_ORIGIN}/settings`, ACTIVE_ORIGIN)).toEqual({
      kind: "deny",
    });

    // External URLs open in default browser
    expect(classifyWindowOpenUrl("https://hyperframes.dev/docs", ACTIVE_ORIGIN)).toEqual({
      kind: "open_external",
      url: "https://hyperframes.dev/docs",
    });

    // Dangerous schemes denied
    expect(classifyWindowOpenUrl("javascript:alert(1)", ACTIVE_ORIGIN)).toEqual({ kind: "deny" });
    expect(classifyWindowOpenUrl("file:///etc/passwd", ACTIVE_ORIGIN)).toEqual({ kind: "deny" });

    // will-navigate guard
    expect(isNavigationUrlAllowed(SHELL_URL, ACTIVE_ORIGIN, SHELL_URL)).toBe(true);
    expect(isNavigationUrlAllowed(`${ACTIVE_ORIGIN}/#project/1`, ACTIVE_ORIGIN, SHELL_URL)).toBe(true);
    expect(isNavigationUrlAllowed("https://evil.com", ACTIVE_ORIGIN, SHELL_URL)).toBe(false);
  });
});
