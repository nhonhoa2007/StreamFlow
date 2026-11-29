import "reflect-metadata";
import { createHmac, randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { OpenAPIObject } from "@nestjs/swagger";
import {
  DiscoveryMetricsResponseSchema,
  type TrendingFeedResponse,
  TrendingFeedResponseSchema,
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
import { createDiscoveryToken } from "../src/discovery/discovery-token.js";
import { createTestBearer } from "./bearer-test-helper.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("Discovery feed and conversion HTTP integration", () => {
  let testDb: TestDatabaseInstance;
  let redis: TestRedisInstance;
  let handle: DatabaseHandle;
  let app: NestFastifyApplication;
  let disabledApp: NestFastifyApplication;
  let userToken: string;
  let otherUserToken: string;
  let adminToken: string;
  const secret = "discovery-test-secret-with-at-least-32-characters";
  const group = "discovery-http-test";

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
      TRENDING_MAX_LAG_SECONDS: 60,
      API_RATE_LIMIT_MAX: 10000,
    };
    app = await buildApp(config, handle);
    disabledApp = await buildApp({ ...config, TRENDING_ENABLED: "false" }, handle);
    for (const instance of [app, disabledApp]) {
      await instance.init();
      await instance.getHttpAdapter().getInstance().ready();
    }
    [userToken, otherUserToken, adminToken] = await Promise.all([
      createTestBearer(handle.db, secret, {
        sub: randomUUID(),
        email: "discovery-user@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: randomUUID(),
        email: "discovery-other@example.test",
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: randomUUID(),
        email: "discovery-admin@example.test",
        role: "ADMIN",
      }),
    ]);
  }, 30000);

  beforeEach(async () => {
    await handle.client`TRUNCATE TABLE media, outbox_events, processed_events,
      discovery_events, trending_processed_events CASCADE`;
    await handle.client`UPDATE analytics_projection_state
      SET collection_started_at = now() - interval '10 minutes'
      WHERE projection_name = 'trending'`;
  });

  afterAll(async () => {
    if (disabledApp) await disabledApp.close();
    if (app) await app.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  async function media(
    title: string,
    options: { playable?: boolean; publishedAt?: Date } = {},
  ): Promise<string> {
    const id = randomUUID();
    await handle.db.insert(mediaTable).values({
      id,
      type: "VIDEO",
      title,
      slug: `discovery-${id}`,
      durationMs: 120000,
      publishedAt: options.publishedAt ?? new Date(),
    });
    if (options.playable !== false) await publishMediaFixture(handle.db, id);
    return id;
  }

  async function feed(authorization?: string): Promise<TrendingFeedResponse> {
    const response = await app.inject({
      method: "GET",
      url: "/v1/discovery/trending",
      ...(authorization ? { headers: { authorization: `Bearer ${authorization}` } } : {}),
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    return TrendingFeedResponseSchema.parse(response.json());
  }

  async function rank(id: string, count = 1): Promise<void> {
    for (let index = 0; index < count; index++) {
      await processAnalyticsEventAtomic(handle.client, {
        eventId: randomUUID(),
        consumerGroup: group,
        mediaId: id,
        eventType: "playback.started",
        timestamp: new Date(Date.now() - 1000),
      });
    }
  }

  async function interaction(payload: Record<string, unknown>) {
    return app.inject({ method: "POST", url: "/v1/discovery/events", payload });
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

  async function confirm(
    sessionId: string,
    trackingToken: string,
    token = userToken,
    eventId = randomUUID(),
  ) {
    return app.inject({
      method: "POST",
      url: `/v1/playback/sessions/${sessionId}/discovery-start`,
      headers: { authorization: `Bearer ${token}` },
      payload: { eventId, token: trackingToken },
    });
  }

  it("returns the same bounded recent fallback to guests and accounts without private fields", async () => {
    const now = Date.now();
    const published: string[] = [];
    for (let index = 0; index < 12; index++) {
      published.push(
        await media(`Public ${index}`, { publishedAt: new Date(now - index * 60000) }),
      );
    }
    const privateId = await media("Private submission", { playable: false });
    const guest = await feed();
    const account = await feed(userToken);
    expect(guest).toMatchObject({ source: "recent", fallbackReason: "empty" });
    expect(guest.items.map(({ id }) => id)).toEqual(published.slice(0, 10));
    expect(account.items).toEqual(guest.items);
    expect(guest.items).toHaveLength(10);
    expect(guest.items.map(({ id }) => id)).not.toContain(privateId);
    expect(guest.collectionStartedAt).not.toBeNull();
    expect(new Date(guest.windowEnd).getTime() - new Date(guest.windowStart).getTime()).toBe(
      7 * 86400000,
    );
    expect(guest.windowStart).toMatch(/T00:00:00.000Z$/);
    for (const item of guest.items) {
      expect(Object.keys(item).sort()).toEqual(
        ["id", "type", "title", "slug", "durationMs", "classificationLabels"].sort(),
      );
    }
    const decoded = jwt.decode(guest.trackingToken ?? "");
    expect(decoded).toMatchObject({ source: "recent", mediaIds: published.slice(0, 10) });
    expect(decoded).not.toHaveProperty("sub");
    expect(decoded).not.toHaveProperty("email");
    expect(decoded).not.toHaveProperty("role");
    expect(
      (await app.inject({ method: "GET", url: "/v1/discovery/trending?limit=1000" })).statusCode,
    ).toBe(400);
  });

  it("returns an empty recent rail without a token when no playable media exists", async () => {
    await media("Not published", { playable: false });
    expect(await feed()).toMatchObject({
      source: "recent",
      fallbackReason: "empty",
      items: [],
      trackingToken: null,
    });
  });

  it("ranks by UTC-window counts then publication and ID and rechecks removal and playability", async () => {
    const sameTime = new Date(Date.now() - 60000);
    const mostPlayed = await media("Most played", { publishedAt: new Date(Date.now() - 120000) });
    const tied = [
      await media("Tie one", { publishedAt: sameTime }),
      await media("Tie two", { publishedAt: sameTime }),
    ]
      .sort()
      .reverse();
    const newestTie = await media("Newer tie");
    await rank(mostPlayed, 3);
    for (const id of [...tied, newestTie]) await rank(id);
    const ranked = await feed();
    expect(ranked).toMatchObject({ source: "trending", fallbackReason: null });
    expect(ranked.items.map(({ id }) => id)).toEqual([mostPlayed, newestTie, ...tied]);
    await handle.client`UPDATE media SET publication_status = 'UNPUBLISHED' WHERE id = ${mostPlayed}::uuid`;
    await handle.client`DELETE FROM media_assets WHERE media_id = ${newestTie}::uuid`;
    expect((await feed()).items.map(({ id }) => id)).toEqual(tied);
  });

  it("uses recent publications with a stale reason for published but unconsumed ranking events", async () => {
    const popular = await media("Popular older publication", {
      publishedAt: new Date(Date.now() - 60000),
    });
    const recent = await media("Newest publication");
    await rank(popular, 2);
    await handle.client`INSERT INTO outbox_events
      (aggregate_type, aggregate_id, event_type, payload, status, created_at)
      VALUES ('playback', ${popular}::uuid, 'playback.started', '{}', 'PUBLISHED', now() - interval '2 minutes')`;
    const response = await feed();
    expect(response).toMatchObject({ source: "recent", fallbackReason: "stale" });
    expect(response.items.map(({ id }) => id)).toEqual([recent, popular]);
    expect(jwt.decode(response.trackingToken ?? "")).toMatchObject({ source: "recent" });
  });

  it("uses one flag for feed and telemetry and continues enforcing boundary validation and authentication", async () => {
    const id = await media("Disabled feature");
    const token = createDiscoveryToken(secret, "recent", [id]);
    const response = await disabledApp.inject({ method: "GET", url: "/v1/discovery/trending" });
    expect(TrendingFeedResponseSchema.parse(response.json())).toMatchObject({
      source: "disabled",
      fallbackReason: "disabled",
      items: [],
      trackingToken: null,
    });
    const record = await disabledApp.inject({
      method: "POST",
      url: "/v1/discovery/events",
      payload: { eventId: randomUUID(), token, type: "impression" },
    });
    expect(record.statusCode).toBe(200);
    expect(record.json()).toEqual({ recorded: false });
    expect(
      (await disabledApp.inject({ method: "POST", url: "/v1/discovery/events", payload: {} }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await disabledApp.inject({
          method: "POST",
          url: `/v1/playback/sessions/${randomUUID()}/discovery-start`,
          payload: { eventId: randomUUID(), token },
        })
      ).statusCode,
    ).toBe(401);
    const confirmation = await disabledApp.inject({
      method: "POST",
      url: `/v1/playback/sessions/${randomUUID()}/discovery-start`,
      headers: { authorization: `Bearer ${userToken}` },
      payload: { eventId: randomUUID(), token },
    });
    expect(confirmation.statusCode).toBe(200);
    expect(confirmation.json()).toEqual({ recorded: false });
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
  });

  it("records one impression and selection per signed view and event even across repeated deliveries", async () => {
    const id = await media("Conversion sample");
    const rail = await feed();
    const payload = { eventId: randomUUID(), token: rail.trackingToken, type: "impression" };
    expect((await interaction(payload)).json()).toEqual({ recorded: true });
    expect((await interaction(payload)).json()).toEqual({ recorded: false });
    expect((await interaction({ ...payload, eventId: randomUUID() })).json()).toEqual({
      recorded: false,
    });
    const selection = {
      eventId: randomUUID(),
      token: rail.trackingToken,
      type: "selection",
      mediaId: id,
    };
    expect((await interaction(selection)).json()).toEqual({ recorded: true });
    expect((await interaction({ ...selection, eventId: randomUUID() })).json()).toEqual({
      recorded: false,
    });
    const rows = await handle.client`SELECT * FROM discovery_events`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).not.toHaveProperty("user_id");
    expect(rows[0]).not.toHaveProperty("token");
  });

  it("rejects malformed bodies and anonymous playback events without writing counters", async () => {
    const id = await media("Validation sample");
    const token = createDiscoveryToken(secret, "recent", [id]);
    for (const body of [
      {},
      { eventId: "bad", token, type: "impression" },
      { eventId: randomUUID(), token, type: "playback" },
      { eventId: randomUUID(), token, type: "selection" },
      { eventId: randomUUID(), token, type: "selection", mediaId: "bad" },
      { eventId: randomUUID(), token, type: "impression", mediaId: id },
      { eventId: randomUUID(), token, type: "impression", userId: randomUUID() },
      { eventId: randomUUID(), token: "x".repeat(4097), type: "impression" },
    ])
      expect((await interaction(body)).statusCode).toBe(400);
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
  });

  it("rejects forged, expired, auth-purpose and excessive-life tokens and does not treat rail tokens as credentials", async () => {
    const id = await media("Token sample");
    const token = createDiscoveryToken(secret, "recent", [id]);
    const key = createHmac("sha256", secret).update("streamflow.discovery.tracking.v1").digest();
    const payload = jwt.decode(token) as jwt.JwtPayload;
    const expired = jwt.sign(
      {
        ...payload,
        iat: Math.floor(Date.now() / 1000) - 7200,
        exp: Math.floor(Date.now() / 1000) - 3600,
      },
      key,
      { algorithm: "HS256", header: { alg: "HS256", typ: "streamflow-discovery+jwt" } },
    );
    const longLived = jwt.sign({ ...payload, exp: (payload.iat ?? 0) + 7200 }, key, {
      algorithm: "HS256",
      header: { alg: "HS256", typ: "streamflow-discovery+jwt" },
    });
    const wrongType = jwt.sign(payload, key, { algorithm: "HS256" });
    const extraClaim = jwt.sign({ ...payload, sub: randomUUID() }, key, {
      algorithm: "HS256",
      header: { alg: "HS256", typ: "streamflow-discovery+jwt" },
    });
    for (const badToken of [
      "not-a-token",
      `${token.slice(0, -8)}abcdefgh`,
      expired,
      longLived,
      wrongType,
      extraClaim,
      userToken,
    ]) {
      const response = await interaction({
        eventId: randomUUID(),
        token: badToken,
        type: "impression",
      });
      expect(response.statusCode).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/auth/me",
          headers: { authorization: `Bearer ${token}` },
        })
      ).statusCode,
    ).toBe(401);
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
  });

  it("rejects selections outside the signed rail and media removed after the impression", async () => {
    const id = await media("Rail item");
    const outside = await media("Outside item");
    const token = createDiscoveryToken(secret, "recent", [id]);
    expect(
      (await interaction({ eventId: randomUUID(), token, type: "selection", mediaId: outside }))
        .statusCode,
    ).toBe(400);
    await handle.client`UPDATE media SET deleted_at = now() WHERE id = ${id}::uuid`;
    expect(
      (await interaction({ eventId: randomUUID(), token, type: "selection", mediaId: id }))
        .statusCode,
    ).toBe(404);
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
  });

  it("confirms actual playback once for an owned visible session without emitting another ranking event", async () => {
    const id = await media("Real playback sample");
    const token = createDiscoveryToken(secret, "recent", [id]);
    const sessionId = await start(id);
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
    const eventId = randomUUID();
    const deliveries = await Promise.all([
      confirm(sessionId, token, userToken, eventId),
      confirm(sessionId, token, userToken, eventId),
    ]);
    expect(deliveries.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(
      deliveries.map((response) => response.json<{ recorded: boolean }>().recorded).sort(),
    ).toEqual([false, true]);
    expect((await confirm(sessionId, token, userToken, eventId)).json()).toEqual({
      recorded: false,
    });
    expect((await confirm(sessionId, token)).json()).toEqual({ recorded: false });
    expect(
      await handle.client`SELECT * FROM discovery_events WHERE event_type = 'playback'`,
    ).toHaveLength(1);
    expect(
      await handle.client`SELECT * FROM outbox_events WHERE event_type = 'playback.started'`,
    ).toHaveLength(1);
  });

  it("enforces authentication, ownership, membership, UUIDs and current availability for playback confirmation", async () => {
    const id = await media("Session media");
    const outside = await media("Other rail media");
    const token = createDiscoveryToken(secret, "recent", [id]);
    const sessionId = await start(id);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/playback/sessions/${sessionId}/discovery-start`,
          payload: { eventId: randomUUID(), token },
        })
      ).statusCode,
    ).toBe(401);
    expect((await confirm(sessionId, token, otherUserToken)).statusCode).toBe(404);
    expect((await confirm(randomUUID(), token)).statusCode).toBe(404);
    expect((await confirm("not-a-uuid", token)).statusCode).toBe(400);
    expect(
      (await confirm(sessionId, createDiscoveryToken(secret, "recent", [outside]))).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/v1/playback/sessions/${sessionId}/discovery-start`,
          headers: { authorization: `Bearer ${userToken}` },
          payload: { eventId: randomUUID(), token, userId: randomUUID() },
        })
      ).statusCode,
    ).toBe(400);
    await handle.client`DELETE FROM media_assets WHERE media_id = ${id}::uuid`;
    expect((await confirm(sessionId, token)).statusCode).toBe(404);
    expect(await handle.client`SELECT * FROM discovery_events`).toHaveLength(0);
  });

  it("exposes only aggregate fixed-window conversion metrics to administrators", async () => {
    const id = await media("Metrics sample");
    const token = createDiscoveryToken(secret, "recent", [id]);
    await interaction({ eventId: randomUUID(), token, type: "impression" });
    await interaction({ eventId: randomUUID(), token, type: "selection", mediaId: id });
    await confirm(await start(id), token);
    expect(
      (await app.inject({ method: "GET", url: "/v1/admin/discovery/metrics" })).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/admin/discovery/metrics",
          headers: { authorization: `Bearer ${userToken}` },
        })
      ).statusCode,
    ).toBe(403);
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/discovery/metrics",
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.statusCode).toBe(200);
    const metrics = DiscoveryMetricsResponseSchema.parse(response.json());
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(metrics.sources).toEqual([
      {
        source: "trending",
        impressions: 0,
        selections: 0,
        playbackStarts: 0,
        playbackStartsPerImpression: null,
      },
      {
        source: "recent",
        impressions: 1,
        selections: 1,
        playbackStarts: 1,
        playbackStartsPerImpression: 1,
      },
    ]);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/v1/admin/discovery/metrics?userId=anything",
          headers: { authorization: `Bearer ${adminToken}` },
        })
      ).statusCode,
    ).toBe(400);
    expect(response.body).not.toContain("sessionId");
    expect(response.body).not.toContain("viewId");
    expect(response.body).not.toContain("mediaId");
  });

  it("documents the bounded feed, strict public events, authenticated confirmation and admin metrics", async () => {
    const response = await app.inject({ method: "GET", url: "/docs-json" });
    expect(response.statusCode).toBe(200);
    const document = response.json<OpenAPIObject>();
    const rail = document.paths["/v1/discovery/trending"].get;
    expect(rail?.security ?? []).toEqual([]);
    expect(rail?.responses["200"]).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              source: { enum: ["trending", "recent", "disabled"] },
              items: { type: "array", maxItems: 10 },
              trackingToken: { type: "string", nullable: true, maxLength: 4096 },
            },
          },
        },
      },
    });
    const events = document.paths["/v1/discovery/events"].post;
    expect(events?.security ?? []).toEqual([]);
    expect(events?.responses).toHaveProperty("200");
    expect(events?.responses).not.toHaveProperty("201");
    expect(events?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            additionalProperties: false,
            properties: { type: { enum: ["impression", "selection"] } },
          },
        },
      },
    });
    expect(document.paths["/v1/playback/sessions/{id}/discovery-start"].post?.security).toEqual([
      { bearer: [] },
    ]);
    expect(document.paths["/v1/admin/discovery/metrics"].get?.security).toEqual([{ bearer: [] }]);
  });
});
