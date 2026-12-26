---
name: verify-and-ship
description: Run KestraVault's full verification gate, local server smoke test, diff/doc audit, and prepare a clean PR. Use before finishing any code or config change.
---

# Verify and Ship

Follow this exact sequence before declaring work done or opening a pull request.

## 1. Run focused tests first

While iterating, run the smallest relevant test file(s):

```bash
pnpm --filter @kestravault/web test -- server/<file>.test.ts
pnpm --filter @kestravault/web-desktop test
```

## 2. Run the full verification gate

```bash
pnpm check
pnpm smoke
```

- `pnpm check` runs `typecheck`, `lint`, `test`, and `check:invariants` across every workspace package.
- `pnpm smoke` boots `apps/web/server/index.ts` against a fresh temporary `DATA_DIR` with `KV_AI_MOCK=1` and verifies `/api/health`, auth rejection on `/api/pages`, and auth rejection on `/mcp`.
- If you changed client build/bundling (`apps/web/src/`, `vite.config.ts`, `package.json`), also run `pnpm build`.

## 3. Audit the diff before staging

```bash
git status --short
git diff --stat
```

Verify:
- No real secrets, tokens, `.env` files, or personal hostnames are included.
- Every behavior, MCP tool, command, or rule change updates the corresponding doc (`AGENTS.md`, `apps/web/README.md`, `apps/web/DEVELOPING.md`).
- User-visible changes have an entry at the top of `RELEASES` in `apps/web/src/changelog.ts`.
- Database changes in `apps/web/server/db.ts` are strictly additive.

## 4. Stage by name and open a scoped PR

- **Never** run `git add -A` or `git add .` — stage explicit file paths.
- Use a scoped Conventional Commit message and PR title (`feat(web): …`, `fix(web-desktop): …`, `docs: …`, `ci: …`, `chore: …`).
- Fill out `.github/PULL_REQUEST_TEMPLATE.md` with exact verification evidence so human and AI reviewers can audit cleanly.
