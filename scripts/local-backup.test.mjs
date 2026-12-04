import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { pruneObjectSnapshots, runLocked, systemdUnits } from "./local-backup.mjs";

const exec = promisify(execFile);
const snapshotKind = "streamflow-local-object-snapshot";

async function temporary(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "streamflow-backup-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function snapshot(root, id, metadata = {}) {
  const directory = path.join(root, id);
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(
    path.join(directory, "metadata.json"),
    JSON.stringify({
      kind: snapshotKind,
      complete: true,
      completedAt: "2026-12-01T00:00:00Z",
      ...metadata,
    }),
  );
  await fs.writeFile(path.join(directory, "objects.txt"), id);
  return directory;
}

async function waitForFile(file) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      await fs.access(file);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  assert.fail(`Child did not create readiness file: ${file}`);
}

test("runLocked rejects overlap and releases the lock when the first child exits", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "job.lock");
  const ready = path.join(directory, "ready");
  const release = path.join(directory, "release");
  const child = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
    const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) {
      clearInterval(timer); process.stdout.write('first completed'); } }, 10);`;
  const first = runLocked(lock, process.execPath, ["-e", child, ready, release]);
  try {
    await waitForFile(ready);
    await assert.rejects(runLocked(lock, process.execPath, ["-e", "process.exit(0)"]), {
      code: 75,
    });
  } finally {
    await fs.writeFile(release, "release");
    await first;
  }
  assert.equal((await first).stdout, "first completed");
  const next = await runLocked(
    lock,
    process.execPath,
    ["-e", "process.stdout.write(process.cwd()); process.stderr.write('diagnostic');"],
    { cwd: directory },
  );
  assert.equal(next.stdout, directory);
  assert.equal(next.stderr, "diagnostic");
});

test("runLocked preserves a failing child's exit code and releases its lock", async (t) => {
  const lock = path.join(await temporary(t), "job.lock");
  await assert.rejects(
    runLocked(lock, process.execPath, ["-e", "process.stderr.write('failure'); process.exit(23)"]),
    (error) => error.code === 23 && error.stderr === "failure",
  );
  assert.equal(
    (await runLocked(lock, process.execPath, ["-e", "process.stdout.write('retry')"])).stdout,
    "retry",
  );
});

test("object retention deletes only oldest completed managed timestamp directories", async (t) => {
  const directory = await temporary(t);
  await snapshot(directory, "20261201T000000Z", { completedAt: "2026-12-01T00:00:00Z" });
  await snapshot(directory, "20261202T000000Z", { completedAt: "2026-12-02T00:00:00Z" });
  await snapshot(directory, "20261203T000000Z", { completedAt: "2026-12-03T00:00:00Z" });
  await snapshot(directory, "20261126T000000Z", { completedAt: 0 });
  await snapshot(directory, "20261128T000000Z", { kind: "manual-backup" });
  await snapshot(directory, "20261129T000000Z", { complete: false });
  await snapshot(directory, "20261130T000000Z", { completedAt: "invalid" });
  await snapshot(directory, "manual-backup");
  await fs.mkdir(path.join(directory, "20261127T000000Z"));
  await fs.writeFile(path.join(directory, "manual.sql"), "preserve");
  await pruneObjectSnapshots(directory, 2);
  assert.deepEqual((await fs.readdir(directory)).sort(), [
    "20261126T000000Z",
    "20261127T000000Z",
    "20261128T000000Z",
    "20261129T000000Z",
    "20261130T000000Z",
    "20261202T000000Z",
    "20261203T000000Z",
    "manual-backup",
    "manual.sql",
  ]);
  assert.equal(
    await fs.readFile(path.join(directory, "20261203T000000Z", "objects.txt"), "utf8"),
    "20261203T000000Z",
  );
});

test("object retention rejects invalid keep counts without deleting snapshots", async (t) => {
  const directory = await temporary(t);
  await snapshot(directory, "20261201T000000Z");
  for (const keep of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "2", null, undefined]) {
    await assert.rejects(pruneObjectSnapshots(directory, keep));
  }
  assert.deepEqual(await fs.readdir(directory), ["20261201T000000Z"]);
});

test("object retention fails closed before pruning when a timestamp candidate is a symlink", async (t) => {
  const root = await temporary(t);
  const directory = path.join(root, "snapshots");
  await fs.mkdir(directory);
  await snapshot(directory, "20261130T000000Z");
  await snapshot(directory, "20261202T000000Z");
  const outside = await snapshot(root, "outside");
  await fs.symlink(outside, path.join(directory, "20261201T000000Z"), "dir");
  await assert.rejects(pruneObjectSnapshots(directory, 1));
  assert.deepEqual((await fs.readdir(directory)).sort(), [
    "20261130T000000Z",
    "20261201T000000Z",
    "20261202T000000Z",
  ]);
  assert.equal(await fs.readFile(path.join(outside, "objects.txt"), "utf8"), "outside");
});

test("generated user units validate and schedule persistent daily and half-hourly jobs", async (t) => {
  const root = await temporary(t);
  const repoDir = path.join(root, "repository root");
  const stateDir = path.join(root, "backup state");
  await fs.mkdir(path.join(repoDir, "scripts"), { recursive: true });
  await fs.mkdir(stateDir);
  await fs.writeFile(path.join(repoDir, "scripts", "local-backup.mjs"), "");
  const units = systemdUnits({ repoDir, stateDir, nodePath: process.execPath });
  assert.deepEqual(Object.keys(units).sort(), [
    "streamflow-local-database-backup.service",
    "streamflow-local-database-backup.timer",
    "streamflow-local-object-backup.service",
    "streamflow-local-object-backup.timer",
  ]);
  const paths = [];
  for (const [name, content] of Object.entries(units)) {
    const file = path.join(root, name);
    await fs.writeFile(file, content);
    paths.push(file);
    assert.doesNotMatch(
      content,
      /(?:POSTGRES_PASSWORD|MINIO_ROOT_PASSWORD|AWS_SECRET_ACCESS_KEY)=/,
    );
    if (name.endsWith(".service")) {
      assert.ok(content.includes(stateDir), "service must use the configured state directory");
      assert.ok(content.includes(repoDir), "service must use the configured repository");
    } else {
      assert.match(content, /^Persistent=true$/m);
      assert.match(content, new RegExp(`^Unit=${name.replace(/\.timer$/, ".service")}$`, "m"));
    }
  }
  try {
    await exec("systemd-analyze", ["--version"]);
  } catch (error) {
    if (error.code === "ENOENT") return t.skip("systemd-analyze is unavailable");
    throw error;
  }
  const runtimeDir = path.join(root, "runtime");
  await fs.mkdir(runtimeDir, { mode: 0o700 });
  const verifyEnv = { ...process.env, XDG_RUNTIME_DIR: runtimeDir };
  verifyEnv.DBUS_SESSION_BUS_ADDRESS = undefined;
  await exec("systemd-analyze", ["--user", "verify", ...paths], { env: verifyEnv });
  const schedules = [
    ["database", ["2026-12-05 00:00:00 UTC", "2026-12-06 00:00:00 UTC", "2026-12-07 00:00:00 UTC"]],
    ["object", ["2026-12-04 00:30:00 UTC", "2026-12-04 01:00:00 UTC", "2026-12-04 01:30:00 UTC"]],
  ];
  for (const [kind, expected] of schedules) {
    const calendar =
      units[`streamflow-local-${kind}-backup.timer`].match(/^OnCalendar=(.+)$/m)?.[1];
    assert.ok(calendar, "timer must declare an OnCalendar schedule");
    const result = await exec(
      "systemd-analyze",
      ["calendar", "--base-time=2026-12-04 00:01:00 UTC", "--iterations=3", calendar],
      {
        env: { ...process.env, TZ: "UTC" },
      },
    );
    for (const date of expected) assert.ok(result.stdout.includes(date), result.stdout);
  }
});
