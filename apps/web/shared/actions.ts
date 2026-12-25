import { groupRules, isFilterGroup, type QFilterGroup } from "./dbquery.ts";
import { renameInFormula } from "./dbformula.ts";
import { mentionTarget, parseMentionTarget, type MentionAttrs } from "./mention.ts";

// ── Actions ──────────────────────────────────────────────────────────────────
// What a button does when it's clicked: a list of steps, done in order. A
// button block keeps them as JSON; agents write the same JSON inside a
// <button> tag. Steps that change the workspace run on the server
// (server/actions.ts); the ones about the page in front of you (inserting
// blocks, asking first, opening something) run in the app (src/runButton.ts).
// Databases, properties, options and people are kept by id, so a rename
// doesn't break a button.

/** A value a step puts in a property: as rows store it, or worked out when it runs. */
export type ActionValue = string | number | boolean | string[] | null | { formula: string } | { add: string[] } | { remove: string[] } | { toggle: true };

export type Where = "above" | "below" | "top" | "bottom";

export type Step =
  | { do: "insert_blocks"; where: Where; markdown: string }
  | { do: "add_page"; database: string; template?: string; values: Record<string, ActionValue> }
  | { do: "edit_pages"; database: string; which: "this" | "all" | QFilterGroup; values: Record<string, ActionValue> }
  | { do: "archive_pages"; database: string; which: "this" | "all" | QFilterGroup }
  | { do: "page_icon"; icon: string }
  | { do: "notify"; people: string[]; message: string }
  | { do: "webhook"; url: string; headers?: Record<string, string> }
  | { do: "confirm"; message: string; yes: string; no: string }
  | { do: "open"; page?: string; url?: string }
  | { do: "ask_ai"; message: string }
  | { do: "variables"; variables: { name: string; value: ActionValue }[] };

export type StepKind = Step["do"];
export type StepOf<K extends StepKind> = Extract<Step, { do: K }>;
/** Which pages of a database a step is about. */
export type Which = StepOf<"edit_pages">["which"];

export const STEP_KINDS: StepKind[] = ["insert_blocks", "add_page", "edit_pages", "archive_pages", "page_icon", "notify", "confirm", "open", "ask_ai", "webhook", "variables"];
/** The steps the server does. */
export const isServerStep = (s: Step): boolean => s.do === "add_page" || s.do === "edit_pages" || s.do === "archive_pages" || s.do === "page_icon" || s.do === "notify" || s.do === "webhook" || s.do === "variables";

/** The title, where a step names a property. */
export const TITLE_KEY = "title";
export const MAX_STEPS = 50;
const MAX_TEXT = 20_000;
export const MAX_PEOPLE = 20;

export const CONFIRM_MESSAGE = "Are you sure you want to continue?";

export function newStep(kind: StepKind): Step {
  switch (kind) {
    case "insert_blocks":
      return { do: kind, where: "below", markdown: "" };
    case "add_page":
      return { do: kind, database: "", values: { [TITLE_KEY]: "" } };
    case "edit_pages":
      return { do: kind, database: "", which: "all", values: {} };
    case "archive_pages":
      return { do: kind, database: "", which: { mode: "and", items: [] } };
    case "page_icon":
      return { do: kind, icon: "" };
    case "notify":
      return { do: kind, people: [], message: "" };
    case "webhook":
      return { do: kind, url: "" };
    case "confirm":
      return { do: kind, message: CONFIRM_MESSAGE, yes: "Continue", no: "Cancel" };
    case "open":
      return { do: kind };
    case "ask_ai":
      return { do: kind, message: "" };
    case "variables":
      return { do: kind, variables: [{ name: "Variable 1", value: "" }] };
  }
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max = MAX_TEXT): string => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]).filter((x) => typeof x === "string" || typeof x === "number").map(String).slice(0, 1000);

function cleanValue(v: unknown): ActionValue | undefined {
  if (v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return v;
  if (typeof v === "string") return v.slice(0, MAX_TEXT);
  if (Array.isArray(v)) return strings(v);
  if (!isObject(v)) return undefined;
  if (typeof v.formula === "string") return { formula: v.formula.slice(0, MAX_TEXT) };
  if (v.add !== undefined) return { add: strings(v.add) };
  if (v.remove !== undefined) return { remove: strings(v.remove) };
  if (v.toggle === true) return { toggle: true };
  // A date range (API and get_database write one).
  if (typeof v.start === "string") return typeof v.end === "string" && v.end ? `${v.start}/${v.end}` : v.start;
  return undefined;
}

function cleanValues(raw: unknown): Record<string, ActionValue> {
  const out: Record<string, ActionValue> = {};
  if (!isObject(raw)) return out;
  for (const [key, v] of Object.entries(raw).slice(0, 200)) {
    const value = cleanValue(v);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function cleanFilter(raw: unknown, depth = 1): QFilterGroup | null {
  if (!isObject(raw) || !Array.isArray(raw.items) || depth > 3) return null;
  const items = raw.items.flatMap((x): QFilterGroup["items"] => {
    if (!isObject(x)) return [];
    if ("items" in x) {
      const group = cleanFilter(x, depth + 1);
      return group ? [group] : [];
    }
    const id = text(x.propertyId ?? x.property, 200);
    if (!id || typeof x.op !== "string") return [];
    const v = x.value;
    const value = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? v : Array.isArray(v) ? strings(v) : null;
    return [{ propertyId: id, op: x.op, value }];
  });
  return { mode: raw.mode === "or" ? "or" : "and", items };
}

function cleanStep(raw: unknown): Step | null {
  if (!isObject(raw)) return null;
  switch (raw.do) {
    case "insert_blocks":
      return { do: raw.do, where: (["above", "below", "top", "bottom"] as const).find((w) => w === raw.where) ?? "below", markdown: text(raw.markdown, 100_000) };
    case "add_page":
      return { do: raw.do, database: text(raw.database, 200), ...(raw.template ? { template: text(raw.template, 200) } : {}), values: cleanValues(raw.values) };
    case "edit_pages":
      return { do: raw.do, database: text(raw.database, 200), which: raw.which === "this" ? "this" : (cleanFilter(raw.which) ?? "all"), values: cleanValues(raw.values) };
    case "archive_pages":
      // Unlike an edit, never all of them because a filter couldn't be read.
      return { do: raw.do, database: text(raw.database, 200), which: raw.which === "this" || raw.which === "all" ? raw.which : (cleanFilter(raw.which) ?? { mode: "and", items: [] }) };
    case "page_icon":
      return { do: raw.do, icon: text(raw.icon, 200).trim() };
    case "notify":
      return { do: raw.do, people: [...new Set(strings(raw.people))].slice(0, MAX_PEOPLE), message: text(raw.message, 4000) };
    case "webhook": {
      const headers = isObject(raw.headers) ? Object.entries(raw.headers).filter(([k, v]) => k.trim() && typeof v === "string").slice(0, 20) : [];
      return { do: raw.do, url: text(raw.url, 2000).trim(), ...(headers.length ? { headers: Object.fromEntries(headers) as Record<string, string> } : {}) };
    }
    case "confirm":
      return { do: raw.do, message: text(raw.message, 1000), yes: text(raw.yes, 100) || "Continue", no: text(raw.no, 100) || "Cancel" };
    case "open": {
      const url = text(raw.url, 2000).trim();
      const page = text(raw.page, 200).trim();
      return { do: raw.do, ...(url ? { url } : page ? { page } : {}) };
    }
    case "ask_ai":
      return { do: raw.do, message: text(raw.message) };
    case "variables":
      return {
        do: raw.do,
        variables: (Array.isArray(raw.variables) ? raw.variables : []).filter(isObject).slice(0, 50).map((v) => ({ name: text(v.name, 100).trim(), value: cleanValue(v.value) ?? "" })),
      };
    default:
      return null;
  }
}

/** A list of steps from anywhere (the page, an agent, a request); what isn't a step is left out. */
export const cleanSteps = (raw: unknown): Step[] => (Array.isArray(raw) ? raw : []).slice(0, MAX_STEPS).map(cleanStep).filter((s) => s !== null);

/** The steps a button block keeps. */
export function readSteps(actions: unknown): Step[] {
  if (typeof actions !== "string" || !actions) return [];
  try {
    return cleanSteps(JSON.parse(actions));
  } catch {
    return [];
  }
}
export const writeSteps = (steps: Step[]): string => (steps.length ? JSON.stringify(steps) : "");

const isEmptyValue = (v: ActionValue): boolean => isObject(v) && (("add" in v && !(v.add as string[]).length) || ("remove" in v && !(v.remove as string[]).length) || ("formula" in v && !String(v.formula).trim()));

/** What's still missing before a step can run, or null. */
export function stepProblem(s: Step): string | null {
  switch (s.do) {
    case "insert_blocks":
      return s.markdown.trim() ? null : "Write the blocks to insert";
    case "add_page":
      return !s.database ? "Choose a database" : Object.values(s.values).some(isEmptyValue) ? "Finish the values" : null;
    case "edit_pages":
      if (!s.database) return "Choose a database";
      if (typeof s.which === "object" && !groupRules(s.which).length) return "Choose which pages to edit";
      return !Object.keys(s.values).length ? "Choose a property to edit" : Object.values(s.values).some(isEmptyValue) ? "Finish the values" : null;
    case "archive_pages":
      return !s.database ? "Choose a database" : typeof s.which === "object" && !groupRules(s.which).length ? "Choose which pages to archive" : null;
    case "page_icon":
      return s.icon ? null : "Choose an icon";
    case "notify":
      return !s.people.length ? "Choose who to notify" : s.message.trim() ? null : "Write a message";
    case "webhook":
      return /^https?:\/\/[^\s/]+/i.test(s.url) ? null : "Enter a web address";
    case "confirm":
      return s.message.trim() ? null : "Write a confirmation message";
    case "open":
      return s.page || s.url ? null : "Choose a page or a link";
    case "ask_ai":
      return s.message.trim() ? null : "Write a message";
    case "variables":
      return s.variables.length && s.variables.every((v) => v.name) ? (s.variables.some((v) => isEmptyValue(v.value)) ? "Finish the values" : null) : "Name the variable";
  }
}

// ── When it runs ─────────────────────────────────────────────────────────────

/** What a variable holds once it's worked out. */
export type VarValue = string | number | boolean;

/** Who clicked (or whose change started an automation), when and where. */
export interface RunContext {
  /** The clock of whoever clicked: YYYY-MM-DDTHH:MM. */
  now: string;
  me: string;
  /** The page the button is on, and who made it. */
  page: string | null;
  creator: string | null;
  /** The page a step before added. */
  added: string | null;
  vars: Record<string, VarValue>;
  /** The page's properties as people read them, by name: a variable's name can be one of these too. */
  props?: Record<string, string>;
}

/** The mention one that waited for the click has become; words for a variable, undefined for one that means nothing here. */
export function settleMention(m: MentionAttrs, ctx: RunContext): MentionAttrs | string | undefined {
  if (m.kind === "var") return ctx.vars[m.id] === undefined ? ctx.props?.[m.id] : String(ctx.vars[m.id]);
  const page = m.kind === "page" ? (m.id === "this" ? ctx.page : m.id === "new" ? ctx.added : m.id) : null;
  if (m.kind === "page") return page ? { ...m, id: page } : undefined;
  if (m.kind === "user") {
    const id = m.id === "me" ? ctx.me : m.id === "creator" ? ctx.creator : m.id;
    return id ? { ...m, id } : undefined;
  }
  return m.date === "today" ? { ...m, date: ctx.now.slice(0, 10) } : m.date === "now" ? { ...m, date: ctx.now } : m;
}

const MENTION = /@\[((?:\\.|[^\]])*)\]\(([^)\s]+)\)/g;
const targetOf = (m: MentionAttrs): string => (m.kind === "page" ? `/p/${m.id}` : m.kind === "user" ? `user:${m.id}` : `date:${m.date}${m.remind ? `?remind=${m.remind}` : ""}`);

/**
 * Text with mentions as it is now: "today" is a day, "me" is whoever clicked,
 * a variable is its value. What stands for nothing (no page was added) goes.
 */
export function fillText(markdown: string, ctx: RunContext): string {
  return markdown.replace(MENTION, (all, label: string, target: string) => {
    const m = parseMentionTarget(target);
    if (!m) return all;
    const is = settleMention(m, ctx);
    if (is === undefined) return "";
    return typeof is === "string" ? is.replace(/[\\@]/g, (c) => `\\${c}`) : `@[${label}](${targetOf(is)})`;
  });
}

/** A person or page id in a value, for the names that wait for the click. */
export function fillId(id: string, ctx: RunContext): string | null {
  if (id === "me") return ctx.me;
  if (id === "creator") return ctx.creator;
  if (id === "this") return ctx.page;
  if (id === "new") return ctx.added;
  return id;
}

/** Does a step use something only the server can work out: a variable, or a property of the page? */
export const usesVars = (s: Step): boolean => JSON.stringify(s).includes("](var:");

/** The steps with a variable called something else, where they use it too. */
export function renameVar(steps: Step[], from: string, to: string): Step[] {
  const target = (name: string) => mentionTarget({ kind: "var", id: name, date: "" });
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.replaceAll(`](${target(from)})`, `](${target(to)})`);
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "formula" && typeof x === "string" ? renameInFormula(x, from, to) : walk(x)]));
  };
  return steps.map((s) => {
    const next = walk(s) as Step;
    return next.do === "variables" ? { ...next, variables: next.variables.map((x) => (x.name === from ? { ...x, name: to } : x)) } : next;
  });
}

/** The steps of a button in a database after one of its properties is renamed: formulas name properties, and these ones read this database's. */
export function renamePropertyInSteps(steps: Step[], database: string, from: string, to: string): Step[] {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "formula" && typeof x === "string" ? renameInFormula(x, from, to) : walk(x)]));
  };
  // Editing another database's pages, a formula reads the page it edits.
  return steps.map((s) => ((s.do === "edit_pages" || s.do === "archive_pages") && s.database !== database ? s : (walk(s) as Step)));
}

/** Every rule of a filter with its property renamed by `fn`; rules it gives null for are left out. */
export function mapWhich(which: Which, fn: (f: Exclude<QFilterGroup["items"][number], QFilterGroup>) => Exclude<QFilterGroup["items"][number], QFilterGroup>): Which {
  if (typeof which === "string") return which;
  const walk = (g: QFilterGroup): QFilterGroup => ({ ...g, items: g.items.map((x) => (isFilterGroup(x) ? walk(x) : fn(x))) });
  return walk(which);
}
