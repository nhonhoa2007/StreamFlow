import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  type DatabaseHandle,
  createDatabase,
  insertMediaTask,
  mediaAssetsTable,
  mediaTable,
  runMigrations,
  transcodeJobsTable,
  usersTable,
} from "@streamflow/database";
import { claimMediaTasks } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import type { ObjectStore } from "@streamflow/storage";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { processMediaTask } from "../src/media-task-processing.js";

const execFileAsync = promisify(execFile);

describe("private storage media pipeline", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let root: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    root = await fs.mkdtemp(path.join(os.tmpdir(), "streamflow-storage-pipeline-"));
  }, 30_000);

  afterAll(async () => {
    await db?.close();
    await testDb?.cleanup();
    if (root) await fs.rm(root, { recursive: true, force: true });
  });

  it("processes a private audio source, verifies HLS, and leaves it pending review", async () => {
    const sourcePath = path.join(root, "source.wav");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1",
      "-c:a",
      "pcm_s16le",
      sourcePath,
    ]);
    const sourceInfo = await fs.stat(sourcePath);
    const [owner] = await db.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@pipeline.test`, passwordHash: "unused" })
      .returning();
    const mediaId = randomUUID();
    const runId = randomUUID();
    const sourceAssetId = randomUUID();
    const [media] = await db.db
      .insert(mediaTable)
      .values({
        id: mediaId,
        type: "AUDIO",
        title: "Pipeline audio",
        slug: `pipeline-${mediaId}`,
        ownerId: owner.id,
        processingStatus: "QUEUED",
        processingRunId: runId,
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
      objectKey: `originals/${mediaId}/source.wav`,
      sizeBytes: BigInt(sourceInfo.size),
      mimeType: "audio/wav",
    });
    await db.db
      .insert(transcodeJobsTable)
      .values({ id: runId, mediaId, sourceAssetId, mediaVersion: media.version });
    const taskId = await db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId,
        mediaVersion: media.version,
        runId,
        sourceAssetId,
      }),
    );
    const [task] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "pipeline-test",
      leaseMs: 300_000,
    });
    const stored = new Map<string, { sizeBytes: number; contentType: string }>();
    const store: ObjectStore = {
      async presignUpload() {
        throw new Error("not used");
      },
      async head(_scope, key) {
        const metadata = stored.get(key);
        return metadata ? { etag: "verified-etag", ...metadata } : null;
      },
      async downloadSource(snapshot, targetPath) {
        expect(snapshot.etag).toBe("source-etag");
        expect(snapshot.sizeBytes).toBe(sourceInfo.size);
        await fs.copyFile(sourcePath, targetPath);
      },
      async uploadDerivative(_scope, key, localPath, contentType) {
        const stat = await fs.stat(localPath);
        stored.set(key, { sizeBytes: stat.size, contentType });
        return { etag: "verified-etag", sizeBytes: stat.size, contentType };
      },
      async copyDerivative() {
        throw new Error("not used");
      },
      async readDerivative() {
        throw new Error("not used");
      },
      async deleteKeys() {},
      async deletePrefix() {},
    };
    await processMediaTask({
      task,
      dbHandle: db,
      store,
      privateBucket: "private-test",
      workRoot: root,
    });
    const [updated] = await db.db.select().from(mediaTable).where(eq(mediaTable.id, mediaId));
    const assets = await db.db
      .select()
      .from(mediaAssetsTable)
      .where(eq(mediaAssetsTable.mediaId, mediaId));
    expect(updated.processingStatus).toBe("READY");
    expect(updated.moderationStatus).toBe("PENDING_REVIEW");
    expect(updated.publicationStatus).toBe("UNPUBLISHED");
    expect(updated.publishedAt).toBeNull();
    expect(assets.length).toBeGreaterThan(3);
    expect(
      assets
        .filter((asset) => asset.kind !== "SOURCE_AUDIO")
        .every((asset) => asset.storageScope === "PRIVATE"),
    ).toBe(true);
    expect(
      [...stored.keys()].every((key) => key.startsWith(`processed/${mediaId}/${runId}/`)),
    ).toBe(true);
  });
});
