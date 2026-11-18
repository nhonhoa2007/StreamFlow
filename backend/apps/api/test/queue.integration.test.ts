import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  mediaAssetsTable,
  mediaTable,
  runMigrations,
  transcodeJobsTable,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

import { createTestBearer } from "./bearer-test-helper.js";

describe("Durable Media Queue & Admin Endpoints Integration Tests", () => {
  let testDb: TestDatabaseInstance;
  let testRedis: TestRedisInstance;
  let dbHandle: DatabaseHandle;
  let app: NestFastifyApplication;

  const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";
  let adminToken: string;
  let mediaId: string;
  let sourceAssetId: string;
  let jobId: string;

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

    adminToken = await createTestBearer(dbHandle.db, jwtSecret, {
      sub: "22222222-2222-2222-2222-222222222222",
      email: "admin@test.com",
      role: "ADMIN",
    });

    // Seed test media item in DRAFT state
    const [media] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Test Queue Video",
        slug: "test-queue-video",
        status: "DRAFT",
        processingStatus: "FAILED",
      })
      .returning();
    mediaId = media.id;

    // Seed source asset
    const [asset] = await dbHandle.db
      .insert(mediaAssetsTable)
      .values({
        mediaId,
        kind: "SOURCE_VIDEO",
        objectKey: "uploads/test-video.mp4",
        storageScope: "PRIVATE",
        bucket: "stream-flow-private",
        etag: "source-etag",
        sizeBytes: 10485760n,
        mimeType: "video/mp4",
      })
      .returning();
    sourceAssetId = asset.id;
  }, 20000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (dbHandle) {
      await dbHandle.close();
    }
    if (testRedis) {
      await testRedis.cleanup();
    }
    if (testDb) {
      await testDb.cleanup();
    }
  });

  it("POST /v1/admin/media/:id/transcode enqueues private-source processing", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/v1/admin/media/${mediaId}/transcode`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.jobId).toMatch(/^[0-9a-f-]{36}$/i);
    jobId = body.jobId;
    expect(body.status).toBe("QUEUED");

    // Check database has exactly 1 job record
    const jobs = await dbHandle.db
      .select()
      .from(transcodeJobsTable)
      .where(eq(transcodeJobsTable.mediaId, mediaId));
    expect(jobs.length).toBe(1);
    expect(jobs[0].status).toBe("QUEUED");
  });

  it("POST /v1/admin/media/:id/transcode is idempotent under duplicate enqueues", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/v1/admin/media/${mediaId}/transcode`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.jobId).toBe(jobId);

    // Verify DB still only has 1 record (no duplicate inserted)
    const jobs = await dbHandle.db
      .select()
      .from(transcodeJobsTable)
      .where(eq(transcodeJobsTable.mediaId, mediaId));
    expect(jobs.length).toBe(1);
  });

  it("handles 10 concurrent duplicate enqueues without unique constraint 500 error", async () => {
    // Seed new media and asset
    const [concurrentMedia] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Concurrent Race Media",
        slug: `concurrent-race-${Date.now()}`,
        status: "DRAFT",
        processingStatus: "FAILED",
      })
      .returning();

    const [concurrentAsset] = await dbHandle.db
      .insert(mediaAssetsTable)
      .values({
        mediaId: concurrentMedia.id,
        kind: "SOURCE_VIDEO",
        objectKey: "uploads/race.mp4",
        storageScope: "PRIVATE",
        bucket: "stream-flow-private",
        etag: "race-source-etag",
        sizeBytes: 1000n,
        mimeType: "video/mp4",
      })
      .returning();

    // Fire 10 concurrent enqueues
    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        app.inject({
          method: "POST",
          url: `/v1/admin/media/${concurrentMedia.id}/transcode`,
          headers: {
            authorization: `Bearer ${adminToken}`,
          },
        }),
      ),
    );

    // Assert ALL 10 responses return 202 Accepted, zero 500 errors
    const ids: string[] = [];
    for (const res of responses) {
      expect(res.statusCode).toBe(202);
      const b = JSON.parse(res.body);
      ids.push(b.jobId);
    }
    expect(new Set(ids).size).toBe(1);

    // Assert exactly 1 DB record exists
    const jobs = await dbHandle.db
      .select()
      .from(transcodeJobsTable)
      .where(eq(transcodeJobsTable.mediaId, concurrentMedia.id));
    expect(jobs.length).toBe(1);
  });

  it("GET /v1/admin/transcode-jobs/:id returns status and attempts", async () => {
    const expectedJobId = jobId;

    const res = await app.inject({
      method: "GET",
      url: `/v1/admin/transcode-jobs/${encodeURIComponent(expectedJobId)}`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.jobId).toBe(expectedJobId);
    expect(body.status).toBe("QUEUED");
    expect(body.progressPercent).toBe(0);
    expect(body.attempts).toBe(0);
  });

  it("GET /v1/admin/media/:id/transcode-jobs returns array of jobs for media item", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/v1/admin/media/${mediaId}/transcode-jobs`,
      headers: {
        authorization: `Bearer ${adminToken}`,
      },
    });

    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(1);
    expect(body[0].jobId).toBe(jobId);
  });
});
