import type { ClassificationLabel, DerivativeObject, MediaMetadata } from "@streamflow/contracts";
import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import {
  type MediaAssetInsert,
  type TranscodeJobSelect,
  mediaAssetsTable,
  mediaTable,
  transcodeJobsTable,
  type transcodeStatusEnum,
} from "./schema.js";

export async function completePrivateProcessing(
  sqlClient: postgres.Sql,
  input: {
    taskId: string;
    leaseToken: string;
    mediaId: string;
    expectedVersion: number;
    runId: string;
    attemptId?: string;
    durationMs: number;
    privateBucket: string;
    classification?: { metadata: MediaMetadata; labels: ClassificationLabel[] };
    objects: Array<DerivativeObject & { etag?: string }>;
  },
): Promise<void> {
  await sqlClient.begin(async (tx) => {
    const [media] = await tx<
      {
        version: number;
        processing_run_id: string;
        processing_status: string;
        deleted_at: Date | null;
      }[]
    >`
      SELECT version, processing_run_id, processing_status, deleted_at FROM media
      WHERE id = ${input.mediaId}::uuid FOR UPDATE
    `;
    if (
      !media ||
      media.deleted_at ||
      media.version !== input.expectedVersion ||
      media.processing_run_id !== input.runId ||
      media.processing_status !== "PROCESSING"
    ) {
      throw new Error("Processing result is stale for the current media version");
    }
    const [task] = await tx<{ id: string }[]>`
      SELECT id FROM media_tasks WHERE id = ${input.taskId}::uuid
        AND status = 'CLAIMED' AND lease_token = ${input.leaseToken}::uuid
        AND lease_expires_at > clock_timestamp() FOR UPDATE
    `;
    if (!task) throw new Error("Processing task lease was lost before completion");

    const prefix = input.attemptId
      ? `processed/${input.mediaId}/${input.runId}/${input.attemptId}`
      : `processed/${input.mediaId}/${input.runId}`;
    for (const object of input.objects) {
      await tx`
        INSERT INTO media_assets
          (media_id, kind, storage_scope, bucket, processing_run_id, etag, object_key, size_bytes, mime_type, created_at, updated_at)
        VALUES (
          ${input.mediaId}::uuid, ${object.kind}, 'PRIVATE', ${input.privateBucket}, ${input.runId}::uuid,
          ${object.etag ?? null}, ${`${prefix}/${object.relativePath}`},
          ${object.sizeBytes}::bigint, ${object.contentType}, now(), now()
        )
        ON CONFLICT (object_key) DO UPDATE SET
          size_bytes = EXCLUDED.size_bytes, mime_type = EXCLUDED.mime_type,
          etag = EXCLUDED.etag, updated_at = now()
      `;
    }
    await tx`
      UPDATE transcode_jobs SET status = 'COMPLETED', progress_percent = 100,
        error_message = NULL, updated_at = now()
      WHERE id = ${input.runId}::uuid AND media_id = ${input.mediaId}::uuid
    `;
    await tx`
      UPDATE media SET processing_status = 'READY', moderation_status = 'PENDING_REVIEW',
        progress_percent = 100, duration_ms = ${input.durationMs}, error_message = NULL, updated_at = now(),
        metadata = COALESCE(${input.classification ? JSON.stringify(input.classification.metadata) : null}::jsonb, metadata),
        classification_labels = COALESCE(${input.classification?.labels ?? null}::text[], classification_labels)
      WHERE id = ${input.mediaId}::uuid AND version = ${input.expectedVersion}
        AND processing_run_id = ${input.runId}::uuid AND deleted_at IS NULL
    `;
    const completed = await tx<{ id: string }[]>`
      UPDATE media_tasks SET status = 'DONE', lease_token = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = ${input.taskId}::uuid AND lease_token = ${input.leaseToken}::uuid
        AND lease_expires_at > clock_timestamp() RETURNING id
    `;
    if (!completed.length) throw new Error("Processing task lease was lost before completion");
  });
}

export async function findTranscodeJobById(
  db: PostgresJsDatabase<Record<string, unknown>>,
  id: string,
): Promise<TranscodeJobSelect | null> {
  const [job] = await db
    .select()
    .from(transcodeJobsTable)
    .where(eq(transcodeJobsTable.id, id))
    .limit(1);

  return job ?? null;
}

export async function updateTranscodeJobStatus(
  db: PostgresJsDatabase<Record<string, unknown>>,
  id: string,
  status: (typeof transcodeStatusEnum.enumValues)[number],
  progressPercent = 0,
  errorMessage?: string,
): Promise<void> {
  await db
    .update(transcodeJobsTable)
    .set({
      status,
      progressPercent,
      errorMessage: errorMessage ?? null,
      updatedAt: new Date(),
    })
    .where(eq(transcodeJobsTable.id, id));
}

export async function publishTranscodedMediaAtomic(
  sqlClient: postgres.Sql,
  mediaId: string,
  jobId: string,
  assets: MediaAssetInsert[],
  classification: { metadata: MediaMetadata; labels: ClassificationLabel[] },
): Promise<void> {
  await sqlClient.begin(async (sql) => {
    // 1. Insert assets
    for (const a of assets) {
      await sql`
        INSERT INTO media_assets (media_id, kind, object_key, size_bytes, mime_type, checksum)
        VALUES (
          ${a.mediaId}::uuid,
          ${a.kind},
          ${a.objectKey},
          ${String(a.sizeBytes)}::bigint,
          ${a.mimeType},
          ${a.checksum ?? null}
        )
        ON CONFLICT (object_key) DO NOTHING;
      `;
    }

    // 2. Mark media as READY
    await sql`
      UPDATE media
      SET metadata = ${JSON.stringify(classification.metadata)}::jsonb,
          classification_labels = ${classification.labels}::text[],
          status = 'READY', published_at = COALESCE(published_at, now()), updated_at = now()
      WHERE id = ${mediaId}::uuid;
    `;

    // 3. Mark job as COMPLETED
    await sql`
      UPDATE transcode_jobs
      SET status = 'COMPLETED', progress_percent = 100, updated_at = now()
      WHERE id = ${jobId}::uuid;
    `;
  });
}
