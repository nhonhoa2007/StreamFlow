import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchKkphimMovies } from "../lib/kkphim-api";
import { KkphimHomeSection } from "./kkphim-home";

vi.mock("../lib/kkphim-api", () => ({ fetchKkphimMovies: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

describe("KKPhim home section", () => {
  it("renders the first six films from the independently loaded catalog", async () => {
    vi.mocked(fetchKkphimMovies).mockResolvedValueOnce({
      data: {
        items: Array.from({ length: 7 }, (_, index) => ({
          id: `66aa8899000011112222333${index}`,
          slug: `hanh-trinh-${index + 1}`,
          title: `Hành Trình ${index + 1}`,
          originalTitle: `Journey ${index + 1}`,
          posterUrl: `https://phimimg.com/upload/vod/20261108-1/hanh-trinh-${index + 1}.jpg`,
          thumbnailUrl: null,
          year: 2026,
          quality: "HD",
          language: "Vietsub",
          currentEpisode: "Hoàn Tất (12/12)",
        })),
        page: 1,
        totalPages: 1,
        totalItems: 7,
        hasMore: false,
      },
    });
    const markup = renderToStaticMarkup(await KkphimHomeSection());
    expect(markup).toContain("Phim mới từ KKPhim");
    expect(markup).toContain('href="/kkphim/hanh-trinh-1"');
    expect(markup).toContain('href="/kkphim/hanh-trinh-6"');
    expect(markup).not.toContain('href="/kkphim/hanh-trinh-7"');
  });

  it("keeps a browse action available when KKPhim is unavailable", async () => {
    vi.mocked(fetchKkphimMovies).mockResolvedValueOnce({ error: "Unavailable" });
    const markup = renderToStaticMarkup(await KkphimHomeSection());
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('href="/kkphim"');
  });

  it("offers discovery when the KKPhim catalog is empty", async () => {
    vi.mocked(fetchKkphimMovies).mockResolvedValueOnce({
      data: { items: [], page: 1, totalPages: 1, totalItems: 0, hasMore: false },
    });
    const markup = renderToStaticMarkup(await KkphimHomeSection());
    expect(markup).toContain("Chưa có phim mới");
    expect(markup).toContain('href="/kkphim"');
  });
});
