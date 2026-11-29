# Expansion local acceptance — 2026-11-29

The current work closes the follow-ups identified in the expansion roadmap. The
user confirmed that this iteration is **local only**. Existing workspace changes
are preserved; shared deployments and real-user experiments are outside this run.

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

## Deferred to an environment with real traffic

- Real recommendation cohorts, comparative conversion measurements and seven-day
  return baseline.
- Hosted CI for a committed/pushed release revision.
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
