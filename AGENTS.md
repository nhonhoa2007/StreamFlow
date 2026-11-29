# Global Rules

## Git & Commits
- Follow Conventional Commits format in English (e.g., `feat: ...`, `fix: ...`, `chore: ...`).
- Never include `Co-Authored-By`, `Generated with Codex`, or any AI attribution trailers/footers in git commit messages or pull requests.
- After completing and verifying each logical change, create a Conventional Commit and push it to the configured GitHub upstream without asking for another confirmation, unless the user explicitly says otherwise.
- Keep unrelated or unfinished work out of automatic commits, and report commit or push failures without claiming success.

## Multi-Agent Workflow
- Always spawn subagents with `model: "gpt-6.1-sol"` and `reasoning_effort: "xhigh"`. Set `fork_turns: "none"` and provide the necessary task context explicitly so these overrides are honored.
- Proactively delegate independent work to subagents when doing so can improve speed or review quality. Handle small, localized tasks directly.
- Normally use up to three subagents in parallel, with the main agent coordinating the work.
- For repository-wide investigations, prefer separate backend, frontend, and infrastructure scopes. Adapt the split to the actual task.
- Give each subagent a concrete objective, a bounded scope, an expected output, and clear permission to read or edit. Keep exploration and review tasks read-only unless changes are requested.
- For parallel edits, assign non-overlapping file ownership. Coordinate changes to shared contracts, configuration, and database schema through a single owner.
- Preserve existing user changes and other agents' work. Do not revert unrelated edits or overwrite shared files without coordination.
- Require concise reports with relevant file and line references, findings, changes made, verification performed, and unresolved issues. Distinguish completed checks from suggested checks.
- The main agent must collect all required results, resolve conflicting findings, integrate changes, run appropriate verification, and provide the final response.
