// ── Dropping pages onto the sidebar from elsewhere ───────────────────────────
// A database row is a page, so dragging one out of a table onto the sidebar
// moves it there, like dragging a page within the tree. The row drag
// (database/useRowDrag.ts) follows the pointer itself, so it can't use the
// tree's HTML5 drop handlers: it finds the tree row under the pointer here and
// tells the sidebar, which owns the hint and the move, through two events.
// Tree rows carry `data-tree-page`, section heads `data-tree-section`.

export type TreeDropWhere = "before" | "after" | "inside";
/** A spot in the sidebar: next to or inside a page, or the top of a section. */
export type TreeDrop =
  | { pageId: string; where: TreeDropWhere }
  | { section: "private" | "workspace" };

/** The sidebar's hint changed (null clears it). */
export const TREE_DROP_HINT = "kv-tree-drop-hint";
/** Move a page to a spot: `{ pageId, to }`. */
export const TREE_DROP = "kv-tree-drop";

/** The tree spot under (x, y), if any. */
export function treeDropAt(x: number, y: number): TreeDrop | null {
  const el = document.elementFromPoint(x, y);
  const row = el?.closest<HTMLElement>("[data-tree-page]");
  if (row) {
    const r = row.getBoundingClientRect();
    const f = (y - r.top) / r.height;
    return { pageId: row.dataset.treePage!, where: treeWhere(f) };
  }
  const head = el?.closest<HTMLElement>("[data-tree-section]");
  const section = head?.dataset.treeSection;
  return section === "private" || section === "workspace" ? { section } : null;
}

/** Where a drop lands for a pointer `f` (0 = top, 1 = bottom) of the way down a tree row. */
export const treeWhere = (f: number): TreeDropWhere => (f < 0.28 ? "before" : f > 0.72 ? "after" : "inside");

export function hintTreeDrop(drop: TreeDrop | null) {
  dispatchEvent(new CustomEvent(TREE_DROP_HINT, { detail: drop }));
}

export function dropOnTree(pageId: string, to: TreeDrop) {
  dispatchEvent(new CustomEvent(TREE_DROP, { detail: { pageId, to } }));
}

export const sameTreeDrop = (a: TreeDrop | null, b: TreeDrop | null) =>
  a === b ||
  (!!a &&
    !!b &&
    ("section" in a
      ? "section" in b && a.section === b.section
      : !("section" in b) && a.pageId === b.pageId && a.where === b.where));
