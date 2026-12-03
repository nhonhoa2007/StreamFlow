# Final private-object cleanup after isolated restore

Date: **2026-12-03**, Asia/Ho_Chi_Minh. Verification ran from
**12:09:10Z to 12:12:03Z**. This closes the final private-object sweep left open
in [Experiment 024](024-isolated-local-staging-acceptance.md#backup-isolated-restore-and-removal).
Only its newly generated, already removed restore fixture was targeted.

## Environment and starting state

Used Docker context `default`, Compose project `streamflow-staging-restore`,
`infra/compose/compose.staging.yaml`, the existing protected `restore.env` and
all retained restore volumes. The application release remained
`c9b36ebdc71f0d07bd2a4c0924dd4eaf4cf2133f`; the worker image ID matched
`sha256:0a453a13d4bac952d615b7e672f19814b7bea40b6c43d632d4d4f5f2f2c9c66f`.
No application build, migration, new smoke fixture or manual storage deletion
was needed.

The saved removal check counted **one private original** at 10:48:00Z. The
follow-up inventory additionally checked processed derivatives: **1 original +
11 processed private objects** remained, with **0 published objects** for this
fixture. Its publication state was `REMOVING`, the existing `DELETE` task was
`PENDING`, and 23 asset rows remained. There were no pending/claimed tasks for
other media. The upload capability had expired naturally at
**10:55:34.111Z**, before this follow-up began.

## Procedure and observed results

Started only PostgreSQL, Redis and MinIO, inspected the retained state, then
started the existing media worker. The command sequence was:

```bash
restore_env="$HOME/.local/share/streamflow-staging/restore.env"
restore_compose=(docker --context default compose --env-file "$restore_env"
  --project-name streamflow-staging-restore -f infra/compose/compose.staging.yaml)
"${restore_compose[@]}" up -d --no-deps --no-build --pull never --wait postgres redis minio
"${restore_compose[@]}" up -d --no-deps --no-build --pull never media-worker
# Observe the existing deletion task and authenticated bucket inventories.
# Wait for its naturally scheduled reconciliation; do not advance expiry or tasks.
"${restore_compose[@]}" down --timeout 30
```

The worker followed the deployed [cleanup implementation](../../backend/apps/media-worker/src/cleanup-worker.ts):
first delete the scoped prefixes, then defer for reconciliation, and only after
the second sweep remove matching asset rows and complete the deletion. Upload
expiry, task availability and the reconciliation delay were not changed.

| Check | Observed result |
| --- | --- |
| First sweep | At **12:10:18.418Z**, all fixture prefixes were empty; task payload had `reconcile=true` and final sweep was scheduled for **12:11:17.159Z** |
| Final worker completion | By **12:11:19.275Z**, `DELETE` and subsequent `INVALIDATE_CACHE` were `DONE`, publication state was `REMOVED`, and no task reported an error |
| Remaining fixture data | **0 original / 0 processed / 0 published objects**, **0 asset rows**, **0 live upload capabilities** |
| Authenticated absence checks | All **23** saved fixture asset keys returned missing through `ObjectStore.head`: **12 private** and **11 previously purged public** keys |
| Unrelated object preservation | All **23** other objects remained; keys, ETags, sizes and last-modified timestamps matched the initial inventory, and authenticated HEAD matched ETags/sizes |
| Total authenticated HEAD checks | **46 passed / 0 failed**, including positive reads of the unrelated objects |
| Existing deployments | **14 main-staging + 15 load-project containers unchanged** by container ID, image ID, start time and state; both main API replicas ready |
| Restore shutdown | **0 restore containers** remain; all **5 named restore volumes** retained |

The 15 load-project containers include two retained recovery containers whose
names do not begin with the usual Compose prefix; project membership was checked
using Docker labels.

## Evidence and scope

The [sanitized verification summary](artifacts/025-private-object-cleanup/verification-summary.json)
records the starting/final counts, timestamps, isolation checks and SHA-256
fingerprints of the protected raw reports. Raw database observations, object
inventories, authenticated HEAD results and start/shutdown logs remain under
`~/.local/share/streamflow-staging/evidence/private-cleanup-20261203/` with mode
`0600` inside a mode-`0700` directory. Credentials and authentication state remain
outside Git.

Experiment 024 and its saved summary remain historical records; its three API
smoke skips are unchanged. This follow-up closes only the local restore fixture's
final private-object cleanup. No CDN is configured. Remote/public acceptance,
capacity, binary rollback, scheduled/off-site recovery, full-service RPO/RTO and
a real-user pilot/D+7 effect still require separate verification.
