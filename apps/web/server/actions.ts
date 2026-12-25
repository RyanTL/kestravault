import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import type { User } from "./auth.ts";
import { parseRichTitle, plainTitle } from "../shared/mention.ts";
import { STEP_KINDS, TITLE_KEY, cleanSteps, fillId, fillText, isServerStep, mapWhich, stepProblem, type ActionValue, type RunContext, type Step, type StepOf, type VarValue, type Which } from "../shared/actions.ts";
import { isDateText } from "../shared/dbdate.ts";
import { formatId, idPrefix, isPeople, isReadOnly, isTextLike } from "../shared/dbschema.ts";
import { filesOf } from "../shared/dbfiles.ts";
import { readPlace } from "../shared/place.ts";
import { previewFormula, type FormulaContext, type FormulaProperty, type FormulaRow } from "../shared/dbformula.ts";
import { RELATIVE_DATES, TITLE, applyView, effectiveType, filterOps, resolveDate, type QFilter, type QRow } from "../shared/dbquery.ts";
import { readDatabases } from "../shared/html.ts";
import { htmlMarkdown, mapButtons, mapHtml } from "../shared/markdown.ts";
import { children, findProperty, idNumber, toStored } from "./agentValues.ts";
import { createRow, formatValue, getDatabase, isDatabase, listProperties, rowValues, setRowValues, titleName, type Property, type PropertyValue } from "./databases.ts";
import { archivePage, canAccess, getPage, listVisible, mentionLabel, resolveMentionUsers, updatePage, useStepWords, type PageRow } from "./pages.ts";
import { postOut, type FetchDeps } from "./publicFetch.ts";
import { clockOf } from "./routines.ts";
import { createRowFromTemplate, listTemplates } from "./templates.ts";

// ── What buttons do ──────────────────────────────────────────────────────────
// The steps of a button (shared/actions.ts) that change the workspace, done as
// whoever clicked it: they can do no more through a button than by hand. The
// same steps are what an agent writes in a <button> tag, by name; they're kept
// by id.

type Json = Record<string, unknown>;

export const userName = (id: string): string | undefined => (db.prepare("SELECT name FROM users WHERE id = ?").get(id) as { name: string } | undefined)?.name;
const liveIn = (databaseId: string, page: PageRow | undefined): page is PageRow => !!page && page.parent_id === databaseId && page.deleted_at === null && page.archived_at === null;

// ── Values ───────────────────────────────────────────────────────────────────

/** The page a formula in a step reads: a row's properties, and the button's variables as if they were properties too. */
function formulaPage(page: PageRow | undefined, userId: string, vars: Record<string, VarValue>): { props: FormulaProperty[]; row: FormulaRow; ctx: FormulaContext } {
  const parent = page?.parent_id && isDatabase(page.parent_id) && canAccess(getPage(page.parent_id), userId) ? page.parent_id : null;
  const own = parent ? listProperties(parent).filter((p) => !(p.name in vars)) : [];
  const values: Record<string, unknown> = page && parent ? { ...rowValues(page.id, userId) } : {};
  const extra = Object.entries(vars).map(([name, value]): FormulaProperty => {
    values[`var:${name}`] = value;
    const type = typeof value === "number" ? "number" : typeof value === "boolean" ? "checkbox" : isDateText(value) ? "date" : "text";
    return { id: `var:${name}`, name, type, options: [] };
  });
  return {
    props: [...own, ...extra],
    row: { id: page?.id ?? "", title: page?.title ?? "", values },
    ctx: { ...(parent ? { titleName: titleName(parent) } : {}), names: (id) => userName(id) ?? (getPage(id)?.title || "Untitled") },
  };
}

function runFormula(formula: string, page: PageRow | undefined, userId: string, run: RunContext): VarValue | undefined {
  const { props, row, ctx } = formulaPage(page, userId, run.vars);
  const { value, error } = previewFormula(formula, props, row, { ...ctx, now: new Date(run.now) });
  if (error) throw new Error(`The formula ${formula} doesn't work: ${error}`);
  return value;
}

/** Text with mentions as plain words: "Follow up on December 23, 2026". */
function plain(markdown: string, run: RunContext, page: PageRow | undefined): string {
  return plainTitle(parseRichTitle(fillText(markdown, run)), (m) => mentionLabel(m, page)).trim();
}

/** What a step puts in a property of `row` (or of a new page): as rows store it. */
function valueFor(prop: Property, given: ActionValue, row: PageRow | undefined, user: User, run: RunContext, page: PageRow | undefined): unknown {
  if (isReadOnly(prop.type)) throw new Error(`"${prop.name}" is filled in automatically and can't be set`);
  if (given === null) return null;
  const list = prop.type === "multi_select" || prop.type === "person" || prop.type === "relation";
  const ids = (raw: string[]) => [...new Set(raw.map((id) => (prop.type === "multi_select" ? id : fillId(id, run))).filter((id): id is string => !!id))];
  const now = row ? rowValues(row.id, user.id)[prop.id] : undefined;
  if (typeof given === "object" && !Array.isArray(given)) {
    if ("toggle" in given) return now !== true;
    if ("formula" in given) {
      const is = runFormula(given.formula, row ?? page, user.id, run);
      if (is === undefined || is === "") return null;
      if (isTextLike(prop.type)) return String(is);
      if (prop.type === "relation") throw new Error(`"${prop.name}" links pages, so a formula can't fill it in`);
      if (prop.type === "select" || prop.type === "status" || prop.type === "multi_select") {
        const names = (prop.type === "multi_select" ? String(is).split(",") : [String(is)]).map((n) => n.trim().toLowerCase()).filter(Boolean);
        const found = names.map((n) => prop.options.find((o) => o.name.toLowerCase() === n)?.id);
        if (found.includes(undefined)) throw new Error(`"${prop.name}" has no option "${String(is)}"`);
        return prop.type === "multi_select" ? found : found[0];
      }
      if (prop.type === "person" || prop.type === "files" || prop.type === "place") return toStored("", prop, String(is), user);
      return prop.type === "checkbox" ? is === true || is === "true" : is;
    }
    const current = Array.isArray(now) ? now : [];
    if (!list) throw new Error(`"${prop.name}" holds one value, so there's nothing to add to`);
    if ("add" in given) return [...new Set([...current, ...ids(given.add)])];
    const gone = new Set(ids(given.remove));
    return current.filter((id) => !gone.has(id));
  }
  if (isTextLike(prop.type)) return plain(String(given), run, page);
  if (prop.type === "date" && typeof given === "string") return given === "now" ? run.now : resolveRange(given, run);
  if (prop.type === "files" || prop.type === "place") return toStored("", prop, given, user);
  if (list) return ids(Array.isArray(given) ? given : [String(given)]);
  if (prop.type === "number" && typeof given === "string") return given.trim() ? Number(given) : null;
  return given;
}
const resolveRange = (value: string, run: RunContext): string => (RELATIVE_DATES.some((d) => d.id === value) ? resolveDate(value, new Date(run.now)) : value);

// ── Running ──────────────────────────────────────────────────────────────────

export interface Done {
  added: number;
  edited: number;
  archived: number;
  notified: number;
  sent: number;
}
export const nothingDone = (): Done => ({ added: 0, edited: 0, archived: 0, notified: 0, sent: 0 });

/** Where and when steps run. An automation says who started it, since that isn't who it works as. */
export interface RunOn {
  pageId: string | null;
  now?: string;
  vars?: Record<string, VarValue>;
  added?: string | null;
  origin?: string;
  /** Who "me" is, when that's not who the steps are done as. */
  me?: string;
  automation?: { id: string; name: string; /** Its database, for a notification when no page started it. */ database: PageRow };
}

export interface RunResult {
  /** The page the last "Add page to" made. */
  added: string | null;
  vars: Record<string, VarValue>;
  /** The page's properties as people read them. */
  props: Record<string, string>;
  /** How many pages were made, changed and archived, people told and webhooks sent. */
  done: Done;
  /** Databases with something new in them. */
  changed: string[];
}

const MAX_EDITED = 2000;

function propsOf(page: PageRow | undefined, user: User): Record<string, string> {
  const parent = page?.parent_id;
  if (!page || !parent || !isDatabase(parent) || !canAccess(getPage(parent), user.id)) return {};
  const values = rowValues(page.id, user.id);
  const linked = (id: string) => getPage(id)?.title || "Untitled"; // rowValues has only rows this person can open
  return Object.fromEntries([[titleName(parent), page.title], ...listProperties(parent).map((p) => [p.name, values[p.id] === undefined ? "" : formatValue(p, values[p.id]!, (id) => userName(id) ?? "", linked)])]) as Record<string, string>;
}

/** Do the server's part of a button's steps (or an automation's), in order. One that fails stops there, saying what went wrong. */
export async function runSteps(steps: Step[], user: User, on: RunOn, deps: FetchDeps = {}): Promise<RunResult> {
  const page = on.pageId ? getPage(on.pageId) : undefined;
  if (on.pageId && !canAccess(page, user.id)) throw new Error("page not found");
  const run: RunContext = {
    now: on.now ?? clockOf(user.id),
    me: on.me ?? user.id,
    page: page?.id ?? null,
    creator: page?.created_by ?? null,
    added: on.added ?? null,
    vars: { ...on.vars },
    props: propsOf(page, user),
  };
  const done = nothingDone();
  const changed = new Set<string>();
  /** Two steps can edit the same page: it's one page edited. */
  const edited = new Set<string>();
  for (const step of steps) {
    if (!isServerStep(step)) continue;
    const problem = stepProblem(step);
    if (problem) throw new Error(problem);
    if (step.do === "variables") {
      for (const { name, value } of step.variables) {
        const is = value && typeof value === "object" && "formula" in value ? (runFormula(value.formula, page, user.id, run) ?? "") : typeof value === "string" ? plain(value, run, page) : typeof value === "number" || typeof value === "boolean" ? value : "";
        run.vars[name] = is;
      }
    } else if (step.do === "add_page") {
      run.added = addPage(step, user, run, page);
      changed.add(step.database);
      done.added++;
    } else if (step.do === "edit_pages") {
      for (const id of editPages(step, user, run, page)) edited.add(id);
      changed.add(step.database);
    } else if (step.do === "archive_pages") {
      const ids = pagesOf(step.database, step.which, user, run, page);
      for (const id of ids) archivePage(id, user.id);
      changed.add(step.database);
      done.archived += ids.length;
    } else if (step.do === "page_icon") {
      if (!page) throw new Error("page not found");
      updatePage(page.id, user.id, { icon: step.icon });
      if (page.parent_id && isDatabase(page.parent_id)) changed.add(page.parent_id);
      edited.add(page.id);
    } else if (step.do === "notify") done.notified += notify(step, user, run, page, on.automation);
    else if (step.do === "webhook") {
      await sendWebhook(step, user, run, page, on, deps);
      done.sent++;
    }
  }
  done.edited = edited.size;
  return { added: run.added, vars: run.vars, props: run.props ?? {}, done, changed: [...changed] };
}

function databaseOf(id: string, user: User): PageRow {
  const database = getPage(id);
  if (!canAccess(database, user.id) || !isDatabase(database.id) || database.deleted_at !== null || database.archived_at !== null) throw new Error("The database this uses was deleted, or you don't have access to it.");
  return database;
}

/** A step's values as rows store them, the title apart. A property that's gone is left out. */
function valuesFor(step: StepOf<"add_page" | "edit_pages">, row: PageRow | undefined, user: User, run: RunContext, page: PageRow | undefined): { title?: string; values: Record<string, unknown> } {
  const props = new Map(listProperties(step.database).map((p) => [p.id, p]));
  const values: Record<string, unknown> = {};
  let title: string | undefined;
  for (const [key, given] of Object.entries(step.values)) {
    if (key === TITLE_KEY) {
      const formula = given && typeof given === "object" && "formula" in given;
      title = formula ? String(runFormula(given.formula, row ?? page, user.id, run) ?? "").replace(/[\\@]/g, (c) => `\\${c}`) : fillText(typeof given === "string" || typeof given === "number" ? String(given) : "", run).trim();
      continue;
    }
    const prop = props.get(key);
    if (prop) values[key] = valueFor(prop, given, row, user, run, page);
  }
  return { title, values };
}

function addPage(step: StepOf<"add_page">, user: User, run: RunContext, page: PageRow | undefined): string {
  databaseOf(step.database, user);
  const { title, values } = valuesFor(step, undefined, user, run, page);
  const template = step.template && listTemplates(step.database).some((t) => t.id === step.template) ? step.template : null;
  const input = { title: title ? plainTitle(parseRichTitle(title), (m) => mentionLabel(m, page)) : "", values, now: run.now };
  const row = template ? createRowFromTemplate(step.database, user.id, template, input) : createRow(step.database, user.id, input);
  // A mention in the title stays one.
  if (title && /@\[/.test(title)) updatePage(row.id, user.id, { titleMd: title });
  return row.id;
}

/** The pages of a database a step is about. */
function pagesOf(databaseId: string, which: Which, user: User, run: RunContext, page: PageRow | undefined): string[] {
  databaseOf(databaseId, user);
  let ids: string[];
  if (which === "this") {
    if (!liveIn(databaseId, page)) throw new Error("This page isn't in the database it's meant to change.");
    ids = [page.id];
  } else {
    const rows = children(databaseId, user);
    if (which === "all") ids = rows.map((r) => r.id);
    else {
      const dto = getDatabase(databaseId, user.id);
      const all = rows.map((r): QRow => ({ id: r.id, title: r.title, position: r.position, createdAt: r.created_at, values: (dto.values[r.id] ?? {}) as QRow["values"] }));
      ids = applyView(all, dto.properties, { filters: [], sorts: [], advancedFilter: which }, undefined, new Date(run.now)).map((r) => r.id);
    }
  }
  if (ids.length > MAX_EDITED) throw new Error(`This would change ${ids.length} pages at once; it can change up to ${MAX_EDITED}.`);
  return ids;
}

function editPages(step: StepOf<"edit_pages">, user: User, run: RunContext, page: PageRow | undefined): string[] {
  const ids = pagesOf(step.database, step.which, user, run, page);
  // Everything is worked out before anything changes, so a mistake doesn't leave half of them edited.
  const edits = ids.map((id) => ({ id, ...valuesFor(step, getPage(id), user, run, page) }));
  for (const { id, title, values } of edits) {
    if (Object.keys(values).length) setRowValues(id, user.id, values);
    if (title !== undefined) updatePage(id, user.id, { titleMd: title });
  }
  return ids;
}

const noticeListeners: ((pageId: string) => void)[] = [];
/** Someone was sent a notification (for the live Inbox nudge). */
export const onNotice = (fn: (pageId: string) => void): void => void noticeListeners.push(fn);

function notify(step: StepOf<"notify">, user: User, run: RunContext, from: PageRow | undefined, automation: RunOn["automation"]): number {
  const page = from ?? automation?.database;
  if (!page) throw new Error("page not found");
  const message = plain(step.message, run, page).trim();
  return sendNotice(page, step.people.map((id) => fillId(id, run)), automation ? null : user.id, message, automation?.name);
}

/** Tell people about a page in their Inbox: those of them who can open it. `by` is null when nobody is named; `via` is the automation that did. */
export function sendNotice(page: PageRow, ids: (string | null | undefined)[], by: string | null, message: string, via?: string): number {
  const people = [...new Set(ids)].filter((id): id is string => !!id && userName(id) !== undefined && canAccess(page, id));
  const add = db.prepare("INSERT INTO action_notices (id, page_id, user_id, by_user, message, created_at, via) VALUES (?, ?, ?, ?, ?, ?, ?)");
  for (const id of people) add.run(randomUUID(), page.id, id, by, message, Date.now(), via ?? null);
  if (people.length) for (const fn of noticeListeners) fn(page.id);
  return people.length;
}

/** What buttons told a person, newest first, for their Inbox. */
export function inboxNotices(userId: string, limit = 50) {
  const rows = db
    .prepare(
      `SELECT n.*, p.title, p.icon FROM action_notices n JOIN pages p ON p.id = n.page_id
       WHERE n.user_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NULL ORDER BY n.created_at DESC LIMIT ?`,
    )
    .all(userId, limit) as { id: string; page_id: string; by_user: string | null; via: string | null; message: string; created_at: number; title: string; icon: string | null }[];
  return rows
    .filter((n) => canAccess(getPage(n.page_id), userId))
    .map((n) => ({ kind: "notice" as const, id: n.id, pageId: n.page_id, pageTitle: n.title, pageIcon: n.icon, blockId: null, quote: null, userId: n.by_user, via: n.via, body: n.message, createdAt: n.created_at, resolvedAt: null }));
}

async function sendWebhook(step: StepOf<"webhook">, user: User, run: RunContext, page: PageRow | undefined, on: RunOn, deps: FetchDeps): Promise<void> {
  const parent = page?.parent_id && isDatabase(page.parent_id) ? page.parent_id : null;
  const properties = page && parent && canAccess(getPage(parent), user.id) ? namedValues(listProperties(parent), rowValues(page.id, user.id)) : undefined;
  const body = JSON.stringify({
    source: on.automation ? { type: "automation", id: on.automation.id, name: on.automation.name } : { type: "button", user: { id: user.id, name: user.name } },
    at: new Date().toISOString(),
    page: page ? { id: page.id, title: page.title, url: `${on.origin ?? ""}/p/${page.id}`, ...(properties ? { properties } : {}) } : null,
    ...(Object.keys(run.vars).length ? { variables: run.vars } : {}),
  });
  const host = new URL(step.url).hostname;
  let status: number;
  try {
    status = await postOut(step.url, body, { "Content-Type": "application/json", ...step.headers }, deps);
  } catch (err) {
    const why = (err as Error).message;
    throw new Error(/^blocked/.test(why) ? `The webhook to ${host} wasn't sent: it's an address on a private network. The server's owner can allow it with KV_WEBHOOK_HOSTS.` : `The webhook to ${host} wasn't sent (${why}).`);
  }
  if (status < 200 || status >= 300) throw new Error(`The webhook's address, ${host}, answered with an error (${status}).`);
}

/** Values as people read them, by property name. */
function namedValues(props: Property[], values: Record<string, PropertyValue>): Json {
  const out: Json = {};
  for (const p of props) if (values[p.id] !== undefined) out[p.name] = nameValue(p, values[p.id]!);
  return out;
}

// ── Names and ids ────────────────────────────────────────────────────────────

const LATER_IDS = new Set(["me", "creator", "this", "new"]);

/** A stored value with its options and people by name. A linked row stays an id: titles aren't unique. */
function nameValue(prop: Property, value: PropertyValue): unknown {
  const name = (id: string) =>
    isPeople(prop.type) ? (LATER_IDS.has(id) ? id : (userName(id) ?? id)) : (prop.options.find((o) => o.id === id)?.name ?? id);
  if (prop.type === "select" || prop.type === "status") return name(String(value));
  if ((prop.type === "multi_select" || prop.type === "person") && Array.isArray(value)) return value.map(name);
  if (prop.type === "created_by" || prop.type === "last_edited_by") return name(Array.isArray(value) ? value[0]! : String(value));
  if (prop.type === "files") return filesOf(value);
  if (prop.type === "place") return readPlace(value);
  if (prop.type === "unique_id") return formatId(Number(value), idPrefix(prop));
  return value;
}

/** A condition about a database's property, by names. */
export function readableRule(databaseId: string, f: QFilter): { property: string; op: string; value?: unknown } {
  const prop = listProperties(databaseId).find((p) => p.id === f.propertyId);
  const value = f.value === null || f.value === undefined || !prop ? f.value : Array.isArray(f.value) && (prop.type === "select" || prop.type === "status") ? f.value.map((v) => nameValue(prop, v)) : nameValue(prop, f.value as PropertyValue);
  return { property: f.propertyId === TITLE.id ? titleName(databaseId) : (prop?.name ?? f.propertyId), op: f.op, value };
}

/** Steps as an agent reads them: databases by id and name, properties, options and people by name. `source` is the page they're on, as private as the names may be. */
export function readableSteps(steps: Step[], source: PageRow | undefined): unknown[] {
  return steps.map((s): unknown => {
    if (s.do === "notify") return { ...s, people: s.people.map((id) => (LATER_IDS.has(id) ? id : (userName(id) ?? id))) };
    if (s.do !== "add_page" && s.do !== "edit_pages" && s.do !== "archive_pages") return s;
    const database = s.database ? getPage(s.database) : undefined;
    if (!database || !isDatabase(database.id) || (database.private_owner !== null && database.private_owner !== source?.private_owner)) return s;
    const props = new Map(listProperties(database.id).map((p) => [p.id, p]));
    const titled = titleName(database.id);
    const values: Json = {};
    for (const [key, v] of Object.entries(s.do === "archive_pages" ? {} : s.values)) {
      const prop = props.get(key);
      const name = (x: PropertyValue) => (prop ? nameValue(prop, x) : x);
      values[key === TITLE_KEY ? titled : (prop?.name ?? key)] =
        v && typeof v === "object" && !Array.isArray(v) ? ("add" in v ? { add: name(v.add) } : "remove" in v ? { remove: name(v.remove) } : v) : v === null ? v : name(v);
    }
    const template = s.do === "add_page" && s.template ? listTemplates(database.id).find((t) => t.id === s.template) : undefined;
    const { do: kind, database: id, ...rest } = s;
    return {
      do: kind,
      database: id,
      database_title: database.title || "Untitled",
      ...rest,
      ...(template?.title ? { template: template.title } : {}),
      ...(s.do !== "add_page"
        ? {
            which: mapWhich(s.which, (f) => readableRule(database.id, f) as unknown as QFilter),
          }
        : {}),
      ...(s.do === "archive_pages" ? {} : { values }),
    };
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A page an agent named by id or title, among those this person can open. */
function pageNamed(key: string, user: User, locked: Set<string>, databases: boolean): string {
  const id = /([0-9a-f]{8}-[0-9a-f-]{27})\/?$/i.exec(key)?.[1] ?? key;
  if (UUID.test(id)) return id;
  const named = listVisible(user.id).filter((p) => (!databases || p.is_database) && !locked.has(p.id) && p.title.trim().toLowerCase() === key.trim().toLowerCase());
  const what = databases ? "database" : "page";
  if (named.length > 1) throw new Error(`several ${what}s are called "${key}"; use an id: ${named.slice(0, 5).map((p) => p.id).join(", ")}`);
  if (!named[0]) throw new Error(`there's no ${what} called "${key}"`);
  return named[0].id;
}

/** A value an agent wrote, with names as ids. What only the click knows ("today", "me", a formula) stays. */
function idValue(databaseId: string, prop: Property, value: ActionValue, user: User): ActionValue {
  if (value === null || (typeof value === "object" && !Array.isArray(value) && ("formula" in value || "toggle" in value))) return value;
  const list = (names: string[]): string[] => {
    const known = names.filter((n) => LATER_IDS.has(n) && (prop.type === "person" || prop.type === "relation"));
    const rest = names.filter((n) => !known.includes(n));
    return [...known, ...(rest.length ? (toStored(databaseId, prop, rest, user) as string[]) : [])];
  };
  if (typeof value === "object" && !Array.isArray(value)) return "add" in value ? { add: list(value.add) } : "remove" in value ? { remove: list(value.remove) } : value;
  if (prop.type === "multi_select" || prop.type === "person" || prop.type === "relation") return list(Array.isArray(value) ? value : String(value).split(",").map((s) => s.trim()).filter(Boolean));
  if (prop.type === "date" && typeof value === "string" && (value === "now" || RELATIVE_DATES.some((d) => d.id === value))) return value;
  return toStored(databaseId, prop, value, user) as ActionValue;
}

/** A condition an agent wrote about a database's property, by id. */
export function idRule(databaseId: string, f: QFilter, user: User): QFilter {
  const key = f.propertyId.toLowerCase();
  const prop = key === TITLE_KEY || key === titleName(databaseId).toLowerCase() ? { ...TITLE } : findProperty(listProperties(databaseId), f.propertyId);
  const ops = filterOps(prop.type, prop.config);
  const op = ops.find((o) => o.op === f.op);
  if (!op) throw new Error(`"${f.op}" isn't a condition for "${prop.name}"; use ${ops.map((o) => o.op).join(", ")}`);
  const names = f.value !== null && f.value !== undefined && prop.id !== TITLE.id && ["select", "status", "multi_select", "person", "relation"].includes(effectiveType(prop)) && op.needsValue;
  if (prop.type === "unique_id" && typeof f.value === "string") return { ...f, propertyId: prop.id, value: idNumber(f.value) };
  if (!names) return { ...f, propertyId: prop.id };
  const ids = toStored(databaseId, { ...prop, type: effectiveType(prop) } as Property, f.value, user);
  return { ...f, propertyId: prop.id, value: Array.isArray(ids) ? (ids.length === 1 ? ids[0]! : (ids as string[])) : (ids as string) };
}

/** Steps an agent wrote, kept by id; says what it got wrong. */
export function idSteps(raw: unknown, user: User, locked: Set<string>): Step[] {
  if (!Array.isArray(raw)) throw new Error("its steps must be a JSON list");
  for (const s of raw as Json[])
    if (!s || !(STEP_KINDS as unknown[]).includes(s.do)) throw new Error(`${s?.do ? `"${String(s.do)}" isn't a step` : 'each step needs a "do"'}; steps are ${STEP_KINDS.join(", ")}`);
  return cleanSteps(raw).map((s): Step => {
    if (s.do === "notify") return { ...s, people: s.people.map((who) => (LATER_IDS.has(who) ? who : personNamed(who))) };
    if (s.do === "open") return s.page && !LATER_IDS.has(s.page) ? { ...s, page: pageNamed(s.page, user, locked, false) } : s;
    if ((s.do !== "add_page" && s.do !== "edit_pages" && s.do !== "archive_pages") || !s.database) return s;
    const id = pageNamed(s.database, user, locked, true);
    const page = getPage(id);
    // One this person can't open (someone else's button) stays as it is.
    if (!canAccess(page, user.id) || !isDatabase(id) || locked.has(id)) return { ...s, database: id };
    const props = listProperties(id);
    const titled = titleName(id).toLowerCase();
    const isTitle = (key: string) => key.toLowerCase() === TITLE_KEY || key.toLowerCase() === titled;
    const values: Record<string, ActionValue> = {};
    for (const [key, v] of Object.entries(s.do === "archive_pages" ? {} : s.values)) {
      if (isTitle(key)) values[TITLE_KEY] = v;
      else if (UUID.test(key) && !props.some((p) => p.id === key)) continue; // a property that was deleted
      else {
        const prop = findProperty(props, key);
        values[prop.id] = idValue(id, prop, v, user);
      }
    }
    if (s.do === "add_page") {
      if (!s.template) return { ...s, database: id, values };
      const wanted = s.template;
      const template = listTemplates(id).find((t) => t.id === wanted || t.title.trim().toLowerCase() === wanted.trim().toLowerCase());
      if (!template && !UUID.test(wanted)) throw new Error(`"${page.title}" has no template called "${wanted}"`);
      return { ...s, database: id, template: template?.id ?? wanted, values };
    }
    const which = mapWhich(s.which, (f) => idRule(id, f, user));
    return s.do === "archive_pages" ? { ...s, database: id, which } : { ...s, database: id, which, values };
  });
}

export function personNamed(who: string): string {
  const key = who.trim().toLowerCase();
  const found = (db.prepare("SELECT id, name, email FROM users").all() as { id: string; name: string; email: string }[]).filter((u) => u.id === who || u.email.toLowerCase() === key || u.name.trim().toLowerCase() === key);
  if (found.length !== 1) throw new Error(found.length ? `several people are called "${who}"; use their email` : `nobody here is called "${who}"`);
  return found[0]!.id;
}

// An invisible mark that keeps what's inside a button from being settled with the rest of the page.
const HELD = "\u2063";
const LATER_TARGET = /\]\((date:today|date:now|user:me)\)/g;

/**
 * Markdown an agent wrote, ready to keep: people by id, "today" as the day it
 * is and "me" as whose agent it is, and the steps of its buttons by id. In a
 * template (`later`) they wait for a row to be made from it.
 */
export function settleMarkdown(given: string, user: User, locked: Set<string> = new Set(), later = false): string {
  const markdown = mapHtml(given, (b) => {
    const ids = (written: string | undefined) =>
      readDatabases(written)
        .map((key) => {
          try {
            return pageNamed(key, user, locked, true);
          } catch (err) {
            throw new Error(`the HTML block "${b.name}" can't be saved: ${(err as Error).message}`);
          }
        })
        .join(", ");
    return htmlMarkdown({ ...b, reads: ids(b.reads), edits: ids(b.edits) });
  });
  const buttons = mapButtons(markdown, (json, label) => {
    try {
      const steps = json ? idSteps(JSON.parse(json), user, locked) : [];
      return JSON.parse(JSON.stringify(steps).replace(LATER_TARGET, (_all, target: string) => `](${HELD}${target})`)) as unknown[];
    } catch (err) {
      throw new Error(`the button "${label}" can't be saved: ${err instanceof SyntaxError ? `its steps aren't valid JSON (${err.message})` : (err as Error).message}`);
    }
  });
  const run = { now: clockOf(user.id), me: user.id };
  const settled = buttons.replace(LATER_TARGET, (all, target: string) => later ? all : `](${target === "user:me" ? `user:${run.me}` : `date:${target === "date:now" ? run.now : run.now.slice(0, 10)}`})`);
  return resolveMentionUsers(settled).replaceAll(`](${HELD}`, "](");
}

useStepWords(readableSteps);
