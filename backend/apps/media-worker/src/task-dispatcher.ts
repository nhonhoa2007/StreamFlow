import {
  type DatabaseHandle,
  type MediaTaskRow,
  claimMediaTasks,
  markMediaTaskDispatched,
} from "@streamflow/database";

export interface MediaTaskQueue {
  add(task: MediaTaskRow): Promise<void>;
}

export function bullConnectionFromUrl(redisUrl: string) {
  const url = new URL(redisUrl);
  const connection: {
    host: string;
    port: number;
    username?: string;
    password?: string;
    db?: number;
    tls?: Record<string, never>;
    maxRetriesPerRequest: null;
  } = {
    host: url.hostname,
    port: Number(url.port) || (url.protocol === "rediss:" ? 6380 : 6379),
    maxRetriesPerRequest: null,
  };
  if (url.username) connection.username = decodeURIComponent(url.username);
  if (url.password) connection.password = decodeURIComponent(url.password);
  if (url.pathname.length > 1) connection.db = Number(url.pathname.slice(1));
  if (url.protocol === "rediss:") connection.tls = {};
  return connection;
}

export interface MediaTaskDispatcherOptions {
  dbHandle: DatabaseHandle;
  queue: MediaTaskQueue;
  pollIntervalMs?: number;
  leaseMs?: number;
  clock?: () => Date;
}

export interface MediaTaskDispatcher {
  start(): void;
  close(): Promise<void>;
}

export function createMediaTaskDispatcher(
  options: MediaTaskDispatcherOptions,
): MediaTaskDispatcher {
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const leaseMs = options.leaseMs ?? 60_000;
  let timer: NodeJS.Timeout | undefined;
  let closed = false;
  let activePoll: Promise<void> | undefined;

  const poll = async () => {
    if (closed || activePoll) return;
    activePoll = dispatchBatch();
    try {
      await activePoll;
    } finally {
      activePoll = undefined;
      if (!closed) timer = setTimeout(poll, pollIntervalMs);
    }
  };

  const dispatchBatch = async () => {
    let tasks: MediaTaskRow[];
    try {
      tasks = await claimMediaTasks(options.dbHandle, {
        limit: 20,
        workerId: `dispatcher-${process.pid}`,
        leaseMs,
        now: options.clock?.(),
      });
    } catch {
      return;
    }

    for (const task of tasks) {
      if (!task.leaseToken) continue;
      try {
        await options.queue.add(task);
      } catch (error) {
        try {
          const now = options.clock?.() ?? new Date();
          const message =
            error instanceof Error ? error.message.slice(0, 4000) : "Queue dispatch failed";
          const retryAt = new Date(now.getTime() + pollIntervalMs + 1000).toISOString();
          await options.dbHandle.client`
            UPDATE media_tasks SET status = 'PENDING', available_at = ${retryAt}::timestamptz,
              lease_token = NULL, lease_expires_at = NULL,
              last_error = ${message}, updated_at = ${now.toISOString()}::timestamptz
            WHERE id = ${task.id}::uuid AND status = 'CLAIMED'
              AND lease_token = ${task.leaseToken}::uuid AND lease_expires_at > ${now.toISOString()}::timestamptz
          `;
        } catch {
          // Expired lease recovery will reclaim this task if persistence failed.
        }
        continue;
      }
      try {
        await markMediaTaskDispatched(options.dbHandle, task.id, task.leaseToken);
      } catch {
        // The worker can already be running. Keep its lease if dispatch succeeded.
      }
    }
  };

  return {
    start() {
      if (closed || timer || activePoll) return;
      void poll();
    },
    async close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await activePoll;
    },
  };
}
