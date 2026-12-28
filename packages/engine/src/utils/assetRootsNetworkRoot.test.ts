import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const looked = vi.hoisted(() => ({ at: [] as string[] }));

vi.mock("@cut/parsers/asset-resolution", async (original) => ({
  ...(await original<typeof import("@cut/parsers/asset-resolution")>()),
  // POSIX has no second network root, so the answer Windows gives for `\\server\share` is stood in here.
  namesAnotherNetworkRoot: (_base: string, target: string) => target.startsWith("/share/"),
}));
vi.mock("@cut/core/safe-path", async (original) => {
  const actual = await original<typeof import("@cut/core/safe-path")>();
  return {
    ...actual,
    realFilePath: (path: string) => {
      looked.at.push(path);
      return actual.realFilePath(path);
    },
  };
});

const { isPrivateUnderAssetRoots } = await import("./assetRoots.js");

describe("isPrivateUnderAssetRoots on another network root", () => {
  it("answers without looking at the file", () => {
    expect(isPrivateUnderAssetRoots("/share/.git/clip.mp4", ["/project"], true)).toBe(false);
    expect(looked.at).toEqual([]);
  });

  it("still looks at a file on this machine when asked to", () => {
    const file = fileURLToPath(import.meta.url);
    expect(isPrivateUnderAssetRoots(file, ["/project"], true)).toBe(false);
    expect(looked.at).toContain(file);
  });

  it("does not look at a name that is no file", () => {
    looked.at.length = 0;
    const inline = `/project/data:video/mp4;base64,${"A/".repeat(20_000)}`;
    expect(isPrivateUnderAssetRoots(inline, ["/project", "/work"], true)).toBe(false);
    expect(looked.at).toEqual([]);
  });
});
