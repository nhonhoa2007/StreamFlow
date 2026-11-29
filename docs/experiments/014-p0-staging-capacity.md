# P0 — Local Stage B capacity and recovery evidence

Date: 2026-11-19. Source: `884e84712700c504f4d255c31898d60a41ccb032` plus the uncommitted P0 implementation. The measurements below describe this local experiment; they do not establish a production capacity or SLO.

## Configuration and workload

The isolated Compose project `streamflow-stage-b-load` runs two API instances behind NGINX, PostgreSQL, Redis, MinIO, media worker, Kafka, Event Relay, analytics consumer and Prometheus. The generator runs on the same host: 16 logical CPUs and approximately 13.7 GiB RAM. Containers do not have the Stage B production CPU caps. The overlay binds gateway, storage and Prometheus to loopback. Reproduction and migration/rollback ordering are in the [staging runbook](../runbooks/staging-load-test.md).

Each simulated viewer has an independent synthetic account and playback session, reads catalog every 30 seconds, saves progress every 10 seconds and downloads HLS segments paced by their declared duration. The fixture is one generated 90-second, 640×360 title at the lowest rendition, repeated during playback. These are HTTP clients, not 1,000 browser decoders. Uploads use generated data. No live provider content is involved.

The API limiter is explicitly raised to 20,000 requests/minute/replica in this overlay because NGINX is the source peer seen by the API. That setting is a benchmark configuration, not a recommended production per-client policy. Production keeps its separately configured admission policy.

Current source and frozen dependencies were rebuilt in an existing local image with FFmpeg after a clean Dockerfile build stalled downloading FFmpeg packages. Application builds completed; a clean standard image build remains unverified on this host. Some functional browser, restore and isolated audit checks overlapped the background load. Results include that interference and should not be compared with a dedicated host as if the environments were identical.

## Results

| Run | Viewers | Duration | HTTP errors | Catalog p95 | Progress p95 | Progress req/s | Max pending outbox | Max pending age |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Pilot | 100 | 70 s | 0 | 8 ms | 28 ms | 8.56 | 9 | 0.89 s |
| Pilot | 500 | 70 s | 0 | 6 ms | 9 ms | 42.84 | 35 | 0.69 s |
| Pilot | 1,000 | 70 s | 0 | 5 ms | 8 ms | 85.70 | 97 | 0.97 s |
| Baseline pacing | 1,000 | 910 s | 0 | 5 ms | 7 ms | 98.90 | 45,322 | 453.21 s |
| Tuned pacing | 1,000 | 910 s | 0 | 4 ms | 6 ms | 98.90 | 100 | 1.00 s |
| Soak | 1,000 | 3,610 s | 0 | 4 ms | 7 ms | 99.72 | 99 | 1.03 s |

Baseline and tuned runs use the same new lease/ownership implementation. Baseline limits draining to one 50-event batch per one-second poll; tuned permits up to ten batches immediately before yielding. This isolates the pacing change; it is not a comparison against the full historical binary. Baseline backlog was drained by switching to tuned configuration after the measured baseline interval. The backlog reached zero at 12:01:51 UTC. Tuned and soak final drains also reached zero.

The soak ran from 12:17:51 to 13:18:01 UTC. It completed 359,999 progress writes, 4,000 successful token refreshes and 921,894 segment requests, with no endpoint errors. Segment throughput was 255.37 requests/second. Three uploads completed during the soak. Sampled collectors reported no failures. Backlog values are periodic samples, not continuous maxima.

During soak, periodic PostgreSQL readings peaked at nine active client sessions (server max_connections=100); this is server state, not application pool occupancy. Media-task samples saw at most one claimed task with age 19.52 seconds, and no pending task at sampling instants. Final Kafka lag for the active partition was zero. Continuous CPU/RAM series, DB pool-wait latency and precise upload-to-ready latency were not retained, so this report does not claim headroom in those dimensions.

The first observed bottleneck was the baseline relay pacing: approximately 99 progress events/second exceeded its nominal 50-event/second batch ceiling. Increasing bounded immediate draining removed sustained backlog at this tested rate. The system's absolute maximum has not been measured; 1,000 is the highest sustained load tested here.

## Functional playback and restore

Three headless Chromium pages decoded approximately 15 seconds of real HLS each. First frames arrived in 47.3, 54.5 and 53.3 ms. No buffering events or fatal player errors were observed. This small local playback smoke does not measure device diversity or CDN startup latency.

A real PostgreSQL dump was restored into a separate database; 134 objects from both public and private buckets were restored into separate buckets and their SHA256 lists matched. Replacement API/worker instances verified published HLS, signed private preview and a fresh upload → processing → approval → public HLS workflow. Time from recovery start to the working workflow was 16 seconds on this small test dataset. The separate native database drill verified 21 public tables and all 34 fixture records, including checksum equality and exclusion of a post-backup row. These observations do not prove a 15-minute production RPO, scheduled-backup reliability or a production-sized RTO.

## Verification and remaining gates recorded on 2026-11-19

- Final application build, TypeScript checking and Biome checking passed. Monitoring and acceptance Node checks passed.
- The earlier full unit/integration run passed before the final DR/helper edits; the native DR drill then passed with those edits. Fresh runs passed all four load-runner tests, two scheduler tests, two metrics unit tests, 34 configuration tests and 102 frontend tests. The first load-runner rerun failed to open fixture sockets under sandbox restrictions; the approved loopback-only rerun passed.
- A current storage integration rerun likewise could not connect to local MinIO (`EPERM`). The elevated test request failed automatic approval review and was not executed. The standalone media-moderation integration rerun remains open. Existing Playwright E2E then passed five local demo scenarios in 1.2 minutes: guest video/audio playback, favorite with token refresh and resume, stale playlist reorder recovery, creator private preview/rejection/resubmission/publication, and interrupted verification/invalid-media handling. One opt-in live-provider scenario was skipped. The demo containers were stopped and removed afterward, preserving volumes. The three-page playback smoke is separate evidence.
- The planned Kafka/relay interruption drill failed automatic approval review before execution. No event-integrity or post-interruption recovery result is claimed. The source/unit tests for fenced lease recovery do not replace this functional gate.
- A clean standard container build and effective production proxy/client-rate-limit policy remain open.

At the end of the 2026-11-19 run, operational sign-off remained conditional on the gates above. The follow-up below records their local completion; the earlier restrictions and incomplete checks are retained here as historical evidence.

## Follow-up verification — 2026-11-25

The four verification gates left open on 2026-11-19 are now **closed locally**. Runs used a separate Docker daemon, fresh fixture databases/buckets, synthetic credentials and generated media. Existing deployment data was not used. This follow-up did not repeat the 60-minute capacity benchmark, change its measured ceiling, or establish production availability/RPO/RTO. The highest sustained capacity evidence remains the 1,000-viewer run above.

| Gate | Completed evidence |
| --- | --- |
| Kafka interruption and relay recovery | PostgreSQL 16.16 plus Kafka 3.7.0 processed all **277 unique fixture events**, with **0 unpublished, 0 missing projection events and 0 final lag on all 3 partitions**. The broker outage left 40 events unfinished while it was down; restart-to-drain was 5,497 ms. A SIGKILL left 5 claims fenced until expiry; the replacement relay drained all 16 events in 4,063 ms. A Kafka-acknowledged event with a deliberately rejected DB confirmation appeared at 3 physical broker offsets but incremented play count once. Two relay processes claimed 100 events each and drained 200 in 1,629 ms. [Sanitized relay result](artifacts/014-p0/relay-recovery-2026-11-25.json) |
| Storage and moderation integration | **19 unique targeted tests passed, 0 failed, 0 skipped**: 3 real MinIO tests, 15 worker recovery/pipeline tests and 1 API/PostgreSQL/Redis/MinIO/FFmpeg moderation test. Final worker and moderation runs required PostgreSQL 16; a guard disabled native fallback. Covered private/public boundaries, signed PUT expiry, Redis loss, stale leases and interrupted publication. An additional 12 storage unit tests passed. [Sanitized storage result](artifacts/014-p0/storage-moderation-2026-11-25.json) |
| Standard clean container build | The unchanged standard Dockerfile passed an initial `--no-cache` build with real FFmpeg/dependency downloads. A final build used clean application sources without old build output or incremental metadata; it reused the unchanged base but reran dependency installation and all 10 backend/shared compilations. The final image ran as UID 1001, encoded/probed actual H.264, migrated a fresh PostgreSQL 16 database, served API readiness/liveness with HTTP 200 and started the media worker. Verifier containers/network were removed. [Sanitized image and runtime result](artifacts/014-p0/container-verification-2026-11-25.json) |
| Gateway/client rate limit | Stage B NGINX now applies one shared **5 requests/second/actual peer IP, burst 20** budget across API replicas and preview requests. Forwarded client headers cannot change that key. Its 45-request burst admitted 21 and rejected 24 with HTTP 429; another source IP remained usable, budget refill worked and gateway health remained available. The benchmark's explicit bypass admitted all 45; effective Compose checks confirmed it is confined to the loopback overlay and API ports stay unpublished. The standalone API returns 429 with `Retry-After`. [Policy runbook](../runbooks/staging-load-test.md#public-gateway-admission-policy) · [Sanitized verification result](artifacts/014-p0/verification-2026-11-25.json) |

Workspace regression used `pnpm test --force --concurrency=1 -- --maxWorkers=3`: **501 passed, 0 failed, 4 skipped**. Turbo's strict environment filtering kept the four MinIO opt-in tests out of that aggregate run; all four passed via the direct proving commands represented above. Repeated worker checks are not additional unique coverage. `pnpm check`, `pnpm typecheck` (17 tasks), `pnpm build --force` (11 tasks, no cache), 28 Node acceptance/tooling checks, 4 NGINX/Compose regressions and 3 targeted API rate/metrics checks also passed. Gateway and relay recovery checks are configured in CI; a hosted workflow has not been run in this follow-up.

Use `scripts/perf/run-relay-recovery.mjs --postgres-mode docker` with the runbook commands to repeat the isolated functional drill. It seeds committed outbox fixtures rather than driving HTTP playback and deliberately permits at-least-once transport; the assertion is one idempotent projection update per event ID. The client policy was verified for the single public Stage B gateway. A CDN, another Ingress, multiple gateways or production-sized recovery still needs verification in its actual deployment topology.

## Retained evidence

[Sanitized JSON summary](artifacts/014-p0/summary.json) contains endpoint measurements, timestamps, source-report hashes, browser results and restore counts. Raw database dumps, account credentials, object-store credentials and signed preview URLs are deliberately excluded. Raw local measurements remain outside version control in the temporary experiment directory; they are not a durable backup.
