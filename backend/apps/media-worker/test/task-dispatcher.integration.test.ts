import { randomUUID } from "node:crypto";
import {
  type DatabaseHandle,
  type MediaTaskRow,
  claimMediaTasks,
  createDatabase,
  insertMediaTask,
  mediaTable,
  runMigrations,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { createObjectStore } from "@streamflow/storage";
import { Queue, QueueEvents } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMediaTaskWorker } from "../src/media-task-worker.js";
import {
  type MediaTaskQueue,
  bullConnectionFromUrl,
  createMediaTaskDispatcher,
} from "../src/task-dispatcher.js";
import { startTestRedis } from "./redis-test-helper.js";

describe("durable media task dispatcher", () => {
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

  async function addTask() {
    const uploadSessionId = randomUUID();
    return db.client.begin((tx) =>
      insertMediaTask(tx, {
        kind: "DELETE",
        uploadSessionId,
        privatePrefixes: [],
        publicPrefixes: [],
      }),
    );
  }

  it("dispatches a claimed durable task to the queue", async () => {
    const id = await addTask();
    let receivedId: string | undefined;
    let resolveDispatch!: () => void;
    const dispatched = new Promise<void>((resolve) => {
      resolveDispatch = resolve;
    });
    const queue: MediaTaskQueue = {
      async add(task) {
        receivedId = task.id;
        resolveDispatch();
      },
    };
    const dispatcher = createMediaTaskDispatcher({ dbHandle: db, queue, pollIntervalMs: 10 });
    dispatcher.start();
    await Promise.race([
      dispatched,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("task was not dispatched")), 3000),
      ),
    ]);
    await dispatcher.close();
    expect(receivedId).toBe(id);
    const [row] =
      await db.client`SELECT status, lease_token FROM media_tasks WHERE id = ${id}::uuid`;
    expect(row.status).toBe("CLAIMED");
    expect(row.lease_token).toBeTruthy();
  });

  it("returns a task to delayed retry state when the queue is unavailable", async () => {
    const id = await addTask();
    let rejectDispatch!: () => void;
    const failed = new Promise<void>((resolve) => {
      rejectDispatch = resolve;
    });
    const queue: MediaTaskQueue = {
      async add() {
        rejectDispatch();
        throw new Error("Redis unavailable");
      },
    };
    const dispatcher = createMediaTaskDispatcher({
      dbHandle: db,
      queue,
      pollIntervalMs: 10,
      clock: () => new Date(),
    });
    dispatcher.start();
    await Promise.race([
      failed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("queue failure was not observed")), 3000),
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await dispatcher.close();
    const [row] =
      await db.client`SELECT status, attempts, last_error, available_at > now() AS delayed FROM media_tasks WHERE id = ${id}::uuid`;
    expect(row.status).toBe("PENDING");
    expect(row.last_error).toBe("Redis unavailable");
    expect(row.delayed).toBe(true);
    expect(row.attempts).toBe(0);
  });

  it("starts only one execution when Redis delivers a dispatch lease twice", async () => {
    await db.client`DELETE FROM media_tasks`;
    const [media] = await db.db
      .insert(mediaTable)
      .values({
        type: "AUDIO",
        title: "Durable invalidation",
        slug: `durable-invalidation-${randomUUID()}`,
      })
      .returning();
    const taskId = await db.client.begin((tx) =>
      insertMediaTask(tx, { kind: "INVALIDATE_CACHE", mediaId: media.id }),
    );
    const [task] = await claimMediaTasks(db, { limit: 1, workerId: "test", leaseMs: 30_000 });
    expect(task.attempts).toBe(0);

    const redis = await startTestRedis();
    const queueName = `durable-media-tasks-${randomUUID()}`;
    const connection = bullConnectionFromUrl(redis.redisUrl);
    const queue = new Queue<MediaTaskRow>(queueName, { connection });
    const events = new QueueEvents(queueName, { connection });
    const store = createObjectStore({
      endpoint: "http://127.0.0.1:9000",
      privateBucket: "private-test",
      publicBucket: "public-test",
      accessKeyId: "unused",
      secretAccessKey: "unused",
    });
    const invalidated: string[] = [];
    const worker = createMediaTaskWorker({
      redisUrl: redis.redisUrl,
      queueName,
      dbHandle: db,
      store,
      privateBucket: "private-test",
      publicBucket: "public-test",
      async invalidateMedia(mediaId) {
        invalidated.push(mediaId);
      },
    });
    try {
      await events.waitUntilReady();
      const first = await queue.add("invalidate-cache", task, { jobId: "first" });
      const duplicate = await queue.add("invalidate-cache", task, { jobId: "duplicate" });
      await Promise.all([
        first.waitUntilFinished(events, 5_000),
        duplicate.waitUntilFinished(events, 5_000),
      ]);
      expect(invalidated).toEqual([media.id]);
      const [row] =
        await db.client`SELECT status, attempts FROM media_tasks WHERE id = ${taskId}::uuid`;
      expect(row).toEqual({ status: "DONE", attempts: 1 });
    } finally {
      await Promise.all([worker.close(), queue.close(), events.close()]);
      await redis.cleanup();
    }
  }, 15_000);
});
