import { effectiveType, mapFilterGroup, type FilterMode, type QFilter, type QFilterGroup, type QProperty } from "./dbquery.ts";
import { isChoice } from "./dbschema.ts";

// ── Dashboards ───────────────────────────────────────────────────────────────
// dashboard view: rows of widgets, each one a view of this database or
// another. A widget is a linked view (db_views.link_id), so it has filters, sorts
// and a layout of its own. The dashboard's own filters apply on top, to every
// widget whose database has the property. Pure: layout changes and the filters
// are worked out here, for the app and the server alike.

export interface DashboardWidget {
  id: string;
  databaseId: string;
  /** The linked view it shows. */
  linkId: string;
  /** Its share of the row's width; a row's shares add up to 1. */
  width: number;
}
export interface DashboardRow {
  /** In pixels. */
  height: number;
  widgets: DashboardWidget[];
}
export interface DashboardLayout {
  rows: DashboardRow[];
}

export const MAX_WIDGETS = 12;
export const MAX_ROW_WIDGETS = 4;
export const WIDGET_HEIGHT = { min: 120, default: 320, max: 1200 };
/** No widget gets narrower than this share of its row. */
export const MIN_WIDTH = 0.15;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The row's widths as shares that add up to 1, none under the least. */
function shares(widgets: DashboardWidget[]): DashboardWidget[] {
  const total = widgets.reduce((n, w) => n + w.width, 0);
  const wide = widgets.map((w) => Math.max(MIN_WIDTH, w.width / total));
  const sum = wide.reduce((a, b) => a + b, 0);
  return widgets.map((w, i) => ({ ...w, width: Math.round((wide[i]! / sum) * 1000) / 1000 }));
}

/** Accept a stored layout of any shape and return a well-formed one. */
export function cleanDashboard(input: unknown): DashboardLayout {
  const rows = (input as Partial<DashboardLayout> | null | undefined)?.rows;
  const seen = new Set<string>();
  const id = (v: unknown): v is string => typeof v === "string" && /^[\w-]{1,64}$/.test(v);
  return {
    rows: (Array.isArray(rows) ? rows : []).slice(0, MAX_WIDGETS).flatMap((r: Partial<DashboardRow> | null): DashboardRow[] => {
      const widgets = (Array.isArray(r?.widgets) ? r.widgets : []).slice(0, MAX_ROW_WIDGETS).flatMap((w: Partial<DashboardWidget> | null): DashboardWidget[] => {
        if (!w || !id(w.id) || !id(w.databaseId) || !id(w.linkId) || seen.has(w.id) || seen.size >= MAX_WIDGETS) return [];
        seen.add(w.id);
        return [{ id: w.id, databaseId: w.databaseId, linkId: w.linkId, width: typeof w.width === "number" && w.width > 0 && Number.isFinite(w.width) ? w.width : 1 }];
      });
      const height = typeof r?.height === "number" && Number.isFinite(r.height) ? r.height : WIDGET_HEIGHT.default;
      return widgets.length ? [{ height: Math.round(clamp(height, WIDGET_HEIGHT.min, WIDGET_HEIGHT.max)), widgets: shares(widgets) }] : [];
    }),
  };
}

export const dashboardWidgets = (d: DashboardLayout): DashboardWidget[] => d.rows.flatMap((r) => r.widgets);

/** Where a widget goes: a row of its own before the row at `newRow`, or beside another widget. */
export type WidgetSpot = { newRow: number } | { beside: string; where: "before" | "after" };

const find = (d: DashboardLayout, id: string) => {
  for (const [row, r] of d.rows.entries()) {
    const at = r.widgets.findIndex((w) => w.id === id);
    if (at >= 0) return { row, at };
  }
  return null;
};

/** Whether a widget (one already there, or a new one) can go there. */
export function canPlace(d: DashboardLayout, id: string, spot: WidgetSpot): boolean {
  const from = find(d, id);
  if (!from && dashboardWidgets(d).length >= MAX_WIDGETS) return false;
  if ("newRow" in spot) return true;
  const to = find(d, spot.beside);
  return !!to && spot.beside !== id && (from?.row === to.row || d.rows[to.row]!.widgets.length < MAX_ROW_WIDGETS);
}

/** Add a widget, or move one that's there. New in a row, it gets an equal share of it. */
export function placeWidget(d: DashboardLayout, widget: Omit<DashboardWidget, "width">, spot: WidgetSpot): DashboardLayout {
  if (!canPlace(d, widget.id, spot)) return d;
  const from = find(d, widget.id);
  const rows = d.rows.map((r) => ({ ...r, widgets: r.widgets.filter((w) => w.id !== widget.id) }));
  if ("newRow" in spot) {
    const height = from ? d.rows[from.row]!.height : WIDGET_HEIGHT.default;
    rows.splice(clamp(spot.newRow, 0, rows.length), 0, { height, widgets: [{ ...widget, width: 1 }] });
    return cleanDashboard({ rows });
  }
  const to = find(d, spot.beside)!;
  const row = rows[to.row]!;
  // Moved within its row it keeps its width.
  const width = from?.row === to.row ? d.rows[from.row]!.widgets[from.at]!.width : row.widgets.reduce((n, w) => n + w.width, 0) / row.widgets.length;
  const at = row.widgets.findIndex((w) => w.id === spot.beside) + (spot.where === "after" ? 1 : 0);
  row.widgets.splice(at, 0, { ...widget, width });
  return cleanDashboard({ rows });
}

export function removeWidget(d: DashboardLayout, id: string): DashboardLayout {
  return cleanDashboard({ rows: d.rows.map((r) => ({ ...r, widgets: r.widgets.filter((w) => w.id !== id) })) });
}

/** Trade places with the widget before (-1) or after (1) it, counting across rows; the places keep their sizes. */
export function swapWidget(d: DashboardLayout, id: string, by: -1 | 1): DashboardLayout {
  const all = dashboardWidgets(d);
  const i = all.findIndex((w) => w.id === id);
  const other = all[i + by];
  if (i < 0 || !other) return d;
  const swap = (w: DashboardWidget) => (w.id === id ? { ...other, width: w.width } : w.id === other.id ? { ...all[i]!, width: w.width } : w);
  return { rows: d.rows.map((r) => ({ ...r, widgets: r.widgets.map(swap) })) };
}

/** Give a widget some of its right-hand neighbour's width (or the other way, below 0), as a share of the row. */
export function resizeWidget(d: DashboardLayout, id: string, by: number): DashboardLayout {
  const spot = find(d, id);
  const [a, b] = spot ? [d.rows[spot.row]!.widgets[spot.at]!, d.rows[spot.row]!.widgets[spot.at + 1]] : [];
  if (!spot || !a || !b) return d;
  const both = a.width + b.width;
  const width = clamp(a.width + by, Math.min(MIN_WIDTH, both / 2), Math.max(both - MIN_WIDTH, both / 2));
  const set = (w: DashboardWidget) => (w === a ? { ...w, width } : w === b ? { ...w, width: both - width } : w);
  return { rows: d.rows.map((r, i) => (i === spot.row ? { ...r, widgets: r.widgets.map(set) } : r)) };
}

export function resizeRow(d: DashboardLayout, row: number, height: number): DashboardLayout {
  return { rows: d.rows.map((r, i) => (i === row ? { ...r, height: Math.round(clamp(height, WIDGET_HEIGHT.min, WIDGET_HEIGHT.max)) } : r)) };
}

// ── Filters for every widget ─────────────────────────────────────────────────

export interface FilterRules {
  filters: QFilter[];
  filterMode: FilterMode;
  advancedFilter: QFilterGroup | null;
}
/** A database's columns, as filters read them. `title` is its title column. */
export interface FilterSource {
  databaseId: string;
  title: QProperty;
  properties: QProperty[];
}

/**
 * The dashboard's filters as a widget's database understands them. Another
 * database's property counts as the same when its name and type are, and its
 * options when their names are. A rule about a property it doesn't have is left
 * out, so that widget shows its rows as they are.
 */
export function widgetFilters(rules: Partial<FilterRules>, from: FilterSource, to: FilterSource): FilterRules {
  const translate = (f: QFilter): QFilter | null => {
    if (from.databaseId === to.databaseId) return f;
    const [a, b] = [from, to].map((s) => [s.title, ...s.properties]) as [QProperty[], QProperty[]];
    const prop = a.find((p) => p.id === f.propertyId);
    const twin = prop && b.find((p) => p.name.trim().toLowerCase() === prop.name.trim().toLowerCase() && effectiveType(p) === effectiveType(prop) && (p.id === "title") === (prop.id === "title"));
    if (!prop || !twin) return null;
    if (!isChoice(prop.type)) return { ...f, propertyId: twin.id };
    const option = (id: string) => {
      const name = prop.options.find((o) => o.id === id)?.name.toLowerCase();
      return twin.options.find((o) => o.name.toLowerCase() === name)?.id ?? id;
    };
    const value = Array.isArray(f.value) ? f.value.map(option) : typeof f.value === "string" ? option(f.value) : f.value;
    return { ...f, propertyId: twin.id, value };
  };
  return {
    filters: (rules.filters ?? []).flatMap((f) => translate(f) ?? []),
    filterMode: rules.filterMode ?? "and",
    advancedFilter: mapFilterGroup(rules.advancedFilter, translate),
  };
}
