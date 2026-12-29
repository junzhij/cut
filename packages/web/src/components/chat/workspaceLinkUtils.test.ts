import { describe, expect, it as test } from "vitest";
import { tokenizeInlineMarkdown } from "./markdownUtils";
import { findTriggerAtCursor } from "./RichComposer";
import {
  classifyWorkspaceLink,
  findNearestExistingParentDir,
  resolveInlineCodeWorkspaceLink,
} from "./workspaceLinkUtils";

const PROJECT_DIR = "/mnt/data/home/junzhi/demo-project";
const FILE_PATHS = [
  "index.html",
  "styles/main.css",
  "assets/开场.mp4",
  "assets/my clip (1).mp4",
  "assets/cover.png",
  "assets/bgm.mp3",
  "assets/fonts/Inter.woff2",
  "compositions/scene-a.html",
  "compositions/nested/utils.js",
  "scripts/utils.js",
];

describe("workspaceLinkUtils + markdownUtils + CJK @ trigger", () => {
  test("parses file:// URL-encoded Chinese, Windows drive paths, project absolute paths, angle-bracket spaces, and images", () => {
    const cjkFileUrl = classifyWorkspaceLink(
      `file://${PROJECT_DIR}/assets/%E5%BC%80%E5%9C%BA.mp4`,
      { projectDir: PROJECT_DIR, filePaths: FILE_PATHS },
    );
    expect(cjkFileUrl).toEqual({
      status: "project_file",
      relativePath: "assets/开场.mp4",
      exists: true,
    });

    const absWithLine = classifyWorkspaceLink(`${PROJECT_DIR}/index.html#L10-L20`, {
      projectDir: PROJECT_DIR,
      filePaths: FILE_PATHS,
    });
    expect(absWithLine).toEqual({
      status: "project_file",
      relativePath: "index.html",
      exists: true,
      line: 10,
      endLine: 20,
    });

    const colonLineCol = classifyWorkspaceLink("styles/main.css:42:5", {
      projectDir: PROJECT_DIR,
      filePaths: FILE_PATHS,
    });
    expect(colonLineCol).toEqual({
      status: "project_file",
      relativePath: "styles/main.css",
      exists: true,
      line: 42,
      col: 5,
    });

    const winFileUrl = classifyWorkspaceLink("file:///C:/Users/demo/index.html#L5", {
      projectDir: "C:\\Users\\demo",
      filePaths: ["index.html"],
    });
    expect(winFileUrl).toEqual({
      status: "project_file",
      relativePath: "index.html",
      exists: true,
      line: 5,
    });

    const cutRef = classifyWorkspaceLink("cut-ref://ref-abc123", {
      projectDir: PROJECT_DIR,
      filePaths: FILE_PATHS,
    });
    expect(cutRef).toEqual({ status: "reference", referenceId: "ref-abc123" });

    // Angle-bracket spaced destination + image token precedence (no stray `!`)
    const tokens = tokenizeInlineMarkdown(
      "Look at ![cover](assets/cover.png) and [clip](<assets/my clip (1).mp4>)",
    );
    expect(tokens.some((t) => t.type === "image" && t.rawSrc === "assets/cover.png")).toBe(true);
    expect(tokens.some((t) => t.type === "text" && t.value.includes("!"))).toBe(false);
    const clipLink = tokens.find((t) => t.type === "link");
    expect(clipLink?.type === "link" && clipLink.rawHref).toBe("<assets/my clip (1).mp4>");
    const classifiedClip = classifyWorkspaceLink("<assets/my clip (1).mp4>", {
      projectDir: PROJECT_DIR,
      filePaths: FILE_PATHS,
    });
    expect(classifiedClip).toEqual({
      status: "project_file",
      relativePath: "assets/my clip (1).mp4",
      exists: true,
    });
  });

  test("blocks secrets, path traversal, unsafe schemes, and paths outside project directory", () => {
    expect(
      classifyWorkspaceLink(".env", { projectDir: PROJECT_DIR, filePaths: FILE_PATHS }).status,
    ).toBe("blocked_private");
    expect(
      classifyWorkspaceLink(".git/config", { projectDir: PROJECT_DIR, filePaths: FILE_PATHS }).status,
    ).toBe("blocked_private");
    expect(
      classifyWorkspaceLink("../other-project/index.html", {
        projectDir: PROJECT_DIR,
        filePaths: FILE_PATHS,
      }).status,
    ).toBe("blocked_traversal");
    expect(
      classifyWorkspaceLink("/etc/passwd", { projectDir: PROJECT_DIR, filePaths: FILE_PATHS }).status,
    ).toBe("blocked_outside_project");
    expect(
      classifyWorkspaceLink("javascript:alert(1)", {
        projectDir: PROJECT_DIR,
        filePaths: FILE_PATHS,
      }).status,
    ).toBe("blocked_protocol");
  });

  test("inline code matcher achieves 0% false positives and resolves exact + unique basenames", () => {
    const ctx = { projectDir: PROJECT_DIR, filePaths: FILE_PATHS };
    for (const nonPath of ["0.5", "v1.2", "window.location", "props.id", "console.log", "utils.js"]) {
      // Note: `utils.js` appears in 2 dirs so ambiguous basename stays inert!
      expect(resolveInlineCodeWorkspaceLink(nonPath, ctx)).toBeNull();
    }
    expect(resolveInlineCodeWorkspaceLink("index.html:12", ctx)).toEqual({
      status: "project_file",
      relativePath: "index.html",
      exists: true,
      line: 12,
    });
    expect(resolveInlineCodeWorkspaceLink("assets/bgm.mp3", ctx)).toEqual({
      status: "project_file",
      relativePath: "assets/bgm.mp3",
      exists: true,
    });
    expect(resolveInlineCodeWorkspaceLink("Inter.woff2", ctx)).toEqual({
      status: "project_file",
      relativePath: "assets/fonts/Inter.woff2",
      exists: true,
    });
    expect(findNearestExistingParentDir("assets/deleted/gone.mp4", FILE_PATHS)).toBe("assets");
  });

  test("CJK-aware @ / # / / trigger rules work without spaces while avoiding emails and file paths", () => {
    expect(findTriggerAtCursor("把背景换成@hero", "把背景换成@hero".length)).toEqual({
      trigger: "@",
      query: "hero",
      startIndex: 5,
      endIndex: 10,
    });
    expect(findTriggerAtCursor("参考（@样片", "参考（@样片".length)).toEqual({
      trigger: "@",
      query: "样片",
      startIndex: 3,
      endIndex: 6,
    });
    expect(findTriggerAtCursor("帮我找 @lib 科技感", "帮我找 @lib 科技感".length)).toEqual({
      trigger: "@",
      query: "lib 科技感",
      startIndex: 4,
      endIndex: 12,
    });
    expect(findTriggerAtCursor("联系 user@example.com", "联系 user@example.com".length)).toBeNull();
    expect(findTriggerAtCursor("打开 assets/hero.mp4", "打开 assets/hero.mp4".length)).toBeNull();
    expect(findTriggerAtCursor("/hyperframes", "/hyperframes".length)).toEqual({
      trigger: "/",
      query: "hyperframes",
      startIndex: 0,
      endIndex: 12,
    });
  });
});
