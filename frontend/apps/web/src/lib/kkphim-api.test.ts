import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchKkphimMovie, fetchKkphimMovies, searchKkphimMovies } from "./kkphim-api";

const movie = {
  id: "6915bf49233209f507b44818",
  slug: "gio-mua-di-qua",
  title: "Gió Mùa Đi Qua",
  originalTitle: "When the Monsoon Passes",
  posterUrl: "https://phimimg.com/upload/vod/20261107/poster.jpg",
  thumbnailUrl: "https://phimimg.com/upload/vod/20261107/thumb.jpg",
  year: 2026,
  quality: "HD",
  language: "Vietsub",
  currentEpisode: "Tập 3",
};
const page = { items: [movie], page: 2, totalPages: 12, totalItems: 230, hasMore: true };

afterEach(() => vi.restoreAllMocks());

describe("KKPhim API boundary", () => {
  it("loads a numbered catalog page with external movie identifiers intact", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(page)));
    const result = await fetchKkphimMovies(2, "http://api.local");
    expect(fetch).toHaveBeenCalledWith(
      "http://api.local/v1/kkphim/movies?page=2",
      expect.any(Object),
    );
    expect(result.data).toEqual(page);
  });

  it("encodes Vietnamese search and retains the requested page", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(page)));
    await searchKkphimMovies("gió & mưa", 2, "http://api.local");
    const url = new URL(String(fetch.mock.calls[0]?.[0]));
    expect(url.pathname).toBe("/v1/kkphim/search");
    expect(url.searchParams.get("q")).toBe("gió & mưa");
    expect(url.searchParams.get("page")).toBe("2");
  });

  it("retains episode servers from a validated detail response", async () => {
    const detail = {
      ...movie,
      description: "Một câu chuyện về gia đình.",
      categories: ["Tâm Lý"],
      countries: ["Việt Nam"],
      actors: ["Minh Anh"],
      directors: ["Hoàng Nam"],
      duration: "45 phút/tập",
      status: "ongoing",
      servers: [
        {
          name: "Vietsub #1",
          episodes: [
            {
              name: "2",
              slug: "tap-2",
              streamUrl: "https://stream.example/tap-2/index.m3u8",
              embedUrl: null,
            },
          ],
        },
      ],
    };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(detail)));
    const result = await fetchKkphimMovie(movie.slug, "http://api.local");
    expect(fetch).toHaveBeenCalledWith(
      "http://api.local/v1/kkphim/movies/gio-mua-di-qua",
      expect.any(Object),
    );
    expect(result.data?.servers[0]?.episodes[0]?.slug).toBe("tap-2");
  });

  it("rejects malformed upstream data instead of displaying broken movie cards", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ items: [movie] })),
    );
    const result = await fetchKkphimMovies(1, "http://api.local");
    expect(result.data).toBeUndefined();
    expect(result.error).toBeTruthy();
  });

  it("returns a recoverable error when the provider request fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("upstream unavailable"));
    const result = await fetchKkphimMovies(1, "http://api.local");
    expect(result.data).toBeUndefined();
    expect(result.error).toBeTruthy();
  });
});
