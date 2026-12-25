import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { BACKUP_DIR, backupNow } from "./backup.ts";
import { createUser } from "./auth.ts";

describe("backups", () => {
  it("writes a readable copy of the workspace and keeps only the newest", () => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    createUser({ email: `b${stamp}@t.local`, name: "Backup", password: "password1", role: "owner" });

    const file = backupNow(2);
    const copy = new DatabaseSync(file, { readOnly: true });
    const row = copy.prepare("SELECT name FROM users WHERE email = ?").get(`b${stamp}@t.local`) as { name: string };
    copy.close();
    expect(row.name).toBe("Backup");

    backupNow(2);
    backupNow(2);
    expect(readdirSync(BACKUP_DIR).filter((f) => f.endsWith(".db"))).toHaveLength(2);
  });
});
