import { randomUUID } from "node:crypto";
import {
  type DatabaseHandle,
  createDatabase,
  insertMediaTask,
  mediaAssetsTable,
  mediaReviewsTable,
  mediaTable,
  runMigrations,
  usersTable,
} from "@streamflow/database";
import { claimMediaTasks } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import type { ObjectStore } from "@streamflow/storage";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { publishApprovedTask } from "../src/publication-worker.js";

describe("approved media publication", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
  }, 30_000);

  beforeEach(async () => {
    await db.client`DELETE FROM media_tasks`;
  });

  afterAll(async () => {
    await db?.close();
    await testDb?.cleanup();
  });

  it.each([false, true])(
    "publishes verified derivatives master-last, with concurrent deletion=%s",
    async (removeDuringCopy) => {
      const [owner, reviewer] = await db.db
        .insert(usersTable)
        .values([
          { email: `${randomUUID()}@publish.test`, passwordHash: "unused" },
          { email: `${randomUUID()}@publish.test`, passwordHash: "unused", role: "ADMIN" },
        ])
        .returning();
      const mediaId = randomUUID();
      const runId = randomUUID();
      const reviewId = randomUUID();
      const prefix = `processed/${mediaId}/${runId}/${randomUUID()}/`;
      const publicPrefix = `published/${mediaId}/v1/${runId}/`;
      const [media] = await db.db
        .insert(mediaTable)
        .values({
          id: mediaId,
          type: "AUDIO",
          title: "Approved track",
          slug: `approved-${mediaId}`,
          ownerId: owner.id,
          status: "DRAFT",
          processingStatus: "READY",
          moderationStatus: "APPROVED",
          publicationStatus: "PUBLISHING",
          processingRunId: runId,
        })
        .returning();
      await db.db.insert(mediaReviewsTable).values({
        id: reviewId,
        mediaId,
        reviewerId: reviewer.id,
        reviewedVersion: media.version,
        processingRunId: runId,
        decision: "APPROVED",
      });
      const privateItems = [
        {
          kind: "SOURCE_AUDIO" as const,
          path: `originals/${mediaId}/source.mp3`,
          mimeType: "audio/mpeg",
          sizeBytes: 100,
        },
        {
          kind: "HLS_PLAYLIST" as const,
          path: `${prefix}master.m3u8`,
          mimeType: "application/vnd.apple.mpegurl",
          sizeBytes: 20,
        },
        {
          kind: "HLS_PLAYLIST" as const,
          path: `${prefix}audio/index.m3u8`,
          mimeType: "application/vnd.apple.mpegurl",
          sizeBytes: 30,
        },
        {
          kind: "HLS_SEGMENT" as const,
          path: `${prefix}audio/segment_00000.ts`,
          mimeType: "video/mp2t",
          sizeBytes: 40,
        },
        {
          kind: "THUMBNAIL" as const,
          path: `${prefix}thumbnail/poster.jpg`,
          mimeType: "image/jpeg",
          sizeBytes: 50,
        },
      ];
      for (const item of privateItems) {
        await db.db.insert(mediaAssetsTable).values({
          mediaId,
          kind: item.kind,
          storageScope: "PRIVATE",
          bucket: "private-test",
          processingRunId: runId,
          objectKey: item.path,
          etag: `private-${item.sizeBytes}`,
          sizeBytes: BigInt(item.sizeBytes),
          mimeType: item.mimeType,
        });
      }
      const taskId = await db.client.begin((tx) =>
        insertMediaTask(tx, {
          kind: "PUBLISH",
          mediaId,
          mediaVersion: media.version,
          runId,
          reviewId,
        }),
      );
      const [task] = await claimMediaTasks(db, {
        limit: 1,
        workerId: "publish-test",
        leaseMs: 300_000,
      });
      const copied: string[] = [];
      const written = new Set<string>();
      const metadataByKey = new Map(
        privateItems.map((item) => [
          item.path,
          { sizeBytes: item.sizeBytes, contentType: item.mimeType },
        ]),
      );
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
        async copyDerivative(sourceKey, publicKey) {
          copied.push(sourceKey);
          written.add(publicKey);
          const metadata = metadataByKey.get(sourceKey);
          if (!metadata) throw new Error("Attempted to copy an unregistered private key");
          if (removeDuringCopy) {
            await db.client`UPDATE media SET deleted_at = now(), publication_status = 'REMOVING'
            WHERE id = ${mediaId}::uuid`;
          }
          return { ...metadata, etag: `published-${copied.length}` };
        },
        async readDerivative() {
          throw new Error("unused");
        },
        async deleteKeys(scope, keys) {
          expect(scope).toBe("PUBLIC");
          for (const key of keys) written.delete(key);
        },
        async deletePrefix() {},
      };
      const result = publishApprovedTask({
        task,
        dbHandle: db,
        store,
        privateBucket: "private-test",
        publicBucket: "public-test",
      });
      if (removeDuringCopy) {
        await expect(result).rejects.toThrow("Media was deleted during publication");
        expect(written.size).toBe(0);
        expect(copied).toEqual([`${prefix}audio/segment_00000.ts`]);
        const [media] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, mediaId));
        expect(media.publicationStatus).toBe("REMOVING");
        expect(media.publishedAt).toBeNull();
        return;
      }
      await result;
      expect(copied).not.toContain(`originals/${mediaId}/source.mp3`);
      expect(copied.at(-1)).toBe(`${prefix}master.m3u8`);
      expect(copied[0]).toBe(`${prefix}audio/segment_00000.ts`);
      expect([...written].sort()).toEqual([
        `${publicPrefix}audio/index.m3u8`,
        `${publicPrefix}audio/segment_00000.ts`,
        `${publicPrefix}master.m3u8`,
        `${publicPrefix}thumbnail/poster.jpg`,
      ]);
      const [updated] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, mediaId));
      expect(updated.status).toBe("READY");
      expect(updated.publicationStatus).toBe("PUBLISHED");
      expect(updated.publishedAt).not.toBeNull();
      const assets = await db.db
        .select()
        .from(mediaAssetsTable)
        .where(eq(mediaAssetsTable.mediaId, mediaId));
      expect(assets.filter((asset) => asset.storageScope === "PUBLIC")).toHaveLength(4);
      const [tasks] =
        await db.client`SELECT count(*)::int AS count FROM media_tasks WHERE media_id = ${mediaId}::uuid AND kind = 'INVALIDATE_CACHE'`;
      expect(tasks.count).toBe(1);
    },
  );
});
