import { create } from "zustand";

export interface ResourceRevealRequest {
  path: string;
  line?: number;
  endLine?: number;
  col?: number;
  kind?: "auto" | "media" | "code" | "reference";
  nonce: number;
}

interface ResourceRevealState {
  current: ResourceRevealRequest | null;
  requestReveal: (req: Omit<ResourceRevealRequest, "nonce">) => void;
  clearReveal: () => void;
}

let nonceSeq = 1;

export const useResourceRevealStore = create<ResourceRevealState>((set) => ({
  current: null,
  requestReveal: (req) =>
    set({
      current: {
        ...req,
        path: req.path.replace(/\\/g, "/").replace(/^\/+/, ""),
        nonce: nonceSeq++,
      },
    }),
  clearReveal: () => set({ current: null }),
}));

export function setGlobalResourceDragging(active: boolean): void {
  if (typeof document === "undefined") return;
  if (active) {
    document.documentElement.setAttribute("data-cut-resource-dragging", "true");
  } else {
    document.documentElement.removeAttribute("data-cut-resource-dragging");
  }
}
