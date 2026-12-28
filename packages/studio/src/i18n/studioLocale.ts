import { useSyncExternalStore } from "react";
import type { PanelId } from "../components/dock/panelRegistry";

export type StudioLocale = "zh-CN" | "en";

// Standalone @cut/studio defaults to "en" so embedded hosts opt in via setStudioLocale("zh-CN")
// and standalone unit tests keep deterministic English output.
let currentLocale: StudioLocale = "en";
const listeners = new Set<() => void>();

export function getStudioLocale(): StudioLocale {
  return currentLocale;
}

export function setStudioLocale(next: StudioLocale): void {
  const normalized: StudioLocale = next === "zh-CN" ? "zh-CN" : "en";
  if (normalized === currentLocale) return;
  currentLocale = normalized;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeStudioLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStudioLocale(): StudioLocale {
  return useSyncExternalStore(subscribeStudioLocale, getStudioLocale, getStudioLocale);
}

export function studioText(en: string, zh: string, locale: StudioLocale = currentLocale): string {
  return locale === "zh-CN" ? zh : en;
}

export const STUDIO_PANEL_TITLES_ZH: Record<PanelId, string> = {
  preview: "预览",
  timeline: "时间轴",
  compositions: "合成",
  assets: "素材",
  code: "代码",
  catalog: "组件库",
  design: "设计",
  layers: "图层",
  renders: "渲染",
  variables: "变量",
  slideshow: "演示文稿",
  motionBlur: "动态模糊",
};

export const STUDIO_PANEL_TITLES_EN: Record<PanelId, string> = {
  preview: "Preview",
  timeline: "Timeline",
  compositions: "Compositions",
  assets: "Assets",
  code: "Code",
  catalog: "Catalog",
  design: "Design",
  layers: "Layers",
  renders: "Renders",
  variables: "Variables",
  slideshow: "Slideshow",
  motionBlur: "Blur",
};

export function getPanelTitle(id: PanelId, locale: StudioLocale = currentLocale): string {
  return locale === "zh-CN" ? STUDIO_PANEL_TITLES_ZH[id] : STUDIO_PANEL_TITLES_EN[id];
}
