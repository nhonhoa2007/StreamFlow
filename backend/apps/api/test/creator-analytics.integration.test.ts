import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  processAnalyticsEventAtomic,
  runMigrations,
} from "@streamflow/database";
import { mediaTable, usersTable } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("creator analytics HTTP integration", () => {
  const secret = "creator-analytics-integration-secret-long-enough";
  let testDb: TestDatabaseInstance;
  let handle: DatabaseHandle;
  let redis: TestRedisInstance;
  let app: NestFastifyApplication;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    handle = createDatabase(testDb.databaseUrl);
    redis = await startTestRedis();
    app = await buildApp(
      {
        NODE_ENV: "test",
        DATABASE_URL: testDb.databaseUrl,
        JWT_SECRET: secret,
        REDIS_URL: redis.redisUrl,
        API_RATE_LIMIT_MAX: 10000,
      },
      handle,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60_000);

  afterAll(async () => {
    if (app) await app.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  function auth(userId: string) {
    return {
      authorization: `Bearer ${jwt.sign(
        { sub: userId, email: `${userId}@analytics.test`, role: "USER" },
        secret,
        { expiresIn: "1h" },
      )}`,
    };
  }

  async function createUserMedia(userId: string, title = "Creator test media") {
    await handle.db
      .insert(usersTable)
      .values({ id: userId, email: `${userId}@creator.test`, passwordHash: "fixture" })
      .onConflictDoNothing();
    const id = randomUUID();
    const [media] = await handle.db
      .insert(mediaTable)
      .values({
        id,
        type: "VIDEO",
        title,
        slug: `creator-analytics-${id}`,
        ownerId: userId,
      })
      .returning();
    return media;
  }

  async function startEvent(
    mediaId: string,
    occurredAt: Date,
    eventId = randomUUID(),
    group = "analytics-a",
  ) {
    return processAnalyticsEventAtomic(handle.client, {
      eventId,
      consumerGroup: group,
      mediaId,
      eventType: "playback.started",
      timestamp: occurredAt,
    });
  }

  async function setCollectionStart(value: Date) {
    await handle.client`
      UPDATE analytics_projection_state SET collection_started_at = ${value.toISOString()}::timestamptz
      WHERE projection_name = 'creator_analytics'
    `;
  }

  it("counts inclusive UTC date windows and deduplicates across consumer groups", async () => {
    const ownerId = randomUUID();
    const media = await createUserMedia(ownerId);
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const atUtcDate = (daysAgo: number, hour = 12, minute = 0) =>
      new Date(todayUtc - daysAgo * 86_400_000 + hour * 3_600_000 + minute * 60_000);

    await setCollectionStart(atUtcDate(40));
    const boundaryId = randomUUID();
    await startEvent(media.id, atUtcDate(6), boundaryId, "analytics-a");
    await startEvent(media.id, atUtcDate(6), boundaryId, "analytics-b");
    await startEvent(media.id, atUtcDate(7, 23, 59));
    await startEvent(media.id, atUtcDate(29, 23, 59));
    await startEvent(media.id, atUtcDate(30));

    const response = await app.inject({
      method: "GET",
      url: "/v1/me/creator-analytics",
      headers: auth(ownerId),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    const body = response.json();
    expect(body).toMatchObject({
      completeSevenDayWindow: true,
      completeThirtyDayWindow: true,
      completeSevenDayWatchTimeWindow: false,
      completeThirtyDayWatchTimeWindow: false,
      items: [
        {
          mediaId: media.id,
          title: media.title,
          playbackStarts7d: 1,
          playbackStarts30d: 3,
          watchTimeMs7d: 0,
          watchTimeMs30d: 0,
        },
      ],
    });
    expect(body.sevenDayWindowStart).toBe(atUtcDate(6, 0).toISOString());
    expect(body.thirtyDayWindowStart).toBe(atUtcDate(29, 0).toISOString());
    expect(Date.parse(body.windowEnd)).toBeGreaterThanOrEqual(now.getTime());
    expect(JSON.stringify(body)).not.toContain(ownerId);
  });

  it("returns only the current account's media and reports incomplete collection windows", async () => {
    const ownerId = randomUUID();
    const otherId = randomUUID();
    const ownedMedia = await createUserMedia(ownerId, "Owned media");
    const otherMedia = await createUserMedia(otherId, "Other account media");
    const now = new Date();
    const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const atUtcDate = (daysAgo: number) =>
      new Date(todayUtc - daysAgo * 86_400_000 + 12 * 3_600_000);
    await setCollectionStart(atUtcDate(2));

    await startEvent(ownedMedia.id, atUtcDate(1));
    await startEvent(ownedMedia.id, atUtcDate(4));
    await startEvent(otherMedia.id, atUtcDate(1));

    const missingAuth = await app.inject({ method: "GET", url: "/v1/me/creator-analytics" });
    expect(missingAuth.statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url: "/v1/me/creator-analytics",
      headers: auth(ownerId),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      completeSevenDayWindow: false,
      completeThirtyDayWindow: false,
      completeSevenDayWatchTimeWindow: false,
      completeThirtyDayWatchTimeWindow: false,
      items: [
        {
          mediaId: ownedMedia.id,
          title: "Owned media",
          playbackStarts7d: 1,
          playbackStarts30d: 1,
          watchTimeMs7d: 0,
          watchTimeMs30d: 0,
        },
      ],
    });
    expect(response.body).not.toContain(otherMedia.id);
  });

  it("rejects account and window overrides instead of accepting caller-controlled identity", async () => {
    const ownerId = randomUUID();
    const owned = await createUserMedia(ownerId);
    for (const query of [
      `?userId=${randomUUID()}`,
      `?ownerId=${randomUUID()}`,
      "?days=365",
      "?from=2020-01-01",
    ]) {
      const response = await app.inject({
        method: "GET",
        url: `/v1/me/creator-analytics${query}`,
        headers: auth(ownerId),
      });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain(owned.id);
    }
  });

  it("omits deleted media and keeps reports with no owned content private and empty", async () => {
    const ownerId = randomUUID();
    const deleted = await createUserMedia(ownerId, "Deleted creator media");
    await handle.client`UPDATE media SET deleted_at = NOW() WHERE id = ${deleted.id}::uuid`;
    const emptyOwnerId = randomUUID();
    await handle.db.insert(usersTable).values({
      id: emptyOwnerId,
      email: `${emptyOwnerId}@creator.test`,
      passwordHash: "fixture",
    });
    for (const userId of [ownerId, emptyOwnerId]) {
      const response = await app.inject({
        method: "GET",
        url: "/v1/me/creator-analytics",
        headers: auth(userId),
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("private, no-store");
      expect(response.json()).toMatchObject({ items: [] });
      expect(response.body).not.toContain(deleted.id);
      expect(typeof response.json().watchTimeCollectionStartedAt).toBe("string");
    }
  });
});
