import { OPTION_COLORS, type OptionColor } from "./dbschema.ts";
import { TITLE, filterOps, isComplete, matchesFilter, type QFilter, type QProperty, type QRow } from "./dbquery.ts";

// ── Conditional color ────────────────────────────────────────────────────────
// "Conditional color": rows take a background when a property says so
// (Due is before today → red). Each rule is a filter with a color. A row takes
// the first rule it matches; in a table a rule can color only its own cell.
// Both server and client load this file.

export const COLOR_TARGETS = ["row", "property"] as const;
export type ColorTarget = (typeof COLOR_TARGETS)[number];

export interface ColorRule extends QFilter {
  color: OptionColor;
  /** The whole row, or (in a table) only that property's cell. */
  target: ColorTarget;
}

/** What a rule can color with: every option color but the plain one. */
export const RULE_COLORS = OPTION_COLORS.filter((c) => c !== "default");
export const MAX_COLOR_RULES = 20;

export interface RowColors {
  row: OptionColor | null;
  /** By property id ("title" for the name). */
  cells: Record<string, OptionColor>;
}

/** The colors a view's rules give a row. A rule that's unfinished, or about a property that's gone, colors nothing. */
export function rowColors(row: QRow, properties: QProperty[], rules: ColorRule[] | undefined, now: Date = new Date()): RowColors {
  const out: RowColors = { row: null, cells: {} };
  for (const rule of rules ?? []) {
    const prop = rule.propertyId === TITLE.id ? TITLE : properties.find((p) => p.id === rule.propertyId);
    if (!prop || !filterOps(prop.type, prop.config).some((o) => o.op === rule.op) || !isComplete(prop, rule)) continue;
    if (rule.target === "row" ? out.row : out.cells[prop.id]) continue;
    if (!matchesFilter(row, prop, rule, now)) continue;
    if (rule.target === "row") out.row = rule.color;
    else out.cells[prop.id] = rule.color;
  }
  return out;
}
