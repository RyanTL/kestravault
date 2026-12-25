# KestraVault

A self-hostable collaborative workspace for documents, structured databases,
real-time co-editing, and built-in AI — running on your own machine or home
server so your notes never live on someone else's cloud.

## Highlights

- **Block-based documents:** headings, lists, checklists, collapsible toggles,
  callouts, multi-column layouts, tabs, code blocks, TeX equations, tables with
  merged cells, synced blocks, interactive buttons, sandboxed HTML widgets,
  inline `@`-mentions (pages, people, dates with reminders), bookmarks, embeds,
  and drag-and-drop media.
- **Structured databases:** typed properties (text, number with currency/percent
  formats, select, multi-select, status, date ranges, checkbox, person, files &
  media, URL, email, phone, place, auto-increment IDs, buttons, two-way
  relations, rollups, and formulas), saved views (**Table, Board, Calendar,
  Timeline, Gallery, List, Feed, Map, Chart, Dashboard, and Forms**), advanced
  nested filters, grouping, conditional colors, templates, recurring entries,
  automations, and **My Tasks**.
- **Real-time collaboration & offline support:** CRDT co-editing (Yjs) with live
  cursors, inline comments, suggested edits, page activity history with version
  restore, private pages, invite links, and full offline reading/editing with
  automatic sync and lossless `.zip` backup export.
- **Bring-your-own AI & MCP server:** connect **Claude** (via your Pro/Max
  subscription token or API key), **ChatGPT**, or **Grok** for inline editing,
  page/workspace chat with Keep/Undo review, reusable AI skills, scheduled
  routines, and a built-in **MCP server** (`/mcp`) so external agents (Claude
  Code, Cursor, ChatGPT, Grok, etc.) can read and update your workspace with
  your exact permissions.
- **Desktop & web apps:** run in any modern browser or in the native Electron
  desktop shell (`apps/web-desktop`) with local-only mode or server sync +
  offline asset caching.

Full feature breakdown and architecture: [apps/web/README.md](apps/web/README.md).

---

## Quick Start

### 1. Try it locally with Docker (1 minute)

```bash
docker run -d \
  --name kestravault \
  -p 3000:3000 \
  -v kestravault-data:/data \
  ghcr.io/ryantl/kestravault-web:latest
```

Open **http://localhost:3000**. The first visitor creates the **owner** account
and names the workspace. Works on both `linux/amd64` and `linux/arm64`.

> Or build directly from source with Docker Compose:
> ```bash
> git clone https://github.com/RyanTL/kestravault.git
> cd kestravault/apps/web
> cp .env.example .env
> docker compose up -d --build
> ```

### 2. Run on your home server (auto-updates + backups)

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault/apps/web/deploy
./kv install
./kv auto-update on
```

`./kv` manages Docker Compose, automatic SQLite backups before every update,
health-checked rollbacks, and optional Tailscale HTTPS / Funnel setup.

Prefer letting an AI agent set up your server? Run Claude Code (or another
agent) on the server and ask it to *"set up KestraVault following
`apps/web/deploy/AGENT-SETUP.md`"*.

Full home-server guide (HTTPS, Tailscale or reverse proxy, connecting AI,
backups, restore, rollback): [apps/web/deploy/README.md](apps/web/deploy/README.md).

### 3. Run locally on your computer (Desktop app or Web)

Requires **Node ≥ 22.18** and **pnpm ≥ 9**.

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault
pnpm install
```

- **Desktop app (macOS, Linux, Windows):**
  ```bash
  pnpm dev:desktop
  ```
  Choose **Local workspace** to run everything privately on your machine (no
  Docker or external database required), or **Connect to a server** to join a
  self-hosted instance.
- **Web app in dev mode:**
  ```bash
  pnpm dev            # starts API + collab (:3000) and web client (:5173)
  ```
  (Or run `pnpm dev:server` and `pnpm dev:client` in separate terminals.)
- **macOS installer (`.dmg`):**
  ```bash
  pnpm --filter @kestravault/web-desktop dist:mac
  ```
  See [apps/web-desktop/README.md](apps/web-desktop/README.md) for packaging and
  offline caching details.

---

## Connecting AI (Optional)

KestraVault works completely without AI. When you're ready to enable it, open
**Settings → AI → Models**:

- **Claude:** run `claude setup-token` on a machine with Claude Code installed
  and paste the token, or set `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_API_KEY`.
  In desktop **Local workspace** mode, your existing `claude /login` session
  works automatically.
- **ChatGPT / Grok:** paste an OpenAI or xAI API key (or sign in to Grok) in
  Settings, or set `OPENAI_API_KEY` / `XAI_API_KEY`.

No AI model is given shell or filesystem access — built-in AI only sees the
workspace tools you have permission to use.

---

## Project Layout

| Path | What |
| --- | --- |
| `apps/web` | Web client (React + BlockNote) and server (Node, Hono, Hocuspocus/Yjs, built-in `node:sqlite`) |
| `apps/web/deploy` | Home-server deployment kit (`compose.yml`, `./kv` CLI, agent setup runbook) |
| `apps/web-desktop` | Cross-platform Electron desktop app (local mode + self-hosted server shell) |

## Contributing

Contributions are welcome! Run the verification suite before opening a PR:

```bash
pnpm typecheck
pnpm lint
pnpm test
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md), and
[apps/web/DEVELOPING.md](apps/web/DEVELOPING.md).

## Security

Please report security issues privately — see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
