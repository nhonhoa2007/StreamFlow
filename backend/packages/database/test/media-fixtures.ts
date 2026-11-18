import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { type MediaAssetInsert, mediaAssetsTable, mediaTable } from "../src/schema.js";

type TestDatabase = PostgresJsDatabase<Record<string, unknown>>;

/** Explicitly marks a test media item as fully processed, reviewed, and published. */
export async function publishMediaFixture(db: TestDatabase, mediaId: string): Promise<void> {
  const runId = randomUUID();
  const [media] = await db
    .update(mediaTable)
    .set({
      status: "READY",
      processingStatus: "READY",
      moderationStatus: "APPROVED",
      publicationStatus: "PUBLISHED",
      processingRunId: runId,
    })
    .where(eq(mediaTable.id, mediaId))
    .returning({ id: mediaTable.id, type: mediaTable.type });
  if (!media) throw new Error(`Fixture media ${mediaId} was not found`);
  const prefix = `processed/${media.id}/${runId}`;
  const assets: MediaAssetInsert[] = [
    {
      mediaId,
      kind: "HLS_PLAYLIST",
      storageScope: "PUBLIC",
      bucket: "stream-flow-test",
      processingRunId: runId,
      objectKey: `${prefix}/master.m3u8`,
      sizeBytes: 120n,
      mimeType: "application/vnd.apple.mpegurl",
    },
    {
      mediaId,
      kind: "HLS_SEGMENT",
      storageScope: "PUBLIC",
      bucket: "stream-flow-test",
      processingRunId: runId,
      objectKey: `${prefix}/segment-00000.ts`,
      sizeBytes: 2048n,
      mimeType: "video/mp2t",
    },
    ...(media.type === "VIDEO"
      ? [
          {
            mediaId,
            kind: "THUMBNAIL" as const,
            storageScope: "PUBLIC" as const,
            bucket: "stream-flow-test",
            processingRunId: runId,
            objectKey: `${prefix}/thumbnail.jpg`,
            sizeBytes: 1024n,
            mimeType: "image/jpeg",
          },
        ]
      : []),
  ];
  await db.insert(mediaAssetsTable).values(assets);
}
