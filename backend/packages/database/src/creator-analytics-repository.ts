import type { CreatorAnalyticsResponse } from "@streamflow/contracts";
import type { DatabaseHandle } from "./client.js";

const DAY_MS = 86_400_000;

function utcMidnight(value: Date): Date {
  if (!Number.isFinite(value.getTime())) throw new Error("INVALID_CREATOR_ANALYTICS_TIME");
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

export async function getCreatorAnalytics(
  handle: DatabaseHandle,
  userId: string,
  options: { now?: Date } = {},
): Promise<CreatorAnalyticsResponse> {
  const now = options.now ?? new Date();
  const today = utcMidnight(now);
  const sevenDayStart = new Date(today.getTime() - 6 * DAY_MS);
  const thirtyDayStart = new Date(today.getTime() - 29 * DAY_MS);
  const [state] = await handle.client<{ collection_started_at: Date | string }[]>`
    SELECT collection_started_at
    FROM analytics_projection_state
    WHERE projection_name = 'creator_analytics'
  `;
  if (!state) throw new Error("CREATOR_ANALYTICS_PROJECTION_NOT_INITIALIZED");
  const [watchState] = await handle.client<{ collection_started_at: Date | string }[]>`
    SELECT collection_started_at
    FROM analytics_projection_state
    WHERE projection_name = 'creator_watch_time'
  `;
  if (!watchState) throw new Error("CREATOR_WATCH_TIME_PROJECTION_NOT_INITIALIZED");
  const collectionStartedAt = new Date(state.collection_started_at);
  const watchTimeCollectionStartedAt = new Date(watchState.collection_started_at);
  const sevenDayStartIso = sevenDayStart.toISOString();
  const thirtyDayStartIso = thirtyDayStart.toISOString();
  const todayIso = today.toISOString().slice(0, 10);
  const sevenDayStartDate = sevenDayStartIso.slice(0, 10);
  const thirtyDayStartDate = thirtyDayStartIso.slice(0, 10);
  const rows = await handle.client<CreatorAnalyticsRow[]>`
    SELECT
      media.id AS media_id,
      media.title,
      COALESCE(SUM(daily.play_count) FILTER (
        WHERE daily.day >= ${sevenDayStartDate}::date
      ), 0)::double precision AS playback_starts_7d,
      COALESCE(SUM(daily.play_count) FILTER (
        WHERE daily.day >= ${thirtyDayStartDate}::date
      ), 0)::double precision AS playback_starts_30d,
      COALESCE(SUM(daily.watch_time_ms) FILTER (
        WHERE daily.day >= ${sevenDayStartDate}::date
      ), 0)::double precision AS watch_time_ms_7d,
      COALESCE(SUM(daily.watch_time_ms) FILTER (
        WHERE daily.day >= ${thirtyDayStartDate}::date
      ), 0)::double precision AS watch_time_ms_30d
    FROM media
    LEFT JOIN creator_analytics_daily AS daily
      ON daily.media_id = media.id
      AND daily.day >= ${thirtyDayStartDate}::date
      AND daily.day <= ${todayIso}::date
    WHERE media.owner_id = ${userId}::uuid AND media.deleted_at IS NULL
    GROUP BY media.id
    ORDER BY media.created_at DESC, media.id DESC
  `;

  return {
    collectionStartedAt: collectionStartedAt.toISOString(),
    watchTimeCollectionStartedAt: watchTimeCollectionStartedAt.toISOString(),
    sevenDayWindowStart: sevenDayStartIso,
    thirtyDayWindowStart: thirtyDayStartIso,
    windowEnd: now.toISOString(),
    completeSevenDayWindow: collectionStartedAt.getTime() <= sevenDayStart.getTime(),
    completeThirtyDayWindow: collectionStartedAt.getTime() <= thirtyDayStart.getTime(),
    completeSevenDayWatchTimeWindow:
      watchTimeCollectionStartedAt.getTime() <= sevenDayStart.getTime(),
    completeThirtyDayWatchTimeWindow:
      watchTimeCollectionStartedAt.getTime() <= thirtyDayStart.getTime(),
    items: rows.map((row) => ({
      mediaId: row.media_id,
      title: row.title,
      playbackStarts7d: row.playback_starts_7d,
      playbackStarts30d: row.playback_starts_30d,
      watchTimeMs7d: row.watch_time_ms_7d,
      watchTimeMs30d: row.watch_time_ms_30d,
    })),
  };
}

type CreatorAnalyticsRow = {
  media_id: string;
  title: string;
  playback_starts_7d: number;
  playback_starts_30d: number;
  watch_time_ms_7d: number;
  watch_time_ms_30d: number;
};
