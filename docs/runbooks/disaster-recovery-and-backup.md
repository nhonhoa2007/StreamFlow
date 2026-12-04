# Runbook: Database Disaster Recovery, Backup & Restoration Playbook

- **Target Systems:** PostgreSQL Primary Cluster, MinIO/S3 Media Storage, Redis State
- **Target Objectives:** RPO < 1 Hour | RTO < 30 Minutes
- **Author:** StreamFlow SRE & Data Reliability Team
- **Status:** Local staging automatic backups and WAL archiving configured and verified on 2026-12-04; off-site storage remains deferred. The 2026-12-03 same-host full-service sample recorded a 21-minute snapshot-age proxy and a 118.536-second RTO, not a verified deployment RPO. See [Experiment 027](../experiments/027-full-service-recovery-rpo-rto.md) and [Experiment 028](../experiments/028-automatic-local-backups-and-wal.md).

---

## 1. Service Level Objectives (SLOs)

- **Recovery Point Objective (RPO):** Maximum allowable data loss is **1 hour**.
  - *Mechanism:* Continuous WAL (Write-Ahead Log) archiving paired with automated daily logical dumps.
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
private local files; no anonymous or off-site destination is configured.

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

For an isolated PITR, copy a verified `base` into a new PostgreSQL 16 data volume;
mount the archive read-only and set `restore_command` to decompress
`/archive/wal/%f.gz` into `%p`, plus an explicit `recovery_target_name` or
`recovery_target_time`, `recovery_target_action=promote`, and `recovery.signal`.
Disable archiving in the test target and keep it off the source application's
network. Verify a committed write after the base is recovered and a write after
the target is absent. Never restore over the running source data volume.

### 2.3 Schedules, bucket snapshots and operations

| Timer | UTC schedule | Default retention |
| --- | --- | --- |
| `streamflow-local-database-backup.timer` | Daily at 00:00 | Seven completed database sets plus the WAL they require |
| `streamflow-local-object-backup.timer` | Every hour at :00 and :30 | 48 completed two-bucket snapshots, nominally about 24 hours |

Timers use `Persistent=true` to catch missed calendar activations after the user
manager returns. Existing host linger must remain enabled for operation after
logout and boot. Services use a shared `flock` to prevent overlap, retry after
five minutes on failure, and cap starts at three per scheduling interval
(24 hours for DB, 30 minutes for objects). An overlap also retries; it is not
recorded as a successful backup. The host must remain powered on and Docker
available; missed jobs cannot create historical recovery points.

Both public `streamflow-staging` and private `streamflow-staging-private` buckets
are copied through a short-lived tools container on the staging network. Each
new snapshot is published only after both copies and a SHA-256 manifest
complete. The previous success remains intact on failure. These are sequential
copies during normal traffic, not an atomic cross-store snapshot or object
version-history backup. The bucket window can be shorter than the database PITR
window; confirm object availability and application consistency for a selected
recovery point. Off-site copies remain deferred.

```bash
node scripts/local-backup.mjs status
systemctl --user list-timers 'streamflow-local-*-backup.timer' --all
systemctl --user show streamflow-local-database-backup.service streamflow-local-object-backup.service -p Result -p ExecMainStatus
journalctl --user -u streamflow-local-database-backup.service -u streamflow-local-object-backup.service --since today
loginctl show-user "$(id -u)" -p Linger
```

Check the latest success age (DB less than 26 hours, objects less than one hour),
any newer failure, `pg_stat_archiver` progress/failures, free space and timer
activation after host maintenance. Inspect incomplete sets before removing them;
never delete WAL manually to solve space pressure. No external alert delivery is
configured. To pause scheduling, stop/disable only these two timers and stop any
pending service retries; this does not turn off PostgreSQL archiving. Preserve
the archive mount and files until archiving is deliberately disabled with a
PostgreSQL configuration change/recreation, or recovery has been completed.

### 2.4 Off-Site Redundancy
Configure encryption, access controls and off-site synchronization for database backups, WAL and both object buckets. Record the actual storage policy and last successful copy in the deployment evidence.

---

## 3. Step-by-Step Restoration Playbooks

### 3.1 Playbook A: Point-in-Time Recovery (PITR) for Accidental Data Loss
Use case: An accidental `DROP TABLE` or corrupt batch operation occurred at 14:32 UTC.

1. Stop application traffic to prevent further mutations:
   ```bash
   docker compose -f infra/compose/compose.stage-b.yaml stop api-1 api-2 media-worker event-relay analytics-consumer
   ```
2. Restore the latest physical base backup (`pg_basebackup`) into a clean database data directory.
3. Configure `recovery.signal` and `postgresql.conf` parameters:
   ```ini
   recovery_target_time = '2026-11-01 14:30:00 UTC'
   restore_command = 'cp /wal_archives/%f %p'
   recovery_target_action = 'promote'
   ```
4. Start PostgreSQL and verify recovery replay:
   ```sql
   SELECT pg_is_in_recovery(), pg_last_xact_replay_timestamp();
   ```
5. Resume application traffic once recovery completes and database promotes to read-write.

---

### 3.2 Playbook B: Total Hardware Failure (Restore from Logical Dump)
Use case: Primary host server unrecoverable; spin up replacement cluster from clean state.

1. Provision replacement instance and clone repository:
   ```bash
   git clone https://github.com/streamflow/streamflow.git
   cd streamflow
   ```
2. Initialize fresh database container:
   ```bash
   docker compose -f infra/compose/compose.stage-b.yaml up -d postgres
   ```
3. Copy latest off-site snapshot and restore inside container:
   ```bash
   docker compose -f infra/compose/compose.stage-b.yaml exec -T postgres \
     pg_restore -U postgres -d streamflow --clean /var/lib/postgresql/data/backups/latest_offsite.dump
   ```
4. Synchronize media assets from DR object storage:
   ```bash
   mc mirror --overwrite remote-dr/streamflow-media-backup local/streamflow-media-dev
   mc mirror --overwrite remote-dr/streamflow-media-private-backup local/streamflow-media-dev-private
   ```
5. Run migrations to verify schema parity:
   ```bash
   pnpm --filter @streamflow/database db:migrate
   ```
6. Start full service stack:
   ```bash
   docker compose -f infra/compose/compose.stage-b.yaml up -d
   ```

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
