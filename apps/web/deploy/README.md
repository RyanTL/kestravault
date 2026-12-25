# Run KestraVault on your home server

This folder is everything your server needs. It runs the prebuilt multi-arch
container image (`linux/amd64` and `linux/arm64`) published from `main`, with
automatic backups and rollback on updates.

Your data stays in `./data` next to `compose.yml` and survives every update.

> **Using an AI agent on your server?** Start Claude Code (or another coding
> agent) on the server and tell it: *"Set up KestraVault following
> `apps/web/deploy/AGENT-SETUP.md`."* It runs each step below, verifies it, and
> pauses only for steps that need your login.

## What you need

- A Linux machine (**x86-64 or ARM64** — a mini-PC, old laptop, Raspberry Pi
  4/5, or VPS) with [Docker](https://docs.docker.com/engine/install/) and the
  Compose plugin. ~512 MB of free RAM is plenty.
- [Tailscale](https://tailscale.com/download) on the server and your devices
  for zero-config HTTPS and remote access with no open ports (optional — any
  reverse proxy such as Caddy, Traefik, or Nginx works too).

### Keeping an old laptop awake

A laptop suspends when you close the lid, taking the server offline. Keep it
awake and plugged in (the battery doubles as a small UPS):

```bash
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nHandleLidSwitchDocked=ignore\n' \
  | sudo tee /etc/systemd/logind.conf.d/kestravault.conf
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

The lid setting applies after the next reboot; masking the sleep targets stops
suspends right away.

## 1. Install

```bash
git clone https://github.com/RyanTL/kestravault.git
cd kestravault/apps/web/deploy
./kv install
```

Open `http://<server>:3000`. The first visitor creates the **owner** account
and names the workspace.

> **Prefer to build from source instead of pulling the prebuilt image?**
> ```bash
> cd kestravault/apps/web
> cp .env.example .env
> docker compose up -d --build
> ```

## 2. HTTPS and remote access

### Option A: Tailscale (recommended, no open ports)

```bash
sudo tailscale serve --bg 3000
```

Your workspace is now live at `https://<server>.<tailnet>.ts.net` on every
device in your tailnet. Enable secure cookies and restart:

```bash
sed -i 's/^COOKIE_SECURE=.*/COOKIE_SECURE=true/' .env && ./kv restart
```

### Option B: Caddy / Nginx / Traefik

Proxy HTTPS traffic (including WebSockets on `/collab`) to
`http://127.0.0.1:3000`, set `COOKIE_SECURE=true` in `.env`, and run
`./kv restart`.

For the **desktop app**, open **Settings → Desktop app** in the web app to
download the macOS installer and click **Open in app** to connect it to your
server (or choose **Connect to a server** in the desktop app and paste the URL).

## 3. Connect AI (optional)

Open **Settings → AI → Models** in the app and connect any combination of:

- **Claude (Pro/Max subscription or API key):** on any computer with Claude Code
  installed, run `claude setup-token` and paste the printed token
  (`sk-ant-oat…`) under **Claude → Connect** (or set `CLAUDE_CODE_OAUTH_TOKEN`
  or `ANTHROPIC_API_KEY` in `.env` and run `./kv restart`).
- **ChatGPT (OpenAI):** paste an API key from
  [platform.openai.com/api-keys](https://platform.openai.com/api-keys) (or set
  `OPENAI_API_KEY` in `.env`).
- **Grok (xAI):** sign in with your plan or paste an API key from
  [console.x.ai](https://console.x.ai) (or set `XAI_API_KEY` in `.env`).

## 4. Automatic updates (optional)

```bash
./kv auto-update on
```

Every 5 minutes the server checks for a newer image on `main`:

1. Backs up the SQLite database to `data/backups/`.
2. Starts the new container.
3. If the health check doesn't pass within ~90 seconds, automatically rolls back
   to the previous build and skips the failing image.

Each update also fetches the latest macOS desktop installer
(`ghcr.io/ryantl/kestravault-desktop:latest`) into `data/desktop/auto.dmg` so
**Settings → Desktop app** stays current. Set `KV_DESKTOP_IMAGE=off` in `.env`
to disable that.

Prefer manual updates? Leave auto-update off and run `./kv update` whenever you
want.

## 5. External AI connectors & public web forms (optional)

Claude, ChatGPT, and Grok web/desktop/mobile apps reach MCP connectors from
their own servers, and public forms need a public URL. With Tailscale Funnel,
you can publish **only** `/mcp`, the OAuth sign-in pages, and `/form` on port
8443 while keeping the rest of your workspace private on your tailnet:

```bash
./kv public on
```

If port 8443 is already in use, pick another Funnel port (`443`, `8443`, or
`10000`), e.g. `echo KV_PUBLIC_PORT=10000 >> .env`, and run `./kv public on`
again.

Connect your external client using the printed URL
(`https://<server>.<tailnet>.ts.net:8443/mcp`, also shown under
**Settings → AI → MCP server**):

- **Claude:** claude.ai → Settings → Connectors → Add custom connector.
- **ChatGPT:** Settings → Apps & Connectors → Advanced → Developer mode →
  create an OAuth connector.
- **Grok:** grok.com/connectors → New Connector → Custom.
- **Bearer-token agents (Claude Code, Cursor, xAI API, etc.):** create a token
  under **Settings → AI → MCP server** and send `Authorization: Bearer <token>`.

Turn public endpoints off any time with `./kv public off`.

## Day-to-day commands

| Command | What it does |
| --- | --- |
| `./kv status` | Running version, desktop installer version, auto-update status, recent updates |
| `./kv update` | Update now (backs up first, rolls back automatically on failure) |
| `./kv auto-update on\|off` | Toggle automatic updates via cron |
| `./kv logs` | Follow container logs |
| `./kv backup` | Write a consistent SQLite backup to `data/backups/` |
| `./kv restore [file]` | List backups or restore one (backs up current data first) |
| `./kv rollback sha-<commit>` | Pin an earlier image tag; `./kv unpin` returns to `latest` |
| `./kv public on\|off` | Toggle Tailscale Funnel for `/mcp`, OAuth, and shared `/form` links |
| `./kv reset-password <email>` | Print a one-time 24h password reset link for a locked-out owner |
| `./kv restart` | Recreate the container to apply `.env` changes |

## Backups

- The app writes a backup on every startup and every 24 hours, keeping the
  newest 14 (`KV_BACKUP_KEEP`).
- `./kv update` writes an extra backup right before switching versions.
- Copy `data/backups/` off-box periodically (another machine, NAS, or cloud
  backup) so a failed disk doesn't take both data and backups.
