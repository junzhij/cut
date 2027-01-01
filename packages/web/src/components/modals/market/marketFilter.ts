import { isReferenceOnly, REFERENCE_ONLY_TAG, type MarketTemplate } from "@cut/shared";

export type AspectFilter = "all" | "landscape" | "portrait" | "square";
export type DurationFilter = "all" | "short" | "medium" | "long";

/** How a template is meant to be used. */
export type TemplateUse = "insert" | "reference" | "recipe";

export interface MarketFilter {
  use: "all" | TemplateUse;
  query: string;
  sourceId: string;
  tag: string;
  aspect: AspectFilter;
  duration: DurationFilter;
}

export const EMPTY_MARKET_FILTER: MarketFilter = {
  use: "all",
  query: "",
  sourceId: "all",
  tag: "all",
  aspect: "all",
  duration: "all",
};

export function templateUse(template: MarketTemplate): TemplateUse {
  if (template.type === "recipe") return "recipe";
  return isReferenceOnly(template) ? "reference" : "insert";
}

function aspectOf(template: MarketTemplate): AspectFilter | null {
  if (!template.dimensions) return null;
  const ratio = template.dimensions.width / template.dimensions.height;
  return ratio > 1.05 ? "landscape" : ratio < 0.95 ? "portrait" : "square";
}

function durationOf(template: MarketTemplate): DurationFilter | null {
  if (template.duration === null) return null;
  return template.duration <= 5 ? "short" : template.duration <= 15 ? "medium" : "long";
}

/** Effects adapt to the frame they are put in, so an aspect or length never rules them out. */
export function filterMarketTemplates(
  templates: MarketTemplate[],
  filter: MarketFilter,
): MarketTemplate[] {
  const words = filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return templates.filter((template) => {
    if (filter.use !== "all" && templateUse(template) !== filter.use) return false;
    if (filter.sourceId !== "all" && template.sourceId !== filter.sourceId) return false;
    if (filter.tag !== "all" && !template.tags.includes(filter.tag)) return false;
    const aspect = aspectOf(template);
    if (filter.aspect !== "all" && aspect && aspect !== filter.aspect) return false;
    const duration = durationOf(template);
    if (filter.duration !== "all" && duration && duration !== filter.duration) return false;
    if (words.length === 0) return true;
    const haystack = [template.name, template.title, template.description, ...template.tags, ...template.needs]
      .join(" ")
      .toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

export function commonTags(templates: MarketTemplate[], limit = 24): string[] {
  const counts = new Map<string, number>();
  for (const tag of templates.flatMap((t) => t.tags)) {
    if (tag !== REFERENCE_ONLY_TAG) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([tag]) => tag);
}
