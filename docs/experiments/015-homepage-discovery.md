# P1.1 — Homepage discovery verification

Date: 2026-11-25. Source: `884e84712700c504f4d255c31898d60a41ccb032` plus the existing uncommitted P0 and P1.1 changes. All checks use isolated local fixtures or the loopback demo; no production deployment or new capacity measurement was performed.

## Delivered behavior

- A durable daily projection counts authenticated `playback.started` events across today and the preceding six UTC dates. Collection starts once at migration `0010`; replay, including a different consumer group, cannot inflate the trending count. Old, pre-activation and future events are excluded.
- The public API returns at most ten currently public, playable StreamFlow titles, with deterministic count/publication/UUID ordering. Empty data and eligible backlog older than the configured budget produce a clearly labelled recent-publication fallback. One API flag disables discovery for guests and accounts.
- The homepage measures visible rail impressions, selections and actual native `playing` confirmations separately. Signed exposure context cannot authenticate an account; playback confirmation requires an owned session and current media availability. Durable database constraints deduplicate repeated delivery. ADMIN-only metrics return aggregate seven-date counts and the playback/impression ratio.
- Each player request has its own media element and manifest identity, including repeated plays of the same title. A late previous-element event cannot confirm the replacement request. Details navigation consumes its in-memory attribution once; later unrelated plays do not inherit it. Telemetry failures do not block playback.

## Completed verification

| Check | Result |
| --- | --- |
| Workspace unit/integration suite | **580 passed, 0 failed, 4 opt-in skipped** across all packages; `pnpm test --force --concurrency=1 --env-mode=loose -- --maxWorkers=3` |
| Direct MinIO suite | **15 passed, 0 skipped**: 12 repeated unit cases and all 3 storage integration cases omitted by the aggregate run |
| Direct API moderation/storage recovery | **1 passed, 0 skipped**, with actual PostgreSQL, Redis, MinIO and FFmpeg |
| Discovery-specific database/API suites | **30 database + 13 HTTP tests passed**, included in the aggregate counts; UTC rollover, deduplication, deterministic ties, removal, stale backlog, signatures and authorization |
| Discovery browser scenarios | **14 passed** on a stable Chromium demo run, including native audio events, real signed API context and increased administrator counters |
| Final complete browser suite | **19 passed, 0 failed, 1 skipped** in 1.5 minutes using the standard `pnpm --filter @streamflow/web test:e2e` command (3 workers); the skipped case is the explicitly opt-in live KKPhim smoke |
| Infrastructure/tooling regressions | **39 passed** via Node test runner: acceptance, layout, Docker/Kubernetes/Compose, monitoring, NGINX and load tooling |
| Workspace lint/typecheck/build | Biome passed; all **17 typecheck tasks** and **11 forced build tasks** passed. The final `pnpm --filter @streamflow/web build` also passed after the player and browser-regression changes. |

The aggregate suite's four skipped cases all passed through the direct proving commands above: **584 distinct workspace test cases passed**. Repeated unit and targeted integration runs are not additional unique coverage. Storage used generated media and separate fixture buckets. Docker-backed checks used the existing task daemon at `/tmp/streamflow-p0-docker.sock`; set `DOCKER_HOST` and `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` to that socket when reproducing on this host.

Browser verification in `frontend/apps/web/e2e/trending.e2e.ts` explicitly distinguishes intercepted HTTP fixtures from its complete demo-stack case. The ranked/fallback/disabled/error cases exercise actual Next pages; the native playback cases cover blocked autoplay, pause/resume, same-title guest/account replay, delivery errors and one-time details attribution. The complete case uses real login/registration, signed feed context, discovery writes, HLS assets and administrator totals without HTTP interception. The demo does not run Kafka/analytics; its complete browser flow verifies the recent fallback. Real database/consumer/API integration covers ranked projection and freshness separately.

An initial browser run overlapped source updates and reported hydration/Next JSON failures. A stable restart passed all 14 discovery cases. It also exposed an existing demo test assumption: the homepage hero was expected to remain the seeded video after a prior moderation test published newer media. The guest regression now opens the exact named video fixture before playing, making it independent of retained demo data. The final complete browser run passed with retained demo volumes and stable source. The ranked rail screenshot was visually inspected with its heading and existing audio/video card styles visible. Demo containers and their network were stopped and removed afterward; volumes were retained.

## Operational limits

No historical backfill, seven-day return baseline, personalization experiment, hosted CI run or production SLO certification is claimed. The initial freshness budget remains configurable at 60 seconds; this work did not repeat P0's capacity benchmark. Impressions are rail views and actual playback counters cover authenticated sessions; they are not unique-person conversion or retention measurements.

Run migration `0010` before the updated API/consumer. Disable with `TRENDING_ENABLED=false`; retain the additive tables and global deduplication guard when rolling application binaries back. See the [discovery runbook](../runbooks/homepage-discovery.md) and [expansion roadmap](../streamflow-expansion-roadmap.md#p11--đang-thịnh-hành-trên-trang-chủ).
