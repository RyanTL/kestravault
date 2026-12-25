import { applyView, type FilterMode, type QFilter, type QFilterGroup, type QProperty, type QRow, type QSort } from "./dbquery.ts";

// ── Sub-items ────────────────────────────────────────────────────────────────
// sub-items: a database's rows can sit under other rows of it, by a
// two-way relation to itself ("Parent item" and its mirror, "Sub-item"). A
// view nests them in toggles (tables and lists), shows every row on one level,
// or only the parents, and says which rows its filters are about. Pure: the
// app and the MCP tools read a view's rows through here.

/** nested = sub-items inside their parent's toggle (table and list; other layouts read it as flat). */
export const SUB_ITEM_SHOWS = ["nested", "flat", "parents"] as const;
export type SubItemShow = (typeof SUB_ITEM_SHOWS)[number];
/**
 * What a nested view's filters go by: every row ("both"), only parents, whose
 * sub-items come along whatever they are ("parents"), or only sub-items, whose
 * parents come along ("sub_items").
 */
export const SUB_ITEM_FILTERS = ["both", "parents", "sub_items"] as const;
export type SubItemFilter = (typeof SUB_ITEM_FILTERS)[number];

/** The two properties sub-items run on, by id: a row's parent, and that parent's sub-items. */
export interface SubItems {
  parent: string;
  child: string;
}

export interface SubItemSettings {
  subItemShow?: SubItemShow;
  subItemFilter?: SubItemFilter;
}

export interface ViewRows<R> {
  /** The rows on the first level, in order. */
  rows: R[];
  /** The rows nested under each, by parent id (none unless the view nests). */
  kids: Map<string, R[]>;
}

/** Each row's parent, where it has one here. Rows that would sit under themselves have none, so a loop can't hide them. */
export function parentsOf(rows: QRow[], sub: SubItems): Map<string, string> {
  const ids = new Set(rows.map((r) => r.id));
  const raw = new Map<string, string>();
  for (const r of rows) {
    const v = r.values[sub.parent];
    const id = Array.isArray(v) ? v.find((x) => ids.has(x)) : undefined;
    if (id) raw.set(r.id, id);
  }
  const out = new Map(raw);
  for (const id of raw.keys()) {
    const seen = new Set([id]);
    for (let p = out.get(id); p; p = out.get(p)) {
      if (!seen.has(p)) {
        seen.add(p);
        continue;
      }
      out.delete(id);
      break;
    }
  }
  return out;
}

/** A row and everything under it. */
export function withSubItems(id: string, parents: Map<string, string>): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [row, parent] of parents)
      if (out.has(parent) && !out.has(row)) {
        out.add(row);
        grew = true;
      }
  }
  return out;
}

/** A view's rows, filtered and sorted, with sub-items where the view puts them. */
export function viewRows<R extends QRow>(
  all: R[],
  properties: QProperty[],
  config: { filters: QFilter[]; sorts: QSort[]; filterMode?: FilterMode; advancedFilter?: QFilterGroup | null } & SubItemSettings,
  sub: SubItems | null | undefined,
  /** The layout nests rows (a table or a list). */
  nests: boolean,
  names?: (id: string) => string,
  now?: Date,
): ViewRows<R> {
  const matched = applyView(all, properties, config, names, now);
  const show = config.subItemShow ?? "nested";
  if (!sub || show === "flat" || (show === "nested" && !nests)) return { rows: matched, kids: new Map() };
  const parents = parentsOf(all, sub);
  if (show === "parents") return { rows: matched.filter((r) => !parents.has(r.id)), kids: new Map() };

  let keep = new Set(matched.map((r) => r.id));
  const filtering = config.filters.length > 0 || !!config.advancedFilter;
  const by = config.subItemFilter ?? "both";
  if (filtering && by === "parents") {
    const tops = matched.filter((r) => !parents.has(r.id)).map((r) => r.id);
    keep = new Set(tops);
    for (const r of all) {
      let top = r.id;
      for (let p = parents.get(top); p; p = parents.get(p)) top = p;
      if (keep.has(top)) keep.add(r.id);
    }
  } else if (filtering && by === "sub_items") {
    keep = new Set();
    for (const r of matched) {
      if (!parents.has(r.id)) continue;
      for (let p: string | undefined = r.id; p; p = parents.get(p)) keep.add(p);
    }
  }
  const rows: R[] = [];
  const kids = new Map<string, R[]>();
  for (const r of applyView(all, properties, { filters: [], sorts: config.sorts }, names, now)) {
    if (!keep.has(r.id)) continue;
    const p = parents.get(r.id);
    if (!p || !keep.has(p)) rows.push(r); // its parent is filtered out: it stands on its own
    else if (kids.has(p)) kids.get(p)!.push(r);
    else kids.set(p, [r]);
  }
  return { rows, kids };
}

/** Rows with everything nested under them, each parent right before its sub-items. */
export function flattenRows<R extends QRow>(rows: R[], kids: Map<string, R[]>): R[] {
  return kids.size ? rows.flatMap((r) => [r, ...flattenRows(kids.get(r.id) ?? [], kids)]) : rows;
}
