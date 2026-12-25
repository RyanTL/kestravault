import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { copyFile } from "./files.ts";
import { copyDateReminders, dateReminders, moveDateReminder, setDateReminder } from "./reminders.ts";
import { recordData, type DataChange, type DataChanges } from "./activity.ts";
import { rowEvent } from "./rowEvents.ts";
import { canAccess, cleanIcon, createPage, getPage, onPageChange, searchPages, type PageRow } from "./pages.ts";
import {
  AUTO_COLORS,
  CARD_PREVIEWS,
  CARD_SIZES,
  DEFAULT_STATUS_OPTIONS,
  OPTION_COLORS,
  PROPERTY_TYPES,
  STATUS_GROUPS,
  VIEW_TYPES,
  buttonSteps,
  cleanPrefix,
  formatId,
  guessStatusGroup,
  idPrefix,
  isChoice,
  isComputed,
  isFixedType,
  isPeople,
  parseId,
  isReadOnly,
  isRollupFunction,
  isSingleChoice,
  formatNumber,
  formulaConfig,
  isNumberFormat,
  isTextLike,
  numberConfig,
  numberFormatOf,
  relationConfig,
  rollupConfig,
  rollupFunctionsFor,
  type CardPreview,
  type ButtonConfig,
  type CardSize,
  type FormulaConfig,
  type IdConfig,
  type NumberConfig,
  type NumberFormat,
  type OptionColor,
  type PropertyConfig,
  type PropertyType,
  type RelationConfig,
  type RollupConfig,
  type SelectOption,
  type StatusGroup,
  TIMELINE_ZOOMS,
  CALENDAR_SHOWS,
  type CalendarShow,
  type TimelineZoom,
  type ViewType,
} from "../shared/dbschema.ts";
import { computeRollup, type RolledItem } from "../shared/dbrollup.ts";
import { checkFormula, computeFormulas, formulaTypes, renameInFormula } from "../shared/dbformula.ts";
import { cleanSteps, renamePropertyInSteps, type Step } from "../shared/actions.ts";
import { MAX_FILES, fileText, filesInText, filesOf, isOwnFile } from "../shared/dbfiles.ts";
import { placeLabel, placeText, readPlace } from "../shared/place.ts";
import { isDateText, joinDate, splitDate } from "../shared/dbdate.ts";
import {
  CALCULATIONS,
  DEFAULT_GROUP_SETTINGS,
  GROUP_DATE_BY,
  GROUP_SORTS,
  GROUP_STATUS_BY,
  GROUP_TEXT_BY,
  type Calculation,
  type ColumnCalculation,
  isGroupable,
  type GroupSettings,
} from "../shared/dbgroup.ts";
import { DEFAULT_FORM, TITLE_QUESTION, cleanForm, newQuestion, type FormSettings } from "../shared/dbform.ts";
import { cleanDashboard, type DashboardLayout } from "../shared/dbdashboard.ts";
import { cleanChart, type ChartSettings } from "../shared/dbchart.ts";
import { SUB_ITEM_FILTERS, SUB_ITEM_SHOWS, type SubItemFilter, type SubItemShow, type SubItems } from "../shared/dbtree.ts";
import { DATE_SHIFTS, DEFAULT_DEPENDENCIES, shiftDependents, type Dependencies, type DependencySettings } from "../shared/dbdeps.ts";
import { MAX_FILTER_DEPTH, isFilterGroup, mapFilterGroup, type QFilterGroup } from "../shared/dbquery.ts";
import { COLOR_TARGETS, MAX_COLOR_RULES, RULE_COLORS, type ColorRule } from "../shared/dbcolor.ts";

// ── Databases ────────────────────────────────────────────────────────────────
// model again: a database is a page, its rows are child pages, and the
// database page owns a schema of typed properties plus saved views. A row's
// "Name" is its page title, so everything that already works on pages (sidebar,
// search, permissions inherited from the root, trash) works on rows for free.
//
// Values are validated and normalised here, never trusted from the client.
// They're stored as JSON, one row per (page, property); an absent row means
// "empty", so unchecked checkboxes and cleared cells take no space.

export { PROPERTY_TYPES, VIEW_TYPES };
export type { PropertyType, SelectOption, ViewType };

export interface Property {
  id: string;
  name: string;
  type: PropertyType;
  options: SelectOption[];
  position: number;
  /** Relation, rollup, formula, number, ID and button settings; null for every other type. */
  config: PropertyConfig | null;
  /** What it's for, in its people's words (the ⓘ beside its name). */
  description?: string;
}

export type PropertyValue = string | number | boolean | string[];

/** `propertyId` is a property id, or "title" for the row's Name. */
export interface ViewSort {
  propertyId: string;
  direction: "asc" | "desc";
}
export interface ViewFilter {
  propertyId: string;
  op: string;
  value?: PropertyValue | null;
}
export interface ViewConfig {
  sorts: ViewSort[];
  filters: ViewFilter[];
  /** Rows match every filter ("and") or any one ("or"). */
  filterMode: "and" | "or";
  /** advanced filter: rules in nested and / or groups. Rows must match it as well as `filters`. */
  advancedFilter: QFilterGroup | null;
  /** Table views: column widths in pixels, by property id ("title" for the name); unset columns keep the default. */
  widths: Record<string, number>;
  /** What a board makes its columns from (always set) or a table groups its rows by: any property but a rollup. */
  groupBy: string | null;
  /** Table views: the groups folded shut (group keys, see shared/dbgroup.ts). */
  collapsedGroups: string[];
  /** Table and board views: how rows group (date width, text by letter, sort, hidden groups…). */
  groupSettings: GroupSettings;
  /** Board views: sub-groups, a second property that splits the board into rows of cards. */
  subGroupBy: string | null;
  subGroupSettings: GroupSettings;
  collapsedSubGroups: string[];
  /** Table views: a calculation under each column, by property id ("title" for the name). */
  calculations: Record<string, Calculation>;
  /** Table views: whether each column wraps its content, by property id ("title" for the name). Unset, values wrap and the name doesn't. */
  wrap: Record<string, boolean>;
  /** Table views: the columns up to this one ("title" for the name) stay put while the rest scroll sideways. */
  freeze: string | null;
  /** Board views: what the number by each column's name shows. Null counts its cards. */
  columnCalculation: ColumnCalculation | null;
  /** Calendar and timeline views place rows by this date property. */
  dateProperty: string | null;
  /** Map views put rows where this place property says. */
  placeProperty: string | null;
  /** Feed views: whether each post says who made it and when. */
  showAuthor: boolean;
  /** Calendar views: a month of days, or a week with its hours. */
  calendarShow: CalendarShow;
  /** Calendar views: whether Saturday and Sunday have a column. */
  showWeekends: boolean;
  /** conditional color: what gives a row, or one of its cells, a background (shared/dbcolor.ts). */
  colorRules: ColorRule[];
  /** Timeline views: how much time the axis shows (zoom: a column per day, per day in weeks, per month). */
  timelineZoom: TimelineZoom;
  /** Timeline views: whether the row titles show as a table on the left of the bars. */
  timelineTable: boolean;
  /** Properties this view leaves out (table columns, card lines). */
  hidden: string[];
  /** Gallery views: what each card shows above its title. */
  cardPreview: CardPreview;
  /** Gallery views: the Files & media property whose first picture each card shows, when `cardPreview` is "property". */
  previewProperty: string | null;
  /** Gallery views: show the whole picture on a card rather than fill the card with it. */
  fitMedia: boolean;
  /** Gallery views: how wide the cards are. */
  cardSize: CardSize;
  /** Chart views: the kind of chart, what it measures and how it looks. Its X axis is `groupBy` with `groupSettings`. */
  chart: ChartSettings;
  /** Dashboard views: rows of widgets, each a linked view of this database or another. The view's filters apply to them all. */
  dashboard: DashboardLayout;
  /** Form views: the questions, who can answer and what they see. Null on every other view. */
  form: FormSettings | null;
  /** With sub-items on: nested in toggles (tables and lists), all on one level, or only the parents. */
  subItemShow: SubItemShow;
  /** Which rows a nested view's filters go by. */
  subItemFilter: SubItemFilter;
}

export interface View {
  id: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  position: number;
  /** Set on the views of a linked view of this database (a block in another page): that block's link id. */
  linkId?: string;
}

export interface DatabaseDto {
  id: string;
  /** What the title column is called: "Name" unless renamed (lets you call it "Company"). */
  titleName: string;
  properties: Property[];
  views: View[];
  /** Property values per row page id. Row titles/order come from the page tree. */
  values: Record<string, Record<string, PropertyValue>>;
  /** The reminders on dates (shared/reminder.ts), by row and property. */
  reminders: Record<string, Record<string, string>>;
  /** Set on a task database: its Status / Assignee / Due property ids (tasks.ts). */
  tasks: { status: string; assignee: string; due: string } | null;
  /** Sub-items: the properties holding each row's parent and its sub-items, or null when off. */
  subItems: SubItems | null;
  /** Dependencies: the properties holding what each row waits for and blocks, and how dates shift; null when off. */
  dependencies: Dependencies | null;
  /** How many automations it has turned on (automations.ts). */
  automations: number;
}

interface PropertyRow {
  id: string;
  database_id: string;
  name: string;
  type: PropertyType;
  options: string;
  position: number;
  config: string | null;
  description: string | null;
}

interface ViewRow {
  id: string;
  database_id: string;
  name: string;
  type: ViewType;
  config: string;
  position: number;
  link_id: string | null;
}

const MAX_TEXT = 5000;
const MAX_NAME = 200;
const MAX_DESCRIPTION = 1000;
const MAX_LINKS = 1000;

export function isDatabase(pageId: string): boolean {
  return !!db.prepare("SELECT 1 FROM databases WHERE page_id = ?").get(pageId);
}

/** The database page, if this user can see it. Throws "not found" otherwise. */
function requireDatabase(id: string, userId: string): PageRow {
  const page = getPage(id);
  if (!canAccess(page, userId) || !isDatabase(page.id)) throw new Error("database not found");
  return page;
}

function toProperty(r: PropertyRow): Property {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    options: JSON.parse(r.options) as SelectOption[],
    position: r.position,
    config: r.config ? (JSON.parse(r.config) as PropertyConfig) : null,
    ...(r.description ? { description: r.description } : {}),
  };
}

function toView(r: ViewRow): View {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    config: cleanConfig(JSON.parse(r.config)),
    position: r.position,
    ...(r.link_id ? { linkId: r.link_id } : {}),
  };
}

export function listProperties(databaseId: string): Property[] {
  return withFormulaTypes(
    databaseId,
    (
      db
        .prepare("SELECT * FROM db_properties WHERE database_id = ? ORDER BY position, rowid")
        .all(databaseId) as unknown as PropertyRow[]
    ).map(toProperty),
  );
}

function getProperty(databaseId: string, propertyId: string): Property {
  const row = db
    .prepare("SELECT * FROM db_properties WHERE id = ? AND database_id = ?")
    .get(propertyId, databaseId) as PropertyRow | undefined;
  if (!row) throw new Error("property not found");
  const prop = toProperty(row);
  return prop.type === "formula" ? listProperties(databaseId).find((p) => p.id === propertyId)! : prop;
}

/** The title column's name, read directly (listProperties runs before `titleName` is set up at startup). */
const storedTitleName = (databaseId: string): string =>
  (db.prepare("SELECT title_name FROM databases WHERE page_id = ?").get(databaseId) as { title_name: string | null } | undefined)?.title_name ||
  "Name";

/** What's stored for a formula. */
const storedFormula = (p: Property): FormulaConfig => {
  const c = formulaConfig(p);
  return { expression: c?.expression ?? "", ...(c?.format ? { format: c.format } : {}) };
};

/**
 * A formula's stored config is its expression and number format; what it produces (and why
 * it can't run, if it can't) follows the properties it reads, so it's worked
 * out on every read rather than stored.
 */
function withFormulaTypes(databaseId: string, props: Property[]): Property[] {
  if (!props.some((p) => p.type === "formula")) return props;
  const types = formulaTypes(props, { titleName: storedTitleName(databaseId) });
  return props.map((p) => {
    const t = types.get(p.id);
    if (!t) return p;
    const config: FormulaConfig = { ...storedFormula(p), resultType: t.resultType, ...(t.error ? { error: t.error } : {}) };
    return { ...p, config };
  });
}

/** The view a database shows its rows in when none is named: its first that isn't a form. */
export function firstView(databaseId: string): View | undefined {
  const views = listViews(databaseId);
  return views.find((v) => v.type !== "form") ?? views[0];
}

/** The database's own views, or with `linkId` the views of that linked view of it. */
export function listViews(databaseId: string, linkId: string | null = null): View[] {
  return (
    db
      .prepare("SELECT * FROM db_views WHERE database_id = ? AND link_id IS ? ORDER BY position, rowid")
      .all(databaseId, linkId) as unknown as ViewRow[]
  ).map(toView);
}

/** Every view that reads this database: its own and its linked views' (what a property change must reach). */
function allViews(databaseId: string): View[] {
  return (
    db.prepare("SELECT * FROM db_views WHERE database_id = ? ORDER BY position, rowid").all(databaseId) as unknown as ViewRow[]
  ).map(toView);
}

/** A linked view's id: made by the server, but a block may carry any id it was given. */
const LINK_RE = /^[A-Za-z0-9_-]{8,64}$/;
export function cleanLinkId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !LINK_RE.test(raw)) throw new Error("invalid linked view id");
  return raw;
}

const nextPos = (table: "db_properties" | "db_views", databaseId: string): number =>
  ((db.prepare(`SELECT MAX(position) AS m FROM ${table} WHERE database_id = ?`).get(databaseId) as { m: number | null })
    .m ?? 0) + 1;

// ── Validation ───────────────────────────────────────────────────────────────

function cleanName(name: unknown, fallback: string): string {
  const s = typeof name === "string" ? name.trim().slice(0, MAX_NAME) : "";
  return s || fallback;
}

/**
 * Keep known options' ids and colors; give new ones an id and a color; drop
 * blanks and duplicates by name. Status options also carry a group (guessed
 * from the name when none is given).
 */
export function cleanOptions(input: unknown, type: PropertyType = "select"): SelectOption[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: SelectOption[] = [];
  for (const raw of input.slice(0, 200)) {
    const o = (typeof raw === "string" ? { name: raw } : raw) as Partial<SelectOption> | null;
    const name = typeof o?.name === "string" ? o.name.trim().slice(0, 100) : "";
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const known = typeof o?.id === "string" && !!o.id;
    const option: SelectOption = { id: known ? o!.id!.slice(0, 64) : randomUUID().slice(0, 8), name };
    const group = STATUS_GROUPS.find((g) => g.id === o?.group);
    if (type === "status") option.group = group?.id ?? guessStatusGroup(name);
    // New options get a color; options from before colors existed stay neutral.
    const color = OPTION_COLORS.find((c) => c === o?.color);
    if (color) option.color = color;
    else if (!known) option.color = type === "status" ? statusColor(option.group!) : AUTO_COLORS[out.length % AUTO_COLORS.length];
    out.push(option);
  }
  return out;
}

const statusColor = (group: StatusGroup): OptionColor => STATUS_GROUPS.find((g) => g.id === group)!.color;

/** The options a new property of this type starts with when none are given. */
const defaultOptions = (type: PropertyType): SelectOption[] =>
  type === "status" ? cleanOptions(DEFAULT_STATUS_OPTIONS, "status") : [];

// A date range ("start/end", shared/dbdate.ts) keeps its end in db_values.end_value.
// VALUE reads a stored value with that end joined back on; valueColumns splits
// one for writing. A text value may hold a "/", so only date properties split.

/** Select db_values' value (as `value`), with a date range's end joined back on. `v` is the table alias. */
export const VALUE = (v = "") =>
  `CASE WHEN ${v}end_value IS NULL THEN ${v}value ELSE json_quote(json_extract(${v}value, '$') || '/' || ${v}end_value) END AS value`;

/** A value as its db_values columns: the JSON `value`, and a date range's end. */
function valueColumns(prop: { type: PropertyType }, value: PropertyValue): [string, string | null] {
  if (prop.type !== "date" || typeof value !== "string") return [JSON.stringify(value), null];
  const { start, end } = splitDate(value);
  return [JSON.stringify(start), end];
}

/** Write one stored value (an upsert; a range's end goes in its own column). */
const UPSERT =
  "INSERT INTO db_values (page_id, property_id, value, end_value) VALUES (?, ?, ?, ?) ON CONFLICT(page_id, property_id) DO UPDATE SET value = excluded.value, end_value = excluded.end_value";

/**
 * Validate a value for a property. Returns the stored form, or null when the
 * value means "empty" (cleared cell, unchecked box, no selection). Throws on a
 * value of the wrong shape, so a bad client gets a 400 rather than bad data.
 */
export function normalizeValue(prop: Property, raw: unknown, userId?: string): PropertyValue | null {
  if (raw === null || raw === undefined) return null;
  const fail = (): never => {
    throw new Error(`invalid value for ${prop.type} property "${prop.name}"`);
  };
  if (isReadOnly(prop.type)) throw new Error(`"${prop.name}" is filled in automatically and can't be edited`);
  switch (prop.type) {
    case "text":
    case "url":
    case "email":
    case "phone": {
      if (typeof raw !== "string") fail();
      const s = (raw as string).slice(0, MAX_TEXT);
      return s.trim() ? (prop.type === "text" ? s : s.trim()) : null;
    }
    case "number": {
      if (raw === "") return null;
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
      if (!Number.isFinite(n)) fail();
      return n;
    }
    case "checkbox":
      if (typeof raw !== "boolean") fail();
      return raw ? true : null;
    case "date": {
      if (raw === "") return null;
      // A range comes as "start/end" or {start, end}; no end makes it a single date.
      let start: unknown, end: unknown;
      if (typeof raw === "string") [start, end] = raw.includes("/") ? [raw.slice(0, raw.indexOf("/")), raw.slice(raw.indexOf("/") + 1)] : [raw, null];
      else if (typeof raw === "object" && !Array.isArray(raw)) ({ start, end } = raw as { start?: unknown; end?: unknown });
      if (typeof start !== "string" || !isDateText(start)) fail();
      const from = start as string;
      if (end === null || end === undefined || end === "") return from;
      if (typeof end !== "string" || !isDateText(end)) fail();
      const to = end as string;
      // Days compare as days; two times as times.
      if (to.length === from.length ? to < from : to.slice(0, 10) < from.slice(0, 10))
        throw new Error(`"${prop.name}" can't end (${to}) before it starts (${from})`);
      return joinDate(from, to);
    }
    case "select":
    case "status": {
      if (raw === "") return null;
      if (typeof raw !== "string" || !prop.options.some((o) => o.id === raw)) fail();
      return raw as string;
    }
    case "multi_select": {
      if (!Array.isArray(raw)) fail();
      const ids = [...new Set(raw as unknown[])];
      if (ids.some((id) => typeof id !== "string" || !prop.options.some((o) => o.id === id))) fail();
      return ids.length ? (ids as string[]) : null;
    }
    case "person": {
      if (!Array.isArray(raw)) fail();
      const ids = [...new Set(raw as unknown[])];
      const exists = db.prepare("SELECT 1 FROM users WHERE id = ?");
      if (ids.some((id) => typeof id !== "string" || !exists.get(id))) fail();
      return ids.length ? (ids as string[]) : null;
    }
    case "files": {
      if (raw === "") return null;
      const items = (Array.isArray(raw) ? raw : [raw]) as unknown[];
      const texts = items.map((x) => {
        const o = (typeof x === "string" ? { url: x.split(" ", 1)[0]!, name: x.slice(x.indexOf(" ") + 1 || x.length) } : x) as { url?: unknown; name?: unknown } | null;
        const text = typeof o?.url === "string" ? fileText({ url: o.url, name: typeof o.name === "string" ? o.name : null }) : null;
        return text ?? fail();
      });
      if (texts.length > MAX_FILES) throw new Error(`"${prop.name}" can hold up to ${MAX_FILES} files`);
      return texts.length ? [...new Set(texts)] : null;
    }
    case "place": {
      if (raw === "") return null;
      if (typeof raw !== "string") fail();
      return placeText(readPlace(raw) ?? {});
    }
    case "relation": {
      if (!Array.isArray(raw)) fail();
      const cfg = relationConfig(prop);
      const ids = [...new Set(raw as unknown[])];
      if (!cfg || !userId || ids.length > MAX_LINKS || ids.some((id) => typeof id !== "string")) fail();
      // A user may only link rows they can open, and learns nothing about the others.
      for (const id of ids as string[]) {
        const row = getPage(id);
        if (!canAccess(row, userId!) || row.deleted_at !== null || row.archived_at !== null || row.parent_id !== cfg!.databaseId)
          throw new Error(`can't link "${prop.name}" to row ${id}: no such row in the related database`);
      }
      return ids.length ? (ids as string[]) : null;
    }
    default:
      return fail();
  }
}

/** Best-effort conversion when a property changes type; null drops the value. */
function convertValue(from: Property, to: Property, value: PropertyValue): PropertyValue | null {
  const optionName = (id: string) => from.options.find((o) => o.id === id)?.name ?? "";
  const optionId = (name: string) => to.options.find((o) => o.name.toLowerCase() === name.toLowerCase())?.id;
  let candidate: unknown = value;
  if (isTextLike(to.type)) {
    if (isSingleChoice(from.type)) candidate = optionName(value as string);
    else if (from.type === "multi_select") candidate = (value as string[]).map(optionName).join(", ");
    else if (from.type === "person") candidate = null;
    else if (from.type === "place") candidate = placeLabel(value);
    else if (from.type === "files") candidate = to.type === "text" ? filesOf(value).map((f) => f.url).join(", ") : filesOf(value)[0]?.url;
    else candidate = String(value);
  } else if (isChoice(to.type)) {
    const names = isSingleChoice(from.type)
      ? [optionName(value as string)]
      : from.type === "multi_select"
        ? (value as string[]).map(optionName)
        : isTextLike(from.type)
          ? String(value)
              .split(",")
              .map((s) => s.trim())
          : [];
    const ids = names.map(optionId).filter((id): id is string => !!id);
    candidate = isSingleChoice(to.type) ? (ids[0] ?? null) : ids;
  } else if (to.type === "checkbox") {
    candidate = value === true || value === "true" || value === "yes";
  } else if (to.type === "files") {
    candidate = isTextLike(from.type) ? filesInText(String(value)) : null;
  } else if (to.type === "place") {
    candidate = isTextLike(from.type) ? value : isSingleChoice(from.type) ? optionName(value as string) : null;
  } else if (from.type === "place") {
    candidate = null;
  } else if (from.type !== to.type && (isChoice(from.type) || from.type === "files")) {
    candidate = null;
  }
  try {
    return normalizeValue(to, candidate);
  } catch {
    return null;
  }
}

/** Accept a stored view config of any shape and return a well-formed one. */
export function cleanConfig(input: unknown): ViewConfig {
  const c = (input && typeof input === "object" ? input : {}) as Partial<ViewConfig>;
  const str = (v: unknown, max = 64) => (typeof v === "string" ? v.slice(0, max) : "");
  const sorts = (Array.isArray(c.sorts) ? c.sorts : [])
    .slice(0, 10)
    .map((s) => ({ propertyId: str(s?.propertyId), direction: s?.direction === "desc" ? "desc" : "asc" }) as ViewSort)
    .filter((s) => s.propertyId);
  const cleanFilters = (list: unknown): ViewFilter[] => (Array.isArray(list) ? (list as Partial<ViewFilter>[]) : [])
    .slice(0, 20)
    .map((f) => {
      const v = f?.value;
      const value: PropertyValue | null =
        typeof v === "string"
          ? v.slice(0, 500)
          : typeof v === "number" || typeof v === "boolean"
            ? v
            : Array.isArray(v)
              ? v.filter((x): x is string => typeof x === "string").slice(0, 50)
              : null;
      return { propertyId: str(f?.propertyId), op: str(f?.op, 32), value };
    })
    .filter((f) => f.propertyId && f.op);
  const filters = cleanFilters(c.filters);
  // Too deep or shapeless parts are dropped; a group with nothing in it is kept inside, so one just added in the editor stays.
  const cleanGroup = (raw: unknown, depth: number): QFilterGroup | null => {
    const g = raw as Partial<QFilterGroup> | null | undefined;
    if (!g || typeof g !== "object" || !Array.isArray(g.items) || depth > MAX_FILTER_DEPTH) return null;
    const items = g.items.slice(0, 20).flatMap((x): QFilterGroup["items"] => {
      if (!x || typeof x !== "object") return [];
      if (!isFilterGroup(x)) return cleanFilters([x]);
      const inner = cleanGroup(x, depth + 1);
      return inner ? [inner] : [];
    });
    return { mode: g.mode === "or" ? "or" : "and", items };
  };
  const advanced = cleanGroup(c.advancedFilter, 1);
  const advancedFilter = advanced?.items.length ? advanced : null;
  const hidden = (Array.isArray(c.hidden) ? c.hidden : []).map((h) => str(h)).filter(Boolean).slice(0, 100);
  const keys = (v: unknown) => (Array.isArray(v) ? v : []).map((h) => str(h, 200)).filter(Boolean).slice(0, 200);
  const collapsedGroups = keys(c.collapsedGroups);
  const pick = <T extends string>(list: readonly T[], v: unknown, fallback: T) => (list.includes(v as T) ? (v as T) : fallback);
  const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const d = DEFAULT_GROUP_SETTINGS;
  const cleanGrouping = (raw: unknown): GroupSettings => {
    const g = (raw && typeof raw === "object" ? raw : {}) as Partial<GroupSettings>;
    return {
      date: pick(GROUP_DATE_BY, g.date, d.date),
      text: pick(GROUP_TEXT_BY, g.text, d.text),
      status: pick(GROUP_STATUS_BY, g.status, d.status),
      numberStart: num(g.numberStart, d.numberStart),
      numberEnd: num(g.numberEnd, d.numberEnd),
      numberInterval: num(g.numberInterval, d.numberInterval) > 0 ? num(g.numberInterval, d.numberInterval) : d.numberInterval,
      sort: pick(GROUP_SORTS, g.sort, d.sort),
      hideEmpty: g.hideEmpty === true,
      colorColumns: g.colorColumns !== false,
      hidden: keys(g.hidden),
      order: keys(g.order),
    };
  };
  const groupSettings = cleanGrouping(c.groupSettings);
  // A second grouping by the same property would say nothing new.
  const subGroupBy = str(c.subGroupBy) !== str(c.groupBy) ? str(c.subGroupBy) || null : null;
  const rawCalcs = (c.calculations && typeof c.calculations === "object" ? c.calculations : {}) as Record<string, unknown>;
  const calculations = Object.fromEntries(
    Object.entries(rawCalcs)
      .filter(([k, v]) => k && CALCULATIONS.includes(v as Calculation))
      .slice(0, 100)
      .map(([k, v]) => [k.slice(0, 64), v as Calculation]),
  );
  const wrap = Object.fromEntries(
    Object.entries((c.wrap && typeof c.wrap === "object" ? c.wrap : {}) as Record<string, unknown>)
      .filter((e): e is [string, boolean] => !!e[0] && typeof e[1] === "boolean")
      .slice(0, 100)
      .map(([k, v]) => [k.slice(0, 64), v]),
  );
  const cc = c.columnCalculation;
  const columnCalculation = cc && str(cc.propertyId) && CALCULATIONS.includes(cc.fn) ? { propertyId: str(cc.propertyId), fn: cc.fn } : null;
  const cardPreview = CARD_PREVIEWS.includes(c.cardPreview as CardPreview) ? (c.cardPreview as CardPreview) : "cover";
  const cardSize = CARD_SIZES.includes(c.cardSize as CardSize) ? (c.cardSize as CardSize) : "medium";
  const filterMode = c.filterMode === "or" ? "or" : "and";
  const timelineZoom = TIMELINE_ZOOMS.includes(c.timelineZoom as TimelineZoom) ? (c.timelineZoom as TimelineZoom) : "week";
  const timelineTable = c.timelineTable !== false;
  const rawRules = (Array.isArray(c.colorRules) ? (c.colorRules as Partial<ColorRule>[]) : []).slice(0, MAX_COLOR_RULES);
  const colorRules = rawRules.flatMap((r): ColorRule[] => {
    const [rule] = cleanFilters([r]);
    return rule ? [{ ...rule, color: pick(RULE_COLORS, r.color, "gray"), target: pick(COLOR_TARGETS, r.target, "row") }] : [];
  });
  const rawWidths = (c.widths && typeof c.widths === "object" ? c.widths : {}) as Record<string, unknown>;
  const widths = Object.fromEntries(
    Object.entries(rawWidths)
      .filter(([k, v]) => k && typeof v === "number" && Number.isFinite(v))
      .slice(0, 100)
      .map(([k, v]) => [k.slice(0, 64), Math.round(Math.min(1200, Math.max(60, v as number)))]),
  );
  return { sorts, filters, filterMode, advancedFilter, widths, wrap, freeze: str(c.freeze) || null, columnCalculation, groupBy: str(c.groupBy) || null, collapsedGroups, groupSettings, subGroupBy, subGroupSettings: cleanGrouping(c.subGroupSettings), collapsedSubGroups: keys(c.collapsedSubGroups), calculations, dateProperty: str(c.dateProperty) || null, placeProperty: str(c.placeProperty) || null, calendarShow: pick(CALENDAR_SHOWS, c.calendarShow, "month"), showWeekends: c.showWeekends !== false, showAuthor: c.showAuthor !== false, colorRules, timelineZoom, timelineTable, hidden, cardPreview, previewProperty: str(c.previewProperty) || null, fitMedia: c.fitMedia === true, cardSize, chart: cleanChart(c.chart), dashboard: cleanDashboard(c.dashboard), form: c.form ? cleanForm(c.form) : null, subItemShow: pick(SUB_ITEM_SHOWS, c.subItemShow, "nested"), subItemFilter: pick(SUB_ITEM_FILTERS, c.subItemFilter, "both") };
}

// ── Reads ────────────────────────────────────────────────────────────────────

/** `aiLocked`: for AI readers, rollups leave out linked rows locked from AI (see pages.ts). */
export function getDatabase(id: string, userId: string, opts: { aiLocked?: Set<string>; linkId?: string | null } = {}): DatabaseDto {
  const page = requireDatabase(id, userId);
  const linkId = cleanLinkId(opts.linkId);
  assignIds(page.id);
  const rows = db
    .prepare(
      `SELECT v.page_id, v.property_id, ${VALUE("v.")} FROM db_values v
       JOIN pages p ON p.id = v.page_id
       JOIN db_properties prop ON prop.id = v.property_id
       WHERE p.parent_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NULL AND prop.database_id = ?`,
    )
    .all(page.id, page.id) as { page_id: string; property_id: string; value: string }[];
  const values: DatabaseDto["values"] = {};
  for (const r of rows) (values[r.page_id] ??= {})[r.property_id] = JSON.parse(r.value) as PropertyValue;
  const properties = listProperties(page.id);
  addComputedValues(page.id, properties, values);
  addRelationValues(page.id, properties, values, userId, undefined, opts.aiLocked);
  addFormulaValues(page.id, properties, values, undefined, opts.aiLocked);
  const tasks = (db.prepare("SELECT tasks FROM databases WHERE page_id = ?").get(page.id) as { tasks: string | null })
    .tasks;
  return {
    id: page.id,
    titleName: titleName(page.id),
    properties,
    views: linkId ? linkedViews(page.id, linkId) : listViews(page.id),
    values,
    reminders: dateReminders(page.id),
    tasks: tasks ? (JSON.parse(tasks) as DatabaseDto["tasks"]) : null,
    subItems: subItemsOf(page.id),
    dependencies: dependenciesOf(page.id),
    automations: (db.prepare("SELECT COUNT(*) AS n FROM automations WHERE database_id = ? AND paused = 0").get(page.id) as { n: number }).n,
  };
}

interface PageStamps {
  id: string;
  created_at: number;
  updated_at: number;
  created_by: string | null;
  updated_by: string | null;
}

/** When a row was made or last edited, or by whom, off its page. */
function stamp(type: PropertyType, r: PageStamps): PropertyValue | undefined {
  if (isPeople(type)) {
    const id = type === "created_by" ? r.created_by : (r.updated_by ?? r.created_by);
    return id ? [id] : undefined;
  }
  return new Date(type === "created_time" ? r.created_at : r.updated_at).toISOString();
}

/**
 * Created / last edited time and by hold no stored value: they read the row
 * page's own stamps. Fill them in for every live row of a database.
 */
function addComputedValues(databaseId: string, props: Property[], values: DatabaseDto["values"]): void {
  const computed = props.filter((p) => isComputed(p.type));
  if (!computed.length) return;
  const rows = db
    .prepare("SELECT id, created_at, updated_at, created_by, updated_by FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL")
    .all(databaseId) as unknown as PageStamps[];
  for (const r of rows) {
    const row = (values[r.id] ??= {});
    for (const p of computed) {
      const value = stamp(p.type, r);
      if (value !== undefined) row[p.id] = value;
    }
  }
}

/**
 * ID: each row of a database gets the next number, once and for good.
 * A row can get here many ways (made, imported, moved in), so the ones without
 * a number get theirs when the database is next read, oldest first. Rows in
 * the Trash have theirs too, and a number is never given twice.
 */
export function assignIds(databaseId: string): void {
  const ids = db.prepare("SELECT id, counter FROM db_properties WHERE database_id = ? AND type = 'unique_id'").all(databaseId) as { id: string; counter: number }[];
  for (const { id, counter } of ids) {
    const rows = db
      .prepare("SELECT id FROM pages p WHERE parent_id = ? AND NOT EXISTS (SELECT 1 FROM db_values v WHERE v.page_id = p.id AND v.property_id = ?) ORDER BY created_at, rowid")
      .all(databaseId, id) as { id: string }[];
    if (!rows.length) continue;
    const { m } = db.prepare("SELECT MAX(CAST(value AS INTEGER)) AS m FROM db_values WHERE property_id = ?").get(id) as { m: number | null };
    let next = Math.max(counter, m ?? 0);
    const insert = db.prepare("INSERT INTO db_values (page_id, property_id, value) VALUES (?, ?, ?)");
    transaction(() => {
      for (const r of rows) insert.run(r.id, id, String(++next));
      db.prepare("UPDATE db_properties SET counter = ? WHERE id = ?").run(next, id);
      refreshRows(databaseId, rows.map((r) => r.id));
    });
  }
}

/** An import's own IDs, by row: rows keep the numbers they had, and new ones count on from the last. */
export function keepIds(databaseId: string, propertyId: string, numbers: Map<string, number>): void {
  const insert = db.prepare("INSERT OR REPLACE INTO db_values (page_id, property_id, value) VALUES (?, ?, ?)");
  const used = new Set<number>();
  for (const [rowId, n] of numbers) {
    if (!Number.isInteger(n) || n < 1 || n > 1e9 || used.has(n)) continue;
    used.add(n);
    insert.run(rowId, propertyId, String(n));
  }
  refreshRows(databaseId, numbers.keys());
  assignIds(databaseId);
}

/** The database whose IDs have this prefix, if one that isn't in the Trash does. */
const prefixOwner = (prefix: string): string | undefined =>
  (db
    .prepare(
      `SELECT d.database_id AS id FROM db_properties d JOIN pages p ON p.id = d.database_id
       WHERE d.type = 'unique_id' AND json_extract(d.config, '$.prefix') = ? AND p.deleted_at IS NULL ORDER BY p.archived_at IS NOT NULL`,
    )
    .get(prefix) as { id: string } | undefined)?.id;

/** An ID's settings: its prefix, which only one database can have, so TASK-42 is one page. */
function cleanId(databaseId: string, raw: unknown): IdConfig {
  const given = raw && typeof raw === "object" ? (raw as { prefix?: unknown }).prefix : undefined;
  const prefix = given === undefined || given === null ? "" : typeof given === "string" ? cleanPrefix(given) : null;
  if (prefix === null) throw new Error("a prefix is 2 to 10 letters, digits or hyphens, starting with a letter");
  const owner = prefix && prefixOwner(prefix);
  if (owner && owner !== databaseId) throw new Error(`the prefix ${prefix} is already used by another database`);
  return { prefix };
}

/** A copied database's IDs count on their own: TASK becomes TASK2. */
export function freePrefix(prefix: string): string {
  if (!prefix || !prefixOwner(prefix)) return prefix;
  const base = prefix.replace(/\d+$/, "");
  for (let n = 2; ; n++) {
    const next = base.slice(0, 10 - String(n).length) + n;
    if (!prefixOwner(next)) return next;
  }
}

/** Search, where an ID finds its page first: TASK-42 also reads as words that other pages have. */
export function searchWithIds(userId: string, q: string, limit = 20, opts: { withArchived?: boolean } = {}): ReturnType<typeof searchPages> {
  const found = searchPages(userId, q, limit, opts);
  const page = pageWithId(q, userId);
  if (!page || (page.archived_at !== null && !opts.withArchived)) return found;
  const hit = found.find((r) => r.id === page.id) ?? { ...page, snippet: parseId(q)!.prefix + "-" + parseId(q)!.number };
  return [hit, ...found.filter((r) => r.id !== page.id)].slice(0, limit);
}

/** The page with this ID ("TASK-42"), when this person can open it. */
export function pageWithId(text: string, userId: string): PageRow | null {
  const id = parseId(text);
  const databaseId = id && prefixOwner(id.prefix);
  if (!id || !databaseId) return null;
  assignIds(databaseId);
  const found = db
    .prepare(
      `SELECT v.page_id AS id FROM db_values v JOIN db_properties d ON d.id = v.property_id JOIN pages p ON p.id = v.page_id
       WHERE d.database_id = ? AND d.type = 'unique_id' AND CAST(v.value AS INTEGER) = ? AND p.parent_id = d.database_id AND p.deleted_at IS NULL`,
    )
    .get(databaseId, id.number) as { id: string } | undefined;
  const page = found && getPage(found.id);
  return page && canAccess(page, userId) ? page : null;
}

/** The values stored for one row, keyed by property id (no computed ones). */
export function storedRowValues(rowId: string): Record<string, PropertyValue> {
  const rows = db.prepare(`SELECT property_id, ${VALUE()} FROM db_values WHERE page_id = ?`).all(rowId) as {
    property_id: string;
    value: string;
  }[];
  return Object.fromEntries(rows.map((r) => [r.property_id, JSON.parse(r.value) as PropertyValue]));
}

/** Values of one row page, keyed by property id (empty if it isn't in a database). */
export function rowValues(rowId: string, userId: string, opts: { aiLocked?: Set<string> } = {}): Record<string, PropertyValue> {
  const parent = getPage(rowId)?.parent_id;
  if (parent) assignIds(parent);
  const values = { [rowId]: storedRowValues(rowId) };
  if (parent && isDatabase(parent)) {
    const props = listProperties(parent);
    addComputedValues(parent, props, values);
    addRelationValues(parent, props, values, userId, [rowId], opts.aiLocked);
    addFormulaValues(parent, props, values, [rowId], opts.aiLocked);
  }
  return values[rowId]!;
}

/**
 * Compute every formula of the database for its rows (or just `rowIds`), after
 * relations and rollups are in, since a formula may read them. People read as
 * their names and linked rows as their titles; relation values are already
 * trimmed to rows the reader can open, and rows locked from AI read as nothing
 * for an AI reader, as in rollups.
 */
function addFormulaValues(
  databaseId: string,
  props: Property[],
  values: DatabaseDto["values"],
  rowIds?: string[],
  aiLocked?: Set<string>,
): void {
  if (!props.some((p) => p.type === "formula")) return;
  const rows = (
    rowIds
      ? rowIds.map((id) => ({ id, title: getPage(id)?.title ?? "" }))
      : (db.prepare("SELECT id, title FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL").all(databaseId) as {
          id: string;
          title: string;
        }[])
  ).map((r) => ({ id: r.id, title: r.title, values: (values[r.id] ??= {}) as Record<string, unknown> }));
  const userName = db.prepare("SELECT name FROM users WHERE id = ?");
  const pageTitle = db.prepare("SELECT title FROM pages WHERE id = ?");
  const cache = new Map<string, string>();
  const names = (id: string): string => {
    if (aiLocked?.has(id)) return "";
    let name = cache.get(id);
    if (name === undefined) {
      name =
        (userName.get(id) as { name: string } | undefined)?.name ??
        ((pageTitle.get(id) as { title: string } | undefined)?.title || "Untitled");
      cache.set(id, name);
    }
    return name;
  };
  computeFormulas(props, rows, { titleName: titleName(databaseId), names });
  for (const r of rows) if (!Object.keys(r.values).length) delete values[r.id];
}

// ── Relations and rollups ────────────────────────────────────────────────────
// A relation stores the ids of the linked rows as an array, like a multi-select
// stores option ids. What a reader gets back is trimmed to rows they can open
// (and that aren't in the Trash or the Archive), so ids of private rows never leave the server
// and a trashed row's links simply vanish until it's restored. A two-way
// relation keeps a mirrored property on the other database in step. A rollup
// stores nothing: it's computed here from the linked rows on every read.

const CHUNK = 400;
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

/** Of these page ids, the ones that are live rows of `databaseId` that `userId` may open. */
function visibleRows(ids: Iterable<string>, databaseId: string, userId: string): Set<string> {
  const all = [...new Set(ids)];
  const out = new Set<string>();
  for (let i = 0; i < all.length; i += CHUNK) {
    const part = all.slice(i, i + CHUNK);
    const rows = db
      .prepare(
        `SELECT id FROM pages WHERE id IN (${marks(part.length)}) AND parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL
         AND (private_owner IS NULL OR private_owner = ?)`,
      )
      .all(...part, databaseId, userId) as { id: string }[];
    for (const r of rows) out.add(r.id);
  }
  return out;
}

/** What a rollup reads from the linked rows, keyed by row id. */
function rolledItems(target: Property | "title", ids: string[]): Map<string, RolledItem> {
  const out = new Map<string, RolledItem>();
  const names = db.prepare("SELECT name FROM users WHERE id = ?");
  const userName = (id: string) => (names.get(id) as { name: string } | undefined)?.name ?? "";
  if (target !== "title" && target.type === "unique_id") assignIds(databaseOf(target.id) ?? "");
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    if (target === "title") {
      const rows = db.prepare(`SELECT id, title FROM pages WHERE id IN (${marks(part.length)})`).all(...part) as {
        id: string;
        title: string;
      }[];
      for (const r of rows) out.set(r.id, { value: r.title || undefined, text: r.title || "Untitled" });
    } else if (isComputed(target.type)) {
      const rows = db
        .prepare(`SELECT id, created_at, updated_at, created_by, updated_by FROM pages WHERE id IN (${marks(part.length)})`)
        .all(...part) as unknown as PageStamps[];
      for (const r of rows) {
        const value = stamp(target.type, r);
        if (value !== undefined) out.set(r.id, { value, text: formatValue(target, value, userName) });
      }
    } else {
      const rows = db
        .prepare(`SELECT page_id, ${VALUE()} FROM db_values WHERE property_id = ? AND page_id IN (${marks(part.length)})`)
        .all(target.id, ...part) as { page_id: string; value: string }[];
      for (const r of rows) {
        const value = JSON.parse(r.value) as PropertyValue;
        out.set(r.page_id, { value, text: formatValue(target, value, userName) });
      }
    }
  }
  return out;
}

/**
 * Trim relation values to what `userId` may see, then compute every rollup of
 * the database. `rowIds` limits the work to those rows (default: every live row).
 * Rollups skip linked rows in `aiLocked`, so an AI reader can't total or list
 * values it isn't allowed to read.
 */
function addRelationValues(
  databaseId: string,
  props: Property[],
  values: DatabaseDto["values"],
  userId: string,
  rowIds?: string[],
  aiLocked?: Set<string>,
): void {
  const relations = props.filter((p) => relationConfig(p));
  const rollups = props.filter((p) => rollupConfig(p));
  if (!relations.length && !rollups.length) return;
  const rows =
    rowIds ??
    (db.prepare("SELECT id FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL").all(databaseId) as { id: string }[]).map(
      (r) => r.id,
    );
  for (const rel of relations) {
    const cfg = relationConfig(rel)!;
    const linked = rows.flatMap((id) => (values[id]?.[rel.id] as string[] | undefined) ?? []);
    const visible = visibleRows(linked, cfg.databaseId, userId);
    for (const id of rows) {
      const kept = ((values[id]?.[rel.id] as string[] | undefined) ?? []).filter((x) => visible.has(x));
      if (kept.length) values[id]![rel.id] = kept;
      else if (values[id]) delete values[id]![rel.id];
    }
  }
  for (const roll of rollups) {
    const cfg = rollupConfig(roll)!;
    const rel = props.find((p) => p.id === cfg.relationPropertyId && relationConfig(p));
    if (!rel) continue; // its relation was deleted: nothing to roll up
    const targetDb = relationConfig(rel)!.databaseId;
    const target: Property | "title" | undefined =
      cfg.targetPropertyId === "title" ? "title" : listProperties(targetDb).find((p) => p.id === cfg.targetPropertyId);
    if (!target) continue;
    const linked = rows.flatMap((id) => (values[id]?.[rel.id] as string[] | undefined) ?? []);
    const items = rolledItems(target, [...new Set(linked)]);
    for (const id of rows) {
      const ids = ((values[id]?.[rel.id] as string[] | undefined) ?? []).filter((x) => !aiLocked?.has(x));
      const result = computeRollup(
        cfg.function,
        ids.map((x) => items.get(x) ?? { value: undefined, text: "" }),
      );
      if (result !== undefined) (values[id] ??= {})[roll.id] = result;
    }
  }
}

// ── Text snapshot ────────────────────────────────────────────────────────────
// Search and AI context read `pages.props_text` next to the body text, so each
// row keeps a readable copy of its values ("Status: Done · Points: 5"), with
// option and person ids resolved to names. Every write that can change how a
// value reads (the value itself, or a property's name/type/options) refreshes it.

/** A page's title as a link chip reads it, whoever is asking (callers pass only ids they may show). */
const anyTitle = (id: string, databaseId: string): string => {
  const row = db.prepare("SELECT title, parent_id, deleted_at, archived_at FROM pages WHERE id = ?").get(id) as
    | { title: string; parent_id: string | null; deleted_at: number | null; archived_at: number | null }
    | undefined;
  return row && row.deleted_at === null && row.archived_at === null && row.parent_id === databaseId ? row.title || "Untitled" : "";
};

/** One value as a person would read it; "" when it has nothing to show. */
export function formatValue(
  prop: Property,
  value: PropertyValue,
  userName: (id: string) => string,
  pageTitle: (id: string, databaseId: string) => string = anyTitle,
): string {
  const option = (id: string) => prop.options.find((o) => o.id === id)?.name ?? "";
  switch (prop.type) {
    case "select":
    case "status":
      return option(value as string);
    case "multi_select":
      return (value as string[]).map(option).filter(Boolean).join(", ");
    case "person":
    case "created_by":
    case "last_edited_by":
      return (value as string[]).map(userName).filter(Boolean).join(", ");
    case "files":
      return filesOf(value).map((f) => f.name).join(", ");
    case "place":
      return placeLabel(value);
    case "unique_id":
      return formatId(value as number, idPrefix(prop));
    case "button":
      return "";
    case "relation":
      return (value as string[])
        .map((id) => pageTitle(id, relationConfig(prop)?.databaseId ?? ""))
        .filter(Boolean)
        .join(", ");
    case "rollup":
    case "formula":
      if (typeof value === "number" && numberFormatOf(prop)) return formatNumber(value, numberFormatOf(prop));
      return Array.isArray(value) ? value.join(", ") : value === true ? "Yes" : String(value);
    case "checkbox":
      return value === true ? "Yes" : "";
    case "number":
      return typeof value === "number" ? formatNumber(value, numberConfig(prop)?.format) : String(value);
    case "date": {
      const { start, end } = splitDate(String(value));
      return end ? `${start} → ${end}` : start;
    }
    default:
      return String(value).replace(/\s+/g, " ").trim();
  }
}

export function formatRowValues(
  props: Property[],
  values: Record<string, PropertyValue>,
  pageTitle?: (id: string, databaseId: string) => string,
): string {
  const names = db.prepare("SELECT name FROM users WHERE id = ?");
  const userName = (id: string) => (names.get(id) as { name: string } | undefined)?.name ?? "";
  return props
    // Times change with every edit and rollups with every edit of another row: the snapshot would go stale.
    .filter((p) => !isReadOnly(p.type) || p.type === "unique_id")
    .map((p) => {
      const v = values[p.id];
      const text = v === undefined ? "" : formatValue(p, v, userName, pageTitle);
      return text ? `${p.name}: ${text}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}

function refreshRowText(rowId: string, props: Property[]): void {
  // The snapshot is searched by everyone who can open the row, so a linked row's
  // title goes in only when that row is no more private than this one.
  const row = db.prepare("SELECT private_owner FROM pages WHERE id = ?").get(rowId) as { private_owner: string | null } | undefined;
  const linkedTitle = (id: string, databaseId: string): string => {
    const t = db.prepare("SELECT private_owner FROM pages WHERE id = ?").get(id) as { private_owner: string | null } | undefined;
    if (!t || (t.private_owner !== null && t.private_owner !== row?.private_owner)) return "";
    return anyTitle(id, databaseId);
  };
  db.prepare("UPDATE pages SET props_text = ? WHERE id = ?").run(
    formatRowValues(props, storedRowValues(rowId), linkedTitle),
    rowId,
  );
}

/** Refresh every row of a database (trashed ones too, so a restore reads right). */
function refreshDatabaseText(databaseId: string): void {
  const props = listProperties(databaseId);
  const rows = db.prepare("SELECT id FROM pages WHERE parent_id = ?").all(databaseId) as { id: string }[];
  for (const r of rows) refreshRowText(r.id, props);
}

// Rows written before the snapshot existed get one on first start.
for (const { id } of db
  .prepare(
    `SELECT DISTINCT d.page_id AS id FROM databases d JOIN pages r ON r.parent_id = d.page_id
     JOIN db_values v ON v.page_id = r.id WHERE r.props_text = ''`,
  )
  .all() as { id: string }[])
  refreshDatabaseText(id);

/** What a database's title column is called; "Name" until someone renames it. */
export function titleName(databaseId: string): string {
  const row = db.prepare("SELECT title_name FROM databases WHERE page_id = ?").get(databaseId) as { title_name: string | null } | undefined;
  return row?.title_name || DEFAULT_TITLE_NAME;
}
export const DEFAULT_TITLE_NAME = "Name";

// ── Writes ───────────────────────────────────────────────────────────────────

/** Rename the title column (blank goes back to "Name"). Returns the name now in use. */
export function setTitleName(databaseId: string, name: unknown): string {
  const clean = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) : "";
  const before = titleName(databaseId);
  db.prepare("UPDATE databases SET title_name = ? WHERE page_id = ?").run(clean && clean !== DEFAULT_TITLE_NAME ? clean : null, databaseId);
  const after = titleName(databaseId);
  if (after !== before) renameInFormulas(databaseId, before, after);
  return after;
}

/** Formulas name properties in prop("…"): when one is renamed, rewrite the formulas that read it. */
function renameInFormulas(databaseId: string, from: string, to: string): void {
  const rows = db.prepare("SELECT id, config FROM db_properties WHERE database_id = ? AND type = 'formula'").all(databaseId) as {
    id: string;
    config: string | null;
  }[];
  for (const r of rows) {
    const config = r.config ? (JSON.parse(r.config) as Partial<FormulaConfig>) : {};
    if (!config.expression) continue;
    const next = renameInFormula(config.expression, from, to);
    if (next !== config.expression) setConfig(r.id, { ...config, expression: next });
  }
  for (const p of listProperties(databaseId)) {
    const steps = buttonSteps(p);
    const next = renamePropertyInSteps(steps, databaseId, from, to);
    if (JSON.stringify(next) !== JSON.stringify(steps)) setConfig(p.id, { steps: next });
  }
  for (const a of db.prepare("SELECT id, steps FROM automations WHERE database_id = ?").all(databaseId) as { id: string; steps: string }[]) {
    const next = JSON.stringify(renamePropertyInSteps(cleanSteps(JSON.parse(a.steps)), databaseId, from, to));
    if (next !== a.steps) db.prepare("UPDATE automations SET steps = ? WHERE id = ?").run(next, a.id);
  }
}

/** A button's settings: its steps. A property has no place on the page, so it can't put blocks there. */
const cleanButton = (raw: unknown): ButtonConfig => ({
  steps: cleanSteps(raw && typeof raw === "object" ? (raw as { steps?: unknown }).steps : []).filter((s: Step) => s.do !== "insert_blocks"),
});

/**
 * A formula's settings from what a client or agent sent: `{ expression }`, in
 * formula language. An expression that doesn't parse or type-check
 * against the database's properties is refused with the reason. `self` is the
 * formula being edited, so it can't end up reading itself.
 */
function cleanFormula(databaseId: string, raw: unknown, self?: Property): FormulaConfig {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (c.expression !== undefined && c.expression !== null && typeof c.expression !== "string") throw new Error('a formula\'s "expression" must be text');
  const expression = typeof c.expression === "string" ? c.expression.trim() : "";
  if (expression) {
    const check = checkFormula(expression, listProperties(databaseId), { titleName: titleName(databaseId) }, self);
    if (check.error) throw new Error(`formula error: ${check.error}${check.at !== undefined ? ` (at character ${check.at + 1})` : ""}`);
  }
  return { expression, ...cleanFormat(c.format) };
}

/** The relations a database's sub-items run on (shared/dbtree.ts), or null when they're off or one of the two is gone. */
export function subItemsOf(databaseId: string): SubItems | null {
  const row = db.prepare("SELECT sub_items FROM databases WHERE page_id = ?").get(databaseId) as { sub_items: string | null } | undefined;
  if (!row?.sub_items) return null;
  const rel = db.prepare("SELECT * FROM db_properties WHERE id = ? AND database_id = ?").get(row.sub_items, databaseId) as PropertyRow | undefined;
  const child = rel && relationConfig(toProperty(rel))?.syncedPropertyId;
  return child ? { parent: row.sub_items, child } : null;
}

export const PARENT_ITEM = "Parent item";
export const SUB_ITEM = "Sub-item";
export const BLOCKED_BY = "Blocked by";
export const BLOCKING = "Blocking";

/** The two-way relation from a database to itself that sub-items or dependencies run on: the one there from before, or a new one. */
function selfRelation(databaseId: string, userId: string, name: string, syncedName: string): { id: string; fresh: boolean } {
  const twoWay = (p: Property) => p.type === "relation" && relationConfig(p)?.databaseId === databaseId && !!relationConfig(p)?.syncedPropertyId;
  const before = listProperties(databaseId).find((p) => p.name === name && twoWay(p));
  if (before) return { id: before.id, fresh: false };
  return { id: addProperty(databaseId, userId, { name, type: "relation", config: { databaseId, twoWay: true, syncedName } }).id, fresh: true };
}

function hideInViews(databaseId: string, ids: string[], where: (v: View) => boolean = () => true): void {
  for (const v of allViews(databaseId).filter(where))
    db.prepare("UPDATE db_views SET config = ? WHERE id = ?").run(JSON.stringify({ ...v.config, hidden: [...v.config.hidden, ...ids] }), v.id);
}

/**
 * "Turn on sub-items": a two-way relation from the database to itself
 * gives each row a parent. The two properties start hidden in the views there
 * are. Turning it off keeps them, and their links, as plain relations, which
 * turning it on again picks up.
 */
export function setSubItems(databaseId: string, userId: string, on: boolean): SubItems | null {
  requireDatabase(databaseId, userId);
  const save = db.prepare("UPDATE databases SET sub_items = ? WHERE page_id = ?");
  if (!on) {
    save.run(null, databaseId);
    return null;
  }
  const already = subItemsOf(databaseId);
  if (already) return already;
  return transaction(() => {
    const parent = selfRelation(databaseId, userId, PARENT_ITEM, SUB_ITEM);
    save.run(parent.id, databaseId);
    const sub = subItemsOf(databaseId)!;
    if (parent.fresh) hideInViews(databaseId, [sub.parent, sub.child]);
    else oneParentEach(sub);
    return sub;
  });
}

/** What a database's dependencies run on and how they shift dates (shared/dbdeps.ts), or null when they're off or a property is gone. */
export function dependenciesOf(databaseId: string): Dependencies | null {
  const row = db.prepare("SELECT dependencies FROM databases WHERE page_id = ?").get(databaseId) as { dependencies: string | null } | undefined;
  if (!row?.dependencies) return null;
  const saved = JSON.parse(row.dependencies) as Omit<Dependencies, "blocking">;
  const rel = db.prepare("SELECT * FROM db_properties WHERE id = ? AND database_id = ?").get(saved.blockedBy, databaseId) as PropertyRow | undefined;
  const blocking = rel && relationConfig(toProperty(rel))?.syncedPropertyId;
  return blocking ? { ...saved, blocking } : null;
}

/**
 * Dependencies: a two-way relation to the database itself says which
 * rows a row waits for, and moving a row's date can move the ones it blocks.
 * `settings` turns them on or changes how they shift; false turns them off,
 * keeping the two properties and their links as plain relations. New ones show
 * in tables, where they're filled in, and start hidden in other views.
 */
export function setDependencies(databaseId: string, userId: string, settings: Partial<DependencySettings> | boolean): Dependencies | null {
  requireDatabase(databaseId, userId);
  const save = db.prepare("UPDATE databases SET dependencies = ? WHERE page_id = ?");
  if (settings === false) {
    save.run(null, databaseId);
    return null;
  }
  const given = settings === true ? {} : settings;
  if (given.shift !== undefined && !DATE_SHIFTS.includes(given.shift)) throw new Error(`"shift" must be one of: ${DATE_SHIFTS.join(", ")}`);
  if (given.avoidWeekends !== undefined && typeof given.avoidWeekends !== "boolean") throw new Error('"avoidWeekends" must be true or false');
  return transaction(() => {
    const now = dependenciesOf(databaseId);
    const rel = now ? { id: now.blockedBy, fresh: false } : selfRelation(databaseId, userId, BLOCKED_BY, BLOCKING);
    const base = now ?? DEFAULT_DEPENDENCIES;
    save.run(JSON.stringify({ blockedBy: rel.id, shift: given.shift ?? base.shift, avoidWeekends: given.avoidWeekends ?? base.avoidWeekends }), databaseId);
    const deps = dependenciesOf(databaseId)!;
    if (rel.fresh) hideInViews(databaseId, [deps.blockedBy, deps.blocking], (v) => v.type !== "table");
    return deps;
  });
}

/** Links made while sub-items were off may give a row several parents, or itself: it keeps the first other one. */
function oneParentEach(sub: SubItems): void {
  const rows = db.prepare("SELECT page_id, value FROM db_values WHERE property_id = ?").all(sub.parent) as { page_id: string; value: string }[];
  for (const r of rows) {
    const [, ...extra] = (JSON.parse(r.value) as string[]).filter((id) => id !== r.page_id);
    for (const id of [...extra, r.page_id]) {
      removeLink(r.page_id, sub.parent, id);
      removeLink(id, sub.child, r.page_id);
    }
  }
}

/** An import that brought both of sub-item or dependency columns as plain relations: tie each pair together and turn the feature on. */
export function adoptSelfRelations(databaseId: string, userId: string): void {
  const pair = (names: [string, string]): boolean => {
    const own = (name: string) => listProperties(databaseId).find((p) => p.name === name && relationConfig(p)?.databaseId === databaseId);
    const [a, b] = names.map(own);
    if (!a || !b) return false;
    setConfig(a.id, { databaseId, syncedPropertyId: b.id });
    setConfig(b.id, { databaseId, syncedPropertyId: a.id });
    for (const { page_id } of db.prepare("SELECT page_id FROM db_values WHERE property_id = ?").all(a.id) as { page_id: string }[])
      for (const id of readLinks(page_id, a.id)) addLink(id, b.id, page_id);
    return true;
  };
  if (pair([PARENT_ITEM, SUB_ITEM])) setSubItems(databaseId, userId, true);
  if (pair([BLOCKED_BY, BLOCKING])) setDependencies(databaseId, userId, true);
}

/** Change a database's own settings: its title column's name, and whether rows can have sub-items and dependencies. */
export function updateDatabase(
  databaseId: string,
  userId: string,
  patch: { titleName?: unknown; subItems?: unknown; dependencies?: unknown },
): { titleName: string; subItems: SubItems | null; dependencies: Dependencies | null } {
  requireDatabase(databaseId, userId);
  if (patch.titleName !== undefined) setTitleName(databaseId, patch.titleName);
  if (typeof patch.subItems === "boolean") setSubItems(databaseId, userId, patch.subItems);
  if (typeof patch.dependencies === "boolean" || (patch.dependencies && typeof patch.dependencies === "object"))
    setDependencies(databaseId, userId, patch.dependencies as Partial<DependencySettings> | boolean);
  return { titleName: titleName(databaseId), subItems: subItemsOf(databaseId), dependencies: dependenciesOf(databaseId) };
}

/** A number's settings from what a client or agent sent: a known format, or none. */
function cleanNumber(raw: unknown): NumberConfig | null {
  const format = raw && typeof raw === "object" ? (raw as { format?: unknown }).format : undefined;
  if (format === undefined || format === null || format === "number") return null;
  if (!isNumberFormat(format)) throw new Error(`unknown number format "${String(format)}"`);
  return { format };
}

/** The number format set on a formula or rollup; null takes it off. */
function cleanFormat(raw: unknown): { format?: NumberFormat } {
  if (raw === undefined || raw === null) return {};
  if (!isNumberFormat(raw)) throw new Error(`unknown number format "${String(raw)}"`);
  return { format: raw };
}

const cleanDescription = (raw: unknown): string | null => (typeof raw === "string" ? raw.trim().slice(0, MAX_DESCRIPTION) || null : null);

/**
 * What a client or agent sends to make a property. A relation's `config` is
 * `{ databaseId, twoWay?, syncedName? }` and a rollup's is `{ relationPropertyId,
 * targetPropertyId, function }`; both are checked here, never trusted.
 */
export interface PropertyInput {
  name?: unknown;
  type?: unknown;
  options?: unknown;
  config?: unknown;
  description?: unknown;
}

export function insertProperty(databaseId: string, input: PropertyInput, userId?: string): Property {
  const type = PROPERTY_TYPES.includes(input.type as PropertyType) ? (input.type as PropertyType) : undefined;
  if (!type) throw new Error("unknown property type");
  if (type === "unique_id" && listProperties(databaseId).some((p) => p.type === "unique_id")) throw new Error("a database can have one ID property, and this one has it already");
  const id = randomUUID();
  const name = cleanName(input.name, "Property");
  let options = isChoice(type) ? cleanOptions(input.options, type) : [];
  if (type === "status" && !options.length) options = defaultOptions(type);
  let config: PropertyConfig | null = null;
  let relation: ReturnType<typeof relationInput> | undefined;
  if (type === "relation") {
    relation = relationInput(input.config, userId);
    config = { databaseId: relation.target.id, syncedPropertyId: null };
  } else if (type === "rollup") config = cleanRollup(databaseId, input.config, userId);
  else if (type === "formula") config = cleanFormula(databaseId, input.config);
  else if (type === "number") config = cleanNumber(input.config);
  else if (type === "unique_id") config = cleanId(databaseId, input.config);
  else if (type === "button") config = cleanButton(input.config);
  insertRow(databaseId, id, name, type, options, config, cleanDescription(input.description));
  if (relation?.twoWay) addTwin(databaseId, id, name, relation);
  assignIds(databaseId);
  return getProperty(databaseId, id);
}

function insertRow(databaseId: string, id: string, name: string, type: PropertyType, options: SelectOption[], config: PropertyConfig | null, description: string | null = null): void {
  db.prepare("INSERT INTO db_properties (id, database_id, name, type, options, position, config, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    id,
    databaseId,
    name,
    type,
    JSON.stringify(options),
    nextPos("db_properties", databaseId),
    config ? JSON.stringify(config) : null,
    description,
  );
}

const setConfig = (propertyId: string, config: PropertyConfig): void => {
  db.prepare("UPDATE db_properties SET config = ? WHERE id = ?").run(JSON.stringify(config), propertyId);
};

/** The target database of a new relation, which the user must be able to open. */
function relationInput(raw: unknown, userId: string | undefined) {
  if (!userId) throw new Error("a relation needs a signed-in user");
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const target = requireDatabase(typeof c.databaseId === "string" ? c.databaseId : "", userId);
  return { target, twoWay: c.twoWay === true, syncedName: c.syncedName };
}

/**
 * Give a relation its mirror on the target database ("Related to Projects
 * (Tasks)" by default) and link the two. Existing links are mirrored too.
 */
function addTwin(databaseId: string, propertyId: string, name: string, relation: { target: PageRow; syncedName: unknown }): string {
  const twinId = randomUUID();
  const sourceTitle = getPage(databaseId)?.title || "Untitled";
  insertRow(relation.target.id, twinId, cleanName(relation.syncedName, `Related to ${sourceTitle} (${name})`), "relation", [], {
    databaseId,
    syncedPropertyId: propertyId,
  });
  setConfig(propertyId, { databaseId: relation.target.id, syncedPropertyId: twinId });
  // Links that already exist show up on the other side.
  const links = db.prepare("SELECT page_id, value FROM db_values WHERE property_id = ?").all(propertyId) as {
    page_id: string;
    value: string;
  }[];
  const touched = new Set<string>();
  for (const l of links)
    for (const target of JSON.parse(l.value) as string[]) {
      addLink(target, twinId, l.page_id);
      touched.add(target);
    }
  refreshRows(relation.target.id, touched);
  return twinId;
}

/** The rollup settings, if they point at a real relation and a property of its database. */
function cleanRollup(databaseId: string, raw: unknown, userId: string | undefined): RollupConfig {
  if (!userId) throw new Error("a rollup needs a signed-in user");
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const relation = listProperties(databaseId).find((p) => p.id === c.relationPropertyId && p.type === "relation");
  if (!relation) throw new Error("a rollup needs a relation property of this database to roll up");
  const targetDb = relationConfig(relation)!.databaseId;
  requireDatabase(targetDb, userId);
  const targetId = typeof c.targetPropertyId === "string" ? c.targetPropertyId : "";
  const target = targetId === "title" ? "title" : listProperties(targetDb).find((p) => p.id === targetId);
  if (!target) throw new Error("the rolled-up property doesn't exist in the related database");
  const type = target === "title" ? "title" : target.type;
  if (type === "relation" || type === "rollup" || type === "formula" || type === "button") throw new Error("a rollup can't read a relation, another rollup, a formula or a button");
  const allowed = rollupFunctionsFor(type);
  if (!isRollupFunction(c.function) || !allowed.includes(c.function))
    throw new Error(`"${String(c.function)}" can't be used on ${type === "title" ? "the Name" : `a ${type} property`}. Use one of: ${allowed.join(", ")}`);
  return { relationPropertyId: relation.id, targetPropertyId: targetId, function: c.function, ...cleanFormat(c.format) };
}

/** Run `fn` as one all-or-nothing write; joins a transaction that is already open. */
export function transaction<T>(fn: () => T): T {
  if (db.isTransaction) return fn();
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

const readLinks = (rowId: string, propertyId: string): string[] => {
  const r = db.prepare("SELECT value FROM db_values WHERE page_id = ? AND property_id = ?").get(rowId, propertyId) as
    | { value: string }
    | undefined;
  return r ? (JSON.parse(r.value) as string[]) : [];
};

function writeLinks(rowId: string, propertyId: string, ids: string[]): void {
  if (ids.length)
    db.prepare(
      "INSERT INTO db_values (page_id, property_id, value) VALUES (?, ?, ?) ON CONFLICT(page_id, property_id) DO UPDATE SET value = excluded.value",
    ).run(rowId, propertyId, JSON.stringify(ids));
  else db.prepare("DELETE FROM db_values WHERE page_id = ? AND property_id = ?").run(rowId, propertyId);
}

const addLink = (rowId: string, propertyId: string, linkId: string): void => {
  const links = readLinks(rowId, propertyId);
  if (!links.includes(linkId)) writeLinks(rowId, propertyId, [...links, linkId]);
};
const removeLink = (rowId: string, propertyId: string, linkId: string): void => {
  const links = readLinks(rowId, propertyId);
  if (links.includes(linkId)) writeLinks(rowId, propertyId, links.filter((x) => x !== linkId));
};

/** Refresh the text snapshot of these rows (all in one database). */
function refreshRows(databaseId: string, rowIds: Iterable<string>): void {
  const props = listProperties(databaseId);
  for (const id of rowIds) refreshRowText(id, props);
}

const databaseOf = (propertyId: string): string | undefined =>
  (db.prepare("SELECT database_id FROM db_properties WHERE id = ?").get(propertyId) as { database_id: string } | undefined)?.database_id;

/**
 * Set a relation cell. The caller already checked every id in `requested`.
 * Links to rows this user can't open are kept as they are (they can't see or
 * remove them), and the mirrored property on the other side follows along.
 */
function setLinks(
  rowId: string,
  prop: Property,
  requested: string[] | null,
  userId: string,
  touched: Map<string, Set<string>>,
): void {
  const cfg = relationConfig(prop)!;
  const old = readLinks(rowId, prop.id);
  const hidden = old.filter((id) => {
    const r = getPage(id);
    // Links the editor didn't see: rows private to someone else, or archived (they come back on unarchive).
    return !!r && r.deleted_at === null && r.parent_id === cfg.databaseId && (!canAccess(r, userId) || r.archived_at !== null);
  });
  let next = [...new Set([...(requested ?? []), ...hidden])];
  const sub = cfg.databaseId === databaseOf(prop.id) ? subItemsOf(cfg.databaseId) : null;
  if (sub && (prop.id === sub.parent || prop.id === sub.child)) {
    // A row has one parent, and can't end up under itself.
    if (prop.id === sub.parent) next = next.slice(-1);
    const added = next.filter((id) => !old.includes(id));
    for (const id of added) {
      const [low, high] = prop.id === sub.parent ? [rowId, id] : [id, rowId];
      const seen = new Set<string>();
      for (let up: string | undefined = high; up && !seen.has(up); up = readLinks(up, sub.parent)[0]) {
        if (up === low) throw new Error("a row can't be a sub-item of itself or of its own sub-items");
        seen.add(up);
      }
      if (prop.id !== sub.child) continue;
      // Taking on a row that had another parent moves it here.
      for (const was of readLinks(id, sub.parent)) {
        removeLink(id, sub.parent, was);
        removeLink(was, sub.child, id);
        touched.set(cfg.databaseId, (touched.get(cfg.databaseId) ?? new Set<string>()).add(was));
      }
    }
  }
  const deps = cfg.databaseId === databaseOf(prop.id) ? dependenciesOf(cfg.databaseId) : null;
  if (deps && (prop.id === deps.blockedBy || prop.id === deps.blocking))
    for (const id of next.filter((x) => !old.includes(x))) {
      const [waits, blocker] = prop.id === deps.blockedBy ? [rowId, id] : [id, rowId];
      const seen = new Set([blocker]);
      for (const up of seen) {
        if (up === waits) throw new Error("a row can't end up waiting for itself");
        for (const x of readLinks(up, deps.blockedBy)) seen.add(x);
      }
    }
  writeLinks(rowId, prop.id, next);
  if (!cfg.syncedPropertyId) return;
  const rows = touched.get(cfg.databaseId) ?? new Set<string>();
  for (const id of next.filter((x) => !old.includes(x))) {
    addLink(id, cfg.syncedPropertyId, rowId);
    rows.add(id);
  }
  for (const id of old.filter((x) => !next.includes(x))) {
    removeLink(id, cfg.syncedPropertyId, rowId);
    rows.add(id);
  }
  touched.set(cfg.databaseId, rows);
}

/** What a layout can't show without: a board's columns, a calendar's or timeline's date. Makes the property when there's none to use. */
function fillLayoutNeeds(databaseId: string, type: ViewType, config: ViewConfig): void {
  config.form = type === "form" ? (config.form ?? { ...DEFAULT_FORM }) : null;
  if (type === "board") {
    // A board needs a property to make columns from: the one given, if it can group, or else a select
    // or status; make a Status column if there isn't one.
    const props = listProperties(databaseId);
    if (!props.some((p) => p.id === config.groupBy && isGroupable(p.type)))
      config.groupBy = (props.find((p) => isSingleChoice(p.type)) ?? insertProperty(databaseId, { name: "Status", type: "status" })).id;
  }
  if (type === "chart" && config.chart.kind !== "number") {
    // A chart's X axis: the property given, else a choice, else a date by month, else anything that groups.
    const props = listProperties(databaseId).filter((p) => isGroupable(p.type));
    if (!props.some((p) => p.id === config.groupBy)) {
      const x = props.find((p) => isSingleChoice(p.type)) ?? props.find((p) => isChoice(p.type)) ?? props.find((p) => p.type === "date") ?? props[0];
      config.groupBy = x?.id ?? null;
      if (x?.type === "date" && config.groupSettings.date === "relative") config.groupSettings = { ...config.groupSettings, date: "month" };
    }
  }
  const dates = () => listProperties(databaseId).filter((p) => p.type === "date");
  if ((type === "calendar" || type === "timeline") && !dates().some((p) => p.id === config.dateProperty)) {
    // A calendar or timeline needs a date to place rows by; make a Date column if there isn't one.
    const date = dates()[0] ?? insertProperty(databaseId, { name: "Date", type: "date" });
    config.dateProperty = date.id;
  }
  const places = () => listProperties(databaseId).filter((p) => p.type === "place");
  if (type === "map" && !places().some((p) => p.id === config.placeProperty))
    config.placeProperty = (places()[0] ?? insertProperty(databaseId, { name: "Place", type: "place" })).id;
}

/**
 * A dashboard's layout with widgets of its own: each linked view it shows is
 * copied, so a copied dashboard doesn't change with the original. `ids` maps
 * what else was copied with it (databases, properties, rows) to the copies.
 */
function copyWidgets(layout: DashboardLayout, ids: Map<string, string>): DashboardLayout {
  const views = db.prepare("SELECT * FROM db_views WHERE link_id = ? ORDER BY position, rowid");
  const insert = db.prepare("INSERT INTO db_views (id, database_id, name, type, config, position, link_id) VALUES (?, ?, ?, ?, ?, ?, ?)");
  return {
    rows: layout.rows.map((r) => ({
      ...r,
      widgets: r.widgets.map((w) => {
        const databaseId = ids.get(w.databaseId) ?? w.databaseId;
        const linkId = randomUUID();
        for (const v of isDatabase(databaseId) ? (views.all(w.linkId) as unknown as ViewRow[]) : [])
          insert.run(randomUUID(), databaseId, v.name, v.type, JSON.stringify(swapIds(JSON.parse(v.config) as unknown, ids)), v.position, linkId);
        return { ...w, id: randomUUID(), databaseId, linkId };
      }),
    })),
  };
}

/** Give a copied database's dashboards widgets of their own, once every database copied with it is there. */
export function copyDashboards(databaseId: string, ids: Map<string, string>): void {
  for (const v of listViews(databaseId))
    if (v.config.dashboard.rows.length)
      db.prepare("UPDATE db_views SET config = ? WHERE id = ?").run(JSON.stringify({ ...v.config, dashboard: copyWidgets(v.config.dashboard, ids) }), v.id);
}

/** A form as a copy of it starts: on the web only once someone says so again. */
const unpublished = (form: FormSettings | null): FormSettings | null => form && { ...form, access: form.access === "web" ? "workspace" : form.access };

/** Add a view. A dashboard's widgets are copied for it (`ids`: see copyWidgets). */
export function insertView(
  databaseId: string,
  input: { name?: unknown; type?: unknown; config?: unknown; linkId?: unknown },
  ids: Map<string, string> = new Map(),
): View {
  const type = VIEW_TYPES.includes(input.type as ViewType) ? (input.type as ViewType) : undefined;
  if (!type) throw new Error("unknown view type");
  const linkId = cleanLinkId(input.linkId);
  const config = cleanConfig(input.config);
  config.dashboard = type === "dashboard" ? copyWidgets(config.dashboard, ids) : { rows: [] };
  config.form = unpublished(config.form);
  fillLayoutNeeds(databaseId, type, config);
  const id = randomUUID();
  db.prepare("INSERT INTO db_views (id, database_id, name, type, config, position, link_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    databaseId,
    cleanName(input.name, { table: "Table", board: "Board", calendar: "Calendar", timeline: "Timeline", gallery: "Gallery", list: "List", feed: "Feed", map: "Map", chart: "Chart", dashboard: "Dashboard", form: "Form" }[type]),
    type,
    JSON.stringify(config),
    nextPos("db_views", databaseId),
    linkId,
  );
  return listViews(databaseId, linkId).find((v) => v.id === id)!;
}

/**
 * The views of a linked view of a database. One that has none yet (a block
 * copied from elsewhere, or whose views were lost) starts with a copy of the
 * database's first view, as a new linked view does.
 */
function linkedViews(databaseId: string, linkId: string): View[] {
  const views = listViews(databaseId, linkId);
  if (views.length) return views;
  const first = firstView(databaseId);
  insertView(databaseId, { name: first?.name, type: first?.type ?? "table", config: first?.config, linkId });
  return listViews(databaseId, linkId);
}

/**
 * "Linked view of database": a new link id and its first view, for a
 * block in another page that shows this database's rows. `input` is that view
 * (a type, name and config); left out, it copies the database's first view.
 * `copyOf` is another linked view to copy instead, with all its views (a
 * duplicate of its block).
 */
export function createLink(
  databaseId: string,
  userId: string,
  input: { name?: unknown; type?: unknown; config?: unknown; copyOf?: unknown } = {},
): { linkId: string; view: View } {
  requireDatabase(databaseId, userId);
  const linkId = randomUUID();
  const copyOf = cleanLinkId(input.copyOf);
  const copied = copyOf ? listViews(databaseId, copyOf) : [];
  if (copied.length) {
    const views = copied.map((v) => insertView(databaseId, { name: v.name, type: v.type, config: v.config, linkId }));
    for (const v of views) viewChange(databaseId, userId, v.id, null, v);
    return { linkId, view: views[0]! };
  }
  const first = firstView(databaseId);
  const view = insertView(
    databaseId,
    input.type === undefined
      ? { name: input.name ?? first?.name, type: first?.type ?? "table", config: input.config ?? first?.config, linkId }
      : { ...input, linkId },
  );
  viewChange(databaseId, userId, view.id, null, view);
  return { linkId, view };
}

/**
 * Create a new page that is a database, with default Tags column and a
 * Table view — or, with `tasks`, a task database (Status · Assignee · Due, a
 * table and a board by status) that feeds My Tasks.
 */
export function createDatabase(input: {
  userId: string;
  parentId?: string | null;
  title?: string;
  icon?: string | null;
  private?: boolean;
  tasks?: boolean;
  /** Start as a form (/form): two questions, who answered, and a table of the responses. */
  form?: boolean;
}): PageRow {
  const page = createPage({ ...input, title: input.title ?? (input.form ? "New form" : "") });
  db.prepare("INSERT INTO databases (page_id, created_at) VALUES (?, ?)").run(page.id, Date.now());
  if (input.tasks) {
    const status = insertProperty(page.id, { name: "Status", type: "select", options: TASK_STATUSES });
    const assignee = insertProperty(page.id, { name: "Assignee", type: "person" });
    const due = insertProperty(page.id, { name: "Due", type: "date" });
    db.prepare("UPDATE databases SET tasks = ? WHERE page_id = ?").run(
      JSON.stringify({ status: status.id, assignee: assignee.id, due: due.id }),
      page.id,
    );
    insertView(page.id, { name: "All tasks", type: "table" });
    insertView(page.id, { name: "Board", type: "board", config: { groupBy: status.id } });
  } else if (input.form) {
    setTitleName(page.id, "Question 1");
    insertProperty(page.id, { name: "Respondent", type: "created_by" });
    const second = insertProperty(page.id, { name: "Question 2", type: "multi_select", options: ["Option 1", "Option 2", "Option 3"] });
    insertView(page.id, { name: "Form builder", type: "form", config: { form: { ...DEFAULT_FORM, notify: [input.userId], questions: [newQuestion(TITLE_QUESTION), newQuestion(second.id, { max: 1 })] } } });
    insertView(page.id, { name: "Responses", type: "table" });
  } else {
    insertProperty(page.id, { name: "Tags", type: "multi_select" });
    insertView(page.id, { name: "Table", type: "table" });
  }
  return getPage(page.id)!;
}

/** A database page with no columns or views yet, for an importer that brings its own. */
export function createBareDatabase(input: Parameters<typeof createPage>[0]): PageRow {
  const page = createPage(input);
  db.prepare("INSERT INTO databases (page_id, created_at) VALUES (?, ?)").run(page.id, Date.now());
  return getPage(page.id)!;
}

export const TASK_STATUSES = ["Not started", "In progress", "Done"];

/**
 * Copy a database's schema and views (not its rows) onto another page. `copied`
 * maps the pages and columns being copied together (duplicate.ts) to their new
 * ids: a relation between two of them joins the copies.
 */
export function copyDatabaseSchema(fromId: string, toId: string, copied?: Map<string, string>): void {
  if (!isDatabase(fromId) || isDatabase(toId)) return;
  db.prepare("INSERT INTO databases (page_id, created_at) VALUES (?, ?)").run(toId, Date.now());
  const ids = new Map(listProperties(fromId).map((p) => [p.id, copied?.get(p.id) ?? (randomUUID() as string)]));
  const pageOf = new Map([...(copied ?? []), [fromId, toId]]);
  const propOf = new Map([...(copied ?? []), ...ids]);
  for (const p of listProperties(fromId)) {
    const id = ids.get(p.id)!;
    // A copied relation is one-way (the original's mirror stays with the original), unless both ends are here
    // (sub-items, or two databases copied together); a rollup follows its copied relation.
    const rel = relationConfig(p);
    const roll = rollupConfig(p);
    const config: PropertyConfig | null = rel
      ? pageOf.has(rel.databaseId) && (copied || (rel.syncedPropertyId && ids.has(rel.syncedPropertyId)))
        ? { databaseId: pageOf.get(rel.databaseId)!, syncedPropertyId: propOf.get(rel.syncedPropertyId ?? "") ?? null }
        : { ...rel, syncedPropertyId: null }
      : roll
        ? {
            ...roll,
            relationPropertyId: ids.get(roll.relationPropertyId) ?? roll.relationPropertyId,
            targetPropertyId: propOf.get(roll.targetPropertyId) ?? roll.targetPropertyId,
          }
        : p.type === "formula"
          ? storedFormula(p)
          : p.type === "unique_id"
            ? { prefix: freePrefix(idPrefix(p)) }
            : p.type === "button"
              ? { steps: swapIds(buttonSteps(p), new Map([...pageOf, ...propOf])) }
              : numberConfig(p);
    db.prepare("INSERT INTO db_properties (id, database_id, name, type, options, position, config, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
      id,
      toId,
      p.name,
      p.type,
      JSON.stringify(p.options),
      p.position,
      config ? JSON.stringify(config) : null,
      p.description ?? null,
    );
  }
  const remap = (pid: string) => (pid === "title" ? pid : (ids.get(pid) ?? pid));
  const tasks = db.prepare("SELECT tasks, title_name FROM databases WHERE page_id = ?").get(fromId) as {
    tasks: string | null;
    title_name: string | null;
  };
  if (tasks.title_name) db.prepare("UPDATE databases SET title_name = ? WHERE page_id = ?").run(tasks.title_name, toId);
  const sub = subItemsOf(fromId);
  if (sub) db.prepare("UPDATE databases SET sub_items = ? WHERE page_id = ?").run(ids.get(sub.parent)!, toId);
  const deps = dependenciesOf(fromId);
  if (deps)
    db.prepare("UPDATE databases SET dependencies = ? WHERE page_id = ?").run(
      JSON.stringify({ blockedBy: ids.get(deps.blockedBy)!, shift: deps.shift, avoidWeekends: deps.avoidWeekends }),
      toId,
    );
  if (tasks.tasks) {
    const t = JSON.parse(tasks.tasks) as Record<string, string>;
    const copy = Object.fromEntries(Object.entries(t).map(([k, pid]) => [k, remap(pid)]));
    db.prepare("UPDATE databases SET tasks = ? WHERE page_id = ?").run(JSON.stringify(copy), toId);
  }
  for (const v of listViews(fromId)) {
    // With its rows along, a view stays exactly as it was: folded groups, their order, filters on related rows.
    const config: ViewConfig = copied ? { ...swapIds(v.config, copied), form: unpublished(swapIds(v.config.form, copied)) } : {
      ...v.config,
      form: unpublished(swapIds(v.config.form, ids)),
      sorts: v.config.sorts.map((s) => ({ ...s, propertyId: remap(s.propertyId) })),
      filters: v.config.filters.map((f) => ({ ...f, propertyId: remap(f.propertyId) })),
      colorRules: v.config.colorRules.map((r) => ({ ...r, propertyId: remap(r.propertyId) })),
      advancedFilter: mapFilterGroup(v.config.advancedFilter, (f) => ({ ...f, propertyId: remap(f.propertyId) })),
      wrap: Object.fromEntries(Object.entries(v.config.wrap).map(([k, w]) => [remap(k), w])),
      freeze: v.config.freeze && remap(v.config.freeze),
      columnCalculation: v.config.columnCalculation && { ...v.config.columnCalculation, propertyId: remap(v.config.columnCalculation.propertyId) },
      groupBy: v.config.groupBy ? remap(v.config.groupBy) : null,
      collapsedGroups: [],
      groupSettings: { ...v.config.groupSettings, hidden: [], order: [] },
      subGroupBy: v.config.subGroupBy && remap(v.config.subGroupBy),
      subGroupSettings: { ...v.config.subGroupSettings, hidden: [], order: [] },
      collapsedSubGroups: [],
      calculations: Object.fromEntries(Object.entries(v.config.calculations).map(([k, fn]) => [remap(k), fn])),
      widths: Object.fromEntries(Object.entries(v.config.widths).map(([k, w]) => [remap(k), w])),
      dateProperty: v.config.dateProperty ? remap(v.config.dateProperty) : null,
      placeProperty: v.config.placeProperty ? remap(v.config.placeProperty) : null,
      hidden: v.config.hidden.map(remap),
      previewProperty: v.config.previewProperty && remap(v.config.previewProperty),
      chart: {
        ...v.config.chart,
        y: v.config.chart.y && { ...v.config.chart.y, propertyId: remap(v.config.chart.y.propertyId) },
        splitBy: v.config.chart.splitBy && remap(v.config.chart.splitBy),
      },
    };
    db.prepare("INSERT INTO db_views (id, database_id, name, type, config, position) VALUES (?, ?, ?, ?, ?, ?)").run(
      randomUUID(),
      toId,
      v.name,
      v.type,
      JSON.stringify(config),
      v.position,
    );
  }
  // Copied along with other databases, they wait until those are there (duplicate.ts).
  if (!copied) copyDashboards(toId, new Map([...ids, [fromId, toId]]));
}

/** A copy of `value` with every id in `ids`, as a value or a key, replaced. */
function swapIds<T>(value: T, ids: Map<string, string>): T {
  if (typeof value === "string") return (ids.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => swapIds(v, ids)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [ids.get(k) ?? k, swapIds(v as unknown, ids)])) as T;
  return value;
}

/** A row's files as its own: one that's on another page this person can open is copied to it, since files go with their page. */
function ownFiles(value: string[], rowId: string, userId: string): string[] {
  const owner = db.prepare("SELECT page_id FROM files WHERE id = ?");
  return value.map((text) => {
    const [url = ""] = text.split(" ", 1);
    if (!isOwnFile(url)) return text;
    const id = url.slice(url.lastIndexOf("/") + 1).toLowerCase();
    // One that isn't here yet was added offline and is on its way.
    const from = (owner.get(id) as { page_id: string } | undefined)?.page_id;
    if (!from || from === rowId || !canAccess(getPage(from), userId)) return text;
    const copy = randomUUID();
    return copyFile(id, copy, from, rowId) ? `/api/files/${copy}${text.slice(url.length)}` : text;
  });
}

/** Give the copied rows of a database (duplicate.ts) the values of the originals. Relations point at copied rows where there are any. */
export function copyRowValues(fromId: string, copied: Map<string, string>, userId: string): void {
  const toId = copied.get(fromId)!;
  const props = listProperties(fromId);
  const relations = new Map(props.map((p) => [p.id, relationConfig(p)]));
  const files = new Set(props.filter((p) => p.type === "files").map((p) => p.id));
  const rows = db.prepare("SELECT id FROM pages WHERE parent_id = ?").all(fromId) as { id: string }[];
  const read = db.prepare("SELECT property_id, value, end_value FROM db_values WHERE page_id = ?");
  const insert = db.prepare(UPSERT);
  const links = (ids: string[], databaseId: string) =>
    ids.flatMap((id) => {
      const twin = copied.get(id);
      if (twin) return [twin];
      const page = getPage(id);
      return !copied.has(databaseId) && canAccess(page, userId) && page.deleted_at === null ? [id] : [];
    });
  for (const { id } of rows) {
    const to = copied.get(id);
    if (!to) continue;
    for (const v of read.all(id) as { property_id: string; value: string; end_value: string | null }[]) {
      const prop = copied.get(v.property_id);
      if (!prop) continue;
      const rel = relations.get(v.property_id);
      if (files.has(v.property_id)) insert.run(to, prop, JSON.stringify(ownFiles(JSON.parse(v.value) as string[], to, userId)), null);
      else if (!rel) insert.run(to, prop, v.value, v.end_value);
      else writeLinks(to, prop, links(JSON.parse(v.value) as string[], rel.databaseId));
    }
    copyDateReminders(id, to, copied, userId);
  }
  refreshDatabaseText(toId);
}

/**
 * What a duplicated row takes along (its page is copied by duplicate.ts): its
 * values, and copies of its sub-items under it (`copyPage` makes them).
 */
export function copyRowData(fromId: string, toId: string, userId: string, copyPage: (row: PageRow) => PageRow): void {
  const databaseId = getPage(fromId)?.parent_id;
  if (!databaseId || !isDatabase(databaseId) || getPage(toId)?.parent_id !== databaseId) return;
  const sub = subItemsOf(databaseId);
  // Its sub-items stay with the original: the copy gets copies.
  const props = listProperties(databaseId);
  const given = new Set(props.filter((p) => isReadOnly(p.type)).map((p) => p.id)); // the copy gets an ID of its own
  const values = (id: string) => Object.fromEntries(Object.entries(storedRowValues(id)).filter(([pid]) => pid !== sub?.child && !given.has(pid)));
  const open = (ids: string[]) => ids.filter((id) => canAccess(getPage(id), userId) && getPage(id)!.deleted_at === null);
  const relations = props.filter((p) => p.type === "relation");
  const done = new Set<string>();
  const copy = (from: string, to: string) => {
    done.add(from).add(to);
    const own = values(from);
    for (const p of relations) if (Array.isArray(own[p.id])) own[p.id] = open(own[p.id] as string[]);
    setRowValues(to, userId, own, { activity: false, stored: true });
    for (const child of sub ? open(readLinks(from, sub.child)) : []) {
      if (done.has(child)) continue;
      const twin = copyPage(getPage(child)!);
      copy(child, twin.id);
      setRowValues(twin.id, userId, { [sub!.parent]: [to] }, { activity: false });
    }
  };
  copy(fromId, toId);
}

// ── Page history for columns, views and row values ───────────────────────────
// What people (and agents acting as them) change here goes in the Inbox's All
// updates (activity.ts), with what it was before, so Restore can put it back.

/** A column's values, by row id: what a retype or delete would lose. */
function columnValues(propertyId: string): Record<string, PropertyValue> {
  const rows = db.prepare(`SELECT page_id, ${VALUE()} FROM db_values WHERE property_id = ?`).all(propertyId) as {
    page_id: string;
    value: string;
  }[];
  return Object.fromEntries(rows.map((r) => [r.page_id, JSON.parse(r.value) as PropertyValue]));
}

/** A value as people read it, for the history. */
function valueText(prop: Property, value: PropertyValue | undefined): string {
  if (value === undefined || value === null) return "";
  const names = db.prepare("SELECT name FROM users WHERE id = ?");
  return formatValue(prop, value, (id) => (names.get(id) as { name: string } | undefined)?.name ?? "");
}

const columnChange = (databaseId: string, userId: string, change: DataChange & { id: string }) => {
  const { id, ...rest } = change;
  recordData(databaseId, userId, "column", { [id]: rest });
};
const viewChange = (databaseId: string, userId: string, id: string, before: View | null, after: View | null) =>
  recordData(databaseId, userId, "view", { [id]: { label: (after ?? before)!.name, before, after } });

export function addProperty(databaseId: string, userId: string, input: PropertyInput): Property {
  requireDatabase(databaseId, userId);
  const prop = transaction(() => insertProperty(databaseId, input, userId));
  columnChange(databaseId, userId, { id: prop.id, label: prop.name, before: null, after: prop });
  return prop;
}

/**
 * "Duplicate property": the same column again, right after the
 * original, with its settings and every row's value. A two-way relation's copy
 * is one-way: the matching property on the other side stays with the original.
 */
export function duplicateProperty(databaseId: string, propertyId: string, userId: string, name?: unknown): Property {
  requireDatabase(databaseId, userId);
  const from = getProperty(databaseId, propertyId);
  if (from.type === "unique_id") throw new Error("a database can have one ID property, so it can't be duplicated");
  const all = listProperties(databaseId);
  const base = from.name.replace(/ \(\d+\)$/, "");
  let n = 1;
  while (all.some((p) => p.name === `${base} (${n})`)) n++;
  const next = all[all.findIndex((p) => p.id === propertyId) + 1];
  const id = randomUUID();
  const copy = transaction(() => {
    const rel = relationConfig(from);
    const config = rel ? { databaseId: rel.databaseId, syncedPropertyId: null } : from.type === "formula" ? storedFormula(from) : from.config;
    insertRow(databaseId, id, cleanName(name, `${base} (${n})`), from.type, from.options, config, from.description);
    db.prepare("UPDATE db_properties SET position = ? WHERE id = ?").run(next ? (from.position + next.position) / 2 : from.position + 1, id);
    db.prepare("INSERT INTO db_values (page_id, property_id, value, end_value) SELECT page_id, ?, value, end_value FROM db_values WHERE property_id = ?").run(id, propertyId);
    refreshDatabaseText(databaseId);
    return getProperty(databaseId, id);
  });
  columnChange(databaseId, userId, { id, label: copy.name, before: null, after: copy });
  return copy;
}

export function updateProperty(
  databaseId: string,
  propertyId: string,
  userId: string,
  patch: PropertyInput & { position?: unknown },
): Property {
  requireDatabase(databaseId, userId);
  const before = getProperty(databaseId, propertyId);
  // A new type or fewer options rewrite the column's values: keep them to put back.
  const rewrites = (patch.type !== undefined && patch.type !== before.type) || patch.options !== undefined;
  const saved = rewrites ? { values: columnValues(propertyId) } : undefined;
  const after = transaction(() => changeProperty(databaseId, before, userId, patch));
  columnChange(databaseId, userId, { id: propertyId, label: after.name, before, after, saved });
  return after;
}

/** A formula's settings after an edit: a new expression is checked, a number format alone keeps the one there. */
function formulaPatch(databaseId: string, before: Property, patch: unknown): FormulaConfig {
  const stored = storedFormula(before);
  if (!patch || typeof patch !== "object") return stored;
  if ((patch as FormulaConfig).expression === undefined && before.type === "formula") return { expression: stored.expression, ...cleanFormat((patch as FormulaConfig).format) };
  return cleanFormula(databaseId, { ...stored, ...patch }, { ...before, type: "formula" });
}

function changeProperty(databaseId: string, before: Property, userId: string, patch: PropertyInput & { position?: unknown }): Property {
  const propertyId = before.id;
  const type =
    patch.type === undefined
      ? before.type
      : PROPERTY_TYPES.includes(patch.type as PropertyType)
        ? (patch.type as PropertyType)
        : undefined;
  if (!type) throw new Error("unknown property type");
  if (type !== before.type && (isFixedType(type) || isFixedType(before.type)))
    throw new Error("relation, rollup and ID properties can't be converted to or from another type. Add a new property and delete this one.");
  const choice = isChoice(type);
  // Converting to a select keeps the old options, or derives them from text values.
  let options = !choice ? [] : patch.options !== undefined ? cleanOptions(patch.options, type) : cleanOptions(before.options, type);
  if (choice && patch.options === undefined && isTextLike(before.type)) {
    const texts = (
      db.prepare("SELECT value FROM db_values WHERE property_id = ?").all(propertyId) as { value: string }[]
    ).flatMap((r) => String(JSON.parse(r.value)).split(","));
    options = cleanOptions([...before.options, ...texts], type);
  }
  if (type === "status" && !options.length) options = defaultOptions(type);
  const position = typeof patch.position === "number" && Number.isFinite(patch.position) ? patch.position : before.position;
  let config = before.config;
  if (type === "rollup" && patch.config !== undefined)
    config = cleanRollup(databaseId, { ...rollupConfig(before), ...(patch.config as object) }, userId);
  // A number keeps its format across edits, a formula its expression; any other plain type has no settings.
  if (type === "number") config = patch.config !== undefined ? cleanNumber(patch.config) : numberConfig(before);
  else if (type === "formula")
    config = formulaPatch(databaseId, before, patch.config);
  else if (type === "unique_id") config = patch.config !== undefined ? cleanId(databaseId, patch.config) : before.config;
  else if (type === "button") config = patch.config !== undefined ? cleanButton(patch.config) : { steps: buttonSteps(before) };
  else if (type !== "relation" && type !== "rollup") config = null;
  db.prepare("UPDATE db_properties SET name = ?, type = ?, options = ?, position = ?, config = ?, description = ? WHERE id = ?").run(
    patch.name !== undefined ? cleanName(patch.name, before.name) : before.name,
    type,
    JSON.stringify(options),
    position,
    config ? JSON.stringify(config) : null,
    patch.description !== undefined ? cleanDescription(patch.description) : (before.description ?? null),
    propertyId,
  );
  if (type === "relation" && patch.config !== undefined) patchRelation(databaseId, getProperty(databaseId, propertyId), patch.config, userId);
  const after = getProperty(databaseId, propertyId);
  if (after.name !== before.name) renameInFormulas(databaseId, before.name, after.name);

  // Re-validate stored values against the new definition: convert across a
  // type change, and drop options that were removed.
  if (before.type !== after.type || (choice && patch.options !== undefined)) {
    const rows = db.prepare(`SELECT page_id, ${VALUE()} FROM db_values WHERE property_id = ?`).all(propertyId) as {
      page_id: string;
      value: string;
    }[];
    const update = db.prepare("UPDATE db_values SET value = ?, end_value = ? WHERE page_id = ? AND property_id = ?");
    const remove = db.prepare("DELETE FROM db_values WHERE page_id = ? AND property_id = ?");
    for (const r of rows) {
      const old = JSON.parse(r.value) as PropertyValue;
      let next: PropertyValue | null;
      if (before.type !== after.type) next = convertValue(before, after, old);
      else if (Array.isArray(old)) next = old.filter((id) => after.options.some((o) => o.id === id));
      else next = after.options.some((o) => o.id === old) ? old : null;
      if (Array.isArray(next) && !next.length) next = null;
      if (next === null) remove.run(r.page_id, propertyId);
      else update.run(...valueColumns(after, next), r.page_id, propertyId);
    }
  }
  refreshDatabaseText(databaseId); // names, options and order all show in the text
  return after;
}

/**
 * Change a relation's settings: turn the mirrored property on the other
 * database on or off. Its target database is fixed once made.
 */
function patchRelation(databaseId: string, prop: Property, raw: unknown, userId: string): void {
  const cfg = relationConfig(prop)!;
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (c.databaseId !== undefined && c.databaseId !== cfg.databaseId)
    throw new Error("a relation's database can't be changed. Add a new relation property instead.");
  if (c.twoWay === true && !cfg.syncedPropertyId) {
    const relation = { ...relationInput({ databaseId: cfg.databaseId }, userId), syncedName: c.syncedName };
    addTwin(databaseId, prop.id, prop.name, relation);
    refreshDatabaseText(databaseId);
  } else if (c.twoWay === false && cfg.syncedPropertyId) {
    // Both sides stay as one-way relations with the links they have.
    const twin = db.prepare("SELECT config FROM db_properties WHERE id = ?").get(cfg.syncedPropertyId) as { config: string | null } | undefined;
    if (twin?.config) setConfig(cfg.syncedPropertyId, { ...(JSON.parse(twin.config) as RelationConfig), syncedPropertyId: null });
    setConfig(prop.id, { ...cfg, syncedPropertyId: null });
  }
}

export function deleteProperty(databaseId: string, propertyId: string, userId: string): void {
  requireDatabase(databaseId, userId);
  const prop = getProperty(databaseId, propertyId);
  // Its values and the views that use it are about to change: keep them for Restore.
  const saved = {
    values: columnValues(propertyId),
    views: Object.fromEntries(allViews(databaseId).map((v) => [v.id, v.config])),
  };
  columnChange(databaseId, userId, { id: propertyId, label: prop.name, before: prop, after: null, saved });
  const before = listProperties(databaseId).filter((p) => p.position < prop.position).pop();
  const synced = relationConfig(prop)?.syncedPropertyId;
  if (synced) {
    // The mirror outlives it as a one-way relation, keeping its links.
    const twin = db.prepare("SELECT config FROM db_properties WHERE id = ?").get(synced) as { config: string | null } | undefined;
    if (twin?.config) setConfig(synced, { ...(JSON.parse(twin.config) as RelationConfig), syncedPropertyId: null });
  }
  db.prepare("DELETE FROM db_properties WHERE id = ?").run(propertyId); // cascades to values
  // Views that sorted, filtered or grouped by it forget it, linked views' too.
  for (const v of allViews(databaseId)) {
    const config = { ...v.config };
    config.sorts = config.sorts.filter((s) => s.propertyId !== propertyId);
    config.filters = config.filters.filter((f) => f.propertyId !== propertyId);
    config.colorRules = config.colorRules.filter((r) => r.propertyId !== propertyId);
    config.advancedFilter = mapFilterGroup(config.advancedFilter, (f) => (f.propertyId === propertyId ? null : f));
    config.wrap = Object.fromEntries(Object.entries(config.wrap).filter(([k]) => k !== propertyId));
    // The columns before it stay frozen.
    if (config.freeze === propertyId) config.freeze = before?.id ?? "title";
    if (config.columnCalculation?.propertyId === propertyId) config.columnCalculation = null;
    if (config.chart.y?.propertyId === propertyId) config.chart = { ...config.chart, y: null };
    if (config.chart.splitBy === propertyId) config.chart = { ...config.chart, splitBy: null };
    config.hidden = config.hidden.filter((h) => h !== propertyId);
    if (config.groupBy === propertyId) Object.assign(config, { groupBy: null, collapsedGroups: [], groupSettings: { ...config.groupSettings, hidden: [], order: [] } });
    if (config.subGroupBy === propertyId) Object.assign(config, { subGroupBy: null, collapsedSubGroups: [], subGroupSettings: { ...config.subGroupSettings, hidden: [], order: [] } });
    config.calculations = Object.fromEntries(Object.entries(config.calculations).filter(([k]) => k !== propertyId));
    if (config.dateProperty === propertyId) config.dateProperty = null;
    if (config.placeProperty === propertyId) config.placeProperty = null;
    if (config.previewProperty === propertyId) Object.assign(config, { previewProperty: null, cardPreview: config.cardPreview === "property" ? "cover" : config.cardPreview });
    db.prepare("UPDATE db_views SET config = ? WHERE id = ?").run(JSON.stringify(config), v.id);
  }
  refreshDatabaseText(databaseId);
}

/**
 * Set some property values on a row. `null` clears a value. `activity: false`
 * leaves it out of the page history (a new row's first values, an import);
 * `stored` takes values as they were stored before (Restore), unchecked,
 * since an option or person they name may be gone now. A date that moves takes
 * the rows it blocks along, as the database's dependencies say; those other
 * than `locked` ones, and `onShift` hears of each.
 */
export function setRowValues(
  rowId: string,
  userId: string,
  values: Record<string, unknown>,
  opts: { activity?: boolean; stored?: boolean; shift?: boolean; locked?: Set<string>; onShift?: (rowId: string, prop: Property, value: string) => void } = {},
): Record<string, PropertyValue> {
  const row = getPage(rowId);
  if (!canAccess(row, userId) || !row.parent_id || !isDatabase(row.parent_id)) throw new Error("row not found");
  const props = new Map(listProperties(row.parent_id).map((p) => [p.id, p]));
  // Validate everything first so a bad value doesn't leave a half-applied write.
  const writes = Object.entries(values ?? {}).map(([pid, raw]) => {
    const prop = props.get(pid);
    if (!prop) throw new Error("property not found");
    if (opts.stored && prop.type !== "relation") {
      if (isReadOnly(prop.type)) throw new Error(`"${prop.name}" is filled in automatically and can't be edited`);
      return [prop, (raw ?? null) as PropertyValue | null] as const;
    }
    return [prop, normalizeValue(prop, raw, userId)] as const;
  });
  const before = storedRowValues(rowId);
  const upsert = db.prepare(UPSERT);
  const remove = db.prepare("DELETE FROM db_values WHERE page_id = ? AND property_id = ?");
  const touched = new Map<string, Set<string>>(); // rows on the other side of two-way relations
  transaction(() => {
    for (const [prop, value] of writes) {
      if (prop.type === "relation") setLinks(rowId, prop, value as string[] | null, userId, touched);
      else if (value === null) remove.run(rowId, prop.id);
      else if (prop.type === "files") upsert.run(rowId, prop.id, JSON.stringify(ownFiles(value as string[], rowId, userId)), null);
      else upsert.run(rowId, prop.id, ...valueColumns(prop, value));
    }
    db.prepare("UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?").run(Date.now(), userId, rowId);
  });
  for (const [prop, value] of writes) if (prop.type === "date") moveDateReminder(rowId, prop.id, typeof value === "string" ? value : null);
  refreshRowText(rowId, [...props.values()]);
  for (const [databaseId, ids] of touched) refreshRows(databaseId, ids);
  if (opts.activity !== false) {
    const after = storedRowValues(rowId);
    const changes: DataChanges = {};
    for (const [prop] of writes)
      changes[prop.id] = {
        label: prop.name,
        before: before[prop.id] ?? null,
        after: after[prop.id] ?? null,
        beforeText: valueText(prop, before[prop.id]),
        afterText: valueText(prop, after[prop.id]),
      };
    recordData(rowId, userId, "values", changes);
    const edited = writes.filter(([p]) => JSON.stringify(before[p.id] ?? null) !== JSON.stringify(after[p.id] ?? null));
    if (edited.length && !opts.stored) rowEvent({ databaseId: row.parent_id, rowId, userId, before: Object.fromEntries(edited.map(([p]) => [p.id, before[p.id] ?? null])) });
  }
  const deps = opts.shift === false || opts.stored || opts.activity === false ? null : dependenciesOf(row.parent_id);
  for (const [prop] of deps ? writes.filter(([p]) => p.type === "date") : []) {
    const text = (v: PropertyValue | undefined) => (typeof v === "string" ? v : undefined);
    const canMove = (id: string) => {
      const r = getPage(id);
      return canAccess(r, userId) && r.deleted_at === null && r.archived_at === null && !opts.locked?.has(id);
    };
    const moved = shiftDependents(
      rowId,
      text(before[prop.id]),
      text(storedRowValues(rowId)[prop.id]),
      deps!,
      (id) => text(storedRowValues(id)[prop.id]),
      (id) => readLinks(id, deps!.blocking).filter(canMove),
    );
    for (const [id, value] of moved) {
      setRowValues(id, userId, { [prop.id]: value }, { shift: false });
      opts.onShift?.(id, prop, value);
    }
  }
  return rowValues(rowId, userId);
}

/** The most rows one bulk edit takes. */
export const MAX_BULK_ROWS = 1000;

/** Set values on many rows of a database at once (the table's bulk edit): all of them, or none if one is refused. */
export function setManyRowValues(databaseId: string, userId: string, raw: unknown, opts: Parameters<typeof setRowValues>[3] = {}): void {
  requireDatabase(databaseId, userId);
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_BULK_ROWS) throw new Error(`"rows" must hold 1 to ${MAX_BULK_ROWS} rows`);
  const rows = raw as { id?: unknown; values?: unknown }[];
  transaction(() => {
    for (const r of rows) {
      const id = String(r?.id ?? "");
      if (getPage(id)?.parent_id !== databaseId) throw new Error("row not found");
      setRowValues(id, userId, (r.values && typeof r.values === "object" ? r.values : {}) as Record<string, unknown>, opts);
    }
  });
}

/** Put a reminder on dates of a row (null takes it off), by property id. */
export function setRowReminders(rowId: string, userId: string, reminders: Record<string, unknown>): void {
  if (!Object.keys(reminders).length) return;
  const row = getPage(rowId);
  if (!canAccess(row, userId) || !row.parent_id || !isDatabase(row.parent_id)) throw new Error("row not found");
  const props = listProperties(row.parent_id);
  const values = storedRowValues(rowId);
  for (const [id, remind] of Object.entries(reminders)) {
    const prop = props.find((p) => p.id === id);
    if (!prop) throw new Error("property not found");
    if (prop.type !== "date") throw new Error(`"${prop.name}" isn't a date, so it can't have a reminder`);
    const value = values[id];
    if (remind && typeof value !== "string") throw new Error(`"${prop.name}" has no date to remind about`);
    setDateReminder(rowId, id, typeof value === "string" ? value : null, remind, userId);
  }
}

/** Add a row: a child page of the database, optionally with initial values. */
export function createRow(
  databaseId: string,
  userId: string,
  input: { id?: string; title?: string; icon?: string | null; values?: Record<string, unknown>; markdown?: string; at?: unknown },
): PageRow {
  requireDatabase(databaseId, userId);
  const page = createPage({
    userId,
    parentId: databaseId,
    icon: cleanIcon(input.icon),
    // "top" from the New button; otherwise after the last row (the table's + New, imports, AI).
    atTop: input.at === "top",
    title: typeof input.title === "string" ? input.title : "",
    markdown: input.markdown,
    // A row added offline brings its own id (createPage checks it's a fresh UUID).
    id: typeof input.id === "string" ? input.id : undefined,
  });
  try {
    // Part of making the row, which the history already has.
    if (input.values) setRowValues(page.id, userId, input.values, { activity: false });
    assignIds(databaseId);
  } catch (err) {
    db.prepare("DELETE FROM pages WHERE id = ?").run(page.id);
    throw err;
  }
  return getPage(page.id)!;
}

export function addView(
  databaseId: string,
  userId: string,
  input: { name?: unknown; type?: unknown; config?: unknown; linkId?: unknown },
): View {
  requireDatabase(databaseId, userId);
  const view = insertView(databaseId, input);
  viewChange(databaseId, userId, view.id, null, view);
  return view;
}

export function updateView(
  databaseId: string,
  viewId: string,
  userId: string,
  patch: { name?: unknown; type?: unknown; config?: unknown; position?: unknown },
): View {
  requireDatabase(databaseId, userId);
  const view = allViews(databaseId).find((v) => v.id === viewId);
  if (!view) throw new Error("view not found");
  if (patch.type !== undefined && !VIEW_TYPES.includes(patch.type as ViewType)) throw new Error("unknown view type");
  // Layout: the same view (filters, sorts, hidden properties) shown another way.
  const type = (patch.type as ViewType | undefined) ?? view.type;
  if (type !== view.type && (type === "dashboard" || view.type === "dashboard"))
    throw new Error("a dashboard holds other views, so a view can't become one or stop being one; add a new view instead");
  if (type !== view.type && (type === "form" || view.type === "form")) throw new Error("a form asks questions, so a view can't become one or stop being one; add a new view instead");
  const config = patch.config !== undefined ? cleanConfig(patch.config) : { ...view.config };
  // A board always groups: one it can't group by keeps the old columns.
  if (type === "board" && view.type === "board" && !listProperties(databaseId).some((p) => p.id === config.groupBy && isGroupable(p.type)))
    config.groupBy = view.config.groupBy;
  if ((type === "calendar" || type === "timeline") && !config.dateProperty) config.dateProperty = view.config.dateProperty;
  if (type === "map" && !config.placeProperty) config.placeProperty = view.config.placeProperty;
  fillLayoutNeeds(databaseId, type, config);
  db.prepare("UPDATE db_views SET name = ?, type = ?, config = ?, position = ? WHERE id = ?").run(
    patch.name !== undefined ? cleanName(patch.name, view.name) : view.name,
    type,
    JSON.stringify(config),
    typeof patch.position === "number" && Number.isFinite(patch.position) ? patch.position : view.position,
    viewId,
  );
  const after = allViews(databaseId).find((v) => v.id === viewId)!;
  viewChange(databaseId, userId, viewId, view, after);
  return after;
}

export function deleteView(databaseId: string, viewId: string, userId: string): void {
  requireDatabase(databaseId, userId);
  const linkId = allViews(databaseId).find((v) => v.id === viewId)?.linkId ?? null;
  const views = listViews(databaseId, linkId);
  if (!views.some((v) => v.id === viewId)) throw new Error("view not found");
  if (views.length === 1) throw new Error(linkId ? "a linked view needs at least one view" : "a database needs at least one view");
  db.prepare("DELETE FROM db_views WHERE id = ?").run(viewId);
  viewChange(databaseId, userId, viewId, views.find((v) => v.id === viewId)!, null);
}

/**
 * Restore a history entry's database changes (activity.ts): a row's values,
 * columns or views go back to how they were before it. The restore is itself
 * recorded, so it can be taken back the same way.
 */
export function restoreDataChange(kind: "values" | "column" | "view", pageId: string, changes: DataChanges, userId: string): void {
  const changed = Object.entries(changes).filter(([, c]) => JSON.stringify(c.before) !== JSON.stringify(c.after));
  if (kind === "values") {
    const row = getPage(pageId);
    if (!canAccess(row, userId) || !row.parent_id || !isDatabase(row.parent_id)) throw new Error("row not found");
    const props = new Map(listProperties(row.parent_id).map((p) => [p.id, p]));
    const want: Record<string, unknown> = {};
    for (const [pid, c] of changed) {
      const prop = props.get(pid);
      if (!prop || isReadOnly(prop.type)) continue; // a column deleted since comes back with its own entry
      let value = c.before as PropertyValue | null;
      // Links to rows that are gone (or this person can't open) stay out.
      if (prop.type === "relation" && Array.isArray(value)) {
        const target = relationConfig(prop)?.databaseId;
        value = value.filter((id) => {
          const r = getPage(id);
          return canAccess(r, userId) && r.deleted_at === null && r.archived_at === null && r.parent_id === target;
        });
        if (!value.length) value = null;
      }
      want[pid] = value;
    }
    if (Object.keys(want).length) setRowValues(pageId, userId, want, { stored: true });
    return;
  }
  const databaseId = requireDatabase(pageId, userId).id;
  for (const [id, c] of changed) {
    if (kind === "view") restoreView(databaseId, id, c, userId);
    else restoreColumn(databaseId, id, c, userId);
  }
}

function restoreColumn(databaseId: string, id: string, change: DataChange, userId: string): void {
  const before = change.before as Property | null;
  const saved = change.saved as { values?: Record<string, PropertyValue>; views?: Record<string, ViewConfig> } | undefined;
  const row = db.prepare("SELECT * FROM db_properties WHERE id = ? AND database_id = ?").get(id, databaseId) as
    | PropertyRow
    | undefined;
  const now = row ? toProperty(row) : null;
  // It was added: take it away again.
  if (!before) {
    if (now) deleteProperty(databaseId, id, userId);
    return;
  }
  const current = now ? columnValues(id) : undefined;
  transaction(() => {
    if (!now) {
      insertRow(databaseId, id, before.name, before.type, before.options, before.config, before.description);
      db.prepare("UPDATE db_properties SET position = ? WHERE id = ?").run(before.position, id);
      // A two-way relation's mirror lost its link back when this was deleted.
      const synced = relationConfig(before)?.syncedPropertyId;
      const twin = synced
        ? (db.prepare("SELECT config FROM db_properties WHERE id = ?").get(synced) as { config: string | null } | undefined)
        : undefined;
      if (synced && twin?.config) setConfig(synced, { ...(JSON.parse(twin.config) as RelationConfig), syncedPropertyId: id });
    } else
      db.prepare("UPDATE db_properties SET name = ?, type = ?, options = ?, position = ?, config = ?, description = ? WHERE id = ?").run(
        before.name,
        before.type,
        JSON.stringify(before.options),
        before.position,
        before.config ? JSON.stringify(before.config) : null,
        before.description ?? null,
        id,
      );
    if (saved?.values) {
      db.prepare("DELETE FROM db_values WHERE property_id = ?").run(id);
      const insert = db.prepare("INSERT INTO db_values (page_id, property_id, value, end_value) VALUES (?, ?, ?, ?)");
      for (const [rowId, value] of Object.entries(saved.values))
        if (getPage(rowId)?.parent_id === databaseId) insert.run(rowId, id, ...valueColumns(before, value));
    }
    // The views that sorted, filtered or grouped by it get that back.
    const update = db.prepare("UPDATE db_views SET config = ? WHERE id = ? AND database_id = ?");
    if (!now && saved?.views) for (const [viewId, config] of Object.entries(saved.views)) update.run(JSON.stringify(config), viewId, databaseId);
  });
  refreshDatabaseText(databaseId);
  const after = getProperty(databaseId, id);
  columnChange(databaseId, userId, {
    id,
    label: after.name,
    before: now,
    after,
    saved: now ? { values: current } : undefined,
  });
}

function restoreView(databaseId: string, id: string, change: DataChange, userId: string): void {
  const before = change.before as View | null;
  const now = allViews(databaseId).find((v) => v.id === id) ?? null;
  // It was added: take it away again (unless it's the database's only view).
  if (!before) {
    if (now) deleteView(databaseId, id, userId);
    return;
  }
  if (now)
    db.prepare("UPDATE db_views SET name = ?, type = ?, config = ?, position = ? WHERE id = ?").run(
      before.name,
      before.type,
      JSON.stringify(before.config),
      before.position,
      id,
    );
  else
    db.prepare("INSERT INTO db_views (id, database_id, name, type, config, position, link_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id,
      databaseId,
      before.name,
      before.type,
      JSON.stringify(before.config),
      before.position,
      before.linkId ?? null,
    );
  viewChange(databaseId, userId, id, now, allViews(databaseId).find((v) => v.id === id)!);
}

// ── Links follow their pages ─────────────────────────────────────────────────
// A relation names other pages, and the text snapshot spells their titles, so a
// rename, move, trash or restore refreshes the rows that link to the page. A
// purge removes the page's id from every link (and leaves relations that
// pointed at a purged database as one-way, empty relations).

onPageChange((change, ids) => {
  const gone = new Set(ids);
  const links = (
    db
      .prepare(
        `SELECT v.page_id, v.property_id, v.value, pg.parent_id FROM db_values v
         JOIN db_properties p ON p.id = v.property_id JOIN pages pg ON pg.id = v.page_id
         WHERE p.type = 'relation'`,
      )
      .all() as { page_id: string; property_id: string; value: string; parent_id: string | null }[]
  )
    .map((l) => ({ ...l, ids: JSON.parse(l.value) as string[] }))
    .filter((l) => l.ids.some((x) => gone.has(x)));
  transaction(() => {
    if (change === "purge") {
      for (const l of links) if (!gone.has(l.page_id)) writeLinks(l.page_id, l.property_id, l.ids.filter((x) => !gone.has(x)));
      const purgedDatabases = new Set(ids.filter(isDatabase));
      if (purgedDatabases.size)
        for (const r of db.prepare("SELECT id, config FROM db_properties WHERE type = 'relation'").all() as { id: string; config: string | null }[]) {
          const cfg = r.config ? (JSON.parse(r.config) as RelationConfig) : null;
          if (cfg && purgedDatabases.has(cfg.databaseId) && cfg.syncedPropertyId) setConfig(r.id, { ...cfg, syncedPropertyId: null });
        }
    }
  });
  const byDatabase = new Map<string, Set<string>>();
  for (const l of links)
    if (l.parent_id && !gone.has(l.page_id)) byDatabase.set(l.parent_id, (byDatabase.get(l.parent_id) ?? new Set()).add(l.page_id));
  for (const [databaseId, rows] of byDatabase) refreshRows(databaseId, rows);
});

/** Databases whose view depends on this one (they relate to it) or that it depends on (it relates to them). */
export function connectedDatabases(databaseId: string): string[] {
  const out = new Set<string>();
  for (const r of db.prepare("SELECT database_id, config FROM db_properties WHERE type = 'relation'").all() as {
    database_id: string;
    config: string | null;
  }[]) {
    const target = r.config ? (JSON.parse(r.config) as RelationConfig).databaseId : "";
    if (r.database_id === databaseId && target) out.add(target);
    if (target === databaseId) out.add(r.database_id);
  }
  out.delete(databaseId);
  return [...out];
}

/** Every database that has a relation or is the target of one: their open views refetch when any page changes. */
export function relationDatabases(): string[] {
  const out = new Set<string>();
  for (const r of db.prepare("SELECT database_id, config FROM db_properties WHERE type = 'relation'").all() as {
    database_id: string;
    config: string | null;
  }[]) {
    out.add(r.database_id);
    if (r.config) out.add((JSON.parse(r.config) as RelationConfig).databaseId);
  }
  return [...out];
}
