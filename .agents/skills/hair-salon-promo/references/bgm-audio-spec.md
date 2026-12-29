# 理发行业宣传短视频 BGM、音效与混音落地规范

> **定位与正交解耦边界**：本规范服务于 `hair-salon-promo` 技能的听觉设计与音频工程落地，严格承接已冻结的 `CreativeBrief`（见 [creative-brief-decoupling.md](creative-brief-decoupling.md)），并与脚本架构（[script-framework.md](script-framework.md)）、动效导演与 GSAP 配方（[animation-direction-and-packaging.md](animation-direction-and-packaging.md)、[animation-gsap-recipes.md](animation-gsap-recipes.md)）解耦协同。**严禁默认将所有理发视频锁死为单一的“重低音 Phonk 爆改卡点”。**

---

## 1. 声画同步底层律（去曲风绑定的实战规律）

以下六条定律抽象自高完播时尚与理发爆改视频的 10ms 频谱实测与逐帧切点反推，属于**曲风无关的声学与时序原理**，适用于从潮流男发到高端头皮 SPA 的全品类门店：

1. **干湿二分编曲律（编曲反差大于响度反差）**：高能听感起伏并非靠全程单曲推大音量，而是靠**段落编曲断层**。实战实测表明，铺垫口播段清空低频（`30–200 Hz` 压至 `-6.1` 至 `-1.6 dB`，仅留干声加微音效或单件乐器），进入成品揭示段瞬间释放全频律动（低频跃升 `+12` 至 `+32.8 dB`），即使总动态紧凑也能炸出极强情绪反差。温柔或高定风同理：铺垫仅留单件钢琴、指弹吉他或实录吹风 Foley，揭示再叠入弦乐与温暖贝斯。
2. **揭示前「听觉压缩闸门」（Pre-Reveal Breath & Trigger）**：成品变化前必须主动切断连续口播流，清空观众听觉惯性：
   - **15–20s 短片 / 多章节快切**：预留 **`0.20–0.64s` 真空静音空拍**（深度拉低至近乎无声，可仅置 1 声干脆剪刀咔嚓或扯围布声）；
   - **30–60s 叙事爆改片**：预留 **`1.0–2.2s` 零口播蓄力窗**，可配一句不超过 6 字的生活化口令（如“停一下 / 开始”）或转身甩头、拨发、转椅等物理动势，叠加 Riser 或倒放镲片推至爆点。
3. **成品揭示「零口播音乐绽放窗」（VO-Free Payoff Window）**：变身落点瞬间人声必须完全撤出，让 BGM 以满格主角音量接管屏幕（若需画面点缀仅叠轻质发感评语浮层，绝不张嘴抢声道）。按片长缩放：
   - **15s 短片**：`2.5–4.0s`；**30s 标准片**：`4.5–6.5s`；**45–60s+ 长片**：`7.5–9.5s`；
   - **多造型 Lookbook / 多章节对比片**：每套造型 Drop 至少留 **`1.4–2.0s`（1 整小节）** 纯音乐首小节绽放，再让旁白复入。
4. **心理声学提前律（视觉切点领先瞬态峰值）**：实战 10ms 精测显示 **82.4%（61/74）** 视觉切点落在音频瞬态峰值之前 `10–70ms`（强爆点误差仅 `7–17ms`）。在 Cut Studio **30fps（`33.3ms/帧`）** 下，关键切镜与硬冲击动效应落在音频瞬态起振点，或**比峰值提前 `0–2 帧`（`-66ms` 至 `0ms`）**；切镜晚于重拍超过 2 帧会产生明显“拖拍发粘感”。
5. **`2–4×` ASL 节奏压缩与 `3:5` 切分呼吸律**：铺垫段平均镜头时长（ASL）应设为揭示高潮段的 **`2–4 倍`**（前段越从容，高潮瞬切冲击力越强）。高潮切镜**拒绝等距节拍器式机械快切**，优先采用 **`3:5` 长短切分交替**（例如 120 BPM 下 1 小节 `2.0s` 拆成 `0.75s` 动势突袭加 `1.25s` 侧颜发色特写赏味），并每 4–6 镜穿插 1 处 `1.9–2.8s` 英雄停顿镜，保证发型轮廓与发丝光泽清晰可读。
6. **响度与母带红线纠偏**：部分爆款野路子视频采用 `-8.8 LUFS / +1.1 dBFS` 砖墙过载母带，在平台二次转码后极易产生毛刺破音；商业交付只吸收其“干湿编曲反差”，必须严格纠偏至 **`-14.0 LUFS` 且真峰值不高于 `-1.0 dBTP`**。

---

## 2. 8 大开放式 BGM 风格 × 门店定位 × 内容原型搭配矩阵（B1–B8）

### 2.1 全景搭配速查表

| 编号 | 风格谱系与核心纹理 | BPM 区间 | 铺垫 / 高潮 ASL | 适配门店定位 | 适配原型 (`A1–A8`) & 动效 (`M1–M5`) | 默认人声策略 | Do NOT Use 绝对红线 |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- | :--- |
| **B1** | **Phonk / Drift / Trap / Hyperpop** — 808 滑音、牛铃/失真主音、半速强 Drop | 130–160 *(半速 65–80)* | 1.2–2.0s / **0.35–0.85s** | 潮酷男发馆、街头漂染潮店、爆改工作室 | A1 极速爆改、A8 潮酷 Lookbook；M1 高能卡点、M5 潮流拼贴 | 口播期纯 Beat；Drop 可进短促喊声或 Vocal Chop | 禁用：女性温柔法式烫、客单 800+ 高端私密沙龙、干货诊断科普 |
| **B2** | **Neo-Soul / R&B / City Pop** — 温暖电钢 Rhodes、丝滑贝斯、松弛 Swing | 82–108 | 2.0–3.5s / **1.2–2.2s** | 女性烫染专门店、韩系/法式高端沙龙 | A3 女性氛围大片、A8 季节 Lookbook、A5 理念访谈；M2 杂志光影 | 铺垫纯器乐；零口播揭示窗可放空灵外语副歌 | 禁用：15s 紧迫低价团购叫卖、硬核复古男士油头寸头 |
| **B3** | **French House / Nu-Disco / Electro-Funk** — 四四拍底鼓、弹性 Funk 贝斯、滤波扫频 | 114–126 *(优选 120)* | 1.4–2.2s / **0.5–1.0s** | 一二线时尚连锁、设计师潮牌、全性别造型店 | A1 轻快变身、A8 多款混剪、A4 质感探店；M1/M2/M5 跨界 | 纯器乐律动为主，揭示可用 1–2 音节英文 Vocal Chop | 禁用：头皮 SPA 疗愈、走心创业故事、无动效慢节奏静态图 |
| **B4** | **Boom-Bap / Jazz Hip-Hop / Soul-Hop** — 干脆实录采样鼓、立式贝斯、黑胶微噪 | 84–98 *(优选 90)* | 1.8–3.0s / **0.9–1.6s** | 美式复古油头 Barbershop、高客单男士理容馆 | A5 主理人 IP、A6 渐变推剪工艺、A1 质感男发；M4 匠人纪录、M5 复古拼贴 | 全程纯器乐优先，绝不叠喧宾夺主的密集说唱主词 | 禁用：少女甜美公主切/多巴胺萌系、0.3s 极速电音碎切 |
| **B5** | **Minimal Piano / Ambient / Lo-Fi Chill** — 毛毡钢琴、温暖 Pad、空气感留白 | 65–88 *(或自由拍)* | 2.5–4.5s / **1.8–3.2s** | 高端日系/侘寂极简店、头皮抗衰养发 SPA | A5 品牌故事、A6 头皮 SPA 疗愈、A3 极简质感；M2 杂志光影、M4 微纪录 | **100% 严守纯器乐**，禁止任何流行演唱人声 | 禁用：强反差炸街爆改、抖音冷启动低价硬广 |
| **B6** | **Pop-Rock / Synth-Pop / Indie Pop** — 清音扫弦吉他、弹性合成器、大调明朗感 | 116–132 | 1.2–2.0s / **0.6–1.2s** | 校园周边时尚店、高性价比连锁、开业团购店 | A4 团购探店福利、A1 清爽改造、A8 换季合集；M1 轻卡点、M5 活力拼贴 | 口播期纯器乐；无口播收口/高潮可进明亮短副歌 | 禁用：暗黑先锋美学、高冷奢华私密馆、严肃脱发受损诊断 |
| **B7** | **Acoustic / Fingerstyle / ASMR-First** — 稀疏原声木吉他/竖琴，或 **0 BGM 留白** | 70–96 *(或无拍)* | 2.0–3.8s / **1.5–2.8s** | 纯手艺精剪匠人馆、解压日系工作室 | A6 工艺细节与解压实录、A7 受损修护对比；M4 匠人微纪录 | **纯器乐或彻底留白**，剪刀/喷雾/梳发原声居绝对主角 | 禁用：现场环境极嘈杂且无清晰 Foley 的素材、纯照片少镜头短片 |
| **B8** | **Minimal Pluck / Clean Editorial Pulse** — 短音头马林巴/拨弦、中频天然镂空 | 100–116 *(优选 100)* | 1.5–2.5s / **1.0–1.8s** | 脸型美学定制大师店、头皮科研/修护机构 | A2 脸型发质美学诊断科普、A7 痛点避坑对比；M3 数据视觉 HUD | **100% 强制纯器乐**，严禁主旋律乐器占领 `1–3.5 kHz` | 禁用：无口播纯浪漫氛围大片、狂野潮酷卡点 |

> **垂类延展**：新中式黑长直/盘发沙龙可选 **Modern Guofeng Chill**（85–105 BPM，古筝点缀加极简现代鼓，禁廉价仙侠手游配乐）；脏辫/先锋漂染可选 **Garage Rock**（125–145 BPM，过载吉他加干脆军鼓）。

### 2.2 反定式「双方案比选」、五大错配红线与生成提示词速查

1. **强制双方案输出**：基于 `CreativeBrief` 锁定 BGM 前，必须给出 **主推风格加 1 套差异化备选风格**（二者不得同属强电子类）。打破三大刻板预设：男发不必默认 B1（商务/盐系男发用 B3/B4/B2 更显高级）；女发不必默认 B2/B5（酷飒短发/挂耳染大胆用 B3 或克制版 B1）；极致手艺实拍可采用 B7 零 BGM 降维打击。
2. **远离廉价听觉疲劳**：禁用过度削波土味慢摇、全网条件反射洗脑神曲与刺耳警报音；客单价越高的沙龙越应采用耐听、有空气感的差异化纯器乐。
3. **五大致命音画错配红线**：

| 错误搭配（严禁） | 失败后果 | 正确替代方案 |
| :--- | :--- | :--- |
| 女性柔美长发/法式烫染 × 140+ BPM 重低音 Phonk | 暴力砸击破坏发丝柔顺与呼吸感，观感焦躁割裂 | **B2 Neo-Soul / City Pop**（88–104 BPM）或柔顺 **B3**（116 BPM） |
| 高端极简沙龙 / 头皮 SPA × 嘈杂 Hyperpop / 快剪电音 | 瞬间击穿高客单信任感，门店形象跌至街边快剪 | **B5 Minimal Piano / Ambient**（72–84 BPM）或 **B7 ASMR-First** |
| 脸型诊断科普 / 避坑干货 × 悲情大起伏钢琴 / 激烈说唱 | 情绪过载或吞噬语音频段，核心干货听不清 | **B8 Minimal Pluck**（104–114 BPM，100% 纯器乐） |
| 美式复古油头 Barbershop × 甜腻校园偶像口水歌 | 绅士复古硬核腔调尽失，目标男客强烈违和 | **B4 Boom-Bap / Jazz Hip-Hop**（86–96 BPM） |
| 15s 低价团购 / 开业引流 × 慢热 12s 起势电影氛围曲 | 前 3s 毫无能量与行动推力，信息流划走率飙升 | **B6 Synth-Pop**（120–128 BPM）或 **B3 Funk**（120 BPM）直入律动 |

4. **`audio_request.json` 提示词 5 要素铁律**（风格织体 + 精确 BPM + 沙龙情绪 + 能量推进 + 强约束 `instrumental only, no vocals`）：
   - `B1`: `query: "dark drift phonk instrumental beat drop energetic makeover"` | `prompt: "Modern clean drift phonk trap beat, 140 BPM, punchy 808 sub bass, half-time snare, short tension riser into hard drop, instrumental only, no vocals"`
   - `B2`: `query: "smooth neo soul rnb rhodes chill luxury beauty instrumental"` | `prompt: "Warm lush neo-soul modern R&B instrumental, 96 BPM, Fender Rhodes chords, silky bassline, laid-back rimshot groove, upscale editorial beauty mood, no vocals"`
   - `B3`: `query: "french house nu disco stylish fashion runway groove instrumental"` | `prompt: "Chic French house nu-disco instrumental, 120 BPM, funky bassline, four-on-the-floor kick, smooth filter sweep build, sparkling guitar chops, urban salon lookbook, no vocals"`
   - `B4`: `query: "classic boom bap jazz hip hop vintage barbershop instrumental"` | `prompt: "Vintage boom-bap jazz hip-hop instrumental, 90 BPM, subtle vinyl crackle, punchy acoustic drums, upright bass, warm muted brass, classic barbershop craft mood, no vocals"`
   - `B5`: `query: "minimal felt piano warm ambient spa calm luxury instrumental"` | `prompt: "Minimalist felt piano and warm ambient pad, 76 BPM, spacious delicate chords, subtle cello sustain, peaceful Japanese luxury scalp spa atmosphere, no drums, no vocals"`
   - `B6`: `query: "upbeat indie pop synth pop cheerful bright vlog instrumental"` | `prompt: "Bright upbeat indie pop synth-pop instrumental, 125 BPM, clean electric guitar strums, bouncy synth bass, energetic drums, youthful salon promo, major key, no vocals"`
   - `B7`: `query: "gentle acoustic fingerstyle guitar minimal warm craft instrumental"` | `prompt: "Delicate acoustic fingerstyle guitar solo, 84 BPM, warm woody tone, sparse phrasing with generous space, calm artisan ASMR-friendly bed, no percussion, no vocals"`
   - `B8`: `query: "minimal clean tech pluck corporate explainer pulse instrumental"` | `prompt: "Clean modern minimal pulse instrumental, 108 BPM, soft muted marimba plucks, subtle deep sub pulse, wide mid-range headroom for voiceover, aesthetic explainer, no vocals"`

### 2.3 跨模块交接契约：`BgmSpec` YAML

```yaml
bgm_spec:
  primary_palette: "B3"                     # B1..B8 主推编号
  primary_genre: "French House / Nu-Disco"
  alternate_palette: "B4"                   # 强制提供非同类差异化备选
  alternate_rationale: "若强化男士匠人复古腔调，可切至 90 BPM Boom-Bap Jazz-Hop"
  bpm: 120                                  # 优先 90/100/120/150 实现 30fps 整数帧对齐
  time_signature: "4/4"
  feel: "four_on_the_floor"                 # four_on_the_floor | half_time | swing | rubato | asmr_only
  beat_sec: 0.500                           # 60 / bpm
  bar_sec: 2.000                            # 240 / bpm
  frames_per_beat_30fps: 15                 # 1800 / bpm
  sync_offset_ms: -16                       # 视觉切点相对瞬态峰提前量（-66ms 至 0ms）
  arc_template: "30s"                       # 15s | 30s | 45-60s
  track_strategy: "single_track"            # single_track | dual_track_switch | multi_chapter
  reveal_transition: "silence_breath"       # silence_breath | riser_drop | soft_swell | drum_break | foley_bridge
  silence_breath_sec: 0.30                  # 空拍蓄力窗（0.20–0.60s）
  vo_free_payoff_sec: 6.0                   # 揭示后零口播纯音乐绽放时长
  sections:
    intro_hook:     { start: 0.0,  end: 3.5,  energy: 6, cut_subdivision: "2-4 beats", vocal_allowed: false }
    dialogue_bed:   { start: 3.5,  end: 12.0, energy: 4, cut_subdivision: "4 beats",   vocal_allowed: false }
    process_build:  { start: 12.0, end: 17.0, energy: 6, cut_subdivision: "2 beats",   vocal_allowed: false }
    pre_reveal:     { start: 17.0, end: 18.0, energy: 0, cut_subdivision: "breath",    vocal_allowed: false }
    reveal_payoff:  { start: 18.0, end: 26.0, energy: 9, cut_subdivision: "3:5 sync",  vocal_allowed: "short_vocal_chop_only" }
    cta_resolution: { start: 26.0, end: 30.0, energy: 4, cut_subdivision: "4 beats",   vocal_allowed: false }
  vocal_policy: "instrumental_during_speech_chop_at_reveal"
  commercial_clearance: "royalty_free_local_or_generated"
  audio_request_bgm:
    mode: "retrieve"                        # retrieve | generate | none
    query: "french house nu disco stylish fashion groove 120 bpm instrumental"
    prompt: "Chic French house nu-disco instrumental, 120 BPM, funky bassline, four-on-the-floor kick, smooth filter sweep build, no vocals"
```

---

## 3. 时长情绪弧线、BPM 30fps 帧换算与人声防冲突铁律

### 3.1 五段式情绪弧线 × 三大时长结构模板

| 阶段与角色 | 能量 (1–10) | **15s 极速爆点版** *(12–18s)* | **30s 黄金标准版** *(25–35s)* | **45–60s 深度叙事 / Lookbook 版** | 听觉与风格式分化要点 |
| :--- | :---: | :--- | :--- | :--- | :--- |
| **S1 Intro Hook Bed**（抓耳铺底） | 5–7 | `0.0–2.5s`：跳过慢前奏直入律动 | `0.0–3.5s`：0.5s 内亮明风格音色 | `0.0–4.0s`：确立叙事或悬念基调 | 严禁前 5s 微弱空前奏导致前 3s 流失 |
| **S2 Groove / Build**（诊断与推进） | 3–6 | `2.5–6.8s`：极简蒙太奇或一句金句 | `3.5–12.0s` 稀疏诊断床；`12.0–17.0s` 工艺叠层爬坡 | `4.0–30.0s`（方案 C1 Track A）；或 `4.0–38.0s`（C2 于 18–22s 设 Mini-Peak） | 口播段编配做减法（清空低频或仅留单件主乐器） |
| **S3 Pre-Reveal**（听觉压缩闸门） | 7→0 / 4→7 | `6.8–7.2s`：约 `0.25–0.40s` 揭示前真空空拍 | `17.0–18.0s`：含 `0.30–0.50s` 空拍或口令 | `30.0–32.0s` 换曲桥接（C1）；或 `37.5–38.5s` 空拍蓄力（C2） | **B1/B3/B6**：Riser + 空拍；**B2/B5/B7**：禁刺耳电音 Riser，用柔气口/倒放镲片；**B4/B8**：鼓组停顿 |
| **S4 Drop / Payoff**（零口播绽放） | **8–10** *(柔风 6–8)* | **`7.2–12.0s`**（**Drop 落在 7.2–9.0s，48%–60%**；音乐绽放 `2.5–4.0s`） | **`18.0–26.0s`**（Drop 落在 58%–70%，零口播 `4.5–6.5s+`） | **`32.0–52.0s`**（C1 切 Track B）；多造型 Lookbook 可一章一曲 | 口播彻底撤退，3:5 切分多角度赏味发丝与发色 |
| **S5 Resolution Tail**（余韵转化） | 4–0 | `12.0–15.0s`：CTA 停留 `2.5–3.0s`，末 `0.5s` 淡出 | `26.0–30.0s`：退入干净尾奏托 CTA | `52.0–60.0s`：回落 Outro，末 `0.8s` 平滑收束 | 严禁在副歌最响半腰一刀硬剪断 |

> **45–60s 防听觉麻木双架构**：
> - **方案 C1（A/B 双曲无缝切换 / 多章节接力）**：0–30s 用低侵略性 Track A（B8/B4/B5）托诊断对话；30–32s 用 **0.3–0.5s 静音断层加实录吹风停机/剪刀声** 或 **0.8s Whoosh 瞬态覆盖** 换曲（严禁两曲带调性硬叠）；32–52s 切换高辨识度 Track B（B2/B3/B1）彻底释放。多套造型 Lookbook 可每套换一首独立曲风，章间以 `0.15–0.5s` 真空空拍重置听觉。
> - **方案 C2（单曲双波峰）**：适配 A2 科普 / A7 避坑 / A6 SPA，每 15–20s 借“正反对比图”触发一次 Mini-Peak 刷新注意力。

### 3.2 BPM ↔ 30fps 帧精确换算速查表

换算公式：`T_beat = 60 / BPM`、`T_bar = 240 / BPM`、`Frames_per_beat = 1800 / BPM`。工程中按拍序号计算 `Math.round(i * fps * 60 / bpm) / fps`，**严禁累加舍入漂移**。优先选用 **`90 / 100 / 120 / 150 BPM`** 实现 30fps 零误差整数帧卡点：

| BPM | 典型对应风格 | 1/2 拍 *(极速闪切)* | **1 拍 *(单拍卡点)*** | 30fps 单拍帧数 | **2 拍 *(常规蒙太奇)*** | **1 小节 / 4 拍 *(诊断/氛围)*** |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: |
| **72** | B5 极简钢琴 / SPA | 0.417s | **0.833s** | 25.0 帧 | 1.667s | 3.333s |
| **80** | B5 Ambient / B7 原声 | 0.375s | **0.750s** | 22.5 帧 | 1.500s | 3.000s |
| **90** | B4 Boom-Bap / B7 指弹 | 0.333s | **0.667s** | **20 帧（整）** | 1.333s | 2.667s |
| **96** | B2 Neo-Soul / R&B | 0.313s | **0.625s** | 18.75 帧 | 1.250s | 2.500s |
| **100** | B2 City Pop / B8 科普 | 0.300s | **0.600s** | **18 帧（整）** | 1.200s | 2.400s |
| **110** | B8 极简科普律动 | 0.273s | **0.545s** | 16.36 帧 | 1.091s | 2.182s |
| **120** | **B3 黄金通用 / B6** | 0.250s | **0.500s** | **15 帧（整）** | **1.000s** | **2.000s** |
| **125** | B3 Nu-Disco / B6 Pop | 0.240s | **0.480s** | 14.40 帧 | 0.960s | 1.920s |
| **135** | B1 轻 Trap / 潮流摇滚 | 0.222s | **0.444s** | 13.33 帧 | 0.889s | 1.778s |
| **140** | B1 Phonk/Trap *(半速 70)* | 0.214s | **0.429s** | 12.86 帧 | 0.857s | 1.714s |
| **150** | B1 Hyperpop / 极速 Phonk | 0.200s | **0.400s** | **12 帧（整）** | 0.800s | 1.600s |

- **拍位分工与防碎切红线**：**Beat 1（强拍）** 绑定变身首帧、拉帘起点、场景大切换；**Beat 2 & 4（反拍）** 绑定剪刀闭合、甩发定格、标签弹出。**1/2 拍极速连闪单次严禁超过 4–6 刀**，防止观众看不清发型轮廓；140–160 BPM 半速 Phonk/Trap 常规按 **2 拍（0.80–0.86s）或 4 拍** 切镜，勿全片碎切。

### 3.3 普通话口播 × BGM 人声冲突四条铁律（「开口即纯乐，闭嘴才放歌」）

| 段落状态 | 中文歌词 BGM | 外语演唱 BGM | 极简 Vocal Chop | 纯器乐 / Beats |
| :--- | :---: | :---: | :---: | :---: |
| 专业诊断 / 干货口播 / 顾客对话 | **绝对禁止** | **禁止** | 禁止（易与口语混淆） | **必选** |
| 剪烫蒙太奇（无口播，仅短字幕） | 禁止 | 谨慎允许（柔和垫声） | **推荐** | **推荐** |
| 成品高潮揭示窗（口播已彻底撤出） | 极少数强匹配国风 | **强烈推荐** | **强烈推荐** | **推荐** |
| 纯无口播氛围大片 / Lookbook（A3/A8） | 谨慎允许（情绪严配） | **强烈推荐** | **推荐** | **推荐** |

1. **开口即纯乐，闭嘴才放歌**：存在任何中文口播或对话时，BGM 必须处于纯器乐段；仅在确认后续至少 **4 秒零口播**（或 Lookbook 独立 `1.4–2.0s` 首小节空窗）时，才允许切入外语副歌或 Vocal Chop。
2. **高口播占比片全程锁死纯器乐**：A2（诊断科普）、A4（密集团购讲解）、A7（受损避坑）等口播占比高于 **70%** 的视频，从第 0 秒到片尾全程锁定纯器乐轨。
3. **收口气口缓冲**：发型师尾音落定与高潮人声副歌进入之间，强制预留 **`0.15–0.35s` 自然气口**，杜绝人声与唱词撞车。
4. **音色频段错位**：低沉男声发型师避开 `200–500 Hz` 浑浊厚重 BGM；清亮女声避开高频尖锐失真电吉他或刺耳 Lead Synth。

---

## 4. 理发行业专属 SFX 词典与移动端混音硬指标

### 4.1 Category A — 7 项理发真实拟音（Foley，优先作为天然打击乐与有机转场桥）

| 拟音名称 | 频段重心与特征 | 典型画面触发点 | 音乐化 / 有机转场高级用法 | 获取优先级 & Openverse 词 |
| :--- | :--- | :--- | :--- | :--- |
| **剪刀咔嚓** (`Scissor Snip`) | 20–60ms 极短金属瞬态 (`3–8 kHz`) | 精修刘海、打薄、发尾特写 | 替代军鼓/Hi-Hat：揭示前排 2–4 连剪引爆 Drop，或作空拍内唯一干声点缀 | 1. 原片裁剪；2. `"scissors snip"` / `"barber scissors"` |
| **推剪嗡鸣** (`Clipper Buzz`) | 马达中低频 (`120–400 Hz`) + 切发高频 (`2–5 kHz`) | 男士 Fade 渐变、修边、开机 | 替代电子 Riser：推剪贴近发际线音量爬升 `0.8–1.5s`，揭示帧前戛然而止 | 1. 原片提取；2. `"hair clipper buzz"` / `"electric razor"` |
| **水雾喷瓶** (`Water Mist`) | 250–550ms 气雾白噪 (`3–10 kHz`) | 打湿发丝、喷精油/定型雾 | 天然柔风转场：替代刺耳 Whoosh，衔接女性烫染/日系极简镜头切换 | 1. 原片提取；2. `"spray bottle mist"` / `"water spritz"` |
| **吹风机气流** (`Blow-Dryer`) | 宽带风噪 (`150 Hz–2.5 kHz`) | 吹蓬颅顶、发丝飘动慢镜 | J/L-Cut 顺滑桥接：切成品前 `0.5s` 预淡入（必加 120Hz 高通去嗡响） | 1. 原片提取；2. `"hair dryer blow"` / `"air whoosh soft"` |
| **梳子轻弹** (`Comb Flick`) | 30–80ms 清脆拨齿 (`1.5–5 kHz`) | 尖尾梳分缝、脸型/发缝标注 | 有机版 UI Pop：替代廉价软件气泡音，随 SVG 诊断线逐笔触发 | 1. 原片/近录；2. `"plastic comb flick"` / `"wood tick"` |
| **围布甩开** (`Cape Snap`) | 织物甩动 (`150–600 Hz`) + 啪响 | 落座披围布、变身扯围布 | 物理遮挡转场（Match-Cut）：扯围布“啪”声精准锁变身切换帧 | 1. 原片提取；2. `"cloth whip"` / `"fabric snap"` |
| **卷发夹/流水起泡** (`Curling / Foam`) | 金属轻扣或柔和解压水声 (`1–6 kHz`) | 大波浪定型、头皮 SPA 冲洗 | 0–2s ASMR 声音钩子：开场压低或关闭 BGM，用真实触感留人 | 1. 原片提取；2. `"water pour gentle"` / `"bubble foam"` |

> **Foley 三原则**：除 ASMR 专片外单次保留 **80–350ms** 核心瞬态；实拍提取音统一加 **`120–150 Hz` 高通滤波** 去空调底噪；作为节奏切口时主瞬态必须锁死 `studio_audio_markers` 拍点。

### 4.2 Category B — 7 项动效转场音效与 30fps 对齐铁律

| 音效类型 | 绑定画面动作 | 30fps 瞬态对齐硬规则 *(1 帧 = 33.3ms)* | 内置离线键名 / Openverse 词与避坑要点 |
| :--- | :--- | :--- | :--- |
| **Whoosh 甩镜风声** | 方向甩镜、卡片划入、快切蒙太奇 | 提前 `150–300ms` 起势，**峰值严密命中 `t_cut`（±16ms 内）** | 内置：`whoosh-short`/`whoosh`；词：`"whip pan swoosh"`。连切须轮换 2–3 变体或微调 `data-playback-rate` (`0.94–1.06`) |
| **Riser 蓄力上升** | 加速蒙太奇尾段、揭示前 2s 推进 | `data-start = t_climax - buildDur`，尾峰直指 `t_climax` | 内置：`riser` (`10.03s`，用 `data-media-start="7.53"` 截尾 2.5s)。全片最多 1–2 次；女性高定改用倒放镲片 |
| **Reverse Cymbal** | 温柔变美揭示、拉帘对比、章切 | 吸气金属尾峰精准止于 `t_climax` | Openverse：`"reverse cymbal swell"`。**女性高定/氛围沙龙首选**，克制高级 |
| **Sub-Bass Hit** | 爆改成品首帧、高反差硬切、大字砸入 | **首个强起音落 `t_reveal` 至 `+33ms`** *(0–1 帧)* | 内置：`impact-bass-1`/`2`。须含 `120–250 Hz` 泛音供手机外放；**严禁对齐延迟的 `moments.peak`** |
| **Shutter / Flash** | 人物定格抠图、Before/After 定格 | 机械瞬态落 `t_freeze` 至 `+33ms` | Openverse：`"camera shutter click"`。对齐白屏切出成片首帧，避开过片杂音 |
| **Pop / Tick 弹出** | SVG 诊断标注点、价格/权益徽章 | 首瞬态落 `t_enter` 至 `+30ms`，优先嵌于 `0.08–0.18s` 语流微气口 | 内置：`pop`/`click-soft`/`ping`。电平压至 `-12` 至 `-14 dB`，切忌盖过字头 |
| **Sparkle / Shimmer** | 染后发丝高光扫过、护发水光特写 | 跟随高光扫过起点渐入 | 内置：`sparkle`；词：`"soft shimmer glisten"`。压低至 `-14 dB` 以下，禁用游戏金币声 |

- **风格化 SFX 密度上限（每 5 秒）**：潮酷爆改 `1.5–2.5` 次；女性高定 `0.5–1.0` 次（禁电音 Riser/Glitch）；美学科普 `1.0–1.5` 次（禁轰头低音）；ASMR 工艺以 Foley 为主角、B 类最多 `0.3` 次；本地团购 `1.0–1.8` 次（禁廉价叫卖警报）。

### 4.3 移动端混音硬指标、四层 `data-volume` 映射与频段雕刻

- **交付总指标**：综合响度 **`-14.0 LUFS`**（容差 `-15.5` 至 `-13.0 LUFS`）；真峰值 **不高于 `-1.0 dBTP`**（禁超 `-0.8 dBTP`，防 AAC/Opus 转码破音）；动态范围 LRA **`4.0–8.0 LU`**；**48 kHz Stereo** 且须通过 Mono 单声道折叠无抵消验证。
- **先测后混铁律**：先调用 `studio_media_info({ includeLoudness: true })` 检测源素材响度并对齐至约 `-14 LUFS` 基准，再按 `linear = 10^(dB / 20)` 设置 `data-volume`（`1.00 = 0 dB`，上限 `3.98 = +12 dB`）：

| 层级 / 衰减档位 | 相对电平 (dB) | 线性值 (`data-volume` / `v`) | 理发短视频典型用途 |
| :--- | :---: | :---: | :--- |
| **Layer 1：人声口播** (`voiceover`) | **0 dB** | **`1.00`** *(偏轻可 1.2–1.6 + 限幅)* | 基准核心（归一化约 `-14` 至 `-16 LUFS`，咬字零遮挡） |
| **Layer 3：高潮全开 BGM** (`music` Bloom) | **-3 dB / -6 dB** | **`0.71` / `0.50`** *(纯揭示可至 `0.85`)* | 零口播变身揭示段（`-3 dB`）与无口播 B-Roll 过渡（`-6 dB`） |
| **Layer 4：重击与主转场 SFX** (`sfx`) | **-8 dB / -10 dB** | **`0.40` / `0.32`** | 变身 Sub-Bass Hit / 核心 Whoosh / 剪刀强节拍（高于局部 BGM `+3` 至 `+6 dB`） |
| **Layer 4：轻量标点与拟音** (`sfx`) | **-12 dB / -14 dB** | **`0.25` / `0.20`** | 快门、诊断 Pop、梳齿轻弹、水雾、发丝 Shimmer |
| **Layer 2：口播下闪避 BGM** (`music` Ducked) | **-18 / -21 / -24 dB** | **`0.12` / `0.09` / `0.06`** | 轻快种草（`0.12`）/ 密集专业诊断（`0.09`）/ 轻声访谈或 ASMR（`0.06`） |
| **揭示前空拍窗口** (`Silence Breath`) | **-34 dB / 静音** | **`0.02` / `0.00`** | 持续 `150–300ms`（5–9 帧），可单置一记干脆剪刀声 |

- **无抽吸闪避包络（Attack / Hold / Release）**：
  - **Attack（入话压低）**：`50–120ms`（默认 **`80ms`**，比人声首字提前 `30–50ms` 预起压，防止吞掉声母）；
  - **Hold（句间保持）**：停顿短于 **`400ms`** 严禁回升，仅在无声间隙**超过 `0.6s`** 时平缓抬升，彻底消除气口抽吸效应；
  - **Release（话毕回升）**：`250–500ms`（默认 **`350ms`**，配 `curve: 0.3`）；高潮揭示前经 `150–300ms` 空拍后以 **`80–150ms`** 急升至 `0.75–0.85`。
- **普通话清晰度 `1–3.5 kHz` 雕刻与三总线效果链**：
  - **`music` 总线**：`highpass 35–45 Hz` 去无效次声 → `peaking 1800–2500 Hz`（宽 Q `0.8–1.1` 覆盖 `1.0–3.5 kHz` 普通话声母清晰区，衰减 `-2.5` 至 `-4.5 dB`；**高潮零口播段经 `data-automation` 将 `fx.bgm_carve.gain` 回升至 `0 dB`** 恢复光泽）→ `limiter (-1 dBTP)`。低沉男声可另在 `250–380 Hz` 减 `-2 dB`；保留 `150–500 Hz` 保障手机外放鼓点实体。
  - **`voiceover` 总线**：`highpass 80–100 Hz`（滤空调/推剪底噪）→ `peaking 200–250 Hz` 衰减 `-2.5` 至 `-3.5 dB`（消理发店瓷砖闷罐感）→ `peaking 2800–3200 Hz` 提亮 `+2.0` 至 `+2.5 dB`（尖女声另在 `4500–5500 Hz` 减 `-2 dB`）→ `compressor` → `limiter (-1 dBTP)`。
  - **`sfx` 总线**：`highpass 90–120 Hz`（Sub-Bass Hit 例外独立出组保低频）→ `limiter (-1.5 dBTP)`。

---

## 5. Cut Studio / HyperFrames 音频工程落地与合规闭环

### 5.1 本地优先、版权安全获取与 `audio_request.json` 模板

所有商业投流、POI 团购挂载与门店大屏视频**严禁使用未授权商业流行歌**；全部音频必须落盘项目 `assets/`（`assets/bgm/`、`assets/sfx/`、`assets/voice/`），严禁外链，严禁写代码合成电子蜂鸣音充数：

1. **优先层 A（自有素材 & 全局库）**：先用 `studio_media_info` 查项目素材，再用 `cut_app` `library_search` 与 `library_import_to_project`（CoW 零拷贝导入）；理发真实 Foley 首选本地 `ffmpeg` 从实拍原片截取（100% 版权自有且空间一致）。
2. **优先层 B（`media-use` 离线/免费引擎）**：通过 `audio.mjs` 读取下方 `audio_request.json`（注意：**`audio.mjs --only sfx` 仅解析 `lines[].sfx` 字符串数组**，严禁写成顶层 `"sfx"` 数组），自动从 Openverse 拉取 CC0/CC BY 音效并生成 `assets/sfx/CREDITS.md` 署名清单，离线时自动降级到 19 款内置 Pixabay 音效。
3. **优先层 C（已配密钥 BGM 生成 / 平台后置配乐）**：仅在用户已配置 Cut Settings 密钥时调用 BGM 检索或生成（生成后运行 `audio/scripts/wait-bgm.mjs` 等待 `bgm_status.json` 就绪；`bgm` 节点不设 `duration_sec`，生成时长自动跟随 `voices` 总时长，无口播时默认 `30s`）；若无可用 BGM 或用户要求在抖音/小红书 App 内配乐，则导出“口播+SFX”净母带并告知如何拖入 `assets/bgm/`。

```json
{
  "bgm": {
    "mode": "retrieve",
    "query": "french house nu disco stylish fashion groove 120 bpm instrumental",
    "prompt": "Chic French house nu-disco instrumental, 120 BPM, funky bassline, four-on-the-floor kick, smooth filter sweep build, no vocals"
  },
  "lines": [
    {
      "id": "cue-reveal",
      "sfx": [
        "barber scissors snip",
        "short whip pan whoosh",
        "reverse cymbal swell",
        "cinematic bass impact",
        "camera shutter click"
      ]
    }
  ]
}
```

### 5.2 `@cut/lint` 零错误多轨混音与自动化模板

> **必过 `@cut/lint` 硬合约**：① 每个 `<audio>` 必有唯一 `id`；② 音视频严禁 `crossorigin`；③ 每个 `<video>` 必声明 `data-has-audio="true"` 或 `muted`；④ `<hf-audio-group>` 必须显式闭合（不可自闭合）；⑤ `data-automation` 的 `volume` 与 `data-volume` **相乘**，用包络时设 `data-volume="1"` 且严禁 GSAP 补间音量；`t` 为片段局部秒且需含 `t: 0` 初值，不得超根 `data-duration`；⑥ `data-fx-chain`/`data-automation` 须双引号包裹并用 `&quot;` 转义、含 `"version":1`；⑦ 多条口播全部归入 `voiceover` 组，同类不重叠片段共用 `data-track-index`。

```html
<!-- 1. 三类子混音总线（显式闭合标签） -->
<hf-audio-group id="voiceover"
  data-fx-chain="{&quot;version&quot;:1,&quot;nodes&quot;:[{&quot;type&quot;:&quot;highpass&quot;,&quot;id&quot;:&quot;vo_hp&quot;,&quot;params&quot;:{&quot;frequency&quot;:90}},{&quot;type&quot;:&quot;peaking&quot;,&quot;id&quot;:&quot;vo_mud&quot;,&quot;params&quot;:{&quot;frequency&quot;:230,&quot;gain&quot;:-3,&quot;q&quot;:1.2}},{&quot;type&quot;:&quot;peaking&quot;,&quot;id&quot;:&quot;vo_clr&quot;,&quot;params&quot;:{&quot;frequency&quot;:3000,&quot;gain&quot;:2.2,&quot;q&quot;:1.0}},{&quot;type&quot;:&quot;compressor&quot;,&quot;id&quot;:&quot;vo_cmp&quot;,&quot;params&quot;:{&quot;threshold&quot;:-18,&quot;ratio&quot;:3,&quot;attack&quot;:0.01,&quot;release&quot;:0.15}},{&quot;type&quot;:&quot;limiter&quot;,&quot;id&quot;:&quot;vo_lim&quot;,&quot;params&quot;:{&quot;limit&quot;:-1}}]}"
></hf-audio-group>
<hf-audio-group id="music"
  data-fx-chain="{&quot;version&quot;:1,&quot;nodes&quot;:[{&quot;type&quot;:&quot;highpass&quot;,&quot;id&quot;:&quot;bgm_hp&quot;,&quot;params&quot;:{&quot;frequency&quot;:40}},{&quot;type&quot;:&quot;peaking&quot;,&quot;id&quot;:&quot;bgm_carve&quot;,&quot;params&quot;:{&quot;frequency&quot;:2200,&quot;gain&quot;:-3.5,&quot;q&quot;:0.9}},{&quot;type&quot;:&quot;limiter&quot;,&quot;id&quot;:&quot;bgm_lim&quot;,&quot;params&quot;:{&quot;limit&quot;:-1}}]}"
></hf-audio-group>
<hf-audio-group id="sfx"
  data-fx-chain="{&quot;version&quot;:1,&quot;nodes&quot;:[{&quot;type&quot;:&quot;highpass&quot;,&quot;id&quot;:&quot;sfx_hp&quot;,&quot;params&quot;:{&quot;frequency&quot;:100}},{&quot;type&quot;:&quot;limiter&quot;,&quot;id&quot;:&quot;sfx_lim&quot;,&quot;params&quot;:{&quot;limit&quot;:-1.5}}]}"
></hf-audio-group>

<!-- 2. 口播（Track 4）+ 闪避与动态中频雕刻 BGM（Track 5，14.50-14.75s 空拍，14.80s 爆发） -->
<audio id="vo-main" class="clip" src="assets/voice/stylist-vo.wav" data-audio-group="voiceover"
  data-start="0.6" data-duration="13.8" data-volume="1" data-fade-in="0.02" data-fade-out="0.05" data-track-index="4"></audio>

<audio id="bgm-main" class="clip" src="assets/bgm/salon-groove.mp3" data-timeline-role="music" data-audio-group="music"
  data-start="0" data-duration="25" data-media-start="12.4" data-volume="1" data-fade-in="0.25" data-fade-out="1.4" data-track-index="5"
  data-automation="{&quot;version&quot;:1,&quot;lanes&quot;:[{&quot;target&quot;:&quot;volume&quot;,&quot;points&quot;:[{&quot;t&quot;:0,&quot;v&quot;:0.45},{&quot;t&quot;:0.55,&quot;v&quot;:0.45},{&quot;t&quot;:0.63,&quot;v&quot;:0.12},{&quot;t&quot;:14.42,&quot;v&quot;:0.12},{&quot;t&quot;:14.50,&quot;v&quot;:0.01},{&quot;t&quot;:14.72,&quot;v&quot;:0.01},{&quot;t&quot;:14.82,&quot;v&quot;:0.78,&quot;curve&quot;:0.25},{&quot;t&quot;:23.6,&quot;v&quot;:0.78},{&quot;t&quot;:25,&quot;v&quot;:0.0}]},{&quot;target&quot;:&quot;fx.bgm_carve.gain&quot;,&quot;points&quot;:[{&quot;t&quot;:0,&quot;v&quot;:0},{&quot;t&quot;:0.55,&quot;v&quot;:0},{&quot;t&quot;:0.65,&quot;v&quot;:-3.5},{&quot;t&quot;:14.5,&quot;v&quot;:-3.5},{&quot;t&quot;:14.8,&quot;v&quot;:0}]}]}"
></audio>

<!-- 3. 拟音与转场（Track 6 主 SFX，重叠 Riser 放 Track 7，Sub-Bass Hit 独立出 sfx 高通组） -->
<audio id="sfx-scissor-breath" class="clip" src="assets/sfx/scissors-snip.wav" data-audio-group="sfx"
  data-start="14.56" data-duration="0.18" data-media-start="0.02" data-volume="0.34" data-track-index="6"></audio>
<audio id="sfx-reveal-riser" class="clip" src="assets/sfx/riser.mp3" data-audio-group="sfx"
  data-start="12.25" data-duration="2.50" data-media-start="7.53" data-volume="0.26" data-fade-in="0.4" data-track-index="7"></audio>
<audio id="sfx-reveal-hit" class="clip" src="assets/sfx/impact-bass-1.mp3"
  data-start="14.80" data-duration="1.80" data-media-start="0.03" data-volume="0.36" data-fade-out="0.35" data-track-index="6"></audio>
```

> **一键实测频谱雕刻**（先加 `--dry-run` 预演，确认后正式写回 `index.html`）：
> `node .agents/skills/media-use/audio/scripts/carve.mjs --comp index.html --bed bgm-main --strength 0.75`

### 5.3 `studio_audio_markers` → GSAP 拍点对齐落地

1. 调用 `studio_audio_markers({ path: "assets/bgm/salon-groove.mp3", granularity: "word" })` 获取 `beats[]`、`silences[]` 与 `transcriptMarkers` 的 `compositionTime`（弱鼓点极简曲若 `bpmConfidence` 偏低，**不要硬卡假拍**，改按乐句与语义停顿切镜）。
2. 调用 `studio_timeline_markers({ action: "sync_beats", audioPath: "assets/bgm/salon-groove.mp3" })` 同步 BeatStrip，并用 `action: "set"` 标记 `Pre-Drop Breath` 与 `Hair Reveal Drop`。
3. 在子合成内换算局部时间 `localTime = beat.compositionTime - sceneHostStart`，严格执行 **蓄力前摇（`-40` 至 `-190ms`）→ 0ms 硬落点（`tl.set`）→ 回弹反应（`+16` 至 `+45ms`）**：

```javascript
// compositions/reveal-scene.html (宿主 data-start="14.0")
const dropLocal = 14.80 - 14.0; // 0.80s，来自 studio_audio_markers 强拍 compositionTime
const tl = gsap.timeline({ paused: true });
tl.fromTo("#before-wrap", { scale: 1.0 }, { scale: 1.08, duration: 0.14, ease: "power2.in" }, dropLocal - 0.14);
tl.set("#before-wrap", { autoAlpha: 0 }, dropLocal);
tl.set("#after-wrap", { autoAlpha: 1, scale: 1.12 }, dropLocal);
tl.set("#flash-layer", { opacity: 0.85 }, dropLocal);
tl.to("#flash-layer", { opacity: 0, duration: 0.22, ease: "power3.out" }, dropLocal + 0.016);
tl.to("#after-wrap", { scale: 1.0, duration: 0.42, ease: "power4.out" }, dropLocal + 0.016);
window.__timelines["reveal-scene"] = tl;
```

### 5.4 量化验证、FFmpeg 加工与交付前终检

```bash
# 1. 依据 lines[].sfx 拉取 CC0/CC BY 音效并自动生成 assets/sfx/CREDITS.md
node .agents/skills/media-use/audio/scripts/audio.mjs --hyperframes . --request ./audio_request.json --out ./audio_meta.json --only sfx
# 2. 原片裁剪干脆剪刀 Foley（120Hz 高通）与单轨预归一化至 -14 LUFS / -1.0 dBTP
ffmpeg -hide_banner -ss 8.40 -t 0.35 -i raw_haircut.mp4 -vn -af "highpass=f=120,afade=t=in:st=0:d=0.01,afade=t=out:st=0.28:d=0.07" -ar 48000 -ac 2 assets/sfx/scissors-snip.wav
ffmpeg -hide_banner -i assets/bgm/raw-track.mp3 -af "loudnorm=I=-14:TP=-1.0:LRA=7" -ar 48000 -b:a 192k assets/bgm/salon-groove.mp3
# 3. 成片全长 EBU R128 检验与手机单声道外放模拟（Mono + 250Hz-4.5kHz）
ffmpeg -hide_banner -i final_export.mp4 -filter_complex "ebur128=peak=true" -f null - 2>&1 | tail -n 16
ffmpeg -hide_banner -i final_export.mp4 -vn -af "pan=mono|c0=0.5*c0+0.5*c1,highpass=f=250,lowpass=f=4500" /tmp/phone_check.wav
```

**服务端闭环验收步骤与自检清单**：
- [ ] **静态与运行态**：`studio_diagnose({ times: [0.6, 14.5, 14.8, 24.5], checkDeterminism: true })` 确认零 `@cut/lint` 音频报错、零 404、零确定性漂移。
- [ ] **高潮预渲染测响度**：`studio_render_preview({ start: 12.5, end: 17.5, fps: 10, resolution: "480p" })` 核验 `audioLoudness.integratedLufs` 处于 `-15.5` 至 `-13.0 LUFS`、`truePeakDbfs` 不高于 `-1.0 dBTP`、`anomalies.hasAnomalies` 为 `false`。
- [ ] **反定式与人声防撞**：已评估主推加备选双风格；所有口播段 BGM 均为纯器乐，已完成 `-18` 至 `-24 dB` 闪避与 `1–3.5 kHz` 雕刻，且无 400ms 短气口抽吸。
- [ ] **声画与 SFX 精度**：核心揭示前具备空拍或吸气蓄力，揭示后留足零口播绽放窗；视觉切点领先瞬态峰 `0–2 帧`，同款转场已轮换变体。
- [ ] **版权与署名合规**：全部音轨已本地化落盘 `assets/`，商业片无侵权流行歌，CC BY 音效已保留 `assets/sfx/CREDITS.md`。
- [ ] **人工试听引导与诚实声明**：调用 `studio_playback({ action: "loop_range", inPoint: 13.0, outPoint: 17.0 })` 辅助人工复核，并在交付说明注明：“响度（LUFS/dBTP）、频段雕刻与声画拍点已通过 Cut Studio / FFmpeg 量化验证，建议通过回放循环人工确认主观音乐情绪贴合度。”
