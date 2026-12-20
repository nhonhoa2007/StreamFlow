import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { expect, it } from "vitest";
import { createDatabase } from "../src/client.js";
import { getCreatorAnalytics } from "../src/creator-analytics-repository.js";
import { getMigrationsFolder, runMigrations } from "../src/migrate.js";
import { processAnalyticsEventAtomic } from "../src/queries.js";
import { startTestDatabase } from "./test-helper.js";

it("upgrades a populated pre-analytics database without resetting trending or fabricating history", async () => {
  const fixture = await startTestDatabase();
  const handle = createDatabase(fixture.databaseUrl);
  const legacyFolder = await mkdtemp(join(tmpdir(), "streamflow-creator-analytics-migrations-"));
  try {
    const migrations = getMigrationsFolder();
    const journal = JSON.parse(await readFile(join(migrations, "meta/_journal.json"), "utf8"));
    const legacyEnd = journal.entries.findIndex(
      ({ tag }: { tag: string }) => tag === "0013_minor_earthquake",
    );
    expect(legacyEnd).toBe(13);
    journal.entries = journal.entries.slice(0, legacyEnd + 1);
    await mkdir(join(legacyFolder, "meta"));
    await writeFile(join(legacyFolder, "meta/_journal.json"), JSON.stringify(journal));
    await Promise.all(
      journal.entries.map(({ tag }: { tag: string }) =>
        copyFile(join(migrations, `${tag}.sql`), join(legacyFolder, `${tag}.sql`)),
      ),
    );
    await migrate(drizzle(handle.client), { migrationsFolder: legacyFolder });
    const ownerId = randomUUID();
    const mediaId = randomUUID();
    await handle.client`
      INSERT INTO users (id, email, password_hash)
      VALUES (${ownerId}::uuid, ${`${ownerId}@creator.test`}, 'fixture')
    `;
    await handle.client`
      INSERT INTO media (id, owner_id, type, title, slug)
      VALUES (${mediaId}::uuid, ${ownerId}::uuid, 'VIDEO', 'Existing creator title', ${mediaId})
    `;
    await handle.client`
      INSERT INTO media_playback_stats (media_id, play_count) VALUES (${mediaId}::uuid, 42)
    `;
    await handle.client`
      INSERT INTO media_playback_daily (media_id, day, play_count)
      VALUES (${mediaId}::uuid, (NOW() AT TIME ZONE 'UTC')::date, 9)
    `;
    const [before] = await handle.client`
      SELECT collection_started_at::text, clock_timestamp()::text AS migration_start
      FROM analytics_projection_state WHERE projection_name = 'trending'
    `;

    await runMigrations(fixture.databaseUrl);
    const initialReport = await getCreatorAnalytics(handle, ownerId);
    expect(Date.parse(initialReport.collectionStartedAt)).toBeGreaterThanOrEqual(
      Date.parse(before.migration_start),
    );
    expect(initialReport).toMatchObject({
      completeSevenDayWindow: false,
      completeThirtyDayWindow: false,
      completeSevenDayWatchTimeWindow: false,
      completeThirtyDayWatchTimeWindow: false,
      items: [
        {
          mediaId,
          playbackStarts7d: 0,
          playbackStarts30d: 0,
          watchTimeMs7d: 0,
          watchTimeMs30d: 0,
        },
      ],
    });
    await runMigrations(fixture.databaseUrl);
    expect((await getCreatorAnalytics(handle, ownerId)).collectionStartedAt).toBe(
      initialReport.collectionStartedAt,
    );
    const [trendingActivation] = await handle.client`
      SELECT collection_started_at::text FROM analytics_projection_state WHERE projection_name = 'trending'
    `;
    expect(trendingActivation.collection_started_at).toBe(before.collection_started_at);

    await processAnalyticsEventAtomic(handle.client, {
      eventId: randomUUID(),
      consumerGroup: "creator-migration-test",
      mediaId,
      timestamp: new Date(),
    });
    expect((await getCreatorAnalytics(handle, ownerId)).items[0]).toMatchObject({
      playbackStarts7d: 1,
      playbackStarts30d: 1,
    });
    const [retained] = await handle.client`
      SELECT stats.play_count::int AS lifetime, daily.play_count::int AS trending
      FROM media_playback_stats stats JOIN media_playback_daily daily USING (media_id)
      WHERE media_id = ${mediaId}::uuid
    `;
    expect(retained).toEqual({ lifetime: 43, trending: 10 });
  } finally {
    await handle.close();
    await rm(legacyFolder, { recursive: true, force: true });
    await fixture.cleanup();
  }
}, 60_000);
