import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const id = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const base = "https://api.example.test";
const image = "https://images.example.test/ocean.webp";
let thumbnails: typeof import("./media-thumbnail");
let fetcher: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  vi.resetModules();
  fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  thumbnails = await import("./media-thumbnail");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function reply(thumbnailUrl: unknown = image, mediaId = id) {
  return new Response(
    JSON.stringify({ mediaId, objectKey: "thumbnails/ocean.webp", thumbnailUrl }),
  );
}

describe("public thumbnails", () => {
  it("deduplicates simultaneous requests without reading private playback data", async () => {
    fetcher.mockResolvedValue(reply());
    expect(
      await Promise.all([
        thumbnails.fetchMediaThumbnail(id, base),
        thumbnails.fetchMediaThumbnail(id, base),
      ]),
    ).toEqual([image, image]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(
      `${base}/v1/playback/${id}/thumbnail`,
      expect.objectContaining({ credentials: "omit" }),
    );
  });

  it("keeps cache entries separated by API origin", async () => {
    fetcher
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(reply("https://other.example.test/ocean.webp"));
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBe(image);
    expect(await thumbnails.fetchMediaThumbnail(id, "https://other-api.example.test")).toBe(
      "https://other.example.test/ocean.webp",
    );
  });

  it.each([
    "javascript:alert(1)",
    "data:image/svg+xml,unsafe",
    "https://user:pass@example.test/image.jpg",
    "//example.test/image.jpg",
  ])("rejects an unsafe thumbnail URL: %s", async (url) => {
    fetcher.mockResolvedValue(reply(url));
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBeNull();
  });

  it.each(["/\\\\user:pass@example.test/image.jpg", "/\n/example.test/image.jpg"])(
    "rejects an external URL disguised as a local path: %s",
    (url) => {
      expect(thumbnails.safeImageUrl(url)).toBeUndefined();
    },
  );

  it("rejects another media item's thumbnail", async () => {
    fetcher.mockResolvedValue(reply(image, "another-id"));
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBeNull();
  });

  it("returns a fallback for invalid JSON or a failed service", async () => {
    fetcher
      .mockResolvedValueOnce(new Response("not json"))
      .mockRejectedValueOnce(new Error("offline"));
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBeNull();
    expect(await thumbnails.fetchMediaThumbnail("another-id", base)).toBeNull();
  });

  it("retries a failed thumbnail after its short negative-cache lifetime", async () => {
    vi.useFakeTimers();
    fetcher.mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(reply());
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBeNull();
    vi.setSystemTime(Date.now() + 16000);
    expect(await thumbnails.fetchMediaThumbnail(id, base)).toBe(image);
  });

  it("evicts old public entries instead of retaining an unbounded catalog", async () => {
    fetcher.mockImplementation(async (url: string) => {
      const mediaId = url.split("/").at(-2) as string;
      return reply(image, mediaId);
    });
    for (let index = 0; index < 100; index++)
      await thumbnails.fetchMediaThumbnail(`media-${index}`, base);
    await thumbnails.fetchMediaThumbnail("media-0", base);
    expect(fetcher).toHaveBeenCalledTimes(101);
  });
});
