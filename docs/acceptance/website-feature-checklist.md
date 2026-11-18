# StreamFlow Website Acceptance Checklist

Use this checklist against a clean local stack with legal seeded media. Record the date, commit, browser and API base URL for each run.

## Guest

- [ ] Home loads featured, film, audio and recently added content.
- [ ] Search supports URL-backed query, media type, classification, sort and duration/date filters.
- [ ] Media detail opens and shows metadata, related titles and playback actions.
- [ ] HLS video/audio player shows buffering and recoverable error states; playback speed and quality controls are labelled.
- [ ] Library, playlists, profile and Studio show sign-in guidance without exposing private data.

## Authenticated user

- [ ] Register/login creates a session and refreshes it through the HttpOnly cookie.
- [ ] Favorite and unfavorite media is reflected in Library.
- [ ] Continue watching resumes from the saved position.
- [ ] History lists the user's ready media ordered by latest playback update.
- [ ] User can create, rename, open, add, remove and reorder playlists.
- [ ] A stale playlist version returns a conflict message and refreshes the detail view.
- [ ] Direct URLs cannot read another user's playlist or history.
- [ ] Profile shows email, role, member date and sign-out.

## Administrator

- [ ] Studio lists media and transcode states, offers retry for failed processing, and links to uploads and the review queue.
- [ ] Reviewers preview the submitted version, approve or reject with a reason, and retry failed publication.
- [ ] An approval publishes only the verified HLS derivatives. A stale decision returns 409 and loads the current version.
- [ ] A regular user cannot access the review queue or approve a submission through the API.

## Creator uploads

- [ ] A signed-in creator sees the file size limits and uploads an MP4 and audio directly to the private bucket.
- [ ] Interrupted verification retries the same upload. Corrupt media shows a processing error and can be explicitly retried.
- [ ] The owner can play the private preview, see the rejection reason, edit allowed fields, and resubmit.
- [ ] Another account gets 404 for the submission and cannot issue a preview. Pending, rejected, and deleted titles stay hidden in public and library views.

## Release checks

- [ ] Upload URLs and signed media URLs for private preview expire. Preview tokens are scoped to the media version and recorded derivative paths.
- [ ] The private bucket denies anonymous reads. Public manifests use the approved asset URL without object-store credentials.
- [ ] Removing a title hides it immediately in the application. Cleanup removes published keys and purges configured CDN caches.
- [ ] Upload validation rejects unsupported MIME, oversized files and forged completion.
- [ ] Redis degradation, worker retry/idempotency and database readiness behavior are documented.
- [ ] `pnpm check`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `node --test scripts/acceptance.test.mjs` and `pnpm --filter @streamflow/web test:e2e` have recorded results.
- [ ] A live KKPhim smoke records the upstream slug, episode, HLS playback and embed fallback separately from the CI fixtures.

Deferred until after MVP: recommendations, social/chat, notifications, payment/subscription, live streaming, DRM, native mobile, multi-region and offline/PWA.
