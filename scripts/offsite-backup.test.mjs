import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  assertRestoreTarget,
  offsiteDockerArgs,
  offsiteUnits,
  readSecretFile,
  takeInternalLockMarker,
} from "./offsite-backup.mjs";

const exec = promisify(execFile);
async function temporary(t) {
  const root = await mkdtemp(path.join(tmpdir(), "streamflow-offsite-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
test("offsite credential reader rejects public permissions and symlinks", async (t) => {
  const root = await temporary(t);
  const file = path.join(root, "credentials.env");
  await writeFile(file, "SECRET=value");
  // Set public permissions after creation so a restrictive umask cannot mask them.
  await chmod(file, 0o644);
  await assert.rejects(readSecretFile(file));
  await chmod(file, 0o600);
  assert.equal(await readSecretFile(file), "SECRET=value");
  const link = path.join(root, "link");
  await exec("ln", ["-s", file, link]);
  await assert.rejects(readSecretFile(link));
});

test("offsite restore uses only recovery inputs and an isolated empty target", () => {
  const stateDir = "/private/staging state";
  const offsite = path.join(stateDir, "offsite");
  const runtime = path.join(offsite, "runtime");
  const source = path.join(stateDir, "backups/automated");
  const target = "/restore/empty";
  const restore = offsiteDockerArgs("restore", {
    stateDir,
    offsite,
    root: source,
    runtime,
    target,
    snapshot: "a".repeat(64),
  });
  const backup = offsiteDockerArgs("backup", {
    stateDir,
    offsite,
    root: source,
    runtime,
  });
  assert.ok(restore.includes(`type=bind,source=${target},target=/restore`));
  assert.ok(!restore.some((value) => value.includes(`${source},target=/source`)));
  assert.ok(!restore.some((value) => value.includes("staging.env")));
  assert.ok(!restore.some((value) => value.includes("target=/config/tls")));
  assert.ok(backup.includes(`type=bind,source=${source},target=/source,readonly`));
  assert.ok(backup.some((value) => value.includes("staging.env")));
  assert.ok(backup.some((value) => value.includes("target=/config/tls")));
  assert.throws(
    () => offsiteDockerArgs("restore", { stateDir, offsite, runtime, target, snapshot: "latest" }),
    /full explicit snapshot ID/,
  );
});

test("restore targets reject symlinked paths and canonical paths inside protected state", async (t) => {
  const root = await temporary(t);
  const stateDir = path.join(root, "state");
  const outside = path.join(root, "outside");
  await Promise.all([mkdir(stateDir), mkdir(outside)]);
  const alias = path.join(root, "alias");
  await symlink(stateDir, alias, "dir");
  await assert.rejects(assertRestoreTarget(path.join(alias, "restore"), stateDir), /symlinks/);
  await assert.rejects(assertRestoreTarget(path.join(stateDir, "restore"), stateDir), /separate/);
  assert.equal(
    await assertRestoreTarget(path.join(outside, "restore"), stateDir),
    path.join(outside, "restore"),
  );
});

test("only the matching ephemeral marker can identify a lock-wrapped execution", () => {
  assert.throws(
    () => takeInternalLockMarker(["backup", "--locks-held"], {}),
    /Unknown off-site option/,
  );
  const marker = "a".repeat(64);
  assert.throws(
    () => takeInternalLockMarker(["backup", "--internal-lock-marker", marker], {}),
    /Invalid internal off-site execution marker/,
  );
  const args = ["backup", "--internal-lock-marker", marker];
  assert.equal(takeInternalLockMarker(args, { STREAMFLOW_OFFSITE_LOCK_MARKER: marker }), true);
  assert.deepEqual(args, ["backup"]);
});

test("offsite unit artifacts validate headlessly and isolate their configured state", async (t) => {
  const root = await temporary(t);
  const repoDir = path.join(root, "repository root");
  const stateDir = path.join(root, "private state");
  await mkdir(repoDir);
  await mkdir(stateDir);
  const units = offsiteUnits({ repoDir, stateDir, nodePath: process.execPath });
  assert.equal(Object.keys(units).length, 4);
  const files = [];
  for (const [name, text] of Object.entries(units)) {
    const file = path.join(root, name);
    await writeFile(file, text);
    files.push(file);
    assert.doesNotMatch(text, /AWS_SECRET_ACCESS_KEY=|RESTIC_PASSWORD=/);
    if (name.endsWith(".service")) {
      assert.ok(text.includes(stateDir));
      assert.ok(text.includes(repoDir));
      assert.match(text, /^StartLimitIntervalSec=0$/m);
      assert.match(text, /^Restart=on-failure$/m);
      assert.match(text, /^RestartSec=300$/m);
      assert.match(text, /^TimeoutStartSec=5400$/m);
    } else assert.match(text, /^Persistent=true$/m);
  }
  const runtime = path.join(root, "runtime");
  await mkdir(runtime, { mode: 0o700 });
  const env = { ...process.env, XDG_RUNTIME_DIR: runtime };
  env.DBUS_SESSION_BUS_ADDRESS = undefined;
  await exec("systemd-analyze", ["--user", "verify", ...files], { env });
  const timer = units["streamflow-offsite-backup.timer"];
  const calendar = timer.match(/^OnCalendar=(.+)$/m)?.[1];
  assert.ok(calendar);
  const result = await exec(
    "systemd-analyze",
    ["calendar", "--base-time=2026-12-04 01:01:00 UTC", "--iterations=2", calendar],
    { env: { ...env, TZ: "UTC" } },
  );
  assert.ok(result.stdout.includes("2026-12-04 01:05:00 UTC"));
  assert.ok(result.stdout.includes("2026-12-04 01:20:00 UTC"));
  assert.match(
    units["streamflow-offsite-backup.service"],
    /^After=streamflow-local-database-backup.service streamflow-local-object-backup.service$/m,
  );
  assert.match(
    units["streamflow-offsite-maintenance.service"],
    /^After=streamflow-local-database-backup.service streamflow-local-object-backup.service streamflow-offsite-backup.service$/m,
  );
  assert.match(units["streamflow-offsite-maintenance.timer"], /^OnStartupSec=10min$/m);
  for (const text of Object.values(units)) {
    assert.doesNotMatch(text, /^(?:Wants|Requires)=.*streamflow-local-/m);
  }
});

test("offsite boot prerequisites wait for fresh local producers and a fresh upload", async (t) => {
  const { offsitePrerequisites } = await import("./offsite-backup.mjs");
  assert.equal(typeof offsitePrerequisites, "function");
  const root = await temporary(t);
  const runtime = path.join(root, "runtime");
  await mkdir(runtime);
  const settings = { root, runtime };
  const now = Date.parse("2026-12-05T10:00:00Z");
  const marker = async (directory, job, age, extra = {}) => {
    await writeFile(
      path.join(directory, `${job}-last-success.json`),
      JSON.stringify({ complete: true, completedAt: new Date(now - age).toISOString(), ...extra }),
      { mode: 0o600 },
    );
  };
  assert.equal(await offsitePrerequisites("check", settings, now), true);
  assert.equal(await offsitePrerequisites("backup", settings, now), false);
  await marker(root, "database", 60_000);
  assert.equal(await offsitePrerequisites("backup", settings, now), false);
  await marker(root, "objects", 60_000);
  assert.equal(await offsitePrerequisites("backup", settings, now), true);
  await marker(root, "objects", 65 * 60_000);
  assert.equal(await offsitePrerequisites("backup", settings, now), false);
  await marker(root, "objects", 60_000);
  await marker(root, "database", 26 * 3600_000);
  assert.equal(await offsitePrerequisites("backup", settings, now), false);

  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
  await marker(runtime, "backup", 60_000, { snapshotId: "a".repeat(64) });
  assert.equal(await offsitePrerequisites("maintain", settings, now), true);
  await marker(runtime, "backup", 3600_000, { snapshotId: "a".repeat(64) });
  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
  await marker(runtime, "backup", -60_000, { snapshotId: "a".repeat(64) });
  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
  await marker(runtime, "backup", 60_000, { snapshotId: "invalid" });
  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
  await marker(runtime, "backup", 60_000, { snapshotId: "a".repeat(64), complete: false });
  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
  await writeFile(path.join(runtime, "backup-last-success.json"), "invalid JSON");
  assert.equal(await offsitePrerequisites("maintain", settings, now), false);
});

test("offsite readiness and lock failures advance durable failure without replacing success", async (t) => {
  const { withOffsiteFailure } = await import("./offsite-backup.mjs");
  assert.equal(typeof withOffsiteFailure, "function");
  const runtime = await temporary(t);
  const success = {
    complete: true,
    snapshotId: "a".repeat(64),
    completedAt: "2026-12-05T10:00:00Z",
  };
  const successFile = path.join(runtime, "backup-last-success.json");
  const failureFile = path.join(runtime, "backup-last-failure.json");
  await writeFile(successFile, JSON.stringify(success));
  for (const [code, expected] of [
    ["BACKUP_NOT_READY", "OFFSITE_NOT_READY"],
    [75, "OFFSITE_LOCK_TIMEOUT"],
    [1, "OFFSITE_JOB_FAILED"],
  ]) {
    await assert.rejects(
      withOffsiteFailure("backup", runtime, async () => {
        throw Object.assign(new Error("SECRET_ACCESS_KEY=do-not-print"), { code });
      }),
      (error) => {
        assert.ok(error.message.includes(expected));
        assert.doesNotMatch(error.message, /SECRET_ACCESS_KEY|do-not-print/);
        return true;
      },
    );
    assert.deepEqual(JSON.parse(await readFile(successFile, "utf8")), success);
    const failure = JSON.parse(await readFile(failureFile, "utf8"));
    assert.equal(failure.code, expected);
    assert.ok(Number.isFinite(Date.parse(failure.failedAt)));
    assert.doesNotMatch(await readFile(failureFile, "utf8"), /SECRET_ACCESS_KEY|do-not-print/);
  }
  const previous = await readFile(failureFile, "utf8");
  const result = await withOffsiteFailure("backup", runtime, async () => "completed");
  assert.equal(result, "completed");
  assert.equal(await readFile(failureFile, "utf8"), previous);
});
