---
name: review-pr
description: Review a pull request or local diff against KestraVault's security, permission, database, AI sandbox, and architecture invariants.
---

# Review a KestraVault PR or Diff

Use this rubric when reviewing changes (whether written by a human or an AI agent). Prioritize real bugs, security holes, and rollback hazards over style nitpicks.

## 1. Security & Permission Checks (Blocker if violated)
- **Server-side auth:** Does every new or modified HTTP route sit behind session auth (or intentionally justify being public, with rate limiting and strict scoping)?
- **Page access:** Do all reads/writes check `canAccess` / `requirePage` / `visibleRows` on the server (including `/collab` WS, `/mcp`, search, backlinks, files, and relations)?
- **Private pages:** Can a non-owner infer existence, title, or content of a private page through search, backlinks, rollups, error messages, or AI context?
- **Lock from AI & Archive:** Are locked pages restricted to title-only for AI/MCP, and archived pages completely invisible to AI/MCP?
- **Secrets:** Are any tokens, API keys, or `.env` values logged, returned by an API, or committed?
- **AI sandbox:** Do `server/ai.ts` and `server/ai-tools.ts` keep all built-in Claude Code tools disabled and destructive tools in `WITHHELD_TOOLS`?
- **Electron security (`apps/web-desktop`):** Do `contextIsolation`, renderer `sandbox`, and `http(s)`-only `openExternal` checks remain intact?

## 2. Data Integrity & Rollback Safety (Blocker if violated)
- **Additive SQLite schema:** Are changes in `apps/web/server/db.ts` strictly additive (no `DROP`/`RENAME`, new columns nullable or with defaults, `PRAGMA table_info` guarded)?
- **Yjs source of truth:** Do server-side body edits go through `editDoc` rather than mutating `pages.text` directly?
- **SSE broadcast:** Do mutations notify other connected clients via `broadcast(...)`?

## 3. Runtime & Compatibility
- **Node native TS:** Does `apps/web/server/` and `apps/web/shared/` use only erasable syntax (no `enum`, `namespace`, parameter properties) and explicit `.ts` extensions on relative imports?
- **Offline & mobile:** Does the change gracefully degrade offline and work on phone-sized viewports / iOS `nativeShell.ts`?

## 4. Verification & Hygiene
- Did the author run `pnpm check` and `pnpm smoke` (and `pnpm build` if client/build changed)?
- Are tests added for new logic and edge cases (using unique test user emails)?
- Are docs (`README.md`, `AGENTS.md`, `DEVELOPING.md`, `src/changelog.ts`) updated in the same change?
- Is the diff tightly scoped to one task without stray untracked or unrelated files?
