import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
  await writeFile(file, "SECRET=value", { mode: 0o644 });
  await assert.rejects(readSecretFile(file));
  await exec("chmod", ["600", file]);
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
  assert.ok(result.stdout.includes("2026-12-04 01:15:00 UTC"));
  assert.ok(result.stdout.includes("2026-12-04 01:30:00 UTC"));
});
