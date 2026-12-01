import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { expect, it } from "vitest";
import { createDatabase } from "../src/client.js";
import { getMigrationsFolder, runMigrations } from "../src/migrate.js";
import { startTestDatabase } from "./test-helper.js";

it("upgrades from 0014 without changing discovery rows or backfilling retention", async () => {
  const testDb = await startTestDatabase();
  const handle = createDatabase(testDb.databaseUrl);
  const legacyFolder = await mkdtemp(join(tmpdir(), "streamflow-retention-migrations-"));
  try {
    const migrations = getMigrationsFolder();
    const journal = JSON.parse(await readFile(join(migrations, "meta/_journal.json"), "utf8"));
    const lastLegacy = journal.entries.findIndex(
      ({ tag }: { tag: string }) => tag === "0014_previous_iron_fist",
    );
    expect(lastLegacy).toBe(14);
    journal.entries = journal.entries.slice(0, lastLegacy + 1);
    await mkdir(join(legacyFolder, "meta"));
    await writeFile(join(legacyFolder, "meta/_journal.json"), JSON.stringify(journal));
    await Promise.all(
      journal.entries.map(({ tag }: { tag: string }) =>
        copyFile(join(migrations, `${tag}.sql`), join(legacyFolder, `${tag}.sql`)),
      ),
    );
    await migrate(drizzle(handle.client), { migrationsFolder: legacyFolder });
    const eventId = "11111111-1111-4111-8111-111111111111";
    const viewId = "22222222-2222-4222-8222-222222222222";
    await handle.client`
      INSERT INTO discovery_events (event_id, view_id, source, event_type, experiment)
      VALUES (${eventId}::uuid, ${viewId}::uuid, 'trending', 'impression', 'control')
    `;

    await runMigrations(testDb.databaseUrl);
    await runMigrations(testDb.databaseUrl);
    const [event] = await handle.client`SELECT event_id, view_id, experiment FROM discovery_events`;
    const [exposures] =
      await handle.client`SELECT count(*)::integer AS count FROM recommendation_retention_exposures`;
    expect(event).toEqual({ event_id: eventId, view_id: viewId, experiment: "control" });
    expect(exposures.count).toBe(0);
  } finally {
    await handle.close();
    await rm(legacyFolder, { recursive: true, force: true });
    await testDb.cleanup();
  }
}, 30_000);
