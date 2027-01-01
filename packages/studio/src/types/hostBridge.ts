import type { MouseEvent } from "react";

/**
 * Live state and actions bridged from embedded `<StudioApp hideHeader />` up to
 * the host shell (`WorkspaceHeader`) so Studio's essential NLE actions live in
 * a single unified 40px top bar with zero stacked duplicate headers.
 */
export interface StudioHostHeaderState {
  activeCompPath: string | null;
  capturing: boolean;
  captureFrameHref: string;
  captureFrameFilename: string;
  prepareCaptureFrame: () => void;
  triggerCaptureFrame: (event: MouseEvent<HTMLAnchorElement>) => void;
  inspectorActive: boolean;
  toggleInspector: () => void;
  isRendering: boolean;
  ffmpegMissing: boolean;
  triggerExport: () => void;
  openRendersPanel: () => void;
  /** Adds a catalog item or market template (`<source>/<name>`) at the playhead. */
  insertTemplate: (templateId: string) => void;
}
