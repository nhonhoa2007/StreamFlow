import type { KkphimLibraryItem } from "@streamflow/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KkphimSavedMoviesView } from "./kkphim-saved-movies";

const saved: KkphimLibraryItem = {
  provider: "kkphim",
  movieId: "66aa88990000111122223331",
  slug: "hanh-trinh-moi",
  title: "Hành Trình Mới",
  posterUrl: "https://phimimg.com/hanh-trinh-moi.jpg",
  savedAt: "2026-11-26T00:00:00.000Z",
  progress: {
    episodeKey: "tap-4",
    episodeName: "4",
    positionMs: 32500,
    lastSequence: 3,
    updatedAt: "2026-11-26T00:00:00.000Z",
  },
};

describe("KKPhim saved movies view", () => {
  it("keeps a saved movie available with a stable episode resume link", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimSavedMoviesView, {
        items: [saved],
        loading: false,
        error: "",
        pendingIds: new Set<string>(),
        onRemove: vi.fn(),
        onRetry: vi.fn(),
      }),
    );

    expect(markup).toContain("Hành Trình Mới");
    expect(markup).toContain('href="/kkphim/hanh-trinh-moi?resume=1"');
    expect(markup).toContain("Tập 4");
    expect(markup).toContain("00:32");
    expect(markup).toContain('aria-label="Remove Hành Trình Mới from saved movies"');
  });

  it("shows retry feedback without dropping saved rows after a load failure", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimSavedMoviesView, {
        items: [saved],
        loading: false,
        error: "Saved movies could not be refreshed.",
        pendingIds: new Set<string>(),
        onRemove: vi.fn(),
        onRetry: vi.fn(),
      }),
    );

    expect(markup).toContain("Saved movies could not be refreshed.");
    expect(markup).toContain("Hành Trình Mới");
  });

  it("does not show an empty-library state when the first load fails", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimSavedMoviesView, {
        items: [],
        loading: false,
        error: "Saved movies could not be loaded.",
        pendingIds: new Set<string>(),
        onRemove: vi.fn(),
        onRetry: vi.fn(),
      }),
    );

    expect(markup).toContain("Saved movies could not be loaded.");
    expect(markup).not.toContain("No KKPhim movies saved");
  });
});
