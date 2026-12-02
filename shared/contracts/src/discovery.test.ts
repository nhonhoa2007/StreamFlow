import { describe, expect, it } from "vitest";
import {
  ConfirmDiscoveryPlaybackSchema,
  DiscoveryInteractionSchema,
  DiscoveryMetricsResponseSchema,
  RecommendationFeedResponseSchema,
  RecommendationMetricsResponseSchema,
  RecommendationRetentionMetricsResponseSchema,
  TrendingFeedResponseSchema,
} from "./discovery.js";

const eventId = "11111111-1111-4111-8111-111111111111";
const mediaId = "22222222-2222-4222-8222-222222222222";

describe("discovery contracts", () => {
  it("keeps impression and selection distinct and rejects fabricated playback events", () => {
    expect(
      DiscoveryInteractionSchema.safeParse({ eventId, token: "opaque", type: "impression" })
        .success,
    ).toBe(true);
    expect(
      DiscoveryInteractionSchema.safeParse({ eventId, token: "opaque", type: "selection", mediaId })
        .success,
    ).toBe(true);
    for (const body of [
      { eventId, token: "opaque", type: "selection" },
      { eventId, token: "opaque", type: "impression", mediaId },
      { eventId, token: "opaque", type: "playback_started" },
      { eventId, token: "opaque", type: "impression", userId: mediaId },
    ])
      expect(DiscoveryInteractionSchema.safeParse(body).success).toBe(false);
  });

  it("bounds identifiers and opaque tracking context", () => {
    expect(ConfirmDiscoveryPlaybackSchema.safeParse({ eventId, token: "opaque" }).success).toBe(
      true,
    );
    expect(
      ConfirmDiscoveryPlaybackSchema.safeParse({ eventId: "bad", token: "opaque" }).success,
    ).toBe(false);
    expect(
      ConfirmDiscoveryPlaybackSchema.safeParse({ eventId, token: "x".repeat(4097) }).success,
    ).toBe(false);
    expect(
      ConfirmDiscoveryPlaybackSchema.safeParse({ eventId, token: "opaque", sessionId: mediaId })
        .success,
    ).toBe(false);
  });

  it("accepts an explicitly disabled empty feed and bounds media count", () => {
    const feed = {
      source: "disabled",
      fallbackReason: "disabled",
      items: [],
      trackingToken: null,
      windowStart: "2026-11-19T00:00:00.000Z",
      windowEnd: "2026-11-26T00:00:00.000Z",
      collectionStartedAt: null,
      generatedAt: "2026-11-25T12:00:00.000Z",
    };
    expect(TrendingFeedResponseSchema.safeParse(feed).success).toBe(true);
    const item = { id: mediaId, type: "VIDEO", title: "Test", slug: "test", durationMs: null };
    expect(
      TrendingFeedResponseSchema.safeParse({
        ...feed,
        source: "trending",
        fallbackReason: null,
        trackingToken: "opaque",
        items: Array(11).fill(item),
      }).success,
    ).toBe(false);
  });

  it("represents an undefined conversion denominator as null", () => {
    expect(
      DiscoveryMetricsResponseSchema.safeParse({
        windowStart: "2026-11-19T00:00:00.000Z",
        windowEnd: "2026-11-26T00:00:00.000Z",
        collectionStartedAt: null,
        sources: [
          {
            source: "trending",
            impressions: 0,
            selections: 0,
            playbackStarts: 0,
            playbackStartsPerImpression: null,
          },
        ],
      }).success,
    ).toBe(true);
  });
});

describe("recommendation contracts", () => {
  const item = {
    id: mediaId,
    type: "VIDEO",
    title: "Recommended",
    slug: "recommended",
    durationMs: null,
  };
  const feed = {
    source: "personalized",
    experiment: "treatment",
    fallbackReason: null,
    items: [item],
    trackingToken: "opaque",
    windowStart: "2026-11-19T00:00:00.000Z",
    windowEnd: "2026-11-26T00:00:00.000Z",
    generatedAt: "2026-11-25T12:00:00.000Z",
    collectionStartedAt: null,
  };

  it("distinguishes personal recommendations, control, inactive rollout and cold-start fallbacks", () => {
    expect(RecommendationFeedResponseSchema.safeParse(feed).success).toBe(true);
    for (const [experiment, fallbackReason] of [
      ["off", "disabled"],
      ["control", "control"],
      ["treatment", "no_signals"],
      ["treatment", "no_matches"],
    ]) {
      expect(
        RecommendationFeedResponseSchema.safeParse({
          ...feed,
          source: "recent",
          experiment,
          fallbackReason,
        }).success,
      ).toBe(true);
    }
    expect(
      RecommendationFeedResponseSchema.safeParse({
        ...feed,
        source: "disabled",
        experiment: "off",
        fallbackReason: "disabled",
        items: [],
        trackingToken: null,
      }).success,
    ).toBe(true);
  });

  it("rejects misleading cohort or empty personal responses and missing tracking context", () => {
    for (const override of [
      { experiment: "control" },
      { experiment: "off" },
      { fallbackReason: "no_signals" },
      { items: [], trackingToken: null },
      { trackingToken: null },
      { source: "recent", fallbackReason: null },
      { source: "disabled" },
      { source: "recent", experiment: "control", fallbackReason: "no_matches" },
      { source: "recent", experiment: "off", fallbackReason: "control" },
    ])
      expect(RecommendationFeedResponseSchema.safeParse({ ...feed, ...override }).success).toBe(
        false,
      );
  });

  it("keeps the ten-title, unique-title and UTC-window boundaries", () => {
    for (const override of [
      { items: Array(11).fill(item) },
      { items: [item, item] },
      { windowStart: "2026-11-19T01:00:00.000Z" },
    ])
      expect(RecommendationFeedResponseSchema.safeParse({ ...feed, ...override }).success).toBe(
        false,
      );
  });

  it("bounds fallback fractions and preserves an undefined denominator", () => {
    const metrics = {
      windowStart: feed.windowStart,
      windowEnd: feed.windowEnd,
      variants: ["control", "treatment"].map((experiment) => ({
        experiment,
        requests: 0,
        fallbackRequests: 0,
        fallbackRate: null,
        impressions: 0,
        selections: 0,
        playbackStarts: 0,
        playbackStartsPerImpression: null,
      })),
    };
    expect(RecommendationMetricsResponseSchema.safeParse(metrics).success).toBe(true);
    expect(
      RecommendationMetricsResponseSchema.safeParse({
        ...metrics,
        variants: metrics.variants.map((variant) => ({ ...variant, fallbackRate: 1.1 })),
      }).success,
    ).toBe(false);
  });

  it("validates aggregate retention cohorts including immature and zero-denominator rows", () => {
    const metrics = {
      asOf: "2026-12-01T12:00:00.000Z",
      windowStart: "2026-11-02T00:00:00.000Z",
      windowEnd: "2026-12-02T00:00:00.000Z",
      experimentVersion: "local-v1",
      cohorts: [
        {
          exposureDay: "2026-11-20",
          experiment: "control",
          eligibleExposures: 8,
          d7Returns: 2,
          d7Rate: 0.25,
          matured: true,
        },
        {
          exposureDay: "2026-11-21",
          experiment: "treatment",
          eligibleExposures: 0,
          d7Returns: 0,
          d7Rate: null,
          matured: true,
        },
        {
          exposureDay: "2026-12-01",
          experiment: "treatment",
          eligibleExposures: 0,
          d7Returns: 0,
          d7Rate: null,
          matured: false,
        },
      ],
    };
    expect(RecommendationRetentionMetricsResponseSchema.safeParse(metrics).success).toBe(true);
    expect(
      RecommendationRetentionMetricsResponseSchema.safeParse({
        ...metrics,
        cohorts: [{ ...metrics.cohorts[0], d7Rate: 0.75 }],
      }).success,
    ).toBe(false);
  });

  it.each([
    ["2026-12-01T00:00:00.000Z", "2026-12-02T00:00:00.000Z"],
    ["2026-11-02T01:00:00.000Z", "2026-12-02T01:00:00.000Z"],
  ])("rejects retention windows outside thirty UTC calendar dates", (windowStart, windowEnd) => {
    expect(
      RecommendationRetentionMetricsResponseSchema.safeParse({
        asOf: "2026-12-01T12:00:00.000Z",
        windowStart,
        windowEnd,
        experimentVersion: "local-v1",
        cohorts: [],
      }).success,
    ).toBe(false);
  });

  it.each([
    { windowStart: "2026-11-02T00:00:00+00:00", windowEnd: "2026-12-02T00:00:00.000Z" },
    { windowStart: "2026-11-02T00:00:00.000000Z", windowEnd: "2026-12-02T00:00:00.000Z" },
    { windowStart: "2026-02-30T00:00:00.000Z", windowEnd: "2026-03-32T00:00:00.000Z" },
    { windowStart: "2026-12-02T00:00:00.000Z", windowEnd: "2026-11-02T00:00:00.000Z" },
  ])("rejects malformed or noncanonical retention window timestamps", (window) => {
    expect(
      RecommendationRetentionMetricsResponseSchema.safeParse({
        asOf: "2026-12-01T12:00:00.000Z",
        ...window,
        experimentVersion: "local-v1",
        cohorts: [],
      }).success,
    ).toBe(false);
  });
});
