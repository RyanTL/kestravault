---
name: add-db-migration
description: Add a rollback-safe additive SQLite table or column in apps/web/server/db.ts. Use before changing the database schema.
---

# Add an Additive SQLite Migration

Home servers auto-update from `main` and automatically roll back to the previous image if a new build fails health checks. An older build **must** still be able to read a database written by a newer build.

## Rules

1. **New tables:** Add `CREATE TABLE IF NOT EXISTS <name> (...)` and `CREATE INDEX IF NOT EXISTS ...` in `apps/web/server/db.ts`.
2. **New columns:** Add an `ALTER TABLE <table> ADD COLUMN <col> <type>` guarded by a `PRAGMA table_info(<table>)` check (following the existing pattern in `apps/web/server/db.ts`).
3. **Defaults & nullability:** Every added column MUST be nullable or have a `DEFAULT` value so older builds inserting rows without knowing the column continue to succeed.
4. **Forbidden operations in `db.ts`:** Never `DROP TABLE`, `DROP COLUMN`, `RENAME TABLE`, or `RENAME COLUMN` (enforced by `pnpm check:invariants`).
5. **Database property / view types need no migration:** `db_properties.type` and `db_views.type` have no `CHECK` constraint; validate new types in `apps/web/shared/dbschema.ts` and `apps/web/server/databases.ts`.
6. **Verify:**
   - Ensure `pnpm --filter @kestravault/web test` passes (Vitest runs against real SQLite files in per-worker `DATA_DIR`s).
   - Run `pnpm check` and `pnpm smoke` to confirm fresh-database boot succeeds.
