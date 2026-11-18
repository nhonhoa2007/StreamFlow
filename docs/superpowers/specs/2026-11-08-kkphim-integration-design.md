# KKPhim integration

The current catalog reads only PostgreSQL records. Add a visible KKPhim movie catalog so users can discover current films, search by title, inspect real posters and descriptions, and select a server and episode to watch.

## Approach

Use a dedicated public NestJS provider adapter and separate movie DTOs. The web app accesses StreamFlow endpoints, while the backend normalizes KKPhim responses and caches successful results. Direct browser calls would couple the UI to upstream formats and CORS; importing the entire catalog would require new persistence and synchronization semantics. The adapter is the implementation choice for this request.

## Behavior and boundaries

- Add `/kkphim` and `/kkphim/[slug]`, a navigation link, and a home section visible independently of local catalog availability.
- Expose latest movies, search, and details via `/v1/kkphim`. Preserve provider pagination and server/episode grouping.
- Display upstream poster URLs and plain-text synopsis. Use HLS with native support where appropriate; expose the supplied embed player when HLS is unavailable or fails.
- Keep external identifiers separate from UUID-based favorites, playlists, playback sessions, and upload/transcode flows. No database import or migration is necessary.
- Validate queries and upstream responses, bound fetch time, sanitize URL protocols, cache successful normalized data, and render retryable errors instead of fixtures.
- Reuse existing dependencies and visual styles. Work in the current checkout; leave existing unrelated reports untouched.

## Verification

Test both KKPhim response shapes, pagination, image normalization, missing titles, unavailable/unsafe episode URLs, malformed upstream responses and timeouts. Test web fetching, rendering, and episode selection; run relevant existing suites, type checks and builds. A live upstream and browser playback check is distinct from fixture-based checks and must be reported accurately.

## Environment limitation

The initial live request could not resolve `phimapi.com` in the sandbox. Its escalation was not executed because automatic approval review failed with HTTP 403 due to the approval model pricing configuration. Continue implementation and local verification without bypassing that review.
