import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { idbGet, idbSet } from "./offline/db";

// ── What this person let each HTML block use ─────────────────────────────────
// Kept on the server, so one yes counts on all their devices, and on this
// device for when it's offline. `net:cdn.example.com` is a site it may load
// from (server/htmlBlocks.ts).

const HERE = "html-access";
let allowed: Record<string, string[]> | null = null;
let asking: Promise<void> | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

function learn(next: Record<string, string[]>) {
  allowed = next;
  void idbSet(HERE, next).catch(() => undefined);
  listeners.forEach((fn) => fn());
}

const load = () =>
  (asking ??= api
    .get<{ allowed: Record<string, string[]> }>("/api/html-access")
    .then((r) => learn(r.allowed))
    .catch(async () => {
      asking = null; // asked again by the next block that shows
      if (!allowed) learn((await idbGet<Record<string, string[]>>(HERE).catch(() => undefined)) ?? {});
    }));

/** What this person allowed the block; null while that isn't known. `ask` only when it wants something. */
export function useAllowed(blockId: string, ask: boolean): string[] | null {
  const known = useSyncExternalStore(subscribe, () => allowed);
  useEffect(() => {
    if (ask) void load();
  }, [ask]);
  return known && (known[blockId] ?? NOTHING);
}
const NOTHING: string[] = [];

export async function allow(blockId: string, items: string[]): Promise<void> {
  const next = [...new Set([...(allowed?.[blockId] ?? []), ...items])];
  learn({ ...allowed, [blockId]: next });
  await api.post(`/api/html-access/${blockId}`, { items });
}
