import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const databaseId = "20261204T010000Z";
const objectId = "20261204T013000Z";
const fakeEnv = {
  STORAGE_PROVIDER: "cloudflare_r2",
  STORAGE_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com",
  STORAGE_BUCKET_NAME: "streamflow-backup-test",
  STORAGE_ACCESS_KEY_ID: "test-access-key",
  STORAGE_SECRET_ACCESS_KEY: "test-secret-key",
};

let core;
test("off-site backup core exposes the configuration and selection APIs", async () => {
  try {
    core = await import("./offsite-backup-core.mjs");
  } catch {
    assert.fail("The off-site backup core module must be available");
  }
  assert.equal(typeof core.validateR2Config, "function");
  assert.equal(typeof core.selectBackupSources, "function");
});

test("R2 settings derive a restic repository from existing storage configuration", () => {
  assert.deepEqual(core.validateR2Config(fakeEnv), {
    repository:
      "s3:https://0123456789abcdef.r2.cloudflarestorage.com/streamflow-backup-test/streamflow-backups/staging/restic-v1",
    endpoint: "https://0123456789abcdef.r2.cloudflarestorage.com",
    bucket: "streamflow-backup-test",
    prefix: "streamflow-backups/staging/restic-v1",
    accessKeyId: "test-access-key",
    secretAccessKey: "test-secret-key",
    region: "auto",
  });
});

test("R2 settings support jurisdiction endpoints and an explicit off-site prefix", () => {
  const config = core.validateR2Config({
    ...fakeEnv,
    STORAGE_ENDPOINT: "https://0123456789abcdef.eu.r2.cloudflarestorage.com/",
    OFFSITE_BACKUP_PREFIX: "private-backups/production",
  });
  assert.equal(config.endpoint, "https://0123456789abcdef.eu.r2.cloudflarestorage.com");
  assert.equal(
    config.repository,
    "s3:https://0123456789abcdef.eu.r2.cloudflarestorage.com/streamflow-backup-test/private-backups/production",
  );
  assert.equal(
    core.validateR2Config(fakeEnv, { prefix: "backups/custom" }).prefix,
    "backups/custom",
  );
});

test("R2 settings reject non-R2 destinations and unsafe repository names without disclosing credentials", () => {
  for (const change of [
    { STORAGE_PROVIDER: "minio" },
    { STORAGE_ENDPOINT: "http://0123456789abcdef.r2.cloudflarestorage.com" },
    { STORAGE_ENDPOINT: "https://r2.cloudflarestorage.com.attacker.invalid" },
    { STORAGE_ENDPOINT: "https://r2.cloudflarestorage.com" },
    {
      STORAGE_ENDPOINT:
        "https://test-access-key:test-secret-key@0123456789abcdef.r2.cloudflarestorage.com",
    },
    { STORAGE_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com/path" },
    {
      STORAGE_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com/?secret=test-secret-key",
    },
    { STORAGE_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com/#fragment" },
    { STORAGE_ENDPOINT: "https://0123456789abcdef.r2.cloudflarestorage.com:9443" },
    { STORAGE_BUCKET_NAME: "../outside" },
    { STORAGE_BUCKET_NAME: "Invalid_Bucket" },
    { STORAGE_BUCKET_NAME: "ab" },
    { STORAGE_BUCKET_NAME: "192.168.1.1" },
    { STORAGE_BUCKET_NAME: "a..b" },
    { STORAGE_ACCESS_KEY_ID: "" },
    { STORAGE_SECRET_ACCESS_KEY: "" },
    { STORAGE_SECRET_ACCESS_KEY: "test-secret-key\n" },
    { OFFSITE_BACKUP_PREFIX: "/absolute" },
    { OFFSITE_BACKUP_PREFIX: "relative/../outside" },
    { OFFSITE_BACKUP_PREFIX: "relative//empty" },
    { OFFSITE_BACKUP_PREFIX: "relative\\outside" },
    { OFFSITE_BACKUP_PREFIX: "relative\nother" },
    { OFFSITE_BACKUP_PREFIX: "relative/$(command)" },
    { OFFSITE_BACKUP_PREFIX: "relative/%2e%2e" },
  ]) {
    assert.throws(
      () => core.validateR2Config({ ...fakeEnv, ...change }),
      (error) => {
        assert.equal(error.constructor, Error);
        assert.equal(error.message.includes("test-access-key"), false);
        assert.equal(error.message.includes("test-secret-key"), false);
        return true;
      },
      JSON.stringify(Object.keys(change)),
    );
  }
});

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "streamflow-offsite-core-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const database = path.join(root, "postgres/database", databaseId);
  const objects = path.join(root, "objects", objectId);
  await mkdir(path.join(database, "base"), { recursive: true });
  await mkdir(path.join(root, "postgres/wal"), { recursive: true });
  await mkdir(path.join(objects, "streamflow-staging"), { recursive: true });
  await Promise.all([
    writeFile(path.join(database, "COMPLETE"), "streamflow-local-backup-v1\n"),
    writeFile(
      path.join(database, "metadata.json"),
      JSON.stringify({
        version: 1,
        id: databaseId,
        completedAt: "2026-12-04T01:00:00Z",
        startWalFile: "000000010000000000000003",
        systemIdentifier: "7482000000000000000",
        verified: true,
      }),
    ),
    writeFile(path.join(database, "base/backup_manifest"), "{}"),
    writeFile(
      path.join(database, "base/backup_label"),
      "START WAL LOCATION: 0/3000028 (file 000000010000000000000003)\n",
    ),
    writeFile(path.join(database, "database.dump"), "database"),
    writeFile(
      path.join(objects, "metadata.json"),
      JSON.stringify({
        kind: "streamflow-local-object-snapshot",
        complete: true,
        id: objectId,
        completedAt: "2026-12-04T01:30:00.000Z",
        objects: 1,
        bytes: 5,
      }),
    ),
    writeFile(
      path.join(objects, "manifest.json"),
      JSON.stringify([{ key: "streamflow-staging/object.txt", bytes: 5, sha256: "a".repeat(64) }]),
    ),
    writeFile(path.join(objects, "streamflow-staging/object.txt"), "hello"),
    writeFile(path.join(root, "postgres/wal/000000010000000000000003"), "wal"),
  ]);
  return { root, database, objects };
}

test("source selection returns only completed database sets, object snapshots, and archived WAL", async (t) => {
  const { root } = await fixture(t);
  for (const name of [
    "postgres/database/.20261204T020000Z.partial",
    "postgres/database/20261204T030000Z",
    "postgres/database/operator-data",
    "objects/.20261204T020000Z.partial",
    "objects/20261204T030000Z",
  ]) {
    await mkdir(path.join(root, name), { recursive: true });
    await writeFile(path.join(root, name, "ignored"), "partial");
  }
  await mkdir(path.join(root, "safety"));
  await writeFile(path.join(root, "safety/passwords"), "excluded");
  assert.deepEqual(await core.selectBackupSources(root), {
    paths: ["postgres/database/20261204T010000Z", "objects/20261204T013000Z", "postgres/wal"],
    databaseSets: 1,
    objectSnapshots: 1,
  });
});

test("source selection requires both database and object recovery artifacts", async (t) => {
  for (const missing of ["database", "objects", "wal"]) {
    const data = await fixture(t);
    await rm(
      missing === "database"
        ? data.database
        : missing === "objects"
          ? data.objects
          : path.join(data.root, "postgres/wal"),
      { recursive: true },
    );
    await assert.rejects(core.selectBackupSources(data.root));
  }
});

test("a malformed completed database set fails closed instead of excluding a recovery chain", async (t) => {
  for (const corrupt of [
    async (data) => writeFile(path.join(data.database, "COMPLETE"), "different-backup-format\n"),
    async (data) =>
      writeFile(path.join(data.database, "COMPLETE"), "streamflow-local-backup-v1 \n"),
    async (data) => writeFile(path.join(data.database, "metadata.json"), "{"),
    async (data) =>
      writeFile(
        path.join(data.database, "metadata.json"),
        JSON.stringify({ version: 1, verified: false, id: databaseId }),
      ),
    async (data) => rm(path.join(data.database, "base/backup_manifest")),
    async (data) => rm(path.join(data.database, "base/backup_label")),
    async (data) => rm(path.join(data.database, "database.dump")),
  ]) {
    const data = await fixture(t);
    await corrupt(data);
    await assert.rejects(core.selectBackupSources(data.root));
  }
});

test("source selection skips incomplete and unmanaged object metadata", async (t) => {
  const { root } = await fixture(t);
  for (const [id, metadata] of [
    ["20261204T020000Z", { kind: "streamflow-local-object-snapshot", complete: false }],
    ["20261204T030000Z", { kind: "operator-created-snapshot", complete: true }],
  ]) {
    const directory = path.join(root, "objects", id);
    await mkdir(directory);
    await writeFile(path.join(directory, "metadata.json"), JSON.stringify(metadata));
  }
  assert.equal((await core.selectBackupSources(root)).objectSnapshots, 1);
});

test("database metadata must identify a verified backup and a valid WAL anchor", async (t) => {
  for (const change of [
    { version: 2 },
    { verified: false },
    { id: "20261203T010000Z" },
    { startWalFile: "invalid" },
    { systemIdentifier: "cluster-123" },
  ]) {
    const data = await fixture(t);
    await writeFile(
      path.join(data.database, "metadata.json"),
      JSON.stringify({
        version: 1,
        verified: true,
        id: databaseId,
        startWalFile: "000000010000000000000003",
        systemIdentifier: "7482000000000000000",
        ...change,
      }),
    );
    await assert.rejects(core.selectBackupSources(data.root));
  }
});

test("completed object snapshots require matching metadata and an array manifest", async (t) => {
  for (const corrupt of [
    async (data) =>
      writeFile(
        path.join(data.objects, "metadata.json"),
        JSON.stringify({
          kind: "streamflow-local-object-snapshot",
          complete: true,
          id: "20261203T010000Z",
        }),
      ),
    async (data) => writeFile(path.join(data.objects, "manifest.json"), "{}"),
    async (data) => rm(path.join(data.objects, "manifest.json")),
  ]) {
    const data = await fixture(t);
    await corrupt(data);
    await assert.rejects(core.selectBackupSources(data.root));
  }
});

test("managed directories and selected snapshot contents cannot be symlinks", async (t) => {
  for (const location of [
    "postgres",
    "postgres/database",
    `postgres/database/${databaseId}`,
    `postgres/database/${databaseId}/COMPLETE`,
    `postgres/database/${databaseId}/base`,
    `postgres/database/${databaseId}/base/backup_manifest`,
    `postgres/database/${databaseId}/metadata.json`,
    `postgres/database/${databaseId}/database.dump`,
    "postgres/wal",
    "postgres/wal/000000010000000000000003",
    "objects",
    `objects/${objectId}`,
    `objects/${objectId}/metadata.json`,
    `objects/${objectId}/manifest.json`,
    `objects/${objectId}/streamflow-staging/object.txt`,
  ]) {
    const data = await fixture(t);
    const external = await fixture(t);
    const target = path.join(data.root, location);
    await rm(target, { recursive: true });
    await symlink(path.join(external.root, location), target);
    await assert.rejects(core.selectBackupSources(data.root), undefined, location);
  }
});

test("source selection rejects a symlink root", async (t) => {
  const data = await fixture(t);
  const link = path.join(data.root, "linked-root");
  await symlink(data.root, link);
  await assert.rejects(core.selectBackupSources(link));
});
