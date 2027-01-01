<div align="center">

<img src="docs/assets/logo.svg" width="112" alt="Cut 图标" />

# Cut

**自托管的 AI 视频剪辑工作室**

用 HTML / CSS / GSAP 描述画面，让 AI Agent 直接在时间轴上动手，<br />
画布上的改动可以先预演，再由你决定是否落地。

[![Desktop build](https://img.shields.io/github/actions/workflow/status/junzhij/cut/desktop-mac.yml?branch=main&style=flat-square&label=desktop%20build&logo=githubactions&logoColor=white)](https://github.com/junzhij/cut/actions/workflows/desktop-mac.yml)
[![Release](https://img.shields.io/github/v/release/junzhij/cut?include_prereleases&style=flat-square&label=release&logo=apple&logoColor=white)](https://github.com/junzhij/cut/releases)
[![Last commit](https://img.shields.io/github/last-commit/junzhij/cut?style=flat-square&logo=git&logoColor=white)](https://github.com/junzhij/cut/commits/main)
[![Stars](https://img.shields.io/github/stars/junzhij/cut?style=flat-square&logo=github)](https://github.com/junzhij/cut/stargazers)
[![Issues](https://img.shields.io/github/issues/junzhij/cut?style=flat-square)](https://github.com/junzhij/cut/issues)
[![License](https://img.shields.io/badge/license-Apache--2.0-D22128?style=flat-square&logo=apache&logoColor=white)](LICENSE)
[![Self-hosted](https://img.shields.io/badge/self--hosted-3EE6AE?style=flat-square)](#快速开始)
[![i18n](https://img.shields.io/badge/i18n-中文%20%7C%20English-4C6FFF?style=flat-square)](#亮点)

[![Bun](https://img.shields.io/badge/Bun-runtime-14151A?style=flat-square&logo=bun&logoColor=FBF0DF)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![React](https://img.shields.io/badge/React-19-149ECA?style=flat-square&logo=react&logoColor=white)](https://react.dev)
[![Vite](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![Hono](https://img.shields.io/badge/Hono-4-E36002?style=flat-square&logo=hono&logoColor=white)](https://hono.dev)
[![SQLite](https://img.shields.io/badge/SQLite-FTS5-003B57?style=flat-square&logo=sqlite&logoColor=white)](https://sqlite.org)
[![Electron](https://img.shields.io/badge/Electron-45-47848F?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org)

[![GSAP](https://img.shields.io/badge/GSAP-3.15-0AE448?style=flat-square&logo=greensock&logoColor=white)](https://gsap.com)
[![WebGL](https://img.shields.io/badge/WebGL-13_shader_transitions-990000?style=flat-square&logo=webgl&logoColor=white)](packages/shader-transitions)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-encoding-007808?style=flat-square&logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![Chromium](https://img.shields.io/badge/Chromium-frame_capture-4285F4?style=flat-square&logo=googlechrome&logoColor=white)](https://www.chromium.org)
[![MCP](https://img.shields.io/badge/MCP-16_studio_%2B_27_app_tools-6E56CF?style=flat-square&logo=modelcontextprotocol&logoColor=white)](#mcp-工具)
[![Registry](https://img.shields.io/badge/registry-461_items-FFB224?style=flat-square)](registry)

[亮点](#亮点) · [快速开始](#快速开始) · [Agent](#ai-agent) · [MCP](#mcp-工具) · [架构](#架构) · [配置](#配置) · [桌面端](#桌面端) · [开发](#开发)

</div>

![Cut 工作台：左侧 Agent 对话，中间画布与播放器，右侧属性面板，下方时间轴](docs/assets/studio.webp)

## Cut 是什么

在 Cut 里，一条视频就是一个网页：`index.html` 定义图层，GSAP 时间轴定义动效，Chromium 逐帧截取画面，FFmpeg 编码成片。

这样做有两个直接的好处：

- **Agent 能真正改片子。** 它编辑的是源码，而不是一段无法修改的生成视频。文字、颜色、位置、关键帧都可以单独调整。
- **你随时能接手。** 同一个工程既可以对话修改，也可以在画布上拖拽、在时间轴上调关键帧，或者直接改代码。

Cut 运行在你自己的机器上，工程、素材库和数据库都保存在本地。对话内容会发送给你所选 Agent 背后的模型服务商。

## 亮点

### 改动先预演，再落地

Agent 通过 Studio 工具修改画面时，画布上会先出现半透明的预演图层，标出目标位置、尺寸和内容。

| 模式 | 行为 |
| :-- | :-- |
| **极速预演** | 短暂展示后自动执行，看到不对按 <kbd>D</kbd> 或 <kbd>Esc</kbd> 拦下 |
| **逐步审批** | 每一步都等你确认：<kbd>A</kbd> 接受，<kbd>D</kbd> 拒绝 |

Agent 直接编辑源码文件时不经过画布预演，由会话权限控制，并可以按轮撤销。

![逐步审批模式：画布上显示标题的预演位置，等待用户接受或拒绝](docs/assets/rehearsal.webp)

### 完整的剪辑工作台

- **时间轴**：多轨片段、关键帧、缓动曲线、吸附与缩略图
- **画布**：选中、拖拽、缩放、旋转，配合标尺、参考线和网格
- **批注**：在画面上涂鸦、打点或框选一段时间，连同截图一起交给 Agent
- **属性面板**：文字、调色、音频效果、裁剪、变量与图层
- **四种起点**：一句话描述、参考视频、脚本，或者空白工程

### 跨项目素材库

![全局资源库：按类型筛选、预览并编辑素材元数据](docs/assets/library.webp)

- 集中管理视频、音频、图片、SVG、字体和参考片
- 可以直接挂载本地目录，自动建立索引
- 基于 SQLite FTS5 的中英文全文检索，支持标签、描述和文件夹说明
- 品牌套件统一保存配色、字体和 Logo，可应用到任意工程

### 开箱可用的动效资产

| 资产 | 数量 | 说明 |
| :-- | --: | :-- |
| 组件 | 239 | 文字动效、光标、转场、字幕样式、数据图表等 |
| 区块 | 213 | 可直接插入的完整场景 |
| 示例工程 | 9 | 从瑞士网格到路径追踪 3D |
| 着色器转场 | 13 | `domain-warp`、`sdf-iris`、`gravitational-lens`、`light-leak` 等 |
| Agent 技能 | 13 | 合成规范、媒体处理、Remotion 迁移、风格提取等 |

### 每一轮都能撤销

每轮对话前后都会用独立的影子 Git 仓库记录快照，可以按轮查看差异并回滚，不会碰到工程自己的 Git 历史。

## 快速开始

### 环境要求

| 依赖 | 用途 | 是否必需 |
| :-- | :-- | :-: |
| [Bun](https://bun.sh) 1.3+ | 运行时与包管理 | ✅ |
| [Node.js](https://nodejs.org) 22.19+（推荐 24 LTS） | 构建脚本与渲染引擎 | ✅ |
| Chromium 或 Chrome | 预览截图与逐帧渲染 | ✅ |
| FFmpeg / FFprobe | 编码与媒体分析 | ✅ |
| Git | 快照与撤销 | ✅ |
| 任一 [Agent CLI](#ai-agent) | AI 对话编辑 | 推荐 |
| whisper.cpp 或 sherpa-onnx | 本地语音转写 | 可选 |

### 安装与启动

```bash
git clone https://github.com/junzhij/cut.git && cd cut
```

```bash
bun install
```

```bash
bun run build:runtime && bun run build
```

```bash
bun run start
```

打开 <http://127.0.0.1:4310>，用访问令牌解锁。令牌会在首次启动时打印到终端，并保存在 `~/.cut/auth.token`。

进入「设置」可以查看各项依赖和 Agent 的就绪状态。

### 第一条视频

1. 在首页选择画幅和时长，写一句画面描述，点击创建。
2. 在左侧对话里继续调整。输入 <kbd>@</kbd> 引用图层或素材，<kbd>#</kbd> 指定工具，<kbd>/</kbd> 调用技能。
3. 点击「导出」，选择 MP4、WebM、MOV 或 GIF。

### 常用快捷键

| 快捷键 | 功能 |
| :-- | :-- |
| <kbd>⌘/Ctrl</kbd> + <kbd>K</kbd> | 命令面板 |
| <kbd>⌘/Ctrl</kbd> + <kbd>J</kbd> | 全局统筹 Agent |
| <kbd>⌘/Ctrl</kbd> + <kbd>`</kbd> | 终端 |
| <kbd>Enter</kbd> | 发送；Agent 运行中则插入当前轮 |
| <kbd>⌘/Ctrl</kbd> + <kbd>Enter</kbd> | Agent 运行中排队到下一轮 |
| <kbd>V</kbd> / <kbd>D</kbd> / <kbd>C</kbd> / <kbd>R</kbd> | 选择 / 涂鸦 / 打点 / 区间 |

## AI Agent

Cut 不内置模型，而是驱动你本机已经安装并登录的命令行 Agent：

| Agent | 命令 | 登录方式 |
| :-- | :-- | :-- |
| Claude Code | `claude` | 沿用 CLI 登录状态，或在设置中填写密钥 |
| Codex CLI | `codex` | 同上 |
| Antigravity | `agy` | 同上 |
| OpenCode | `opencode` | 同上 |
| 内置沙盒 | 无需安装 | 确定性的演示 Agent，仅开发模式可用 |

每个会话可以单独选择 Agent、模型、思考强度和权限：

- **自动**：放行工程编辑和 Studio 工具
- **询问**：敏感操作前在对话里确认
- **完全权限**：不限制宿主机执行，请只在信任的环境中使用

除了工程内的会话，还有一个「全局统筹」Agent，负责整理素材库、创建工程，并把任务派发给各个工程。

## MCP 工具

Cut 通过 [Model Context Protocol](https://modelcontextprotocol.io) 向 Agent 提供两组工具。

<details>
<summary><b>Studio 工具（16 个）</b>：面向单个工程的画面与时间轴</summary>

| 类别 | 工具 |
| :-- | :-- |
| 观察 | `studio_look` `studio_inspect` `studio_frames` `studio_layout_snapshot` `studio_diagnose` |
| 编辑 | `studio_select` `studio_set_text` `studio_set_style` `studio_transform` |
| 时间 | `studio_seek` `studio_playback` `studio_timeline_markers` |
| 媒体与输出 | `studio_media_info` `studio_audio_markers` `studio_render_preview` `studio_export` |

</details>

<details>
<summary><b>应用级工具 <code>cut_app</code>（27 个）</b>：面向素材库、动效、品牌与工程管理</summary>

| 类别 | 工具 |
| :-- | :-- |
| 素材库 | `library_list_folders` `library_search` `library_get_item` `library_preview` `library_import_to_project` `library_save_from_project` `library_manage_folder` `library_update_item` `library_audit` `library_batch_organize` `library_ingest_files` `library_manage_roots` |
| 动效 | `motion_search` `motion_get` `motion_insert` |
| 品牌 | `brand_list_kits` `brand_get_kit` `brand_upsert_kit` |
| 工程 | `project_list` `project_get` `project_manage` `project_list_resources` `project_references` `project_brand` `project_script` `project_list_sessions` `project_dispatch_task` |

</details>

### 每个 Agent 能用哪一组

| Agent | Studio 工具 | `cut_app` | 接入方式 |
| :-- | :-: | :-: | :-- |
| 工程会话中的 Claude Code、Codex、Antigravity、OpenCode | ✅ | ✅ | Cut 自动配置 |
| 「全局统筹」Agent | | ✅ | Cut 自动配置 |
| 在 Cut 之外运行的 Agent | | ✅ | 见[接入外部 Agent](#接入外部-agent) |

每个工程的 `CLAUDE.md` 和 `AGENTS.md` 说明了各个工具的用途和常见步骤，由 Cut 自动写入和更新。

### 让 Agent 使用现成动效

动效的说明通过工具读取，Agent 不需要用命令行翻找模板文件：

1. `motion_search` 按用途查找，返回名称、用途、标签、画幅和时长。
2. `motion_get` 读取一个动效的全部参数、默认值、预览图，以及设计说明（适用场景、时间节拍、图层、缓动、哪些能改）。
3. `motion_insert` 复制到工程并放上时间轴，同时填入文字、颜色等参数。

查到的条目有三种用法：

- **直接插入**：换文字、颜色和素材就能用。
- **仅供参考**：带「仅供参考」标签。Agent 借鉴它的节奏、构图和做法，用你的实拍素材重做，默认不会原样插入。
- **做法**：写给 Agent 的文字步骤，用于光靠代码说不清的效果。例如字幕穿过人物，要先抠像，再把字夹在背景和人物之间。

抠像目前没有内置在 Cut 里，Agent 会用 `npx hyperframes remove-background`，需要电脑上有 Node，第一次使用要联网下载约 170 MB 的模型。

动效来自「模板市场」中启用的来源。只想参考风格时，调用前两个工具即可，工程不会改变。

### 接入外部 Agent

保持 Cut 运行，在仓库根目录执行：

```bash
claude mcp add cut_app -e CUT_MCP_SERVER_URL="http://127.0.0.1:4310" -- bun "$PWD/packages/mcp-studio/dist/cli.js" --scope=app
```

「设置」中的「应用级 MCP 外部接入」提供 Claude Code、Claude Desktop、Codex 和 Antigravity 的现成配置，可以直接复制。

## 架构

```mermaid
flowchart TB
  subgraph client["客户端"]
    web["Web 工作台<br/>React · Zustand"]
    desktop["桌面端<br/>Electron"]
  end

  subgraph host["Cut Server · Bun + Hono"]
    api["REST · WebSocket · SSE"]
    bridge["Agent Bridge"]
    mcp["MCP Router"]
    git["影子 Git 快照"]
    db[("SQLite")]
  end

  subgraph engine["渲染引擎"]
    studio["Studio Server"]
    producer["Producer"]
    chromium["Chromium 逐帧截取"]
    ffmpeg["FFmpeg 编码"]
  end

  agents["Agent CLI<br/>Claude · Codex · Antigravity · OpenCode"]
  output(["MP4 · WebM · MOV · GIF"])

  desktop --> web
  web <--> api
  api --> bridge
  bridge <--> agents
  agents --> mcp
  mcp <-->|预演与审批| web
  mcp --> studio
  api --> db
  bridge --> git
  api --> studio
  studio --> producer --> chromium --> ffmpeg --> output
```

<details>
<summary><b>目录结构</b></summary>

```text
cut/
├── packages/
│   ├── web/                 # 工作台前端
│   ├── server/              # HTTP / WebSocket 服务、数据库、鉴权、素材库
│   ├── agent-bridge/        # Agent CLI 适配与会话编排
│   ├── mcp-studio/          # MCP stdio 入口
│   ├── desktop/             # Electron 桌面端
│   ├── shared/              # 前后端共享类型与工具定义
│   │
│   ├── studio/              # 画布、时间轴、属性面板组件
│   ├── studio-server/       # 预览、源码写回、缩略图与渲染接口
│   ├── core/                # 合成模型、编译器与浏览器运行时
│   ├── engine/              # 逐帧截取与编码
│   ├── producer/            # 端到端渲染管线
│   ├── player/              # 可嵌入的播放器组件
│   ├── sdk/                 # 无界面的合成编辑引擎
│   ├── shader-transitions/  # WebGL 着色器转场
│   ├── parsers/ · lint/     # 解析与合成规范检查
│   └── share/               # 回环来源校验与字体辅助
├── registry/                # 组件、区块与示例工程
├── themes/                  # 主题样式
└── .agents/skills/          # Agent 技能
```

</details>

### 合成长什么样

```html
<div id="root" data-composition-id="main" data-start="0" data-duration="5"
     data-width="1920" data-height="1080" data-fps="30">
  <h1 id="title" class="clip" data-start="0.5" data-duration="4.5" data-track-index="0">
    Motion, written in code.
  </h1>
</div>

<script>
  window.__timelines = window.__timelines || {};
  const tl = gsap.timeline({ paused: true });
  tl.fromTo("#title", { opacity: 0, y: 60 }, { opacity: 1, y: 0, duration: 0.9, ease: "power3.out" }, 0.5);
  window.__timelines["main"] = tl;
</script>
```

时间轴保持暂停，由播放器和渲染器按时间点定位，所以预览与导出使用的是同一份画面定义。

## 配置

所有配置都有默认值，通过环境变量覆盖：

| 变量 | 默认值 | 说明 |
| :-- | :-- | :-- |
| `CUT_HOST` | `127.0.0.1` | 监听地址 |
| `CUT_PORT` | `4310` | 监听端口 |
| `CUT_HOME_DIR` | `~/.cut` | 数据库、令牌、快照等数据的根目录 |
| `CUT_PROJECTS_DIR` | `~/.cut/projects` | 托管工程目录 |
| `CUT_AUTH_TOKEN` | 首次启动自动生成 | 指定访问令牌 |
| `CUT_ALLOWED_HOSTS` | 仅本机 | 额外允许的主机名，逗号分隔 |
| `CUT_FS_ROOTS` | 用户主目录与工程目录 | 允许浏览和挂载的目录 |
| `CUT_CHROMIUM_PATH` | 自动查找 | Chromium 可执行文件 |
| `HYPERFRAMES_FFMPEG_PATH` | 自动查找 | FFmpeg 可执行文件 |
| `CUT_WHISPER_BIN` / `CUT_PARAKEET_BIN` | 自动查找 | 本地语音转写程序 |

<details>
<summary><b>更多变量</b></summary>

| 变量 | 说明 |
| :-- | :-- |
| `CUT_DB_PATH` | SQLite 数据库文件 |
| `CUT_AUTH_TOKEN_FILE` | 令牌文件位置 |
| `CUT_SETTINGS_KEY_FILE` | 设置加密密钥文件 |
| `CUT_LIBRARY_DIR` / `CUT_BRAND_KITS_DIR` | 素材库与品牌套件目录 |
| `CUT_TEMPLATE_SOURCES_DIR` | 模板市场来源的下载目录，默认 `~/.cut/template-sources` |
| `CUT_SNAPSHOTS_DIR` | 影子 Git 快照目录 |
| `CUT_SKILLS_DIR` / `CUT_REGISTRY_DIR` | 技能与组件库目录 |
| `CUT_ASR_CACHE_DIR` | 语音模型缓存目录 |
| `HYPERFRAMES_FFPROBE_PATH` | FFprobe 可执行文件 |
| `CUT_ENABLE_SANDBOX` | 设为 `1` 时启用内置沙盒 Agent |

</details>

### 安全须知

- 服务默认只监听本机，所有数据接口都需要令牌。
- 登录后的用户可以打开终端，并让 Agent 执行命令，因此**访问令牌等同于这台机器的操作权限**。
- 需要远程访问时，优先使用桌面端的 SSH 隧道；若要对外开放端口，请放在 HTTPS 反向代理之后。
- 在设置中填写的密钥使用 AES-256-GCM 加密保存。

## 桌面端

桌面端支持三种连接方式：

| 方式 | 说明 |
| :-- | :-- |
| 本地引擎 | 在本机启动内置的 Cut 服务 |
| 远程地址 | 连接已经部署好的 Cut 服务 |
| SSH 工作站 | 自动建立 SSH 隧道，连接远程 Linux 主机 |

macOS 安装包（Apple 芯片，需要 macOS 13 或更高版本）在 [Releases](https://github.com/junzhij/cut/releases) 下载。目前的安装包没有经过 Apple 公证，首次打开需要到「系统设置 → 隐私与安全性」点「仍要打开」。

从 0.4.0 起不再提供 Intel Mac 安装包，Intel Mac 可以继续使用 [0.3.1](https://github.com/junzhij/cut/releases/tag/desktop-v0.3.1)。

本地开发运行：

```bash
bun run --cwd packages/desktop dev
```

## 开发

先完成[安装与启动](#安装与启动)中的安装和构建，然后在两个终端里分别启动服务端和前端。前端地址为 <http://127.0.0.1:5173>，支持热更新。

```bash
bun run dev
```

```bash
bun run dev:web
```

| 命令 | 作用 |
| :-- | :-- |
| `bun run build:runtime` | 构建字体与浏览器运行时 |
| `bun run build:engine` | 构建渲染引擎相关包 |
| `bun run build` | 构建 MCP 入口与前端 |
| `bun run typecheck` | 类型检查 |
| `bun run test` | 运行应用层测试 |

<details>
<summary><b>运行测试前需要知道的事</b></summary>

- 浏览器端到端测试使用构建后的 `packages/web/dist`，修改前端后先执行 `bun run build:web`。
- 部分服务端测试写死了 `/usr/bin/chromium` 和作者本机的仓库路径，在其他环境需要先建立对应的链接。
- 桌面端端到端测试需要 Electron 程序本体，先在 `packages/desktop` 下执行一次 `bunx install-electron`。
- 端到端测试比较吃资源，同时运行多个文件时可能超时。
- Studio 与引擎包使用 Vitest，需要先执行 `bun run build:engine`，再到对应包目录下运行。

</details>

### 发布桌面版

[发布工作流](.github/workflows/desktop-mac.yml)会构建 Apple 芯片的安装包，实际启动一次确认可用，再创建 GitHub Release。

| 触发方式 | 结果 |
| :-- | :-- |
| 修改 `packages/desktop/package.json` 的 `version` 并合入 `main` | 自动发布正式版 |
| 推送与版本号一致的标签，例如 `desktop-v0.4.0` | 发布该标签对应的版本 |
| 在 Actions 页面手动运行并勾选 `publish` | `main` 发布正式版，其他分支发布 beta 预发布版 |
| Pull Request | 只构建和测试，不发布 |

同一个版本号只会发布一次。配置 `CSC_LINK` 和 `APPLE_*` 仓库密钥后，会改用 Apple 证书签名并公证。

## 致谢与许可

渲染引擎、Studio 组件和组件库源自 [HyperFrames](https://github.com/heygen-com/hyperframes)（Apache-2.0），并在此基础上做了修改。完整的修改说明与许可文本见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，`registry/` 中部分素材附带各自的许可文件。

Cut 自身代码以 [Apache License 2.0](LICENSE) 发布，与上游一致：可以使用、修改和分发（包括商用），分发时请保留许可证与版权声明。
