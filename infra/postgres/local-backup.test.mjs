import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const directory = path.dirname(fileURLToPath(import.meta.url));
const archiveScript = path.join(directory, "archive-wal.sh");
const backupScript = path.join(directory, "local-backup.sh");
const firstWal = "000000010000000000000001";
const secondWal = "000000010000000000000002";
const thirdWal = "000000010000000000000003";

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "streamflow-backup-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function run(script, args, env = {}) {
  return spawnSync("sh", [script, ...args], {
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, ...env },
  });
}

function succeeded(result) {
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

test("WAL archives are compressed, private and safely retry identical bytes", (t) => {
  const root = temporary(t);
  const wal = path.join(root, "wal");
  fs.mkdirSync(wal);
  const source = path.join(root, "source");
  const bytes = Buffer.from("committed WAL bytes\n".repeat(200));
  fs.writeFileSync(source, bytes);
  succeeded(run(archiveScript, [source, firstWal, wal]));
  const target = path.join(wal, `${firstWal}.gz`);
  assert.deepEqual(gunzipSync(fs.readFileSync(target)), bytes);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  const original = fs.readFileSync(target);
  succeeded(run(archiveScript, [source, firstWal, wal]));
  assert.deepEqual(fs.readFileSync(target), original);
  assert.deepEqual(fs.readdirSync(wal), [`${firstWal}.gz`]);
});

test("WAL name collisions and corrupt destinations never overwrite an archive", (t) => {
  const root = temporary(t);
  const source = path.join(root, "source");
  const wal = path.join(root, "wal");
  fs.mkdirSync(wal);
  fs.writeFileSync(source, "original bytes");
  succeeded(run(archiveScript, [source, firstWal, wal]));
  const target = path.join(wal, `${firstWal}.gz`);
  const original = fs.readFileSync(target);
  fs.writeFileSync(source, "different bytes");
  assert.notEqual(run(archiveScript, [source, firstWal, wal]).status, 0);
  assert.deepEqual(fs.readFileSync(target), original);
  fs.writeFileSync(target, "broken gzip");
  assert.notEqual(run(archiveScript, [source, firstWal, wal]).status, 0);
  assert.equal(fs.readFileSync(target, "utf8"), "broken gzip");
});

test("WAL validation rejects traversal and symbolic-link destinations", (t) => {
  const root = temporary(t);
  const source = path.join(root, "source");
  const wal = path.join(root, "wal");
  fs.mkdirSync(wal);
  fs.writeFileSync(source, "fixture");
  for (const name of [
    "../escape",
    "..",
    "",
    `${firstWal}/bad`,
    "not-a-wal",
    `${firstWal}\n${firstWal}`,
  ]) {
    assert.notEqual(run(archiveScript, [source, name, wal]).status, 0);
  }
  const unrelated = path.join(root, "unrelated");
  fs.writeFileSync(unrelated, "preserve me");
  fs.symlinkSync(unrelated, path.join(wal, `${firstWal}.gz`));
  assert.notEqual(run(archiveScript, [source, firstWal, wal]).status, 0);
  assert.equal(fs.readFileSync(unrelated, "utf8"), "preserve me");
});

test("a failed compression publishes no WAL file and removes its temporary file", (t) => {
  const root = temporary(t);
  const source = path.join(root, "source");
  const wal = path.join(root, "wal");
  const bin = path.join(root, "bin");
  fs.mkdirSync(wal);
  fs.mkdirSync(bin);
  fs.writeFileSync(source, "fixture");
  fs.writeFileSync(path.join(bin, "gzip"), "#!/bin/sh\nprintf partial\nexit 1\n", { mode: 0o700 });
  assert.notEqual(
    run(archiveScript, [source, firstWal, wal], { PATH: `${bin}:${process.env.PATH}` }).status,
    0,
  );
  assert.deepEqual(fs.readdirSync(wal), []);
});

// Backup orchestration is exercised with small PostgreSQL command boundaries;
// filesystem publication, shell validation, locks and pg_archivecleanup are real.
function backupFixture(t) {
  const root = temporary(t);
  const bin = path.join(root, "bin");
  const backups = path.join(root, "backups");
  fs.mkdirSync(bin);
  fs.mkdirSync(backups);
  fs.mkdirSync(path.join(backups, "wal"));
  const command = `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const tool = path.basename(process.argv[1]);
const value = (long, short) => {
  const equals = args.find(arg => arg.startsWith(long + "="));
  if (equals) return equals.slice(long.length + 1);
  const index = args.findIndex(arg => arg === long || arg === short);
  return index < 0 ? undefined : args[index + 1];
};
if (tool === "psql") {
  console.log(process.env.FIXTURE_SYSTEM_ID || "7123456789012345678");
} else if (tool === "pg_basebackup") {
  const root = value("--pgdata", "-D");
  fs.mkdirSync(root, {recursive: true});
  fs.writeFileSync(path.join(root, "payload"), "verified bytes");
  fs.writeFileSync(path.join(root, "backup_manifest"), "fixture manifest");
  fs.writeFileSync(path.join(root, "backup_label"), "START WAL LOCATION: 0/1000028 (file " + process.env.FIXTURE_START_WAL + ")\\n");
  if (process.env.FIXTURE_FAIL_BASE === "1") process.exit(1);
} else if (tool === "pg_verifybackup") {
  const root = args.at(-1);
  if (process.env.FIXTURE_FAIL_VERIFY === "1" || fs.readFileSync(path.join(root, "payload"), "utf8") !== "verified bytes") process.exit(1);
} else if (tool === "pg_dump") {
  fs.writeFileSync(value("--file", "-f"), "fixture custom dump");
  if (process.env.FIXTURE_FAIL_DUMP === "1") process.exit(1);
} else if (tool === "pg_restore") {
  if (fs.readFileSync(args.at(-1), "utf8") !== "fixture custom dump") process.exit(1);
} else {
  process.exit(2);
}
`;
  for (const name of ["psql", "pg_basebackup", "pg_verifybackup", "pg_dump", "pg_restore"]) {
    fs.writeFileSync(path.join(bin, name), command, { mode: 0o700 });
  }
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    POSTGRES_USER: "fixture",
    POSTGRES_DB: "fixture",
    POSTGRES_PASSWORD: "not-a-real-secret",
    PGDATA: path.join(root, "live-pgdata"),
    FIXTURE_START_WAL: firstWal,
  };
  fs.mkdirSync(env.PGDATA);
  return {
    root: backups,
    env,
    create: (id, overrides = {}, keep = "2") =>
      run(backupScript, [backups, id, keep, "create"], { ...env, ...overrides }),
  };
}

test("completed backup sets contain verified physical and logical artifacts", (t) => {
  const fixture = backupFixture(t);
  const result = fixture.create("20261201T000000Z");
  succeeded(result);
  const summary = JSON.parse(result.stdout.trim());
  assert.equal(summary.id, "20261201T000000Z");
  const set = path.join(fixture.root, "database", summary.id);
  assert.equal(fs.readFileSync(path.join(set, "database.dump"), "utf8"), "fixture custom dump");
  const metadata = JSON.parse(fs.readFileSync(path.join(set, "metadata.json"), "utf8"));
  assert.equal(metadata.startWalFile, firstWal);
  assert.equal(metadata.systemIdentifier, "7123456789012345678");
  assert.ok(Number.isFinite(Date.parse(metadata.completedAt)));
  assert.equal(fs.readFileSync(path.join(set, "base", "payload"), "utf8"), "verified bytes");
});

test("retention preserves the WAL chain of the oldest verified retained base and timeline history", (t) => {
  const fixture = backupFixture(t);
  succeeded(fixture.create("20261201T000000Z"));
  succeeded(fixture.create("20261202T000000Z", { FIXTURE_START_WAL: secondWal }));
  const wal = path.join(fixture.root, "wal");
  for (const name of [
    `${firstWal}.gz`,
    `${secondWal}.gz`,
    `${thirdWal}.gz`,
    "00000002.history.gz",
    "keep-unrelated.gz",
  ]) {
    fs.writeFileSync(path.join(wal, name), "fixture");
  }
  const unrelated = path.join(fixture.root, "database", "operator-notes");
  fs.mkdirSync(unrelated);
  fs.writeFileSync(path.join(unrelated, "note"), "preserve me");
  succeeded(fixture.create("20261203T000000Z", { FIXTURE_START_WAL: thirdWal }));
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261201T000000Z")), false);
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261202T000000Z")), true);
  assert.equal(fs.existsSync(path.join(wal, `${firstWal}.gz`)), false);
  assert.equal(fs.existsSync(path.join(wal, `${secondWal}.gz`)), true);
  assert.equal(fs.existsSync(path.join(wal, `${thirdWal}.gz`)), true);
  assert.equal(fs.existsSync(path.join(wal, "00000002.history.gz")), true);
  assert.equal(fs.existsSync(path.join(wal, "keep-unrelated.gz")), true);
  assert.equal(fs.readFileSync(path.join(unrelated, "note"), "utf8"), "preserve me");
});

test("failed physical verification leaves the prior set and WAL untouched", (t) => {
  const fixture = backupFixture(t);
  succeeded(fixture.create("20261201T000000Z"));
  const retained = path.join(fixture.root, "wal", `${firstWal}.gz`);
  fs.writeFileSync(retained, "keep WAL");
  const result = fixture.create("20261202T000000Z", { FIXTURE_FAIL_VERIFY: "1" });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261202T000000Z")), false);
  assert.equal(fs.readFileSync(retained, "utf8"), "keep WAL");
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261201T000000Z")), true);
});

test("a failed logical dump cannot publish an otherwise verified physical backup", (t) => {
  const fixture = backupFixture(t);
  const result = fixture.create("20261201T000000Z", { FIXTURE_FAIL_DUMP: "1" });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261201T000000Z")), false);
});

test("a corrupt retained base prevents all retention deletion", (t) => {
  const fixture = backupFixture(t);
  succeeded(fixture.create("20261201T000000Z"));
  succeeded(fixture.create("20261202T000000Z", { FIXTURE_START_WAL: secondWal }));
  const older = path.join(fixture.root, "database", "20261201T000000Z");
  fs.writeFileSync(
    path.join(fixture.root, "database", "20261202T000000Z", "base", "payload"),
    "corrupt",
  );
  const wal = path.join(fixture.root, "wal", `${firstWal}.gz`);
  fs.writeFileSync(wal, "preserve chain");
  const lastSuccess = fs.readFileSync(
    path.join(fixture.root, "database", "last-success.json"),
    "utf8",
  );
  const result = fixture.create("20261203T000000Z", { FIXTURE_START_WAL: thirdWal });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(older), true);
  assert.equal(fs.readFileSync(wal, "utf8"), "preserve chain");
  assert.equal(
    fs.readFileSync(path.join(fixture.root, "database", "last-success.json"), "utf8"),
    lastSuccess,
  );
});

test("WAL retention compares segment positions across timelines", (t) => {
  const fixture = backupFixture(t);
  succeeded(fixture.create("20261201T000000Z"));
  const earlier = "0000000F0000000000000002";
  succeeded(fixture.create("20261202T000000Z", { FIXTURE_START_WAL: earlier }));
  fs.writeFileSync(path.join(fixture.root, "wal", `${earlier}.gz`), "keep timeline chain");
  succeeded(fixture.create("20261203T000000Z", { FIXTURE_START_WAL: thirdWal }));
  assert.equal(fs.existsSync(path.join(fixture.root, "wal", `${earlier}.gz`)), true);
});

test("a backdated new set cannot be pruned then advertised as the latest success", (t) => {
  const fixture = backupFixture(t);
  succeeded(fixture.create("20261202T000000Z"));
  succeeded(fixture.create("20261203T000000Z", { FIXTURE_START_WAL: secondWal }));
  const lastSuccess = fs.readFileSync(
    path.join(fixture.root, "database", "last-success.json"),
    "utf8",
  );
  assert.notEqual(fixture.create("20261201T000000Z", { FIXTURE_START_WAL: thirdWal }).status, 0);
  assert.equal(
    fs.readFileSync(path.join(fixture.root, "database", "last-success.json"), "utf8"),
    lastSuccess,
  );
});

test("backup validation and overlap protection leave unrelated files untouched", (t) => {
  const fixture = backupFixture(t);
  for (const args of [
    ["../escape", "2"],
    ["20261201T000000Z", "1"],
    ["20261201T000000Z", "2;false"],
  ]) {
    assert.notEqual(run(backupScript, [fixture.root, ...args, "create"], fixture.env).status, 0);
  }
  const lock = path.join(fixture.root, ".database.lock");
  const result = spawnSync(
    "flock",
    ["-n", lock, "sh", backupScript, fixture.root, "20261201T000000Z", "2", "create"],
    {
      encoding: "utf8",
      timeout: 15_000,
      env: { ...process.env, ...fixture.env },
    },
  );
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(fixture.root, "database", "20261201T000000Z")), false);
});

test("multiline backup identifiers are rejected before backup state is created", (t) => {
  const fixture = backupFixture(t);
  const result = fixture.create("20261201T000000Z\n20261202T000000Z");
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(fixture.root, "database")), false);
});
