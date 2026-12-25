import { computeRollup } from "./dbrollup.ts";
import { STATUS_GROUPS, isChoice, isComputed, isDateLike, isPeople, isReadOnly, isTextLike, type PropertyType, type SelectOption } from "./dbschema.ts";
import { effectiveType, orderedOptions, type QProperty, type QRow, type Value } from "./dbquery.ts";
import { dateEnd, dateStart, moveDate } from "./dbdate.ts";

// ── Table grouping and calculations ──────────────────────────────────────────
// Like, a table can group its rows by almost any property: a row with
// several values (a multi-select, people, a relation) shows in each of their
// groups, dates group by day / week / month / year or relative to today, text
// by exact value or first letter, numbers into ranges. Groups can be sorted,
// reordered by hand, hidden, and empty ones left out. Each column can show a
// calculation (count, sum, earliest date…) under the whole table or a group.
// Pure functions: the app runs them for the open view, the MCP tools on the
// server, so an agent sees the same groups a person does.

export const GROUP_DATE_BY = ["relative", "day", "week", "month", "year"] as const;
export const GROUP_TEXT_BY = ["exact", "alphabetical"] as const;
export const GROUP_STATUS_BY = ["option", "group"] as const;
export const GROUP_SORTS = ["manual", "asc", "desc"] as const;
export type GroupDateBy = (typeof GROUP_DATE_BY)[number];
export type GroupTextBy = (typeof GROUP_TEXT_BY)[number];
export type GroupStatusBy = (typeof GROUP_STATUS_BY)[number];
export type GroupSort = (typeof GROUP_SORTS)[number];

export interface GroupSettings {
  /** Dates (and created / edited times): how wide each group is. */
  date: GroupDateBy;
  /** Text, URL, email, phone: one group per value, or per first letter. */
  text: GroupTextBy;
  /** Status: a group per option, or per To-do / In progress / Complete. */
  status: GroupStatusBy;
  /** Numbers: ranges of `numberInterval` from `numberStart` up to `numberEnd`. */
  numberStart: number;
  numberEnd: number;
  numberInterval: number;
  /** "manual" keeps the property's own order (and any dragged `order`). */
  sort: GroupSort;
  hideEmpty: boolean;
  /** Board only: tint each column in its option's color, "Color columns" (on for a new board, as there). */
  colorColumns: boolean;
  /** Group keys left out of the table (listed under "Hidden groups"). */
  hidden: string[];
  /** Group keys in a dragged order, for a manual sort. */
  order: string[];
}

export const DEFAULT_GROUP_SETTINGS: GroupSettings = {
  date: "relative",
  text: "exact",
  status: "option",
  numberStart: 0,
  numberEnd: 100,
  numberInterval: 10,
  sort: "manual",
  hideEmpty: false,
  colorColumns: true,
  hidden: [],
  order: [],
};

/** The key of the "No <name>" group. */
export const NO_GROUP = "none";

/** What a table can group by. Rollups, files, IDs, buttons and the title can't; a formula groups as its result. */
export function isGroupable(t: PropertyType): boolean {
  return isChoice(t) || isDateLike(t) || isTextLike(t) || isPeople(t) || ["relation", "checkbox", "number", "formula"].includes(t);
}

/** A formula groups like the type it produces (number, text, checkbox or date), and who made a row like a person. */
const asResult = (prop: QProperty): QProperty => (prop.type === "formula" || isPeople(prop.type) ? { ...prop, type: effectiveType(prop), options: [] } : prop);

export interface TableGroup<R> {
  key: string;
  name: string;
  rows: R[];
  /** The option behind a choice group, for its colored tag. */
  option?: SelectOption;
  /** A status group's id (todo / in_progress / complete), for its dot color. */
  statusGroup?: string;
  /** The page or person behind a relation / person group. */
  ref?: string;
  hidden: boolean;
}

export interface GroupContext {
  /** A linked page's title or a member's name, by id. */
  names?: (id: string) => string;
  /** "Today" for relative dates (defaults to now). */
  now?: Date;
  /** Keep the "No <name>" group even with no rows (a board's column to drop cards into), when the property can be empty. */
  keepNone?: boolean;
}

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A stored date ("2026-10-18", "2026-10-18T09:30", a range's start) or a timestamp ("…Z") as a local calendar day. */
export function localDay(value: string): Date | undefined {
  const v = dateStart(value);
  const d = /[zZ]|[+-]\d\d:\d\d$/.test(v) ? new Date(v) : new Date(`${v.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
const fmt = (d: Date, opts: Intl.DateTimeFormatOptions) => d.toLocaleDateString("en-US", opts);
const monthName = (d: Date) => fmt(d, { month: "long", year: "numeric" });
const dayName = (d: Date) => fmt(d, { month: "short", day: "numeric", year: "numeric" });

interface Bucket {
  key: string;
  name: string;
  /** Natural order. */
  rank: number;
  option?: SelectOption;
  statusGroup?: string;
  ref?: string;
}

/** The date group a day falls in. */
function dateBucket(day: Date, by: GroupDateBy, today: Date): Bucket {
  const month = (d: Date): Bucket => ({
    key: `month:${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
    name: monthName(d),
    rank: new Date(d.getFullYear(), d.getMonth(), 1).getTime(),
  });
  switch (by) {
    case "day":
      return { key: `day:${ymd(day)}`, name: dayName(day), rank: day.getTime() };
    case "week": {
      const start = new Date(day.getFullYear(), day.getMonth(), day.getDate() - day.getDay());
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      const sameYear = start.getFullYear() === end.getFullYear();
      const name = `${fmt(start, sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" })} – ${dayName(end)}`;
      return { key: `week:${ymd(start)}`, name, rank: start.getTime() };
    }
    case "month":
      return month(day);
    case "year":
      return { key: `year:${day.getFullYear()}`, name: String(day.getFullYear()), rank: new Date(day.getFullYear(), 0, 1).getTime() };
    case "relative": {
      const diff = Math.round((day.getTime() - today.getTime()) / DAY);
      const at = (offset: number) => today.getTime() + offset * DAY;
      if (diff === 0) return { key: "rel:today", name: "Today", rank: at(0) };
      if (diff === -1) return { key: "rel:yesterday", name: "Yesterday", rank: at(-1) };
      if (diff === 1) return { key: "rel:tomorrow", name: "Tomorrow", rank: at(1) };
      if (diff < 0 && diff >= -7) return { key: "rel:last7", name: "Last 7 days", rank: at(-4) };
      if (diff > 0 && diff <= 7) return { key: "rel:next7", name: "Next 7 days", rank: at(4) };
      if (diff < 0 && diff >= -30) return { key: "rel:last30", name: "Last 30 days", rank: at(-19) };
      if (diff > 0 && diff <= 30) return { key: "rel:next30", name: "Next 30 days", rank: at(19) };
      // Further out, a month at a time, kept outside the 30-day groups.
      const m = month(day);
      return { ...m, rank: diff < 0 ? Math.min(m.rank, at(-31)) : Math.max(m.rank, at(31)) };
    }
  }
}

/** The day, week, month or year a day falls in, as a group's key and name. */
export const dateGroup = (day: Date, by: Exclude<GroupDateBy, "relative">): { key: string; name: string } => {
  const { key, name } = dateBucket(day, by, day);
  return { key, name };
};

/** The groups one value falls in (several for a multi-value property), or none. */
function bucketsOf(prop: QProperty, v: Value | undefined, s: GroupSettings, ctx: Required<Omit<GroupContext, "keepNone">>): Bucket[] {
  const type = prop.type;
  if (type === "checkbox") return [v === true ? { key: "checked", name: "Checked", rank: 1 } : { key: "unchecked", name: "Unchecked", rank: 0 }];
  if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) return [];
  if (isChoice(type)) {
    const options = orderedOptions(prop);
    const ids = Array.isArray(v) ? [...new Set(v)] : [String(v)];
    return ids.flatMap((id): Bucket[] => {
      const i = options.findIndex((o) => o.id === id);
      if (i < 0) return [];
      const option = options[i]!;
      if (type === "status" && s.status === "group") {
        const g = Math.max(0, STATUS_GROUPS.findIndex((x) => x.id === option.group));
        const group = STATUS_GROUPS[g]!;
        return [{ key: `status:${group.id}`, name: group.name, rank: g, statusGroup: group.id }];
      }
      return [{ key: id, name: option.name, rank: i, option }];
    });
  }
  if (type === "relation" || type === "person") {
    const ids = Array.isArray(v) ? [...new Set(v)] : [String(v)];
    return ids.map((id) => ({ key: id, name: ctx.names(id) || (type === "person" ? "Unknown" : "Untitled"), rank: 0, ref: id }));
  }
  if (isDateLike(type)) {
    const day = typeof v === "string" ? localDay(v) : undefined;
    return day ? [dateBucket(day, s.date, ctx.now)] : [];
  }
  if (type === "number") {
    if (typeof v !== "number") return [];
    const interval = s.numberInterval > 0 ? s.numberInterval : 10;
    if (v < s.numberStart) return [{ key: "num:below", name: `Under ${s.numberStart}`, rank: -Infinity }];
    if (v >= s.numberEnd) return [{ key: "num:above", name: `${s.numberEnd} and up`, rank: Infinity }];
    const low = s.numberStart + Math.floor((v - s.numberStart) / interval) * interval;
    const high = Math.min(low + interval, s.numberEnd);
    return [{ key: `num:${low}`, name: `${low} to ${high}`, rank: low }];
  }
  // Text, URL, email, phone.
  const text = (Array.isArray(v) ? v.join(", ") : String(v)).trim();
  if (!text) return [];
  if (s.text === "alphabetical") {
    const first = text[0]!.toLocaleUpperCase();
    const letter = /\p{L}/u.test(first) ? first : "#";
    return [{ key: `alpha:${letter}`, name: letter, rank: 0 }];
  }
  return [{ key: `text:${text}`, name: text, rank: 0 }];
}

/** Groups that exist even with no rows in them: every option, both checkbox states, every status group. */
function fixedBuckets(prop: QProperty, s: GroupSettings): Bucket[] {
  if (prop.type === "checkbox")
    return [
      { key: "unchecked", name: "Unchecked", rank: 0 },
      { key: "checked", name: "Checked", rank: 1 },
    ];
  if (prop.type === "status" && s.status === "group")
    return STATUS_GROUPS.map((g, i) => ({ key: `status:${g.id}`, name: g.name, rank: i, statusGroup: g.id }));
  if (isChoice(prop.type)) return orderedOptions(prop).map((o, i) => ({ key: o.id, name: o.name, rank: i, option: o }));
  return [];
}

/** Whether a property's groups follow their names alphabetically when left in "manual" order. */
const namedOrder = (t: PropertyType) => t === "relation" || t === "person" || isTextLike(t);

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * A table's groups, in display order: "No <name>" first, then the property's
 * groups sorted as the settings say. A row with several values sits in each
 * of their groups. Hidden groups are included (flagged), empty ones only when
 * `hideEmpty` is off and the group exists without rows (an option, a checkbox state).
 */
export function groupTableRows<R extends QRow>(
  rows: R[],
  prop: QProperty,
  settings: Partial<GroupSettings> = {},
  context: GroupContext = {},
): TableGroup<R>[] {
  const readOnly = isReadOnly(prop.type);
  prop = asResult(prop);
  const s = { ...DEFAULT_GROUP_SETTINGS, ...settings };
  const now = context.now ?? new Date();
  const ctx = { names: context.names ?? (() => ""), now: new Date(now.getFullYear(), now.getMonth(), now.getDate()) };
  const buckets = new Map<string, Bucket & { rows: R[] }>();
  for (const b of fixedBuckets(prop, s)) buckets.set(b.key, { ...b, rows: [] });
  const none: R[] = [];
  for (const row of rows) {
    const found = bucketsOf(prop, row.values[prop.id], s, ctx);
    if (!found.length) none.push(row);
    for (const b of found) {
      if (!buckets.has(b.key)) buckets.set(b.key, { ...b, rows: [] });
      buckets.get(b.key)!.rows.push(row);
    }
  }
  const list = [...buckets.values()];
  const byName = (a: Bucket, b: Bucket) => collator.compare(a.name, b.name);
  const natural = (a: Bucket, b: Bucket) => (namedOrder(prop.type) ? byName(a, b) : a.rank - b.rank || byName(a, b));
  if (s.sort === "manual") list.sort(natural);
  else {
    // Ascending: alphabetical for names and options, oldest / smallest first for dates and numbers.
    const cmp = isDateLike(prop.type) || prop.type === "number" || prop.type === "checkbox" ? natural : byName;
    list.sort((a, b) => (s.sort === "desc" ? -cmp(a, b) : cmp(a, b)));
  }
  const keepNone = context.keepNone && prop.type !== "checkbox" && !isComputed(prop.type) && !readOnly;
  let groups: TableGroup<R>[] = [
    ...(none.length || keepNone ? [{ key: NO_GROUP, name: `No ${prop.name}`, rows: none, hidden: false }] : []),
    ...list.map((b) => ({
      key: b.key,
      name: b.name,
      rows: b.rows,
      ...(b.option ? { option: b.option } : {}),
      ...(b.statusGroup ? { statusGroup: b.statusGroup } : {}),
      ...(b.ref ? { ref: b.ref } : {}),
      hidden: false,
    })),
  ];
  if (s.sort === "manual" && s.order.length) {
    // Dragged groups ("No <name>" too) keep their place; new ones follow in natural order.
    const at = (k: string) => {
      const i = s.order.indexOf(k);
      return i < 0 ? Infinity : i;
    };
    groups = groups.map((g, i) => ({ g, i })).sort((x, y) => at(x.g.key) - at(y.g.key) || x.i - y.i).map((x) => x.g);
  }
  return groups
    .filter((g) => !(s.hideEmpty && !g.rows.length))
    .map((g) => ({ ...g, hidden: s.hidden.includes(g.key) }));
}

/**
 * The value a new row gets when it's added in a group, so it lands there:
 * the option, the person or page, the checkbox state, the group's first day,
 * the exact text, the low end of a number range. Undefined when there's no
 * single value that means the group ("No <name>", a first letter).
 */
export function groupSeed(prop: QProperty, key: string, settings: Partial<GroupSettings> = {}, now = new Date()): Value | undefined {
  const s = { ...DEFAULT_GROUP_SETTINGS, ...settings };
  if (key === NO_GROUP || isReadOnly(prop.type)) return undefined;
  const t = prop.type;
  if (t === "checkbox") return key === "checked";
  if (isChoice(t)) {
    if (key.startsWith("status:")) return orderedOptions(prop).find((o) => `status:${o.group ?? "todo"}` === key)?.id;
    if (!prop.options.some((o) => o.id === key)) return undefined;
    return t === "multi_select" ? [key] : key;
  }
  if (t === "relation" || t === "person") return [key];
  if (t === "number") {
    if (key === "num:below") return s.numberStart - 1;
    if (key === "num:above") return s.numberEnd;
    const n = Number(key.slice(4));
    return Number.isFinite(n) ? n : undefined;
  }
  if (isTextLike(t)) return key.startsWith("text:") ? key.slice(5) : undefined;
  if (t !== "date") return undefined; // created / edited times can't be set
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const shift = (n: number) => ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n));
  const rel: Record<string, string> = {
    "rel:today": shift(0),
    "rel:yesterday": shift(-1),
    "rel:tomorrow": shift(1),
    "rel:last7": shift(-2),
    "rel:next7": shift(2),
    "rel:last30": shift(-8),
    "rel:next30": shift(8),
  };
  if (rel[key]) return rel[key];
  const [kind, rest] = key.split(":") as [string, string];
  if (kind === "day" || kind === "week") return rest;
  if (kind === "month") return `${rest}-01`;
  if (kind === "year") return `${rest}-01-01`;
  return undefined;
}

/** Properties whose value is a list, so a row can sit in several groups at once. */
const multiValued = (t: PropertyType) => t === "multi_select" || t === "relation" || t === "person";

/**
 * The value a row gets when its card is dragged from one board column to
 * another, so it lands there: the target's value (see `groupSeed`), or for a
 * multi-value property its list with the column it came from swapped for the
 * target's. Dropping into "No <name>" empties it (null). Undefined when the
 * target has no single value to set (a first letter, a created time), so the
 * drop is refused.
 */
export function groupMove(
  prop: QProperty,
  value: Value | undefined,
  from: string,
  to: string,
  settings: Partial<GroupSettings> = {},
  now = new Date(),
): Value | null | undefined {
  if (from === to || isReadOnly(prop.type)) return undefined;
  if (to === NO_GROUP) return prop.type === "checkbox" ? undefined : null;
  const seed = groupSeed(prop, to, settings, now);
  if (seed === undefined) return undefined;
  if (multiValued(prop.type) && Array.isArray(seed)) {
    const list = Array.isArray(value) ? value.map(String) : [];
    return [...new Set([...list.filter((id) => id !== from), ...seed.map(String)])];
  }
  // A date with a time moves to the new day at the same time, and a range keeps its length.
  if (prop.type === "date" && typeof seed === "string" && typeof value === "string" && !/[zZ]/.test(value)) return moveDate(value, seed);
  return seed;
}

// ── Calculations ─────────────────────────────────────────────────────────────

export const CALCULATIONS = [
  "count",
  "count_values",
  "unique",
  "empty",
  "not_empty",
  "percent_empty",
  "percent_not_empty",
  "sum",
  "average",
  "median",
  "min",
  "max",
  "range",
  "earliest_date",
  "latest_date",
  "date_range",
  "checked",
  "unchecked",
  "percent_checked",
  "percent_unchecked",
] as const;
export type Calculation = (typeof CALCULATIONS)[number];

/** What a board shows by each column's name: one property's calculation over its cards ("title" for the name). */
export interface ColumnCalculation {
  propertyId: string;
  fn: Calculation;
}

/** Menu labels (column footer). */
export const CALCULATION_LABELS: Record<Calculation, string> = {
  count: "Count all",
  count_values: "Count values",
  unique: "Count unique values",
  empty: "Count empty",
  not_empty: "Count not empty",
  percent_empty: "Percent empty",
  percent_not_empty: "Percent not empty",
  sum: "Sum",
  average: "Average",
  median: "Median",
  min: "Min",
  max: "Max",
  range: "Range",
  earliest_date: "Earliest date",
  latest_date: "Latest date",
  date_range: "Date range",
  checked: "Checked",
  unchecked: "Unchecked",
  percent_checked: "Percent checked",
  percent_unchecked: "Percent unchecked",
};

/** The short word shown before a result in the footer ("Sum 42"). */
export const CALCULATION_SHORT: Record<Calculation, string> = {
  count: "Count",
  count_values: "Values",
  unique: "Unique",
  empty: "Empty",
  not_empty: "Not empty",
  percent_empty: "Empty",
  percent_not_empty: "Not empty",
  sum: "Sum",
  average: "Average",
  median: "Median",
  min: "Min",
  max: "Max",
  range: "Range",
  earliest_date: "Earliest",
  latest_date: "Latest",
  date_range: "Range",
  checked: "Checked",
  unchecked: "Unchecked",
  percent_checked: "Checked",
  percent_unchecked: "Unchecked",
};

/** The calculations a column of this type offers ("title" is the row name). */
export function calculationsFor(type: PropertyType | "title"): Calculation[] {
  const counts: Calculation[] = ["count", "count_values", "unique", "empty", "not_empty", "percent_empty", "percent_not_empty"];
  if (type === "button") return [];
  if (type === "checkbox") return ["count", "checked", "unchecked", "percent_checked", "percent_unchecked"];
  if (type === "number") return [...counts, "sum", "average", "median", "min", "max", "range"];
  if (type !== "title" && isDateLike(type)) return [...counts, "earliest_date", "latest_date", "date_range"];
  return counts;
}

/** What a property is to a calculation: what it filters like, but an ID isn't a number to add up. */
export const calculationType = (prop: QProperty): PropertyType => (prop.type === "unique_id" || prop.type === "button" ? prop.type : effectiveType(prop));

/** The same calculations in the menu's sections. */
export function calculationSections(type: PropertyType | "title"): { label: string; fns: Calculation[] }[] {
  const sectionOf = (fn: Calculation) => {
    if (fn.startsWith("percent")) return "Percent";
    if (fn.endsWith("_date") || fn === "date_range") return "Date";
    return ["sum", "average", "median", "min", "max", "range"].includes(fn) ? "Number" : "Count";
  };
  const all = calculationsFor(type);
  return ["Number", "Date", "Count", "Percent"]
    .map((label) => ({ label, fns: all.filter((fn) => sectionOf(fn) === label) }))
    .filter((s) => s.fns.length);
}

/** A percent (0–100), a number, a date string, a day count for a date range, or nothing to show. */
export type CalculationResult = { kind: "number" | "percent" | "date" | "days"; value: number | string } | undefined;

/** Work out one column's calculation over some rows (a group's or the whole table's). */
export function calculate(fn: Calculation, rows: QRow[], propId: string): CalculationResult {
  const items = rows.map((r) => {
    const value = propId === "title" ? r.title || undefined : r.values[propId];
    return { value, text: Array.isArray(value) ? [...value].sort().join("\u0000") : value === undefined ? "" : String(value) };
  });
  if (fn === "date_range") {
    // From the earliest start to the latest end, ranges included.
    const days = items
      .flatMap((i) => (typeof i.value === "string" ? [localDay(i.value), localDay(dateEnd(i.value))] : []))
      .filter((d): d is Date => !!d);
    if (!days.length) return undefined;
    const t = days.map((d) => d.getTime());
    return { kind: "days", value: Math.round((Math.max(...t) - Math.min(...t)) / DAY) };
  }
  const result = computeRollup(fn, items);
  if (result === undefined || Array.isArray(result)) return undefined;
  if (fn === "earliest_date" || fn === "latest_date") return { kind: "date", value: String(result) };
  return { kind: fn.startsWith("percent") ? "percent" : "number", value: result };
}
