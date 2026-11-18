import { randomUUID } from "node:crypto";
import {
  type DatabaseHandle,
  claimMediaTasks,
  createDatabase,
  insertMediaTask,
  mediaAssetsTable,
  mediaTable,
  runMigrations,
  usersTable,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import type { ObjectStore } from "@streamflow/storage";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanupMediaTask } from "../src/cleanup-worker.js";

describe("media cleanup tasks", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let uploadOwnerId: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
  }, 30_000);

  beforeEach(async () => {
    await db.client`DELETE FROM media_tasks`;
    const [owner] = await db.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@upload-cleanup.test`, passwordHash: "unused" })
      .returning();
    uploadOwnerId = owner.id;
  });

  afterAll(async () => {
    await db?.close();
    await testDb?.cleanup();
  });

  async function claimReconciliation(taskId: string) {
    const [pending] = await db.client`
      SELECT status, payload, available_at > now() + interval '30 seconds' AS delayed
      FROM media_tasks WHERE id = ${taskId}::uuid
    `;
    expect(pending).toMatchObject({
      status: "PENDING",
      delayed: true,
      payload: { reconcile: true },
    });
    await db.client`UPDATE media_tasks SET available_at = now() WHERE id = ${taskId}::uuid`;
    const [task] = await claimMediaTasks(db, { limit: 1, workerId: "reconcile", leaseMs: 300_000 });
    return task;
  }

  it.each([false, true])(
    "reconciles managed objects and preserves legacy inventory (legacy=%s)",
    async (hasLegacy) => {
      const [owner] = await db.db
        .insert(usersTable)
        .values({ email: `${randomUUID()}@cleanup.test`, passwordHash: "unused" })
        .returning();
      const mediaId = randomUUID();
      const runId = randomUUID();
      await db.db
        .insert(mediaTable)
        .values({
          id: mediaId,
          type: "VIDEO",
          title: "Removed video",
          slug: `removed-${mediaId}`,
          ownerId: owner.id,
          deletedAt: new Date(),
          publicationStatus: "REMOVING",
          processingRunId: runId,
        })
        .returning();
      await db.db.insert(mediaAssetsTable).values({
        mediaId,
        kind: "HLS_PLAYLIST",
        storageScope: "PUBLIC",
        bucket: "public-test",
        processingRunId: runId,
        objectKey: `published/${mediaId}/v1/${runId}/master.m3u8`,
        sizeBytes: 20n,
        mimeType: "application/vnd.apple.mpegurl",
      });
      if (hasLegacy) {
        await db.db.insert(mediaAssetsTable).values({
          mediaId,
          kind: "HLS_PLAYLIST",
          storageScope: "PUBLIC",
          objectKey: `hls/${mediaId}/master.m3u8`,
          sizeBytes: 10n,
          mimeType: "application/vnd.apple.mpegurl",
        });
      }
      const taskId = await db.client.begin((tx) =>
        insertMediaTask(tx, {
          kind: "DELETE",
          mediaId,
          runId,
          privatePrefixes: [`originals/${mediaId}/`, `processed/${mediaId}/${runId}/`],
          publicPrefixes: [`published/${mediaId}/`],
        }),
      );
      const [task] = await claimMediaTasks(db, {
        limit: 1,
        workerId: "cleanup-test",
        leaseMs: 300_000,
      });
      const removed: Array<{ scope: string; prefix: string }> = [];
      const purges: string[][] = [];
      const store: ObjectStore = {
        async presignUpload() {
          throw new Error("unused");
        },
        async head() {
          return null;
        },
        async downloadSource() {
          throw new Error("unused");
        },
        async uploadDerivative() {
          throw new Error("unused");
        },
        async copyDerivative() {
          throw new Error("unused");
        },
        async readDerivative() {
          throw new Error("unused");
        },
        async deleteKeys() {},
        async deletePrefix(scope, prefix) {
          removed.push({ scope, prefix });
        },
      };
      const purgePublicKeys = async (prefixes: string[]) => {
        purges.push(prefixes);
      };
      expect(await cleanupMediaTask({ task, dbHandle: db, store, purgePublicKeys })).toEqual({
        deferred: true,
      });
      const reconciliation = await claimReconciliation(taskId);
      await cleanupMediaTask({ task: reconciliation, dbHandle: db, store, purgePublicKeys });
      const pass = [
        { scope: "PRIVATE", prefix: `originals/${mediaId}/` },
        { scope: "PRIVATE", prefix: `processed/${mediaId}/${runId}/` },
        { scope: "PUBLIC", prefix: `published/${mediaId}/` },
      ];
      expect(removed).toEqual([...pass, ...pass]);
      expect(purges).toEqual([[`published/${mediaId}/`], [`published/${mediaId}/`]]);
      const [updated] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, mediaId));
      expect(updated.publicationStatus).toBe(hasLegacy ? "REMOVING" : "REMOVED");
      const assets = await db.db
        .select()
        .from(mediaAssetsTable)
        .where(eq(mediaAssetsTable.mediaId, mediaId));
      expect(assets.map(({ objectKey }) => objectKey)).toEqual(
        hasLegacy ? [`hls/${mediaId}/master.m3u8`] : [],
      );
      const [done] = await db.client`SELECT status FROM media_tasks WHERE id = ${taskId}::uuid`;
      expect(done.status).toBe("DONE");
    },
  );

  it("deletes only an expired upload object and can retry a storage failure", async () => {
    const sessionId = randomUUID();
    const key = `originals/${sessionId}/track.mp3`;
    await db.client`INSERT INTO upload_sessions (id, user_id, object_key, filename, mime_type, expected_size, status, expires_at)
      VALUES (${sessionId}::uuid, ${uploadOwnerId}::uuid, ${key}, 'track.mp3', 'audio/mpeg', 10, 'EXPIRED', now() - interval '1 minute')`;
    await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "DELETE",
        uploadSessionId: sessionId,
        privatePrefixes: [],
        publicPrefixes: [],
      }),
    );
    const [task] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "upload-cleanup",
      leaseMs: 300_000,
    });
    const objects = new Set([key, `${key}.other`]);
    let unavailable = true;
    const store = {
      async deleteKeys(scope: string, keys: string[]) {
        if (unavailable) throw new Error("Storage unavailable");
        expect(scope).toBe("PRIVATE");
        for (const item of keys) objects.delete(item);
      },
    } as ObjectStore;
    await expect(cleanupMediaTask({ task, dbHandle: db, store })).rejects.toThrow(
      "Storage unavailable",
    );
    const [pending] = await db.client`SELECT status FROM media_tasks WHERE id = ${task.id}::uuid`;
    expect(pending.status).toBe("CLAIMED");
    unavailable = false;
    await cleanupMediaTask({ task, dbHandle: db, store });
    expect([...objects]).toEqual([`${key}.other`]);
    objects.add(key);
    const reconciliation = await claimReconciliation(task.id);
    await cleanupMediaTask({ task: reconciliation, dbHandle: db, store });
    expect([...objects]).toEqual([`${key}.other`]);
    const [done] = await db.client`SELECT status FROM media_tasks WHERE id = ${task.id}::uuid`;
    expect(done.status).toBe("DONE");
  });

  it("waits until a failed upload PUT URL has expired before deleting", async () => {
    const sessionId = randomUUID();
    await db.client`INSERT INTO upload_sessions (id, user_id, object_key, filename, mime_type, expected_size, status, expires_at)
      VALUES (${sessionId}::uuid, ${uploadOwnerId}::uuid, 'originals/wait.mp3', 'wait.mp3', 'audio/mpeg', 10, 'FAILED', now() + interval '10 minutes')`;
    await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "DELETE",
        uploadSessionId: sessionId,
        privatePrefixes: [],
        publicPrefixes: [],
      }),
    );
    const [task] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "upload-cleanup",
      leaseMs: 300_000,
    });
    let deleted = false;
    const store = {
      async deleteKeys() {
        deleted = true;
      },
    } as unknown as ObjectStore;
    const result = await cleanupMediaTask({ task, dbHandle: db, store });
    expect(result.deferred).toBe(true);
    expect(deleted).toBe(false);
    const [pending] =
      await db.client`SELECT status, available_at FROM media_tasks WHERE id = ${task.id}::uuid`;
    expect(pending.status).toBe("PENDING");
    expect(new Date(pending.available_at).getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
  });

  it.each(["UPLOADING", "UPLOADED"])("preserves objects of %s sessions", async (status) => {
    const sessionId = randomUUID();
    await db.client`INSERT INTO upload_sessions (id, user_id, object_key, filename, mime_type, expected_size, status, expires_at)
      VALUES (${sessionId}::uuid, ${uploadOwnerId}::uuid, ${`originals/${sessionId}/keep.mp3`}, 'keep.mp3', 'audio/mpeg', 10, ${status}, now() - interval '1 minute')`;
    await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "DELETE",
        uploadSessionId: sessionId,
        privatePrefixes: [],
        publicPrefixes: [],
      }),
    );
    const [task] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "upload-cleanup",
      leaseMs: 300_000,
    });
    let deleted = false;
    const store = {
      async deleteKeys() {
        deleted = true;
      },
    } as unknown as ObjectStore;
    await expect(cleanupMediaTask({ task, dbHandle: db, store })).rejects.toThrow();
    expect(deleted).toBe(false);
  });

  it("defers prefix deletion while a processing task still holds a lease", async () => {
    const [owner] = await db.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@cleanup.test`, passwordHash: "unused" })
      .returning();
    const mediaId = randomUUID();
    const runId = randomUUID();
    await db.db.insert(mediaTable).values({
      id: mediaId,
      type: "AUDIO",
      title: "Busy deletion",
      slug: `busy-${mediaId}`,
      ownerId: owner.id,
      processingStatus: "PROCESSING",
      deletedAt: new Date(),
      publicationStatus: "REMOVED",
      processingRunId: runId,
    });
    await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId,
        mediaVersion: 1,
        runId,
        sourceAssetId: randomUUID(),
      }),
    );
    const deletionId = await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "DELETE",
        mediaId,
        runId,
        privatePrefixes: [`processed/${mediaId}/${runId}/`],
        publicPrefixes: [],
      }),
    );
    const [processingTask] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "processing",
      leaseMs: 300_000,
    });
    const [deletionTask] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "cleanup",
      leaseMs: 300_000,
    });
    expect(processingTask.kind).toBe("TRANSCODE");
    expect(deletionTask.id).toBe(deletionId);
    let deleted = false;
    const store = {
      async presignUpload() {
        throw new Error("unused");
      },
      async head() {
        return null;
      },
      async downloadSource() {
        throw new Error("unused");
      },
      async uploadDerivative() {
        throw new Error("unused");
      },
      async copyDerivative() {
        throw new Error("unused");
      },
      async readDerivative() {
        throw new Error("unused");
      },
      async deleteKeys() {},
      async deletePrefix() {
        deleted = true;
      },
    } satisfies ObjectStore;
    const result = await cleanupMediaTask({ task: deletionTask, dbHandle: db, store });
    expect(result.deferred).toBe(true);
    expect(deleted).toBe(false);
    const [row] =
      await db.client`SELECT status, lease_token FROM media_tasks WHERE id = ${deletionId}::uuid`;
    expect(row.status).toBe("PENDING");
    expect(row.lease_token).toBeNull();
  });
});
