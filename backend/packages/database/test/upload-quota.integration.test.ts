import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { runMigrations } from "../src/migrate.js";
import { usersTable } from "../src/schema.js";
import {
  UploadQuotaExceededError,
  chargeUploadReservation,
  cleanupExpiredUploadSessions,
  releaseUploadReservation,
  reserveUploadQuota,
  terminateUploadSession,
} from "../src/upload-quota-repository.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

describe("transactional upload quotas", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let userId: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
  }, 30000);

  beforeEach(async () => {
    const [user] = await db.db
      .insert(usersTable)
      .values({ email: `quota-${randomUUID()}@example.test`, passwordHash: "unused" })
      .returning();
    userId = user.id;
  });

  afterAll(async () => {
    await db?.close();
    await testDb?.cleanup();
  });

  async function reserve(input: { size: number; now: Date; maxActive?: number; daily?: number }) {
    const sessionId = randomUUID();
    await db.client.begin(async (tx) => {
      await tx`
        INSERT INTO upload_sessions (id, user_id, object_key, filename, mime_type, expected_size, status, expires_at)
        VALUES (${sessionId}::uuid, ${userId}::uuid, ${`originals/${sessionId}/f/x.mp3`}, 'x.mp3', 'audio/mpeg', ${input.size}, 'UPLOADING', ${new Date(input.now.getTime() + 900_000).toISOString()})
      `;
      await reserveUploadQuota(tx, {
        userId,
        sessionId,
        expectedSize: input.size,
        mediaType: "AUDIO",
        now: input.now,
        maxUnfinished: input.maxActive ?? 3,
        maxDailyBytes: input.daily ?? 1000,
      });
    });
    return sessionId;
  }

  it("serializes concurrent reservations so active uploads cannot exceed the limit", async () => {
    const now = new Date("2026-11-02T12:00:00.000Z");
    const outcomes = await Promise.allSettled(
      Array.from({ length: 4 }, () => reserve({ size: 10, now, maxActive: 3 })),
    );
    expect(outcomes.filter((item) => item.status === "fulfilled")).toHaveLength(3);
    const rejected = outcomes.find((item) => item.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(UploadQuotaExceededError);
  });

  it("charges a completed upload once and releases failed reservations from their original UTC day", async () => {
    const sessionId = await reserve({
      size: 60,
      now: new Date("2026-11-02T23:59:59.000Z"),
      daily: 100,
    });
    await db.client.begin((tx) =>
      chargeUploadReservation(tx, sessionId, new Date("2026-11-03T00:00:01.000Z")),
    );
    await db.client.begin((tx) => chargeUploadReservation(tx, sessionId));
    const [charged] = await db.client`
      SELECT reserved_bytes, charged_bytes FROM upload_quota
      WHERE user_id = ${userId}::uuid AND day = '2026-11-02'
    `;
    expect(Number(charged.reserved_bytes)).toBe(0);
    expect(Number(charged.charged_bytes)).toBe(60);

    const failedId = await reserve({
      size: 40,
      now: new Date("2026-11-02T23:59:59.000Z"),
      daily: 100,
    });
    await db.client.begin((tx) =>
      releaseUploadReservation(tx, failedId, "test failed", new Date("2026-11-03T00:00:01.000Z")),
    );
    const [released] = await db.client`
      SELECT reserved_bytes, charged_bytes FROM upload_quota
      WHERE user_id = ${userId}::uuid AND day = '2026-11-02'
    `;
    expect(Number(released.reserved_bytes)).toBe(0);
    expect(Number(released.charged_bytes)).toBe(60);
  });

  it("rejects a daily byte limit before recording a reservation", async () => {
    const now = new Date("2026-11-04T12:00:00.000Z");
    await reserve({ size: 80, now, daily: 100 });
    await expect(reserve({ size: 30, now, daily: 100 })).rejects.toBeInstanceOf(
      UploadQuotaExceededError,
    );
  });

  it("recovers cleanup for previously failed and expired sessions without duplicating tasks", async () => {
    for (const status of ["FAILED", "EXPIRED"]) {
      const sessionId = await reserve({ size: 10, now: new Date(), maxActive: 10 });
      await db.client`UPDATE upload_sessions SET status = ${status} WHERE id = ${sessionId}::uuid`;
      await cleanupExpiredUploadSessions(db);
      await cleanupExpiredUploadSessions(db);
      const tasks = await db.client`
        SELECT payload, available_at FROM media_tasks WHERE kind = 'DELETE'
          AND payload->>'uploadSessionId' = ${sessionId}
      `;
      expect(tasks).toHaveLength(1);
      expect(new Date(tasks[0].available_at).getTime()).toBeGreaterThan(Date.now());
    }
  });

  it("revives exhausted cleanup tasks after a storage outage without duplicating them", async () => {
    const sessionId = await reserve({ size: 10, now: new Date() });
    await db.client.begin((tx) => terminateUploadSession(tx, sessionId, "FAILED"));
    const [task] =
      await db.client`SELECT id FROM media_tasks WHERE payload->>'uploadSessionId' = ${sessionId}`;
    await db.client`UPDATE media_tasks SET status = 'FAILED', attempts = 5, last_error = 'Storage unavailable' WHERE id = ${task.id}::uuid`;
    await cleanupExpiredUploadSessions(db);
    const tasks =
      await db.client`SELECT id, status, attempts FROM media_tasks WHERE payload->>'uploadSessionId' = ${sessionId}`;
    expect(tasks).toEqual([{ id: task.id, status: "PENDING", attempts: 0 }]);
    await db.client`UPDATE media_tasks SET status = 'DONE' WHERE id = ${task.id}::uuid`;
    await cleanupExpiredUploadSessions(db);
    const [done] = await db.client`SELECT status FROM media_tasks WHERE id = ${task.id}::uuid`;
    expect(done.status).toBe("DONE");
  });

  it("does not release charged quota or queue deletion when completion wins the race", async () => {
    const sessionId = await reserve({ size: 10, now: new Date() });
    await db.client.begin(async (tx) => {
      await chargeUploadReservation(tx, sessionId);
      await tx`UPDATE upload_sessions SET status = 'UPLOADED' WHERE id = ${sessionId}::uuid`;
    });
    for (const status of ["FAILED", "EXPIRED"] as const) {
      expect(
        await db.client.begin((tx) => terminateUploadSession(tx, sessionId, status)),
      ).toBeNull();
    }
    const tasks =
      await db.client`SELECT id FROM media_tasks WHERE payload->>'uploadSessionId' = ${sessionId}`;
    expect(tasks).toHaveLength(0);
    const [reservation] =
      await db.client`SELECT status FROM upload_quota_reservations WHERE session_id = ${sessionId}::uuid`;
    expect(reservation.status).toBe("CHARGED");
  });

  it("expires abandoned upload sessions and releases their unfinished quota", async () => {
    const sessionId = await reserve({
      size: 60,
      now: new Date("2026-11-02T12:00:00.000Z"),
      maxActive: 1,
      daily: 100,
    });
    await db.client`UPDATE upload_sessions SET expires_at = now() - interval '1 minute' WHERE id = ${sessionId}::uuid`;

    const expired = await cleanupExpiredUploadSessions(db);

    expect(expired).toBeGreaterThanOrEqual(1);
    const [session] =
      await db.client`SELECT status FROM upload_sessions WHERE id = ${sessionId}::uuid`;
    const [reservation] =
      await db.client`SELECT status FROM upload_quota_reservations WHERE session_id = ${sessionId}::uuid`;
    const [quota] =
      await db.client`SELECT reserved_bytes FROM upload_quota WHERE user_id = ${userId}::uuid AND day = '2026-11-02'`;
    expect(session.status).toBe("EXPIRED");
    expect(reservation.status).toBe("RELEASED");
    expect(Number(quota.reserved_bytes)).toBe(0);
    await cleanupExpiredUploadSessions(db);
    const tasks = await db.client`
      SELECT payload FROM media_tasks WHERE kind = 'DELETE'
        AND payload->>'uploadSessionId' = ${sessionId}
    `;
    expect(tasks).toHaveLength(1);
    expect(tasks[0].payload).toEqual({
      kind: "DELETE",
      uploadSessionId: sessionId,
      privatePrefixes: [],
      publicPrefixes: [],
    });
    await expect(
      reserve({ size: 10, now: new Date("2026-11-02T12:01:00.000Z"), maxActive: 1, daily: 100 }),
    ).resolves.toBeDefined();
  });
});
