import { describe, expect, it } from "vitest";
import { KkphimEpisodeSchema, KkphimMoviePageSchema, KkphimMovieSchema } from "./kkphim.js";

const movie = {
  id: "672e913d20a9e061adc429ef",
  slug: "mot-bo-phim",
  title: "Một bộ phim",
  originalTitle: "A Movie",
  posterUrl: "https://phimimg.com/upload/vod/movie.jpg",
  thumbnailUrl: null,
  year: 2026,
  quality: "HD",
  language: "Vietsub",
  currentEpisode: "Tập 2",
};

describe("KKPhim public contracts", () => {
  it("accepts provider identifiers without weakening the local UUID contracts", () => {
    expect(KkphimMovieSchema.parse(movie).id).toBe("672e913d20a9e061adc429ef");
  });

  it("rejects unsafe poster and playback URL protocols", () => {
    expect(
      KkphimMovieSchema.safeParse({ ...movie, posterUrl: "javascript:alert(1)" }).success,
    ).toBe(false);
    expect(
      KkphimEpisodeSchema.safeParse({
        name: "Tập 1",
        slug: "tap-1",
        streamUrl: "file:///etc/passwd",
        embedUrl: null,
      }).success,
    ).toBe(false);
    expect(
      KkphimEpisodeSchema.safeParse({
        name: "Tập 1",
        slug: "tap-1",
        streamUrl: null,
        embedUrl: "data:text/html,hello",
      }).success,
    ).toBe(false);
  });

  it("keeps unavailable episodes visible without inventing a stream URL", () => {
    expect(
      KkphimEpisodeSchema.parse({
        name: "Trailer",
        slug: "trailer",
        streamUrl: null,
        embedUrl: null,
      }).streamUrl,
    ).toBeNull();
  });

  it("reports malformed URLs as validation errors instead of throwing", () => {
    expect(KkphimMovieSchema.safeParse({ ...movie, posterUrl: "not a URL" }).success).toBe(false);
  });

  it("accepts an empty search result and rejects invalid pagination", () => {
    const empty = { items: [], page: 1, totalPages: 0, totalItems: 0, hasMore: false };
    expect(KkphimMoviePageSchema.parse(empty)).toEqual(empty);
    expect(KkphimMoviePageSchema.safeParse({ ...empty, page: 0 }).success).toBe(false);
    expect(KkphimMoviePageSchema.safeParse({ ...empty, totalPages: -1 }).success).toBe(false);
  });
});
