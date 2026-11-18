import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { mediaAssetsTable, mediaTable, transcodeJobsTable, usersTable } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";

describe("creator submissions API", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let app: NestFastifyApplication;
  let ownerId: string;
  let otherId: string;
  const secret = "super-secret-jwt-key-with-at-least-32-chars!!";

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    const users = await db.db
      .insert(usersTable)
      .values([
        { email: `${randomUUID()}@submission.test`, passwordHash: "unused" },
        { email: `${randomUUID()}@submission.test`, passwordHash: "unused" },
      ])
      .returning();
    ownerId = users[0].id;
    otherId = users[1].id;
    app = await buildApp(
      { NODE_ENV: "test", DATABASE_URL: testDb.databaseUrl, JWT_SECRET: secret },
      db,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await db?.close();
    await testDb?.cleanup();
  });

  const auth = (id: string) => ({
    authorization: `Bearer ${jwt.sign({ sub: id, email: "creator@test", role: "USER" }, secret, { expiresIn: "1h" })}`,
  });

  async function createMedia(overrides: Partial<typeof mediaTable.$inferInsert> = {}) {
    const id = randomUUID();
    const [row] = await db.db
      .insert(mediaTable)
      .values({
        id,
        type: "AUDIO",
        title: "Creator title",
        slug: `creator-${id}`,
        ownerId,
        processingStatus: "READY",
        moderationStatus: "PENDING_REVIEW",
        ...overrides,
      })
      .returning();
    return row;
  }

  it("lists and reads only the creator's submissions; metadata updates are versioned", async () => {
    const row = await createMedia({ moderationStatus: "DRAFT" });
    const own = await app.inject({ method: "GET", url: "/v1/me/media", headers: auth(ownerId) });
    expect(own.statusCode).toBe(200);
    expect(JSON.parse(own.body).items.some((item: { id: string }) => item.id === row.id)).toBe(
      true,
    );
    const guessed = await app.inject({
      method: "GET",
      url: `/v1/me/media/${row.id}`,
      headers: auth(otherId),
    });
    expect(guessed.statusCode).toBe(404);
    const updated = await app.inject({
      method: "PATCH",
      url: `/v1/me/media/${row.id}`,
      headers: auth(ownerId),
      payload: { expectedVersion: 1, title: "Updated title" },
    });
    expect(updated.statusCode).toBe(200);
    expect(JSON.parse(updated.body).version).toBe(2);
    const stale = await app.inject({
      method: "PATCH",
      url: `/v1/me/media/${row.id}`,
      headers: auth(ownerId),
      payload: { expectedVersion: 1, title: "Stale title" },
    });
    expect(stale.statusCode).toBe(409);
    const pending = await createMedia();
    const locked = await app.inject({
      method: "PATCH",
      url: `/v1/me/media/${pending.id}`,
      headers: auth(ownerId),
      payload: { expectedVersion: 1, title: "Locked after review" },
    });
    expect(locked.statusCode).toBe(409);
  });

  it("resubmits rejected metadata and adds a durable processing retry task for failed media", async () => {
    const rejected = await createMedia({
      moderationStatus: "REJECTED",
      rejectionReason: "Fix the credits",
    });
    const resubmitted = await app.inject({
      method: "POST",
      url: `/v1/me/media/${rejected.id}/resubmit`,
      headers: auth(ownerId),
      payload: { expectedVersion: 1 },
    });
    expect(resubmitted.statusCode).toBe(201);
    expect(JSON.parse(resubmitted.body).moderationStatus).toBe("PENDING_REVIEW");

    const runId = randomUUID();
    const failed = await createMedia({
      processingStatus: "FAILED",
      moderationStatus: "DRAFT",
      processingRunId: runId,
      version: 3,
    });
    const [source] = await db.db
      .insert(mediaAssetsTable)
      .values({
        mediaId: failed.id,
        kind: "SOURCE_AUDIO",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        etag: "stable-etag",
        objectKey: `originals/${failed.id}/source.mp3`,
        sizeBytes: 100n,
        mimeType: "audio/mpeg",
      })
      .returning();
    await db.db.insert(transcodeJobsTable).values({
      id: runId,
      mediaId: failed.id,
      sourceAssetId: source.id,
      mediaVersion: failed.version,
      status: "FAILED",
    });
    const edited = await app.inject({
      method: "PATCH",
      url: `/v1/me/media/${failed.id}`,
      headers: auth(ownerId),
      payload: { expectedVersion: 3, title: "Edited before retry" },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().version).toBe(4);
    const retried = await app.inject({
      method: "POST",
      url: `/v1/me/media/${failed.id}/retry-processing`,
      headers: auth(ownerId),
      payload: { expectedVersion: 4 },
    });
    expect(retried.statusCode).toBe(201);
    expect(JSON.parse(retried.body).processingStatus).toBe("QUEUED");
    const [task] =
      await db.client`SELECT kind, status, payload FROM media_tasks WHERE media_id = ${failed.id}::uuid ORDER BY created_at DESC LIMIT 1`;
    expect(task.kind).toBe("TRANSCODE");
    expect(task.status).toBe("PENDING");
    expect(task.payload.mediaVersion).toBe(4);
    const [job] =
      await db.client`SELECT media_version FROM transcode_jobs WHERE id = ${runId}::uuid`;
    expect(job.media_version).toBe(4);
  });

  it("tombstones media immediately and schedules cleanup for private and published prefixes", async () => {
    const runId = randomUUID();
    const media = await createMedia({
      status: "READY",
      moderationStatus: "APPROVED",
      publicationStatus: "PUBLISHED",
      processingRunId: runId,
    });
    await db.db.insert(mediaAssetsTable).values([
      {
        mediaId: media.id,
        kind: "SOURCE_AUDIO",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        etag: "source",
        objectKey: `originals/${media.id}/source.mp3`,
        sizeBytes: 100n,
        mimeType: "audio/mpeg",
      },
      {
        mediaId: media.id,
        kind: "HLS_PLAYLIST",
        storageScope: "PUBLIC",
        bucket: "public-test",
        processingRunId: runId,
        objectKey: `published/${media.id}/v1/${runId}/master.m3u8`,
        sizeBytes: 20n,
        mimeType: "application/vnd.apple.mpegurl",
      },
    ]);
    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/me/media/${media.id}`,
      headers: auth(ownerId),
      payload: { expectedVersion: 1 },
    });
    expect(deleted.statusCode).toBe(204);
    const [state] =
      await db.client`SELECT deleted_at, publication_status FROM media WHERE id = ${media.id}::uuid`;
    expect(state.deleted_at).not.toBeNull();
    expect(state.publication_status).toBe("REMOVING");
    const [task] =
      await db.client`SELECT id, payload FROM media_tasks WHERE media_id = ${media.id}::uuid AND kind = 'DELETE'`;
    expect(task.payload.privatePrefixes).toContain(`originals/${media.id}/`);
    expect(task.payload.publicPrefixes).toContain(`published/${media.id}/`);
    await db.client`UPDATE media_tasks SET status = 'FAILED', attempts = 5 WHERE id = ${task.id}::uuid`;
    const retry = () =>
      app.inject({
        method: "DELETE",
        url: `/v1/me/media/${media.id}`,
        headers: auth(ownerId),
        payload: { expectedVersion: 1 },
      });
    const retries = await Promise.all([retry(), retry()]);
    expect(retries.map((response) => response.statusCode)).toEqual([204, 204]);
    const tasks =
      await db.client`SELECT id, status, attempts FROM media_tasks WHERE media_id = ${media.id}::uuid AND kind = 'DELETE'`;
    expect([...tasks]).toEqual([{ id: task.id, status: "PENDING", attempts: 0 }]);
  });
});
