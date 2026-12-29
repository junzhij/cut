// @vitest-environment happy-dom

import React, { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioLocaleBridge } from "./StudioLocaleBridge";
import {
  getPanelTitle,
  getStudioLocale,
  setStudioLocale,
  STUDIO_PANEL_TITLES_EN,
  STUDIO_PANEL_TITLES_ZH,
} from "./studioLocale";
import { translateStudioText } from "./studioZhDictionary";
import { useShortcutSections } from "../player/components/studioShortcuts";
import { isCropBarTarget } from "../components/editor/cropPresetStore";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  setStudioLocale("en");
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  root = null;
  host?.remove();
  host = null;
  setStudioLocale("en");
});

describe("studioLocale & studioZhDictionary", () => {
  it("defaults standalone @cut/studio locale to English and maps all panel titles", () => {
    expect(getStudioLocale()).toBe("en");
    for (const id of Object.keys(STUDIO_PANEL_TITLES_EN) as Array<keyof typeof STUDIO_PANEL_TITLES_EN>) {
      expect(getPanelTitle(id, "en")).toBe(STUDIO_PANEL_TITLES_EN[id]);
      expect(getPanelTitle(id, "zh-CN")).toBe(STUDIO_PANEL_TITLES_ZH[id]);
      expect(getPanelTitle(id, "zh-CN")).not.toBe(STUDIO_PANEL_TITLES_EN[id]);
    }
  });

  it("translates exact strings and dynamic regex patterns cleanly", () => {
    expect(translateStudioText("Nothing selected")).toBe("未选择任何元素");
    expect(translateStudioText("Blocks")).toBe("组件库");
    expect(translateStudioText("Render MP4")).toBe("渲染 MP4");
    expect(translateStudioText("  Export  ")).toBe("  导出  ");
    expect(translateStudioText("3 layers")).toBe("共 3 个图层");
    expect(translateStudioText("1 layer")).toBe("共 1 个图层");
    expect(translateStudioText("Renders (2)")).toBe("渲染 (2)");
    expect(translateStudioText("12 blocks")).toBe("12 个组件");
    expect(translateStudioText("Zoom in (+)")).toBe("放大 (+)");
    expect(translateStudioText("Close Timeline")).toBe("关闭时间轴");
    expect(translateStudioText("Search 450 blocks...")).toBe("搜索 450 个组件…");
    expect(translateStudioText("Step backward (←)")).toBe("后退一帧 (←)");
    expect(translateStudioText("Hide Motion blur")).toBe("隐藏 动态模糊");
    expect(translateStudioText("All checks passed")).toBe("所有检查已通过");
    expect(translateStudioText("HyperFrame Lint Results")).toBe("HyperFrames 规范检查结果");
    expect(translateStudioText("fill set · 100%")).toBe("已设填充 · 100%");
    expect(translateStudioText("1 effect")).toBe("1 个动效");
    expect(translateStudioText("700 · Bold")).toBe("700 · 粗体");
    expect(translateStudioText("0s to 0.6s")).toBe("0s 至 0.6s");
    expect(translateStudioText("◇ var")).toBe("◇ 变量");
    expect(translateStudioText("Ruler off")).toBe("标尺已关闭");
    expect(translateStudioText("变量 closed")).toBe("已关闭 变量");
    expect(translateStudioText("Edit power3.out easing")).toBe("编辑 power3.out 缓动曲线");
    expect(translateStudioText("Add Position keyframe")).toBe("添加位置关键帧");
    expect(
      translateStudioText(
        "Starting at 0s, over 0.6s, #title animates from [opacity 100%] to [opacity to 100%] using a power3.out curve.",
      ),
    ).toBe("从 0s 开始，历时 0.6s，#title 使用 power3.out 缓动由 [opacity 100%] 过渡至 [opacity to 100%]。");
  });

  it("translates media-clip Color Grading, Audio FX, Crop, Audio Gain & context menu copy without greedy regex regressions", () => {
    expect(translateStudioText("Close & Warm")).toBe("亲密暖声");
    expect(translateStudioText("Remove BG")).toBe("智能去背");
    expect(translateStudioText("Remove Rumble")).toBe("消除低频隆隆声");
    expect(translateStudioText("Pick text color color")).toBe("选取文字颜色");
    expect(translateStudioText("neutral · 100%")).toBe("自然原色 · 100%");
    expect(translateStudioText("Details: High-pass")).toBe("高级参数：高通滤波");
    expect(translateStudioText(" · 5 effects")).toBe(" · 5 个效果");
    expect(translateStudioText("3-band")).toBe("3 段");
    expect(translateStudioText("transparent WebM")).toBe("透明 WebM");
    expect(translateStudioText("Effects: 2 applied")).toBe("音频效果：已应用 2 项");
    expect(translateStudioText("Split (move playhead inside clip)")).toBe("分割（请先将播放头移至片段内）");
    expect(translateStudioText("Split at 1.25s")).toBe("在 1.25s 处分割");
    expect(translateStudioText("Audio Gain")).toBe("音频增益");
    expect(translateStudioText("Peak Amplitude:")).toBe("峰值电平：");
    expect(translateStudioText("OK")).toBe("确定");
    expect(translateStudioText("600 · Semi Bold")).toBe("600 · 半粗");
    expect(translateStudioText("Add effect")).toBe("添加特效");
    expect(translateStudioText("+ Add effect")).toBe("+ 添加动效");
    expect(translateStudioText("Blur")).toBe("模糊");
    expect(translateStudioText("Remove Tone")).toBe("移除音色均衡");
    expect(translateStudioText("Bass +0.5")).toBe("低音 +0.5");
    expect(translateStudioText("Bass +3, Treble −2")).toBe("低音 +3，高音 −2");
    expect(translateStudioText("Warmth +2, Middle −1, Clarity +1.5, Air −0.5")).toBe(
      "温暖度 +2，中音 −1，清晰度 +1.5，空气感 −0.5",
    );
    expect(translateStudioText("Peaking EQ 820 Hz")).toBe("峰值均衡器 820 Hz");
    expect(translateStudioText("Tanh")).toBe("双曲正切 (Tanh)");
    expect(translateStudioText("Hard clip")).toBe("硬削波");
    expect(translateStudioText("Triangular")).toBe("三角波");
    expect(translateStudioText("Sinusoidal")).toBe("正弦波");
    expect(translateStudioText("Already even: nothing to do")).toBe("音量已很平稳，无需调整");
    expect(translateStudioText("lifting quiet parts up to 4.2 dB, holding loud parts down 1.8 dB")).toBe(
      "轻声最高提升 4.2 dB，响声最高压低 1.8 dB",
    );
    expect(translateStudioText("Normalized to −16 LUFS (+2.1 dB)")).toBe(
      "已标准化至 −16 LUFS（+2.1 dB）",
    );
    expect(translateStudioText("Mono")).toBe("黑白");
    expect(translateStudioText("Move into Sync first")).toBe("请先对齐同步位置");
    expect(translateStudioText("Drop media here or describe your video to start")).toBe(
      "拖放媒体文件到此处，或输入描述开始创作",
    );
    expect(translateStudioText("Describe your video to start creating")).toBe(
      "输入视频描述，开始创作",
    );
    expect(translateStudioText("Detach audio")).toBe("分离音频");
    expect(translateStudioText("Merge audio back into video")).toBe("将音频合并回视频");
    expect(translateStudioText("Delete this clip only")).toBe("仅删除此片段");
    expect(translateStudioText("Link")).toBe("链接");
    expect(translateStudioText("Link to audio")).toBe("链接到音频");
    expect(translateStudioText("Unlink from video")).toBe("取消与视频链接");
    expect(translateStudioText("A clip on this track can't be moved")).toBe(
      "该轨道上有片段无法移动",
    );
    expect(
      translateStudioText("Linked Selection on: a click selects both halves (Alt-click for one)"),
    ).toBe("音画联动选择已开启：点击同时选中音画两部分（按 Alt-click 单独选择）");
    expect(translateStudioText("Out of sync with hero.mp4 by +3 frames")).toBe(
      "与 hero.mp4 偏离 +3 帧",
    );
    expect(translateStudioText("Copy 3 clips")).toBe("复制 3 个片段");
    expect(translateStudioText("Duplicate 2 clips")).toBe("复制 2 个片段副本");
    expect(translateStudioText("The selected clip is not available in the preview yet.")).toBe(
      "所选片段尚未在预览画面中加载就绪。",
    );
  });

  it("matches sealed-preview crop preset targets using selection metadata fallback", () => {
    const standIn = document.createElement("video");
    expect(isCropBarTarget(standIn, { id: "clip-video" })).toBe(false);
    expect(isCropBarTarget(standIn, { id: "clip-video" }, { id: "clip-video" })).toBe(true);
    expect(isCropBarTarget(standIn, { hfId: "hf-9", id: "clip-video" }, { hfId: "hf-9" })).toBe(true);
    expect(isCropBarTarget(standIn, { hfId: "hf-9" }, { hfId: "hf-other" })).toBe(false);
  });

  it("translates shortcut sections reactively when locale toggles", () => {
    let latestSections: ReturnType<typeof useShortcutSections> = [];

    function Harness() {
      latestSections = useShortcutSections();
      return null;
    }

    act(() => {
      root!.render(<Harness />);
    });
    expect(latestSections[0]?.title).toBe("Playback");

    act(() => {
      setStudioLocale("zh-CN");
    });
    expect(latestSections[0]?.title).toBe("播放控制");
    expect(latestSections.some((s) => s.title === "编辑操作")).toBe(true);
    expect(latestSections.some((s) => s.title === "工作区")).toBe(true);
    expect(latestSections.some((s) => s.hints.some((h) => h.label === "播放 / 暂停"))).toBe(true);

    act(() => {
      setStudioLocale("en");
    });
    expect(latestSections[0]?.title).toBe("Playback");
  });
});

describe("StudioLocaleBridge", () => {
  it("translates Studio DOM text + attributes to zh-CN and restores losslessly back to en while skipping code/Cut-Web subtrees", async () => {
    let setDynamicLabel!: (next: string) => void;

    function Fixture() {
      const ref = useRef<HTMLDivElement>(null);
      const [label, setLabel] = useState("Nothing selected");
      setDynamicLabel = setLabel;
      return (
        <div>
          <div ref={ref} data-studio-locale-root="true">
            <h2 data-testid="empty-heading">{label}</h2>
            <input
              data-testid="search-input"
              placeholder="Search blocks..."
              aria-label="Search blocks"
            />
            <button
              type="button"
              data-testid="export-btn"
              title="Export video"
              aria-label="Export video"
            >
              Export
            </button>
            <code data-testid="code-snippet">Export</code>
            <div className="cm-editor">
              <span data-testid="cm-token">Timeline</span>
            </div>
            <div contentEditable suppressContentEditableWarning data-testid="editable-inline">
              Export
            </div>
            <div data-cut-web-ui="true">
              <span data-testid="cut-web-nested">Export</span>
            </div>
            <StudioLocaleBridge rootRef={ref} />
          </div>
          {/* Body-level portal outside Cut Web */}
          <div role="menu" data-testid="studio-portal-menu">
            <span data-testid="portal-item">Reset layout</span>
          </div>
          {/* Body-level Cut Web modal should NOT be mutated by Studio bridge */}
          <div data-cut-web-ui="true" role="dialog">
            <span data-testid="cut-web-portal">Export</span>
          </div>
        </div>
      );
    }

    act(() => {
      root!.render(<Fixture />);
    });

    // Initially in English
    expect(document.querySelector('[data-testid="empty-heading"]')?.textContent).toBe("Nothing selected");
    expect(document.querySelector('[data-testid="export-btn"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="portal-item"]')?.textContent).toBe("Reset layout");

    // Switch to zh-CN
    act(() => {
      setStudioLocale("zh-CN");
    });

    expect(document.querySelector('[data-testid="empty-heading"]')?.textContent).toBe("未选择任何元素");
    expect(document.querySelector('[data-testid="export-btn"]')?.textContent).toBe("导出");
    expect(document.querySelector('[data-testid="export-btn"]')?.getAttribute("title")).toBe("导出视频");
    expect(document.querySelector('[data-testid="export-btn"]')?.getAttribute("aria-label")).toBe("导出视频");
    expect(document.querySelector('[data-testid="search-input"]')?.getAttribute("placeholder")).toBe("搜索组件…");
    expect(document.querySelector('[data-testid="portal-item"]')?.textContent).toBe("重置布局");

    // Skipped subtrees must stay untouched (including contentEditable user text!)
    expect(document.querySelector('[data-testid="code-snippet"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="cm-token"]')?.textContent).toBe("Timeline");
    expect(document.querySelector('[data-testid="editable-inline"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="cut-web-nested"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="cut-web-portal"]')?.textContent).toBe("Export");

    // Dynamically mounted body-level Studio portal after bridge activation should also be translated
    const latePortal = document.createElement("div");
    latePortal.setAttribute("role", "dialog");
    latePortal.innerHTML = `<span data-testid="late-portal-item">All checks passed</span>`;
    document.body.appendChild(latePortal);
    await new Promise((r) => setTimeout(r, 40));
    expect(document.querySelector('[data-testid="late-portal-item"]')?.textContent).toBe("所有检查已通过");

    // Dynamic React update while in zh-CN should be translated by MutationObserver + rAF
    act(() => {
      setDynamicLabel("No renders yet");
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(document.querySelector('[data-testid="empty-heading"]')?.textContent).toBe("暂无渲染记录");

    // Switch back to en -> lossless restoration (including dynamically updated text & late portal!)
    act(() => {
      setStudioLocale("en");
    });
    expect(document.querySelector('[data-testid="empty-heading"]')?.textContent).toBe("No renders yet");
    expect(document.querySelector('[data-testid="export-btn"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="export-btn"]')?.getAttribute("title")).toBe("Export video");
    expect(document.querySelector('[data-testid="search-input"]')?.getAttribute("placeholder")).toBe("Search blocks...");
    expect(document.querySelector('[data-testid="portal-item"]')?.textContent).toBe("Reset layout");
    expect(document.querySelector('[data-testid="late-portal-item"]')?.textContent).toBe("All checks passed");
    latePortal.remove();
  });

  it("translates SVG aria-label, optgroup label, and contextual disambiguations cleanly and restores them on switch to en", () => {
    function MediaFixture() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div ref={ref} data-studio-locale-root="true">
          <svg role="application" aria-label="Master curve" data-testid="curve-svg">
            <text data-testid="svg-inner-text">Export</text>
          </svg>
          <select data-testid="lut-select">
            <optgroup label="Uploaded LUTs" data-testid="lut-optgroup">
              <option value="a">film.cube</option>
            </optgroup>
          </select>
          <select data-testid="border-select">
            <option value="groove" data-testid="opt-groove">groove</option>
            <option value="ridge" data-testid="opt-ridge">ridge</option>
            <option value="inset" data-testid="opt-inset">inset</option>
            <option value="outset" data-testid="opt-outset">outset</option>
          </select>
          <span className="hf-fx-ruler-name" data-testid="fx-ruler-weight">Weight</span>
          <span data-testid="typo-weight">Weight</span>
          <button type="button" data-color-curve-tab="master" data-testid="curve-master">Master</button>
          <span data-testid="comp-master">Master</span>
          <div data-flat-panel-body="true">
            <span data-testid="effect-editing">Editing</span>
          </div>
          <span data-testid="shortcuts-editing">Editing</span>
          <div className="hf-fx-section">
            <span className="hf-fx-term-cap" data-testid="fx-in">In</span>
            <span className="hf-fx-term-cap" data-testid="fx-out">Out</span>
            <div className="hf-fx-add-menu">
              <span className="hf-fx-add-group-label" data-testid="fx-grp-tone">Tone</span>
              <span className="hf-fx-add-group-label" data-testid="fx-grp-time">Time</span>
              <button type="button" data-testid="fx-add-warmth" title="Warmth">Warmth</button>
            </div>
            <div className="hf-fx-eq-module">
              <button type="button" className="hf-fx-node-name" data-testid="fx-eq-title">Tone</button>
              <span className="hf-fx-eq-name" data-testid="fx-eq-bass">Bass</span>
              <span className="hf-fx-eq-name" data-testid="fx-eq-warmth">Warmth</span>
            </div>
          </div>
          <span data-testid="grade-warmth">Warmth</span>
          <span data-testid="timing-in">In</span>
          <div data-flat-effects-section="true">
            <span data-testid="vfx-blur">Blur</span>
            <span data-testid="vfx-radius">Radius</span>
            <div data-flat-effect-editor="ascii">
              <select>
                <option value="3" data-testid="ascii-blocks">Blocks</option>
              </select>
            </div>
          </div>
          <span data-testid="border-radius">Radius</span>
          <span data-testid="catalog-blocks">Blocks</span>
          <StudioLocaleBridge rootRef={ref} />
        </div>
      );
    }

    act(() => {
      root!.render(<MediaFixture />);
    });

    act(() => {
      setStudioLocale("zh-CN");
    });

    expect(document.querySelector('[data-testid="curve-svg"]')?.getAttribute("aria-label")).toBe("主曲线");
    expect(document.querySelector('[data-testid="svg-inner-text"]')?.textContent).toBe("Export");
    expect(document.querySelector('[data-testid="lut-optgroup"]')?.getAttribute("label")).toBe("已上传 LUT");
    expect(document.querySelector('[data-testid="opt-groove"]')?.textContent).toBe("凹槽");
    expect(document.querySelector('[data-testid="opt-ridge"]')?.textContent).toBe("凸脊");
    expect(document.querySelector('[data-testid="opt-inset"]')?.textContent).toBe("内凹");
    expect(document.querySelector('[data-testid="opt-outset"]')?.textContent).toBe("外凸");
    expect(document.querySelector('[data-testid="fx-ruler-weight"]')?.textContent).toBe("厚重度");
    expect(document.querySelector('[data-testid="typo-weight"]')?.textContent).toBe("字重");
    expect(document.querySelector('[data-testid="curve-master"]')?.textContent).toBe("主通道");
    expect(document.querySelector('[data-testid="comp-master"]')?.textContent).toBe("主合成");
    expect(document.querySelector('[data-testid="effect-editing"]')?.textContent).toBe("编辑中");
    expect(document.querySelector('[data-testid="shortcuts-editing"]')?.textContent).toBe("编辑操作");
    expect(document.querySelector('[data-testid="fx-in"]')?.textContent).toBe("输入");
    expect(document.querySelector('[data-testid="fx-out"]')?.textContent).toBe("输出");
    expect(document.querySelector('[data-testid="timing-in"]')?.textContent).toBe("入点");
    expect(document.querySelector('[data-testid="fx-grp-tone"]')?.textContent).toBe("音色");
    expect(document.querySelector('[data-testid="fx-grp-time"]')?.textContent).toBe("时间与空间");
    expect(document.querySelector('[data-testid="fx-add-warmth"]')?.textContent).toBe("模拟暖声");
    expect(document.querySelector('[data-testid="fx-add-warmth"]')?.getAttribute("title")).toBe("模拟暖声");
    expect(document.querySelector('[data-testid="grade-warmth"]')?.textContent).toBe("色温");
    expect(document.querySelector('[data-testid="fx-eq-title"]')?.textContent).toBe("音色均衡");
    expect(document.querySelector('[data-testid="fx-eq-bass"]')?.textContent).toBe("低音");
    expect(document.querySelector('[data-testid="fx-eq-warmth"]')?.textContent).toBe("温暖度");
    expect(document.querySelector('[data-testid="vfx-blur"]')?.textContent).toBe("模糊");
    expect(document.querySelector('[data-testid="vfx-radius"]')?.textContent).toBe("半径");
    expect(document.querySelector('[data-testid="border-radius"]')?.textContent).toBe("圆角");
    expect(document.querySelector('[data-testid="ascii-blocks"]')?.textContent).toBe("方块");
    expect(document.querySelector('[data-testid="catalog-blocks"]')?.textContent).toBe("组件库");

    act(() => {
      setStudioLocale("en");
    });

    expect(document.querySelector('[data-testid="curve-svg"]')?.getAttribute("aria-label")).toBe("Master curve");
    expect(document.querySelector('[data-testid="lut-optgroup"]')?.getAttribute("label")).toBe("Uploaded LUTs");
    expect(document.querySelector('[data-testid="opt-inset"]')?.textContent).toBe("inset");
    expect(document.querySelector('[data-testid="fx-ruler-weight"]')?.textContent).toBe("Weight");
    expect(document.querySelector('[data-testid="curve-master"]')?.textContent).toBe("Master");
    expect(document.querySelector('[data-testid="fx-in"]')?.textContent).toBe("In");
    expect(document.querySelector('[data-testid="fx-add-warmth"]')?.textContent).toBe("Warmth");
    expect(document.querySelector('[data-testid="fx-add-warmth"]')?.getAttribute("title")).toBe("Warmth");
    expect(document.querySelector('[data-testid="fx-eq-title"]')?.textContent).toBe("Tone");
    expect(document.querySelector('[data-testid="vfx-radius"]')?.textContent).toBe("Radius");
    expect(document.querySelector('[data-testid="ascii-blocks"]')?.textContent).toBe("Blocks");
  });

  it("translates undo/redo edit history action labels, clip/asset menus, and track gesture overlays cleanly", () => {
    expect(translateStudioText("Undo Move timeline clip")).toBe("撤销：移动时间轴片段");
    expect(translateStudioText("Redo Resize timeline clip")).toBe("重做：调整时间轴片段时长");
    expect(translateStudioText("Undo Edit layer")).toBe("撤销：编辑图层");
    expect(translateStudioText("Undo Move layer (new keyframe)")).toBe(
      "撤销：移动图层（新建关键帧）",
    );
    expect(translateStudioText("Undo Reorder layers")).toBe("撤销：调整图层顺序");
    expect(translateStudioText("Add at playhead")).toBe("添加到播放头位置");
    expect(translateStudioText("+ New track")).toBe("+ 新建轨道");
    expect(translateStudioText(", before track 2")).toBe("，位于轨道 2 之前");
    expect(translateStudioText("Freeze frame (move playhead inside clip)")).toBe(
      "定格帧（请先将播放头移至片段内）",
    );
    expect(translateStudioText("Character")).toBe("音色风格");
  });

  it("translates newly mounted document.body Studio portals in the MutationObserver microtask before requestAnimationFrame", async () => {
    function EmptyHost() {
      const ref = useRef<HTMLDivElement>(null);
      return (
        <div ref={ref}>
          <StudioLocaleBridge rootRef={ref} />
        </div>
      );
    }

    act(() => {
      setStudioLocale("zh-CN");
      root!.render(<EmptyHost />);
    });

    const portal = document.createElement("div");
    portal.setAttribute("role", "dialog");
    portal.innerHTML = "<h2>Audio Gain</h2><button>Cancel</button>";
    document.body.appendChild(portal);
    try {
      // Flush microtasks ONLY (zero requestAnimationFrame ticks!)
      await Promise.resolve();
      expect(portal.querySelector("h2")?.textContent).toBe("音频增益");
      expect(portal.querySelector("button")?.textContent).toBe("取消");
    } finally {
      portal.remove();
    }
  });
});
