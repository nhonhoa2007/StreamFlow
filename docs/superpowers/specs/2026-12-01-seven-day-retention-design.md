# Seven-day retention measurement design

Date: 2026-12-01

## Intent

Add a local, privacy-preserving measurement for recommendation exposure and
seven-day return. An account is exposed on its first visible authenticated
recommendation impression in a frozen experiment period. It is counted as
returned when an authenticated playback progress write with a positive
position arrives on the exact UTC calendar date seven days after that exposure.
The metric measures broad user return: the playback may come from any StreamFlow
surface, not only the recommendation rail.

## Goals

- Report daily control/treatment cohort counts, mature D+7 returns, and rates
  through an administrator-only aggregate endpoint.
- Keep raw account IDs, email addresses, media IDs, session IDs, and IP addresses
  out of the retention projection.
- Count each account at most once per experiment period and count each mature
  exposure at most once, even with repeated progress writes or retries.
- Use server-observed time and UTC calendar boundaries; do not accept client
  timestamps or query dimensions that let callers choose a cohort or window.
- Verify exact D+7 boundaries, immature cohorts, replay/concurrency behavior,
  authorization, migration safety, and aggregate response privacy with synthetic
  local fixtures.

## Non-goals

- No real-user rollout, production deployment, CDN validation, or seven-day wait
  in the local test suite.
- No watch-time metric, per-account retention API, historical backfill, or
  retention claim based on recommendation requests, impressions alone, session
  creation, or the generic `playback.started` outbox event.
- No change to the existing discovery conversion metrics.

## Constraints

- Existing recommendation tokens already carry a signed cohort assignment and
  an account ownership key. The retention key must use a separate HMAC domain so
  retention rows cannot be linked to other analytics purposes by key reuse.
- Existing discovery rows intentionally contain no account identity. The new
  projection must follow the same rule and must not add a user foreign key.
- The local demo does not run Kafka or the analytics consumer. Retention writes
  therefore happen transactionally with existing API database operations.
- The current recommendation assignment, rollout percentage, and HMAC secret
  are stable only within an experiment period. A configurable
  `RECOMMENDATIONS_EXPERIMENT_VERSION` (default `local-v1`) names that period;
  changing the version starts a new period and never reclassifies old exposure.

## Approaches considered

1. **Privacy-scoped exposure rows plus daily aggregate settlement (chosen).**
   Store a domain-separated HMAC account key, period, variant, exposure UTC day,
   and one return timestamp until the D+7 day closes. Settle mature rows into a
   daily aggregate table and mark the pseudonymous rows settled. This preserves
   unique denominators and exact-day semantics while keeping the API aggregate-only.
2. **Reuse discovery events with an account key.** This adds identity-like data
   to an existing conversion projection, couples retention to rail event
   semantics, and makes privacy/deletion boundaries harder to reason about.
3. **Only increment daily counters.** This cannot deduplicate accounts or retain
   a correct denominator when exposure happens mid-day, so it is not suitable for
   D+7 retention.

## Chosen design

### Exposure

The recommendation token adds two claims for authenticated control/treatment
feeds: `retentionKey` (a 64-character HMAC digest from a retention-specific
domain) and `experimentVersion`. The existing public impression endpoint already
verifies the signed token and is called once when the rail becomes visible. On an
impression carrying experiment context, the database transaction inserts one
`recommendation_retention_exposures` row with `ON CONFLICT DO NOTHING` on
`(experiment_version, retention_key)`. Control and treatment rows remain separate
by period and variant. Non-recommendation trending impressions create no
retention exposure.

The row stores only:

```text
retention_key, experiment_version, experiment, exposure_day,
first_exposed_at, returned_at, settled_at
```

`retention_key` is never returned, logged, or accepted from an authenticated
client outside the signed token. There is no user, media, session, or email
column. The unique period/key constraint means repeated impressions and token
replays cannot enlarge the denominator.

### Return signal

`POST /v1/playback/:id/start` remains only session creation. Add an authenticated
`POST /v1/playback/sessions/:id/playing` confirmation and call it from the
player's existing browser `onPlaying` handler for every signed-in playback,
whether or not it came from a recommendation. The endpoint accepts no identity,
timestamp, media, or cohort fields. The service derives the retention HMAC from
`req.user.sub`, verifies that the session belongs to that account and references
currently public/playable media, then marks unreturned exposures for that key
whose `exposure_day` is exactly seven UTC dates before database server time.
Repeated `playing` callbacks, multiple sessions, and retries therefore produce
at most one return per exposure. Playback progress and session-start outbox events
remain unchanged and are not used as the retention return signal.

### Settlement and aggregate API

Add `recommendation_retention_daily`, keyed by experiment version, exposure day,
and variant, with `eligible_exposures`, `d7_returns`, and `settled_at`. An admin
metrics read first settles rows whose D+7 calendar day is fully closed
(`exposure_day < current_utc_date - 7`) in one transaction and marks those
exposure rows settled. Rows for the current D+7 day stay immature and are
excluded from the denominator until the next UTC day. Keep the pseudonymous
membership rows for the life of the frozen experiment version so repeated
impressions cannot create a second denominator entry; rotate the version before
purging an old period after its aggregate snapshot is retained. The aggregate
table is bounded to the existing 30-day local analytics horizon; dated snapshots
are the responsibility of the future release runbook.

Add an administrator-only endpoint with no query parameters:

```text
GET /v1/admin/discovery/recommendations/retention

{
  asOf, windowStart, windowEnd, experimentVersion,
  cohorts: [{ exposureDay, experiment, eligibleExposures,
              d7Returns, d7Rate, matured }]
}
```

`d7Rate` is null for immature or zero-denominator cohorts. The response contains
only dates, variants, counts, rates, and the opaque period label. A regular user,
guest, or caller supplying account/cohort/window query parameters is rejected.

### Local verification

Use the existing isolated PostgreSQL test helper and migration journal-copy
pattern. Insert synthetic rows with explicit UTC timestamps and call repository
settlement with an injected `now`; no test waits seven days. Cover exact D+7
inclusion, D+6 and D+8 exclusion, future exposure exclusion, immature cohorts,
duplicate impressions, repeated progress writes, concurrent returns, separate
control/treatment counts, account ownership, 401/403/200 role behavior, aggregate
privacy, and migration upgrade without historical backfill. Update the release
runbook and experiment evidence to state that local results validate semantics
only; they do not establish a real-user retention baseline.

## Builder decisions left open

- The bounded local aggregate window is a builder choice; use the existing
  30-day analytics horizon unless an implementation constraint requires a
  smaller value.
- Keep existing discovery request/conversion metrics unchanged and add the
  retention endpoint beside them.
