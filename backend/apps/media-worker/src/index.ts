import { pathToFileURL } from "node:url";
import { createCacheClient, invalidatePublicMediaCache } from "@streamflow/cache";
import {
  LOCAL_PRIVATE_MEDIA_BUCKET,
  LOCAL_PUBLIC_MEDIA_BUCKET,
  parseServiceEnv,
} from "@streamflow/config";
import {
  type MediaTaskRow,
  cleanupExpiredUploadSessions,
  createDatabase,
} from "@streamflow/database";
import { createObjectStore } from "@streamflow/storage";
import { Queue } from "bullmq";
import { purgeCloudflarePrefixes } from "./cloudflare-cache.js";
import { createMediaTaskWorker } from "./media-task-worker.js";
import { bullConnectionFromUrl, createMediaTaskDispatcher } from "./task-dispatcher.js";
import { startUploadCleanupScheduler } from "./upload-cleanup-scheduler.js";

export * from "./probe.util.js";
export * from "./ladder.util.js";
export * from "./ffmpeg.util.js";
export * from "./transcode-pipeline.js";
export * from "./worker.js";
export * from "./metadata-job.js";
export * from "./media-task-processing.js";
export * from "./media-task-worker.js";
export * from "./publication-worker.js";
export * from "./cleanup-worker.js";
export * from "./task-dispatcher.js";

async function main() {
  const config = parseServiceEnv(process.env, { requireStorage: true });
  const dbHandle = createDatabase(config.DATABASE_URL);
  const cache = createCacheClient(config.REDIS_URL);
  const provider = config.STORAGE_PROVIDER ?? "minio";
  const privateBucket = config.STORAGE_PRIVATE_BUCKET_NAME ?? LOCAL_PRIVATE_MEDIA_BUCKET;
  const publicBucket = config.STORAGE_BUCKET_NAME ?? LOCAL_PUBLIC_MEDIA_BUCKET;
  const store = createObjectStore({
    provider,
    endpoint: config.STORAGE_ENDPOINT ?? "http://127.0.0.1:9000",
    privateBucket,
    publicBucket,
    publicUrl: config.STORAGE_PUBLIC_URL,
    accessKeyId: config.STORAGE_ACCESS_KEY_ID ?? "minioadmin",
    secretAccessKey: config.STORAGE_SECRET_ACCESS_KEY ?? "minioadmin",
  });
  const zoneId = config.CLOUDFLARE_ZONE_ID;
  const apiToken = config.CLOUDFLARE_API_TOKEN;
  const publicUrl = config.STORAGE_PUBLIC_URL;
  const purgePublicKeys =
    zoneId && apiToken && publicUrl
      ? (prefixes: string[]) => purgeCloudflarePrefixes({ zoneId, apiToken, publicUrl, prefixes })
      : provider === "minio"
        ? async () => {}
        : undefined;

  const shutdownController = new AbortController();
  const worker = createMediaTaskWorker({
    redisUrl: config.REDIS_URL,
    queueName: config.MEDIA_TASK_QUEUE_NAME,
    concurrency: config.TRANSCODE_CONCURRENCY,
    maxProcessingAttempts: config.TRANSCODE_MAX_ATTEMPTS,
    dbHandle,
    store,
    privateBucket,
    publicBucket,
    purgePublicKeys,
    invalidateMedia: (mediaId) =>
      invalidatePublicMediaCache(
        {
          async del(...keys) {
            await cache.redis.del(...keys);
          },
          async deleteByPattern(pattern) {
            let deleted = 0;
            for await (const batch of cache.redis.scanStream({ match: pattern, count: 100 })) {
              const keys = batch as string[];
              if (keys.length) deleted += await cache.redis.del(...keys);
            }
            return deleted;
          },
        },
        mediaId,
      ),
    maxVideoDurationSeconds: config.UPLOAD_MAX_VIDEO_DURATION_SECONDS,
    maxAudioDurationSeconds: config.UPLOAD_MAX_AUDIO_DURATION_SECONDS,
    shutdownSignal: shutdownController.signal,
  });

  const taskQueue = new Queue<MediaTaskRow>(config.MEDIA_TASK_QUEUE_NAME, {
    connection: {
      ...bullConnectionFromUrl(config.REDIS_URL),
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      commandTimeout: 3_000,
    },
  });
  taskQueue.on("error", () => {});
  let queueIsReady = () => false;
  void taskQueue.getBackend().client.then(
    (client) => {
      queueIsReady = () => client.status === "ready";
    },
    () => {},
  );
  const dispatcher = createMediaTaskDispatcher({
    dbHandle,
    leaseMs: 5 * 60_000,
    queue: {
      async add(task) {
        if (!queueIsReady()) throw new Error("Redis is unavailable for media task dispatch");
        const kind = task.kind.toLowerCase();
        await taskQueue.add(kind, task, {
          jobId: `${kind}-${task.id}-${task.leaseToken}`,
          removeOnComplete: 100,
          removeOnFail: true,
        });
      },
    },
  });
  dispatcher.start();
  const stopUploadCleanup = startUploadCleanupScheduler(
    () => cleanupExpiredUploadSessions(dbHandle),
    60_000,
    (error) => console.error("Failed to clean up expired upload sessions:", error),
  );

  let shuttingDown = false;
  const close = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const stopWorker = worker.close();
    shutdownController.abort(new Error("Media worker is shutting down"));
    try {
      await Promise.allSettled([stopWorker, stopUploadCleanup(), dispatcher.close()]);
      await taskQueue.close();
    } finally {
      await Promise.allSettled([cache.close(), dbHandle.close()]);
    }
  };
  process.once("SIGTERM", () => void close());
  process.once("SIGINT", () => void close());
  console.log("StreamFlow Media Worker started.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error("Failed to start Media Worker:", err);
    process.exit(1);
  });
}
