# KestraVault Architecture

High-level system map for contributors and AI agents. For product capabilities see
[`apps/web/README.md`](../apps/web/README.md); for day-to-day recipes see
[`apps/web/DEVELOPING.md`](../apps/web/DEVELOPING.md).

## System Overview

```mermaid
flowchart LR
  subgraph Clients
    Web["Web Browser<br/>(React + BlockNote + IndexedDB/SW)"]
    Desktop["Electron Desktop<br/>(apps/web-desktop)"]
    ExtAI["External AI Agents<br/>(Claude, ChatGPT, Grok, Cursor)"]
  end

  subgraph Server["KestraVault Server (apps/web/server — Node.js, no build step)"]
    HTTP["Hono HTTP API<br/>(server/index.ts)"]
    SSE["SSE Event Stream<br/>(/api/events)"]
    WS["Hocuspocus Yjs WS<br/>(/collab)"]
    MCP["MCP JSON-RPC + OAuth 2.1<br/>(/mcp, /oauth/*)"]
    AI["In-Process AI Runner<br/>(Claude Agent SDK + OpenAI/xAI HTTP)"]
    BG["Background Loops<br/>(reminders, routines, repeats, automations, backups)"]
    DB[("SQLite (node:sqlite)<br/>kestravault.db — WAL mode")]
  end

  Web -->|REST + cookies| HTTP
  Web <-->|Yjs CRDT sync| WS
  Web <---|invalidation nudges| SSE
  Desktop -->|local or remote| HTTP
  ExtAI -->|Bearer / OAuth 2.1| MCP

  HTTP --> DB
  WS --> DB
  MCP --> DB
  MCP -->|live doc edits| WS
  AI -->|workspace-only tools| MCP
  BG --> DB
```

## Core Design Invariants

### 1. Storage & Rollback Safety (`apps/web/server/db.ts`)
- Everything for a workspace lives in a single SQLite file (`DATA_DIR/kestravault.db`, WAL + foreign keys enabled) using Node's built-in `node:sqlite`.
- **Additive schema only:** Self-hosted servers auto-update from `main` and automatically roll back to the previous Docker image if a new build fails health checks. Dropping or renaming tables/columns breaks rollback. New tables use `CREATE TABLE IF NOT EXISTS`; new columns use `ALTER TABLE … ADD COLUMN` guarded by `PRAGMA table_info(...)` and must be nullable or have defaults.
- **Yjs is the source of truth for page bodies (`docs` table):** `pages.text` is a derived plain-text/Markdown snapshot regenerated server-side on save for search, backlinks, and AI context. Server-side writes (MCP, AI chat, restore) mutate the live Yjs document via `editDoc` so connected editors update immediately.

### 2. Permission Boundary (`apps/web/server/pages.ts`, `server/auth.ts`)
- **Single source of truth on the server:** Every HTTP route below `app.use("/api/*")`, every `/collab` WebSocket connection, and every `/mcp` tool authenticates the user and enforces access server-side.
- **Private pages:** `private_owner` inherits down subtrees via `parent_id` (re-derived on move in `updatePage`). Private pages are invisible to other members across HTTP, WS, search, backlinks, relations (`visibleRows`), rollups, and AI context.
- **Lock from AI (`aiLockedIds`):** Locked pages and their subtrees expose only their title + `lockedFromAi` flag to AI/MCP — never bodies, property values, or write access. Only a human in the UI can unlock.
- **Archive (`archived_at`):** Archived pages remain accessible to humans in the Archive view and ⌘K search, but are completely hidden from AI/MCP and treated as not found.

### 3. AI Tool Sandbox (`apps/web/server/ai.ts`, `server/ai-tools.ts`, `server/mcp.ts`)
- Built-in Claude chat runs via the Claude Agent SDK with **all built-in Claude Code tools disabled** (`tools: []` and explicit `disallowedTools` / `BUILTIN_TOOLS`).
- The built-in assistant only receives workspace tools derived from `server/mcp.ts` (minus destructive `WITHHELD_TOOLS` such as `trash_page` and `delete_database_property`), plus its own change-memory/undo tools (`server/ai-memory.ts`).
- Every tool runs as the calling user with their exact permissions. Edits made by chat are snapshotted in `server/ai-changes.ts` for one-click Keep / Undo / Redo.
- API keys and Claude OAuth tokens are write-only (owner-only settings or env vars) and are never returned by the API.

### 4. Shared Domain Logic (`apps/web/shared/`)
- Property types, view types, option colors, filter/sort/group evaluation, rollups, formulas, mentions, reminders, buttons, and automations live in `apps/web/shared/`.
- Both the React client and Node server import the same modules, ensuring UI database views and the `query_database` MCP tool compute identical results.

### 5. Offline-First Sync (`apps/web/src/offline/`)
- Clients cache Yjs docs in IndexedDB (`y-indexeddb`), background-sync pages/files (`sync.ts`, service worker `sw.js`), queue offline mutations in an idempotent outbox (`ops.ts`, `net.ts`), and support full client-side `.zip` workspace export even when the server is permanently offline.
- `apps/web-desktop` additionally caches the web client's built static assets (`app-cache.js`) with automatic fallback to the previous known-good build.

## Key Entry Points

| Concern | Primary Files |
| --- | --- |
| HTTP routes, SSE, WS upgrade | `apps/web/server/index.ts` |
| Database schema & migrations | `apps/web/server/db.ts`, `apps/web/server/db-migrate.ts` |
| Auth, sessions, invites, MCP tokens | `apps/web/server/auth.ts`, `apps/web/server/oauth.ts` |
| Pages, permissions, search, backlinks | `apps/web/server/pages.ts`, `apps/web/server/restore.ts` |
| Databases, properties, views, templates | `apps/web/server/databases.ts`, `apps/web/shared/db*.ts` |
| MCP server & external agent tools | `apps/web/server/mcp.ts` |
| Built-in AI, tools, undo, memory | `apps/web/server/ai.ts`, `ai-tools.ts`, `ai-changes.ts`, `ai-memory.ts`, `prompts.ts` |
| Markdown ⇄ Yjs conversion | `apps/web/server/markdown.ts`, `apps/web/shared/markdown.ts` |
| BlockNote editor & custom blocks | `apps/web/src/editor/schema.tsx`, `apps/web/src/editor/` |
| Database views & cells | `apps/web/src/database/DatabaseView.tsx`, `cells.tsx` |
| Offline sync & service worker | `apps/web/src/offline/net.ts`, `ops.ts`, `sync.ts`, `sw.js` |
| Export import & clipboard paste | `apps/web/src/importer/`, `apps/web/server/import.ts` |
| Desktop shell & asset cache | `apps/web-desktop/main.js`, `app-cache.js`, `links.js` |
| Home-server deployment | `apps/web/deploy/kv`, `apps/web/deploy/compose.yml` |
