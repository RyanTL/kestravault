// ── Manual row order ─────────────────────────────────────────────────────────
// Rows keep their manual order in their page's `position` (a float), so moving
// one only rewrites that row: it takes a position between its new neighbours.
// Pure functions, tested in reorder.test.ts.

export interface Positioned {
  id: string;
  position: number;
}

export type DropWhere = "before" | "after";

/**
 * The position that puts `movingId` next to `targetId` in a list shown in
 * manual order. With no target (`targetId` null) it goes to the end.
 */
export function positionFor(rows: Positioned[], movingId: string, targetId: string | null, where: DropWhere): number {
  const list = rows.filter((r) => r.id !== movingId);
  const i = targetId === null ? -1 : list.findIndex((r) => r.id === targetId);
  if (i < 0) {
    const last = list[list.length - 1];
    return last ? last.position + 1 : 1;
  }
  const prev = where === "before" ? list[i - 1] : list[i];
  const next = where === "before" ? list[i] : list[i + 1];
  if (prev && next) return (prev.position + next.position) / 2;
  if (prev) return prev.position + 1;
  return next!.position - 1;
}

/**
 * The list's ids in their new order once `movingId` is dropped next to
 * `targetId` (or at the end). For a sorted view, whose shown order becomes
 * the manual one when its sorts are removed.
 */
export function movedOrder(ids: string[], movingId: string, targetId: string | null, where: DropWhere): string[] {
  const list = ids.filter((id) => id !== movingId);
  const i = targetId === null ? -1 : list.indexOf(targetId);
  if (i < 0) return [...list, movingId];
  list.splice(where === "before" ? i : i + 1, 0, movingId);
  return list;
}

/** Positions that give rows this order, only for the rows whose position has to change. */
export function renumber(order: string[], current: Map<string, number>): { id: string; position: number }[] {
  const out: { id: string; position: number }[] = [];
  order.forEach((id, i) => {
    const position = i + 1;
    if (current.get(id) !== position) out.push({ id, position });
  });
  return out;
}
