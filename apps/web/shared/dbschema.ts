// ── Database schema vocabulary ───────────────────────────────────────────────
// The property types, view types and option colors of a database, shared by
// the server (validation and storage) and the client (cells, menus, views), so
// a new type is added in one place. Types are all it imports: both sides load this file.
import type { Step } from "./actions.ts";

export const PROPERTY_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "checkbox",
  "person",
  "files",
  "url",
  "email",
  "phone",
  "place",
  "created_time",
  "last_edited_time",
  "relation",
  "rollup",
  "formula",
  "button",
  "unique_id",
  "created_by",
  "last_edited_by",
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const VIEW_TYPES = ["table", "board", "calendar", "timeline", "gallery", "list", "feed", "map", "chart", "dashboard", "form"] as const;
export type ViewType = (typeof VIEW_TYPES)[number];

/** Calendar views: a month of days, or a week with its hours. */
export const CALENDAR_SHOWS = ["month", "week"] as const;
export type CalendarShow = (typeof CALENDAR_SHOWS)[number];

/** How much time a timeline's axis shows: a column per day, days packed into weeks, or a column per month (zoom). */
export const TIMELINE_ZOOMS = ["day", "week", "month"] as const;
export type TimelineZoom = (typeof TIMELINE_ZOOMS)[number];

/** What a gallery card shows above its title ("Card preview"): the row page's cover, how the page starts, the first picture in a Files & media property, or nothing. */
export const CARD_PREVIEWS = ["cover", "content", "property", "none"] as const;
export type CardPreview = (typeof CARD_PREVIEWS)[number];
/** How wide a gallery's cards are ("Card size"). */
export const CARD_SIZES = ["small", "medium", "large"] as const;
export type CardSize = (typeof CARD_SIZES)[number];

export const OPTION_COLORS = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"] as const;
export type OptionColor = (typeof OPTION_COLORS)[number];

/** Status options live in these three groups (To-do / In progress / Complete). */
export const STATUS_GROUPS = [
  { id: "todo", name: "To-do", color: "gray" },
  { id: "in_progress", name: "In progress", color: "blue" },
  { id: "complete", name: "Complete", color: "green" },
] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number]["id"];

export interface SelectOption {
  id: string;
  name: string;
  /** Absent on options created before colors existed: shown in the neutral color. */
  color?: OptionColor;
  /** Status options only. */
  group?: StatusGroup;
}

/** Name, group and color of the options a new Status property starts with. */
export const DEFAULT_STATUS_OPTIONS: { name: string; group: StatusGroup }[] = [
  { name: "Not started", group: "todo" },
  { name: "In progress", group: "in_progress" },
  { name: "Done", group: "complete" },
];

/** Colors handed to new options in turn, so a fresh select isn't all one color. */
export const AUTO_COLORS: OptionColor[] = ["blue", "green", "orange", "purple", "pink", "yellow", "red", "brown", "gray"];

/** Pick a status group from an option's name, for a select converted to a status. */
export function guessStatusGroup(name: string): StatusGroup {
  if (/\b(not|no)\b/i.test(name)) return "todo";
  if (
    /\b(done|complete|completed|finished|shipped|closed|resolved|published|posted|released|launched|live|delivered|approved|paid|won|hecho|listo|terminado|completado|publicado|entregado)\b/i.test(name)
  )
    return "complete";
  if (
    /\b(progress|doing|started|review|reviewing|active|wip|working|editing|writing|scripting|drafting|filming|recording|building|designing|testing|blocked|en progreso|en curso|haciendo|editando|grabando|revisi[oó]n)\b/i.test(name)
  )
    return "in_progress";
  return "todo";
}

export const isChoice = (t: PropertyType) => t === "select" || t === "multi_select" || t === "status";
/** One option at a time (stored as a single option id). */
export const isSingleChoice = (t: PropertyType) => t === "select" || t === "status";
/** Plain strings: text and the link-like types. */
export const isTextLike = (t: PropertyType) => t === "text" || t === "url" || t === "email" || t === "phone";
/** Read-only: derived from the row's page, never stored. */
export const isComputed = (t: PropertyType) => t === "created_time" || t === "last_edited_time" || t === "created_by" || t === "last_edited_by";
/** Can't be written by a person or an agent: a time or person from the row's page, a rollup of a relation, a formula, the row's ID, or a button (which holds nothing). */
export const isReadOnly = (t: PropertyType) => isComputed(t) || t === "rollup" || t === "formula" || t === "unique_id" || t === "button";
export const isDateLike = (t: PropertyType) => t === "date" || t === "created_time" || t === "last_edited_time";
/** People, picked or filled in: a list of member ids. */
export const isPeople = (t: PropertyType) => t === "person" || t === "created_by" || t === "last_edited_by";
/** Types with their own settings that no other type turns into, or out of. */
export const isFixedType = (t: PropertyType) => t === "relation" || t === "rollup" || t === "unique_id";

// ── Relations and rollups ────────────────────────────────────────────────────
// A relation property links each row to rows of another database (or its own);
// a rollup derives one value from a relation's linked rows. Their settings live
// in the property's `config`, a JSON column on db_properties.

/**
 * Relation settings, as stored. `syncedPropertyId` names the property on the
 * target database that mirrors this one (a two-way relation); null for one-way.
 */
export interface RelationConfig {
  databaseId: string;
  syncedPropertyId: string | null;
}

/** Rollup settings: roll up `targetPropertyId` (or "title") of the rows a relation links to. */
export interface RollupConfig {
  relationPropertyId: string;
  /** A property of the relation's target database, or "title" for the row names. */
  targetPropertyId: string;
  function: RollupFunction;
  /** How a number it works out is shown. */
  format?: NumberFormat;
}

/** Number settings: how the values are shown (they're stored as plain numbers). */
export interface NumberConfig {
  format: NumberFormat;
}

/**
 * Formula settings: the expression, in formula language (shared/dbformula.ts).
 * Only `expression` and `format` are stored; reads add what it produces now (`resultType`, which
 * follows the properties it reads) and, when it can't run, the `error`.
 */
export interface FormulaConfig {
  expression: string;
  /** How a number it produces is shown. */
  format?: NumberFormat;
  resultType?: FormulaType;
  error?: string;
}

/** What a formula produces, as the column type it then behaves like (lists read as text). */
export const FORMULA_TYPES = ["number", "text", "checkbox", "date"] as const;
export type FormulaType = (typeof FORMULA_TYPES)[number];

/** ID settings: what goes before the number ("TASK" gives TASK-42), or nothing. */
export interface IdConfig {
  prefix: string;
}

/** Button settings: what clicking it does for its row, in order (shared/actions.ts). */
export interface ButtonConfig {
  steps: Step[];
}

export type PropertyConfig = RelationConfig | RollupConfig | NumberConfig | FormulaConfig | IdConfig | ButtonConfig;

/** rollup calculations (its API names), minus the per-group ones. */
export const ROLLUP_FUNCTIONS = [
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
  "checked",
  "unchecked",
  "percent_checked",
  "percent_unchecked",
  "show_original",
  "show_unique",
] as const;
export type RollupFunction = (typeof ROLLUP_FUNCTIONS)[number];

export const ROLLUP_LABELS: Record<RollupFunction, string> = {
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
  checked: "Checked",
  unchecked: "Unchecked",
  percent_checked: "Percent checked",
  percent_unchecked: "Percent unchecked",
  show_original: "Show original",
  show_unique: "Show unique values",
};

/** What a rollup produces: a number, a date, or a list of the original values as text. */
export type RollupKind = "number" | "date" | "list";
export const rollupKind = (fn: RollupFunction): RollupKind =>
  fn === "earliest_date" || fn === "latest_date" ? "date" : fn === "show_original" || fn === "show_unique" ? "list" : "number";
/** Rollups that produce a percentage (0 to 100). */
export const isPercentFunction = (fn: RollupFunction): boolean => fn.startsWith("percent_");

/** The rollup functions that make sense for a target property of this type ("title" is text). */
export function rollupFunctionsFor(type: PropertyType | "title"): RollupFunction[] {
  const any: RollupFunction[] = [
    "count",
    "count_values",
    "unique",
    "empty",
    "not_empty",
    "percent_empty",
    "percent_not_empty",
    "show_original",
    "show_unique",
  ];
  if (type === "number") return [...any, "sum", "average", "median", "min", "max", "range"];
  if (isDateLike(type as PropertyType)) return [...any, "earliest_date", "latest_date"];
  if (type === "checkbox") return [...any, "checked", "unchecked", "percent_checked", "percent_unchecked"];
  return any;
}

export const isRollupFunction = (v: unknown): v is RollupFunction => ROLLUP_FUNCTIONS.includes(v as RollupFunction);

export const relationConfig = (p: { type: PropertyType; config?: PropertyConfig | null }): RelationConfig | null =>
  p.type === "relation" && p.config && "databaseId" in p.config ? p.config : null;
export const rollupConfig = (p: { type: PropertyType; config?: PropertyConfig | null }): RollupConfig | null =>
  p.type === "rollup" && p.config && "relationPropertyId" in p.config ? p.config : null;

export const formulaConfig = (p: { type: PropertyType; config?: PropertyConfig | null }): FormulaConfig | null =>
  p.type === "formula" && p.config && "expression" in p.config ? p.config : null;

export const idPrefix = (p: { type: PropertyType; config?: PropertyConfig | null }): string =>
  p.type === "unique_id" && p.config && "prefix" in p.config ? p.config.prefix : "";
export const buttonSteps = (p: { type: PropertyType; config?: PropertyConfig | null }): Step[] =>
  p.type === "button" && p.config && "steps" in p.config ? p.config.steps : [];

// ── IDs ──────────────────────────────────────────────────────────────────────

/** An ID as it reads: "TASK-42", or "42" with no prefix. */
export const formatId = (n: number | string, prefix: string): string => (prefix ? `${prefix}-${n}` : String(n));

/** A prefix as it's kept: 2 to 10 capital letters, digits or hyphens, starting with a letter. Null when it can't be one; "" for none. */
export function cleanPrefix(raw: string): string | null {
  const s = raw.trim().toUpperCase().replace(/-+$/, "");
  return s === "" || /^[A-Z][A-Z0-9-]{1,9}$/.test(s) ? s : null;
}

/** "task-42" as a prefix and a number, or null. */
export function parseId(text: string): { prefix: string; number: number } | null {
  const m = /^([a-z][a-z0-9-]{1,9})-(\d{1,9})$/i.exec(text.trim());
  return m ? { prefix: m[1]!.toUpperCase(), number: Number(m[2]) } : null;
}

export const numberConfig = (p: { type: PropertyType; config?: PropertyConfig | null }): NumberConfig | null =>
  p.type === "number" && p.config && "format" in p.config ? (p.config as NumberConfig) : null;

/**
 * The format a property's numbers are shown in: a number's own, or the one set
 * on a formula or rollup that works out numbers. Undefined when none is set.
 */
export function numberFormatOf(p: { type: PropertyType; config?: PropertyConfig | null }): NumberFormat | undefined {
  const rollup = rollupConfig(p);
  if (rollup) return rollupFormats(rollup.function) ? rollup.format : undefined;
  const formula = formulaConfig(p);
  if (formula) return (formula.resultType ?? "number") === "number" ? formula.format : undefined;
  return numberConfig(p)?.format;
}

/** Whether a rollup's result is a plain number, which a format can dress (a percentage already has its %). */
export const rollupFormats = (fn: RollupFunction): boolean => rollupKind(fn) === "number" && !isPercentFunction(fn);

// ── Number formats ───────────────────────────────────────────────────────────
// number formats (its API names). Only the display changes: 86000
// stays 86000 and reads "€86,000" as euro. Percent shows the value times 100,
// as does: 0.25 reads "25%".

export const NUMBER_FORMATS = [
  "number",
  "number_with_commas",
  "percent",
  "dollar",
  "canadian_dollar",
  "australian_dollar",
  "euro",
  "pound",
  "yen",
  "yuan",
  "rupee",
  "won",
  "real",
  "peso",
  "franc",
  "krona",
] as const;
export type NumberFormat = (typeof NUMBER_FORMATS)[number];

export const isNumberFormat = (v: unknown): v is NumberFormat => NUMBER_FORMATS.includes(v as NumberFormat);

/**
 * Each currency format's symbol as shown, and the other ways text may mark it
 * ("US$12"). A suffix symbol follows the digits ("12 kr").
 */
const CURRENCIES: Partial<Record<NumberFormat, { symbol: string; also?: string[]; suffix?: boolean }>> = {
  dollar: { symbol: "$", also: ["US$"] },
  canadian_dollar: { symbol: "CA$", also: ["C$"] },
  australian_dollar: { symbol: "A$", also: ["AU$"] },
  euro: { symbol: "€" },
  pound: { symbol: "£" },
  yen: { symbol: "¥", also: ["JP¥"] },
  yuan: { symbol: "CN¥", also: ["元"] },
  rupee: { symbol: "₹" },
  won: { symbol: "₩" },
  real: { symbol: "R$" },
  peso: { symbol: "MX$" },
  franc: { symbol: "CHF" },
  krona: { symbol: "kr", also: ["SEK"], suffix: true },
};

export const NUMBER_FORMAT_LABELS: Record<NumberFormat, string> = {
  number: "Number",
  number_with_commas: "Number with commas",
  percent: "Percent",
  dollar: "US dollar",
  canadian_dollar: "Canadian dollar",
  australian_dollar: "Australian dollar",
  euro: "Euro",
  pound: "Pound",
  yen: "Yen",
  yuan: "Yuan",
  rupee: "Rupee",
  won: "Won",
  real: "Real",
  peso: "Mexican peso",
  franc: "Swiss franc",
  krona: "Swedish krona",
};

/** A number as its format shows it: "86000", "86,000", "25%", "€86,000", "$1,234.50". */
export function formatNumber(value: number, format: NumberFormat | null | undefined = "number"): string {
  if (!Number.isFinite(value)) return String(value);
  const currency = format ? CURRENCIES[format] : undefined;
  if (currency) {
    // Cents show only when the value has them, so 86000 reads "€86,000".
    const cents = !Number.isInteger(value);
    const digits = new Intl.NumberFormat("en-US", { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }).format(
      Math.abs(value),
    );
    const sign = value < 0 ? "-" : "";
    if (currency.suffix) return `${sign}${digits} ${currency.symbol}`;
    return `${sign}${currency.symbol}${/^[A-Z]+$/.test(currency.symbol) ? " " : ""}${digits}`;
  }
  if (format === "percent") return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value * 100)}%`;
  if (format === "number_with_commas") return new Intl.NumberFormat("en-US", { maximumFractionDigits: 10 }).format(value);
  return String(value);
}

/**
 * Read a number the way a person (or an archive export) wrote it, and the format
 * that writing implies: "€86,000" → 86000 as euro, "25%" → 0.25 as percent,
 * "1,200" → 1200 with commas. null when it isn't a number.
 */
export function parseNumberText(raw: string): { value: number; format: NumberFormat } | null {
  let text = raw.trim().replace(/\u00a0/g, " ");
  if (!text) return null;
  let format: NumberFormat = "number";
  if (text.endsWith("%")) {
    format = "percent";
    text = text.slice(0, -1).trim();
  } else {
    // Longest symbols first, so "CA$" isn't read as "$".
    const all = Object.entries(CURRENCIES)
      .flatMap(([f, c]) => [c!.symbol, ...(c!.also ?? [])].map((s) => ({ f: f as NumberFormat, s })))
      .sort((a, b) => b.s.length - a.s.length);
    for (const { f, s } of all) {
      const lower = text.toLowerCase();
      const sym = s.toLowerCase();
      if (lower.startsWith(sym) || lower.startsWith(`-${sym}`) || lower.endsWith(sym)) {
        format = f;
        text = (lower.startsWith(sym) ? text.slice(s.length) : lower.startsWith(`-${sym}`) ? `-${text.slice(s.length + 1)}` : text.slice(0, -s.length)).trim();
        break;
      }
    }
  }
  if (!/^-?(\d{1,3}(,\d{3})+|\d+)?(\.\d+)?$/.test(text) || !/\d/.test(text)) return null;
  if (format === "number" && text.includes(",")) format = "number_with_commas";
  const n = Number(text.replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  return { value: format === "percent" ? n / 100 : n, format };
}
