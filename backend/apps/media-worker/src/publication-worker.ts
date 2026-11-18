import type { DerivativeObject } from "@streamflow/contracts";
import type { DatabaseHandle, MediaTaskRow } from "@streamflow/database";
import { finalizePublication } from "@streamflow/database";
import { type ObjectStore, assertSafeRelativePath } from "@streamflow/storage";
import { PermanentProcessingError } from "./media-task-processing.js";

export async function publishApprovedTask(options: {
  task: MediaTaskRow;
  dbHandle: DatabaseHandle;
  store: ObjectStore;
  publicBucket: string;
  privateBucket: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { task, signal } = options;
  if (task.kind !== "PUBLISH" || task.payload.kind !== "PUBLISH" || !task.leaseToken) {
    throw new Error("Task is not a leased publication task");
  }
  const payload = task.payload;
  const processingPrefix = `processed/${payload.mediaId}/${payload.runId}/`;
  const checkPublication = async () => {
    signal?.throwIfAborted();
    const [approved] = await options.dbHandle.client<{ id: string }[]>`
      SELECT media.id FROM media
      JOIN media_reviews AS review ON review.media_id = media.id
      JOIN media_tasks AS task ON task.media_id = media.id
      WHERE media.id = ${payload.mediaId}::uuid AND media.deleted_at IS NULL
        AND media.version = ${payload.mediaVersion}
        AND media.processing_run_id = ${payload.runId}::uuid
        AND media.moderation_status = 'APPROVED' AND media.publication_status = 'PUBLISHING'
        AND review.id = ${payload.reviewId}::uuid AND review.reviewed_version = media.version
        AND review.processing_run_id = media.processing_run_id AND review.decision = 'APPROVED'
        AND task.id = ${task.id}::uuid AND task.status = 'CLAIMED'
        AND task.lease_token = ${task.leaseToken}::uuid AND task.lease_expires_at > now()
    `;
    if (!approved)
      throw new PermanentProcessingError(
        "Publication no longer matches a leased, approved media version",
      );
  };
  await checkPublication();
  const sources = await options.dbHandle.client<SourceAssetRow[]>`
    SELECT id, kind, storage_scope, bucket, object_key, size_bytes, mime_type, etag
    FROM media_assets WHERE media_id = ${payload.mediaId}::uuid
      AND processing_run_id = ${payload.runId}::uuid AND storage_scope = 'PRIVATE'
      AND kind IN ('HLS_PLAYLIST', 'HLS_SEGMENT', 'THUMBNAIL')
  `;
  const masters = sources.filter(
    (asset) => asset.kind === "HLS_PLAYLIST" && asset.object_key.endsWith("/master.m3u8"),
  );
  if (masters.length !== 1)
    throw new Error("Approved output must have exactly one master playlist");
  const prefix = masters[0].object_key.slice(0, -"master.m3u8".length);
  if (
    !prefix.startsWith(processingPrefix) ||
    sources.some(
      (asset) =>
        !asset.object_key.startsWith(prefix) ||
        asset.bucket !== options.privateBucket ||
        !asset.etag,
    )
  )
    throw new Error("Private derivative escaped its processing prefix or bucket");

  const sorted = sources
    .map((source) => ({
      ...source,
      relativePath: assertSafeRelativePath(source.object_key.slice(prefix.length)),
    }))
    .sort(
      (left, right) =>
        publicationOrder(left) - publicationOrder(right) ||
        left.object_key.localeCompare(right.object_key),
    );
  const published: Array<DerivativeObject & { objectKey: string; etag?: string }> = [];
  const attemptedKeys: string[] = [];
  try {
    for (const source of sorted) {
      await checkPublication();
      const relativePath = source.relativePath;
      const destination = `published/${payload.mediaId}/v${payload.mediaVersion}/${payload.runId}/${relativePath}`;
      attemptedKeys.push(destination);
      const timeout = AbortSignal.timeout(30_000);
      const copySignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const copied = await options.store.copyDerivative(
        source.object_key,
        destination,
        copySignal,
        source.etag ?? undefined,
      );
      if (
        copied.sizeBytes !== Number(source.size_bytes) ||
        copied.contentType !== source.mime_type
      ) {
        throw new Error(`Published derivative verification failed: ${relativePath}`);
      }
      published.push({
        kind: source.kind,
        relativePath,
        contentType: copied.contentType,
        sizeBytes: copied.sizeBytes,
        etag: copied.etag,
        objectKey: destination,
      });
    }
    signal?.throwIfAborted();
    await finalizePublication(options.dbHandle, {
      taskId: task.id,
      leaseToken: task.leaseToken,
      mediaId: payload.mediaId,
      mediaVersion: payload.mediaVersion,
      runId: payload.runId,
      reviewId: payload.reviewId,
      publicBucket: options.publicBucket,
      objects: published,
    });
  } catch (error) {
    if (attemptedKeys.length) {
      const [removed] = await options.dbHandle.client<{ id: string }[]>`
        SELECT id FROM media WHERE id = ${payload.mediaId}::uuid AND deleted_at IS NOT NULL
      `;
      if (removed) {
        await options.store.deleteKeys("PUBLIC", attemptedKeys);
        throw new PermanentProcessingError("Media was deleted during publication");
      }
    }
    throw error;
  }
}

function publicationOrder(asset: SourceAssetRow): number {
  if (asset.kind === "HLS_SEGMENT") return 0;
  if (asset.kind === "THUMBNAIL") return 1;
  if (asset.kind === "HLS_PLAYLIST" && !asset.object_key.endsWith("/master.m3u8")) return 2;
  return 3;
}

type SourceAssetRow = {
  id: string;
  kind: "HLS_PLAYLIST" | "HLS_SEGMENT" | "THUMBNAIL";
  storage_scope: "PRIVATE" | "PUBLIC";
  bucket: string | null;
  object_key: string;
  size_bytes: string | number;
  mime_type: string;
  etag: string | null;
};
