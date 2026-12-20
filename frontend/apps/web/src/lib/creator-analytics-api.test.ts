import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "./auth-fetch";
import { fetchCreatorAnalytics } from "./creator-analytics-api";

vi.mock("./auth-fetch", () => ({ authenticatedFetch: vi.fn() }));

const report = {
  collectionStartedAt: "2026-11-26T12:00:00.000Z",
  watchTimeCollectionStartedAt: "2026-12-21T00:00:00.000Z",
  sevenDayWindowStart: "2026-11-20T00:00:00.000Z",
  thirtyDayWindowStart: "2026-10-28T00:00:00.000Z",
  windowEnd: "2026-11-26T13:00:00.000Z",
  completeSevenDayWindow: false,
  completeThirtyDayWindow: false,
  completeSevenDayWatchTimeWindow: false,
  completeThirtyDayWatchTimeWindow: false,
  items: [
    {
      mediaId: "11111111-1111-4111-8111-111111111111",
      title: "My video",
      playbackStarts7d: 2,
      playbackStarts30d: 4,
      watchTimeMs7d: 90_000,
      watchTimeMs30d: 180_000,
    },
  ],
};

function respond(body: unknown, status = 200) {
  vi.mocked(authenticatedFetch).mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
}

afterEach(() => vi.resetAllMocks());

describe("creator analytics API", () => {
  it("uses the current account endpoint without caching private counts", async () => {
    const signal = new AbortController().signal;
    respond(report);

    expect(await fetchCreatorAnalytics("owner-token", signal, "http://api.local")).toEqual({
      data: report,
    });
    expect(authenticatedFetch).toHaveBeenCalledWith(
      "http://api.local/v1/me/creator-analytics",
      "owner-token",
      { cache: "no-store", method: "GET", signal },
    );
  });

  it("accepts an empty owner report while preserving partial-window metadata", async () => {
    respond({ ...report, items: [] });

    expect(await fetchCreatorAnalytics("new-owner", undefined, "http://api.local")).toEqual({
      data: { ...report, items: [] },
    });
  });

  it("rejects invalid counts instead of displaying malformed statistics", async () => {
    respond({ ...report, items: [{ ...report.items[0], playbackStarts7d: -1 }] });

    expect(await fetchCreatorAnalytics("owner-token", undefined, "http://api.local")).toEqual({
      error: "The playback statistics response was invalid.",
    });
  });

  it("returns no report after authorization or transport failure", async () => {
    respond({ message: "Unauthorized" }, 401);
    expect(await fetchCreatorAnalytics("expired-token", undefined, "http://api.local")).toEqual({
      error: "Your playback statistics could not be loaded.",
    });

    vi.mocked(authenticatedFetch).mockRejectedValueOnce(new TypeError("Network unavailable"));
    expect(await fetchCreatorAnalytics("owner-token", undefined, "http://api.local")).toEqual({
      error: "Your playback statistics could not be loaded.",
    });
  });
});
