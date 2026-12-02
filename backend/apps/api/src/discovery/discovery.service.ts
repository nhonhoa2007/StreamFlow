import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  type ConfirmDiscoveryPlayback,
  type DiscoveryEventResponse,
  type DiscoveryInteraction,
  type DiscoveryMetricsResponse,
  DiscoveryMetricsResponseSchema,
  type MediaItem,
  type RecommendationFeedResponse,
  RecommendationFeedResponseSchema,
  type RecommendationMetricsResponse,
  RecommendationMetricsResponseSchema,
  type RecommendationRetentionMetricsResponse,
  RecommendationRetentionMetricsResponseSchema,
  type TrendingFeedResponse,
  TrendingFeedResponseSchema,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  getDiscoveryMetrics,
  getPersonalizedRecommendations,
  getPublicPlayableMediaIds,
  getRecommendationMetrics,
  getRecommendationRetentionMetrics,
  getTrendingSnapshot,
  listMediaKeyset,
  recordDiscoveryInteraction,
  recordDiscoveryPlayback,
  recordRecommendationRequest,
} from "@streamflow/database";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import {
  type DiscoveryTrackingContext,
  createDiscoveryToken,
  discoveryContextMatchesAccount,
  recommendationExperiment,
  verifyDiscoveryToken,
} from "./discovery-token.js";

export interface DiscoveryConfig {
  JWT_SECRET: string;
  TRENDING_ENABLED?: "true" | "false";
  TRENDING_MAX_LAG_SECONDS?: number;
  KAFKA_CONSUMER_GROUP?: string;
  RECOMMENDATIONS_ENABLED?: "true" | "false";
  RECOMMENDATIONS_ROLLOUT_PERCENT?: number;
  RECOMMENDATIONS_EXPERIMENT_VERSION?: string;
}

@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
    @Inject(API_CONFIG_TOKEN)
    private readonly config: DiscoveryConfig,
  ) {}

  private get enabled(): boolean {
    return this.config.TRENDING_ENABLED !== "false";
  }

  private context(token: string): DiscoveryTrackingContext {
    try {
      return verifyDiscoveryToken(this.config.JWT_SECRET, token);
    } catch {
      throw new BadRequestException("Invalid or expired discovery token");
    }
  }

  private async visibleItems(items: MediaItem[]): Promise<MediaItem[]> {
    const candidates = items.slice(0, 10);
    const ids = new Set(
      await getPublicPlayableMediaIds(
        this.databaseHandle.db,
        candidates.map(({ id }) => id),
      ),
    );
    return candidates.filter(({ id }) => ids.has(id));
  }

  async trending(): Promise<TrendingFeedResponse> {
    const now = new Date();
    const windowEnd = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const windowStart = new Date(windowEnd.getTime() - 7 * 24 * 60 * 60 * 1000);
    if (!this.enabled) {
      return TrendingFeedResponseSchema.parse({
        source: "disabled",
        fallbackReason: "disabled",
        items: [],
        windowStart: windowStart.toISOString(),
        windowEnd: windowEnd.toISOString(),
        collectionStartedAt: null,
        generatedAt: now.toISOString(),
        trackingToken: null,
      });
    }

    try {
      const snapshot = await getTrendingSnapshot(this.databaseHandle, {
        consumerGroup: this.config.KAFKA_CONSUMER_GROUP ?? "streamflow-analytics-group",
        now,
        staleAfterMs: (this.config.TRENDING_MAX_LAG_SECONDS ?? 60) * 1000,
      });
      let items = snapshot.stale ? [] : await this.visibleItems(snapshot.items);
      const fallbackReason = snapshot.stale ? "stale" : items.length === 0 ? "empty" : null;
      const source = fallbackReason ? "recent" : "trending";
      if (fallbackReason) {
        const recent = await listMediaKeyset(this.databaseHandle.db, { limit: 10, sort: "recent" });
        items = await this.visibleItems(recent.items);
      }
      return TrendingFeedResponseSchema.parse({
        source,
        fallbackReason,
        items,
        windowStart: snapshot.windowStart.toISOString(),
        windowEnd: snapshot.windowEnd.toISOString(),
        collectionStartedAt: snapshot.collectionStartedAt?.toISOString() ?? null,
        generatedAt: now.toISOString(),
        trackingToken: items.length
          ? createDiscoveryToken(
              this.config.JWT_SECRET,
              source,
              items.map(({ id }) => id),
            )
          : null,
      });
    } catch {
      throw new ServiceUnavailableException("Discovery service temporarily unavailable");
    }
  }

  async recordInteraction(data: DiscoveryInteraction): Promise<DiscoveryEventResponse> {
    if (!this.enabled) return { recorded: false };
    const context = this.context(data.token);
    if (context.experiment && this.config.RECOMMENDATIONS_ENABLED !== "true")
      return { recorded: false };
    if (data.type === "selection") {
      if (!data.mediaId || !context.mediaIds.includes(data.mediaId)) {
        throw new BadRequestException("Media item is not in this discovery view");
      }
      const visible = await getPublicPlayableMediaIds(this.databaseHandle.db, [data.mediaId]);
      if (visible.length === 0) throw new NotFoundException("Media item not found");
    }
    const result = await recordDiscoveryInteraction(this.databaseHandle.client, {
      eventId: data.eventId,
      viewId: context.viewId,
      source: context.source,
      ...(context.experiment ? { experiment: context.experiment } : {}),
      type: data.type,
      ...(data.mediaId ? { mediaId: data.mediaId } : {}),
      ...(data.type === "impression" &&
      context.experiment &&
      context.experimentVersion &&
      context.retentionKey
        ? {
            retentionExposure: {
              retentionKey: context.retentionKey,
              experimentVersion: context.experimentVersion,
              observedAt: new Date(),
            },
          }
        : {}),
    });
    return result;
  }

  async confirmPlayback(
    sessionId: string,
    userId: string,
    data: ConfirmDiscoveryPlayback,
  ): Promise<DiscoveryEventResponse> {
    if (!this.enabled) return { recorded: false };
    const context = this.context(data.token);
    if (context.experiment && this.config.RECOMMENDATIONS_ENABLED !== "true")
      return { recorded: false };
    if (!discoveryContextMatchesAccount(this.config.JWT_SECRET, context, userId)) {
      throw new NotFoundException("Playback session not found");
    }
    try {
      return await recordDiscoveryPlayback(this.databaseHandle.client, {
        eventId: data.eventId,
        viewId: context.viewId,
        source: context.source,
        ...(context.experiment ? { experiment: context.experiment } : {}),
        sessionId,
        userId,
        allowedMediaIds: context.mediaIds,
      });
    } catch (error: unknown) {
      if (error instanceof Error && error.message === "SESSION_NOT_FOUND") {
        throw new NotFoundException("Playback session not found");
      }
      throw error;
    }
  }

  async metrics(): Promise<DiscoveryMetricsResponse> {
    return DiscoveryMetricsResponseSchema.parse(await getDiscoveryMetrics(this.databaseHandle));
  }

  async recommendations(userId: string): Promise<RecommendationFeedResponse> {
    try {
      if (!this.enabled || this.config.RECOMMENDATIONS_ENABLED !== "true") {
        const baseline = await this.trending();
        return RecommendationFeedResponseSchema.parse({
          ...baseline,
          fallbackReason: "disabled",
          experiment: "off",
        });
      }

      const experiment = recommendationExperiment(
        this.config.JWT_SECRET,
        userId,
        this.config.RECOMMENDATIONS_ROLLOUT_PERCENT ?? 10,
      );
      let baseline: TrendingFeedResponse | undefined;
      let source: "personalized" | "trending" | "recent";
      let items: MediaItem[];
      let fallbackReason: RecommendationFeedResponse["fallbackReason"];

      if (experiment === "control") {
        baseline = await this.trending();
        source = baseline.source === "disabled" ? "recent" : baseline.source;
        items = baseline.items;
        fallbackReason = "control";
      } else {
        const personalized = await getPersonalizedRecommendations(this.databaseHandle, { userId });
        const visible = await this.visibleItems(personalized.items);
        if (visible.length) {
          source = "personalized";
          items = visible;
          fallbackReason = null;
        } else {
          baseline = await this.trending();
          source = baseline.source === "disabled" ? "recent" : baseline.source;
          items = baseline.items;
          fallbackReason = personalized.hasSignals ? "no_matches" : "no_signals";
        }
      }
      const result = RecommendationFeedResponseSchema.parse({
        ...(baseline ?? this.recommendationMetadata()),
        source,
        items,
        fallbackReason,
        experiment,
        trackingToken: items.length
          ? createDiscoveryToken(
              this.config.JWT_SECRET,
              source,
              items.map(({ id }) => id),
              {
                variant: experiment,
                userId,
                experimentVersion: this.config.RECOMMENDATIONS_EXPERIMENT_VERSION ?? "local-v1",
              },
            )
          : null,
      });
      // Request measurement must never turn a usable feed into a playback outage.
      await recordRecommendationRequest(this.databaseHandle.client, {
        experiment,
        source,
      }).catch(() => undefined);
      return result;
    } catch {
      throw new ServiceUnavailableException("Discovery service temporarily unavailable");
    }
  }

  private recommendationMetadata(): Pick<
    TrendingFeedResponse,
    "windowStart" | "windowEnd" | "collectionStartedAt" | "generatedAt"
  > {
    const now = new Date();
    const windowEnd = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const windowStart = new Date(windowEnd.getTime() - 7 * 24 * 60 * 60 * 1000);
    return {
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      collectionStartedAt: null,
      generatedAt: now.toISOString(),
    };
  }

  async recommendationMetrics(): Promise<RecommendationMetricsResponse> {
    return RecommendationMetricsResponseSchema.parse(
      await getRecommendationMetrics(this.databaseHandle),
    );
  }

  async recommendationRetentionMetrics(): Promise<RecommendationRetentionMetricsResponse> {
    return RecommendationRetentionMetricsResponseSchema.parse(
      await getRecommendationRetentionMetrics(this.databaseHandle, {
        experimentVersion: this.config.RECOMMENDATIONS_EXPERIMENT_VERSION ?? "local-v1",
      }),
    );
  }
}
