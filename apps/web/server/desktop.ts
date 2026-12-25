import {
  closeSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DATA_DIR, getSetting, setSetting } from "./db.ts";

// ── Desktop app installer ────────────────────────────────────────────────────
// The macOS installer (apps/web-desktop's .dmg) reaches the server two ways,
// and every member downloads it from Settings → Desktop app:
// - automatically: CI publishes each build of apps/web-desktop to GHCR, and
//   deploy/kv drops it here as auto.dmg plus an auto.json sidecar;
// - by hand: the owner uploads a .dmg (mac.dmg + the desktop_mac setting),
//   which overrides the automatic one until they remove it.
// Both live in DATA_DIR/desktop, next to the database but outside the backups.

export const DESKTOP_DIR = join(DATA_DIR, "desktop");
const MAC_FILE = () => join(DESKTOP_DIR, "mac.dmg");
const AUTO_FILE = () => join(DESKTOP_DIR, "auto.dmg");
const AUTO_META = () => join(DESKTOP_DIR, "auto.json");
const MAC_KEY = "desktop_mac";
export const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

export interface InstallerInfo {
  name: string;
  size: number;
  uploadedAt: number;
  /** The app version, e.g. "0.2.0", when the build or file name says. */
  version?: string;
  /** "auto" when deploy/kv installed it from CI's build, "upload" when the owner did. */
  source: "auto" | "upload";
}

export class InstallerError extends Error {}

/** "0.2.0" out of "KestraVault-Pages-0.2.0-arm64.dmg". */
const versionFrom = (name: string) => /\d+\.\d+\.\d+/.exec(name)?.[0];

/** The installer members get: the owner's upload if there is one, else the automatic build. */
export function macInstaller(): (InstallerInfo & { path: string }) | null {
  return uploadedMacInstaller() ?? autoMacInstaller();
}

/** The owner's uploaded installer, or null when there's none (or its file went missing). */
export function uploadedMacInstaller(): (InstallerInfo & { path: string }) | null {
  const raw = getSetting(MAC_KEY);
  if (!raw) return null;
  try {
    const info = JSON.parse(raw) as Omit<InstallerInfo, "source">;
    const version = info.version ?? versionFrom(info.name);
    return { ...info, ...(version && { version }), source: "upload", size: statSync(MAC_FILE()).size, path: MAC_FILE() };
  } catch {
    return null;
  }
}

/**
 * The installer deploy/kv fetched from CI's build: DATA_DIR/desktop/auto.dmg
 * with auto.json beside it ({ name, version, installedAt } at least). Null
 * unless both are there and the file really is a .dmg.
 */
export function autoMacInstaller(): (InstallerInfo & { path: string }) | null {
  try {
    const meta = JSON.parse(readFileSync(AUTO_META(), "utf8")) as {
      name?: unknown;
      version?: unknown;
      installedAt?: unknown;
    };
    const size = statSync(AUTO_FILE()).size;
    if (!isDmg(AUTO_FILE(), size)) return null;
    const name = cleanName(typeof meta.name === "string" ? meta.name : undefined);
    const version = typeof meta.version === "string" && meta.version ? meta.version : versionFrom(name);
    // kv writes seconds (date +%s); accept milliseconds too.
    const at = typeof meta.installedAt === "number" ? meta.installedAt : Number(meta.installedAt);
    const uploadedAt = Number.isFinite(at) && at > 0 ? (at < 1e12 ? at * 1000 : at) : statSync(AUTO_FILE()).mtimeMs;
    return { name, size, uploadedAt, ...(version && { version }), source: "auto", path: AUTO_FILE() };
  } catch {
    return null;
  }
}

/** A .dmg ends with a 512-byte "koly" trailer; anything else isn't an installer. */
function isDmg(path: string, size: number): boolean {
  if (size < 512) return false;
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(4);
    readSync(fd, buf, 0, 4, size - 512);
    return buf.toString("latin1") === "koly";
  } finally {
    closeSync(fd);
  }
}

/** A safe download name: the uploaded one if it looks like a .dmg, else a default. */
function cleanName(name: string | undefined): string {
  const base = (name ?? "").split(/[/\\]/).pop()?.replace(/[^\w.() -]/g, "").trim() ?? "";
  return /\.dmg$/i.test(base) && base.length <= 120 ? base : "KestraVault-Pages-arm64.dmg";
}

/** Streams an upload to disk, then swaps it in only if it's a whole, valid .dmg. */
export async function saveMacInstaller(body: ReadableStream<Uint8Array>, name?: string): Promise<InstallerInfo> {
  mkdirSync(DESKTOP_DIR, { recursive: true });
  const tmp = join(DESKTOP_DIR, `upload-${process.pid}-${Date.now()}.part`);
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (size > MAX_INSTALLER_BYTES) done(new InstallerError("That file is too big for an installer (over 1 GB)."));
      else done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), limit, createWriteStream(tmp));
    if (!isDmg(tmp, size)) throw new InstallerError("That isn't a macOS installer. Upload the .dmg file.");
    renameSync(tmp, MAC_FILE());
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  const clean = cleanName(name);
  const version = versionFrom(clean);
  const stored = { name: clean, size, uploadedAt: Date.now(), ...(version && { version }) };
  setSetting(MAC_KEY, JSON.stringify(stored));
  return { ...stored, source: "upload" };
}

/** Removes the owner's upload; members get the automatic build again, if there is one. */
export function removeMacInstaller(): void {
  setSetting(MAC_KEY, null);
  rmSync(MAC_FILE(), { force: true });
}

export function installerStream(path: string): ReadableStream<Uint8Array> {
  return Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>;
}
