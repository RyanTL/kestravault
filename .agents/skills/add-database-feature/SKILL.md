---
name: add-database-feature
description: Add a new database property type or database view type across shared schema, server, query engine, MCP tools, client UI, and tests.
---

# Add a Database Property Type or View Type

Follow every layer in order so the web UI, server API, MCP tools, and offline views stay consistent.

## Checklist

1. **Shared vocabulary (`apps/web/shared/dbschema.ts`)**:
   - Add the new type to `PROPERTY_TYPES` or `VIEW_TYPES` (and relevant family predicates like `isTextLike`, `isReadOnly`, or config types).
   - Run `pnpm --filter @kestravault/web typecheck` to let TypeScript highlight exhaustive switches.
2. **Server persistence & validation (`apps/web/server/databases.ts`)**:
   - Property type: handle in `normalizeValue`, `convertValue`, `formatValue` (and `insertProperty`/`updateProperty` if it has `config` JSON).
   - View type: handle config in `cleanConfig`, `insertView`, `updateView`, `copyDatabaseSchema`, and `deleteProperty`.
   - Read-only / relation-backed properties: compute on read (`getDatabase`, `rowValues`) and filter linked rows through `visibleRows` so private rows never leak.
3. **Filters, sorts, and grouping (`apps/web/shared/dbquery.ts`, `dbgroup.ts`)**:
   - Add operators to `filterOps` and evaluation to `matchesFilter` (shared by both UI views and `query_database` MCP tool).
4. **MCP & built-in AI (`apps/web/server/mcp.ts`)**:
   - Handle in `toStored`, `describeProperty`, `propertyInput`, `VIEW_SETTINGS`, and tool input descriptions / `INSTRUCTIONS`.
   - Document any new MCP fields in `apps/web/README.md`.
5. **Client UI (`apps/web/src/database/`)**:
   - Property type: update `PROPERTY_TYPES`, `PropertyIcon`, `ValueView`, and `PropertyCell` in `src/database/cells.tsx`.
   - View type: create `<Name>View.tsx` beside `CalendarView.tsx` and wire it into `DatabaseView.tsx` (desktop + mobile layout).
6. **Importer & offline**:
   - Check Notion export/paste handling in `apps/web/src/importer/` and offline rendering in `apps/web/src/offline/`.
7. **Tests & docs**:
   - Add tests alongside `server/database-types.test.ts`, `server/mcp.test.ts`, and `src/database/query.test.ts`.
   - Update `apps/web/README.md`, `apps/web/NOTION-PARITY.md` (if present), and `apps/web/src/changelog.ts`.
   - Run `pnpm check` and `pnpm smoke`.
