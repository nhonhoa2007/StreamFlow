import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { createTestBearer } from "./bearer-test-helper.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("KKPhim account library HTTP integration", () => {
  const secret = "kkphim-library-test-secret-long-enough";
  let testDb: TestDatabaseInstance;
  let redis: TestRedisInstance;
  let handle: DatabaseHandle;
  let app: NestFastifyApplication;
  let ownerId: string;
  let ownerToken: string;
  let otherId: string;
  let otherToken: string;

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
  }, 30000);

  beforeEach(async () => {
    ownerId = randomUUID();
    otherId = randomUUID();
    [ownerToken, otherToken] = await Promise.all([
      createTestBearer(handle.db, secret, {
        sub: ownerId,
        email: `${ownerId}@example.test`,
        role: "USER",
      }),
      createTestBearer(handle.db, secret, {
        sub: otherId,
        email: `${otherId}@example.test`,
        role: "USER",
      }),
    ]);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  async function save(movieId = "provider-movie-1", token = ownerToken) {
    return app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/movies/${encodeURIComponent(movieId)}`,
      headers: { authorization: `Bearer ${token}` },
      payload: {
        slug: "movie-one",
        title: "Provider movie one",
        posterUrl: "https://phimimg.com/movie-one.jpg",
      },
    });
  }

  async function library(token = ownerToken) {
    return app.inject({
      method: "GET",
      url: "/v1/library/kkphim/movies",
      headers: { authorization: `Bearer ${token}` },
    });
  }

  it("requires authentication for account-scoped routes", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/library/kkphim/movies" })).statusCode).toBe(
      401,
    );
    expect(
      (await app.inject({ method: "PUT", url: "/v1/library/kkphim/movies/movie-one" })).statusCode,
    ).toBe(401);
  });

  it("saves provider identities idempotently and never exposes another account's items", async () => {
    expect((await save()).statusCode).toBe(200);
    expect((await save()).statusCode).toBe(200);

    const owner = await library();
    expect(owner.statusCode).toBe(200);
    expect(owner.json().items).toHaveLength(1);
    expect(owner.json().items[0]).toMatchObject({
      provider: "kkphim",
      movieId: "provider-movie-1",
      slug: "movie-one",
      title: "Provider movie one",
      progress: null,
    });
    expect((await library(otherToken)).json().items).toEqual([]);
  });

  it("resumes the same episode slug independent of server or URL and rejects stale sessions", async () => {
    await save();
    const started = await app.inject({
      method: "POST",
      url: "/v1/library/kkphim/movies/provider-movie-1/playback",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { episodeKey: "episode-02", episodeName: "02" },
    });
    expect(started.statusCode).toBe(200);
    const firstSession = started.json().sessionId as string;
    expect(started.json().positionMs).toBe(0);

    const updated = await app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/playback-sessions/${firstSession}/progress`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sequence: 1, positionMs: 4250 },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({ status: "updated", positionMs: 4250, lastSequence: 1 });
    await save();

    const resumed = await app.inject({
      method: "POST",
      url: "/v1/library/kkphim/movies/provider-movie-1/playback",
      headers: { authorization: `Bearer ${ownerToken}` },
      // A different server and stream URL still identify this episode by its provider slug.
      payload: { episodeKey: "episode-02", episodeName: "Episode 2" },
    });
    expect(resumed.json().positionMs).toBe(4250);
    expect(resumed.json().sessionId).not.toBe(firstSession);

    const stale = await app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/playback-sessions/${firstSession}/progress`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sequence: 2, positionMs: 8000 },
    });
    expect(stale.statusCode).toBe(200);
    expect(stale.json()).toEqual({ status: "ignored", positionMs: 4250, lastSequence: 0 });

    const currentSession = resumed.json().sessionId as string;
    const newest = await app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/playback-sessions/${currentSession}/progress`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sequence: 2, positionMs: 6000 },
    });
    expect(newest.json()).toEqual({ status: "updated", positionMs: 6000, lastSequence: 2 });
    const outOfOrder = await app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/playback-sessions/${currentSession}/progress`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { sequence: 1, positionMs: 5000 },
    });
    expect(outOfOrder.json()).toEqual({ status: "ignored", positionMs: 6000, lastSequence: 2 });

    const listing = await library();
    expect(listing.json().items[0].progress).toMatchObject({
      episodeKey: "episode-02",
      positionMs: 6000,
      lastSequence: 2,
    });
  });

  it("isolates sessions and progress updates to the owning account", async () => {
    await save();
    const started = await app.inject({
      method: "POST",
      url: "/v1/library/kkphim/movies/provider-movie-1/playback",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { episodeKey: "episode-01", episodeName: "01" },
    });
    const sessionId = started.json().sessionId as string;
    const response = await app.inject({
      method: "PUT",
      url: `/v1/library/kkphim/playback-sessions/${sessionId}/progress`,
      headers: { authorization: `Bearer ${otherToken}` },
      payload: { sequence: 1, positionMs: 1000 },
    });
    expect(response.statusCode).toBe(404);
    expect((await library()).json().items[0].progress).toMatchObject({ positionMs: 0 });
  });

  it("deletes saved provider items idempotently and forbids progress for unsaved titles", async () => {
    await save();
    for (let i = 0; i < 2; i++) {
      const removed = await app.inject({
        method: "DELETE",
        url: "/v1/library/kkphim/movies/provider-movie-1",
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(removed.statusCode).toBe(200);
    }
    expect((await library()).json().items).toEqual([]);
    const start = await app.inject({
      method: "POST",
      url: "/v1/library/kkphim/movies/unknown/playback",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { episodeKey: "episode-01", episodeName: "01" },
    });
    expect(start.statusCode).toBe(404);
  });
});
