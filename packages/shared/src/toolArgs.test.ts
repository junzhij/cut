import { describe, expect, test } from "bun:test";
import { APP_TOOL_DEFINITIONS } from "./appMcp.js";
import { STUDIO_TOOL_DEFINITIONS } from "./mcp.js";
import { checkToolArgs } from "./toolArgs.js";

const definitions = [...APP_TOOL_DEFINITIONS, ...STUDIO_TOOL_DEFINITIONS];
const check = (name: string, args: Record<string, unknown>) =>
  checkToolArgs(definitions.find((d) => d.name === name)!, args);
const errorOf = (name: string, args: Record<string, unknown>) => {
  const result = check(name, args);
  return result.ok ? null : result.error;
};

describe("checkToolArgs", () => {
  test("names the mistake and suggests the fix", () => {
    expect(errorOf("studio_contact_sheet", { tims: [1] })).toContain('Did you mean "times"?');
    expect(errorOf("library_search", { kind: "vidio" })).toContain('Did you mean "video"?');
    expect(errorOf("library_search", { limit: "2" })).toBe('"limit" must be integer, got "2".');
    expect(errorOf("library_get_item", {})).toBe('Missing required parameter "itemId".');
    expect(errorOf("studio_seek", { time: -1 })).toContain("at least 0");
    expect(errorOf("library_batch_organize", { patches: [{ id: "a" }] })).toContain('"patches"[0].id');
    expect(errorOf("studio_set_style", { handle: "h", styles: { color: 3 } })).toContain('"styles".color');
  });

  test("accepts valid calls and treats null as left out unless the tool gives null a meaning", () => {
    expect(check("library_search", { query: "雨", kind: "video", folderId: null, limit: null })).toEqual({
      ok: true,
      args: { query: "雨", kind: "video", folderId: null },
    });
    expect(check("studio_look", {}).ok).toBe(true);
  });
});
