import type {
  AgentProviderId,
  AgentStatusInfo,
  AgentTurn,
  BrandColorRole,
  BrandKitPreset,
  CutLocale,
  MediaToolHealthItem,
  MediaToolHealthStatus,
  PermissionDecision,
  WorkflowToolDefinition,
} from "@cut/shared";
import { useUiStore } from "../stores/uiStore";

export type { CutLocale };

export interface HomeStarterTemplate {
  id: string;
  label: string;
  badge: string;
  aspectRatio: "16:9" | "9:16" | "1:1";
  duration: number;
  brandPresetId: string;
  mode: "make" | "script";
  prompt: string;
  script?: string;
}

export interface ChatStarterPrompt {
  id: string;
  label: string;
  badge?: string;
  desc?: string;
  prompt: string;
}

export const APP_CHAT_STARTERS_ZH: readonly ChatStarterPrompt[] = [
  {
    id: "matrix-suite",
    label: "1→N 多画幅发布套片",
    badge: "16:9 + 9:16",
    desc: "围绕同一主题一次性建立横屏主片与竖屏预告工程，并并行派发子项目导演制作",
    prompt:
      "围绕「新品 AI 视频引擎发布」创建 16:9 横屏主片与 9:16 竖屏预告两个多规格套片项目，并并行派发给各自的项目导演会话完成画面与动效制作。",
  },
  {
    id: "library-curate",
    label: "全局素材库巡检归档",
    badge: "零物理删除",
    desc: "自动巡检未归类/缺描述素材，建立分类目录并批量补齐中文标题、画面描述与标签",
    prompt:
      "巡检全局资源库中未归类或缺少描述的素材，建立语义化分类文件夹，并批量补齐规范的中文标题、画面描述与检索标签。",
  },
  {
    id: "brand-architect",
    label: "创建品牌规范并建项",
    badge: "色板 + 建项",
    desc: "设计一套全局品牌色板与动效规范入库，并立即创建绑定该品牌的新视频工程",
    prompt:
      "在全局品牌库创建一套「曜石脉冲」高对比科技风品牌规范（含深曜底色、翡翠绿强调色与利落缓动准则），并新建一个绑定该品牌的 16:9 发布片工程派发制作。",
  },
  {
    id: "workspace-audit",
    label: "跨项目资产与进度盘点",
    badge: "全局体检",
    desc: "汇总所有视频工程的画幅规格、品牌绑定、参考片与全局素材库健康度报告",
    prompt:
      "盘点当前工作空间内所有视频工程的画幅规格、品牌挂载情况与全局资源库健康缺口，并给出下一步整理与创作建议。",
  },
];

export const APP_CHAT_STARTERS_EN: readonly ChatStarterPrompt[] = [
  {
    id: "matrix-suite",
    label: "1→N Multi-Aspect Suite",
    badge: "16:9 + 9:16",
    desc: "Scaffold coordinated flagship & vertical projects and dispatch parallel directors",
    prompt:
      "Create a coordinated 16:9 flagship launch project and 9:16 vertical teaser project for \"AI Video Engine Launch\" and dispatch parallel project director tasks.",
  },
  {
    id: "library-curate",
    label: "Audit & Curate Library",
    badge: "Zero Delete",
    desc: "Audit uncategorized/untagged assets, create folders, and batch-enrich metadata",
    prompt:
      "Audit uncategorized and missing-description assets in the Global Library, create clean folders, and batch organize titles, descriptions, and tags.",
  },
  {
    id: "brand-architect",
    label: "Design Brand Kit & Project",
    badge: "Brand + Build",
    desc: "Create a cohesive Global Brand Kit and scaffold a bound video project",
    prompt:
      "Create a new Global Brand Kit \"Obsidian Pulse\" with high-contrast dark tokens and snappy GSAP motion rules, then create and dispatch a bound 16:9 project.",
  },
  {
    id: "workspace-audit",
    label: "Cross-Project Inventory",
    badge: "Audit",
    desc: "Summarize all projects, brand bindings, and global asset library health",
    prompt:
      "Audit all current video projects, bound brand kits, and Global Library health gaps, then summarize actionable next steps.",
  },
];

export const HOME_STARTERS_ZH: readonly HomeStarterTemplate[] = [
  {
    id: "launch-film",
    label: "产品发布片",
    badge: "16:9 · 10s",
    aspectRatio: "16:9",
    duration: 10,
    brandPresetId: "obsidian-studio",
    mode: "make",
    prompt:
      "制作一支 10 秒深色极简科技感产品发布片：0-3s 居中大字震撼入场并带微光网格背景，3-7s 展示三项核心能力卡片依次弹出，7-10s 品牌标识与行动号召定格收尾，整体节奏利落干脆。",
  },
  {
    id: "vertical-reel",
    label: "竖屏口播爆款",
    badge: "9:16 · 15s",
    aspectRatio: "9:16",
    duration: 15,
    brandPresetId: "biennale-yellow",
    mode: "make",
    prompt:
      "制作一支 15 秒 9:16 竖屏信息流短视频：明黄海报风大字标题开场，分段卡点呈现核心观点与高对比关键词动效，底部预留清晰动态字幕区，适合抖音/视频号/小红书传播。",
  },
  {
    id: "data-explainer",
    label: "数据动效科普",
    badge: "16:9 · 15s",
    aspectRatio: "16:9",
    duration: 15,
    brandPresetId: "electric-cobalt",
    mode: "make",
    prompt:
      "制作一支 15 秒数据可视化科普短片：深蓝科技底色，包含动态数字滚动增长、柱状/趋势对比动画与清晰的图注标签，镜头节奏有层次感，结尾给出核心结论卡片。",
  },
  {
    id: "brand-intro",
    label: "品牌片头 Logo",
    badge: "1:1 · 5s",
    aspectRatio: "1:1",
    duration: 5,
    brandPresetId: "warm-paper",
    mode: "make",
    prompt:
      "制作一支 5 秒编辑杂志风品牌片头：暖白纸张质感背景、优雅的几何线框与品牌名称逐字显隐动画，搭配克制的缓动曲线与精准排版留白。",
  },
];

export const HOME_STARTERS_EN: readonly HomeStarterTemplate[] = [
  {
    id: "launch-film",
    label: "Product Launch",
    badge: "16:9 · 10s",
    aspectRatio: "16:9",
    duration: 10,
    brandPresetId: "obsidian-studio",
    mode: "make",
    prompt:
      "Create a 10s dark minimalist product launch film: 0-3s bold kinetic headline entrance over a subtle architectural grid, 3-7s three crisp capability cards entering on beat, 7-10s clean brand lockup & CTA resolve.",
  },
  {
    id: "vertical-reel",
    label: "Vertical Short",
    badge: "9:16 · 15s",
    aspectRatio: "9:16",
    duration: 15,
    brandPresetId: "biennale-yellow",
    mode: "make",
    prompt:
      "Create a 15s 9:16 vertical short in bold Biennale poster yellow: punchy opening hook headline, rhythmic keyword reveals with strong typographic contrast, and a clean lower-third caption zone.",
  },
  {
    id: "data-explainer",
    label: "Data Motion",
    badge: "16:9 · 15s",
    aspectRatio: "16:9",
    duration: 15,
    brandPresetId: "electric-cobalt",
    mode: "make",
    prompt:
      "Create a 15s data visualization explainer on midnight cobalt: animated metric counters, clean comparative bar & trend motion graphics, sharp callout labels, and a decisive takeaway card.",
  },
  {
    id: "brand-intro",
    label: "Brand Intro",
    badge: "1:1 · 5s",
    aspectRatio: "1:1",
    duration: 5,
    brandPresetId: "warm-paper",
    mode: "make",
    prompt:
      "Create a 5s editorial brand opener on warm paper: refined 1px hairline framing, crisp staggered wordmark reveal, restrained easing, and generous whitespace.",
  },
];

export const CHAT_STARTERS_ZH: readonly ChatStarterPrompt[] = [
  {
    id: "polish-hero",
    label: "优化首屏排版与入场动效",
    prompt: "先用 studio_look 检查当前首屏元素，然后优化标题层级、字距对比与 GSAP 入场缓动，使其更具专业成片质感。",
  },
  {
    id: "apply-brand",
    label: "套用品牌规范配色",
    prompt: "读取项目中的 frame.md 品牌规范，并将背景、主文字、强调色与字体统一应用到当前合成中。",
  },
  {
    id: "lint-and-fix",
    label: "检查合成问题并修复",
    prompt: "检查当前合成在不同时间点的视觉效果与布局对齐情况，修复遮挡、溢出或对比度不足的问题。",
  },
  {
    id: "kinetic-endcard",
    label: "添加片尾行动号召卡片",
    prompt: "在时间轴末尾最后 2 秒添加一个高对比度的品牌收尾与行动号召卡片，并配以流畅的出场转场。",
  },
];

export const CHAT_STARTERS_EN: readonly ChatStarterPrompt[] = [
  {
    id: "polish-hero",
    label: "Polish hero typography & motion",
    prompt: "Inspect the active composition with studio_look, then refine headline hierarchy, spacing, and GSAP entrance easing for a studio-grade finish.",
  },
  {
    id: "apply-brand",
    label: "Apply Brand Kit tokens",
    prompt: "Read frame.md in this project and apply its background, ink, accent colors, typography, and motion pacing to the active composition.",
  },
  {
    id: "lint-and-fix",
    label: "Audit & fix visual issues",
    prompt: "Inspect key timestamps of the composition and fix any overlap, clipping, contrast, or timing issues.",
  },
  {
    id: "kinetic-endcard",
    label: "Add kinetic closing CTA card",
    prompt: "Add a crisp brand lockup & CTA end-card over the final 2 seconds with a clean transition.",
  },
];

export function useLocale(): CutLocale {
  return useUiStore((s) => s.locale);
}

export function getLocale(): CutLocale {
  return useUiStore.getState().locale;
}

/** Concise helper for bilingual inline strings when locale is already known. */
export function L(locale: CutLocale, zh: string, en: string): string {
  return locale === "zh-CN" ? zh : en;
}

/** Reactive hook returning `{ locale, isZh, l }`. */
const pickZh = (zh: string, _en: string) => zh;
const pickEn = (_zh: string, en: string) => en;

export function useI18n() {
  const locale = useUiStore((s) => s.locale);
  const isZh = locale === "zh-CN";
  // Same function every render, so memoized components that receive or depend on it stay memoized.
  return { locale, isZh, l: isZh ? pickZh : pickEn };
}

export function formatRelativeTime(ts: number, locale: CutLocale): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (locale === "zh-CN") {
    if (diffSec < 60) return "刚刚";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function localizeProjectSource(source: string, locale: CutLocale): string {
  if (locale === "zh-CN") {
    if (source === "managed") return "托管项目";
    if (source === "imported") return "本地挂载";
    return source;
  }
  if (source === "managed") return "Managed";
  if (source === "imported") return "Imported";
  return source;
}

export function localizeTurnStatus(status: AgentTurn["status"], locale: CutLocale): string {
  if (locale !== "zh-CN") return status;
  switch (status) {
    case "running":
      return "执行中";
    case "completed":
      return "已完成";
    case "failed":
      return "执行失败";
    case "cancelled":
      return "已取消";
    case "rolled_back":
      return "已撤销回滚";
  }
}

export function localizePermissionDecision(decision: PermissionDecision | "pending", locale: CutLocale): string {
  if (locale !== "zh-CN") return decision.replace("_", " ");
  switch (decision) {
    case "allow_once":
      return "已允许本次";
    case "allow_session":
      return "本会话已允许";
    case "deny":
      return "已拒绝";
    case "pending":
      return "待审批";
  }
}

export function localizeProviderShortName(
  id: AgentProviderId | undefined,
  fallback: string | undefined,
  locale: CutLocale,
): string {
  if (locale === "zh-CN") {
    switch (id) {
      case "sandbox":
        return "内置沙盒";
      case "antigravity":
        return "Antigravity";
      case "claude":
        return "Claude";
      case "codex":
        return "Codex";
      case "opencode":
        return "OpenCode";
      default:
        return fallback ?? "智能体";
    }
  }
  switch (id) {
    case "sandbox":
      return "Sandbox";
    case "antigravity":
      return "Antigravity";
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    default:
      return fallback ?? "Agent";
  }
}

export function localizeProviderFullName(agent: Pick<AgentStatusInfo, "id" | "name">, locale: CutLocale): string {
  if (locale !== "zh-CN") return agent.name;
  if (agent.id === "sandbox") return "Cut 内置沙盒";
  return agent.name;
}

export function localizeAgentAuthDetail(detail: string, locale: CutLocale): string {
  if (locale !== "zh-CN" || !detail) return detail;
  if (detail.includes("Built-in ready")) return "内置就绪（无需外部 API 密钥）";
  if (detail.startsWith("Authenticated via ")) {
    return `已通过 ${detail.slice("Authenticated via ".length)} 完成认证`;
  }
  const authParen = /^Authenticated \((.+)\)$/.exec(detail);
  if (authParen) return `已完成认证（${authParen[1]}）`;
  if (detail === "Authenticated") return "已完成认证";
  const notAuth = /^Not authenticated — run `([^`]+)` or set (.+)$/.exec(detail);
  if (notAuth) return `尚未登录 — 请运行 \`${notAuth[1]}\` 或配置 ${notAuth[2]}`;
  const notFound = /^(.+?) not found on host$/.exec(detail);
  if (notFound) return `宿主机未检测到 ${notFound[1]}`;
  return detail;
}

export function localizeMediaHealthItem(
  item: MediaToolHealthItem,
  locale: CutLocale,
): { label: string; statusLabel: string; detail: string } {
  if (locale !== "zh-CN") {
    return {
      label: item.label,
      statusLabel:
        item.category === "cloud"
          ? item.status === "ready"
            ? "configured"
            : "optional"
          : item.status === "missing"
            ? "not installed"
            : item.status,
      detail: item.detail,
    };
  }

  const labelMap: Record<string, string> = {
    ffmpeg: "FFmpeg",
    ffprobe: "FFprobe",
    chromium: "Chromium",
    git: "Git",
    whisper: "Whisper 语音转写",
    parakeet: "Parakeet 语音转写",
    kokoro_tts: "Kokoro 本地配音",
    remove_background: "U2Net 智能抠图",
    openai_whisper: "OpenAI Whisper",
    gemini_media: "Gemini API",
    anthropic_api: "Anthropic API",
    heygen_api: "HeyGen（可选）",
  };

  const statusMap: Record<MediaToolHealthStatus, string> = {
    ready: item.category === "cloud" ? "已配置" : "已就绪",
    partial: "部分就绪",
    missing: item.category === "cloud" ? "可选" : "未安装",
  };

  let detail = item.detail;
  if (detail.startsWith("Ready (") && detail.endsWith(")")) {
    detail = `已就绪（${detail.slice(7, -1)}）`;
  } else if (detail === "Required for encoding, frames, and waveforms") {
    detail = "用于视频编码、抽帧与音频波形生成";
  } else if (detail === "Required for media duration & metadata probing") {
    detail = "用于探测媒体时长与分辨率元数据";
  } else if (detail === "Required for preview capture & MP4 rendering") {
    detail = "用于预览截帧与 MP4 渲染输出";
  } else if (detail === "Required for Shadow Git Undo Turn snapshots") {
    detail = "用于 Shadow Git 轮次快照与一键撤销";
  } else if (detail.startsWith("Binary + ")) {
    detail = `运行程序已就绪 + 模型 ${detail.slice(9)}`;
  } else if (detail.includes("ggml model not cached")) {
    detail = "程序已就绪，尚未在 ~/.cache/cut/whisper/models 中缓存 ggml 模型";
  } else if (detail.includes("whisper-cli missing")) {
    detail = detail.replace(/^Model (.+) cached, whisper-cli missing$/, "已缓存模型 $1，缺少 whisper-cli");
  } else if (detail === "Local offline transcription (whisper.cpp)") {
    detail = "本地离线语音转写（whisper.cpp）";
  } else if (detail.startsWith("Partially installed")) {
    detail = "安装不完整（需要 sherpa-onnx-offline + tokens.txt + *.onnx）";
  } else if (detail === "Fast local ASR model (sherpa-onnx)") {
    detail = "高速本地语音识别模型（sherpa-onnx）";
  } else if (detail === "Partial model cache detected") {
    detail = "检测到部分模型缓存，仍缺少语音包或权重文件";
  } else if (detail === "On-device Kokoro-82M voiceover synthesis") {
    detail = "端侧 Kokoro-82M 离线配音合成";
  } else if (detail === "u2net_human_seg.onnx cached") {
    detail = "已缓存 u2net_human_seg.onnx 人像分割模型";
  } else if (detail === "Local subject cutout / background removal") {
    detail = "本地主体抠图 / 智能去背";
  } else if (detail === "API key configured (whisper-1 fallback active)") {
    detail = "已配置 API 密钥（已启用 whisper-1 云端转写回退）";
  } else if (detail === "Optional cloud word-level transcription fallback") {
    detail = "可选云端词级语音转写回退";
  } else if (detail === "API key configured") {
    detail = "已配置 API 密钥";
  } else if (detail === "Optional multimodal / video understanding key") {
    detail = "可选多模态与视频理解密钥";
  } else if (detail === "Optional direct key (CLI login works without it)") {
    detail = "可选直连密钥（CLI 登录可免填）";
  } else if (detail === "Optional cloud avatars, music catalog & ASR") {
    detail = "可选云端数字人、配乐库与语音转写";
  }

  return {
    label: labelMap[item.id] ?? item.label,
    statusLabel: statusMap[item.status],
    detail,
  };
}

export function localizeBrandPreset(
  preset: BrandKitPreset,
  locale: CutLocale,
): { name: string; shortName: string; description: string } {
  if (locale !== "zh-CN") {
    return {
      name: preset.name,
      shortName: preset.name.split(" ")[0] ?? preset.name,
      description: preset.description,
    };
  }
  const map: Record<string, { name: string; shortName: string; description: string }> = {
    "obsidian-studio": {
      name: "黑曜石工作室",
      shortName: "黑曜石",
      description: "极简深黑底色、高对比文字、荧光绿动效信号。",
    },
    "warm-paper": {
      name: "暖白纸张",
      shortName: "暖纸",
      description: "编辑杂志感暖白底色、深碳黑字墨、森林绿点缀。",
    },
    "biennale-yellow": {
      name: "双年展明黄",
      shortName: "双年展黄",
      description: "大胆海报明黄、纯黑粗体字、美术馆级剪辑节奏。",
    },
    "electric-cobalt": {
      name: "电光钴蓝",
      shortName: "钴蓝",
      description: "深邃午夜蓝底、冰白锐利字体、电光钴蓝强调色。",
    },
  };
  return (
    map[preset.id] ?? {
      name: preset.name,
      shortName: preset.name,
      description: preset.description,
    }
  );
}

export function localizeColorRole(role: BrandColorRole, locale: CutLocale): string {
  if (locale !== "zh-CN") return role;
  switch (role) {
    case "background":
      return "背景色";
    case "surface":
      return "容器面";
    case "text":
      return "文字色";
    case "accent":
      return "强调色";
    case "neutral":
      return "中性灰";
    case "main":
      return "主色调";
    case "secondary":
      return "辅助色";
  }
}

export function localizeBrandPacing(
  pacing: "snappy" | "editorial" | "cinematic" | "playful",
  locale: CutLocale,
): string {
  if (locale !== "zh-CN") return pacing;
  switch (pacing) {
    case "snappy":
      return "明快卡点";
    case "editorial":
      return "杂志克制";
    case "cinematic":
      return "电影叙事";
    case "playful":
      return "灵动俏皮";
  }
}

export function localizeWorkflowTool(
  tool: WorkflowToolDefinition,
  locale: CutLocale,
): { label: string; description: string } {
  if (locale !== "zh-CN") {
    return { label: tool.label, description: tool.description };
  }
  const map: Record<string, { label: string; description: string }> = {
    storyboard: {
      label: "分镜脚本规划",
      description: "编辑前先规划分镜拆解、时间节拍、镜头运动与字体排版",
    },
    "remove-background": {
      label: "智能抠图去背",
      description: "使用本地抠图流水线分离画面前景主体",
    },
    tts: {
      label: "本地配音合成 (TTS)",
      description: "通过 Kokoro 本地语音模型或云端密钥生成旁白音频",
    },
    transcribe: {
      label: "语音转写与字幕",
      description: "提取词级时间戳并自动构建动态同步字幕",
    },
    "brand-kit": {
      label: "应用品牌规范",
      description: "严格遵循项目 frame.md / DESIGN.md 的色彩、字体与动效规范",
    },
    lint: {
      label: "合成体检与校验",
      description: "运行合成规范检查与关键帧画面巡检",
    },
    render: {
      label: "渲染导出校验",
      description: "验证构建并准备最终 MP4/WebM 成片导出",
    },
    "matrix-suite": {
      label: "1→N 多画幅套片矩阵",
      description: "围绕同一主题批量创建 16:9 / 9:16 / 1:1 多规格工程并并行派发子项目制作",
    },
    "library-curate": {
      label: "全局素材库巡检归档",
      description: "巡检未归类/缺描述素材、创建分类目录并批量补齐中文标题、描述与标签",
    },
    "brand-architect": {
      label: "全局品牌规范架构",
      description: "设计或迭代全局品牌色板、字体排印与动效准则并跨项目绑定同步",
    },
    "workspace-audit": {
      label: "全站工程与资产盘点",
      description: "汇总全量视频工程规格、品牌挂载、素材库健康度与活跃会话进度",
    },
  };
  return map[tool.id] ?? { label: tool.label, description: tool.description };
}

const SKILL_DISPLAY_NAMES: Record<string, string> = {
  hyperframes: "cut-video",
  "hyperframes-cli": "cut-tools",
  "hyperframes-docs": "cut-docs",
  "hyperframes-registry": "cut-components",
  "remotion-to-hyperframes": "remotion-to-cut",
};

/** The name to show for a skill. Its folder name stays what projects and agents refer to. */
export function skillDisplayName(name: string): string {
  return SKILL_DISPLAY_NAMES[name] ?? name;
}

export function localizeSkillDescription(
  name: string,
  fallback: string,
  locale: CutLocale,
): string {
  if (locale !== "zh-CN") return fallback;
  const map: Record<string, string> = {
    hyperframes: "核心视频创作指南：渲染契约、工作流闭环与各类视频制作规范。",
    "hyperframes-cli": "Cut Studio 合成工作流工具：画布状态查看、跳帧截帧、图层与 GSAP 编辑、合规检查与导出。",
    "hyperframes-docs": "查阅内置的 Cut Studio 完整技术文档（属性、GSAP 契约与 Studio 功能）。",
    "hyperframes-registry": "450+ 开箱即用的离线动效组件库：转场、叠层、标题、动态字体、字幕、图表与 3D 镜头。",
    "media-use": "获取或生成视频素材：配乐、音效、图片、图标、配音、语音转写、抠图与调色混音。",
    "reverse-any-video": "将任意参考视频逐帧复刻为完全可编辑的视频项目。",
    "style-sampling": "按经典爆款视觉风格（拼贴科普、财经解说、3D 品牌片等）制作全新主题剧集。",
    "remotion-to-hyperframes": "将 Remotion、Lottie、Three.js、After Effects 等视频代码或素材迁移至 Cut。",
    figma: "将 Figma 设计稿、品牌规范、组件与分镜状态直接引入并重构为动态视频。",
    slideshow: "构建支持分步显现、分支热区与演讲者备注的交互式演示文稿。",
    "agent-wrapped": "根据本地智能体使用记录与笔记制作个人年度回顾 Wrapped 视频。",
    "skill-creator": "在 .agents/skills/ 下创建、打磨并校验可复用的自定义 Cut Studio 技能。",
  };
  return map[name] ?? fallback;
}

/** Safely detect active IME composition (e.g. Chinese Pinyin) so Enter does not submit prematurely. */
export function isImeComposing(
  e: {
    isComposing?: boolean;
    key?: string;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean; keyCode?: number };
  },
): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.key === "Process" ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

export function localizeModelLabel(label: string, locale: CutLocale): string {
  if (locale !== "zh-CN" || !label) return label;
  if (label === "Default") return "默认模型";
  if (label === "Default (Configured Provider)") return "默认（已配置提供方）";
  if (label === "Default (Claude Auto)") return "默认（Claude 自动）";
  if (label === "Default (Codex Auto)") return "默认（Codex 自动）";
  if (label === "Cut Sandbox Deterministic") return "Cut 内置沙盒（确定性）";
  if (label === "Cut Sandbox Motion Pro") return "Cut 内置沙盒（专业动效）";
  if (label.startsWith("Default (")) return `默认 (${label.slice("Default (".length)}`;
  return label;
}

export function localizeModelDescription(description: string, locale: CutLocale): string {
  if (locale !== "zh-CN" || !description) return description;
  const trimmed = description.trim();
  const exact: Record<string, string> = {
    "Use Antigravity's active default model": "使用 Antigravity 当前激活的默认模型",
    "Use Claude Code's active default model": "使用 Claude Code 当前激活的默认模型",
    "Use Codex CLI's configured default model": "使用 Codex CLI 已配置的默认模型",
    "Use OpenCode's active provider & model": "使用 OpenCode 当前已配置的提供方与模型",
    "Configured in ~/.claude/settings.json": "配置于 ~/.claude/settings.json",
    "Configured in ~/.codex/config.toml": "配置于 ~/.codex/config.toml",
    "For complex work and everyday tasks": "适用于复杂任务与日常开发",
    "For complex work": "适用于复杂工作与深度推理",
    "Most efficient for simpler tasks": "高效轻量，适合常规日常任务",
    "Most efficient": "高效率均衡之选",
    "For your toughest challenges": "专攻高难度与复杂工程挑战",
    "Fastest for quick answers": "极速响应，适合快速问答",
    "Fastest for daily tasks": "响应迅捷，适合日常高频任务",
    "Best for everyday tasks": "最适合日常通用任务",
    "Most capable for complex work": "旗舰能力，胜任复杂任务",
    "Most capable model": "旗舰级综合能力模型",
    "Fast, cost-efficient model": "快速高性价比模型",
    "Latest frontier agentic coding model.": "最新前沿智能体编程模型",
    "Frontier agentic coding model.": "前沿智能体编程模型",
    "Fast and efficient for everyday coding tasks.": "快速高效，适合日常编码任务",
  };
  if (exact[trimmed]) return exact[trimmed];

  const cfgMatch = /^Configured in (.+)$/.exec(trimmed);
  if (cfgMatch) return `配置于 ${cfgMatch[1]}`;

  const defaultModelMatch = /^Use (.+?)'s (?:active|configured) default model$/.exec(trimmed);
  if (defaultModelMatch) return `使用 ${defaultModelMatch[1]} 当前默认模型`;

  const providerModelMatch = /^Use (.+?)'s active provider & model$/.exec(trimmed);
  if (providerModelMatch) return `使用 ${providerModelMatch[1]} 当前已配置的提供方与模型`;

  return description;
}

export function localizePermissionDescription(
  description: string | undefined,
  locale: CutLocale,
): string {
  const trimmed = (description ?? "").trim();
  if (!trimmed || trimmed === "Approval required" || trimmed === "需要审批确认") {
    return locale === "zh-CN" ? "需要审批确认" : "Approval required";
  }
  if (locale !== "zh-CN") {
    const zhRunCmd = /^执行终端命令：(.+)$/.exec(trimmed);
    if (zhRunCmd) return `Run shell command: ${zhRunCmd[1]}`;
    const zhWriteFile = /^修改文件：(.+)$/.exec(trimmed);
    if (zhWriteFile) return `Write file: ${zhWriteFile[1]}`;
    const zhDeleteFile = /^删除文件：(.+)$/.exec(trimmed);
    if (zhDeleteFile) return `Delete file: ${zhDeleteFile[1]}`;
    return trimmed;
  }
  const runCmd = /^Run shell command:\s*(.+)$/i.exec(trimmed);
  if (runCmd) return `执行终端命令：${runCmd[1]}`;
  const writeFile = /^(?:Write|Edit|Modify) file:\s*(.+)$/i.exec(trimmed);
  if (writeFile) return `修改文件：${writeFile[1]}`;
  const deleteFile = /^Delete file:\s*(.+)$/i.exec(trimmed);
  if (deleteFile) return `删除文件：${deleteFile[1]}`;
  if (
    trimmed === "Allow Cut Sandbox to inspect Studio and apply composition edits to index.html"
  ) {
    return "允许 Cut 内置沙盒检查工作台画布并将修改写入 index.html";
  }
  if (
    trimmed ===
    "Allow Application Producer Agent to orchestrate projects and curate Global Library via cut_app"
  ) {
    return "允许总制片智能体通过 cut_app 执行跨项目规划与全局资产整理（零物理删除，支持一键回退）";
  }
  const highRiskMatch = /^Confirm high-risk action \((.+)\) requested in prompt$/i.exec(trimmed);
  if (highRiskMatch) {
    return `确认执行提示词请求的高风险操作（${highRiskMatch[1]}）`;
  }
  const claudeRunMatch = /^Allow Claude Code to run (.+)$/i.exec(trimmed);
  if (claudeRunMatch) {
    return `允许 Claude Code 调用工具 ${claudeRunMatch[1]}`;
  }
  const codexAllowMatch = /^Allow Codex (command|file change)$/i.exec(trimmed);
  if (codexAllowMatch) {
    return codexAllowMatch[1]?.toLowerCase() === "command"
      ? "允许 Codex 执行终端命令"
      : "允许 Codex 修改工作区文件";
  }
  const agAllowMatch = /^Allow Antigravity tool '(.+)'$/i.exec(trimmed);
  if (agAllowMatch) {
    return `允许 Antigravity 调用工具 '${agAllowMatch[1]}'`;
  }
  if (
    trimmed === "Allow OpenCode to execute this turn and edit files in the project workspace"
  ) {
    return "允许 OpenCode 执行本轮创作并修改当前工程文件";
  }
  if (
    trimmed ===
    "Allow OpenCode to execute this turn via cut_app in the isolated producer sandbox"
  ) {
    return "允许 OpenCode 在总制片隔离沙盒内通过 cut_app 执行本轮统筹";
  }
  return trimmed;
}

export function localizeBrandPresetContent(
  preset: BrandKitPreset,
  locale: CutLocale,
): {
  description: string;
  colors: BrandKitPreset["colors"];
  rules: string[];
  motionNotes: string;
} {
  if (locale !== "zh-CN") {
    return {
      description: preset.description,
      colors: preset.colors.map((c) => ({ ...c })),
      rules: [...preset.rules],
      motionNotes: preset.motion.notes ?? "",
    };
  }
  const localized = localizeBrandPreset(preset, locale);
  const colorNameZh: Record<string, string> = {
    Ground: "主底色",
    Surface: "容器面",
    Ink: "主字色",
    Muted: "弱化灰",
    "Signal Green": "荧光绿",
    Paper: "暖白纸底",
    Card: "卡片白",
    Carbon: "碳黑墨",
    Stone: "暖石灰",
    Forest: "森林绿",
    "Poster Yellow": "海报明黄",
    Parchment: "羊皮纸浅黄",
    "Pitch Ink": "纯黑墨",
    Charcoal: "炭灰",
    Vermilion: "朱红",
    Midnight: "午夜蓝",
    Slate: "深石板蓝",
    Ice: "冰川白",
    Steel: "冷钢灰",
    Cobalt: "电光钴蓝",
  };
  const rulesByPreset: Record<string, string[]> = {
    "obsidian-studio": [
      "使用 1px 极细平直线框替代厚重投影。",
      "荧光绿仅用于核心视觉焦点与关键数据强调。",
      "时间戳与数据指标统一使用等宽数字字体。",
    ],
    "warm-paper": [
      "确保碳黑文字与暖白纸底之间保持 7:1 以上的高对比度。",
      "在主标题与字幕周围保留充裕留白以增强阅读呼吸感。",
      "使用与暖石色板协调的 1px 细分割线。",
    ],
    "biennale-yellow": [
      "核心大字标题采用高字重紧凑排版作为视觉锚点。",
      "海报明黄背景严格搭配纯黑文字以确保冲击力。",
      "朱红色仅少量点缀于章节标记与重点角标。",
    ],
    "electric-cobalt": [
      "电光钴蓝专门用于焦点图形与当前高亮字幕词。",
      "数据图表与代码叠层严格按 8px 栅格对齐。",
      "动态背景上的字幕须配半透明深色压暗衬底以保障清晰度。",
    ],
  };
  const motionNotesByPreset: Record<string, string> = {
    "obsidian-studio": "紧凑利落的 0.35–0.55s 入场，卡点干脆切换，避免多余过冲回弹。",
    "warm-paper": "沉稳克制的节奏与充裕停顿，配合轻柔纵向浮现便于清晰阅读。",
    "biennale-yellow": "干练的海报擦除与锐利几何遮罩，配合有分寸的画面定格。",
    "electric-cobalt": "疾速动效显现、细微景深滑动与干净利落的科技感转场。",
  };
  return {
    description: localized.description,
    colors: preset.colors.map((c) => ({ ...c, name: colorNameZh[c.name] ?? c.name })),
    rules: rulesByPreset[preset.id] ?? [...preset.rules],
    motionNotes: motionNotesByPreset[preset.id] ?? (preset.motion.notes ?? ""),
  };
}

const SERVER_ERROR_ZH: Record<string, string> = {
  // Auth & network
  "Invalid token": "访问令牌无效，请检查后重试",
  "Invalid authentication token": "访问令牌无效，请检查后重试",
  "Authentication required": "需要验证访问令牌后继续",
  "Authentication failed": "身份验证失败",
  Unauthorized: "未授权访问，请先登录",
  "Login failed": "登录失败，请稍后重试",
  "Failed to reach Cut server": "无法连接到 Cut 服务，请确认服务已启动",
  "Failed to fetch": "网络请求失败，请检查与 Cut 服务的连接",
  "Server is shutting down": "服务正在关闭，请稍后重试",
  "Invalid JSON body": "请求格式无效",

  // Store & component fallback/validation messages
  "Failed to load projects": "加载项目列表失败",
  "Failed to initialize session": "初始化对话会话失败",
  "Failed to load session history": "加载会话历史记录失败",
  "Failed to update session settings": "更新会话配置失败",
  "Failed to send message": "发送消息失败",
  "Failed to cancel turn": "取消当前执行轮次失败",
  "Undo failed": "撤销本轮修改失败",
  "Failed to submit permission decision": "提交权限审批结果失败",
  "Failed to save pending edit": "保存待发送编辑失败",
  "Turn failed": "本轮执行失败",
  "Approval required": "需要审批确认",
  "Describe the video you want to create, or use Blank Project.":
    "请描述想要生成的视频内容，或直接点击“新建空白项目”。",
  "Upload a reference video or describe the motion style to replicate.":
    "请上传参考视频，或描述希望复刻的视觉与剪辑风格。",
  "Paste a script or narration outline first.": "请先粘贴口播脚本或分镜提纲。",
  "Failed to create project": "创建项目失败",
  "Failed to rename project": "重命名项目失败",
  "Delete failed": "删除失败",
  "Reference video exceeds the 512 MB limit. Please trim or compress it first.":
    "参考视频超出 512 MB 大小上限，请先压缩或裁剪后再上传。",
  "Unsupported reference file type. Please choose an MP4, WebM, MOV, or MKV video.":
    "不支持的参考文件格式，请选择 MP4、WebM、MOV 或 MKV 视频文件。",
  "Failed to browse host directory": "无法读取宿主机目录",
  "Import failed": "导入失败",
  "Failed to load brand kit": "加载品牌规范失败",
  "Failed to save brand kit": "保存品牌规范失败",
  "Logo upload failed": "Logo 上传失败",
  "Failed to load reference video": "加载参考视频失败",
  "Failed to analyze reference video": "解析参考视频失败",
  "Upload failed": "上传失败",
  "Failed to load transcript": "加载文稿失败",
  "Upload or select a video/audio clip first.": "请先上传或选择一个音视频素材。",
  "Transcription failed": "语音转写失败",
  "Failed to update cut state": "更新删剪状态失败",
  "Failed to cut fillers": "批量去语气词失败",
  "Failed to fix words": "修正字词失败",
  "Failed to load settings": "加载设置失败",
  "Failed to save settings": "保存设置失败",
  "Failed to save drawing": "保存涂鸦失败",
  "Skill name must be lowercase kebab-case (e.g. script-designer).":
    "技能名必须为小写连字符格式（例如 script-designer）。",
  "Only project media can be normalized": "仅支持对项目本地媒体执行响度标准化",
  "Could not measure this clip": "无法测量此片段响度",
  "toolName must be a non-empty string": "工具名称不能为空",
  "Invalid encrypted payload": "加密数据格式无效",
  "Desktop bridge unavailable": "桌面端桥接服务暂不可用",
  "Remote URL is required": "请输入远程 Cut 服务地址 (URL)",
  "Invalid remote URL format": "远程服务 URL 格式无效",
  "Remote URL must use http:// or https://": "远程服务 URL 必须以 http:// 或 https:// 开头",
  "Remote URL must include a host": "远程服务 URL 必须包含主机地址",
  "Remote URL must not embed credentials; store tokens in Keychain instead":
    "远程 URL 中请勿直接内嵌账号密码，请在下方使用加密令牌栏保存",
  "Remote URL contains invalid whitespace or control characters":
    "远程服务 URL 包含无效的空白符或控制字符",
  "SSH host is required": "请输入 SSH 主机地址",
  "SSH host must not start with '-'": "SSH 主机地址不能以 '-' 开头",
  "SSH host contains invalid whitespace or characters": "SSH 主机地址包含非法空白或特殊字符",
  "SSH user is required": "请输入 SSH 用户名",
  "SSH user must not start with '-'": "SSH 用户名不能以 '-' 开头",
  "SSH user contains invalid whitespace or characters": "SSH 用户名包含非法空白或特殊字符",
  "SSH port must be an integer between 1 and 65535": "SSH 端口必须是 1 到 65535 之间的整数",
  "SSH remoteHost must not start with '-'": "远端映射主机不能以 '-' 开头",
  "SSH remoteHost contains invalid whitespace or characters": "远端映射主机包含非法空白或特殊字符",
  "SSH remotePort must be an integer between 1 and 65535": "远端 Cut 端口必须是 1 到 65535 之间的整数",
  "SSH identityFile must not start with '-'": "私钥文件路径不能以 '-' 开头",
  "SSH identityFile contains invalid control characters": "私钥文件路径包含非法控制字符",

  // Projects, FS & sessions
  "Project not found": "未找到该项目",
  "Project name is required": "请输入项目名称",
  "Cannot write index.html, so the project was not changed": "无法写入 index.html，项目信息没有改动",
  "dir is required": "请选择项目目录路径",
  "Directory path is required": "请选择项目目录路径",
  "No allowed filesystem roots are configured or accessible": "未配置或无法访问允许的宿主机根目录",
  "Session not found": "未找到该对话会话",
  "Turn not found": "未找到该执行轮次",
  "Cannot undo while a turn is running; cancel it first": "当前轮次正在执行中，请先停止后再撤销",
  "Cannot undo while another session in this project is running; cancel it first":
    "该项目的另一个会话正在执行，请先停止后再撤销",
  "Turn has no pre-turn snapshot to restore": "该轮次没有可供恢复的快照",
  "Server restarted while turn was in progress": "轮次执行期间服务已重启",
  "Server restarted while subtask was in progress": "子项目任务执行期间服务已重启",
  "Turn has no recorded application-level actions to undo": "该回合没有可回退的应用级变更记录",
  "This application turn has already been rolled back": "该应用级回合已完成回退",
  "Turn only contains non-reversible creation actions (preserved under Zero Physical Delete)":
    "该回合仅包含新建工程或入库素材，按物理零删除原则安全保留",
  "Application undo journal is not enabled": "应用级回合回退日志服务未启用",
  "Pending permission request not found": "未找到该待审批权限请求",
  "Pending edit not found": "未找到该待发送编辑项",
  "Valid pending edit kind is required": "待发送编辑类型无效",
  "prompt is required": "请输入提示词内容",

  // Media, uploads, brand kit, transcript, annotations
  "Expected multipart form data": "请求需要以表单文件格式上传",
  "Missing 'file' field in multipart upload": "未检测到上传的文件",
  "Missing 'file' field": "未检测到上传的文件",
  "File exceeds 512 MiB limit": "文件大小超出 512 MiB 上限",
  "Exceeds 512 MiB limit": "文件大小超出 512 MiB 上限",
  "Exceeds 512 MiB per-file limit": "文件大小超出 512 MiB 上限",
  "Unsupported media/font/SVG file extension": "不支持的文件格式",
  "File does not exist": "文件不存在",
  "Not a valid file": "不是有效的文件",
  "Invalid URL encoding": "文件路径编码无效",
  "Asset not found": "未找到素材文件",
  "Not a file": "所选目标不是有效文件",
  "Invalid asset path": "素材路径无效",
  "Asset path escapes project directory": "素材路径超出项目目录范围",
  "Asset symlink escapes project directory": "素材符号链接超出项目目录范围",
  "Invalid PNG dataUrl": "涂鸦截图数据格式无效",
  "Missing PNG annotation data": "缺少涂鸦截图数据",
  "Annotation not found": "未找到该涂鸦批注图片",
  "Failed to read annotation": "读取涂鸦批注图片失败",
  "At least one valid hex color is required": "至少需要保留一个有效的十六进制色值",
  "Brand asset exceeds 50 MiB limit": "品牌素材超过 50 MiB 大小上限",
  "Invalid brand asset filename": "品牌素材文件名无效",
  "Transcript content is empty": "文稿内容不能为空",
  "Invalid JSON transcript payload": "JSON 文稿格式无效",
  "Could not parse any words from transcript input": "无法从输入内容中解析出有效词句",
  "No transcript exists for this project": "当前项目尚无文稿数据",
  "Transcription returned no words.": "语音转写未识别出有效文字",
  "Local transcription returned no words.": "本地语音转写未识别出有效文字",
  "Transcription was cancelled.": "语音转写已取消",

  // Skills
  "content must be a string": "内容必须是文本字符串",
  "content string is required": "请提供有效的文本内容",
  "SKILL.md content must be non-empty.": "SKILL.md 内容不能为空。",
  "Failed to load skill": "加载技能失败",
  "Failed to save skill": "保存技能失败",
  "Failed to delete skill": "删除技能失败",
  "Each reference must include string path and content.": "每个参考文档都必须包含有效的路径和内容。",
  "references/ symlink escapes skills directory.": "references/ 符号链接超出了技能目录范围。",

  // Global Asset Library
  "Cannot mount filesystem root '/'": "出于安全保护，禁止直接挂载系统根目录 '/'",
  "Cannot unmount the managed default library root": "默认托管资源库根目录不可卸载",
  "Cannot create folders inside a read-only mounted root": "只读外部挂载目录内不可新建文件夹",
  "Cannot delete folders inside a read-only mounted root": "只读外部挂载目录内不可删除文件夹",
  "Cannot upload files into a read-only mounted root": "只读外部挂载目录内不可直接上传文件，请切换至托管库",
  "Folder name must be non-empty": "文件夹名称不能为空",
  "Target folder not found in managed root": "未在托管库中找到目标文件夹",
  "Target folder not found in managed library": "未在托管库中找到目标文件夹",
  "Cannot move a folder into itself": "不能将文件夹移动到自身内部",
  "Cannot move a folder into its own descendant": "不能将文件夹移动到其子文件夹内部",
  "Only video or reference items can be imported as a project reference video":
    "仅视频或参考片类型的素材可设为项目参考视频",
  "Provide at least one itemId in itemIds or patches for library_batch_organize":
    "请至少勾选一项要整理的素材",
  "Maximum 100 items per batch organize call": "单次批量整理最多支持 100 项素材",
  "Mounted folders are read-only on disk; you can edit their description, notes, and color, but not rename or move them.":
    "外部挂载文件夹在磁盘上为只读：可编辑描述、备注和颜色，但不可重命名或移动。",
  "Cannot move files inside a read-only mounted root; metadata (title/description/tags/notes) is still editable.":
    "外部只读挂载目录内的文件不可跨文件夹移动，但仍可编辑标题、描述、标签与备注。",
  "Cannot delete individual files from a read-only mounted directory. Unmount the directory to remove its index.":
    "外部只读挂载目录不可删除单个磁盘文件；如需移除索引，请卸载该挂载目录。",
};

const SERVER_ERROR_ZH_TO_EN: Record<string, string> = Object.fromEntries(
  Object.entries(SERVER_ERROR_ZH).map(([en, zh]) => [zh, en]),
);

export function localizeServerError(message: string, locale: CutLocale): string {
  if (!message) return message;
  const trimmed = message.trim();
  if (locale !== "zh-CN") {
    if (SERVER_ERROR_ZH_TO_EN[trimmed]) return SERVER_ERROR_ZH_TO_EN[trimmed];
    const zhReqFailed = /^请求失败（HTTP (\d+)）$/.exec(trimmed);
    if (zhReqFailed) return `Request failed (${zhReqFailed[1]})`;
    if (trimmed.startsWith("未找到项目：")) {
      return `Project not found: ${trimmed.slice("未找到项目：".length).trim()}`;
    }
    if (trimmed.startsWith("未找到会话：")) {
      return `Session not found: ${trimmed.slice("未找到会话：".length).trim()}`;
    }
    if (trimmed.startsWith("未找到合成文件：")) {
      return `Composition file not found: ${trimmed.slice("未找到合成文件：".length).trim()}`;
    }
    if (trimmed.startsWith("未知的智能体提供方：")) {
      return `Unknown agent provider: ${trimmed.slice("未知的智能体提供方：".length).trim()}`;
    }
    if (trimmed.startsWith("路径不存在：")) {
      return `Path does not exist: ${trimmed.slice("路径不存在：".length).trim()}`;
    }
    if (trimmed.startsWith("该路径超出允许访问的宿主机目录范围：")) {
      return `Path is outside allowed filesystem roots: ${trimmed.slice("该路径超出允许访问的宿主机目录范围：".length).trim()}`;
    }
    if (trimmed.startsWith("所选路径不是文件夹：")) {
      return `Not a directory: ${trimmed.slice("所选路径不是文件夹：".length).trim()}`;
    }
    if (trimmed.startsWith("未找到素材文件：")) {
      return `Asset not found: ${trimmed.slice("未找到素材文件：".length).trim()}`;
    }
    if (trimmed.startsWith("不支持的文件格式：")) {
      return `Unsupported file extension: ${trimmed.slice("不支持的文件格式：".length).trim()}`;
    }
    if (trimmed.startsWith("未找到技能：")) {
      return `Skill not found: ${trimmed.slice("未找到技能：".length).trim()}`;
    }
    if (trimmed === "参考视频超出最大文件大小限制") {
      return "Reference video exceeds max size limit";
    }
    if (trimmed === "内置系统技能受保护，无法直接删除") {
      return "Cannot delete system skill";
    }
    if (trimmed === "技能校验未通过，请修复 SKILL.md 中的错误后再保存") {
      return "Skill validation failed";
    }
    if (trimmed === "当前环境已禁用内置沙盒智能体，请切换至其他已认证的智能体") {
      return "Sandbox provider is disabled";
    }
    const zhReadBack = /^保存后无法重新读取技能「(.+)」$/.exec(trimmed);
    if (zhReadBack) return `Failed to read back saved skill "${zhReadBack[1]}"`;
    const zhInvalidRef = /^参考文档路径无效：「(.+)」$/.exec(trimmed);
    if (zhInvalidRef) return `Invalid reference path "${zhInvalidRef[1]}"`;
    const zhEscapeRef = /^参考文档路径超出 references\/ 目录范围：「(.+)」$/.exec(trimmed);
    if (zhEscapeRef) return `Reference path escapes references/: "${zhEscapeRef[1]}"`;
    const zhInvalidSeg = /^参考文档路径包含无效分段：「(.+)」$/.exec(trimmed);
    if (zhInvalidSeg) return `Invalid reference path segment in "${zhInvalidSeg[1]}"`;
    const zhEscapeSkill = /^技能路径超出技能目录范围：「(.+)」$/.exec(trimmed);
    if (zhEscapeSkill) return `Skill path escapes skills directory: "${zhEscapeSkill[1]}"`;
    return localizeSkillLintMessage(message, locale);
  }
  if (SERVER_ERROR_ZH[trimmed]) return SERVER_ERROR_ZH[trimmed];

  const reqFailed = /^Request failed \((\d+)\)$/.exec(trimmed);
  if (reqFailed) return `请求失败（HTTP ${reqFailed[1]}）`;

  if (trimmed.startsWith("Project not found:")) {
    return `未找到项目：${trimmed.slice("Project not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Session not found:")) {
    return `未找到会话：${trimmed.slice("Session not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Composition file not found:")) {
    return `未找到合成文件：${trimmed.slice("Composition file not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Unknown agent provider:")) {
    return `未知的智能体提供方：${trimmed.slice("Unknown agent provider:".length).trim()}`;
  }
  if (trimmed.startsWith("Path does not exist:") || trimmed.startsWith("Directory does not exist:")) {
    const idx = trimmed.indexOf(":");
    return `路径不存在：${trimmed.slice(idx + 1).trim()}`;
  }
  if (
    trimmed.startsWith("Path is outside allowed filesystem roots:") ||
    trimmed.startsWith("Directory is outside allowed filesystem roots:")
  ) {
    const idx = trimmed.indexOf(":");
    return `该路径超出允许访问的宿主机目录范围：${trimmed.slice(idx + 1).trim()}`;
  }
  if (trimmed.startsWith("Directory is already mounted:")) {
    return `该目录已挂载：${trimmed.slice("Directory is already mounted:".length).trim()}`;
  }
  const overlapRoot = /^Directory overlaps existing library root '(.+)'$/.exec(trimmed);
  if (overlapRoot) {
    return `该目录与已挂载的资源库根目录「${overlapRoot[1]}」存在嵌套重叠`;
  }
  if (trimmed.startsWith("Folder already exists:") || trimmed.startsWith("Destination folder already exists:")) {
    const idx = trimmed.indexOf(":");
    return `目标文件夹已存在：${trimmed.slice(idx + 1).trim()}`;
  }
  if (trimmed.startsWith("Library item not found:")) {
    return `未找到全局库素材：${trimmed.slice("Library item not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Library root not found:")) {
    return `未找到全局库根目录：${trimmed.slice("Library root not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Folder not found:")) {
    return `未找到文件夹：${trimmed.slice("Folder not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Not a directory:")) {
    return `所选路径不是文件夹：${trimmed.slice("Not a directory:".length).trim()}`;
  }
  if (trimmed.startsWith("Path is not a directory:")) {
    return `所选路径不是文件夹：${trimmed.slice("Path is not a directory:".length).trim()}`;
  }
  if (trimmed.startsWith("Asset not found:")) {
    return `未找到素材文件：${trimmed.slice("Asset not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Brand kit not found")) {
    return "未找到对应的品牌资产";
  }
  if (trimmed.startsWith("Official brand template not found")) {
    return "未找到对应的官方品牌模板";
  }
  if (trimmed === "Selected project does not have a bound Brand Kit (frame.md)") {
    return "所选项目尚未绑定品牌规范（无 frame.md）";
  }
  if (trimmed === "Project has no bound Brand Kit to sync") {
    return "当前项目未绑定品牌规范，无法同步";
  }
  if (trimmed.startsWith("Project Brand Kit is not linked to a global Brand Kit")) {
    return "当前项目品牌未关联全局品牌库，请改用「另存为新品牌」";
  }
  if (trimmed === "Invalid brand kit ID") {
    return "品牌 ID 格式无效";
  }
  if (trimmed === "Valid ShadowGit snapshotOid is required") {
    return "缺少有效的 ShadowGit 快照编号，无法恢复";
  }
  if (trimmed.startsWith("Unsupported file extension:")) {
    return `不支持的文件格式：${trimmed.slice("Unsupported file extension:".length).trim()}`;
  }
  if (trimmed.startsWith("Skill not found:")) {
    return `未找到技能：${trimmed.slice("Skill not found:".length).trim()}`;
  }
  if (trimmed.startsWith("Reference video exceeds max size")) {
    return "参考视频超出最大文件大小限制";
  }
  if (trimmed.startsWith("Cannot delete built-in") || trimmed.startsWith("Cannot delete system skill")) {
    return "内置系统技能受保护，无法直接删除";
  }
  const readBack = /^Failed to read back saved skill "(.+)"$/.exec(trimmed);
  if (readBack) return `保存后无法重新读取技能「${readBack[1]}」`;
  const invalidRef = /^Invalid reference path "(.+)"$/.exec(trimmed);
  if (invalidRef) return `参考文档路径无效：「${invalidRef[1]}」`;
  const escapeRef = /^Reference path escapes references\/(?: directory)?:\s*"(.+)"$/.exec(trimmed);
  if (escapeRef) return `参考文档路径超出 references/ 目录范围：「${escapeRef[1]}」`;
  const invalidSeg = /^Invalid reference path segment in "(.+)"$/.exec(trimmed);
  if (invalidSeg) return `参考文档路径包含无效分段：「${invalidSeg[1]}」`;
  const escapeSkill = /^Skill path escapes skills directory:\s*"(.+)"$/.exec(trimmed);
  if (escapeSkill) return `技能路径超出技能目录范围：「${escapeSkill[1]}」`;
  if (trimmed.startsWith("Skill validation failed")) {
    return "技能校验未通过，请修复 SKILL.md 中的错误后再保存";
  }
  if (trimmed.includes("Sandbox provider is disabled")) {
    return "当前环境已禁用内置沙盒智能体，请切换至其他已认证的智能体";
  }

  return localizeSkillLintMessage(message, locale);
}

export function localizeSkillLintMessage(message: string, locale: CutLocale): string {
  if (!message) return message;
  const trimmed = message.trim();
  if (locale !== "zh-CN") {
    if (trimmed === "SKILL.md 内容不能为空。") return "SKILL.md content must be non-empty.";
    if (trimmed === "SKILL.md 顶部缺少由 `---` 包裹的 YAML 头部元数据块。") {
      return "Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.";
    }
    const zhNameTarget = /^头部元数据 name "(.+)" 必须与目标技能名称 "(.+)" 一致。$/.exec(trimmed);
    if (zhNameTarget) {
      return `Frontmatter name "${zhNameTarget[1]}" must match target skill name "${zhNameTarget[2]}".`;
    }
    return message;
  }

  if (trimmed === "SKILL.md content must be non-empty.") {
    return "SKILL.md 内容不能为空。";
  }
  if (trimmed === "Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.") {
    return "SKILL.md 顶部缺少由 `---` 包裹的 YAML 头部元数据块。";
  }
  if (trimmed.startsWith("Malformed YAML frontmatter:")) {
    return `YAML 头部元数据格式错误：${trimmed.slice("Malformed YAML frontmatter:".length).trim()}`;
  }
  const topMap = /^Frontmatter must be a YAML mapping at the top level \(got (.+)\)\.$/.exec(trimmed);
  if (topMap) return `头部元数据顶层必须是 YAML 键值映射（当前为 ${topMap[1]}）。`;
  const missingKey = /^Missing required frontmatter key "(.+)"\.$/.exec(trimmed);
  if (missingKey) return `缺少必填头部元数据字段 "${missingKey[1]}"。`;
  const unsupportedKey = /^Unsupported frontmatter key "(.+)"\. Allowed keys: (.+)\.$/.exec(trimmed);
  if (unsupportedKey) {
    return `不支持的头部元数据字段 "${unsupportedKey[1]}"，允许的字段：${unsupportedKey[2]}。`;
  }
  const nameNonEmpty = /^Frontmatter "name" must be a non-empty string \(got (.+)\)\.$/.exec(trimmed);
  if (nameNonEmpty) return `头部字段 "name" 必须是非空字符串（当前为 ${nameNonEmpty[1]}）。`;
  const nameKebab = /^Frontmatter "name" \("(.+)"\) must be lowercase kebab-case matching .+\.$/.exec(trimmed);
  if (nameKebab) {
    return `头部字段 "name"（"${nameKebab[1]}"）必须为小写连字符格式（例如 script-designer）。`;
  }
  const descNonEmpty = /^Frontmatter "description" must be a non-empty string \(got (.+)\)\.$/.exec(trimmed);
  if (descNonEmpty) return `头部字段 "description" 必须是非空字符串（当前为 ${descNonEmpty[1]}）。`;
  const licStr = /^Frontmatter "license" must be a string \(got (.+)\)\.$/.exec(trimmed);
  if (licStr) return `头部字段 "license" 必须是字符串（当前为 ${licStr[1]}）。`;
  if (trimmed === 'Frontmatter "allowed-tools" must be a string or a list of strings.') {
    return '头部字段 "allowed-tools" 必须是字符串或字符串列表。';
  }
  const metaObj = /^Frontmatter "metadata" must be a mapping\/object \(got (.+)\)\.$/.exec(trimmed);
  if (metaObj) return `头部字段 "metadata" 必须是对象/映射（当前为 ${metaObj[1]}）。`;
  if (trimmed.includes("Inline backtick contains `!`")) {
    return "行内反引号包含 `!`，可能被技能加载器误解析为 Bash 历史展开；请改写或改用代码块。";
  }
  if (trimmed.includes("Inline backtick contains `>`")) {
    return "行内反引号包含 `>` 后接单词，可能被误解析为 Shell 重定向；请改写（如用 150ms+ 代替 >150ms）或改用代码块。";
  }
  if (trimmed === "SKILL.md body is empty. Add concise procedure instructions for the agent.") {
    return "SKILL.md 正文为空，请补充简洁的执行步骤说明。";
  }
  const mismatch = /^Frontmatter name "(.+)" does not match target skill directory "(.+)"\.$/.exec(trimmed);
  if (mismatch) {
    return `头部元数据 name "${mismatch[1]}" 与目标技能目录 "${mismatch[2]}" 不一致。`;
  }
  const targetMismatch = /^Frontmatter name "(.+)" must match target skill name "(.+)"\.$/.exec(trimmed);
  if (targetMismatch) {
    return `头部元数据 name "${targetMismatch[1]}" 必须与目标技能名称 "${targetMismatch[2]}" 一致。`;
  }
  return message;
}
