import { type CacheHandle, invalidatePublicMediaCache } from "@streamflow/cache";
import {
  type MetadataClassificationJobPayload,
  MetadataClassificationJobPayloadSchema,
  type TranscodeJobPayload,
} from "@streamflow/contracts";
import { type DatabaseHandle, transcodeJobsTable } from "@streamflow/database";
import { type Job, UnrecoverableError, Worker } from "bullmq";
import { and, eq } from "drizzle-orm";
import {
  type MetadataClassificationJobOptions,
  runMetadataClassificationJob,
} from "./metadata-job.js";
import type { WorkerStorageConfig } from "./object-storage.js";
import {
  type TranscodePipelineOptions,
  type TranscodePipelineResult,
  executeTranscodePipeline,
} from "./transcode-pipeline.js";

export interface TranscodeWorkerOptions {
  redisUrl: string;
  queueName?: string;
  concurrency?: number;
  dbHandle: DatabaseHandle;
  cache?: Pick<CacheHandle, "del" | "deleteByPattern">;
  workDir?: string;
  storage?: WorkerStorageConfig;
  registerSignals?: boolean;
  pipelineRunner?: (options: TranscodePipelineOptions) => Promise<TranscodePipelineResult>;
  metadataRunner?: (options: MetadataClassificationJobOptions) => Promise<{ labels: string[] }>;
}

export interface TranscodeWorkerHandle {
  worker: Worker<TranscodeJobPayload | MetadataClassificationJobPayload>;
  close: () => Promise<void>;
}

export function isMetadataClassificationJob(
  data: unknown,
): data is MetadataClassificationJobPayload {
  return MetadataClassificationJobPayloadSchema.safeParse(data).success;
}

export function registerGracefulShutdown(handle: TranscodeWorkerHandle): void {
  const onSignal = async () => {
    try {
      await handle.close();
    } catch {
      // Ignore errors on process shutdown
    }
  };

  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
}

export function createTranscodeWorker(options: TranscodeWorkerOptions): TranscodeWorkerHandle {
  const {
    redisUrl,
    queueName = "media-transcode-queue",
    concurrency = 2,
    dbHandle,
    workDir = "/tmp/streamflow-worker",
    registerSignals = false,
    pipelineRunner = executeTranscodePipeline,
    metadataRunner = runMetadataClassificationJob,
  } = options;

  const parsedRedisUrl = new URL(redisUrl);

  const worker = new Worker<TranscodeJobPayload | MetadataClassificationJobPayload>(
    queueName,
    async (job: Job<TranscodeJobPayload | MetadataClassificationJobPayload>) => {
      if (isMetadataClassificationJob(job.data)) {
        return metadataRunner({
          ...(job.data as MetadataClassificationJobPayload),
          dbHandle,
          storage: options.storage,
          workDir,
        });
      }

      const { mediaId, sourceAssetId, profileVersion, sourceObjectKey } =
        job.data as TranscodeJobPayload;
      const db = dbHandle.db;

      // 1. Check if job record exists in DB
      const [jobRecord] = await db
        .select()
        .from(transcodeJobsTable)
        .where(
          and(
            eq(transcodeJobsTable.mediaId, mediaId),
            eq(transcodeJobsTable.sourceAssetId, sourceAssetId),
            eq(transcodeJobsTable.profileVersion, profileVersion),
          ),
        )
        .limit(1);

      if (!jobRecord) {
        throw new Error(`Transcode job not found in DB for media: ${mediaId}`);
      }

      // Idempotency check: if already COMPLETED, skip
      if (jobRecord.status === "COMPLETED") {
        if (options.cache) await invalidatePublicMediaCache(options.cache, mediaId);
        return { success: true, alreadyCompleted: true };
      }

      // Update attempts and mark as PROCESSING
      await db
        .update(transcodeJobsTable)
        .set({
          status: "PROCESSING",
          progressPercent: 0,
          errorMessage: null,
          attempts: (jobRecord.attempts || 0) + 1,
          updatedAt: new Date(),
        })
        .where(eq(transcodeJobsTable.id, jobRecord.id));

      let result: TranscodePipelineResult;
      try {
        result = await pipelineRunner({
          dbHandle,
          jobId: jobRecord.id,
          sourceFilePath: sourceObjectKey,
          sourceObjectKey,
          storage: options.storage,
          workDir,
        });

        if (!result.success) {
          if (result.isUnrecoverable) {
            throw new UnrecoverableError(result.error || "Unrecoverable transcode error");
          }
          throw new Error(result.error || "Transcode pipeline failed");
        }
      } catch (err: unknown) {
        const error = err as Error;
        const errorMessage = error?.message || "Transcode error";
        const isUnrecoverable =
          err instanceof UnrecoverableError ||
          (err as { name?: string })?.name === "UnrecoverableError" ||
          errorMessage.toLowerCase().includes("unreadable") ||
          errorMessage.toLowerCase().includes("moov atom") ||
          errorMessage.toLowerCase().includes("invalid or unreadable");

        await db
          .update(transcodeJobsTable)
          .set({
            status: "FAILED",
            errorMessage,
            updatedAt: new Date(),
          })
          .where(eq(transcodeJobsTable.id, jobRecord.id));

        if (isUnrecoverable) {
          const unrecov = new UnrecoverableError(errorMessage);
          unrecov.name = "UnrecoverableError";
          throw unrecov;
        }

        throw err;
      }
      if (options.cache) await invalidatePublicMediaCache(options.cache, mediaId);
      return result;
    },
    {
      connection: {
        host: parsedRedisUrl.hostname,
        port: Number(parsedRedisUrl.port) || 6379,
        password: parsedRedisUrl.password || undefined,
        maxRetriesPerRequest: null,
      },
      concurrency,
    },
  );

  worker.on("error", () => {
    // Suppress unhandled redis connection error crashes
  });

  const handle: TranscodeWorkerHandle = {
    worker,
    close: async () => {
      await worker.close();
    },
  };

  if (registerSignals) {
    registerGracefulShutdown(handle);
  }

  return handle;
}
