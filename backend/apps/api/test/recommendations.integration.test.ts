import "reflect-metadata";
import { createHmac, randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { OpenAPIObject } from "@nestjs/swagger";
import {
  type RecommendationFeedResponse,
  RecommendationFeedResponseSchema,
  RecommendationMetricsResponseSchema,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  createDatabase,
  mediaTable,
  processAnalyticsEventAtomic,
  runMigrations,
} from "@streamflow/database";
import {
  type TestDatabaseInstance,
  publishMediaFixture,
  startTestDatabase,
} from "@streamflow/database/test-helper";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { recommendationExperiment } from "../src/discovery/discovery-token.js";
import { createTestBearer } from "./bearer-test-helper.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("Account recommendations HTTP integration", () => {
  const secret = "recommendations-test-secret-at-least-32-characters";
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const group = "recommendations-http-test";
  let testDb: TestDatabaseInstance;
  let redis: TestRedisInstance;
  let handle: DatabaseHandle;
  let app: NestFastifyApplication;
  let controlApp: NestFastifyApplication;
  let offApp: NestFastifyApplication;
  let disabledApp: NestFastifyApplication;
  let mixedApp: NestFastifyApplication;
  let userToken: string;
  let otherUserToken: string;
  let adminToken: string;
  const apps: NestFastifyApplication[] = [];

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    handle = createDatabase(testDb.databaseUrl);
    redis = await startTestRedis();
    const config = {
      NODE_ENV: "test" as const,
      DATABASE_URL: testDb.databaseUrl,
      JWT_SECRET: secret,
      REDIS_URL: redis.redisUrl,
      KAFKA_CONSUMER_GROUP: group,
      TRENDING_ENABLED: "true" as const,
      RECOMMENDATIONS_ENABLED: "true" as const,
      RECOMMENDATIONS_ROLLOUT_PERCENT: 100,
      API_RATE_LIMIT_MAX: 10000,
    };
    app = await buildApp(config, handle);
    controlApp = await buildApp({ ...config, RECOMMENDATIONS_ROLLOUT_PERCENT: 0 }, handle);
    offApp = await buildApp({ ...config, RECOMMENDATIONS_ENABLED: "false" }, handle);
    disabledApp = await buildApp({ ...config, TRENDING_ENABLED: "false" }, handle);
    mixedApp = await buildApp({ ...config, RECOMMENDATIONS_ROLLOUT_PERCENT: 10 }, handle);
    apps.push(app, controlApp, offApp, disabledApp, mixedApp);
    for (const instance of apps) {
      await instance.init();
      await instance.getHttpAdapter().getInstance().ready();
    }
    [userToken, otherUserToken, adminToken] = await Promise.all([
      createTestBearer(handle.db, secret, {
        sub: userId,
        email: "recommendations-one@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: otherUserId,
        email: "recommendations-two@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: randomUUID(),
        email: "recommendations-admin@example.test",
        role: "ADMIN",
      }),
    ]);
  }, 30000);

  beforeEach(async () => {
    await handle.client`TRUNCATE TABLE media, outbox_events, processed_events,
      discovery_events, trending_processed_events, recommendation_feed_requests CASCADE`;
    await handle.client`UPDATE analytics_projection_state SET collection_started_at = now() - interval '10 minutes'
      WHERE projection_name = 'trending'`;
  });

  afterAll(async () => {
    for (const instance of apps) await instance.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  async function media(title: string, labels: string[] = [], playable = true): Promise<string> {
    const id = randomUUID();
    await handle.db.insert(mediaTable).values({
      id,
      type: "VIDEO",
      title,
      slug: `recommendations-${id}`,
      durationMs: 120000,
      classificationLabels: labels,
      publishedAt: new Date(),
    });
    if (playable) await publishMediaFixture(handle.db, id);
    return id;
  }

  async function favorite(id: string, owner = userId) {
    await handle.client`INSERT INTO favorites (user_id, media_id) VALUES (${owner}::uuid, ${id}::uuid)`;
  }

  async function history(id: string, owner = userId) {
    await handle.client`INSERT INTO playback_progress (user_id, media_id, position_ms)
      VALUES (${owner}::uuid, ${id}::uuid, 1000)`;
  }

  async function feed(instance = app, token = userToken): Promise<RecommendationFeedResponse> {
    const response = await instance.inject({
      method: "GET",
      url: "/v1/discovery/recommendations",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    return RecommendationFeedResponseSchema.parse(response.json());
  }

  async function start(id: string, token = userToken): Promise<string> {
    const response = await app.inject({
      method: "POST",
      url: `/v1/playback/${id}/start`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(201);
    return response.json<{ sessionId: string }>().sessionId;
  }

  async function confirm(sessionId: string, token: string, authorization = userToken) {
    return app.inject({
      method: "POST",
      url: `/v1/playback/sessions/${sessionId}/discovery-start`,
      headers: { authorization: `Bearer ${authorization}` },
      payload: { eventId: randomUUID(), token },
    });
  }

  async function metrics(instance = app) {
    const response = await instance.inject({
      method: "GET",
      url: "/v1/admin/discovery/recommendations/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode).toBe(200);
    return RecommendationMetricsResponseSchema.parse(response.json());
  }

  it("requires account authentication and rejects client account or cohort dimensions", async () => {
    expect(
      (await app.inject({ method: "GET", url: "/v1/discovery/recommendations" })).statusCode,
    ).toBe(401);
    for (const query of [`userId=${otherUserId}`, "experiment=treatment", "limit=1000"]) {
      const response = await app.inject({
        method: "GET",
        url: `/v1/discovery/recommendations?${query}`,
        headers: { authorization: `Bearer ${userToken}` },
      });
      expect(response.statusCode).toBe(400);
    }
    expect((await metrics()).variants.every((variant) => variant.requests === 0)).toBe(true);
  });

  it("uses only each account's own favorites and recent positive playback history", async () => {
    const favoriteSeed = await media("Favorite video seed", ["video-hd"]);
    const historySeed = await media("Viewed audio seed", ["audio-lossless"]);
    const videoMatch = await media("Matched video", ["video-hd"]);
    const audioMatch = await media("Matched audio", ["audio-lossless"]);
    await favorite(favoriteSeed);
    await history(historySeed, otherUserId);
    const first = await feed();
    const second = await feed(app, otherUserToken);
    expect(first).toMatchObject({
      source: "personalized",
      experiment: "treatment",
      fallbackReason: null,
    });
    expect(first.items.map(({ id }) => id)).toEqual([videoMatch]);
    expect(second.items.map(({ id }) => id)).toEqual([audioMatch]);
    for (const result of [first, second]) {
      expect(result.items).toHaveLength(1);
      expect(result).not.toHaveProperty("userId");
      expect(result).not.toHaveProperty("signals");
      const token = jwt.decode(result.trackingToken ?? "");
      expect(token).toMatchObject({
        source: "personalized",
        experiment: "treatment",
        accountKey: expect.stringMatching(/^[a-f\d]{64}$/),
      });
      expect(token).not.toHaveProperty("sub");
      expect(token).not.toHaveProperty("userId");
      expect(token).not.toHaveProperty("email");
    }
  });

  it("weighs favorite labels above history and caps the candidate feed at ten", async () => {
    const favored = await media("Favorite seed", ["video-hd"]);
    const viewed = await media("History seed", ["audio-lossless"]);
    await favorite(favored);
    await history(viewed);
    const lower = await media("History-only match", ["audio-lossless"]);
    const favorites: string[] = [];
    for (let index = 0; index < 11; index++)
      favorites.push(await media(`Favorite match ${index}`, ["video-hd"]));
    const result = await feed();
    expect(result.items).toHaveLength(10);
    expect(result.items.every(({ id }) => favorites.includes(id))).toBe(true);
    expect(result.items.map(({ id }) => id)).not.toContain(lower);
  });

  it("falls back to trending for a cold account and recent publications for no matches", async () => {
    const popular = await media("Popular title", ["video-hd"]);
    await processAnalyticsEventAtomic(handle.client, {
      eventId: randomUUID(),
      consumerGroup: group,
      mediaId: popular,
      eventType: "playback.started",
      timestamp: new Date(Date.now() - 1000),
    });
    expect(await feed()).toMatchObject({
      source: "trending",
      experiment: "treatment",
      fallbackReason: "no_signals",
    });
    await handle.client`TRUNCATE media_playback_daily`;
    await favorite(popular);
    const noMatches = await feed();
    expect(noMatches).toMatchObject({
      source: "recent",
      experiment: "treatment",
      fallbackReason: "no_matches",
    });
    expect(noMatches.items.map(({ id }) => id)).toContain(popular);
  });

  it("returns no empty token and excludes removed, private and unplayable recommendations immediately", async () => {
    expect(await feed()).toMatchObject({
      source: "recent",
      fallbackReason: "no_signals",
      items: [],
      trackingToken: null,
    });
    const seed = await media("Seed", ["video-hd"]);
    await favorite(seed);
    const candidate = await media("Candidate", ["video-hd"]);
    await media("Private candidate", ["video-hd"], false);
    expect((await feed()).items.map(({ id }) => id)).toEqual([candidate]);
    await handle.client`UPDATE media SET publication_status = 'UNPUBLISHED' WHERE id = ${candidate}::uuid`;
    expect((await feed()).items.map(({ id }) => id)).not.toContain(candidate);
    await handle.client`UPDATE media SET publication_status = 'PUBLISHED' WHERE id = ${candidate}::uuid`;
    await handle.client`DELETE FROM media_assets WHERE media_id = ${candidate}::uuid`;
    expect((await feed()).items.map(({ id }) => id)).not.toContain(candidate);
  });

  it("keeps cohorts stable per account, supports a control-only pilot and ignores disabled history", async () => {
    const seed = await media("Seed", ["video-hd"]);
    const candidate = await media("Candidate", ["video-hd"]);
    await favorite(seed);
    const expected = recommendationExperiment(secret, userId, 10);
    expect((await feed(mixedApp)).experiment).toBe(expected);
    expect((await feed(mixedApp)).experiment).toBe(expected);
    const control = await feed(controlApp);
    expect(control).toMatchObject({
      source: "recent",
      experiment: "control",
      fallbackReason: "control",
    });
    expect(control.items.map(({ id }) => id)).toContain(seed);
    const off = await feed(offApp);
    expect(off).toMatchObject({ source: "recent", experiment: "off", fallbackReason: "disabled" });
    expect(off.items.map(({ id }) => id)).toContain(candidate);
    expect(jwt.decode(off.trackingToken ?? "")).not.toHaveProperty("experiment");
    expect(await feed(disabledApp)).toMatchObject({
      source: "disabled",
      experiment: "off",
      fallbackReason: "disabled",
      items: [],
      trackingToken: null,
    });
    const rows =
      await handle.client`SELECT sum(request_count)::int AS count FROM recommendation_feed_requests`;
    expect(rows[0].count).toBe(3);
  });

  it("binds experimental playback context to the account even for an independently owned session", async () => {
    const seed = await media("Seed", ["video-hd"]);
    const candidate = await media("Candidate", ["video-hd"]);
    await favorite(seed);
    const result = await feed();
    const token = result.trackingToken ?? "";
    const otherSession = await start(candidate, otherUserToken);
    expect((await confirm(otherSession, token, otherUserToken)).statusCode).toBe(404);
    const control = await feed(controlApp);
    expect(
      (await confirm(otherSession, control.trackingToken ?? "", otherUserToken)).statusCode,
    ).toBe(404);
    const ownSession = await start(candidate);
    expect((await confirm(ownSession, token)).json()).toEqual({ recorded: true });
    expect((await confirm(ownSession, token)).json()).toEqual({ recorded: false });
    const revoked = await offApp.inject({
      method: "POST",
      url: "/v1/discovery/events",
      payload: { eventId: randomUUID(), token, type: "impression" },
    });
    expect(revoked.json()).toEqual({ recorded: false });
    const revokedStart = await offApp.inject({
      method: "POST",
      url: `/v1/playback/sessions/${ownSession}/discovery-start`,
      headers: { authorization: `Bearer ${userToken}` },
      payload: { eventId: randomUUID(), token },
    });
    expect(revokedStart.json()).toEqual({ recorded: false });
    expect(
      (await metrics()).variants.find((v) => v.experiment === "treatment")?.playbackStarts,
    ).toBe(1);
  });

  it("rejects incorrectly bound or unassigned personalized tracking tokens", async () => {
    const seed = await media("Seed", ["video-hd"]);
    const candidate = await media("Candidate", ["video-hd"]);
    await favorite(seed);
    const result = await feed();
    const payload = jwt.decode(result.trackingToken ?? "");
    if (!payload || typeof payload !== "object") throw new Error("Missing fixture token");
    const key = createHmac("sha256", secret).update("streamflow.discovery.tracking.v1").digest();
    const { accountKey, experiment, ...unbound } = payload;
    for (const claims of [
      unbound,
      { ...unbound, experiment },
      { ...unbound, accountKey },
      { ...payload, experiment: "control" },
      { ...payload, accountKey: "invalid" },
    ]) {
      const invalid = jwt.sign(claims, key, {
        algorithm: "HS256",
        header: { alg: "HS256", typ: "streamflow-discovery+jwt" },
      });
      const response = await app.inject({
        method: "POST",
        url: "/v1/discovery/events",
        payload: { eventId: randomUUID(), token: invalid, type: "selection", mediaId: candidate },
      });
      expect(response.statusCode).toBe(400);
    }
    const events = await handle.client`SELECT * FROM discovery_events`;
    expect(events).toHaveLength(0);
  });

  it("reports request fallback rate and signed conversion counters separately by experiment", async () => {
    await media("Ordinary recent title");
    await feed();
    const seed = await media("Favorite seed", ["video-hd"]);
    const candidate = await media("Recommended title", ["video-hd"]);
    await favorite(seed);
    const personalized = await feed();
    const control = await feed(controlApp);
    for (const result of [personalized, control]) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/discovery/events",
        payload: { eventId: randomUUID(), token: result.trackingToken, type: "impression" },
      });
      expect(response.json()).toEqual({ recorded: true });
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/v1/discovery/events",
          payload: {
            eventId: randomUUID(),
            token: personalized.trackingToken,
            type: "selection",
            mediaId: candidate,
            experiment: "control",
          },
        })
      ).statusCode,
    ).toBe(400);
    await app.inject({
      method: "POST",
      url: "/v1/discovery/events",
      payload: {
        eventId: randomUUID(),
        token: personalized.trackingToken,
        type: "selection",
        mediaId: candidate,
      },
    });
    const session = await start(candidate);
    expect((await confirm(session, personalized.trackingToken ?? "")).json()).toEqual({
      recorded: true,
    });
    expect((await confirm(session, personalized.trackingToken ?? "")).json()).toEqual({
      recorded: false,
    });
    expect((await metrics()).variants).toEqual([
      {
        experiment: "control",
        requests: 1,
        fallbackRequests: 1,
        fallbackRate: 1,
        impressions: 1,
        selections: 0,
        playbackStarts: 0,
        playbackStartsPerImpression: 0,
      },
      {
        experiment: "treatment",
        requests: 2,
        fallbackRequests: 1,
        fallbackRate: 0.5,
        impressions: 1,
        selections: 1,
        playbackStarts: 1,
        playbackStartsPerImpression: 1,
      },
    ]);
  });

  it("protects aggregate experiment metrics and exposes latency through the existing HTTP histogram", async () => {
    const url = "/v1/admin/discovery/recommendations/metrics";
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url, headers: { authorization: `Bearer ${userToken}` } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: `${url}?userId=${userId}`,
          headers: { authorization: `Bearer ${adminToken}` },
        })
      ).statusCode,
    ).toBe(400);
    const result = await metrics();
    expect(result.variants).toHaveLength(2);
    expect(
      result.variants.every(
        (variant) => variant.fallbackRate === null && variant.playbackStartsPerImpression === null,
      ),
    ).toBe(true);
    await feed();
    const httpMetrics = await app.inject({ method: "GET", url: "/metrics" });
    expect(httpMetrics.statusCode).toBe(200);
    expect(httpMetrics.body).toContain('route="/v1/discovery/recommendations"');
  });

  it("documents authentication, strict query boundaries and fixed limits for the new routes", async () => {
    const response = await app.inject({ method: "GET", url: "/docs-json" });
    const document = response.json<OpenAPIObject>();
    const recommendations = document.paths["/v1/discovery/recommendations"].get;
    expect(recommendations?.security).toEqual([{ bearer: [] }]);
    expect(recommendations?.responses["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              items: { type: "array", maxItems: 10 },
              experiment: { enum: ["off", "control", "treatment"] },
            },
          },
        },
      },
    });
    expect(document.paths["/v1/admin/discovery/recommendations/metrics"].get?.security).toEqual([
      { bearer: [] },
    ]);
  });
});
