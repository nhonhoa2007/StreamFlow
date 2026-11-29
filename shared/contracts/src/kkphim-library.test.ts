import { describe, expect, it } from "vitest";
import {
  KkphimLibraryResponseSchema,
  KkphimPlaybackProgressInputSchema,
  KkphimPlaybackProgressResponseSchema,
  KkphimPlaybackStartInputSchema,
  KkphimSaveMovieInputSchema,
} from "./kkphim-library.js";

describe("KKPhim library contracts", () => {
  it("keeps provider IDs separate and records episode identity without server or URL fields", () => {
    const result = KkphimLibraryResponseSchema.parse({
      items: [
        {
          provider: "kkphim",
          movieId: "provider_movie-1",
          slug: "movie-one",
          title: "Movie One",
          posterUrl: "https://phimimg.com/movie-one.jpg",
          savedAt: "2026-11-26T00:00:00.000Z",
          progress: {
            episodeKey: "episode-02",
            episodeName: "Episode 2",
            positionMs: 12500,
            lastSequence: 7,
            updatedAt: "2026-11-26T00:01:00.000Z",
          },
        },
      ],
    });
    expect(result.items[0]?.progress).toMatchObject({
      episodeKey: "episode-02",
      positionMs: 12500,
      lastSequence: 7,
    });
    expect(result.items[0]).not.toHaveProperty("serverName");
    expect(result.items[0]?.progress).not.toHaveProperty("streamUrl");
  });

  it("validates safe saved metadata and bounded playback updates", () => {
    expect(
      KkphimSaveMovieInputSchema.safeParse({
        slug: "movie-one",
        title: "Movie One",
        posterUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      KkphimPlaybackStartInputSchema.safeParse({
        episodeKey: "episode-01",
        episodeName: "01",
      }).success,
    ).toBe(true);
    expect(
      KkphimPlaybackProgressInputSchema.safeParse({ sequence: 0, positionMs: 1 }).success,
    ).toBe(false);
    expect(
      KkphimPlaybackProgressResponseSchema.safeParse({
        status: "ignored",
        positionMs: 1000,
        lastSequence: 4,
      }).success,
    ).toBe(true);
  });
});
