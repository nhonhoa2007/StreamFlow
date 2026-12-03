# Staging release preflight

Date: **2026-12-03**, Asia/Ho_Chi_Minh; observations recorded by
**2026-12-03T09:54:32Z**. Starting revision: `eda9259` with a clean worktree.
This record covers deployment discovery and local release-check repairs. No
staging migration, application rollout, backup/restore or remote smoke was run.

**Later on 2026-12-03:** the operator requested a new isolated staging on this
machine. Deployment, smoke and representative recovery results are recorded in
[Experiment 024](024-isolated-local-staging-acceptance.md). The observations
below preserve the earlier preflight scope; remote/public deployment is still
unverified.

## Target discovery

The repository's [expansion release runbook](../runbooks/expansion-release.md)
requires an identified environment, protected deployment configuration, previous
release artifacts and recovery evidence before rollout. No remote staging
web/API URLs, SSH alias, Kubernetes context or protected release configuration
were found in the available deployment settings. The GitHub repository has no
configured environments, deployments, Actions variables or Actions secrets.
Target/access details were requested from the operator; credentials must stay
in a protected file or secret store.

The active Docker context is `kiri`; the `default` context contains the existing
`streamflow-stage-b-load` project. Its loopback gateway at
`http://127.0.0.1:18080` returned HTTP 200 for `/nginx-health`, `/health/ready`
and `/v1/media?limit=1`. Readiness returned
`{"status":"ready","db":"connected"}`. These are read-only checks of the
existing local load stack, not acceptance of this release or remote staging.
No containers or data in that project were changed.

## Release-check repairs

[CI run 46934108528](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46934108528)
failed for `eda9259` in **Verify recommendation pilot telemetry** with
`connect ECONNREFUSED 127.0.0.1:15432`. Playwright starts the isolated demo
PostgreSQL on port `15433`, but the opt-in personalization case still connected
to `15432`. Its demo-only URL now uses `15433`, retaining the fixed loopback
database and limiting direct updates to test-owned uploads.

The older rollback runbook also searched readiness output for `"ok"`, although
the endpoint returns `status: "ready"`. Its command now uses `curl -f`, matching
the smoke procedure and failing on an unhealthy HTTP response.

Local verification of these repairs:

```text
pnpm check
454 files checked; no fixes applied

pnpm typecheck
17 successful tasks; all restored from the local Turbo cache

node --test scripts/acceptance.test.mjs
16 passed, 0 failed, 0 skipped

node --test infra/compose/compose-stage-b.test.mjs infra/docker/dockerfile.test.mjs infra/kubernetes/k8s.test.mjs infra/nginx/nginx.test.mjs scripts/media-moderation-smoke.test.mjs
16 passed, 0 failed, 0 skipped

RECOMMENDATIONS_ENABLED=true RECOMMENDATIONS_ROLLOUT_PERCENT=100 pnpm --filter @streamflow/web exec playwright test trending.e2e.ts --grep real-stack --workers=1
2 passed (30.9s)

git diff --check
Passed
```

The Playwright run used only the isolated demo. `make demo-down` then removed
its containers/network and preserved its volumes. The full browser suite and
all package tests were not rerun locally for these test/documentation changes.
The failed hosted run's earlier default browser result was 37 passed and
3 skipped; that historical result does not verify these repairs.

## Outstanding deployment evidence

Actual staging deployment and smoke remain pending target/access details,
protected configuration, release artifacts and recoverable backups. After
those are available, apply the runbook's migration-before-binaries procedure,
keep recommendations disabled for initial smoke, and record the exact deployed
revision, URLs and results. The existing `smoke:media` command can target remote
URLs, but it covers only readiness, catalog/master-playlist access, web HTTP
availability and optional designated-account login/inventory/logout. An empty
catalog skips its HLS check. It does not verify actual browser playback,
moderation, ownership, both API replicas or event-pipeline freshness; retain
those as separate checks in the release record.

No real-user recommendation cohort was enabled and no D+7 observation window
or retention effect was measured.
