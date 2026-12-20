import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { getCreatorAnalytics } from "../src/creator-analytics-repository.js";
import { runMigrations } from "../src/migrate.js";
import { processAnalyticsEventAtomic } from "../src/queries.js";
import { mediaTable, usersTable } from "../src/schema.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

const DAY_MS = 86_400_000;

describe("creator analytics projection and owner-scoped reports", () => {
  let fixture: TestDatabaseInstance;
  let handle: DatabaseHandle;
  let today: Date;
  const atDay = (offset: number) => new Date(today.getTime() + offset * DAY_MS);

  beforeAll(async () => {
    fixture = await startTestDatabase();
    await runMigrations(fixture.databaseUrl);
    handle = createDatabase(fixture.databaseUrl);
  }, 60_000);

  afterAll(async () => {
    if (handle) await handle.close();
    if (fixture) await fixture.cleanup();
  });

  beforeEach(async () => {
    await handle.client`TRUNCATE media, users, processed_events,
      trending_processed_events, creator_analytics_processed_events CASCADE`;
    const [clock] = await handle.client<{ today: string }[]>`
      SELECT (NOW() AT TIME ZONE 'UTC')::date::text AS today
    `;
    today = new Date(`${clock.today}T00:00:00.000Z`);
    await activate(atDay(-40));
  });

  async function activate(date: Date) {
    await handle.client`
      UPDATE analytics_projection_state
      SET collection_started_at = ${date.toISOString()}::timestamptz
      WHERE projection_name IN ('creator_analytics', 'creator_watch_time')
    `;
  }

  async function media(ownerId = randomUUID(), deletedAt: Date | null = null) {
    await handle.db
      .insert(usersTable)
      .values({ id: ownerId, email: `${ownerId}@creator.test`, passwordHash: "fixture" })
      .onConflictDoNothing();
    const id = randomUUID();
    const [row] = await handle.db
      .insert(mediaTable)
      .values({ id, ownerId, type: "VIDEO", slug: `creator-${id}`, title: id, deletedAt })
      .returning();
    return row;
  }

  async function bucket(mediaId: string, offset: number, count: number) {
    await handle.client`
      INSERT INTO creator_analytics_daily (media_id, day, play_count)
      VALUES (${mediaId}::uuid, ${atDay(offset).toISOString().slice(0, 10)}::date, ${count})
    `;
  }

  function process(
    mediaId: string,
    timestamp = atDay(-1),
    eventId = randomUUID(),
    consumerGroup = "creator-analytics-test",
    eventType = "playback.started",
    watchedMs = 0,
  ) {
    return processAnalyticsEventAtomic(handle.client, {
      mediaId,
      timestamp,
      eventId,
      consumerGroup,
      eventType,
      watchedMs,
    });
  }

  it("preserves the activation date through repeated migration runs without backfilling", async () => {
    const ownerId = randomUUID();
    await media(ownerId);
    const before = await getCreatorAnalytics(handle, ownerId);
    await runMigrations(fixture.databaseUrl);
    const after = await getCreatorAnalytics(handle, ownerId);
    expect(after.collectionStartedAt).toBe(before.collectionStartedAt);
    expect(after.items[0]).toMatchObject({ playbackStarts7d: 0, playbackStarts30d: 0 });
  });

  it("counts seven and thirty inclusive UTC dates and moves both windows at midnight", async () => {
    const item = await media();
    for (const [day, count] of [
      [-30, 1000],
      [-29, 1],
      [-7, 2],
      [-6, 4],
      [0, 8],
      [1, 16],
    ]) {
      await bucket(item.id, day, count);
    }
    const before = await getCreatorAnalytics(handle, item.ownerId as string, {
      now: new Date(atDay(1).getTime() - 1),
    });
    expect(before.items[0]).toMatchObject({ playbackStarts7d: 12, playbackStarts30d: 15 });
    expect(before.sevenDayWindowStart).toBe(atDay(-6).toISOString());
    expect(before.thirtyDayWindowStart).toBe(atDay(-29).toISOString());
    const after = await getCreatorAnalytics(handle, item.ownerId as string, { now: atDay(1) });
    expect(after.items[0]).toMatchObject({ playbackStarts7d: 24, playbackStarts30d: 30 });
    expect(after.sevenDayWindowStart).toBe(atDay(-5).toISOString());
    expect(after.thirtyDayWindowStart).toBe(atDay(-28).toISOString());
  });

  it("reports partial collection windows until their exact UTC start is covered", async () => {
    const item = await media();
    const now = new Date(atDay(0).getTime() + 1000);
    await activate(new Date(atDay(-6).getTime() + 1));
    expect(await getCreatorAnalytics(handle, item.ownerId as string, { now })).toMatchObject({
      completeSevenDayWindow: false,
      completeThirtyDayWindow: false,
    });
    await activate(atDay(-6));
    expect(await getCreatorAnalytics(handle, item.ownerId as string, { now })).toMatchObject({
      completeSevenDayWindow: true,
      completeThirtyDayWindow: false,
    });
    await activate(atDay(-29));
    expect(await getCreatorAnalytics(handle, item.ownerId as string, { now })).toMatchObject({
      completeSevenDayWindow: true,
      completeThirtyDayWindow: true,
    });
  });

  it("returns only the owner's nondeleted content, including zero-count items", async () => {
    const ownerId = randomUUID();
    const owned = await media(ownerId);
    await media();
    const deleted = await media(ownerId, new Date());
    await bucket(deleted.id, 0, 19);
    const report = await getCreatorAnalytics(handle, ownerId);
    expect(report.items).toEqual([
      {
        mediaId: owned.id,
        title: owned.title,
        playbackStarts7d: 0,
        playbackStarts30d: 0,
        watchTimeMs7d: 0,
        watchTimeMs30d: 0,
      },
    ]);
    expect((await getCreatorAnalytics(handle, randomUUID())).items).toEqual([]);
  });

  it("does not overflow PostgreSQL's 32-bit integer range in a window total", async () => {
    const item = await media();
    await bucket(item.id, -1, 2_000_000_000);
    await bucket(item.id, 0, 2_000_000_000);
    expect((await getCreatorAnalytics(handle, item.ownerId as string)).items[0]).toMatchObject({
      playbackStarts7d: 4_000_000_000,
      playbackStarts30d: 4_000_000_000,
    });
  });

  it("projects one count through concurrent duplicates and replays across consumer groups", async () => {
    const item = await media();
    const eventId = randomUUID();
    const outcomes = await Promise.all([
      process(item.id, atDay(-1), eventId),
      process(item.id, atDay(-1), eventId),
      process(item.id, atDay(-1), eventId, "replacement-group"),
    ]);
    expect(outcomes.filter(({ processed }) => processed)).toHaveLength(2);
    expect((await getCreatorAnalytics(handle, item.ownerId as string)).items[0]).toMatchObject({
      playbackStarts7d: 1,
      playbackStarts30d: 1,
    });
  });

  it("uses the event's UTC date immediately before and at midnight", async () => {
    const item = await media();
    await process(item.id, new Date(atDay(0).getTime() - 1));
    await process(item.id, atDay(0));
    const rows = await handle.client`
      SELECT day::text, play_count::int AS count FROM creator_analytics_daily ORDER BY day
    `;
    expect([...rows]).toEqual([
      { day: atDay(-1).toISOString().slice(0, 10), count: 1 },
      { day: atDay(0).toISOString().slice(0, 10), count: 1 },
    ]);
  });

  it("counts the activation instant but excludes earlier starts and progress events", async () => {
    const item = await media();
    const activation = atDay(-1);
    await activate(activation);
    await process(item.id, new Date(activation.getTime() - 1));
    await process(item.id, activation);
    await process(item.id, activation, randomUUID(), "creator-analytics-test", "playback.progress");
    expect((await getCreatorAnalytics(handle, item.ownerId as string)).items[0]).toMatchObject({
      playbackStarts7d: 1,
      playbackStarts30d: 1,
    });
  });

  it("remembers a rejected future event so later replay cannot revive it", async () => {
    const item = await media();
    const eventId = randomUUID();
    const future = atDay(1);
    await process(item.id, future, eventId);
    const [guard] = await handle.client`
      SELECT occurred_at FROM creator_analytics_processed_events WHERE event_id = ${eventId}::uuid
    `;
    expect(new Date(guard?.occurred_at)).toEqual(future);
    // Even a replay whose timestamp is corrected must not turn an ignored ID into a play.
    await process(item.id, atDay(-1), eventId, "replacement-group");
    expect((await getCreatorAnalytics(handle, item.ownerId as string)).items[0]).toMatchObject({
      playbackStarts7d: 0,
      playbackStarts30d: 0,
    });
  });

  it("prunes expired buckets and guards without removing or recounting the oldest valid day", async () => {
    const item = await media();
    await bucket(item.id, -30, 99);
    const expiredId = randomUUID();
    await handle.client`
      INSERT INTO creator_analytics_processed_events (event_id, occurred_at)
      VALUES (${expiredId}::uuid, ${atDay(-30).toISOString()}::timestamptz)
    `;
    const boundaryId = randomUUID();
    await process(item.id, atDay(-29), boundaryId);
    await process(item.id, atDay(-29), boundaryId, "replacement-group");
    await process(item.id, atDay(-30), expiredId, "replacement-group");
    const buckets = await handle.client`
      SELECT day::text, play_count::int AS count FROM creator_analytics_daily
    `;
    expect([...buckets]).toEqual([{ day: atDay(-29).toISOString().slice(0, 10), count: 1 }]);
    const guards = await handle.client`SELECT event_id FROM creator_analytics_processed_events`;
    expect([...guards]).toEqual([{ event_id: boundaryId }]);
  });

  it("rolls back projection guards and counts with the event transaction on failure", async () => {
    const eventId = randomUUID();
    await expect(process(randomUUID(), atDay(-1), eventId)).rejects.toThrow();
    for (const table of [
      "processed_events",
      "trending_processed_events",
      "creator_analytics_processed_events",
    ]) {
      const [row] = await handle.client`
        SELECT count(*)::int AS count FROM ${handle.client(table)} WHERE event_id = ${eventId}::uuid
      `;
      expect(row.count).toBe(0);
    }
  });

  it("projects watch time from progress events with global dedup and its own activation window", async () => {
    const item = await media();
    const watchActivation = atDay(-3);
    await handle.client`
      UPDATE analytics_projection_state
      SET collection_started_at = ${watchActivation.toISOString()}::timestamptz
      WHERE projection_name = 'creator_watch_time'
    `;

    // Before creator_watch_time activation -> ignored
    await process(
      item.id,
      new Date(watchActivation.getTime() - 1),
      randomUUID(),
      "creator-watch-test",
      "playback.progress",
      15_000,
    );

    // At/after activation in 7d window, replayed under same and different consumer groups
    const dupId = randomUUID();
    await process(item.id, atDay(-1), dupId, "creator-watch-test", "playback.progress", 12_000);
    await process(item.id, atDay(-1), dupId, "creator-watch-test", "playback.progress", 12_000);
    await process(item.id, atDay(-1), dupId, "replacement-group", "playback.progress", 12_000);

    // Additional valid progress event on another day in 7d window
    await process(
      item.id,
      watchActivation,
      randomUUID(),
      "creator-watch-test",
      "playback.progress",
      8_000,
    );

    const report = await getCreatorAnalytics(handle, item.ownerId as string, {
      now: new Date(atDay(0).getTime() + 1000),
    });
    expect(report).toMatchObject({
      completeSevenDayWindow: true,
      completeThirtyDayWindow: true,
      completeSevenDayWatchTimeWindow: false,
      completeThirtyDayWatchTimeWindow: false,
      watchTimeCollectionStartedAt: watchActivation.toISOString(),
    });
    expect(report.items[0]).toMatchObject({
      playbackStarts7d: 0,
      playbackStarts30d: 0,
      watchTimeMs7d: 20_000,
      watchTimeMs30d: 20_000,
    });
  });
});
