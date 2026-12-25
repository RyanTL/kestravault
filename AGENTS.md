# AGENTS.md — KestraVault

Single source of truth for **any** agent (Claude Code, Codex, others) or human
working in this repo. `CLAUDE.md` imports this file, so keep shared engineering
rules here.

## What this is

A self-hostable collaborative workspace: block pages, typed databases, real-time
collaboration, offline sync, and bring-your-own AI (Claude, ChatGPT, and Grok)
plus an MCP server. It runs on a local computer or on your own server in a web
browser and in an Electron desktop app.

- Product & architecture: **`apps/web/README.md`**
- Development guide & recipes: **`apps/web/DEVELOPING.md`**
- Home-server deployment: **`apps/web/deploy/README.md`**
- Agent-driven server setup runbook: **`apps/web/deploy/AGENT-SETUP.md`**

## Stack

- **TypeScript**, pnpm workspaces + Turborepo.
- `apps/web` — React + BlockNote client; Node server with no build step (Hono +
  Hocuspocus/Yjs + SQLite via built-in `node:sqlite`); Claude AI via the Claude
  Agent SDK with every built-in tool disabled (the chat gets only the
  workspace's own page tools, in-process, as the calling user:
  `server/ai-tools.ts`). ChatGPT and Grok run over HTTP
  (`server/openai-compat.ts`).
- `apps/web/deploy` — home-server deployment kit: `compose.yml` for the
  published multi-arch image and `./kv` (install, auto-update, backup, restore,
  rollback, public Funnel paths).
- `apps/web-desktop` — Electron desktop shell for `apps/web` (runs a local
  workspace or connects to a self-hosted server). Plain ESM JS, no build step.

## Commands

Requires **Node ≥ 22.18** (the server runs `.ts` directly) and pnpm ≥ 9.

```bash
pnpm install
pnpm typecheck      # these three must pass before opening a PR
pnpm lint
pnpm test
pnpm dev            # API + collaboration (:3000) and Vite client (:5173)
pnpm dev:server     # API + collaboration on :3000 only
pnpm dev:client     # Vite on :5173 only
pnpm dev:desktop    # desktop app (builds the client, then opens Electron)
```

## Ground rules

- **Verify before submitting.** Run `pnpm typecheck`, `pnpm lint`, and
  `pnpm test`, and test changes against a local workspace (never production
  data).
- **Database changes are additive.** Add tables and columns in
  `apps/web/server/db.ts`; never rename or drop them, so rolling back to an
  older build still reads existing data.
- **Permissions live on the server.** Every HTTP route and the collaboration
  WebSocket check page access; the client is never trusted.
- **Secrets:** read from env (or the owner-only settings store); never hardcode
  or commit keys, and never return AI tokens or API keys from the API.
- **The built-in AI gets only the workspace's own tools**
  (`server/ai-tools.ts`). Never enable Claude Code's built-in tools (Bash, Read,
  Edit, WebFetch…) for it.
- **MCP tools are public API.** `server/mcp.ts` is what outside agents see:
  write clear descriptions for a model that has never seen the app, keep
  "delete" as move-to-Trash, and document new tools in `apps/web/README.md`.
- **Keep docs accurate.** If you change a feature, MCP tool, command, or rule,
  update the corresponding doc in the same commit.
- Stage files by name, not `git add -A`.
- Small, focused commits with conventional commit messages (`feat(web): …`,
  `fix(web-desktop): …`, `docs: …`).
