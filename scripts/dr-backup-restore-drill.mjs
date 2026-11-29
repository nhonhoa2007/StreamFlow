import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  createDatabase,
  mediaTable,
  runMigrations,
  usersTable,
} from "../backend/packages/database/dist/src/index.js";
import {
  publishMediaFixture,
  startTestDatabase,
} from "../backend/packages/database/dist/test/test-helper.js";

const run = promisify(execFile);

async function snapshot(client) {
  const tables = await client`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
  `;
  const entries = [];
  let records = 0;
  for (const { tablename } of tables) {
    const rows = await client`SELECT row_to_json(item) AS value FROM ${client(tablename)} AS item`;
    records += rows.length;
    entries.push([tablename, rows.map(({ value }) => JSON.stringify(value)).sort()]);
  }
  return {
    records,
    tables: entries.length,
    checksum: createHash("sha256").update(JSON.stringify(entries)).digest("hex"),
  };
}

export async function runDisasterRecoveryDrill() {
  const directory = await mkdtemp(join(tmpdir(), "streamflow-dr-"));
  let testDb;
  let source;
  let restored;
  try {
    // Native server and backup tools use the same installed PostgreSQL version.
    // The helper provisions a fresh cluster and ignores ambient DATABASE_URL.
    testDb = await startTestDatabase({ useDocker: false });
    await runMigrations(testDb.databaseUrl);
    source = createDatabase(testDb.databaseUrl);
    const users = await source.db
      .insert(usersTable)
      .values(
        Array.from({ length: 10 }, (_, i) => ({
          email: `restore-${i}@streamflow.test`,
          passwordHash: "synthetic-dr-fixture",
          role: i === 0 ? "ADMIN" : "USER",
        })),
      )
      .returning({ id: usersTable.id });
    const media = await source.db
      .insert(mediaTable)
      .values(
        Array.from({ length: 20 }, (_, i) => ({
          type: i % 2 === 0 ? "VIDEO" : "AUDIO",
          title: `Recovery fixture ${i}`,
          slug: `recovery-${i}`,
          ownerId: users[0].id,
        })),
      )
      .returning({ id: mediaTable.id });
    await publishMediaFixture(source.db, media[0].id);
    await source.client`
      INSERT INTO favorites (user_id, media_id) VALUES (${users[1].id}, ${media[0].id})
    `;
    const expected = await snapshot(source.client);
    const dump = join(directory, "database.dump");
    const backupStartedAt = Date.now();
    await run(
      "pg_dump",
      [
        "--dbname",
        testDb.databaseUrl,
        "--format=custom",
        "--no-owner",
        "--no-privileges",
        "--file",
        dump,
      ],
      { timeout: 60_000, maxBuffer: 1024 * 1024 },
    );
    const dumpChecksum = createHash("sha256")
      .update(await readFile(dump))
      .digest("hex");
    // A post-snapshot row proves the recovered state corresponds to the backup point.
    await source.db.insert(usersTable).values({
      email: "after-backup@streamflow.test",
      passwordHash: "synthetic-dr-fixture",
    });
    const recoveryStartedAt = Date.now();
    const databaseName = `recovered_${randomUUID().replaceAll("-", "")}`;
    const target = new URL(testDb.databaseUrl);
    target.pathname = `/${databaseName}`;
    await source.client`CREATE DATABASE ${source.client(databaseName)}`;
    await run(
      "pg_restore",
      ["--dbname", target.href, "--exit-on-error", "--no-owner", "--no-privileges", dump],
      { timeout: 60_000, maxBuffer: 1024 * 1024 },
    );
    restored = createDatabase(target.href);
    assert.equal(await restored.checkConnection(), true);
    const actual = await snapshot(restored.client);
    assert.deepEqual(actual, expected, "Every public table must match the snapshot");
    await runMigrations(target.href);
    const [{ count }] = await restored.client`
      SELECT count(*)::int AS count FROM users WHERE email = 'after-backup@streamflow.test'
    `;
    assert.equal(count, 0, "Recovery must use the selected backup point");
    const elapsedRestoreMs = Date.now() - recoveryStartedAt;
    const observedRecoveryPointAgeMs = recoveryStartedAt - backupStartedAt;
    const report = {
      scope: "isolated PostgreSQL logical backup and restore",
      targetRpo: "< 1 hour",
      targetRto: "< 30 minutes",
      backupGenerated: true,
      backupChecksum: dumpChecksum,
      restoredDataChecksum: actual.checksum,
      tablesVerified: actual.tables,
      recordsSimulated: expected.records,
      recordsRestored: actual.records,
      elapsedRestoreMs,
      observedRecoveryPointAgeMs,
      rtoMet: elapsedRestoreMs < 30 * 60_000,
      rpoMet: observedRecoveryPointAgeMs < 60 * 60_000,
      storageRecovery: "requires separate public/private object-store restore drill",
      productionBackupSchedule: "requires deployment observation",
    };
    assert(report.rtoMet && report.rpoMet, "Isolated recovery exceeded its target");
    console.log(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await restored?.close();
    await source?.close();
    await testDb?.cleanup();
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDisasterRecoveryDrill().catch(() => {
    console.error("Isolated PostgreSQL backup/restore drill failed");
    process.exitCode = 1;
  });
}
