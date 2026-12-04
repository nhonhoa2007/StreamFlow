# Local expansion acceptance and future release

For a new isolated deployment on the current machine, use the
[standalone local staging procedure](local-staging.md). It includes the web,
event pipeline, HTTPS gateway and dedicated deployed-service smoke. It is
separate from both the browser demo and the existing Stage B load stack.

That isolated local staging was deployed and smoke-tested on 2026-12-03;
[Experiment 024](../experiments/024-isolated-local-staging-acceptance.md)
records the release, recovery checks and scope limits. Remote/public deployment,
capacity of that revision and real-user recommendation acceptance remain open.

The original P0–P2 expansion acceptance covered migrations through `0014`. The follow-on seven-day retention implementation is now included in local acceptance through migration `0015`, using synthetic accounts and UTC timestamps. Remote staging deployment, public traffic and a real-user recommendation cohort remain future work. The later sections preserve their concrete release procedure without requiring remote access for local completion. [Expansion roadmap](../streamflow-expansion-roadmap.md) · [P0 evidence and limitations](../experiments/014-p0-staging-capacity.md) · [Recommendation behavior](homepage-recommendations.md)

Hosted verification subsequently completed: [CI run 46254226320](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46254226320) succeeded for `6b87e9664c47ad2900a811075c8165d5a43a0d2a` with zero annotations. This records application verification for that revision. Remote/public target-environment acceptance and real-user cohorts remain deferred. No new capacity run was performed; the highest measured load remains 1,000 simulated HTTP viewers for sixty minutes on 2026-11-19.

## Complete the local acceptance

Use Node.js 22+, pnpm, Docker Compose, FFmpeg/ffprobe, curl and Chromium. The demo uses loopback ports `13000`, `13001`, `15432`, `16379` and `19000` by default, with its own PostgreSQL, Redis and object-store volumes. Set `STREAMFLOW_DEMO_POSTGRES_PORT`, `STREAMFLOW_DEMO_REDIS_PORT` and `STREAMFLOW_DEMO_STORAGE_PORT` to free loopback ports when those defaults are occupied; do not stop another stack to free them. The existing `streamflow-stage-b-load` stack is separate and is not the target of these commands.

From the repository root, the regular browser suite starts `make demo` itself, builds the local API/worker, applies all pending migrations to the **demo** database and seeds generated media:

```bash
pnpm --filter @streamflow/web test:e2e
```

After that suite releases its web server, run the synthetic recommendation telemetry case separately:

```bash
RECOMMENDATIONS_ENABLED=true RECOMMENDATIONS_ROLLOUT_PERCENT=100 \
  pnpm --filter @streamflow/web exec playwright test trending.e2e.ts \
  --grep real-stack --workers=1
```

The 100% share applies only to this local synthetic run. The default demo does not start Kafka/relay/analytics, so this browser case verifies recent-content fallback, interaction writes and actual playback attribution; personalized ranking and consumer projection also need their database/API tests. Keep those evidence scopes distinct. Real KKPhim browser cases are opt-in and require provider network availability; a provider skip is not a passed live acceptance.

For manual review, start `make demo` in a separate terminal after browser runs have stopped. Open `http://127.0.0.1:13001`; verify the feature checklist and record results against `http://127.0.0.1:13000`. Stop that demo's application processes with Ctrl-C. Once no acceptance process is using the demo services, `make demo-down` removes **only** demo containers/networks and preserves its volumes. Do not run `down -v`, alter the load-stack database or recreate its gateway during this acceptance.

Record the current SHA plus whether the working tree differs, date/browser, exact commands, pass/fail/skip counts and any externally dependent cases. Link hosted CI to the revision it verifies; later source changes require their own CI evidence. Keep real-environment capacity/SLO, backups and real-user retention labelled unverified until they actually run. The procedure below is preparation for a later deployment, not a local completion requirement.

## Future target and access dependencies

The repository supplies local Compose stacks and Kubernetes examples. It does not identify an accessible remote staging host, a deployed web/API URL, a deployment registry or a real Kubernetes context. `api.streamflow.internal` in the Ingress is an example, and the Secret manifest contains placeholders. The GitHub `origin` is source control, not a deployment target. CI verifies the application; it has no publish/deploy job.

Fill in this release record using deployment configuration supplied outside Git:

| Item | Required evidence |
| --- | --- |
| Release | Commit SHA, immutable API/worker/relay/consumer and web image digests, previous working digests |
| Target | Staging/public environment name, web URL, API gateway URL, host or cluster context/namespace |
| Access | SSH/deployment role or Kubernetes access, registry pull access, and operator able to restore backups |
| Configuration | Protected environment/secret location; consistent JWT secret and feature settings on every API replica |
| Dependencies | PostgreSQL 16, Redis, object store with public/private buckets, Kafka, relay, analytics consumer, monitoring |
| Recovery | Database backup identifier/time, both-bucket recovery copy identifiers, isolated restore result, rollback image/config |
| Pilot | Owner, UTC start/end, fixed treatment percentage, baseline snapshot, daily metric location, stop/expand decision |

Keep credentials in the deployment secret store or a protected environment file. Store identifiers and sanitized results in the release record. A local Docker socket or GitHub remote alone supplies none of the remote access above.

The base `compose.stage-b.yaml` has two APIs and a media worker but does not include Kafka, relay, consumer, a web deployment or a migration service. The load overlay adds event services but deliberately bypasses public gateway admission and binds loopback endpoints. Use a reviewed deployment configuration that includes the event pipeline and web application, with real media origins/CORS/TLS. Do not reuse the load overlay as a public release configuration. For Kubernetes, provide real images, secrets, TLS/Ingress/client-IP policy and a working metrics server; apply the migration Job separately and await success before rolling out workloads.

## Future deployment: prepare a reviewable release

1. Freeze the release SHA and preserve the previous working images/configuration. Run the clean-checkout release checks from [deployment and rollback](deployment-and-rollback.md), browser acceptance, targeted storage/moderation, and relay recovery checks. Retain the hosted CI run URL. A static manifest check does not replace a real deployment smoke or HPA/rollout exercise.
2. Render the effective deployment configuration without printing secrets. Confirm public/private bucket names, public HLS and upload origins, cookie/CORS settings, private preview access-log suppression, gateway admission, replica settings, resource limits and Kafka consumer group. Public gateway policy must not mount `client-rate-limit.load.conf`. Verify the actual upstream client-IP trust path if a CDN or another load balancer precedes NGINX.
3. Back up PostgreSQL and both public/private object buckets. Restore a representative copy into an isolated replacement environment and check published HLS, private preview and upload → review → publication. Record the recoverable write timestamp and time until the complete service works. The isolated local service measurement is recorded in [Experiment 027](../experiments/027-full-service-recovery-rpo-rto.md), and local automatic backups/WAL verification in [Experiment 028](../experiments/028-automatic-local-backups-and-wal.md); configure and verify target-environment scheduling, WAL delivery and off-site copies according to the [recovery runbook](disaster-recovery-and-backup.md) before treating the target as operationally met.
4. Record request p95/5xx, outbox size/age, Kafka lag per partition, media-task age and metric-collector failures before rollout. Use the actual deployment workload when measuring capacity. The 2026-11-19 local 1,000-viewer result does not certify a different host, CDN, resource budget or later application revision.

## Future deployment: apply migrations before new binaries

Run one migration process from the release artifact, after the database is ready and the old consumers have been stopped as described below. `db:migrate` applies all unapplied entries in the Drizzle journal in order; do not run these SQL files individually or edit already-applied entries. Record current journal state and successful migration output. Check lock duration with representative staging data before a public rollout.

| Order | Migration | Required before |
| --- | --- | --- |
| 1 | `0009_event_relay_leases` | New relay claims, confirmations and lease recovery |
| 2 | `0010_trending_discovery` | New API discovery routes and consumer trending projection |
| 3 | `0011_personalized_discovery` | Recommendation API, cohort counters and personalized attribution |
| 4 | `0012_jazzy_blacklash` | KKPhim saved movies and playback sessions |
| 5 | `0013_minor_earthquake` | Notification-producing API review transactions and media-worker publication |
| 6 | `0014_previous_iron_fist` | Creator analytics API and consumer projection |
| 7 | `0015_recommendation_retention` | Recommendation exposure, authenticated playback confirmation and aggregate D+7 metrics API |

`0010` and `0014` initialize separate collection-start timestamps. Preserve them through retries and rollbacks. They mark the beginning of measured data; the release does not implicitly backfill historical events. Migration `0015` creates an empty, pseudonymous retention projection and aggregate table without historical backfill; it does not require an analytics-consumer cutover. Creator 7/30-day windows and D+7 retention cohorts remain incomplete until their respective observation windows close. Retain projection, aggregate and deduplication tables when reverting binaries.

Before applying `0010` or `0014`, stop **all old analytics consumers** and confirm the processes have exited. Preserve their existing consumer group and committed offsets. These migrations activate new projection collection timestamps: a pre-projection consumer running afterward can mark a new event processed and commit its offset without updating the new projection. Restarting with the same group cannot safely recover that gap merely by replaying it because the inbox already contains the event. Start the compatible projection-capable consumer after successful migration, using the same group/offsets, before resuming the relay. Do not reset offsets or delete inbox/deduplication records as a rollout shortcut.

For an existing pre-`0009` deployment, stop **all old relay replicas** before applying the migrations. During this combined expansion rollout, pause relays as well as consumers to make the cutover observable. API writes can continue into the outbox while the relay is paused. Record pending/processing counts and age, allow existing claims to finish or expire under the documented transition, and start only the new relay generation after migration success and compatible-consumer startup. Mixing relay ownership implementations during this switch is unsupported. Stop new relays before restarting an older relay on rollback. [Staging migration and recovery procedure](staging-load-test.md#check-recovery-and-migration)

For a reviewed Compose deployment, use the original project name and protected configuration. The following wrapper assumes the selected deployment file already includes its required services and release image references; supply additional reviewed `-f` files in the wrapper when that environment uses overlays.

```bash
: "${STREAMFLOW_RELEASE_ENV_FILE:?Set the protected deployment environment file}"
: "${STREAMFLOW_RELEASE_COMPOSE_FILE:?Set the reviewed deployment Compose file}"
: "${STREAMFLOW_RELEASE_PROJECT:?Set the existing deployment project name}"
release_compose() {
  docker compose --env-file "$STREAMFLOW_RELEASE_ENV_FILE" \
    --project-name "$STREAMFLOW_RELEASE_PROJECT" \
    -f "$STREAMFLOW_RELEASE_COMPOSE_FILE" "$@"
}
release_compose config --quiet
```

After backup and the relay transition above, run the migration entrypoint from the **new release image**, with its database configuration. For a deployment whose `api-1` service points to that image:

```bash
release_compose run --rm --no-deps api-1 \
  node backend/packages/database/dist/src/migrate.js
```

Await migration success, then start the matching projection-capable analytics consumer with its preserved group/offsets. Replace the media worker and APIs with the matching release. Resume the new relay generation and confirm the backlog drains with no missing logical events. Replace APIs one at a time, checking **readiness**, then reload/recreate the gateway as required by its effective mounts/upstream DNS. Deploy the matching web artifact after its API routes are available. Keep recommendations disabled during this initial smoke.

## Future deployment: verify the actual environment

Use two ordinary accounts, an administrator and generated/legal media. Record release SHA, browser, API/web URLs and UTC time with each result.

- Verify guest catalog/detail/HLS playback and authenticated login/refresh, favorite, playlist, progress/resume and sign-out. Check gateway readiness and healthy routing through both API replicas.
- Verify discovery ranking/fallback, removal of unavailable titles, and one impression → selection → actual-playback attribution. Check API latency/5xx and pipeline lag rather than inferring freshness from an HTTP 200.
- Verify two accounts with distinct favorites/history get their own recommendations, a cold treatment account has a usable fallback, control retains baseline, and logout/account switching clears the previous rail. Confirm private/no-store response headers and rejection of account/cohort query overrides.
- Verify KKPhim save/remove and HLS resume to the same episode/position from a second session/device. Confirm another account cannot read it. Record live-provider availability separately from fixture-based acceptance and the embed fallback's limited progress behavior.
- Verify creator upload → private preview → rejection with reason → resubmission → approval → publication. Check notification ownership/read state and retry deduplication. Check creator analytics counts against known playback events, ownership boundaries and collection-start/window labels. Do not label saved absolute position as watch time.
- Restore a representative database and both buckets in an isolated environment; verify private boundaries and a fresh publication workflow after restore. Record remaining provider-specific work.

Use the [website checklist](../acceptance/website-feature-checklist.md) for the complete release record. If Kubernetes is the chosen target, exercise actual HPA scaling, unready-pod isolation and rollout/rollback in that cluster; the JavaScript HPA simulation alone is not cluster evidence.

## Future deployment: start a stable small recommendation cohort

1. Capture a baseline with recommendations disabled and discovery enabled. Confirm ordinary catalog/playback health and current ranking/fallback behavior. Record that no real-user comparison or seven-day return baseline exists until one is actually collected.
2. Set `TRENDING_ENABLED=true`, `RECOMMENDATIONS_ENABLED=true` and `RECOMMENDATIONS_ROLLOUT_PERCENT=10` consistently on all API replicas, then roll them as above. Ten percent of stable account buckets receive treatment; the remainder receive control. Guests remain on public discovery. Use 100% only for isolated synthetic acceptance, not as the initial real-user comparison.
3. Freeze JWT secret, treatment percentage, ranking behavior and UTC comparison start/end. Secret rotation or percentage changes begin a new comparison period. Smoke-test control, personalized treatment and cold treatment with synthetic accounts without altering cohort membership through an API parameter.
4. Snapshot `GET /v1/admin/discovery/recommendations/metrics` daily using authorized administrator access. It exposes a rolling seven-UTC-day aggregate, so retain dated snapshots outside that rolling window. Collect requests, fallback request count/rate, impressions, selections, authenticated actual starts and starts per impression by cohort, plus recommendation route p95/5xx. Inspect individual synthetic feed responses separately for fallback source/reason; the aggregate endpoint does not expose that breakdown. Follow the [metric semantics](homepage-recommendations.md#measure-the-comparison); control fallback is expected to be 100% and zero denominators are null.
5. Inspect telemetry delivery errors and outbox/Kafka freshness. Record the difference between a rail request, an impression and a confirmed start. A request counter is not a unique viewer count, and starts per impression is not seven-day retention. Migration `0015` adds an aggregate-only D+7 return measure: its admin endpoint counts any authenticated actual playback confirmed by `onPlaying` on the exact UTC date seven days after a visible authenticated recommendation impression. Session creation, request counts, selections and discovery starts are not return signals. Freeze `RECOMMENDATIONS_EXPERIMENT_VERSION`, the JWT secret and rollout percentage during each period, and retain dated daily snapshots from `GET /v1/admin/discovery/recommendations/retention` because its window is rolling.
6. Complete at least one full seven-day observation window and review traffic volume, missing telemetry and cohort comparability before deciding whether there is enough evidence. Immature cohorts are excluded from the eligible denominator until their D+7 UTC date closes. Keep the cohort unchanged or extend the window if data is insufficient. Record the decision and chosen minimum meaningful effect/sample requirement before claiming improvement or expanding exposure. Local synthetic tests validate semantics only; they do not establish a real-user baseline or effect.

Disable the pilot immediately for an ownership/privacy regression, unusable recommendation/fallback responses, or release-attributable catalog/playback failure. Pause expansion and investigate if catalog p95 exceeds 500 ms, the five-minute 5xx rate exceeds the existing 1% alert condition, or backlog age keeps increasing. These are operational stop signals, not proof of recommendation quality or production SLO compliance. Use deployment baselines to identify unrelated incidents. Expand exposure only after recording a stable operational window and an explicit product result; a larger percentage starts a new comparison period.

## Future deployment: disable and roll back

The isolated local image rollback and return were exercised on 2026-12-03;
[Experiment 026](../experiments/026-binary-rollback.md) records artifact
compatibility, cutover order, preserved data and the limits of that drill.
Remote/public target acceptance still requires its own exercise.

1. Set `RECOMMENDATIONS_ENABLED=false` consistently and replace API replicas. Verify ordinary trending/recent behavior and that already-issued experiment tokens no longer record trial interactions. A zero rollout share is control-only, not disabled. Use `TRENDING_ENABLED=false` only if all discovery should be hidden.
2. If binaries must revert, restore compatible previous immutable images/configuration one workload at a time. **Keep a consumer capable of both activated projections running, or pause consumption until that compatible consumer is available.** Do not roll the consumer back to a pre-`0010`/pre-`0014` projection implementation while it can acknowledge post-activation events. Preserve its consumer group/offsets. Stop the new relay generation before starting the previous relay implementation. Keep migrations `0009`–`0015`, collection-start markers, deduplication state, saved movies, notifications and retention aggregates intact. A binary rollback does not require dropping additive schema or replaying events.
3. Verify readiness, private preview, public HLS, library ownership and pipeline drain. Record counters before/after rollback and rerun the affected smoke cases. Restore backups only for an actual data-recovery requirement, using the isolated procedure and measured recovery objectives.

## Optional repair of the existing local gateway

Read-only inspection on 2026-11-29 (Asia/Ho_Chi_Minh; container logs dated 2026-11-28 UTC) found `streamflow-stage-b-load-nginx-1` restarting because `/etc/nginx/streamflow-client-rate.conf` was absent. The container had only the main `nginx.conf` bind mount; current Compose files already specify the policy mount. Restarting the same container cannot add a missing mount.

Identify its original Compose project, environment file and complete overlay list before making changes. Render that exact configuration, confirm the intended public or loopback policy, then recreate **only** the gateway with that configuration (`up -d --no-deps --force-recreate nginx`). Recheck `/nginx-health` and API readiness through it. Preserve backing containers/volumes and do not apply a new environment file or load overlay to an unknown deployment. This diagnosis is not a recorded repair or deployment result.

### Authorized local repair result — 2026-11-29

The subsequent local continuation repaired this gateway using project
`streamflow-stage-b-load` and its two recorded Compose files. The original
`/tmp/streamflow-p0-compose.env` was no longer present. Required interpolation
values were recovered **in memory** from this project's running containers,
without printing credentials or writing a replacement env file. This reproduced
the gateway's effective image, loopback binding `127.0.0.1:18080`, network and
restart policy; it does not establish a complete reconstruction of every other
service's historical configuration.

The rendered gateway had the existing main-config mount plus the intended
read-only `client-rate-limit.load.conf` policy mount. After an isolated `nginx -t`
preflight, only `nginx` was recreated with `--no-deps --force-recreate --pull never`.
NGINX syntax, `/nginx-health`, `/health/ready` and direct readiness of both API
upstreams passed. The IDs and start times of all 14 other project containers
were unchanged. The load policy still bypasses edge admission and remains bound
to loopback; this is not a public deployment or an application rollout.

See [Experiment 019](../experiments/019-local-acceptance-follow-up.md) and its
[sanitized gateway evidence](../experiments/artifacts/019-local-follow-up/gateway-repair-2026-11-29.json).
