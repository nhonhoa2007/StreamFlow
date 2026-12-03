# Isolated staging binary rollback and return

Date: **2026-12-03**, Asia/Ho_Chi_Minh. Baseline captured at **12:32:48Z**;
rollback and return acceptance completed at **12:36:33Z**, followed by the
per-fixture projection check at **12:38:19Z**. This exercises the
[binary rollback procedure](../runbooks/expansion-release.md#future-deployment-disable-and-roll-back)
on the existing loopback staging from [Experiment 024](024-isolated-local-staging-acceptance.md).
The final application release is again **`c9b36eb`**.

## Target and artifact compatibility

Used Docker context `default`, Compose project `streamflow-staging` and its
existing protected configuration, volumes, Kafka topic/group, TLS and gateway.
The API/web origin remains `https://127.0.0.1:18443`; media uses
`https://127.0.0.1:19443`. Recommendations stayed disabled throughout.

| Artifact | Initial/final release `c9b36ebdc71f0d07bd2a4c0924dd4eaf4cf2133f` | Temporary rollback `495501ff05777a5585f2dbd6f3f0446faf9e87bf` |
| --- | --- | --- |
| API/worker/relay/consumer image ID | `sha256:0a453a13d4bac952d615b7e672f19814b7bea40b6c43d632d4d4f5f2f2c9c66f` | `sha256:1f2f3c545e5e2e762604de557c656f766cc7f9761b832dee36007591e8472046` |
| Web image ID | `sha256:380230f5494a92884b78a201e2bc66a8857c77b66538e56002a17e75d468290d` | `sha256:91d36ecffe3046518bbf6fdbf31e7134cb54414786c453675370e641c657871d` |

The older artifacts carry the older revision in their OCI labels. Both web
bundles embed the same correct HTTPS API origin. Independent source review found
identical backend, shared-contract and web-source trees between these releases.
A pre-cutover comparison of **189 compiled JavaScript files per app image in
nine runtime directories** also matched. The retained consumer therefore still
supports both activated trending and creator projections, and the older API
supports additive schema through `0015`.

These are different immutable images with identical compared production backend JavaScript.
This drill proves image replacement, return and retention of the observed data;
it does not test an incompatible API/schema behavior regression. The older web
Dockerfile is not present in pristine `495501f`, so its OCI label is not a full
pristine-build attestation; its embedded origin and deployed behavior were
checked directly. The older hosted CI run **47080861242** failed on
`ECONNREFUSED 127.0.0.1:19000` during storage verification. That failure is not
relabeled a pass; the later CI-only endpoint correction is `28b5b8a`.

## Preparation and executed sequence

Saved a fresh protected **97,735-byte PostgreSQL dump** and byte-verified copies
of both buckets: **22 public objects / 6,815,244 bytes** and **24 private objects /
10,561,794 bytes**. These are pre-drill backups, not another restore exercise.
The original environment file was preserved. Comparing rendered Compose services
found only image-reference differences; secrets, origins, buckets, consumer group
and all other rendered service properties were unchanged.

The compatibility review kept the current staging Compose/NGINX configuration.
It did not check out the old commit, rebuild images or run migrations. Each
cutover used `up -d --no-deps --no-build --pull never --wait` for one workload at
a time. The rollback environment pinned the older app/web by their existing
`repository@sha256:...` references. The migration service's reference also differs
when rendering that environment, but it was never started or recreated.

The executed sequence in each direction was:

1. Stop the active relay and confirm its process exited before replacement.
2. Replace the compatible analytics consumer, preserving its topic, group and offsets.
3. Replace the media worker, then `api-1` and `api-2` individually; wait for each
   API's healthcheck and reload NGINX after each API replacement.
4. Start the other relay generation only after the compatible consumer is running.
5. Replace the web image, await health and reload NGINX to refresh upstream DNS.
6. Verify the existing fixture, run the deployed API/browser smoke with fresh
   synthetic fixtures, and wait for the outbox and Kafka consumer to drain.
7. After rollback acceptance, repeat the sequence with the original release and
   protected configuration. Preserve the schema and collected data in both directions.

An initial preflight helper incorrectly expected an `enabled` response field.
It was corrected to the existing `experiment=off` / `fallbackReason=disabled`
contract before any image cutover; all six corrected preflight checks passed.
No application change was required.

## Acceptance results

| Check | On rollback `495501f` | After return to `c9b36eb` |
| --- | --- | --- |
| Existing-fixture acceptance | **6 passed / 0 failed** | **6 passed / 0 failed** |
| Fresh deployed API smoke | **17 passed / 0 failed / 3 skipped**, 12:34:22–12:34:55Z | **17 passed / 0 failed / 3 skipped**, 12:35:47–12:36:20Z |
| Deployed browser smoke | **2 passed**, Chromium, 9.65 s | **2 passed**, Chromium, 8.83 s |
| Cutover readiness/catalog probes | **49 requests / 0 failures**, 24.96 s, p95 22.08 ms | **58 requests / 0 failures**, 29.32 s, p95 35.62 ms |
| Outbox after drain | **0 pending / 0 processing** | **0 pending / 0 processing** |
| Trending / creator starts | **15 / 15**, up from 10 / 10 | **20 / 20** |
| Main consumer / trending / creator dedup rows | **39 / 15 / 15**, up from 26 / 10 / 10 | **52 / 20 / 20** |

The table recomputes p95 from the saved samples using nearest rank
`ceil(0.95 × sample count)`. The raw operator reports retain their original
lower-order-statistic values of 15.05 / 31.72 ms; both values and the corrected
method are distinguished in the sanitized summary.

The existing-fixture checks cover both API upstreams and the deployed web,
owner-only private preview and guest/other-account denial, complete public/private
HLS graphs including range reads, pre-existing favorites/history ownership,
creator notifications and the disabled-pilot/retention-admin boundary.
The fresh smoke additionally exercises upload, transcode, reject/resubmit,
review/publication, session/progress ownership and event-pipeline analytics.
Browser cases confirm trusted native playing, actual HLS, resume, saved library,
account changes and mobile guest navigation. They use viewport emulation;
physical-device/cross-browser acceptance is not claimed.

Both API reports retain their original three skips: external live-provider
checks, real-user recommendation/D+7 comparison, and the combined
backup-restore/Kubernetes-HPA category. Separate older experiments do not turn
those skipped categories into passes for this drill.

## Data, offsets and final state

The **16 migration journal rows** and both persisted collection-start markers
were unchanged. Every pre-existing row in the checked deduplication, favorites
and notification sets remained byte-equivalent as JSON; the two original
favorites and six notifications survived both directions. Playlist, KKPhim
library and retention tables were present but empty, so this drill does not
claim preservation of populated rows in those tables or a real-user D+7 effect.

All **46 pre-drill objects** retained their keys, byte counts, ETags and SHA-256
content hashes after each direction. The two fresh smoke fixtures intentionally
added 46 objects, leaving **44 public + 48 private objects**. For each new fixture,
**5 actual session starts matched 5 trending and 5 creator starts**: three starts
from the API smoke and two from browser playback/resume. These are starts, not
watch time or unique users.

Kafka group `streamflow-staging-analytics` was unchanged. Offsets/end offsets by
partition advanced from **13/13, 13/13, uncommitted/0** before the drill, to
**13/13, 13/13, 13/13** after rollback, then **13/13, 13/13, 26/26** after return.
The initially empty partition had no committed offset or numeric lag; every
nonempty partition was caught up after each acceptance phase. No offsets or
projection deduplication records were reset.

Only the six intended staging application workloads were replaced. All **15
load-project containers** and **8 staging dependency/one-shot containers** kept
the same IDs, image IDs, start times and states. The original `staging.env`
remained byte-identical. Both APIs and the production web are back on their
initial `c9b36eb` images with healthy checks; the staged application has not been
upgraded to the later documentation commit.

## Evidence and remaining limits

The [sanitized summary](artifacts/026-binary-rollback/verification-summary.json)
records image IDs, cutover order, counts, offsets, preservation results and
SHA-256 fingerprints for **72 raw artifacts** plus the three protected helper
scripts. Raw reports and guest screenshots remain in
`~/.local/share/streamflow-staging/evidence/binary-rollback-20261203/`.
Backups and operator configuration/authentication state stay outside Git in
separate protected directories. Evidence files are mode `0600` under mode-`0700`
directories.

The 107 readiness/catalog requests are short observations during artifact
cutovers, not continuous coverage of all requests, a capacity measurement or
proof of zero downtime/SLO compliance. No remote/public deployment, CDN, actual
Kubernetes HPA, scheduled/off-site/WAL recovery or full-service RPO/RTO is
established. The existing recommendation pilot remains disabled. Experiment 024
retains its historical scope; this later record closes only its isolated-local
binary rollback caveat.
