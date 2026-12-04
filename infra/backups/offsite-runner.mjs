import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { selectBackupSources } from "../../scripts/offsite-backup-core.mjs";

const host = "streamflow-staging";
const tag = "streamflow-offsite-r2";
const snapshotPattern = /^[0-9a-f]{64}$/;
const commands = new Set(["init", "backup", "snapshots", "check", "maintain", "restore"]);
const filters = ["--host", host, "--tag", tag];
const checkArguments = ["check", "--read-data", "--json"];
const maximumOutput = 32 * 1024 * 1024;

function fail() {
  throw new Error("Off-site backup operation failed");
}

// Date.parse normalizes invalid calendar dates; validate the local calendar first.
function timestamp(value, utcOnly = false) {
  if (typeof value !== "string") fail();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(
      value,
    );
  if (!match || (utcOnly && match[8] !== "Z")) fail();
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  if (year < 1970 || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59)
    fail();
  const local = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    local.getUTCFullYear() !== year ||
    local.getUTCMonth() !== month - 1 ||
    local.getUTCDate() !== day
  )
    fail();
  if (match[8] !== "Z") {
    const [offsetHour, offsetMinute] = match[8].slice(1).split(":").map(Number);
    if (offsetHour > 23 || offsetMinute > 59) fail();
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail();
  return parsed;
}

async function realDirectory(directory) {
  if (
    typeof directory !== "string" ||
    !path.isAbsolute(directory) ||
    path.resolve(directory) === path.parse(directory).root
  )
    fail();
  const stat = await lstat(directory);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await realpath(directory)) !== path.resolve(directory)
  )
    fail();
}

async function jsonFile(filename) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 1024 * 1024) fail();
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}

async function recentSuccess(filename, maxAge, requireSnapshot = false) {
  const marker = await jsonFile(filename);
  if (!marker || marker.complete !== true) fail();
  const age = Date.now() - timestamp(marker.completedAt, true);
  if (age < 0 || age >= maxAge || (requireSnapshot && !snapshotPattern.test(marker.snapshotId)))
    fail();
}

// Restic can print repository URLs and filenames even on failure. Drain stderr
// without retaining it, and expose only validated, explicitly selected JSON data.
async function restic(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn("restic", args, {
      cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = [];
    let bytes = 0;
    let exceeded = false;
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maximumOutput) {
        exceeded = true;
        child.kill("SIGKILL");
      } else chunks.push(chunk);
    });
    child.stderr.resume();
    child.on("error", () => reject(new Error("Off-site backup operation failed")));
    child.on("close", (code) => {
      if (code !== 0 || exceeded) reject(new Error("Off-site backup operation failed"));
      else resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}

async function snapshots() {
  const result = JSON.parse(await restic(["snapshots", "--json", ...filters]));
  if (!Array.isArray(result)) fail();
  return result.map((item) => {
    if (
      !item ||
      !snapshotPattern.test(item.id) ||
      item.hostname !== host ||
      !Array.isArray(item.tags) ||
      !item.tags.includes(tag)
    )
      fail();
    timestamp(item.time);
    return { id: item.id, time: item.time };
  });
}

async function validateConfig(root) {
  await realDirectory(root);
  const pending = [root];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) fail();
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
  const stat = await lstat(path.join(root, "staging.env"));
  if (!stat.isFile() || stat.isSymbolicLink()) fail();
}

function backupSummary(stdout) {
  const events = stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  if (events.some((item) => !item || typeof item !== "object" || item.message_type === "error"))
    fail();
  const summaries = events.filter((item) => item.message_type === "summary");
  if (summaries.length !== 1 || !snapshotPattern.test(summaries[0].snapshot_id)) fail();
  const summary = summaries[0];
  const stats = {};
  for (const [source, target] of [
    ["files_new", "filesNew"],
    ["files_changed", "filesChanged"],
    ["files_unmodified", "filesUnmodified"],
    ["total_files_processed", "totalFilesProcessed"],
    ["total_bytes_processed", "totalBytesProcessed"],
    ["data_added", "dataAdded"],
    ["data_added_packed", "dataAddedPacked"],
    ["total_duration", "totalDurationSeconds"],
  ]) {
    if (summary[source] !== undefined) {
      if (
        typeof summary[source] !== "number" ||
        !Number.isFinite(summary[source]) ||
        summary[source] < 0
      )
        fail();
      stats[target] = summary[source];
    }
  }
  return { snapshotId: summary.snapshot_id, stats };
}

export async function runJob(
  command,
  {
    sourceRoot = "/source",
    stateDir = "/state",
    restoreTarget = "/restore",
    snapshot = "latest",
    configRoot = "/config",
  } = {},
) {
  try {
    if (!commands.has(command)) fail();
    if (command === "snapshots") return { snapshots: await snapshots() };
    if (command === "init") {
      await restic(["init", "--json"]);
      return { initialized: true, completedAt: new Date().toISOString() };
    }
    if (command === "backup") {
      await realDirectory(sourceRoot);
      await recentSuccess(path.join(sourceRoot, "database-last-success.json"), 26 * 3600_000);
      await recentSuccess(path.join(sourceRoot, "objects-last-success.json"), 65 * 60_000);
      const selection = await selectBackupSources(sourceRoot);
      const paths = [...selection.paths];
      if (process.env.OFFSITE_INCLUDE_CONFIG === "1") {
        await validateConfig(configRoot);
        paths.push(configRoot);
      }
      const result = backupSummary(
        await restic(
          ["backup", "--json", ...filters, "--exclude", "postgres/wal/.*", "--", ...paths],
          sourceRoot,
        ),
      );
      return {
        complete: true,
        ...result,
        completedAt: new Date().toISOString(),
        counts: {
          databaseSets: selection.databaseSets,
          objectSnapshots: selection.objectSnapshots,
        },
      };
    }
    if (command === "maintain") {
      await realDirectory(stateDir);
      await recentSuccess(path.join(stateDir, "backup-last-success.json"), 3600_000, true);
      await restic(checkArguments);
      await restic([
        "forget",
        "--keep-within",
        "30d",
        "--keep-last",
        "1",
        "--group-by",
        "host,tags",
        ...filters,
        "--prune",
        "--json",
      ]);
      await restic(checkArguments);
      return { complete: true, completedAt: new Date().toISOString() };
    }
    if (command === "check") {
      await restic(checkArguments);
      return { complete: true, completedAt: new Date().toISOString() };
    }
    if (snapshot !== "latest" && !snapshotPattern.test(snapshot)) fail();
    await realDirectory(restoreTarget);
    if ((await readdir(restoreTarget)).length !== 0) fail();
    const available = await snapshots();
    const selected =
      snapshot === "latest"
        ? available.sort(
            (a, b) => timestamp(b.time) - timestamp(a.time) || b.id.localeCompare(a.id),
          )[0]
        : available.find((item) => item.id === snapshot);
    if (!selected) fail();
    // Recheck the target after repository discovery to avoid accidental merging.
    await realDirectory(restoreTarget);
    if ((await readdir(restoreTarget)).length !== 0) fail();
    await restic(["restore", selected.id, "--verify", "--target", restoreTarget, "--json"]);
    return { complete: true, restoreId: selected.id, completedAt: new Date().toISOString() };
  } catch {
    throw new Error("Off-site backup operation failed");
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (
    !commands.has(command) ||
    (args.length && (command !== "restore" || args.length !== 2 || args[0] !== "--snapshot"))
  )
    fail();
  const snapshot = args.length ? args[1] : (process.env.OFFSITE_RESTORE_SNAPSHOT ?? "latest");
  if (command === "restore" && snapshot !== "latest" && !snapshotPattern.test(snapshot)) fail();
  process.stdout.write(`${JSON.stringify(await runJob(command, { snapshot }))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(() => {
    process.stderr.write("Off-site backup operation failed\n");
    process.exitCode = 1;
  });
}
