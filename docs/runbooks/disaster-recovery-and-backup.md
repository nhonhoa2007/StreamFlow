# Runbook: Database Disaster Recovery, Backup & Restoration Playbook

- **Target Systems:** PostgreSQL Primary Cluster, MinIO/S3 Media Storage, Redis State
- **Target Objectives:** RPO < 1 Hour | RTO < 30 Minutes
- **Author:** StreamFlow SRE & Data Reliability Team
- **Status** — On 2026-12-28 a fresh QEMU guest restored R2 v2 and passed API and browser acceptance in 226.309 seconds on the staging hardware. Independent physical-host recovery and actual write loss remain unverified. See [Experiment 033](../experiments/033-qemu-r2-recovery.md) for timing boundaries, [Experiment 027](../experiments/027-full-service-recovery-rpo-rto.md) for the prior local drill, [Experiment 028](../experiments/028-automatic-local-backups-and-wal.md) for WAL and [Experiment 029](../experiments/029-r2-offsite-backups.md) for R2.

---

## 1. Service Level Objectives (SLOs)

- **Recovery Point Objective (RPO):** Maximum allowable data loss is **1 hour**.
  - PITR uses daily verified physical bases and continuous WAL (Write-Ahead Log)
    archiving. The daily logical dumps support separate logical restores.
- **Recovery Time Objective (RTO):** Service restoration within **30 minutes** of incident declaration.
  - *Mechanism:* Automated Docker/Kubernetes containerized restoration procedures and scripted verification drills.

---

## 2. Automated Backup Architecture

### 2.1 Automatic local staging backups

The opt-in local implementation targets only Docker context `default`, Compose
project `streamflow-staging`, and its existing PostgreSQL 16 database. It uses
`infra/compose/compose.staging.backup.yaml`; the original named PostgreSQL data
volume is preserved. The independent `streamflow-stage-b-load` project is not a
target. Host systemd user timers require Linux, Docker access, Node.js 22 or
newer, `flock`, and an active user manager with linger enabled.

Run from the repository root with the existing protected staging configuration:

```bash
# Preserve a safety dump and both buckets before the one-time DB recreation.
node scripts/local-backup.mjs safety-dump
node scripts/local-backup.mjs objects
node scripts/local-backup.mjs init
bash scripts/local-staging.sh compose config --quiet
bash scripts/local-staging.sh compose up -d --no-deps --pull never --wait postgres
node scripts/local-backup.mjs database
node scripts/local-backup.mjs install-timers
node scripts/local-backup.mjs status
```

After the overlay is enabled, [configure the backup status refresh timer](#25-check-backup-and-wal-status).

`init` creates a protected destination and enables overlay selection in
`local-staging.sh`; it does not restart a service itself. Applying the overlay
requires the PostgreSQL-only `up` above, rather than `restart`, because the
command and mounts change. Expect a brief database interruption. The same
PostgreSQL image and existing data volume should be checked before applying.
Re-running `init` preserves completed backup sets and existing credentials.

Default state is `~/.local/share/streamflow-staging`. Use `--state-dir /absolute/path`
for the backup CLI and the matching `STREAMFLOW_STAGING_STATE_DIR` for
`local-staging.sh` when using a different protected state directory. Never put
backup data or the environment file inside Git.

The destination `backups/automated` is outside PGDATA:

| Path | Contents and retention |
| --- | --- |
| `postgres/database/<UTC-ID>/base` | Plain physical base backup, verified by PostgreSQL 16 `pg_verifybackup` |
| `postgres/database/<UTC-ID>/database.dump` | Custom-format logical dump; `pg_restore --list` validates its catalog |
| `postgres/database/<UTC-ID>/COMPLETE` | Published only after physical and logical validation |
| `postgres/wal/*.gz` | Continuously archived WAL; cleanup uses the oldest retained verified base's start segment |
| `objects/<UTC-ID>` | Copies of both buckets, per-file SHA-256 manifest and completion metadata |
| `safety/*.dump` | Explicit pre-change dumps; automatic retention does not delete these |
| `*-last-success.json`, `*-last-failure.json` | Job outcome timestamps; a failed run never replaces last success |

The PostgreSQL subtree is owned by the container's postgres user and mode `0700`;
access it with that container identity. Host-managed snapshot directories use
`0700`, and reports/manifests use `0600`. Private source and preview objects stay
private local files. This local backup implementation does not expose buckets
or configure an off-site destination itself; encrypted R2 redundancy is a
separate layer described below.

### 2.2 Continuous WAL archiving and physical bases

The overlay sets `wal_level=replica`, `archive_mode=on`, and
`archive_timeout=300s`. The archive command calls
`infra/postgres/archive-wal.sh`: it compresses and verifies a private temporary
file, flushes it, then publishes with an atomic no-clobber link. An identical
retry succeeds; a different or corrupt existing archive fails without replacing
it. Monitor archive failures and available disk space: a timeout is not a
successful-delivery guarantee.

Every daily database run uses `pg_basebackup --wal-method=stream`, verifies the
physical base, and creates a separate logical dump. Logical dumps alone are not
WAL replay bases. Retention keeps the newest **seven completed database sets**,
not a guaranteed seven-day window; manual runs also count. Before deletion, every
retained physical base is re-verified. WAL cleanup is anchored to the earliest
required segment across retained bases, compares segment positions across
timelines, and preserves timeline history. It is never based on file age alone.
Unknown directories and incomplete sets are preserved for investigation.

On the source, the overlay binds `${STREAMFLOW_LOCAL_BACKUP_DIR}/postgres` to
`/backups`. PostgreSQL passes `%p`, `%f` and `/backups/wal` to the script, which
publishes `/backups/wal/%f.gz`. [Playbook A](#31-playbook-a-point-in-time-recovery-pitr-for-accidental-data-loss)
uses a separate read-only mount on the recovery target.

### 2.3 Schedules, bucket snapshots and operations

| Timer | UTC schedule | Default retention |
| --- | --- | --- |
| `streamflow-local-database-backup.timer` | Daily at 00:00 | Seven completed database sets plus the WAL they require |
| `streamflow-local-object-backup.timer` | Every hour at :00 and :30 | 48 completed two-bucket snapshots, nominally about 24 hours |

Timers use `Persistent=true` to catch missed calendar activations after the user
manager returns. Existing host linger must remain enabled for operation after
logout and boot. Services wait up to 15 minutes for the shared `flock` instead
of rejecting another active backup immediately. Docker and the required source
containers must become ready before a job takes the lock. When queued together,
database jobs run before object jobs. Failed services retry every five minutes
without a three-start cap; a lock timeout remains a failed attempt. The
90-minute service timeout includes readiness, lock waiting and the backup
operation. The host must remain powered on; missed jobs cannot create historical
recovery points.

Both public `streamflow-staging` and private `streamflow-staging-private` buckets
are copied through a short-lived tools container on the staging network. Each
new snapshot is published only after both copies and a SHA-256 manifest
complete. The previous success remains intact on failure. These are sequential
copies during normal traffic, not an atomic cross-store snapshot or object
version-history backup. The bucket window can be shorter than the database PITR
window; confirm object availability and application consistency for a selected
recovery point. Encrypted off-site copies are described below.

```bash
node scripts/local-backup.mjs status
systemctl --user list-timers 'streamflow-local-*-backup.timer' --all
systemctl --user show streamflow-local-database-backup.service streamflow-local-object-backup.service -p Result -p ExecMainStatus
journalctl --user -u streamflow-local-database-backup.service -u streamflow-local-object-backup.service --since today
loginctl show-user "$(id -u)" -p Linger
```

After host maintenance, [check backup and WAL status](#25-check-backup-and-wal-status),
free space and timer activation. Inspect incomplete sets before removing them.
Never delete WAL manually to solve space pressure. To pause scheduling,
disable and stop only these two timers and stop pending service retries.
PostgreSQL archiving continues independently. Preserve
the archive mount and files until archiving is deliberately disabled with a
PostgreSQL configuration change/recreation, or recovery has been completed.

### 2.4 Encrypted Cloudflare R2 redundancy

The host wrapper copies only completed database sets, archived WAL and completed
snapshots of both buckets into the active Restic repository prefix
`streamflow-backups/staging/restic-v2` in Cloudflare R2. Restic encrypts and
deduplicates backups before upload. A dedicated Node/Restic image is built from
pinned base images. The Dockerfile-specific ignore file admits only the runner
and its source selector to that build context.

The cutover preserved all 311 snapshots under the legacy
`streamflow-backups/staging/restic-v1` prefix in the same R2 destination. The
original Restic password is unavailable, so their encrypted contents cannot
currently be opened. Leave the legacy prefix untouched.

For fresh provisioning only, set
`OFFSITE_BACKUP_PREFIX=streamflow-backups/staging/restic-v2` in the private
environment file passed with `--env-file` to `node scripts/offsite-backup.mjs prepare`.
The CLI defaults to v1 when the override is absent. For recovery, install the
existing v2 kit using [Playbook B](#32-playbook-b-total-hardware-failure-restore-from-r2-snapshot).

The persistent user timers run uploads at minutes **05, 20, 35 and 50** of each
UTC hour, five minutes after the nearest quarter-hour boundary. Repository
maintenance runs daily at **03:10 UTC** and ten minutes after the user manager
starts, so a failed attempt from a prior boot can be retried on the next boot.
It keeps snapshots within 30 days and at least one snapshot, and checks repository
data before and after pruning.

When catch-up jobs are queued together, the order is **database → objects → R2
upload → maintenance**. CLI readiness checks wait up to five minutes for Docker,
R2 endpoint DNS and fresh upstream success markers before taking locks. Uploads
require database completion within 26 hours and object completion within
65 minutes; maintenance requires an upload within one hour. The runner rechecks
freshness after lock acquisition. Uploads take the local backup lock before the
repository lock; other R2 operations use only the repository lock. Each lock
wait is bounded at 15 minutes. All services retry failures every five minutes
without the former three-start limit. Check durable success/failure timestamps
after reboot: an inactive service's default exit status is not proof that its
last scheduled operation succeeded.

These schedules do not guarantee a 15-minute RPO: the host, Docker, R2 and local
source backups must all remain available, and the database and bucket snapshots
are captured sequentially rather than atomically.

On 2026-12-27, an exact restore of a fresh v2 snapshot succeeded using the
separate recovery kit on the staging host. All 7,055 restored files matched. PostgreSQL physical
recovery replayed archived WAL and matched a logical restore across 33 public
tables. All 115 objects reloaded into isolated MinIO matched on read-back.

[Experiment 029](../experiments/029-r2-offsite-backups.md) records the initial
v1 upload and restore on 2026-12-04.
[Experiment 030](../experiments/030-backup-scheduling-recovery.md) records the
lock, startup-order and retry fix on 2026-12-05. For routine operation, confirm
that the status reports the active v2 prefix and check the timers and repository.

```bash
node scripts/offsite-backup.mjs status
systemctl --user list-timers 'streamflow-offsite-*' --all
node scripts/offsite-backup.mjs snapshots
node scripts/offsite-backup.mjs check
```

To make a protected, explicit restore into a new empty directory:

```bash
node scripts/offsite-backup.mjs restore --snapshot <full-snapshot-ID> --target /absolute/empty/private/path
```

Keep a separate v2 recovery kit in secure storage accessible if the staging
host is lost. The kit contains `repository.json`, `r2.env` and `restic-password`.
Keep it out of Git and retain the generated
`~/.local/share/streamflow-staging/offsite/RECOVERY.md` instructions with it. The
kit holds the R2 credential and the Restic password. Losing every copy of the
password makes the repository unrecoverable.

### 2.5 Check backup and WAL status

Staging Prometheus scrapes both API replicas. With the local backup overlay it
also scrapes a private backup exporter. The exporter reads a dedicated directory
of sanitized metrics through a read-only mount. The host refresh command checks
job markers and queries PostgreSQL through the backup CLI. It publishes numeric
health, age and generation time using atomic file replacement. Retaining the
last report on collection failure lets Prometheus detect a stale report.

After enabling the backup overlay, run the following as the staging account
from the repository root. The metrics directory is readable by the exporter
and its parent backup directory remains private. Use the existing state
directory if staging was provisioned with a custom path.

```bash
state_dir=${STREAMFLOW_STAGING_STATE_DIR:-$HOME/.local/share/streamflow-staging}
export STREAMFLOW_STAGING_STATE_DIR="$state_dir"
metrics_dir="$state_dir/backups/automated/metrics"
install -d -m 0755 "$metrics_dir"
bash scripts/local-staging.sh compose up -d --wait prometheus

unit_dir="$HOME/.config/systemd/user"
mkdir -p "$unit_dir"
cat >"$unit_dir/streamflow-backup-status.service" <<EOF
[Unit]
Description=Refresh StreamFlow staging backup metrics

[Service]
Type=oneshot
UMask=0077
Environment="STREAMFLOW_STAGING_STATE_DIR=$state_dir"
ExecStart="$(command -v node)" "$PWD/infra/monitoring/backup-status.mjs" --refresh
TimeoutStartSec=2min
EOF
cat >"$unit_dir/streamflow-backup-status.timer" <<'EOF'
[Unit]
Description=Refresh StreamFlow staging backup metrics every five minutes

[Timer]
OnCalendar=*:0/5
AccuracySec=15s
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now streamflow-backup-status.timer
systemctl --user start streamflow-backup-status.service
```

When encrypted R2 backups are configured, enable their metrics with
`touch "$metrics_dir/offsite.enabled"` and start the refresh service again.
Remove that marker when retiring the R2 backup configuration. To verify the
default staging metrics endpoint and refresh schedule:

```bash
systemctl --user list-timers streamflow-backup-status.timer --all
journalctl --user -u streamflow-backup-status.service --since today
curl -fsSG http://127.0.0.1:19091/api/v1/query \
  --data-urlencode 'query=streamflow_backup_status_healthy{job="streamflow-backup"}'
```

Expect health gauges for local `database`, `objects` and `wal`, plus `backup`
and `maintain` when R2 monitoring is enabled. Look for sustained missing,
stale or unhealthy status in Prometheus Alerts. Notification delivery depends
on separately configured alert routing.

On the configured host, check each enabled scope separately. The existing
`status` commands access protected state and the local command queries
PostgreSQL. Only the downstream checker runs offline. It reads JSON from
stdin and emits each job's age in seconds and issue codes. Keep the original
reports private. For an offline exercise, run the fixture tests alone with
`node --test infra/monitoring/monitoring.test.mjs`.

```bash
(
  set -o pipefail
  local_rc=0
  offsite_rc=0
  node scripts/local-backup.mjs status | node infra/monitoring/backup-status.mjs local || local_rc=$?
  printf 'local exit %d\n' "$local_rc"
  # Omit the next two lines if encrypted R2 copies are not configured.
  node scripts/offsite-backup.mjs status | node infra/monitoring/backup-status.mjs offsite || offsite_rc=$?
  printf 'offsite exit %d\n' "$offsite_rc"
  exit "$((local_rc != 0 ? local_rc : offsite_rc))"
)
```

The subshell prints each pipeline's exit status and returns the first nonzero
status, or `0` if all checks pass. The checker returns `0` for fresh results,
`1` for findings and `2` for unreadable JSON or an invalid scope. A failed
producer leaves health unknown. Treat missing, incomplete or future-dated
records as unresolved. Verify the clocks, timer activations and service
journals. A failure stays open until a strictly later success. Recheck after
the next attempt.

| Signal | Investigate at this age | Basis |
| --- | --- | --- |
| Database | 26 hours | Daily backup and upload prerequisite |
| Objects | 1 hour | Local operating limit. R2 upload readiness separately allows under 65 minutes |
| R2 upload | 1 hour | Maintenance prerequisite. Confirm the full snapshot ID is present |
| R2 maintenance | 26 hours | Review the daily job with the same two-hour margin as the database |
| WAL | 1 hour | Review against the recovery point objective, allowing for idle periods |

For WAL, check that archiving is on and compare `lastArchivedTime` and
`lastFailedTime`. A cumulative `failedCount` can remain positive after
recovery. If the archive stops advancing, compare successive readings with
known write activity, inspect PostgreSQL logs and check the archive mount and
free space. The 300-second switch timeout alone cannot establish progress on
an idle server. A recent archive timestamp cannot establish continuity through
a PITR target. Validate the base and WAL chain separately.

---

## 3. Step-by-Step Restoration Playbooks

### 3.1 Playbook A: Point-in-Time Recovery (PITR) for Accidental Data Loss
Suppose a bad batch committed at 14:32 UTC. Record the incident time, choose
the last safe target in UTC and identify writes on both sides of it. The time
below is an example. **Skip step 1 for drills and host-loss restores.**

1. For a live local staging incident only, fence external writers and suspend
   migrations. Confirm Docker context `default`, project `streamflow-staging`
   and the protected state directory. The helper selects
   `infra/compose/compose.staging.yaml` and adds
   `infra/compose/compose.staging.backup.yaml` when
   `backups/automated/enabled` exists. Confirm the enabled overlay and running
   archiver before relying on local WAL. Stop ingress and application services
   while leaving PostgreSQL and its archive intact.
   ```bash
   bash scripts/local-staging.sh compose config --services
   bash scripts/local-staging.sh compose stop nginx web api-1 api-2 media-worker event-relay analytics-consumer
   ```
2. Preserve the source data volume and a stable copy of the required backup
   set and WAL before retention can prune them. Mount the protected
   `backups/automated/postgres` tree (or `/private/restore/postgres` from
   Playbook B) **read-only at `/archive`** on an isolated PostgreSQL 16
   target with no network or published ports. Use the matching source image
   and the postgres identity. Select a `COMPLETE` set in
   `/archive/database/<UTC-ID>` whose `metadata.json` confirms the correct
   cluster and completion **before** the target. Check the start WAL against
   `base/backup_label` and confirm continuous WAL and timeline history through
   the target. Stop if the required archive is incomplete or corrupt.
3. Run `pg_verifybackup --exit-on-error` on the selected `base` directory.
   Copy its contents, preserving ownership and permissions, into a **new,
   empty** data volume at `/var/lib/postgresql/data`. Never attach the source
   data volume or use `database.dump` for replay. In the copy only, create an
   empty `recovery.signal` and set these parameters in `postgresql.conf`.
   Check for conflicting overrides in `postgresql.auto.conf` and startup
   arguments. For an existing named restore point, replace
   `recovery_target_time` with `recovery_target_name`.
   ```ini
   archive_mode = off
   recovery_target_time = '2026-11-01 14:30:00 UTC'
   restore_command = 'gzip -dc "/archive/wal/%f.gz" > "%p"'
   recovery_target_action = 'promote'
   ```
4. Start only the isolated target. Check its logs for recovery reaching the
   requested target and promotion, then query it over its local socket.
   ```sql
   SELECT pg_is_in_recovery(), pg_last_xact_replay_timestamp();
   ```
5. Require `pg_is_in_recovery() = false`, a committed write **after the base
   and before the target** to be present, and the bad write to be absent.
   If any check fails, keep the target isolated. For a drill, end here.
   For an incident, reconcile both buckets and pending events, keep the old
   writers fenced and verify the replacement stack uses the recovered volume.
   Re-establish backups and archiving for the replacement, verify readiness
   and access controls, then resume traffic on that stack only.

---

### 3.2 Playbook B: Total Hardware Failure (Restore from R2 Snapshot)
Use this procedure when the original host is unavailable. The
[2026-12-28 QEMU drill](../experiments/033-qemu-r2-recovery.md) used a fresh
guest on the staging hardware. For a physical host-loss drill, obtain images
and recovery credentials independently of the original host.

1. Provision a private replacement host with Docker, Node.js 22 or newer, and
   this repository checkout. Obtain `repository.json`, `r2.env`, and
   `restic-password` from the separate v2 recovery kit. Install them with mode
   `0600` under `~/.local/share/streamflow-staging/offsite`. Use mode `0700` for
   the `offsite` directory and its `runtime` subdirectory. Confirm that both
   configuration files refer to `streamflow-backups/staging/restic-v2`. Build
   the image from the pinned Dockerfile using the `default` Docker context and
   set `imageId` in `repository.json` to that image's local ID.
   ```bash
   docker --context default build --pull -f infra/docker/offsite-backup.Dockerfile -t streamflow-offsite-backup:local .
   docker --context default image inspect streamflow-offsite-backup:local --format '{{.Id}}'
   ```
2. Select an explicit full snapshot ID and restore it to a new empty private
   directory outside the staging state path:
   ```bash
   node scripts/offsite-backup.mjs snapshots
   node scripts/offsite-backup.mjs restore --snapshot <full-snapshot-ID> --target /private/restore
   ```
   The snapshot includes completed local database/WAL artifacts, bucket
   snapshots, and encrypted staging/TLS configuration under `config/`. The R2
   credential and Restic password are separate recovery-kit files.
3. Select a verified physical database base under
   `/private/restore/postgres/database/<UTC-ID>/base` and follow [PITR](#31-playbook-a-point-in-time-recovery-pitr-for-accidental-data-loss)
   with the restored compressed WAL under `/private/restore/postgres/wal`.
   Restore each bucket from a completed directory under `/private/restore/objects`
   and verify each file against that snapshot's `manifest.json` before exposing
   the replacement service.
4. Restore the application configuration from `/private/restore/config` into
   protected host paths, verify its ownership and permissions, then start the
   stack using the normal [local staging runbook](local-staging.md). Validate
   API readiness, web access, public object delivery and private access before
   resuming traffic.
5. Record the recovered write point, full-service RPO/RTO, bucket checksums and
   any differences from the source host.

---

## 4. Periodic DR Drill Checklist

Run a recovery drill after storage/schema changes and periodically for the deployed system.

1. Check the isolated PostgreSQL backup path with locally installed `initdb`, `postgres`, `createdb`, `pg_dump` and `pg_restore` from the same major version. Build `@streamflow/database` first. The script creates a temporary native cluster, writes a real custom-format dump and restores it into a second database. It compares all public tables and verifies a post-backup row is absent.
   ```bash
   node scripts/dr-backup-restore-drill.mjs
   ```
2. Read the JSON report for the restored data checksum, table/row counts, elapsed restore time and age of the selected backup at simulated recovery. Its RPO/RTO results cover this isolated dataset and backup point.
3. For deployment recovery, restore a representative database and both buckets into an isolated replacement stack. Verify published HLS, owner-only private preview and a fresh upload/review/publication cycle. Compare the latest recoverable write with the incident timestamp and measure time until the whole service is usable. Check public/private access policies and deletion/purge behavior after restore.
4. Record deployment RPO/RTO, object checksums, test outcomes and any unverified provider configuration in the capacity experiment or a postmortem.
