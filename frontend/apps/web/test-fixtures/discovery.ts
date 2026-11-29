import {
  MediaItemSchema,
  type RecommendationFeedResponse,
  RecommendationFeedResponseSchema,
  type TrendingFeedResponse,
  TrendingFeedResponseSchema,
} from "@streamflow/contracts";

export const discoveryItems = Array.from({ length: 10 }, (_, index) =>
  MediaItemSchema.parse({
    id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    type: index % 2 === 0 ? "VIDEO" : "AUDIO",
    title: `Discovery title ${index + 1}`,
    slug: `discovery-title-${index + 1}`,
    durationMs: 60000,
  }),
);

export function discoveryFeed(overrides: Partial<TrendingFeedResponse> = {}): TrendingFeedResponse {
  return TrendingFeedResponseSchema.parse({
    source: "trending",
    fallbackReason: null,
    items: discoveryItems,
    windowStart: "2026-11-19T00:00:00.000Z",
    windowEnd: "2026-11-26T00:00:00.000Z",
    collectionStartedAt: "2026-11-19T10:00:00.000Z",
    generatedAt: "2026-11-25T14:00:00.000Z",
    trackingToken: "fixture-signed-rail-context",
    ...overrides,
  });
}

export function recommendationFeed(
  overrides: Partial<RecommendationFeedResponse> = {},
): RecommendationFeedResponse {
  return RecommendationFeedResponseSchema.parse({
    ...discoveryFeed(),
    source: "personalized",
    fallbackReason: null,
    experiment: "treatment",
    trackingToken: "fixture-signed-personalized-context",
    ...overrides,
  });
}
