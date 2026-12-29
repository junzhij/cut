---
name: hair-salon-promo
description: "理发/美发沙龙行业宣传短视频全流程制作（Hair Salon Promo Video Workflow）：涵盖开放式脚本分析与节拍设计、Cut Studio 9:16 动画与动效制作指导（主）、BGM 与音效混音规范（辅），并内置需求理解后上下文解耦与双方案正交发散机制，防止定式模板坍缩。触发场景：理发店/美发沙龙/烫染专门店/男士 Barbershop/头皮 SPA 的宣传片、探店团购 POI 引流、发型改造、脸型发质科普、潮流 Lookbook 与匠人 ASMR 短视频制作或优化。"
---

# 理发行业宣传短视频全流程制作（Hair Salon Promo）

面向 Cut Studio 的理发/美发沙龙短视频开放式制作技能。通过**「无偏需求理解 → 上下文解耦闸门与双方案定型 → 三轨深制作 → 视听闭环验收」**，让脚本、动画与声场从门店真实定位与素材现实中自然生长，杜绝「万物皆男发爆改 + Phonk 重低音卡点 + 综艺大花字」的定式思维。

## 核心权重与 Cut Studio 交付物

- **专业优先级**：**动画与动效制作指导（主，核心视觉与工程承重）** + **开放式脚本分析与设计** + **BGM 与音效搭配规范（辅）**。
- **标准工程交付物**：
  - **创意契约**：冻结的参考无关 `CreativeBrief` YAML、双方案正交对比与锁定的 `MotionDirectionSpec` / `BgmSpec`。
  - **9:16 动画工程 [主]**：确定性 `1080×1920`、`30fps` 的 `index.html` 与 `compositions/*.html`（单暂停 GSAP 时间轴 + `frame.md` / `DESIGN.md` 品牌令牌桥 + 本地离线 `/mnt/data/home/junzhi/cut/registry` 块）。
  - **脚本与节拍轨**：通道纯净的根目录 `transcript.json`（仅口播词块；零口播项目省略或留空 `[]`），以及可选的 `markers.json`（`Beat B1–B7` 节拍与通道 B 副文本标记）。
  - **本地混音与验收**：落盘 `assets/` 的合规 BGM/Foley/SFX 混音（`-14.0 LUFS` / `-1.0 dBTP`）及 5 节点抽帧与确定性验收记录。

---

## 四阶段开放式、上下文解耦工作流

### Stage 1 — 无偏需求采集与素材体检（Intake & Asset Audit）

> **隔离红线**：在 `CreativeBrief` 冻结之前，**严禁打开**具体案例脚本、`R1–R8` 动效配方或单一曲风模板，避免先入为主的参考锚定。

1. **先查项目现场**：调用 `studio_look` 读取画幅、时长、帧率与现有元素；调用 `studio_media_info`（按需开启 `includeLoudness: true`）盘点 `assets/` 视频段数、静图数量、Before/After 完备度与可用原声；检查项目根目录是否已配置 `frame.md`（或兼容 `DESIGN.md`）与 `transcript.json`，据实锁定素材实况与动画承重：
   - **实拍充裕（`footage_rich`）** → `Heavy Footage`（动效做减法，让位实拍发丝）；
   - **稀疏短片 / 口播为主（`sparse_clips` / `talking_head_light_broll`）** → `Sparse Clips`（拆镜扩充 + SVG 骨相视觉刷新）；
   - **纯静态照 / 零实拍（`stills_only` / `zero_footage_graphic_ai`）** → `Photo-Only Ken Burns + Cutout Choreography`（2.5D 立体全舞台导演）。
2. **六维业务捕获**：
   - **门店客单层级（6 Tiers）**：社区快剪 / 男士 Barbershop / 连锁时尚沙龙 / 高端设计师沙龙 / 头皮护理 SPA / 烫染专门店；
   - **营销转化目标（5 Goals）**：本地生活团购 POI / 爆款涨粉破圈 / 设计师 IP 信任 / 高端品牌调性 / 换季新品推广；
   - **平台与硬约束**：抖音 / 小红书 / 视频号 / Reels 安全区、目标时长（`15–20s` / `30s` / `45–60s`）、受众发质痛点与显性禁区（如 `hair_color_fidelity_critical` 发色保真、禁用推销词）。
3. **渐进澄清**：信息齐全直入 Stage 2；高度模糊时最多追问 2–3 个高杠杆问题，或声明假设进入双方案发散。详见 [references/creative-brief-decoupling.md](references/creative-brief-decoupling.md)。

### Stage 2 — 上下文解耦闸门与双方案定型（防定式思维核心）

1. **剥离表层与冻结 `CreativeBrief` §1–6**：按 [references/creative-brief-decoupling.md](references/creative-brief-decoupling.md) 冻结参考无关的 `CreativeBrief` YAML（第 1–6 段），强制剥离性别预设、明星脸噱头、爆款口癖与参考片名；仅当用户本人显式要求复刻某条参考片时，才填写 `explicit_user_reference` 并声明「只借用哪一轴、其余轴重写」。
2. **轻量三轨矩阵查轴与强制双方案发散**：仅凭冻结的 §1–6 与素材清单，轻量查阅 Track A/B/C 的抽象正交轴矩阵（`script-framework.md` / `animation-direction-and-packaging.md` / `bgm-audio-spec.md`，**此时严禁打开 `animation-gsap-recipes.md` 具体代码配方**）；凡开放命题（未锁死单一风格或指定复刻片），编码前必须输出 **至少 2 套真反差创意方向**（方向 A 高胜率主流解 + 方向 B 差异化破圈解）：
   - **真反差硬门槛（5 选 3 正交轴）**：两套方案须在 **5 个正交轴**——① 内容原型（`A1–A8`）、② 开场钩子（`H1–H8`）、③ 动效与排版体系（`M1–M5` + `T1–T4` + 5 维动效旋钮：`cut_energy` / `graphic_density` / `reveal_mechanic` / `easing_character` / `footage_fallback_mode`）、④ BGM 声场色板（`B1–B8`）、⑤ 节奏与揭示曲线——中**至少 3 轴存在本质差异**（仅换色板、换字体或同曲风微调属伪反差，一律驳回）。
   - **单方案直通例外**：仅用户明确指定具体风格/旋钮或提交复刻参考片时，方可跳过双方案比选，但仍须通过反定式自检五问。
3. **跨轨消解与锁盘**：拍板后核对「脚本节拍 × BGM 小节」「素材现实 × 动画承重」「安全区 × 中文停留时长」「染发保真红线」四项对齐，补全 `CreativeBrief` 第 7 段并冻结 `MotionDirectionSpec` 与 `BgmSpec`；逐项通过**反定式自检五问**（去 Logo 定位辨识 / 发丝主体保真 / 溯源去偏 / 素材现实匹配 / 平台安全可读）后再进入 Stage 3 深制作。

### Stage 3 — 三轨深制作（动画制作指导为主）

严格执行 Stage 2 锁定的 `CreativeBrief` §7、`MotionDirectionSpec` 与 `BgmSpec` 分轨深制作；**严禁从同一参考案例整包复制「脚本 + 动效 + BGM」三件套**。

#### Track A · 开放式脚本与三通道节拍（读取 [references/script-framework.md](references/script-framework.md)）

1. **四槽位深装配与诊断转译**：基于 Stage 2 锁定的 `H1–H8 × A1–A8`，补齐 `Proof (P1–P6)` × `CTA (C1–C5)`（按素材天花板落实低素材降级，严禁默认坍缩至 `A1`），贯彻去表层叙事力学（含至少 1 条「反向禁忌」与六维白话诊断转译）并通过 6 条互斥红线与 5 项脚本自检闸门。
2. **三通道物理隔离与黄金清屏窗**：
   - **通道 A（`transcript.json`）**：顶层数组 `{ id: "w0"..., text, start, end, speaker }`，按 1–4 汉字语义词块切分并压实口癖废话；**严禁混入舞台指令、括号内心吐槽或弹幕**；零口播项目（`on_screen_text_only` / `ambient_asmr_only`）省略 `transcript.json`（或留空 `[]`），全片节拍改由 `markers.json` 与 BGM 驱动。
   - **通道 B（副文本浮层）**：居中括号吐槽（`subtext_gag`）、顶区轻弹幕（`danmaku_trigger`）与标签独立写入 `markers.json` 备注与独立 HTML 浮层，与底部字幕垂直物理隔离。
   - **通道 C（`markers.json` 节拍轨）**：通过 `studio_timeline_markers` 按 Cut 标准 `{ "version": 1, "markers": [...] }` 标定 **`Beat B1–B7`** 语义节拍（段落交界留白超 `0.55s` 适配自动分句），严格守恒黄金揭示点（**`15s` 超短片落在 `48%–60%` 即 `7.2–9.0s`，`25–60s` 落在 `58%–70%`**）、揭示前 `0.25–0.55s`（长片可至 `2.0s`）真空气口，以及占全片 **12%–18% 的零口播纯赏味窗**（`15–30s` 为 `1.5–4.5s`，`60s` 为 `8–10s`）。

#### Track B · 动画导演、视觉包装与 Cut 工程实现 [主]（读取 [references/animation-direction-and-packaging.md](references/animation-direction-and-packaging.md) 与 [references/animation-gsap-recipes.md](references/animation-gsap-recipes.md)）

1. **导演语法、原语与素材兜底**：围绕「画面让位给发型」铁律，执行锁定的 `M1–M5` 与 5 维动效旋钮；按需迁移 `P-01–P-10` 跨品类力学原语（两拍黑框缩屏、`1.4×` 圆形质感放大镜、跨镜取色色卡胶囊、`L3.5` 人后景深双字、双轴比例标尺、三色语义发流蓝图、无过曝两段故障/失焦转锐揭示）。针对 `stills_only` 启用人像本地 ONNX 抠图（`npx hyperframes remove-background`）+ 2.5D 视差 + 锁发顶 Ken Burns（非人像头皮/发缝微距跳过抠图改用 Ken Burns + `R2` 拉帘 + `R3` 放大镜）；针对 `footage_rich` 坚持动效减法。
2. **9:16 发型安全区、7 层 Z-Index 与 `T1–T4` 排版**：
   - **安全区与禁飞区**：严守 5 大发型绝对禁飞区（颅顶、刘海发际线、颧骨下颌线、发尾高光、分屏中线）与平台 UI 坐标（9:16 顶界 `y` 不低于 `260px`；中下屏右界 `x` 不超过 `840px`/多端 `780px`；挂抖音 POI/团购锚点时 C 槽字幕与价签底边锁死 `y` 不超过 `1248px`；小红书 `3:4` `1080×1440` 按底 `12%` 比例回退，禁硬搬 `672px`）。
   - **7 层堆栈（`L1–L7` + `L3.5`）**：严格按 `z-index: 10–70` 排布媒体底片、保真调色、SVG 诊断、可选人后景深大字（`z-index: 35`）、人物透明抠图（须标 `data-layout-allow-occlusion`）、主标题组件、唯一 `data-track-kind="captions"` 字幕宿主（`overflow: visible`、提前 `30–60ms` 入场、组末硬清场、高潮前熄字）与品牌 CTA 层。
   - **排版与品牌桥**：按 `T1–T4` 落实字号与动效性格，桥接 `frame.md` 令牌（严禁破坏末尾 `cut-brand-kit-meta`）；Cut 本地内置 `Noto Sans SC`，其他中文字体须本地 `@font-face` 杜绝豆腐块。
3. **确定性 GSAP 工程与离线 Registry**：
   - 遵循 `1080×1920` `30fps` 契约：子合成用 `<template>`（纯静态加 `data-no-timeline`），单暂停 `window.__timelines[id]` 建完再注册，中段元素必加 `immediateRender: false`，用 `mulberry32()`、`beatTime()`（内置 0–2 帧提前量）与 `syncopatedCuts()`（3:5 切分）消除漂移；绝不动画 `.clip` 显隐，不与 timed `<video>` 写冲突 CSS `transform`。
   - 落地 `R1–R8` 生产级配方并按风格拨至 `[杂志克制]` / `[商业均衡]` / `[抖音强卡点]` 三档强度；优先安装 `/mnt/data/home/junzhi/cut/registry` 中已实盘核验的 65 个本地 `[block]` / `[component]` 并做 9:16 安全边距适配。

| 动效谱系 | 视觉气质与节奏 | 高频协同原型 | 排版 | 推荐 GSAP 配方（3 档强度） | 常用 BGM 色板 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **M1 高能卡点潮酷** | 鼓点冲击、强反差、护高光余震 | `A1` / `A4` / `A8` | `T1` | `R1` / `R4` / `R5` / `R6` / `R8` | `B1` / `B3` / `B6` |
| **M2 杂志高定光影** | 大留白、长阻尼慢推、零弹跳零闪白 | `A3` / `A5` / `A8` | `T2` | `R2` / `R7` / 极简 `R8` | `B2` / `B5` / `B3` |
| **M3 美学拆解视觉** | 三色发流蓝图、双轴标尺、分屏拉帘 | `A2` / `A7` / `A5` | `T3` | `R2` / `R3` / 克制 `R6` / `R8` | `B8` / `B4` / `B5` |
| **M4 匠人质感微纪录** | 隐形运镜、动作匹配切、J/L-Cut | `A5` / `A6` / `A7` | `T2`/`T3` | 轻度 `R7` / 极简 `R6` / `R8` | `B7` / `B4` / `B5` |
| **M5 潮流拼贴混合媒介** | 两拍黑框、撕纸抠图、2.5D 视差 | `A8` / `A1` / `A4` | `T1`/`T4` | `R5` / `R2` / `R6` / `R8` | `B1` / `B3` / `B4` / `B6` |

> 上表为跨轨高频组合速查，**严禁当作死绑定模板**；必须依据 Stage 2 冻结的 `CreativeBrief` 与 5 维旋钮正交混搭（如高端店用 `A2 × M2+M3 × B5`，快剪店用 `A4+A6 × M3轻 × B7`）。

#### Track C · BGM 声场、拟音与混音规范 [辅]（读取 [references/bgm-audio-spec.md](references/bgm-audio-spec.md)）

1. **落地锁定曲风与心理提前同步**：按 Stage 2 锁定的 `BgmSpec`（`B1–B8` 主推 + 非同类备选，优先 `90 / 100 / 120 / 150 BPM` 实现 30fps 整数帧对齐）借 `studio_audio_markers` 获取真实瞬态；落实「干湿二分编曲」、揭示前 `0.20–0.64s`（长片 `1.0–2.2s`）听觉压缩空拍、零口播音乐绽放窗，以及视觉硬切领先瞬态峰值 **`0–2 帧`（`-66ms` 至 `0ms`）**。
2. **人声防撞、Foley 与本地素材链**：严守**「开口即纯乐，闭嘴才放歌」**，口播段纯器乐配 `-18` 至 `-24 dB` 无抽吸闪避（Attack `80ms` / Hold 至少 `400ms` / Release `350ms`）与 `1–3.5 kHz` 动态雕刻（高潮零口播回 `0 dB`，可用 `carve.mjs` 实测）。理发 7 类真实 Foley（剪刀/推剪/水雾/吹风/梳齿/围布/水流）优先从原片 `ffmpeg` 裁剪加 `120Hz` 高通，次选 `cut_app` `library_search`/`library_import_to_project` 或 `media-use` `audio.mjs` 拉取 CC0/CC BY 并保留 `assets/sfx/CREDITS.md`。
3. **Cut 混音合约与响度硬标**：显式闭合 `<hf-audio-group>`（`voiceover`/`music`/`sfx`）、唯一 `<audio id>`、无 `crossorigin`、`<video>` 显式 `muted` 或 `data-has-audio="true"`、`data-automation` 含 `"version":1` 且 `data-volume="1"`；交付锁死 **`-14.0 LUFS`（容差 `-15.5` 至 `-13.0`）**、真峰值不高于 **`-1.0 dBTP`** 与 Mono 单声道兼容。

### Stage 4 — Cut Studio 工程落地与视听闭环验收

源码落盘后严禁盲交付，必须走完实时 `cut_studio` WebMCP 验收闭环：

1. **状态与节拍探查**：调用 `studio_look` 检查合成句柄与时长；调用 `studio_audio_markers` 与 `studio_timeline_markers` 对齐音乐拍点、`transcript.json` 句界与 `Beat B1–B7` 标记。
2. **5 节点批量抽帧审片**：调用 `studio_frames`（传入多时间戳 `times` 自动生成审片拼图）或 `studio_contact_sheet` 逐项核对下表 5 处关键帧：

| 必检节点 | 采样时间戳 | 核心验收标准（任一异常须当场修完复拍） |
| :--- | :--- | :--- |
| **1. Hook 首帧** | `0.00`、`0.45s` | 零黑屏/白屏；主标或核心视觉清晰；中段闪白/贴纸无提前泄漏 |
| **2. 转场中帧** | `cut ± 0.033s`、`cut` | 故障余震/甩镜/拉帘精准压拍；无黑边；浅色发无白闪过曝 |
| **3. 诊断峰值帧** | `diagPeak`（描边后 `0.15s`） | SVG 发流线与骨相标尺对齐真实轮廓；放大镜与色卡不遮双眼 |
| **4. 高潮清屏帧** | `drop + 0.12s`、`+0.55s` | 发丝锐利稳定、发色真实保真；底部 L6 字幕 100% 隐藏让位 |
| **5. CTA 收口帧** | `duration - 1.50s`、`-0.05s` | 门店/POI/价签静止清晰，底边 `y` 不超过 `1248px`、右界不撞互动栏 |

3. **精准定位与修改**：用 `studio_inspect` 查 `box`、样式与动画状态；结构或时间轴参数直接编辑 `index.html` / `compositions/*.html` 源文件，局部样式、位姿或文案可用 `studio_set_style` / `studio_transform` / `studio_set_text` 实时微调，改后复跑 `studio_frames` 确认像素生效。
4. **量化终审与听感交接**：
   - `studio_diagnose({ checkDeterminism: true })`：确认零 `@cut/lint` 错误、零 `\u0378` 豆腐块、零确定性漂移；
   - `studio_layout_snapshot`：于钩子、诊断、高潮与 CTA 处确认零 `out_of_canvas` / `text_clipped` / `low_contrast`；
   - `studio_render_preview`：核验 `audioLoudness.integratedLufs`（`-15.5` 至 `-13.0 LUFS`）、`truePeakDbfs`（不高于 `-1.0 dBTP`）及 `anomalies.hasAnomalies: false`，并可用 `studio_playback` 循环高潮窗辅助人工确认主观情绪贴合度。

---

## 渐进披露参考索引（References）

| 参考文档 | 核心覆盖范围 | 何时加载 |
| :--- | :--- | :--- |
| [references/creative-brief-decoupling.md](references/creative-brief-decoupling.md) | 物理隔离协议、四维正交图谱、`CreativeBrief` YAML、双方案发散与发版前五问 | **Stage 1–2 必读**（打开任何配方与曲风前） |
| [references/script-framework.md](references/script-framework.md) | `L1–L7` 叙事力学、`A1–A8` 原型、`H1–H8` 钩子、诊断转译词典、三通道 `transcript.json` | **Stage 2 矩阵速查 & Stage 3 Track A 深制作** |
| [references/animation-direction-and-packaging.md](references/animation-direction-and-packaging.md) | 画面让位铁律、`M1–M5`、5 维旋钮、`P-01–P-10` 原语、9:16 禁飞区、`L1–L7` 图层、`T1–T4` 与 `frame.md` | **Stage 2 矩阵速查 & Stage 3 Track B [主] 布局包装** |
| [references/animation-gsap-recipes.md](references/animation-gsap-recipes.md) | 确定性 `1080×1920` 骨架、`R1–R8` GSAP 配方（3 档强度）、65 项实盘 Registry ID 与验收模板 | **仅 Stage 3 Track B [主] & Stage 4 编码验收**（Stage 2 勿读） |
| [references/bgm-audio-spec.md](references/bgm-audio-spec.md) | 6 条声画同步律、`B1–B8` 曲风与 BPM 帧表、Foley/SFX 词典、`-14 LUFS` 混音与 `<hf-audio-group>` | **Stage 2 矩阵速查 & Stage 3 Track C [辅] 混音落地** |

---

## 硬性护栏与反定式底线清单

- **发色绝对保真红线**：凡展示染发/漂染/挑染，严禁偏色 LUT、随意 CSS 滤镜及超过 2 帧的全屏白闪；仅允许 `@cut/core` `data-color-grading` 保真校正与无过曝揭示（`glitchAftershock` / `actionFocus`）。
- **发型禁飞与强制清屏**：所有文案、标注、贴纸与价签严禁遮挡 5 大发型禁飞区或碰撞抖音 POI/右侧互动栏；成品揭示前硬清底字幕，留足零口播纯赏味窗。
- **确定性渲染零容忍**：严禁 `tl.play()`、`gsap.ticker.add()`、`requestAnimationFrame`、`Date.now()`、裸 `Math.random()`、`repeat: -1`、无限 CSS `@keyframes` 或对 `.clip` 自身做显隐补间。
- **反定式思维与合规红线**：严禁未解耦直套「男发爆改 + Phonk + 综艺花字」；严禁开放命题只推单套或伪反差方案；严禁无素材硬编实拍；严禁口播段叠中文/抢频歌词轨；严禁极限/医疗违禁词与小红书站外导流。
- **Cut 原生离线优先**：全部资产本地落盘 `assets/`，优先复用 `/mnt/data/home/junzhi/cut/registry`、`cut_app` 全局库与 `media-use` 本地工具；**零外部 SaaS 登录门禁、零侵权流行歌、零失效外部 CLI**。
- **诚实听感复核边界**：响度（LUFS/dBTP）、频段雕刻与拍点精度由 Cut Studio / FFmpeg 量化验证，最终主观音乐情绪与节奏贴合度须引导用户通过 `studio_playback` 回放复核。
