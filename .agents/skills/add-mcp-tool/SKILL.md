---
name: add-mcp-tool
description: Add or update an MCP tool in KestraVault with full permission, AI chat, undo, test, and documentation parity. Use whenever changing apps/web/server/mcp.ts.
---

# Add or Change an MCP Tool

MCP tools in `apps/web/server/mcp.ts` are public API for external agents (Claude, ChatGPT, Grok, Cursor, etc.) and automatically power KestraVault's built-in chat (`server/ai-tools.ts`).

## Checklist

1. **Define the tool in `TOOLS` (`apps/web/server/mcp.ts`)**:
   - Provide `name`, `title`, and a self-contained `description` written for a model that has never seen KestraVault (what it does, what it returns, and when to prefer another tool).
   - Add a clear `description` to every property in `inputSchema`.
   - Set `annotations` to `READ`, `WRITE`, or `DESTRUCTIVE`.
   - Keep deletes non-destructive (move to Trash).
2. **Enforce permissions & live Yjs sync**:
   - Execute as `ctx.user` through `requirePage`, `canAccess`, and existing helpers so private pages, **Lock from AI** (`aiLockedIds`), and **Archive** (`archived_at`) are enforced.
   - Mutate page bodies through `ctx.editDoc` (live Yjs document), never by writing `pages.text` directly.
   - Emit SSE `broadcast(...)` notifications where neighboring routes do.
3. **Check built-in AI chat exposure (`apps/web/server/ai-tools.ts`)**:
   - Every tool in `mcp.ts` automatically reaches the built-in chat **unless** it is listed in `WITHHELD_TOOLS`.
   - If the tool is destructive or prompt-injection-sensitive (deleting columns, trashing pages, deleting comments/routines/automations), add its name to `WITHHELD_TOOLS`.
   - Never relax `BUILTIN_TOOLS` or `disallowedTools`.
4. **Wire Undo/Keep tracking (`apps/web/server/ai-changes.ts`)**:
   - If the tool modifies a page body, add it to `BODY_TOOLS`.
   - If it modifies title, location, or database row values, add it to `META_TOOLS`.
   - If it creates pages, ensure `ChangeTracker.after` records them.
5. **Update guidance & docs**:
   - Update `INSTRUCTIONS` at the top of `apps/web/server/mcp.ts` only if agents need routing guidance on when to pick the tool.
   - Add the exact tool name in backticks to the `Tools:` list in `apps/web/README.md` (enforced by `pnpm check:invariants`).
6. **Test and verify**:
   - Add unit/integration tests in `apps/web/server/mcp.test.ts` (including permission, private page, Lock from AI, and Archive cases).
   - Run `pnpm --filter @kestravault/web test -- server/mcp.test.ts server/ai-tools.test.ts` and then `pnpm check`.
