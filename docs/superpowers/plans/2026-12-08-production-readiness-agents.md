# Production-readiness Agents Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create and verify three reusable read-only Claude subagents and use their independent investigations to identify the next production-readiness work.

**Architecture:** Project-local Markdown agent definitions inherit the coordinator model at `xhigh` effort. The coordinator owns configuration and source validation; three fresh-context specialists inspect distinct scopes without modifying the application or live staging.

**Tech Stack:** Claude Code agent frontmatter, Node.js built-in test runner, Git.

**Spec:** `docs/superpowers/specs/2026-12-08-production-readiness-agents-design.md`

## Global Constraints

- Use `model: inherit`, `effort: xhigh`, and `tools: Read, Grep, Glob, LSP`.
- Do not add unsupported `reasoning_effort` or `fork_turns` keys.
- Preserve existing changes in `scripts/backup-runtime.mjs` and `scripts/backup-runtime.test.mjs`.
- Do not change global settings, AGENTS.md, live resources, credentials or recommendation flags.
- Maximum three concurrent read-only subagents; explicit fresh briefs and no conversation forks.
- Stage only the named ignored agent files, not all of `.claude/`.
- Commit with a short English Conventional Commit subject, without attribution; push only the new branch.

## Review Focus

- An unsupported frontmatter key must not masquerade as an applied model/effort setting.
- A read-only role must not inherit shell, editing, delegation, memory or write-capable MCP tools.
- Distinct filenames must also contain distinct matching agent names.
- Missing runtime discovery must be reported, not hidden behind generic-agent fallback.
- Local evidence and proposed tests must not be presented as current production or live-test results.

---

### Task 1: Define and validate reusable roles

**Files:**
- Create: `.claude/agents/backend-reliability.md`
- Create: `.claude/agents/frontend-acceptance.md`
- Create: `.claude/agents/infrastructure-recovery.md`
- Test: `scripts/subagents.test.mjs`

**Interfaces:**
- Consumes: approved spec, existing repository instructions and source boundaries.
- Produces: project-local definitions for `backend-reliability`, `frontend-acceptance`, `infrastructure-recovery`, each specifying the first-wave report contract. Runtime discovery is checked separately in Task 2.

- [x] Write Node tests that read these three definitions, parse their flat metadata and assert exact supported keys, matching unique names, `model: inherit`, `effort: xhigh`, nonempty descriptions/prompts and the exact four-tool read-only allowlist.
- [x] Run `node --test scripts/subagents.test.mjs`; observed 7 failures while the agent paths were unavailable. This is a static missing-artifact check, not an application-behavior test.
- [x] Create the three definitions with bounded responsibilities, no live operations/secret reads and evidence-based reporting.
- [x] Run `node --test scripts/subagents.test.mjs scripts/check-layout.test.mjs scripts/acceptance.test.mjs`; observed 26/26 pass.
- [x] Review the named definitions and tests against the spec before runtime dispatch.

### Task 2: Run the independent source investigations

**Files:**
- Create: `docs/experiments/031-production-readiness-agents.md`

**Interfaces:**
- Consumes: Task 1's custom types and explicit source-only task briefs.
- Produces: a sanitized readiness record with three specialist reports reconciled by the coordinator.

- [x] Attempt the three custom types without model overrides, with `effort: xhigh` and explicit source-only briefs. All three returned `Agent type ... not found` in the running session. Custom runtime discovery remains NOT VERIFIED.
- [x] Transparently continue the approved source-only research with three fresh built-in `general-purpose` workers, each reading its role definition and receiving explicit read-only task instructions. Do not claim the custom allowlist is enforced for these temporary workers; record this coordinator ruling in the ledger/report.
- [x] While agents run, verify the configuration diff and run the focused static checks; do not duplicate their subsystem investigations.
- [x] Collect all reports and verify consequential findings against the cited source. Resolve conflicts; separate source-backed defects, policy decisions, coverage gaps and external gates; no runtime reproductions are claimed.
- [x] Write the readiness record with next tasks/acceptance criteria, checks actually performed and unverified items. No public deployment or application changes in this pass.
- [x] Obtain an independent read-only review of the setup and report; no blocking findings were returned. The existing infrastructure specialist performed this pass, not a newly spawned fresh-context reviewer.
- [x] Run the focused checks, `git diff --check` and scoped formatting checks; no new failures. Confirm the two pre-existing backup files remain unstaged. The full workspace run also completed: 717 passed, 4 real-storage-dependent skips; details in the readiness record.
- [ ] Stage only the three agent definitions, focused test, spec/plan and readiness record. Commit `chore: add production readiness subagents` and push the current feature branch. Expect commit/push success; otherwise record the exact limitation without bypassing it.

## Execution decision

The user selected inherited Claude agents after approving the three-role first-wave proposal. The coordinator implements configuration directly; the three agents perform the requested read-only research in parallel. Do not turn this setup into parallel application edits or a public release.
