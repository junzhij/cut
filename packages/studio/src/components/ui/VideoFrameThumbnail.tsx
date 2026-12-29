import { useState, useEffect, useRef } from "react";
import {
  acquireVideoThumbSlot,
  getCachedVideoThumb,
  setCachedVideoThumb,
} from "../../utils/videoThumbQueue";

const MAX_THUMB_WIDTH = 320;

/**
 * Extracts a representative JPEG frame (capped at 320px width) from a video URL.
 * Lazily waits until near-viewport via IntersectionObserver, limits concurrent
 * HTMLVideoElement decodes to 3, and caches frames in an LRU map.
 */
export function VideoFrameThumbnail({
  src,
  fallbackLabel,
}: {
  src: string;
  /** Shown instead of an endless shimmer when the video can't be decoded. */
  fallbackLabel?: string;
}) {
  const cached = getCachedVideoThumb(src);
  const [frame, setFrame] = useState<string | null>(cached);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(
    () => Boolean(cached) || typeof IntersectionObserver === "undefined",
  );
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const hit = getCachedVideoThumb(src);
    if (hit) {
      setFrame(hit);
      setFailed(false);
      setVisible(true);
      return;
    }
    setFrame(null);
    setFailed(false);
  }, [src]);

  useEffect(() => {
    if (visible || typeof IntersectionObserver === "undefined") return;
    const node = hostRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible || frame) return;
    let cancelled = false;
    let releaseSlot: (() => void) | null = null;
    let video: HTMLVideoElement | null = null;

    const cleanupVideo = () => {
      if (video) {
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onerror = null;
        video.src = "";
        video.load();
        video = null;
      }
      if (releaseSlot) {
        releaseSlot();
        releaseSlot = null;
      }
    };

    void acquireVideoThumbSlot().then((release) => {
      if (cancelled) {
        release();
        return;
      }
      releaseSlot = release;
      const vid = document.createElement("video");
      video = vid;
      vid.crossOrigin = "anonymous";
      vid.muted = true;
      vid.preload = "metadata";

      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      vid.onerror = () => {
        if (!vid.getAttribute("src")) return;
        if (!cancelled) setFailed(true);
        cleanupVideo();
      };

      vid.onloadedmetadata = () => {
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 2;
        vid.currentTime = Math.min(2, dur * 0.1 || 0.2);
      };

      vid.onseeked = () => {
        if (!ctx || cancelled) {
          cleanupVideo();
          return;
        }
        const natW = Math.max(1, vid.videoWidth || MAX_THUMB_WIDTH);
        const natH = Math.max(1, vid.videoHeight || 180);
        const scale = natW > MAX_THUMB_WIDTH ? MAX_THUMB_WIDTH / natW : 1;
        canvas.width = Math.max(1, Math.round(natW * scale));
        canvas.height = Math.max(1, Math.round(natH * scale));
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        try {
          const url = canvas.toDataURL("image/jpeg", 0.72);
          setCachedVideoThumb(src, url);
          if (!cancelled) setFrame(url);
        } catch {
          if (!cancelled) setFailed(true);
        }
        cleanupVideo();
      };

      vid.src = src;
      vid.load();
    });

    return () => {
      cancelled = true;
      cleanupVideo();
    };
  }, [src, visible, frame]);

  if (failed && !frame) {
    return (
      <div ref={hostRef} className="w-full h-full bg-neutral-800 flex items-center justify-center">
        <span className="text-[9px] font-medium text-neutral-600">{fallbackLabel ?? "VIDEO"}</span>
      </div>
    );
  }

  if (!frame) {
    return <div ref={hostRef} data-thumbnail-loading className="w-full h-full bg-panel-surface" />;
  }

  return <img src={frame} alt="" draggable={false} className="w-full h-full object-contain" />;
}
