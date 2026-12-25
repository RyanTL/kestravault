import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  PAGE_CACHE_PREFIX,
  clearAllPageCaches,
  clearPageCache,
  clearPageCaches,
  openPageCache,
  pageCacheName,
  withDescendants,
} from "./pageCache";

// Vitest runs in node: give the registry a localStorage.
const store = new Map<string, string>();
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

async function dbNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name!).filter((n) => n.startsWith(PAGE_CACHE_PREFIX));
}

/** Write some text into a page's cache and close it again. */
async function seed(userId: string, pageId: string, text: string): Promise<void> {
  const doc = new Y.Doc();
  const cache = openPageCache(userId, pageId, doc)!;
  await cache.loaded;
  const p = new Y.XmlElement("paragraph");
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment("document-store").insert(0, [p]);
  cache.destroy();
  await cache.persistence.destroy();
}

async function read(userId: string, pageId: string) {
  const doc = new Y.Doc();
  const cache = openPageCache(userId, pageId, doc)!;
  const loaded = await cache.loaded;
  const text = doc.getXmlFragment("document-store").toString();
  cache.destroy();
  await cache.persistence.destroy();
  return { ...loaded, text };
}

beforeEach(async () => {
  await clearAllPageCaches();
  store.clear();
});

describe("pageCacheName", () => {
  it("scopes the cache to both the user and the page", () => {
    expect(pageCacheName("u1", "p1")).toBe("kv-page:u1:p1");
    expect(pageCacheName("u1", "p1")).not.toBe(pageCacheName("u2", "p1"));
    expect(pageCacheName("u1", "p1")).not.toBe(pageCacheName("u1", "p2"));
  });
});

describe("openPageCache", () => {
  it("restores a page's content in a new doc", async () => {
    await seed("u1", "p1", "hello offline");
    const got = await read("u1", "p1");
    expect(got.hadContent).toBe(true);
    expect(got.text).toContain("hello offline");
  });

  it("never shows one user's cache to another", async () => {
    await seed("u1", "p1", "secret");
    const got = await read("u2", "p1");
    expect(got.hadContent).toBe(false);
    expect(got.text).not.toContain("secret");
  });

  it("remembers unsynced edits across reloads until cleared", async () => {
    const doc = new Y.Doc();
    const cache = openPageCache("u1", "p1", doc)!;
    await cache.loaded;
    cache.setUnsynced(true);
    await new Promise((r) => setTimeout(r, 10));
    cache.destroy();
    await cache.persistence.destroy();
    expect((await read("u1", "p1")).unsynced).toBe(true);

    const doc2 = new Y.Doc();
    const cache2 = openPageCache("u1", "p1", doc2)!;
    await cache2.loaded;
    cache2.setUnsynced(false);
    await new Promise((r) => setTimeout(r, 10));
    cache2.destroy();
    await cache2.persistence.destroy();
    expect((await read("u1", "p1")).unsynced).toBe(false);
  });
});

describe("clearing", () => {
  it("clearAllPageCaches drops every user's caches and the registry (sign-out)", async () => {
    await seed("u1", "p1", "a");
    await seed("u2", "p2", "b");
    expect((await dbNames()).sort()).toEqual(["kv-page:u1:p1", "kv-page:u2:p2"]);
    expect(store.get("kv-page-caches")).toBeTruthy();
    await clearAllPageCaches();
    expect(await dbNames()).toEqual([]);
    expect(store.get("kv-page-caches")).toBeUndefined();
  });

  it("clearAllPageCaches leaves unrelated databases alone", async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open("something-else");
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
    });
    await clearAllPageCaches();
    expect((await indexedDB.databases()).map((d) => d.name)).toContain("something-else");
  });

  it("clearPageCaches drops the given pages for every user, nothing else", async () => {
    await seed("u1", "p1", "a");
    await seed("u2", "p1", "b");
    await seed("u1", "p2", "c");
    await clearPageCaches(["p1"]);
    expect(await dbNames()).toEqual(["kv-page:u1:p2"]);
    expect(JSON.parse(store.get("kv-page-caches")!)).toEqual(["kv-page:u1:p2"]);
  });

  it("clearPageCache drops one user's copy of one page", async () => {
    await seed("u1", "p1", "a");
    await seed("u2", "p1", "b");
    await clearPageCache("u1", "p1");
    expect(await dbNames()).toEqual(["kv-page:u2:p1"]);
  });
});

describe("withDescendants", () => {
  it("collects a page and its whole subtree", () => {
    const pages = [
      { id: "a", parentId: null },
      { id: "b", parentId: "a" },
      { id: "c", parentId: "b" },
      { id: "d", parentId: null },
    ];
    expect(withDescendants("a", pages).sort()).toEqual(["a", "b", "c"]);
    expect(withDescendants("d", pages)).toEqual(["d"]);
  });
});
