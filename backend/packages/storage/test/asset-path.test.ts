import { describe, expect, it } from "vitest";
import {
  assertSafeRelativePath,
  createProcessingPrefix,
  createSourceObjectKey,
} from "../src/asset-path.js";

describe("server allocated asset paths", () => {
  it("rejects empty, absolute, backslash, and encoded traversal paths", () => {
    for (const path of [
      "",
      "/secret",
      "../secret",
      "%2e%2e/secret",
      "a/%2E%2e/b",
      "a\\b",
      "a%2fb",
    ]) {
      expect(() => assertSafeRelativePath(path)).toThrow();
    }
  });

  it("normalizes safe derivative paths", () => {
    expect(assertSafeRelativePath("hls/720p/segment-00001.ts")).toBe("hls/720p/segment-00001.ts");
  });

  it("allocates unique private source keys and immutable processing prefixes", () => {
    const mediaId = "4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7";
    const source = createSourceObjectKey(mediaId, "my song.mp3");
    expect(source).toMatch(new RegExp(`^originals/${mediaId}/[a-f0-9-]+/my_song\\.mp3$`));
    const runId = "82b1c604-9e5e-45e6-a529-3d5f9c845908";
    expect(createProcessingPrefix(mediaId, runId)).toBe(`processed/${mediaId}/${runId}`);
  });

  it("fits stored keys to 255 characters and makes dot-only filenames safe", () => {
    const mediaId = "4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7";
    expect(createSourceObjectKey(mediaId, `${"a".repeat(250)}.mp3`)).toHaveLength(255);
    const dots = createSourceObjectKey(mediaId, "..");
    expect(assertSafeRelativePath(dots)).toBe(dots);
    expect(dots).not.toContain("..");
  });
});
