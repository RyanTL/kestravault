# Developing KestraVault web

How to change the code without breaking it. The product overview, data model and server file layout are in [README.md](README.md); the shared rules (additive DB changes, server-side permissions, testing) are in [../../AGENTS.md](../../AGENTS.md). This file is the practical part: how to run it safely, where things go, and the recipes for the changes that come up most.

## Toolchain

- **Node ≥ 22.18** and pnpm. The server has **no build step**: Node runs the `.ts` files directly by stripping types. So server code can't use enums, namespaces or constructor parameter properties, and relative imports keep their extension (`import { x } from "./pages.ts"`).
- If your default `node` is older, put a Node 22 on `PATH` before running pnpm; older versions fail with confusing errors.
- `pnpm typecheck`, `pnpm lint` and `pnpm test` from the repo root must all pass before a push. `pnpm --filter @kestravault/web <script>` runs one app.
- Fixes to dependencies live in `/patches` (`pnpm patch`, listed under `patchedDependencies` in `pnpm-workspace.yaml`), and the install applies them. A patch is tied to one version, so after upgrading that package, check whether upstream fixed the bug; if not, redo the patch. Each one has a test that fails without it. Today: y-prosemirror, which threw when a block selected as a whole was removed by a collaborator or the server (`src/editor/remoteSelection.test.ts`).

## Run it locally without touching real data

Never point a dev server at the home server's data. Use a throwaway directory and the AI mock:

```bash
DATA_DIR=/tmp/kv-dev KV_AI_MOCK=1 PORT=3199 pnpm --filter @kestravault/web dev:server
KV_SERVER=http://localhost:3199 pnpm --filter @kestravault/web dev:client   # Vite on :5173
```

- Vite proxies `/api` and `/collab` to `KV_SERVER` (default `http://localhost:3000`). Pick any `PORT`, but give the client the matching `KV_SERVER`.
- The first visitor to an empty `DATA_DIR` creates the owner account. Delete the directory to start over.
- `KV_AI_MOCK=1` streams canned AI answers, so you can exercise the AI UI with no Claude token.
- Production-like check: `pnpm --filter @kestravault/web build`, then `node server/index.ts` serves `dist/` too.
- The build (`vite.config.ts`) splits React and the editor libraries into their own long-cached chunks, writes `.br`/`.gz` copies of each asset that the server sends as-is, and trims `@blocknote/mantine`'s stylesheet to the Mantine components the editor uses (a list in `vite.config.ts` to extend if a BlockNote upgrade renders a new one). Hashed `/assets/*` are served `immutable`; `index.html` is `no-cache`.

## Where to change what

| To change                                                          | Look in                                                                                        |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| An HTTP route                                                      | `server/index.ts` (routes below the `app.use("/api/*")` session middleware are signed-in only) |
| Page tree, permissions, trash, search                              | `server/pages.ts`                                                                              |
| Database schema, rows, views                                       | `server/databases.ts`                                                                          |
| Property types, view types, option colors, filter/sort/group logic | `shared/` (loaded by both server and client)                                                   |
| SQLite tables and columns                                          | `server/db.ts`                                                                                 |
| What outside agents can do (MCP tools)                             | `server/mcp.ts`                                                                                |
| What the built-in chat can do                                      | `server/ai-tools.ts` (derived from `mcp.ts`) and `server/prompts.ts`                           |
| Undo / keep for what the chat changed                              | `server/ai-changes.ts` (server), `src/components/AiReview.tsx` (card, banner, step log)        |
| Markdown ⇄ blocks for server-side writes                           | `server/markdown.ts`                                                                           |
| Client API calls and types                                         | `src/api.ts`                                                                                   |
| Editor, custom blocks, slash menu                                  | `src/editor/` (`schema.tsx` defines the blocks)                                                |
| Database views (table, board, calendar, gallery, list)             | `src/database/`                                                                                |
| Sidebar, settings, chat, comments                                  | `src/components/`                                                                              |
| Archive & device backup import, editor paste                       | `src/importer/` (converters, tested with happy-dom) and `server/import.ts`                     |
| Uploaded files (images, covers) and remote images an agent writes | `server/files.ts`, `server/imageIngest.ts`                                                     |

## Recipes

### Add an HTTP route

1. Add it in `server/index.ts` below the session middleware so `c.get("user")` is set.
2. Check access on the server with the helpers in `pages.ts` (`canAccess`, or a function that already does). The client is never trusted, and the collaboration socket is checked separately.
3. Return DTOs (see `toDto`), not raw rows. Never return secrets or the Claude token.
4. Add the typed wrapper to `src/api.ts` and use it from the component.
5. Anything that changes shared state should call `broadcast(...)` like the neighbouring routes (`pages`, `comments`, `database`, `members` events), so other open clients refetch.

### Add a column or table

Edit `server/db.ts` and keep it **additive** (a new property or view _type_ needs no migration: types are validated in `shared/dbschema.ts` and `databases.ts`, not by a CHECK): a new table goes in the `CREATE TABLE IF NOT EXISTS` block; a new column on an existing table gets an `ALTER TABLE … ADD COLUMN` guarded by a `PRAGMA table_info` check, like `props_text`, `tasks` and `steps` there. Never rename or drop anything: the server rolls back to older builds on a failed update and must still read the data. New columns need a default or to be nullable.

### Add or change an MCP tool

The MCP server is how outside agents (Claude, ChatGPT, Grok, Cursor…) use a workspace, so a tool's description is its documentation. Write it for a model that has never seen the app.

1. Add the tool to `TOOLS` in `server/mcp.ts`. Give it a `title`, a plain-language `description` (what it does, what comes back, and when to prefer another tool), an `inputSchema` with a description on every property, and an `annotations` constant: `READ`, `WRITE` or `DESTRUCTIVE`.
2. Handlers run as the calling user. Go through `requirePage` and the existing helpers so private pages and permissions apply. Body edits go through the live Yjs document (`ctx.editDoc`), not the stored text column, so open editors update at once and the text snapshot stays derived.
3. Deleting must stay a move to Trash. A tool that destroys data or that page text could talk a model into calling belongs in `WITHHELD_TOOLS` in `server/ai-tools.ts`, which keeps it away from the built-in chat. Every other tool reaches the chat automatically.
4. Mention a new tool in `INSTRUCTIONS` (top of `mcp.ts`) only if agents need guidance on when to use it.
5. If the tool changes a page's body or its title, place or row values, list it in `BODY_TOOLS` or `META_TOOLS` in `server/ai-changes.ts` (and if it creates pages, in `ChangeTracker.after`), so the chat's Undo covers it.
6. Add a test in `server/mcp.test.ts` (and check `ai-tools.test.ts` still passes), then update the **Tools:** list in [README.md](README.md#connect-ai-agents-mcp).

The built-in assistant gets only these workspace tools. Do not give any model Claude Code's built-in tools (Bash, Read, Edit, WebFetch…); `ai-tools.ts` switches them all off on purpose.

### Add a database property type or view type

1. Add it to `shared/dbschema.ts` (`PROPERTY_TYPES` / `VIEW_TYPES`, plus a predicate like `isTextLike` if it behaves like an existing family). TypeScript then flags code that must handle it.
2. Server: validate and store it in `normalizeValue`, convert it in `convertValue`, read it in `formatValue`. A view type also handles its config in `cleanConfig`, `insertView`, `updateView`, `copyDatabaseSchema` and `deleteProperty` (see `dateProperty` for the calendar).
3. Filters and sorts: add its operators to `filterOps` and `matchesFilter` in `shared/dbquery.ts`. The app's views and the `query_database` tool both run that code, so one change covers both.
4. Agents: handle it in `toStored` and `describeProperty` in `server/mcp.ts`, and list it in the `type` descriptions and `INSTRUCTIONS`. A view type with settings also needs fields in `VIEW_SETTINGS`.
5. Client: add it to `PROPERTY_TYPES`, `PropertyIcon`, `ValueView` and `PropertyCell` in `src/database/cells.tsx`; a view type gets a component beside `CalendarView.tsx`, wired in `DatabaseView.tsx`.
6. Tests: `server/database-types.test.ts`, `server/mcp.test.ts` and `src/database/query.test.ts` show the shape.

Properties with settings (a relation's target database, a rollup's relation / property / function, a number's display `format`) keep them as JSON in `db_properties.config`; add the shape to `shared/dbschema.ts`, validate it in `insertProperty` / `updateProperty`, and give it a branch in `describeProperty` and `propertyInput` (`server/mcp.ts`). A database's own settings (the title column's name, `title_name`) are columns on `databases`, changed through `updateDatabase` and `PATCH /api/databases/:id`; agents and `query_database` reach the title column by that name, so use `titleProperty` in `mcp.ts` rather than the bare `TITLE`. Read-only types (`isReadOnly`) are filled in on read, in `getDatabase` and `rowValues`, never stored. Relations name other pages, so anything that renames, moves, trashes or purges a page must reach `onPageChange` in `server/pages.ts` (it already does); keep new places that read link ids behind `visibleRows`, which is what hides rows a user can't open.

The `type` columns have no CHECK any more (`server/db-migrate.ts` removes it from databases made by early builds), so a new type never needs a table rebuild.

### Add a block, slash command or editor feature

Custom blocks live in `src/editor/schema.tsx`; the slash menu is `SlashMenu.tsx`. Body content is a Yjs document, so anything the server needs to understand (search text, Markdown for agents) must also be handled in `server/markdown.ts` and the snapshot code in `pages.ts`.

### Add release notes (What's new)

When a change affects something users will notice, add it to `src/changelog.ts`: a new entry at the top of `RELEASES` with the timestamp as its id (`2026-10-18T22:30-04:00`, from `date +%Y-%m-%dT%H:%M%z` with a colon in the offset), a short title, and `new` / `improved` / `fixed` items (with a `detail` sentence when helpful). What's new groups updates by day and shows each release's time. A new top id triggers the "KestraVault was updated" toast the next time someone opens the app.

Apps that are already open find out on their own: the server stamps each page with its client build (`<meta name="kv-client">`) and reports the current one in `/api/health`, and `src/appUpdate.ts` checks every few minutes, when the window comes back and when someone clicks **Check for updates**, then offers **Restart**. Nothing to do per release.

## Tests

- `pnpm test` runs vitest. Server tests import the modules directly and run against a real SQLite file; `vitest.setup.ts` gives each worker its own `DATA_DIR`, so tests never share state with each other or with a dev server.
- Create test users with a unique email (see the `stamp` in `mcp.test.ts`), since a worker's database persists across files.
- Client tests cover plain logic (`query.ts`, `pageCache.ts`, `partialMarkdown.ts`, `syncStatus.ts`). There are no component tests, so verify UI changes in the running app.
- Put logic you want tested in a `.ts` module next to the component and test that.

## Before you push

1. `pnpm typecheck && pnpm lint && pnpm test` from the repo root.
2. Try the change in a local workspace (see above), never on the server.
3. If behavior changed, update the doc that describes it: [README.md](README.md) for features and MCP tools, [deploy/README.md](deploy/README.md) for server operation, [AGENTS.md](../../AGENTS.md) for rules.
4. If people will notice the change, add it to What's new (`src/changelog.ts`, see above).
5. Stage files by name (not `git add -A`), commit with a conventional message, and open a PR.
