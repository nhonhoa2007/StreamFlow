import { vi } from "vitest";

const databaseMocks = vi.hoisted(() => ({
  getPersonalizedRecommendations: vi.fn(),
  getPublicPlayableMediaIds: vi.fn(),
  getTrendingSnapshot: vi.fn(),
  listMediaKeyset: vi.fn(),
  recordRecommendationRequest: vi.fn(),
}));

vi.mock("@streamflow/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@streamflow/database")>();
  return {
    ...actual,
    getPersonalizedRecommendations: databaseMocks.getPersonalizedRecommendations,
    getPublicPlayableMediaIds: databaseMocks.getPublicPlayableMediaIds,
    getTrendingSnapshot: databaseMocks.getTrendingSnapshot,
    listMediaKeyset: databaseMocks.listMediaKeyset,
    recordRecommendationRequest: databaseMocks.recordRecommendationRequest,
  };
});

import type { MediaItem } from "@streamflow/contracts";
import type { DatabaseHandle } from "@streamflow/database";
import { beforeEach, describe, expect, it } from "vitest";
import { DiscoveryService } from "./discovery.service.js";

describe("DiscoveryService recommendations", () => {
  const item: MediaItem = {
    id: "00000000-0000-4000-8000-000000000001",
    type: "VIDEO",
    title: "Personalized match",
    slug: "personalized-match",
    durationMs: 120000,
    classificationLabels: ["video-hd"],
  };
  let service: DiscoveryService;

  beforeEach(() => {
    vi.clearAllMocks();
    databaseMocks.getPersonalizedRecommendations.mockResolvedValue({
      items: [item],
      hasSignals: true,
    });
    databaseMocks.getPublicPlayableMediaIds.mockResolvedValue([item.id]);
    databaseMocks.getTrendingSnapshot.mockRejectedValue(new Error("analytics unavailable"));
    databaseMocks.recordRecommendationRequest.mockResolvedValue(undefined);
    service = new DiscoveryService({} as DatabaseHandle, {
      JWT_SECRET: "recommendation-service-test-secret-long-enough",
      TRENDING_ENABLED: "true",
      RECOMMENDATIONS_ENABLED: "true",
      RECOMMENDATIONS_ROLLOUT_PERCENT: 100,
    });
  });

  it("serves personalized matches when the trending pipeline is unavailable", async () => {
    await expect(
      service.recommendations("00000000-0000-4000-8000-000000000002"),
    ).resolves.toMatchObject({
      source: "personalized",
      experiment: "treatment",
      fallbackReason: null,
      items: [item],
      collectionStartedAt: null,
    });
    expect(databaseMocks.getTrendingSnapshot).not.toHaveBeenCalled();
    expect(databaseMocks.recordRecommendationRequest).toHaveBeenCalledTimes(1);
    expect(databaseMocks.recordRecommendationRequest.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ experiment: "treatment", source: "personalized" }),
    );
  });
});
