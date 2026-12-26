import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { runMigrations } from "../src/migrate.js";
import {
  startPlaybackSession,
  updatePlaybackProgressMonotonic,
} from "../src/playback-repository.js";
import { mediaTable, usersTable } from "../src/schema.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

describe("concurrent playback starts and progress", () => {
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

  async function createPlaybackFixture() {
    const userId = randomUUID();
    const mediaId = randomUUID();
    await db.db.insert(usersTable).values({
      id: userId,
      email: `${userId}@example.test`,
      passwordHash: "hash",
    });
    await db.db.insert(mediaTable).values({
      id: mediaId,
      type: "VIDEO",
      title: "Playback race fixture",
      slug: `playback-race-${mediaId}`,
    });
    return { userId, mediaId };
  }

  it("serializes a session start with the previous session's first progress update", async () => {
    const { userId, mediaId } = await createPlaybackFixture();
    const older = await startPlaybackSession(db.db, userId, mediaId);
    let firstProgress!: ReturnType<typeof updatePlaybackProgressMonotonic>;
    let nextStart!: ReturnType<typeof startPlaybackSession>;

    try {
      await db.client.begin(async (blocker) => {
        // Let progress read the sessions, then block its first progress insert.
        await blocker`LOCK TABLE playback_progress IN SHARE MODE`;
        firstProgress = updatePlaybackProgressMonotonic(
          db.client,
          older.sessionId,
          userId,
          100,
          12000,
        );
        void firstProgress.catch(() => {});
        await expect
          .poll(async () => {
            const waiting = await blocker`
            SELECT 1 FROM pg_locks WHERE relation = 'playback_progress'::regclass
              AND mode = 'RowExclusiveLock' AND NOT granted
          `;
            return waiting.length > 0;
          })
          .toBe(true);

        let startFinished = false;
        nextStart = startPlaybackSession(db.db, userId, mediaId).finally(() => {
          startFinished = true;
        });
        void nextStart.catch(() => {});
        await expect
          .poll(async () => {
            if (startFinished) return true;
            const waiting = await blocker`
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
          `;
            return waiting.length > 0;
          })
          .toBe(true);
      });
    } finally {
      await Promise.all([firstProgress, nextStart]);
    }

    const newer = await nextStart;
    expect(await firstProgress).toMatchObject({ status: "updated", positionMs: 12000 });
    expect(newer.positionMs).toBe(12000);
    await expect(
      updatePlaybackProgressMonotonic(db.client, newer.sessionId, userId, 1, 14000),
    ).resolves.toMatchObject({ status: "updated", positionMs: 14000, lastSequence: 1 });
    await expect(
      updatePlaybackProgressMonotonic(db.client, older.sessionId, userId, 101, 16000),
    ).resolves.toMatchObject({
      status: "ignored",
      reason: "superseded_session",
      positionMs: 14000,
    });
  });

  it.each(["older", "missing"] as const)(
    "lets the newest session reclaim progress with an %s active session",
    async (activeSession) => {
      const { userId, mediaId } = await createPlaybackFixture();
      const older = await startPlaybackSession(db.db, userId, mediaId);
      const newer = await startPlaybackSession(db.db, userId, mediaId);
      await db.client`
        INSERT INTO playback_progress (user_id, media_id, position_ms, last_sequence, active_session_id)
        VALUES (
          ${userId}::uuid,
          ${mediaId}::uuid,
          12000,
          100,
          ${activeSession === "older" ? older.sessionId : null}::uuid
        )
      `;

      await expect(
        updatePlaybackProgressMonotonic(db.client, newer.sessionId, userId, 1, 14000),
      ).resolves.toMatchObject({ status: "updated", lastSequence: 1, positionMs: 14000 });
      const [progress] = await db.client`
        SELECT active_session_id, last_sequence
        FROM playback_progress
        WHERE user_id = ${userId}::uuid AND media_id = ${mediaId}::uuid
      `;
      expect(progress).toMatchObject({ active_session_id: newer.sessionId, last_sequence: 1 });
    },
  );
});
