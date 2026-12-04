# Isolated full-service recovery and RPO/RTO measurement

Date: **2026-12-03**, Asia/Ho_Chi_Minh. This is a local, same-host recovery
drill against the loopback staging data. It measures the age of a
fresh PostgreSQL 16 and two-bucket backup at a simulated incident, then
measures recovery until the replacement stack passes the API and browser smoke
checks. It does not certify a remote/public deployment or a recurring backup
service.

## Backup captured

Backup capture began at **14:18:41.596Z** against staging PostgreSQL **16.15**
and finished at **14:18:43.105Z**. The custom-format dump is **109,568 bytes** with SHA-256
`10017fc69fb98e290935b3a5dfa87641afe4901bff937ec5c89861849acff4d6`.
The same capture copied and checksummed both object buckets:

| Bucket | Objects | Bytes |
| --- | ---: | ---: |
| `streamflow-staging` | 44 | 13,630,676 |
| `streamflow-staging-private` | 48 | 21,123,776 |

The protected backup directory contains the dump and one file per object. The
restore verified all **92 object checksums** after writing them to a fresh
MinIO volume.

## Recovery drill

The simulated incident began at **14:39:42.133Z**. A separate Compose project
with fresh PostgreSQL, Redis, Kafka and MinIO volumes restored the dump and both
buckets, then started the complete 12-service application stack. The restored
stack used PostgreSQL 16.15 and the application image reference
`streamflow-staging-app:c9b36ebdc71f`, corresponding to staging release
`c9b36ebdc71f0d07bd2a4c0924dd4eaf4cf2133f`. Its web image,
`streamflow-dr-web:c9b36eb-18454`, was rebuilt with the isolated HTTPS origin
before the drill. The saved service inventory records image references, not
immutable image digests. The original staging stack was never stopped or
recreated during the drill.

The database capture-start age at incident declaration was **1,260,537 ms
(21m 00.537s)**, rounded to the nearest millisecond. This snapshot-age proxy is
below the one-hour RPO threshold; it does not measure the latest recoverable
write or actual data loss, because no write marker was checked. The replacement
stack passed both acceptance suites by **14:41:40.669Z**, an elapsed
**118,536 ms (1m 58.536s)**, meeting the **RTO < 30 minutes** target for this
prepared, same-host sample. Host provisioning, image acquisition/build and
operator configuration were completed before the incident clock started.

Acceptance after restore:

- API smoke: **17 passed, 0 failed, 3 skipped**.
- Browser smoke: **2 passed, 0 skipped/unexpected/flaky**.
- The API smoke covered authentication, upload, private review, reject/resubmit,
  publication, HLS, account ownership, playback progress and event analytics.
- Browser smoke covered real HTTPS HLS playback/resume/library isolation and
  mobile guest navigation.

The saved comparison retained all **22 pre-existing container identities and
image references**: **12 staging** and **10 Stage B load** containers. Health
statuses were captured before cleanup; the saved comparison does not establish
source health after cleanup. The isolated project's containers and network were
removed at **14:52:05.244Z** without deleting its five volumes or the backups.

## What remains unverified

The source PostgreSQL reports `wal_level=replica` but `archive_mode=off`, with no
active `archive_command` and `archive_timeout=0`. The repository also has no scheduled
backup job, separately mounted backup destination, encryption/off-site copy
policy, or recurring object-bucket mirror. Therefore this drill records a
successful local backup and restore sample; it does not establish continuous
**RPO < 1 hour**, WAL point-in-time recovery, host-loss recovery, off-site
redundancy, or a production **RTO < 30 minutes** commitment.

The database dump and bucket copies were captured sequentially while source
services remained active. No atomic cross-store recovery point, complete
database table-by-table comparison, or application replay from the fresh
Redis/Kafka volumes was verified. A follow-up deployment drill must check
recoverable write markers and consistency across both storage systems before
claiming the RPO target.

The API smoke's three documented skips remain skips. The separate recovery
evidence covers the backup/restore portion only; it does not establish live
provider behavior, a real-user recommendation/D+7 cohort, or Kubernetes HPA.

Raw reports and protected backups remain outside Git. The sanitized summary and
artifact fingerprints are in
[`verification-summary.json`](artifacts/027-full-recovery/verification-summary.json).
Its fingerprints also cover the capture timestamps, object-restore result,
container inventories and cleanup log. The 2026-12-04 continuation verified the
retained fingerprints and report arithmetic without rerunning the restore. It
corrected the browser evidence directory from mode `0600` to `0700` so its owner
can traverse it; protected report files remain outside Git.


## Later local automation

On **2026-12-04**, [Experiment 028](028-automatic-local-backups-and-wal.md)
configured local automatic database/bucket backups and WAL archiving, and
verified archived-WAL recovery. That later record supersedes only the local
scheduling/WAL configuration caveat above. This experiment's snapshot-age proxy
and same-host service RTO remain historical; off-site and recurring deployment
RPO/RTO compliance are still unverified.
