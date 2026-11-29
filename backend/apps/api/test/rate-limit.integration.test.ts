import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("API source-address rate limiting", () => {
  let app: NestFastifyApplication;
  let database: TestDatabaseInstance;
  let handle: DatabaseHandle;
  let redis: TestRedisInstance;

  beforeAll(async () => {
    database = await startTestDatabase();
    await runMigrations(database.databaseUrl);
    handle = createDatabase(database.databaseUrl);
    redis = await startTestRedis();
    app = await buildApp(
      {
        NODE_ENV: "test",
        DATABASE_URL: database.databaseUrl,
        JWT_SECRET: "isolated-rate-limit-test-secret-at-least-32-characters",
        REDIS_URL: redis.redisUrl,
        API_RATE_LIMIT_MAX: 2,
      },
      handle,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 60000);

  afterAll(async () => {
    if (app) await app.close();
    if (handle) await handle.close();
    if (redis) await redis.cleanup();
    if (database) await database.cleanup();
  });

  it("returns 429 with Retry-After and ignores spoofed forwarding headers", async () => {
    for (let index = 0; index < 2; index += 1) {
      const response = await app.inject({
        method: "GET",
        url: "/health/live",
        remoteAddress: "192.0.2.10",
      });
      expect(response.statusCode).toBe(200);
    }
    const blocked = await app.inject({
      method: "GET",
      url: "/health/live",
      remoteAddress: "192.0.2.10",
      headers: { "x-forwarded-for": "198.51.100.20", "x-real-ip": "198.51.100.21" },
    });
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

    const otherClient = await app.inject({
      method: "GET",
      url: "/health/live",
      remoteAddress: "192.0.2.11",
      headers: { "x-forwarded-for": "192.0.2.10" },
    });
    expect(otherClient.statusCode).toBe(200);
  });
});
