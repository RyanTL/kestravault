import type { Page, PropertyValue } from "../api";
import { formatNumber, isPercentFunction, numberFormatOf, rollupConfig, rollupKind, type PropertyConfig, type PropertyType } from "../../shared/dbschema.ts";

// ── Relation and rollup helpers ──────────────────────────────────────────────
// A relation value is the ids of the linked rows. The server only sends ids the
// user may open, and the workspace tree holds exactly the pages they can see, so
// titles and icons come from the tree: nothing about a row travels twice, and an
// id the tree doesn't know (a row trashed a moment ago) simply isn't shown.

export interface LinkedRow {
  id: string;
  title: string;
  icon: string | null;
}

type PageLike = Pick<Page, "id" | "title" | "icon" | "parentId" | "isDatabase">;

/** What a relation cell needs from the workspace. */
export interface LinkContext {
  /** A page by id, if the user can see it. */
  row: (id: string) => LinkedRow | undefined;
  /** The rows of a database that could be linked, by name (empty query: all of them). */
  candidates: (databaseId: string, query: string) => LinkedRow[];
  /** A database page, if the user can see it. */
  database: (id: string) => LinkedRow | undefined;
  /** Every database the user can see, for choosing a relation's target. */
  databases: () => LinkedRow[];
  open: (id: string) => void;
}

const toRow = (p: PageLike): LinkedRow => ({ id: p.id, title: p.title, icon: p.icon });

export function makeLinkContext(pages: PageLike[], open: (id: string) => void): LinkContext {
  const byId = new Map(pages.map((p) => [p.id, p]));
  return {
    row: (id) => (byId.has(id) ? toRow(byId.get(id)!) : undefined),
    database: (id) => (byId.get(id)?.isDatabase ? toRow(byId.get(id)!) : undefined),
    databases: () => pages.filter((p) => p.isDatabase).map(toRow),
    candidates: (databaseId, query) => {
      const q = query.trim().toLowerCase();
      return pages
        .filter((p) => p.parentId === databaseId && (!q || (p.title || "Untitled").toLowerCase().includes(q)))
        .map(toRow);
    },
    open,
  };
}

/** The linked rows of a relation value that the workspace knows, in order. */
export function linkedRows(value: PropertyValue | undefined, links: LinkContext): LinkedRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((id) => {
    const row = links.row(id);
    return row ? [row] : [];
  });
}

/** The relation value after clicking a row in the picker: linked rows unlink, others link. */
export function toggleLink(current: PropertyValue | undefined, id: string): string[] {
  const ids = Array.isArray(current) ? current : [];
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/** A number as a person reads it, with % for the percent rollups. */
export function formatRollupNumber(value: number, config: PropertyConfig | null | undefined): string {
  const fn = rollupConfig({ type: "rollup", config })?.function;
  const format = numberFormatOf({ type: "rollup", config });
  if (format) return formatNumber(value, format);
  const text = value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return fn && isPercentFunction(fn) ? `${text}%` : text;
}

/** How a rollup's value should be drawn. */
export const rollupDisplay = (config: PropertyConfig | null | undefined): "number" | "date" | "list" => {
  const fn = rollupConfig({ type: "rollup", config })?.function;
  return fn ? rollupKind(fn) : "list";
};

/** Properties a rollup may read: anything in the related database except relations, rollups, formulas and buttons. */
export const canRollUp = (type: PropertyType): boolean => type !== "relation" && type !== "rollup" && type !== "formula" && type !== "button";
