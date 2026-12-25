// Offline copy of a server's web client, so the desktop app opens even when the
// server it connects to is unreachable (for offline asset caching).
//
// Per server origin, under <userData>/app-cache/<origin key>/:
//   state.json                       { current, previous, bad }
//   versions/<id>/manifest.json      { origin, files: { "/index.html": "text/html…", … } }
//   versions/<id>/files/index.html   the client's index.html
//   versions/<id>/files/assets/…     its hashed /assets/* (JS, CSS, fonts…)
//
// A version's id is a hash of its index.html, which names every hashed asset,
// so a new server build is a new version. Only `current` and `previous` are
// kept: a new version is promoted only after it ran fine from the server, and
// if the cached `current` fails to load we roll back to `previous`.
//
// What gets cached is deliberately narrow: GETs of `/` and `/assets/*` (plus
// root files index.html links, e.g. /favicon.svg) on the configured origin,
// fetched without cookies, 200 only, never with Set-Cookie, never /api.
//
// No Electron imports here: main.js wires it up, and app-cache.test.js tests it
// with plain `node --test`.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** Folder name for an origin: readable, filesystem-safe and collision-free. */
export function originKey(origin) {
  const o = new URL(origin).origin;
  const readable = o.replace(/^https?:\/\//, "").replace(/[^\w.-]+/g, "_").slice(0, 60);
  return `${readable}-${createHash("sha256").update(o).digest("hex").slice(0, 8)}`;
}

/** A client version's id: a short hash of its index.html. */
export function versionId(html) {
  return createHash("sha256").update(html).digest("hex").slice(0, 16);
}

// Paths that belong to the server, never the cached client: the API, the
// collaboration socket, and the MCP/OAuth endpoints for AI connectors.
const SERVER_PATH = /^\/(api|collab|mcp|oauth|\.well-known)(\/|$)/;
// One path segment of a built file: hashed asset names and root files.
const SAFE_NAME = /^[\w][\w.-]*$/;

/**
 * How the cache treats a request URL for the configured server `origin`:
 *   "passthrough" — another origin, or a server path (API, /collab, OAuth…):
 *                   always the network, never cached.
 *   "asset"       — /assets/<file>: content-hashed, so cache-first.
 *   "static"      — a root file such as /favicon.svg: cached as fetched.
 *   "document"    — anything else is an app route served by index.html.
 * @returns {"passthrough" | "asset" | "static" | "document"}
 */
export function classify(url, origin) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return "passthrough";
  }
  if (u.origin !== new URL(origin).origin) return "passthrough";
  const path = decodeSafe(u.pathname);
  if (path === null || SERVER_PATH.test(path)) return "passthrough";
  if (cachePath(path)?.startsWith("assets/")) return "asset";
  if (cachePath(path)) return "static";
  return "document";
}

function decodeSafe(p) {
  try {
    return decodeURIComponent(p);
  } catch {
    return null;
  }
}

/**
 * The relative file a URL path is stored at, or null when it isn't something
 * we'd ever store: "/assets/<name>", a root "/<name>.<ext>", or "/index.html".
 * Rejects traversal, nesting and odd characters, so cache paths always stay
 * inside the version folder.
 */
export function cachePath(pathname) {
  const parts = pathname.split("/");
  if (parts[0] !== "") return null;
  if (parts.length === 3 && parts[1] === "assets" && SAFE_NAME.test(parts[2]) && !parts[2].includes(".."))
    return `assets/${parts[2]}`;
  if (parts.length === 2 && SAFE_NAME.test(parts[1]) && parts[1].includes(".") && !parts[1].includes(".."))
    return parts[1];
  return null;
}

const ASSET_EXT = "js|mjs|css|woff2?|ttf|otf|svg|png|jpe?g|gif|webp|avif|ico|wasm|json|txt";

/**
 * URL paths a built file refers to. From index.html: absolute "/assets/…" and
 * root files such as "/favicon.svg". From JS/CSS: "assets/<name>" (Vite's
 * preload map), "./<name>" (dynamic imports and CSS url()s next to it) and
 * "/assets/<name>". False positives are harmless (they 404 and are skipped).
 * @param {string} text
 * @param {"html" | "asset"} kind
 * @returns {string[]}
 */
export function extractRefs(text, kind) {
  const out = new Set();
  const name = `[\\w][\\w.-]*\\.(?:${ASSET_EXT})`;
  for (const m of text.matchAll(new RegExp(`(?:^|[^\\w./-])(?:\\.?/)?assets/(${name})(?![\\w.-])`, "g")))
    out.add(`/assets/${m[1]}`);
  if (kind === "html") {
    // Root files in src/href attributes, e.g. <link rel="icon" href="/favicon.svg">.
    for (const m of text.matchAll(new RegExp(`(?:src|href)=["']/(${name})["']`, "g"))) out.add(`/${m[1]}`);
  } else {
    for (const m of text.matchAll(new RegExp(`(?:^|[^\\w./-])\\./(${name})(?![\\w.-])`, "g")))
      out.add(`/assets/${m[1]}`);
  }
  return [...out].filter((p) => cachePath(p) !== null);
}

/**
 * Whether a response may be stored: the configured origin only, a plain 200
 * (no redirect elsewhere), and nothing that sets a cookie or opts out.
 * @param {{ status: number, url?: string, headers: { get(name: string): string | null } }} res
 */
export function isCacheable(res, origin) {
  if (res.status !== 200) return false;
  if (res.url && new URL(res.url).origin !== new URL(origin).origin) return false;
  if (res.headers.get("set-cookie")) return false;
  if (/\bno-store\b/i.test(res.headers.get("cache-control") ?? "")) return false;
  return true;
}

/** @typedef {{ current: string | null, previous: string | null, bad: string[] }} CacheState */

/** @returns {CacheState} */
export function emptyState() {
  return { current: null, previous: null, bad: [] };
}

/**
 * Makes `id` the current version (after it ran fine from the server). The old
 * current becomes `previous`, the rollback target. Promoting the previous
 * version again (the server rolled back) swaps the two.
 * @param {CacheState} s
 * @returns {CacheState}
 */
export function promote(s, id) {
  const bad = s.bad.filter((b) => b !== id);
  if (s.current === id) return { ...s, bad };
  return { current: id, previous: s.current, bad };
}

/**
 * The cached `current` failed to load: drop it (remembered as bad, so it isn't
 * promoted again from the cache) and fall back to `previous`.
 * @param {CacheState} s
 * @returns {CacheState}
 */
export function rollback(s) {
  if (!s.current) return s;
  return { current: s.previous, previous: null, bad: [...new Set([...s.bad, s.current])].slice(-10) };
}

/** Version folders to delete: everything that's neither current nor previous. */
export function prunable(s, ids) {
  return ids.filter((id) => id !== s.current && id !== s.previous);
}

// ── On-disk store ────────────────────────────────────────────────────────────

/** @typedef {(url: string, init?: RequestInit) => Promise<Response>} FetchLike */

/**
 * The cached client for one server origin.
 * @param {string} root  e.g. <userData>/app-cache
 * @param {string} origin  the configured server, e.g. "http://192.168.1.10:3000"
 */
export function appCache(root, origin) {
  origin = new URL(origin).origin;
  const dir = join(root, originKey(origin));
  const versionsDir = join(dir, "versions");
  const stateFile = join(dir, "state.json");
  /** @type {Promise<string | null> | null} */
  let refreshing = null;

  /** @returns {CacheState} */
  function readState() {
    try {
      const s = JSON.parse(readFileSync(stateFile, "utf8"));
      return { ...emptyState(), ...s, bad: Array.isArray(s.bad) ? s.bad : [] };
    } catch {
      return emptyState();
    }
  }

  /** @param {CacheState} s */
  function writeState(s) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(s, null, 2));
    renameSync(`${stateFile}.tmp`, stateFile);
  }

  /** @returns {Record<string, string> | null} path → content type */
  function manifest(id) {
    if (!id || !/^[0-9a-f]{16}$/.test(id)) return null;
    try {
      return JSON.parse(readFileSync(join(versionsDir, id, "manifest.json"), "utf8")).files ?? null;
    } catch {
      return null;
    }
  }

  function isComplete(id) {
    const files = manifest(id);
    return !!files && Object.keys(files).every((p) => existsSync(join(versionsDir, id, "files", cachePath(p) ?? "\0")));
  }

  /** The version the cached app should load from, or null if there's none. */
  function usableVersion() {
    let s = readState();
    // A missing or damaged current is as good as a failed one.
    while (s.current && !isComplete(s.current)) {
      s = rollback(s);
      writeState(s);
    }
    return s.current;
  }

  /**
   * A cached file for `pathname` in version `id` ("document" routes map to
   * index.html). Other files fall back to the other kept version: a hashed
   * asset's name pins its bytes.
   * @returns {{ body: Buffer, type: string } | null}
   */
  function read(id, pathname, kind = "asset") {
    const p = kind === "document" ? "/index.html" : pathname;
    const s = readState();
    const ids = kind === "document" ? [id] : [id, s.current, s.previous];
    for (const v of [...new Set(ids)]) {
      const type = manifest(v)?.[p];
      const rel = cachePath(p);
      if (!type || !rel) continue;
      try {
        return { body: readFileSync(join(versionsDir, v, "files", rel)), type };
      } catch {
        /* missing: try the next version */
      }
    }
    return null;
  }

  /**
   * Downloads the server's current client if it isn't cached yet and promotes
   * it. Call only after that client ran fine from the server. Requests carry
   * no cookies (`fetchImpl` is plain Node fetch, never the browser session).
   * @param {FetchLike} fetchImpl
   * @returns {Promise<string | null>} the version now current
   */
  function refresh(fetchImpl) {
    refreshing ??= doRefresh(fetchImpl).finally(() => (refreshing = null));
    return refreshing;
  }

  /** @param {FetchLike} fetchImpl */
  async function doRefresh(fetchImpl) {
    const get = async (path) => {
      const res = await fetchImpl(`${origin}${path}`, {
        redirect: "manual",
        credentials: "omit",
        signal: AbortSignal.timeout(30_000),
      });
      if (!isCacheable(res, origin)) return null;
      return { body: Buffer.from(await res.arrayBuffer()), type: res.headers.get("content-type") ?? "" };
    };

    const index = await get("/");
    if (!index || !/text\/html/i.test(index.type)) return readState().current;
    const html = index.body.toString("utf8");
    const id = versionId(html);

    if (!isComplete(id)) {
      const tmp = join(versionsDir, `${id}.tmp`);
      rmSync(tmp, { recursive: true, force: true });
      /** @type {Record<string, string>} */
      const files = { "/index.html": index.type };
      const save = (path, body) => {
        const file = join(tmp, "files", /** @type {string} */ (cachePath(path)));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
      };
      save("/index.html", index.body);

      // Everything index.html names is required; refs found inside JS/CSS may
      // be false positives, so those are best-effort.
      const required = new Set(extractRefs(html, "html"));
      const queue = [...required];
      const seen = new Set(queue);
      while (queue.length) {
        const path = /** @type {string} */ (queue.shift());
        const file = await get(path).catch(() => null);
        if (!file) {
          if (required.has(path)) {
            rmSync(tmp, { recursive: true, force: true });
            return readState().current; // incomplete: keep what we have
          }
          continue;
        }
        save(path, file.body);
        files[path] = file.type;
        if (/\.(m?js|css)$/.test(path)) {
          for (const ref of extractRefs(file.body.toString("utf8"), "asset")) {
            if (!seen.has(ref) && seen.size < 2000) {
              seen.add(ref);
              queue.push(ref);
            }
          }
        }
      }
      writeFileSync(join(tmp, "manifest.json"), JSON.stringify({ origin, files }, null, 2));
      rmSync(join(versionsDir, id), { recursive: true, force: true });
      renameSync(tmp, join(versionsDir, id));
    }

    const next = promote(readState(), id);
    writeState(next);
    prune(next);
    return id;
  }

  /** @param {CacheState} s */
  function prune(s) {
    let ids = [];
    try {
      ids = readdirSync(versionsDir);
    } catch {
      return;
    }
    // Leave an in-progress download alone.
    if (refreshing) ids = ids.filter((id) => !id.endsWith(".tmp"));
    for (const id of prunable(s, ids)) rmSync(join(versionsDir, id), { recursive: true, force: true });
  }

  return {
    origin,
    dir,
    readState,
    usableVersion,
    read,
    refresh,
    /** The cached current failed to load: roll back. Returns the version to try next. */
    rollback() {
      const s = rollback(readState());
      writeState(s);
      prune(s);
      return usableVersion();
    },
  };
}
