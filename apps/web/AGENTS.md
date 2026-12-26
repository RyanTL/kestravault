# AGENTS.md — `apps/web`

Scoped instructions for the core KestraVault web app and server. Read root
[`../../AGENTS.md`](../../AGENTS.md) and [`DEVELOPING.md`](DEVELOPING.md) first.

## Fast iteration commands

```bash
pnpm --filter @kestravault/web typecheck
pnpm --filter @kestravault/web lint
pnpm --filter @kestravault/web test
pnpm --filter @kestravault/web test -- server/mcp.test.ts   # single test file
pnpm --filter @kestravault/web build
```

Run a disposable local instance (never point at production data):

```bash
DATA_DIR="$(mktemp -d)" KV_AI_MOCK=1 PORT=3199 pnpm --filter @kestravault/web dev:server
KV_SERVER=http://localhost:3199 pnpm --filter @kestravault/web dev:client
```

## Module map

- `server/index.ts` — Hono HTTP routes, SSE `/api/events`, AI streaming, static files, Hocuspocus `/collab` WebSocket.
- `server/db.ts` — SQLite schema (`node:sqlite`, WAL, foreign keys). **Additive only.**
- `server/auth.ts` — users, scrypt passwords, sessions, invites, password resets, MCP tokens.
- `server/pages.ts` — page tree, `canAccess`, `aiLockedIds`, trash, archive, backlinks, Yjs → Markdown snapshots, search.
- `server/databases.ts` — database schema, typed properties, relations, rollups, views, templates.
- `server/mcp.ts` — public MCP JSON-RPC server at `/mcp` (`TOOLS`, `TOOL_DEFS`, `INSTRUCTIONS`).
- `server/ai.ts` & `server/ai-tools.ts` — Claude Agent SDK wrapper + workspace-only in-process MCP tools.
- `server/ai-changes.ts` & `server/ai-memory.ts` — AI edit snapshots (Undo/Keep/Redo) and assistant change memory.
- `server/markdown.ts` — Markdown ⇄ BlockNote Yjs block conversion.
- `shared/` — pure TS shared by client & server (`dbschema.ts`, `dbquery.ts`, `dbrollup.ts`, `dbgroup.ts`, `dbformula.ts`, `mention.ts`, `actions.ts`, `automation.ts`, etc.).
- `src/editor/` — BlockNote editor, custom blocks (`schema.tsx`), slash/mention menus, AI prompt UI.
- `src/database/` — Table, Board, Calendar, Timeline, Gallery, List, Feed, Map, Chart, Dashboard, Form views.
- `src/offline/` — IndexedDB Yjs cache, offline write outbox (`ops.ts`, `net.ts`), service worker (`sw.js`), device zip export.
- `src/importer/` — HTML/Markdown+CSV export & clipboard paste converters (tested with `happy-dom`).

## Area invariants

1. **No build step on the server:** Node executes `.ts` directly (`tsconfig.server.json` enforces `erasableSyntaxOnly`). Use explicit `.ts` extensions on relative imports in `server/` and `shared/`; avoid TS `enum`, `namespace`, and constructor parameter properties.
2. **Auth & permissions:** Every route below `app.use("/api/*")` requires a session. Always check page/database access through `canAccess` / `requirePage` / `visibleRows`. Enforce `lockedFromAi` and `archived_at` for AI and MCP paths.
3. **Body writes go through live Yjs (`editDoc`):** Never mutate `pages.text` directly to change page content — snapshots are derived from Yjs so open editors stay in sync.
4. **Broadcast mutations:** After mutating shared state in HTTP routes, call `broadcast(...)` so other open clients refresh via SSE.
5. **Test isolation:** Each Vitest worker has its own `DATA_DIR` (`vitest.setup.ts`) persisted across files in that worker — create test users with unique emails per test file/case. Put testable client logic in pure `.ts` modules next to components.
6. **Changelog:** For user-visible changes, prepend an entry to `RELEASES` in `src/changelog.ts`.
