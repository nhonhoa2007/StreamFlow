import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { expect, it } from "vitest";
import { createDatabase } from "../src/client.js";
import { getMigrationsFolder, runMigrations } from "../src/migrate.js";
import { recordRecommendationRequest } from "../src/recommendation-repository.js";
import { startTestDatabase } from "./test-helper.js";

it("upgrades existing P1.1 discovery events without assigning them to a pilot cohort", async () => {
  const testDb = await startTestDatabase();
  const handle = createDatabase(testDb.databaseUrl);
  const legacyFolder = await mkdtemp(join(tmpdir(), "streamflow-discovery-migrations-"));
  try {
    const migrations = getMigrationsFolder();
    const journal = JSON.parse(await readFile(join(migrations, "meta/_journal.json"), "utf8"));
    const lastLegacy = journal.entries.findIndex(
      ({ tag }: { tag: string }) => tag === "0010_trending_discovery",
    );
    expect(lastLegacy).toBe(10);
    journal.entries = journal.entries.slice(0, lastLegacy + 1);
    await mkdir(join(legacyFolder, "meta"));
    await writeFile(join(legacyFolder, "meta/_journal.json"), JSON.stringify(journal));
    await Promise.all(
      journal.entries.map(({ tag }: { tag: string }) =>
        copyFile(join(migrations, `${tag}.sql`), join(legacyFolder, `${tag}.sql`)),
      ),
    );
    await migrate(drizzle(handle.client), { migrationsFolder: legacyFolder });
    const eventId = randomUUID();
    const viewId = randomUUID();
    await handle.client`
      INSERT INTO discovery_events (event_id, view_id, source, event_type)
      VALUES (${eventId}::uuid, ${viewId}::uuid, 'trending', 'impression')
    `;
    const [activation] = await handle.client`
      SELECT collection_started_at::text FROM analytics_projection_state WHERE projection_name = 'trending'
    `;

    await runMigrations(testDb.databaseUrl);
    await runMigrations(testDb.databaseUrl);
    const [retained] = await handle.client`
      SELECT event_id, view_id, source, event_type, experiment FROM discovery_events
    `;
    expect(retained).toEqual({
      event_id: eventId,
      view_id: viewId,
      source: "trending",
      event_type: "impression",
      experiment: null,
    });
    const [currentActivation] = await handle.client`
      SELECT collection_started_at::text FROM analytics_projection_state WHERE projection_name = 'trending'
    `;
    expect(currentActivation).toEqual(activation);
    const [beforePilot] =
      await handle.client`SELECT count(*)::integer AS count FROM recommendation_feed_requests`;
    expect(beforePilot.count).toBe(0);
    await recordRecommendationRequest(handle.client, {
      experiment: "treatment",
      source: "personalized",
    });
    const [pilot] =
      await handle.client`SELECT experiment, source, request_count::integer FROM recommendation_feed_requests`;
    expect(pilot).toEqual({ experiment: "treatment", source: "personalized", request_count: 1 });
  } finally {
    await handle.close();
    await rm(legacyFolder, { recursive: true, force: true });
    await testDb.cleanup();
  }
}, 30_000);
