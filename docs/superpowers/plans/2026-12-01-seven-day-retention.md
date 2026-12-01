# Seven-day Retention Measurement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a local, privacy-preserving D+7 retention measurement for recommendation cohorts and any authenticated real playback.

**Architecture:** Signed recommendation impressions carry a period version and a domain-separated HMAC retention key. The API records one exposure per key/period, records a real playback confirmation through a new authenticated endpoint, and settles mature exposure rows into aggregate daily control/treatment counters. The admin endpoint returns only aggregate cohort rows; the browser sends the playback confirmation once from the existing `onPlaying` path.

**Tech Stack:** TypeScript, NestJS/Fastify, PostgreSQL, Drizzle SQL migrations, Zod contracts, React, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-seven-day-retention-design.md`

## Global Constraints

- Retention is broad user return: any authenticated actual playback on the exact UTC calendar date seven days after the first visible authenticated recommendation impression.
- Never use session creation, `playback.started`, request counts, selection, or client timestamps as the return signal.
- Persist no raw user ID, email, IP, media ID, or session ID in retention projection tables or aggregate responses.
- Derive the retention key server-side with a separate HMAC domain and freeze it under `RECOMMENDATIONS_EXPERIMENT_VERSION` (default `local-v1`).
- Exposure and return are idempotent under retries, duplicate callbacks, multiple sessions, and concurrent requests.
- Immature cohorts are excluded from denominator/rate until the full D+7 UTC day closes; `d7Rate` is `null` for immature or zero-denominator cohorts.
- No historical backfill; existing discovery conversion metrics remain unchanged.
- Local tests use synthetic UTC timestamps and isolated PostgreSQL; do not wait seven days or modify existing Stage B services.
- Commit each logical change with a Conventional Commit and push it after verification; never add AI attribution trailers.

---

### Task 1: Contracts, period configuration, token context, and retention repository

**Files:**
- Modify: `shared/contracts/src/discovery.ts`
- Modify: `backend/packages/config/src/index.ts` and its tests
- Modify: `backend/apps/api/src/discovery/discovery-token.ts`
- Modify: `backend/packages/database/src/schema.ts`
- Create: `backend/packages/database/drizzle/0015_recommendation_retention.sql`
- Modify: `backend/packages/database/drizzle/meta/_journal.json`
- Modify: `backend/packages/database/src/discovery-repository.ts` or create `retention-repository.ts`
- Modify: `backend/packages/database/src/index.ts`
- Create/modify: `backend/packages/database/test/retention.integration.test.ts`
- Create/modify: `backend/packages/database/test/retention-migration.integration.test.ts`

**Interfaces:**
- Add `RecommendationRetentionMetricsResponseSchema` with `asOf`, 30-day `windowStart/windowEnd`, `experimentVersion`, and aggregate `cohorts` containing `exposureDay`, `experiment`, `eligibleExposures`, `d7Returns`, `d7Rate`, and `matured`.
- Add token context fields `experimentVersion` and `retentionKey` only for recommendation control/treatment tokens. Preserve existing token validation and account ownership checks.
- Add `recordRecommendationExposure(client, input)`; input contains only signed context (`retentionKey`, `experimentVersion`, `experiment`) and server observation time.
- Add `recordPlaybackReturn(client, input)`; input contains server-derived retention key and an injected observation time for tests. It marks only exposures exactly seven UTC dates old and never accepts an account ID or client timestamp.
- Add `getRecommendationRetentionMetrics(handle, options?)` to settle mature rows and return aggregate-only cohorts.

- [ ] Write failing contract/config/token tests for response shape, version default/validation, recommendation token round-trip, and absence of retention context on ordinary trending tokens.
- [ ] Run the focused contract/config/token tests and confirm they fail for the missing behavior.
- [ ] Write failing database tests for exact UTC D+7, D+6/D+8 exclusion, future exposure, immature cohorts, duplicate exposure, duplicate/concurrent return, control/treatment separation, zero denominator, and no raw identity columns.
- [ ] Write failing migration upgrade test from the `0014` journal that preserves old discovery rows, does not backfill retention, and succeeds on repeated migration.
- [ ] Add the additive `0015` schema: pseudonymous exposure membership with `(experiment_version, retention_key)` uniqueness, return/settled timestamps, aggregate daily counters keyed by period/day/variant, checks/indexes, and no user/media/session foreign keys.
- [ ] Implement HMAC retention-key derivation, token claims, UTC date helpers, idempotent exposure insertion, exact-day return marking, mature settlement, and aggregate query.
- [ ] Run focused database, contract, config, typecheck and migration tests until green; keep existing retention rows across repeated settlement.
- [ ] Review the diff for privacy leaks and response fields; commit `feat: add privacy-preserving retention projection` and push it.

### Task 2: API exposure, playing confirmation, and admin metrics

**Files:**
- Modify: `backend/apps/api/src/discovery/discovery.service.ts`
- Modify: `backend/apps/api/src/discovery/discovery.controller.ts`
- Modify: `backend/apps/api/src/playback/playback.controller.ts`
- Modify: `backend/apps/api/src/playback/playback.service.ts`
- Modify: `backend/apps/api/src/swagger/schemas.ts`
- Modify: `backend/apps/api/test/recommendations.integration.test.ts`
- Modify: `backend/apps/api/test/playback.integration.test.ts`
- Create/modify: `backend/apps/api/test/retention.integration.test.ts`

**Interfaces:**
- `recordInteraction` passes only verified recommendation token context to the exposure repository; non-recommendation impressions do nothing.
- Add `POST /v1/playback/sessions/:id/playing`, authenticated, with an empty strict body and `{ recorded: boolean }` response. Verify the current user owns the session and the media is currently public/playable before recording the return.
- Add `GET /v1/admin/discovery/recommendations/retention`, admin-only, with strict empty query and the shared aggregate response.

- [ ] Write failing API tests for exposure through a signed recommendation impression, non-recommendation no-op, unauthenticated/foreign-session rejection, repeated playing idempotency, and admin response.
- [ ] Write failing API tests for guest `401`, regular user `403`, admin `200`, and rejection of query overrides (`userId`, `experiment`, `from`, `to`, `days`).
- [ ] Implement exposure forwarding, `playing` ownership/playability validation, and admin service/controller wiring without exposing retention keys.
- [ ] Run focused API integration tests and confirm response JSON contains no account/session/media identifiers.
- [ ] Run API typecheck and lint; commit `feat: expose retention metrics and playback confirmation` and push it.

### Task 3: Browser playback confirmation and local evidence

**Files:**
- Create: `frontend/apps/web/src/lib/playback-activity.ts`
- Create: `frontend/apps/web/src/lib/playback-activity.test.ts`
- Modify: `frontend/apps/web/src/lib/discovery-api.ts` or create `playback-api.ts`
- Modify: `frontend/apps/web/src/lib/playback-context.tsx`
- Modify: `frontend/apps/web/src/components/player-shell.tsx` only if the context API requires it
- Modify: `docs/runbooks/homepage-recommendations.md`
- Create: `docs/experiments/022-seven-day-retention-local.md`
- Modify: `docs/acceptance/website-feature-checklist.md`

**Interfaces:**
- A `PlaybackActivityTracker` starts with request ID, access token, and session state; it sends the empty-body `playing` request once per active playback request and ignores guest/sessionless playback.
- Existing discovery attribution continues to use its separate tracker; generic playback confirmation must run for every authenticated media playback.

- [ ] Write failing tracker tests for one request per playback, guest/sessionless no-op, stale request/session rejection, pause/replay duplicate suppression, and transport failure not interrupting playback.
- [ ] Run the focused tracker test and confirm it fails before implementation.
- [ ] Add the API client call and wire tracker lifecycle to `PlaybackProvider` and the existing `onPlaying` callback.
- [ ] Run focused frontend tests, then existing frontend unit tests.
- [ ] Update runbook/checklist/evidence to label local synthetic D+7 semantics as validated but real-user retention as unmeasured.
- [ ] Run `pnpm check`, workspace typecheck, focused backend/frontend tests, repository acceptance tests, and `git diff --check`.
- [ ] Commit `feat: record authenticated playback activity for retention` and push it.

### Task 4: Whole-change verification and final review

**Files:**
- No planned source changes; only fixes from review if required.

- [ ] Run the complete relevant database, API, contracts, and web test suites plus build/typecheck/lint.
- [ ] Confirm all migration journal entries and generated package exports are included.
- [ ] Request a final code review over the full branch diff; address critical/important findings before completion.
- [ ] Verify `git status --short --branch` is clean and upstream contains every commit.
- [ ] Report local semantics, exact commands/results, privacy limits, and that no real-user seven-day baseline was measured.
