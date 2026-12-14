import { execFile } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

const exec = promisify(execFile);

// Node 22 can leave part of an OSC title behind. Strip through BEL, ST or end of input first.
const oscStart = "\u001b\\]|\u009d";
const oscEnd = "\u0007|\u001b\\\\|\u009c";
const oscSequence = new RegExp(`(?:${oscStart}).*?(?:${oscEnd}|$)`, "gs");

export async function runWithLocks(lockPaths, executable, args, options = {}) {
  const { waitSeconds = 900, ...execOptions } = options;
  if (!Number.isFinite(waitSeconds) || waitSeconds < 0) {
    throw new TypeError("waitSeconds must be a finite nonnegative number");
  }
  if (
    !Array.isArray(lockPaths) ||
    lockPaths.some(
      (value) => typeof value !== "string" || value.length === 0 || value.includes("\0"),
    )
  ) {
    throw new TypeError("lockPaths must be an array of nonempty paths");
  }
  const cwd =
    execOptions.cwd instanceof URL
      ? fileURLToPath(execOptions.cwd)
      : (execOptions.cwd ?? process.cwd());
  const identities = lockPaths.map((lockPath) => path.resolve(cwd, lockPath));
  if (new Set(identities).size !== identities.length) {
    throw new Error("Duplicate lock paths are not allowed");
  }

  let command = executable;
  let commandArgs = args;
  // The first caller-supplied lock is the outermost flock, acquired first.
  for (const lockPath of [...lockPaths].reverse()) {
    commandArgs = ["-w", String(waitSeconds), "-E", "75", "--", lockPath, command, ...commandArgs];
    command = "flock";
  }
  return exec(command, commandArgs, {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    ...execOptions,
  });
}

function deadline(durationMs, expire) {
  let timer;
  let remaining = durationMs;
  const schedule = () => {
    const duration = Math.min(remaining, 2 ** 31 - 1);
    remaining -= duration;
    timer = setTimeout(() => (remaining > 0 ? schedule() : expire()), duration);
  };
  schedule();
  return () => clearTimeout(timer);
}

export async function waitForReadiness(
  probe,
  {
    timeoutMs = 300000,
    intervalMs = 5000,
    description = "Backup dependencies",
    now = Date.now,
    delay: pause = delay,
  } = {},
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new TypeError("timeoutMs must be a finite nonnegative number");
  }
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError("intervalMs must be a finite positive number");
  }
  if (typeof probe !== "function") throw new TypeError("probe must be a function");
  const text = typeof description === "string" ? description : "Backup dependencies";
  let printableDescription = "";
  for (const character of stripVTControlCharacters(text.replace(oscSequence, ""))) {
    const code = character.charCodeAt(0);
    printableDescription += code < 32 || (code >= 127 && code <= 159) ? " " : character;
  }
  const label =
    printableDescription.replace(/\s+/g, " ").trim().slice(0, 160) || "Backup dependencies";
  const controller = new AbortController();
  const unavailable = () => {
    controller.abort();
    return Object.assign(new Error(`${label} did not become ready within ${timeoutMs}ms`), {
      code: "BACKUP_NOT_READY",
    });
  };
  const startedAt = now();
  const expired = Symbol("readiness deadline");
  let attempted = false;

  while (!attempted || now() - startedAt < timeoutMs) {
    attempted = true;
    let cancelDeadline;
    try {
      const ready = await Promise.race([
        Promise.resolve()
          .then(() => probe(controller.signal))
          .then(
            (value) => value === true,
            () => false,
          ),
        new Promise((resolve) => {
          cancelDeadline = deadline(Math.max(0, timeoutMs - (now() - startedAt)), () => {
            resolve(expired);
            controller.abort();
          });
        }),
      ]);
      if (ready === true && now() - startedAt <= timeoutMs) return;
      if (ready === expired) throw unavailable();
    } finally {
      cancelDeadline();
    }
    const remaining = timeoutMs - (now() - startedAt);
    if (remaining <= 0) throw unavailable();
    await pause(Math.min(intervalMs, remaining));
  }
  // Probe exceptions and stderr are deliberately excluded from this error.
  throw unavailable();
}
