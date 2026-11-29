# StreamFlow Website Acceptance Checklist

Use this checklist against a clean local stack with legal seeded media. Record the date, commit, browser and API base URL for each run.

Latest local record: **2026-11-29**, `884e847` plus the expansion working tree,
Chromium, web `http://127.0.0.1:13001`, API `http://127.0.0.1:13000`.
Checked entries have recorded automated local evidence; unchecked entries retain
manual or external checks, not an indication that the feature is unimplemented.
See [Experiment 018](../experiments/018-creator-analytics-and-local-release.md),
the [local follow-up](../experiments/019-local-acceptance-follow-up.md)
and the [local/future release procedure](../runbooks/expansion-release.md).

## Guest

- [ ] Home loads featured, film, audio and recently added content.
- [x] Discovery shows up to ten public playable titles as Trending now, labels empty/stale ranking as Recently published, and stays hidden when disabled or unavailable. Ranked/error UI uses browser fixtures; real-stack fallback and projection/API are checked separately.
- [ ] Search supports URL-backed query, media type, classification, sort and duration/date filters.
- [x] Generated audio/video detail opens and playback actions start real local HLS playback. Review related-title presentation manually.
- [ ] HLS video/audio player shows buffering and recoverable error states; playback speed and quality controls are labelled.
- [ ] Library, playlists, profile and Studio show sign-in guidance without exposing private data.

## Authenticated user

- [x] Register/login creates a session and refreshes it through the HttpOnly cookie.
- [x] Favorite and unfavorite media is reflected in Library.
- [x] Continue watching resumes from the saved position.
- [x] A visible discovery rail records one impression; selection and actual playback are separate. Pause/resume and repeated callbacks do not duplicate playback attribution.
- [x] For you uses only the current account's bounded favorites/history. Cold accounts and control accounts retain a usable trending/recent rail; logout/account changes remove the previous account's recommendations. Personalized browser feeds use fixtures; database/API checks verify real ranking and privacy, while the local real-stack browser case verifies fallback and telemetry.
- [ ] History lists the user's ready media ordered by latest playback update.
- [x] User can create, rename, open, add, remove and reorder playlists.
- [x] A stale playlist version returns a conflict message and refreshes the detail view.
- [x] Direct API requests cannot read another user's playlist or playback history. A dedicated two-account history case verifies that each account receives only its own saved positions.
- [ ] Profile shows email, role, member date and sign-out.

## Administrator

- [ ] Studio lists media and transcode states, offers retry for failed processing, and links to uploads and the review queue.
- [x] Reviewers preview the submitted version, approve or reject with a reason, and retry failed publication.
- [x] An approval publishes the verified HLS derivatives, and the API rejects a stale review decision with 409.
- [x] After a stale review conflict, the reviewer UI automatically reloads the current submission, displays its revised title and retries with the current version. Verified with two reviewer tabs against the real local API.
- [x] A regular user cannot access the review queue or approve a submission through the API.
- [x] Discovery metrics require ADMIN and report aggregate impressions, selections and playback starts for the seven UTC dates, without account/session identifiers.
- [x] Recommendation pilot metrics separate control/treatment requests, fallback rates and real playback conversions; the authenticated recommendation route has HTTP latency metrics.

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
- [ ] A live KKPhim smoke records the upstream slug, episode, HLS playback and embed fallback separately from the CI fixtures.

The live-provider result from [2026-11-26](../experiments/016-browser-acceptance-follow-up.md) remains historical evidence; the two opt-in live cases are skipped in this local release run.

Deferred until after MVP: social/chat, payment/subscription, live streaming, DRM, native mobile, multi-region and offline/PWA. Creator notifications and session-start statistics have local acceptance. Label-based recommendations are available as an opt-in pilot; real-user comparison and seven-day retention remain unmeasured. Hosted CI and target-environment acceptance await a future release; they are separate from the checked local entries above.
