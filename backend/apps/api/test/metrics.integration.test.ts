import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

describe("Prometheus Metrics Integration Tests", () => {
  let testDb: TestDatabaseInstance;
  let testRedis: TestRedisInstance;
  let dbHandle: DatabaseHandle;
  let app: NestFastifyApplication;

  const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    dbHandle = createDatabase(testDb.databaseUrl);
    testRedis = await startTestRedis();

    app = await buildApp(
      {
        NODE_ENV: "test",
        PORT: 3000,
        DATABASE_URL: testDb.databaseUrl,
        JWT_SECRET: jwtSecret,
        REDIS_URL: testRedis.redisUrl,
      },
      dbHandle,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 20000);

  afterAll(async () => {
    if (app) await app.close();
    if (dbHandle) await dbHandle.close();
    if (testRedis) await testRedis.cleanup();
    if (testDb) await testDb.cleanup();
  });

  it("records final HTTP statuses and groups traffic by route template", async () => {
    await app.inject({ method: "GET", url: "/health/live" });
    await app.inject({ method: "GET", url: "/v1/media" });
    await app.inject({ method: "GET", url: "/v1/media/11111111-1111-1111-1111-111111111111" });
    await app.inject({ method: "GET", url: "/v1/media/22222222-2222-2222-2222-222222222222" });
    await app.inject({ method: "GET", url: "/v1/auth/me" });
    await app.inject({ method: "GET", url: "/non-existent-route-for-metrics" });
    await app.inject({ method: "GET", url: "/another-non-existent-route" });

    await app.inject({ method: "GET", url: "/metrics" });
    const res = await app.inject({ method: "GET", url: "/metrics" });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/plain");

    const body = res.body;
    expect(body).toContain("# HELP http_requests_total");
    expect(body).toContain("# TYPE http_requests_total counter");
    expect(body).toContain('http_requests_total{method="GET",route="/health/live",status="200"} 1');
    expect(body).toContain(
      'http_requests_total{method="GET",route="/v1/media/:id",status="404"} 2',
    );
    expect(body).toContain('http_requests_total{method="GET",route="/v1/auth/me",status="401"} 1');
    expect(body).toContain('http_requests_total{method="GET",route="unmatched",status="404"} 2');
    expect(body).not.toContain("11111111-1111-1111-1111-111111111111");
    expect(body).not.toContain('route="/metrics"');

    expect(body).toContain("# HELP http_request_duration_seconds");
    expect(body).toContain("# TYPE http_request_duration_seconds histogram");
    expect(body).toContain('le="+Inf"');
    expect(body).toContain("http_request_duration_seconds_sum");
    expect(body).toContain("http_request_duration_seconds_count");

    expect(body).toMatch(/postgres_client_sessions\{state="active"\} [1-9]\d*/);
    expect(body).toMatch(/postgres_client_sessions\{state="idle"\} \d+/);
    expect(body).toMatch(/postgres_max_connections [1-9]\d*/);
  });

  it("reports counts and age from the current media task and outbox tables", async () => {
    await dbHandle.client`
      INSERT INTO media_tasks (kind, status, payload, created_at) VALUES
        ('TRANSCODE', 'PENDING', '{}', now() - interval '120 seconds'),
        ('TRANSCODE', 'CLAIMED', '{}', now() - interval '60 seconds'),
        ('TRANSCODE', 'DONE', '{}', now() - interval '10 minutes')
    `;
    await dbHandle.client`
      INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, status, payload, created_at) VALUES
        ('playback', gen_random_uuid(), 'playback.started', 'PENDING', '{}', now() - interval '120 seconds'),
        ('playback', gen_random_uuid(), 'playback.started', 'PROCESSING', '{}', now() - interval '60 seconds'),
        ('playback', gen_random_uuid(), 'playback.started', 'PUBLISHED', '{}', now() - interval '10 minutes')
    `;

    const { body } = await app.inject({ method: "GET", url: "/metrics" });
    for (const [metric, statuses] of [
      ["media_tasks", ["pending", "claimed"]],
      ["outbox_events", ["pending", "processing"]],
    ] as const) {
      for (const [index, status] of statuses.entries()) {
        const labels = `{status="${status}"}`;
        expect(body).toContain(`${metric}_count${labels} 1\n`);
        const ageLine = body
          .split("\n")
          .find((line) => line.startsWith(`${metric}_oldest_age_seconds${labels}`));
        const age = Number(ageLine?.split(" ").at(-1));
        const minimumAge = index === 0 ? 120 : 60;
        expect(age).toBeGreaterThanOrEqual(minimumAge);
        expect(age).toBeLessThan(minimumAge + 10);
      }
    }
    expect(body).toContain('metrics_collection_success{collector="postgres"} 1');
    expect(body).toContain('metrics_collection_success{collector="media_tasks"} 1');
    expect(body).toContain('metrics_collection_success{collector="outbox"} 1');
  });
});
