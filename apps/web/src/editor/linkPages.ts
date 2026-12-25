import type { Page } from "../api";
import { pageTitle } from "../store";

// Pages the "Link to page" menu can offer. Archived and trashed pages stay out:
// a link to one would open a page the sidebar no longer shows.

export type LinkPage = Pick<Page, "id" | "parentId" | "title" | "updatedAt" | "deletedAt" | "archivedAt">;

/** How many matches the menu lists. Past this, type to narrow. */
export const LINK_PAGE_LIMIT = 40;

export function linkPageCandidates<T extends LinkPage>(pages: Iterable<T>, query: string): T[] {
  const q = query.trim().toLowerCase();
  const live = [...pages].filter((p) => !p.deletedAt && !p.archivedAt);
  const matched = q ? live.filter((p) => pageTitle(p).toLowerCase().includes(q)) : live;
  matched.sort((a, b) => {
    if (q) {
      const as = pageTitle(a).toLowerCase().startsWith(q) ? 0 : 1;
      const bs = pageTitle(b).toLowerCase().startsWith(q) ? 0 : 1;
      if (as !== bs) return as - bs;
    }
    if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
    return pageTitle(a).localeCompare(pageTitle(b));
  });
  return matched.slice(0, LINK_PAGE_LIMIT);
}

/** Parent titles, nearest last, so two notes with the same name can be told apart. */
export function pageTrail(
  byId: ReadonlyMap<string, Pick<Page, "id" | "parentId" | "title">>,
  page: Pick<Page, "id" | "parentId">,
): string {
  const names: string[] = [];
  const seen = new Set<string>([page.id]);
  let id = page.parentId;
  while (id && !seen.has(id)) {
    const parent = byId.get(id);
    if (!parent) break;
    seen.add(id);
    names.unshift(pageTitle(parent));
    id = parent.parentId;
  }
  if (names.length > 4) names.splice(0, names.length - 4);
  return names.join(" / ");
}
