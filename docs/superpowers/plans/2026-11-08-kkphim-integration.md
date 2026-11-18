# KKPhim Integration Implementation Plan

**Goal:** Make KKPhim movies discoverable, searchable, and playable from StreamFlow.

**Architecture:** A public NestJS adapter normalizes and caches provider data. Separate shared DTOs keep provider slugs and episode URLs outside the UUID-based local media domain. Next.js pages consume the adapter.

**Tech Stack:** Existing TypeScript, NestJS, Next.js, Zod, hls.js, Vitest.

**Spec:** `docs/superpowers/specs/2026-11-08-kkphim-integration-design.md`

## Constraints

No new dependencies, database migration, publication, or unrelated changes. Preserve `.task2-report.md` and `.task3-report.md`. Use existing styles and API base configuration. Live upstream verification is currently blocked by approval infrastructure.

## Review focus

Relative posters must resolve against the image CDN. Nested search pagination must not create endless or missing pages. Malformed responses must not become successful cached empty catalogs. Changing episodes must stop the previous source. External identifiers must never be submitted to local library/session endpoints.

## Tasks

- [x] Add separate movie/page/detail/server/episode contracts, with tests rejecting unsafe URLs and invalid pagination while accepting provider identifiers.
- [x] Implement backend adapter, public routes, configuration and cache; test latest/search/details normalization, validation and failures.
- [x] Implement frontend API wrapper, catalog/search, poster cards, details and episode player; expose via navigation and home.
- [x] Document configuration and endpoints; run contracts, frontend and backend verification, and production builds where possible.
- [x] Independently review the complete diff, resolve material findings, and report evidence and remaining environment limitations.

## Execution record

- Investigation confirmed there were no existing KKPhim references or provider adapter. Local media contracts require UUIDs and local artwork is generated.
- Implementation is split across backend and frontend workers with shared contracts and final integration owned by the primary agent.
- Contracts: 62 tests pass; package build succeeds. A malformed URL regression was reproduced and fixed so `safeParse` returns a validation failure rather than throwing.
- The web preview server cannot bind `127.0.0.1:3111` in this sandbox (`listen EPERM`). Browser playback verification remains an environment limitation.
- Verification: `pnpm check`, `pnpm typecheck`, and `pnpm build` passed across the workspace. The Next.js build includes `/kkphim` and `/kkphim/[slug]`.
- Relevant suites passed: contracts 62, config 22, web 83, and API source plus KKPhim HTTP integration 54 (221 tests total). The API was rebuilt and typechecked after the final review fix. `git diff --check` and the acceptance script passed.
- Full `pnpm test` was attempted. PostgreSQL startup is blocked by `spawnSync initdb EPERM`, affecting `backend/packages/database/test/database.integration.test.ts` (Database package integration tests) and `backend/packages/database/test/metadata-repository.test.ts` (media classification repository); Turbo then stops dependent suites. This is not a full-suite pass.
- Independent review found one material issue: blank episode placeholders on upcoming movies rejected the entire detail response. Reproduced the failure, removed blank placeholders and entirely empty unnamed servers, and retained validation of malformed playable episodes. Regression tests now pass; no other material review findings.
- Runtime verification found the API launcher was pointing at stale `dist/src/main.js` while `tsconfig.build.json` emits `dist/main.js`; this was the cause of the reported 503 because the running process did not include the KKPhim module. The package scripts and Docker entrypoint now use `dist/main.js`, with a regression test covering all runtime references. The frontend API base also trims trailing slashes to avoid `//v1/...` routes.
- Live KKPhim payloads, CDN availability, and browser playback remain unverified. No provider fixtures are shipped as product data, and no publish or commit was performed.
