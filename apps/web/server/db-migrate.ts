import type { DatabaseSync } from "node:sqlite";

// ── Schema migrations that can't be a plain ALTER TABLE ──────────────────────

/**
 * Early builds pinned `type` on db_properties and db_views to a fixed list with
 * a CHECK constraint, which SQLite can't alter. Adding a property or view type
 * needs it gone, so rebuild each such table without the constraint, following
 * SQLite's documented procedure: foreign keys off (so dropping the table
 * doesn't cascade into db_values), copy every row, swap, restore the indexes.
 * Columns and data are untouched, so an older build still reads the tables.
 * Tables created fresh have no constraint and are skipped.
 */
export function dropTypeChecks(db: DatabaseSync): void {
  const check = /\s*CHECK\s*\(\s*type\s+IN\s*\([^)]*\)\s*\)/i;
  const stale = ["db_properties", "db_views"].filter((table) => {
    const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as
      | { sql: string }
      | undefined;
    return !!row && check.test(row.sql);
  });
  if (!stale.length) return;

  db.exec("PRAGMA foreign_keys = OFF"); // a no-op inside a transaction, so set it first
  try {
    for (const table of stale) {
      const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
        sql: string;
      };
      const indexes = (
        db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all(table) as {
          sql: string;
        }[]
      ).map((r) => r.sql);
      const rebuilt = sql
        .replace(check, "")
        .replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?"?\w+"?/i, `CREATE TABLE ${table}__new`);
      db.exec("BEGIN");
      try {
        db.exec(rebuilt);
        db.exec(`INSERT INTO ${table}__new SELECT * FROM ${table}`);
        db.exec(`DROP TABLE ${table}`);
        db.exec(`ALTER TABLE ${table}__new RENAME TO ${table}`);
        for (const index of indexes) db.exec(index);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    const broken = db.prepare("PRAGMA foreign_key_check").all();
    if (broken.length) throw new Error(`foreign key check failed after migrating (${broken.length} rows)`);
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}
