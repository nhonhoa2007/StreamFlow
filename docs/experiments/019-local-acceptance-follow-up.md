# Local acceptance follow-up — history, review conflicts and gateway

Date: 2026-11-29 (Asia/Ho_Chi_Minh). Source: `884e84712700c504f4d255c31898d60a41ccb032`
plus the existing expansion working tree and this follow-up. This continues the
authorized **local-only** work after [Experiment 018](018-creator-analytics-and-local-release.md).
No commit, push, hosted CI, shared deployment or real-user pilot was performed.

## Closed acceptance gaps

- The history API case seeds playback progress for both synthetic accounts
  within the same test. Each authenticated request returns exactly that account's
  media and saved position. Running the case alone passes, so it no longer relies
  on the preceding history test's setup. Broader History UI presentation,
  ordering and unavailable-title acceptance remain unchecked.
- The existing creator browser flow now keeps one reviewer tab at the original
  submission while another reviewer rejects it. The creator edits the title and
  resubmits. Approval from the stale tab receives a real API **409** with the old
  `expectedVersion`; the UI automatically fetches the higher version, shows the
  revised title and conflict message, then sends the current version for a
  successful approval. Publication and guest HLS playback still pass, along with
  the flow's existing creator statistics, notification and audio checks. Review
  responses are not mocked.
- The stale Stage B load gateway was recreated with its missing read-only policy
  mount. The original Compose project and both overlay paths were confirmed from
  container labels. Its old env file was absent, so interpolation values were
  recovered in memory from the same project's live services. The rendered gateway
  image, loopback port, network and restart policy were matched before replacement;
  no claim is made that the entire historical service configuration was restored.
  All 14 other project containers retained their IDs and start times.

## Verification record

| Check | Fresh result and scope |
| --- | --- |
| Isolated two-account history case | **1 passed**, 7 other cases intentionally filtered out |
| Library and review HTTP integration files | **15 passed** across two files, isolated PostgreSQL fixtures |
| Focused real-stack creator/stale-review browser flow | **1 passed**, Chromium, 44.5 seconds including runner overhead |
| API/dependency build | **7 forced build tasks passed**; no web production build rerun |
| Workspace lint and typecheck | `pnpm check` and all **17 forced typecheck tasks passed** |
| Compose, NGINX and repository acceptance structure | **19 passed** |
| Gateway runtime | `nginx -t` passed before/after; health/readiness **200**; both API upstreams ready |
| Preservation | All **14** other Stage B project container IDs/start times unchanged; demo processes and admin credentials retained |
| Scoped security/diff review | No debug logging/private-key/token-pattern findings in the edited test files; `git diff --check` passed |

The browser run reused the already running demo at web `http://127.0.0.1:13001`
and API `http://127.0.0.1:13000`, restoring its current test credentials in memory
through a temporary Playwright reuse configuration. That configuration was removed
after the run; the normal committed Playwright configuration remains unchanged
by this follow-up. A first browser attempt required narrowing an alert locator
to the main region to exclude Next's route announcer. The successful rerun uses
that corrected locator. Final lint/types were rerun after formatting the history
assertion and removing the temporary configuration.

Commands for the retained checks:

```bash
pnpm --filter @streamflow/api exec vitest run test/library.integration.test.ts \
  --maxWorkers=1 --testNamePattern 'does not expose'
pnpm --filter @streamflow/api exec vitest run test/library.integration.test.ts \
  test/reviews.integration.test.ts --maxWorkers=1
pnpm exec turbo build --filter=@streamflow/api --force
pnpm check
pnpm typecheck --force
node --test infra/compose/compose-stage-b.test.mjs infra/nginx/nginx.test.mjs \
  scripts/acceptance.test.mjs
```

For a clean, separately managed demo test cycle, the updated browser case is
selected with:

```bash
pnpm --filter @streamflow/web exec playwright test demo.e2e.ts \
  --grep 'a creator previews a private upload' --workers=1
```

The normal browser configuration starts its own demo and must not compete with an
already running instance. This invocation describes how to repeat the retained
case; the recorded run used the temporary reuse configuration described above.

[Gateway repair evidence](artifacts/019-local-follow-up/gateway-repair-2026-11-29.json)
and [final lint/typecheck output](artifacts/019-local-follow-up/quality-checks-2026-11-29.log)
record the environment and checks without credentials.

## Limits and remaining work

The aggregate workspace tests and full browser suite from Experiment 018 were not
rerun; their counts remain historical, and these targeted checks must not be added
to them as new unique coverage. Coverage percentages were not measured. No
production application source was changed in this follow-up.

The repaired gateway remains the **load-test** gateway on
`http://127.0.0.1:18080`, with edge admission intentionally bypassed; no new
capacity, public rate-limit or release-image acceptance is claimed. No migrations
or backing-service replacements were performed. Unchecked product checklist
items, live-provider smoke, real recommendation cohorts, hosted CI and shared
deployment acceptance retain their prior status.
