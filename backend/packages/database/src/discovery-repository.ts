import type { DiscoveryMetricsResponse, DiscoverySource, MediaItem } from "@streamflow/contracts";
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import type postgres from "postgres";
import type { DatabaseHandle } from "./client.js";
import { playableAssetExists } from "./media-availability.js";
import { publicMediaPredicate } from "./media-visibility.js";
import { recordRecommendationExposure } from "./retention-repository.js";
import { analyticsProjectionStateTable, mediaPlaybackDailyTable, mediaTable } from "./schema.js";

export interface TrendingSnapshot {
  items: MediaItem[];
  windowStart: Date;
  windowEnd: Date;
  collectionStartedAt: Date | null;
  stale: boolean;
}

function utcWindow(now: Date): { windowStart: Date; windowEnd: Date } {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_DISCOVERY_TIME");
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return {
    windowStart: new Date(midnight - 6 * 86_400_000),
    windowEnd: new Date(midnight + 86_400_000),
  };
}

async function collectionStartedAt(handle: DatabaseHandle): Promise<Date | null> {
  const [state] = await handle.db
    .select({ collectionStartedAt: analyticsProjectionStateTable.collectionStartedAt })
    .from(analyticsProjectionStateTable)
    .where(eq(analyticsProjectionStateTable.projectionName, "trending"))
    .limit(1);
  return state?.collectionStartedAt ?? null;
}

export async function getTrendingSnapshot(
  handle: DatabaseHandle,
  options: { consumerGroup: string; now?: Date; staleAfterMs: number },
): Promise<TrendingSnapshot> {
  const now = options.now ?? new Date();
  const window = utcWindow(now);
  if (!Number.isFinite(options.staleAfterMs) || options.staleAfterMs < 0) {
    throw new Error("INVALID_DISCOVERY_STALE_THRESHOLD");
  }
  const startedAt = await collectionStartedAt(handle);
  if (!startedAt) return { items: [], ...window, collectionStartedAt: null, stale: true };

  const [items, pending] = await Promise.all([
    handle.db
      .select({
        id: mediaTable.id,
        type: mediaTable.type,
        title: mediaTable.title,
        slug: mediaTable.slug,
        durationMs: mediaTable.durationMs,
        classificationLabels: mediaTable.classificationLabels,
      })
      .from(mediaTable)
      .innerJoin(mediaPlaybackDailyTable, eq(mediaPlaybackDailyTable.mediaId, mediaTable.id))
      .where(
        and(
          publicMediaPredicate(),
          playableAssetExists(),
          gte(mediaPlaybackDailyTable.day, window.windowStart.toISOString().slice(0, 10)),
          lt(mediaPlaybackDailyTable.day, window.windowEnd.toISOString().slice(0, 10)),
        ),
      )
      .groupBy(mediaTable.id)
      .having(sql`sum(${mediaPlaybackDailyTable.playCount}) > 0`)
      .orderBy(
        desc(sql`sum(${mediaPlaybackDailyTable.playCount})`),
        sql`${mediaTable.publishedAt} desc nulls last`,
        desc(mediaTable.id),
      )
      .limit(10),
    handle.client<{ oldest_pending_at: Date | string | null }[]>`
      SELECT min(event.created_at) AS oldest_pending_at
      FROM outbox_events AS event
      WHERE event.event_type = 'playback.started'
        AND event.created_at >= ${window.windowStart.toISOString()}::timestamptz
        AND event.created_at >= ${startedAt.toISOString()}::timestamptz
        AND event.created_at <= ${now.toISOString()}::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM processed_events AS processed
          WHERE processed.event_id = event.id AND processed.consumer_group = ${options.consumerGroup}
        )
    `,
  ]);
  const oldest = pending[0]?.oldest_pending_at;
  return {
    items,
    ...window,
    collectionStartedAt: startedAt,
    stale: oldest ? now.getTime() - new Date(oldest).getTime() > options.staleAfterMs : false,
  };
}

export interface RecordDiscoveryInteractionInput {
  eventId: string;
  viewId: string;
  source: DiscoverySource;
  type: "impression" | "selection";
  mediaId?: string;
  experiment?: "control" | "treatment";
  retentionExposure?: {
    retentionKey: string;
    experimentVersion: string;
    observedAt: Date;
  };
}

export async function recordDiscoveryInteraction(
  client: postgres.Sql,
  input: RecordDiscoveryInteractionInput,
): Promise<{ recorded: boolean }> {
  if ((input.type === "selection") !== Boolean(input.mediaId)) {
    throw new Error("INVALID_DISCOVERY_INTERACTION");
  }
  if (input.retentionExposure && (input.type !== "impression" || !input.experiment)) {
    throw new Error("INVALID_DISCOVERY_RETENTION_EXPOSURE");
  }
  return client.begin(async (tx) => {
    if (input.type === "selection") {
      const available = await tx`
        SELECT media.id
        FROM media AS media
        INNER JOIN media_assets AS asset ON asset.media_id = media.id
          AND asset.storage_scope = 'PUBLIC'
          AND asset.kind = 'HLS_PLAYLIST'
          AND asset.object_key LIKE '%/master.m3u8'
          AND asset.processing_run_id IS NOT DISTINCT FROM media.processing_run_id
        WHERE media.id = ${input.mediaId ?? null}::uuid
          AND media.deleted_at IS NULL
          AND media.processing_status = 'READY'
          AND media.moderation_status = 'APPROVED'
          AND media.publication_status = 'PUBLISHED'
        LIMIT 1
        FOR SHARE OF media, asset
      `;
      if (available.length === 0) return { recorded: false };
    }
    const rows = await tx`
      INSERT INTO discovery_events (event_id, view_id, source, event_type, media_id, experiment)
      VALUES (${input.eventId}::uuid, ${input.viewId}::uuid, ${input.source}, ${input.type},
        ${input.mediaId ?? null}::uuid, ${input.experiment ?? null})
      ON CONFLICT DO NOTHING
      RETURNING event_id
    `;
    if (input.retentionExposure && input.experiment) {
      await recordRecommendationExposure(tx, {
        ...input.retentionExposure,
        experiment: input.experiment,
      });
    }
    return { recorded: rows.length > 0 };
  });
}

export interface RecordDiscoveryPlaybackInput {
  eventId: string;
  viewId: string;
  source: DiscoverySource;
  sessionId: string;
  userId: string;
  allowedMediaIds: string[];
  experiment?: "control" | "treatment";
}

export async function recordDiscoveryPlayback(
  client: postgres.Sql,
  input: RecordDiscoveryPlaybackInput,
): Promise<{ recorded: boolean }> {
  return client.begin(async (tx) => {
    // Hold the session, lifecycle and actual playable asset stable through the insert.
    // Account IDs are used for authorization only and are never persisted in analytics.
    const [session] = await tx<{ media_id: string }[]>`
      SELECT session.media_id
      FROM playback_sessions AS session
      INNER JOIN media AS media ON media.id = session.media_id
      INNER JOIN media_assets AS asset ON asset.media_id = media.id
        AND asset.storage_scope = 'PUBLIC'
        AND asset.kind = 'HLS_PLAYLIST'
        AND asset.object_key LIKE '%/master.m3u8'
        AND asset.processing_run_id IS NOT DISTINCT FROM media.processing_run_id
      WHERE session.id = ${input.sessionId}::uuid
        AND session.user_id = ${input.userId}::uuid
        AND media.id = ANY(${input.allowedMediaIds}::uuid[])
        AND media.deleted_at IS NULL
        AND media.processing_status = 'READY'
        AND media.moderation_status = 'APPROVED'
        AND media.publication_status = 'PUBLISHED'
      LIMIT 1
      FOR SHARE OF session, media, asset
    `;
    if (!session) throw new Error("SESSION_NOT_FOUND");
    const inserted = await tx`
      INSERT INTO discovery_events (event_id, view_id, source, event_type, media_id, session_id, experiment)
      VALUES (${input.eventId}::uuid, ${input.viewId}::uuid, ${input.source}, 'playback',
        ${session.media_id}::uuid, ${input.sessionId}::uuid, ${input.experiment ?? null})
      ON CONFLICT DO NOTHING
      RETURNING event_id
    `;
    return { recorded: inserted.length > 0 };
  });
}

export async function getDiscoveryMetrics(
  handle: DatabaseHandle,
  options: { now?: Date } = {},
): Promise<DiscoveryMetricsResponse> {
  const now = options.now ?? new Date();
  const { windowStart, windowEnd } = utcWindow(now);
  const [startedAt, rows] = await Promise.all([
    collectionStartedAt(handle),
    handle.client<
      {
        source: DiscoverySource;
        impressions: number;
        selections: number;
        playback_starts: number;
      }[]
    >`
      SELECT source,
        count(*) FILTER (WHERE event_type = 'impression')::integer AS impressions,
        count(*) FILTER (WHERE event_type = 'selection')::integer AS selections,
        count(*) FILTER (WHERE event_type = 'playback')::integer AS playback_starts
      FROM discovery_events
      WHERE created_at >= ${windowStart.toISOString()}::timestamptz
        AND created_at < ${windowEnd.toISOString()}::timestamptz
        AND created_at <= ${now.toISOString()}::timestamptz
      GROUP BY source
    `,
  ]);
  return {
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    collectionStartedAt: startedAt?.toISOString() ?? null,
    sources: (["trending", "recent"] as const).map((source) => {
      const row = rows.find((row) => row.source === source);
      const impressions = row?.impressions ?? 0;
      const playbackStarts = row?.playback_starts ?? 0;
      return {
        source,
        impressions,
        selections: row?.selections ?? 0,
        playbackStarts,
        playbackStartsPerImpression: impressions > 0 ? playbackStarts / impressions : null,
      };
    }),
  };
}
