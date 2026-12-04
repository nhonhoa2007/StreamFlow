# Runbook: Database Disaster Recovery, Backup & Restoration Playbook

- **Target Systems:** PostgreSQL Primary Cluster, MinIO/S3 Media Storage, Redis State
- **Target Objectives:** RPO < 1 Hour | RTO < 30 Minutes
- **Author:** StreamFlow SRE & Data Reliability Team
- **Status:** Recovery procedure. A same-host PostgreSQL 16 / full-service restore sample on 2026-12-03 recorded a 21-minute snapshot-age proxy and a 118.536-second RTO. Recoverable-write RPO, recurring scheduling, WAL archiving and off-site copies still require deployment configuration and verification. See [Experiment 027](../experiments/027-full-service-recovery-rpo-rto.md).

---

## 1. Service Level Objectives (SLOs)

- **Recovery Point Objective (RPO):** Maximum allowable data loss is **1 hour**.
  - *Mechanism:* Continuous WAL (Write-Ahead Log) archiving paired with automated daily logical dumps.
- **Recovery Time Objective (RTO):** Service restoration within **30 minutes** of incident declaration.
  - *Mechanism:* Automated Docker/Kubernetes containerized restoration procedures and scripted verification drills.

---

## 2. Automated Backup Architecture

### 2.1 Daily Full Logical Backups
Configure a midnight UTC cron or Kubernetes CronJob to run a full logical backup. Create the backup directory and mount its destination separately from the database data volume. The repository does not provision that schedule.
```bash
docker compose -f infra/compose/compose.stage-b.yaml exec -T postgres \
  pg_dump -U postgres -d streamflow -F c -b -v -f /var/lib/postgresql/data/backups/streamflow_$(date +%Y%m%d_%H%M%S).dump
```

### 2.2 Continuous Write-Ahead Log (WAL) Archiving
For point-in-time recovery, configure `wal_level = replica`, `archive_mode = on` and a physical base backup. Verify archived WAL reaches the recovery location before relying on the one-hour RPO.
```ini
archive_command = 'test ! -f /wal_archives/%f && cp %p /wal_archives/%f'
archive_timeout = 300 # Flush WAL segment every 5 minutes
```

### 2.3 Media Object Storage Disaster Recovery
Schedule copies of both the public bucket and the private source/preview bucket. Run `mc` from a maintained tools container with the source and recovery aliases configured. A 30-minute schedule is a starting point to validate against the RPO.
```bash
mc mirror --overwrite local/streamflow-media-dev remote-dr/streamflow-media-backup
mc mirror --overwrite local/streamflow-media-dev-private remote-dr/streamflow-media-private-backup
```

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
