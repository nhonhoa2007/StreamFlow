import type { DatabaseHandle, MediaTaskRow } from "@streamflow/database";
import { completeMediaTask, extendMediaTaskLease } from "@streamflow/database";
import type { ObjectStore } from "@streamflow/storage";
import { UnrecoverableError, Worker } from "bullmq";
import { cleanupMediaTask } from "./cleanup-worker.js";
import { PermanentProcessingError, processMediaTask } from "./media-task-processing.js";
import { publishApprovedTask } from "./publication-worker.js";
import { bullConnectionFromUrl } from "./task-dispatcher.js";

const leaseMs = 5 * 60_000;
const defaultTaskAttempts = 5;

export function createMediaTaskWorker(options: {
  redisUrl: string;
  queueName: string;
  dbHandle: DatabaseHandle;
  store: ObjectStore;
  privateBucket: string;
  publicBucket: string;
  invalidateMedia?: (mediaId: string) => Promise<void>;
  purgePublicKeys?: (prefixes: string[]) => Promise<void>;
  concurrency?: number;
  maxProcessingAttempts?: number;
  workRoot?: string;
  maxVideoDurationSeconds?: number;
  maxAudioDurationSeconds?: number;
  shutdownSignal?: AbortSignal;
}): Worker<MediaTaskRow> {
  const worker = new Worker<MediaTaskRow>(
    options.queueName,
    async (job) => {
      const dispatched = job.data;
      if (!dispatched.leaseToken)
        throw new PermanentProcessingError("Task was dispatched without a lease token");
      const [claim] = await options.dbHandle.client<{ lease_token: string; attempts: number }[]>`
        UPDATE media_tasks SET attempts = attempts + 1, lease_token = gen_random_uuid(),
          lease_expires_at = now() + ${leaseMs}::integer * interval '1 millisecond', updated_at = now()
        WHERE id = ${dispatched.id}::uuid AND status = 'CLAIMED'
          AND lease_token = ${dispatched.leaseToken}::uuid AND lease_expires_at > clock_timestamp()
        RETURNING lease_token, attempts
      `;
      if (!claim) return { success: false };
      const leaseToken = claim.lease_token;
      const task = { ...dispatched, leaseToken, attempts: claim.attempts };
      const maxAttempts =
        task.kind === "TRANSCODE" ? (options.maxProcessingAttempts ?? 3) : defaultTaskAttempts;
      const renewLease = () =>
        extendMediaTaskLease(options.dbHandle, { taskId: task.id, leaseToken, leaseMs });
      const controller = new AbortController();
      const signal = options.shutdownSignal
        ? AbortSignal.any([controller.signal, options.shutdownSignal])
        : controller.signal;
      let heartbeat: NodeJS.Timeout | undefined;
      let deadline: NodeJS.Timeout | undefined;
      const startHeartbeat = () => {
        clearTimeout(deadline);
        deadline = setTimeout(
          () => controller.abort(new Error("Media task lease expired")),
          leaseMs,
        );
        deadline.unref();
        heartbeat = setTimeout(async () => {
          try {
            if (!(await renewLease())) {
              controller.abort(new Error("Media task lease was lost"));
            } else if (!signal.aborted && heartbeat) {
              startHeartbeat();
            }
          } catch (error) {
            controller.abort(error);
          }
        }, 60_000);
        heartbeat.unref();
      };
      startHeartbeat();
      try {
        signal.throwIfAborted();
        if (task.attempts > maxAttempts) {
          throw new Error("Media task exhausted its attempts after previous interruptions");
        }
        if (task.kind === "TRANSCODE") {
          await processMediaTask({
            task,
            dbHandle: options.dbHandle,
            store: options.store,
            privateBucket: options.privateBucket,
            workRoot: options.workRoot,
            maxVideoDurationSeconds: options.maxVideoDurationSeconds,
            maxAudioDurationSeconds: options.maxAudioDurationSeconds,
            signal,
          });
        } else if (task.kind === "PUBLISH") {
          await publishApprovedTask({
            task,
            dbHandle: options.dbHandle,
            store: options.store,
            privateBucket: options.privateBucket,
            publicBucket: options.publicBucket,
            signal,
          });
        } else if (task.kind === "DELETE") {
          await cleanupMediaTask({
            task,
            dbHandle: options.dbHandle,
            store: options.store,
            purgePublicKeys: options.purgePublicKeys,
            signal,
          });
        } else if (task.kind === "INVALIDATE_CACHE" && task.payload.kind === "INVALIDATE_CACHE") {
          if (!options.invalidateMedia) throw new Error("Media cache invalidation is unavailable");
          await options.invalidateMedia(task.payload.mediaId);
          signal.throwIfAborted();
          await options.dbHandle.client.begin((tx) => completeMediaTask(tx, task.id, leaseToken));
        } else {
          throw new PermanentProcessingError(`No handler for media task kind ${task.kind}`);
        }
        return { success: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Media processing failed";
        const retryable = !(error instanceof PermanentProcessingError);
        try {
          await recordFailure(
            options.dbHandle,
            task,
            leaseToken,
            message,
            retryable,
            options.shutdownSignal?.aborted === true && retryable,
            maxAttempts,
          );
        } catch {
          // The dispatcher reclaims the task after the lease expires if persistence failed.
        }
        if (!retryable) throw new UnrecoverableError(message);
        throw error;
      } finally {
        clearTimeout(heartbeat);
        heartbeat = undefined;
        clearTimeout(deadline);
      }
    },
    {
      connection: bullConnectionFromUrl(options.redisUrl),
      concurrency: options.concurrency ?? 2,
    },
  );
  worker.on("error", () => {});
  return worker;
}

async function recordFailure(
  db: DatabaseHandle,
  task: MediaTaskRow,
  leaseToken: string,
  message: string,
  retryable: boolean,
  interrupted: boolean,
  maxAttempts: number,
): Promise<void> {
  const retry = interrupted || (retryable && task.attempts < maxAttempts);
  const payload = task.payload;
  const delayMs = Math.min(60_000, 1000 * 2 ** Math.max(0, task.attempts - 1));
  await db.client.begin(async (tx) => {
    if (!retry && (payload.kind === "TRANSCODE" || payload.kind === "PUBLISH")) {
      await tx`SELECT id FROM media WHERE id = ${payload.mediaId}::uuid FOR UPDATE`;
    }
    const [failedTask] = await tx<{ id: string }[]>`
      UPDATE media_tasks SET status = ${retry ? "PENDING" : "FAILED"},
        available_at = now() + ${retry ? delayMs : 0}::integer * interval '1 millisecond',
        attempts = GREATEST(attempts - ${interrupted ? 1 : 0}, 0),
        lease_token = NULL, lease_expires_at = NULL, last_error = ${message.slice(0, 4000)}, updated_at = now()
      WHERE id = ${task.id}::uuid AND status = 'CLAIMED' AND lease_token = ${leaseToken}::uuid
        AND lease_expires_at > clock_timestamp() RETURNING id
    `;
    if (!failedTask || retry) return;
    if (payload.kind === "TRANSCODE") {
      const publicError = retryable
        ? "Unable to process the uploaded media"
        : message.slice(0, 4000);
      const [media] = await tx<{ id: string }[]>`
        UPDATE media SET processing_status = 'FAILED', error_message = ${publicError}, updated_at = now()
        WHERE id = ${payload.mediaId}::uuid AND version = ${payload.mediaVersion}
          AND processing_run_id = ${payload.runId}::uuid AND deleted_at IS NULL
          AND processing_status IN ('QUEUED', 'PROCESSING') RETURNING id
      `;
      if (media)
        await tx`
        UPDATE transcode_jobs SET status = 'FAILED', error_message = ${publicError}, updated_at = now()
        WHERE id = ${payload.runId}::uuid AND media_id = ${payload.mediaId}::uuid
      `;
    } else if (payload.kind === "PUBLISH") {
      await tx`
        UPDATE media SET publication_status = 'FAILED', updated_at = now()
        WHERE id = ${payload.mediaId}::uuid AND version = ${payload.mediaVersion}
          AND processing_run_id = ${payload.runId}::uuid AND deleted_at IS NULL
          AND moderation_status = 'APPROVED' AND publication_status = 'PUBLISHING'
      `;
    }
  });
}
