# StreamFlow Website Acceptance Checklist

Use this checklist against a clean local stack with legal seeded media. Record the date, commit, browser and API base URL for each run.

Full local record: **2026-11-29**, acceptance changes subsequently committed as `dec18ee`,
Chromium, web `http://127.0.0.1:13001`, API `http://127.0.0.1:13000`.
Checked entries have recorded automated local evidence; unchecked entries retain
manual or external checks, not an indication that the feature is unimplemented.
See [Experiment 018](../experiments/018-creator-analytics-and-local-release.md),
the [local follow-up](../experiments/019-local-acceptance-follow-up.md),
the [remaining website acceptance](../experiments/020-website-acceptance-and-history.md)
and the [local/future release procedure](../runbooks/expansion-release.md).

Follow-up **2026-11-30**, application source `32ff29b`: clean-checkout CI dependency
repair, focused local verification and manual related-title checks at desktop
1440 × 1000 and mobile-emulated 390 × 844. Earlier checked entries retain their
own run scopes; the full local acceptance suite was not rerun for this follow-up.
See [Experiment 021](../experiments/021-ci-and-related-ui-follow-up.md).
Hosted [CI run 46427193092](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46427193092)
passed for `32ff29b` with zero annotations, including the full default browser
suite and separate recommendation telemetry checks.

## Guest

- [x] Home loads featured, film, audio and recently added content.
- [x] Discovery shows up to ten public playable titles as Trending now, labels empty/stale ranking as Recently published, and stays hidden when disabled or unavailable. Ranked/error UI uses browser fixtures; real-stack fallback and projection/API are checked separately.
- [x] Search supports URL-backed query, media type, classification, sort and duration/date filters.
- [x] Generated audio/video detail opens and playback actions start real local HLS playback. Related-title presentation, current-title exclusion, horizontal scrolling, Open/Play and desktop View all were checked manually against the real demo at desktop and mobile-emulated sizes on 2026-11-30.
- [x] HLS video/audio player shows buffering and recoverable error states; playback speed and quality controls are labelled and change the media element. Browser cases delay/abort one real manifest request, then retry real local HLS.
- [x] Library, playlists, profile and Studio show sign-in guidance without exposing private data.

## Authenticated user

- [x] Register/login creates a session and refreshes it through the HttpOnly cookie.
- [x] Favorite and unfavorite media is reflected in Library.
- [x] Continue watching resumes from the saved position.
- [x] A visible discovery rail records one impression; selection and actual playback are separate. Pause/resume and repeated callbacks do not duplicate playback attribution.
- [x] Actual authenticated playback sends one empty-body confirmation for the active playback session from the player's `onPlaying` event. Guest/sessionless playback and stale request/session callbacks are ignored; pausing and replaying does not send a duplicate. Focused frontend tracker and transport tests cover this behavior.
- [x] For you uses only the current account's bounded favorites/history. Cold accounts and control accounts retain a usable trending/recent rail; logout/account changes remove the previous account's recommendations. Fixture browser cases cover UI edge states; the opt-in real-stack case verifies distinct favorite/history-based feeds for two synthetic accounts, account replacement, real HLS attribution, removed-title exclusion and no-match fallback. Only classification labels for the test-owned uploads are controlled directly in the demo database.
- [x] History lists the user's public, ready media ordered by latest playback update. API cases exclude six unavailable lifecycle states independently of legacy status; real browser cases verify recency and prevent obsolete account responses from replacing the current account's history.
- [x] User can create, rename, open, add, remove and reorder playlists.
- [x] A stale playlist version returns a conflict message and refreshes the detail view.
- [x] Direct API requests cannot read another user's playlist or playback history. A dedicated two-account history case verifies that each account receives only its own saved positions.
- [x] Profile shows email, role, member date and sign-out.

## Administrator

- [x] Studio lists media and transcode states, offers retry for failed processing, and links to uploads and the review queue.
- [x] Reviewers preview the submitted version, approve or reject with a reason, and retry failed publication.
- [x] An approval publishes the verified HLS derivatives, and the API rejects a stale review decision with 409.
- [x] After a stale review conflict, the reviewer UI automatically reloads the current submission, displays its revised title and retries with the current version. Verified with two reviewer tabs against the real local API.
- [x] A regular user cannot access the review queue or approve a submission through the API.
- [x] Discovery metrics require ADMIN and report aggregate impressions, selections and playback starts for the seven UTC dates, without account/session identifiers.
- [x] Recommendation pilot metrics separate control/treatment requests, fallback rates and real playback conversions; the authenticated recommendation route has HTTP latency metrics.
- [x] Local retention projection tests use synthetic UTC timestamps to validate exact D+7 cohort semantics and aggregate-only results. They do not measure real-user retention.

## Creator uploads

- [x] A signed-in creator sees the file size limits and uploads an MP4 and audio directly to the private bucket.
- [x] Interrupted verification retries the same upload. Corrupt media shows a processing error and can be explicitly retried.
- [x] The owner can play the private preview, see the rejection reason, edit allowed fields, and resubmit.
- [x] Another account gets 404 for the submission and cannot issue a preview. Pending, rejected, and deleted titles stay hidden in public and library views.
- [x] Private notifications distinguish rejection, approval and committed publication, support read state and remain idempotent through retries.
- [x] Creator statistics show owned, nondeleted titles and signed-in playback-session starts for seven/thirty UTC dates, with collection/partial-window labels. API/table values agree, another account has no access, and logout/account changes clear the previous report. Nonzero counts are checked in database/consumer tests; the browser demo has no analytics consumer.

## Release checks

- [x] Upload URLs and signed media URLs for private preview expire. Preview tokens are scoped to the media version and recorded derivative paths.
- [x] The private bucket denies anonymous reads. Public manifests use the approved asset URL without object-store credentials.
- [x] Removing a title hides it immediately in the local application and cleanup removes published keys.
- [ ] A configured deployment CDN purges removed content. The local demo has no CDN.
- [x] Upload validation rejects unsupported MIME, oversized files and forged completion.
- [x] Redis degradation, worker retry/idempotency and database readiness behavior are documented.
- [x] `pnpm check`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `node --test scripts/acceptance.test.mjs` and `pnpm --filter @streamflow/web test:e2e` have recorded results.
- [x] A live KKPhim smoke records the upstream slug, episode, HLS playback and embed fallback separately from the CI fixtures. The 2026-11-29 run used `ke-hoach-cua-quy-du-phan-2`, initial episode `tap-01`, HLS on the Vietsub server, episode/server changes and an injected HLS failure followed by working embed playback.

The default browser run skips the two live-provider cases and the enabled-pilot personalization case. A separate opt-in run passed all three plus the existing fallback telemetry case; see [Experiment 020](../experiments/020-website-acceptance-and-history.md). Live-provider evidence covers one title at the time of the run, not provider uptime or every episode mapping.

Deferred until after MVP: social/chat, payment/subscription, live streaming, DRM, native mobile, multi-region and offline/PWA. Creator notifications and session-start statistics have local acceptance. Label-based recommendations are available as an opt-in pilot; local synthetic D+7 semantics are validated, while real-user comparison and a seven-day retention baseline remain unmeasured. [Hosted CI run 46254226320](https://github.com/nhonhoa2007/StreamFlow/actions/runs/46254226320) passed for `6b87e96` with zero annotations. That run predates the Experiment 020 follow-up; its local verification is recorded separately above. Target-environment acceptance remains separate from the checked local entries above. See [Experiment 022](../experiments/022-seven-day-retention-local.md) for the retention evidence and limits.
