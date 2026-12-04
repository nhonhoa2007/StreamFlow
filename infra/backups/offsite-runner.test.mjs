import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const runner = fileURLToPath(new URL("./offsite-runner.mjs", import.meta.url));
const snapshotId = "a".repeat(64);
const otherId = "b".repeat(64);
const databaseId = "20261204T010000Z";
const objectId = "20261204T013000Z";
const now = () => new Date().toISOString();
const snapshot = (id = snapshotId, time = now()) => ({
  id,
  time,
  hostname: "streamflow-staging",
  tags: ["streamflow-offsite-r2"],
  paths: ["/private/source"],
  username: "private-user",
  short_id: id.slice(0, 8),
});

async function fixture(t, scenario = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "streamflow-offsite-runner-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, "source");
  const stateDir = path.join(root, "state");
  const restoreTarget = path.join(root, "restore");
  const bin = path.join(root, "bin");
  const calls = path.join(root, "calls.jsonl");
  const database = path.join(sourceRoot, "postgres/database", databaseId);
  const objects = path.join(sourceRoot, "objects", objectId);
  await Promise.all([
    mkdir(path.join(database, "base"), { recursive: true }),
    mkdir(path.join(sourceRoot, "postgres/wal"), { recursive: true }),
    mkdir(path.join(objects, "streamflow-staging"), { recursive: true }),
    mkdir(stateDir),
    mkdir(restoreTarget),
    mkdir(bin),
  ]);
  await Promise.all([
    writeFile(path.join(database, "COMPLETE"), "streamflow-local-backup-v1\n"),
    writeFile(
      path.join(database, "metadata.json"),
      JSON.stringify({
        version: 1,
        id: databaseId,
        completedAt: now(),
        verified: true,
        startWalFile: "000000010000000000000003",
        systemIdentifier: "7482000000000000000",
      }),
    ),
    writeFile(path.join(database, "base/backup_manifest"), "{}"),
    writeFile(
      path.join(database, "base/backup_label"),
      "START WAL LOCATION: 0/3000028 (file 000000010000000000000003)\n",
    ),
    writeFile(path.join(database, "database.dump"), "database"),
    writeFile(path.join(sourceRoot, "postgres/wal/000000010000000000000003"), "wal"),
    writeFile(path.join(sourceRoot, "postgres/wal/.wal.partial"), "partial"),
    writeFile(
      path.join(objects, "metadata.json"),
      JSON.stringify({
        kind: "streamflow-local-object-snapshot",
        complete: true,
        id: objectId,
        completedAt: now(),
        objects: 1,
        bytes: 5,
      }),
    ),
    writeFile(
      path.join(objects, "manifest.json"),
      JSON.stringify([{ key: "streamflow-staging/object.txt", bytes: 5, sha256: "a".repeat(64) }]),
    ),
    writeFile(path.join(objects, "streamflow-staging/object.txt"), "hello"),
    writeFile(
      path.join(sourceRoot, "database-last-success.json"),
      JSON.stringify({
        kind: "streamflow-local-database-backup",
        complete: true,
        completedAt: now(),
        database: { id: databaseId, completedAt: now() },
      }),
    ),
    writeFile(
      path.join(sourceRoot, "objects-last-success.json"),
      JSON.stringify({
        kind: "streamflow-local-object-snapshot",
        complete: true,
        completedAt: now(),
        id: objectId,
      }),
    ),
    writeFile(path.join(root, "scenario.json"), JSON.stringify(scenario)),
    writeFile(
      path.join(bin, "restic"),
      `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(process.env.TEST_RESTIC_SCENARIO, 'utf8'));
const prior = fs.existsSync(process.env.TEST_RESTIC_CALLS) ? fs.readFileSync(process.env.TEST_RESTIC_CALLS, 'utf8').trim().split('\\n').filter(Boolean) : [];
fs.appendFileSync(process.env.TEST_RESTIC_CALLS, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
if (config.failAt === prior.length + 1 || config.failCommand === args[0]) {
  process.stderr.write('secret-key https://private.example/repository /private/source');
  process.exit(config.exitCode || 1);
}
if (args[0] === 'backup') process.stdout.write(config.backupOutput ?? JSON.stringify({ message_type: 'status', current_files: ['/private/source'] }) + '\\n' + JSON.stringify({ message_type: 'summary', snapshot_id: '${snapshotId}', files_new: 3, files_changed: 1, files_unmodified: 2, total_files_processed: 6, total_bytes_processed: 42, data_added: 24, data_added_packed: 20, total_duration: 0.1 }));
else if (args[0] === 'snapshots') process.stdout.write(config.snapshotsOutput ?? JSON.stringify(config.snapshots ?? [${JSON.stringify(snapshot())}]));
else if (args[0] === 'restore') { fs.writeFileSync(require('node:path').join(args[args.indexOf('--target') + 1], 'restored.txt'), 'restored'); process.stdout.write('Restored /private/source'); }
else process.stdout.write('successful operation at https://private.example/repository');
`,
    ),
  ]);
  await chmod(path.join(bin, "restic"), 0o700);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    TEST_RESTIC_SCENARIO: path.join(root, "scenario.json"),
    TEST_RESTIC_CALLS: calls,
    RESTIC_REPOSITORY: "s3:https://private.example/repository",
    AWS_SECRET_ACCESS_KEY: "secret-key",
    RUNNER_OPTIONS: JSON.stringify({ sourceRoot, stateDir, restoreTarget }),
  };
  return {
    root,
    sourceRoot,
    stateDir,
    restoreTarget,
    env,
    setScenario: (value) => writeFile(path.join(root, "scenario.json"), JSON.stringify(value)),
    calls: async () => {
      try {
        return (await readFile(calls, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
      } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
      }
    },
    run: async (command, options = {}) => {
      const { stdout, stderr } = await exec(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import { runJob } from ${JSON.stringify(runner)};
        try { console.log(JSON.stringify(await runJob(process.env.RUNNER_COMMAND, JSON.parse(process.env.RUNNER_OPTIONS)))); }
        catch (error) { console.error(error.message); process.exitCode = 1; }
      `,
        ],
        {
          env: {
            ...env,
            RUNNER_COMMAND: command,
            RUNNER_OPTIONS: JSON.stringify({ sourceRoot, stateDir, restoreTarget, ...options }),
          },
        },
      );
      assert.equal(stderr, "");
      return JSON.parse(stdout);
    },
  };
}

async function failsWithoutRestic(data, command = "backup", options = {}) {
  await assert.rejects(data.run(command, options), runnerFailure);
  assert.deepEqual(await data.calls(), []);
}

function runnerFailure(error) {
  assert.equal(error.stderr, "Off-site backup operation failed\n");
  return true;
}

test("the container runner exposes runJob", async () => {
  let module;
  try {
    module = await import("./offsite-runner.mjs");
  } catch {
    assert.fail("The container off-site runner module must be available");
  }
  assert.equal(typeof module.runJob, "function");
});

test("backup selects completed recovery sources, excludes temporary WAL, and returns sanitized success without modifying state", async (t) => {
  const data = await fixture(t);
  await mkdir(path.join(data.sourceRoot, "safety"));
  await writeFile(path.join(data.sourceRoot, "safety/credentials"), "excluded");
  const result = await data.run("backup");
  assert.equal(result.complete, true);
  assert.equal(result.snapshotId, snapshotId);
  assert.deepEqual(result.counts, { databaseSets: 1, objectSnapshots: 1 });
  assert.equal(result.stats.totalFilesProcessed, 6);
  assert.equal(result.stats.totalBytesProcessed, 42);
  assert.ok(Number.isFinite(Date.parse(result.completedAt)));
  assert.deepEqual(await readdir(data.stateDir), []);
  const [{ args, cwd }] = await data.calls();
  assert.equal(cwd, data.sourceRoot);
  assert.deepEqual(args, [
    "backup",
    "--json",
    "--host",
    "streamflow-staging",
    "--tag",
    "streamflow-offsite-r2",
    "--exclude",
    "postgres/wal/.*",
    "--",
    `postgres/database/${databaseId}`,
    `objects/${objectId}`,
    "postgres/wal",
  ]);
  assert.equal(JSON.stringify(result).includes("/private"), false);
  assert.equal(JSON.stringify(result).includes("secret-key"), false);
});

test("backup includes deployment configuration only when requested and refuses unsafe configuration trees", async (t) => {
  const data = await fixture(t);
  const configRoot = path.join(data.root, "config");
  await mkdir(path.join(configRoot, "tls"), { recursive: true });
  await writeFile(path.join(configRoot, "staging.env"), "PRIVATE_SETTING=secret-key\n");
  await writeFile(path.join(configRoot, "tls/cert.pem"), "certificate");
  data.env.OFFSITE_INCLUDE_CONFIG = "1";
  assert.equal((await data.run("backup", { configRoot })).complete, true);
  assert.deepEqual((await data.calls())[0].args.slice(-4), [
    `postgres/database/${databaseId}`,
    `objects/${objectId}`,
    "postgres/wal",
    configRoot,
  ]);
  const unsafe = await fixture(t);
  const unsafeRoot = path.join(unsafe.root, "config");
  await mkdir(unsafeRoot);
  await writeFile(path.join(unsafeRoot, "staging.env"), "PRIVATE_SETTING=secret-key\n");
  await symlink(unsafe.sourceRoot, path.join(unsafeRoot, "linked"));
  unsafe.env.OFFSITE_INCLUDE_CONFIG = "1";
  await failsWithoutRestic(unsafe, "backup", { configRoot: unsafeRoot });
});

test("backup rejects missing, stale, incomplete, malformed, or future local success markers before upload", async (t) => {
  for (const [filename, value] of [
    ["database-last-success.json", null],
    [
      "database-last-success.json",
      { complete: true, completedAt: new Date(Date.now() - 26 * 3600_000 - 1000).toISOString() },
    ],
    [
      "objects-last-success.json",
      { complete: true, completedAt: new Date(Date.now() - 65 * 60_000 - 1000).toISOString() },
    ],
    ["objects-last-success.json", { complete: false, completedAt: now() }],
    ["objects-last-success.json", { complete: true, completedAt: "yesterday" }],
    ["objects-last-success.json", { complete: true, completedAt: "2026-02-31T12:00:00Z" }],
    [
      "objects-last-success.json",
      { complete: true, completedAt: new Date(Date.now() + 60_000).toISOString() },
    ],
  ]) {
    const data = await fixture(t);
    if (value === null) await rm(path.join(data.sourceRoot, filename));
    else await writeFile(path.join(data.sourceRoot, filename), JSON.stringify(value));
    await failsWithoutRestic(data);
  }
});

test("backup rejects symlink success markers and incomplete artifact sets before upload", async (t) => {
  const linked = await fixture(t);
  await rm(path.join(linked.sourceRoot, "objects-last-success.json"));
  await symlink(
    path.join(linked.sourceRoot, "database-last-success.json"),
    path.join(linked.sourceRoot, "objects-last-success.json"),
  );
  await failsWithoutRestic(linked);
  const incomplete = await fixture(t);
  await rm(path.join(incomplete.sourceRoot, "postgres/database", databaseId, "COMPLETE"));
  await failsWithoutRestic(incomplete);
});

test("restic partial success, malformed summaries, and invalid snapshot IDs cannot advance backup success", async (t) => {
  for (const scenario of [
    { failCommand: "backup", exitCode: 3 },
    { backupOutput: "not-json" },
    { backupOutput: JSON.stringify({ message_type: "status" }) },
    { backupOutput: JSON.stringify({ message_type: "summary", snapshot_id: "abcdef12" }) },
    {
      backupOutput: `${JSON.stringify({ message_type: "summary", snapshot_id: snapshotId })}\n${JSON.stringify({ message_type: "error", error: "private-value" })}`,
    },
  ]) {
    const data = await fixture(t, scenario);
    await assert.rejects(data.run("backup"), runnerFailure);
    assert.deepEqual(await readdir(data.stateDir), []);
    assert.equal((await data.calls()).length, 1);
  }
});

test("snapshots expose only scoped full IDs and valid timestamps", async (t) => {
  const time = "2026-12-04T01:00:00.000Z";
  const data = await fixture(t, { snapshots: [snapshot(snapshotId, time)] });
  assert.deepEqual(await data.run("snapshots"), { snapshots: [{ id: snapshotId, time }] });
  assert.deepEqual((await data.calls())[0].args, [
    "snapshots",
    "--json",
    "--host",
    "streamflow-staging",
    "--tag",
    "streamflow-offsite-r2",
  ]);
});

test("snapshots fail closed on malformed or unscoped repository output", async (t) => {
  for (const scenario of [
    { snapshotsOutput: "not-json" },
    { snapshots: [snapshot("short-id")] },
    { snapshots: [{ ...snapshot(), hostname: "other-host" }] },
    { snapshots: [{ ...snapshot(), tags: ["other-tag"] }] },
    { snapshots: [{ ...snapshot(), time: "invalid" }] },
  ]) {
    const data = await fixture(t, scenario);
    await assert.rejects(data.run("snapshots"), runnerFailure);
  }
});

test("check reads and verifies all repository data", async (t) => {
  const data = await fixture(t);
  assert.equal((await data.run("check")).complete, true);
  assert.deepEqual(
    (await data.calls()).map(({ args }) => args),
    [["check", "--read-data", "--json"]],
  );
});

test("maintain requires a fresh completed off-site success record before any repository action", async (t) => {
  for (const marker of [
    null,
    { complete: false, completedAt: now(), snapshotId },
    { complete: true, completedAt: now(), snapshotId: "short-id" },
    {
      complete: true,
      completedAt: new Date(Date.now() - 3600_000 - 1000).toISOString(),
      snapshotId,
    },
    { complete: true, completedAt: new Date(Date.now() + 60_000).toISOString(), snapshotId },
  ]) {
    const data = await fixture(t);
    if (marker)
      await writeFile(path.join(data.stateDir, "backup-last-success.json"), JSON.stringify(marker));
    await failsWithoutRestic(data, "maintain");
  }
});

test("maintain verifies integrity before pruning scoped snapshots and verifies again afterward", async (t) => {
  const data = await fixture(t);
  await writeFile(
    path.join(data.stateDir, "backup-last-success.json"),
    JSON.stringify({ complete: true, completedAt: now(), snapshotId }),
  );
  assert.equal((await data.run("maintain")).complete, true);
  assert.deepEqual(
    (await data.calls()).map(({ args }) => args),
    [
      ["check", "--read-data", "--json"],
      [
        "forget",
        "--keep-within",
        "30d",
        "--keep-last",
        "1",
        "--group-by",
        "host,tags",
        "--host",
        "streamflow-staging",
        "--tag",
        "streamflow-offsite-r2",
        "--prune",
        "--json",
      ],
      ["check", "--read-data", "--json"],
    ],
  );
});

test("failed pre-prune checks block deletion and failed post-prune checks cannot record success", async (t) => {
  for (const [failAt, expectedCalls] of [
    [1, 1],
    [3, 3],
  ]) {
    const data = await fixture(t, { failAt });
    await writeFile(
      path.join(data.stateDir, "backup-last-success.json"),
      JSON.stringify({ complete: true, completedAt: now(), snapshotId }),
    );
    await assert.rejects(data.run("maintain"), runnerFailure);
    assert.equal((await data.calls()).length, expectedCalls);
    assert.deepEqual(await readdir(data.stateDir), ["backup-last-success.json"]);
  }
});

test("restore resolves latest within the scoped snapshots and verifies the exact full ID", async (t) => {
  const data = await fixture(t, {
    snapshots: [
      snapshot(snapshotId, "2026-12-04T01:00:00Z"),
      snapshot(otherId, "2026-12-04T02:00:00Z"),
    ],
  });
  const result = await data.run("restore");
  assert.equal(result.complete, true);
  assert.equal(result.restoreId, otherId);
  assert.equal(await readFile(path.join(data.restoreTarget, "restored.txt"), "utf8"), "restored");
  assert.deepEqual(
    (await data.calls()).map(({ args }) => args),
    [
      ["snapshots", "--json", "--host", "streamflow-staging", "--tag", "streamflow-offsite-r2"],
      ["restore", otherId, "--verify", "--target", data.restoreTarget, "--json"],
    ],
  );
});

test("restore rejects nonexistent scoped IDs and invalid selectors without writing files", async (t) => {
  for (const requested of ["--latest", "short-id", "../../outside", otherId]) {
    const data = await fixture(t);
    await assert.rejects(data.run("restore", { snapshot: requested }), runnerFailure);
    assert.deepEqual(await readdir(data.restoreTarget), []);
    assert.equal(
      (await data.calls()).some(({ args }) => args[0] === "restore"),
      false,
    );
  }
});

test("restore refuses nonempty, missing, and symlink destinations before repository access", async (t) => {
  for (const kind of ["nonempty", "missing", "symlink"]) {
    const data = await fixture(t);
    if (kind === "nonempty") await writeFile(path.join(data.restoreTarget, "existing"), "preserve");
    if (kind === "missing") await rm(data.restoreTarget, { recursive: true });
    if (kind === "symlink") {
      await rm(data.restoreTarget, { recursive: true });
      await symlink(data.sourceRoot, data.restoreTarget);
    }
    await failsWithoutRestic(data, "restore");
  }
});

test("only explicit init initializes the repository and failures never reveal process output", async (t) => {
  const data = await fixture(t);
  assert.equal((await data.run("init")).initialized, true);
  assert.deepEqual((await data.calls())[0].args, ["init", "--json"]);
  const failed = await fixture(t, { failCommand: "backup" });
  await assert.rejects(failed.run("backup"), (error) => {
    assert.equal(error.stderr.includes("secret-key"), false);
    assert.equal(error.stderr.includes("https://"), false);
    assert.equal(error.stderr.includes("/private"), false);
    return true;
  });
  assert.equal(
    (await failed.calls()).some(({ args }) => args[0] === "init"),
    false,
  );
});

test("CLI rejects unknown flags and commands without invoking restic", async (t) => {
  const data = await fixture(t);
  for (const args of [
    ["unlock"],
    ["init", "--unexpected"],
    ["restore", "--snapshot", "short-id"],
  ]) {
    await assert.rejects(
      exec(process.execPath, [runner, ...args], { env: data.env }),
      runnerFailure,
    );
  }
  assert.deepEqual(await data.calls(), []);
});
