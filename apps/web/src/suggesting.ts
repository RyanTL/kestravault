import { useSyncExternalStore } from "react";

// ── Suggesting ───────────────────────────────────────────────────────────────
// Which open pages take edits as suggestions ("Suggest edits"). It's
// how you're working right now, not something about the page: it lasts until
// it's turned off or the app is reloaded, and only here.

const on = new Set<string>();
const subs = new Set<() => void>();

export const isSuggesting = (pageId: string): boolean => on.has(pageId);
export function setSuggesting(pageId: string, now: boolean): void {
  if (on.has(pageId) === now) return;
  if (now) on.add(pageId);
  else on.delete(pageId);
  subs.forEach((f) => f());
}
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
export const useSuggesting = (pageId: string): boolean => useSyncExternalStore(subscribe, () => on.has(pageId));
