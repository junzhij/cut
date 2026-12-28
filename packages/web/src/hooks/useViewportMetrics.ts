import { useEffect, useState } from "react";

export interface ViewportMetrics {
  width: number;
  height: number;
  isWideDesktop: boolean;
  isCompactWidth: boolean;
  isNarrow: boolean;
  isMobile: boolean;
  isCompactHeight: boolean;
  isTinyHeight: boolean;
  isCompactBottom: boolean;
}

function readViewport(): ViewportMetrics {
  const width = typeof window !== "undefined" ? window.innerWidth : 1440;
  const height = typeof window !== "undefined" ? window.innerHeight : 900;
  return {
    width,
    height,
    isWideDesktop: width >= 1440,
    isCompactWidth: width <= 1100,
    isNarrow: width < 900,
    isMobile: width < 640,
    isCompactHeight: height <= 760,
    isTinyHeight: height <= 620,
    isCompactBottom: height <= 760 || width < 768,
  };
}

export function useViewportMetrics(): ViewportMetrics {
  const [metrics, setMetrics] = useState<ViewportMetrics>(() => readViewport());

  useEffect(() => {
    let rafId: number | null = null;
    const onResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const next = readViewport();
        setMetrics((prev) =>
          prev.width === next.width && prev.height === next.height ? prev : next,
        );
      });
    };

    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return metrics;
}
