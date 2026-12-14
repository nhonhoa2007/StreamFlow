import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SearchSurface } from "./search-surface";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../lib/library-context", () => ({
  useLibrary: () => ({ savedIds: new Set(), toggle: vi.fn() }),
}));
vi.mock("../lib/playback-context", () => ({ usePlayback: () => ({ play: vi.fn() }) }));

describe("search sources", () => {
  it("switches to the provider with the same query but not local-only filters or cursors", () => {
    const markup = renderToStaticMarkup(
      createElement(SearchSurface, {
        query: "Biển & trời",
        items: [],
        type: "VIDEO",
        classification: "documentary",
        sort: "title_asc",
        minDurationMs: 60000,
        nextCursor: "local-cursor",
      }),
    );
    expect(markup).toContain('href="/kkphim?q=Bi%E1%BB%83n+%26+tr%E1%BB%9Di"');
    expect(markup).not.toMatch(/href="\/kkphim[^\"]*(?:cursor|classification|type|sort)=/);
  });
  it("retains supported local filters in type-switch links", () => {
    const markup = renderToStaticMarkup(
      createElement(SearchSurface, {
        query: "ocean",
        items: [],
        classification: "documentary",
        sort: "title_asc",
        publishedAfter: "2020-01-01",
      }),
    );
    expect(markup).toContain(
      'href="/search?q=ocean&amp;type=AUDIO&amp;classification=documentary&amp;sort=title_asc&amp;publishedAfter=2020-01-01"',
    );
  });
});
