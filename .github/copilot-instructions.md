# GitHub Copilot instructions — KestraVault

Read **`AGENTS.md`** at the repository root first — it is the single source of truth for
all human and AI contributors. Also read the scoped `AGENTS.md` in any package you edit
(`apps/web/AGENTS.md`, `apps/web-desktop/AGENTS.md`) and the relevant workflow in `.agents/skills/`.

## Essential commands

```bash
pnpm check                  # typecheck + lint + test + architectural invariant checks
pnpm smoke                  # boot server in temp DATA_DIR with KV_AI_MOCK=1 and verify health/auth/MCP
pnpm --filter @kestravault/web test -- server/pages.test.ts   # targeted single-file test
```

## Critical invariants (never violate)

- **Additive SQLite schema only** in `apps/web/server/db.ts` (never drop or rename tables/columns).
- **Server-side permissions** on every HTTP route, `/collab` WebSocket, and `/mcp` tool (enforce private pages, Lock from AI, Archive).
- **No built-in agent tools** (Bash, Read, Edit, Write, WebFetch, …) for the in-app AI (`apps/web/server/ai.ts`, `ai-tools.ts`).
- **Node native TypeScript** on server/shared code: `erasableSyntaxOnly` (no TS `enum`/`namespace`/parameter properties) and explicit `.ts` import extensions.
- **MCP tool parity**: document every tool in `apps/web/server/mcp.ts` inside `apps/web/README.md`, keep deletes as move-to-Trash, and wire undo in `apps/web/server/ai-changes.ts`.
- **Stage files by name** (never `git add -A`) and use Conventional Commits (`feat(web): …`, `fix(web-desktop): …`).
