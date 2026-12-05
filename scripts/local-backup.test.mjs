import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import * as localBackup from "./local-backup.mjs";

const { pruneObjectSnapshots, runLocked, systemdUnits } = localBackup;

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

test("runLocked waits for an active child without overlapping and then runs the next child", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "job.lock");
  const ready = path.join(directory, "ready");
  const release = path.join(directory, "release");
  const secondReady = path.join(directory, "second-ready");
  const child = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
    const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) {
      clearInterval(timer); process.stdout.write('first completed'); } }, 10);`;
  const first = runLocked(lock, process.execPath, ["-e", child, ready, release]);
  let second;
  try {
    await waitForFile(ready);
    let secondSettled = false;
    second = runLocked(lock, process.execPath, [
      "-e",
      "require('node:fs').writeFileSync(process.argv[1], 'ready'); process.stdout.write('second completed')",
      secondReady,
    ]).then(
      (value) => {
        secondSettled = true;
        return { value };
      },
      (error) => {
        secondSettled = true;
        return { error };
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(secondSettled, false, "the second job must wait while the first owns the lock");
    await assert.rejects(fs.access(secondReady), { code: "ENOENT" });
  } finally {
    await fs.writeFile(release, "release");
    await first;
  }
  assert.equal((await first).stdout, "first completed");
  const secondResult = await second;
  assert.equal(secondResult.error, undefined);
  assert.equal(secondResult.value.stdout, "second completed");
  assert.equal(await fs.readFile(secondReady, "utf8"), "ready");
  const next = await runLocked(
    lock,
    process.execPath,
    ["-e", "process.stdout.write(process.cwd()); process.stderr.write('diagnostic');"],
    { cwd: directory },
  );
  assert.equal(next.stdout, directory);
  assert.equal(next.stderr, "diagnostic");
});

test("runLocked returns contention status when its configured wait expires", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "job.lock");
  const ready = path.join(directory, "ready");
  const release = path.join(directory, "release");
  const first = runLocked(lock, process.execPath, [
    "-e",
    `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
      const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) clearInterval(timer); }, 10);`,
    ready,
    release,
  ]);
  try {
    await waitForFile(ready);
    await assert.rejects(
      runLocked(lock, process.execPath, ["-e", "process.exit(0)"], { waitSeconds: 0 }),
      { code: 75 },
    );
  } finally {
    await fs.writeFile(release, "release");
    await first;
  }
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

test("local readiness retries Docker and the requested source container until healthy", async () => {
  assert.equal(typeof localBackup.waitForLocalBackupReadiness, "function");
  for (const [command, service] of [
    ["init", "postgres"],
    ["database", "postgres"],
    ["safety-dump", "postgres"],
    ["objects", "minio"],
  ]) {
    let infoAttempts = 0;
    let inspectionAttempts = 0;
    const config = {
      docker: async (args, options) => {
        assert.deepEqual(args.slice(0, 2), ["--context", "default"]);
        assert.ok(options.timeout > 0, "each Docker readiness command must be bounded");
        assert.ok(
          options.signal instanceof AbortSignal,
          "Docker commands must share the readiness deadline",
        );
        if (args[2] === "info") {
          infoAttempts += 1;
          if (infoAttempts === 1) throw new Error("daemon is starting");
          return { stdout: "" };
        }
        assert.deepEqual(args, [
          "--context",
          "default",
          "inspect",
          "--format",
          "{{json .State}}",
          "abcdef012345",
        ]);
        inspectionAttempts += 1;
        return {
          stdout: JSON.stringify({
            Running: true,
            Health: { Status: inspectionAttempts === 1 ? "starting" : "healthy" },
          }),
        };
      },
      container: async (requestedService, options) => {
        assert.equal(requestedService, service);
        assert.ok(options.timeout > 0, "container discovery must also be bounded");
        assert.ok(options.signal instanceof AbortSignal, "container discovery must be cancellable");
        return "abcdef012345";
      },
    };
    await localBackup.waitForLocalBackupReadiness(config, command, {
      timeoutMs: 1000,
      intervalMs: 1,
    });
    assert.equal(infoAttempts, 3);
    assert.equal(inspectionAttempts, 2);
  }
});

test("local readiness rejects stopped containers and reports only a sanitized timeout", async () => {
  assert.equal(typeof localBackup.waitForLocalBackupReadiness, "function");
  let attempts = 0;
  let elapsed = 0;
  const config = {
    docker: async (args) => {
      if (args[2] === "info") return { stdout: "" };
      attempts += 1;
      if (attempts === 1)
        return { stdout: JSON.stringify({ Running: false, Health: { Status: "healthy" } }) };
      throw new Error("POSTGRES_PASSWORD=private-value");
    },
    container: async () => "abcdef012345",
  };
  await assert.rejects(
    localBackup.waitForLocalBackupReadiness(config, "database", {
      timeoutMs: 2,
      intervalMs: 1,
      now: () => elapsed,
      delay: async (duration) => {
        elapsed += duration;
      },
    }),
    (error) => {
      assert.match(error.message, /postgres/);
      assert.doesNotMatch(error.message, /private-value|POSTGRES_PASSWORD/);
      return true;
    },
  );
  assert.ok(attempts >= 2, "a stopped container must keep the readiness probe waiting");
});

test("local readiness aborts a stalled Docker readiness command at the overall deadline", async () => {
  for (const stalledStage of ["info", "container", "inspect"]) {
    let commandSignal;
    let aborted = false;
    const stalledCommand = async (options) => {
      commandSignal = options.signal;
      return new Promise((resolve, reject) => {
        commandSignal?.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("POSTGRES_PASSWORD=private-value"));
          },
          { once: true },
        );
      });
    };
    const config = {
      docker: async (args, options) => {
        if (args[2] === stalledStage) return stalledCommand(options);
        return { stdout: JSON.stringify({ Running: true, Health: { Status: "healthy" } }) };
      },
      container: async (service, options) => {
        if (stalledStage === "container") return stalledCommand(options);
        return "abcdef012345";
      },
    };
    await assert.rejects(
      localBackup.waitForLocalBackupReadiness(config, "database", { timeoutMs: 20, intervalMs: 1 }),
      (error) => error.code === "BACKUP_NOT_READY" && !error.message.includes("private-value"),
    );
    assert.ok(commandSignal instanceof AbortSignal);
    assert.equal(commandSignal.aborted, true);
    assert.equal(aborted, true, `${stalledStage} must receive cancellation`);
  }
});

test("scheduled local readiness failures record a safe timestamp and preserve last success", async (t) => {
  assert.equal(typeof localBackup.runScheduledBackup, "function");
  const root = await temporary(t);
  for (const command of ["database", "objects"]) {
    const lastSuccess = JSON.stringify({ complete: true, completedAt: "2026-12-04T00:00:00.000Z" });
    const successPath = path.join(root, `${command}-last-success.json`);
    const failurePath = path.join(root, `${command}-last-failure.json`);
    await fs.writeFile(successPath, lastSuccess, { mode: 0o600 });
    await fs.writeFile(failurePath, JSON.stringify({ failedAt: "2026-12-01T00:00:00.000Z" }), {
      mode: 0o600,
    });
    const before = Date.now();
    const config = {
      root,
      env: { POSTGRES_PASSWORD: "private-value" },
      docker: async () => {
        throw new Error("POSTGRES_PASSWORD=private-value");
      },
    };
    await assert.rejects(
      localBackup.runScheduledBackup(config, command, () =>
        localBackup.waitForLocalBackupReadiness(config, command, { timeoutMs: 0 }),
      ),
      { code: "BACKUP_NOT_READY" },
    );
    const failureText = await fs.readFile(failurePath, "utf8");
    const failure = JSON.parse(failureText);
    assert.deepEqual(Object.keys(failure).sort(), ["code", "failedAt"]);
    assert.equal(failure.code, "BACKUP_NOT_READY");
    assert.ok(Date.parse(failure.failedAt) >= before);
    assert.ok(Date.parse(failure.failedAt) <= Date.now());
    assert.doesNotMatch(failureText, /private-value|POSTGRES_PASSWORD/);
    assert.equal((await fs.stat(failurePath)).mode & 0o077, 0);
    assert.equal(await fs.readFile(successPath, "utf8"), lastSuccess);
  }
});

test("scheduled local lock failures and unknown errors persist only safe failure codes", async (t) => {
  assert.equal(typeof localBackup.runScheduledBackup, "function");
  const root = await temporary(t);
  const lock = path.join(root, "operation.lock");
  const ready = path.join(root, "ready");
  const release = path.join(root, "release");
  const first = runLocked(lock, process.execPath, [
    "-e",
    `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
      const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) clearInterval(timer); }, 10);`,
    ready,
    release,
  ]);
  try {
    await waitForFile(ready);
    await assert.rejects(
      localBackup.runScheduledBackup({ root }, "database", () =>
        runLocked(lock, process.execPath, ["-e", "process.exit(0)"], { waitSeconds: 0 }),
      ),
      { code: 75 },
    );
    assert.equal(
      JSON.parse(await fs.readFile(path.join(root, "database-last-failure.json"), "utf8")).code,
      "BACKUP_LOCK_TIMEOUT",
    );
  } finally {
    await fs.writeFile(release, "release");
    await first;
  }
  const failure = Object.assign(new Error("POSTGRES_PASSWORD=private-value"), {
    code: "unsafe-private-value",
  });
  await assert.rejects(
    localBackup.runScheduledBackup({ root }, "objects", async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  const persisted = await fs.readFile(path.join(root, "objects-last-failure.json"), "utf8");
  assert.equal(JSON.parse(persisted).code, "BACKUP_FAILED");
  assert.doesNotMatch(persisted, /private-value|POSTGRES_PASSWORD/);
});

test("local CLI checks source readiness before waiting on an active operation lock", async (t) => {
  const root = await temporary(t);
  const bin = path.join(root, "bin");
  const stateDir = path.join(root, "state");
  const backupDir = path.join(stateDir, "backups/automated");
  await fs.mkdir(bin);
  await fs.mkdir(backupDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "staging.env"), "", { mode: 0o600 });
  await fs.writeFile(path.join(backupDir, "enabled"), "local-only\n", { mode: 0o600 });
  const dockerLog = path.join(root, "docker.log");
  const preflight = path.join(root, "preflight");
  await fs.writeFile(
    path.join(bin, "docker"),
    `#!${process.execPath}
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(process.env.TEST_DOCKER_LOG, JSON.stringify(args) + '\\n');
    if (args[0] !== '--context' || args[1] !== 'default') process.exit(98);
    if (args[2] === 'info') fs.writeFileSync(process.env.TEST_PREFLIGHT, 'ready');
    else if (args.includes('compose') && args.includes('ps') && args.at(-1) === 'postgres') process.stdout.write('abcdef012345');
    else if (args[2] === 'inspect' && args[4] === '{{json .State}}') process.stdout.write(JSON.stringify({ Running: true, Health: { Status: 'healthy' } }));
    else if (args[2] === 'exec') process.stdout.write(JSON.stringify({ created: true }));
    else process.exit(97);
  `,
    { mode: 0o700 },
  );
  const holderReady = path.join(root, "holder-ready");
  const holderRelease = path.join(root, "holder-release");
  const holder = runLocked(path.join(backupDir, "operation.lock"), process.execPath, [
    "-e",
    `const fs = require('node:fs'); fs.writeFileSync(process.argv[1], 'ready');
      const timer = setInterval(() => { if (fs.existsSync(process.argv[2])) clearInterval(timer); }, 10);`,
    holderReady,
    holderRelease,
  ]);
  let job;
  try {
    await waitForFile(holderReady);
    job = exec(
      process.execPath,
      [path.resolve("scripts/local-backup.mjs"), "database", "--state-dir", stateDir],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          TEST_DOCKER_LOG: dockerLog,
          TEST_PREFLIGHT: preflight,
        },
        timeout: 10_000,
      },
    ).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await waitForFile(preflight);
    await assert.rejects(fs.access(path.join(backupDir, "database-last-success.json")), {
      code: "ENOENT",
    });
  } finally {
    await fs.writeFile(holderRelease, "release");
    await holder;
  }
  const result = await job;
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(JSON.parse(result.value.stdout).database.created, true);
  const calls = (await fs.readFile(dockerLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(
    calls.filter((args) => args[2] === "info").length,
    1,
    "only the outer invocation should wait for readiness",
  );
  assert.equal(calls.filter((args) => args[2] === "exec").length, 1);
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
      assert.match(
        content,
        /^StartLimitIntervalSec=0$/m,
        "temporary failures must keep retrying after reboot",
      );
      assert.match(content, /^Restart=on-failure$/m);
      assert.match(content, /^RestartSec=300$/m);
      assert.match(
        content,
        /^TimeoutStartSec=5400$/m,
        "startup must allow readiness, lock waiting, and backup work",
      );
      assert.doesNotMatch(
        content,
        /^(?:After|Wants|Requires)=.*(?:docker\.service|network-online\.target)/m,
      );
      if (name === "streamflow-local-object-backup.service") {
        assert.match(content, /^After=streamflow-local-database-backup\.service$/m);
        assert.doesNotMatch(
          content,
          /^(?:Wants|Requires)=.*streamflow-local-database-backup\.service/m,
        );
      }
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
