# Clean-checkout CI repair and related-title acceptance

Date: **2026-11-30**, Asia/Ho_Chi_Minh. Application source:
`32ff29b315f4ced88009e70998862adca7066378`. Local verification used Node.js
`26.8.1`, pnpm `10.33.2` and Chromium through Chrome DevTools; hosted CI uses
Node.js 22. Web: `http://127.0.0.1:13001`; API: `http://127.0.0.1:13000`.
Accounts and uploaded media are the existing synthetic demo fixtures.
The project owner confirmed **local-only completion** for this follow-up;
deployment and real-user checks remain deferred.

## CI failure and repair

[Run 46269059650](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46269059650)
failed for `58e49a4` with `TS2307` in `e2e/trending.e2e.ts`. The personalized
recommendation test imported a database build file by relative path, but the web
package did not declare that dependency. Turbo could therefore start web
typechecking before database output existed. Previously built local artifacts
masked the missing dependency.

A fresh `git archive` of `58e49a4`, followed by a frozen-lockfile installation and
`pnpm exec turbo typecheck --filter=@streamflow/web --force`, reproduced the exact
error with exit code 2. Its task graph contained only the contracts build and web
typecheck. No database was started for this reproduction.

The web package now declares `@streamflow/database` as a workspace development
dependency, and the test lazily imports its public package export. The lockfile
adds only that workspace link. The same isolated checkout with these three file
changes passed all three tasks, including the database build before web
typecheck. The database import remains inside the opt-in browser test.

## Local verification

| Check | Result |
| --- | --- |
| Frozen-lockfile install after the dependency change | Passed |
| Isolated web typecheck, before / after | Exit 2 with TS2307 / **3 successful tasks** |
| `pnpm typecheck --force` | **17 successful tasks** |
| `pnpm --filter @streamflow/web test --maxWorkers=3` | **151 passed**, 36 files |
| `pnpm build --force`, with the demo stopped | **11 successful tasks** |
| `pnpm check` and `git diff --check` | Passed |
| Repository acceptance and layout scripts | **19 passed** |
| Enabled-pilot browser cases, `trending.e2e.ts --grep real-stack --workers=1` | **2 passed**, 32.3 seconds |

The browser command used `RECOMMENDATIONS_ENABLED=true` and
`RECOMMENDATIONS_ROLLOUT_PERCENT=100` only for synthetic local acceptance. It
exercised fallback telemetry and distinct personalized feeds, including the
repaired database import. An initial production build overlapped the demo's
development server and failed while both wrote `.next`; the recorded passing
build ran separately after the browser server exited. No build failure was
suppressed or reclassified as a pass.

## Hosted verification

[CI run 46427193092](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46427193092)
completed successfully for the application source `32ff29b` with **zero
annotations**. Every workflow step passed, including workspace unit/integration
tests, gateway admission, Kafka interruption/relay recovery, browser acceptance,
recommendation telemetry, isolated storage/recovery and the clean API/worker image.
The default browser suite reported **37 passed, 3 skipped**; the separately
enabled recommendation selection reported **2 passed**. One recommendation case
overlaps the default suite, so those runs are not 39 unique cases. Live KKPhim
provider cases were not rerun in this follow-up.

This hosted result applies to `32ff29b`; the documentation and screenshots
recording it are committed afterward. It verifies the application on a clean
runner, not a target deployment or a production capacity/SLO claim.

## Manual related-title acceptance

Guest checks used the real local catalog and generated published video/audio,
without intercepting API responses or changing catalog records.

- Desktop **1440 × 1000**: the seven related cards matched
  `/v1/media?limit=8` in order after excluding the current title. Artwork,
  truncated long titles, media kind, duration and classification labels remained
  readable. The rail scrolled horizontally without widening the page. Keyboard
  Tab revealed the play controls, and Enter started the selected video's real
  playback; the media clock advanced with no media error.
- Mobile emulation **390 × 844**, touch enabled: both audio and video detail
  pages excluded the current title and had no horizontal page overflow. The
  seven-card rail scrolled independently, its controls were visible with 44 px
  play targets, and View all was hidden at this breakpoint. Opening a card
  reached its correct media UUID. Playing the audio card advanced the shared
  media element with no media error.
- Desktop Open reached the selected title's detail page, and View all completed
  navigation to `/search`. Playback was stopped after each check.

This is collection discovery, not a claim of similarity-based ranking. The
screenshots and measured values are retained in
[desktop](artifacts/021-ci-and-related-ui/related-desktop.webp),
[mobile](artifacts/021-ci-and-related-ui/related-mobile.webp) and
[verification evidence](artifacts/021-ci-and-related-ui/verification-2026-11-30.json).
Mobile evidence is Chromium emulation, not a physical-device/browser matrix.

## Scope and remaining dependencies

Only demo services were started for browser verification. Their application
processes were stopped and `make demo-down` removed the demo containers/network
while retaining named volumes. All ten existing Stage B container IDs and start
times remained unchanged.

Read-only discovery found only the local Docker context, no configured
Kubernetes context or application deployment host, and no configured release
environment/file/project. The workflow verifies code and builds a local image;
it does not publish or deploy. A target environment and access details are still
needed for the [release procedure](../runbooks/expansion-release.md#future-target-and-access-dependencies).

Target deployment, configured CDN purge, representative capacity/Kubernetes
exercises, production-sized backup/restore and observed RPO/RTO, real-user
recommendation cohorts and seven-day return measurements remain open. No new
capacity experiment or real-user pilot ran here; the historical measured ceiling
remains 1,000 simulated HTTP viewers for sixty minutes on 2026-11-19.
