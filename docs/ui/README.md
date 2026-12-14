# StreamFlow cinematic interface

The Next.js application uses the existing [cinematic design](https://www.figma.com/design/YbnUavBVpUGccOZLaTqGqU). The desktop header exposes discovery, KKPhim, Audio, Library and search. On small screens the fixed bottom bar holds discovery, search and Library. The account menu also links to KKPhim, Audio, profile, uploads and Studio according to the current role.

## Browsing and playback

- Home features published local media, provider movies, continue watching and Audio. When the local feature is missing, a provider feature opens provider details. Local sections can still render while KKPhim loads.
- Switching search sources carries the query and clears filters and pagination specific to the previous source. Local search retains type, classification, sort, duration and date filters when the query changes.
- Library views use URLs for saved titles, history and playlists. Private sections refresh when the account changes. The playlist picker supports loading, empty, failure, retry and confirmation states. Playlist previews use a glyph and the actual count because the summary has no cover field.
- Audio uses catalog tracks and decorative waveforms. Local video uses public thumbnails with a bounded cache keyed by origin and media ID. Missing or failed artwork falls back to a decorative cover.
- Local playback keeps the same media element when minimized, navigating or expanding. The queue and media controls use existing playback, HLS and progress APIs. Native controls remain available during initialization. KKPhim keeps its own episode, server, resume and sandboxed embed handling.
- The sign-in dialog initially focuses email and returns focus to the account trigger when dismissed from that menu. Fixed navigation and the mini-player reserve space below page content, including the bottom safe area.

## Visual foundations

The interface uses Inter from `frontend/apps/web/public/fonts/` with its SIL Open Font License, Lucide icons, visible keyboard focus and reduced-motion styles. The base, surface and raised backgrounds use `#0b0b0b`, `#141414` and `#202020`. The primary accent is `#d9202e`. Text uses `#fafafa`, `#b5b5b5` and `#949494`.

## Browser verification on 2026-12-14

| Check | Result |
| --- | --- |
| Vitest | 206 tests passed across 49 files |
| TypeScript and production build | Both passed |
| Biome | 76 changed source, test and CSS files passed |
| Chromium Playwright | All 51 browser tests passed with two workers and no skips |
| Layout | 21 states at each of 320, 390, 768, 1024 and 1440 px. No document overflow in the final 105 captures |
| Keyboard | Sign-in centering, field order, password visibility, required-field validation, Escape and focus restoration passed at 320, 390 and 1440 px |
| Mobile navigation | At 320 and 390 px, the last audio action remained reachable and the footer cleared the fixed controls with and without the mini-player |
| Touch emulation | At 390 px, cleared search, switched from audio to queued video, minimized, signed in, created a playlist, retried a failed request, added a title and followed its link |
| Accessibility scan | axe-core reported no violations for the selected WCAG A and AA tags across the 21 states at 390 and 1440 px |

The production web build used a private loopback API, PostgreSQL, Redis and the real media worker. Synthetic accounts and generated audio and video exercised authentication, history, playlists, HLS, creator uploads, review, publication and recommendation metrics. Moto emulated S3. Local KKPhim fixtures supplied metadata, artwork, two servers, episode choices and an embed. Playback used local generated media. Some discovery and error cases used intercepted HTTP responses. The run used temporary port substitutions and a Playwright configuration pointing at those services. It did not exercise staging, external KKPhim, physical devices or assistive technology.

## Running the checks

Use the repository's locked dependencies. Set the browser-accessible `NEXT_PUBLIC_API_BASE_URL` before building. Run the unit suite without a server API override.

~~~bash
pnpm --filter @streamflow/web test
pnpm --filter @streamflow/web typecheck
pnpm --filter @streamflow/web build
~~~

The standard Playwright configuration starts an isolated demo with `make demo`. Run the following command only where that demo can start. The KKPhim cases require an explicit provider opt-in and the personalized recommendation case requires the demo pilot at full rollout. Keep provider access local for fixture-only runs.

~~~bash
pnpm --filter @streamflow/web test:e2e --workers=2
~~~

## Earlier references

The [desktop preview](streamflow-desktop.png) and [mobile preview](streamflow-mobile.png) predate the cinematic interface. See [infinite loading details](infinite-scroll.md) for the existing pagination architecture.
