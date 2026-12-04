# Local automatic backup and WAL implementation plan

**Goal:** Enable repository-managed local backup automation and PostgreSQL 16 WAL archiving for the existing isolated staging. The user explicitly defers off-site storage.

**Architecture:** A staging-only Compose overlay preserves the existing named database volume and mounts a protected host backup directory separately. PostgreSQL archives compressed WAL atomically. Host systemd user timers (with existing linger enabled) invoke a Node CLI through a shared flock. Daily database sets contain a logical dump plus a verified physical base backup; both buckets receive independent snapshots every 30 minutes.

**Defaults:** Database timer 00:00 UTC, seven completed database sets; object timer every 30 minutes, 48 completed object snapshots; archive timeout 300 seconds. Only newly managed completed sets are pruned. WAL cleanup is anchored to the oldest retained verified physical base. Old manual backups and restore volumes are untouched. Local copies do not protect against host loss.

**Files and contracts:**
- `infra/postgres/archive-wal.sh`: atomic, compressed archive delivery; identical retries succeed and conflicting contents fail.
- `infra/postgres/local-backup.sh`: physical/logical database backup, verification and safe retention.
- `infra/compose/compose.staging.backup.yaml`: PostgreSQL archive settings and separate mount, no application changes or exposed ports.
- `scripts/local-backup.mjs`: protected configuration, overlap lock, object snapshots, result metadata, status and timer installation.
- `scripts/local-staging.sh`: include the overlay only after explicit initialization enables it.
- Runtime tests for archive retry/collision/path validation, backup failure retention, complete-only snapshots and lock/timer behavior.
- Update local-staging and DR runbooks; add a dated deployment evidence record.

## Execution

- [x] Write behavioral tests first and observe missing behavior fail.
- [x] Implement archive/database scripts and host scheduler/CLI in non-overlapping ownership; review integration.
- [x] Verify Compose renders the same existing data volume and only PostgreSQL gains the archive mount/settings.
- [x] In an isolated PostgreSQL 16 project, back up a marker, write a second marker after base backup, archive WAL, recover to a named restore point and prove the later unwanted marker is absent.
- [x] Capture a pre-change logical dump and both buckets from staging, preserve its configuration/container inventory, then enable the overlay and restart only staging PostgreSQL once.
- [x] Verify readiness, archive settings and actual archive progress; run the first complete database/object jobs and install/enable persistent UTC timers.
- [x] Verify timer-driven execution, timestamps, checksums, local retention, source service health and preservation of the load project.
- [x] Complete documentation and evidence, run targeted tests and lint, then commit and push using Conventional Commits.

## Verification commands

`node --test infra/postgres/*.test.mjs scripts/local-backup.test.mjs infra/compose/compose-staging.test.mjs`

`pnpm check`

`node --test scripts/acceptance.test.mjs scripts/check-layout.test.mjs`

Deployment checks use only Docker context `default`, project `streamflow-staging` and protected state outside Git. Test projects use a distinct name and volumes. Do not print environment values, account/token state, database contents or raw private object payloads in public evidence.

Implementation and verification are recorded in [Experiment 028](../../experiments/028-automatic-local-backups-and-wal.md).
