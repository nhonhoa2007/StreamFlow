import type { ConfirmDiscoveryPlayback, DiscoveryInteraction } from "@streamflow/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discoveryFeed, discoveryItems, recommendationFeed } from "../../test-fixtures/discovery";
import { authenticatedFetch } from "./auth-fetch";
import {
  confirmDiscoveryPlayback,
  fetchRecommendationFeed,
  fetchTrendingFeed,
  recordDiscoveryInteraction,
} from "./discovery-api";

vi.mock("./auth-fetch", () => ({ authenticatedFetch: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

describe("discovery transport", () => {
  it.each([
    discoveryFeed(),
    discoveryFeed({ source: "recent", fallbackReason: "empty" }),
    discoveryFeed({
      source: "disabled",
      fallbackReason: "disabled",
      items: [],
      trackingToken: null,
    }),
  ])("parses the canonical $source feed", async (feed) => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(feed));
    const controller = new AbortController();
    expect(await fetchTrendingFeed("http://api.test/", { signal: controller.signal })).toEqual({
      data: feed,
    });
    expect(request).toHaveBeenCalledWith("http://api.test/v1/discovery/trending", {
      cache: "no-store",
      signal: controller.signal,
    });
  });

  it("rejects an invalid or oversized feed instead of displaying unvalidated items", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ ...discoveryFeed(), items: [...discoveryItems, discoveryItems[0]] }),
    );
    expect((await fetchTrendingFeed()).data).toBeUndefined();
  });

  it("isolates a feed outage from the catalog", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    await expect(fetchTrendingFeed()).resolves.toEqual({ error: expect.any(String) });
  });

  it.each([
    recommendationFeed(),
    recommendationFeed({ source: "trending", fallbackReason: "control", experiment: "control" }),
    recommendationFeed({ source: "recent", fallbackReason: "no_signals" }),
  ])("reads the authenticated $source feed without a client account selector", async (feed) => {
    vi.mocked(authenticatedFetch).mockResolvedValueOnce(Response.json(feed));
    const controller = new AbortController();
    expect(
      await fetchRecommendationFeed("account-token", "http://api.test/", {
        signal: controller.signal,
      }),
    ).toEqual({ data: feed });
    expect(authenticatedFetch).toHaveBeenLastCalledWith(
      "http://api.test/v1/discovery/recommendations",
      "account-token",
      { cache: "no-store", signal: controller.signal },
    );
  });

  it("rejects invalid recommendation context and absorbs a session outage", async () => {
    vi.mocked(authenticatedFetch)
      .mockResolvedValueOnce(Response.json({ ...recommendationFeed(), experiment: "invented" }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new Error("offline"));
    for (let attempt = 0; attempt < 3; attempt++)
      await expect(fetchRecommendationFeed("account-token")).resolves.toEqual({
        error: expect.any(String),
      });
  });

  it("sends guest rail interactions without an authentication dependency", async () => {
    const payload: DiscoveryInteraction = {
      eventId: crypto.randomUUID(),
      token: "signed-context",
      type: "selection",
      mediaId: discoveryItems[0].id,
    };
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ recorded: true }));
    expect(await recordDiscoveryInteraction(payload, "http://api.test")).toEqual({
      data: { recorded: true },
    });
    expect(request).toHaveBeenCalledWith("http://api.test/v1/discovery/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  it("confirms real playback through the session-aware authenticated transport", async () => {
    const payload: ConfirmDiscoveryPlayback = {
      eventId: crypto.randomUUID(),
      token: "signed-context",
    };
    vi.mocked(authenticatedFetch).mockResolvedValueOnce(Response.json({ recorded: true }));
    await confirmDiscoveryPlayback("account-token", "session/id", payload, "http://api.test");
    expect(authenticatedFetch).toHaveBeenCalledWith(
      "http://api.test/v1/playback/sessions/session%2Fid/discovery-start",
      "account-token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      },
    );
  });

  it("absorbs interaction and playback confirmation transport failures", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    vi.mocked(authenticatedFetch).mockRejectedValueOnce(new Error("offline"));
    const payload = { eventId: crypto.randomUUID(), token: "signed-context" };
    await expect(recordDiscoveryInteraction({ ...payload, type: "impression" })).resolves.toEqual({
      error: expect.any(String),
    });
    await expect(confirmDiscoveryPlayback("token", "session", payload)).resolves.toEqual({
      error: expect.any(String),
    });
  });
});
