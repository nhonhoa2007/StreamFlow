import { Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { KkphimHomeSection } from "../components/kkphim-home";
import { fetchKkphimMovies } from "../lib/kkphim-api";
import { fetchMedia } from "../lib/media-api";
import HomePage from "./page";
vi.mock("../lib/media-api", () => ({ fetchMedia: vi.fn() }));
vi.mock("../lib/kkphim-api", () => ({ fetchKkphimMovies: vi.fn() }));
beforeEach(() => {
  vi.mocked(fetchKkphimMovies).mockReturnValue(new Promise(() => {}));
});
describe("Home recovery", () => {
  it.each(["unavailable", "empty"])(
    "returns the %s local catalog while KKPhim is pending",
    async (localState) => {
      vi.mocked(fetchMedia).mockResolvedValueOnce(
        localState === "unavailable"
          ? { error: "Unavailable" }
          : { data: { items: [], hasMore: false, nextCursor: null } },
      );
      const page = await HomePage();
      const boundary = page.props.children;
      expect(boundary.type).toBe(Suspense);
      expect(boundary.props.children.type).toBe(KkphimHomeSection);
      const fallback = renderToStaticMarkup(boundary.props.fallback);
      expect(fallback).toContain("Đang tải phim từ KKPhim");
      expect(fallback).toContain('role="status"');
      expect(fallback).toContain('href="/kkphim"');
    },
  );

  it("resets the client catalog when a server retry recovers new data", async () => {
    vi.mocked(fetchMedia).mockResolvedValueOnce({ error: "Unavailable" });
    const failed = await HomePage();
    vi.mocked(fetchMedia).mockResolvedValueOnce({
      data: {
        items: [
          {
            id: "v",
            title: "Ocean",
            slug: "ocean",
            type: "VIDEO",
            durationMs: 12000,
            classificationLabels: [],
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    });
    const recovered = await HomePage();
    expect(recovered.key).not.toBe(failed.key);
    expect(recovered.props.initialItems).toHaveLength(1);
  });
});
