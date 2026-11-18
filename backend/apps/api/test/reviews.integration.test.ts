import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { mediaTable, usersTable } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { eq } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";

describe("administrator review decisions", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let app: NestFastifyApplication;
  let userId: string;
  let adminId: string;
  const secret = "super-secret-jwt-key-with-at-least-32-chars!!";

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    const users = await db.db
      .insert(usersTable)
      .values([
        { email: `${randomUUID()}@review.test`, passwordHash: "unused" },
        { email: `${randomUUID()}@review.test`, passwordHash: "unused", role: "ADMIN" },
      ])
      .returning();
    [userId, adminId] = users.map((user) => user.id);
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

  const auth = (id: string, role: "USER" | "ADMIN") => ({
    authorization: `Bearer ${jwt.sign({ sub: id, email: "review@test", role }, secret, { expiresIn: "1h" })}`,
  });

  async function createMedia(ownerId = userId, processingStatus: "READY" | "QUEUED" = "READY") {
    const id = randomUUID();
    const [media] = await db.db
      .insert(mediaTable)
      .values({
        id,
        type: "AUDIO",
        title: "For review",
        slug: `review-${id}`,
        ownerId,
        processingStatus,
        moderationStatus: "PENDING_REVIEW",
        processingRunId: randomUUID(),
      })
      .returning();
    return media;
  }

  it("requires ADMIN, requires rejection reason, and queues publication after approval", async () => {
    const item = await createMedia();
    const denied = await app.inject({
      method: "GET",
      url: "/v1/admin/reviews",
      headers: auth(userId, "USER"),
    });
    expect(denied.statusCode).toBe(403);
    const noReason = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${item.id}/reject`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(noReason.statusCode).toBe(400);
    const approved = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${item.id}/approve`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(approved.statusCode).toBe(201);
    expect(JSON.parse(approved.body).moderationStatus).toBe("APPROVED");
    expect(JSON.parse(approved.body).publicationStatus).toBe("PUBLISHING");
    const [state] =
      await db.client`SELECT decision, reason FROM media_reviews WHERE media_id = ${item.id}::uuid`;
    const [task] =
      await db.client`SELECT kind, status FROM media_tasks WHERE media_id = ${item.id}::uuid`;
    expect(state.decision).toBe("APPROVED");
    expect(task.kind).toBe("PUBLISH");
    expect(task.status).toBe("PENDING");
  });

  it("rejects an unprocessed item and serializes two competing decisions", async () => {
    const queued = await createMedia(userId, "QUEUED");
    const early = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${queued.id}/approve`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(early.statusCode).toBe(409);

    const item = await createMedia();
    const [approved, rejected] = await Promise.all([
      app.inject({
        method: "POST",
        url: `/v1/admin/reviews/${item.id}/approve`,
        headers: auth(adminId, "ADMIN"),
        payload: { expectedVersion: 1 },
      }),
      app.inject({
        method: "POST",
        url: `/v1/admin/reviews/${item.id}/reject`,
        headers: auth(adminId, "ADMIN"),
        payload: { expectedVersion: 1, reason: "Needs edits" },
      }),
    ]);
    expect([201, 409]).toContain(approved.statusCode);
    expect([201, 409]).toContain(rejected.statusCode);
    expect(
      [approved.statusCode, rejected.statusCode].filter((status) => status === 201),
    ).toHaveLength(1);
    const [counts] = await db.client`SELECT
      (SELECT count(*) FROM media_reviews WHERE media_id = ${item.id}::uuid)::int AS reviews,
      (SELECT count(*) FROM media_tasks WHERE media_id = ${item.id}::uuid AND kind = 'PUBLISH')::int AS tasks`;
    expect(counts.reviews).toBe(1);
    expect(counts.tasks).toBe(1);
  });

  it("allows an administrator to review their own media", async () => {
    const item = await createMedia(adminId);
    const response = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${item.id}/approve`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(response.statusCode).toBe(201);
  });

  it("retries a failed publication without creating a second approval decision", async () => {
    const item = await createMedia();
    const approved = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${item.id}/approve`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(approved.statusCode).toBe(201);
    await db.db
      .update(mediaTable)
      .set({ publicationStatus: "FAILED" })
      .where(eq(mediaTable.id, item.id));
    const retried = await app.inject({
      method: "POST",
      url: `/v1/admin/reviews/${item.id}/retry-publication`,
      headers: auth(adminId, "ADMIN"),
      payload: { expectedVersion: 1 },
    });
    expect(retried.statusCode).toBe(201);
    expect(JSON.parse(retried.body).publicationStatus).toBe("PUBLISHING");
    const [counts] = await db.client`SELECT
      (SELECT count(*) FROM media_reviews WHERE media_id = ${item.id}::uuid)::int AS reviews,
      (SELECT count(*) FROM media_tasks WHERE media_id = ${item.id}::uuid AND kind = 'PUBLISH')::int AS tasks`;
    expect(counts.reviews).toBe(1);
    expect(counts.tasks).toBe(2);
  });

  it("lists approved failed publications separately from pending reviews", async () => {
    const failed = await createMedia();
    const pending = await createMedia();
    await db.db
      .update(mediaTable)
      .set({ moderationStatus: "APPROVED", publicationStatus: "FAILED" })
      .where(eq(mediaTable.id, failed.id));

    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/reviews/failed-publications",
      headers: auth(adminId, "ADMIN"),
    });

    expect(response.statusCode).toBe(200);
    const items = JSON.parse(response.body).items as { id: string }[];
    expect(items.map((item) => item.id)).toContain(failed.id);
    expect(items.map((item) => item.id)).not.toContain(pending.id);
  });
});
