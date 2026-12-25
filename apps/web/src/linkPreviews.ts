import { useEffect, useSyncExternalStore } from "react";
import { shortAddress, type LinkPreview } from "../shared/links.ts";
import { api } from "./api";
import { idbGet, idbSet } from "./offline/db";
import { FILES_CACHE, isUnreachable, offlineState, subscribeOffline } from "./offline/net";

// ── Link previews ────────────────────────────────────────────────────────────
// What the outside addresses on a page lead to: titles, words and pictures the
// server read (server/linkPreviews.ts). Kept on the device too, so a bookmark
// shows with no connection.

/** `null` when it isn't known and the server can't be asked now. */
type State = LinkPreview | "loading" | null;

const known = new Map<string, State>();
const listeners = new Set<() => void>();
const say = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

const deviceKey = (url: string) => `link:${url}`;

function learn(previews: Record<string, LinkPreview>) {
  for (const [url, p] of Object.entries(previews)) {
    known.set(url, p);
    if (p.title) void idbSet(deviceKey(url), p).catch(() => undefined);
  }
  say();
}

let asked: string[] = [];

/** Those the server knows; with `read`, it goes and looks at the others too. */
const fetchPreviews = async (urls: string[], read?: boolean) => (await api.post<{ previews: Record<string, LinkPreview> }>("/api/link-previews", { urls, read })).previews;

/** Find out what an address leads to, if that isn't known yet. */
export function wantPreview(url: string): void {
  if (known.has(url)) return;
  known.set(url, "loading");
  // Everything a page asks for as it opens goes together.
  if (!asked.length)
    queueMicrotask(() => {
      const urls = asked;
      asked = [];
      void ask(urls);
    });
  asked.push(url);
}

async function ask(urls: string[]): Promise<void> {
  // The device's copy shows at once; a preview doesn't change, so nothing is asked for those.
  const here = await Promise.all(urls.map((url) => idbGet<LinkPreview>(deviceKey(url)).catch(() => undefined)));
  const missing = urls.filter((url, i) => {
    if (here[i]) known.set(url, here[i]);
    return !here[i];
  });
  say();
  if (!missing.length) return;
  try {
    for (let i = 0; i < missing.length; i += 200) learn(await fetchPreviews(missing.slice(i, i + 200)));
    // The rest need a visit to each site, which can take seconds: one by one, so a slow one holds up no other.
    const rest = missing.filter((url) => known.get(url) === "loading");
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let url = rest.shift(); url; url = rest.shift()) learn(await fetchPreviews([url], true));
      }),
    );
  } catch (err) {
    if (!isUnreachable(err) && !offlineState().offline) console.warn("Link previews:", err);
  }
  for (const url of missing) if (known.get(url) === "loading") known.set(url, null);
  say();
}

// Back online: ask again for what couldn't be had.
let wasOffline = false;
subscribeOffline(() => {
  const { offline } = offlineState();
  if (wasOffline && !offline) {
    const again = [...known].filter(([, p]) => p === null).map(([url]) => url);
    for (const url of again) known.delete(url);
    again.forEach(wantPreview);
  }
  wasOffline = offline;
});

export function useLinkPreview(url: string): State {
  useEffect(() => {
    if (url) wantPreview(url);
  }, [url]);
  return useSyncExternalStore(subscribe, () => (url ? (known.get(url) ?? "loading") : null));
}

/** What an address is called as far as this device knows: its title, else the address. */
export function linkTitle(url: string): string {
  const p = known.get(url);
  return (p && p !== "loading" && p.title) || shortAddress(url);
}

export const previewPicture = (p: LinkPreview, which: "image" | "icon"): string => `/api/link-previews/${p.id}/${which}`;

/** For the offline copy (offline/sync.ts): what these addresses lead to, pictures included. */
export async function savePreviews(urls: string[]): Promise<void> {
  const missing: string[] = [];
  for (const url of urls) if (!(await idbGet(deviceKey(url)))) missing.push(url);
  if (!missing.length) return;
  const cache = typeof caches === "undefined" ? null : await caches.open(FILES_CACHE);
  for (let i = 0; i < missing.length; i += 10) {
    const previews = await fetchPreviews(missing.slice(i, i + 10), true);
    learn(previews);
    for (const p of Object.values(previews))
      for (const which of ["icon", "image"] as const) {
        const at = location.origin + previewPicture(p, which);
        if (p[which] && cache && !(await cache.match(at))) await cache.add(at).catch(() => undefined);
      }
  }
}
