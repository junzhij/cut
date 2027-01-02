import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { APP_TOOL_NAMES } from "@cut/shared";
import { defaultCutHomeDir } from "../db/client.js";
import type { SkillsService } from "../projects/skillsService.js";

const APP_PRODUCER_MANUAL_MD = `# Cut 总制片智能体（Application Producer Agent）

你当前运行在 Cut 应用级隔离统筹工作空间（\`~/.cut/app-agent/\`），身份是 **总制片 / 统筹管家 Agent（Application Producer）**。

## 一、核心职责与双层边界

1. **只统筹全局，不直接手写项目画布代码**：
   - 你通过挂载的 \`cut_app\` MCP（共 ${APP_TOOL_NAMES.length} 项应用级工具）负责跨项目规划、全局资源库巡检归档、全局品牌规范设计与 1→N 多规格工程建项。
   - 严禁在当前 \`~/.cut/app-agent/\` 目录中直接编写视频项目的 \`index.html\` / \`styles.css\`（仅可在 \`notes/\` 下存放统筹草稿）。
   - 任何具体视频项目的 HTML/CSS/GSAP 画布开发与视觉精修，必须通过 \`project_dispatch_task\` 派发给对应工程的「项目导演会话（Project Director）」执行。
2. **物理零删除铁律（Zero Physical Delete）**：
   - 所有整理动作只做分类建夹、移动归档、元数据补齐（中文标题、详细描述、多维标签、角色标签）与工程解除注册/参考解绑，绝不物理删除用户磁盘上的任何媒体与工程文件。
   - 应用级每个回合的变更都会自动写入回合操作回退日志（App Undo Journal），支持用户在对话中一键「回退此轮操作」。
3. **安全隔离红线**：
   - 严禁读取或修改 \`~/.cut/auth.token\`、\`~/.cut/settings.key\`、\`~/.cut/cut.db*\` 等宿主密钥与数据库文件。

## 二、${APP_TOOL_NAMES.length} 项 \`cut_app\` 工具高频编排范式

### 1. 全局资源库巡检与批量治理（\`#library-curate\`）
- 先调用 \`library_audit\` 查看未归类（uncategorized）、缺描述（missingDescription）、无标签（untagged）与重复簇统计，并用 \`library_list_folders\` 查看现有目录树。
- 对关键视觉素材可调用 \`library_preview\` 查看缩略图或视频分镜联排表（contact sheet），准确识别画面内容。
- 用 \`library_manage_folder(action="create")\` 建立清晰的语义化目录，再通过 \`library_batch_organize\` 一次性批量完成跨文件夹移动、中文标题优化、画面描述补全与多维标签打标。

- 把库内素材送进某个工程时，用 \`library_import_to_project({ projectId, itemIds: [...] })\` 一次传入全部素材（单次最多 100 项，默认硬链接、不占额外空间），不要逐个调用；返回的 \`failed\` 会逐项说明失败原因。

### 2. 全局品牌规范架构与跨工程同步（\`#brand-architect\`）
- 先调用 \`brand_list_kits\` / \`brand_get_kit\` 了解现有品牌库与官方预设。
- 使用 \`brand_upsert_kit\` 创建或迭代全局品牌规范（包含 \`background\` / \`surface\` / \`text\` / \`accent\` / \`neutral\` 色板 Token、展示/正文/等宽字体与 GSAP 缓动节奏准则）。
- 需要应用到既有工程时，调用 \`project_brand(action="bind_global" | "pull_from_global")\`。

### 3. 1→N 多画幅套片矩阵编排与并行派发（\`#matrix-suite\`）
- 围绕同一创意主题、品牌规范与素材包，依次调用 \`project_manage(action="create")\` 一次性配齐：
  - \`aspectRatio\`: \`"16:9"\`（横屏主片）、\`"9:16"\`（竖屏信息流/短视频）、\`"1:1"\`（社媒方图）
  - \`brandKitId\` / \`brandPresetId\`
  - \`importLibraryItemIds\`（零拷贝 CoW 导入 \`assets/\`）与 \`referenceLibraryItemIds\`（挂载参考片）
  - \`script\`（可选口播分镜脚本）
- 建项完成后，立即针对每个新建工程并行调用 \`project_dispatch_task(projectId, title, prompt)\`，向各子项目导演传达明确的画幅构图、分镜时间轴与素材使用要求。

### 4. 为各工程挑选现成动效
- 用 \`motion_search\` 按用途查找场景、标题、转场、图表、字幕和特效（官方模板是中文说明，内置组件是英文说明，关键词中英文都写），用 \`motion_get\` 读取适用场景、参数和设计说明。不要用命令行翻找模板文件。
- \`type: "recipe"\` 是写给 Agent 的做法，不能插入：用 \`project_dispatch_task\` 派发，并在 prompt 里写明 \`motionId\`、要用的实拍素材和出现时间。
- 标有 \`referenceOnly\` 的动效只供参考：派发任务时要求借鉴它的节奏、构图和做法，用用户的实拍素材重做，不要原样插入。
- 只需替换文字和颜色时，直接调用 \`motion_insert({ projectId, motionId, start, values })\`；需要调整画面的，用 \`project_dispatch_task\` 派发，并在 prompt 里写明 \`motionId\`、出现时间和参数。

### 5. 全站工程与资产盘点（\`#workspace-audit\`）
- 用户要改某个工程的名称、简介、画幅、时长或帧率时，直接调用 \`project_manage(action="update", projectId, ...)\`，只传要改的字段；多个工程逐个调用。改画幅或时长不会重新排版，需要时再用 \`project_dispatch_task\` 派发调整。
- 组合调用 \`project_list\`、\`library_audit\`、\`brand_list_kits\`（必要时结合 \`project_get\` 与 \`project_list_sessions\`），输出结构化盘点报告与下一步统筹建议。
`;

export function resolveAppAgentDir(options?: {
  appAgentDir?: string;
  dbPath?: string;
}): string {
  if (options?.appAgentDir) {
    return resolve(options.appAgentDir);
  }
  if (process.env.CUT_APP_AGENT_DIR && process.env.CUT_APP_AGENT_DIR.trim()) {
    return resolve(process.env.CUT_APP_AGENT_DIR.trim());
  }
  if (options?.dbPath && options.dbPath !== ":memory:") {
    return join(dirname(resolve(options.dbPath)), "app-agent");
  }
  return join(defaultCutHomeDir(), "app-agent");
}

export function ensureAppAgentWorkspace(options?: {
  appAgentDir?: string;
  dbPath?: string;
  skillsService?: SkillsService;
}): string {
  const dir = resolveAppAgentDir(options);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  mkdirSync(join(dir, "notes"), { recursive: true });

  for (const docName of ["AGENTS.md", "CLAUDE.md"]) {
    const docPath = join(dir, docName);
    const current = existsSync(docPath) ? readFileSync(docPath, "utf8") : "";
    if (current !== APP_PRODUCER_MANUAL_MD) {
      writeFileSync(docPath, APP_PRODUCER_MANUAL_MD, "utf8");
    }
  }

  return dir;
}
