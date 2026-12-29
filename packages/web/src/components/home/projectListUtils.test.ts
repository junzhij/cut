import { describe, expect, it } from "vitest";
import type { ProjectRecord } from "@cut/shared";
import {
  buildPathBreadcrumbs,
  deriveProjectName,
  estimateScriptStats,
  filterAndSortProjects,
  findContainingRoot,
  formatCompactProjectPath,
  formatFileSize,
  hasActiveProjectFilters,
  isAcceptedReferenceVideoFile,
  localizeProjectMode,
  stripScriptMetadata,
} from "./projectListUtils";

function makeProject(overrides: Partial<ProjectRecord>): ProjectRecord {
  return {
    id: overrides.id ?? "p-1",
    name: overrides.name ?? "Demo Film",
    slug: overrides.slug ?? "demo-film",
    dir: overrides.dir ?? "/home/user/.cut/projects/demo-film",
    source: overrides.source ?? "managed",
    description: overrides.description,
    mode: overrides.mode ?? "make",
    aspectRatio: overrides.aspectRatio ?? "16:9",
    width: overrides.width ?? 1920,
    height: overrides.height ?? 1080,
    fps: overrides.fps ?? 30,
    duration: overrides.duration ?? 10,
    skillsLinked: overrides.skillsLinked ?? true,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_100_000,
  };
}

describe("HomeWorkspace projectListUtils", () => {
  it("derives clean project names from bilingual prompts, strips script timestamps, and falls back safely", () => {
    expect(deriveProjectName("  Q4 Product Launch Film! #2026 extra words  ", "Untitled")).toBe(
      "Q4 Product Launch Film 2026",
    );
    expect(deriveProjectName("制作一支 10 秒产品发布片", "未命名")).toBe("制作一支 10 秒产品发布片");
    expect(
      deriveProjectName(
        "[00:00] 为什么产品发布视频总像静态幻灯片？\n[00:04] 在 Cut，每一帧都是可编程动效画布。",
        "未命名",
      ),
    ).toBe("为什么产品发布视频总像静态幻灯片");
    expect(
      deriveProjectName(
        "[00:00] Why do product launch videos still look like static slides?",
        "Untitled",
      ),
    ).toBe("Why do product launch videos");
    expect(stripScriptMetadata("# Opening\n00:00 --> 00:04\n[00:00] Hello world")).toContain(
      "Hello world",
    );
    expect(deriveProjectName("!!!", "Untitled Cut")).toBe("Untitled Cut");
    expect(deriveProjectName("a", "Fallback")).toBe("Fallback");
  });

  it("compacts deep paths while preserving short and root paths", () => {
    expect(formatCompactProjectPath("/mnt/data/home/junzhi/.cut/projects/launch-film")).toBe(
      "…/projects/launch-film",
    );
    expect(formatCompactProjectPath("/projects/demo/")).toBe("/projects/demo");
    expect(formatCompactProjectPath("/")).toBe("/");
    expect(formatCompactProjectPath("")).toBe("");
  });

  it("formats upload file sizes and validates reference video file types", () => {
    expect(formatFileSize(0)).toBe("0 KB");
    expect(formatFileSize(420 * 1024)).toBe("420 KB");
    expect(formatFileSize(12.5 * 1024 * 1024)).toBe("12.5 MB");

    expect(isAcceptedReferenceVideoFile({ name: "clip.mp4", type: "video/mp4" })).toBe(true);
    expect(isAcceptedReferenceVideoFile({ name: "reel.MOV", type: "" })).toBe(true);
    expect(isAcceptedReferenceVideoFile({ name: "notes.txt", type: "text/plain" })).toBe(false);
    expect(isAcceptedReferenceVideoFile({ name: "deck.pdf", type: "application/pdf" })).toBe(false);
  });

  it("estimates script narration length & speaking time while ignoring timestamp cues", () => {
    const emptyZh = estimateScriptStats("   ", "zh-CN");
    expect(emptyZh.isEmpty).toBe(true);
    expect(emptyZh.estimatedSeconds).toBe(0);

    const onlyTimecodes = estimateScriptStats("[00:00]\n[00:04]\n[00:08]", "zh-CN");
    expect(onlyTimecodes.isEmpty).toBe(true);

    const zh = estimateScriptStats("欢迎来到 Cut 视频工作台，三秒打造专业动效成片。", "zh-CN");
    expect(zh.isEmpty).toBe(false);
    expect(zh.unitLabel).toBe("字");
    expect(zh.unitCount).toBeGreaterThanOrEqual(18);
    expect(zh.estimatedSeconds).toBeGreaterThanOrEqual(4);

    const zhWithCues = estimateScriptStats(
      `[00:00] 为什么产品发布视频总像静态幻灯片？\n[00:04] 在 Cut，每一帧都是可编程动效画布。\n[00:08] 描述节奏与色板，智能体即刻成片。\n[00:12] 开启你的下一代视觉工作台。`,
      "zh-CN",
    );
    expect(zhWithCues.estimatedSeconds).toBeGreaterThanOrEqual(13);
    expect(zhWithCues.estimatedSeconds).toBeLessThanOrEqual(16);

    const en = estimateScriptStats("Build crisp kinetic launch films with code and AI.", "en");
    expect(en.isEmpty).toBe(false);
    expect(en.unitLabel).toBe("words");
    expect(en.unitCount).toBe(9);
    expect(en.estimatedSeconds).toBeGreaterThanOrEqual(3);
  });

  it("filters by query, source, aspectRatio and sorts cleanly across all sort modes", () => {
    const list: ProjectRecord[] = [
      makeProject({
        id: "a",
        name: "Alpha Launch",
        dir: "/work/projects/alpha",
        source: "managed",
        aspectRatio: "16:9",
        duration: 10,
        createdAt: 1000,
        updatedAt: 2000,
      }),
      makeProject({
        id: "b",
        name: "抖音竖屏口播",
        dir: "/work/external/douyin-reel",
        source: "imported",
        aspectRatio: "9:16",
        duration: 30,
        createdAt: 3000,
        updatedAt: 5000,
      }),
      makeProject({
        id: "c",
        name: "Brand Logo Loop",
        dir: "/work/projects/brand-logo",
        source: "managed",
        aspectRatio: "1:1",
        duration: 5,
        createdAt: 4000,
        updatedAt: 3000,
      }),
    ];

    // Default updated_desc
    expect(
      filterAndSortProjects(list, {
        query: "",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }).map((p) => p.id),
    ).toEqual(["b", "c", "a"]);

    // created_desc
    expect(
      filterAndSortProjects(list, {
        query: "",
        source: "all",
        aspectRatio: "all",
        sortBy: "created_desc",
      }).map((p) => p.id),
    ).toEqual(["c", "b", "a"]);

    // name_asc
    expect(
      filterAndSortProjects(list, {
        query: "",
        source: "all",
        aspectRatio: "all",
        sortBy: "name_asc",
      }).map((p) => p.id),
    ).toEqual(["a", "c", "b"]);

    // duration_desc
    expect(
      filterAndSortProjects(list, {
        query: "",
        source: "all",
        aspectRatio: "all",
        sortBy: "duration_desc",
      }).map((p) => p.id),
    ).toEqual(["b", "a", "c"]);

    // Combined source + search query (matches dir or Chinese title)
    expect(
      filterAndSortProjects(list, {
        query: "竖屏",
        source: "imported",
        aspectRatio: "9:16",
        sortBy: "updated_desc",
      }).map((p) => p.id),
    ).toEqual(["b"]);

    expect(
      filterAndSortProjects(list, {
        query: "brand-logo",
        source: "managed",
        aspectRatio: "1:1",
        sortBy: "updated_desc",
      }).map((p) => p.id),
    ).toEqual(["c"]);

    // Localized Chinese source & mode badges are searchable
    expect(
      filterAndSortProjects(list, {
        query: "本地挂载",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }).map((p) => p.id),
    ).toEqual(["b"]);
    expect(
      filterAndSortProjects(list, {
        query: "托管",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }).map((p) => p.id),
    ).toEqual(["c", "a"]);

    // Non-matching filter returns empty without throwing
    expect(
      filterAndSortProjects(list, {
        query: "nonexistent",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }),
    ).toEqual([]);

    expect(
      hasActiveProjectFilters({
        query: "",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }),
    ).toBe(false);
    expect(
      hasActiveProjectFilters({
        query: "alpha",
        source: "all",
        aspectRatio: "all",
        sortBy: "updated_desc",
      }),
    ).toBe(true);
  });

  it("localizes creation mode badges cleanly", () => {
    expect(localizeProjectMode("make", "zh-CN")).toBe("创意");
    expect(localizeProjectMode("reference", "zh-CN")).toBe("复刻");
    expect(localizeProjectMode("script", "en")).toBe("Script");
    expect(localizeProjectMode(undefined, "en")).toBeNull();
  });

  it("builds interactive path breadcrumbs strictly within allowed roots", () => {
    const roots = ["/mnt/data/home/junzhi", "/mnt/data/home/junzhi/.cut/projects"];
    expect(findContainingRoot("/mnt/data/home/junzhi/.cut/projects/alpha", roots)).toBe(
      "/mnt/data/home/junzhi/.cut/projects",
    );

    const crumbs = buildPathBreadcrumbs("/mnt/data/home/junzhi/videos/demo", roots);
    expect(crumbs).toEqual([
      { label: "junzhi", path: "/mnt/data/home/junzhi", clickable: true },
      { label: "videos", path: "/mnt/data/home/junzhi/videos", clickable: true },
      { label: "demo", path: "/mnt/data/home/junzhi/videos/demo", clickable: false },
    ]);

    const atRoot = buildPathBreadcrumbs("/mnt/data/home/junzhi", roots);
    expect(atRoot).toEqual([
      { label: "junzhi", path: "/mnt/data/home/junzhi", clickable: false },
    ]);

    const outside = buildPathBreadcrumbs("/etc/other", roots);
    expect(outside).toEqual([{ label: "/etc/other", path: "/etc/other", clickable: false }]);
  });
});
