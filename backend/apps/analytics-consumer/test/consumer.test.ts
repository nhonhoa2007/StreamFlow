import {
  type DatabaseHandle,
  createDatabase,
  mediaTable,
  runMigrations,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AnalyticsConsumerHandle, createAnalyticsConsumer } from "../src/consumer.js";

describe("Analytics Consumer & Idempotent Projection Tests", () => {
  let testDb: TestDatabaseInstance;
  let dbHandle: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    dbHandle = createDatabase(testDb.databaseUrl);
  }, 20000);

  afterAll(async () => {
    if (dbHandle) await dbHandle.close();
    if (testDb) await testDb.cleanup();
  });

  it("processes playback.started once in lifetime and UTC daily projections", async () => {
    const [media] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Consumer Target Video",
        slug: `consumer-video-${Date.now()}`,
        status: "READY",
      })
      .returning();

    const consumer: AnalyticsConsumerHandle = createAnalyticsConsumer({
      dbHandle,
      consumerGroup: "streamflow-analytics-group",
    });

    try {
      const eventId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
      const timestamp = new Date();

      // 1. Process initial message
      const firstResult = await consumer.processMessage({
        eventId,
        aggregateType: "playback",
        aggregateId: media.id,
        eventType: "playback.started",
        payload: { mediaId: media.id, positionMs: 0 },
        createdAt: timestamp,
      });

      expect(firstResult.processed).toBe(true);

      const [statsAfterFirst] = await dbHandle.client`
        SELECT play_count, total_watch_time_seconds FROM media_playback_stats WHERE media_id = ${media.id}::uuid
      `;
      expect(statsAfterFirst.play_count).toBe(1);

      // 2. Process duplicate message with identical eventId (e.g. on Kafka consumer crash / redelivery)
      const duplicateResult = await consumer.processMessage({
        eventId,
        aggregateType: "playback",
        aggregateId: media.id,
        eventType: "playback.started",
        payload: { mediaId: media.id, positionMs: 0 },
        createdAt: timestamp,
      });

      expect(duplicateResult.processed).toBe(false);

      const [statsAfterDuplicate] = await dbHandle.client`
        SELECT play_count, total_watch_time_seconds FROM media_playback_stats WHERE media_id = ${media.id}::uuid
      `;
      // Verifies no duplicate increment (still exactly 1)
      expect(statsAfterDuplicate.play_count).toBe(1);
      const [daily] = await dbHandle.client`
        SELECT day::text, play_count FROM media_playback_daily WHERE media_id = ${media.id}::uuid
      `;
      expect(daily.day).toBe(timestamp.toISOString().slice(0, 10));
      expect(Number(daily.play_count)).toBe(1);
      const [creatorDaily] = await dbHandle.client`
        SELECT day::text, play_count FROM creator_analytics_daily WHERE media_id = ${media.id}::uuid
      `;
      expect(creatorDaily.day).toBe(timestamp.toISOString().slice(0, 10));
      expect(Number(creatorDaily.play_count)).toBe(1);

      // A new Kafka consumer group must not count an already-projected event again.
      const replacementConsumer = createAnalyticsConsumer({
        dbHandle,
        consumerGroup: "replacement-analytics-group",
      });
      expect(
        await replacementConsumer.processMessage({
          eventId,
          aggregateType: "playback",
          aggregateId: media.id,
          eventType: "playback.started",
          payload: { mediaId: media.id, positionMs: 0 },
          createdAt: timestamp,
        }),
      ).toEqual({ processed: true });
      const [afterGroupReplay] = await dbHandle.client`
        SELECT play_count FROM media_playback_daily WHERE media_id = ${media.id}::uuid
      `;
      expect(Number(afterGroupReplay.play_count)).toBe(1);
      const [creatorAfterReplay] = await dbHandle.client`
        SELECT play_count FROM creator_analytics_daily WHERE media_id = ${media.id}::uuid
      `;
      expect(Number(creatorAfterReplay.play_count)).toBe(1);
    } finally {
      await consumer.close();
    }
  });

  it("does not turn progress, pre-collection, or future events into trending plays", async () => {
    const [media] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Non-ranking consumer events",
        slug: `consumer-ignored-${Date.now()}`,
      })
      .returning();
    const consumer = createAnalyticsConsumer({ dbHandle });
    const now = new Date();
    for (const [index, eventType, createdAt] of [
      [1, "playback.progress", now],
      [2, "playback.started", new Date("2000-01-01T00:00:00Z")],
      [3, "playback.started", new Date(now.getTime() + 86_400_000)],
    ] as const) {
      expect(
        await consumer.processMessage({
          eventId: `aaaaaaaa-bbbb-4ccc-8ddd-${String(index).padStart(12, "0")}`,
          aggregateType: "playback",
          aggregateId: media.id,
          eventType,
          payload: { watchTimeSeconds: 3 },
          createdAt,
        }),
      ).toEqual({ processed: true });
    }
    const rows = await dbHandle.client`
      SELECT * FROM media_playback_daily WHERE media_id = ${media.id}::uuid
    `;
    expect(rows).toHaveLength(0);
    const creatorRows = await dbHandle.client`
      SELECT * FROM creator_analytics_daily WHERE media_id = ${media.id}::uuid
    `;
    expect(creatorRows).toHaveLength(0);
    await consumer.close();
  });
});
