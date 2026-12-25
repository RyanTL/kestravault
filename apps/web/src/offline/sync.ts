import * as Y from "yjs";
import type { Page } from "../api";
import { docToken } from "../../shared/docversion.ts";
import { savePreviews } from "../linkPreviews";
import { openCollab } from "../editor/collabConnection";
import { clearPageCache, openPageCache, unsyncedPages } from "../editor/pageCache";
import { idbDel, idbGet, idbSet } from "./db";
import { FILES_CACHE, currentUser, offlineRequest, onPagesFromServer, pendingPages, sendDirect } from "./net";

// The full offline copy. Each time the server sends the page list, this saves
// every page body that changed since it was last saved (into the same
// y-indexeddb caches the editor opens, editor/pageCache.ts) and each page's
// text for offline search; every few minutes it also refreshes each database
// and My Tasks, and downloads every image and file it doesn't have yet into
// the service worker's file cache, so the copy is the whole workspace. Bodies merge as CRDTs, so saving the server's state over a
// copy with offline edits loses nothing.
//
// It also sends offline edits to pages that weren't opened again once the
// server came back: those live only in the page's cache until an editor (or
// this) connects and syncs it.

/** Fired on window as the copy fills in, with the latest SyncProgress as `detail`. */
export const SYNC_PROGRESS = "kv-offline-sync";

export interface SyncProgress {
  /** Page bodies saved on this device. */
  saved: number;
  /** Pages the workspace has (that this user can open). */
  total: number;
  running: boolean;
  /** Images and files saved on this device, of the ones the workspace has. */
  filesSaved: number;
  filesTotal: number;
  /** When the copy last caught up with the server. */
  at: number | null;
}

const BATCH = 50;
const DATABASE_EVERY = 5 * 60_000;
const FILES_EVERY = 5 * 60_000;
/** Files downloaded at once. */
const FILE_LANES = 3;

let progress: SyncProgress = { saved: 0, total: 0, filesSaved: 0, filesTotal: 0, running: false, at: null };
export const syncProgress = (): SyncProgress => progress;
function report(patch: Partial<SyncProgress>) {
  progress = { ...progress, ...patch };
  window.dispatchEvent(new CustomEvent(SYNC_PROGRESS, { detail: progress }));
}

let running: Promise<void> | null = null;
let again: { user: string; pages: Page[] } | null = null;
let databasesAt = 0;
let filesAt = 0;

/** Start keeping the full copy (once per app start). */
export function startOfflineSync(): void {
  if (typeof window === "undefined") return;
  // Ask the browser not to clear this site's storage when space runs low.
  void navigator.storage?.persist?.().catch(() => false);
  onPagesFromServer((user, data) => {
    again = { user, pages: [...data.pages, ...(data.archived ?? [])] };
    running ??= drain().finally(() => (running = null));
  });
}

async function drain() {
  while (again) {
    const next = again;
    again = null;
    await syncOnce(next.user, next.pages).catch((err) => console.warn("Offline copy:", err));
  }
}

// v2: pages made from Markdown and never opened used to come back with no body
// (the server now builds one), so each device fetches every body again once.
const syncedKey = (user: string) => `synced2:${user}`;

/** The v1 list with every body marked stale, so pages gone since are still dropped. */
async function syncedBeforeV2(user: string): Promise<Record<string, number>> {
  const old = (await idbGet<Record<string, number>>(`synced:${user}`)) ?? {};
  await idbDel(`synced:${user}`);
  return Object.fromEntries(Object.keys(old).map((id) => [id, -1]));
}

/** The synced blocks saved with each page: page id → block ids. */
const blocksKey = (user: string) => `syncedBlocks:${user}`;

/** Drop the copies of synced blocks no page this user can open has the original of any more. */
async function dropBlocks(user: string, ids: string[], blocks: Record<string, string[]>) {
  const kept = new Set(Object.values(blocks).flat());
  const unsent = new Set(unsyncedPages(user));
  for (const id of ids) {
    if (kept.has(id) || unsent.has(`synced:${id}`)) continue;
    await clearPageCache(user, `synced:${id}`);
    await idbDel(`r:${user}:/api/synced/${id}`);
  }
}

async function syncOnce(user: string, pages: Page[]) {
  const synced = (await idbGet<Record<string, number>>(syncedKey(user))) ?? (await syncedBeforeV2(user));
  const blocks = (await idbGet<Record<string, string[]>>(blocksKey(user))) ?? {};
  const pending = pendingPages();
  const live = pages.filter((p) => !pending.has(p.id));
  const need = live.filter((p) => (synced[p.id] ?? -1) < p.updatedAt);
  report({ total: live.length, saved: live.length - need.length, running: need.length > 0 });

  /** Outside addresses on the pages that changed: what they lead to is kept too. */
  const links: string[] = [];
  for (let i = 0; i < need.length; i += BATCH) {
    if (currentUser() !== user) return;
    const ids = need.slice(i, i + BATCH).map((p) => p.id);
    const { docs } = (await sendDirect("POST", "/api/sync/docs", { ids, editor: docToken() }, 60_000)) as {
      docs: { id: string; state: string; text: string; updatedAt: number; links?: string[]; synced?: { id: string; state: string; info: unknown }[] }[];
    };
    for (const d of docs) {
      await saveBody(user, d.id, fromBase64(d.state));
      await idbSet(`t:${user}:${d.id}`, d.text);
      // The synced blocks whose original is on it, wherever they show (synced.ts reads the second).
      for (const s of d.synced ?? []) {
        await saveBody(user, `synced:${s.id}`, fromBase64(s.state));
        await idbSet(`r:${user}:/api/synced/${s.id}`, { synced: s.info });
      }
      links.push(...(d.links ?? []));
      const before = blocks[d.id] ?? [];
      if (d.synced?.length) blocks[d.id] = d.synced.map((s) => s.id);
      else delete blocks[d.id];
      await dropBlocks(user, before, blocks);
      synced[d.id] = d.updatedAt;
    }
    await idbSet(syncedKey(user), synced);
    await idbSet(blocksKey(user), blocks);
    report({ saved: progress.saved + ids.length });
  }

  // Pages this user can no longer open (deleted, or made private by someone else): drop their copy.
  const visible = new Set(live.map((p) => p.id));
  const gone = Object.keys(synced).filter((id) => !visible.has(id));
  for (const id of gone) {
    await clearPageCache(user, id);
    await idbDel(`t:${user}:${id}`);
    delete synced[id];
    const inside = blocks[id] ?? [];
    delete blocks[id];
    await dropBlocks(user, inside, blocks);
  }
  if (gone.length) {
    await idbSet(syncedKey(user), synced);
    await idbSet(blocksKey(user), blocks);
  }

  // Database values and My Tasks don't show in page dates, so refresh them now and then.
  if (Date.now() - databasesAt > DATABASE_EVERY) {
    databasesAt = Date.now();
    for (const p of live) if (p.isDatabase && currentUser() === user) await offlineRequest("GET", `/api/databases/${p.id}`).catch(() => {});
    await offlineRequest("GET", "/api/tasks").catch(() => {});
    await offlineRequest("GET", "/api/members").catch(() => {});
  }

  await sendOfflineEdits(user, visible);

  // Not waited for: a site can take its time to answer.
  if (links.length) void savePreviews([...new Set(links)]).catch((err) => console.warn("Offline link previews:", err));

  // Last, since it can take a while: offline edits shouldn't wait on photos.
  if (Date.now() - filesAt > FILES_EVERY) {
    filesAt = Date.now();
    await saveFiles(user).catch((err) => console.warn("Offline files:", err));
  }
  report({ running: false, at: Date.now(), saved: live.length, total: live.length });
}

/**
 * Download every image and file this user can open that the device doesn't
 * have yet, into the cache the service worker answers /api/files/* from
 * (sw.js), so they show with no server. Files never change once uploaded, so
 * one already saved is never fetched again. Ones on pages gone since are
 * left; signing out clears the cache.
 */
async function saveFiles(user: string) {
  if (typeof caches === "undefined") return;
  const { files } = (await sendDirect("GET", "/api/sync/files", undefined, 60_000)) as { files: { id: string }[] };
  const cache = await caches.open(FILES_CACHE);
  const key = (id: string) => `${location.origin}/api/files/${id}`;
  const missing: string[] = [];
  for (const f of files) if (!(await cache.match(key(f.id)))) missing.push(f.id);
  let saved = files.length - missing.length;
  report({ filesSaved: saved, filesTotal: files.length });

  let next = 0;
  let failed = false;
  const lane = async () => {
    while (next < missing.length && !failed && currentUser() === user) {
      const id = missing[next++]!;
      let res: Response;
      try {
        res = await fetch(`/api/files/${id}`, { credentials: "same-origin" });
      } catch {
        failed = true; // the server stopped answering: the rest wait for the next sync
        return;
      }
      if (res.status !== 200 || res.redirected) {
        void res.body?.cancel();
        continue;
      }
      // The service worker saves what it fetches; without one, save it here.
      if (navigator.serviceWorker?.controller) void res.body?.cancel();
      else await cache.put(key(id), res);
      report({ filesSaved: ++saved });
    }
  };
  await Promise.all(Array.from({ length: FILE_LANES }, lane));
  if (failed) filesAt = 0;
}

/** Merge the server's state of a page into its cache on this device. */
async function saveBody(user: string, pageId: string, state: Uint8Array) {
  if (state.byteLength <= 2) return; // an empty doc: nothing to keep yet
  const doc = new Y.Doc();
  const cache = openPageCache(user, pageId, doc);
  if (!cache) return;
  try {
    await cache.loaded;
    Y.applyUpdate(doc, state, "offline-sync");
    // y-indexeddb writes the update in its own transaction; let it land before closing.
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    cache.destroy();
    doc.destroy();
  }
}

/** Connect each page (and synced block, "synced:<id>") holding unsent offline edits just long enough for the server to take them. */
async function sendOfflineEdits(user: string, visible: Set<string>) {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/collab`;
  for (const pageId of unsyncedPages(user)) {
    const synced = pageId.startsWith("synced:");
    if (currentUser() !== user || !(synced || visible.has(pageId))) continue;
    const doc = new Y.Doc();
    const cache = openPageCache(user, pageId, doc);
    if (!cache) continue;
    await cache.loaded;
    const connection = openCollab({ url, name: synced ? pageId : `page:${pageId}`, doc, maxDelay: 5_000 });
    const { provider } = connection;
    const done = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), 20_000);
      const check = () => {
        if (provider.isSynced && provider.unsyncedChanges === 0) {
          clearTimeout(t);
          resolve(true);
        }
      };
      provider.on("synced", check);
      provider.on("unsyncedChanges", check);
      provider.on("authenticationFailed", () => (clearTimeout(t), resolve(false)));
    });
    if (done) cache.setUnsynced(false);
    connection.destroy();
    cache.destroy();
    doc.destroy();
    if (!done && synced) continue; // perhaps it's gone, or no longer ours to edit
    if (!done) return; // the server stopped answering: try again next sync
  }
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
