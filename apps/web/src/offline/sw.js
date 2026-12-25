// Service worker: the app itself, and the files it showed, without the server.
// Built into dist/sw.js by vite.config.ts (offlineWorker), which fills in the
// build's file list below. Not registered in dev (src/offline/register.ts).
//
// - Pages of the app (any navigation): the server first, so a new release
//   shows at once; with no answer within 2 s, the copy of the app saved last
//   time (a server that's there but silent shouldn't hold up the copy).
// - /assets/*: hashed, never change; this build's files are saved on install.
// - /api/files/* and link previews' pictures: images and files in pages, saved as they're seen and
//   downloaded in the background by sync.ts (the server marks them immutable). Files added offline are put here by
//   offline/net.ts until they upload. Cleared on sign-out.
// - Everything else (the API, /collab, MCP, OAuth): never touched.

/* global self, caches, fetch, URL, setTimeout, clearTimeout */

const BUILD = "__KV_BUILD__";
const ASSETS = /** @type {string[]} */ (JSON.parse("__KV_ASSETS__"));
const SHELL = `kv-shell-${BUILD}`;
const FILES = "kv-files-v1";
const APP = "/";
const NAV_TIMEOUT = 5000;
/** With the app saved, a navigation waits this long for the server before using the copy. */
const NAV_TIMEOUT_SAVED = 2000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      // One missing asset shouldn't stop the rest: each is fetched on its own.
      await Promise.all(ASSETS.map((url) => cache.add(url).catch(() => undefined)));
      await saveApp(cache);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith("kv-shell-") && name !== SHELL) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "kv-clear-files") event.waitUntil(caches.delete(FILES));
});

async function saveApp(cache) {
  try {
    const res = await fetch(APP, { cache: "no-store", credentials: "omit" });
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) await cache.put(APP, res);
  } catch {
    /* offline at install: the next navigation saves it */
  }
}

// (/form too: a form opened from outside gets a page of its own, which must not be kept as the app.)
const SERVER_PATH = /^\/(api|collab|form|mcp|oauth|\.well-known)(\/|$)/;

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === "navigate" && !SERVER_PATH.test(url.pathname)) return event.respondWith(navigate(req));
  if (url.pathname.startsWith("/assets/")) return event.respondWith(asset(req));
  if (/^\/api\/(files\/[0-9a-f-]{36}|link-previews\/[0-9a-f-]{36}\/(image|icon))$/.test(url.pathname)) return event.respondWith(file(req, url));
});

async function navigate(req) {
  const cache = await caches.open(SHELL);
  const copy = await cache.match(APP);
  // Keeps going after the timeout, so a slow answer still saves the latest app for next time.
  const fresh = fetch(req).then(async (res) => {
    if (res.ok && (res.headers.get("content-type") ?? "").includes("text/html")) await cache.put(APP, res.clone());
    return res;
  });
  fresh.catch(() => undefined);
  try {
    const res = await withTimeout(fresh, copy ? NAV_TIMEOUT_SAVED : NAV_TIMEOUT);
    // A gateway error is the server being down, not an answer: use the copy if there is one.
    if (res.status >= 502 && res.status <= 504) return copy ?? res;
    return res;
  } catch (err) {
    if (copy) return copy;
    throw err;
  }
}

async function asset(req) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) await cache.put(req, res.clone());
  return res;
}

async function file(req, url) {
  const cache = await caches.open(FILES);
  const key = url.origin + url.pathname;
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await fetch(req);
  // Only a plain 200 for this user is kept (never a "not found" or a sign-in page).
  if (res.status === 200 && !res.redirected) await cache.put(key, res.clone());
  return res;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (res) => (clearTimeout(timer), resolve(res)),
      (err) => (clearTimeout(timer), reject(err)),
    );
  });
}
