import type { CreatorAnalyticsResponse } from "@streamflow/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CreatorAnalyticsView } from "./creator-analytics";

const partial: CreatorAnalyticsResponse = {
  collectionStartedAt: "2026-11-20T00:00:00.000Z",
  sevenDayWindowStart: "2026-11-20T00:00:00.000Z",
  thirtyDayWindowStart: "2026-10-28T00:00:00.000Z",
  windowEnd: "2026-11-27T00:00:00.000Z",
  completeSevenDayWindow: true,
  completeThirtyDayWindow: false,
  items: [
    {
      mediaId: "11111111-1111-4111-8111-111111111111",
      title: "My published video",
      playbackStarts7d: 9,
      playbackStarts30d: 14,
    },
  ],
};

describe("creator analytics view", () => {
  it("shows owned media counts and explains incomplete collection history", () => {
    const markup = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, { report: partial, loading: false, error: "" }),
    );

    expect(markup).toContain("My published video");
    expect(markup).toContain(">9</td>");
    expect(markup).toContain(">14</td>");
    expect(markup).toContain("Signed-in playback session starts");
    expect(markup).toContain("The 30-day window is still building");
    expect(markup).not.toContain("The 7-day window is still building");
    expect(markup).toContain("2026-11-20T00:00:00.000Z");
  });

  it("marks both totals as partial when collection began within the seven-day window", () => {
    const markup = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, {
        report: { ...partial, completeSevenDayWindow: false },
        loading: false,
        error: "",
      }),
    );

    expect(markup).toContain("The 7-day window is still building");
    expect(markup).toContain("The 30-day window is still building");
    expect(markup).toContain("its total includes only collected days");
  });

  it("shows complete-window and empty-state information", () => {
    const complete = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, {
        report: { ...partial, completeThirtyDayWindow: true },
        loading: false,
        error: "",
      }),
    );
    const empty = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, {
        report: { ...partial, items: [] },
        loading: false,
        error: "",
      }),
    );

    expect(complete).not.toContain("The 30-day window is still building");
    expect(complete).not.toContain("The 7-day window is still building");
    expect(empty).toContain("No creator content yet");
  });

  it("keeps counts hidden while loading or when the request failed", () => {
    const loading = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, { report: partial, loading: true, error: "" }),
    );
    const failed = renderToStaticMarkup(
      createElement(CreatorAnalyticsView, {
        report: null,
        loading: false,
        error: "Your playback statistics could not be loaded.",
      }),
    );

    expect(loading).toContain("Loading content stats");
    expect(loading).not.toContain("My published video");
    expect(failed).toContain("Content stats are unavailable");
    expect(failed).not.toContain("<table");
  });
});
