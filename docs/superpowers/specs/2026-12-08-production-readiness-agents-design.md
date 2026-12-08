# Production-readiness subagents

## Intent and approved scope

Continue StreamFlow from locally accepted staging toward production readiness without treating local evidence as production certification. The user approved three dedicated subagents and explicitly authorized inherited Claude models in this conversation on 2026-12-08, overriding AGENTS.md's GPT-only spawn requirement for this work. Keep `effort: xhigh`; use fresh, explicit task briefs rather than conversation forks. Do not change the main session model or global agent policy.

## Approach

Use three persistent project-level Claude Code definitions in `.claude/agents/`, with the main session coordinating them. Temporary generic prompts alone would not leave reusable roles; separate writing sessions are unnecessary for three read-only investigations whose results must be combined here. Do not introduce an application agent SDK, a cloud agent service, or a new orchestration dependency.

Each definition uses supported flat YAML frontmatter: `name`, `description`, `model: inherit`, `effort: xhigh`, and `tools: Read, Grep, Glob, LSP`. Omit memory, hooks, extra MCP servers, and permission-mode escalation. The strict tool allowlist makes these analysis roles read-only; prompt instructions alone are not the permission boundary. Do not add unsupported `reasoning_effort` or `fork_turns` keys.

## Roles and read ownership

- `backend-reliability`: `backend/apps/`, `backend/packages/`, and `shared/contracts/`. Trace auth/ownership, media lifecycle/version/run/lease invariants, queue and event recovery, and analytics semantics against existing tests. Return bounded implementation candidates, not speculative architecture rewrites.
- `frontend-acceptance`: `frontend/apps/web/`, reading contracts/API definitions only to resolve interfaces. Trace authentication/account replacement, playback/progress, creator/reviewer states, discovery attribution, and KKPhim resume. Separate fixture coverage from real-stack/live-provider acceptance.
- `infrastructure-recovery`: `infra/`, operational `scripts/`, `.github/workflows/`, and current runbooks/experiments. Compare Compose, admission, observability, CI and recovery tooling with recorded evidence. Do not inspect private runtime configuration or contact services.

All roles may read relevant public repository documentation. Ownership bounds the investigation, not a write grant. Shared-schema/contracts/config changes, any future edits and final integration remain with the coordinator until a separate implementation task assigns exact non-overlapping files.

## First-wave contract

The initial assignment is source inspection only. No writes, shell commands, tests that create fixtures, network calls, live environment inspection, deployments, feature-flag changes, backup jobs, volume operations, commits or pushes by subagents. Never read `.env*`, credential/secret files, private runtime state or backups. Use only tracked source and nonsecret documentation supplied in the brief.

Each report contains: scope inspected; source-backed observations with `path:line`; up to three prioritized next tasks with concrete acceptance criteria/dependencies; checks actually performed versus proposed commands; and unresolved external prerequisites. An unexecuted check is NOT VERIFIED. No required finding quota: return no blocker when evidence does not support one.

## Continuation stages

These are working stage labels, not a renaming of the P0–P3 roadmap:

1. Local readiness gaps: reconcile current source/test coverage and operational evidence, then select a bounded follow-on implementation.
2. Target-environment acceptance: requires an explicitly selected host/origins/registry/access; public rollout, CDN trust/purge, cluster acceptance and replacement-host restore are gated on that input.
3. Real-user recommendation evaluation: requires an approved stable pilot and a completed observation window. Synthetic D+7 tests do not establish retention improvement.

## Preservation, verification and delivery

Preserve the existing uncommitted `scripts/backup-runtime.mjs` and `scripts/backup-runtime.test.mjs` changes. Do not incorporate them into this change. Work on a new non-default branch, without creating a worktree the user did not request. `.claude/` is ignored: explicitly stage only the three reviewed agent Markdown files, never the whole directory, and leave ignore rules unchanged.

Add focused Node tests for supported metadata, unique identities, inherited model, exact effort and read-only tool surface. Watch missing definitions fail before adding them, then rerun these checks and existing layout/documentation checks. Invoke all three custom types with small read-only tasks to verify runtime discovery. A failed custom-type dispatch is a failed verification, not permission to silently substitute another model or agent type.

After collecting reports, verify consequential claims against source, publish a sanitized readiness summary in `docs/experiments/031-production-readiness-agents.md`, and run final diff/tests. Create one short English Conventional Commit and push only this branch according to AGENTS.md; no attribution and no unrelated changes. Report any permission or push failure faithfully.
