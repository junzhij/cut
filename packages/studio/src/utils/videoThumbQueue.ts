const MAX_CONCURRENT_DECODES = 3;
const MAX_CACHE_ENTRIES = 300;

const thumbCache = new Map<string, string>();
let activeDecodes = 0;
const waitQueue: Array<() => void> = [];

export function getCachedVideoThumb(key: string): string | null {
  const hit = thumbCache.get(key);
  if (!hit) return null;
  // Refresh LRU order
  thumbCache.delete(key);
  thumbCache.set(key, hit);
  return hit;
}

export function setCachedVideoThumb(key: string, dataUrl: string): void {
  if (thumbCache.has(key)) thumbCache.delete(key);
  thumbCache.set(key, dataUrl);
  while (thumbCache.size > MAX_CACHE_ENTRIES) {
    const oldest = thumbCache.keys().next().value;
    if (!oldest) break;
    thumbCache.delete(oldest);
  }
}

export function acquireVideoThumbSlot(): Promise<() => void> {
  return new Promise((resolve) => {
    const grant = () => {
      activeDecodes += 1;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        activeDecodes = Math.max(0, activeDecodes - 1);
        const next = waitQueue.shift();
        if (next) next();
      });
    };

    if (activeDecodes < MAX_CONCURRENT_DECODES) {
      grant();
    } else {
      waitQueue.push(grant);
    }
  });
}
