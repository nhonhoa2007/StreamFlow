import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SearchScope } from "./search-scope";

describe("search source links", () => {
  it("switches from the provider to StreamFlow without carrying provider pagination", () => {
    const markup = renderToStaticMarkup(
      createElement(SearchScope, { query: "Ocean & sky", active: "kkphim" }),
    );
    expect(markup).toContain('href="/search?q=Ocean+%26+sky"');
    expect(markup).not.toContain("page=");
    expect(markup.match(/<a\b[^>]*href="\/kkphim[^>]*>/)?.[0]).toContain('aria-current="page"');
  });
});
