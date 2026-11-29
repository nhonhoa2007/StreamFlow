# P2.2 — Creator notification verification

Date: 2026-11-26. Verification used local PostgreSQL fixtures and the synthetic browser demo. No production database was migrated.

## Behavior

- A successful review decision inserts an owner-scoped notification in the same database transaction. Approval says publication is being prepared; rejection snapshots the reviewer reason.
- The publication worker inserts a separate notice only when it commits the media as published. Failed or retried publication does not create a premature or duplicate published notice.
- A unique event key based on recipient, media, version and notification kind makes repeated writes idempotent.
- `GET /v1/me/notifications` returns only the authenticated user's notices. `PATCH /v1/me/notifications/:id/read` marks an owned notice read; another account receives 404.
- “My uploads” displays read/unread state and links notices to the matching submission. Rejection details remain visible only in the owner's list.

## Verification

- API review/notification integration: **7 passed**. Covered rejection reason privacy, read-state authorization, approval notice without a publication notice during failure/retry, successful publication finalization and duplicate-notice prevention.
- Web unit suite: **143 passed**.
- API and web TypeScript checks passed; targeted Biome checks passed.
- Creator browser flow: **1 passed**. It uploaded generated media, checked the rejection notice and read action, resubmitted, then checked approval and published notices after HLS publication.

## Deployment

Apply database migration `0013_minor_earthquake.sql` before replacing API/web instances. The migration is additive. For an application rollback, keep the notification enum/table; older binaries ignore them. No migration or feature rollout was applied to a shared deployment during this verification.
