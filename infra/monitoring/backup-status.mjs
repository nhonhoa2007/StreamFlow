import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const hour = 3_600_000;

// Date.parse loses PostgreSQL's sub-millisecond precision and can normalize
// invalid dates. Check the calendar before applying the time zone offset.
function timestampUs(value) {
  if (typeof value !== "string") return Number.NaN;
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!match) return Number.NaN;
  const [, seconds, fraction = "", zone] = match;
  const calendar = new Date(`${seconds}Z`);
  if (!Number.isFinite(calendar.getTime()) || !calendar.toISOString().startsWith(seconds)) {
    return Number.NaN;
  }
  const us = Date.parse(seconds + zone) * 1000 + Number(fraction.padEnd(6, "0"));
  return Number.isSafeInteger(us) ? us : Number.NaN;
}

function assess(completedAt, failedAt, maxAgeMs, now) {
  const issues = [];
  const success = timestampUs(completedAt);
  const ageUs = now * 1000 - success;
  let ageSeconds = null;
  if (completedAt === undefined || completedAt === null) issues.push("missing-success");
  else if (!Number.isFinite(success)) issues.push("invalid-success");
  else if (ageUs < 0) issues.push("future-success");
  else {
    ageSeconds = Math.floor(ageUs / 1_000_000);
    if (ageUs >= maxAgeMs * 1000) issues.push("stale");
  }
  if (failedAt !== undefined) {
    const failure = timestampUs(failedAt);
    if (!Number.isFinite(failure)) issues.push("invalid-failure");
    else if (failure > now * 1000) issues.push("future-failure");
    else if (!Number.isFinite(success) || failure >= success) issues.push("failed");
  }
  return { ageSeconds, issues };
}

function job(success, failure, maxAgeMs, now) {
  // Absent failure markers are normal. A present marker must have a timestamp.
  const failedAt = failure === undefined ? undefined : (failure?.failedAt ?? null);
  const result = assess(success?.completedAt, failedAt, maxAgeMs, now);
  if (success && success.complete !== true) result.issues.push("incomplete");
  return result;
}

function archiver(wal, now) {
  if (!wal) return { ageSeconds: null, issues: ["missing-success"] };
  const noFailures = wal.failedCount === 0 && wal.lastFailedTime === null;
  const failedAt = noFailures ? undefined : (wal.lastFailedTime ?? null);
  const result = assess(wal.lastArchivedTime, failedAt, hour, now);
  if (wal.archiveMode !== "on") result.issues.push("archive-disabled");
  if (
    !Number.isSafeInteger(wal.archivedCount) ||
    wal.archivedCount < 1 ||
    typeof wal.lastArchivedWal !== "string" ||
    !wal.lastArchivedWal.trim() ||
    !Number.isSafeInteger(wal.failedCount) ||
    wal.failedCount < 0 ||
    (wal.failedCount === 0 && !noFailures)
  ) {
    result.issues.push("invalid-archiver-stats");
  }
  return result;
}

export function checkBackupStatus(scope, status, now = Date.now()) {
  if (scope === "local") {
    // local-backup.mjs uses a lowercase outcome after "Last".
    const jobs = status?.jobs;
    const database = job(jobs?.databaseLastsuccess, jobs?.databaseLastfailure, 26 * hour, now);
    const objects = job(jobs?.objectsLastsuccess, jobs?.objectsLastfailure, hour, now);
    const wal = archiver(status?.wal, now);
    if (status?.enabled !== true) {
      database.issues.push("disabled");
      wal.issues.push("disabled");
    }
    return { database, objects, wal };
  }
  if (scope === "offsite") {
    const outcomes = status?.outcomes;
    const upload = outcomes?.["backup-last-success.json"];
    const backup = job(upload, outcomes?.["backup-last-failure.json"], hour, now);
    const maintain = job(
      outcomes?.["maintain-last-success.json"],
      outcomes?.["maintain-last-failure.json"],
      26 * hour,
      now,
    );
    if (
      upload &&
      (typeof upload.snapshotId !== "string" || !/^[a-f0-9]{64}$/.test(upload.snapshotId))
    ) {
      backup.issues.push("invalid-snapshot");
    }
    if (status?.configured !== true) {
      backup.issues.push("disabled");
      maintain.issues.push("disabled");
    }
    return { backup, maintain };
  }
  throw new Error("Expected local or offsite");
}

export function formatBackupMetrics(scope, results, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (scope !== "local" && scope !== "offsite") {
    throw new Error("Expected local or offsite");
  }
  const lines = [
    "# HELP streamflow_backup_status_healthy Whether the backup or WAL job is healthy (1 = healthy, 0 = unhealthy).",
    "# TYPE streamflow_backup_status_healthy gauge",
  ];
  const ageLines = [
    "# HELP streamflow_backup_last_success_age_seconds Age in seconds since the last verified backup or WAL success.",
    "# TYPE streamflow_backup_last_success_age_seconds gauge",
  ];
  for (const [jobName, result] of Object.entries(results)) {
    const healthy = Array.isArray(result?.issues) && result.issues.length === 0 ? 1 : 0;
    lines.push(
      `streamflow_backup_status_healthy{scope="${scope}",backup_job="${jobName}"} ${healthy}`,
    );
    if (Number.isFinite(result?.ageSeconds) && result.ageSeconds !== null) {
      ageLines.push(
        `streamflow_backup_last_success_age_seconds{scope="${scope}",backup_job="${jobName}"} ${result.ageSeconds}`,
      );
    }
  }
  lines.push(...ageLines);
  lines.push(
    "# HELP streamflow_backup_status_generated_at_seconds Unix timestamp when the backup status metrics were generated.",
    "# TYPE streamflow_backup_status_generated_at_seconds gauge",
    `streamflow_backup_status_generated_at_seconds{scope="${scope}"} ${nowSeconds}`,
  );
  return `${lines.join("\n")}\n`;
}

function refreshStagingMetrics() {
  const state =
    process.env.STREAMFLOW_STAGING_STATE_DIR ?? join(homedir(), ".local/share/streamflow-staging");
  const directory = join(state, "backups/automated/metrics");
  const scopes = [["local", "../../scripts/local-backup.mjs"]];
  if (existsSync(join(directory, "offsite.enabled"))) {
    scopes.push(["offsite", "../../scripts/offsite-backup.mjs"]);
  }

  const staging = mkdtempSync(join(directory, ".refresh-"));
  try {
    for (const [scope, relative] of scopes) {
      try {
        const script = fileURLToPath(new URL(relative, import.meta.url));
        const report = spawnSync(process.execPath, [script, "status"], {
          encoding: "utf8",
          timeout: 45_000,
        });
        if (report.status !== 0) throw new Error("Status command failed");

        const results = checkBackupStatus(scope, JSON.parse(report.stdout));
        const filename = `${scope}.prom`;
        const temporary = join(staging, filename);
        writeFileSync(temporary, formatBackupMetrics(scope, results));
        chmodSync(temporary, 0o644);
        renameSync(temporary, join(directory, filename));
      } catch {
        console.error(`Could not refresh ${scope} backup status`);
        process.exitCode = 1;
      }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--refresh") {
    try {
      refreshStagingMetrics();
    } catch {
      console.error("Could not open the staging backup metrics directory");
      process.exitCode = 1;
    }
  } else {
    try {
      const scope = process.argv[2];
      const prometheus = process.argv.includes("--prometheus");
      const results = checkBackupStatus(scope, JSON.parse(readFileSync(0, "utf8")));
      if (prometheus) process.stdout.write(formatBackupMetrics(scope, results));
      else console.log(JSON.stringify(results));
      if (Object.values(results).some(({ issues }) => issues.length)) process.exitCode = 1;
    } catch {
      console.error("Expected local or offsite and a status JSON document on stdin");
      process.exitCode = 2;
    }
  }
}
