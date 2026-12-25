import {
  STATUS_GROUPS,
  formulaConfig,
  isDateLike,
  isPeople,
  isTextLike,
  rollupConfig,
  rollupKind,
  type PropertyConfig,
  type PropertyType,
  type SelectOption,
} from "./dbschema.ts";
import { dateEnd, dateStart } from "./dbdate.ts";
import { readFileText } from "./dbfiles.ts";
import { placeLabel } from "./place.ts";

// ── View queries ─────────────────────────────────────────────────────────────
// Filtering, sorting and grouping are pure functions over a database's rows.
// The client runs them for the open view (rows are already loaded), and the
// server runs the very same code for the MCP `query_database` tool, so what an
// agent asks for is exactly what a view shows.

export type Value = string | number | boolean | string[];

export interface QProperty {
  id: string;
  name: string;
  type: PropertyType;
  options: SelectOption[];
  /** Relation, rollup and formula settings (a rollup or formula filters and sorts as its result). */
  config?: PropertyConfig | null;
}

export interface QFilter {
  propertyId: string;
  op: string;
  value?: Value | null;
}

export interface QSort {
  propertyId: string;
  direction: "asc" | "desc";
}

export interface QRow {
  id: string;
  title: string;
  position: number;
  createdAt: number;
  values: Record<string, Value>;
}

/** The row's Name column, treated like a text property everywhere. */
export const TITLE: QProperty = { id: "title", name: "Name", type: "text", options: [] };

export interface FilterOp {
  op: string;
  label: string;
  /** Whether the filter takes a value (is empty / is checked don't). */
  needsValue: boolean;
}

const EMPTY_OPS: FilterOp[] = [
  { op: "is_empty", label: "is empty", needsValue: false },
  { op: "is_not_empty", label: "is not empty", needsValue: false },
];

/**
 * The type a property filters, sorts and groups like. A rollup behaves as what
 * it produces: a number, a date, or (for the list functions) text; a formula as
 * its result type (number, text, checkbox or date). An ID is a number, who made
 * or last edited a row is a person, and a place is its name and address.
 */
export function effectiveType(prop: { type: PropertyType; config?: PropertyConfig | null }): PropertyType {
  if (prop.type === "formula") return formulaConfig(prop)?.resultType ?? "text";
  if (prop.type === "unique_id") return "number";
  if (isPeople(prop.type)) return "person";
  if (prop.type === "place") return "text";
  if (prop.type !== "rollup") return prop.type;
  const kind = rollupKind(rollupConfig(prop)?.function ?? "show_original");
  return kind === "number" ? "number" : kind === "date" ? "date" : "text";
}

export function filterOps(rawType: PropertyType, config?: PropertyConfig | null): FilterOp[] {
  const type = effectiveType({ type: rawType, config });
  if (isTextLike(type))
    return [
      { op: "contains", label: "contains", needsValue: true },
      { op: "not_contains", label: "does not contain", needsValue: true },
      { op: "is", label: "is", needsValue: true },
      { op: "is_not", label: "is not", needsValue: true },
      { op: "starts_with", label: "starts with", needsValue: true },
      { op: "ends_with", label: "ends with", needsValue: true },
      ...EMPTY_OPS,
    ];
  if (isDateLike(type))
    return [
      { op: "is", label: "is", needsValue: true },
      { op: "before", label: "is before", needsValue: true },
      { op: "after", label: "is after", needsValue: true },
      { op: "on_or_before", label: "is on or before", needsValue: true },
      { op: "on_or_after", label: "is on or after", needsValue: true },
      { op: "within", label: "is within", needsValue: true },
      ...EMPTY_OPS,
    ];
  switch (type) {
    case "number":
      return [
        { op: "eq", label: "=", needsValue: true },
        { op: "neq", label: "≠", needsValue: true },
        { op: "gt", label: ">", needsValue: true },
        { op: "lt", label: "<", needsValue: true },
        { op: "gte", label: "≥", needsValue: true },
        { op: "lte", label: "≤", needsValue: true },
        ...EMPTY_OPS,
      ];
    case "select":
    case "status":
      return [
        { op: "is", label: "is", needsValue: true },
        { op: "is_not", label: "is not", needsValue: true },
        ...EMPTY_OPS,
      ];
    case "multi_select":
    case "person":
      return [
        { op: "contains", label: "contains", needsValue: true },
        { op: "not_contains", label: "does not contain", needsValue: true },
        ...EMPTY_OPS,
      ];
    case "relation":
      return [
        { op: "contains", label: "contains", needsValue: true },
        { op: "does_not_contain", label: "does not contain", needsValue: true },
        ...EMPTY_OPS,
      ];
    case "checkbox":
      return [
        { op: "checked", label: "is checked", needsValue: false },
        { op: "unchecked", label: "is unchecked", needsValue: false },
      ];
    case "button":
      return [];
    default:
      return EMPTY_OPS;
  }
}

export const valueOf = (row: QRow, prop: QProperty): Value | undefined =>
  prop.id === TITLE.id ? row.title || undefined : prop.type === "place" ? placeLabel(row.values[prop.id]) || undefined : row.values[prop.id];

const isEmpty = (v: Value | undefined) =>
  v === undefined || v === "" || v === false || (Array.isArray(v) && v.length === 0);

// ── Relative dates ───────────────────────────────────────────────────────────
// A date filter's value is a day (YYYY-MM-DD) or a day relative to today, so a
// "due before today" view stays right tomorrow. "is within" takes a range.

/** Relative days a date filter can compare with, as offers them. */
export const RELATIVE_DATES = [
  { id: "today", label: "Today" },
  { id: "tomorrow", label: "Tomorrow" },
  { id: "yesterday", label: "Yesterday" },
  { id: "one_week_ago", label: "One week ago" },
  { id: "one_week_from_now", label: "One week from now" },
  { id: "one_month_ago", label: "One month ago" },
  { id: "one_month_from_now", label: "One month from now" },
] as const;

/** Ranges for "is within". */
export const DATE_RANGES = [
  { id: "past_week", label: "The past week" },
  { id: "past_month", label: "The past month" },
  { id: "past_year", label: "The past year" },
  { id: "this_week", label: "This week" },
  { id: "this_month", label: "This month" },
  { id: "this_year", label: "This year" },
  { id: "next_week", label: "The next week" },
  { id: "next_month", label: "The next month" },
  { id: "next_year", label: "The next year" },
] as const;

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const shift = (now: Date, days = 0, months = 0, years = 0) =>
  new Date(now.getFullYear() + years, now.getMonth() + months, now.getDate() + days);

/** The day a date filter's value means (YYYY-MM-DD), resolving relative ones against `now`. */
export function resolveDate(value: string, now: Date = new Date()): string {
  switch (value) {
    case "today":
      return ymd(now);
    case "tomorrow":
      return ymd(shift(now, 1));
    case "yesterday":
      return ymd(shift(now, -1));
    case "one_week_ago":
      return ymd(shift(now, -7));
    case "one_week_from_now":
      return ymd(shift(now, 7));
    case "one_month_ago":
      return ymd(shift(now, 0, -1));
    case "one_month_from_now":
      return ymd(shift(now, 0, 1));
    default:
      return value.slice(0, 10);
  }
}

/** The first and last day (inclusive, YYYY-MM-DD) of an "is within" range, or null for an unknown one. */
export function dateRange(range: string, now: Date = new Date()): [string, string] | null {
  const today = ymd(now);
  switch (range) {
    case "past_week":
      return [ymd(shift(now, -7)), today];
    case "past_month":
      return [ymd(shift(now, 0, -1)), today];
    case "past_year":
      return [ymd(shift(now, 0, 0, -1)), today];
    case "next_week":
      return [today, ymd(shift(now, 7))];
    case "next_month":
      return [today, ymd(shift(now, 0, 1))];
    case "next_year":
      return [today, ymd(shift(now, 0, 0, 1))];
    case "this_week": {
      const start = shift(now, -now.getDay()); // weeks start on Sunday
      return [ymd(start), ymd(shift(start, 6))];
    }
    case "this_month":
      return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(new Date(now.getFullYear(), now.getMonth() + 1, 0))];
    case "this_year":
      return [`${now.getFullYear()}-01-01`, `${now.getFullYear()}-12-31`];
    default:
      return null;
  }
}

/** Does a row pass one filter? Filters that are still missing a value pass everything. */
export function matchesFilter(row: QRow, prop: QProperty, filter: QFilter, now: Date = new Date()): boolean {
  const type = effectiveType(prop);
  const v = valueOf(row, prop);
  const target = filter.value;
  if (filter.op === "is_empty") return isEmpty(v);
  if (filter.op === "is_not_empty") return !isEmpty(v);
  if (filter.op === "checked") return v === true;
  if (filter.op === "unchecked") return v !== true;
  if (target === undefined || target === null || target === "" || (Array.isArray(target) && !target.length)) return true;
  // A choice, person or relation filter may name several values: "is any of", "contains any of".
  const targets = (Array.isArray(target) ? target : [target]).map(String);
  if (isTextLike(type)) {
    const a = (Array.isArray(v) ? v.join(", ") : String(v ?? "")).toLowerCase();
    const b = String(target).toLowerCase();
    if (filter.op === "contains") return a.includes(b);
    if (filter.op === "not_contains") return !a.includes(b);
    if (filter.op === "is") return a === b;
    if (filter.op === "is_not") return a !== b;
    if (filter.op === "starts_with") return a.startsWith(b);
    if (filter.op === "ends_with") return a.endsWith(b);
    return true;
  }
  if (isDateLike(type)) {
    if (typeof v !== "string") return false;
    const a = toLocalDay(v);
    if (filter.op === "within") {
      const range = dateRange(String(target), now);
      return !range || (a >= range[0] && a <= range[1]);
    }
    const b = resolveDate(String(target), now);
    return (
      ({ is: a === b, before: a < b, after: a > b, on_or_before: a <= b, on_or_after: a >= b } as Record<string, boolean>)[
        filter.op
      ] ?? true
    );
  }
  switch (type) {
    case "number": {
      const b = Number(target);
      if (!Number.isFinite(b)) return true;
      if (typeof v !== "number") return filter.op === "neq";
      return (
        { eq: v === b, neq: v !== b, gt: v > b, lt: v < b, gte: v >= b, lte: v <= b } as Record<string, boolean>
      )[filter.op] ?? true;
    }
    case "select":
    case "status":
      if (filter.op === "is") return targets.includes(String(v));
      if (filter.op === "is_not") return !targets.includes(String(v));
      return true;
    case "multi_select":
    case "person":
    case "relation": {
      const has = Array.isArray(v) && targets.some((t) => v.includes(t));
      if (filter.op === "contains") return has;
      if (filter.op === "not_contains" || filter.op === "does_not_contain") return !has;
      return true;
    }
    default:
      return true;
  }
}

/** A stored date or time as the local day it falls on (a time is an ISO instant; a bare day is already one; a range, its start). */
function toLocalDay(value: string): string {
  const v = dateStart(value);
  if (v.length <= 10) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v.slice(0, 10) : ymd(d);
}

/** Options in display order: a status's follow its groups (To-do, In progress, Complete). */
export function orderedOptions(prop: QProperty): SelectOption[] {
  if (prop.type !== "status") return prop.options;
  const rank = (o: SelectOption) => Math.max(0, STATUS_GROUPS.findIndex((g) => g.id === o.group));
  return [...prop.options].sort((a, b) => rank(a) - rank(b));
}

/** Sort key comparison for two non-empty values of the same property. */
function compare(prop: QProperty, a: Value, b: Value, names: (id: string) => string): number {
  const options = orderedOptions(prop);
  const type = effectiveType(prop);
  const optionIndex = (id: string) => {
    const i = options.findIndex((o) => o.id === id);
    return i < 0 ? Infinity : i;
  };
  switch (type) {
    case "number":
      return (a as number) - (b as number);
    case "checkbox":
      return Number(a) - Number(b);
    case "select":
    case "status":
      return optionIndex(a as string) - optionIndex(b as string);
    case "multi_select":
      return optionIndex((a as string[])[0] ?? "") - optionIndex((b as string[])[0] ?? "");
    case "person":
    case "relation": // ids of members / linked rows, named by the caller
      return names((a as string[])[0] ?? "").localeCompare(names((b as string[])[0] ?? ""));
    case "files": // by the first one's name
      return readFileText((a as string[])[0] ?? "").name.localeCompare(readFileText((b as string[])[0] ?? "").name, undefined, { numeric: true, sensitivity: "base" });
    case "date": // a range sorts by its start, then its end
      return dateStart(String(a)).localeCompare(dateStart(String(b))) || dateEnd(String(a)).localeCompare(dateEnd(String(b)));
    default: {
      const text = (v: Value) => (Array.isArray(v) ? (v[0] ?? "") : String(v));
      return text(a).localeCompare(text(b), undefined, { numeric: true, sensitivity: "base" });
    }
  }
}

/** Whether a row must match every filter of a view ("and", the default) or any one ("or"). */
export type FilterMode = "and" | "or";

/** A view's advanced filter: rules and groups of rules, each group matching all or any of what's in it. */
export interface QFilterGroup {
  mode: FilterMode;
  items: (QFilter | QFilterGroup)[];
}

/** Groups nest this deep, the outer one included. */
export const MAX_FILTER_DEPTH = 3;

export const isFilterGroup = (x: QFilter | QFilterGroup): x is QFilterGroup => "items" in x;

/** Every rule in a group, at any depth. */
export const groupRules = (g: QFilterGroup | null | undefined): QFilter[] =>
  g ? g.items.flatMap((x) => (isFilterGroup(x) ? groupRules(x) : [x])) : [];

/** A group with each rule changed, or left out where `fn` gives null; groups left with nothing go too. */
export function mapFilterGroup(g: QFilterGroup | null | undefined, fn: (f: QFilter) => QFilter | null): QFilterGroup | null {
  if (!g) return null;
  const items = g.items.map((x) => (isFilterGroup(x) ? mapFilterGroup(x, fn) : fn(x))).filter((x) => x !== null);
  return items.length ? { ...g, items } : null;
}

/** Whether a rule says enough to filter by: one still missing its value is ignored, so it can't let every row into an "or" group. */
export function isComplete(prop: QProperty, f: QFilter): boolean {
  if (!filterOps(prop.type, prop.config).find((o) => o.op === f.op)?.needsValue) return true;
  return f.value !== undefined && f.value !== null && f.value !== "" && !(Array.isArray(f.value) && !f.value.length);
}

/** Does a row pass a group? Undefined when nothing in it can be judged (no rules, or none finished). */
function matchesGroup(row: QRow, byId: Map<string, QProperty>, group: QFilterGroup, now: Date): boolean | undefined {
  const results = group.items
    .map((x) => {
      if (isFilterGroup(x)) return matchesGroup(row, byId, x, now);
      const prop = byId.get(x.propertyId);
      return prop && isComplete(prop, x) ? matchesFilter(row, prop, x, now) : undefined;
    })
    .filter((r) => r !== undefined);
  if (!results.length) return undefined;
  return group.mode === "or" ? results.some(Boolean) : results.every(Boolean);
}

/**
 * Apply a view's filters (all must match, or any with filterMode "or"), its advanced filter (which must match
 * too) and sorts (in order) to rows. Empty
 * values sort last in either direction; ties keep manual order.
 */
export function applyView<R extends QRow>(
  rows: R[],
  properties: QProperty[],
  config: { filters: QFilter[]; sorts: QSort[]; filterMode?: FilterMode; advancedFilter?: QFilterGroup | null },
  /** Names a member id or a linked row's id, for sorting people and relations. */
  names: (id: string) => string = (id) => id,
  now: Date = new Date(),
): R[] {
  const byId = new Map([TITLE, ...properties].map((p) => [p.id, p]));
  const filters = config.filters.filter((f) => byId.has(f.propertyId));
  const sorts = config.sorts.filter((s) => byId.has(s.propertyId));
  const pass = (r: R, f: QFilter) => matchesFilter(r, byId.get(f.propertyId)!, f, now);
  // "or" keeps rows that match any filter; with no filters every row stays either way.
  const simple = rows.filter((r) => (config.filterMode === "or" && filters.length ? filters.some((f) => pass(r, f)) : filters.every((f) => pass(r, f))));
  const advanced = config.advancedFilter;
  const out = advanced ? simple.filter((r) => matchesGroup(r, byId, advanced, now) ?? true) : simple;
  return out.sort((x, y) => {
    for (const s of sorts) {
      const prop = byId.get(s.propertyId)!;
      const a = valueOf(x, prop);
      const b = valueOf(y, prop);
      const checkbox = effectiveType(prop) === "checkbox";
      const ea = isEmpty(a) && !checkbox;
      const eb = isEmpty(b) && !checkbox;
      if (ea || eb) {
        if (ea && eb) continue;
        return ea ? 1 : -1;
      }
      const c = compare(prop, a ?? false, b ?? false, names);
      if (c) return s.direction === "desc" ? -c : c;
    }
    return x.position - y.position || x.createdAt - y.createdAt;
  });
}
