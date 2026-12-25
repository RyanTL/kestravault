import { isPeople } from "../../shared/dbschema.ts";
import type { Property, PropertyValue } from "../api";
import type { Row } from "./query";

// ── Bulk edit ────────────────────────────────────────────────────────────────
// Editing a property of several rows at once. The picker opens on what the rows
// have in common; picking a value sets it on all of them. Where a property holds
// several values (tags, people, linked rows), only what was added or taken off
// changes, so each row keeps the rest of its own. Tested in bulk.test.ts.

const holdsMany = (p: Property) => p.type === "multi_select" || p.type === "relation" || isPeople(p.type);
const listOf = (v: PropertyValue | null | undefined): string[] => (Array.isArray(v) ? v : []);

/** What the picker shows for these rows: the value they all have, or the ones they share. */
export function sharedValue(prop: Property, rows: Pick<Row, "values">[]): PropertyValue | undefined {
  const [first, ...rest] = rows.map((r) => r.values[prop.id]);
  if (holdsMany(prop)) {
    const all = listOf(first).filter((id) => rest.every((v) => listOf(v).includes(id)));
    return all.length ? all : undefined;
  }
  return rest.every((v) => (v ?? null) === (first ?? null)) ? first : undefined;
}

/** What each row holds once the picker goes from `shared` to `next`. */
export function bulkValues(prop: Property, rows: Pick<Row, "id" | "values">[], shared: PropertyValue | undefined, next: PropertyValue | null): { id: string; value: PropertyValue | null }[] {
  if (!holdsMany(prop)) return rows.map((r) => ({ id: r.id, value: next }));
  const [was, now] = [listOf(shared), listOf(next)];
  const gone = new Set(was.filter((id) => !now.includes(id)));
  const added = now.filter((id) => !was.includes(id));
  return rows.map((r) => {
    const own = listOf(r.values[prop.id]).filter((id) => !gone.has(id));
    const value = [...own, ...added.filter((id) => !own.includes(id))];
    return { id: r.id, value: value.length ? value : null };
  });
}

/** The rows selected after clicking a row's box; with Shift, every row from the last one clicked. */
export function toggleRow(selected: ReadonlySet<string>, order: string[], id: string, from?: string | null): Set<string> {
  const next = new Set(selected);
  const on = !selected.has(id);
  const [a, b] = [from ? order.indexOf(from) : -1, order.indexOf(id)];
  const range = a < 0 || b < 0 ? [id] : order.slice(Math.min(a, b), Math.max(a, b) + 1);
  for (const x of range) if (on) next.add(x);
  else next.delete(x);
  return next;
}

/**
 * Which tabs fit in `room`, as their indexes. When they don't all, the rest go
 * in a "N more…" menu (`more` wide); the open one always has a tab.
 */
export function fitTabs(widths: number[], active: number, room: number, more: number, gap = 2): number[] {
  const all = widths.map((_, i) => i);
  if (widths.reduce((sum, w) => sum + w + gap, 0) <= room) return all;
  let left = room - more - gap - (widths[active] ?? 0) - gap;
  let full = false;
  return all.filter((i) => {
    if (i === active) return true;
    left -= widths[i]! + gap;
    if (left < 0) full = true;
    return !full;
  });
}
