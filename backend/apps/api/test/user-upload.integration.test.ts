import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  mediaAssetsTable,
  mediaTable,
  mediaTasksTable,
  runMigrations,
  transcodeJobsTable,
  uploadQuotaReservationsTable,
  uploadSessionsTable,
  usersTable,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { eq } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.module.js";
import type { StorageService } from "../src/storage/storage.service.js";
import { UploadService } from "../src/upload/upload.service.js";

const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";
const validPayload = {
  filename: "my-track.mp3",
  expectedSize: 1024,
  mimeType: "audio/mpeg",
  type: "AUDIO",
  title: "My Track",
  description: "Uploaded by a user",
};

describe("owner scoped user uploads", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let app: NestFastifyApplication;
  let storage: StorageService;
  let ownerId: string;
  let otherId: string;
  let ownerToken: string;
  let otherToken: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    const users = await db.db
      .insert(usersTable)
      .values([
        { email: "creator@example.test", passwordHash: "unused" },
        { email: "other-creator@example.test", passwordHash: "unused" },
      ])
      .returning();
    ownerId = users[0].id;
    otherId = users[1].id;
    ownerToken = jwt.sign({ sub: ownerId, email: users[0].email, role: "USER" }, jwtSecret, {
      expiresIn: "1h",
    });
    otherToken = jwt.sign({ sub: otherId, email: users[1].email, role: "USER" }, jwtSecret, {
      expiresIn: "1h",
    });
    app = await buildApp(
      { NODE_ENV: "test", DATABASE_URL: testDb.databaseUrl, JWT_SECRET: jwtSecret },
      db,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    storage = (app.get(UploadService) as unknown as { storageService: StorageService })
      .storageService;
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await db?.close();
    await testDb?.cleanup();
  });

  it("lets a USER initialize, complete, and retry completion without duplicate jobs", async () => {
    const init = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: validPayload,
    });
    expect(init.statusCode).toBe(201);
    const upload = JSON.parse(init.body) as {
      uploadId: string;
      mediaId: string;
      objectKey: string;
      presignedUrl: string;
    };
    expect(upload.objectKey).toMatch(/^originals\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/my-track\.mp3$/);
    expect(upload.presignedUrl).toContain("streamflow-media-dev-private");

    const [media] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, upload.mediaId));
    expect(media.ownerId).toBe(ownerId);
    expect(media.processingStatus).toBe("AWAITING_UPLOAD");
    expect(media.moderationStatus).toBe("DRAFT");
    expect(media.publicationStatus).toBe("UNPUBLISHED");

    const verify = vi
      .spyOn(storage, "verifyObjectExists")
      .mockRejectedValueOnce(new Error("Object storage temporarily unavailable"))
      .mockResolvedValue({
        exists: true,
        sizeBytes: validPayload.expectedSize,
        mimeType: "audio/mpeg",
        etag: "upload-etag-1",
      });
    const unavailable = await app.inject({
      method: "POST",
      url: `/v1/uploads/${upload.uploadId}/complete`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(unavailable.statusCode).toBe(503);
    const complete = await app.inject({
      method: "POST",
      url: `/v1/uploads/${upload.uploadId}/complete`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(complete.statusCode, complete.body).toBe(200);
    const result = JSON.parse(complete.body);
    expect(result.status).toBe("UPLOADED");
    expect(result.processingStatus).toBe("QUEUED");
    expect(result.processingRunId).toBeDefined();

    const retry = await app.inject({
      method: "POST",
      url: `/v1/uploads/${upload.uploadId}/complete`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(JSON.parse(retry.body).status).toBe("ALREADY_COMPLETED");
    expect(verify).toHaveBeenCalledTimes(2);
    expect(
      await db.db
        .select()
        .from(mediaAssetsTable)
        .where(eq(mediaAssetsTable.mediaId, upload.mediaId)),
    ).toHaveLength(1);
    expect(
      await db.db
        .select()
        .from(transcodeJobsTable)
        .where(eq(transcodeJobsTable.mediaId, upload.mediaId)),
    ).toHaveLength(1);
    expect(
      await db.db.select().from(mediaTasksTable).where(eq(mediaTasksTable.mediaId, upload.mediaId)),
    ).toHaveLength(1);
    const [reservation] = await db.db
      .select()
      .from(uploadQuotaReservationsTable)
      .where(eq(uploadQuotaReservationsTable.sessionId, upload.uploadId));
    expect(reservation.status).toBe("CHARGED");
    const session = await app.inject({
      method: "GET",
      url: `/v1/uploads/${upload.uploadId}`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(JSON.parse(session.body).status).toBe("UPLOADED");
  });

  it("returns 404 for another user's upload through both route families", async () => {
    const init = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { ...validPayload, title: "Private Upload" },
    });
    const upload = JSON.parse(init.body);
    for (const prefix of ["/v1/uploads", "/v1/admin/uploads"]) {
      const get = await app.inject({
        method: "GET",
        url: `${prefix}/${upload.uploadId}`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(get.statusCode).toBe(404);
      const complete = await app.inject({
        method: "POST",
        url: `${prefix}/${upload.uploadId}/complete`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(complete.statusCode).toBe(404);
    }
  });

  it("requires authentication and rejects oversized or mismatched declarations", async () => {
    const unauthenticated = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      payload: validPayload,
    });
    expect(unauthenticated.statusCode).toBe(401);
    const tooLarge = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { ...validPayload, expectedSize: 104_857_601 },
    });
    expect(tooLarge.statusCode).toBe(400);
    const wrongType = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { ...validPayload, mimeType: "video/mp4" },
    });
    expect(wrongType.statusCode).toBe(400);
  });

  it.each([
    { sizeBytes: 1, mimeType: "audio/mpeg" },
    { sizeBytes: 1024, mimeType: "video/mp4" },
  ])("queues cleanup when uploaded metadata is invalid: %j", async (metadata) => {
    const init = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: validPayload,
    });
    expect(init.statusCode).toBe(201);
    const upload = JSON.parse(init.body);
    vi.spyOn(storage, "verifyObjectExists").mockResolvedValue({
      exists: true,
      etag: "bad",
      ...metadata,
    });
    const response = await app.inject({
      method: "POST",
      url: `/v1/uploads/${upload.uploadId}/complete`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(response.statusCode).toBe(400);
    const [session] = await db.db
      .select()
      .from(uploadSessionsTable)
      .where(eq(uploadSessionsTable.id, upload.uploadId));
    expect(session.status).toBe("FAILED");
    const tasks =
      await db.client`SELECT payload, available_at FROM media_tasks WHERE payload->>'uploadSessionId' = ${upload.uploadId}`;
    expect(tasks).toHaveLength(1);
    expect(tasks[0].payload).toEqual({
      kind: "DELETE",
      uploadSessionId: upload.uploadId,
      privatePrefixes: [],
      publicPrefixes: [],
    });
    expect(new Date(tasks[0].available_at).getTime()).toBeGreaterThanOrEqual(
      session.expiresAt.getTime(),
    );
  });

  it("queues cleanup once when completion discovers an expired upload", async () => {
    const init = await app.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: validPayload,
    });
    expect(init.statusCode).toBe(201);
    const upload = JSON.parse(init.body);
    await db.client`UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE id = ${upload.uploadId}::uuid`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: `/v1/uploads/${upload.uploadId}/complete`,
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(response.statusCode).toBe(410);
    }
    const tasks =
      await db.client`SELECT payload FROM media_tasks WHERE payload->>'uploadSessionId' = ${upload.uploadId}`;
    expect(tasks).toHaveLength(1);
  });

  it("does not create more than three concurrent upload reservations", async () => {
    const [quotaUser] = await db.db
      .insert(usersTable)
      .values({ email: "quota-api@example.test", passwordHash: "unused" })
      .returning();
    const quotaToken = jwt.sign(
      { sub: quotaUser.id, email: quotaUser.email, role: "USER" },
      jwtSecret,
      { expiresIn: "1h" },
    );
    const payload = { ...validPayload, expectedSize: 10, title: "Quota Upload" };
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        app.inject({
          method: "POST",
          url: "/v1/uploads/init",
          headers: { authorization: `Bearer ${quotaToken}` },
          payload,
        }),
      ),
    );
    expect(results.filter((response) => response.statusCode === 201)).toHaveLength(3);
    expect(results.filter((response) => response.statusCode === 400)).toHaveLength(1);
  });
});
