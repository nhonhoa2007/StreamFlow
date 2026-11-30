# Expansion local acceptance — 2026-11-29

The original release iteration closed the local follow-ups identified in the
expansion roadmap. The user confirmed that iteration was **local only**. Its
workspace changes were preserved; subsequent hosted verification is recorded
below. Shared deployments and real-user experiments remain outside this scope.

## Work and completion evidence

- [x] Accept P2.3 Creator Analytics: seven/thirty UTC dates, activation boundary,
  replay/concurrency protection, thirty-day retention, owner isolation, migration
  continuity, and API/UI agreement. Record results in Experiment 018.
- [x] Run workspace build, typecheck, lint and unit/integration tests on the final
  application sources, plus direct opt-in storage/moderation checks.
- [x] Run browser acceptance for creator analytics and the existing local
  recommendation pilot, recording which flows use fixtures and which use real
  local services.
- [x] Verify the standard container build and local gateway policy without
  changing the pre-existing Stage B stack.
- [x] Provide an expansion release runbook covering migrations through `0014`,
  rollback and a future small-cohort recommendation pilot.
- [x] Update the expansion roadmap and website checklist to distinguish completed
  local checks from deferred environment checks.

## Verification commands

```bash
pnpm build --force
pnpm typecheck --force
pnpm check
pnpm test --force --concurrency=1 -- --maxWorkers=3
node --test scripts/acceptance.test.mjs scripts/check-layout.test.mjs \
  infra/docker/dockerfile.test.mjs infra/compose/compose-stage-b.test.mjs \
  infra/kubernetes/k8s.test.mjs infra/monitoring/monitoring.test.mjs \
  infra/nginx/nginx.test.mjs scripts/perf/run-staging-load.test.mjs
RUN_NGINX_RATE_LIMIT_TESTS=1 node --test infra/nginx/rate-limit.integration.test.mjs
pnpm --filter @streamflow/web test:e2e
RECOMMENDATIONS_ENABLED=true RECOMMENDATIONS_ROLLOUT_PERCENT=100 \
  pnpm --filter @streamflow/web exec playwright test trending.e2e.ts \
  --grep real-stack --workers=1
```

Use the release runbook for storage/moderation fixture environment variables and
container commands. Temporary test databases and buckets must be separate from
the existing Stage B data. Stop only demo/verifier resources started by this run;
retain demo named volumes.

## Still deferred to a target environment or real traffic

- Real recommendation cohorts, comparative conversion measurements and seven-day
  return baseline.
- Representative deployment capacity, real Kubernetes HPA/rolling-update checks,
  production-sized backup/restore and observed backup scheduling/RPO/RTO.

The 2026-11-19 capacity result remains the highest measured load: 1,000 simulated
HTTP viewers for sixty minutes. This iteration does not raise that measurement.

## Authorized local follow-up — 2026-11-29

The subsequent request to continue local completion authorized the separately
diagnosed Stage B gateway repair and the remaining bounded acceptance checks.
It does not change the scope of the earlier release run above.

- [x] Make the two-account history isolation case independent of test order;
  verify it alone, then run the library/review integration files (15 passed).
- [x] Exercise a real stale review decision from a second browser tab, observe
  HTTP 409 and automatic current-submission reload, then approve with the current
  version (one real-stack creator browser case passed).
- [x] Repair only the existing Stage B load gateway after matching its image,
  loopback port, network, restart policy and intended mounts. Keep all 14 other
  project containers' IDs and start times unchanged; verify NGINX syntax,
  gateway health/readiness and both API upstreams.
- [x] Record the checks and remaining limits in
  [Experiment 019](../../experiments/019-local-acceptance-follow-up.md) and update
  only checklist entries supported by the new evidence.

## Completed hosted CI follow-up — 2026-11-29

- [x] Verify the committed/pushed revision with hosted CI. [Run
  46254226320](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46254226320)
  succeeded for `6b87e9664c47ad2900a811075c8165d5a43a0d2a` with zero annotations,
  completing the formerly deferred hosted verification step.

This result applies to that revision. The original experiment records retain
their historical run scopes. No target deployment, real-user cohort or capacity
expansion was performed; the measured ceiling remains 1,000 simulated HTTP
viewers for sixty minutes on 2026-11-19.

## Remaining website acceptance follow-up — 2026-11-29

- [x] Apply canonical media lifecycle visibility to History and independently
  test recency, six unavailable states and account isolation.
- [x] Prevent an obsolete History request from replacing the current account's
  results; demonstrate failure with the original source and success after repair.
- [x] Verify Home, Search, signed-out guidance, profile, Studio inventory/retry,
  player buffering/recovery/controls and History presentation against the demo.
- [x] Verify distinct personalized feeds, account changes, actual HLS attribution
  and removed-title fallback using synthetic accounts and test-owned uploads.
- [x] Run live KKPhim saved/resume and HLS/embed smoke separately from the default
  browser suite.
- [x] Run forced unit/integration, build and types, lint, full default browser
  acceptance and the separately enabled storage/moderation cases; preserve the
  existing Stage B services.
- [x] Record results and external dependencies in
  [Experiment 020](../../experiments/020-website-acceptance-and-history.md).

## CI repair and manual UI follow-up — 2026-11-30

The project owner confirmed local-only completion for this follow-up.

- [x] Reproduce the latest hosted `TS2307` failure in a clean source archive,
  declare the web test's database workspace dependency and use its package export.
  Verify the dependency graph and passing clean-checkout typecheck.
- [x] Run forced workspace types/build, frontend tests and both enabled-pilot
  real-stack browser cases against the corrected import.
- [x] Verify the pushed application revision `32ff29b` with hosted
  [CI run 46427193092](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46427193092):
  all workflow steps passed with zero annotations.
- [x] Close the remaining manual related-title presentation check on desktop and
  mobile emulation, including real API order/exclusion, scrolling, navigation,
  keyboard controls and actual video/audio playback.
- [x] Inspect deployment context without changing Stage B services; record the
  missing target/access dependencies separately from completed local work.
- [x] Retain screenshots and verification results in
  [Experiment 021](../../experiments/021-ci-and-related-ui-follow-up.md).

Target deployment/CDN, representative capacity/Kubernetes and production-sized
recovery checks still require an identified environment and access. A real-user
pilot and seven-day return baseline still require real traffic and its defined
observation window.
