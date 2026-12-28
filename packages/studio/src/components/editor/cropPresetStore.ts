import { create } from "zustand";

export interface CropPresetBarTarget {
  hfId?: string;
  id?: string;
}

interface CropPresetBarState {
  openFor: CropPresetBarTarget | null;
  open: (target: CropPresetBarTarget) => void;
  close: () => void;
}

/** Which clip the crop preset bar is open for; the canvas shows it while that element is selected. */
export const useCropPresetBarStore = create<CropPresetBarState>((set) => ({
  openFor: null,
  open: (target) => set({ openFor: target }),
  close: () => set({ openFor: null }),
}));

export function isCropBarTarget(
  element: Element,
  target: CropPresetBarTarget | null,
  fallback?: CropPresetBarTarget,
): boolean {
  if (!target) return false;
  const hfId = element.getAttribute("data-hf-id") || fallback?.hfId;
  if (target.hfId && hfId) return target.hfId === hfId;
  const id = element.id || fallback?.id;
  return Boolean(target.id) && id === target.id;
}
