# Production-readiness subagents and source-only assessment

Date: 2026-12-08. Branch: `chore/production-readiness-agents`, based on `e903cf9`. This change creates analysis roles; it does not deploy or change application behavior.

## Agent setup

The user approved inherited Claude models at `xhigh` effort for three project-local roles, instead of the GPT-only spawn requirement in AGENTS.md for this task. The parent session model and global settings were not changed.

| Role | Definition | Primary scope |
| --- | --- | --- |
| Backend reliability | `.claude/agents/backend-reliability.md` | API, database/contracts, media worker, relay and consumer |
| Frontend acceptance | `.claude/agents/frontend-acceptance.md` | Web state, player and user/browser acceptance paths |
| Infrastructure recovery | `.claude/agents/infrastructure-recovery.md` | Infra, operational scripts, CI and recovery evidence |

Each definition declares `model: inherit`, `effort: xhigh` and the explicit tool allowlist `Read, Grep, Glob, LSP`. No model override was supplied to the successful built-in-worker dispatches. The definitions do not grant editing, shell, delegation or MCP tools, and do not enable memory, hooks or permission escalation.

`.claude/` remains ignored. Only the three named reviewed Markdown files are explicitly staged; no local settings or credentials are included. Existing uncommitted `scripts/backup-runtime.mjs` and `scripts/backup-runtime.test.mjs` changes remain unrelated and unstaged.

## Runtime discovery limitation

All three attempts to dispatch the newly created custom types returned `Agent type ... not found`; the running session listed only its built-in agent types. Therefore custom-type discovery and enforcement of these definitions' tool allowlists are **NOT VERIFIED** in this session. Static metadata checks are not a replacement for that runtime check.

To continue the approved source-only research without restarting the session, three fresh built-in `general-purpose` workers were launched with explicit role-file/task briefs, `effort: xhigh`, no model override and instructions prohibiting commands, writes, network/live operations and secret reads. This fallback was disclosed before launch. Their task boundaries are instructions, not proof that the custom tool allowlists were applied. A newly started project session must verify that the exact custom names are available before relying on their configured tool boundary.

All three specialists returned source-only reports. None reported edits, commands or live checks. LSP was unavailable because `typescript-language-server` was missing; source reads/searches, not language-server results, underpin the findings. The coordinator checked the consequential claims against the referenced source.

## Verification performed by the coordinator

- Initial missing-artifact run: 7 static config checks failed while the new agent paths were unavailable. This is not an application-behavior TDD result.
- `node --test scripts/subagents.test.mjs scripts/check-layout.test.mjs scripts/acceptance.test.mjs`: **26 passed, 0 failed, 0 skipped**.
- `pnpm check`: **477 files checked, no fixes applied**.
- `pnpm typecheck`: **exit 0; 17 successful Turbo tasks, including dependency builds, across 11 packages**. This is not a full application production build.
- `git diff --cached --check`: passed for the staged setup change.
- The new agent tests are manually invoked checks; this change does not add them to hosted CI.
- `pnpm test --concurrency=1 -- --maxWorkers=3`: **exit 0; 717 passed, 4 skipped across 11 package test summaries; 17/17 Turbo tasks successful**. Skips: the three real-storage integration cases in `backend/packages/storage/test/storage.integration.test.ts` and the real-storage moderation scenario in `backend/apps/api/test/media-moderation.e2e.test.ts`. No skipped case is counted as verified.
- Full production build, hosted CI, browser acceptance, current service health, load, Docker/systemd backup execution and cloud/remote checks: **NOT RUN** for this configuration/documentation change.

## Specialist source assessments

Priorities below order the next work, not production certification or measured incident frequency. Source-backed scenarios have not been reproduced in this pass. Every acceptance check in this section is **NOT RUN** and belongs to a separately bounded implementation or authorized drill.

### First implementation candidates: account and session correctness

| Priority / owner | Source-backed scenario | Acceptance for the next task |
| --- | --- | --- |
| P1 / frontend: playlist account isolation | `frontend/apps/web/src/components/playlist-list.tsx:10-20` and `playlist-detail.tsx:10-27` retain loaded state across access-token changes and accept unfenced async results. After A logs out and B logs in on the same route, A's playlist state can render while B's request is pending; a late A response can replace it. This is client-state disclosure, not an allegation that the API permits cross-account reads. | Bind rendered snapshots, reads and mutation callbacks to an account/generation. Delay B's response and deliver A's old response late: A's names, items and actions must never be shown to B. Preserve existing CRUD, refresh and reorder behavior. |
| P1 / backend: refresh rotation and reuse revocation | `backend/apps/api/src/auth/auth.service.ts:127-181` and `backend/packages/database/src/session-repository.ts:36-55` perform token consumption, account-wide revocation and replacement insertion separately. A winning rotation can consume the old token, a competing reuse request can revoke all currently stored sessions, and the winner can insert a new session afterward. That replacement escapes the reuse revocation. | A deterministic interleaving test must prove the replacement cannot survive reuse detection. Serialize the entire operation at the appropriate shared account/session boundary; replacement-insert failure must not leave a partially consumed rotation. Existing sequential rotation/replay tests are not a concurrency proof. |
| P1 / frontend: global player account ownership | `frontend/apps/web/src/lib/playback-context.tsx:45-89` retains player/session/request state without an account-change invalidation. `player-shell.tsx:108-132` keys its progress tracker by session ID, not owner. A persistent player can keep A's session after B signs in. The generation guard in `auth-fetch.ts:139-150` blocks old-token requests; a later tracker can instead pair B's token with A's session and fail ownership validation. No successful cross-account backend progress write is established. | Choose explicit stop-on-account-change or allocate a fresh session for the new owner. Test guest-to-login, A-to-B, minimized-player continuity and delayed start responses. Progress and discovery/playback attribution must never retain the wrong owner. |

Existing browser coverage includes playlist CRUD in `frontend/apps/web/e2e/demo.e2e.ts:187-249`, same-account player resume at `demo.e2e.ts:136-185`, and history account isolation at `website-acceptance.e2e.ts:414-491`. These do not establish playlist/global-player account-switch coverage. Backend auth coverage at `backend/apps/api/test/auth.integration.test.ts:113-187` exercises sequential rotation/replay; its concurrent registration test does not test this refresh interleaving.

### Next playback candidates

- **P1 / backend, policy-dependent — local-media progress across sessions.** `backend/packages/database/src/playback-repository.ts:75-135` checks a session's sequence and also compares that session-local counter with a shared `(user, media)` counter. After A reaches sequence 100, B's new sequence 1 cannot initially update shared progress. `frontend/apps/web/src/lib/progress-sync.ts:23-31` compensates by retrying above the returned counter, so this is not an unconditional resume failure. It still does not establish which session owns progress: an old A request with a later sequence can replace B's position. Select latest-session-wins or an explicit multi-device arbitration rule before implementation. Acceptance: A100 → B1, late A after B, duplicates/out-of-order responses and backward seek all follow that rule. `backend/apps/api/test/playback.integration.test.ts:160-257` principally checks sequence ordering within one session. KKPhim's existing backend active-session fence is a separate path, not an unimplemented copy of this task.
- **P2 / frontend — KKPhim latest-intent fencing.** `frontend/apps/web/src/components/kkphim-details.tsx:108-140` guards owner changes but not competing episode selections for the same owner; `:192-195` closes without invalidating an in-flight start. A delayed episode-2 response can replace a later episode-3 selection or reopen playback after Stop. Add an intent generation spanning play, close, owner and movie changes. Acceptance: deliberately reordered fixture responses preserve the last selection; Stop stays closed; session, selected episode and progress agree. Existing `frontend/apps/web/e2e/kkphim-live.e2e.ts:44-164` is sequential provider evidence, not a reordered-response regression. Run deterministic fixtures before a separately authorized provider smoke.

### Infrastructure and recovery candidates

1. **P2 / infrastructure — repair reusable PITR instructions.** `docs/runbooks/disaster-recovery-and-backup.md:218` selects `compose.stage-b.yaml`, which lacks the relay/consumer services named in that stop command; standalone staging defines them in `infra/compose/compose.staging.yaml:142-151`. The runbook's `:224` copies `/wal_archives/%f`, but `infra/postgres/archive-wal.sh:19` writes gzip files with a `.gz` suffix. Playbook B at `:260-262` directs compressed-WAL restoration back to this example. Align project/config/services and decompression, with a clean restore volume and read-only archive source. Acceptance: selected services resolve and the restore command matches actual artifact format; a separately authorized isolated fixture drill reaches the named target without changing the source volume. Experiment 028 already records successful compressed-WAL PITR: this is a documentation mismatch, not missing PITR capability.
2. **P2 / infrastructure — monitor backup/WAL freshness and lost collectors.** `infra/monitoring/prometheus.stage-b.yml:8-12` scrapes API targets; `infra/monitoring/alerts.yml:1-47` contains no backup/WAL freshness or lost-target rule. Current monitoring tests check configuration names/expressions, not alert firing, resolution or receiver delivery. Add a minimal sanitized signal/export path and test missing, stale and future timestamps, a failure newer than success, absent exporter/target and recovery. Do not mount backup credentials into Prometheus. External notification delivery requires an explicitly approved receiver/channel. Completed-marker checks, serialization, retries and the 2026-12-05 chain evidence in Experiment 030 already exist; do not reopen them as missing automation.
3. **P2 / infrastructure, operational gate — measure a joint application recovery point.** `scripts/local-backup.mjs:314-327` mirrors buckets sequentially and explicitly does not claim an atomic database/object point. `docs/experiments/027-full-service-recovery-rpo-rto.md:39-46` labels its roughly 21-minute snapshot-age result as a proxy, not measured write loss; `:73-78` records remaining consistency limits. Experiment 028's PITR and 92/92 object checksum evidence does not establish one joint application write point. An isolated drill should bracket a target with synthetic database/object markers, restore through the automatic pipeline, then check HLS, private preview, missing references and projection drain. Record source/restore IDs, target, recovered/lost markers and service-ready times. Creating containers/ports/volumes, writing fixtures or performing a restore requires explicit operational scope; none occurred in this pass.

## Coordinator decisions and ownership

- Keep this change configuration/documentation-only. The findings are a backlog, not permission for application fixes, deployment or staging mutations.
- Preserve current API ownership guards and browser-generation defenses in the analysis; do not turn a stale-UI defect into an unsupported claim of backend authorization bypass.
- Rank account privacy and refresh-session serialization ahead of new features. Global player account fencing is independent of choosing cross-session progress arbitration.
- Backend/schema/contracts/config remain single-owner integration points. Parallel application edits need new non-overlapping assignments, not the read-only role definitions reused as write grants.
- Keep the existing backup-runtime edits out of this commit, including when describing the current source. A source assessment of those edits is not attribution or runtime verification.

## Readiness stage boundaries

1. **Local readiness gaps:** deliver bounded regression-tested fixes from this assessment, preserving already completed acceptance. Persistent role files now exist; custom runtime discovery/tool enforcement still needs a successful exact-name dispatch in a session that loads them.
2. **Target-environment acceptance:** depends on an explicitly selected environment, origins, immutable artifacts and authorized deployment access. Public rollout, actual CDN client-IP/purge behavior, real Kubernetes acceptance and replacement-host recovery require their own approval and evidence. Same-host integrity checks and historical HTTP-viewer benchmarks cannot certify these.
3. **Real-user evaluation:** requires an approved stable recommendation pilot and completed observation period; synthetic D+7 projection tests do not establish a real-user retention effect.

These are working stages, not new official roadmap milestones. No public deployment, production capacity, full host-loss recovery or real-user effect is claimed.
