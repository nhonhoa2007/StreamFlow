# Remaining website acceptance and History fixes

Date: **2026-11-29**, Asia/Ho_Chi_Minh. Source: `6b87e9664c47ad2900a811075c8165d5a43a0d2a`
plus this working tree. Chromium through Playwright `1.65.0`, web
`http://127.0.0.1:13001`, API `http://127.0.0.1:13000`. This continues the
local scope from [Experiment 019](019-local-acceptance-follow-up.md). Accounts
are synthetic; local playback uses generated media. External KKPhim checks are
recorded separately below.

## History defects and regression evidence

The history query filtered only the legacy `media.status = READY`. The rest of
the application uses canonical processing, moderation, publication and deletion
state. History now uses the same `publicMediaPredicate()` as Continue Watching.
Six independently seeded API cases exclude deleted, failed-processing,
pending-review, rejected, unpublished and removed media even if legacy status
still reads `READY`. Separate cases verify two-title recency ordering and
two-account isolation without relying on earlier test setup. This does not claim
the ordinary delete workflow leaked titles: that workflow already changes legacy
status as well.

Before the query fix, all **six** new lifecycle regressions failed because hidden
titles were returned. After rebuilding the database package, all **nine** History
cases passed in isolation; the full library file passed **14/14** in the workspace
run.

`LibrarySurface` also accepted a late History completion after changing accounts.
The auth layer already rejects responses from obsolete session generations, but
the component could still replace the new account's successful history with the
old request's empty/error result. The component now associates results with their
account, hides results belonging to another account and ignores effects that have
been cleaned up. Old errors are cleared too.

A browser regression uses `route.fetch()` to obtain an actual old-account API
response, delays its delivery, signs into another account and releases the old
response after the new history has loaded. The original component failed: the
new account's audio title disappeared. The fixed component passes. A second case
verifies that previous history stays hidden while the next account's real response
is pending. No history/auth response body is fabricated. Raw disclosure of the
first account's data was **not** demonstrated.

## Product browser acceptance

The new `website-acceptance.e2e.ts` covers ten cases:

- Home presents featured, Films, Audio and Recently added content.
- Search restores query/type/classification/sort/duration/date filters from its
  URL and checks exclusion/restoration, using the generated catalog.
- Signed-out Library, playlists, profile, Studio and uploads show guidance and
  issue no private reads.
- Profile agrees with the real account API for email, role and membership date;
  logout remains effective after reloading.
- Studio inventory and transcode state agree with API records, including older
  retained fixtures without jobs; links open the review queue and My uploads.
- Video and audio players show buffering, report an injected manifest network
  failure, retry real HLS and apply labelled playback-speed/quality controls.
- History orders two real saved positions by their latest update and refreshes
  that order, plus the two account-switch timing regressions above.

The existing invalid-upload browser flow additionally retries failed processing
from Studio itself and verifies a successful requeue response for the same
verified private-source run. The intentionally corrupt source fails again and
remains unplayable. Existing review-conflict, publication, analytics and
notification browser checks continue to pass.

Initial browser attempts exposed test assumptions: duplicate retained sample
titles, samples without transcode jobs, duplicate Play buttons and an incorrect
expectation that retry creates a different run ID. Selectors now use unique
sample IDs/slugs or the intended control; transcode assertions follow real API
state, and retry correctly expects reuse of its existing run. Final results below
are from the corrected tests.

## Personalized recommendation acceptance

The enabled-pilot case uses two synthetic accounts and four short generated MP3s
uploaded, processed, approved and published through real APIs. Unique classification
labels are set only on those test-owned IDs in the fixed loopback demo database
to make the two preference profiles distinct. Account A favorites a seed; account
B saves positive playback progress for its seed.

Real recommendation responses return the corresponding different candidate for
each account. The browser verifies private/no-store responses, the For you label,
actual HLS playback and signed conversion, logout/account replacement, and removal
of account B's candidate followed by an honest recent/no-matches fallback. HTTP
responses, review decisions, playback assets and user signals are not mocked.
Cleanup requests removal for all test-created titles, attempting every ID even
if one request fails; the test does not certify completion of storage cleanup.

This closes the personalized real-stack browser gap identified in
[Experiment 016](016-browser-acceptance-follow-up.md). It does not create a real-user
comparison cohort, establish conversion improvement or measure seven-day retention.

## Live KKPhim smoke

Both opt-in live cases passed using upstream slug
`ke-hoach-cua-quy-du-phan-2`, title **Kế Hoạch Của Quỷ Dữ (Phần 2)** and initial
episode **Tập 01**, slug `tap-01`. The observed servers were **Vietsub** and
**Thuyết Minh**.

One case verifies saved movie/episode/position resume and isolation of a second
account. The other advances real HLS playback, switches episodes and servers,
checks replacement of the previous player, then injects a direct HLS failure and
advances the provider's embed fallback. The failure injection controls delivery
only. This is one title during one observation window; provider uptime and all
server/episode mappings remain outside the claim.

## Verification results

| Check | Result |
| --- | --- |
| Forced workspace unit/integration suite | **685 passed, 4 skipped**, 17 successful tasks |
| Three storage cases and one moderation/recovery case with isolated MinIO fixtures | **4 passed**, executing the four opt-in cases skipped above |
| Default full browser suite | **37 passed, 3 skipped**, 1.9 minutes |
| Enabled-pilot and live-provider browser selection | **4 passed**, 43.7 seconds; includes one fallback case already in the default suite |
| Forced production build | **11 successful tasks** |
| Forced workspace typecheck | **17 successful tasks** |
| Workspace Biome and whitespace checks | Passed |
| Repository acceptance and layout scripts | **19 passed** |
| Existing Stage B preservation | All **10** currently running container IDs and start times unchanged |

The 685 workspace cases plus four separately enabled storage/moderation cases
are **689** passing unit/integration cases. Browser runs overlap and must not be
added as 41 unique cases. Coverage percentages were not measured. Full container
build, Kafka interruption, rate-limit and capacity experiments were not rerun in
this iteration; their previous records remain historical.

Retained commands and environment summary are in
[verification evidence](artifacts/020-website-acceptance/verification-2026-11-29.json).
For the opt-in browser selection:

```bash
STREAMFLOW_KKPHIM_LIVE=1 RECOMMENDATIONS_ENABLED=true \
  RECOMMENDATIONS_ROLLOUT_PERCENT=100 \
  pnpm --filter @streamflow/web exec playwright test \
  trending.e2e.ts kkphim-live.e2e.ts \
  --grep 'real-stack|saves KKPhim movies|plays real KKPhim HLS' --workers=1
```

The normal Playwright configuration owns the demo application lifecycle. Demo
containers are stopped after verification and named volumes are retained. No
Stage B services, credentials or deployment configuration were replaced.

## Remaining external work

Hosted CI [run 46254226320](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46254226320)
already passed for committed revision `6b87e96` with zero annotations. The local
checks above ran against an uncommitted working tree. Any subsequent commit,
push or hosted verification must be matched to its own revision. Current
roadmap/runbook/checklist status records
the completed historical CI without changing earlier experiment scopes.

Target deployment acceptance, configured CDN purge, representative capacity,
Kubernetes/HPA/rolling updates, production-sized backups and observed RPO/RTO,
real-user cohorts and seven-day return measurements remain dependent on a target
environment or real traffic. No capacity ceiling is raised by these checks.
