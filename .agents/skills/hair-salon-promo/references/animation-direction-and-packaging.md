# 理发行业宣传短视频：动画导演决策、动效原语与视觉包装指南

> **模块定位**：Cut Studio `hair-salon-promo` 技能的**动画导演决策与视觉包装规范（Animation Direction & Packaging Pillar）**，面向 9:16 竖屏（`1080×1920`、`30fps`）理发行业全品类宣传短视频。  
> **上下游协作**：上游承接 [references/creative-brief-decoupling.md](creative-brief-decoupling.md) 解耦出的 `CreativeBrief` 与 [references/script-framework.md](script-framework.md) 输出的脚本原型（`A1–A8`）及 `transcript.json`；本规范冻结 `MotionDirectionSpec`、安全区构图、Z-Index 堆栈、排版体系（`T1–T4`）与 `frame.md` 品牌令牌桥后，交由 [references/animation-gsap-recipes.md](animation-gsap-recipes.md) 落地 `R1–R8` GSAP/Registry 工程代码，并与 [references/bgm-audio-spec.md](bgm-audio-spec.md) 的 `B1–B8` 节拍及音效锚点精确对齐。

---

## 一、动画导演总原则与「画面让位给发型」铁律

> **最高创作铁律（The Hair-First Law）**：**一切动效都是发型的配角。**任何导致发色失真、轮廓被遮、层次发糊、前后参照丢失或观众视线被文字抢走的动效，无论技术多炫酷，均判定为不合格废片。

### 1.1 八大理发行业专属避坑铁律

1. **发色绝对保真与零全屏闪白（True-to-Life Hair Color）**：
   - 染发/漂染/质感黑茶镜头**严禁**套用重度橙青 LUT、偏黄复古滤镜或随意 CSS `saturate`/`sepia`，避免冷茶棕变枯草黄、雾灰变脏灰引发到店色差纠纷；仅使用 `@cut/core` 保真级校正（`Natural Portrait` / `Product Polish` 级别，微调曝光与暗部层次，绝不改变色相 Hue）。
   - 浅金、粉棕、灰紫等浅色发系在成品揭示时**禁用超过 2 帧的全屏纯白爆闪**（烧毁发丝高光与层次细节），改用两段式微故障余震或动作匹配失焦转锐（详见第三节）。iPhone HDR 实拍含过渡模糊时按 `--sdr` 路径核验防高光死白。
2. **剪裁线条与渐变过渡零模糊（Zero Blur on Fade & Layers）**：
   - 展示男士皮肤渐变（Skin Fade）、寸头轮廓、高层次羽毛剪或精准齐边时，画面必须 100% 稳定锐利，**严禁**整镜挂持续晃镜或重度动态模糊。
   - 冲击微震动仅允许用于 `Hard Beat-Drop` 切入瞬间的 **前 `0.12–0.16s`（4–5 帧 @30fps）**，振幅严控在 `6–10px` 以内并快速衰减归零。
3. **前后对比锁死头肩空间锚点（Head-Shoulder Spatial Anchor）**：
   - Before 切 After 瞬间，改造前后头部位置与景别比例重合误差控制在 **10% 以内**，让观众 0.1 秒看清蜕变；严禁 0.8s 旋转万花筒或碎片炸裂等清空视觉残像的花哨全屏转场。
   - 揭晓后前 `1.2s` 内，严禁任何贴纸、弹窗或光斑掠过颅顶、刘海、颧骨与下颌发尾。
4. **剪辑与缓动服从真实发丝物理惯性（Match Hair Swing Inertia）**：
   - 长卷发甩头、自然垂落、吹风弹卷具有 **`0.9–1.6s`** 完整物理惯性，必须保留“起势 → 最高飘逸点 → 落回定型 + `0.25–0.35s` 余韵”，严禁被机械卡点在半途腰斩。无口播光泽特写可用 `data-playback-rate` 放慢至 `0.70–0.85` 放大弹性（带人声口播严格锁在 `0.85–1.15` 内）。
   - 短促物理动作（剪刀合拢、喷雾水花、推剪收边）配 `0.25–0.50s` 利落节拍。
5. **强制高潮清屏窗口（Mandatory Clean Reveal Window）**：
   - 成品揭晓前 **`0.2–1.8s`** 主动撤出全部底部口播字幕、诊断线与装饰贴纸，揭晓后至少留足 **`2.0–4.5s`（45–60s 长片可延展至 `7.8–10.0s`）** 100% 纯净无底字幕赏鉴期；团购价格卡与 POI 指引统一延后至高潮赏味结束后（末 `2.5–4.0s`）入场。
6. **9:16 竖屏合理对比构图与平台 UI 避让（Smart Vertical Split）**：
   - 9:16 竖屏做前后对比，**首选同机位整屏拉帘（`Curtain Wipe`）**，**次选上下分屏**（上 Before 42% / 下 After 58%，给成品更大视觉权重）；仅局部发质或半脸对比才用左右拼接，杜绝 50/50 窄条压扁头型。所有核心信息严格遵守第四节跨平台安全区。
7. **零廉价 AI 循环漂浮感（Zero Generated Slop Motion）**：
   - **标题落位即绝对静止**，把运动留给镜头、发丝主体或下一个错峰元素；严禁全片统一套用 `power2.out 0.5s` 滑动淡入、文字持续漂浮或团购券高频闪烁。同一支视频区分进场、退场与运镜三类缓动，退场比进场快 40–50%，全片转场收敛在 2–4 种。
8. **Cut Studio 确定性渲染契约（Deterministic Timeline Rule）**：
   - 全部动效由注册至 `window.__timelines["<composition-id>"]` 的单一暂停 GSAP 时间轴驱动，严禁 CSS `@keyframes` 无限循环、`Math.random()` 或 `Date.now()`；推镜与裁切一律作用于 `.clip` 内部 wrapper，绝不直接对 `.clip` 做 `visibility`/`autoAlpha` 动画，也不直接对 timed `<video>` 写冲突 CSS `transform`。

### 1.2 「画面让位给发型」发布前 6 项硬核自检表

| 检查项 | 合格通过标准（Pass Gate） | 未通过时的直接改法 |
| :--- | :--- | :--- |
| **1. 发色保真度** | 成品发色色相与原片一致，无偏黄、发灰或高光死白 | 撤掉色偏 LUT/滤镜，改回 `Natural Portrait` 级曝光与暗部微调 |
| **2. 发型绝对净空** | 颅顶、刘海、颧骨下颌线与发尾全程不被字幕/贴纸/UI 遮挡 | 文本移入 C 槽或外延 SVG 引线至 B 槽安全外侧 |
| **3. 高潮清屏窗口** | 成品揭晓后至少保留 `2.0s`（按片长伸缩）无底字幕纯净赏鉴期 | L6 字幕提前 `0.2–0.4s` 硬清场，CTA 顺延至最后 `2.5–4.0s` |
| **4. 物理线条锐利度** | 渐变过渡、层次线与卷度展示帧全程稳定无晃动、无重度模糊 | 微震截断在切入前 4 帧内（不超过 `0.16s`），展示段清零 shake/blur |
| **5. 发丝动态完整度** | 甩头、拨发、吹风动作完整落定，未在半途被卡点生硬腰斩 | 切点顺延至落回后 `+0.25s`，无口播段按需微慢放至 `0.75–0.82` |
| **6. 静音可懂度** | 关掉声音仅凭画面、动效节奏与精简短标即可看懂“改了什么、好在哪” | 补强 1 处 Before/After 视觉锚点或精炼 6–8 字高对比短标 |

---

## 二、5 大开放式动画风格谱系（M1–M5）与 5 维正交动效旋钮

彻底杜绝“无论何种门店一律套用重低音爆改卡点”的定式坍塌：基于 `CreativeBrief` 先选基底风格谱系（`M1–M5`），再独立拨动 **5 维正交动效旋钮（Motion Dials）**，并用**双方案强制发散协议**打破单一路径依赖。

### 2.1 五大动画风格谱系全景映射表

| 谱系 | 风格名称 | 视觉隐喻 | 主体 / 高潮 ASL | 核心转场与揭示语法 | 主导 GSAP 缓动族 | 联动原型 `A1–A8` | 联动排版 `T1–T4` | 推荐配方 `R1–R8` | 联动曲风 `B1–B8` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **M1** | **高能卡点潮酷风**<br>High-Octane Beat-Cut | 重击鼓点 + 街拍定格快门 | `0.7–1.3s` / **`0.4–1.2s`** | 冲击推镜、护高光余震故障、甩镜、抠图弹出 | `expo.out` / `power4.out`；退场 `power3.in` | `A1` / `A4` / `A8` | `T1`（轻熟降 `T2`） | `R1`+`R4`+`R5`+`R6`+`R8` | `B1` / `B3` / `B6` |
| **M2** | **杂志高定光影风**<br>Editorial Gloss | 画廊策展 + 时尚大刊翻页 | `2.0–3.5s` / **`1.8–3.5s`** | 极缓微推、画册拉帘、动作失焦转锐、大留白显字 | `quint.out` / `power2.inOut`（零回弹） | `A3` / `A5` / `A8` | `T2` | `R2`+`R7`+极简 `R8` | `B2` / `B5` / `B3` |
| **M3** | **美学拆解数据视觉风**<br>Diagnostic HUD | 骨相测绘 + 私人造型师画板 | `2.2–4.0s` / **`1.8–2.8s`** | 定格几何测绘、三色矢量发流、双轴标尺、拉帘/分屏 | `power3.out` / `expo.out`；扫描 `none` | `A2` / `A7` / `A5` | `T3` | `R2`+`R3`+克制 `R6`+`R8` | `B8` / `B4` / `B5` |
| **M4** | **匠人质感微纪录风**<br>Tactile Craft & Doc | 胶片手艺纪录 + 触觉实拍 | `2.0–4.5s` / **`2.5–4.5s`** | 动作匹配硬切、克制短叠化、微距呼吸推、J/L-Cut | `sine.inOut` / `power1.inOut`（极度隐形） | `A5` / `A6` / `A7` | `T2` / 极简 `T3` | 轻度 `R7`+极简 `R6`+`R8` | `B7` / `B4` / `B5` |
| **M5** | **潮流拼贴/混合媒介风**<br>Mixed-Media Collage | 手工潮牌剪报 + 抽帧定格 | `1.2–2.0s` / **`0.35–0.85s`** | 两拍黑框缩屏、撕纸遮罩、2.5D 抠图视差、6–12fps 饰物 | `steps(4–6)` + `expo.out` + `back.out(1.3)` | `A8` / `A1` / `A4` | `T1` / 潮流化 `T4` | `R5`+`R2`+`R6`+`R8` | `B1` / `B3` / `B4` / `B6` |

### 2.2 五大风格导演手册精要

- **M1 高能卡点潮酷风**
  - **节奏与揭示**：揭示前必留 **`0.20–0.40s`** 蓄力空拍（微暗压 35% 或急推收口）；高潮多角度速切但**正面主视角保底至少 `1.2s`**；节拍点按索引求值防漂移（见 [references/animation-gsap-recipes.md](animation-gsap-recipes.md)）。
  - **核心语汇与曲线**：冲击推镜出镜末 `0.16–0.22s` 加速 `scale 1.0→1.12`（`power3.in`），入镜 `1.10→1.0` 刹停（`0.28–0.38s expo.out`）；支持护高光微闪切（峰值透明度 `0.60–0.75`）或两段式故障余震；退场比进场快 40–50%。
  - **适配 / 禁用**：最佳适配男士爆改、渐变/狼尾、潮色染发、抖音破圈；**禁用**于头皮 SPA、熟龄柔美微卷、极简日系静奢店。
- **M2 杂志高定光影风**
  - **节奏与揭示**：30s 成片仅用 7–11 精选镜头；主镜头与高潮留足 `1.8–3.5s` 让头发自然垂坠与光泽说话。
  - **核心语汇与曲线**：内层 wrapper 跨 2.5–3.5s 极缓推镜（`scale 1.0→1.045`，`power2.inOut`）；画册拉帘 `0.75–1.10s quint.out`；单帧图文不超过 12%，严格执行**四零禁令（零 `elastic`、零 `bounce`、零抖动、零闪白）**。
  - **适配 / 禁用**：最佳适配高定设计师沙龙、女性氛围感烫染、小红书收藏级 Lookbook；**禁用**于强叫卖低价快剪团购、光线惨白杂乱的裸画质动态实拍。**手机静态照救场例外（`stills_only` 兼容）**：面对高端头皮养发馆或仅有手机前后照的门店，可用**极简画廊留白哑光框（Matte Gallery Frame）+ 轻柔暗角聚光 + 保真曝光微调**隔离杂乱边缘，使 `M2` 稳健承接 `M3 vs M2` 双方案发散而绝不死锁。
- **M3 美学拆解数据视觉风**
  - **节奏与揭示**：诊断段定格清晰正/侧脸 `1.6–2.8s`（底片压暗 15–35% 突出测绘线，成品即刻 100% 复原色彩），阅读停留保底遵循 `0.5s + 0.3s × 字数`。
  - **核心语汇与曲线**：2–3px 矢量线沿真实骨相绘出（`0.35–0.55s power3.out`），标签外延至人脸外侧安全区；对比扫描用 `power2.inOut` 或 `none`，严禁弹性回弹破坏专家权威。
  - **适配 / 禁用**：最佳适配脸型/颅顶诊断、发际线补救、发质头皮修复、专家 IP；**禁用**于构图歪斜导致比例线对不准头骨的伪对比。
- **M4 匠人质感微纪录风**
  - **节奏与揭示**：90% 以上时长无图形遮挡，单镜工艺特写可保留 `2.5–4.5s`，靠剪刀合拢、推剪走线等真实动作起落自然切镜。
  - **核心语汇与曲线**：时间压缩仅用 `0.35–0.55s` 柔和叠化，特写加 `scale 1.0→1.06`（`sine.inOut`）微距呼吸，下一镜真实理发拟音提前 `0.25–0.45s` 做 J-Cut 声画缝合；严禁贴纸、闪白、甩镜与 HUD 框。
  - **适配 / 禁用**：最佳适配主理人 IP、ASMR 洗护与精剪实录、美式复古 Barbershop；**禁用**于画质糊暗抖动或零实拍动态的纯照片项目。
- **M5 潮流拼贴/混合媒介风**
  - **节奏与揭示**：实拍/主图 `1.2–2.0s` 与 `0.35–0.85s` 拍立得/卡片拼贴连切形成呼吸反差；实拍头发保 30fps 丝滑，纸艺/贴纸用 `steps(3–5)` 模拟 6–12fps 确定性抽帧（零 `Math.random()`）。
  - **核心语汇与曲线**：撕纸 SVG 遮罩 + 人物白边抠图 + `scale 1.25→1.0` 倾斜标签盖章（肩侧安全区）；抽帧手绘饰物在 `0.35–0.65s` 内干净收手，防劣质闪烁 GIF。
  - **适配 / 禁用**：最佳适配年轻潮染、多款发色图鉴、**纯照片或稀疏碎片素材的王牌破局语法**；**禁用**于严肃脱发医学科普、老钱极简高定形象片。

### 2.3 五维正交动效旋钮（Motion Dials）与纯照片 2.5D 兜底法

解耦 `CreativeBrief` 后独立拨动以下 5 维旋钮，让动效按需正交组合：

| 旋钮 | 可选档位与核心参数 | 典型决策触发条件 |
| :--- | :--- | :--- |
| **1. `cut_energy`**<br>剪辑能量 | `Calm`（主体 `2.2–4.0s` / 高潮 `1.8s+`，6–11 镜/30s）<br>`Moderate`（主体 `1.2–2.2s` / 高潮 `0.9–1.5s`，12–20 镜）<br>`High-Octane`（主体 `0.7–1.3s` / 高潮 `0.4–1.2s`，主视角保底 `1.2s+`） | 高定烫染/SPA/匠人选 `Calm`；诊断/团购选 `Moderate`；爆改/潮色混剪选 `High-Octane` |
| **2. `graphic_density`**<br>图文密度 | `Bare`（单帧图文不超过 8%，高潮 100% 清屏）<br>`Selective Callouts`（10–18%，1–2 组精准标注，高潮前清屏）<br>`Rich Layered`（18–28%，硬顶 30%，贴纸退居头肩外侧） | 优质实拍大片选 `Bare`；诊断/团购选 `Selective Callouts`；拼贴/纯照片驱动选 `Rich Layered` |
| **3. `reveal_mechanic`**<br>成果揭示机制 | `Hard Beat-Drop`（0.25s 蓄力 + 0.35s 落地）· `Curtain Wipe`（0.65–1.0s 拉帘扫出）· `Slow Unveil`（动作拨发/柔焦转锐 + 慢推 `2.0–3.5s`）· `Multi-Angle Flash`（主镜 `1.2s+` 接 3 辅镜 `0.5–0.7s`）· `Split-Compare`（上下 42/58 同框对比 `2.0–2.8s`） | 反差爆改用 Drop/Flash；染发白发遮盖用 Wipe；长发质感用 Slow Unveil；骨相/修复对比用 Split-Compare |
| **4. `easing_character`**<br>物理缓动性格 | `Snappy Expo`（`expo.out`/`power4.out` 0.25–0.42s）· `Elastic Pop`（贴纸 `back.out(1.25–1.55)`，严禁弹跳透明度）· `Editorial Quint`（`quint.out` 0.65–1.05s 零回弹）· `Linear Mechanical`（标尺/扫描 `none`，拼贴 `steps(4–6)`） | 杜绝全片统一 `power2.out 0.5s`；退场比进场快 40–50% |
| **5. `footage_fallback_mode`**<br>素材实况兜底 | `Heavy Footage`（可用清晰实拍 6 段以上：动效做减法）<br>`Sparse Clips`（1–3 段实拍或口播+静图：一镜拆全景+`1.3×`特写+无声 `0.72×` 慢放，痛点插定格测绘）<br>`Photo-Only Ken Burns + Cutout Choreography`（仅 2–8 张照片：见下方四步 2.5D 立体法） | 动手前先用 `studio_media_info` 体检锁定此旋钮，绝不给纯照片硬套 M4 微纪录 |

> **纯照片兜底（`Photo-Only`）四步消灭 PPT 感**：① **人像照分层 / 非人像微距回退**——半身/正侧脸人像优先用本地 ONNX 分割（`npx hyperframes remove-background portrait.jpg -o cutout.png`，基于 `u2net_human_seg.onnx`）分离前景/背景做 2.5D 视差（前景 `scale 1.0→1.035`，背景 `scale 1.0→1.09` + 微量反向位移）；若为**头顶发缝俯拍、毛囊/头皮微距镜等非人像照片**（ONNX 无法稳定分割人体轮廓），则**跳过抠像**，直接切入焦点锁定 Ken Burns + `R2` 拉帘/分屏对比 + `R3` `1.4×` 局部显微放大窗；② 焦点锁定 Ken Burns（单照 `1.6–2.4s`，缩放严控 `1.04–1.08` `power1.inOut`，缩放锚点精准锁在颅顶/刘海/发尾/发缝）；③ 高清成品照经内层 wrapper 裁出“发色高光局部 / 侧面层次轮廓 / 全貌定格”衍生 2–3 镜；④ 结合 M3 拉帘测绘、M2 画廊留白框或 M5 拍立得叠卡接力 + 6–10fps 轻手绘饰物赋能。

### 2.4 冻结 `MotionDirectionSpec` 契约与双方案强制发散协议

**写代码前必须冻结唯一 `MotionDirectionSpec` YAML**，防制作中途风格分裂：

```yaml
motion_direction_spec:
  base_grammar: M3                     # M1 | M2 | M3 | M4 | M5
  typography_system: T3                # T1 | T2 | T3 | T4
  dials:
    cut_energy: Moderate               # Calm | Moderate | High-Octane
    graphic_density: Selective Callouts # Bare | Selective Callouts | Rich Layered
    reveal_mechanic: Curtain Wipe      # Hard Beat-Drop | Curtain Wipe | Slow Unveil | Multi-Angle Flash | Split-Compare
    easing_character: Snappy Expo      # Snappy Expo | Elastic Pop | Editorial Quint | Linear Mechanical
    footage_fallback_mode: Sparse Clips # Heavy Footage | Sparse Clips | Photo-Only Ken Burns + Cutout Choreography
  pacing_targets:
    fps: 30
    hook_duration_sec: 2.5
    body_asl_sec: [1.4, 2.4]
    pre_reveal_breath_sec: 0.4
    climax_asl_sec: [1.1, 1.8]
    reveal_clean_window_sec: 3.0       # 揭晓后强制清屏让位给发型的时长
  primary_recipes: [R2, R3, R8]        # 对接 references/animation-gsap-recipes.md
  color_preservation_rule: strict      # 严禁改变染发色相
```

**双方案强制发散协议（2-Grammar Divergence Protocol）**：
- 面对任何开放式 Brief，**严禁未经发散直接默认生成 M1 爆改卡点风**。动笔前必须提出 **方案 A（高胜率主流解）** 与 **方案 B（差异化破圈解）**，且严格满足**防伪选项铁律**：① 两方案归属**不同基础谱系**（如 `M1 vs M3`、`M2 vs M4`、`M5 vs M3`）；② 5 维旋钮中**至少有 3 项处于不同档位**（`cut_energy`、`reveal_mechanic`、`graphic_density` 至少区分两项）。
- **单方案直通例外**：仅当用户已明确指定风格/旋钮，或明确要求按所供参考视频复刻节奏时（复刻仍需剥离非理发外壳并守第一节铁律），方可跳过双方案提案。

| 典型业务 Brief 场景 | 方案 A（高胜率主流解） | 方案 B（差异化破圈解） | 正交差异（至少 3 旋钮不同） |
| :--- | :--- | :--- | :--- |
| **社区男士潮流馆** · 抖音 68 元剪发团购（实拍充足） | **M1 高能卡点**：`High-Octane` + `Hard Beat-Drop` + `Snappy Expo` | **M3 美学拆解**：`Moderate` + `Split-Compare` + `Linear/Expo`（骨相修扁头） | 谱系 / 能量 / 揭示 / 曲线 |
| **高端女性烫染沙龙** · 小红书私信引流（精致无口播） | **M2 杂志高定**：`Calm` + `Bare` + `Slow Unveil` + `Editorial Quint` | **M4 匠人微纪录**：`Calm` + `Bare` + `Curtain Wipe` + 拟音实录工艺 | 谱系 / 揭示 / 曲线 / 声画比重 |
| **新开潮染工作室** · **仅 5 张手机静态照**（零视频） | **M5 潮流拼贴**：`Moderate` + `Rich Layered` + `Multi-Angle Flash` + `Photo-Only` | **M3 发色测评**：`Moderate` + `Selective Callouts` + `Curtain Wipe` + `Photo-Only` | 谱系 / 密度 / 揭示 / 曲线 |
| **头皮抗衰养发馆** · 视频号私域（30–50 岁高净值） | **M3 科学诊断**：`Calm` + `Selective Callouts` + `Split-Compare`（毛囊对比） | **M4 疗愈实录**：`Calm` + `Bare` + `Slow Unveil`（精油舒缓蓬松） | 谱系 / 密度 / 揭示 / 曲线 |

```markdown
<!-- 双方案发散提案标准输出骨架（限 12–18 行，供用户快速拍板） -->
基于需求与当前素材（[素材概况与 fallback 模式]），建议从以下 2 套正交动效方向中二选一：
- **方案 A · [主推方向]：[M? 风格名]**：`cut_energy=[档]` · `graphic_density=[档]` · `reveal=[手法]` · `easing=[曲线]` — [1 句高潮观感与适配优势]
- **方案 B · [破圈方向]：[M? 风格名]**：`cut_energy=[档]` · `graphic_density=[档]` · `reveal=[手法]` · `easing=[曲线]` — [1 句差异化记忆点与适用边界]
默认建议先按 **[A/B]** 推进；确认后立即冻结 `MotionDirectionSpec` 并生成 Cut Studio 工程。
```

---

## 三、跨品类与实战参考动效原语库（去模板固化版）

> **去固化方法论**：从高完播商业包装与理发实战样片中**只提炼纯运动力学与视听节拍内核，彻底剥离具体场景外壳**（绝不固化灰影棚、围裙、特定梗图或单一配色）。下列原语的 HTML/CSS/GSAP 确定性代码、三档强度旋钮与硬盘实测本地 Registry ID，请直接对接 [references/animation-gsap-recipes.md](animation-gsap-recipes.md)。

### 3.1 跨品类高杠杆动效迁移速查表（纯理发场景落地）

| 原语 ID | 动效技法与纯力学内核 | 理发行业精准落地场景 | 关键时序与缓动参数 | 适配风格 & 工程配方 | 禁用红线 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **P-01** | **两拍黑框缩屏章节转场**<br>画幅瞬压 78% 黑框蓄力 → 音浪爆发弹回全屏定格 | 多款发型 Lookbook 章节切换（`NO.1 / NO.2`）；剪 → 烫 → 染 → 吹四工序大跨度节点（Beat A 剪刀咔嚓/喷水雾，Beat B 顾客甩发急停） | Beat A `400–567ms` 0ms 硬切缩至 78% 居中框；Beat B `533–900ms` 硬切炸回全屏并单次甩发急停；`L7` 画框遮罩 | `M1` / `M5` / `A8`<br>→ 配方 **`R2`** | **禁用**于 `M2` 杂志高定、`M4` 匠人纪录与舒缓头皮 SPA |
| **P-02** | **原位实时 `1.4×` 圆形质感放大镜**<br>不切镜，原地展开细白圆环实时显微窗 | 染发高光与免漂通透度（内标 `冷茶透光` / `零毛躁`）；烫发发尾 C 弯回弹与气垫发根蓬松；头皮洁净度微距对比（柔美处理） | `clip-path: circle(0%→17%)` 展开 **`300–350ms`** **`expo.out`**，内部镜像视频同步播放 `scale(1.42)` + 1.5px 白环，词标延迟 `+120ms` 落位 | `M1–M5` 全谱系通用<br>→ 配方 **`R3`** | 严禁遮挡双眼五官；**严禁使用 `elastic`/`back` 弹跳展开** |
| **P-03** | **原位取色飞入跨镜色卡胶囊**<br>自受光发丝采样飞停角落，跨镜头持续驻留 | 染发/挑染/挂耳染种草王牌：镜头扫过吹干的新发色时圆点自受光发束亮起，飞入左上安全槽定格并展开色号（如 `6/71 雾感冷棕`），跨下 2–3 个特写镜仍驻留 | 飞行 **`270ms`** **`power3.out`**（对角位移 + `opacity 0.4→1` + `scale 0.8→1`），挂载全局 `L5` 脱离单镜生命周期 | `M2` / `M3` / `M5`（染发核心）<br>→ 配方 **`R3`** | 务必取真实发丝高光-中调均值色，严禁高饱和假色块误导预期 |
| **P-04** | **`L3.5` 人后景深双字拆分巨字**<br>巨字置于人物抠像之后，主体居字间中缝 | 爆改定格与多风格 Lookbook 高级标题：`高`[主体]`颅`、`显`[主体]`瘦`、`法`[主体]`式`、`轻`[主体]`盈`，兼具杂志冲击力且 100% 不遮挡颅顶与发梢 | 本地 ONNX 抠像置 `L4`，拆分巨字置 `L3.5`（`120–220ms` `power4.out`），人物头部遮挡字宽控制在 **30%–55%** | `M1` / `M2` / `M5`<br>→ 配方 **`R5`** | 仅用于背景干净且发丝抠像无毛刺锯齿镜头；杂乱背景禁用 |
| **P-05** | **双轴几何比例标尺 + 语义伸缩关键字**<br>红白双线量化比例差；核心字随重音物理形变 | 正脸成品上红线水平量 `颧骨宽`、白线量 `颅顶蓬松宽`，瞬间证明头包脸；讲“颅顶增高”时 `高`/`颅` 纵向拉长，讲“蓬松”时 `蓬` 横向舒展 | 标尺双向展开 **`150–200ms`** `power3.out`；伸缩字 **`550–800ms`** `power2.out`（`scaleY 1→1.85`，锚点 `50% 100%`） | `M3` / `M1` / `M5`<br>→ 配方 **`R3` / `R6`** | 标尺仅用于稳定正脸；伸缩字全片**限 1–2 次**，高定杂志风慎用 |
| **P-06** | **同背景双分身同框对比**<br>固定机位双态羽化合成，消除硬分屏割裂 | 一剪多造型展示（左“自然吹干日常态” vs 右“抓发泥约会造型态”）；同机位无缝 Before/After 对视，顶角极简 `BEFORE / AFTER` | 固定机位与曝光，右分身硬切或 `150ms` 羽化渐入，稳态停留 **`1.8–2.2s`** | `M2` / `M3` / `M5`<br>→ 配方 **`R2`** | 机位或白平衡差异大时退回 `Curtain Wipe` 拉帘，忌硬拼穿帮 |
| **P-07** | **跨切口锚定动效字**<br>顶层符号横跨硬切持续运动，缝合画面反差 | `变` 字或极简剪刀图标在剪发镜头尾端开始缩放旋转，跨越硬切口锁正于成品首帧安全区并展开完整词（如 `变身完成` / `高颅顶`） | 全程约 `950ms`（切前旋转放大 `475ms` + 切后定格补全 `475ms`），驻 `L5` 跨场景根时间轴 | `M1` / `M5`<br>→ 配方 **`R5` / `R6`** | 跨切图形必避成品首帧头发与五官，落位 `0.8s` 内干净撤场 |
| **P-08** | **虚线悬浮贴纸 & 三角错峰词/红杠反转**<br>手账抠图贴纸浮角落；三词环绕或斜杠划误区 | 避坑/透明化道具：左上角弹反面贴头皮发型贴纸 + 红叉，或进口染膏/吹风机虚线贴纸；0–3s 三场景环绕错峰词 + 红斜杠划除 `原价`/`显老` | 贴纸 2px 虚线 + `200ms back.out(1.3)`；三角词错峰 `0.45s`（共屏不超过 3 词）；红斜杠 `180ms power3.out` | `M1` / `M3` / `M5` / `T4`<br>→ 配方 **`R5` / `R6` / `R8`** | 高端日系极简店改用细线玻璃卡；划价严禁红黄高频闪烁 |
| **P-09** | **游戏化充能条 & 顶区手写无底字定格**<br>体验量化格数步进；初见撤底字留顶墙呼吸词 | 潮店吹干瞬间头顶外侧弹出 `蓬松度` 5 格抽帧充能条或 60 天掉色进度条；女性氛围烫染成品初见撤底字幕，顶墙（`y: 280–400`）柔现手写英文/宽距中文 | 充能条 `steps(5)` `0.6–0.9s`；顶区呼吸词 `opacity 0→1; y +10→0` `500ms power2.out` 驻留 `1.8s` | 充能条适 `M5`；顶区词适 `M2`/`A3`<br>→ 配方 **`R6` / `R7`** | 充能条/抽帧贴纸**严禁**用于熟龄轻奢与高定大片 |

### 3.2 理发诊断与无过曝揭示核心原语（`P-10` 系列）

1. **三色语义矢量发流蓝图（→ 配方 `R3`）**：
   - **底板保护**：锁定固定正脸/侧脸肖像，在 `L2` 施加 **20%–35% 轻暗角压暗**确保矢量线高对比（进入成品即刻恢复 100% 原始亮度与色准）。
   - **三色语义（支持随 `frame.md` 品牌色自适应，非强制红白）**：**警示红线**标痛点与禁区（眉尾厚重、压眉叉号、窄脸挤压箭、头顶禁堆高虚线）；**目标白线**顺发丝真实生长与流动方向逐笔绘制（发根顶起 → 发尾折回、耳上收紧、下颌修容虚线）；**黑/深色轮廓线**标外包络与散开锯齿形态。
   - **描边时序**：3–5px 路径单笔绘制 **`300–500ms`**（`pathLength="100"`，`power2.out`），笔触交错 `200–400ms`，每组诊断停 `1.5–2.5s` 整体清零进入下一解剖点。**高价值应用**：单机位定镜依靠每秒级矢量刷新可丝滑撑满 **15s 以上**，完美化解实拍素材稀缺门店的节奏瓶颈。
2. **成品无过曝双路揭示（→ 配方 `R1`）**：
   - **路线 A · 浅金/染发安全两段式故障余震揭示（适 `M1` / `M5`）**：同机位头肩对齐，总冲击窗 **`250ms`**（约 7.5 帧 @30fps）——首帧微糊切入 → 1 帧清晰顿点 → `83–100ms`（2–3 帧 `steps(2)`）横向微条纹与微震 → 100% 锐利定格。**绝对零全屏闪白**，既有炸裂反差又完整守护浅色高光。
   - **路线 B · 动作匹配转身+撩发失焦转锐揭示（适 `M2` / `M4` / 全谱系通用）**：蓄力转身（`~875ms`）+ 抬手触刘海（`~250ms`）→ 拨离瞬间动作匹配切入成品并做 **`250ms` `expo.out` 失焦收敛**（`blur(14px) scale(1.04) → blur(0) scale(1.0)`），叠加平光转窗格侧逆光，零特效廉价感。

### 3.3 倒钩脉冲节奏曲线与跨时长伸缩映射

实战拆解沉淀出三条去曲风绑定的声画节奏规律（需协同 [references/bgm-audio-spec.md](bgm-audio-spec.md) 的干湿编曲、揭示空拍与 `0–2 帧` 视觉提前量）：① **图形刷新率可替代切镜率**（多图快切流与长镜描边流双路并存，拒绝对 ASL 一刀切）；② **长蓄力方能短爆发**（揭示前必设急刹压缩窗与撤字幕真空）；③ **高潮初见靠克制 0ms 硬切 + 3:5 长短交替**（英雄肖像 `1.2–1.9s` 与局部发丝短镜 `0.7–0.9s` 呼吸交替，末镜拉长 `2.0–2.8s` + `350–500ms` 极简打字机落版 → `R8`）。

```text
切镜速率 (cuts/min)
 55 |                                           ╭──────╮  Act 4a 高潮爆发 (ASL 1.1–1.3s)
 45 |                                           │ 零字幕│  纯0ms硬切多角度赏味，47–51 切/分
 35 |                                           │ 清屏窗│╲       Act 4b 尾韵回落 (ASL 1.4–1.7s)
 25 |  ╭──────╮    ╭─────────╮ (方案A:多图快切) │       │ ╰──────╮ 末镜拉长至 2.0–2.8s
 15 |  │Act 1 │    │ASL ~2.0s│                  │       │        ╰───● 打字机/POI收口
  5 |──╯ 钩子 ╰────┴─────────┴──╮               │
  0 |           (方案B:长镜描边) ╰──────────────╯
    |           单镜+高频SVG蓝图  Act 3 蓄力急刹 (单镜缓展/黑框空拍, 末段撤字幕)
    +---------------------------------------------------------------------> 时间进度
       0%        15%          50%             65%      82%           100%
```

| 目标成片时长 | Act 1 钩子 | Act 2 诊断/工艺 | Act 3 揭示前蓄力窗 | Act 4a 纯净无字幕高潮窗 | Act 4b 尾韵 / CTA 落版 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **15s 极速爆改 / 团购** | `0–2.0s`（1–2 镜） | `2.0–6.6s`（2–3 镜或 1 镜+矢量） | `6.6–7.2s`（或顺延至 `8.4–9.0s`，`0.5–0.6s` 急刹，撤字幕） | **揭示落 `7.2–9.0s`（`48%–60%`）**，纯净高潮 **`2.5–4.0s`**（如 `7.2–11.5s`，3–4 镜，ASL `0.9–1.1s`，**全程零底字幕**） | 末 **`2.5–3.0s`**（如 `12.0–15.0s`，末镜 `2.0s+` + POI/价签） |
| **30s 标准宣传 / 种草** | `0–4.5s`（2–3 镜） | `4.5–15.5s`（多图切 `2.0s` 或单镜描边） | `15.5–18.0s`（转身/撩发 + 末 `0.8–1.2s` 撤字幕） | **揭示落 `17.5–20.5s`（`58%–68%`，对齐 `58%–70%`）**，高潮 `18.0–25.0s`（6–7 镜，ASL `1.1–1.3s`，**前 `4–6s` 零字幕**） | `25.0–30.0s`（末 2 镜放缓 + 发型公式卡/落版） |
| **45–60s 深度爆改 / IP** | `0–8.0s`（3–4 镜） | `8.0–28.0s`（完整诊断/对比/拼贴） | `28.0–36.0s`（360° 预展 + 末 `1.5s` 撤字幕） | **揭示落 `35.0–42.0s`（`58%–70%`）**，高潮 `36.0–48.0s`（9–11 镜，ASL `1.1–1.3s`，**前 `7–9s` 零字幕**） | `48.0–60.0s`（细节特写 + 诗意短句 + 末镜 `2.5s+`） |

> **反模板固化三条红线**：① **剥离外壳、只留力学**——绝不固化特定背景墙、围裙、梗图或固定配色，所有原语参数响应 `BrandKit` 与 `CreativeBrief`；② **双路并存、拒绝对 ASL 一刀切**——按素材量在“高频切镜流”与“单长镜+矢量描边流”间自由选择；③ **高潮清屏高于一切炫技**——装饰动效只服务于前中段“讲清与蓄势”，成品初见瞬间主动退居幕后。  
> **工程代码落地指针**：上述全部原语与节奏曲线在 Cut Studio 中的 `1080×1920` 确定性骨架、`beatTime()` 拍点网格、三档强度旋钮、`R1–R8` 复制即用配方、硬盘核验过的本地 Registry ID 与 WebMCP 五检点抽帧验收流，全部收敛在 [references/animation-gsap-recipes.md](animation-gsap-recipes.md)。

---

## 四、9:16 竖屏「发型绝对安全区」、7 层 Z-Index 堆栈与 4 套排版体系（T1–T4）

### 4.1 `1080×1920` 平台 UI 坐标图谱、4 大槽位与 5 大发型绝对禁飞区

```text
  x=0       x=108                          x=888      x=1080
y=0 +----------------------------------------------------+
    | [TOP UI 平台状态栏 / 搜索与Tab] y: 0~260 (多端288)  |
y=260 +-----+------------------------------+-------------+
    |       | A 槽: 顶部标题/品牌角标安全带 |  (右侧留白)  |
    |  左   |    x: 108~888, y: 260~380    |             |
y=380 +  安  +------------------------------+             |
    |  全   |  ★ 发型绝对禁飞区 (Hero Zone) ★             |
    |  边   |  ① 颅顶蓬松线: x 240~840, y 340~540         |
    |  距   |  ② 刘海发际线: x 280~800, y 480~680         |
    |  x<   |  ③ 颧骨下颌线: x 220~860, y 620~980         |
    |  108  |  ④ 发尾层次区: x 180~900, y 880~1140        |
    |       |  [B槽左: x 84~260]   [B槽右: x 780~888]     |
y=840 +     +--------------------------+-----------------+
    |       |  中下段右界收窄避互动栏    |  [RIGHT RAIL] |
    |       |  x <= 840 (多端 <= 780)  |  头像/点赞/    |
y=1120+     +--------------------------+  评论/收藏/    |
    |       | C 槽: 字幕/价格/CTA黄金带  |  转发/音乐盘  |
    |       |  x: 108~840, y: 1120~1248 |  x: 888~1080  |
y=1248+-----+--------------------------+-----------------+
    | [抖音团购/POI锚点高危带] y: 1248~1380 (禁放核心字)  |
y=1380+--------------------------------------------------+
    | [BOTTOM UI 账号/文案/评论/定位/Tab] y: 1380~1920   |
y=1920+--------------------------------------------------+
```

| 校验维度 / 平台区 | 精确像素边界（`1080×1920`） | 工程避坑硬规则 |
| :--- | :--- | :--- |
| **Cut Studio 80% 标题安全框** | `x: 108–972`，`y: 192–1728` | 所有主标题、诊断卡、字幕与价签必须落入此框（90% 动作框为 `x: 54–1026, y: 96–1824`） |
| **顶部状态栏与导航避让** | 抖音 `0–250` / 小红书 `0–220` / 视频号 `0–210` → 统一顶界 **`y` 不低于 `260`**（多端保守 `288`） | 超近镜头顶逼近 `y = 320` 时，A 槽仅放单侧迷你角标，绝不压顶 |
| **右侧互动操作栏避让** | 抖音 `x: 910–1080, y: 780–1620` / 小红书 `x: 930–1080, y: 920–1680` / 视频号 `x: 920–1080, y: 1020–1700` | 上半屏 `x` 不超过 `888`；中下屏（`y` 达到 `840` 及以下）右界收窄至 **`x` 不超过 `840`**（兼发 Reels/TikTok 时 `780`）；B 槽右底界卡死 `y` 小于 `820` |
| **底部文案与 POI/团购锚点（高危）** | 常规底部 `y: 1460–1920`；**抖音本地团购小黄车、小红书门店卡、视频号预约组件上探至 `y: 1300–1920`** | **凡挂载门店团购或 POI 锚点，C 槽字幕与价签下沿严格锁死在 `y` 不超过 `1248`**（距底至少 `672px`） |

> **两档 9:16 安全口径与小红书 `3:4` 回退**：① **9:16 口径对齐**——国内单/三端主发行采用实用底线 `x: 108–840, y: 260–1248`（`--safe-right-rail: 240px`），若同稿兼发 TikTok/Reels 则收紧为严格通用交集 `x: 120–780, y: 288–1248`（`--safe-right-rail: 300px`）；② **小红书 `3:4`（`1080×1440`）按比例回退**——严禁直接复用 9:16 的 `bottom: 672px` 偏移（否则字幕会顶到人脸正中！），统一改用比例安全边：`top` 10%（约 `144px`）、`bottom` 12%（约 `173px`，对应 `y` 不超过 `1267`）、`right` 12%（约 `130px`）、`left` 8%（约 `86px`），且诊断层 `viewBox` 同步切为 `"0 0 1080 1440"`。

- **5 大发型绝对禁飞区（Zero-Occlusion Hair Landmarks）**：除极细 `2px` 外延引线锚点外，禁任何大字、贴纸与价签遮挡：① **颅顶与发旋蓬松轮廓**（`x: 240–840, y: 340–540`）；② **发际线与刘海造型区**（`x: 280–800, y: 480–680`，说明卡距发丝外侧至少 `60px`）；③ **鬓角、颧骨与下颌线修饰廓形**（`x: 220–860, y: 620–980`）；④ **发尾层次、卷度与染发高光区**（`x: 180–900, y: 880–1180`）；⑤ **前后对比分屏中线**（左右中线 `x = 540 ± 30`、上下中线 `y = 960 ± 30`，`BEFORE / AFTER` 标签固定于各自半区安全外角）。

| 安全包装槽位 | 精确坐标范围（`1080×1920`） | 承载内容 | 动态让位规则 |
| :--- | :--- | :--- | :--- |
| **A 槽（顶部标题与品牌槽）** | `x: 108–888, y: 260–380` | 门店角标、章节标、开篇主标题、对比角标 | 仅在头顶留白充足（头顶位于 `y = 400` 线下方）时放主标题；特写头顶逼近 `y = 320` 时仅放单侧迷你角标 |
| **B 槽（左右侧诊断标注槽）** | 左 `x: 84–260, y: 480–980`；右 `x: 780–888, y: 480–820` | 脸型/发质 SVG 引线卡、骨相数据、染发色号 | 同屏最多 2–3 组标注；右侧槽底界严格卡死在 `y = 820`，绝不侵入点赞栏 |
| **C 槽（底部字幕与转化带）** | `x: 108–840, y: 1120–1248` | 口播字幕、轻量关键词卡、结尾团购价签 | 既在锁骨/下颌下方不挡脸，又在抖音 POI 锚点上方不打架；Reveal 高光段主动熄灯让位 |
| **D 槽（人物后景景深槽）** | `x: 108–972, y: 320–780`（`z-index: 35`） | 潮流/杂志大片“人前字后”巨幅主标题 | 配合 L4 抠图遮罩使用，控制人物头部遮挡标题宽度的 **30%–55%**（防漂浮与不可读） |

### 4.2 7 层 Z-Index 严格图层堆栈规范（含 `L3.5` 人后景深大字）

> **Cut Studio 契约**：`data-track-index` 仅控制 Studio 时间轴视觉轨道排布，**真实画面遮挡顺序完全由 CSS `z-index` 决定**。

| 层级 | `z-index` | Cut Studio 轨道语义 (`data-track-kind`) | 职责与理发防坑要求 |
| :--- | :--- | :--- | :--- |
| **L1** | `10` | `<video>` / `<img>` 原生媒体轨 | **基础实拍底片层**：定时属性挂在 `<video>` 本身；推镜/缩放由未定时外层 wrapper 驱动，不在 CSS 预写冲突 `transform` |
| **L2** | `20` | `graphics` | **调色与发丝光泽层**：优先 `@cut/core` 保真校正；诊断期 20–35% 轻暗角或扫光须设 `pointer-events: none`，染发禁用偏色 LUT |
| **L3** | `30` | `graphics` | **发型/脸型 SVG 诊断层**：`viewBox="0 0 1080 1920"` 三色发流蓝图、双轴比例尺与折线引注（`pathLength="100"` 描边） |
| **L3.5** | `35` | `graphics`（可选） | **人后景深大字层**：仅启用 L4 人物抠图时挂载，超大双字置头肩后方（头部遮挡 30%–55%），零遮挡发型轮廓 |
| **L4** | `40` | `<video>` / `<img>` 透明遮罩层 | **人物定格抠图/描边贴纸层**：透明 PNG/WebM 主体须标 `data-layout-allow-occlusion` 防误报 `text_occluded`；推镜震动时与 L1 共 wrapper |
| **L5** | `50` | `graphics` | **动态主标题与视觉组件层**：钩子大字、章节卡、1.4× 放大镜、跨镜色卡、升格金句大卡；落位静止，不与 L6 同义重叠 |
| **L6** | `60` | `captions`（全局唯一字幕宿主） | **口播对话字幕与轻弹幕层**：全部口播字幕收敛于单一 `data-track-kind="captions"` 子合成；`overflow: visible`；组末硬清场；顶区可选匀速轻弹幕 |
| **L7** | `70` | `graphics` | **品牌水印、转化 CTA 与全局画框层**：左上角门店 Logo（透明度 `0.78–0.88`）、两拍黑框遮幅、结尾团购/POI 收口卡 |

```html
<!-- 9:16 标准 7 层堆栈根合成骨架（完整脚本骨架见 references/animation-gsap-recipes.md） -->
<div id="root" data-composition-id="main" data-start="0" data-duration="30" data-width="1080" data-height="1920" data-fps="30">
  <video id="clip-reveal" class="clip" src="assets/reveal.mp4" muted playsinline data-start="18.0" data-duration="7.0" data-track-index="0" style="position:absolute;inset:0;width:1080px;height:1920px;object-fit:cover;z-index:10;"></video>
  <div id="grade-layer" class="clip" data-composition-id="grade-layer" data-composition-src="compositions/grade.html" data-start="0" data-duration="30" data-track-index="1" data-track-kind="graphics" style="z-index:20;"></div>
  <div id="diag-layer" class="clip" data-composition-id="diag-layer" data-composition-src="compositions/diagnostic-svg.html" data-start="4.5" data-duration="10.0" data-track-index="2" data-track-kind="graphics" style="z-index:30;"></div>
  <!-- L3.5 人后景深字（z-index:35）按需置于 L4 透明抠图（data-layout-allow-occlusion, z-index:40）下方 -->
  <div id="kinetic-titles" class="clip" data-composition-id="kinetic-titles" data-composition-src="compositions/titles.html" data-start="0" data-duration="30" data-track-index="4" data-track-kind="graphics" style="z-index:50;"></div>
  <div id="captions-track" class="clip" data-composition-id="captions-track" data-composition-src="compositions/captions.html" data-start="0" data-duration="30" data-track-index="5" data-track-kind="captions" style="z-index:60;"></div>
  <div id="brand-cta" class="clip" data-composition-id="brand-cta" data-composition-src="compositions/brand-cta.html" data-start="0" data-duration="30" data-track-index="6" data-track-kind="graphics" style="z-index:70;"></div>
</div>
```

### 4.3 四套差异化排版体系（`T1–T4`）与中文字体零豆腐块契约

- **中文字体零豆腐块（Zero-Tofu）契约**：Cut Studio 离线引擎原生内置 `@fontsource/noto-sans-sc` 与多款西文/等宽/衬线字族（`Archivo Black`、`Oswald`、`Playfair Display`、`Inter`、`Montserrat`、`Outfit`、`IBM Plex Mono`、`JetBrains Mono`）。凡使用非内置中文字体（`Noto Serif SC`、`Smiley Sans`、`Alibaba PuHuiTi 3.0` 等），**必须将 `.woff2`/`.ttf` 放入 `assets/fonts/` 或 `assets/brand-kit/` 并声明 `@font-face`**（严禁仅写 `local()`），且经 `studio_diagnose` 校验 Canvas `\u0378` 零豆腐块。

| 体系 | 定位与适配门店 | 核心字族（中 + 西/数） | 字号梯度（主标 / 字幕 / 辅标） | 标志性包装语法与 GSAP 性格 | 禁用红线 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **T1** | **潮流街区/爆改吸睛体**<br>男士爆改、潮色挑染、强反差破圈 | `Smiley Sans` / 粗黑 `Noto Sans SC` + `Archivo Black` / `Oswald` | 主标 `88–116px`（单行不超过 6 字）<br>字幕 `46–52px`；辅标 `36–48px` | 单屏仅 1 种高饱和点缀色（如 `#E6FF2A`/`#FF4D1C`）配斜切底条 `polygon(6% 0,100% 0,94% 100%,0 100%)` + 硬阴影；`scale 1.42→1` `0.20s back.out(1.6)` 冲击锁死，退场 `0.11s power3.in` | 禁用五彩廉价花字与厚霓虹模糊；禁用于静奢烫染与 SPA |
| **T2** | **高定设计师/杂志编辑风**<br>高端沙龙、女性氛围烫染、主理人 IP | `Noto Serif SC`（300–500）+ 超宽字距 `Inter` / `Playfair Display` | 主标 `64–82px`（字距 `0.10–0.16em`）<br>字幕 `36–42px`；装饰副标 `24–28px` | 1.5px 香槟/暖白发丝线 + 静奢色阶（`#F7F4EE`/`#171513`/`#C8AD82`）；图文占比不超过 12%；先细线 `scaleX 0→1`（`0.55s`），再 `clip-path` 遮罩浮现 `0.65s expo.out`，**零回弹** | 严禁弹性缩放、硬描边黑框；禁用于强叫卖低价快剪 |
| **T3** | **专业头皮/美学诊断科普风**<br>骨相诊断、修复科普、头皮养发馆 | `Noto Sans SC`（500/700）+ `JetBrains Mono`（`tabular-nums`） | 主标 `56–70px`；指标 `48–66px`<br>字幕 `40–46px`；标注 **`28–34px`** | 深灰通透磨砂卡 `rgba(14,18,26,0.78)` + 左 3px 语义条（痛点 `#F26457` / 达标 `#2DD4BF`）；四步序列化入场（锚点 `0.14s` → 引线描边 `0.30s` → 卡片横展 `0.24s` → 确定性数值插值 `0.32s`），同屏限 2–3 组 | 严禁小于 `28px` 蚂蚁字、白撞白浅玻璃卡与弹性回弹 |
| **T4** | **门店引流/本地团购高转化风**<br>新店开业、本地团购、连锁福利 | `Noto Sans SC`（700/800）+ `Montserrat` 800 价签数字 | 现价 **`88–112px`**（`¥` 为 52%）<br>套餐 `48–60px`；权益/指引 `30–38px` | C 槽（`y: 1060–1248`）三段式转化卡：顶层克制胶囊（不超过 6 字）+ 中层现价/划线原价 + 底层透明背书（`药水·总监亲剪·随时可退`）与左下角领券指引；上移 `0.30s power3.out` + 价格 `back.out(1.2)`，可选单程微扫光 1 次，结尾稳留 `2.5–3.5s` | **零赌场频闪铁律**：严禁循环霓虹闪烁、炸屏星芒与全片霸屏价签（主价签仅在成品稳定后末 3–4s 入场） |

### 4.4 字幕编舞规则（Caption Choreography）

1. **字数、断句与容器硬指标**：常规口播 **8–12 汉字/行**（高能钩子 5–8 字，科普上限 14 字），坚持 **1 行独占**（强因果对比临时 2 行总高不超过 `130px`）；删除句尾逗号句号、用微空格代停顿，严禁腰斩理发专词（如不可拆成 `八 / 字刘海`）。容器全宽绝对居中（`left: 0; right: 0; text-align: center`）且必须 **`overflow: visible`**（防裁掉强调放大与阴影）；用 `window.__hyperframes.fitTextFontSize(..., { maxWidth: 760 })` 校验，含 `1.15×` 强调词时将 `maxWidth` 预留为 `660px`。
2. **`transcript.json` 同步与硬清场法则**：通过 `studio_audio_markers` 读取 `transcript.json`，先校对错字/简繁并过滤尾段静音幻觉词，按字符权重（汉字 `1.0`、英数 `0.8`、停顿 `0.5`）线性切分 8–12 字字幕组。入场比音频起音**提前 `30–60ms`（1–2 帧 @30fps）**（片头 0.00s 开口则于 `0.08–0.15s` 入场防冷启动）；句间停顿达到 `150ms` 时做 `0.10–0.12s` 淡出，无缝衔接时组末必须硬清场，严禁父子双重 `opacity` 淡入造成闪烁：

```js
// L6 字幕组标准硬清场（挂载于 captions 子合成单一 paused timeline）
const leadIn = Math.max(0.08, start - 0.04); // 提前 40ms（约 1 帧）入场
tl.fromTo(groupEl, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.12, ease: "power3.out" }, leadIn);
tl.to(groupEl, { opacity: 0, duration: 0.10, ease: "power2.in" }, Math.max(leadIn + 0.12, end - 0.10));
tl.set(groupEl, { opacity: 0, visibility: "hidden" }, end); // 硬清场，杜绝残影重影
```

3. **三种关键词强调模式按体系切换**：
   - **模式 A（关键词动态高亮，适 T1/T3/T4 快语速 `4.5–5.5` 字/秒）**：每句仅强调 1–2 个高信息词（变 `var(--brand-accent)` + `scale 1.12` 或斜切底条），严禁全句 KTV 乱跳；
   - **模式 B（整句杂志词卡切换，适 T2 慢语速 `2.5–3.8` 字/秒）**：整行柔和淡入或遮罩切换，仅用静态色差或细下划线点题，零弹性缩放；
   - **模式 C（金句升格 L5 大卡，全体系 30s 限 2–3 次）**：核心结论/价签瞬间暂时清空 L6 小字幕，改由 L5 大字定格 `0.8–1.4s`，绝不大小同义双字重影。
4. **净屏熄字与亮度自适应衬底**：成品揭晓前 `0.2–0.4s` 强制清空 L6 字幕并留足净屏窗口（长片高潮期间仅可按需在 `y: 15–22%` 顶区飘 1 条极轻 `linear 3.3–3.8s` 跨镜弹幕）；剪刀/吹风等纯工艺停顿超过 `0.6s` 不硬塞旁白。底图亮度低于 60 直接用纯白字；亮度 `60–180` 用贴合字宽的柔暗衬底（`rgba(10,12,16,0.42)`，圆角 `10px`，严禁 1080px 通栏黑带）；白围布/逆光亮度超过 180 时 T1/T3/T4 切深底胶囊（`rgba(14,16,22,0.82)`）、T2 切深 Espresso 文字（`#171513`），死守 WCAG 正文对比度至少 `4.5:1`（大字至少 `3.0:1`）。

### 4.5 `frame.md` / `DESIGN.md`（`brandKitService.ts`）品牌视觉令牌桥

Cut Studio 通过根目录 `frame.md`（向下兼容 `DESIGN.md`）管理门店品牌包，未绑定时无缝回退至所选体系（`T1–T4`）默认令牌。编辑 `frame.md` 时**严禁删除或破坏文件末尾的 `cut-brand-kit-meta` 隐藏同步元注释**；Logo 使用相对路径 `assets/brand-kit/<file>`（禁前导 `/`）；自定义字体 `@font-face` 置于 `/* cut-brand-fonts-start */ ... /* cut-brand-fonts-end */` 标记之间。

| `frame.md` 原生令牌 | 理发包装语义 CSS 变量 | 绑定组件与未绑定降级 |
| :--- | :--- | :--- |
| `--accent` / `--brand-main` | `--brand-accent` / `--brand-primary` | T1 高光条、T3 正向指标、T4 胶囊与现价、L6 关键词；回退 `--tier-accent` |
| `--ground` / `--surface` | `--brand-ground` / `--brand-surface` | 结尾底板、分屏缝隙、诊断玻璃卡、价签底色；回退 `--tier-ground` / `--tier-surface` |
| `--ink` / `--muted` / `--brand-secondary` | `--brand-ink` / `--brand-muted` / `--brand-secondary-tone` | 主标/字幕/划线原价/英文副标/次级标签；回退 `--tier-ink` / `--tier-muted` |
| `--font-display` / `--font-body` / `--font-mono` | `--salon-font-display` / `--salon-font-body` / `--salon-font-mono` | 栈尾强制串联内置 `"Noto Sans SC"` 防中文豆腐块；等宽回退 `JetBrains Mono` |
| `Primary Logo` / `Motion.Pacing` | `data-var-src="brandLogo"` / `--brand-motion-scale` | L7 左上水印（高 `36–52px`）与结尾卡 Logo（高 `64–88px`），无图降级文字角标；官方 `brandKitService.ts` 规范枚举：`cinematic`（别名 `calm`，系数 `1.25`）/ `editorial`（别名 `balanced`，`1.0`）/ `snappy`（`0.78`）/ `playful`（`0.85`） |

```markdown
<!-- 门店 frame.md 最小合规结构示意（编辑时严禁删改末尾 cut-brand-kit-meta 隐藏注释） -->
# MIST HAIR 雾屿造型 — frame.md
## Color Tokens  <!-- Role: background(--ground) / surface(--surface) / text(--ink) / neutral(--muted) / accent(--accent) / main(--brand-main) -->
- `:root { --ground: #151311; --surface: #23201d; --ink: #f7f4ee; --muted: #bfb7ab; --accent: #c8ad82; }`
## Typography    <!-- Display Font / Body Font / Mono Font / Headline Weight / Letter Spacing -->
- Display: `"NotoSerifSC-Brand", "Playfair Display", serif`（`.woff2` 置 `assets/brand-kit/`）· Body: `"Noto Sans SC"`
## Logo & Motion
- **Primary Logo**: `assets/brand-kit/mist-logo-white.svg` · **Pacing**: `cinematic` · **Default Ease**: `expo.out`
## Brand Rules
- 字幕与卡片绝不遮挡模特颅顶、刘海与下颌线；染发成片严禁套用偏色滤镜。
```

```css
/* 生产级 CSS 令牌桥（写入 index.html 与各子合成 <style>） */
/* cut-brand-fonts-start */ /* frame.md 自定义字体 @font-face 注入位 */ /* cut-brand-fonts-end */
:root {
  --tier-ground: #0e121a; --tier-surface: rgba(14, 18, 26, 0.78);
  --tier-ink: #f8fafc; --tier-muted: #94a3b8; --tier-accent: #2dd4bf;
  --brand-ground: var(--ground, var(--tier-ground));
  --brand-surface: var(--surface, var(--tier-surface));
  --brand-ink: var(--ink, var(--tier-ink));
  --brand-muted: var(--muted, var(--tier-muted));
  --brand-accent: var(--accent, var(--tier-accent));
  --brand-primary: var(--brand-main, var(--brand-accent));
  --brand-secondary-tone: var(--brand-secondary, var(--brand-muted));
  --salon-font-display: var(--font-display, "Noto Sans SC", "Inter"), "Noto Sans SC", sans-serif;
  --salon-font-body: var(--font-body, "Noto Sans SC", "Inter"), "Noto Sans SC", sans-serif;
  --salon-font-mono: var(--font-mono, "JetBrains Mono", "IBM Plex Mono"), monospace;
  --safe-top: 260px; --safe-bottom-poi: 672px; --safe-left: 108px; --safe-right-rail: 240px;
}
.brand-watermark { position: absolute; top: calc(var(--safe-top) + 8px); left: var(--safe-left); max-width: 180px; height: 44px; object-fit: contain; opacity: 0.84; filter: drop-shadow(0 2px 8px rgba(0,0,0,0.42)); z-index: 70; }
.caption-stage { position: absolute; left: var(--safe-left); right: var(--safe-right-rail); bottom: var(--safe-bottom-poi); text-align: center; overflow: visible; z-index: 60; }
```

- **品牌色不抢发色与高对比自保护**：① 若门店 `--accent` 明度过低（深宝蓝/深墨绿），严禁直接作暗底文字高亮色，改用**白字实心胶囊背景**或 `color-mix(in srgb, var(--brand-accent) 35%, #ffffff)` 派生亮色；② 若仅提供深色 Logo 叠加在暗调沙龙画面上，置入轻量浅磨砂胶囊（`rgba(247,244,238,0.88)`，圆角 `999px`），严禁生硬贴白底矩形 JPG。
- **发版前包装 QA 闭环**：在钩子、诊断峰值、口播密句、Reveal 高潮与结尾团购卡 5 处时间戳调用 `studio_layout_snapshot`（核验零 `out_of_canvas`/`text_clipped`/`low_contrast`/`unexpected_multiline_wrap`，且挂 POI 视频满足 `box.y + box.height` 不超过 `1248`），配合 `studio_contact_sheet` 复核 5 大发型禁飞区无遮挡与 Reveal 净屏熄字，最后以 `studio_diagnose(checkDeterminism: true)` 确认中文零豆腐块与 `@cut/lint` 零错误。
