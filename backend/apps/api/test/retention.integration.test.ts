import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  mediaTable,
  recordPlaybackReturn,
  recordRecommendationExposure,
  runMigrations,
} from "@streamflow/database";
import {
  type TestDatabaseInstance,
  publishMediaFixture,
  startTestDatabase,
} from "@streamflow/database/test-helper";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { recommendationRetentionKey } from "../src/discovery/discovery-token.js";
import { createTestBearer } from "./bearer-test-helper.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("Recommendation retention HTTP integration", () => {
  const secret = "retention-api-test-secret-at-least-32-characters";
  const experimentVersion = "retention-api-test-v1";
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const adminId = randomUUID();
  let testDb: TestDatabaseInstance;
  let redis: TestRedisInstance;
  let handle: DatabaseHandle;
  let app: NestFastifyApplication;
  let userToken: string;
  let otherUserToken: string;
  let adminToken: string;
  let mediaId: string;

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
        TRENDING_ENABLED: "true",
        RECOMMENDATIONS_ENABLED: "true",
        RECOMMENDATIONS_ROLLOUT_PERCENT: 100,
        RECOMMENDATIONS_EXPERIMENT_VERSION: experimentVersion,
        API_RATE_LIMIT_MAX: 10000,
      },
      handle,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    [userToken, otherUserToken, adminToken] = await Promise.all([
      createTestBearer(handle.db, secret, {
        sub: userId,
        email: "retention-user@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: otherUserId,
        email: "retention-other@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: adminId,
        email: "retention-admin@example.test",
        role: "ADMIN",
      }),
    ]);
  }, 30000);

  beforeEach(async () => {
    await handle.client`TRUNCATE TABLE media, recommendation_retention_exposures,
      recommendation_retention_daily, discovery_events, trending_processed_events,
      recommendation_feed_requests CASCADE`;
    const [media] = await handle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Retention fixture",
        slug: `retention-${randomUUID()}`,
        durationMs: 120000,
        publishedAt: new Date(),
        classificationLabels: ["retention-test"],
      })
      .returning({ id: mediaTable.id });
    mediaId = media.id;
    await publishMediaFixture(handle.db, mediaId);
    await handle.client`INSERT INTO favorites (user_id, media_id) VALUES (${userId}::uuid, ${mediaId}::uuid)`;
  });

  afterAll(async () => {
    if (app) await app.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  async function feed() {
    const response = await app.inject({
      method: "GET",
      url: "/v1/discovery/recommendations",
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ trackingToken: string | null; experiment: string }>();
  }

  async function start(token = userToken) {
    const response = await app.inject({
      method: "POST",
      url: `/v1/playback/${mediaId}/start`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ sessionId: string }>().sessionId;
  }

  it("records only verified recommendation impressions and leaves ordinary impressions out", async () => {
    const recommendation = await feed();
    expect(recommendation.experiment).toBe("treatment");
    const token = recommendation.trackingToken;
    expect(token).toBeTruthy();

    const impression = await app.inject({
      method: "POST",
      url: "/v1/discovery/events",
      payload: { eventId: randomUUID(), token, type: "impression" },
    });
    expect(impression.statusCode, impression.body).toBe(200);
    expect(impression.json()).toEqual({ recorded: true });

    const [exposure] = await handle.client<{ experiment_version: string; experiment: string }[]>`
      SELECT experiment_version, experiment FROM recommendation_retention_exposures`;
    expect(exposure).toEqual({ experiment_version: experimentVersion, experiment: "treatment" });
    const serialized = JSON.stringify(exposure);
    expect(serialized).not.toContain(userId);
    expect(serialized).not.toContain(mediaId);

    const trending = await app.inject({ method: "GET", url: "/v1/discovery/trending" });
    expect(trending.statusCode).toBe(200);
    const ordinaryImpression = await app.inject({
      method: "POST",
      url: "/v1/discovery/events",
      payload: {
        eventId: randomUUID(),
        token: trending.json<{ trackingToken: string }>().trackingToken,
        type: "impression",
      },
    });
    expect(ordinaryImpression.statusCode, ordinaryImpression.body).toBe(200);
    const counts = await handle.client<{ count: number }[]>`
      SELECT count(*)::int AS count FROM recommendation_retention_exposures`;
    expect(counts[0].count).toBe(1);
  });

  it("requires owned playable playback for idempotent broad-return confirmation", async () => {
    const now = new Date();
    const exposedAt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 7),
    );
    const retentionKey = recommendationRetentionKey(secret, userId);
    await recordRecommendationExposure(handle.client, {
      retentionKey,
      experimentVersion,
      experiment: "treatment",
      observedAt: exposedAt,
    });
    const sessionId = await start();
    const url = `/v1/playback/sessions/${sessionId}/playing`;

    expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { authorization: `Bearer ${otherUserToken}` },
          payload: {},
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { authorization: `Bearer ${userToken}` },
          payload: { positionMs: 999999 },
        })
      ).statusCode,
    ).toBe(400);

    const first = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${userToken}` },
    });
    const second = await app.inject({
      method: "POST",
      url,
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(second.statusCode, second.body).toBe(200);
    expect(first.json()).toEqual({ recorded: true });
    expect(second.json()).toEqual({ recorded: false });
    expect(first.body).not.toContain(userId);
    expect(first.body).not.toContain(sessionId);
    expect(first.body).not.toContain(mediaId);

    const rows = await handle.client<{ returned_at: Date | string | null }[]>`
      SELECT returned_at FROM recommendation_retention_exposures`;
    expect(rows).toHaveLength(1);
    expect(rows[0].returned_at).not.toBeNull();
  });

  it("rejects non-public media at playing time without recording a return", async () => {
    const now = new Date();
    const exposedAt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 7),
    );
    await recordRecommendationExposure(handle.client, {
      retentionKey: recommendationRetentionKey(secret, userId),
      experimentVersion,
      experiment: "treatment",
      observedAt: exposedAt,
    });
    const sessionId = await start();
    await handle.client`UPDATE media SET publication_status = 'UNPUBLISHED' WHERE id = ${mediaId}::uuid`;
    const response = await app.inject({
      method: "POST",
      url: `/v1/playback/sessions/${sessionId}/playing`,
      headers: { authorization: `Bearer ${userToken}` },
      payload: {},
    });
    expect(response.statusCode).toBe(404);
    const rows = await handle.client<{ returned_at: Date | string | null }[]>`
      SELECT returned_at FROM recommendation_retention_exposures`;
    expect(rows[0].returned_at).toBeNull();
  });

  it("restricts retention aggregates to admins and rejects all query dimensions", async () => {
    const url = "/v1/admin/discovery/recommendations/retention";
    const today = new Date();
    const exposureDay = new Date(
      Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - 10),
    );
    const exposedAt = new Date(exposureDay.getTime() + 60 * 60 * 1000);
    const retentionKey = recommendationRetentionKey(secret, userId);
    await recordRecommendationExposure(handle.client, {
      retentionKey,
      experimentVersion,
      experiment: "treatment",
      observedAt: exposedAt,
    });
    await recordPlaybackReturn(handle.client, {
      retentionKey,
      observedAt: new Date(exposureDay.getTime() + 7 * 86_400_000 + 60 * 60 * 1000),
    });
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url,
          headers: { authorization: `Bearer ${userToken}` },
        })
      ).statusCode,
    ).toBe(403);
    for (const query of [
      `userId=${userId}`,
      "experiment=treatment",
      "from=2026-01-01",
      "to=2026-01-31",
      "days=90",
    ]) {
      const response = await app.inject({
        method: "GET",
        url: `${url}?${query}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(response.statusCode).toBe(400);
    }
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode, response.body).toBe(200);
    const result = response.json<Record<string, unknown>>();
    expect(result).toMatchObject({
      experimentVersion,
      cohorts: [
        {
          exposureDay: exposureDay.toISOString().slice(0, 10),
          experiment: "treatment",
          eligibleExposures: 1,
          d7Returns: 1,
          d7Rate: 1,
          matured: true,
        },
      ],
    });
    expect(result).toHaveProperty("asOf");
    expect(result).toHaveProperty("windowStart");
    expect(result).toHaveProperty("windowEnd");
    expect(JSON.stringify(result)).not.toContain(userId);
    expect(JSON.stringify(result)).not.toContain(otherUserId);
    expect(JSON.stringify(result)).not.toContain(adminId);
    expect(JSON.stringify(result)).not.toContain(mediaId);
  });
});
