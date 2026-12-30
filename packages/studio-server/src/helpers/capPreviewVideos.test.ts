import { describe, expect, it } from "vitest";
import { parseHTML } from "@cut/parsers/linkedom";
import { STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR } from "@cut/core/studio-preview-mark";
import { capPreviewVideos, MAX_INITIAL_PREVIEW_VIDEOS } from "./capPreviewVideos.js";

function makeHtml(videosHtml: string): string {
  return `<!doctype html><html><head><title>Review</title></head><body><div id="root">${videosHtml}</div></body></html>`;
}

describe("capPreviewVideos (OOM protection for multi-video previews)", () => {
  it("leaves compositions with <= MAX_INITIAL_PREVIEW_VIDEOS videos byte-for-byte untouched", () => {
    const videos = Array.from(
      { length: MAX_INITIAL_PREVIEW_VIDEOS },
      (_, i) => `<video id="v${i}" src="assets/clip-${i}.mp4" muted></video>`,
    ).join("\n");
    const html = makeHtml(videos);
    expect(capPreviewVideos(html)).toBe(html);
  });

  it("caps a 36-video untimed review wall to 6 eager src elements and defers the remaining 30", () => {
    const videos = Array.from(
      { length: 36 },
      (_, i) => `<video id="v${i}" src="assets/4k-hevc-${i}.mp4" preload="auto" muted></video>`,
    ).join("\n");
    const out = capPreviewVideos(makeHtml(videos));
    const { document } = parseHTML(out);
    const all = Array.from(document.querySelectorAll("video"));
    expect(all).toHaveLength(36);

    const eager = all.filter((v) => v.hasAttribute("src"));
    const deferred = all.filter((v) => v.hasAttribute(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR));
    expect(eager).toHaveLength(MAX_INITIAL_PREVIEW_VIDEOS);
    expect(deferred).toHaveLength(30);

    for (const v of deferred) {
      expect(v.hasAttribute("src")).toBe(false);
      expect(v.getAttribute("preload")).toBe("none");
      expect(v.getAttribute(STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR)).toMatch(/^assets\/4k-hevc-\d+\.mp4$/);
    }
  });

  it("prioritizes earliest data-start videos over later clips when selecting the initial 6", () => {
    const videos = [
      ...Array.from(
        { length: 10 },
        (_, i) => `<video id="late-${i}" data-start="${20 + i}" data-duration="3" src="assets/late-${i}.mp4"></video>`,
      ),
      ...Array.from(
        { length: 6 },
        (_, i) => `<video id="early-${i}" data-start="${i * 0.5}" data-duration="3" src="assets/early-${i}.mp4"></video>`,
      ),
    ].join("\n");
    const out = capPreviewVideos(makeHtml(videos));
    const { document } = parseHTML(out);
    const eagerIds = Array.from(document.querySelectorAll("video[src]")).map((v) => v.id);
    expect(eagerIds).toEqual(["early-0", "early-1", "early-2", "early-3", "early-4", "early-5"]);
  });

  it("also defers <source src> children inside overflow <video> elements", () => {
    const videos = Array.from(
      { length: 10 },
      (_, i) => `<video id="s${i}" muted><source src="assets/clip-${i}.mp4" type="video/mp4"></video>`,
    ).join("\n");
    const out = capPreviewVideos(makeHtml(videos));
    const { document } = parseHTML(out);
    expect(document.querySelectorAll("source[src]")).toHaveLength(MAX_INITIAL_PREVIEW_VIDEOS);
    expect(
      document.querySelectorAll(`source[${STUDIO_PREVIEW_DEFERRED_VIDEO_SRC_ATTR}]`),
    ).toHaveLength(4);
  });
});
