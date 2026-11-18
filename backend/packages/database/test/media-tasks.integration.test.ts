import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import {
  claimMediaTasks,
  completeMediaTask,
  insertMediaTask,
} from "../src/media-task-repository.js";
import { runMigrations } from "../src/migrate.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

describe("durable media task leases", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
  }, 30_000);

  beforeEach(async () => {
    await db.client`DELETE FROM media_tasks`;
  });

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

  it("gives concurrent dispatchers disjoint claims", async () => {
    await Promise.all(Array.from({ length: 4 }, () => addTask()));
    const now = new Date(Date.now() + 1000);
    const [a, b] = await Promise.all([
      claimMediaTasks(db, { limit: 2, workerId: "a", leaseMs: 30_000, now }),
      claimMediaTasks(db, { limit: 2, workerId: "b", leaseMs: 30_000, now }),
    ]);
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    expect(new Set([...a, ...b].map((task) => task.id)).size).toBe(4);
    expect([...a, ...b].every((task) => task.leaseToken)).toBe(true);
  });

  it("reclaims expired leases and rejects stale fencing tokens", async () => {
    const id = await addTask();
    const firstTime = new Date(Date.now() + 1000);
    const [first] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "a",
      leaseMs: 1000,
      now: firstTime,
    });
    const [reclaimed] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "b",
      leaseMs: 30_000,
      now: new Date(firstTime.getTime() + 1001),
    });
    expect(reclaimed.id).toBe(id);
    expect(reclaimed.leaseToken).not.toBe(first.leaseToken);
    expect(reclaimed.attempts).toBe(0);
    const firstLeaseToken = first.leaseToken;
    const reclaimedLeaseToken = reclaimed.leaseToken;
    if (!firstLeaseToken || !reclaimedLeaseToken) throw new Error("Task lease token missing");
    await expect(
      db.client.begin((tx) => completeMediaTask(tx, id, firstLeaseToken)),
    ).rejects.toThrow("lease was lost");
    await db.client.begin((tx) => completeMediaTask(tx, id, reclaimedLeaseToken));
  });
});
