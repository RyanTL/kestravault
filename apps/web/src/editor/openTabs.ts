import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Node, ResolvedPos } from "prosemirror-model";

// Which tab each tabs block (Tabs.tsx) shows. It's how you're reading the page,
// not part of it: kept per browser, like which toggles are open.

const shown = new Map<string, string>();
const listeners = new Set<() => void>();
const keyOf = (tabsId: string) => `tab-${tabsId}`;

function remembered(tabsId: string): string | null {
  const now = shown.get(tabsId);
  if (now !== undefined) return now;
  let kept: string | null = null;
  try {
    kept = localStorage.getItem(keyOf(tabsId));
  } catch {
    /* no storage: the first tab */
  }
  if (kept) shown.set(tabsId, kept);
  return kept;
}

/** The tab that shows, of the ones there are: the one last opened, else the first. */
export function shownTab(tabsId: string, tabIds: string[]): string | undefined {
  const last = remembered(tabsId);
  return last && tabIds.includes(last) ? last : tabIds[0];
}

export function openTab(tabsId: string, tabId: string): void {
  if (remembered(tabsId) === tabId) return;
  shown.set(tabsId, tabId);
  try {
    localStorage.setItem(keyOf(tabsId), tabId);
  } catch {
    /* no storage: only until a reload */
  }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const useShownTab = (tabsId: string, tabIds: string[]): string | undefined => useSyncExternalStore(subscribe, () => shownTab(tabsId, tabIds));

/** Open the tabs an element is in, so there's something to scroll to. */
export function openTabsAround(el: Element): void {
  flushSync(() => {
    for (let tab = el.closest<HTMLElement>(".kv-tab"); tab; tab = tab.parentElement?.closest<HTMLElement>(".kv-tab") ?? null) {
      const tabs = tab.closest<HTMLElement>(".kv-tabs");
      if (tabs?.dataset.id && tab.dataset.id) openTab(tabs.dataset.id, tab.dataset.id);
    }
  });
}

/** Open the tabs a position in the document is in. */
export function openTabsAt(doc: Node, pos: number): void {
  const at = doc.resolve(pos);
  for (let depth = at.depth; depth > 1; depth--) if (at.node(depth).type.name === "tab") openTab(String(at.node(depth - 1).attrs.id), String(at.node(depth).attrs.id));
}

/** How deep the outermost tab around a position that isn't open is; null when all of them are. */
export function hiddenTabAt(at: ResolvedPos): number | null {
  for (let depth = 2; depth <= at.depth; depth++) {
    if (at.node(depth).type.name !== "tab") continue;
    const tabs = at.node(depth - 1);
    const ids = Array.from({ length: tabs.childCount }, (_, i) => String(tabs.child(i).attrs.id));
    if (shownTab(String(tabs.attrs.id), ids) !== at.node(depth).attrs.id) return depth;
  }
  return null;
}
