# Homepage recommendation pilot

P1.2 reuses the homepage discovery rail. Guests use the public trending/recent feed. Authenticated accounts call `GET /v1/discovery/recommendations`; that route derives identity from the validated bearer session and rejects query parameters, including account IDs and cohort overrides. Responses are private and uncached. A successful personalized response is labelled **For you**; every fallback keeps the **Trending now** or **Recently published** title appropriate to its actual source.

## Ranking and privacy boundaries

The profile reads at most 50 newest favorites and 50 positive-position viewing-history entries updated in the preceding 30 days. Future timestamps and currently unavailable seed titles are excluded. Labels must satisfy the existing classification schema; each seed contributes at most 16 distinct labels, and the profile keeps at most 32 labels by weight. A favorite contributes weight three per label and a history entry contributes one. A title appearing in both contributes both signals.

Candidates must share a profile label, be currently public and playable, and not be one of the selected seed titles. Ranking sums matched-label weights, then orders by publication time (null last) and UUID descending; at most ten titles are returned. The existing classification GIN index supports label overlap, and migration `0011_personalized_discovery.sql` adds the favorite lookup index. No external recommendation provider or model is involved.

There is no API for requesting another account's profile or selecting an experiment variant. Experimental exposure tokens contain a domain-separated HMAC account key, rather than a raw account ID or history. Playback confirmation requires that key to match the authenticated owner of the session. Public interaction bodies cannot supply their own cohort. Logout or account replacement aborts old feed requests, clears pending details attribution and removes the previous feed. Refreshing credentials for the same account preserves its rail view.

## Enable a pilot

For the full expansion release, migration order through `0015`, actual-environment acceptance, daily metric capture and rollout/rollback gates, use the [expansion release runbook](expansion-release.md). A configured local pilot is separate from an enabled real-user cohort; record the target URL, release SHA, UTC comparison window and rollout decision for the deployed environment.

1. Back up the target database and run `pnpm --filter @streamflow/database db:migrate` before replacing API replicas. Apply all migrations through `0015`; migration `0011` preserves existing discovery events without assigning a cohort, and migration `0015` creates an empty retention projection without historical backfill.
2. Set `RECOMMENDATIONS_ENABLED=true` and `RECOMMENDATIONS_ROLLOUT_PERCENT=10` on every API replica. The percent accepts integers 0–100; zero selects only control, 100 selects only treatment. The feature defaults to false and the treatment share defaults to 10. Stage B Compose and the Kubernetes ConfigMap expose these settings and `RECOMMENDATIONS_EXPERIMENT_VERSION`.
3. Use the same JWT secret and rollout settings on every replica. A separate HMAC domain maps account UUIDs into stable buckets; token refresh does not move an account. Freeze `RECOMMENDATIONS_EXPERIMENT_VERSION`, the secret, and the treatment percentage for a comparison period. Increase the version to begin a new period; a secret rotation or percent change also changes enrollment and must be treated as a new period.
4. Keep `TRENDING_ENABLED=true` as the overall discovery switch. `TRENDING_ENABLED=false` hides all discovery and suppresses its interaction writes. Ordinary Kafka/relay/analytics configuration still determines whether a fallback can use ranked data or recent publications.

Control accounts receive the existing trending/recent baseline without reading a preference profile. Treatment accounts with no usable labels return `no_signals`; profiles with no eligible candidates return `no_matches`. Both use the same public fallback as control. With the experiment off, authenticated accounts receive ordinary discovery with `experiment=off` and no trial request count.

For local validation, use synthetic accounts and generated media on the isolated demo. The default browser suite verifies the disabled pilot and fixture-backed personalized UI. To exercise actual request/conversion writes for a new account's treatment fallback and distinct personalized feeds from synthetic favorite/history signals, run:

```bash
RECOMMENDATIONS_ENABLED=true RECOMMENDATIONS_ROLLOUT_PERCENT=100 \
  pnpm --filter @streamflow/web exec playwright test trending.e2e.ts --grep real-stack --workers=1
make demo-down
```

The opt-in browser run also uploads, approves and publishes four short generated audio fixtures. It assigns unique classification labels only to those newly created titles in the fixed loopback demo database; favorite/history signals, recommendation responses, HLS playback and removal use real APIs. All created titles receive removal requests in cleanup. This case requires the isolated demo and must not be pointed at a shared deployment. [Experiment 020](../experiments/020-website-acceptance-and-history.md) records its result.

Database and HTTP integration tests prove distinct recommendations for accounts with different profiles, bounds, current media visibility and authorization. The local demo omits Kafka/analytics, so its fallback normally uses recent publications.

## Measure the comparison

`GET /v1/admin/discovery/recommendations/metrics` requires ADMIN. It reports today and the preceding six UTC dates, with fixed control/treatment rows: requests, fallback requests, fallback rate, visible impressions, selections, actual authenticated playback starts and starts per impression. The denominator is null when zero. Control naturally has a 100% fallback rate because it deliberately receives baseline discovery.

Request counters are atomic daily upserts by cohort and source. Event counters reuse the existing view/event/session deduplication and signed source context; merely creating a playback session does not create a discovery conversion. Legacy events have no cohort and are excluded from trial comparisons. No account profile or per-account breakdown is exposed by the metrics endpoint. Request telemetry is best effort if its write fails; client event delivery is also best effort. These totals are operational evidence, not a complete audience census or unique-person conversion rate.

The existing HTTP histogram includes authenticated recommendation requests. To inspect p95 in seconds across API replicas:

```promql
histogram_quantile(0.95,
  sum by (le) (
    rate(http_request_duration_seconds_bucket{
      method="GET",route="/v1/discovery/recommendations"
    }[5m])
  )
)
```

Check endpoint errors alongside latency, fallback rate and playback starts per impression for each cohort. Do not infer improvement from a handful of synthetic accounts. Keep a stable comparison window and enough real traffic before comparing outcomes.

`GET /v1/admin/discovery/recommendations/retention` is a separate aggregate-only view over a rolling 30-day exposure window. It reports each recommendation cohort's unique eligible exposures and D+7 returns by UTC exposure date and control/treatment variant. An account enters the cohort on its first visible authenticated recommendation impression in the configured experiment period. A return is any authenticated actual playback confirmed by the player's `onPlaying` event on the exact UTC calendar date seven days after exposure. Playback need not come from the recommendation rail. Session creation, request counts, selections, and existing discovery playback-start metrics are not return signals.

An exposure cohort stays immature until its D+7 UTC date has fully closed; immature and zero-denominator rates are null. Retain dated snapshots for longer-term review because the endpoint returns a rolling window. Use synthetic fixtures with explicit UTC timestamps to validate D+7 inclusion, D+6/D+8 exclusion, duplicate handling, and immature-cohort behavior. These checks validate implementation semantics only; no real-user seven-day baseline or retention effect has been measured. Requests are not unique people, and starts per impression is not return retention. Freeze the experiment version, secret, rollout percentage, and ranking behavior during each comparison period.

## Disable and roll back

Set `RECOMMENDATIONS_ENABLED=false` and restart/replace all API replicas. Authenticated accounts return to the normal trending/recent feed, and already-issued experimental tokens stop recording new interactions or confirmations. Keep the additive `0011` schema when reverting application binaries; the old discovery code ignores the nullable cohort and request table. Retain counters if the experiment will be reviewed later. Setting the rollout share to zero is a control-only experiment, not a disable operation.
