# AGENTS.md — `apps/web-desktop`

Scoped instructions for the Electron desktop shell. Read root
[`../../AGENTS.md`](../../AGENTS.md) and [`README.md`](README.md) first.

## Commands

```bash
pnpm --filter @kestravault/web-desktop lint
pnpm --filter @kestravault/web-desktop test        # node --test "*.test.js"
KV_PAGES_USER_DATA="$(mktemp -d)" pnpm --filter @kestravault/web-desktop dev
pnpm --filter @kestravault/web-desktop dist:mac    # Apple Silicon .dmg
```

## Structure

- Plain ESM JavaScript (no TypeScript build step); keep JSDoc clear.
- `main.js` — Electron main process, local workspace server launcher (via `ELECTRON_RUN_AS_NODE=1`), window & menu lifecycle, `kestravault-pages://` deep-link handling.
- `preload.cjs` — narrow `contextBridge` API exposed to renderer.
- `links.js` (`links.test.js`) — `kestravault-pages://` URL parsing & validation.
- `app-cache.js` (`app-cache.test.js`) — offline cached web client with rollback to previous good build.
- `build/stage-web.mjs` — stages `apps/web` server + built client into `out/web` for packaging (deliberately strips the ~200 MB bundled Claude Code binary so the app uses the computer's own `claude`).

## Area invariants

1. **Renderer security:** Keep `contextIsolation: true` and renderer `sandbox: true`. Never expose Node/Electron primitives directly to web content.
2. **External links & protocol handling:** Only pass `http:` / `https:` URLs to `shell.openExternal`. Always confirm before switching servers from a `kestravault-pages://connect` link.
3. **Cache boundary:** Never cache `/api`, `/collab`, `/mcp`, or `/oauth` responses in `app-cache.js`, and never include cookies in asset cache requests.
4. **Packaging check:** Never bundle `@anthropic-ai/claude-agent-sdk-darwin-arm64` inside `out/web` (verified by `.github/workflows/desktop-release.yml`).
5. **Releasing:** Bumping `version` in `apps/web-desktop/package.json` on `main` publishes the updated `.dmg` to GHCR via `.github/workflows/desktop-release.yml`.
