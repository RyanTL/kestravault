<!-- Contributions from humans and AI agents are welcome.
     Small, single-purpose PRs with clear verification evidence get reviewed fastest.
     Shared rules live in AGENTS.md; review rubric lives in .agents/skills/review-pr/SKILL.md. -->

## What & why

<!-- What does this change, and what problem does it solve?
     Link the issue it fixes, if any: Fixes #123 -->

## Verification evidence

<!-- List the exact commands you ran and their outcomes, plus any manual/UI check in a local workspace. -->

- [ ] `pnpm check` (`typecheck`, `lint`, `test`, `check:invariants`) passed
- [ ] `pnpm smoke` (disposable local server boot + health/auth/MCP check) passed
- [ ] Tested against a disposable local workspace (never real server data)

```text
# Paste brief command output or targeted test summary here
```

## Invariants checked

- [ ] Scoped to one task, with a [Conventional Commit](https://www.conventionalcommits.org) title (`feat(web): …`, `fix(web-desktop): …`)
- [ ] Database changes (if any) in `apps/web/server/db.ts` are strictly additive (rollback-safe)
- [ ] Server-side permissions enforced on HTTP routes, `/collab` WS, and `/mcp` (private pages, Lock from AI, Archive)
- [ ] Built-in AI sandbox preserved (`BUILTIN_TOOLS` disabled, destructive tools in `WITHHELD_TOOLS`)
- [ ] No secrets, tokens, or personal data in code, tests, or fixtures
- [ ] Docs and `apps/web/src/changelog.ts` updated if behavior, MCP tools, or rules changed

## Agent / tooling context (optional)

<!-- If an AI coding agent authored or assisted with this PR, briefly note the agent/model,
     whether a human reviewed the diff, and any non-obvious trade-offs reviewers should inspect. -->
