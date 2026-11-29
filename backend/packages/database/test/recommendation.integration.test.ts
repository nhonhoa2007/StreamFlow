import { randomUUID } from "node:crypto";
import { type DiscoverySource, RecommendationMetricsResponseSchema } from "@streamflow/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import {
  recordDiscoveryInteraction,
  recordDiscoveryPlayback,
} from "../src/discovery-repository.js";
import { runMigrations } from "../src/migrate.js";
import { startPlaybackSession } from "../src/playback-repository.js";
import {
  getPersonalizedRecommendations,
  getRecommendationMetrics,
  recordRecommendationRequest,
} from "../src/recommendation-repository.js";
import {
  favoritesTable,
  mediaAssetsTable,
  mediaTable,
  playbackProgressTable,
  usersTable,
} from "../src/schema.js";
import {
  type TestDatabaseInstance,
  publishMediaFixture,
  startTestDatabase,
} from "./test-helper.js";

const DAY = 86_400_000;

describe("bounded account recommendations and pilot counters", () => {
  let testDb: TestDatabaseInstance;
  let handle: DatabaseHandle;
  const now = new Date();
  const yesterday = new Date(now.getTime() - DAY);
  const feed = (userId: string) => getPersonalizedRecommendations(handle, { userId, now });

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
    await handle.client`TRUNCATE media, users, discovery_events, recommendation_feed_requests CASCADE`;
  });

  async function account() {
    const [user] = await handle.db
      .insert(usersTable)
      .values({ email: `${randomUUID()}@example.test`, passwordHash: "fixture-only" })
      .returning();
    return user.id;
  }

  async function media(
    labels: string[],
    options: { id?: string; publishedAt?: Date | null; published?: boolean } = {},
  ) {
    const id = options.id ?? randomUUID();
    const [item] = await handle.db
      .insert(mediaTable)
      .values({
        id,
        type: "VIDEO",
        title: `Recommendation ${id}`,
        slug: `recommendation-${id}`,
        classificationLabels: labels,
        publishedAt: options.publishedAt === undefined ? yesterday : options.publishedAt,
      })
      .returning();
    if (options.published !== false) await publishMediaFixture(handle.db, id);
    return item;
  }

  const favorite = (userId: string, mediaId: string, createdAt = yesterday) =>
    handle.db.insert(favoritesTable).values({ userId, mediaId, createdAt });
  const history = (userId: string, mediaId: string, updatedAt = yesterday, positionMs = 1_000) =>
    handle.db.insert(playbackProgressTable).values({ userId, mediaId, updatedAt, positionMs });

  it("keeps a new account empty for the API fallback instead of borrowing another account's signals", async () => {
    const alice = await account();
    const bob = await account();
    const seed = await media(["jazz"]);
    await media(["jazz"]);
    await favorite(alice, seed.id);
    expect(await feed(bob)).toEqual({ items: [], hasSignals: false });
    expect(await feed(randomUUID())).toEqual({ items: [], hasSignals: false });
  });

  it("gives two accounts different matches from their own recent viewing histories", async () => {
    const alice = await account();
    const bob = await account();
    const jazzSeed = await media(["jazz"]);
    const rockSeed = await media(["rock"]);
    const jazz = await media(["jazz"]);
    const rock = await media(["rock"]);
    await history(alice, jazzSeed.id);
    await history(bob, rockSeed.id);
    expect((await feed(alice)).items.map((item) => item.id)).toEqual(
      expect.arrayContaining([jazz.id]),
    );
    expect((await feed(alice)).items.map((item) => item.id)).not.toContain(rock.id);
    expect((await feed(bob)).items.map((item) => item.id)).toContain(rock.id);
    expect((await feed(bob)).items.map((item) => item.id)).not.toContain(jazz.id);
    expect((await feed(alice)).items.map((item) => item.id)).not.toContain(jazzSeed.id);
  });

  it("weights favorites above history and counts a repeated label only once per seed/candidate", async () => {
    const user = await account();
    const favoriteSeed = await media(["jazz", "jazz"]);
    const historySeed = await media(["rock"]);
    const favoriteMatch = await media(["jazz"]);
    const repeatMatch = await media(["rock", "rock", "rock", "rock"]);
    await favorite(user, favoriteSeed.id);
    await history(user, historySeed.id);
    expect((await feed(user)).items.map((item) => item.id)).toEqual([
      favoriteMatch.id,
      repeatMatch.id,
    ]);
  });

  it("uses positive progress inside the last 30 days and excludes future timestamps", async () => {
    const user = await account();
    const old = await media(["old"]);
    const future = await media(["future"]);
    const zero = await media(["zero"]);
    const boundary = await media(["boundary"]);
    const match = await media(["boundary"]);
    await history(user, old.id, new Date(now.getTime() - 30 * DAY - 1));
    await history(user, future.id, new Date(now.getTime() + 1));
    await history(user, zero.id, yesterday, 0);
    await history(user, boundary.id, new Date(now.getTime() - 30 * DAY));
    expect((await feed(user)).items.map((item) => item.id)).toEqual([match.id]);
  });

  it("ignores hidden, unplayable, invalid-label and future-favorite seeds", async () => {
    const user = await account();
    const hidden = await media(["hidden"], { published: false });
    const unplayable = await media(["unplayable"]);
    const invalid = await media(["NOT VALID", "x".repeat(65)]);
    const future = await media(["future"]);
    await handle.db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.mediaId, unplayable.id));
    await favorite(user, hidden.id);
    await favorite(user, unplayable.id);
    await favorite(user, invalid.id);
    await favorite(user, future.id, new Date(now.getTime() + 1));
    await media(["hidden", "unplayable", "future"]);
    expect(await feed(user)).toEqual({ items: [], hasSignals: false });
  });

  it("distinguishes valid preferences without a new match from an account without signals", async () => {
    const user = await account();
    const seed = await media(["jazz"]);
    await favorite(user, seed.id);
    expect(await feed(user)).toEqual({ items: [], hasSignals: true });
  });

  it("caps favorite and history signals at 50 newest eligible titles each", async () => {
    const user = await account();
    const ignoredFavorite = await media(["ignored-favorite"]);
    const ignoredHistory = await media(["ignored-history"]);
    await favorite(user, ignoredFavorite.id, new Date(now.getTime() - 2 * DAY));
    await history(user, ignoredHistory.id, new Date(now.getTime() - 2 * DAY));
    for (let i = 0; i < 50; i++) {
      const seed = await media(["current"]);
      await favorite(user, seed.id);
      await history(user, seed.id);
    }
    await media(["ignored-favorite"]);
    await media(["ignored-history"]);
    const current = await media(["current"]);
    expect((await feed(user)).items.map((item) => item.id)).toEqual([current.id]);
  });

  it("caps labels at 16 per signal and retains 32 weighted preferences deterministically", async () => {
    const user = await account();
    for (let group = 0; group < 3; group++) {
      const seed = await media(
        Array.from({ length: 17 }, (_, index) => `tag-${group}-${String(index).padStart(2, "0")}`),
      );
      await favorite(user, seed.id);
    }
    const included = await media(["tag-0-00"]);
    await media(["tag-0-16"]);
    await media(["tag-2-00"]);
    expect((await feed(user)).items.map((item) => item.id)).toEqual([included.id]);
  });

  it("uses publication time then UUID for tied scores, with null dates last and a ten-item cap", async () => {
    const user = await account();
    const seed = await media(["jazz"]);
    await favorite(user, seed.id);
    for (let i = 1; i <= 12; i++) {
      await media(["jazz"], {
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        publishedAt: i === 12 ? null : yesterday,
      });
    }
    const result = (await feed(user)).items;
    expect(result).toHaveLength(10);
    expect(result[0].id).toBe("00000000-0000-4000-8000-000000000011");
    expect(result.at(-1)?.id).toBe("00000000-0000-4000-8000-000000000002");
    const newest = await media(["jazz"], { publishedAt: now });
    expect((await feed(user)).items[0].id).toBe(newest.id);
  });

  it.each(["deleted", "removed", "rejected", "failed", "unplayable", "old-run"])(
    "immediately excludes a %s candidate on its next read",
    async (reason) => {
      const user = await account();
      const seed = await media(["jazz"]);
      const match = await media(["jazz"]);
      await favorite(user, seed.id);
      expect((await feed(user)).items.map((item) => item.id)).toEqual([match.id]);
      if (reason === "deleted")
        await handle.db
          .update(mediaTable)
          .set({ deletedAt: now })
          .where(eq(mediaTable.id, match.id));
      if (reason === "removed")
        await handle.db
          .update(mediaTable)
          .set({ publicationStatus: "REMOVED" })
          .where(eq(mediaTable.id, match.id));
      if (reason === "rejected")
        await handle.db
          .update(mediaTable)
          .set({ moderationStatus: "REJECTED" })
          .where(eq(mediaTable.id, match.id));
      if (reason === "failed")
        await handle.db
          .update(mediaTable)
          .set({ processingStatus: "FAILED" })
          .where(eq(mediaTable.id, match.id));
      if (reason === "old-run")
        await handle.db
          .update(mediaTable)
          .set({ processingRunId: randomUUID() })
          .where(eq(mediaTable.id, match.id));
      if (reason === "unplayable")
        await handle.db.delete(mediaAssetsTable).where(eq(mediaAssetsTable.mediaId, match.id));
      expect((await feed(user)).items).toEqual([]);
    },
  );

  it("upserts concurrent pilot requests and reports request fallbacks separately by cohort", async () => {
    await Promise.all(
      Array.from({ length: 20 }, () =>
        recordRecommendationRequest(handle.client, {
          experiment: "treatment",
          source: "personalized",
          now,
        }),
      ),
    );
    await recordRecommendationRequest(handle.client, {
      experiment: "treatment",
      source: "recent",
      now,
    });
    await recordRecommendationRequest(handle.client, {
      experiment: "control",
      source: "trending",
      now,
    });
    const result = RecommendationMetricsResponseSchema.parse(
      await getRecommendationMetrics(handle, { now }),
    );
    expect(result.variants[0]).toMatchObject({
      experiment: "control",
      requests: 1,
      fallbackRequests: 1,
      fallbackRate: 1,
    });
    expect(result.variants[1]).toMatchObject({
      experiment: "treatment",
      requests: 21,
      fallbackRequests: 1,
      fallbackRate: 1 / 21,
    });
  });

  it("separates cohort interactions, excludes legacy events, and preserves playback idempotency", async () => {
    const user = await account();
    const item = await media(["jazz"]);
    for (const experiment of ["control", "treatment"] as const) {
      const viewId = randomUUID();
      const source: DiscoverySource = experiment === "control" ? "trending" : "personalized";
      const impression = {
        eventId: randomUUID(),
        viewId,
        source,
        experiment,
        type: "impression" as const,
      };
      expect(await recordDiscoveryInteraction(handle.client, impression)).toEqual({
        recorded: true,
      });
      expect(
        await recordDiscoveryInteraction(handle.client, { ...impression, eventId: randomUUID() }),
      ).toEqual({ recorded: false });
      await recordDiscoveryInteraction(handle.client, {
        eventId: randomUUID(),
        viewId,
        source,
        experiment,
        type: "selection",
        mediaId: item.id,
      });
      const session = await startPlaybackSession(handle.db, user, item.id);
      const playback = {
        eventId: randomUUID(),
        viewId,
        source,
        experiment,
        userId: user,
        sessionId: session.sessionId,
        allowedMediaIds: [item.id],
      };
      expect(await recordDiscoveryPlayback(handle.client, playback)).toEqual({ recorded: true });
      expect(
        await recordDiscoveryPlayback(handle.client, { ...playback, eventId: randomUUID() }),
      ).toEqual({ recorded: false });
    }
    await recordDiscoveryInteraction(handle.client, {
      eventId: randomUUID(),
      viewId: randomUUID(),
      source: "trending",
      type: "impression",
    });
    const result = await getRecommendationMetrics(handle);
    for (const variant of result.variants)
      expect(variant).toMatchObject({
        impressions: 1,
        selections: 1,
        playbackStarts: 1,
        playbackStartsPerImpression: 1,
        fallbackRate: null,
      });
  });

  it("uses seven UTC dates for request totals and rejects invalid experiment/source combinations", async () => {
    await recordRecommendationRequest(handle.client, {
      experiment: "treatment",
      source: "recent",
      now: new Date(now.getTime() - 7 * DAY),
    });
    await recordRecommendationRequest(handle.client, {
      experiment: "control",
      source: "recent",
      now: new Date(now.getTime() + DAY),
    });
    expect(
      (await getRecommendationMetrics(handle, { now })).variants.every(
        (variant) => variant.requests === 0,
      ),
    ).toBe(true);
    await expect(
      recordRecommendationRequest(handle.client, {
        experiment: "control",
        source: "personalized",
        now,
      }),
    ).rejects.toThrow();
    await expect(
      recordDiscoveryInteraction(handle.client, {
        eventId: randomUUID(),
        viewId: randomUUID(),
        source: "personalized",
        type: "impression",
      }),
    ).rejects.toThrow();
  });

  it("retains existing unassigned discovery rows through repeated migration runs", async () => {
    const eventId = randomUUID();
    await recordDiscoveryInteraction(handle.client, {
      eventId,
      viewId: randomUUID(),
      source: "trending",
      type: "impression",
    });
    await runMigrations(testDb.databaseUrl);
    const [row] =
      await handle.client`SELECT experiment FROM discovery_events WHERE event_id = ${eventId}::uuid`;
    expect(row.experiment).toBeNull();
  });
});
