# Cut Studio / HyperFrames 9:16 GSAP 与本地 Registry 动效工程手册

> **定位**：`hair-salon-promo` 技能「动画制作指导 [主]」的底层代码与工程落地手册。导演语法、风格谱系 `M1–M5` 与排版规范 `T1–T4` 见 `references/animation-direction-and-packaging.md`；上游需求契约见 `references/creative-brief-decoupling.md`；口播字幕与节拍见 `references/script-framework.md`；BGM 与混音见 `references/bgm-audio-spec.md`。
> **规格**：竖屏 `9:16`（`1080×1920`）、`30fps`（`33.33ms`/帧）、100% 离线确定性渲染；文中全部 **65 个** 本地 Registry ID 均已对照 `/mnt/data/home/junzhi/cut/registry` 实盘核验。

## 一、Cut Studio 9:16 确定性合成契约与防漂移红线

Cut Studio 与 HyperFrames 通过将暂停状态的时间轴按帧 `seek` 并截图编码成视频，任意时刻 `t` 的画面必须是 `t` 的确定性纯函数，绝不可依赖上一帧累积状态、实时时钟或异步竞态。

### 1.1 根合成 `index.html` 与 `<template>` 子场景标准骨架

```html
<!doctype html>
<html lang="zh-CN" data-composition-variables='[{"id":"brand_accent","type":"color","label":"品牌强调色","default":"#F5B942"},{"id":"salon_name","type":"string","label":"门店名称","default":"LIN STUDIO 造型"},{"id":"offer_price","type":"string","label":"团购价","default":"¥168"}]'>
<head>
  <meta charset="UTF-8" /><meta name="viewport" content="width=1080, height=1920" /><script src="assets/lib/gsap.min.js"></script>
  <style>
    @font-face { font-family: "SalonDisplay"; src: url("assets/fonts/SalonDisplay-Black.woff2") format("woff2"); font-weight: 900; font-display: block; }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body, #root { position: relative; width: 1080px; height: 1920px; overflow: hidden; background: #0c0c0e; --accent: var(--brand_accent, #f5b942); font-family: "Noto Sans SC", "PingFang SC", "Inter", sans-serif; }
    .media-full { position: absolute; inset: 0; width: 1080px; height: 1920px; object-fit: cover; }
  </style>
</head>
<body>
  <div id="root" data-composition-id="main" data-width="1080" data-height="1920" data-fps="30" data-start="0" data-duration="18">
    <!-- Track 0：实拍主轨（<video> 直接设 data-start，严禁包进定时父容器；留原声设 data-has-audio="true"） -->
    <video id="shot-before" data-hf-id="shot-before" class="clip media-full" src="assets/before.mp4" muted playsinline data-start="0" data-duration="6.5" data-media-start="0.4" data-track-index="0" style="z-index:1;"></video>
    <video id="shot-after" data-hf-id="shot-after" class="clip media-full" src="assets/after.mp4" muted playsinline data-start="6.5" data-duration="8.5" data-track-index="0" style="z-index:2;"></video>
    <!-- Track 1–4：子合成宿主（宿主 data-composition-id === 子文件 #root data-composition-id === __timelines 键名） -->
    <div id="scene-diag" data-hf-id="scene-diag" class="clip" data-composition-id="scene-diag" data-composition-src="compositions/r3-hair-blueprint.html" data-track-kind="graphics" data-start="1.0" data-duration="5.0" data-track-index="1" data-width="1080" data-height="1920" style="z-index:20;"></div>
    <div id="fx-reveal" data-hf-id="fx-reveal" class="clip" data-composition-id="fx-reveal" data-composition-src="compositions/r1-reveal-impact.html" data-track-kind="graphics" data-start="6.3" data-duration="0.8" data-track-index="2" data-width="1080" data-height="1920" style="z-index:40;"></div>
    <div id="captions-main" data-hf-id="captions-main" class="clip" data-composition-id="captions-main" data-composition-src="compositions/r6-dual-captions.html" data-track-kind="captions" data-start="0" data-duration="15" data-track-index="3" data-width="1080" data-height="1920" style="z-index:60;"></div>
    <div id="scene-endcard" data-hf-id="scene-endcard" class="clip" data-composition-id="scene-endcard" data-composition-src="compositions/r8-salon-endcard.html" data-track-kind="graphics" data-start="15" data-duration="3" data-track-index="4" data-width="1080" data-height="1920" style="z-index:70;"></div>
    <!-- Track 5–6：音频轨（每个 <audio> 必须有唯一 id，严禁 crossorigin；VO 下直压 0.12，动态闪避见 bgm-audio-spec.md） -->
    <audio id="bgm-main" src="assets/audio/bgm.mp3" data-start="0" data-duration="18" data-volume="0.12" data-fade-in="0.3" data-fade-out="0.8" data-audio-group="music" data-track-index="5"></audio>
    <audio id="vo-main" src="assets/audio/vo.mp3" data-start="0.2" data-duration="14.5" data-volume="1" data-audio-group="voiceover" data-track-index="6"></audio>
    <hf-audio-group id="music"></hf-audio-group><hf-audio-group id="voiceover"></hf-audio-group>
  </div>
  <script>
    window.__timelines = window.__timelines || {};
    window.__timelines["main"] = gsap.timeline({ paused: true }).to({}, { duration: 18, ease: "none" }, 0); // 严禁 .add() 子轴
  </script>
</body></html>
```

子场景（`compositions/*.html`）须用 `<template>` 包裹样式、DOM 与脚本，根节点设 `#root { position: absolute; inset: 0; container-type: size; }`；纯静态子场景须加 `data-no-timeline`，避免渲染等待 45s 超时。

### 1.2 确定性防漂移红线与 9:16 适配契约

| 约束维度 | 必须遵守的工程规则 | 违规后果 / 静态 Lint 报错 |
| --- | --- | --- |
| **注册时机与暂停轴** | 仅建 `gsap.timeline({ paused: true })`，全部 tween 添加完毕后再注册 `window.__timelines[id] = tl`；子合成内用 `fromTo` 替代 `from`。 | `gsap_timeline_registered_before_async_build` 或首帧空白 |
| **零时钟 / 零 Ticker 漂移** | 严禁 `tl.play()`、`gsap.ticker.add()`、`requestAnimationFrame`、`setTimeout`、`Date.now()`、裸 `Math.random()`、`repeat: -1` 与未同步 CSS `@keyframes`；自定义 Canvas 仅监听 `hf-seek` 按 `e.detail.time` 重绘。 | 回拖残影、抽帧不一致、`studio_diagnose` 确定性失败 |
| **中段入场隔离** | 非 `0s` 显现的闪白、遮罩、贴纸在 `tl.fromTo(...)` 中必传 `immediateRender: false`，或在 `t=0` 显式 `tl.set(el, { opacity: 0 })`。 | 中段高光或贴纸提前污染第 0 帧封面 |
| **`.clip` 与 `transform` 隔离** | 严禁对 `.clip` 自身 tween `display`/`visibility`/`autoAlpha`（改动画内部子元素）；严禁 CSS 写 `transform` 同时又用 GSAP 动画变换；仅补间 GPU 属性（`x`/`y`/`scale`/`rotation`/`opacity`/`clipPath`）。 | `gsap_animates_clip_element`、`gsap_css_transform_conflict` |
| **本地字体与路径契约** | 所有资产走相对路径 `assets/...`；Cut 本地预置 **Noto Sans SC**（`400/700` 映射 `100–900`，由 `/api/vendor/fonts/noto-sans-sc/combined.css` 自动别名 `PingFang SC`/`Microsoft YaHei`/`思源黑体`/`微软雅黑`），额外艺术字须本地 `@font-face`。 | `font_family_without_font_face`、`\u0378` 豆腐块报错 |
| **9:16 安全区与 Registry 适配** | 9:16 文案与按钮须落于 `x: 120–888px`（在 `y` 大于 `840px` 区域右界收紧至 `780px`，国内单平台可放宽至 `840px`）、`y: 288–1248px`，字号不低于 `28px`；小红书 `3:4`（`1080×1440`）改按比例留边（`bottom` `12%`≈`173px`、`top` `10%`≈`144px`、`right` `12%`≈`130px`，严禁照搬 `672–700px` 底边距）。现代 `cqw`/`cqh` 组件直挂竖屏；传统 `1920×1080` 块改 `1080×1920` 并上移底边距。 | `safe_area_breach`、被抖音 POI 与右侧竖栏遮挡 |

### 1.3 确定性核心工具函数（PRNG + 心理同步节拍 + 3:5 切分）

```javascript
function mulberry32(seed) { // 固定种子 PRNG（微抖、倾角、颗粒 100% 确定性）
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
// BPM 帧对齐（内置 0–2 帧视觉心理提前量：30fps 下默认领先瞬态 1 帧即 33.3ms，杜绝累加漂移）
const beatTime = (i, bpm, offsetSec = 0, fps = 30, leadFrames = 1) => Math.max(0, Math.round((offsetSec + i * (60 / bpm) - leadFrames / fps) * fps) / fps);
// 3:5 切分呼吸切点（如 120BPM 下交替 0.75s + 1.25s = 2.0s，打破机械节拍器感）
const syncopatedCuts = (bars, bpm, offsetSec = 0, fps = 30, leadFrames = 1) =>
  Array.from({ length: bars }, (_, b) => [beatTime(b * 4, bpm, offsetSec, fps, leadFrames), beatTime(b * 4 + 1.5, bpm, offsetSec, fps, leadFrames)]).flat();
```

## 二、8 大核心理发短视频动效配方（R1–R8 生产级代码 + 3 档强度旋钮）

> 每项配方均提供三档旋钮：`[杂志克制]`（对齐 `M2`/`M4`）、`[商业均衡]`（对齐 `M3` 及常规种草）、`[抖音强卡点]`（对齐 `M1`/`M5`）。

### R1：揭示冲击与护高光转场（闪白缩放 / 浅金护色两段故障余震 / 动作匹配失焦转锐）

- **适用**：Before→After 主重拍落点（对齐 `animation-direction-and-packaging.md` 原语 `P-10` 揭示双路）。**护发色铁律**：浅金/漂染/粉棕严禁全屏白闪过曝，切换至 `glitchAftershock`（`250ms` 零白闪护高光）或 `actionFocus`（`250ms expo.out` 撩发/转身失焦拉锐）。
- **本地已验证 Registry**：`[block]` `editorial-flash-overlay`, `beat-freeze-cut`, `flash-through-white`, `cinematic-zoom`, `chromatic-radial-split`, `glitch`；`[component]` `beat-accent`, `camera-shake`, `cut-the-curve`, `chromatic-aberration-wipe`。

```html
<!-- compositions/r1-reveal-impact.html -->
<template>
  <style>
    #root, .r1-rig, .r1-rig > video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; overflow: hidden; transform-origin: 50% 42%; }
    #r1-flash, #r1-glitch { position: absolute; inset: -6%; opacity: 0; pointer-events: none; z-index: 30; }
    #r1-flash { background: radial-gradient(ellipse 70% 80% at 50% 40%, rgb(255 255 255 / 96%), rgb(255 215 165 / 45%) 45%, transparent 78%); mix-blend-mode: screen; } #r1-glitch { background: repeating-linear-gradient(180deg, transparent 0 18px, rgb(255 255 255 / 16%) 18px 22px, rgb(0 215 255 / 12%) 22px 26px); mix-blend-mode: overlay; }
  </style>
  <div id="root" data-composition-id="fx-reveal" data-duration="2.6" data-fps="30">
    <div id="r1-out" data-hf-id="r1-out" class="r1-rig" style="z-index:1;"><video id="r1-va" class="clip" src="assets/before.mp4" muted playsinline data-start="0" data-duration="1.0" data-track-index="0"></video></div>
    <div id="r1-in" data-hf-id="r1-in" class="r1-rig" style="z-index:2;"><video id="r1-vb" class="clip" src="assets/after.mp4" muted playsinline data-start="1.0" data-duration="1.6" data-track-index="0"></video></div>
    <div id="r1-flash" data-layout-allow-overflow></div><div id="r1-glitch" data-layout-allow-overflow></div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 2.6, ease: "none" }, 0), HIT = 1.0, MODE = "glitchAftershock"; // "flashPunch" | "glitchAftershock" | "actionFocus"
    tl.set(["#r1-flash", "#r1-glitch"], { opacity: 0 }, 0);
    if (MODE === "flashPunch") { // 标准闪白缩放+5帧阻尼微抖（暗发适用）
      tl.fromTo("#r1-out", { scale: 1, filter: "blur(0px)" }, { scale: 1.12, filter: "blur(8px)", duration: 0.16, ease: "power3.in", immediateRender: false }, HIT - 0.16);
      tl.to("#r1-flash", { opacity: 0.82, duration: 0.04, ease: "power4.in" }, HIT - 0.02).to("#r1-flash", { opacity: 0, duration: 0.24, ease: "power3.out" }, HIT + 0.02);
      tl.fromTo("#r1-in", { scale: 1.15, filter: "blur(6px)" }, { scale: 1, filter: "blur(0px)", duration: 0.34, ease: "expo.out", immediateRender: false }, HIT);
      [[-12, 7, -0.8], [9, -6, 0.6], [-5, 3, -0.3], [2, -1, 0.1], [0, 0, 0]].forEach(([x, y, rotation], i) => tl.to("#r1-in", { x, y, rotation, duration: 0.033, ease: "power2.out" }, HIT + i * 0.033));
    } else if (MODE === "glitchAftershock") { // 浅金护高光两段故障余震（250ms 零白闪）：微糊 -> 1帧清晰 -> 83ms横向条纹余震 -> 锐利
      tl.fromTo("#r1-in", { scale: 1.04, filter: "blur(7px)" }, { scale: 1, filter: "blur(0px)", duration: 0.067, ease: "expo.out", immediateRender: false }, HIT);
      tl.set("#r1-glitch", { opacity: 0.85, y: 0 }, HIT + 0.100).to("#r1-glitch", { y: 24, duration: 0.083, ease: "steps(2)" }, HIT + 0.100).set("#r1-glitch", { opacity: 0 }, HIT + 0.183);
      tl.set("#r1-in", { x: -10, skewX: 1.4 }, HIT + 0.100).set("#r1-in", { x: 8, skewX: -1.1 }, HIT + 0.133).to("#r1-in", { x: 0, skewX: 0, duration: 0.067, ease: "power3.out" }, HIT + 0.183);
    } else { // 动作匹配撩发/转身失焦转锐（250ms expo.out）
      tl.fromTo("#r1-in", { scale: 1.04, filter: "blur(14px)" }, { scale: 1, filter: "blur(0px)", duration: 0.25, ease: "expo.out", immediateRender: false }, HIT);
    }
    window.__timelines["fx-reveal"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` `actionFocus`（`scale: 1.03`, `blur: 8px`, `0.36s`, 零抖动）｜`[商业均衡]` `glitchAftershock` 或 `flashPunch`（`flash: 0.65`, 抖动 `8px/3帧`, `0.34s`）｜`[抖音强卡点]` `flashPunch`（`scale: 1.22`, `flash: 0.92`, `18px/5帧`, `back.out(1.25)`）或 `glitchAftershock` 横向位移拉至 `±16px`。

### R2：前后对比拉帘 / 分屏 / 两拍黑框章节转场（Before-After Wipe & Two-Beat Inset）

- **适用**：同机位前后对比（含 `P-06` 双分身同框）、Lookbook 多发型章节切换（`NO.1 / NO.2`）与剪→烫→染工序呼吸感跳切（原语 `P-01`）。
- **本地已验证 Registry**：`[component]` `before-after-wipe`（首选响应式）, `comparison-split`, `grade-split-reveal`, `directional-wipe`, `torn-paper-rip`, `split-tilt-cards`。

```html
<!-- compositions/r2-compare-and-twobeat.html -->
<template>
  <style>
    #root, #r2-stage, .ba-l, .ba-l > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; overflow: hidden; }
    #root { background: #000; --ba-split: 0; }
    #r2-after { z-index: 2; clip-path: inset(0 calc((100 - var(--ba-split)) * 1%) 0 0); } /* 上下分屏改为 inset(0 0 calc((100 - var(--ba-split)) * 1%) 0) */
    #r2-div { position: absolute; top: 0; bottom: 0; left: 0; width: 6px; margin-left: -3px; background: #fff; z-index: 10; opacity: 0; }
    .r2-tag { position: absolute; top: 320px; padding: 10px 26px; border-radius: 999px; font-size: 30px; font-weight: 800; z-index: 12; opacity: 0; }
    #r2-ta { left: 120px; background: rgba(15,16,20,0.74); color: #e4e4e7; } #r2-tb { right: 192px; background: var(--accent, #f5b942); color: #111; }
    #r2-chap { position: absolute; top: 312px; right: 192px; font-size: 36px; font-weight: 900; color: #fff; opacity: 0; z-index: 25; }
  </style>
  <div id="root" data-composition-id="r2-compare" data-duration="3.6" data-fps="30">
    <div id="r2-stage" data-hf-id="r2-stage">
      <div class="ba-l" style="z-index:1;"><img src="assets/before-freeze.jpg" alt="改造前" /></div>
      <div id="r2-after" class="ba-l"><img src="assets/after-freeze.jpg" alt="改造后" /></div>
      <div id="r2-div" data-hf-id="r2-div"></div><div id="r2-ta" class="r2-tag">改造前</div><div id="r2-tb" class="r2-tag">设计后</div>
    </div>
    <div id="r2-chap" data-hf-id="r2-chap">NO.2</div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const rootEl = document.getElementById("root"), divEl = document.getElementById("r2-div"), st = { split: 0 };
    const sync = () => { rootEl.style.setProperty("--ba-split", st.split.toFixed(2)); gsap.set(divEl, { x: (st.split / 100) * 1080 }); };
    sync();
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 3.6, ease: "none" }, 0);
    // 1) 两拍黑框章节转场：Beat A 0.00–0.47s 0ms硬切78%黑框蓄力 -> Beat B 0.47s 随音浪0ms炸回全屏
    tl.set("#r2-stage", { clipPath: "inset(11% 11% round 0px)" }, 0).set("#r2-stage", { clipPath: "inset(0% 0% round 0px)" }, 0.47);
    tl.fromTo("#r2-stage", { scale: 1.06 }, { scale: 1, duration: 0.28, ease: "expo.out", immediateRender: false }, 0.47).fromTo("#r2-chap", { opacity: 0, y: -12 }, { opacity: 1, y: 0, duration: 0.2, ease: "power2.out", immediateRender: false }, 0.54);
    // 2) 拉帘：0.80s 扫至中轴 52% 停 0.9s -> 2.55s 推满 100% 揭示
    tl.fromTo("#r2-ta", { opacity: 0, y: -12 }, { opacity: 1, y: 0, duration: 0.24, immediateRender: false }, 0.65).fromTo("#r2-div", { opacity: 0 }, { opacity: 1, duration: 0.12, immediateRender: false }, 0.80);
    tl.to(st, { split: 52, duration: 0.85, ease: "expo.inOut", onUpdate: sync }, 0.80).fromTo("#r2-tb", { opacity: 0, scale: 0.84 }, { opacity: 1, scale: 1, duration: 0.28, ease: "back.out(1.6)", immediateRender: false }, 1.15);
    tl.to(st, { split: 100, duration: 0.55, ease: "power4.inOut", onUpdate: sync }, 2.55).to(["#r2-div", "#r2-ta"], { opacity: 0, duration: 0.2 }, 2.90);
    window.__timelines["r2-compare"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` 禁黑框硬切，改 `2px` 细银线 `1.15s power2.inOut` 静置 50%｜`[商业均衡]` 中停 `0.9s` 后推满（Lookbook 启 `467ms` 两拍黑框）｜`[抖音强卡点]` 黑框 `400ms` 接 `0.42s` 一步直扫 + 发光分割线或 `torn-paper-rip`。

### R3：三色语义发流诊断蓝图 & 1.4× 局部放大镜 / 吸色标尺

- **适用**：单镜撑起 5–16s 骨相/发流讲解（对齐原语 `P-02` 放大镜 / `P-03` 吸色 / `P-05` 标尺 / `P-10` 发流蓝图）。底片压暗 20–35%（`brightness(0.72)` 效果）保对比度，三色分工：**红线**=痛点/禁区、**白线**=目标发流、**黑线**=外部包络；联动 `1.4×` 圆形放大镜（`300ms expo.out` 零弹跳）与 `270ms` 跨切吸色胶囊。
- **本地已验证 Registry**：`[component]` `vox-annotate`, `yt-circle-pointer`, `hw-callout-circle`, `hw-arrow`, `svg-stroke-trace`, `yt-feather-highlight`, `telemetry-hud`, `radial-surround`。

```html
<!-- compositions/r3-hair-blueprint.html -->
<template>
  <style>
    #root, #r3-scrim, #r3-svg { position: absolute; inset: 0; width: 1080px; height: 1920px; overflow: hidden; pointer-events: none; }
    #r3-scrim { background: rgba(10,12,16,0.28); opacity: 0; z-index: 1; } #r3-svg { z-index: 10; }
    .r3-s { fill: none; stroke-width: 5; stroke-linecap: round; stroke-dasharray: 100 120; stroke-dashoffset: 110; }
    .r3-r { stroke: #ff4455; } .r3-w { stroke: #fff; } .r3-k { stroke: #111216; stroke-width: 7; opacity: 0.88; }
    /* 1.4x 圆形放大镜（严禁遮双眼；内图静态 scale 1.4，外框仅 tween clipPath 零冲突） */
    #r3-loupe { position: absolute; left: 560px; top: 520px; width: 310px; height: 310px; border-radius: 50%; overflow: hidden; border: 2px solid #fff; clip-path: circle(0% at 50% 50%); z-index: 20; }
    #r3-loupe-img { position: absolute; left: -560px; top: -520px; width: 1080px; height: 1920px; object-fit: cover; transform: scale(1.4); transform-origin: 715px 675px; }
    #r3-loupe-txt { position: absolute; bottom: 20px; inset-inline: 0; text-align: center; font-size: 28px; font-weight: 800; color: #fff; text-shadow: 0 2px 10px rgba(0,0,0,0.8); opacity: 0; }
    #r3-swatch { position: absolute; left: 120px; top: 312px; display: inline-flex; align-items: center; gap: 12px; padding: 10px 22px 10px 12px; border-radius: 999px; background: rgba(16,18,22,0.84); border: 1.5px solid rgba(255,255,255,0.28); color: #fff; font-size: 28px; font-weight: 700; opacity: 0; z-index: 25; }
    #r3-swatch i { width: 38px; height: 38px; border-radius: 50%; background: #8f7a68; border: 2px solid #fff; }
  </style>
  <div id="root" data-composition-id="scene-diag" data-duration="5.0" data-fps="30">
    <div id="r3-scrim"></div>
    <svg id="r3-svg" viewBox="0 0 1080 1920">
      <path id="r3-bad" class="r3-s r3-r" pathLength="100" d="M 380 570 Q 540 545 700 570" />
      <path id="r3-flow" class="r3-s r3-w" pathLength="100" d="M 520 480 Q 430 560 390 740" />
      <path id="r3-sil" class="r3-s r3-k" pathLength="100" d="M 335 540 Q 305 700 355 860" />
      <line id="r3-c1" class="r3-s r3-r" pathLength="100" x1="360" y1="810" x2="720" y2="810" /><line id="r3-c2" class="r3-s r3-w" pathLength="100" x1="320" y1="530" x2="760" y2="530" />
    </svg>
    <div id="r3-loupe" data-hf-id="r3-loupe"><img id="r3-loupe-img" src="assets/after-freeze.jpg" alt="微距" /><div id="r3-loupe-txt">冷茶透光</div></div>
    <div id="r3-swatch" data-hf-id="r3-swatch"><i></i><span>6/71 雾感冷棕</span></div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 5.0, ease: "none" }, 0);
    tl.to("#r3-scrim", { opacity: 1, duration: 0.25 }, 0.05).to("#r3-bad", { strokeDashoffset: 0, autoRound: false, duration: 0.36, ease: "power2.out" }, 0.20);
    tl.to("#r3-flow", { strokeDashoffset: 0, autoRound: false, duration: 0.44, ease: "power2.inOut" }, 0.50).to("#r3-sil", { strokeDashoffset: 0, autoRound: false, duration: 0.38 }, 0.85);
    tl.to(["#r3-c1", "#r3-c2"], { strokeDashoffset: 0, autoRound: false, duration: 0.20, ease: "power3.out", stagger: 0.12 }, 1.35);
    tl.fromTo("#r3-loupe", { clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(50% at 50% 50%)", duration: 0.30, ease: "expo.out", immediateRender: false }, 2.10).fromTo("#r3-loupe-txt", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.20, immediateRender: false }, 2.24);
    tl.fromTo("#r3-swatch", { opacity: 0.35, x: 280, y: 360, scale: 0.78 }, { opacity: 1, x: 0, y: 0, scale: 1, duration: 0.27, ease: "power3.out", immediateRender: false }, 2.65).to(["#r3-scrim", "#r3-svg", "#r3-loupe"], { opacity: 0, duration: 0.22 }, 4.70);
    window.__timelines["scene-diag"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` `2.5px` 香槟金/细白线、压暗 `18%`、放大镜 `0.36s`｜`[商业均衡]` `5px` 三色语义标准蓝图 + 压暗 `28%` + `300ms` 放大镜 + `270ms` 色卡｜`[抖音强卡点]` `6.5px` 高饱和描边 + `hw-callout-circle` 圈选 + `0.24s` 紧错峰弹入。

### R4：甩镜推拉与蒙太奇变速（Axial Whip-Pan + Speed-Ramp + 3:5 切分）

- **适用**：剪发/吹风快剪压缩（2–4s 传递手艺感）；多镜切点对齐 `syncopatedCuts()` 3:5 节拍切分，单镜用 `@cut/core` 原生 `data-automation` `rate` 轨道。
- **本地已验证 Registry**：`[block]` `whip-pan`；`[component]` `whip-pan-cut`（首选响应式）, `yt-camera-move`, `stop-motion-cadence`, `velocity-throw-snap`, `motion-blur`。

```html
<!-- A) compositions/r4-whip-pan.html：轴向 SVG 动态模糊 + 同速连续平移（竖向甩镜改为 top:1920px 与 y 位移） -->
<template>
  <style>#root, #r4-strip, .r4-p, .r4-p > video { position: absolute; inset: 0; width: 1080px; height: 1920px; object-fit: cover; overflow: hidden; } #r4-strip { filter: url("#r4-blur"); } #r4-b { left: 1080px; }</style>
  <div id="root" data-composition-id="r4-whip-pan" data-duration="2.0" data-fps="30">
    <svg width="0" height="0" style="position:absolute"><defs><filter id="r4-blur" x="-15%" y="0%" width="130%" height="100%"><feGaussianBlur id="r4-bn" stdDeviation="0 0" /></filter></defs></svg>
    <div id="r4-strip" data-hf-id="r4-strip">
      <div class="r4-p"><video id="r4-va" class="clip" src="assets/cut-1.mp4" muted playsinline data-start="0" data-duration="1.15" data-track-index="0"></video></div>
      <div id="r4-b" class="r4-p"><video id="r4-vb" class="clip" src="assets/blow-2.mp4" muted playsinline data-start="0.70" data-duration="1.30" data-track-index="0"></video></div>
    </div>
  </div>
  <script>
    (() => {
      window.__timelines = window.__timelines || {};
      const bn = document.getElementById("r4-bn"), bp = { px: 0 }, sync = () => bn.setAttribute("stdDeviation", `${bp.px.toFixed(2)} 0`), AT = 0.72, DUR = 0.34, MAX_BLUR = 18;
      sync();
      const tl = gsap.timeline({ paused: true }).to({}, { duration: 2.0, ease: "none" }, 0);
      tl.fromTo("#r4-strip", { x: 0 }, { x: -1080, duration: DUR, ease: "power3.inOut", immediateRender: false }, AT); // AT 对齐 3:5 切分点
      tl.to(bp, { px: MAX_BLUR, duration: DUR * 0.5, ease: "power3.in", onUpdate: sync }, AT).to(bp, { px: 0, duration: DUR * 0.5, ease: "power3.out", onUpdate: sync }, AT + DUR * 0.5);
      window.__timelines["r4-whip-pan"] = tl;
    })();
  </script>
</template>
<!-- B) 单镜头原生变速（严格遵循 @cut/core audioAutomation.ts：version:1 + lanes[] + 数值 curve∈[-1,1]；含人声锁 0.85–1.15x） -->
<video id="shot-ramp" data-hf-id="shot-ramp" class="clip media-full" src="assets/blowdry.mp4" muted playsinline data-start="2.0" data-duration="2.4" data-automation='{"version":1,"lanes":[{"target":"rate","points":[{"t":0,"v":1.0},{"t":0.5,"v":3.5,"curve":0.3},{"t":1.3,"v":3.5},{"t":1.65,"v":0.65,"curve":-0.3},{"t":2.4,"v":0.65}]}]}' data-track-index="0"></video>
```

- **3 档强度旋钮**：`[杂志克制]` `DUR: 0.52s power2.inOut`, `MAX_BLUR: 8px`, 变速 `1.5x→0.9x`｜`[商业均衡]` `DUR: 0.34s power3.inOut`, `MAX_BLUR: 16–18px`, 变速 `3.0x→0.7x`｜`[抖音强卡点]` `DUR: 0.22s expo.inOut`, `MAX_BLUR: 22px` + `stop-motion-cadence` + 变速 `4.5x→0.5x`。

### R5：人物定格抠图贴纸、L3.5 人后景深巨字与纯静图 2.5D（ONNX Cutout / Depth Type / Photo-Only）

- **适用**：杂志级人后大字（`高`[人物]`颅` 零遮颅顶，原语 `P-04`）、定格贴纸（`P-08`）以及**纯手机照片/无视频素材兜底（R5b `Photo-Only`）**。人像透明底 PNG 由本地 ONNX 命令 `npx hyperframes remove-background assets/portrait.jpg -o assets/cutout.png` 生成（前景层须标 `data-layout-allow-occlusion`）；**头皮微距/发缝俯拍等非人像静图**自动跳过 ONNX 抠图，改走焦点锁定 Ken Burns + `R2` 拉帘 / `R3` `1.4×` 放大镜。
- **本地已验证 Registry**：`[block]` `freeze-frame-dressing`, `beat-freeze-cut`；`[component]` `spring-pop`, `badge-pop`, `paper-collage-reveal`, `tilt-card`。

```html
<!-- A) compositions/r5-cutout-and-depth-type.html：人物抠图贴纸 + L3.5 人后景深巨字 -->
<template>
  <style>
    #root, #r5-bg, #r5-rig, #r5-shadow, #r5-cut { position: absolute; inset: 0; width: 1080px; height: 1920px; object-fit: cover; overflow: hidden; }
    #r5-depth { position: absolute; left: 72px; right: 72px; top: 430px; display: flex; justify-content: space-between; font-family: "SalonDisplay", "Noto Sans SC", sans-serif; font-size: 270px; font-weight: 900; line-height: 1; color: rgba(255,255,255,0.92); z-index: 8; opacity: 0; }
    #r5-rig { transform-origin: 50% 62%; z-index: 15; } #r5-shadow { filter: brightness(0); opacity: 0; z-index: 1; }
    #r5-cut { z-index: 2; filter: drop-shadow(5px 0 0 #fff) drop-shadow(-5px 0 0 #fff) drop-shadow(0 5px 0 #fff) drop-shadow(0 -5px 0 #fff) drop-shadow(4px 4px 0 #fff) drop-shadow(-4px -4px 0 #fff) drop-shadow(4px -4px 0 #fff) drop-shadow(-4px 4px 0 #fff); }
    #r5-badge { position: absolute; left: 120px; top: 340px; padding: 14px 28px; border-radius: 18px; background: #ffe047; color: #111; border: 4px solid #111; box-shadow: 8px 8px 0 #111; font-size: 36px; font-weight: 900; opacity: 0; z-index: 25; }
  </style>
  <div id="root" data-composition-id="r5-cutout" data-duration="2.4" data-fps="30">
    <img id="r5-bg" src="assets/stylist-bg.jpg" alt="定格底图" style="z-index:1;" /><div id="r5-depth" data-hf-id="r5-depth"><span>高</span><span>颅</span></div>
    <div id="r5-rig" data-hf-id="r5-rig" data-layout-allow-occlusion><img id="r5-shadow" src="assets/stylist-cutout.png" alt="" aria-hidden="true" /><img id="r5-cut" src="assets/stylist-cutout.png" alt="人物前景" /></div>
    <div id="r5-badge" data-hf-id="r5-badge">发际线救星</div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 2.4, ease: "none" }, 0), AT = 0.12;
    tl.fromTo("#r5-bg", { scale: 1 }, { scale: 0.96, filter: "brightness(0.78)", duration: 0.28, ease: "power3.out" }, AT);
    tl.fromTo("#r5-depth", { opacity: 0, y: 24, scale: 0.94 }, { opacity: 1, y: 0, scale: 1, duration: 0.18, ease: "power4.out", immediateRender: false }, AT + 0.04); // L3.5 人后景深双字
    tl.fromTo("#r5-rig", { scale: 1, rotation: 0 }, { scale: 1.06, rotation: -1.5, duration: 0.32, ease: "back.out(1.8)" }, AT + 0.02);
    tl.fromTo("#r5-shadow", { opacity: 0, x: 0, y: 0 }, { opacity: 0.85, x: 16, y: 16, duration: 0.24, ease: "power4.out" }, AT + 0.04);
    tl.fromTo("#r5-badge", { opacity: 0, scale: 0.45, rotation: -12 }, { opacity: 1, scale: 1, rotation: -4, duration: 0.28, ease: "back.out(2.0)", immediateRender: false }, AT + 0.16);
    window.__timelines["r5-cutout"] = tl;
  })();</script>
</template>
<!-- B) compositions/r5b-photo-kenburns-25d.html：纯静图兜底（人像2.5D视差 / 非人像头皮微距焦点锁定Ken Burns，适配高端养发与杂志M2） -->
<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: #101114; }
    #r5b-frame { position: absolute; inset: 84px 56px 220px; border-radius: 24px; overflow: hidden; box-shadow: 0 24px 64px rgba(0,0,0,0.45); }
    #r5b-bg, #r5b-fg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: 50% 38%; } /* 锚定发顶/头皮焦点 */
    #r5b-vig { position: absolute; inset: 0; background: radial-gradient(ellipse 72% 66% at 50% 42%, transparent 50%, rgba(10,11,14,0.46) 100%); pointer-events: none; z-index: 6; }
  </style>
  <div id="root" data-composition-id="r5b-photo-25d" data-duration="3.2" data-fps="30">
    <div id="r5b-frame" data-hf-id="r5b-frame">
      <img id="r5b-bg" src="assets/photo-hero.jpg" alt="静图主画" style="z-index:1;" />
      <!-- 非人像/头皮微距模式删除此行 #r5b-fg，仅保留 #r5b-bg 焦点推镜并衔接 R2 拉帘 / R3 1.4x 放大镜 -->
      <img id="r5b-fg" src="assets/cutout.png" alt="人像前景" data-layout-allow-occlusion style="z-index:4;" />
      <div id="r5b-vig"></div>
    </div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 3.2, ease: "none" }, 0), HAS_PORTRAIT_CUTOUT = true;
    if (HAS_PORTRAIT_CUTOUT) { // 人像静图柔和 2.5D 反向微视差（无贴纸描边，适轻奢/头皮SPA）
      tl.fromTo("#r5b-bg", { scale: 1.05, y: 0 }, { scale: 1.0, y: 12, duration: 3.2, ease: "power1.inOut" }, 0);
      tl.fromTo("#r5b-fg", { scale: 1.0, y: 8 }, { scale: 1.06, y: -10, duration: 3.2, ease: "power1.inOut" }, 0);
    } else { // 非人像/头皮微距/发缝静图：跳过 ONNX 抠图，纯焦点锁定 Ken Burns 慢推
      tl.set("#r5b-fg", { opacity: 0 }, 0).fromTo("#r5b-bg", { scale: 1.0, y: 0 }, { scale: 1.07, y: -14, duration: 3.2, ease: "power1.inOut" }, 0);
    }
    window.__timelines["r5b-photo-25d"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` 撤白描边与黄标，仅留纯净抠像 + `L3.5` 人后巨字（`scale: 1.02`, `power3.out`）｜`[商业均衡]` `5px` 白描边 + `16px` 偏影 + `back.out(1.8)`｜`[抖音强卡点]` `8px` 荧光描边 + `paper-collage-reveal` 拼贴底 + `elastic.out(1, 0.55)`。

### R6：节奏字幕、双声道吐槽层与高潮清屏（Channel A + Channel B + Clean Reveal）

- **适用**：严格隔离**通道 A**（口播字幕，单一 `data-track-kind="captions"` 宿主，9:16 底边不越过 `y = 1248px`、`right: 300px` 保 `x` 不超过 `780px`，小红书 `3:4` 改 `bottom: 12%`、`right: 12%`）与**通道 B**（括号吐槽弹窗 / `3.75s linear` 顶区跨镜弹幕，绝不污染 `transcript.json`）；进入 **Clean Reveal Window**（见 `animation-direction-and-packaging.md` §1.1 铁律 5）前强制硬清全部底部字幕。
- **本地已验证 Registry**：`[component]` `caption-highlight`, `caption-pill-karaoke`, `caption-editorial-emphasis`, `caption-kinetic-slam`, `caption-clip-wipe`, `caption-parallax-layers`, `caption-glitch-rgb`, `headline-slam`, `kinetic-type-swap`, `strikethrough-replace`。

```html
<!-- compositions/r6-dual-captions.html -->
<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    /* 9:16 严守下半区 x<=780px (right:300px；仅国内单平台可放宽至 right:240px)；3:4 改 bottom:12%; right:12% */
    .cap-group { position: absolute; left: 120px; right: 300px; bottom: 700px; display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; overflow: visible; opacity: 0; visibility: hidden; }
    .cap-w { position: relative; display: inline-block; padding: 6px 14px; font-size: 56px; font-weight: 900; color: #fff; -webkit-text-stroke: 3px rgba(10,10,14,0.9); paint-order: stroke fill; }
    .cap-w.key { color: #111; -webkit-text-stroke: 0; } .cap-w .bg { position: absolute; inset: 0; border-radius: 12px; background: var(--accent, #ff2a55); transform-origin: 0% 50%; opacity: 0; z-index: -1; }
    #r6-snark { position: absolute; left: 120px; right: 300px; top: 960px; text-align: center; font-size: 40px; font-weight: 800; font-style: italic; color: #fff; text-shadow: 0 3px 12px rgba(0,0,0,0.85); opacity: 0; visibility: hidden; }
    #r6-danmaku { position: absolute; top: 330px; left: 0; white-space: nowrap; font-size: 32px; font-weight: 700; color: rgba(255,255,255,0.88); text-shadow: 0 2px 8px rgba(0,0,0,0.75); opacity: 0; }
  </style>
  <div id="root" data-composition-id="captions-main" data-duration="15" data-fps="30">
    <div id="cap-g1" data-hf-id="cap-g1" class="cap-group"><span id="w0" class="cap-w"><span class="bg"></span>脸大贴头皮</span><span id="w1" class="cap-w key"><span class="bg"></span>3秒拉高颅顶</span></div>
    <div id="r6-snark" data-hf-id="r6-snark">（这发根确实塌得离谱）</div>
    <div id="r6-danmaku" data-hf-id="r6-danmaku">这发根蓬松度也太自然了吧</div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 15, ease: "none" }, 0);
    [{ id: "#cap-g1", start: 0.15, end: 2.40, words: [{ id: "#w0", at: 0.18, key: false }, { id: "#w1", at: 1.05, key: true }] }].forEach((g) => {
      tl.set(g.id, { opacity: 1, visibility: "visible" }, g.start); // 长句用 window.__hyperframes.fitTextFontSize 防溢出
      g.words.forEach((w) => {
        tl.fromTo(w.id, { opacity: 0, y: 16, scale: w.key ? 0.8 : 0.95 }, { opacity: 1, y: 0, scale: w.key ? 1.1 : 1, duration: w.key ? 0.22 : 0.15, ease: w.key ? "back.out(1.9)" : "power3.out", immediateRender: false }, w.at);
        if (w.key) tl.fromTo(`${w.id} .bg`, { opacity: 0, scaleX: 0 }, { opacity: 1, scaleX: 1, duration: 0.18, ease: "expo.out", immediateRender: false }, w.at).to(w.id, { scale: 1.03, duration: 0.16 }, w.at + 0.22);
      });
      tl.to(g.id, { opacity: 0, duration: 0.10 }, g.end - 0.10).set(g.id, { opacity: 0, visibility: "hidden" }, g.end);
    });
    tl.set(".cap-group", { opacity: 0, visibility: "hidden" }, 5.80); // 高潮清屏硬闸门（揭示前撤光底部字幕）
    tl.set("#r6-snark", { opacity: 1, visibility: "visible" }, 3.10).set("#r6-snark", { opacity: 0, visibility: "hidden" }, 4.60);
    tl.fromTo("#r6-danmaku", { x: 1120, opacity: 0.92 }, { x: -560, opacity: 0.92, duration: 3.75, ease: "none", immediateRender: false }, 6.70).set("#r6-danmaku", { opacity: 0 }, 10.45);
    window.__timelines["captions-main"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` `caption-editorial-emphasis`（无描边、禁用通道 B、高潮全清屏）｜`[商业均衡]` `caption-pill-karaoke`（重点词 `scale: 1.08`）+ 轻括号吐槽｜`[抖音强卡点]` `caption-highlight` / `caption-kinetic-slam`（粗描边扫底块、`scale: 1.18`）+ 顶区跨镜弹幕。

### R7：发丝光泽扫光与发色保真调色层（`@cut/core` Grading + Subtle Sheen Sweep）

- **适用**：成品慢放拨发与染发高光展示。**发色保真红线**：实拍 `<video>` 调色必须用 `@cut/core` `data-color-grading`（Rec.709 SDR），严禁叠重度 CSS `filter` 偏移冷棕/浅金/灰紫色相，仅允许克制的 `--sheen-x` 单标量柔光扫过。
- **本地已验证 Registry**：`[block]` `organic-light-leak-overlay`, `light-leak`；`[component]` `light-sweep-pass`（首选响应式）, `shimmer-sweep`, `gloss-sweep`, `vignette`, `grain-overlay`。

```html
<!-- 1) 实拍成品视频原生调色（严格遵循 @cut/core colorGrading.ts：顶层键为 "adjust" 与 "details"，highlights 负值护浅色发丝细节） -->
<video id="shot-hair-finish" data-hf-id="shot-hair-finish" class="clip media-full" src="assets/hair-reveal.mp4" muted playsinline data-start="6.5" data-duration="8.5" data-color-grading='{"adjust":{"exposure":0.05,"contrast":0.06,"highlights":-0.06,"shadows":0.08,"vibrance":0.08},"details":{"vignette":0.16,"grain":0.06}}' data-track-index="0"></video>
<!-- 2) compositions/r7-hair-sheen.html：单标量 --sheen-x 柔光扫过 + 克制暗角 -->
<template>
  <style>
    #root, #r7-vig { position: absolute; inset: 0; overflow: hidden; pointer-events: none; --sheen-x: -45; }
    #r7-sheen { position: absolute; inset: -25%; opacity: 0; mix-blend-mode: screen; transform: translate3d(calc(var(--sheen-x) * 1%), 0, 0); background: linear-gradient(118deg, transparent 36%, rgba(255,244,225,0.14) 45%, rgba(255,252,245,0.36) 50%, rgba(255,238,210,0.12) 55%, transparent 64%); }
    #r7-vig { opacity: 0.36; background: radial-gradient(ellipse 68% 62% at 50% 44%, transparent 52%, rgba(8,8,12,0.52) 100%); }
  </style>
  <div id="root" data-composition-id="r7-hair-sheen" data-duration="3.6" data-fps="30"><div id="r7-vig"></div><div id="r7-sheen" data-layout-allow-overflow></div></div>
  <script>
    (() => {
      window.__timelines = window.__timelines || {};
      const rootEl = document.getElementById("root"), p = { x: -45 }, sync = () => rootEl.style.setProperty("--sheen-x", p.x.toFixed(2));
      sync();
      const tl = gsap.timeline({ paused: true }).to({}, { duration: 3.6, ease: "none" }, 0);
      tl.fromTo("#r7-sheen", { opacity: 0 }, { opacity: 0.62, duration: 0.28, ease: "sine.out", immediateRender: false }, 0.30).to(p, { x: 48, duration: 1.35, ease: "power2.inOut", onUpdate: sync }, 0.30).to("#r7-sheen", { opacity: 0, duration: 0.34, ease: "sine.in" }, 1.31);
      window.__timelines["r7-hair-sheen"] = tl;
    })();
  </script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` `sheen: 0.28` (`1.8s sine.inOut`), `vignette: 0.12`, `grain: 0.05`｜`[商业均衡]` `sheen: 0.62` (`1.35s power2.inOut`), `vignette: 0.16`, `grain: 0.06`｜`[抖音强卡点]` `sheen: 0.85` (`0.75s power3.inOut` 随甩头快扫) + `organic-light-leak-overlay`。

### R8：门店 POI / 团购券 / 极简打字机落版收口卡（Conversion End Card & Minimal Outro）

- **适用**：最后 `2.5–3.5s` 转化收口（严格遵守抖音 POI 底线：`y` 不超过 `1248px`，下半区右界 `x` 不超过 `780px`）或高定/IP 片极简打字机落版（`~400ms` 等宽字符步进，零暗幕杂字）。
- **本地已验证 Registry**：`[block]` `tiktok-follow`（原生竖屏需上移底边距）, `lt-dark-card`, `lt-kicker-name`, `lt-soft-pill`, `lt-clean-bar`, `lt-bold-block`, `lt-accent-underline`；`[component]` `cta-lockup`（首选响应式）, `cta-close`, `social-proof-card`, `star-rating-fill`, `number-wheel`, `typewriter`。

```html
<!-- compositions/r8-salon-endcard.html -->
<template>
  <style>
    #root, #r8-scrim { position: absolute; inset: 0; overflow: hidden; }
    #r8-scrim { background: radial-gradient(circle at 50% 44%, rgba(12,12,16,0.52), rgba(10,10,14,0.86)); backdrop-filter: blur(16px); opacity: 0; z-index: 1; }
    /* 转化卡：锁于 x: 120–780px, y: 460–1220px，零碰撞抖音 POI 与右侧竖栏 */
    #r8-card { position: absolute; left: 120px; top: 460px; width: 660px; padding: 40px 34px 36px; border-radius: 32px; background: rgba(20,22,28,0.88); border: 2px solid rgba(255,255,255,0.14); color: #fff; text-align: center; opacity: 0; z-index: 10; }
    #r8-poi { display: inline-block; padding: 8px 20px; border-radius: 999px; background: rgba(255,255,255,0.1); font-size: 28px; color: #e4e4e7; margin-bottom: 16px; opacity: 0; }
    #r8-name { font-family: "SalonDisplay", "Noto Sans SC", sans-serif; font-size: 52px; font-weight: 900; margin-bottom: 14px; opacity: 0; }
    #r8-price { font-size: 80px; font-weight: 900; color: var(--accent, #f5b942); line-height: 1; margin-bottom: 24px; opacity: 0; } #r8-price small { font-size: 30px; color: #a1a1aa; text-decoration: line-through; margin-left: 12px; }
    #r8-btn { position: relative; display: grid; place-items: center; width: 100%; height: 96px; border-radius: 999px; background: var(--accent, #f5b942); color: #111; font-size: 36px; font-weight: 900; overflow: hidden; opacity: 0; }
    #r8-sheen { position: absolute; inset: 0 auto 0 -35%; width: 30%; background: linear-gradient(105deg, transparent, rgba(255,255,255,0.72), transparent); pointer-events: none; }
    #r8-micro { margin-top: 18px; font-size: 28px; color: #d4d4d8; opacity: 0; }
    #r8-type { position: absolute; left: 120px; top: 1060px; font-family: "JetBrains Mono", "Inter", monospace; font-size: 46px; font-weight: 800; letter-spacing: 0.14em; color: #fff; clip-path: inset(0 100% 0 0); opacity: 0; z-index: 20; }
  </style>
  <div id="root" data-composition-id="scene-endcard" data-duration="3.0" data-fps="30">
    <div id="r8-scrim"></div>
    <div id="r8-card" data-hf-id="r8-card">
      <div id="r8-poi" data-hf-id="r8-poi">三里屯太古里南区 3F · 4.9分</div><h2 id="r8-name" data-hf-id="r8-name" data-var-text="salon_name">LIN STUDIO 造型</h2>
      <div id="r8-price" data-hf-id="r8-price"><span data-var-text="offer_price">¥168</span><small>¥398</small></div>
      <div id="r8-btn" data-hf-id="r8-btn">点击左下角团购 · 免预约费<div id="r8-sheen"></div></div><div id="r8-micro" data-hf-id="r8-micro">随时退 · 过期自动退 · 总监亲剪</div>
    </div>
    <div id="r8-type" data-hf-id="r8-type" data-var-text="salon_name">LIN STUDIO</div>
  </div>
  <script>(() => {
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true }).to({}, { duration: 3.0, ease: "none" }, 0), MODE = "conversionCard"; // | "minimalTypewriter"
    if (MODE === "conversionCard") {
      tl.to("#r8-scrim", { opacity: 1, duration: 0.30 }, 0).fromTo("#r8-card", { opacity: 0, y: 48, scale: 0.94 }, { opacity: 1, y: 0, scale: 1, duration: 0.40, ease: "power4.out" }, 0.06);
      tl.fromTo(["#r8-poi", "#r8-name"], { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.28, stagger: 0.10, ease: "power3.out" }, 0.20);
      tl.fromTo("#r8-price", { opacity: 0, scale: 0.82 }, { opacity: 1, scale: 1, duration: 0.32, ease: "back.out(1.7)" }, 0.42).fromTo("#r8-btn", { opacity: 0, scale: 0.86 }, { opacity: 1, scale: 1, duration: 0.34, ease: "back.out(1.6)" }, 0.58);
      tl.fromTo("#r8-micro", { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.24 }, 0.78).fromTo("#r8-sheen", { x: 0, skewX: -18 }, { x: 920, skewX: -18, duration: 0.70, ease: "power2.inOut", immediateRender: false }, 1.12);
    } else { // 极简打字机落版（~400ms steps(10) 等宽字符步进，无暗幕不抢末镜氛围）
      tl.set("#r8-type", { opacity: 1 }, 0.20).fromTo("#r8-type", { clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0% 0 0)", duration: 0.40, ease: "steps(10)", immediateRender: false }, 0.20);
    }
    window.__timelines["scene-endcard"] = tl;
  })();</script>
</template>
```

- **3 档强度旋钮**：`[杂志克制]` `minimalTypewriter`（`400ms steps(N)`）或 `cta-lockup` 极简框（无划线价、停留不少于 `2.2s`）｜`[商业均衡]` 暗玻璃卡 + 暖金价签 + 单次扫光（停留 `1.8–2.2s`）｜`[抖音强卡点]` 高饱和团购券 + `number-wheel` 跳字 + `back.out(2.1)`（停留 `1.5–1.8s`）。

## 三、Cut Studio WebMCP 视觉闭环验收工作流

编写源码后严禁盲交付，必须以 Cut Studio 默认暴露的 Server-Authoritative MCP 工具执行 **探查 → 5 节点并行抽帧 → 体检 → 精准修调 → 确定性与布局终审** 闭环（90% 结构与时间轴修改直接 `Edit`/`Write` 源文件，单元素微调走 `studio_set_style`/`studio_transform`/`studio_set_text`；旧版隐藏工具 `studio_seek`+`studio_frame` / `studio_update_animation` 仅作可选兼容备选）。

### 3.1 默认 MCP 调用链路与合法 JSON 参数契约

```text
[1] studio_look (+ studio_audio_markers)           // 读取 duration / elements[].handle / BGM 瞬态节拍
[2] studio_frames / studio_contact_sheet           // 服务端池零干扰并行抓 5 大节点（可选兼容 studio_seek + studio_frame）
[3] studio_inspect({ handle })                     // 核对 box / styles / animations[].animationId / position / ease
[4] Edit/Write 源文件 或 studio_set_style / studio_transform / studio_set_text → 重跑 studio_frames 确认像素刷新
[5] studio_diagnose({ checkDeterminism: true }) + studio_layout_snapshot + studio_render_preview
```

```json
{
  "studio_look": { "filter": "r8", "limit": 50 },
  "studio_frames": { "times": [0, 0.45, 3.2, 6.467, 6.5, 7.1, 16.5], "width": 540, "includeImage": true },
  "studio_contact_sheet": { "times": [0, 0.45, 3.2, 6.5, 16.5], "columns": 3, "tileWidth": 360 },
  "studio_inspect": { "handle": "<studio_look 返回 handle>" },
  "studio_set_style": { "handle": "<handle>", "target": "auto", "styles": { "top": "420px" } },
  "studio_diagnose": { "times": [0, 3.2, 6.5, 16.5], "checkDeterminism": true },
  "studio_layout_snapshot": { "time": 16.5, "detail": "semantic" },
  "studio_render_preview": { "start": 5.5, "end": 8.5, "fps": 10, "resolution": "480p" }
}
```

### 3.2 五大必检关键帧验收标准表

| 必检节点 | 采样时间点 `time` | 核心视觉验收标准 | 异常即修动作 |
| --- | --- | --- | --- |
| **1. Hook 首帧** | `0.00`、`0.45` | 非黑屏/白屏；主体或开篇大字清晰；中段闪白/贴纸未提前泄漏。 | 给中段 `fromTo` 补 `immediateRender: false` 或在 `t=0` 置 `opacity: 0`。 |
| **2. 转场中帧** | `cut - 0.033`、`cut`、`cut + 0.033` | 闪白/故障余震/甩镜模糊峰值精准压在切点；无黑边；浅金发丝无过曝死白。 | `studio_inspect` 核对 `position` 后直接 `Edit` 源文件按 `0.033s` 步进对齐。 |
| **3. 诊断峰值帧** | `diagPeak`（描边后 `0.15s`） | SVG 折线完整归零；双轴标尺对齐颧骨/颅顶；1.4× 放大镜与色卡不遮双眼。 | 查 `box` 坐标微调 SVG `d` 与芯片坐标，或用 `studio_transform` 平移。 |
| **4. 高潮清屏帧** | `drop + 0.12`、`drop + 0.55` | 成品锐利回稳（`scale: 1`）；高潮清屏窗内底部字幕彻底隐藏；扫光柔润不发灰。 | 调低 `--sheen-x` 峰值或核验 `tl.set(".cap-group", { opacity: 0, visibility: "hidden" })`。 |
| **5. CTA 收口帧** | `duration - 1.50`、`duration - 0.05` | 门店/POI/价签/按钮全显静止；底边 `y` 不超过 `1248px`、右界 `x` 不超过 `780px`；末帧无黑屏。 | `studio_set_style` 收窄 `#r8-card` 或上移 `top`；对齐宿主 `data-duration` 与根时长。 |

## 四、65 项实盘核验本地 Registry 速查索引

全部 ID 均位于 `/mnt/data/home/junzhi/cut/registry`（`17` 个 `[block]` + `48` 个 `[component]`），可在 Cut Studio **Catalog** 离线安装：

| 配方 | 已核验 `[block]` ID | 已核验 `[component]` ID | 9:16 适配要点 |
| --- | --- | --- | --- |
| **R1 揭示冲击** | `editorial-flash-overlay`, `beat-freeze-cut`, `flash-through-white`, `cinematic-zoom`, `chromatic-radial-split`, `glitch` | `beat-accent`, `camera-shake`, `cut-the-curve`, `chromatic-aberration-wipe` | `beat-accent`/`cut-the-curve` 原生 `cqw` 响应式；块级画布改为 `1080×1920` |
| **R2 对比黑框** | — | `before-after-wipe`, `comparison-split`, `grade-split-reveal`, `directional-wipe`, `torn-paper-rip`, `split-tilt-cards` | 均支持 `container-type: size` 或模板直挂 `1080×1920` |
| **R3 诊断放大** | — | `vox-annotate`, `yt-circle-pointer`, `hw-callout-circle`, `hw-arrow`, `svg-stroke-trace`, `yt-feather-highlight`, `telemetry-hud`, `radial-surround` | `vox-annotate`/`svg-stroke-trace`/`radial-surround` 响应式；`hw-*`/`yt-*` 对齐坐标 |
| **R4 甩镜变速** | `whip-pan` | `whip-pan-cut`, `yt-camera-move`, `stop-motion-cadence`, `velocity-throw-snap`, `motion-blur` | `whip-pan-cut`/`stop-motion-cadence`/`velocity-throw-snap` 原生响应式 |
| **R5 贴纸景深** | `freeze-frame-dressing`, `beat-freeze-cut` | `spring-pop`, `badge-pop`, `paper-collage-reveal`, `tilt-card` | `spring-pop`/`paper-collage-reveal` 响应式；`freeze-frame-dressing` 改 `1080×1920` |
| **R6 字幕弹幕** | — | `caption-highlight`, `caption-pill-karaoke`, `caption-editorial-emphasis`, `caption-kinetic-slam`, `caption-clip-wipe`, `caption-parallax-layers`, `caption-glitch-rgb`, `headline-slam`, `kinetic-type-swap`, `strikethrough-replace` | `headline-slam`/`kinetic-type-swap` 响应式；`caption-*` 改竖屏且底边距不低于 `672px` |
| **R7 扫光保真** | `organic-light-leak-overlay`, `light-leak` | `light-sweep-pass`, `shimmer-sweep`, `gloss-sweep`, `vignette`, `grain-overlay` | `light-sweep-pass`/`gloss-sweep` 响应式；实拍视频调色优先 `data-color-grading` |
| **R8 转化落版** | `tiktok-follow`, `lt-dark-card`, `lt-kicker-name`, `lt-soft-pill`, `lt-clean-bar`, `lt-bold-block`, `lt-accent-underline` | `cta-lockup`, `cta-close`, `social-proof-card`, `star-rating-fill`, `number-wheel`, `typewriter` | `tiktok-follow` 原生 `1080×1920`（上移底边距）；`cta-lockup`/`star-rating-fill` 响应式；`lt-*` 改竖屏 |
