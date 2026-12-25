# KestraVault — desktop

A native desktop window for the KestraVault workspace in [`apps/web`](../web/README.md).
It doesn't fork the UI: the same app runs inside Electron, with native touches
(hidden title bar, draggable header, app menu, external links in your browser).

On first launch you choose:

- **Local workspace.** The app starts the workspace server itself on
  `127.0.0.1` with Electron's bundled Node (24: built-in SQLite and TypeScript
  type stripping), so you don't need a separate Node install. Data is stored in
  `~/Library/Application Support/KestraVault Pages/workspace` on macOS (or your
  OS app-data directory; open via File → Show Local Data Folder). The AI runs
  this computer's own Claude Code (the app doesn't bundle a copy, keeping the
  installer over 200 MB lighter), so install it from
  [claude.com/claude-code](https://claude.com/claude-code) to use Claude locally
  (or add an OpenAI / xAI / Anthropic API key in Settings → AI → Models).
  It uses that install's login (`claude /login`), which means your Claude
  subscription, or a token pasted in Settings → AI → Models. The app finds
  `claude` through your login shell's `PATH` and the usual install locations
  (`server/ai.ts`).
- **Connect to a server.** Your self-hosted instance (see `apps/web`), for real-time
  collaboration with others. Recent servers are remembered.

Switch at any time with **File → Switch Workspace… (⌘⇧O)**.

## Getting it from your server

A server's **Settings → Desktop app** offers the `.dmg` for download and an
**Open in app** link,
`kestravault-pages://connect?server=<that server>`, that opens the installed
app already connected to it. Any web page could send such a link, so the app
asks before it switches servers. The scheme is declared in `Info.plist`
(`protocols` in `electron-builder.yml`) and registered at runtime; parsing is
in `links.js` (tests: `links.test.js`).

The `.dmg` gets there by itself: a push to `main` that changes this folder
runs `.github/workflows/desktop-release.yml`, which builds and smoke-tests it
on an Apple Silicon runner and publishes it to GHCR as
`ghcr.io/ryantl/kestravault-desktop:latest` (and `sha-<commit>`). A home
server running `apps/web/deploy/kv` pulls that within its next update (about
5 minutes with auto-update on). So shipping a new version is: bump `version`
in `package.json`, push to `main`. The owner can still upload a `.dmg` by
hand in Settings to override it.

## Offline: the cached app

When connected to a server, the app keeps a copy of that server's web client
(its `index.html` and hashed `/assets/*`) in `app-cache/` in the app data
folder, one folder per server. A build is copied once it has run fine for ten
seconds, and the one before it is kept too.

- **Server unreachable:** instead of the connect screen, the window opens the
  cached app with an "Offline — showing the cached app" note, and polls the
  server; once it's back the note says so (with a Reload button). On the very
  first connection there's no copy yet, so you get the connect screen as before.
- **A new server build crashes or fails right after loading:** the previous
  cached build runs instead. If a cached build itself fails, it's dropped and
  the one before it is used.

Only the client is cached: requests go out without cookies, only plain `200`s
from the configured server are stored, and `/api`, `/collab`, `/mcp` and OAuth
paths are never cached here; while showing the cached app they still go to the
server, and the web app answers them from the workspace copy it keeps on this
computer ([`apps/web/src/offline`](../web/src/offline)), so pages, the sidebar
and databases keep working and edits sync once the server is back. Logic and tests: `app-cache.js`,
`app-cache.test.js` (`pnpm --filter @kestravault/web-desktop test`).

## Run

```bash
pnpm install
pnpm --filter @kestravault/web-desktop dev     # builds the web client, then opens the app
```

`KV_PAGES_USER_DATA=/some/dir` points the app at a separate data folder (handy for testing).

## Installer (macOS)

```bash
pnpm --filter @kestravault/web-desktop dist:mac   # on an Apple Silicon Mac
```

`build/stage-web.mjs` builds the web client and copies `apps/web`'s server with
its locked production dependencies into `out/web`, minus what never runs (the
Agent SDK's Claude Code binary and its type-only peer packages, type
declarations, source maps, docs); electron-builder ships that as
`Contents/Resources/web` (where the shell looks when packaged) and writes
`dist/KestraVault-<version>-arm64.dmg`, recompressed with LZMA
(`build/after-artifact.cjs`). Only Electron's English resources are included. The arm64 build runs on every
Apple Silicon Mac (M1 and later) with macOS 12 or newer.

There's no Apple Developer certificate, so the app is ad-hoc signed
(`build/after-pack.cjs`). The first launch says Apple couldn't verify it:
close that, then **System Settings → Privacy & Security → Open Anyway**.
