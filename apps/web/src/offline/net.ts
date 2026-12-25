import { ApiError } from "../apiError";
import type { Database, Page } from "../api";
import { idPrefix, parseId } from "../../shared/dbschema.ts";
import { UNSYNCED_DOCS_CHANGED, unsyncedPages } from "../editor/pageCache";
import { idbClearAll, idbDel, idbEntries, idbGet, idbSet } from "./db";
import { applyOps, opFor, pendingPageIds, queuedPageResponse, queuedResponse, type Op, type QueuedOp } from "./ops";

// Every API call goes through `offlineRequest` (api.ts). With the server
// reachable it's a plain fetch, plus a copy of what the app reads. Without it:
//
//   - reads answer from the copy (the last thing the server said, with the
//     writes still waiting applied on top),
//   - the writes ops.ts knows (new pages and rows, renames, moves, Trash,
//     favorites, database values) are queued and answered as if they'd gone
//     through, then sent in order once the server answers again,
//   - anything else fails with "You're offline".
//
// "Unreachable" means the request never got an answer: no network, a timeout,
// or a gateway saying the server behind it is down (502/503/504 from
// `tailscale serve` or a proxy). A real answer, even an error, is never
// replaced by the copy.

/** Fired on window once queued writes reach the server, so lists refetch. */
export const OFFLINE_FLUSHED = "kv-offline-flushed";
/** Fired on window with a page id when a page made offline now exists on the server. */
export const PAGE_CREATED = "kv-offline-page-created";
/** Fired on window when the server rejects a request with 401 (session expired / signed out). */
export const AUTH_EXPIRED = "kv-auth-expired";
/** Fired on window to tell live channels (SSE, collab WebSockets) to reconnect immediately instead of waiting on backoff. */
export const RECONNECT_KICK = "kv-reconnect-kick";
/** Fired on window by the desktop shell when the computer wakes from sleep or unlocks. */
export const DESKTOP_RESUME = "kv-desktop-resume";

export interface OfflineState {
  /** The server didn't answer the last request. */
  offline: boolean;
  /** A live channel (SSE or editor WebSocket) dropped and is reconnecting, or we're probing the server. */
  reconnecting: boolean;
  /** REST writes waiting for the server. */
  pending: number;
  /** Pages with local body edits the server hasn't confirmed yet. */
  unsyncedDocs: number;
  /** Queued writes the server refused (the page was gone, say), most recent last. */
  failed: { what: string; error: string }[];
}

let userId: string | null = null;
let outbox: QueuedOp[] = [];
let outboxLoaded: Promise<void> = Promise.resolve();
let state: OfflineState = { offline: false, reconnecting: false, pending: 0, unsyncedDocs: 0, failed: [] };
const listeners = new Set<() => void>();
/** The page list as the app last saw it, queued writes applied: context for the next write. */
let pages: Page[] = [];
/** Live channel states so the status dot reflects SSE and editor WebSocket drops, not just HTTP errors. */
let liveChannelDown = false;
const collabDown = new Set<string>();

export const offlineState = (): OfflineState => state;
const emit = (event: Event) => (typeof window === "undefined" ? undefined : window.dispatchEvent(event));
export function subscribeOffline(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function setState(patch: Partial<OfflineState>) {
  const next = { ...state, ...patch };
  if (
    next.offline === state.offline &&
    next.reconnecting === state.reconnecting &&
    next.pending === state.pending &&
    next.unsyncedDocs === state.unsyncedDocs &&
    next.failed === state.failed
  )
    return;
  state = next;
  listeners.forEach((fn) => fn());
}

function syncChannelReconnecting() {
  setState({ reconnecting: liveChannelDown || collabDown.size > 0 });
}

function refreshUnsyncedDocs() {
  setState({ unsyncedDocs: userId ? unsyncedPages(userId).length : 0 });
}

/** Report SSE (/api/events) health so the connection dot turns yellow/red when live updates drop. */
export function reportLiveChannel(status: "connected" | "reconnecting"): void {
  liveChannelDown = status === "reconnecting";
  syncChannelReconnecting();
  if (status === "reconnecting") {
    void probeNow();
    scheduleRetry();
  } else {
    markReachable();
  }
}

/** Report an open editor's /collab WebSocket health. */
export function reportCollabStatus(id: string, status: "connected" | "reconnecting" | "closed"): void {
  if (status === "reconnecting") collabDown.add(id);
  else collabDown.delete(id);
  syncChannelReconnecting();
  if (status === "reconnecting") {
    void probeNow();
    scheduleRetry();
  } else if (status === "connected") {
    markReachable();
  }
}

/** Tell the app shell that the server rejected the session (401 / unauthenticated). */
export function notifyAuthExpired(): void {
  if (userId) emit(new Event(AUTH_EXPIRED));
}

const outboxKey = () => `outbox:${userId}`;
const ops = (): Op[] => outbox.map((q) => q.op);

/** Pages made offline that the server doesn't have yet. */
export const pendingPages = (): Set<string> => pendingPageIds(ops());

/** Start (or stop, with null) keeping the offline copy for this user. */
export function setOfflineUser(id: string | null): void {
  if (id === userId) return;
  userId = id;
  outbox = [];
  pages = [];
  liveChannelDown = false;
  collabDown.clear();
  setState({ pending: 0, unsyncedDocs: id ? unsyncedPages(id).length : 0, reconnecting: false, failed: [] });
  if (!id) return;
  outboxLoaded = idbGet<QueuedOp[]>(`outbox:${id}`).then((saved) => {
    if (userId !== id) return;
    outbox = Array.isArray(saved) ? [...saved, ...outbox] : outbox;
    setState({ pending: outbox.length });
    void flushOutbox();
  });
}

/** Sign-out: nothing of this account stays on the device. */
export async function clearOfflineCopy(): Promise<void> {
  setOfflineUser(null);
  await idbClearAll();
  try {
    await caches.delete(FILES_CACHE);
  } catch {
    /* no Cache API here */
  }
}

// ── Sending ──────────────────────────────────────────────────────────────────

const READ_TIMEOUT = 15_000;
/** Once a request has gone unanswered, don't make every read wait the full timeout. */
const OFFLINE_READ_TIMEOUT = 4_000;
const WRITE_TIMEOUT = 20_000;

/** The request never got an answer from the server itself. */
export function isUnreachable(err: unknown): boolean {
  if (err instanceof ApiError) return err.status === 502 || err.status === 503 || err.status === 504;
  const name = (err as { name?: string } | null)?.name;
  return err instanceof TypeError || name === "AbortError" || name === "TimeoutError";
}

async function send(method: string, url: string, body: unknown, timeout?: number): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
    signal: timeout && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(timeout) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 401 && userId && !url.startsWith(AUTH)) notifyAuthExpired();
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  }
  return data;
}

export class OfflineError extends ApiError {
  constructor(message = "You're offline. This needs your server, so try again once it's reachable.") {
    super(message, 0);
  }
}

// What the app reads offline. Settings, tokens, invites and the like aren't kept.
const KEPT = [
  /^\/api\/pages(\/trash)?$/,
  /^\/api\/pages\/[\w-]+$/,
  /^\/api\/pages\/[\w-]+\/comments$/,
  /^\/api\/databases\/[\w-]+$/,
  /^\/api\/synced\/[\w-]+$/,
  /^\/api\/(members|inbox|activity|tasks|ai\/config|ai\/threads|ai\/changes)$/,
  /^\/api\/ai\/threads\/[\w-]+$/,
];
const kept = (url: string) => KEPT.some((re) => re.test(url.split("?")[0]!));
const AUTH = "/api/auth/state";

function markReachable() {
  if (!state.offline) return;
  setState({ offline: false });
  void flushOutbox();
  emit(new Event(RECONNECT_KICK));
}
function markUnreachable() {
  setState({ offline: true });
  scheduleRetry();
}

export async function offlineRequest(method: string, url: string, body?: unknown): Promise<unknown> {
  if (method === "GET") return read(url);
  return write(method, url, body);
}

async function read(url: string): Promise<unknown> {
  const path = url.split("?")[0]!;
  if (path === AUTH) return readAuth();
  if (!userId) return send("GET", url, undefined);
  await outboxLoaded;
  // A page made offline: the server would say "not found" until the queue reaches it.
  const queued = queuedPageResponse(url, ops());
  if (queued) return queued;
  const keep = kept(url);
  const user = userId;
  // Already offline, with a copy: answer from it now instead of waiting on a
  // server that hasn't been answering. The request still goes out, and an
  // answer means the server is back, so lists refetch from it.
  if (state.offline && keep) {
    const copy = (await idbGet(`r:${user}:${url}`)) ?? fromPageList(url);
    if (copy !== undefined) {
      // A short wait: a silent server would otherwise tie up connections the app needs.
      send("GET", url, undefined, OFFLINE_READ_TIMEOUT).then(
        (data) => {
          if (user === userId) void idbSet(`r:${user}:${url}`, data);
          if (!state.offline) return;
          markReachable();
          emit(new Event(OFFLINE_FLUSHED));
        },
        () => undefined,
      );
      return seen(url, applyOps(url, copy, ops()));
    }
  }
  try {
    const data = await send("GET", url, undefined, state.offline ? OFFLINE_READ_TIMEOUT : READ_TIMEOUT);
    markReachable();
    if (keep && user === userId) void idbSet(`r:${user}:${url}`, data);
    if (path === "/api/pages" && user === userId) onServerPages?.(user, data as { pages: Page[]; archived?: Page[] });
    return seen(url, applyOps(url, data, ops()));
  } catch (err) {
    if (!isUnreachable(err)) throw err;
    markUnreachable();
    if (path === "/api/search") return localSearch(new URLSearchParams(url.split("?")[1] ?? "").get("q") ?? "");
    const named = /^\/api\/ids\/([\w-]+)$/.exec(path)?.[1];
    const row = named && (await localPageWithId(named));
    if (row) return { page: { id: row.id } };
    // The card on a hovered link: the page's text saved by sync.ts.
    const preview = /^\/api\/pages\/([\w-]+)\/preview$/.exec(path)?.[1];
    if (preview) return { markdown: ((await idbGet<string>(`t:${user}:${preview}`)) ?? "").slice(0, 1500) };
    const copy = keep ? ((await idbGet(`r:${user}:${url}`)) ?? fromPageList(url)) : undefined;
    if (copy === undefined) throw new OfflineError("You're offline, and this isn't saved on this device yet.");
    return seen(url, applyOps(url, copy, ops()));
  }
}

/** GET /api/pages/:id answered from the page list, for a page never opened on this device. */
function fromPageList(url: string): unknown {
  const id = /^\/api\/pages\/([\w-]+)$/.exec(url.split("?")[0]!)?.[1];
  const byId = new Map(pages.map((p) => [p.id, p]));
  const page = id ? byId.get(id) : undefined;
  if (!page) return undefined;
  const breadcrumbs: Page[] = [];
  for (let p: Page | undefined = page; p && breadcrumbs.length < 50; p = p.parentId ? byId.get(p.parentId) : undefined)
    breadcrumbs.unshift(p);
  return { page, breadcrumbs };
}

type PagesListener = (user: string, data: { pages: Page[]; archived?: Page[] }) => void;
let onServerPages: PagesListener | null = null;
/** Called with each page list the server sends (not the device's copy): sync.ts saves bodies from it. */
export const onPagesFromServer = (fn: PagesListener | null) => void (onServerPages = fn);
export const currentUser = (): string | null => userId;
/** A plain request, no copy and no queue (sync.ts's own calls). */
export const sendDirect = (method: string, url: string, body?: unknown, timeout = READ_TIMEOUT) =>
  send(method, url, body, timeout);

/** Remember the latest page list: the next offline write is described against it. */
function seen(url: string, data: unknown): unknown {
  if (url === "/api/pages" && data && typeof data === "object") pages = (data as { pages: Page[] }).pages ?? pages;
  return data;
}

/** Remember a sign-in that happened just now (setup, login, invite) so the app opens offline after it. */
export function rememberAuth(auth: { user: unknown; [key: string]: unknown }): void {
  if (auth.user) void idbSet("auth", auth);
}

/**
 * With a sign-in saved on this device, how long the app waits for the server
 * before opening on it. A server that's there but silent (Tailscale on, no
 * route to it) would otherwise hold the app on a blank screen for the full
 * READ_TIMEOUT. The request keeps going, so a late answer still counts.
 */
const SAVED_AUTH_WAIT = 3_000;

async function readAuth(): Promise<unknown> {
  const copy = await idbGet("auth");
  const fresh = send("GET", AUTH, undefined, READ_TIMEOUT).then((data) => {
    markReachable();
    if ((data as { user?: unknown }).user) void idbSet("auth", data);
    else void idbDel("auth");
    return data;
  });
  fresh.catch(() => undefined); // answered by the copy below, or rethrown there
  try {
    if (copy === undefined) return await fresh;
    return await Promise.race([
      fresh,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new DOMException("No answer yet", "TimeoutError")), SAVED_AUTH_WAIT),
      ),
    ]);
  } catch (err) {
    if (!isUnreachable(err) || copy === undefined) throw err;
    markUnreachable();
    return copy;
  }
}

async function write(method: string, url: string, body: unknown): Promise<unknown> {
  if (!userId) return send(method, url, body);
  await outboxLoaded;
  const op = opFor(method, url, body, { userId, pages, now: Date.now() });
  // Behind queued writes (or while already known offline), enqueue immediately so
  // nothing waits 20s on a dead socket or risks being lost if the app closes.
  if (op && (outbox.length || state.offline)) return enqueue(method, url, body, op);
  try {
    const data = await send(method, url, body, op ? WRITE_TIMEOUT : undefined);
    markReachable();
    return data;
  } catch (err) {
    if (!isUnreachable(err)) throw err;
    markUnreachable();
    if (!op) throw new OfflineError();
    return enqueue(method, url, body, op);
  }
}

async function enqueue(method: string, url: string, body: unknown, op: Op): Promise<unknown> {
  const ctx = { userId: userId!, pages, now: Date.now() };
  const answer = queuedResponse(op, ctx);
  const seq = (outbox[outbox.length - 1]?.seq ?? 0) + 1;
  outbox = [...outbox, { seq, method, url, body, op, queuedAt: ctx.now }];
  pages = (applyOps("/api/pages", { pages, favorites: [] }, [op]) as { pages: Page[] }).pages;
  await idbSet(outboxKey(), outbox);
  setState({ pending: outbox.length });
  scheduleRetry();
  return answer;
}

// ── Sending the queue ────────────────────────────────────────────────────────

let flushing: Promise<void> | null = null;
let probing: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 3_000;

function scheduleRetry() {
  if (retryTimer || (!outbox.length && !state.offline && !state.reconnecting)) return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    retryDelay = Math.min(retryDelay * 2, 30_000);
    // Nothing queued: just see whether the server is back (the app reads on its own once it is).
    if (outbox.length) void flushOutbox();
    else void probeNow();
  }, retryDelay);
}

/** Check right now whether the server answers `/api/health` (deduplicated). */
export function probeNow(): Promise<boolean> {
  probing ??= runProbe().finally(() => (probing = null));
  return probing;
}

async function runProbe(): Promise<boolean> {
  try {
    await send("GET", "/api/health", undefined, OFFLINE_READ_TIMEOUT);
    retryDelay = 3_000;
    const wasDown = state.offline || state.reconnecting;
    markReachable();
    if (wasDown) {
      emit(new Event(RECONNECT_KICK));
      emit(new Event(OFFLINE_FLUSHED));
    }
    return true;
  } catch (err) {
    if (isUnreachable(err)) markUnreachable();
    scheduleRetry();
    return false;
  }
}

/** User-triggered or wake-triggered reconnect: reset backoff, probe immediately, and kick live channels. */
export function reconnectNow(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  retryDelay = 3_000;
  emit(new Event(RECONNECT_KICK));
  if (outbox.length) void flushOutbox();
  void probeNow();
}

/** Send queued writes, oldest first, until the queue is empty or the server stops answering. */
export function flushOutbox(): Promise<void> {
  flushing ??= runFlush().finally(() => (flushing = null));
  return flushing;
}

const DESCRIBE: Record<Op["kind"], string> = {
  createPage: "A new page",
  updatePage: "A page change",
  trashPage: "Moving a page to Trash",
  favorite: "A favorite",
  createRow: "A new database row",
  setValues: "A database value",
  setRows: "Values of several rows",
};

async function runFlush(): Promise<void> {
  const user = userId;
  let sent = 0;
  while (user && user === userId && outbox.length) {
    const q = outbox[0]!;
    try {
      await send(q.method, q.url, q.body, WRITE_TIMEOUT);
    } catch (err) {
      if (isUnreachable(err)) {
        markUnreachable();
        break;
      }
      // Signed out meanwhile: keep the queue for after signing back in.
      if (err instanceof ApiError && err.status === 401) break;
      // The server refused it (the page is gone, say): drop it and say so.
      setState({ failed: [...state.failed, { what: DESCRIBE[q.op.kind], error: (err as Error).message }].slice(-20) });
    }
    if (user !== userId) return;
    outbox = outbox.slice(1);
    sent++;
    await idbSet(outboxKey(), outbox);
    setState({ pending: outbox.length, offline: false });
    if (q.op.kind === "createPage" || q.op.kind === "createRow")
      emit(new CustomEvent(PAGE_CREATED, { detail: q.op.page.id }));
  }
  if (user !== userId) return;
  if (!outbox.length) retryDelay = 3_000;
  else scheduleRetry();
  if (sent) emit(new Event(OFFLINE_FLUSHED));
  if (!outbox.length) void flushUploads();
}

if (typeof window !== "undefined") {
  addEventListener("online", () => {
    reconnectNow();
  });
  addEventListener("offline", () => setState({ offline: true }));
  addEventListener(UNSYNCED_DOCS_CHANGED, refreshUnsyncedDocs);
  addEventListener(DESKTOP_RESUME, () => {
    // After sleep/wake, verify the server and kick any half-open SSE/WebSocket connections.
    reconnectNow();
  });
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      if (state.offline || state.reconnecting || outbox.length > 0 || state.unsyncedDocs > 0) reconnectNow();
    });
  }
}

/** Forget the refused writes shown to the user. */
export const dismissFailed = () => setState({ failed: [] });

// ── Files added offline ──────────────────────────────────────────────────────
// A file's id is chosen here, so its URL is known before it uploads. Offline,
// the file waits in IndexedDB and the service worker's file cache answers that
// URL (public/sw.js), so the image shows right away and after a reload.

export const FILES_CACHE = "kv-files-v1";

interface QueuedUpload {
  pageId: string;
  name: string;
  type: string;
  blob: Blob;
}

/** PUT a file; offline, keep it to upload later. Resolves with its URL either way. */
export async function uploadOrQueue(id: string, pageId: string, file: Blob, name: string): Promise<string> {
  const url = `/api/files/${id}`;
  try {
    const res = await fetch(`${url}?page=${pageId}&name=${encodeURIComponent(name)}`, {
      method: "PUT",
      body: file,
      credentials: "same-origin",
    });
    const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || !data.url) throw new ApiError(data.error ?? "Upload failed", res.status);
    markReachable();
    return data.url;
  } catch (err) {
    if (!userId || !isUnreachable(err)) throw err;
    markUnreachable();
    const upload: QueuedUpload = { pageId, name, type: file.type, blob: file };
    await idbSet(`u:${userId}:${id}`, upload);
    try {
      const cache = await caches.open(FILES_CACHE);
      await cache.put(url, new Response(file, { headers: { "Content-Type": file.type || "application/octet-stream" } }));
    } catch {
      /* no Cache API: the image shows once it uploads */
    }
    return url;
  }
}

let uploading = false;
async function flushUploads() {
  const user = userId;
  if (uploading || !user) return;
  uploading = true;
  try {
    for (const [key, u] of await idbEntries<QueuedUpload>(`u:${user}:`)) {
      const id = key.slice(key.lastIndexOf(":") + 1);
      try {
        const res = await fetch(`/api/files/${id}?page=${u.pageId}&name=${encodeURIComponent(u.name)}`, {
          method: "PUT",
          body: u.blob,
          headers: u.type ? { "Content-Type": u.type } : undefined,
          credentials: "same-origin",
        });
        if (res.status === 502 || res.status === 503 || res.status === 504) return;
        // Uploaded, or refused for good (too big, page gone): either way it's done waiting.
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          // Sent before, and its answer was lost.
          if (!/already exists/.test(data.error ?? ""))
            setState({ failed: [...state.failed, { what: `The file “${u.name}”`, error: data.error ?? `Upload failed (${res.status})` }] });
        }
        await idbDel(key);
      } catch {
        return; // unreachable again: next time
      }
    }
  } finally {
    uploading = false;
  }
}

// ── Search ───────────────────────────────────────────────────────────────────

/** The row an ID names ("TASK-42"), from the databases opened on this device. */
async function localPageWithId(text: string): Promise<Page | undefined> {
  const id = parseId(text);
  if (!id) return undefined;
  for (const [, data] of await idbEntries<{ database?: Database }>(`r:${userId}:/api/databases/`)) {
    const prop = data.database?.properties.find((p) => p.type === "unique_id" && idPrefix(p) === id.prefix);
    if (!prop) continue;
    const rowId = Object.entries(data.database!.values).find(([, v]) => v[prop.id] === id.number)?.[0];
    return pages.find((p) => p.id === rowId);
  }
  return undefined;
}

/** ⌘K with no server: titles and the page text saved by sync.ts, all words must match. */
async function localSearch(q: string): Promise<unknown> {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length || !userId) return { results: [] };
  const prefix = `t:${userId}:`;
  const texts = new Map((await idbEntries<string>(prefix)).map(([k, t]) => [k.slice(prefix.length), t]));
  const results: (Page & { snippet?: string })[] = [];
  for (const page of pages) {
    const title = page.title.toLowerCase();
    const text = texts.get(page.id) ?? "";
    const hay = `${title}\n${text.toLowerCase()}`;
    if (!terms.every((t) => hay.includes(t))) continue;
    const at = text.toLowerCase().indexOf(terms[0]!);
    const snippet = at >= 0 && !title.includes(terms[0]!) ? text.slice(Math.max(0, at - 40), at + 80).replace(/\s+/g, " ") : undefined;
    results.push({ ...page, snippet });
  }
  // Title hits first, like the server.
  const inTitle = (p: Page) => terms.every((t) => p.title.toLowerCase().includes(t));
  results.sort((a, b) => Number(inTitle(b)) - Number(inTitle(a)) || b.updatedAt - a.updatedAt);
  // An ID finds its row first, like the server.
  const row = await localPageWithId(q);
  if (row) return { results: [{ ...row, snippet: q.trim().toUpperCase() }, ...results.filter((p) => p.id !== row.id)].slice(0, 20) };
  return { results: results.slice(0, 20) };
}
