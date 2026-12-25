import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Page } from "../api";

// Node has no window: give the module one to send its events on.
const target = new EventTarget();
Object.assign(globalThis, {
  window: target,
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
});

// A stand-in server: answers by method + path, or "down" (no answer at all).
type Handler = (body: unknown) => { status: number; body: unknown };
let routes: Record<string, Handler> = {};
let down = false;
const sent: string[] = [];

globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  if (down) throw new TypeError("Failed to fetch");
  sent.push(`${method} ${url}`);
  const handler = routes[`${method} ${url.split("?")[0]}`];
  const { status, body } = handler ? handler(init?.body ? JSON.parse(String(init.body)) : undefined) : { status: 404, body: { error: "Not found." } };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const page = (id: string, extra: Partial<Page> = {}): Page => ({
  id,
  parentId: null,
  title: id,
  icon: null,
  position: 1,
  private: false,
  createdBy: "u1",
  createdAt: 1,
  updatedAt: 1,
  updatedBy: "u1",
  deletedAt: null,
  archivedAt: null,
  isDatabase: false,
  aiLocked: false,
  cover: null,
  description: null,
  ...extra,
});

let net: typeof import("./net");
let user = 0;

beforeEach(async () => {
  vi.resetModules();
  net = await import("./net");
  routes = {
    "GET /api/pages": () => ({ status: 200, body: { pages: [page("a")], archived: [], favorites: [] } }),
    "GET /api/health": () => ({ status: 200, body: { ok: true } }),
  };
  down = false;
  sent.length = 0;
  // A new user each test: the copy and queue are per user.
  net.setOfflineUser(`u${++user}`);
});

afterEach(() => net.setOfflineUser(null));

const pagesOf = (data: unknown) => (data as { pages: Page[] }).pages.map((p) => p.id);

describe("offline reads", () => {
  it("answers from the device's copy when the server doesn't answer", async () => {
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a"]);
    await new Promise((r) => setTimeout(r, 10)); // the copy is written in the background
    down = true;
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a"]);
    expect(net.offlineState().offline).toBe(true);
  });

  it("once offline, answers from the copy without waiting, and notices the server coming back", async () => {
    await net.offlineRequest("GET", "/api/pages");
    await new Promise((r) => setTimeout(r, 10));
    down = true;
    await net.offlineRequest("GET", "/api/pages"); // now offline
    // A server that's there but silent: the read doesn't wait for it.
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a"]);
    // Back: the read still answers from the copy, and its request brings the app back online.
    down = false;
    const refetch = new Promise((r) => window.addEventListener(net.OFFLINE_FLUSHED, r, { once: true }));
    routes["GET /api/pages"] = () => ({ status: 200, body: { pages: [page("a"), page("b")], archived: [], favorites: [] } });
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a"]);
    await refetch;
    expect(net.offlineState().offline).toBe(false);
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a", "b"]);
  });

  it("passes real errors through instead of the copy", async () => {
    routes["GET /api/pages/x"] = () => ({ status: 404, body: { error: "Page not found." } });
    await expect(net.offlineRequest("GET", "/api/pages/x")).rejects.toMatchObject({ status: 404 });
  });

  it("says plainly when nothing is saved for it", async () => {
    down = true;
    await expect(net.offlineRequest("GET", "/api/databases/never")).rejects.toMatchObject({ status: 0 });
  });

  it("previews a page from its saved text", async () => {
    const { idbSet } = await import("./db");
    await idbSet(`t:u${user}:a`, "## Goal\n\nShip it");
    down = true;
    expect(await net.offlineRequest("GET", "/api/pages/a/preview")).toEqual({ markdown: "## Goal\n\nShip it" });
    expect(await net.offlineRequest("GET", "/api/pages/b/preview")).toEqual({ markdown: "" });
  });

  it("treats a gateway error as the server being down", async () => {
    await net.offlineRequest("GET", "/api/pages");
    await new Promise((r) => setTimeout(r, 10));
    routes["GET /api/pages"] = () => ({ status: 502, body: {} });
    expect(pagesOf(await net.offlineRequest("GET", "/api/pages"))).toEqual(["a"]);
  });
});

describe("offline writes", () => {
  it("queues a new page, shows it, and sends it once the server is back", async () => {
    await net.offlineRequest("GET", "/api/pages");
    down = true;
    const made = (await net.offlineRequest("POST", "/api/pages", { id: "n1", title: "Jotted" })) as { page: Page };
    expect(made.page).toMatchObject({ id: "n1", title: "Jotted" });
    await net.offlineRequest("PATCH", "/api/pages/n1", { title: "Jotted down" });
    expect(net.offlineState().pending).toBe(2);
    expect(net.pendingPages().has("n1")).toBe(true);
    const listed = (await net.offlineRequest("GET", "/api/pages")) as { pages: Page[] };
    expect(listed.pages.find((p) => p.id === "n1")?.title).toBe("Jotted down");
    // The page made offline opens before the server knows it.
    expect(await net.offlineRequest("GET", "/api/pages/n1")).toMatchObject({ page: { id: "n1" } });

    const created: string[] = [];
    addEventListener(net.PAGE_CREATED, (e) => created.push((e as CustomEvent<string>).detail));
    routes["POST /api/pages"] = (b) => ({ status: 200, body: { page: page((b as { id: string }).id) } });
    routes["PATCH /api/pages/n1"] = () => ({ status: 200, body: { page: page("n1") } });
    down = false;
    await net.flushOutbox();
    expect(sent.filter((s) => !s.startsWith("GET"))).toEqual(["POST /api/pages", "PATCH /api/pages/n1"]);
    expect(net.offlineState().pending).toBe(0);
    expect(net.pendingPages().size).toBe(0);
    expect(created).toEqual(["n1"]);
  });

  it("keeps later writes behind queued ones, so the server sees them in order", async () => {
    down = true;
    await net.offlineRequest("PATCH", "/api/pages/a", { title: "1" });
    down = false;
    routes["PATCH /api/pages/a"] = () => ({ status: 200, body: {} });
    await net.offlineRequest("PATCH", "/api/pages/a", { title: "2" });
    expect(net.offlineState().pending).toBe(2);
    await net.flushOutbox();
    expect(sent.filter((s) => s.startsWith("PATCH"))).toEqual(["PATCH /api/pages/a", "PATCH /api/pages/a"]);
  });

  it("refuses writes that need the server", async () => {
    down = true;
    await expect(net.offlineRequest("POST", "/api/pages/a/comments", { body: "hi" })).rejects.toMatchObject({ status: 0 });
    expect(net.offlineState().pending).toBe(0);
  });

  it("drops a queued write the server refuses, and says so", async () => {
    down = true;
    await net.offlineRequest("DELETE", "/api/pages/gone");
    down = false;
    routes["DELETE /api/pages/gone"] = () => ({ status: 400, body: { error: "not found" } });
    await net.flushOutbox();
    expect(net.offlineState().pending).toBe(0);
    expect(net.offlineState().failed).toEqual([{ what: "Moving a page to Trash", error: "not found" }]);
  });

  it("keeps the queue across a reload", async () => {
    const me = `u${user}`;
    down = true;
    await net.offlineRequest("PUT", "/api/favorites/a");
    vi.resetModules();
    net = await import("./net");
    net.setOfflineUser(me);
    await net.offlineRequest("GET", "/api/pages").catch(() => {}); // waits for the queue to load
    expect(net.offlineState().pending).toBe(1);
  });
});

describe("signing in offline", () => {
  it("opens with the last signed-in state, and forgets it on sign-out", async () => {
    routes["GET /api/auth/state"] = () => ({ status: 200, body: { user: { id: "u9" }, needsSetup: false } });
    await net.offlineRequest("GET", "/api/auth/state");
    await new Promise((r) => setTimeout(r, 10));
    down = true;
    expect(await net.offlineRequest("GET", "/api/auth/state")).toMatchObject({ user: { id: "u9" } });
    await net.clearOfflineCopy();
    await expect(net.offlineRequest("GET", "/api/auth/state")).rejects.toThrow();
  });

  it("opens on the saved sign-in when the server is there but silent", async () => {
    routes["GET /api/auth/state"] = () => ({ status: 200, body: { user: { id: "u9" }, needsSetup: false } });
    await net.offlineRequest("GET", "/api/auth/state");
    await new Promise((r) => setTimeout(r, 10));
    // Tailscale on, no route to the server: the request neither answers nor fails.
    // (Real timers: fake ones stall fake-indexeddb.)
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(() => {}));
    const started = Date.now();
    expect(await net.offlineRequest("GET", "/api/auth/state")).toMatchObject({ user: { id: "u9" } });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(net.offlineState().offline).toBe(true);
  });
});

describe("live channel health and recovery", () => {
  it("marks reconnecting when SSE or collab drops, and flips offline when health probe fails", async () => {
    down = true;
    net.reportLiveChannel("reconnecting");
    expect(net.offlineState().reconnecting).toBe(true);
    await net.probeNow();
    expect(net.offlineState().offline).toBe(true);

    down = false;
    const kicked = new Promise<void>((r) => window.addEventListener(net.RECONNECT_KICK, () => r(), { once: true }));
    expect(await net.probeNow()).toBe(true);
    await kicked;
    expect(net.offlineState().offline).toBe(false);

    net.reportLiveChannel("connected");
    expect(net.offlineState().reconnecting).toBe(false);
  });

  it("tracks collab channels independently and clears reconnecting when closed", async () => {
    net.reportCollabStatus("p1", "reconnecting");
    expect(net.offlineState().reconnecting).toBe(true);
    net.reportCollabStatus("p1", "closed");
    expect(net.offlineState().reconnecting).toBe(false);
  });

  it("queues writes immediately when already offline instead of waiting on a dead socket", async () => {
    await net.offlineRequest("GET", "/api/pages");
    down = true;
    await net.offlineRequest("GET", "/api/pages");
    expect(net.offlineState().offline).toBe(true);
    const before = vi.mocked(fetch).mock.calls.length;
    const started = Date.now();
    await net.offlineRequest("PATCH", "/api/pages/a", { title: "Saved offline" });
    expect(Date.now() - started).toBeLessThan(500);
    expect(vi.mocked(fetch).mock.calls.length).toBe(before);
    expect(net.offlineState().pending).toBe(1);
  });

  it("emits AUTH_EXPIRED when an authenticated API call returns 401", async () => {
    routes["GET /api/pages"] = () => ({ status: 401, body: { error: "Not signed in." } });
    let expired = false;
    window.addEventListener(net.AUTH_EXPIRED, () => (expired = true), { once: true });
    await expect(net.offlineRequest("GET", "/api/pages")).rejects.toMatchObject({ status: 401 });
    expect(expired).toBe(true);
  });
});
