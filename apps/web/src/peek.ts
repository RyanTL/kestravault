// ── Side peek ────────────────────────────────────────────────────────────────
// opens a database row in a panel at the right of the page (its "side
// peek") instead of leaving the database. The app shows one while it can (a
// desktop window, not a phone or the native iOS shell, which open the row as
// a page); a database asks for it through openPeek and navigates when it's
// refused.

type PeekHandler = (pageId: string) => void;

let handler: PeekHandler | null = null;

/** The app registers what showing a peek means; null while it can't show one. */
export function setPeekHandler(fn: PeekHandler | null): void {
  handler = fn;
}

/** Show a page in the side peek. False when there's no peek here, so the caller should open the page instead. */
export function openPeek(pageId: string): boolean {
  if (!handler) return false;
  handler(pageId);
  return true;
}
