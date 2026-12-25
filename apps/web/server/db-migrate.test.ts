import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { dropTypeChecks } from "./db-migrate.ts";

// The schema as the first builds created it, CHECK constraints included.
const OLD_SCHEMA = `
CREATE TABLE IF NOT EXISTS pages (id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS databases (
  page_id TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS db_properties (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES databases(page_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'person')),
  options TEXT NOT NULL DEFAULT '[]',
  position REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS db_properties_db ON db_properties(database_id);
CREATE TABLE IF NOT EXISTS db_values (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  property_id TEXT NOT NULL REFERENCES db_properties(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  PRIMARY KEY (page_id, property_id)
);
CREATE TABLE IF NOT EXISTS db_views (
  id TEXT PRIMARY KEY,
  database_id TEXT NOT NULL REFERENCES databases(page_id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('table', 'board')),
  config TEXT NOT NULL DEFAULT '{}',
  position REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS db_views_db ON db_views(database_id);
`;

function oldDatabase(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(OLD_SCHEMA);
  db.exec(`
    INSERT INTO pages VALUES ('db1'), ('row1');
    INSERT INTO databases VALUES ('db1', 1);
    INSERT INTO db_properties VALUES ('p1', 'db1', 'Status', 'select', '[{"id":"a","name":"Done"}]', 1);
    INSERT INTO db_values VALUES ('row1', 'p1', '"a"');
    INSERT INTO db_views VALUES ('v1', 'db1', 'Table', 'table', '{}', 1);
  `);
  return db;
}

describe("dropTypeChecks", () => {
  it("lets new property and view types in without losing a row", () => {
    const db = oldDatabase();
    expect(() => db.exec("INSERT INTO db_properties VALUES ('p2', 'db1', 'Link', 'url', '[]', 2)")).toThrow();

    dropTypeChecks(db);

    db.exec("INSERT INTO db_properties VALUES ('p2', 'db1', 'Link', 'url', '[]', 2)");
    db.exec("INSERT INTO db_views VALUES ('v2', 'db1', 'Calendar', 'calendar', '{}', 2)");
    expect(db.prepare("SELECT name, type FROM db_properties ORDER BY position").all()).toEqual([
      { name: "Status", type: "select" },
      { name: "Link", type: "url" },
    ]);
    expect(db.prepare("SELECT page_id, property_id, value FROM db_values").all()).toEqual([
      { page_id: "row1", property_id: "p1", value: '"a"' },
    ]);
    expect(db.prepare("SELECT id FROM db_views ORDER BY position").all()).toEqual([{ id: "v1" }, { id: "v2" }]);
  });

  it("keeps indexes, foreign keys and cascades working", () => {
    const db = oldDatabase();
    dropTypeChecks(db);

    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'db_%'").all();
    expect(indexes.map((i) => (i as { name: string }).name).sort()).toEqual(["db_properties_db", "db_views_db"]);
    expect((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

    // Deleting a property still removes its values: the child table kept pointing at db_properties.
    db.exec("DELETE FROM db_properties WHERE id = 'p1'");
    expect(db.prepare("SELECT COUNT(*) AS n FROM db_values").get()).toEqual({ n: 0 });
  });

  it("is a no-op on a database that has no constraint, and when run twice", () => {
    const db = oldDatabase();
    dropTypeChecks(db);
    const after = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'db_properties'").get();
    dropTypeChecks(db);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'db_properties'").get()).toEqual(after);
  });
});
