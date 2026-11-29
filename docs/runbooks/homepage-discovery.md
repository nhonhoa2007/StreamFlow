# Homepage discovery

P1.1 adds a public rail for StreamFlow-managed media. Ranking counts authenticated `playback.started` session events across today and the preceding six UTC dates. Ordering is total starts descending, publication time descending (null last), then UUID descending. Every read filters current publication/moderation/processing state and requires a public master playlist for the current processing run. KKPhim is not included.

P1.2 reuses this single rail for an opt-in authenticated recommendation experiment. Guests retain the public trending feed. See the [recommendation pilot runbook](homepage-recommendations.md) for the authenticated endpoint, cohort metrics and migration `0011`.

## Migration and configuration

1. Back up the database using the existing [backup runbook](disaster-recovery-and-backup.md).
2. Run `pnpm --filter @streamflow/database db:migrate` against the target database before replacing API/analytics consumer processes. Migration `0010_trending_discovery.sql` is additive and records the collection activation timestamp once. Do not edit that timestamp to manufacture historical coverage.
3. Start the updated API, Event Relay and analytics consumer with the same playback topic and `KAFKA_CONSUMER_GROUP`. The standard service defaults use `media-playback-events` and `streamflow-analytics-group`.
4. Keep `TRENDING_ENABLED=true` to show discovery for guests and accounts. Set `TRENDING_MAX_LAG_SECONDS` to an integer from 1 to 3600 (default 60). Stage B Compose and Kubernetes ConfigMap expose both settings.

The seven-date daily projection and its global event guard update in the consumer's existing database transaction. Repeated delivery, including a changed consumer group, cannot increment the trending count twice. Events before activation, outside the current date window, or in the future do not enter the ranking. There is no automatic backfill or retention-baseline experiment in this release.

## Fallback and availability

`GET /v1/discovery/trending` is public, uncached, accepts no query parameters and returns at most ten items. `source` is `trending`, `recent` or `disabled`. An empty eligible ranking uses `recent/empty`; an unconsumed eligible start older than the lag budget uses `recent/stale`. The freshness check includes published outbox events waiting for the configured consumer group, so a stopped consumer cannot leave a misleading ranked rail. A quiet pipeline with no eligible backlog remains healthy.

The fallback lists recently published, currently playable media. No items means no rail. An API/network/schema failure also hides the rail while the rest of the homepage remains available. `TRENDING_ENABLED=false` returns the canonical empty disabled response and suppresses discovery event writes. The local `make demo` stack intentionally omits Kafka/analytics and normally exercises the recent fallback.

## Interaction metrics

- `POST /v1/discovery/events` records a rail impression after at least 25% intersects the viewport, or a selection of a title in that feed. A signed, expiring exposure token limits membership; it cannot authenticate an account.
- `POST /v1/playback/sessions/:id/discovery-start` records a native player `playing` confirmation for the authenticated owner of a currently playable session. Creating a session or clicking Play does not create this discovery counter. Guests contribute impressions/selections, but have no authenticated playback counter.
- `GET /v1/admin/discovery/metrics` requires an ADMIN bearer token and returns seven-date totals by `trending`/`recent`, plus `playbackStartsPerImpression`. Zero impressions yields a null ratio. Multiple starts from one rail view can yield a ratio above one; this is not a percentage of unique people.

Database uniqueness fences repeated event IDs, impression per view, selection per view/title and playback per session. Confirmations do not emit additional ranking events. Delivery is best effort on the client and does not interrupt playback; counters are not complete audience or retention measurements. Details-page selection context lives in browser memory and is consumed once; a full reload or copied URL loses that attribution.

## Verification

Run the workspace checks and the discovery suites on an isolated database:

```bash
pnpm check
pnpm typecheck
pnpm test --concurrency=1 -- --maxWorkers=3
pnpm build
pnpm --filter @streamflow/web test:e2e
```

The database discovery suite covers duplicate replay, UTC rollover, stale backlog and lifecycle removal. API integration covers signed context, auth boundaries and aggregate counters. `frontend/apps/web/e2e/trending.e2e.ts` declares which cases intercept discovery HTTP and includes a separate complete demo-stack flow with real signed tokens, native HLS playback and increased admin totals. Run `make demo-down` afterward to stop its containers while retaining volumes.

The aggregate workspace run skips four opt-in storage/moderation cases unless a test storage endpoint is supplied. Before stopping the demo containers, run them against its loopback MinIO service:

```bash
export STORAGE_TEST_ENDPOINT=http://127.0.0.1:19000
export STORAGE_TEST_ACCESS_KEY_ID=streamflow-demo
export STORAGE_TEST_SECRET_ACCESS_KEY=streamflow-demo-local
pnpm --filter @streamflow/storage test --maxWorkers=2
pnpm --filter @streamflow/api exec vitest run test/media-moderation.e2e.test.ts --maxWorkers=1
```

See the [P1.1 verification record](../experiments/015-homepage-discovery.md) for the latest completed results.

## Rollback

Set `TRENDING_ENABLED=false` and replace/restart all API replicas to hide the rail and stop new discovery interaction writes. Existing catalog and playback endpoints continue to work. If reverting application binaries, keep migration `0010` and its additive tables in place; older binaries ignore them. Preserve daily counts, activation and deduplication guards through a rollback so a later redeployment cannot count replays again. Do not drop these tables while an updated consumer is running.
