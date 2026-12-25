import type { Page } from "./api";

/**
 * The page that locks this one from AI: itself, or the nearest page above it
 * that is locked (sub-pages inherit the lock). undefined when AI may read it.
 * Mirrors aiLockedIds in server/pages.ts, which is what actually enforces it.
 */
export function aiLockSource(byId: ReadonlyMap<string, Page>, page: Page | undefined): Page | undefined {
  const seen = new Set<string>();
  for (let p = page; p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) {
    if (p.aiLocked) return p;
    seen.add(p.id);
  }
  return undefined;
}
