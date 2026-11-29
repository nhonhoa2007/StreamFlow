import {
  ClassificationLabelSchema,
  type DiscoverySource,
  type MediaItem,
  type RecommendationMetricsResponse,
} from "@streamflow/contracts";
import { and, desc, eq, gt, gte, lte, notInArray, sql } from "drizzle-orm";
import type postgres from "postgres";
import type { DatabaseHandle } from "./client.js";
import { playableAssetExists } from "./media-availability.js";
import { publicMediaPredicate } from "./media-visibility.js";
import { favoritesTable, mediaTable, playbackProgressTable } from "./schema.js";

const DAY_MS = 86_400_000;
const SIGNAL_LIMIT = 50;
const LABELS_PER_SIGNAL = 16;
const PREFERENCE_LABEL_LIMIT = 32;

export interface PersonalizedRecommendations {
  items: MediaItem[];
  hasSignals: boolean;
}

export async function getPersonalizedRecommendations(
  handle: DatabaseHandle,
  options: { userId: string; now?: Date },
): Promise<PersonalizedRecommendations> {
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_RECOMMENDATION_TIME");
  const selection = { id: mediaTable.id, labels: mediaTable.classificationLabels };
  const [favorites, history] = await Promise.all([
    handle.db
      .select(selection)
      .from(favoritesTable)
      .innerJoin(mediaTable, eq(mediaTable.id, favoritesTable.mediaId))
      .where(
        and(
          eq(favoritesTable.userId, options.userId),
          lte(favoritesTable.createdAt, now),
          publicMediaPredicate(),
          playableAssetExists(),
        ),
      )
      .orderBy(desc(favoritesTable.createdAt), desc(favoritesTable.mediaId))
      .limit(SIGNAL_LIMIT),
    handle.db
      .select(selection)
      .from(playbackProgressTable)
      .innerJoin(mediaTable, eq(mediaTable.id, playbackProgressTable.mediaId))
      .where(
        and(
          eq(playbackProgressTable.userId, options.userId),
          gt(playbackProgressTable.positionMs, 0),
          gte(playbackProgressTable.updatedAt, new Date(now.getTime() - 30 * DAY_MS)),
          lte(playbackProgressTable.updatedAt, now),
          publicMediaPredicate(),
          playableAssetExists(),
        ),
      )
      .orderBy(desc(playbackProgressTable.updatedAt), desc(playbackProgressTable.mediaId))
      .limit(SIGNAL_LIMIT),
  ]);

  const weights = new Map<string, number>();
  for (const [seeds, weight] of [
    [favorites, 3],
    [history, 1],
  ] as const) {
    for (const seed of seeds) {
      const labels = [...new Set(seed.labels)]
        .filter((label) => ClassificationLabelSchema.safeParse(label).success)
        .sort()
        .slice(0, LABELS_PER_SIGNAL);
      for (const label of labels) weights.set(label, (weights.get(label) ?? 0) + weight);
    }
  }
  const preferences = [...weights]
    .sort(([a, weightA], [b, weightB]) => weightB - weightA || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, PREFERENCE_LABEL_LIMIT)
    .map(([label, weight]) => ({ label, weight }));
  if (preferences.length === 0) return { items: [], hasSignals: false };

  const labels = sql`ARRAY[${sql.join(
    preferences.map(({ label }) => sql`${label}`),
    sql`, `,
  )}]::text[]`;
  // Preferences are bounded before SQL scoring; overlap can use the existing GIN index.
  // Membership scoring counts a candidate label once even if legacy metadata repeats it.
  const score = sql<number>`(
    SELECT sum(preference.weight)
    FROM jsonb_to_recordset(${JSON.stringify(preferences)}::jsonb)
      AS preference(label text, weight integer)
    WHERE preference.label = ANY(${mediaTable.classificationLabels})
  )`;
  const seedIds = [...new Set([...favorites, ...history].map(({ id }) => id))];
  const items = await handle.db
    .select({
      id: mediaTable.id,
      type: mediaTable.type,
      title: mediaTable.title,
      slug: mediaTable.slug,
      durationMs: mediaTable.durationMs,
      classificationLabels: mediaTable.classificationLabels,
    })
    .from(mediaTable)
    .where(
      and(
        publicMediaPredicate(),
        playableAssetExists(),
        sql`${mediaTable.classificationLabels} && ${labels}`,
        notInArray(mediaTable.id, seedIds),
      ),
    )
    .orderBy(desc(score), sql`${mediaTable.publishedAt} desc nulls last`, desc(mediaTable.id))
    .limit(10);
  return { items, hasSignals: true };
}

export async function recordRecommendationRequest(
  client: postgres.Sql,
  input: { experiment: "control" | "treatment"; source: DiscoverySource; now?: Date },
): Promise<void> {
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_RECOMMENDATION_TIME");
  await client`
    INSERT INTO recommendation_feed_requests (day, experiment, source, request_count)
    VALUES (${now.toISOString().slice(0, 10)}::date, ${input.experiment}, ${input.source}, 1)
    ON CONFLICT (day, experiment, source) DO UPDATE SET
      request_count = recommendation_feed_requests.request_count + 1
  `;
}

export async function getRecommendationMetrics(
  handle: DatabaseHandle,
  options: { now?: Date } = {},
): Promise<RecommendationMetricsResponse> {
  const now = options.now ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_RECOMMENDATION_TIME");
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const windowStart = new Date(midnight - 6 * DAY_MS).toISOString();
  const windowEnd = new Date(midnight + DAY_MS).toISOString();
  type Experiment = "control" | "treatment";
  const [requests, interactions] = await Promise.all([
    handle.client<{ experiment: Experiment; requests: number; fallback_requests: number }[]>`
      SELECT experiment,
        sum(request_count)::float8 AS requests,
        coalesce(sum(request_count) FILTER (WHERE source <> 'personalized'), 0)::float8
          AS fallback_requests
      FROM recommendation_feed_requests
      WHERE day >= ${windowStart.slice(0, 10)}::date
        AND day <= ${now.toISOString().slice(0, 10)}::date
      GROUP BY experiment
    `,
    handle.client<
      {
        experiment: Experiment;
        impressions: number;
        selections: number;
        playback_starts: number;
      }[]
    >`
      SELECT experiment,
        count(*) FILTER (WHERE event_type = 'impression')::float8 AS impressions,
        count(*) FILTER (WHERE event_type = 'selection')::float8 AS selections,
        count(*) FILTER (WHERE event_type = 'playback')::float8 AS playback_starts
      FROM discovery_events
      WHERE experiment IS NOT NULL
        AND created_at >= ${windowStart}::timestamptz
        AND created_at <= ${now.toISOString()}::timestamptz
      GROUP BY experiment
    `,
  ]);
  return {
    windowStart,
    windowEnd,
    variants: (["control", "treatment"] as const).map((experiment) => {
      const request = requests.find((row) => row.experiment === experiment);
      const interaction = interactions.find((row) => row.experiment === experiment);
      const count = request?.requests ?? 0;
      const fallbackRequests = request?.fallback_requests ?? 0;
      const impressions = interaction?.impressions ?? 0;
      const playbackStarts = interaction?.playback_starts ?? 0;
      return {
        experiment,
        requests: count,
        fallbackRequests,
        fallbackRate: count > 0 ? fallbackRequests / count : null,
        impressions,
        selections: interaction?.selections ?? 0,
        playbackStarts,
        playbackStartsPerImpression: impressions > 0 ? playbackStarts / impressions : null,
      };
    }),
  };
}
