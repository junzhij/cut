# 需求理解、上下文解耦与开放式正交创作协议

> **模块定位**：Cut Studio `hair-salon-promo` 技能的顶层创作治理与反定式工程规范。
> **核心铁律**：**先无偏理解商业需求与素材现实，再经由强制上下文解耦闸门冻结纯意图契约，最后沿四维正交图谱与三轨并行生成开放式方案**——让动画制作（主）、脚本结构与 BGM 声场从真实需求中生长，彻底杜绝模板化坍缩。

---

## 一、为什么必须「先理解需求，再上下文解耦」

AI 执行短视频技能时最致命的失效模式是**「参考样本锚定陷阱」（Reference Anchoring）**：只要上下文里过早载入某个爆款案例（例如「男大学生素人爆改明星脸 + 重低音 Phonk 闪白卡点 + 综艺大花字」），模型就会把所有理发店需求强行塞进同一套模具——把高端头皮 SPA 做成廉价团购叫卖、对染发成品套用偏色滤镜引发色差客诉、或拿着 5 张手机静态照硬写 15 个实拍高速分镜。

为在工程上硬隔离这种惯性，所有调用本技能的任务必须严格执行**三阶段物理隔离协议**：

### Stage 1：无偏需求采集与素材体检（Intake & Asset Audit）

在阅读任何脚本范例、动效配方或曲风库之前，先完成无偏见的现场诊断：

1. **工作区只读探测（先看现场，再问问题）**：
   - 调用 `studio_look` 读取画幅、时长、帧率与现有场景；调用 `studio_media_info` 盘点 `assets/` 实拍段数、静图数量、分辨率、是否有可用原声与 Before/After 画面。
   - 检查项目是否绑定品牌包 `frame.md`（或兼容 `DESIGN.md`）以及现有口播稿 `transcript.json`。
2. **六维需求捕获**：门店定位与客单层级、核心营销目标、投放平台与安全区约束（抖音 `9:16` `1080×1920` 含 POI 团购锚点底避让 **35%** 即 `y ≤ 1248px` [无 POI `28%`]、中下段右避让 **22%** 即 `x ≤ 840px` [多端含 Reels/TikTok 收窄至 **28%** 即 `x ≤ 780px`]；小红书 `9:16` 或 `3:4` 重首帧留白与工具收藏感，`3:4` `1080×1440` 按底 `12%` 约 `173px` / 右 `12%` 比例避让，绝不硬套 `9:16` 的 `672px` 底距；视频号偏熟人信任与稳健字号；Reels/TikTok 视觉优先）、受众画像与发质/脸型痛点、目标时长（15s / 25–35s / 45–60s）、素材现实与显性禁区（如染发色相保真、禁止推销话术）。
3. **渐进澄清原则**：若用户已给清目标与素材，直接进入 Stage 2；若需求高度模糊，最多追问 2–3 个高杠杆问题（门店客单定位、转化目标、现有素材形态），或直接立假设并抛出反差方案供勾选。
4. **Stage 1 硬隔离禁令**：在 `CreativeBrief` §1–6 冻结前，**禁止打开**具体案例脚本、`R1–R8` 动效配方或曲风模板，杜绝「先拿锤子再找钉子」。

### Stage 2：上下文解耦闸门与双方案发散锁定（Context-Decoupling Gate & 2-Direction Lock）

这是防止定式思维的核心防火墙，按四步顺序执行，全部锁定后方准进入 Stage 3 编码与制作：

1. **剥离测试与 §1–6 契约冻结（Stripping Test）**：将 Stage 1 采集结果提纯并冻结为纯商业与抽象意图的 `CreativeBrief` §1–6（见第三节）。强制剥离性别预设（理发不等于男发爆改）、明星脸噱头、闲聊噪音与参考视频名称；仅当用户本人显式指定复刻某条参考片时，才填入 `explicit_user_reference` 并明确声明「只借哪一维、其余维度重写」。
2. **三轨轻量抽象轴检索（零 `R1–R8` 工程代码）**：切断原始对话与参考案例上下文，仅凭冻结后的 `CreativeBrief` §1–6（外加 `frame.md` 品牌变量与素材清单），对三条轨道执行只读轻量选轴（仅查阅各轴决策矩阵，**严禁预读 `R1–R8` GSAP 代码配方或整包复制参考案例**）：
   - **Track A · 脚本策略轨** → 仅消费商业、受众与时长字段，查 `references/script-framework.md` 矩阵初选 `A1–A8` 与 `H1–H8`。
   - **Track B · 动画与视觉语法轨 [主]** → 仅消费画幅、定位、素材现实与抽象气质字段，查 `references/animation-direction-and-packaging.md` 矩阵初选 `M1–M5`、`T1–T4` 与 5 项动效旋钮。
   - **Track C · BGM 与声场规范轨** → 仅消费定位、情绪弧、原声状态与口播密度，查 `references/bgm-audio-spec.md` 矩阵初选 `B1–B8` 与 BPM 区间。
3. **强制双方案反差提案（至少 2 套，5 选 3 正交差异）**：只要需求属于开放命题（用户未锁死单一风格或指定复刻片），必须基于上述三轨轻量选轴输出 **至少 2 套** 显著反差的创意方向（方向 A 高胜率主流解 + 方向 B 差异化破圈解），供用户选定或跨方案混搭。
   - **真反差硬标准（5 选 3 正交差异）**：两套方案必须在以下 **5 个正交轴**中，**至少有 3 个轴存在本质差异**——① 内容原型（`A1–A8`）、② 开场钩子（`H1–H8`）、③ 动效风格、排版与核心旋钮（`M1–M5` + `T1–T4` + 5 项旋钮）、④ BGM 声场色板（`B1–B8`）、⑤ 节奏与揭示曲线（如快切 Drop vs. 舒缓拉帘/留白）。仅换主色、换字体或换同曲风歌曲属于**伪反差，一律驳回**。
   - **单方案直通例外**：仅当用户已明确点名具体风格/旋钮或提交参考片要求复刻时，方可跳过双方案提案，但仍须通过发版前五问校验。
4. **锁定 §7 契约与五问放行**：方案拍板后，补全并冻结 `CreativeBrief` §7（含统一编码、`MotionDirectionSpec` 5 项动效旋钮与 `BgmSpec` 主备色板），逐项通过 **第四节「反定式自检五问」** 后，方准解锁 Stage 3 深度生产。

### Stage 3：三轨正交深度生产与工程验收（Deep 3-Track Production & Verification）

1. **三轨只读深度落地与需求驱动原子检索**：仅依据已冻结的 `CreativeBrief` §1–7 与三轨只读白名单（见 3.2 节）并行展开完整生产——Track A 交付完整脚本、`transcript.json` 与 `markers.json`；Track B [主] 结合 `references/animation-direction-and-packaging.md` 与 `references/animation-gsap-recipes.md` 按需原子检索 `R1–R8` 及离线组件库编写 HTML/CSS/GSAP；Track C 结合 `references/bgm-audio-spec.md` 完成本地 BGM/Foley 编排与混音。**严禁从同一参考案例整包复制「脚本 + 动效 + BGM」三件套**，任何借用积木须按锁定的缓动、色板与 BPM 重新参数化。
2. **跨轨冲突消解与 Cut Studio 验收**：上线前复核四项硬对齐——① 脚本节拍与 BGM 小节/乐句对齐（结合 `studio_audio_markers`）；② 素材现实与动画承重对齐；③ 目标画幅安全区与中文阅读停留时长对齐；④ 染发视频的 `hair_color_fidelity_critical` 与调色保真对齐；并通过 `studio_diagnose`、`studio_layout_snapshot`、`studio_contact_sheet` 完成视觉与确定性验收。

---

## 二、理发行业四维正交图谱（4-Axis Orthogonal Domain Map）

任何理发宣传视频都是以下四个正交维度上的坐标组合，而非固定模板的复制品。

### 轴 1：门店定位与客单层级（6 Tiers）

| 门店层级 (`positioning`) | 典型客单 | 消费决策核心 | 视觉与听觉克制边界 |
| :--- | :--- | :--- | :--- |
| **1. 社区快剪 / 便民精剪** (`community_quick_cut`) | ¥15–¥45 | 省时高效、干净透明、绝不推销办卡 | 清爽大字与勾选清单（T4/M3轻）；禁玄学慢镜与虚高奢侈风 |
| **2. 男士理发馆 / Barbershop** (`barbershop`) | ¥68–¥260 | 懂头型炸毛/扁头痛点、渐变精准、仪式感 | 硬朗几何与推剪毫米标（M1/M4 + B4）；禁甜腻贴纸与重磨皮 |
| **3. 连锁时尚沙龙** (`chain_trendy`) | ¥88–¥380 | 紧跟流行、高性价比不踩雷、权益清晰 | 现代活力的色卡/对比帘（M1/M5 + B3/B6）；禁信息杂乱挡脸 |
| **4. 高端设计师沙龙** (`luxury_designer`) | ¥380–¥1500+ | 审美稀缺性、一对一定制、松弛信任感 | 杂志大留白与长阻尼（M2/M4 + T2 + B2/B5）；禁大红大黄促销字 |
| **5. 头皮护理与养发馆** (`head_spa_wellness`) | ¥198–¥680 | 减压疗愈、科学微距检测、控油防脱改善 | 低饱和呼吸缓动与微距双圈对比（M4/M3 + B5/B7）；禁炸耳电音与闪白 |
| **6. 烫染专门店** (`color_perm_specialist`) | ¥398–¥1280 | 显白提气色、真实发色光泽、免打理不翻车 | **发色高保真红线**、色卡/双光效展示（M2/M3/M5 + B2/B3）；禁偏色滤镜 |

### 轴 2：核心营销目标（5 Goals）

| 营销目标 (`primary_goal`) | 核心衡量指标 | 叙事与信息结构重心 | 匹配 CTA 策略 (`cta_strategy`) |
| :--- | :--- | :--- | :--- |
| **1. 本地生活团购引流** (`local_group_buy`) | POI 点击率、核销率 | 同城锚点 + 实拍环境/品质证明 + 透明权益与无套路承诺 | `hard_offer`：清晰价签卡 + 安全区左下角指引（避开平台 UI） |
| **2. 爆款涨粉破圈** (`viral_growth`) | 完播率、收藏转发率 | 强视觉/认知钩子 + 社交货币（存图拿给发型师）+ 商业极度克制 | `soft_save_share`：收藏/评论互动提问，不硬插促销弹窗 |
| **3. 设计师 IP 信任背书** (`stylist_ip_trust`) | 私信预约率、点名率 | 展现诊断思考与真实劝退原则，强化「靠谱审美顾问」人设 | `dm_consult`：评论区或私信发脸型/发质求建议 |
| **4. 高端品牌调性塑造** (`brand_prestige`) | 高客单进店意愿、搜店量 | 空间材质、发丝动态与服务哲学，用克制审美反向筛选同频客群 | `brand_imprint`：极简 Logo 落款 + 城市/预约制说明，无价签 |
| **5. 节日/换季新品推广** (`seasonal_launch`) | 节点预约单量、套餐渗透 | 紧扣换季/节日情绪、统一主题色板、限定感与预约边界 | `hard_offer` 或 `dm_consult`：限定档期/色号清单卡 |

### 轴 3：内容原型（`A1–A8`）与跨轴正交混搭

详细节拍骨架与钩子见 `references/script-framework.md`，动效谱系与配方见 `references/animation-direction-and-packaging.md` 与 `references/animation-gsap-recipes.md`，曲风与 BPM 见 `references/bgm-audio-spec.md`：

| 原型 | 内容母题（核心叙事引擎） | 常用钩子 | 推荐动效谱系与排版 [主] | 高频配方 | 推荐 BGM 色板 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **A1** | 极速反差爆改（视觉差值 + 节奏释放） | H1 / H5 / H8 | M1 或 M5；T1（女性轻熟改 T2） | R1 / R2 / R4 / R6 | B1 / B3 / B6 |
| **A2** | 脸型/发质美学诊断科普（骨相几何拆解） | H2 / H3 | M3（高端改 M2）；T3 | R3 / R2 / R6 / R8 | B8 / B2 / B5 |
| **A3** | 女性氛围感烫染/质感大片（零或极简口播） | H6 / H5 | M2（工艺向改 M4）；T2 | R7 / R2 / 极简 R8 | B2 / B5 / B3柔 |
| **A4** | 门店本地团购/开业福利（透明权益转化） | H4 / H7 / H1 | M1轻 或 M3轻；T4 | R8 / R6 / R4 | B6 / B3 / B2 |
| **A5** | 发型师/主理人 IP 故事与理念（审美信任） | H3 / H8 / H7 | M4 或 M2；T2 / T3 | R7 / 克制 R6 / R8 | B5 / B4 / B7 |
| **A6** | 匠人细节与解压工艺（微距 + 纯净 Foley） | H6 | M4（极简参数改 M3轻）；T2/T3 | R7 / 极细 R3 | B7（含 0 BGM）/ B5 / B4 |
| **A7** | 痛点避坑与补救对比（创伤共情 + 物理实证） | H2 / H3 / H8 | M3；T3 | R3 / R2 / R6 / R8 | B8 / B7 / B5 |
| **A8** | 季节潮流 Lookbook / 多款混剪（图鉴收藏） | H1 / H7 / H4 | M5 或 M2；T1 / T2 / T4 | R5 / R2 / R6 / R7 | B3 / B2 / B6 / B1 |

- **打破默认绑定的正交混搭示范**：
  - **社区快剪 × `A4+A6` × `M3` 极简时间轴 × `B7` 剪刀 ASMR**：用干净黑白时间轴（「00:00 取号 → 12:00 完剪 ¥29 零推销」）配真实剪刀律动，降维打击同城大红大黄叫卖广告。
  - **高端沙龙 × `A2` 脸型诊断 × `M2+M3` 细线制图 × `B5` 钢琴**：以 1px 建筑制图感 SVG 比例线配 `Editorial Quint` 缓动，兼顾小红书高收藏干货与高客单审美壁垒。
  - **烫染店纯静图 × `A8+A7` 发色测评 × `M2` 杂志画布 + `R2` 拉帘 + `R3` 色卡 × `B2` Neo-Soul**：用 2.5D 视差与三阶段褪色色卡彻底消灭电子相册感。

### 轴 4：素材现实与 Cut Studio 动画承重（Asset Reality × Animation Load）

| 素材实况 (`reality_mode`) | 对应动效旋钮 5 (`footage_fallback_mode`) | 动画角色定位 [主] | Cut Studio 核心落地策略 |
| :--- | :--- | :--- | :--- |
| **实拍充裕** (`footage_rich`，6 段及以上多景别视频) | `Heavy Footage` | **克制赋能者**（隐形放大质感） | 动效做减法：重动作匹配切与 1 次核心揭示转场；高潮段强制清屏让位发丝；仅做保真级 `@cut/core` 调色 |
| **稀疏短片** (`sparse_clips`，1–3 段视频 + 若干静图) | `Sparse Clips` | **节奏扩充与焦点拆镜引擎** | 单段成品拆为全景 + wrapper 1.3x 局部特写 + 无口播 `0.72x` 慢放光泽回放；穿插定格 `R3` 诊断拉升信息密度 |
| **口播为主 + 少量 B-roll** (`talking_head_light_broll`) | `Sparse Clips` | **认知可视化与视觉刷新器** | 对齐 `transcript.json` 词级节点，每 4–6s 用 `R3` SVG 骨相图解、关键词弹卡、景别微切（100%↔112%）消除干聊感 |
| **纯静态照片 / 零实拍** (`stills_only` 或 `zero_footage_graphic_ai`) | `Photo-Only Ken Burns + Cutout Choreography` | **2.5D 全舞台视觉导演 [绝对主力]** | 前景人像分割 + 背景双速视差、焦点锁发顶的 Ken Burns（1.04–1.08x）、局部细节放大镜拆镜、`R2` 拉帘与 `M5` 撕纸/拍立得叠卡（零实拍则以动态排版、色卡与材质底纹主导） |

---

## 三、标准 `CreativeBrief` YAML Schema 与三轨只读隔离契约

### 3.1 Reference-Free `CreativeBrief` YAML Schema

Stage 2 先冻结第 1–6 段（**严禁写入任何参考视频名、模板编号或具体曲目名**），完成三轨轻量抽象选轴与双方案拍板后补全第 7 段统一编码锁（同步确定 `MotionDirectionSpec` 与 `BgmSpec`），通过五问校验再解锁 Stage 3 深度生产：

```yaml
schema_version: "1.1"
brief_id: "<string: e.g. brief_2026_salon_01>"
# 1. 平台与工程硬规格
meta:
  project_name: "<string>"
  platform: "<douyin | xiaohongshu | wechat_channels | instagram_reels | tiktok | multi>"
  aspect_ratio: "<9:16 | 3:4 | 16:9 | 1:1>"
  resolution: { width: 1080, height: 1920 }
  fps: 30
  target_duration_sec: { min: 20, ideal: 30, max: 35 }
  language: "zh-CN"
# 2. 门店商业画像（决定审美边界与信任机制）
salon_profile:
  positioning: "<community_quick_cut | barbershop | chain_trendy | luxury_designer | head_spa_wellness | color_perm_specialist>"
  price_tier: "<budget | mid | mid_high | luxury>"
  brand_personality: ["<3-4个抽象形容词: 如 克制, 专业, 松弛>"]
  signature_strengths: ["<客观工艺/服务事实>"]
  target_audience: { segment: "<人群画像>", core_pain_or_desire: "<核心发型/发质/头皮诉求>" }
  location_context: "<商圈地址或 null>"
# 3. 营销与转化目标
campaign_objective:
  primary_goal: "<local_group_buy | viral_growth | stylist_ip_trust | brand_prestige | seasonal_launch>"
  key_offer_or_claim: "<事实性权益或核心主张，无则 null>"
  cta_strategy: "<hard_offer | soft_save_share | dm_consult | brand_imprint | none>"
  cta_constraints: "<合规与调性限制，如禁用绝对化词或促销字眼>"
# 4. 素材现实审计（直接决定动画承重与兜底策略）
asset_inventory:
  reality_mode: "<footage_rich | sparse_clips | talking_head_light_broll | stills_only | zero_footage_graphic_ai>"
  media_summary:
    video_clip_count: 0
    still_image_count: 0
    has_before_after: true
    has_usable_diegetic_audio: false
    notable_subjects: ["<已有画面客观清单>"]
  voiceover_mode: "<existing_recording | tts_needed | on_screen_text_only | ambient_asmr_only>"
  brand_tokens_ref: { frame_md_present: false, logo_path: null, custom_fonts: [] }
  hair_color_fidelity_critical: false # true 时全片严禁改变发丝色相的偏色滤镜
# 5. 抽象创意意图（Stage 2 严禁出现参考片名或固定套路词）
creative_intent_abstract:
  emotional_arc: ["<3-4个递进情绪状态>"]
  pacing_profile: "<slow_immersive | steady_editorial | crisp_rhythmic | dynamic_contrast | escalating_build>"
  visual_temperament: { density_pref: "<minimal | balanced | rich>", color_mood: "<抽象色彩基调，服从发色保真红线>" }
  audio_temperament:
    music_role: "<foreground_driver | emotional_bed | minimal_accent | none_asmr_only>"
    sonic_mood_tags: ["<3-4个抽象听感标签>"]
    diegetic_sfx_priority: "<high | medium | low>"
    speech_density: "<dense | moderate | sparse | none>"
# 6. 硬约束与参考隔离声明
constraints_and_guardrails:
  must_include: ["<必须出现的客观要素>"]
  anti_patterns: ["<本项目明令封杀的刻板元素>"]
  platform_safe_zones: { title_safe_margin_pct: 10, avoid_bottom_pct: 35, avoid_right_pct: 22 } # 9:16 1080×1920: 抖音POI底35%(y≤1248px)/无POI 28%; 国内右22%(x≤840px)/多端28%(x≤780px); 小红书3:4(1080×1440)底12%(≈173px)/右12%
  reference_policy: { decoupled_mode: true, explicit_user_reference: null } # 仅显式复刻填 { source, borrowed_axis_only, discarded_axes }
# 7. Stage 2 双方案发散与统一编码锁（拍板并通过五问后冻结，驱动 Stage 3 三轨深度生产）
divergence_and_track_lock:
  divergence_required: true
  candidates:
    - { id: "dir_a", summary: "<主推方向>", codes: { archetype: "A?", hook: "H?", motion: "M?", typography: "T?", recipes: ["R?"], bgm: "B?" } }
    - { id: "dir_b", summary: "<反差破圈方向，至少3轴不同>", codes: { archetype: "A?", hook: "H?", motion: "M?", typography: "T?", recipes: ["R?"], bgm: "B?" } }
  locked_selection:
    direction_id: "dir_a"
    script_codes: { primary_archetype: "A?", secondary_archetype: null, hook: "H?" }
    motion_codes:
      base_grammar: "M?"
      typography: "T?"
      recipes: ["R?", "R?"]
      dials:
        cut_energy: "<Calm | Moderate | High-Octane>"
        graphic_density: "<Bare | Selective Callouts | Rich Layered>"
        reveal_mechanic: "<Hard Beat-Drop | Curtain Wipe | Slow Unveil | Multi-Angle Flash | Split-Compare>"
        easing_character: "<Snappy Expo | Elastic Pop | Editorial Quint | Linear Mechanical>"
        footage_fallback_mode: "<Heavy Footage | Sparse Clips | Photo-Only Ken Burns + Cutout Choreography>"
    bgm_codes: { primary_palette: "B?", alternate_palette: "B?", target_bpm: 100 }
```

### 3.2 三轨只读隔离契约（Per-Track Isolation Contract）

| 独立轨道与下游规范 | 只读白名单字段（Read-Only） | 隔离禁区（防跨轨偏见污染） | 独立交付物（Stage 2 轻量选轴 → Stage 3 深度生产） |
| :--- | :--- | :--- | :--- |
| **Track A · 脚本策略轨**<br>`references/script-framework.md` | `meta`、`salon_profile`、`campaign_objective`、`asset_inventory.media_summary` & `voiceover_mode`、`creative_intent_abstract.emotional_arc` / `pacing_profile` / `speech_density`、`constraints_and_guardrails` | 禁止预读 `R1–R8` 特效或预设爆改套路词；不得在无素材时杜撰实拍工序 | 选定 `A1–A8` + `H1–H8`、分镜节拍预算、口播/字幕文案、`transcript.json` 草案 |
| **Track B · 动画与视觉语法轨 [主]**<br>`references/animation-direction-and-packaging.md`<br>`references/animation-gsap-recipes.md` | `meta`、`salon_profile`、`asset_inventory`（全量，尤重 `reality_mode`、`brand_tokens_ref`、`hair_color_fidelity_critical`）、`creative_intent_abstract.pacing_profile` & `visual_temperament`、`constraints_and_guardrails` | 禁止照搬参考案例的贴纸/花字套装；禁止让动效遮挡颅顶/刘海/发尾轮廓 | 选定 `M1–M5` + 5 项旋钮 + `T1–T4` + `R1–R8`、7 层布局与安全区蓝图、调色保真规则 |
| **Track C · BGM 与声场规范轨**<br>`references/bgm-audio-spec.md` | `meta.platform` & `target_duration_sec`、`salon_profile.positioning` & `price_tier`、`asset_inventory.has_usable_diegetic_audio` & `voiceover_mode`、`creative_intent_abstract.emotional_arc` / `pacing_profile` / `audio_temperament`、`anti_patterns` | 禁止将理发默认绑定 `B1` 重低音电音；口播期禁止配中文/抢频歌词轨 | 选定 `B1–B8` 主备选、目标 BPM 网格、五段能量曲线、人声闪避与工艺 Foley 清单 |

---

## 四、反定式硬红线、发版前五问与非男发爆改对照示例

### 4.1 四大反定式思维硬红线（Anti-Stereotype Red Flags）

| 维度 | 常见刻板红灯（严禁惯性套用） | 业务伤害 | 开放式破局替代 |
| :--- | :--- | :--- | :--- |
| **叙事套路** | 万物皆「素人男发爆改明星脸」；千篇一律「家人们谁懂啊」；品牌片结尾硬塞抢购弹窗 | 稀释高客单调性；同质化话术前 2 秒即被划走；CTA 错配损毁收藏率 | 按 `A1–A8` 与 `H1–H8` 匹配真实痛点、比例美学、工艺沉浸或透明清单；CTA 严守 `primary_goal` |
| **视觉动效 [主]** | 无差别综艺爆炸花字；染发成品盖偏色滤镜；贴纸/字幕压住发际线与颅顶；静图做成呆板 PPT 淡入 | **色差引发染发客诉**；动画抢镜导致观众记不住发型；廉价包装拉低价位认知 | 发丝永远是第一主角；染发锁死 `hair_color_fidelity_critical`；成品揭晓留出清屏赏鉴窗；静图启用 2.5D 视差/拉帘/拼贴 |
| **BGM 声场** | 默认绑定 `B1` Phonk / 重低音神曲；BGM 拉满盖过口播或剪刀/水流原声；全片能量平直无呼吸 | 曲风与门店档位割裂赶走精准客群；丢失最稀缺的临场工艺信任感 | 依 `B1–B8` 匹配门店审美；口播段锁死纯器乐与闪避；优先保留真实工艺 Foley 与揭示前空拍 |
| **节奏素材** | 固定「3s 钩子 + 加速剪发 + 闪切变身」单一时钟；仅有几张照片却按 15 镜快切写脚本 | 破坏高端/疗愈松弛感；脱离素材导致后期返工或画面生硬重复 | 按 `pacing_profile` 编排快慢呼吸；成品高光保底充分停留；以 `reality_mode` 反推最自然剪辑密度 |

### 4.2 动笔写代码前「反定式自检五问」（Pre-Flight 5-Question Audit）

在创建或改写 `index.html` 与 `compositions/*.html` 之前，必须逐项通过以下五问，任一不通过即退回调整：

1. **去 Logo 定位辨识问**：把店名与 Logo 遮住后，仅看这套排版（`T1–T4`）、动效节奏（`M1–M5`）与 BGM（`B1–B8`），观众能否准确感知门店真实客单层级，而不会误认成另一类店？
2. **发丝主体与保真问**：文字、标注线与转场是否全程让位于头发轮廓与光泽？凡涉及发色展示，是否零偏色滤镜且高潮段留足清屏赏鉴窗？
3. **溯源去偏问**：脚本原型、动效旋钮与 BGM 风格是否全部可逐条溯源至 `CreativeBrief` 字段，而非惯性沿用爆款男发套路？
4. **素材现实匹配问**：面对 `stills_only` 或 `talking_head_light_broll`，动画是否真正扛起视觉主引擎；面对 `footage_rich`，动画是否做到克制不抢戏？
5. **平台安全与可读问**：核心文案、价格与诊断标注是否全部位于目标画幅安全区内（`9:16` `1080×1920` 抖音 POI 满足 `y ≤ 1248px`、中下段 `x ≤ 840px` / 多端 `x ≤ 780px`；小红书 `3:4` `1080×1440` 按底 `12%` ≈ `173px` 与右 `12%` 比例避让，绝不硬套 `672px` 底距），且中文停留时长满足一遍看清？

### 4.3 反定式双实例对照（完全跳出「男发爆改卡点」）

> **小红书 `3:4`（`1080×1440`）画幅安全区注记**：选用 `3:4` 竖版（如示例 A）时，所有字幕与包装须按比例避让底 `12%`（约 `173px`，即 `y ≤ 1267px`）与右 `12%`（约 `130px`，即 `x ≤ 950px`），SVG 同步设 `viewBox="0 0 1080 1440"`，**严禁直接沿用 `9:16` 的 `bottom: 672px` 绝对像素偏移**（会直撞人脸中区）。

#### 示例 A：高端日式头疗养发馆 · 实拍充裕 · 感官 ASMR 品牌片
```yaml
schema_version: "1.1"
brief_id: "brief_headspa_asmr_01"
meta: { project_name: "森息头疗-秋季解压体验", platform: "xiaohongshu", aspect_ratio: "3:4", resolution: { width: 1080, height: 1440 }, fps: 30, target_duration_sec: { min: 25, ideal: 35, max: 45 }, language: "zh-CN" }
salon_profile:
  positioning: "head_spa_wellness"
  price_tier: "mid_high"
  brand_personality: ["静谧", "科学疗愈", "克制"]
  signature_strengths: ["38°C恒温草本循环水疗", "微距头皮镜前后检测", "静音单间"]
  target_audience: { segment: "28-42岁高压职场人群", core_pain_or_desire: "头皮紧绷出油，周末想彻底放空" }
  location_context: "杭州滨江独立沿街空间"
campaign_objective: { primary_goal: "brand_prestige", key_offer_or_claim: "首体验含微距头皮检测", cta_strategy: "soft_save_share", cta_constraints: "禁用限时抢购等促销词" }
asset_inventory:
  reality_mode: "footage_rich"
  media_summary: { video_clip_count: 11, still_image_count: 2, has_before_after: true, has_usable_diegetic_audio: true, notable_subjects: ["恒温水流环淋", "蒸汽热敷", "头皮镜前后对照"] }
  voiceover_mode: "ambient_asmr_only"
  brand_tokens_ref: { frame_md_present: true, logo_path: "assets/brand-kit/logo.svg", custom_fonts: ["NotoSerifSC"] }
  hair_color_fidelity_critical: false
creative_intent_abstract:
  emotional_arc: ["紧绷抽离", "温热松弛", "轻盈通透"]
  pacing_profile: "slow_immersive"
  visual_temperament: { density_pref: "minimal", color_mood: "低饱和暖米白与柔和木调" }
  audio_temperament: { music_role: "minimal_accent", sonic_mood_tags: ["恒温水流原声前景", "留白环境音"], diegetic_sfx_priority: "high", speech_density: "none" }
constraints_and_guardrails:
  must_include: ["品牌Logo落款", "微距检测克制尾注"]
  anti_patterns: ["禁用重低音电音", "禁用闪白抖动", "禁用大号贴纸", "禁用脱发医疗违禁词"]
  platform_safe_zones: { title_safe_margin_pct: 10, avoid_bottom_pct: 12, avoid_right_pct: 12 } # 小红书3:4(1080×1440): 底≈173px / 右≈130px，绝不硬套9:16的672px底距
  reference_policy: { decoupled_mode: true, explicit_user_reference: null }
divergence_and_track_lock:
  divergence_required: true
  candidates:
    - { id: "dir_a", summary: "ASMR水流沉浸实录 + 极简衬线工序微标", codes: { archetype: "A6", hook: "H6", motion: "M4", typography: "T2", recipes: ["R7", "R8"], bgm: "B7" } }
    - { id: "dir_b", summary: "毛囊微距科学分屏对比 + 极简数据诊断卡", codes: { archetype: "A7", hook: "H3", motion: "M3", typography: "T3", recipes: ["R2", "R3", "R8"], bgm: "B5" } }
  locked_selection:
    direction_id: "dir_a"
    script_codes: { primary_archetype: "A6", secondary_archetype: "A3", hook: "H6" }
    motion_codes:
      base_grammar: "M4"
      typography: "T2"
      recipes: ["R7", "R8"]
      dials: { cut_energy: "Calm", graphic_density: "Bare", reveal_mechanic: "Slow Unveil", easing_character: "Editorial Quint", footage_fallback_mode: "Heavy Footage" }
    bgm_codes: { primary_palette: "B7", alternate_palette: "B5", target_bpm: 76 }
```

#### 示例 B：女性烫染专门店 · 纯手机静态照 · 换季发色 2.5D 图鉴
```yaml
schema_version: "1.1"
brief_id: "brief_color_lookbook_stills_02"
meta: { project_name: "秋冬免漂显白冷棕图鉴", platform: "douyin", aspect_ratio: "9:16", resolution: { width: 1080, height: 1920 }, fps: 30, target_duration_sec: { min: 18, ideal: 24, max: 30 }, language: "zh-CN" }
salon_profile:
  positioning: "color_perm_specialist"
  price_tier: "mid_high"
  brand_personality: ["审美在线", "真实不P色", "专业务实"]
  signature_strengths: ["全系免漂显白调色", "褪色不发黄", "肤色冷暖诊断"]
  target_audience: { segment: "20-32岁黄皮/橄榄皮职场与高校女性", core_pain_or_desire: "想显白但怕漂发伤发、怕掉成枯黄" }
  location_context: "成都春熙路工作室"
campaign_objective: { primary_goal: "seasonal_launch", key_offer_or_claim: "秋冬免漂定制染发含护理", cta_strategy: "dm_consult", cta_constraints: "引导存图并私信测冷暖皮，不喊低价" }
asset_inventory:
  reality_mode: "stills_only"
  media_summary: { video_clip_count: 0, still_image_count: 6, has_before_after: true, has_usable_diegetic_audio: false, notable_subjects: ["3款冷棕室内外成品照", "1组原生黑发对比照"] }
  voiceover_mode: "on_screen_text_only"
  brand_tokens_ref: { frame_md_present: false, logo_path: null, custom_fonts: [] }
  hair_color_fidelity_critical: true
creative_intent_abstract:
  emotional_arc: ["选色焦虑共鸣", "杂志翻阅惊喜", "可控变美行动"]
  pacing_profile: "crisp_rhythmic"
  visual_temperament: { density_pref: "balanced", color_mood: "中性浅灰白杂志底板衬托发丝原色，照片零偏色滤镜" }
  audio_temperament: { music_role: "foreground_driver", sonic_mood_tags: ["丝滑Neo-Soul", "都市律动", "清脆翻页感"], diegetic_sfx_priority: "medium", speech_density: "none" }
constraints_and_guardrails:
  must_include: ["3款色卡与30/60天褪色标", "免漂标注", "春熙路预约提示"]
  anti_patterns: ["严禁改变发色的滤镜", "禁用呆板PPT淡入", "禁用综艺贴纸", "避让抖音9:16底35%(y≤1248px)与右22%(x≤840px)"]
  platform_safe_zones: { title_safe_margin_pct: 10, avoid_bottom_pct: 35, avoid_right_pct: 22 } # 1080×1920: POI底35%(y≤1248px)/无POI 28%; 国内右22%(x≤840px)/多端28%(x≤780px)
  reference_policy: { decoupled_mode: true, explicit_user_reference: null }
divergence_and_track_lock:
  divergence_required: true
  candidates:
    - { id: "dir_a", summary: "杂志色卡画册 + 2.5D视差拉帘 + 显白度参数栏", codes: { archetype: "A8", hook: "H3", motion: "M2", typography: "T2", recipes: ["R2", "R3", "R7"], bgm: "B2" } }
    - { id: "dir_b", summary: "黄黑皮染发避坑对照 + 潮牌拍立得叠卡与色号贴纸快闪", codes: { archetype: "A7", hook: "H1", motion: "M5", typography: "T1", recipes: ["R5", "R6", "R8"], bgm: "B3" } }
  locked_selection:
    direction_id: "dir_a"
    script_codes: { primary_archetype: "A8", secondary_archetype: "A7", hook: "H3" }
    motion_codes:
      base_grammar: "M2"
      typography: "T2"
      recipes: ["R2", "R3", "R7", "R8"]
      dials: { cut_energy: "Moderate", graphic_density: "Selective Callouts", reveal_mechanic: "Curtain Wipe", easing_character: "Editorial Quint", footage_fallback_mode: "Photo-Only Ken Burns + Cutout Choreography" }
    bgm_codes: { primary_palette: "B2", alternate_palette: "B3", target_bpm: 100 }
```
