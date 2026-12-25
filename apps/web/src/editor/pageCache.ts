import type * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";

// Each page's Yjs document is cached in IndexedDB so pages open from the local
// copy at once and edits made while disconnected survive a reload. The server
// stays the source of truth: Hocuspocus merges the cached state on reconnect.
//
// IndexedDB is already per origin (so per server), and the user id keeps two
// accounts on one browser from ever reading each other's cache.

export const PAGE_CACHE_PREFIX = "kv-page:";

/** Names of every cache this browser has opened, for browsers without `indexedDB.databases()`. */
const REGISTRY_KEY = "kv-page-caches";

/** Custom-store key set while the cache holds local edits the server hasn't confirmed. */
const UNSYNCED_KEY = "unsynced";

export function pageCacheName(userId: string, pageId: string): string {
  return `${PAGE_CACHE_PREFIX}${userId}:${pageId}`;
}

/** Caches holding edits the server hasn't confirmed, so a sync can send them without opening the page. */
const UNSYNCED_LIST_KEY = "kv-page-caches-unsynced";

function readRegistry(key = REGISTRY_KEY): string[] {
  try {
    const raw = localStorage.getItem(key);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

function writeRegistry(names: string[], key = REGISTRY_KEY): void {
  try {
    if (names.length) localStorage.setItem(key, JSON.stringify(names));
    else localStorage.removeItem(key);
  } catch {
    /* storage unavailable — indexedDB.databases() still finds the caches */
  }
}

function idb(): IDBFactory | null {
  try {
    return typeof indexedDB === "undefined" ? null : indexedDB;
  } catch {
    return null;
  }
}

export interface PageCache {
  persistence: IndexeddbPersistence;
  /** Resolves once the cached state (if any) has been applied to the doc. */
  loaded: Promise<{ hadContent: boolean; unsynced: boolean }>;
  /** Remember (across reloads) whether there are local edits the server hasn't confirmed. */
  setUnsynced: (unsynced: boolean) => void;
  destroy: () => void;
}

/** Open the cache for a page and apply what's in it to `doc`. Null where IndexedDB isn't available. */
export function openPageCache(userId: string, pageId: string, doc: Y.Doc): PageCache | null {
  if (!idb()) return null;
  const name = pageCacheName(userId, pageId);
  const registry = readRegistry();
  if (!registry.includes(name)) writeRegistry([...registry, name]);

  let persistence: IndexeddbPersistence;
  try {
    persistence = new IndexeddbPersistence(name, doc);
  } catch {
    return null;
  }
  let destroyed = false;
  let lastFlag: boolean | null = null;
  const loaded = persistence.whenSynced.then(async () => {
    const hadContent = doc.getXmlFragment("document-store").length > 0;
    const unsynced = !!(await persistence.get(UNSYNCED_KEY).catch(() => undefined));
    return { hadContent, unsynced };
  });
  return {
    persistence,
    loaded,
    setUnsynced: (unsynced) => {
      if (destroyed || lastFlag === unsynced) return;
      lastFlag = unsynced;
      markUnsynced(name, unsynced);
      const write = unsynced ? persistence.set(UNSYNCED_KEY, 1) : persistence.del(UNSYNCED_KEY);
      void Promise.resolve(write).catch(() => {});
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      void persistence.destroy().catch(() => {});
    },
  };
}

/** Fired on window when the list of pages with unsynced local edits changes. */
export const UNSYNCED_DOCS_CHANGED = "kv-unsynced-docs-changed";

function notifyUnsyncedChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(UNSYNCED_DOCS_CHANGED));
}

function markUnsynced(name: string, unsynced: boolean): void {
  const prev = readRegistry(UNSYNCED_LIST_KEY);
  const had = prev.includes(name);
  if (had === unsynced) return;
  const list = prev.filter((n) => n !== name);
  writeRegistry(unsynced ? [...list, name] : list, UNSYNCED_LIST_KEY);
  notifyUnsyncedChanged();
}

/** This user's pages with edits made offline that the server hasn't confirmed yet. */
export function unsyncedPages(userId: string): string[] {
  const prefix = `${PAGE_CACHE_PREFIX}${userId}:`;
  return readRegistry(UNSYNCED_LIST_KEY)
    .filter((n) => n.startsWith(prefix))
    .map((n) => n.slice(prefix.length));
}

function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = factory.deleteDatabase(name);
      // A still-open editor holds the db: the delete completes once it closes.
      req.onsuccess = req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/** A page's id plus the ids of every page under it in `pages` (a purge takes the whole subtree). */
export function withDescendants(rootId: string, pages: { id: string; parentId: string | null }[]): string[] {
  const out = [rootId];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    for (const p of pages) {
      if (p.parentId === out[i] && !seen.has(p.id)) {
        seen.add(p.id);
        out.push(p.id);
      }
    }
  }
  return out;
}

/** Drop the cached copies of these pages (any user), e.g. after they're deleted for good. */
export async function clearPageCaches(pageIds: string[]): Promise<void> {
  const factory = idb();
  if (!factory || !pageIds.length) return;
  const ids = new Set(pageIds);
  const pageOf = (name: string) => name.slice(name.lastIndexOf(":") + 1);
  const names = (await knownCacheNames(factory)).filter((n) => ids.has(pageOf(n)));
  await Promise.all(names.map((n) => deleteDatabase(factory, n)));
  const gone = new Set(names);
  writeRegistry(readRegistry().filter((n) => !gone.has(n)));
  writeRegistry(readRegistry(UNSYNCED_LIST_KEY).filter((n) => !gone.has(n)), UNSYNCED_LIST_KEY);
  notifyUnsyncedChanged();
}

/** Drop one user's cached copy of a page, e.g. when the server says they've lost access. */
export async function clearPageCache(userId: string, pageId: string): Promise<void> {
  const factory = idb();
  if (!factory) return;
  const name = pageCacheName(userId, pageId);
  await deleteDatabase(factory, name);
  writeRegistry(readRegistry().filter((n) => n !== name));
  markUnsynced(name, false);
}

/** Drop every cached page in this browser, for every user. Run on sign-out. */
export async function clearAllPageCaches(): Promise<void> {
  const factory = idb();
  if (factory) {
    const names = await knownCacheNames(factory);
    await Promise.all(names.map((n) => deleteDatabase(factory, n)));
  }
  writeRegistry([]);
  writeRegistry([], UNSYNCED_LIST_KEY);
  notifyUnsyncedChanged();
}

async function knownCacheNames(factory: IDBFactory): Promise<string[]> {
  const names = new Set(readRegistry());
  try {
    if (typeof factory.databases === "function") {
      for (const db of await factory.databases()) if (db.name) names.add(db.name);
    }
  } catch {
    /* fall back to the registry alone */
  }
  return [...names].filter((n) => n.startsWith(PAGE_CACHE_PREFIX));
}
