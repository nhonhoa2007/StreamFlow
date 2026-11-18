import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { claimMediaTasks, insertMediaTask } from "../src/media-task-repository.js";
import { runMigrations } from "../src/migrate.js";
import { mediaAssetsTable, mediaTable, transcodeJobsTable, usersTable } from "../src/schema.js";
import { completePrivateProcessing } from "../src/transcode-repository.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

describe("private processing completion", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
  }, 30_000);

  afterAll(async () => {
    await db?.close();
    await testDb?.cleanup();
  });

  it("records verified derivatives as private and only enters pending review", async () => {
    const [owner] = await db.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@test.example`, passwordHash: "unused" })
      .returning();
    const mediaId = randomUUID();
    const runId = randomUUID();
    const sourceAssetId = randomUUID();
    const [media] = await db.db
      .insert(mediaTable)
      .values({
        id: mediaId,
        type: "AUDIO",
        title: "Private audio",
        slug: `private-${mediaId}`,
        ownerId: owner.id,
        processingStatus: "PROCESSING",
        processingRunId: runId,
        moderationStatus: "DRAFT",
        publicationStatus: "UNPUBLISHED",
      })
      .returning();
    await db.db.insert(mediaAssetsTable).values({
      id: sourceAssetId,
      mediaId,
      kind: "SOURCE_AUDIO",
      storageScope: "PRIVATE",
      bucket: "private-test",
      processingRunId: runId,
      etag: "source-etag",
      objectKey: `originals/${mediaId}/source.mp3`,
      sizeBytes: 10n,
      mimeType: "audio/mpeg",
    });
    await db.db.insert(transcodeJobsTable).values({
      id: runId,
      mediaId,
      sourceAssetId,
      mediaVersion: media.version,
      status: "PROCESSING",
    });
    const taskId = await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId,
        mediaVersion: media.version,
        runId,
        sourceAssetId,
      }),
    );
    const [task] = await claimMediaTasks(db, { limit: 1, workerId: "test", leaseMs: 30_000 });
    if (!task?.leaseToken) throw new Error("Task lease token missing");
    await completePrivateProcessing(db.client, {
      taskId,
      leaseToken: task.leaseToken,
      mediaId,
      expectedVersion: media.version,
      runId,
      durationMs: 12_000,
      privateBucket: "private-test",
      objects: [
        {
          kind: "HLS_PLAYLIST",
          relativePath: "master.m3u8",
          contentType: "application/vnd.apple.mpegurl",
          sizeBytes: 20,
          etag: "master-etag",
        },
        {
          kind: "HLS_SEGMENT",
          relativePath: "audio/segment_00000.ts",
          contentType: "video/mp2t",
          sizeBytes: 40,
          etag: "segment-etag",
        },
      ],
    });
    const [updated] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, mediaId));
    const assets = await db.db
      .select()
      .from(mediaAssetsTable)
      .where(eq(mediaAssetsTable.mediaId, mediaId));
    expect(updated.processingStatus).toBe("READY");
    expect(updated.moderationStatus).toBe("PENDING_REVIEW");
    expect(updated.publicationStatus).toBe("UNPUBLISHED");
    expect(updated.status).toBe("DRAFT");
    expect(updated.publishedAt).toBeNull();
    expect(
      assets
        .filter((asset) => asset.kind !== "SOURCE_AUDIO")
        .every((asset) => asset.storageScope === "PRIVATE"),
    ).toBe(true);
    const [completedTask] =
      await db.client`SELECT status FROM media_tasks WHERE id = ${taskId}::uuid`;
    expect(completedTask.status).toBe("DONE");
  });
});
