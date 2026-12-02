import type { DatabaseHandle } from "@streamflow/database";
import { describe, expect, it, vi } from "vitest";
import { PlaybackService } from "./playback.service.js";
function handle(type: "AUDIO" | "VIDEO", assets: Record<string, unknown>[]): DatabaseHandle {
  const db = {
    select: vi
      .fn()
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: () => [{ id: "media", type, title: "Title", processingRunId: null }],
          }),
        }),
      })
      .mockReturnValueOnce({ from: () => ({ where: () => assets }) }),
  };
  return { db } as unknown as DatabaseHandle;
}
describe("playback source selection", () => {
  it("returns only the public HLS master for audio", async () => {
    const service = new PlaybackService(
      handle("AUDIO", [
        { kind: "SOURCE_AUDIO", storageScope: "PRIVATE", objectKey: "originals/recording.mp3" },
        { kind: "HLS_PLAYLIST", storageScope: "PUBLIC", objectKey: "published/media/master.m3u8" },
      ]),
      {
        STORAGE_PUBLIC_URL: "https://media.example.com",
        JWT_SECRET: "test-secret-that-is-at-least-32-characters-long",
      },
    );
    const result = await service.getManifest("media");
    expect(result.sourceUrl).toBeUndefined();
    expect(result.masterPlaylistUrl).toBe("https://media.example.com/published/media/master.m3u8");
  });
  it.each(["AUDIO", "VIDEO"] as const)(
    "returns 404 for READY %s without playable assets",
    async (type) => {
      const service = new PlaybackService(handle(type, []), {
        JWT_SECRET: "test-secret-that-is-at-least-32-characters-long",
      });
      await expect(service.getManifest("media")).rejects.toMatchObject({ status: 404 });
    },
  );
  it("returns 404 for video with an original but no HLS master", async () => {
    const service = new PlaybackService(
      handle("VIDEO", [{ kind: "SOURCE_VIDEO", objectKey: "raw/movie.mp4" }]),
      { JWT_SECRET: "test-secret-that-is-at-least-32-characters-long" },
    );
    await expect(service.getManifest("media")).rejects.toMatchObject({ status: 404 });
  });
  it("keeps video playback on HLS without exposing the original video", async () => {
    const service = new PlaybackService(
      handle("VIDEO", [
        { kind: "SOURCE_VIDEO", objectKey: "raw/movie.mp4" },
        { kind: "HLS_PLAYLIST", storageScope: "PUBLIC", objectKey: "hls/media/master.m3u8" },
      ]),
      {
        STORAGE_PUBLIC_URL: "https://media.example.com",
        JWT_SECRET: "test-secret-that-is-at-least-32-characters-long",
      },
    );
    const result = await service.getManifest("media");
    expect(result.sourceUrl).toBeUndefined();
    expect(result.masterPlaylistUrl).toBe("https://media.example.com/hls/media/master.m3u8");
  });
});
