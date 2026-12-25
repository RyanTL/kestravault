// The device's offline copy: one small IndexedDB key-value store (per server,
// since IndexedDB is per origin). Page bodies live in their own y-indexeddb
// databases (editor/pageCache.ts); this holds everything around them:
//
//   auth                  the last /api/auth/state, to open signed in offline
//   r:<user>:<url>        the last answer to each GET the app reads offline
//   outbox:<user>         writes made offline, in order (ops.ts)
//   synced2:<user>        { pageId: updatedAt } of the bodies saved (sync.ts)
//   t:<user>:<pageId>     each page's text, for offline search
//   u:<user>:<fileId>     files added offline, waiting to upload
//
// Every call fails soft: no IndexedDB (a private window, blocked storage)
// just means no offline copy, never a broken app.

const DB_NAME = "kv-offline";
const STORE = "kv";

let opening: Promise<IDBDatabase | null> | null = null;

function open(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => {
        const db = req.result;
        // Another tab deleting the store (sign-out) must not wait on this one.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      req.onerror = req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const tx = db.transaction(STORE, mode);
          const req = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(req ? (req.result as T) : undefined);
          tx.onerror = tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

export const idbGet = <T>(key: string): Promise<T | undefined> => run<T>("readonly", (s) => s.get(key));
export const idbSet = (key: string, value: unknown): Promise<unknown> => run("readwrite", (s) => void s.put(value, key));
export const idbDel = (key: string): Promise<unknown> => run("readwrite", (s) => void s.delete(key));

const range = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}￿`);

/** Every [key, value] whose key starts with `prefix`. */
export function idbEntries<T>(prefix: string): Promise<[string, T][]> {
  return open().then(
    (db) =>
      new Promise<[string, T][]>((resolve) => {
        if (!db) return resolve([]);
        try {
          const out: [string, T][] = [];
          const req = db.transaction(STORE, "readonly").objectStore(STORE).openCursor(range(prefix));
          req.onsuccess = () => {
            const cur = req.result;
            if (!cur) return resolve(out);
            out.push([String(cur.key), cur.value as T]);
            cur.continue();
          };
          req.onerror = () => resolve(out);
        } catch {
          resolve([]);
        }
      }),
  );
}

export const idbDelPrefix = (prefix: string): Promise<unknown> => run("readwrite", (s) => void s.delete(range(prefix)));

/** Drop the whole offline copy (sign-out). */
export async function idbClearAll(): Promise<void> {
  await run("readwrite", (s) => void s.clear());
}
