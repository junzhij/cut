import { expect, test } from "vitest";
import type { MarketTemplate } from "@cut/shared";
import { commonTags, EMPTY_MARKET_FILTER, filterMarketTemplates, templateUse } from "./marketFilter";

const make = (name: string, over: Partial<MarketTemplate> = {}): MarketTemplate => ({
  id: `s/${name}`,
  name,
  sourceId: "s",
  sourceName: "S",
  type: "block",
  title: name,
  description: "",
  tags: [],
  author: null,
  license: null,
  dimensions: { width: 1920, height: 1080 },
  duration: 4,
  needs: [],
  params: [],
  fileCount: 1,
  posterUrl: null,
  videoUrl: null,
  downloaded: true,
  issue: null,
  ...over,
});

const list = [
  make("intro", { tags: ["title", "composite"] }),
  make("story", { dimensions: { width: 1080, height: 1920 }, duration: 12, tags: ["title"] }),
  make("grain", { type: "component", dimensions: null, duration: null, sourceId: "other" }),
];
const names = (over: Partial<typeof EMPTY_MARKET_FILTER>) =>
  filterMarketTemplates(list, { ...EMPTY_MARKET_FILTER, ...over }).map((t) => t.name);

test("filters by words, source, tag, aspect and length", () => {
  expect(names({})).toEqual(["intro", "story", "grain"]);
  expect(names({ query: "INTRO composite" })).toEqual(["intro"]);
  expect(names({ sourceId: "other" })).toEqual(["grain"]);
  expect(names({ tag: "title" })).toEqual(["intro", "story"]);
});

test("effects without a size or length of their own always fit", () => {
  expect(names({ aspect: "portrait" })).toEqual(["story", "grain"]);
  expect(names({ duration: "short" })).toEqual(["intro", "grain"]);
});

test("tells finished designs, references and recipes apart", () => {
  const mixed = [
    make("done"),
    make("sketch", { tags: ["仅供参考", "title"] }),
    make("behind", { type: "recipe", dimensions: null, duration: null, needs: ["抠像"] }),
  ];
  expect(mixed.map(templateUse)).toEqual(["insert", "reference", "recipe"]);
  const filter = (over: Partial<typeof EMPTY_MARKET_FILTER>) =>
    filterMarketTemplates(mixed, { ...EMPTY_MARKET_FILTER, ...over }).map((t) => t.name);
  expect(filter({ use: "reference" })).toEqual(["sketch"]);
  expect(filter({ query: "抠像" })).toEqual(["behind"]);
  // The mark has a filter of its own, so it is not offered as a purpose
  expect(commonTags(mixed)).toEqual(["title"]);
});

test("lists the most used tags first", () => {
  expect(commonTags(list)).toEqual(["title", "composite"]);
});
