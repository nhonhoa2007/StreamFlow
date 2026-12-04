# Isolated local staging acceptance

Date: **2026-12-03**, Asia/Ho_Chi_Minh. Deployment/smoke observations below
were saved by **10:48:00Z**; the continuation verified final service state at
**11:35:59Z**. This completes the requested new staging deployment on the
current machine and its smoke checks. It follows the earlier
[release preflight](023-staging-release-preflight.md).

## Release and environment

The application release is `c9b36ebdc71f0d07bd2a4c0924dd4eaf4cf2133f`.
The previous session committed the staging implementation and rebuilt the
application/web images before its final rollout. The continuation found that
revision checked out with a clean tree, matching GitHub `main`; these evidence
documents are a later documentation change, not a new application rollout.
[Hosted CI run 47087656397](https://github.com/nhonhoa2007/StreamFlow/actions/runs/47087656397)
completed successfully for the application release.

| Item | Observed value |
| --- | --- |
| Docker context / Compose project | `default` / `streamflow-staging` |
| Deployment file | `infra/compose/compose.staging.yaml` |
| Web / API gateway | `https://127.0.0.1:18443` |
| HLS / signed upload origin | `https://127.0.0.1:19443` |
| Prometheus | `http://127.0.0.1:19091` |
| Application image tag | `streamflow-staging-app:c9b36ebdc71f` |
| Application image ID | `sha256:0a453a13d4bac952d615b7e672f19814b7bea40b6c43d632d4d4f5f2f2c9c66f` |
| Web image tag | `streamflow-staging-web:c9b36ebdc71f` |
| Web image ID | `sha256:380230f5494a92884b78a201e2bc66a8857c77b66538e56002a17e75d468290d` |

All published ports bind loopback. This is an isolated deployment using the
production web build, two APIs, worker, relay, consumer, PostgreSQL, authenticated
Redis, Kafka, MinIO and a TLS gateway with the regular client admission policy.
It is separate from the existing `streamflow-stage-b-load` project.

Configuration, TLS key, smoke-account credentials and raw evidence stay under
`~/.local/share/streamflow-staging/`, outside Git. The environment files,
authentication state and TLS key have mode `0600`. Recommendations remain
disabled on this release; the configured 10% share does not expose a pilot
while `RECOMMENDATIONS_ENABLED=false`.

## Deployment and smoke results

The previous session followed [the local staging procedure](../runbooks/local-staging.md):
start dependencies, back up the new database, complete migration/bucket setup,
bootstrap the designated synthetic administrator, start the compatible consumer,
APIs/worker, relay, then web/gateway. Migration completed before the application
generation started. Final read-only inspection found **16 journal entries** and
the latest hash matching `0015_recommendation_retention.sql`.

The deployed smoke entrypoints were:

```bash
bash scripts/local-staging.sh smoke
bash scripts/local-staging.sh browser
```

| Check | Saved result | Scope |
| --- | --- | --- |
| Main staging API smoke | **17 pass, 0 fail, 3 skip**, 10:40:41–10:41:12Z | Synthetic ordinary/admin accounts, refresh/sign-out, generated video, private preview, reject/resubmit/approve/publish, notification ownership, catalog/detail/HLS segment, favorites/playlists/history/progress boundaries, discovery attribution and aggregate access |
| Main staging browser smoke | **2 pass, 0 fail, 0 skip**, 9.1 s, 10:41:13–10:41:22Z | Production HTTPS web, trusted native playing event and `/playing`, actual HLS loading, progress/resume, saved library, logout/account isolation, mobile guest navigation |
| Rolling availability observation | **90 requests, 0 failures**, p95 **13.9 ms**, 24.17 s ending 10:40:14Z | 45 readiness and 45 catalog requests during replacement by the clean release |
| Separate live KKPhim checks | **3 pass**, 10:43:43–10:43:50Z | One title: metadata/save/remove/resume/account ownership, native HLS playback, embed playback after injected direct-HLS failure |

Browser evidence used Chromium via Playwright **1.65.0**, desktop and mobile
viewport simulation. The exact Chromium version was not saved. Traces/video
were disabled; screenshots captured guest pages only. Physical-device and
cross-browser acceptance were not performed.

The main API report retains its original three skips: live KKPhim, real-user
recommendation/D+7 comparison, and the combined backup-restore/Kubernetes-HPA
category. The separate provider and recovery results above/below cover their
specific scopes; they do not turn the original skipped categories into passes.

Known creator playback session starts reached the projection through
relay → Kafka → consumer: **3 expected, 3 observed**. Collection started at
**10:30:32.648Z**; the seven/thirty-day windows are incomplete. Retention has
zero cohorts and zero mature cohorts. API `/playing` confirmations are synthetic;
actual browser playback is established by the separate browser run.

## Backup, isolated restore and removal

The initial new-database dump, `backups/pre-migration-empty.dump`, is **863 bytes**.
Its archive header records **10:30:30Z** and `pg_restore --list` finds no selected
application objects. The historical command saved this dump immediately before
starting migration; the continuation inspected the archive without restoring it.

A representative post-migration copy was then restored in the separate project
`streamflow-staging-restore`, using its own protected `restore.env` and volumes:

| Recovery evidence | Saved result |
| --- | --- |
| Database dump | `backups/representative/database.dump`, **92,298 bytes**, captured 10:37:43Z |
| Database restore | **33 tables / 103 rows**, all table checksums matched; database restore step **7.17 s** |
| Public bucket | **11 objects / 3,408,562 bytes**, backup/restore totals matched |
| Private bucket | **12 objects / 5,281,837 bytes**, backup/restore totals matched |
| Restored existing fixture | **4 checks passed**: published HLS, owner private preview, other-account denial, anonymous private-object denial |
| Fresh workflow after restore | Separate API smoke **17 pass, 0 fail, 3 skip**, including a new generated upload/review/publication, finished 10:41:01Z |
| Restore-only removal | **4 checks passed**: removed detail/manifest unavailable, excluded from catalog/discovery and favorites/history, published object keys purged |

The removal report at **10:48:00Z** recorded one private original still awaiting
capability expiry and the final sweep. That sweep was not awaited. No CDN is
configured, so no CDN purge is claimed. This deletion targeted only the newly
generated fixture in the restore project.

**Follow-up, 2026-12-03:** the final private-object sweep was subsequently
verified, with no fixture objects or asset rows remaining and publication state
`REMOVED`. See [Experiment 025](025-private-object-cleanup.md); the observations
and scope limits of this original record remain historical.

The temporary restore containers/network were removed without `-v`; all five
restore volumes and the backups remain. The main staging stays running. The
**7.17 s** measurement covers database restore only. A later same-host
full-service recovery measurement is recorded in
[Experiment 027](027-full-service-recovery-rpo-rto.md); these local copies do not
establish off-site backup scheduling or WAL recovery.

## Continuation verification and evidence

The continuation did not rerun completed deployment, smoke, rollout or restore
stages. Read-only checks confirmed gateway/web/nonempty catalog HTTP 200,
readiness through both API replicas, **12 running services** and successful exits
for `migrate`/`createbuckets`. Outbox pending/processing counts were both **0**.
Kafka partitions with events had offsets **13/13** and zero lag; the third
partition was empty with no committed offset, reported by Kafka as `-`, not a
numeric lag. Both Prometheus API targets were up and all three database-backed
metrics collectors reported success. This is a final snapshot, not a preserved
pre-rollout baseline or a sustained operational window.

Comparison with the pre-deployment load-stack snapshot found **15 unchanged
containers / 0 changed**, checking container ID, image ID and start time.

The checked-in [sanitized release summary](artifacts/024-local-staging/release-summary.json)
contains result counts, image IDs, final observations and SHA-256 identifiers
for raw reports. Raw reports, guest screenshots, backup data and authentication
state remain in the protected local directory. The standalone runbook describes
the reusable commands; recovery/provider/rollout reports record their separate
observations rather than claiming the ordinary API smoke performed them.

Remote/public deployment, CDN behavior, off-site/scheduled recovery, a binary
rollback exercise, Kubernetes HPA, capacity of this revision, the final private
object sweep and a real-user pilot/D+7 effect remain outside the verified scope.
The short rollout measurement does not replace the prior capacity baseline.

**Later local rollback exercise, 2026-12-03:** [Experiment 026](026-binary-rollback.md)
subsequently verified replacement by compatible older images and return to this
application release. This does not change the historical scope of the run above.
