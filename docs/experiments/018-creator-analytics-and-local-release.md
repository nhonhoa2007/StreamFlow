# P2.3 — Creator analytics and local release acceptance

Date: 2026-11-29 (Asia/Ho_Chi_Minh). Source: `884e84712700c504f4d255c31898d60a41ccb032`
plus the existing expansion workspace and this follow-up. The user selected
**local only**. Temporary PostgreSQL/Redis/MinIO fixtures, generated media and
synthetic accounts were used; no shared deployment or real-user pilot was changed.

## Delivered behavior

- `GET /v1/me/creator-analytics` returns the current account's nondeleted media,
  including zero-count titles, with totals for today plus six/twenty-nine previous
  UTC dates. The endpoint requires authentication, rejects query overrides and
  responds with `Cache-Control: private, no-store`.
- Counts represent **signed-in playback session starts** (`playback.started`),
  emitted when a session is created. They differ from discovery conversions,
  which require a separate native-playing confirmation. No watch-time metric is
  exposed; absolute saved position is not presented as elapsed watching time.
- Migration `0014` records collection activation once, without fabricating
  historical data. The response and My uploads show collection date and incomplete
  seven/thirty-day windows. The migration upgrade test preserves existing media,
  lifetime/trending data and the original trending activation marker.
- Creator projection writes and its independent event guard share the consumer
  transaction. Duplicate/concurrent delivery and a different consumer group do
  not inflate these counts. Pre-activation, future and expired events are excluded.
- Reports read only the latest thirty dates. Expired daily buckets and event
  guards are removed lazily on the next `playback.started`; idle systems can retain
  expired rows until that next event, while report reads continue to exclude them.
- Creator UI response state is scoped to credentials, and account changes remount
  the owner subtree. Stale responses cannot replace another account's report.

## Corrections found during acceptance

The original creator projection did not remove expired daily rows and could
revive an ignored future event through a replacement consumer group. Both have
regressions. Report sums also avoid a 32-bit SQL cast; a four-billion-start fixture
is covered.

Browser verification exposed a Strict Mode effect replay dispatching an extra
recommendation request. The loader now lets cleanup cancel the discarded mount
before dispatch. The refresh-token browser fixture now preserves the favorite
returned by its successful mutation; single-feed/single-impression assertions
remain intact. Parallel browser accounts share a loopback source, so only the
Playwright-started demo sets `API_RATE_LIMIT_MAX=10000`. API and real-NGINX tests
continue to verify admission separately; application defaults are unchanged.

Clean container verification found that host TypeScript incremental metadata
could enter a context where `dist` was excluded. `.dockerignore` now excludes
`*.tsbuildinfo` at all levels, with a regression and a standard `--no-cache` build.

## Verification record

| Check | Result and scope |
| --- | --- |
| Workspace `pnpm test --force --concurrency=1 -- --maxWorkers=3` | **678 passed, 0 failed, 4 opt-in skipped**; isolated real PostgreSQL fixtures |
| Direct MinIO storage suite | **15 passed**, including the 3 cases skipped above and 12 repeated unit cases |
| Direct media moderation recovery | **1 passed** using API, PostgreSQL, Redis, MinIO and FFmpeg; the remaining skipped aggregate case |
| Creator-specific backend evidence | **11 database + 1 upgrade + 4 HTTP + 2 consumer cases passed**, included in aggregate totals |
| Final web unit suite | **151 passed**, rerun after the discovery loader/fixture correction |
| Build / types | Workspace **11 forced build tasks**, **17 forced typecheck tasks** passed; final web build recorded below |
| Node infrastructure/tooling | **35 passed**: acceptance, layout, Docker/Compose/Kubernetes structure, monitoring, NGINX and load-runner checks |
| Real gateway admission | **2 passed**; public policy admitted 21/rejected 24 of a 45-request burst; loopback load policy admitted all 45 |
| Standard image and runtime | `--no-cache` build passed; UID 1001, H.264 encode/probe, all 15 migrations through `0014`, repeat migration, API health/auth boundaries and worker startup passed |
| Kafka / relay recovery | **277 events**, zero unpublished/missing, zero final lag on all 3 partitions; interruption, SIGKILL lease recovery, ack/DB-confirmation failure and two-relay recovery passed |
| Isolated logical database restore | **31 public tables / 36 records** matched the snapshot; restore 171 ms on this tiny fixture; post-backup row excluded |

The four opt-in skips all passed directly: **682 distinct workspace test cases**
passed. Repeated targeted runs are not additional unique coverage. Coverage
percentages were not measured.

The image snapshot has backend/shared hash
`fbd8495787dab67b743617a5d4113c0d20211e49c70c588a8c86edcf3cf1dd5e` and image ID
`sha256:373704a88ae7ca4d7d4185dfceaca54673bd24b8faafb186ca68e49a9f9d6ce7`.
Its frontend snapshot predates the final wording/discovery changes; the API image
builds backend/shared only. [Image/runtime evidence](artifacts/018-creator-analytics/image-runtime-2026-11-29.json)
· [Recovery evidence](artifacts/018-creator-analytics/relay-recovery-2026-11-29.json).

The recovery harness verifies existing analytics integrity and transport
deduplication; creator-specific nonzero totals are proved by database/consumer
tests. The default browser demo omits Kafka/analytics, so its creator checks prove
API/table agreement, account isolation and lifecycle behavior with zero-count
reports. They do not prove nonzero pipeline counts. Recommendation browser tests
separate intercepted personalized feeds from real local fallback/telemetry.

## Remaining environment work

- No real-user cohort, comparative recommendation result or seven-day return
  baseline was collected. The pilot remains opt-in.
- No hosted CI, commit/push, shared deployment, Kubernetes rollout/HPA exercise or
  new capacity benchmark is claimed. The existing 1,000 simulated viewers/60-minute
  local result remains the highest measured load.
- The current restore drill covers PostgreSQL only; it does not repeat both-bucket
  restore or establish production-sized RPO/RTO, backup scheduling or WAL delivery.
- Existing Stage B containers were preserved. Read-only inspection diagnosed a
  stale gateway container missing the rate-policy mount; it was not repaired or
  treated as the current acceptance target.

The [release runbook](../runbooks/expansion-release.md) records migration ordering,
consumer pause before projection activation, rollback, future 10% pilot and actual
target acceptance. The old-consumer cutover matters: a consumer that acknowledges
events without writing a new projection can leave permanent gaps under the same
inbox deduplication key.

## Subsequent local follow-up

The later authorized local continuation closes the dedicated history-isolation
and reviewer-conflict browser gaps and repairs only the existing Stage B load
gateway. See [Experiment 019](019-local-acceptance-follow-up.md). The totals and
unchanged-Stage-B scope above describe this original release run; the follow-up
records its own checks and configuration provenance separately.
