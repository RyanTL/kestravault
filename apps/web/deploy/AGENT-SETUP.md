# Server setup runbook (for an AI agent)

You are an agent (e.g., Claude Code or Codex) running **on the owner's home
server**. Your job: get KestraVault running here, reachable over HTTPS on the
owner's tailnet (or reverse proxy), optionally connected to AI, and ready for
automatic backups and updates. The human guide is [README.md](README.md); this
file turns the same setup into verifiable phases.

## Over SSH

The owner usually runs you over SSH. Recommend running inside `tmux`
(`tmux new -s kv`, reattach with `tmux attach -t kv`) so a dropped connection
doesn't interrupt setup. Any 👤 **Owner** browser step (such as `tailscale up`)
works from their computer or phone.

## Rules

- **Work through the phases in order.** Run each phase's **Check** and don't
  advance until it passes.
- **Stop and ask the owner** at every 👤 **Owner** step (logins or secrets only
  they have).
- **Ask before installing system packages** (Docker, Tailscale, cron, git). Say
  what you'll install and why.
- **Never** delete or overwrite `apps/web/deploy/data/`, run
  `docker system prune --volumes`, expose port 3000 directly to the public
  internet, or print/log/commit tokens. `.env` holds secrets: never commit it.
- If a check fails, inspect `./kv logs`, fix the cause, and re-run the check.

## Phase 1: Check the machine

```bash
uname -m                       # x86_64 or aarch64/arm64
cat /etc/os-release | head -3
free -h; df -h .               # want ≥ 512 MB free RAM, ≥ 2 GB free disk
command -v docker git crontab tailscale
docker compose version
groups | grep -q docker && echo "in docker group" || echo "NOT in docker group"
```

Fix what's missing after asking the owner:

- **Docker + Compose plugin:** https://docs.docker.com/engine/install/ (or
  `curl -fsSL https://get.docker.com | sudo sh`).
- **docker group:** `sudo usermod -aG docker "$USER"`, then start a new login
  shell so cron/auto-update can run Docker without `sudo`.
- **git, cron:** install via the distro package manager (e.g.
  `sudo apt install -y git cron` on Debian/Ubuntu).
- **Tailscale (recommended for HTTPS):** `curl -fsSL https://tailscale.com/install.sh | sh`.

**If it's a laptop** (`ls /sys/class/power_supply` shows `BAT*`), offer to keep
it from suspending when the lid closes:

```bash
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nHandleLidSwitchDocked=ignore\n' \
  | sudo tee /etc/systemd/logind.conf.d/kestravault.conf
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
```

Enable Docker on boot: `sudo systemctl enable docker`.

**Check:** `docker run --rm hello-world` works without `sudo`, `docker compose version`
and `git --version` succeed, and `systemctl is-enabled docker` prints `enabled`.

## Phase 2: Install KestraVault

```bash
cd ~
[ -d kestravault ] || git clone https://github.com/RyanTL/kestravault.git
cd kestravault && git pull --ff-only
cd apps/web/deploy
./kv install
```

`./kv install` creates `.env`, prepares `data/` (owned by uid 1000 for the
unprivileged container user), pulls the public multi-arch image
`ghcr.io/ryantl/kestravault-web:latest`, starts it, and waits for `/api/health`.

> If pulling from GHCR is blocked or unavailable in this environment, build
> locally instead: `cd ~/kestravault/apps/web && cp -n .env.example .env && docker compose up -d --build`.

**Check:** `./kv status` shows the container `Up` and a `Version:` hash (not
`not responding`).

## Phase 3: HTTPS on the tailnet (or reverse proxy)

1. 👤 **Owner:** if using Tailscale and `tailscale status` shows logged out, run
   `sudo tailscale up` and approve the login link.
2. Serve KestraVault over HTTPS on the tailnet (not public):
   ```bash
   sudo tailscale serve --bg 3000
   tailscale serve status        # shows https://<host>.<tailnet>.ts.net
   ```
3. Enable secure cookies and restart:
   ```bash
   sed -i 's/^COOKIE_SECURE=.*/COOKIE_SECURE=true/' .env
   ./kv restart
   ```

**Check:** `curl -fsS https://<host>.<tailnet>.ts.net/api/health` returns
`{"ok":true,...}`. If `tailscale serve` says HTTPS isn't enabled, the owner must
enable **MagicDNS** and **HTTPS Certificates** in the Tailscale admin console.

## Phase 4: Create the owner account

👤 **Owner:** open `https://<host>.<tailnet>.ts.net` (or `http://<server>:3000`
on LAN) from a browser. The first visitor creates the **owner** account and
names the workspace.

**Check:** confirm the owner is signed in.

## Phase 5: Connect AI (optional)

Ask the owner if they want to connect Claude, ChatGPT, or Grok:

- **Claude:** 👤 **Owner** runs `claude setup-token` on any computer with Claude
  Code and pastes the `sk-ant-oat…` token in **Settings → AI → Models → Claude → Connect**
  (preferred so you never handle the secret). Alternatively they can add
  `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` to `.env` and run `./kv restart`.
- **ChatGPT / Grok:** paste an API key (or sign in to Grok) in
  **Settings → AI → Models**.

**Check:** the configured provider shows **Connected** in Settings.

## Phase 6: Automatic updates (optional)

Ask if the owner wants automatic updates from `main`:

```bash
./kv auto-update on
```

**Check:** `crontab -l` contains `kestravault-auto-update` and `./kv update`
prints `Already up to date`.

## Phase 7: Report back

Give the owner:

- The app URL and running version (`./kv status`).
- Backup location (`apps/web/deploy/data/backups/`) and a reminder to copy
  backups off-machine periodically.
- Desktop connection tip: download from **Settings → Desktop app** or choose
  **Connect to a server** with the app URL.
- Day-to-day commands: `./kv status`, `./kv logs`, `./kv backup`, `./kv restore`,
  `./kv rollback sha-<commit>`, `./kv unpin`, `./kv reset-password <email>`.

## Optional: Public AI connectors & web forms

Only run when the owner asks to connect claude.ai, ChatGPT, or Grok connectors
or share forms publicly. `./kv public on` uses Tailscale Funnel on its own port
(default `8443`, configurable via `KV_PUBLIC_PORT`) to expose **only** `/mcp`,
`/oauth/*`, OAuth discovery documents, and `/form`.

```bash
cd ~/kestravault && git pull --ff-only
cd apps/web/deploy && ./kv public on
```

Verify with `H=https://<host>.<tailnet>.ts.net:<port>`:

```bash
curl -s "$H/.well-known/oauth-authorization-server"
curl -s "$H/.well-known/oauth-protected-resource/mcp"
curl -si -X POST "$H/mcp" | head -5                          # expect 401
curl -s "$H/form/00000000-0000-0000-0000-000000000000/data"  # expect {"state":"missing"}
curl -s -o /dev/null -w "%{http_code}\n" "$H/"               # expect 404
curl -s -o /dev/null -w "%{http_code}\n" "$H/api/pages"      # expect 404
```

If `/` or `/api/pages` on the public port returns anything other than `404`, run
`./kv public off` immediately. Undo any time with `./kv public off`.
