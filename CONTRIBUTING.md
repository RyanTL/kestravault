# Contributing to KestraVault

Thanks for your interest! KestraVault is open source and contributions, from
humans and AI agents alike, are welcome.

## Before you start

- Read **[AGENTS.md](AGENTS.md)**: the single source of truth for how anyone
  (Claude Code, Codex, or a human) works in this repo.
- Read **[apps/web/README.md](apps/web/README.md)** for the product and how it's
  built, and **[apps/web/DEVELOPING.md](apps/web/DEVELOPING.md)** for how to run
  it locally and the recipes for common changes.
- For anything beyond a small fix, **open an issue first** so we can agree on the
  approach before you build.

## Development setup

Requires **Node ≥ 22.18** and **pnpm ≥ 9**.

```bash
pnpm install
pnpm dev:server         # API + collaboration on :3000
pnpm dev:client         # Vite on :5173 (proxies /api and /collab)
pnpm dev:desktop        # or: the desktop app with a local workspace
```

| Command | What it does |
|---|---|
| `pnpm build` | Build every app (turborepo). |
| `pnpm typecheck` | Type-check every app. **Must pass before a PR.** |
| `pnpm lint` | ESLint. **Must pass before a PR.** |
| `pnpm test` | Run the test suites. **Must pass before a PR.** |
| `pnpm format` | Apply Prettier formatting. |

## Pull requests

- **One scoped change per PR.** Keep them small and easy to review.
- Use **[Conventional Commits](https://www.conventionalcommits.org/)**
  (`feat(web): …`, `fix(web-desktop): …`, `docs: …`).
- Make sure `pnpm typecheck`, `pnpm lint`, and `pnpm test` pass. CI runs all
  three on every PR, and builds and smoke-tests the Docker image.
- Match the surrounding code: comment density, naming, and idiom.
- Keep database changes additive (new tables and columns only), so a server can
  roll back to an older build without losing data.

## Security

Please **don't** file security vulnerabilities as public issues. See
[SECURITY.md](SECURITY.md) for private reporting.

## License

By contributing, you agree that your contributions are licensed under the
project's [MIT License](LICENSE).
