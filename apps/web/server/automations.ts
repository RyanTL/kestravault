import { randomBytes, randomUUID } from "node:crypto";
import type { User } from "./auth.ts";
import { asAgent } from "./activity.ts";
import { nothingDone, runSteps, sendNotice, type Done, type RunOn } from "./actions.ts";
import { isDatabase, listProperties, listViews, rowValues, storedRowValues, titleName, type View } from "./databases.ts";
import { db } from "./db.ts";
import { canAccess, getPage, type PageRow } from "./pages.ts";
import type { FetchDeps } from "./publicFetch.ts";
import { clockIn, clockOf, timeZoneOf } from "./routines.ts";
import { onRowEvent, quietly, type RowEvent } from "./rowEvents.ts";
import {
  ANY,
  MAX_AUTOMATIONS,
  SETTLE_MS,
  cleanAutomationSteps,
  cleanWhen,
  isPageless,
  needsPage,
  scheduleOf,
  stepsProblem,
  whenProblem,
  type Trigger,
  type When,
} from "../shared/automation.ts";
import type { Step } from "../shared/actions.ts";
import { addDays } from "../shared/dbdate.ts";
import { TITLE, applyView, isComplete, matchesFilter, type QProperty, type QRow } from "../shared/dbquery.ts";
import { lastDue, nextRepeat } from "../shared/repeat.ts";

// ── Automations ──────────────────────────────────────────────────────────────
// What a database does by itself when a page is added, a property is edited or
// a time comes: the steps of a button (actions.ts), with nobody clicking. It
// works as whoever last said what it does, so it can do no more than they can,
// and a change someone else makes to it makes it theirs. What an automation
// does never starts another, so they can't go round in circles.

/** After this many failures in a row it turns itself off. */
export const MAX_FAILURES = 3;
const RUNS_KEPT = 50;
/** Someone still typing: it waits for them, but no longer than this. */
const LONGEST_MS = 30_000;

export interface AutomationRun {
  id: string;
  status: "done" | "error";
  error: string | null;
  /** The page that started it; null for a schedule. */
  pageId: string | null;
  did: Done;
  at: number;
}

export interface Automation {
  id: string;
  databaseId: string;
  name: string;
  /** Only pages this view shows; null for all of them. */
  viewId: string | null;
  when: When;
  steps: Step[];
  paused: boolean;
  /** Why it turned itself off. */
  pauseReason: string | null;
  /** What keeps it from running, whether or not it's on. */
  problem: string | null;
  nextRunAt: number | null;
  /** Where a webhook one is asked. */
  hookPath?: string;
  /** Who it works as. */
  userId: string;
  updatedAt: number;
  /** The newest first. */
  runs: AutomationRun[];
}

interface Row {
  id: string;
  database_id: string;
  user_id: string;
  name: string;
  view_id: string | null;
  trigger: string;
  steps: string;
  paused: number;
  pause_reason: string | null;
  next_run_at: number | null;
  made: number;
  failures: number;
  updated_at: number;
}

const whenOf = (r: Pick<Row, "trigger">) => JSON.parse(r.trigger) as When;
const stepsOf = (r: Pick<Row, "steps">) => JSON.parse(r.steps) as Step[];
const propsOf = (databaseId: string): QProperty[] => [{ ...TITLE, name: titleName(databaseId) }, ...listProperties(databaseId)];
const viewOf = (databaseId: string, viewId: string): View | undefined => listViews(databaseId).find((v) => v.id === viewId);

function problemOf(databaseId: string, viewId: string | null, when: When, steps: Step[]): string | null {
  if (viewId && !viewOf(databaseId, viewId)) return "The view it's for was deleted";
  return whenProblem(when, propsOf(databaseId)) ?? stepsProblem(steps) ?? (isPageless(when) && needsPage(steps) ? "There's no “this page” to change on a schedule or from a webhook. Choose which pages." : null);
}

function toAutomation(r: Row): Automation {
  const when = whenOf(r);
  const steps = stepsOf(r);
  const runs = db.prepare("SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY at DESC, rowid DESC LIMIT 10").all(r.id) as { id: string; page_id: string | null; status: "done" | "error"; error: string | null; did: string; at: number }[];
  return {
    id: r.id,
    databaseId: r.database_id,
    name: r.name,
    viewId: r.view_id,
    when,
    steps,
    paused: !!r.paused,
    pauseReason: r.pause_reason,
    problem: problemOf(r.database_id, r.view_id, when, steps),
    nextRunAt: r.paused ? null : r.next_run_at,
    hookPath: hookPath(r.id, when),
    userId: r.user_id,
    updatedAt: r.updated_at,
    runs: runs.map((x) => ({ id: x.id, status: x.status, error: x.error, pageId: x.page_id, did: { ...nothingDone(), ...(JSON.parse(x.did) as Partial<Done>) }, at: x.at })),
  };
}

// ── Keeping them ─────────────────────────────────────────────────────────────

function databaseFor(id: string, userId: string): PageRow {
  const page = getPage(id);
  if (!canAccess(page, userId) || !isDatabase(page.id)) throw new Error("database not found");
  return page;
}

const rowOf = (id: string) => db.prepare("SELECT * FROM automations WHERE id = ?").get(id) as Row | undefined;
function owned(id: string, userId: string): Row {
  const row = rowOf(id);
  if (!row || !canAccess(getPage(row.database_id), userId)) throw new Error("automation not found");
  return row;
}

export function listAutomations(databaseId: string, userId: string): Automation[] {
  databaseFor(databaseId, userId);
  return (db.prepare("SELECT * FROM automations WHERE database_id = ? ORDER BY created_at, rowid").all(databaseId) as unknown as Row[]).map(toAutomation);
}
export const getAutomation = (id: string, userId: string): Automation => toAutomation(owned(id, userId));

export interface AutomationInput {
  name?: unknown;
  viewId?: unknown;
  when?: unknown;
  steps?: unknown;
  paused?: unknown;
}

const cleanName = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, 100) : "");
const defaults = (userId: string) => ({ zone: timeZoneOf(userId), tomorrow: addDays(clockOf(userId), 1) });

/** When a schedule comes round next; one that never would is refused. */
function comingRun(when: When): number | null {
  const repeat = scheduleOf(when);
  if (!repeat) return null;
  const next = nextRepeat(repeat, Date.now());
  if (next === null) throw new Error("That would never come: its last day has passed.");
  return next;
}

function cleanView(databaseId: string, raw: unknown, when: When): string | null {
  // A schedule isn't about one page, so there's none a view could show.
  if (raw === null || raw === undefined || raw === "" || isPageless(when)) return null;
  if (typeof raw !== "string" || !viewOf(databaseId, raw)) throw new Error("view not found");
  return raw;
}

export function createAutomation(databaseId: string, userId: string, input: AutomationInput, via: string | null = null): Automation {
  databaseFor(databaseId, userId);
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM automations WHERE database_id = ?").get(databaseId) as { n: number };
  if (n >= MAX_AUTOMATIONS) throw new Error(`A database can have ${MAX_AUTOMATIONS} automations. Delete one you don't need first.`);
  const when = cleanWhen(input.when, defaults(userId));
  const steps = cleanAutomationSteps(input.steps);
  const view = cleanView(databaseId, input.viewId, when);
  const problem = problemOf(databaseId, view, when, steps);
  if (problem) throw new Error(problem);
  const id = randomUUID();
  const now = Date.now();
  db.prepare("INSERT INTO automations (id, database_id, user_id, name, view_id, trigger, steps, paused, next_run_at, via, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    id,
    databaseId,
    userId,
    cleanName(input.name),
    view,
    JSON.stringify(when),
    JSON.stringify(steps),
    input.paused === true ? 1 : 0,
    comingRun(when),
    via,
    now,
    now,
  );
  return getAutomation(id, userId);
}

/** The path a webhook automation is asked at: a secret, made the first time it's needed. */
function hookPath(id: string, when: When): string | undefined {
  if (when.triggers[0]?.on !== "webhook") return undefined;
  const had = db.prepare("SELECT token FROM automation_hooks WHERE automation_id = ?").get(id) as { token: string } | undefined;
  const token = had?.token ?? randomBytes(24).toString("base64url");
  if (!had) db.prepare("INSERT INTO automation_hooks (automation_id, token) VALUES (?, ?)").run(id, token);
  return `/hooks/${token}`;
}

const HOOKS_A_MINUTE = 60;
const asked = new Map<string, number[]>();
/** Run the automation at this address with what was sent; null when there's none, "busy" past its limit. What a step does wrong is the run's to say. */
export async function receiveHook(token: string, sent: unknown): Promise<AutomationRun | "busy" | "off" | null> {
  const hook = /^[\w-]{32}$/.test(token) ? (db.prepare("SELECT automation_id FROM automation_hooks WHERE token = ?").get(token) as { automation_id: string } | undefined) : undefined;
  const row = hook && rowOf(hook.automation_id);
  const trigger = row && whenOf(row).triggers[0];
  if (!row || trigger?.on !== "webhook") return null;
  if (row.paused) return "off";
  const now = Date.now();
  const recent = (asked.get(row.id) ?? []).filter((t) => t > now - 60_000);
  if (recent.length >= HOOKS_A_MINUTE) return "busy";
  asked.set(row.id, [...recent, now]);
  const body = (sent && typeof sent === "object" && !Array.isArray(sent) ? sent : {}) as Record<string, unknown>;
  const vars = Object.fromEntries(
    trigger.fields.map((f) => {
      const v = Object.hasOwn(body, f) ? body[f] : "";
      return [f, (typeof v === "string" ? v : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 10_000)];
    }),
  );
  let run: AutomationRun | null = null;
  await inLine(row.id, async () => void (run = await runAutomation(row.id, { pageId: null, vars })));
  return run;
}

/** Change what's given. Whoever changes when it runs or what it does is who it works as from then on. */
export function updateAutomation(id: string, userId: string, input: AutomationInput): Automation {
  const row = owned(id, userId);
  const was = whenOf(row);
  const when = input.when === undefined ? was : cleanWhen(input.when, defaults(userId));
  const steps = input.steps === undefined ? stepsOf(row) : cleanAutomationSteps(input.steps);
  // A view that's gone doesn't keep the rest from being changed: turning it on says so.
  const view = input.viewId === undefined ? (isPageless(when) ? null : row.view_id) : cleanView(row.database_id, input.viewId, when);
  const paused = typeof input.paused === "boolean" ? input.paused : !!row.paused;
  const redone = JSON.stringify(when) !== row.trigger || JSON.stringify(steps) !== row.steps || view !== row.view_id;
  const problem = problemOf(row.database_id, view, when, steps);
  if (problem && (redone || (row.paused && !paused))) throw new Error(problem);
  const resumed = !!row.paused && !paused;
  const moved = JSON.stringify(when) !== row.trigger;
  db.prepare("UPDATE automations SET name = ?, view_id = ?, trigger = ?, steps = ?, paused = ?, pause_reason = ?, next_run_at = ?, made = ?, failures = ?, user_id = ?, updated_at = ? WHERE id = ?").run(
    input.name === undefined ? row.name : cleanName(input.name),
    view,
    JSON.stringify(when),
    JSON.stringify(steps),
    paused ? 1 : 0,
    paused ? row.pause_reason : null,
    moved || resumed ? comingRun(when) : row.next_run_at,
    moved ? 0 : row.made,
    redone || resumed ? 0 : row.failures,
    redone ? userId : row.user_id,
    Date.now(),
    id,
  );
  return getAutomation(id, userId);
}

export function deleteAutomation(id: string, userId: string): Automation {
  const was = getAutomation(id, userId);
  db.prepare("DELETE FROM automations WHERE id = ?").run(id);
  return was;
}

/** Give a copied database (duplicate.ts) the original's automations, working as whoever copied it; `ids` maps what was copied. */
export function copyAutomations(fromId: string, toId: string, userId: string, ids: Map<string, string>, swap: (text: string) => string): void {
  const [from, to] = [listViews(fromId), listViews(toId)];
  const views = new Map(from.map((v, i) => [v.id, to[i]?.id ?? null]));
  const now = Date.now();
  for (const r of db.prepare("SELECT * FROM automations WHERE database_id = ? ORDER BY created_at, rowid").all(fromId) as unknown as Row[])
    db.prepare("INSERT INTO automations (id, database_id, user_id, name, view_id, trigger, steps, paused, pause_reason, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      randomUUID(),
      toId,
      userId,
      r.name,
      r.view_id && (views.get(r.view_id) ?? ids.get(r.view_id) ?? r.view_id),
      swap(r.trigger),
      swap(r.steps),
      r.paused,
      r.pause_reason,
      r.next_run_at,
      now,
      now,
    );
}

// ── Running ──────────────────────────────────────────────────────────────────

const ranListeners: ((run: { databaseId: string; changed: string[]; pages: boolean }) => void)[] = [];
/** Called when one has run, or turned itself off (the server nudges clients over SSE). */
export const onAutomation = (fn: (typeof ranListeners)[number]): void => void ranListeners.push(fn);
const said = (databaseId: string, changed: string[] = [], pages = false) => {
  for (const fn of ranListeners) fn({ databaseId, changed, pages });
};

/** What a page history calls it. */
const viaOf = (row: Row): string => `${row.name || "Untitled"} (automation)`;

function turnOff(row: Row, reason: string): void {
  db.prepare("UPDATE automations SET paused = 1, pause_reason = ? WHERE id = ?").run(reason, row.id);
  const database = getPage(row.database_id);
  if (database) sendNotice(database, [row.user_id], null, `This automation was turned off. ${reason}`, row.name || "Untitled automation");
  said(row.database_id);
}

/** Who it works as, unless they're gone or can't open the database any more. */
function workerOf(row: Row): User | undefined {
  const user = db.prepare("SELECT id, email, name, color, role FROM users WHERE id = ?").get(row.user_id) as User | undefined;
  return user && canAccess(getPage(row.database_id), user.id) ? user : undefined;
}

let deps: FetchDeps & { origin?: () => string } = {};
/** How it reaches out, and the address links in a webhook start with. */
export const setAutomationDeps = (d: typeof deps): void => void (deps = d);

/** Run one now, for a page or on its schedule. Resolves to how it went; never throws for what a step does. */
export async function runAutomation(id: string, on: { pageId: string | null; me?: string; now?: string; vars?: RunOn["vars"] }): Promise<AutomationRun | null> {
  const row = rowOf(id);
  const database = row && getPage(row.database_id);
  if (!row || !database || database.deleted_at !== null || database.archived_at !== null) return null;
  const user = workerOf(row);
  if (!user) {
    turnOff(row, "Whoever set it up can't open this database any more.");
    return null;
  }
  const done = nothingDone();
  const changed = new Set<string>();
  let error: string | null = null;
  const where: RunOn = { pageId: on.pageId, me: on.me, vars: on.vars, now: on.now ?? clockOf(user.id), origin: deps.origin?.(), automation: { id: row.id, name: row.name || "Untitled automation", database } };
  try {
    // One at a time, so what was done is known even when a later step fails.
    for (const step of stepsOf(row)) {
      const ran = await quietly(() => asAgent(viaOf(row), () => runSteps([step], user, where, deps)));
      where.added = ran.added;
      where.vars = ran.vars;
      for (const k of Object.keys(done) as (keyof Done)[]) done[k] += ran.done[k];
      for (const c of ran.changed) changed.add(c);
    }
  } catch (err) {
    error = (err as Error).message;
  }
  const run: AutomationRun = { id: randomUUID(), status: error ? "error" : "done", error, pageId: on.pageId, did: done, at: Date.now() };
  // Deleted while it ran: there's nothing to write it down on.
  if (rowOf(id)) {
    db.prepare("INSERT INTO automation_runs (id, automation_id, page_id, status, error, did, at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(run.id, id, run.pageId, run.status, run.error, JSON.stringify(run.did), run.at);
    db.prepare("DELETE FROM automation_runs WHERE automation_id = ? AND id NOT IN (SELECT id FROM automation_runs WHERE automation_id = ? ORDER BY at DESC, rowid DESC LIMIT ?)").run(id, id, RUNS_KEPT);
    const failures = error ? row.failures + 1 : 0;
    if (failures !== row.failures) db.prepare("UPDATE automations SET failures = ? WHERE id = ?").run(failures, id);
    if (error && failures >= MAX_FAILURES) turnOff(row, `It failed ${MAX_FAILURES} times in a row. ${error}`);
  }
  said(row.database_id, [...changed], done.added + done.edited + done.archived > 0);
  return run;
}

// One after the other for each automation, in the order things happened; a slow webhook holds up only its own.
const lines = new Map<string, Promise<unknown>>();
function inLine(id: string, run: () => Promise<unknown>): Promise<unknown> {
  const next = (lines.get(id) ?? Promise.resolve()).then(run).catch((err) => console.error("An automation couldn't run:", err));
  lines.set(id, next);
  void next.then(() => lines.get(id) === next && lines.delete(id));
  return next;
}

// ── What starts them ─────────────────────────────────────────────────────────

interface Pending {
  databaseId: string;
  userId: string;
  added: boolean;
  before: Record<string, unknown>;
  since: number;
  timer: ReturnType<typeof setTimeout>;
}
const pending = new Map<string, Pending>();

const watching = (databaseId: string) => db.prepare("SELECT * FROM automations WHERE database_id = ? AND paused = 0 AND next_run_at IS NULL").all(databaseId) as unknown as Row[];

/** Edits to a page are gathered for a few seconds: one undone within them never happened. */
function note(e: RowEvent): void {
  const had = pending.get(e.rowId);
  if (!had && !watching(e.databaseId).length) return;
  if (had) clearTimeout(had.timer);
  const now = Date.now();
  const since = had?.since ?? now;
  const wait = Math.max(0, Math.min(SETTLE_MS, since + LONGEST_MS - now));
  const timer = setTimeout(() => settle(e.rowId), wait);
  timer.unref();
  // It moved to another database meanwhile: only what happened there counts.
  const same = had?.databaseId === e.databaseId ? had : undefined;
  pending.set(e.rowId, { databaseId: e.databaseId, userId: e.userId, added: !!same?.added || !!e.added, before: { ...e.before, ...same?.before }, since, timer });
}
onRowEvent(note);

function happened(t: Trigger, page: PageRow, p: Pending, edited: Set<string>, row: () => QRow, props: Map<string, QProperty>, now: Date): boolean {
  if (t.on === "added") return p.added;
  if (t.on !== "edited") return false;
  if (t.property === ANY) return edited.size > 0;
  const prop = props.get(t.property);
  if (!prop) return false;
  if (t.op === undefined) return edited.has(prop.id);
  // A page that's added with the property already so counts as set to it.
  const touched = edited.has(prop.id) || (p.added && (prop.id === TITLE.id ? !!page.title : storedRowValues(page.id)[prop.id] !== undefined));
  const rule = { propertyId: prop.id, op: t.op, value: t.value };
  return touched && isComplete(prop, rule) && matchesFilter(row(), prop, rule, now);
}

/** The few seconds are up: run what this page's changes start. */
function settle(rowId: string): Promise<unknown> {
  const p = pending.get(rowId);
  if (!p) return Promise.resolve();
  clearTimeout(p.timer);
  pending.delete(rowId);
  const page = getPage(rowId);
  if (!page || page.parent_id !== p.databaseId || page.deleted_at !== null || page.archived_at !== null) return Promise.resolve();
  const stored = storedRowValues(rowId);
  const edited = new Set(Object.entries(p.before).filter(([id, was]) => JSON.stringify((id === TITLE.id ? page.title : stored[id]) ?? null) !== JSON.stringify(was ?? null)).map(([id]) => id));
  if (!p.added && !edited.size) return Promise.resolve();
  const props = new Map(propsOf(p.databaseId).map((x) => [x.id, x]));
  const runs = watching(p.databaseId).map((auto) => {
    const when = whenOf(auto);
    const problem = problemOf(p.databaseId, auto.view_id, when, stepsOf(auto));
    if (problem) return turnOff(auto, `${problem}.`);
    const now = new Date(clockOf(auto.user_id));
    let values: QRow | undefined;
    const row = () => (values ??= { id: page.id, title: page.title, position: page.position, createdAt: page.created_at, values: rowValues(page.id, auto.user_id) as QRow["values"] });
    const hits = when.triggers.map((t) => happened(t, page, p, edited, row, props, now));
    if (!(when.match === "all" ? hits.length && hits.every(Boolean) : hits.some(Boolean))) return undefined;
    if (auto.view_id) {
      const { filters, filterMode, advancedFilter } = viewOf(p.databaseId, auto.view_id)!.config;
      if (!applyView([row()], [...props.values()], { filters, filterMode, advancedFilter, sorts: [] }, undefined, now).length) return undefined;
    }
    return inLine(auto.id, () => runAutomation(auto.id, { pageId: rowId, me: p.userId }));
  });
  return Promise.all(runs);
}

/** Run everything that's waiting now, and wait for it: when the server stops, and in tests. */
export async function settleAutomations(): Promise<void> {
  await Promise.all([...pending.keys()].map(settle));
  await Promise.all([...lines.values()]);
}

/** Run the schedules whose time has come. After the server was off, one missed several times runs once, for the last. */
export function fireAutomations(now = Date.now()): Promise<unknown>[] {
  const due = db.prepare("SELECT * FROM automations WHERE paused = 0 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at").all(now) as unknown as Row[];
  return due.flatMap((row) => {
    const repeat = scheduleOf(whenOf(row))!;
    const made = row.made + 1;
    const next = nextRepeat(repeat, now, made);
    // Moved on first: one that can't run isn't tried again every few seconds. Its last time turns it off.
    db.prepare("UPDATE automations SET next_run_at = ?, made = ?, paused = ?, pause_reason = ? WHERE id = ?").run(next, made, next === null ? 1 : 0, next === null ? "It ran for the last time." : null, row.id);
    const at = clockIn(repeat.zone, lastDue(repeat, row.next_run_at!, now));
    return [inLine(row.id, () => runAutomation(row.id, { pageId: null, now: at }))];
  });
}

export function startAutomations(): () => void {
  const timer = setInterval(() => {
    try {
      fireAutomations();
    } catch (err) {
      console.error("Couldn't run the automations that are due:", err);
    }
  }, 10_000);
  timer.unref();
  return () => clearInterval(timer);
}
