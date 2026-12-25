import { cleanSteps, stepProblem, type Step, type StepKind } from "./actions.ts";
import { filterOps, isComplete, type QFilter, type QProperty } from "./dbquery.ts";
import { isChoice, isReadOnly } from "./dbschema.ts";
import { cleanRepeat, everyText, nth, WHICH, type Repeat } from "./repeat.ts";
import { DAY_NAMES, timeText } from "./routine.ts";

// ── Automations: what a database does by itself ──────────────────────────────
// database automations: when something happens (a page is added, a
// property is edited, a time comes), do some steps, the same as a button's
// (shared/actions.ts). The server runs them (server/automations.ts); the app
// shows them under ⚡ (src/database/AutomationsMenu.tsx).

/** The property of an "edited" trigger that means any of them. */
export const ANY = "any";
export const TITLE_ID = "title";

export type Trigger =
  | { on: "added" }
  /** Without `op`, any change to it; with one, a change after which it's true. */
  | { on: "edited"; property: string; op?: string; value?: QFilter["value"] }
  | { on: "schedule"; repeat: Repeat }
  /** Something outside asks its address; `fields` are what it sends that the steps can use as variables. */
  | { on: "webhook"; fields: string[] };

export interface When {
  /** Which of its triggers have to happen: any one, or all of them in the same few seconds. */
  match: "any" | "all";
  triggers: Trigger[];
}

export const MAX_AUTOMATIONS = 50;
export const MAX_TRIGGERS = 10;
/** Edits to a page within this time of each other count as one. */
export const SETTLE_MS = 3000;

/** The steps an automation can take: the ones that need nobody in front of the page. */
export const AUTOMATION_STEPS: StepKind[] = ["edit_pages", "add_page", "archive_pages", "notify", "webhook", "variables", "page_icon"];
export const cleanAutomationSteps = (raw: unknown): Step[] => cleanSteps(raw).filter((s) => AUTOMATION_STEPS.includes(s.do));

export const isScheduled = (w: When): boolean => w.triggers.some((t) => t.on === "schedule");
/** Started by a time or from outside, so no page of the database is "this page" and nobody made a change. */
export const isPageless = (w: When): boolean => w.triggers.some((t) => t.on === "schedule" || t.on === "webhook");
export const scheduleOf = (w: When): Repeat | null => w.triggers.find((t) => t.on === "schedule")?.repeat ?? null;

/** Properties a person or a step can change, so a change to one can start something. */
export const canWatch = (p: Pick<QProperty, "type">): boolean => !isReadOnly(p.type);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Triggers from the app or an agent, by property id. Throws what's wrong; what a trigger still lacks is `whenProblem`'s to say. */
export function cleanWhen(raw: unknown, or: { zone: string; tomorrow: string }): When {
  const given = isObject(raw) ? raw : {};
  const triggers = (Array.isArray(given.triggers) ? given.triggers : []).slice(0, MAX_TRIGGERS).map((t: unknown): Trigger => {
    if (isObject(t) && t.on === "added") return { on: "added" };
    if (isObject(t) && t.on === "schedule") return { on: "schedule", repeat: cleanRepeat(t.repeat, or) };
    if (isObject(t) && t.on === "webhook") {
      const names = (Array.isArray(t.fields) ? t.fields : []).filter((f): f is string => typeof f === "string").map((f) => f.trim().slice(0, 100));
      return { on: "webhook", fields: [...new Set(names.filter(Boolean))].slice(0, 30) };
    }
    if (isObject(t) && t.on === "edited") {
      const property = typeof t.property === "string" && t.property ? t.property.slice(0, 200) : ANY;
      if (property === ANY || typeof t.op !== "string" || !t.op) return { on: "edited", property };
      const v = t.value;
      const value = typeof v === "string" ? v.slice(0, 2000) : typeof v === "number" || typeof v === "boolean" ? v : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 200) : null;
      return { on: "edited", property, op: t.op.slice(0, 40), value };
    }
    throw new Error('A trigger is {"on": "added"}, {"on": "edited", "property": …}, {"on": "schedule", "repeat": …} or {"on": "webhook", "fields": […]}.');
  });
  if (triggers.length > 1 && triggers.some((t) => t.on === "schedule")) throw new Error("A schedule can't be combined with other triggers. Make another automation for it.");
  if (triggers.length > 1 && triggers.some((t) => t.on === "webhook")) throw new Error("A webhook can't be combined with other triggers. Make another automation for it.");
  return { match: given.match === "all" ? "all" : "any", triggers };
}

const watched = (t: Extract<Trigger, { on: "edited" }>, props: QProperty[]): QProperty | undefined => props.find((p) => p.id === t.property);

/** What's missing or gone in its triggers, or null. `props` has the title too. */
export function whenProblem(w: When, props: QProperty[]): string | null {
  if (!w.triggers.length) return "Choose when it runs";
  for (const t of w.triggers) {
    if (t.on !== "edited" || t.property === ANY) continue;
    const prop = watched(t, props);
    if (!prop) return "The property it watches was deleted";
    if (!canWatch(prop)) return `“${prop.name}” is filled in automatically, so nobody edits it`;
    if (t.op === undefined) continue;
    if (!filterOps(prop.type, prop.config).some((o) => o.op === t.op)) return `Choose what “${prop.name}” has to be`;
    if (!isComplete(prop, { propertyId: prop.id, op: t.op, value: t.value })) return `Choose what “${prop.name}” has to be`;
  }
  return null;
}

export const stepsProblem = (steps: Step[]): string | null => (steps.length ? (steps.map(stepProblem).find(Boolean) ?? null) : "Choose what it does");

/** A schedule can't touch "this page": there isn't one. */
export const needsPage = (steps: Step[]): boolean => steps.some((s) => s.do === "page_icon" || ((s.do === "edit_pages" || s.do === "archive_pages") && s.which === "this"));

/** "is set to" for a choice, "contains" and the rest as a filter says them. */
export const conditionLabel = (prop: QProperty, op: string): string => {
  const label = filterOps(prop.type, prop.config).find((o) => o.op === op)?.label ?? op;
  return op === "is" && (isChoice(prop.type) || prop.type === "date") ? "is set to" : label;
};

/** "Every weekday at 9:00 AM", "Every 2 weeks on Monday at 9:00 AM" */
export function repeatWords(r: Repeat): string {
  const every = everyText(r).toLowerCase();
  const names = (r.days ?? []).map((d) => DAY_NAMES[d]!);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const on =
    every === "weekday"
      ? "weekday"
      : r.unit === "week"
        ? names.length === 7
          ? every === "week" ? "day" : every
          : every === "week" ? list : `${every} on ${list}`
        : r.unit === "month"
          ? `${every} on the ${r.weekday === undefined ? (r.on === 31 ? "last day" : nth(r.on!)) : `${WHICH[r.on! - 1]!.toLowerCase()} ${DAY_NAMES[r.weekday]}`}`
          : every;
  return `Every ${on} at ${timeText(r.time)}`;
}

/** What starts it, in a line: "Status is set to Done", "A page is added", "Every Monday at 9:00 AM". */
export function whenText(w: When, props: QProperty[], valueText: (prop: QProperty, value: QFilter["value"]) => string): string {
  if (!w.triggers.length) return "Nothing starts it yet";
  const said = w.triggers.map((t) => {
    if (t.on === "added") return "a page is added";
    if (t.on === "schedule") return repeatWords(t.repeat);
    if (t.on === "webhook") return "a webhook is received";
    if (t.property === ANY) return "any property is edited";
    const prop = watched(t, props);
    if (!prop) return "a deleted property is edited";
    if (t.op === undefined) return `${prop.name} is edited`;
    const needs = filterOps(prop.type, prop.config).find((o) => o.op === t.op)?.needsValue;
    return `${prop.name} ${conditionLabel(prop, t.op)}${needs ? ` ${valueText(prop, t.value)}` : ""}`;
  });
  const line = said.join(w.match === "all" ? " and " : " or ");
  return `${line[0]!.toUpperCase()}${line.slice(1)}`;
}
