import type { KkphimMovieDetail } from "@streamflow/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KkphimDetails } from "./kkphim-details";

vi.mock("../lib/auth-context", () => ({
  useAuth: () => ({ user: null, accessToken: null, isLoading: false, openAuthModal: vi.fn() }),
}));
vi.mock("../lib/playback-context", () => ({
  usePlayback: () => ({ mediaRef: { current: null }, close: vi.fn() }),
}));
const movie: KkphimMovieDetail = {
  id: "provider-1",
  slug: "mot-cau-chuyen",
  title: "Một câu chuyện",
  originalTitle: "A story",
  posterUrl: "https://images.example.test/poster.jpg",
  thumbnailUrl: "https://images.example.test/backdrop.jpg",
  year: 2026,
  quality: "HD",
  language: "Vietsub",
  currentEpisode: "Full",
  duration: "120 phút",
  status: "completed",
  description: "Nội dung được trả về từ API.",
  categories: ["Phiêu lưu"],
  countries: [],
  directors: ["Đạo diễn"],
  actors: [],
  servers: [
    {
      name: "Nguồn thật",
      episodes: [
        {
          name: "Full",
          slug: "full",
          streamUrl: "https://video.example.test/full.m3u8",
          embedUrl: null,
        },
      ],
    },
  ],
};

describe("provider detail presentation", () => {
  it("uses the backdrop, real synopsis and an accessible source/episode panel", () => {
    const markup = renderToStaticMarkup(createElement(KkphimDetails, { movie }));
    expect(markup).toContain('src="https://images.example.test/backdrop.jpg"');
    expect(markup).toContain("Về bộ phim");
    expect(markup).toContain(movie.description);
    expect(markup).toContain("Chọn nguồn phát");
    expect(markup).toContain('aria-label="Xem tập Full"');
    expect(markup).not.toContain("/media/provider-1");
  });
  it("does not offer playback for an unavailable source", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimDetails, { movie: { ...movie, servers: [] } }),
    );
    expect(markup).toContain("Phim chưa có tập phát được");
    expect(markup).not.toContain('aria-label="Xem tập');
  });
});
