# Automatic local staging backups and WAL verification

Date: **2026-12-04**, Asia/Ho_Chi_Minh; timestamps below are UTC. This closes the
local scheduling/WAL portion of [Experiment 027](027-full-service-recovery-rpo-rto.md).
The user explicitly deferred off-site storage. This is a same-host deployment,
not a host-loss recovery or production-wide RPO/RTO certification.

## Installed configuration

Docker context `default`, Compose project `streamflow-staging`, PostgreSQL
**16.15**. The opt-in `compose.staging.backup.yaml` overlay changed only the
PostgreSQL command and mounts. Its existing image and named data volume
`streamflow-staging_postgres` were preserved. PostgreSQL alone was recreated
once to activate `archive_mode=on`, `wal_level=replica`, `archive_timeout=300s`
and the separate archive mount. No source application data was deliberately
written by the verification.

The destination is `~/.local/share/streamflow-staging/backups/automated`, outside
PGDATA. PostgreSQL owns the private physical/logical/WAL subtree; host-managed
snapshots and evidence use mode-0700 directories and mode-0600 files.
Initialization preserves the existing protected staging environment. Manual
backups and older drill volumes were retained.

| Job | Installed UTC schedule | Retention |
| --- | --- | --- |
| Database physical base and logical dump | Daily 00:00 (07:00 Vietnam) | Seven completed sets, plus the WAL required by the oldest retained verified base |
| Public and private bucket snapshots | Every :00 and :30 | 48 completed snapshots, nominally about 24 hours |
| PostgreSQL archive command | Continuous; 300-second switch timeout | Compressed WAL, safe retry/no-clobber publication; segment-based cleanup with timeline history preserved |

Two enabled systemd user timers use `Persistent=true`; host **linger is enabled**.
A shared `flock` prevents overlapping mutating jobs. Services retry after five
minutes and cap starts at three per DB-day or object-half-hour interval.
Physical verification and logical catalog validation must succeed before
publishing a database set. Retained bases are re-verified before old sets or WAL
are deleted. Object snapshots require both copies and a SHA-256 manifest before
publication; retention ignores incomplete/unmanaged data.

The [recovery runbook](../runbooks/disaster-recovery-and-backup.md) documents
setup, status, journal checks and isolated restore precautions. The normal
staging helper retains the overlay after explicit backup initialization.

## Deployment and first jobs

Before recreation, captured a **109,568-byte** custom-format safety dump and
validated it with `pg_restore --list`; both buckets were copied, totaling
**92 objects / 34,754,452 bytes**. The protected summary records the dump hash.
The first complete physical/logical database set was **`20261204T011305Z`**,
completed at **01:13:07Z**, with start WAL `000000010000000000000002`.

A separate transient timer triggered sequential starts of the installed backup
services: DB **01:17:50–01:17:52Z**, objects **01:17:52–01:17:53Z**. Both exited
with status **0** and systemd `Result=success`. The permanent daily/half-hour
calendar timers were enabled and waiting; this record does not claim observation
of a full daily calendar cycle. The transient verification unit was collected
by systemd after completion; its journal events and service outcomes were saved.

At **01:19:35Z**, PostgreSQL reported **8 archived files**, `archive_mode=on`,
`archive_timeout=5min` and **0 archive failures**. Both API readiness probes and
the HTTPS web returned **200**. All **28 non-PostgreSQL pre-existing containers**
retained their identities, image IDs and start times, including all **15 load
project containers**. The source PostgreSQL image/data volume and protected
staging environment fingerprint were unchanged.

## Recovery verification

Two independent PostgreSQL 16.15 drills were performed in new, network-isolated
containers/volumes and cleaned up afterward:

1. **Synthetic WAL/PITR and retention:** a committed write after the physical
   base was recovered, while a committed write after the named restore point
   was absent. Three real backup runs with `KEEP=2` retained two sets and pruned
   one, advancing the required WAL anchor. This verifies WAL use, not merely a
   successful base-backup copy.
2. **Actual staging backup:** verified the physical base of
   `20261204T011305Z`, created a named restore point without application writes,
   and recovered it through compressed archive
   `000000010000000000000006`. All **33 public tables / 416 rows** matched
   stable source row counts and SQL-computed canonical-row checksums. The
   restore target used only a new volume, no network, and a read-only backup
   bind. Source container/image/data-volume identities remained unchanged.

The actual-source fixture observed the requested archive within **601 ms**,
reached target promotion in **748 ms**, and took **2,929 ms** overall. These are
fixture measurements; they exclude host provisioning and full-service recovery
and do not replace Experiment 027's service-level measurement. The latest
object snapshot's **92/92 SHA-256 checksums** were independently recomputed.

Local validation passed **44 tests, 0 failures, 0 skips**, covering archive
failure/collision handling, backup verification/retention, timeline anchoring,
invalid identifiers, process locking, completed-only object retention, real
systemd unit/calendar validation, Compose preservation and repository acceptance.
The same tests passed without session-bus/runtime environment variables. Biome
passed; the CI workflow now includes the 25 backup/Compose behavior tests using
installed PostgreSQL server tools. A hosted CI result is not claimed here.

## Evidence and remaining scope

The [sanitized summary](artifacts/028-local-backups/verification-summary.json)
contains schedules, outcomes, source-preservation facts, source-code fingerprints
and hashes of **14 protected artifacts**. Raw backup payloads, per-table evidence,
operator configuration and journal reports remain outside Git under the
protected staging state directory.

This establishes installed local automation and demonstrated PostgreSQL WAL
recovery. At the time of this experiment it did not establish recurring RPO
compliance, off-site redundancy, host-loss recovery, an encryption-at-rest
policy, external alert delivery, or an atomic database/object recovery point.
Bucket copies are sequential during normal traffic. Their 48-snapshot window
can be shorter than the seven-set database window, and manual runs count toward
retention. Monitor job age, newer failures, archive progress, disk capacity and
timers after host maintenance. The later Cloudflare R2 implementation and
restore evidence are recorded in [Experiment 029](029-r2-offsite-backups.md).
