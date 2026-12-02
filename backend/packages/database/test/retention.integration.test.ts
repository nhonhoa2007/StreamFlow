import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../src/client.js";
import {
  createDatabase,
  getRecommendationRetentionMetrics,
  recordDiscoveryInteraction,
  recordPlaybackReturn,
  recordRecommendationExposure,
  runMigrations,
} from "../src/index.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

const DAY = 86_400_000;
const VERSION = "local-v1";
const key = (digit: string) => digit.repeat(64);
const time = (value: string) => new Date(value);

describe("recommendation retention repository", () => {
  let testDb: TestDatabaseInstance;
  let handle: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    handle = createDatabase(testDb.databaseUrl);
  }, 60_000);

  afterAll(async () => {
    if (handle) await handle.close();
    if (testDb) await testDb.cleanup();
  });

  beforeEach(async () => {
    await handle.client`TRUNCATE recommendation_retention_daily, recommendation_retention_exposures`;
  });

  const exposure = (
    retentionKey: string,
    experiment: "control" | "treatment",
    observedAt: Date,
    experimentVersion = VERSION,
  ) =>
    recordRecommendationExposure(handle.client, {
      retentionKey,
      experimentVersion,
      experiment,
      observedAt,
    });

  it("counts only exact UTC D+7 returns; D+6 and D+8 do not qualify", async () => {
    const d7 = key("1");
    const d6 = key("2");
    const d8 = key("3");
    await exposure(d7, "control", time("2026-11-24T23:59:00.000Z"));
    await exposure(d6, "control", time("2026-11-24T00:00:00.000Z"));
    await exposure(d8, "control", time("2026-11-24T00:00:00.000Z"));
    await recordPlaybackReturn(handle.client, {
      retentionKey: d7,
      observedAt: time("2026-12-01T00:00:00.000Z"),
    });
    await recordPlaybackReturn(handle.client, {
      retentionKey: d6,
      observedAt: time("2026-11-30T23:59:59.999Z"),
    });
    await recordPlaybackReturn(handle.client, {
      retentionKey: d8,
      observedAt: time("2026-12-02T00:00:00.000Z"),
    });

    const metrics = await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-03T00:00:00.000Z"),
      experimentVersion: VERSION,
    });
    expect(metrics.cohorts).toEqual([
      expect.objectContaining({
        exposureDay: "2026-11-24",
        experiment: "control",
        eligibleExposures: 3,
        d7Returns: 1,
        d7Rate: 1 / 3,
        matured: true,
      }),
    ]);
  });

  it("deduplicates exposures, returns, and concurrent playback callbacks", async () => {
    const retentionKey = key("4");
    const insertionAttempts = await Promise.all(
      Array.from({ length: 6 }, () =>
        exposure(retentionKey, "treatment", time("2026-11-24T08:00:00.000Z")),
      ),
    );
    expect(insertionAttempts.filter(({ recorded }) => recorded)).toHaveLength(1);
    await exposure(retentionKey, "control", time("2026-11-24T09:00:00.000Z"));
    await Promise.all(
      Array.from({ length: 6 }, () =>
        recordPlaybackReturn(handle.client, {
          retentionKey,
          observedAt: time("2026-12-01T10:00:00.000Z"),
        }),
      ),
    );
    const metrics = await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-02T00:00:00.000Z"),
      experimentVersion: VERSION,
    });
    expect(metrics.cohorts).toEqual([
      expect.objectContaining({
        experiment: "treatment",
        eligibleExposures: 1,
        d7Returns: 1,
        d7Rate: 1,
        matured: true,
      }),
    ]);
  });

  it("keeps immature and future exposures out of eligible denominators", async () => {
    const immature = key("5");
    const future = key("6");
    await exposure(immature, "control", time("2026-11-25T00:00:00.000Z"));
    await exposure(future, "treatment", time("2026-12-03T00:00:00.000Z"));
    await recordPlaybackReturn(handle.client, {
      retentionKey: immature,
      observedAt: time("2026-12-02T12:00:00.000Z"),
    });
    expect(
      await recordPlaybackReturn(handle.client, {
        retentionKey: future,
        observedAt: time("2026-12-02T12:00:00.000Z"),
      }),
    ).toEqual({ recorded: false });

    const metrics = await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-02T12:00:00.000Z"),
      experimentVersion: VERSION,
    });
    expect(metrics.cohorts).toEqual([
      expect.objectContaining({
        exposureDay: "2026-11-25",
        eligibleExposures: 0,
        d7Returns: 0,
        d7Rate: null,
        matured: false,
      }),
    ]);
    expect(metrics.cohorts.some(({ exposureDay }) => exposureDay === "2026-12-03")).toBe(false);
    expect(metrics.windowStart).toBe("2026-11-03T00:00:00.000Z");
    expect(metrics.windowEnd).toBe("2026-12-03T00:00:00.000Z");
  });

  it("settles control and treatment separately by experiment period", async () => {
    await exposure(key("7"), "control", time("2026-11-24T00:00:00.000Z"));
    await exposure(key("8"), "treatment", time("2026-11-24T00:00:00.000Z"));
    await exposure(key("9"), "treatment", time("2026-11-24T00:00:00.000Z"), "local-v2");
    const metrics = await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-02T00:00:00.000Z"),
      experimentVersion: VERSION,
    });
    expect(metrics.cohorts).toEqual([
      expect.objectContaining({
        experiment: "control",
        eligibleExposures: 1,
        d7Returns: 0,
        d7Rate: 0,
        matured: true,
      }),
      expect.objectContaining({
        experiment: "treatment",
        eligibleExposures: 1,
        d7Returns: 0,
        d7Rate: 0,
        matured: true,
      }),
    ]);
  });

  it("retains settled membership and stores no raw identity or foreign-key columns", async () => {
    await exposure(key("a"), "control", time("2026-11-24T00:00:00.000Z"));
    await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-02T00:00:00.000Z"),
      experimentVersion: VERSION,
    });
    await getRecommendationRetentionMetrics(handle, {
      now: time("2026-12-03T00:00:00.000Z"),
      experimentVersion: VERSION,
    });
    const [membership] = await handle.client`
      SELECT count(*)::integer AS count, count(settled_at)::integer AS settled
      FROM recommendation_retention_exposures
    `;
    expect(membership).toEqual({ count: 1, settled: 1 });
    const columns = await handle.client<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name IN ('recommendation_retention_exposures', 'recommendation_retention_daily')
    `;
    expect(columns.map(({ column_name }) => column_name)).not.toEqual(
      expect.arrayContaining([
        "user_id",
        "account_id",
        "email",
        "media_id",
        "session_id",
        "ip_address",
      ]),
    );
    const foreignKeys = await handle.client<{ count: number }[]>`
      SELECT count(*)::integer AS count FROM information_schema.table_constraints
      WHERE constraint_type = 'FOREIGN KEY'
        AND table_name IN ('recommendation_retention_exposures', 'recommendation_retention_daily')
    `;
    expect(foreignKeys[0]?.count).toBe(0);
  });

  it("rolls back an impression when its retention exposure cannot be recorded", async () => {
    const eventId = randomUUID();
    await expect(
      recordDiscoveryInteraction(handle.client, {
        eventId,
        viewId: randomUUID(),
        source: "trending",
        type: "impression",
        experiment: "control",
        retentionExposure: {
          retentionKey: "not-a-retention-key",
          experimentVersion: VERSION,
          observedAt: time("2026-11-24T00:00:00.000Z"),
        },
      }),
    ).rejects.toThrow("INVALID_RECOMMENDATION_RETENTION_KEY");
    const events = await handle.client<{ count: number }[]>`
      SELECT count(*)::integer AS count FROM discovery_events WHERE event_id = ${eventId}::uuid
    `;
    expect(events[0]?.count).toBe(0);
  });
});
