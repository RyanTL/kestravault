# AGENTS.md — KestraVault

Single source of truth for **any** AI agent (Claude Code, Codex, Gemini/Antigravity,
Cursor, GitHub Copilot, OpenHands, etc.) or human working in this repo.
`CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, and `.cursor/rules/kestravault.mdc`
all point here — keep every shared rule in this file and package-specific rules in `apps/*/AGENTS.md`.

## What this is

A free, open-source, self-hostable collaborative workspace: block pages, typed
databases, real-time collaboration (Yjs), offline sync, and bring-your-own AI
(Claude, ChatGPT, and Grok) plus an MCP server. It runs on a local computer or
on your own server in a web browser and in an Electron desktop app.

- **Architecture & data flows:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Product & feature reference:** [`apps/web/README.md`](apps/web/README.md)
- **Developer guide & recipes:** [`apps/web/DEVELOPING.md`](apps/web/DEVELOPING.md)
- **Home-server deployment:** [`apps/web/deploy/README.md`](apps/web/deploy/README.md)
- **Agent-driven server setup runbook:** [`apps/web/deploy/AGENT-SETUP.md`](apps/web/deploy/AGENT-SETUP.md)
- **Machine-readable doc index:** [`llms.txt`](llms.txt)

## Repository map & scoped instructions

Load the scoped `AGENTS.md` for the package you are touching before editing it:

| Path | Stack & purpose | Scoped guide |
| --- | --- | --- |
| `apps/web` | React + BlockNote client; Node server with **no build step** (Hono + Hocuspocus/Yjs + built-in `node:sqlite`); Claude Agent SDK (built-in tools disabled; workspace-only tools in `server/ai-tools.ts`), ChatGPT/Grok HTTP (`server/openai-compat.ts`), `/mcp` server | [`apps/web/AGENTS.md`](apps/web/AGENTS.md) |
| `apps/web/deploy` | Home-server deployment kit: `compose.yml` for the published multi-arch image and `./kv` (install, auto-update, backup, restore, rollback, public Funnel paths) | [`apps/web/deploy/AGENT-SETUP.md`](apps/web/deploy/AGENT-SETUP.md) |
| `apps/web-desktop` | Cross-platform Electron desktop shell for `apps/web` (local workspace or connect to a self-hosted server). Plain ESM JS, no build step. | [`apps/web-desktop/AGENTS.md`](apps/web-desktop/AGENTS.md) |

## Repo-local skills (`.agents/skills/`)

Load the matching `SKILL.md` when performing these repeatable workflows:

- `.agents/skills/verify-and-ship/SKILL.md` — full verification loop, local smoke test, diff/doc audit, and PR checklist.
- `.agents/skills/add-mcp-tool/SKILL.md` — adding or modifying an MCP tool (and its AI chat / undo / README parity).
- `.agents/skills/add-db-migration/SKILL.md` — adding additive SQLite tables or columns safely.
- `.agents/skills/add-database-feature/SKILL.md` — adding a database property type or view type end to end.
- `.agents/skills/review-pr/SKILL.md` — security, permission, and invariant review checklist.

## Commands & verification contract

Requires **Node ≥ 22.18** (server runs `.ts` directly via native type stripping) and **pnpm ≥ 9**.

```bash
pnpm install

# Full pre-PR verification gate (must pass before opening a PR)
pnpm check          # typecheck + lint + test + architectural invariant checks
pnpm smoke          # boots apps/web server in a temp DATA_DIR with KV_AI_MOCK=1 and checks health/auth/MCP

# Individual checks & fast targeted iteration
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm check:invariants
pnpm --filter @kestravault/web test -- server/pages.test.ts   # fast single-file test

# Local dev against disposable data (never point dev at production data)
DATA_DIR="$(mktemp -d)" KV_AI_MOCK=1 PORT=3199 pnpm --filter @kestravault/web dev:server
KV_SERVER=http://localhost:3199 pnpm --filter @kestravault/web dev:client
pnpm dev            # API + collaboration (:3000) and Vite client (:5173)
pnpm dev:desktop    # desktop app (builds the client, then opens Electron)
```

## Non-negotiable invariants

Many of these are mechanically checked by `scripts/check-invariants.mjs` and CI:

1. **Database changes are strictly additive.** Add tables and columns in `apps/web/server/db.ts` (columns guarded by `PRAGMA table_info`, nullable or with defaults); never rename or drop tables/columns, so rolling back to an older build still reads existing data.
2. **Permissions live on the server.** Every HTTP route, the `/collab` WebSocket, and every `/mcp` tool must enforce page access, private pages, **Lock from AI**, and **Archive** server-side. Never trust the client.
3. **Built-in AI gets only workspace tools.** `apps/web/server/ai.ts` and `apps/web/server/ai-tools.ts` must keep every built-in Claude Code tool (`Bash`, `Read`, `Edit`, `Write`, `WebFetch`, `WebSearch`, …) disabled, and keep destructive tools in `WITHHELD_TOOLS`.
4. **Node native TypeScript on the server.** Server & shared code must obey `erasableSyntaxOnly` (no TS `enum`, `namespace`, or constructor parameter properties) and keep explicit `.ts` extensions on relative imports.
5. **Secrets stay server-side.** Read from env or the owner-only settings store; never hardcode or commit keys, and never return AI tokens or API keys from any API endpoint.
6. **MCP tools are public API.** `apps/web/server/mcp.ts` is consumed by external agents that have never seen the app: write self-contained descriptions, keep "delete" as move-to-Trash, keep `ai-changes.ts` undo tracking in sync, and list every tool in `apps/web/README.md`.
7. **Keep docs & What's new accurate.** If you change a feature, MCP tool, command, or rule, update the corresponding doc in the same commit. Add user-visible changes to `apps/web/src/changelog.ts`.

## Git & pull request rules

- **Verify before submitting.** Run `pnpm check` and `pnpm smoke` (plus `pnpm build` when touching client/build files), and verify UI/runtime behavior in a disposable local workspace.
- **One scoped change per PR** with a Conventional Commit title (`feat(web): …`, `fix(web-desktop): …`, `docs: …`, `ci: …`). CI validates PR titles.
- **Stage files by name**, never `git add -A`.
- **Self-contained PR descriptions:** Fill out `.github/PULL_REQUEST_TEMPLATE.md` with exact verification commands, test results, and any trade-offs so human or AI reviewers can audit without guesswork.
- **Parallel agents:** Work in isolated git worktrees (one agent per area), keep root config/lockfile/workflow changes in their own focused commits, and rebase cleanly onto `main`.
