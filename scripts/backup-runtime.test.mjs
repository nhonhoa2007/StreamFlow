import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runWithLocks, waitForReadiness } from "./backup-runtime.mjs";

async function temporary(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "streamflow-backup-runtime-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function waitForFile(filename) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      await fs.access(filename);
      return;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await delay(10);
    }
  }
  assert.fail("Lock holder did not start its child");
}

async function holdLock(directory, lockPaths) {
  const ready = path.join(directory, "ready");
  const release = path.join(directory, "release");
  const child = `const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], 'ready');
    const deadline = setTimeout(() => process.exit(98), 5000);
    const timer = setInterval(() => {
      if (fs.existsSync(process.argv[2])) {
        clearInterval(timer);
        clearTimeout(deadline);
        process.stdout.write('holder completed');
      }
    }, 10);`;
  const result = runWithLocks(lockPaths, process.execPath, ["-e", child, ready, release]);
  const finished = result.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await waitForFile(ready);
  return {
    async release() {
      await fs.writeFile(release, "release");
      const outcome = await finished;
      if (outcome.error) throw outcome.error;
      return outcome.value;
    },
  };
}

test("a simultaneous backup waits for the holder and executes after release", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "local.lock");
  const marker = path.join(directory, "waiter-ran");
  const holder = await holdLock(directory, [lock]);
  let settled = false;
  const waiter = runWithLocks([lock], process.execPath, [
    "-e",
    "require('node:fs').writeFileSync(process.argv[1], 'ran'); process.stdout.write('waiter completed');",
    marker,
  ]).then(
    (value) => {
      settled = true;
      return { value };
    },
    (error) => {
      settled = true;
      return { error };
    },
  );
  try {
    await delay(80);
    assert.equal(settled, false, "contending job must wait instead of failing immediately");
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
  } finally {
    assert.equal((await holder.release()).stdout, "holder completed");
  }
  const outcome = await waiter;
  if (outcome.error) throw outcome.error;
  assert.equal(outcome.value.stdout, "waiter completed");
  assert.equal(await fs.readFile(marker, "utf8"), "ran");
});

test("bounded lock contention exits 75 without executing the child", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "local.lock");
  const marker = path.join(directory, "must-not-run");
  const holder = await holdLock(directory, [lock]);
  const startedAt = Date.now();
  try {
    await assert.rejects(
      runWithLocks(
        [lock],
        process.execPath,
        ["-e", "require('node:fs').writeFileSync(process.argv[1], 'ran')", marker],
        { waitSeconds: 0.08 },
      ),
      { code: 75, stdout: "", stderr: "" },
    );
    assert.ok(Date.now() - startedAt >= 50, "custom lock wait must be honored");
    assert.ok(Date.now() - startedAt < 2000, "contention wait must be bounded");
    await assert.rejects(fs.access(marker), { code: "ENOENT" });
  } finally {
    await holder.release();
  }
});

test("nested locks follow the caller's local-root then offsite order", async (t) => {
  const directory = await temporary(t);
  const local = path.join(directory, "z-local.lock");
  const offsite = path.join(directory, "a-offsite.lock");
  const holder = await holdLock(directory, [local]);
  const waiter = runWithLocks(
    [local, offsite],
    process.execPath,
    ["-e", "process.stdout.write('offsite completed')"],
    { waitSeconds: 2 },
  ).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  try {
    await delay(80);
    const available = await runWithLocks(
      [offsite],
      process.execPath,
      ["-e", "process.stdout.write('offsite is free while waiting for local')"],
      { waitSeconds: 0 },
    );
    assert.equal(available.stdout, "offsite is free while waiting for local");
  } finally {
    await holder.release();
  }
  const outcome = await waiter;
  if (outcome.error) throw outcome.error;
  assert.equal(outcome.value.stdout, "offsite completed");
});

test("simultaneous jobs with two locks serialize without deadlock", async (t) => {
  const directory = await temporary(t);
  const locks = [path.join(directory, "local.lock"), path.join(directory, "offsite.lock")];
  const busy = path.join(directory, "busy");
  const events = path.join(directory, "events");
  const child = `const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], 'busy', { flag: 'wx' });
    fs.appendFileSync(process.argv[2], 'start ' + process.argv[3] + '\\n');
    setTimeout(() => {
      fs.appendFileSync(process.argv[2], 'end ' + process.argv[3] + '\\n');
      fs.unlinkSync(process.argv[1]);
      process.stdout.write(process.argv[3]);
    }, 60);`;
  const results = await Promise.all(
    ["database", "objects", "r2"].map((name) =>
      runWithLocks(locks, process.execPath, ["-e", child, busy, events, name], { waitSeconds: 2 }),
    ),
  );
  assert.deepEqual(
    results.map(({ stdout }) => stdout),
    ["database", "objects", "r2"],
  );
  const lines = (await fs.readFile(events, "utf8")).trim().split("\n");
  assert.equal(lines.length, 6);
  for (let index = 0; index < lines.length; index += 2) {
    assert.equal(lines[index + 1], lines[index].replace(/^start /, "end "));
  }
});

test("failing children preserve code and output and release all locks", async (t) => {
  const directory = await temporary(t);
  const locks = [path.join(directory, "local.lock"), path.join(directory, "offsite.lock")];
  await assert.rejects(
    runWithLocks(locks, process.execPath, [
      "-e",
      "process.stdout.write('partial'); process.stderr.write('failure'); process.exit(23)",
    ]),
    { code: 23, stdout: "partial", stderr: "failure" },
  );
  for (const lock of locks) {
    assert.equal(
      (
        await runWithLocks([lock], process.execPath, ["-e", "process.stdout.write('retry')"], {
          waitSeconds: 0,
        })
      ).stdout,
      "retry",
    );
  }
});

test("locked children receive cwd, env, and literal arguments", async (t) => {
  const directory = await temporary(t);
  const argument = "space ' quote $HOME `literal`";
  const result = await runWithLocks(
    [path.join(directory, "lock with spaces")],
    process.execPath,
    [
      "-e",
      "process.stdout.write(JSON.stringify([process.cwd(), process.env.BACKUP_RUNTIME_TEST, process.argv[1]])); process.stderr.write('diagnostic');",
      argument,
    ],
    { cwd: directory, env: { ...process.env, BACKUP_RUNTIME_TEST: "provided" } },
  );
  assert.deepEqual(JSON.parse(result.stdout), [directory, "provided", argument]);
  assert.equal(result.stderr, "diagnostic");
});

test("locked children honor a caller's maxBuffer override", async (t) => {
  const directory = await temporary(t);
  await assert.rejects(
    runWithLocks(
      [path.join(directory, "local.lock")],
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(1024))"],
      { maxBuffer: 64 },
    ),
    { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
  );
});

test("duplicate lock paths reject before launching a child", async (t) => {
  const directory = await temporary(t);
  const lock = path.join(directory, "local.lock");
  const child = ["-e", "process.exit(0)"];
  await assert.rejects(runWithLocks([lock, lock], process.execPath, child), /duplicate lock/i);
  await assert.rejects(
    runWithLocks(["./local.lock", lock], process.execPath, child, { cwd: directory }),
    /duplicate lock/i,
  );
});

test("invalid lock wait durations reject before launching a child", async (t) => {
  const directory = await temporary(t);
  for (const waitSeconds of [-1, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) {
    await assert.rejects(
      runWithLocks(
        [path.join(directory, "local.lock")],
        process.execPath,
        ["-e", "process.exit(0)"],
        { waitSeconds },
      ),
      /waitSeconds/,
    );
  }
});

test("readiness retries false and thrown probes sequentially until true", async () => {
  let now = 0;
  let attempts = 0;
  let active = 0;
  const waits = [];
  await waitForReadiness(
    async () => {
      assert.equal(active, 0, "readiness probes must not overlap");
      active += 1;
      await Promise.resolve();
      active -= 1;
      attempts += 1;
      if (attempts === 2) throw new Error("dependency still starting");
      return attempts === 3;
    },
    {
      timeoutMs: 100,
      intervalMs: 5,
      now: () => now,
      delay: async (duration) => {
        waits.push(duration);
        now += duration;
      },
    },
  );
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [5, 5]);
});

test("readiness requires a strict true result", async () => {
  let now = 0;
  let attempts = 0;
  await waitForReadiness(async () => (++attempts === 1 ? "ready" : true), {
    timeoutMs: 10,
    intervalMs: 5,
    now: () => now,
    delay: async (duration) => {
      now += duration;
    },
  });
  assert.equal(attempts, 2);
});

test("readiness clips the final retry delay and does not probe after its deadline", async () => {
  let now = 0;
  let attempts = 0;
  const waits = [];
  await assert.rejects(
    waitForReadiness(
      async () => {
        attempts += 1;
        return false;
      },
      {
        timeoutMs: 10,
        intervalMs: 6,
        now: () => now,
        delay: async (duration) => {
          waits.push(duration);
          now += duration;
        },
      },
    ),
    /Backup dependencies.*10ms/,
  );
  assert.equal(attempts, 2);
  assert.deepEqual(waits, [6, 4]);
  assert.equal(now, 10);
});

test("readiness timeout suppresses probe diagnostics and sanitizes the description", async () => {
  let now = 0;
  const secret = "SECRET_ACCESS_KEY=must-not-appear";
  await assert.rejects(
    waitForReadiness(
      async () => {
        const error = new Error(secret);
        error.stderr = secret;
        throw error;
      },
      {
        timeoutMs: 10,
        intervalMs: 5,
        description: "Backup\n  \u001b]0;hidden title\u0007dependencies\u001b[31m\u0000",
        now: () => now,
        delay: async (duration) => {
          now += duration;
        },
      },
    ),
    (error) => {
      assert.equal(error.message, "Backup dependencies did not become ready within 10ms");
      for (const character of error.message) {
        const code = character.charCodeAt(0);
        assert.ok(code >= 32 && (code < 127 || code > 159), "timeout messages must omit controls");
      }
      assert.doesNotMatch(error.message, /hidden title/);
      assert.equal(error.code, "BACKUP_NOT_READY");
      assert.doesNotMatch(String(error.stack), /SECRET_ACCESS_KEY|must-not-appear/);
      assert.equal(error.cause, undefined);
      assert.equal(error.stderr, undefined);
      return true;
    },
  );
});

test("readiness timeouts keep visible text around terminal formatting", async () => {
  for (const [description, label] of [
    ["\u001b[31mDocker\u001b[0m\t\u001b]2;hidden title\u001b\\ready", "Docker ready"],
    ["A\u001b]0;first\u0007B\u009d2;second\u009cC", "ABC"],
    ["\u001b]0;title only\u0007", "Backup dependencies"],
    ["Source\u001b]2;unfinished title", "Source"],
  ]) {
    await assert.rejects(
      waitForReadiness(() => false, { timeoutMs: 0, description }),
      {
        code: "BACKUP_NOT_READY",
        message: `${label} did not become ready within 0ms`,
      },
    );
  }
});

test("readiness deadline aborts active probe work and clears its timer", async (t) => {
  let probeSignal;
  let cancelled = false;
  let completed = false;
  let active = false;
  let timeoutError;
  const secret = "SECRET_ACCESS_KEY=must-not-appear";
  await assert.rejects(
    waitForReadiness(
      (signal) => {
        probeSignal = signal;
        active = true;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            active = false;
            completed = true;
            resolve(true);
          }, 100);
          t.after(() => clearTimeout(timer));
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              active = false;
              cancelled = true;
              reject(Object.assign(new Error(secret), { stderr: secret }));
            },
            { once: true },
          );
        });
      },
      { timeoutMs: 20, intervalMs: 5 },
    ),
    (error) => {
      timeoutError = error;
      assert.equal(error.cause, undefined);
      assert.equal(error.stderr, undefined);
      assert.doesNotMatch(String(error.stack), /SECRET_ACCESS_KEY|must-not-appear/);
      return true;
    },
  );
  assert.equal(active, false, "deadline must cancel active probe work");
  assert.equal(cancelled, true);
  assert.ok(probeSignal instanceof AbortSignal);
  assert.equal(probeSignal.aborted, true);
  assert.equal(timeoutError.code, "BACKUP_NOT_READY");
  await delay(120);
  assert.equal(completed, false, "cancelled probe timer must never run its action");
});

test("readiness bounds a probe that never settles", { timeout: 2000 }, async () => {
  let attempts = 0;
  const startedAt = Date.now();
  await assert.rejects(
    waitForReadiness(
      () => {
        attempts += 1;
        return new Promise(() => {});
      },
      { timeoutMs: 30, intervalMs: 5 },
    ),
    /Backup dependencies.*30ms/,
  );
  assert.equal(attempts, 1);
  assert.ok(Date.now() - startedAt < 1000);
});

test("readiness rejects success returned after the configured deadline", async () => {
  let now = 0;
  let probeSignal;
  await assert.rejects(
    waitForReadiness(
      async (signal) => {
        probeSignal = signal;
        now = 11;
        return true;
      },
      {
        timeoutMs: 10,
        intervalMs: 5,
        now: () => now,
      },
    ),
    { code: "BACKUP_NOT_READY" },
  );
  assert.equal(probeSignal.aborted, true);
});

test("zero readiness timeout permits one immediate successful probe", async () => {
  let attempts = 0;
  await waitForReadiness(
    async () => {
      attempts += 1;
      return true;
    },
    {
      timeoutMs: 0,
      now: () => 0,
    },
  );
  assert.equal(attempts, 1);
  await assert.rejects(
    waitForReadiness(
      async () => {
        attempts += 1;
        return false;
      },
      {
        timeoutMs: 0,
        now: () => 0,
      },
    ),
    /0ms/,
  );
  assert.equal(attempts, 2);
});

test("invalid readiness timings reject before invoking a probe", async () => {
  let attempts = 0;
  const probe = async () => {
    attempts += 1;
    return true;
  };
  for (const timeoutMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) {
    await assert.rejects(waitForReadiness(probe, { timeoutMs }), /timeoutMs/);
  }
  for (const intervalMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "1", null]) {
    await assert.rejects(waitForReadiness(probe, { intervalMs }), /intervalMs/);
  }
  assert.equal(attempts, 0);
});
