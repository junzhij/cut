import { describe, expect, it } from "vitest";
import {
  filterAndRankCommands,
  scoreCommandMatch,
  splitHighlightSegments,
  type SearchableCommandItem,
} from "./commandPaletteUtils";

const SAMPLE_ITEMS: SearchableCommandItem[] = [
  {
    id: "export-video",
    group: "工作台与导出",
    label: "渲染并导出视频",
    detail: "打开渲染队列并开始导出当前合成",
    keywords: "export render mp4 webm gif 导出 渲染 视频 daochu xuanran",
  },
  {
    id: "open-skills",
    group: "面板与工具",
    label: "打开 Cut 技能工作坊",
    keywords: "skills creator custom slash 技能 工作坊 工作室 自定义 jineng",
  },
  {
    id: "preset-clean-preview",
    group: "工作区布局预设",
    label: "布局：纯净预览",
    detail: "隐藏底部时间轴与所有侧栏",
    keywords: "layout clean preview 纯净 预览 全屏",
  },
  {
    id: "proj-clean-demo",
    group: "快速切换项目",
    label: "Clean Demo Reel",
    detail: "16:9 · 1920×1080 · 30fps",
    keywords: "project open switch clean demo reel 项目 切换 打开",
  },
];

describe("commandPaletteUtils", () => {
  it("preserves original order when query is empty or whitespace", () => {
    expect(filterAndRankCommands(SAMPLE_ITEMS, "").map((i) => i.id)).toEqual(
      SAMPLE_ITEMS.map((i) => i.id),
    );
    expect(filterAndRankCommands(SAMPLE_ITEMS, "   ").map((i) => i.id)).toEqual(
      SAMPLE_ITEMS.map((i) => i.id),
    );
  });

  it("matches Chinese, English, and Pinyin tokens and ranks direct label matches first", () => {
    expect(filterAndRankCommands(SAMPLE_ITEMS, "daochu").map((i) => i.id)).toEqual([
      "export-video",
    ]);
    expect(filterAndRankCommands(SAMPLE_ITEMS, "技能").map((i) => i.id)).toEqual([
      "open-skills",
    ]);
    // Label prefix "Clean Demo Reel" outranks keyword-only match "布局：纯净预览"
    const cleanMatches = filterAndRankCommands(SAMPLE_ITEMS, "clean").map((i) => i.id);
    expect(cleanMatches).toEqual(["proj-clean-demo", "preset-clean-preview"]);
    // Multi-token query narrows strictly to items matching all tokens
    expect(filterAndRankCommands(SAMPLE_ITEMS, "layout clean").map((i) => i.id)).toEqual([
      "preset-clean-preview",
    ]);
    expect(scoreCommandMatch(SAMPLE_ITEMS[0]!, "nonexistent")).toBe(-1);
  });

  it("splits non-overlapping highlight segments safely for CJK, multi-token, and regex chars", () => {
    expect(splitHighlightSegments("打开 Cut 技能工作坊", "cut 技能")).toEqual([
      { text: "打开 ", match: false },
      { text: "Cut", match: true },
      { text: " ", match: false },
      { text: "技能", match: true },
      { text: "工作坊", match: false },
    ]);
    // Overlapping tokens merge cleanly
    expect(splitHighlightSegments("Render & Export", "ren end")).toEqual([
      { text: "Rend", match: true },
      { text: "er & Export", match: false },
    ]);
    // Special regex chars do not throw
    expect(splitHighlightSegments("Brand Kit (frame.md)", "(frame.md)")).toEqual([
      { text: "Brand Kit ", match: false },
      { text: "(frame.md)", match: true },
    ]);
    expect(splitHighlightSegments("No match here", "zzz")).toEqual([
      { text: "No match here", match: false },
    ]);
  });
});
