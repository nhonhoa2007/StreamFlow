# Seven-day retention local semantics

Date: **2026-12-03**, Asia/Ho_Chi_Minh. Source: `f8dd946` plus the local
retention implementation changes. This record covers deterministic local tests
with synthetic accounts and explicit UTC dates. It does not describe a deployed
cohort or a real-user observation window.

## What the local checks validate

The database retention integration tests use injected UTC timestamps to validate
the pseudonymous exposure projection: a return is eligible only on the exact
UTC calendar date D+7; D+6, D+8, and future exposures are excluded; duplicate
exposures and returns do not increment counts twice; and immature or
zero-denominator cohorts do not produce a rate. The focused command passed
**2 test files, 7 tests**, including the migration upgrade/no-backfill cases and
rollback of an impression when its exposure write fails. No seven-day
wall-clock wait or existing Stage B service was needed.

The browser-side tracker is separate from recommendation attribution. The
player's actual `onPlaying` callback can confirm any authenticated playback once
for the active request/session. Guest or sessionless playback, stale request or
session callbacks, and duplicate pause/replay callbacks do not trigger another
confirmation. The request contains no body, and a transport failure is
best-effort so playback continues.

Focused frontend verification:

```text
pnpm --filter @streamflow/web exec vitest run src/lib/playback-activity.test.ts src/lib/playback-api.test.ts
Test Files  2 passed (2)
     Tests  7 passed (7)
```

Focused API HTTP integration passed **4 tests**. It verifies signed recommendation
impressions create exposures atomically, ordinary trending impressions do not,
playback confirmation requires an owned session and currently playable media,
and the admin route rejects guest/user access and query overrides. The populated
admin response contains only the expected aggregate cohort values; it does not
include account, media, or session identifiers.

The shared contracts passed **82 tests**, including strict aggregate shape,
rate/count consistency, mature and immature cohorts, fixed 30-day UTC bounds,
and rejection of offset, malformed, reversed, or sub-millisecond window
timestamps.

Browser fixture coverage checks the empty-body authenticated request,
guest/stale-session suppression, duplicate pause/resume handling, and
best-effort delivery failures. The complete browser suite ran against the
isolated local demo with configurable PostgreSQL, Redis and storage ports:

```text
pnpm --filter @streamflow/web exec playwright test --workers=1
37 passed, 3 skipped (40 total)
```

The two external KKPhim cases require `STREAMFLOW_KKPHIM_LIVE=1`, and the
personalized real-stack case requires an explicitly enabled synthetic pilot;
those three opt-in cases were skipped. The earlier fixed-port conflict was
resolved by making the demo ports configurable rather than stopping another
local service.

Workspace verification passed `pnpm check`, `pnpm typecheck`, and `pnpm build`.
The complete database, API, media-worker, contracts, config, and web Vitest
suites passed when run package-by-package; database, API and media-worker used
`--maxWorkers=1` to avoid concurrent Testcontainers and media-encoding timeouts.
An initial default-parallel `pnpm test` run hit those resource timeouts; the
serial package reruns passed. Drizzle reported no schema changes after adding
the `0015` snapshot.

The browser run uses local demo services and synthetic accounts. It does not
create a complete retention cohort or wait through D+7; HTTP/database tests use
synthetic UTC dates to verify those semantics independently.

## Measurement limits

The return definition is broad user return: after an authenticated visible
recommendation exposure, any authenticated actual playback on its exact D+7 UTC
date can count. The return does not have to come from the recommendation rail.
Session creation, recommendation requests, selections, and existing
recommendation-start conversion counters are not seven-day returns. Retention
responses contain aggregate cohort counts, not account, media, or session
identifiers.

The local fixture results validate deterministic implementation semantics only.
No real-user seven-day baseline, effect estimate, rollout comparison, or
production behavior has been measured. Those require an enabled target
environment, a frozen experiment period, enough eligible real traffic, and a
completed observation window.
