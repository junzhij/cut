import {
  useAssetPreviewStore,
  useDockLayoutStore,
  useResourceRevealStore,
} from "@cut/studio";
import { broadcastResourceRevealWithAck } from "./windowSync";
import { useProjectStore } from "../stores/projectStore";
import { useReferencesStore } from "../stores/referencesStore";
import { useUiStore } from "../stores/uiStore";
import { findNearestExistingParentDir } from "../components/chat/workspaceLinkUtils";

const MEDIA_EXT_RE =
  /\.(?:mp4|mov|webm|mkv|m4v|avi|mxf|mp3|wav|m4a|aac|ogg|oga|opus|flac|png|jpe?g|webp|gif|avif|bmp|ico|svg|woff2?|ttf|otf)$/i;

export interface ResourceNavigationOptions {
  projectId: string;
  path: string;
  line?: number;
  endLine?: number;
  col?: number;
  kind?: "auto" | "media" | "code" | "reference";
  referenceId?: string;
  standalone?: boolean;
}

export interface ResourceNavigationOutcome {
  ok: boolean;
  missing?: boolean;
  message?: string;
}

function ensureExplorerAndDockVisible(): void {
  const ui = useUiStore.getState();
  ui.setStudioLeftDockVisible(true);
  if (typeof window !== "undefined" && window.innerWidth < 900) {
    ui.setLeftSidebarCollapsed(true);
  }
  useDockLayoutStore.getState().setZoneVisible("left", true);
}

export async function navigateToWorkspaceResource(
  opts: ResourceNavigationOptions,
): Promise<ResourceNavigationOutcome> {
  const cleanPath = opts.path.replace(/\\/g, "/").replace(/^\/+/, "");

  // In popped-out standalone chat window, hand off to main Studio window via BroadcastChannel
  if (opts.standalone) {
    const acked = await broadcastResourceRevealWithAck({
      projectId: opts.projectId,
      path: cleanPath,
      line: opts.line,
      endLine: opts.endLine,
      col: opts.col,
      kind: opts.kind,
      referenceId: opts.referenceId,
    });
    if (acked) {
      return { ok: true };
    }
    const qs = new URLSearchParams({ reveal: cleanPath });
    if (typeof opts.line === "number") qs.set("line", String(opts.line));
    if (typeof opts.endLine === "number") qs.set("endLine", String(opts.endLine));
    const url = `${window.location.origin}${window.location.pathname}#project/${encodeURIComponent(opts.projectId)}?${qs.toString()}`;
    window.open(url, `cut-${opts.projectId}-main`, "noopener");
    return { ok: true };
  }

  // Reference video focus (`cut-ref://<id>`)
  if (opts.kind === "reference" || opts.referenceId) {
    const ui = useUiStore.getState();
    if (opts.referenceId) {
      useReferencesStore.getState().setFocusedRefId(opts.projectId, opts.referenceId);
    }
    ui.setRightCreativePanel("reference");
    if (typeof window !== "undefined" && window.innerWidth < 900) {
      ui.setLeftSidebarCollapsed(true);
    }
    return { ok: true };
  }

  // Verify existence (refreshing once if not found in local resource index or project switched)
  const store = useProjectStore.getState();
  let resources =
    store.projectResourcesProjectId === opts.projectId ? store.projectResources : [];
  let exists = resources.some((r) => r.path === cleanPath);
  if (!exists) {
    resources = await store.loadProjectResources(opts.projectId, { force: true });
    exists = resources.some((r) => r.path === cleanPath);
  }

  ensureExplorerAndDockVisible();

  if (!exists) {
    const parentDir = findNearestExistingParentDir(
      cleanPath,
      resources.map((r) => r.path),
    );
    useDockLayoutStore.getState().activatePanel("assets");
    if (parentDir) {
      useResourceRevealStore.getState().requestReveal({
        path: parentDir,
        kind: "auto",
      });
    }
    return {
      ok: false,
      missing: true,
      message: parentDir
        ? `文件已移动或删除，已定位至上级目录：${parentDir}`
        : `文件已移动或删除：${cleanPath}`,
    };
  }

  const isMedia = opts.kind === "media" || (opts.kind !== "code" && MEDIA_EXT_RE.test(cleanPath));
  const openInCode = opts.kind === "code" || typeof opts.line === "number";

  if (isMedia) {
    useDockLayoutStore.getState().activatePanel("assets");
    useResourceRevealStore.getState().requestReveal({
      path: cleanPath,
      kind: "media",
    });
    useAssetPreviewStore.getState().setPreviewAsset(cleanPath, opts.projectId);
    return { ok: true };
  }

  if (openInCode) {
    useResourceRevealStore.getState().requestReveal({
      path: cleanPath,
      line: opts.line,
      endLine: opts.endLine,
      col: opts.col,
      kind: "code",
    });
    useDockLayoutStore.getState().activatePanel("code");
    return { ok: true };
  }

  // Code/text without explicit line number -> highlight in Project Resource Explorer with quick action bar
  useDockLayoutStore.getState().activatePanel("assets");
  useResourceRevealStore.getState().requestReveal({
    path: cleanPath,
    kind: "auto",
  });
  return { ok: true };
}
