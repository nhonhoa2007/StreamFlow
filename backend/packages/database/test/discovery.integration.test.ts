import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import {
  getDiscoveryMetrics,
  getTrendingSnapshot,
  recordDiscoveryInteraction,
  recordDiscoveryPlayback,
} from "../src/discovery-repository.js";
import { runMigrations } from "../src/migrate.js";
import { startPlaybackSession } from "../src/playback-repository.js";
import { processAnalyticsEventAtomic } from "../src/queries.js";
import {
  mediaAssetsTable,
  mediaPlaybackDailyTable,
  mediaTable,
  outboxEventsTable,
  usersTable,
} from "../src/schema.js";
import {
  type TestDatabaseInstance,
  publishMediaFixture,
  startTestDatabase,
} from "./test-helper.js";

const GROUP = "trending-integration";
const DAY = 86_400_000;

describe("trending projection and durable discovery attribution", () => {
  let testDb: TestDatabaseInstance;
  let handle: DatabaseHandle;
  const now = new Date();
  const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const atDay = (offset: number) => new Date(midnight.getTime() + offset * DAY);
  const snapshot = (date = now, consumerGroup = GROUP) =>
    getTrendingSnapshot(handle, { consumerGroup, now: date, staleAfterMs: 60_000 });

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    handle = createDatabase(testDb.databaseUrl);
  }, 60_000);

  afterAll(async () => {
    if (handle) await handle.close();
    if (testDb) await testDb.cleanup();
  });

  beforeEach(async () => {
    await handle.client`TRUNCATE media, users, outbox_events, processed_events,
      trending_processed_events, discovery_events CASCADE`;
    await handle.client`
      INSERT INTO analytics_projection_state (projection_name, collection_started_at)
      VALUES ('trending', '2026-01-01T00:00:00Z')
      ON CONFLICT (projection_name) DO UPDATE SET collection_started_at = EXCLUDED.collection_started_at
    `;
  });

  async function media(id: string = randomUUID(), publishedAt: Date | null = atDay(-1)) {
    const [item] = await handle.db
      .insert(mediaTable)
      .values({ id, type: "VIDEO", title: `Media ${id}`, slug: `media-${id}`, publishedAt })
      .returning();
    await publishMediaFixture(handle.db, item.id);
    return item;
  }

  async function process(
    mediaId: string,
    timestamp = new Date(now.getTime() - 1_000),
    eventId: string = randomUUID(),
    consumerGroup = GROUP,
    eventType = "playback.started",
  ) {
    return processAnalyticsEventAtomic(handle.client, {
      eventId,
      consumerGroup,
      mediaId,
      timestamp,
      eventType,
      watchTimeSeconds: eventType === "playback.progress" ? 7 : 0,
    });
  }

  async function daily(mediaId: string, day: Date, count: number) {
    await handle.db.insert(mediaPlaybackDailyTable).values({
      mediaId,
      day: day.toISOString().slice(0, 10),
      playCount: count,
    });
  }

  async function user() {
    const [account] = await handle.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@example.test`, passwordHash: "not-a-real-password" })
      .returning();
    return account;
  }

  it("persists collection activation across repeated migrations without backfilling", async () => {
    const before = (await snapshot()).collectionStartedAt;
    await runMigrations(testDb.databaseUrl);
    expect((await snapshot()).collectionStartedAt).toEqual(before);
    expect(await handle.db.select().from(mediaPlaybackDailyTable)).toEqual([]);
  });

  it("increments a daily bucket once for concurrent duplicate delivery", async () => {
    const item = await media();
    const eventId = randomUUID();
    const results = await Promise.all([
      process(item.id, now, eventId),
      process(item.id, now, eventId),
    ]);
    expect(results.map((result) => result.processed).sort()).toEqual([false, true]);
    const [bucket] = await handle.db.select().from(mediaPlaybackDailyTable);
    expect(bucket).toMatchObject({
      mediaId: item.id,
      day: now.toISOString().slice(0, 10),
      playCount: 1,
    });
    const [dedup] = await handle.client`SELECT count(*)::int AS count FROM processed_events`;
    expect(dedup.count).toBe(1);
  });

  it("does not double count the global daily projection when a different group replays an event", async () => {
    const item = await media();
    const eventId = randomUUID();
    expect(await process(item.id, now, eventId)).toEqual({ processed: true });
    expect(await process(item.id, now, eventId, "replacement-group")).toEqual({ processed: true });
    const [bucket] = await handle.db.select().from(mediaPlaybackDailyTable);
    expect(bucket.playCount).toBe(1);
    const [dedup] = await handle.client`SELECT count(*)::int AS count FROM processed_events`;
    expect(dedup.count).toBe(2);
  });

  it("keeps progress events out of daily plays while retaining the lifetime watch-time projection", async () => {
    const item = await media();
    await process(item.id, now, randomUUID(), GROUP, "playback.progress");
    expect(await handle.db.select().from(mediaPlaybackDailyTable)).toEqual([]);
    const [stats] = await handle.client`
      SELECT play_count, total_watch_time_seconds FROM media_playback_stats WHERE media_id = ${item.id}::uuid
    `;
    expect(stats.play_count).toBe(0);
    expect(Number(stats.total_watch_time_seconds)).toBe(7);
  });

  it("rolls back dedup and projections together when the media does not exist", async () => {
    const eventId = randomUUID();
    await expect(process(randomUUID(), now, eventId)).rejects.toThrow();
    const [dedup] = await handle.client`
      SELECT count(*)::int AS count FROM processed_events WHERE event_id = ${eventId}::uuid
    `;
    expect(dedup.count).toBe(0);
    expect(await handle.db.select().from(mediaPlaybackDailyTable)).toEqual([]);
  });

  it("uses UTC dates immediately before and after midnight", async () => {
    const item = await media();
    await process(item.id, new Date(midnight.getTime() - 1));
    await process(item.id, midnight);
    const buckets = await handle.db.select().from(mediaPlaybackDailyTable);
    expect(buckets.map((bucket) => [bucket.day, bucket.playCount]).sort()).toEqual([
      [atDay(-1).toISOString().slice(0, 10), 1],
      [atDay(0).toISOString().slice(0, 10), 1],
    ]);
  });

  it("ignores pre-activation, out-of-window, and future events without reviving them on group replay", async () => {
    const item = await media();
    const activation = new Date(now.getTime() - 30_000);
    await handle.client`
      UPDATE analytics_projection_state SET collection_started_at = ${activation.toISOString()}::timestamptz
      WHERE projection_name = 'trending'
    `;
    const events = [new Date(now.getTime() - 60_000), new Date(now.getTime() + DAY)];
    for (const timestamp of events) {
      const eventId = randomUUID();
      await process(item.id, timestamp, eventId);
      await process(item.id, timestamp, eventId, "replacement-group");
    }
    // This event is after activation but outside the seven current UTC dates.
    await handle.client`
      UPDATE analytics_projection_state SET collection_started_at = '2026-01-01T00:00:00Z'
      WHERE projection_name = 'trending'
    `;
    const oldEventId = randomUUID();
    await process(item.id, atDay(-7), oldEventId);
    await process(item.id, atDay(-7), oldEventId, "replacement-group");
    expect(await handle.db.select().from(mediaPlaybackDailyTable)).toEqual([]);
    const [guards] =
      await handle.client`SELECT count(*)::int AS count FROM trending_processed_events`;
    expect(guards.count).toBe(3);
  });

  it("uses seven UTC calendar dates and moves the window at 00:00 UTC", async () => {
    const first = await media();
    const second = await media();
    const future = await media();
    await daily(first.id, atDay(-7), 100);
    await daily(first.id, atDay(-6), 2);
    await daily(first.id, atDay(0), 1);
    await daily(second.id, atDay(0), 2);
    await daily(future.id, atDay(2), 100);
    const before = await snapshot(new Date(atDay(1).getTime() - 1));
    expect(before.items.map((item) => item.id)).toEqual([first.id, second.id]);
    expect(before.windowStart).toEqual(atDay(-6));
    expect(before.windowEnd).toEqual(atDay(1));
    const after = await snapshot(atDay(1));
    expect(after.items.map((item) => item.id)).toEqual([second.id, first.id]);
    expect(after.windowStart).toEqual(atDay(-5));
    expect(after.windowEnd).toEqual(atDay(2));
  });

  it("orders by plays, publication timestamp, and descending UUID with null publication dates last", async () => {
    const older = await media("00000000-0000-4000-8000-000000000004", atDay(-2));
    const lowId = await media("00000000-0000-4000-8000-000000000001");
    const highId = await media("00000000-0000-4000-8000-000000000002");
    const noPublication = await media("00000000-0000-4000-8000-000000000005", null);
    const mostPlayed = await media("00000000-0000-4000-8000-000000000003", atDay(-3));
    for (const item of [older, lowId, highId, noPublication]) await daily(item.id, atDay(0), 1);
    await daily(mostPlayed.id, atDay(0), 2);
    const expected = [mostPlayed.id, highId.id, lowId.id, older.id, noPublication.id];
    expect((await snapshot()).items.map((item) => item.id)).toEqual(expected);
    expect((await snapshot()).items.map((item) => item.id)).toEqual(expected);
  });

  it("limits the ranked response to ten items", async () => {
    for (let i = 1; i <= 12; i++) {
      const item = await media(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
      await daily(item.id, atDay(0), i);
    }
    const result = await snapshot();
    expect(result.items).toHaveLength(10);
    expect(result.items[0].id).toBe("00000000-0000-4000-8000-000000000012");
    expect(result.items.at(-1)?.id).toBe("00000000-0000-4000-8000-000000000003");
  });

  it.each(["deleted", "unpublished", "unapproved", "unprocessed", "unplayable", "old-run"])(
    "immediately omits a ranked item when it becomes %s",
    async (reason) => {
      const item = await media();
      await daily(item.id, atDay(0), 1);
      expect((await snapshot()).items.map((row) => row.id)).toEqual([item.id]);
      if (reason === "deleted") {
        await handle.db
          .update(mediaTable)
          .set({ deletedAt: now })
          .where(eq(mediaTable.id, item.id));
      } else if (reason === "unpublished") {
        await handle.db
          .update(mediaTable)
          .set({ publicationStatus: "REMOVED" })
          .where(eq(mediaTable.id, item.id));
      } else if (reason === "unapproved") {
        await handle.db
          .update(mediaTable)
          .set({ moderationStatus: "REJECTED" })
          .where(eq(mediaTable.id, item.id));
      } else if (reason === "unprocessed") {
        await handle.db
          .update(mediaTable)
          .set({ processingStatus: "FAILED" })
          .where(eq(mediaTable.id, item.id));
      } else if (reason === "old-run") {
        await handle.db
          .update(mediaTable)
          .set({ processingRunId: randomUUID() })
          .where(eq(mediaTable.id, item.id));
      } else {
        await handle.db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.mediaId, item.id));
      }
      expect((await snapshot()).items).toEqual([]);
    },
  );

  it.each(["PENDING", "PROCESSING", "PUBLISHED"])(
    "detects a stale eligible %s event until the configured group consumes it",
    async (status) => {
      const item = await media();
      const createdAt = new Date(now.getTime() - 120_000);
      const [event] = await handle.db
        .insert(outboxEventsTable)
        .values({
          aggregateType: "playback",
          aggregateId: item.id,
          eventType: "playback.started",
          payload: {},
          status,
          createdAt,
        })
        .returning();
      expect((await snapshot()).stale).toBe(true);
      await process(item.id, createdAt, event.id);
      expect((await snapshot()).stale).toBe(false);
      expect((await snapshot(now, "not-caught-up-group")).stale).toBe(true);
    },
  );

  it("keeps a quiet caught-up pipeline healthy and ignores ineligible backlog", async () => {
    const item = await media();
    await handle.client`
      UPDATE analytics_projection_state SET collection_started_at = ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz
      WHERE projection_name = 'trending'
    `;
    for (const [eventType, createdAt] of [
      ["playback.started", new Date(now.getTime() - 120_000)],
      ["playback.started", new Date(now.getTime() + DAY)],
      ["playback.started", atDay(-7)],
      ["playback.progress", new Date(now.getTime() - 120_000)],
    ] as const) {
      await handle.db.insert(outboxEventsTable).values({
        aggregateType: "playback",
        aggregateId: item.id,
        eventType,
        payload: {},
        createdAt,
      });
    }
    expect((await snapshot()).stale).toBe(false);
    const [event] = await handle.db
      .insert(outboxEventsTable)
      .values({
        aggregateType: "playback",
        aggregateId: item.id,
        eventType: "playback.started",
        payload: {},
        createdAt: new Date(now.getTime() - 10_000),
        status: "PUBLISHED",
      })
      .returning();
    expect((await snapshot()).stale).toBe(false);
    await process(item.id, event.createdAt, event.id);
    expect((await snapshot(new Date(now.getTime() + DAY))).stale).toBe(false);
  });

  it("falls back safely when the activation record is missing", async () => {
    await handle.client`DELETE FROM analytics_projection_state WHERE projection_name = 'trending'`;
    expect(await snapshot()).toMatchObject({ collectionStartedAt: null, stale: true, items: [] });
  });

  it("deduplicates a rail impression by view and a selection by view plus media", async () => {
    const item = await media();
    const other = await media();
    const viewId = randomUUID();
    const eventId = randomUUID();
    const impression = {
      eventId,
      viewId,
      source: "trending" as const,
      type: "impression" as const,
    };
    expect(await recordDiscoveryInteraction(handle.client, impression)).toEqual({ recorded: true });
    expect(
      await recordDiscoveryInteraction(handle.client, { ...impression, eventId: randomUUID() }),
    ).toEqual({ recorded: false });
    expect(
      await recordDiscoveryInteraction(handle.client, { ...impression, viewId: randomUUID() }),
    ).toEqual({ recorded: false });
    const selection = {
      eventId: randomUUID(),
      viewId,
      source: "trending" as const,
      type: "selection" as const,
      mediaId: item.id,
    };
    expect(await recordDiscoveryInteraction(handle.client, selection)).toEqual({ recorded: true });
    expect(
      await recordDiscoveryInteraction(handle.client, { ...selection, eventId: randomUUID() }),
    ).toEqual({ recorded: false });
    expect(
      await recordDiscoveryInteraction(handle.client, {
        ...selection,
        eventId: randomUUID(),
        mediaId: other.id,
      }),
    ).toEqual({ recorded: true });
  });

  it("does not record selection after media is unavailable", async () => {
    const item = await media();
    await handle.db
      .update(mediaTable)
      .set({ publicationStatus: "REMOVED" })
      .where(eq(mediaTable.id, item.id));
    expect(
      await recordDiscoveryInteraction(handle.client, {
        eventId: randomUUID(),
        viewId: randomUUID(),
        source: "recent",
        type: "selection",
        mediaId: item.id,
      }),
    ).toEqual({ recorded: false });
  });

  it("counts actual playback confirmation once per session, without changing session-start ranking semantics", async () => {
    const item = await media();
    const account = await user();
    const session = await startPlaybackSession(handle.db, account.id, item.id);
    const input = {
      eventId: randomUUID(),
      viewId: randomUUID(),
      source: "trending" as const,
      sessionId: session.sessionId,
      userId: account.id,
      allowedMediaIds: [item.id],
    };
    expect((await getDiscoveryMetrics(handle)).sources[0].playbackStarts).toBe(0);
    expect(await recordDiscoveryPlayback(handle.client, input)).toEqual({ recorded: true });
    expect(
      await recordDiscoveryPlayback(handle.client, {
        ...input,
        eventId: randomUUID(),
        viewId: randomUUID(),
        source: "recent",
      }),
    ).toEqual({ recorded: false });
    expect((await getDiscoveryMetrics(handle)).sources[0].playbackStarts).toBe(1);
    const [count] =
      await handle.client`SELECT count(*)::int AS count FROM outbox_events WHERE event_type = 'playback.started'`;
    expect(count.count).toBe(1);
    expect(await handle.db.select().from(mediaPlaybackDailyTable)).toEqual([]);
  });

  it.each(["foreign-user", "missing-session", "outside-token", "unpublished", "unplayable"])(
    "rejects %s playback attribution without storing an event",
    async (reason) => {
      const item = await media();
      const account = await user();
      const session = await startPlaybackSession(handle.db, account.id, item.id);
      if (reason === "unpublished")
        await handle.db
          .update(mediaTable)
          .set({ publicationStatus: "REMOVED" })
          .where(eq(mediaTable.id, item.id));
      if (reason === "unplayable")
        await handle.db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.mediaId, item.id));
      await expect(
        recordDiscoveryPlayback(handle.client, {
          eventId: randomUUID(),
          viewId: randomUUID(),
          source: "trending",
          sessionId: reason === "missing-session" ? randomUUID() : session.sessionId,
          userId: reason === "foreign-user" ? randomUUID() : account.id,
          allowedMediaIds: reason === "outside-token" ? [randomUUID()] : [item.id],
        }),
      ).rejects.toThrow("SESSION_NOT_FOUND");
      const [count] = await handle.client`SELECT count(*)::int AS count FROM discovery_events`;
      expect(count.count).toBe(0);
    },
  );

  it("reports seven-day source totals, permits ratios over one, and uses null for no impressions", async () => {
    const item = await media();
    const viewId = randomUUID();
    await recordDiscoveryInteraction(handle.client, {
      eventId: randomUUID(),
      viewId,
      source: "trending",
      type: "impression",
    });
    await recordDiscoveryInteraction(handle.client, {
      eventId: randomUUID(),
      viewId,
      source: "trending",
      type: "selection",
      mediaId: item.id,
    });
    const account = await user();
    for (let i = 0; i < 2; i++) {
      const session = await startPlaybackSession(handle.db, account.id, item.id);
      await recordDiscoveryPlayback(handle.client, {
        eventId: randomUUID(),
        viewId,
        source: "trending",
        sessionId: session.sessionId,
        userId: account.id,
        allowedMediaIds: [item.id],
      });
    }
    const recentId = randomUUID();
    await recordDiscoveryInteraction(handle.client, {
      eventId: recentId,
      viewId: randomUUID(),
      source: "recent",
      type: "impression",
    });
    await handle.client`UPDATE discovery_events SET created_at = ${atDay(-7).toISOString()}::timestamptz WHERE event_id = ${recentId}::uuid`;
    const result = await getDiscoveryMetrics(handle);
    expect(result.windowStart).toBe(atDay(-6).toISOString());
    expect(result.windowEnd).toBe(atDay(1).toISOString());
    expect(result.sources).toEqual([
      {
        source: "trending",
        impressions: 1,
        selections: 1,
        playbackStarts: 2,
        playbackStartsPerImpression: 2,
      },
      {
        source: "recent",
        impressions: 0,
        selections: 0,
        playbackStarts: 0,
        playbackStartsPerImpression: null,
      },
    ]);
  });
});
