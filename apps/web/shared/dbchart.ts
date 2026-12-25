import { dateGroup, calculate, calculationsFor, groupTableRows, localDay, type Calculation, type CalculationResult, type ColumnCalculation, type GroupContext, type GroupSettings, type TableGroup } from "./dbgroup.ts";
import { effectiveType, type QProperty, type QRow } from "./dbquery.ts";
import { STATUS_GROUPS, isChoice, isDateLike, type OptionColor, type PropertyType } from "./dbschema.ts";

// ── Charts ───────────────────────────────────────────────────────────────────
// A chart view draws the view's groups (its X axis, or a donut's slices) as
// bars, a line or slices, each as tall as its row count or a property's
// calculation, optionally split by a second property. The groups and the
// calculations are the ones tables and boards use. Pure functions: the app
// draws what they return, and query_database gives an agent the same numbers.

export const CHART_KINDS = ["column", "bar", "line", "donut", "number"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];
export const CHART_HEIGHTS = ["small", "medium", "large", "extra_large"] as const;
export type ChartHeight = (typeof CHART_HEIGHTS)[number];
/** "auto": each option in its own color, anything else from the palette below. */
export const CHART_COLORS = ["auto", "gray", "blue", "orange", "teal", "yellow", "pink", "green", "purple", "red"] as const;
export type ChartColor = (typeof CHART_COLORS)[number];
export const CHART_VALUE_SORTS = ["none", "asc", "desc"] as const;
export type ChartValueSort = (typeof CHART_VALUE_SORTS)[number];

export interface ChartSettings {
  /** column = vertical bars, bar = horizontal ones, number = one big figure. */
  kind: ChartKind;
  /** What's measured: a property's calculation, or null for the number of rows. */
  y: ColumnCalculation | null;
  /** A second property: one color per group of it, inside each bar or as a line each. */
  splitBy: string | null;
  /** Order the groups by their value instead of the group settings' sort. */
  valueSort: ChartValueSort;
  /** Each group adds to the ones before it (counts and sums only). */
  cumulative: boolean;
  color: ChartColor;
  height: ChartHeight;
  gridLines: boolean;
  axisNames: boolean;
  dataLabels: boolean;
  legend: boolean;
  /** Line: curved between points, and washed underneath. */
  smooth: boolean;
  area: boolean;
  /** Donut: the total in the middle. */
  center: boolean;
}

export const DEFAULT_CHART: ChartSettings = {
  kind: "column",
  y: null,
  splitBy: null,
  valueSort: "none",
  cumulative: false,
  color: "auto",
  height: "medium",
  gridLines: true,
  axisNames: false,
  dataLabels: true,
  legend: true,
  smooth: false,
  area: false,
  center: true,
};

/** Accept stored chart settings of any shape. */
export function cleanChart(input: unknown): ChartSettings {
  const c = (input && typeof input === "object" ? input : {}) as Partial<Record<keyof ChartSettings, unknown>>;
  const d = DEFAULT_CHART;
  const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T) => (list.includes(v as T) ? (v as T) : fallback);
  const flag = (k: keyof ChartSettings) => (typeof c[k] === "boolean" ? c[k] : (d[k] as boolean));
  const y = c.y as Partial<ColumnCalculation> | null | undefined;
  const measured = y && typeof y.propertyId === "string" && y.propertyId && isChartable(y.fn);
  return {
    kind: pick(CHART_KINDS, c.kind, d.kind),
    y: measured ? { propertyId: y.propertyId!.slice(0, 64), fn: y.fn! } : null,
    splitBy: typeof c.splitBy === "string" && c.splitBy ? c.splitBy.slice(0, 64) : null,
    valueSort: pick(CHART_VALUE_SORTS, c.valueSort, d.valueSort),
    cumulative: flag("cumulative"),
    color: pick(CHART_COLORS, c.color, d.color),
    height: pick(CHART_HEIGHTS, c.height, d.height),
    gridLines: flag("gridLines"),
    axisNames: flag("axisNames"),
    dataLabels: flag("dataLabels"),
    legend: flag("legend"),
    smooth: flag("smooth"),
    area: flag("area"),
    center: flag("center"),
  };
}

const ALL_CHARTABLE = new Set<unknown>([...calculationsFor("number"), ...calculationsFor("date"), ...calculationsFor("checkbox")]);
/** A date has no height, so earliest / latest can't be charted. */
function isChartable(fn: unknown): fn is Calculation {
  return ALL_CHARTABLE.has(fn) && fn !== "earliest_date" && fn !== "latest_date";
}
/** The calculations a chart can measure for a property of this type. */
export const chartCalculations = (type: PropertyType | "title"): Calculation[] => calculationsFor(type).filter(isChartable);

/** Results that add up: only these can stack, or run as a total. */
const ADDITIVE = new Set<Calculation>(["count", "count_values", "empty", "not_empty", "sum", "checked", "unchecked"]);
export const isAdditive = (y: ColumnCalculation | null) => !y || ADDITIVE.has(y.fn);
/** Whether "Cumulative" applies: counts and sums, in the groups' own ascending order. */
export const canAccumulate = (chart: ChartSettings, settings: Partial<GroupSettings>) =>
  isAdditive(chart.y) && chart.valueSort === "none" && settings.sort !== "desc" && !["donut", "number"].includes(chart.kind);

/** A chart's value as a calculation result, for formatting. */
export const chartResult = (y: ColumnCalculation | null, value: number | null): CalculationResult =>
  value === null ? undefined : { kind: y?.fn.startsWith("percent") ? "percent" : y?.fn === "date_range" ? "days" : "number", value };

/** The palette for groups with no color of their own, in this order (checked for color blindness in both themes). */
export const CHART_PALETTE = ["blue", "orange", "teal", "yellow", "pink", "green", "purple", "red"] as const;

export interface ChartSeries {
  key: string;
  name: string;
  /** An option's (or status group's) own color, else the palette's; undefined when nothing tells groups apart. */
  color?: OptionColor | (typeof CHART_PALETTE)[number];
}
export interface ChartPoint<R> extends ChartSeries {
  rows: R[];
  value: number | null;
  /** The value and rows of each series, in `series` order (none without a split). */
  parts: { value: number | null; rows: R[] }[];
}
export interface ChartData<R> {
  points: ChartPoint<R>[];
  series: ChartSeries[];
  /** Parts add up, so they stack; else they stand side by side. */
  stacked: boolean;
  /** The measure over every row shown, each counted once. */
  total: number | null;
  /** Groups past the most a chart draws. */
  left: number;
}

export const MAX_CHART_GROUPS = 200;
const OTHER = "other";

const ownColor = (g: TableGroup<unknown>): OptionColor | undefined => {
  if (g.statusGroup) return STATUS_GROUPS.find((x) => x.id === g.statusGroup)?.color;
  if (!g.option) return undefined;
  return g.option.color ?? STATUS_GROUPS.find((x) => x.id === g.option!.group)?.color ?? "default";
};

/** A line over dates needs the months nothing happened in too: every day, week, month or year between the first and last. */
function fillDates<R extends QRow>(groups: TableGroup<R>[], s: Partial<GroupSettings>): TableGroup<R>[] {
  const by = s.date;
  if (by !== "day" && by !== "week" && by !== "month" && by !== "year") return groups;
  const dated = new Map(groups.filter((g) => g.key.startsWith(`${by}:`)).map((g) => [g.key, g]));
  if (!dated.size || (s.sort === "manual" && s.order?.length)) return groups;
  const starts = [...dated.keys()].map((k) => k.slice(by.length + 1)).sort();
  // "2026" and "2026-10" are the first of that year or month.
  const day = (k: string) => localDay(`${k}-01-01`.slice(0, 10))!;
  const end = day(starts.at(-1)!);
  const out: TableGroup<R>[] = [];
  for (let d = day(starts[0]!); d <= end; ) {
    const b = dateGroup(d, by);
    out.push(dated.get(b.key) ?? { ...b, rows: [], hidden: !!s.hidden?.includes(b.key) });
    if (out.length > MAX_CHART_GROUPS) return groups;
    const [y, m, n] = [d.getFullYear(), d.getMonth(), d.getDate()];
    d = by === "year" ? new Date(y + 1, 0, 1) : by === "month" ? new Date(y, m + 1, 1) : new Date(y, m, n + (by === "week" ? 7 : 1));
  }
  if (s.sort === "desc") out.reverse();
  return [...out, ...groups.filter((g) => !dated.has(g.key))];
}

const union = <R extends QRow>(lists: R[][]): R[] => [...new Map(lists.flat().map((r) => [r.id, r])).values()];

/** What a chart view draws, or null when it has no property to group by yet. */
export function chartData<R extends QRow>(
  rows: R[],
  chart: ChartSettings,
  x: QProperty | undefined,
  split: QProperty | undefined,
  settings: Partial<GroupSettings> = {},
  context: GroupContext = {},
): ChartData<R> | null {
  const { y } = chart;
  const additive = isAdditive(y);
  const measure = (list: QRow[]): number | null => {
    if (!y) return list.length;
    const r = calculate(y.fn, list, y.propertyId);
    return r && typeof r.value === "number" && Number.isFinite(r.value) ? r.value : additive ? 0 : null;
  };
  if (chart.kind === "number") return { points: [], series: [], stacked: false, total: measure(rows), left: 0 };
  if (!x) return null;

  let groups = groupTableRows(rows, x, { ...settings, hideEmpty: false }, context);
  if (isDateLike(effectiveType(x))) groups = fillDates(groups, settings);
  groups = groups.filter((g) => !g.hidden);
  const shown = union(groups.map((g) => g.rows));

  const accumulate = chart.cumulative && canAccumulate(chart, settings);
  let points: ChartPoint<R>[] = groups.map((g) => ({ key: g.key, name: g.name, color: ownColor(g), rows: g.rows, value: measure(g.rows), parts: [] }));
  // "Hide empty groups" in a chart leaves out what would draw as nothing.
  if (settings.hideEmpty) points = points.filter((p) => p.value);
  if (chart.valueSort !== "none") {
    const sign = chart.valueSort === "asc" ? 1 : -1;
    points = points
      .map((p, i) => ({ p, i }))
      .sort((a, b) => (a.p.value === null ? 1 : 0) - (b.p.value === null ? 1 : 0) || sign * ((a.p.value ?? 0) - (b.p.value ?? 0)) || a.i - b.i)
      .map((e) => e.p);
  }

  /** Too many colors to tell apart: keep the biggest and gather the rest, measured together, into "Other". */
  const fold = (list: ChartPoint<R>[], most: number): ChartPoint<R>[] => {
    if (list.length <= most) return list;
    const keep = new Set([...list].sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0)).slice(0, most - 1));
    const rest = union(list.filter((p) => !keep.has(p)).map((p) => p.rows));
    return [...list.filter((p) => keep.has(p)), { key: OTHER, name: "Other", color: "gray", rows: rest, value: measure(rest), parts: [] }];
  };
  const paint = <T extends ChartSeries>(list: T[]): T[] => {
    let next = 0;
    return list.map((g) => (g.color ? g : { ...g, color: g.key === "none" ? "gray" : CHART_PALETTE[next++ % CHART_PALETTE.length] }));
  };
  const most = (p: QProperty) => (isChoice(effectiveType(p)) ? 12 : CHART_PALETTE.length);

  if (chart.kind === "donut") {
    // A slice is a share of the whole: nothing, or less than nothing, has none.
    points = paint(fold(points.filter((p) => (p.value ?? 0) > 0), most(x)));
    return { points, series: [], stacked: false, total: measure(shown), left: 0 };
  }

  const left = Math.max(0, points.length - MAX_CHART_GROUPS);
  points = points.slice(0, MAX_CHART_GROUPS);
  let series: ChartSeries[] = [];
  if (split && split.id !== x.id) {
    const by = groupTableRows(shown, split, { date: "month", hideEmpty: true }, context);
    const parts = paint(fold(by.map((g) => ({ key: g.key, name: g.name, color: ownColor(g), rows: g.rows, value: measure(g.rows), parts: [] })), most(split)));
    series = parts.map(({ key, name, color }) => ({ key, name, color }));
    const ids = parts.map((p) => new Set(p.rows.map((r) => r.id)));
    points = points.map((p) => ({
      ...p,
      parts: ids.map((set) => {
        const own = p.rows.filter((r) => set.has(r.id));
        return { rows: own, value: own.length ? measure(own) : additive ? 0 : null };
      }),
    }));
  }
  if (accumulate) {
    let sum = 0;
    const sums = series.map(() => 0);
    points = points.map((p) => ({
      ...p,
      value: (sum += p.value ?? 0),
      parts: p.parts.map((q, i) => ({ ...q, value: (sums[i]! += q.value ?? 0) })),
    }));
  }
  return { points, series, stacked: additive, total: measure(shown), left };
}

/** Round axis steps covering a range from zero: 0, 5, 10, 15. `whole` keeps to whole numbers, for counts. */
export function chartTicks(min: number, max: number, count = 4, whole = false): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  if (lo === hi) return [0, 1];
  const raw = (hi - lo) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw * 0.999) ?? 10) * power;
  if (whole) step = Math.max(1, Math.ceil(step));
  const out: number[] = [];
  for (let i = Math.floor(lo / step + 1e-9); ; i++) {
    out.push(Number((i * step).toPrecision(12)));
    if (i * step >= hi - step * 1e-9) return out;
  }
}
