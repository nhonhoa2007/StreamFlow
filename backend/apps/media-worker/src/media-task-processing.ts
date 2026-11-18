import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { DerivativeObject, SourceSnapshot } from "@streamflow/contracts";
import type { DatabaseHandle, MediaTaskRow } from "@streamflow/database";
import { completePrivateProcessing } from "@streamflow/database";
import type { ObjectStore } from "@streamflow/storage";
import {
  SourceSnapshotMismatchError,
  createProcessingPrefix,
  resolveDerivativeKey,
} from "@streamflow/storage";
import { PrivateMediaValidationError, encodePrivateMedia } from "./private-encode.js";

export class PermanentProcessingError extends Error {
  readonly retryable = false;
}

export async function processMediaTask(options: {
  task: MediaTaskRow;
  dbHandle: DatabaseHandle;
  store: ObjectStore;
  privateBucket: string;
  workRoot?: string;
  maxVideoDurationSeconds?: number;
  maxAudioDurationSeconds?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { task, signal } = options;
  if (task.kind !== "TRANSCODE" || task.payload.kind !== "TRANSCODE" || !task.leaseToken) {
    throw new PermanentProcessingError("Task is not a leased transcode task");
  }
  const payload = task.payload;
  const sourceRow = await options.dbHandle.client.begin(async (tx) => {
    const [source] = await tx<SourceRow[]>`
      SELECT media.id AS media_id, media.type AS media_type, media.version AS media_version,
        media.processing_status, media.processing_run_id, media.deleted_at,
        asset.id AS asset_id, asset.bucket, asset.object_key, asset.etag,
        asset.size_bytes, asset.mime_type
      FROM media
      JOIN media_assets AS asset ON asset.id = ${payload.sourceAssetId}::uuid
      JOIN transcode_jobs AS job ON job.id = ${payload.runId}::uuid AND job.media_id = media.id
        AND job.source_asset_id = asset.id AND job.media_version = media.version
      WHERE media.id = ${payload.mediaId}::uuid AND asset.media_id = media.id
        AND asset.storage_scope = 'PRIVATE' AND asset.kind IN ('SOURCE_AUDIO', 'SOURCE_VIDEO')
      FOR UPDATE OF media
    `;
    if (
      !source ||
      source.deleted_at ||
      source.media_version !== payload.mediaVersion ||
      source.processing_run_id !== payload.runId
    )
      throw new PermanentProcessingError(
        "Source asset no longer matches the current media version",
      );
    if (source.processing_status !== "QUEUED" && source.processing_status !== "PROCESSING") {
      throw new PermanentProcessingError("Media is not queued for processing");
    }
    if (
      !source.etag ||
      source.bucket !== options.privateBucket ||
      !source.object_key.startsWith(`originals/${payload.mediaId}/`)
    ) {
      throw new PermanentProcessingError("Source asset is missing its private storage snapshot");
    }
    const [lease] = await tx<{ id: string }[]>`
      SELECT id FROM media_tasks WHERE id = ${task.id}::uuid
      AND status = 'CLAIMED' AND lease_token = ${task.leaseToken}::uuid
      AND lease_expires_at > clock_timestamp() FOR UPDATE
    `;
    if (!lease) throw new Error("Processing task lease was lost before starting");
    await tx`UPDATE media SET processing_status = 'PROCESSING', progress_percent = 1, updated_at = now()
      WHERE id = ${payload.mediaId}::uuid AND version = ${payload.mediaVersion} AND processing_run_id = ${payload.runId}::uuid`;
    await tx`UPDATE transcode_jobs SET status = 'PROCESSING', attempts = attempts + 1, updated_at = now()
      WHERE id = ${payload.runId}::uuid AND media_id = ${payload.mediaId}::uuid`;
    return { ...source, etag: source.etag, bucket: source.bucket };
  });

  const source: SourceSnapshot = {
    assetId: sourceRow.asset_id,
    mediaId: sourceRow.media_id,
    bucket: sourceRow.bucket,
    key: sourceRow.object_key,
    etag: sourceRow.etag,
    sizeBytes: Number(sourceRow.size_bytes),
    mimeType: sourceRow.mime_type,
    mediaVersion: sourceRow.media_version,
  };
  const privatePrefix = createProcessingPrefix(payload.mediaId, payload.runId);
  const attemptId = randomUUID();
  const workRoot = options.workRoot ?? os.tmpdir();
  await fs.mkdir(workRoot, { recursive: true });
  const attemptDir = await fs.mkdtemp(path.join(workRoot, `streamflow-${task.id}-`));
  const inputPath = path.join(attemptDir, "source.bin");
  const outputDir = path.join(attemptDir, "output");
  let attemptedUpload = false;
  let completing = false;

  try {
    signal?.throwIfAborted();
    // A reclaimed run may have private output from a worker that stopped before committing.
    // The previous attempt was never recorded, and this worker has not written its own output yet.
    if (sourceRow.processing_status === "PROCESSING") {
      await options.store.deletePrefix("PRIVATE", `${privatePrefix}/`, signal);
    }
    await options.store.downloadSource(source, inputPath, signal);
    const { durationMs, metadata, labels, files } = await encodePrivateMedia({
      inputPath,
      outputDir,
      mediaType: sourceRow.media_type,
      maxDurationSeconds:
        sourceRow.media_type === "VIDEO"
          ? (options.maxVideoDurationSeconds ?? 7200)
          : (options.maxAudioDurationSeconds ?? 1800),
      signal,
    });
    const ordered = [...files].sort((left, right) => uploadOrder(left) - uploadOrder(right));
    const objects: Array<DerivativeObject & { etag?: string }> = [];
    for (const file of ordered) {
      signal?.throwIfAborted();
      const [current] = await options.dbHandle.client<{ id: string }[]>`
        SELECT media.id FROM media JOIN media_tasks AS task ON task.media_id = media.id
        WHERE media.id = ${payload.mediaId}::uuid AND media.version = ${payload.mediaVersion}
          AND media.processing_run_id = ${payload.runId}::uuid AND media.deleted_at IS NULL
          AND media.processing_status = 'PROCESSING' AND task.id = ${task.id}::uuid
          AND task.status = 'CLAIMED' AND task.lease_token = ${task.leaseToken}::uuid
          AND task.lease_expires_at > now()
      `;
      if (!current)
        throw new PermanentProcessingError(
          "Processing is no longer current for this media version",
        );
      const key = resolveDerivativeKey(privatePrefix, `${attemptId}/${file.relativePath}`);
      attemptedUpload = true;
      const timeout = AbortSignal.timeout(30_000);
      const uploaded = await options.store.uploadDerivative(
        "PRIVATE",
        key,
        path.join(outputDir, file.relativePath),
        file.contentType,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      if (uploaded.sizeBytes !== file.sizeBytes || uploaded.contentType !== file.contentType) {
        throw new Error("Private derivative failed storage verification");
      }
      objects.push({ ...file, etag: uploaded.etag });
    }
    signal?.throwIfAborted();
    completing = true;
    await completePrivateProcessing(options.dbHandle.client, {
      taskId: task.id,
      leaseToken: task.leaseToken,
      attemptId,
      mediaId: payload.mediaId,
      expectedVersion: payload.mediaVersion,
      runId: payload.runId,
      durationMs,
      privateBucket: options.privateBucket,
      classification: { metadata, labels },
      objects,
    });
  } catch (error) {
    if (attemptedUpload && !completing) {
      try {
        await options.store.deletePrefix("PRIVATE", `${privatePrefix}/${attemptId}/`);
      } catch {
        // Media deletion also sweeps the run prefix, including incomplete attempts.
      }
    }
    if (
      error instanceof PrivateMediaValidationError ||
      error instanceof SourceSnapshotMismatchError
    ) {
      throw new PermanentProcessingError(error.message);
    }
    throw error;
  } finally {
    await fs.rm(attemptDir, { recursive: true, force: true });
  }
}

function uploadOrder(file: DerivativeObject): number {
  if (file.relativePath === "master.m3u8") return 2;
  return file.kind === "HLS_PLAYLIST" ? 1 : 0;
}

type SourceRow = {
  media_id: string;
  media_type: "AUDIO" | "VIDEO";
  media_version: number;
  processing_status: string;
  processing_run_id: string;
  deleted_at: Date | null;
  asset_id: string;
  bucket: string | null;
  object_key: string;
  etag: string | null;
  size_bytes: string | number;
  mime_type: string;
};
