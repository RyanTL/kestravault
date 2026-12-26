# Contributing to KestraVault

Thanks for your interest! KestraVault is open source and built for the
agent-first era: **contributions from humans and AI coding agents alike are
welcome**, held to the same engineering bar.

## Start here

1. Read **[AGENTS.md](AGENTS.md)** — the single source of truth for rules,
   commands, and invariants (also wired into `CLAUDE.md`, `GEMINI.md`,
   `.github/copilot-instructions.md`, and `.cursor/rules/kestravault.mdc`).
2. Read **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** for the system map,
   **[apps/web/README.md](apps/web/README.md)** for product features, and
   **[apps/web/DEVELOPING.md](apps/web/DEVELOPING.md)** for common code recipes.
3. Load the scoped `AGENTS.md` inside any package you touch
   (`apps/web/AGENTS.md`, `apps/web-desktop/AGENTS.md`) and any matching
   workflow in **`.agents/skills/`** (e.g., `add-mcp-tool`, `add-db-migration`,
   `add-database-feature`, `verify-and-ship`, `review-pr`).
4. For anything beyond a small fix, **open an issue first** (or pick up an
   `agent-ready` issue) so we agree on scope before you build.

## Development setup

Requires **Node ≥ 22.18** and **pnpm ≥ 9**.

```bash
pnpm install
pnpm check              # typecheck + lint + test + architectural invariant checks
pnpm smoke              # boots apps/web server in a temp DATA_DIR (KV_AI_MOCK=1) and checks health/auth/MCP
```

Run locally against disposable data (never against production data):

```bash
DATA_DIR="$(mktemp -d)" KV_AI_MOCK=1 PORT=3199 pnpm --filter @kestravault/web dev:server
KV_SERVER=http://localhost:3199 pnpm --filter @kestravault/web dev:client
pnpm dev:desktop        # or: the desktop app with a local workspace
```

| Command | What it does |
| --- | --- |
| `pnpm check` | Run `typecheck`, `lint`, `test`, and `check:invariants`. **Must pass before a PR.** |
| `pnpm smoke` | Boot the server in a disposable temp dir and verify `/api/health`, auth, and `/mcp`. **Must pass before a PR.** |
| `pnpm build` | Build every app (Turborepo). |
| `pnpm typecheck` | Type-check every app. |
| `pnpm lint` | ESLint across workspace packages. |
| `pnpm test` | Run all test suites. |
| `pnpm check:invariants` | Fast architectural & security invariant checks (`scripts/check-invariants.mjs`). |
| `pnpm format` | Apply Prettier formatting. |

## Standards for AI-authored & AI-assisted PRs

AI agents are first-class contributors here, provided every PR meets these standards:

- **Understand before editing.** Read `AGENTS.md`, the scoped package `AGENTS.md`, and the surrounding code — don't invent patterns that contradict existing conventions.
- **One scoped change per PR.** No drive-by reformatting, unrelated refactors, or speculative abstractions.
- **Prove it works.** Every PR must include verification evidence: exact commands run (`pnpm check`, `pnpm smoke`, targeted tests) and new tests covering the changed behavior and edge cases.
- **Respect hard invariants:**
  - Database changes in `apps/web/server/db.ts` are **strictly additive** (rollback-safe).
  - Permissions are **enforced on the server** across HTTP, `/collab` WS, and `/mcp` (including private pages, Lock from AI, and Archive).
  - Built-in AI keeps **all Claude Code built-in tools disabled** and destructive tools in `WITHHELD_TOOLS`.
  - Server/shared TypeScript obeys **`erasableSyntaxOnly`** with explicit `.ts` relative imports.
- **Use [Conventional Commits](https://www.conventionalcommits.org/)** for commit messages and PR titles (`feat(web): …`, `fix(web-desktop): …`, `docs: …`). CI enforces PR titles via `.github/workflows/pr-hygiene.yml`.
- **Update docs in the same PR** (`README.md`, `AGENTS.md`, `apps/web/DEVELOPING.md`, `apps/web/src/changelog.ts`).
- **Disclose non-obvious trade-offs** in the PR description so human or agent reviewers can audit quickly.

## Security

Please **don't** file security vulnerabilities as public issues. See
[SECURITY.md](SECURITY.md) for private reporting.

## License

By contributing, you agree that your contributions are licensed under the
project's [MIT License](LICENSE).
