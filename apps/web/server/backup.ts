import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, db } from "./db.ts";

// ── Automatic backups ────────────────────────────────────────────────────────
// A consistent copy of the whole workspace (`VACUUM INTO`, safe while the
// server is running) on every start, so every update leaves a restore point,
// and once a day after that. Only the newest few are kept.

export const BACKUP_DIR = join(DATA_DIR, "backups");
const PREFIX = "kestravault-";
let seq = 0; // VACUUM INTO refuses an existing file, so names must never repeat

export function backupNow(keep = Number(process.env.KV_BACKUP_KEEP ?? 14)): string {
  mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(BACKUP_DIR, `${PREFIX}${stamp}-${String(seq++).padStart(4, "0")}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = readdirSync(BACKUP_DIR)
    .filter((f) => f.startsWith(PREFIX) && f.endsWith(".db"))
    .sort()
    .reverse()
    .slice(Math.max(1, keep));
  for (const f of old) rmSync(join(BACKUP_DIR, f), { force: true });
  return file;
}

export function scheduleBackups(): void {
  if (process.env.KV_BACKUPS === "0") return;
  const run = () => {
    try {
      console.log(`Backup written: ${backupNow()}`);
    } catch (err) {
      console.error("Backup failed:", err);
    }
  };
  run();
  setInterval(run, 24 * 60 * 60 * 1000).unref();
}
