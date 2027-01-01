import { describe, expect, test } from "bun:test";
import { batchUploads, sendUploadBatches } from "./uploadBatches.js";

const file = (name: string, size: number) => ({ name, size });

describe("batchUploads", () => {
  test("keeps the order, splits by size and count, and sends an oversized file alone", () => {
    const files = [file("a", 4), file("b", 4), file("c", 4), file("big", 99), file("d", 1), file("e", 1)];
    const names = (limits: { bytes?: number; files?: number }) =>
      batchUploads(files, limits).map((batch) => batch.map((f) => f.name).join(""));
    expect(names({ bytes: 10 })).toEqual(["ab", "c", "big", "de"]);
    expect(names({ bytes: 1000, files: 4 })).toEqual(["abcbig", "de"]);
    expect(batchUploads([])).toEqual([]);
  });
});

describe("sendUploadBatches", () => {
  const batches = [[file("a", 1)], [file("b", 1), file("c", 1)], [file("d", 1)]];

  test("a failed batch is reported and the later ones are still sent", async () => {
    const sent = await sendUploadBatches(batches, async (batch) => {
      if (batch[0]!.name === "b") throw new Error("quota");
      return batch.length;
    });
    expect(sent).toEqual({
      results: [1, 1],
      skipped: [
        { filename: "b", reason: "quota" },
        { filename: "c", reason: "quota" },
      ],
    });
  });

  test("throws the first error when nothing got through", async () => {
    let n = 0;
    await expect(
      sendUploadBatches(batches, async () => {
        throw new Error(`failure ${++n}`);
      }),
    ).rejects.toThrow("failure 1");
  });
});
