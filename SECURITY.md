# Security Policy

KestraVault handles two sensitive things directly: your **notes** and your **AI
provider API keys**. We take both seriously. This document explains how we
protect them and how to report a problem.

## Reporting a vulnerability

**Please do not open a public issue for security vulnerabilities.**

Report privately through GitHub's
[**Report a vulnerability**](https://github.com/RyanTL/kestravault/security/advisories/new)
flow (the **Security** tab → *Advisories* → *Report a vulnerability*). This opens
a private channel with the maintainers.

Please include:

- a description of the issue and its impact,
- steps to reproduce (a proof of concept if you have one),
- affected version / commit (`/api/health` shows it) and your OS.

We aim to acknowledge reports within **5 business days** and to keep you updated
as we work on a fix. We'll credit you in the advisory unless you'd rather stay
anonymous. KestraVault has no paid bug-bounty program yet — reports are handled on a
good-faith basis.

## What we consider in scope

- The workspace server and client (`apps/web`): authentication, sessions,
  page permissions, the real-time collaboration socket, and the AI endpoints.
- The desktop shell (`apps/web-desktop`).
- The home-server kit (`apps/web/deploy`).
- Anything that could expose a private page to another member, leak the Claude
  token, or let a member act as the owner.

Out of scope: issues that need an already-compromised server or machine;
vulnerabilities in Claude or other third-party services themselves.

## How KestraVault protects your data

**Accounts and sessions.**
- Passwords are hashed with scrypt and compared in constant time.
- Sessions are random tokens in an `httpOnly`, `SameSite=Lax` cookie, `Secure`
  when you serve the app over HTTPS (`COOKIE_SECURE=true`).
- Invite links work once and expire after 7 days.

**Pages.**
- Private pages are visible only to their owner. The check runs on the server,
  for every HTTP request and on the collaboration WebSocket, never just in the
  UI.
- Search and AI context are assembled on the server from pages the asking user
  can see.

**AI.**
- The Claude token is write-only: only the owner can set it, and the API never
  returns it.
- Every AI call runs with all tools disabled, so the model can't read or write
  the server's files or run commands.

**Desktop shell.**
- `contextIsolation` and the renderer sandbox are on.
- External links open in your browser, and only `http(s)` URLs are handed to
  the OS.

## Keeping your install safe

- Reach your server over Tailscale (or another VPN) instead of opening ports to
  the internet, and turn on `COOKIE_SECURE` once you use HTTPS.
- Back up `data/` somewhere off the server; `./kv backup` writes a copy.
- Only share invite links with people you trust: members can read and edit
  every non-private page.
