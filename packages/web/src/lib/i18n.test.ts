import { describe, expect, it } from "vitest";
import {
  isImeComposing,
  localizeModelDescription,
  localizeModelLabel,
  localizePermissionDescription,
  localizeProjectSource,
  localizeServerError,
  localizeSkillLintMessage,
} from "./i18n";

describe("@cut/web i18n localization helpers", () => {
  it("localizes model labels and descriptions for zh-CN while preserving en", () => {
    expect(localizeModelLabel("Default (Gemini Neon)", "zh-CN")).toBe("默认 (Gemini Neon)");
    expect(localizeModelLabel("Default (Configured Provider)", "zh-CN")).toBe("默认（已配置提供方）");
    expect(localizeModelLabel("Default (Claude Auto)", "zh-CN")).toBe("默认（Claude 自动）");
    expect(localizeModelLabel("Default (Codex Auto)", "zh-CN")).toBe("默认（Codex 自动）");
    expect(localizeModelLabel("Default (Claude Auto)", "en")).toBe("Default (Claude Auto)");
    expect(localizeModelLabel("", "zh-CN")).toBe("");

    expect(localizeModelDescription("Use Antigravity's active default model", "zh-CN")).toBe(
      "使用 Antigravity 当前激活的默认模型",
    );
    expect(localizeModelDescription("Use Claude Code's active default model", "zh-CN")).toBe(
      "使用 Claude Code 当前激活的默认模型",
    );
    expect(localizeModelDescription("Use Codex CLI's configured default model", "zh-CN")).toBe(
      "使用 Codex CLI 已配置的默认模型",
    );
    expect(localizeModelDescription("Use OpenCode's active provider & model", "zh-CN")).toBe(
      "使用 OpenCode 当前已配置的提供方与模型",
    );
    expect(localizeModelDescription("Configured in ~/.claude/settings.json", "zh-CN")).toBe(
      "配置于 ~/.claude/settings.json",
    );
    expect(localizeModelDescription("Configured in ~/.codex/config.toml", "zh-CN")).toBe(
      "配置于 ~/.codex/config.toml",
    );
    expect(localizeModelDescription("For complex work and everyday tasks", "zh-CN")).toBe(
      "适用于复杂任务与日常开发",
    );
    expect(localizeModelDescription("For your toughest challenges", "zh-CN")).toBe(
      "专攻高难度与复杂工程挑战",
    );
    expect(localizeModelDescription("Most efficient for simpler tasks", "zh-CN")).toBe(
      "高效轻量，适合常规日常任务",
    );
    expect(localizeModelDescription("Fastest for quick answers", "zh-CN")).toBe(
      "极速响应，适合快速问答",
    );
    expect(localizeModelDescription("Use Claude Code's active default model", "en")).toBe(
      "Use Claude Code's active default model",
    );
    expect(localizeModelDescription("", "zh-CN")).toBe("");
  });

  it("localizes permission fallback and tool/shell permission descriptions bidirectionally", () => {
    expect(localizePermissionDescription(undefined, "zh-CN")).toBe("需要审批确认");
    expect(localizePermissionDescription("", "zh-CN")).toBe("需要审批确认");
    expect(localizePermissionDescription("   ", "zh-CN")).toBe("需要审批确认");
    expect(localizePermissionDescription("Approval required", "zh-CN")).toBe("需要审批确认");
    expect(localizePermissionDescription("需要审批确认", "en")).toBe("Approval required");
    expect(localizePermissionDescription(undefined, "en")).toBe("Approval required");
    expect(localizePermissionDescription("Run shell command: ls -la", "zh-CN")).toBe(
      "执行终端命令：ls -la",
    );
    expect(localizePermissionDescription("执行终端命令：ls -la", "en")).toBe(
      "Run shell command: ls -la",
    );
    expect(localizePermissionDescription("Write file: index.html", "zh-CN")).toBe(
      "修改文件：index.html",
    );
    expect(localizePermissionDescription("修改文件：index.html", "en")).toBe(
      "Write file: index.html",
    );
    expect(localizePermissionDescription("Delete file: temp.mp4", "zh-CN")).toBe(
      "删除文件：temp.mp4",
    );
    expect(localizePermissionDescription("删除文件：temp.mp4", "en")).toBe(
      "Delete file: temp.mp4",
    );
    expect(
      localizePermissionDescription(
        "Allow Cut Sandbox to inspect Studio and apply composition edits to index.html",
        "zh-CN",
      ),
    ).toBe("允许 Cut 内置沙盒检查工作台画布并将修改写入 index.html");
    expect(
      localizePermissionDescription("Confirm high-risk action (render) requested in prompt", "zh-CN"),
    ).toBe("确认执行提示词请求的高风险操作（render）");
    expect(localizePermissionDescription("Allow Claude Code to run Bash", "zh-CN")).toBe(
      "允许 Claude Code 调用工具 Bash",
    );
    expect(localizePermissionDescription("Allow Codex file change", "zh-CN")).toBe(
      "允许 Codex 修改工作区文件",
    );
    expect(localizePermissionDescription("Allow Antigravity tool 'run_command'", "zh-CN")).toBe(
      "允许 Antigravity 调用工具 'run_command'",
    );
  });

  it("localizes store/server errors and supports live zh-CN <-> en toggling on store fallbacks", () => {
    const storeErrors: Array<[string, string]> = [
      ["Failed to load projects", "加载项目列表失败"],
      ["Failed to initialize session", "初始化对话会话失败"],
      ["Failed to load session history", "加载会话历史记录失败"],
      ["Failed to update session settings", "更新会话配置失败"],
      ["Failed to send message", "发送消息失败"],
      ["Failed to cancel turn", "取消当前执行轮次失败"],
      ["Undo failed", "撤销本轮修改失败"],
      ["Failed to submit permission decision", "提交权限审批结果失败"],
      ["Failed to save pending edit", "保存待发送编辑失败"],
      ["Failed to reach Cut server", "无法连接到 Cut 服务，请确认服务已启动"],
      ["Authentication failed", "身份验证失败"],
      ["Login failed", "登录失败，请稍后重试"],
      ["Turn failed", "本轮执行失败"],
      ["Failed to rename project", "重命名项目失败"],
      [
        "Reference video exceeds the 512 MB limit. Please trim or compress it first.",
        "参考视频超出 512 MB 大小上限，请先压缩或裁剪后再上传。",
      ],
      [
        "Unsupported reference file type. Please choose an MP4, WebM, MOV, or MKV video.",
        "不支持的参考文件格式，请选择 MP4、WebM、MOV 或 MKV 视频文件。",
      ],
    ];

    expect(localizeProjectSource("managed", "zh-CN")).toBe("托管项目");
    expect(localizeProjectSource("imported", "zh-CN")).toBe("本地挂载");
    expect(localizeProjectSource("managed", "en")).toBe("Managed");
    expect(localizeProjectSource("imported", "en")).toBe("Imported");

    for (const [en, zh] of storeErrors) {
      expect(localizeServerError(en, "zh-CN")).toBe(zh);
      expect(localizeServerError(zh, "en")).toBe(en);
      expect(localizeServerError(en, "en")).toBe(en);
      expect(localizeServerError(zh, "zh-CN")).toBe(zh);
    }

    expect(localizeServerError("Request failed (502)", "zh-CN")).toBe("请求失败（HTTP 502）");
    expect(localizeServerError("请求失败（HTTP 502）", "en")).toBe("Request failed (502)");
    expect(localizeServerError("Path does not exist: /tmp/nope", "zh-CN")).toBe(
      "路径不存在：/tmp/nope",
    );
    expect(localizeServerError("路径不存在：/tmp/nope", "en")).toBe(
      "Path does not exist: /tmp/nope",
    );
    expect(localizeServerError("Project not found: p1", "zh-CN")).toBe("未找到项目：p1");
    expect(localizeServerError("未找到项目：p1", "en")).toBe("Project not found: p1");
    expect(
      localizeServerError("请描述想要生成的视频内容，或直接点击“新建空白项目”。", "en"),
    ).toBe("Describe the video you want to create, or use Blank Project.");
    expect(localizeServerError("Not a directory: /tmp/file.txt", "zh-CN")).toBe(
      "所选路径不是文件夹：/tmp/file.txt",
    );
    expect(localizeServerError("所选路径不是文件夹：/tmp/file.txt", "en")).toBe(
      "Not a directory: /tmp/file.txt",
    );
    expect(localizeServerError("Unsupported file extension: .xyz", "zh-CN")).toBe(
      "不支持的文件格式：.xyz",
    );
    expect(localizeServerError("不支持的文件格式：.xyz", "en")).toBe(
      "Unsupported file extension: .xyz",
    );
    expect(localizeServerError("", "zh-CN")).toBe("");
    expect(localizeServerError("Custom server hint 42", "zh-CN")).toBe("Custom server hint 42");
  });

  it("localizes skill linter diagnostics cleanly in zh-CN", () => {
    expect(
      localizeSkillLintMessage(
        "Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.",
        "zh-CN",
      ),
    ).toBe("SKILL.md 顶部缺少由 `---` 包裹的 YAML 头部元数据块。");
    expect(
      localizeSkillLintMessage('Missing required frontmatter key "description".', "zh-CN"),
    ).toBe('缺少必填头部元数据字段 "description"。');
    expect(
      localizeSkillLintMessage(
        "SKILL.md body is empty. Add concise procedure instructions for the agent.",
        "zh-CN",
      ),
    ).toBe("SKILL.md 正文为空，请补充简洁的执行步骤说明。");
    expect(
      localizeSkillLintMessage(
        "Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.",
        "en",
      ),
    ).toBe("Missing YAML frontmatter block delimited by `---` lines at top of SKILL.md.");
  });

  it("detects IME composition across nativeEvent.isComposing, isComposing, and keyCode 229", () => {
    expect(isImeComposing({ nativeEvent: { isComposing: true } })).toBe(true);
    expect(isImeComposing({ isComposing: true })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(false);
    expect(isImeComposing({})).toBe(false);
  });
});
