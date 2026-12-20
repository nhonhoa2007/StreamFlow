import assert from "node:assert";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { checkBackupStatus, formatBackupMetrics } from "./backup-status.mjs";

test("monitoring infrastructure contains Prometheus scrape config, alerts, and Grafana dashboard", () => {
  const promPath = path.resolve("infra/monitoring/prometheus.yml");
  const alertsPath = path.resolve("infra/monitoring/alerts.yml");
  const dashPath = path.resolve("infra/monitoring/dashboards/streamflow-overview.json");

  assert.ok(fs.existsSync(promPath), "prometheus.yml must exist");
  assert.ok(fs.existsSync(alertsPath), "alerts.yml must exist");
  assert.ok(fs.existsSync(dashPath), "streamflow-overview.json must exist");

  // 1. Prometheus Scrape Configuration
  const promContent = fs.readFileSync(promPath, "utf-8");
  assert.match(promContent, /job_name:\s*["']?streamflow-api["']?/);
  assert.match(promContent, /metrics_path:\s*["']?\/metrics["']?/);

  // 2. Alert Rules
  const alertsContent = fs.readFileSync(alertsPath, "utf-8");
  assert.match(alertsContent, /alert:\s*HighErrorRate/);
  assert.match(alertsContent, /alert:\s*HighP95Latency/);
  assert.match(alertsContent, /alert:\s*PostgresConnectionSaturation/);
  assert.match(alertsContent, /alert:\s*QueueLagHigh/);
  assert.match(alertsContent, /alert:\s*StreamFlowMetricsCollectionFailed/);
  assert.match(alertsContent, /name:\s*streamflow-backup-alerts/);
  assert.match(alertsContent, /alert:\s*BackupStatusMissing/);
  assert.match(alertsContent, /alert:\s*BackupStatusStaleReport/);
  assert.match(alertsContent, /alert:\s*BackupOrWalUnhealthy/);

  // 3. Grafana Dashboard JSON
  const dashContent = fs.readFileSync(dashPath, "utf-8");
  const parsedDash = JSON.parse(dashContent);
  assert.ok(parsedDash.title.includes("StreamFlow"), "Dashboard title must mention StreamFlow");
  assert.ok(Array.isArray(parsedDash.panels), "Dashboard must contain panels array");
  const expressions = parsedDash.panels.flatMap(({ targets }) => targets.map(({ expr }) => expr));
  for (const metric of [
    "postgres_client_sessions",
    "media_tasks_count",
    "media_tasks_oldest_age_seconds",
    "outbox_events_count",
    "outbox_events_oldest_age_seconds",
  ]) {
    assert.ok(
      expressions.some((expression) => expression.includes(metric)),
      `Missing ${metric}`,
    );
  }
});

const now = Date.parse("2026-12-05T12:00:00Z");
const hour = 3_600_000;
const ago = (ms) => new Date(now - ms).toISOString();
const success = () => ({ complete: true, completedAt: ago(60_000) });

function localStatus() {
  return {
    enabled: true,
    jobs: { databaseLastsuccess: success(), objectsLastsuccess: success() },
    wal: {
      archiveMode: "on",
      archiveTimeout: "5min",
      archivedCount: 8,
      lastArchivedWal: "000000010000000000000006",
      lastArchivedTime: "2026-12-05T18:59:00.5306+07:00",
      failedCount: 0,
      lastFailedTime: null,
    },
  };
}

function offsiteStatus() {
  return {
    configured: true,
    outcomes: {
      "backup-last-success.json": { ...success(), snapshotId: "a".repeat(64) },
      "maintain-last-success.json": success(),
    },
  };
}

test("missing status never passes as a fresh backup or WAL archive", () => {
  for (const scope of ["local", "offsite"]) {
    const results = checkBackupStatus(scope, {}, now);
    for (const { issues, ageSeconds } of Object.values(results)) {
      assert.ok(issues.includes("missing-success"));
      assert.equal(ageSeconds, null);
    }
  }
  const local = localStatus();
  local.enabled = false;
  local.jobs.objectsLastsuccess.complete = false;
  local.wal.archiveMode = "off";
  const result = checkBackupStatus("local", local, now);
  assert.ok(result.database.issues.includes("disabled"));
  assert.ok(result.objects.issues.includes("incomplete"));
  assert.ok(result.wal.issues.includes("archive-disabled"));
  const offsite = offsiteStatus();
  offsite.outcomes["backup-last-success.json"].snapshotId = "short";
  assert.ok(checkBackupStatus("offsite", offsite, now).backup.issues.includes("invalid-snapshot"));
  offsite.configured = false;
  assert.ok(checkBackupStatus("offsite", offsite, now).maintain.issues.includes("disabled"));
});

for (const [scope, job, limit] of [
  ["local", "database", 26 * hour],
  ["local", "objects", hour],
  ["offsite", "backup", hour],
  ["offsite", "maintain", 26 * hour],
]) {
  test(`${job} reports the age boundary, invalid times and failure until a later success`, () => {
    const status = scope === "local" ? localStatus() : offsiteStatus();
    const records = status.jobs ?? status.outcomes;
    const key = (outcome) =>
      scope === "local" ? `${job}Last${outcome}` : `${job}-last-${outcome}.json`;
    const marker = records[key("success")];
    const check = () => checkBackupStatus(scope, status, now)[job];
    marker.completedAt = ago(limit - 1);
    assert.deepStrictEqual(check().issues, []);
    marker.completedAt = ago(limit);
    assert.deepStrictEqual(check(), { ageSeconds: limit / 1000, issues: ["stale"] });
    marker.completedAt = ago(-1);
    assert.deepStrictEqual(check().issues, ["future-success"]);
    marker.completedAt = "2026-02-29T12:00:00Z";
    assert.deepStrictEqual(check().issues, ["invalid-success"]);
    marker.completedAt = ago(60_000);
    records[key("failure")] = {};
    assert.deepStrictEqual(check().issues, ["invalid-failure"]);
    records[key("failure")].failedAt = ago(-1);
    assert.deepStrictEqual(check().issues, ["future-failure"]);
    records[key("failure")].failedAt = marker.completedAt;
    assert.deepStrictEqual(check().issues, ["failed"]);
    records[key("failure")].failedAt = ago(30_000);
    assert.deepStrictEqual(check().issues, ["failed"]);
    marker.completedAt = ago(10_000);
    assert.deepStrictEqual(check(), { ageSeconds: 10, issues: [] });
  });
}

test("WAL checks preserve PostgreSQL offsets and failure ordering down to microseconds", () => {
  const status = localStatus();
  const check = () => checkBackupStatus("local", status, now).wal;
  assert.deepStrictEqual(check(), { ageSeconds: 59, issues: [] });
  status.wal.failedCount = 3;
  assert.ok(check().issues.includes("invalid-failure"));
  status.wal.lastFailedTime = "2026-12-05T11:59:00.530601+00:00";
  assert.deepStrictEqual(check().issues, ["failed"]);
  status.wal.lastArchivedTime = "2026-12-05T11:59:00.530602+00:00";
  assert.deepStrictEqual(check().issues, []);
  status.wal.lastFailedTime = ago(-1);
  assert.deepStrictEqual(check().issues, ["future-failure"]);
});

test("missing, malformed, stale and future WAL progress require investigation", () => {
  for (const [lastArchivedTime, issue] of [
    [null, "missing-success"],
    ["2026-12-05T11:59:00", "invalid-success"],
    [ago(hour), "stale"],
    ["2026-12-05T12:00:00.000001Z", "future-success"],
  ]) {
    const status = localStatus();
    status.wal.lastArchivedTime = lastArchivedTime;
    assert.deepStrictEqual(checkBackupStatus("local", status, now).wal.issues, [issue]);
  }
  for (const patch of [
    { archivedCount: 0 },
    { lastArchivedWal: null },
    { failedCount: -1 },
    { failedCount: 0, lastFailedTime: ago(120_000) },
  ]) {
    const status = localStatus();
    Object.assign(status.wal, patch);
    assert.ok(checkBackupStatus("local", status, now).wal.issues.length > 0);
  }
});

test("offline CLI reads only stdin, returns actionable exit codes and omits raw fields", () => {
  const run = (input, scope = "local") =>
    spawnSync(process.execPath, ["infra/monitoring/backup-status.mjs", scope], {
      encoding: "utf8",
      env: {},
      input,
    });
  const status = localStatus();
  const recent = new Date().toISOString();
  status.jobs.databaseLastsuccess.completedAt = recent;
  status.jobs.objectsLastsuccess.completedAt = recent;
  status.wal.lastArchivedTime = recent;
  status.jobs.databaseLastsuccess.database = { systemIdentifier: "do-not-print" };
  const healthy = run(JSON.stringify(status));
  assert.equal(healthy.status, 0, healthy.stderr);
  assert.doesNotMatch(healthy.stdout + healthy.stderr, /do-not-print/);
  assert.equal(run("{}").status, 1);
  assert.equal(run("{}", "unknown").status, 2);
  const invalid = run("{do-not-print");
  assert.equal(invalid.status, 2);
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /do-not-print/);
});

test("formatBackupMetrics and --prometheus CLI expose sanitized health and age gauges", () => {
  const fixedSeconds = Math.floor(now / 1000);
  const healthyResults = checkBackupStatus("local", localStatus(), now);
  const healthyMetrics = formatBackupMetrics("local", healthyResults, fixedSeconds);
  assert.match(
    healthyMetrics,
    /streamflow_backup_status_healthy\{scope="local",job="database"\} 1/,
  );
  assert.match(healthyMetrics, /streamflow_backup_status_healthy\{scope="local",job="objects"\} 1/);
  assert.match(healthyMetrics, /streamflow_backup_status_healthy\{scope="local",job="wal"\} 1/);
  assert.match(
    healthyMetrics,
    /streamflow_backup_last_success_age_seconds\{scope="local",job="database"\} 60/,
  );
  assert.match(
    healthyMetrics,
    new RegExp(`streamflow_backup_status_generated_at_seconds\\{scope="local"\\} ${fixedSeconds}`),
  );

  // Missing, stale, future, and newer-failure states mark job unhealthy and omit age when null
  const degraded = localStatus();
  degraded.jobs.databaseLastsuccess = undefined;
  degraded.jobs.objectsLastsuccess.completedAt = ago(2 * hour);
  degraded.wal.lastArchivedTime = ago(-10_000);
  degraded.jobs.objectsLastfailure = { failedAt: ago(1_000) };
  const degradedResults = checkBackupStatus("local", degraded, now);
  const degradedMetrics = formatBackupMetrics("local", degradedResults, fixedSeconds);
  assert.match(
    degradedMetrics,
    /streamflow_backup_status_healthy\{scope="local",job="database"\} 0/,
  );
  assert.match(
    degradedMetrics,
    /streamflow_backup_status_healthy\{scope="local",job="objects"\} 0/,
  );
  assert.match(degradedMetrics, /streamflow_backup_status_healthy\{scope="local",job="wal"\} 0/);
  assert.doesNotMatch(
    degradedMetrics,
    /streamflow_backup_last_success_age_seconds\{scope="local",job="database"\}/,
  );
  assert.doesNotMatch(
    degradedMetrics,
    /streamflow_backup_last_success_age_seconds\{scope="local",job="wal"\}/,
  );
  assert.match(
    degradedMetrics,
    /streamflow_backup_last_success_age_seconds\{scope="local",job="objects"\} 7200/,
  );

  // Recovery returns job to 1
  const recovered = localStatus();
  recovered.jobs.databaseLastfailure = { failedAt: ago(120_000) };
  const recoveredMetrics = formatBackupMetrics(
    "local",
    checkBackupStatus("local", recovered, now),
    fixedSeconds,
  );
  assert.match(
    recoveredMetrics,
    /streamflow_backup_status_healthy\{scope="local",job="database"\} 1/,
  );

  // CLI --prometheus omits raw fields and exits 0 healthy / 1 unhealthy
  const status = localStatus();
  const recent = new Date().toISOString();
  status.jobs.databaseLastsuccess.completedAt = recent;
  status.jobs.objectsLastsuccess.completedAt = recent;
  status.wal.lastArchivedTime = recent;
  status.jobs.databaseLastsuccess.database = { systemIdentifier: "secret-sys-id" };
  const cliHealthy = spawnSync(
    process.execPath,
    ["infra/monitoring/backup-status.mjs", "local", "--prometheus"],
    { encoding: "utf8", env: {}, input: JSON.stringify(status) },
  );
  assert.equal(cliHealthy.status, 0, cliHealthy.stderr);
  assert.match(
    cliHealthy.stdout,
    /streamflow_backup_status_healthy\{scope="local",job="database"\} 1/,
  );
  assert.doesNotMatch(cliHealthy.stdout + cliHealthy.stderr, /secret-sys-id/);

  const cliUnhealthy = spawnSync(
    process.execPath,
    ["infra/monitoring/backup-status.mjs", "local", "--prometheus"],
    { encoding: "utf8", env: {}, input: "{}" },
  );
  assert.equal(cliUnhealthy.status, 1);
  assert.match(
    cliUnhealthy.stdout,
    /streamflow_backup_status_healthy\{scope="local",job="database"\} 0/,
  );
});
