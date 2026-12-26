# KestraVault

**A free, open-source, self-hosted workspace and alternative to Notion.**

Write in rich blocks, organize structured databases, collaborate in real time, work offline, and bring your own AI (Claude, ChatGPT, or Grok). Run KestraVault privately on your own computer with the desktop app or host it on your home server in a single Docker container. Your data stays in one SQLite file that you own.

![KestraVault workspace with block editor, callouts, mentions, and multi-column layout](docs/screenshots/workspace-page.png)

---

## Why KestraVault?

- **100% free and self-hosted:** No per-seat fees, no cloud lock-in, and no proprietary SaaS required. Everything runs in a single Node + SQLite container or locally in the desktop app.
- **Rich block editor:** Headings, lists, checklists, toggles, callouts, multi-column layouts, tabs, code blocks, TeX math, merged tables, synced blocks, interactive buttons, sandboxed HTML widgets, `@`-mentions (pages, people, dates with reminders), bookmarks, embeds, and drag-and-drop media.
- **Powerful databases:** Typed properties (text, number with currency/percent formats, select, multi-select, status, date ranges, checkbox, person, files & media, URL, email, phone, place, auto-increment IDs, buttons, two-way relations, rollups, and formulas) across **Table, Board, Calendar, Timeline, Gallery, List, Feed, Map, Chart, Dashboard, and Form** views.
- **Real-time collaboration & offline first:** CRDT co-editing (Yjs) with live cursors, inline comments, suggested edits, page history with one-click restore, private pages, and full offline read/write caching with automatic sync.
- **Bring-your-own AI & built-in MCP server:** Connect Claude (Pro/Max subscription token or API key), ChatGPT, or Grok for inline editing, workspace chat with Keep/Undo review, reusable skills, and scheduled routines. Connect external agents like Claude Code or Cursor directly via `/mcp`.
- **Easy migration from Notion:** Export your Notion workspace as HTML or Markdown & CSV and import the `.zip` right from the sidebar.

---

## Screenshots

### Multi-view databases (Dark & Light mode)

Switch any database between Board, Table, Calendar, Timeline, Gallery, List, Feed, Map, Chart, Dashboard, and Form views with per-view filters, sorts, grouping, and column calculations.

![KestraVault Sprint Board view with colored columns and status cards](docs/screenshots/database-board.png)

![KestraVault Table view in light mode with typed columns and footer calculations](docs/screenshots/database-table.png)

---

## Quick Start

### Option 1: Try locally with Docker (30 seconds)

Runs on both `linux/amd64` and `linux/arm64` (x86-64 PCs, Apple Silicon Macs, Raspberry Pi 4/5):

```bash
docker run -d \
  --name kestravault \
  -p 3000:3000 \
  -v kestravault-data:/data \
  ghcr.io/ryantl/kestravault:latest
```

Open **http://localhost:3000**. The first visitor creates the **owner** account and names the workspace.

<details>
<summary>Or build locally from source with Docker Compose</summary>

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault/apps/web
cp .env.example .env
docker compose up -d --build
```

</details>

### Option 2: Run on your home server (recommended for daily use)

The deploy kit includes automatic SQLite backups before every update, health-checked rollbacks, optional auto-updates, and one-command Tailscale HTTPS:

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault/apps/web/deploy
./kv install
./kv auto-update on
```

Want an AI agent to handle server setup for you? Start Claude Code (or another coding agent) on your server and tell it:

> *"Set up KestraVault following `apps/web/deploy/AGENT-SETUP.md`."*

See the full home-server guide (Tailscale HTTPS, Caddy/Nginx/Traefik reverse proxy, backups, restore, rollback) in [apps/web/deploy/README.md](apps/web/deploy/README.md).

### Option 3: Run on your computer (Desktop app or Web)

Requires **Node >= 22.18** and **pnpm >= 9**.

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault
pnpm install
```

- **Desktop app (macOS, Linux, Windows):**
  ```bash
  pnpm dev:desktop
  ```
  Choose **Local workspace** to keep everything private on your computer with zero Docker or server setup, or **Connect to a server** to sync with your home server (with offline asset caching).
- **Web app in dev mode:**
  ```bash
  pnpm dev
  ```
  Starts the API + collaboration server on `:3000` and the web client on `:5173`.
- **Build the macOS `.dmg` installer:**
  ```bash
  pnpm --filter @kestravault/web-desktop dist:mac
  ```
  See [apps/web-desktop/README.md](apps/web-desktop/README.md) for desktop app details.

---

## Migrate from Notion

Moving your workspace from Notion takes a few minutes and stays completely local between your browser and your server:

1. **Export from Notion:**
   - For a whole workspace: open **Settings -> General -> Export all workspace content**.
   - For a single page and its sub-pages: click **`...` -> Export** on the page.
   - Choose **HTML** (recommended for best formatting fidelity) or **Markdown & CSV**, and turn on **Include subpages**.
2. **Import into KestraVault:**
   - Click **Import** in KestraVault's sidebar.
   - Select the downloaded `.zip` file (if Notion split a large workspace into multiple parts, select all parts together).
3. **Review your pages:**
   - Pages, nested sub-pages, icons, covers, callouts, toggles, checklists, code blocks, equations, tables, images, and databases (with typed columns, colored select options, sorts, files, IDs, and relations between imported databases) are imported together in one transaction.

You can also export your entire KestraVault workspace at any time as Markdown + CSV + a lossless backup `.zip` from **Settings -> General -> Export notes from this device**.

---

## Connect AI & MCP Agents (Optional)

KestraVault works completely offline and without AI. Whenever you want AI features, open **Settings -> AI -> Models**:

- **Claude (Pro/Max subscription or API key):** Run `claude setup-token` on any computer with Claude Code installed and paste the token, or set `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_API_KEY`. In desktop **Local workspace** mode, your existing `claude /login` session works automatically.
- **ChatGPT & Grok:** Paste an OpenAI or xAI API key (or sign in with Grok) in Settings, or set `OPENAI_API_KEY` / `XAI_API_KEY`.
- **MCP Server (`/mcp`):** Create an API token under **Settings -> AI -> MCP server** to let external agents (Claude Code, Cursor, Windsurf, ChatGPT, Grok) search, read, and edit pages using your exact workspace permissions.

Built-in AI never gets shell or filesystem tools; it only calls workspace tools on your behalf.

---

## Project Layout

| Path | Description |
| --- | --- |
| `apps/web` | Web client (React + BlockNote) and server (Node, Hono, Hocuspocus/Yjs, built-in `node:sqlite`) |
| `apps/web/deploy` | Home-server deployment kit (`compose.yml`, `./kv` CLI, and `AGENT-SETUP.md`) |
| `apps/web-desktop` | Cross-platform Electron desktop app (local mode + self-hosted server shell) |
| `.agents/skills` | Repo-local agent skills for repeatable engineering workflows |
| `docs/ARCHITECTURE.md` | System architecture, invariants, and module map |
| `docs/screenshots` | Application screenshots |

More documentation:
- Architecture & invariants: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Agent index: [AGENTS.md](AGENTS.md) and [llms.txt](llms.txt)
- Full feature reference & MCP catalog: [apps/web/README.md](apps/web/README.md)
- Developer guide & recipes: [apps/web/DEVELOPING.md](apps/web/DEVELOPING.md)
- Home-server guide: [apps/web/deploy/README.md](apps/web/deploy/README.md)

---

## Contributing

Contributions from humans and AI agents are welcome. Before opening a pull request, run:

```bash
pnpm check          # typecheck, lint, test, and architectural invariant checks
pnpm smoke          # disposable local server boot + health/auth/MCP smoke test
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) for guidelines.

## Security

Please report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
