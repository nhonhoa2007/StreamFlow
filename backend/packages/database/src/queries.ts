import { randomUUID } from "node:crypto";
import type postgres from "postgres";

export interface ClaimedOutboxEvent {
  id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: Record<string, unknown>;
  status: string;
  created_at: Date;
  lease_token: string;
}

export async function claimPendingOutboxEvents(
  sql: postgres.Sql,
  limit = 50,
  leaseMs = 300_000,
): Promise<ClaimedOutboxEvent[]> {
  const leaseToken = randomUUID();
  return await sql<ClaimedOutboxEvent[]>`
    WITH expired AS (
      SELECT id
      FROM outbox_events
      WHERE status = 'PROCESSING'
        AND (lease_expires_at IS NULL OR lease_expires_at <= statement_timestamp())
      ORDER BY lease_expires_at NULLS FIRST, id
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    ), pending AS (
      SELECT id
      FROM outbox_events
      WHERE status = 'PENDING'
      ORDER BY created_at, id
      LIMIT (${limit} - (SELECT count(*) FROM expired))
      FOR UPDATE SKIP LOCKED
    ), claimed AS (
      UPDATE outbox_events AS event
      SET status = 'PROCESSING',
          claimed_at = statement_timestamp(),
          lease_token = ${leaseToken}::uuid,
          lease_expires_at = statement_timestamp() + ${leaseMs} * interval '1 millisecond'
      WHERE event.id IN (SELECT id FROM expired UNION ALL SELECT id FROM pending)
      RETURNING event.id, event.aggregate_type, event.aggregate_id, event.event_type,
        event.payload, event.status, event.created_at, event.lease_token
    )
    SELECT * FROM claimed ORDER BY created_at, id
  `;
}

export async function revertClaimedOutboxEvents(
  sql: postgres.Sql,
  eventIds: string[],
  leaseToken: string,
): Promise<void> {
  await sql`
    UPDATE outbox_events
    SET status = 'PENDING', claimed_at = NULL, lease_token = NULL, lease_expires_at = NULL
    WHERE id = ANY(${eventIds}::uuid[])
      AND status = 'PROCESSING' AND lease_token = ${leaseToken}::uuid
      AND lease_expires_at > clock_timestamp()
  `;
}

export async function markClaimedOutboxEventsPublished(
  sql: postgres.Sql,
  eventIds: string[],
  leaseToken: string,
): Promise<number> {
  const rows = await sql`
    UPDATE outbox_events
    SET status = 'PUBLISHED', published_at = now(),
      claimed_at = NULL, lease_token = NULL, lease_expires_at = NULL
    WHERE id = ANY(${eventIds}::uuid[])
      AND status = 'PROCESSING' AND lease_token = ${leaseToken}::uuid
      AND lease_expires_at > clock_timestamp()
  `;
  return rows.count;
}

export interface ProcessAnalyticsEventInput {
  eventId: string;
  consumerGroup: string;
  mediaId: string;
  eventType?: string;
  timestamp: Date;
  watchTimeSeconds?: number;
  watchedMs?: number;
}

export interface ProcessAnalyticsEventResult {
  processed: boolean;
}

export async function processAnalyticsEventAtomic(
  sql: postgres.Sql,
  input: ProcessAnalyticsEventInput,
): Promise<ProcessAnalyticsEventResult> {
  const {
    eventId,
    consumerGroup,
    mediaId,
    eventType = "playback.started",
    timestamp,
    watchTimeSeconds = 0,
    watchedMs = 0,
  } = input;

  return await sql.begin(async (tx) => {
    // 1. Attempt deduplication insert in processed_events
    const inserted = await tx`
      INSERT INTO processed_events (event_id, consumer_group, processed_at)
      VALUES (${eventId}::uuid, ${consumerGroup}, NOW())
      ON CONFLICT (event_id, consumer_group) DO NOTHING
      RETURNING event_id
    `;

    // If duplicate event was already processed by this consumer group, skip
    if (inserted.length === 0) {
      return { processed: false };
    }

    // Only increment play_count on initial playback.started events
    const playIncrement = eventType === "playback.started" ? 1 : 0;

    // 2. Atomically upsert media_playback_stats projection
    await tx`
      INSERT INTO media_playback_stats (
        media_id,
        play_count,
        total_watch_time_seconds,
        last_played_at,
        updated_at
      )
      VALUES (
        ${mediaId}::uuid,
        ${playIncrement},
        ${watchTimeSeconds},
        ${timestamp.toISOString()}::timestamptz,
        NOW()
      )
      ON CONFLICT (media_id) DO UPDATE SET
        play_count = media_playback_stats.play_count + ${playIncrement},
        total_watch_time_seconds = media_playback_stats.total_watch_time_seconds + ${watchTimeSeconds},
        last_played_at = CASE
          WHEN media_playback_stats.last_played_at IS NULL THEN EXCLUDED.last_played_at
          ELSE GREATEST(media_playback_stats.last_played_at, EXCLUDED.last_played_at)
        END,
        updated_at = NOW()
    `;

    if (eventType === "playback.started") {
      // This guard belongs to the projection, not a configurable Kafka group.
      // Guard ignored old/future events too, so a group change cannot revive them.
      const projected = await tx`
        INSERT INTO trending_processed_events (event_id)
        VALUES (${eventId}::uuid)
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `;
      if (projected.length > 0) {
        await tx`
          INSERT INTO media_playback_daily (media_id, day, play_count, updated_at)
          SELECT ${mediaId}::uuid,
            (${timestamp.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date,
            1, NOW()
          FROM analytics_projection_state
          WHERE projection_name = 'trending'
            AND ${timestamp.toISOString()}::timestamptz >= collection_started_at
            AND ${timestamp.toISOString()}::timestamptz >=
              ((NOW() AT TIME ZONE 'UTC')::date - 6)::timestamp AT TIME ZONE 'UTC'
            AND ${timestamp.toISOString()}::timestamptz <= NOW()
          ON CONFLICT (media_id, day) DO UPDATE SET
            play_count = media_playback_daily.play_count + 1,
            updated_at = NOW()
        `;
      }

      // Creator counts retain only the latest 30 UTC dates. Their own event-ID
      // guard makes the projection stable across Kafka consumer-group changes.
      await tx`
        DELETE FROM creator_analytics_daily
        WHERE day < (NOW() AT TIME ZONE 'UTC')::date - 29
      `;
      await tx`
        DELETE FROM creator_analytics_processed_events
        WHERE occurred_at < ((NOW() AT TIME ZONE 'UTC')::date - 29)::timestamp AT TIME ZONE 'UTC'
      `;
      const creatorProjected = await tx`
        -- Remember ignored future/pre-activation IDs while they can still enter a report window.
        INSERT INTO creator_analytics_processed_events (event_id, occurred_at)
        SELECT ${eventId}::uuid, ${timestamp.toISOString()}::timestamptz
        WHERE ${timestamp.toISOString()}::timestamptz >=
            ((NOW() AT TIME ZONE 'UTC')::date - 29)::timestamp AT TIME ZONE 'UTC'
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `;
      if (creatorProjected.length > 0) {
        await tx`
          INSERT INTO creator_analytics_daily (media_id, day, play_count, updated_at)
          SELECT
            ${mediaId}::uuid,
            (${timestamp.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date,
            1,
            NOW()
          FROM analytics_projection_state
          WHERE projection_name = 'creator_analytics'
            AND ${timestamp.toISOString()}::timestamptz >= collection_started_at
            AND ${timestamp.toISOString()}::timestamptz <= NOW()
          ON CONFLICT (media_id, day) DO UPDATE SET
            play_count = creator_analytics_daily.play_count + 1,
            updated_at = NOW()
        `;
      }
    }

    if (eventType === "playback.progress" && watchedMs > 0) {
      const watchProjected = await tx`
        INSERT INTO creator_analytics_processed_events (event_id, occurred_at)
        SELECT ${eventId}::uuid, ${timestamp.toISOString()}::timestamptz
        WHERE ${timestamp.toISOString()}::timestamptz >=
            ((NOW() AT TIME ZONE 'UTC')::date - 29)::timestamp AT TIME ZONE 'UTC'
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `;
      if (watchProjected.length > 0) {
        await tx`
          INSERT INTO creator_analytics_daily (media_id, day, play_count, watch_time_ms, updated_at)
          SELECT
            ${mediaId}::uuid,
            (${timestamp.toISOString()}::timestamptz AT TIME ZONE 'UTC')::date,
            0,
            ${watchedMs},
            NOW()
          FROM analytics_projection_state
          WHERE projection_name = 'creator_watch_time'
            AND ${timestamp.toISOString()}::timestamptz >= collection_started_at
            AND ${timestamp.toISOString()}::timestamptz <= NOW()
          ON CONFLICT (media_id, day) DO UPDATE SET
            watch_time_ms = creator_analytics_daily.watch_time_ms + EXCLUDED.watch_time_ms,
            updated_at = NOW()
        `;
      }
    }

    return { processed: true };
  });
}
