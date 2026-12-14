import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchKkphimMovies } from "../lib/kkphim-api";
import { LocalFeatureContext } from "./hero-banner";
import { KkphimHome, KkphimHomeSection } from "./kkphim-home";

vi.mock("../lib/kkphim-api", () => ({ fetchKkphimMovies: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

describe("KKPhim home section", () => {
  it("renders the first six films from the independently loaded catalog", async () => {
    vi.mocked(fetchKkphimMovies).mockResolvedValue({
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

    const section = await KkphimHomeSection({ featured: true });
    expect(renderToStaticMarkup(section)).toContain("Lựa chọn từ KKPhim");
    const recovered = renderToStaticMarkup(
      createElement(LocalFeatureContext.Provider, { value: true }, section),
    );
    expect(recovered).not.toContain("Lựa chọn từ KKPhim");
    expect(recovered).not.toContain("<h1");
    expect(recovered).toContain("Phim mới từ KKPhim");
    expect(recovered).toContain('href="/kkphim/hanh-trinh-6"');
  });

  it("uses a real provider movie as the feature without a local-media playback link", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimHome, {
        featured: true,
        items: [
          {
            id: "provider-1",
            slug: "cau-chuyen",
            title: "Câu chuyện từ nhà cung cấp",
            originalTitle: "A Story",
            posterUrl: "https://images.example.test/poster.jpg",
            thumbnailUrl: "https://images.example.test/backdrop.jpg",
            year: 2026,
            quality: "HD",
            language: "Vietsub",
            currentEpisode: "Tập 1",
          },
        ],
      }),
    );
    expect(markup).toContain("<h1");
    expect(markup).toContain('href="/kkphim/cau-chuyen"');
    expect(markup).toContain("Xem ngay");
    expect(markup).not.toContain("/media/provider-1");
    expect(markup).not.toContain("Hành tinh cát");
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
