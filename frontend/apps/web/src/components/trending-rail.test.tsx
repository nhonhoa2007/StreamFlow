import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { discoveryFeed, discoveryItems, recommendationFeed } from "../../test-fixtures/discovery";
import { recordDiscoveryInteraction } from "../lib/discovery-api";
import { TrendingRailView } from "./trending-rail";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../lib/playback-context", () => ({ usePlayback: () => ({ play: vi.fn() }) }));
vi.mock("../lib/library-context", () => ({
  useLibrary: () => ({ savedIds: new Set(), toggle: vi.fn() }),
}));
vi.mock("../lib/discovery-api", () => ({ recordDiscoveryInteraction: vi.fn() }));

describe("homepage discovery rail", () => {
  it("renders at most ten ranked items using existing cards without counting server rendering", () => {
    const markup = renderToStaticMarkup(createElement(TrendingRailView, { feed: discoveryFeed() }));
    expect(markup).toContain("Đang thịnh hành");
    expect(markup.match(/<article/g)).toHaveLength(10);
    expect(markup).not.toContain("Vừa phát hành");
    expect(recordDiscoveryInteraction).not.toHaveBeenCalled();
  });

  it.each(["empty", "stale"] as const)("labels the %s fallback honestly", (fallbackReason) => {
    const markup = renderToStaticMarkup(
      createElement(TrendingRailView, {
        feed: discoveryFeed({ source: "recent", fallbackReason, items: [discoveryItems[0]] }),
      }),
    );
    expect(markup).toContain("Vừa phát hành");
    expect(markup).not.toContain("Đang thịnh hành");
    expect(markup).toContain(discoveryItems[0].title);
  });

  it("hides the feature for a disabled response", () => {
    const markup = renderToStaticMarkup(
      createElement(TrendingRailView, {
        feed: discoveryFeed({
          source: "disabled",
          fallbackReason: "disabled",
          items: [],
          trackingToken: null,
        }),
      }),
    );
    expect(markup).toBe("");
  });

  it("does not add an empty rail", () => {
    expect(
      renderToStaticMarkup(
        createElement(TrendingRailView, {
          feed: discoveryFeed({
            source: "recent",
            fallbackReason: "empty",
            items: [],
            trackingToken: null,
          }),
        }),
      ),
    ).toBe("");
  });

  it("labels only a personalized feed as tailored to the viewer", () => {
    const markup = renderToStaticMarkup(
      createElement(TrendingRailView, { feed: recommendationFeed() }),
    );
    expect(markup).toContain("Dành cho bạn");
    expect(markup).not.toContain("Đang thịnh hành");
    expect(markup.match(/<article/g)).toHaveLength(10);
    expect(recordDiscoveryInteraction).not.toHaveBeenCalled();
  });

  it.each([
    recommendationFeed({ source: "trending", fallbackReason: "control", experiment: "control" }),
    recommendationFeed({ source: "recent", fallbackReason: "no_signals" }),
    recommendationFeed({ source: "recent", fallbackReason: "no_matches" }),
  ])("keeps an honest title for the $fallbackReason recommendation fallback", (feed) => {
    const markup = renderToStaticMarkup(createElement(TrendingRailView, { feed }));
    expect(markup).not.toContain("Dành cho bạn");
    expect(markup).toContain(feed.source === "trending" ? "Đang thịnh hành" : "Vừa phát hành");
  });
});
