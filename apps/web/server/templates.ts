import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { db } from "./db.ts";
import type { User } from "./auth.ts";
import { FRAGMENT, canAccess, cleanIcon, compactDoc, docName, docToMarkdown, getPage, loadDoc, mentionLabel, onPageChange, storeDoc, updatePage, type PageRow } from "./pages.ts";
import { appendMarkdown, replaceWithMarkdown } from "./markdown.ts";
import { createRow, isDatabase, listProperties, normalizeValue, type Property, type PropertyValue } from "./databases.ts";
import { clockIn, clockOf, timeZoneOf } from "./routines.ts";
import { quietly } from "./rowEvents.ts";
import { fillText, settleMention, type RunContext } from "../shared/actions.ts";
import { addDays } from "../shared/dbdate.ts";
import { mentionOf } from "../shared/docmarkdown.ts";
import { hasMention, parseRichTitle, plainTitle } from "../shared/mention.ts";
import { cleanRepeat, lastDue, nextRepeat, type Repeat } from "../shared/repeat.ts";

// ── Templates for new rows ───────────────────────────────────────────────────
// database templates: the New button's ▾ lists them, and a new row
// made from one starts with its title, icon, property values and body. One
// can be the database's default, which the New button uses. A template's body
// is a Yjs document of its own ("template:<id>" in docs), edited in the app
// like a page; making a row copies its blocks into the new page's document.
//
// A template can hold what's only known when a row is made from it: a date
// that's "today" or "now" and the person who makes it ("me"), in its values,
// and as mentions in its title and body. And it can add rows by itself, every
// so often (shared/repeat.ts): fireRepeats, once their time has come.

export interface Template {
  id: string;
  title: string;
  /** The title with @-mentions, when it has any. */
  titleMd: string | null;
  icon: string | null;
  /** Property values by property id, stored like db_values (option ids, person ids, row ids); a date can be "today" or "now", a person "me". */
  values: Record<string, PropertyValue>;
  position: number;
  /** When it adds a row by itself, and when the next one comes. */
  repeat: Repeat | null;
  repeatNext: number | null;
}

interface TemplateRow {
  created_by: string | null;
  id: string;
  database_id: string;
  title: string;
  icon: string | null;
  props: string;
  position: number;
  deleted_at: number | null;
  title_md: string | null;
  repeat: string | null;
  repeat_by: string | null;
  repeat_next: number | null;
  repeat_made: number;
}

export const templateDocName = (id: string): string => `template:${id}`;
export const templateIdFromDoc = (name: string): string | undefined =>
  name.startsWith("template:") ? name.slice(9) : undefined;

/** Edit a template body's live document, or read its current state (index.ts plugs in the collaboration server). */
export interface TemplateDocs {
  edit: (name: string, user: User, edit: (fragment: Y.XmlFragment) => void) => Promise<void>;
  read: (name: string) => Uint8Array | null;
}
// Without a collaboration server (tests, scripts): straight to the stored document.
let docs: TemplateDocs = {
  edit: async (name, _user, edit) => {
    const doc = new Y.Doc();
    try {
      const data = loadDoc(name);
      if (data) Y.applyUpdate(doc, data);
      edit(doc.getXmlFragment(FRAGMENT));
      db.prepare("INSERT INTO docs (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data").run(
        name,
        Y.encodeStateAsUpdate(doc),
      );
    } finally {
      doc.destroy();
    }
  },
  read: loadDoc,
};
export const useTemplateDocs = (impl: TemplateDocs): void => void (docs = impl);

const MAX_TEMPLATES = 100;

/** A value a template holds, checked like a row's; "today", "now" and "me" wait for the row. */
function templateValue(prop: Property, value: unknown, userId?: string): PropertyValue | null {
  if (prop.type === "date" && (value === "today" || value === "now")) return value;
  if (prop.type === "person" && Array.isArray(value) && value.includes("me")) {
    const others = value.filter((id) => id !== "me");
    return ["me", ...(others.length ? ((normalizeValue(prop, others, userId) as string[] | null) ?? []) : [])];
  }
  return normalizeValue(prop, value, userId);
}

function toTemplate(r: TemplateRow): Template {
  // Values for properties since deleted, or options since removed, drop out.
  const props = new Map(listProperties(r.database_id).map((p) => [p.id, p]));
  const values: Record<string, PropertyValue> = {};
  for (const [pid, value] of Object.entries(JSON.parse(r.props) as Record<string, PropertyValue>)) {
    const prop = props.get(pid);
    if (!prop || prop.type === "relation" || prop.type === "person") {
      if (prop) values[pid] = value; // checked against the reader when a row is made
      continue;
    }
    try {
      const v = templateValue(prop, value);
      if (v !== null) values[pid] = v;
    } catch {
      /* no longer a valid value */
    }
  }
  return {
    id: r.id,
    title: r.title,
    titleMd: r.title_md,
    icon: r.icon,
    values,
    position: r.position,
    repeat: r.repeat ? (JSON.parse(r.repeat) as Repeat) : null,
    repeatNext: r.repeat ? r.repeat_next : null,
  };
}

/** The database page, if this user can see it. */
function requireDatabase(id: string, userId: string): PageRow {
  const page = getPage(id);
  if (!canAccess(page, userId) || !isDatabase(page.id)) throw new Error("database not found");
  return page;
}

const rowOf = (databaseId: string, templateId: string): TemplateRow | undefined =>
  db.prepare("SELECT * FROM db_templates WHERE id = ? AND database_id = ?").get(templateId, databaseId) as TemplateRow | undefined;

function requireTemplate(databaseId: string, templateId: string, opts: { deleted?: boolean } = {}): TemplateRow {
  const row = typeof templateId === "string" ? rowOf(databaseId, templateId) : undefined;
  if (!row || (row.deleted_at !== null && !opts.deleted)) throw new Error("template not found");
  return row;
}

/** A database's templates, in menu order. `deleted: true` lists only the ones taken out of the menu. */
export function listTemplates(databaseId: string, opts: { deleted?: boolean } = {}): Template[] {
  return (
    db
      .prepare(`SELECT * FROM db_templates WHERE database_id = ? AND deleted_at IS ${opts.deleted ? "NOT " : ""}NULL ORDER BY position, rowid`)
      .all(databaseId) as unknown as TemplateRow[]
  ).map(toTemplate);
}

/** The template the New button uses, or null for an empty page. */
export function defaultTemplateId(databaseId: string): string | null {
  const row = db.prepare("SELECT default_template FROM databases WHERE page_id = ?").get(databaseId) as
    | { default_template: string | null }
    | undefined;
  const id = row?.default_template ?? null;
  return id && rowOf(databaseId, id)?.deleted_at === null ? id : null;
}

/** What GET /api/databases/:id adds for the New button's menu. */
export function templatesOf(databaseId: string): { templates: Template[]; defaultTemplate: string | null } {
  return { templates: listTemplates(databaseId), defaultTemplate: defaultTemplateId(databaseId) };
}

/** Validate template values (by property id) the way a row's are; null clears one. */
function cleanValues(databaseId: string, raw: unknown, userId: string): Record<string, PropertyValue> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("values must be an object of property ids");
  const props = new Map(listProperties(databaseId).map((p) => [p.id, p]));
  const out: Record<string, PropertyValue> = {};
  for (const [pid, value] of Object.entries(raw as Record<string, unknown>)) {
    const prop = props.get(pid);
    if (!prop) throw new Error("property not found");
    const v = templateValue(prop, value, userId);
    if (v !== null) out[pid] = v;
  }
  return out;
}

function cleanTitle(raw: unknown): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") throw new Error("title must be text");
  return raw.slice(0, 500);
}

/** A title with mentions as stored: its words, and the mentions in place when it has any. */
function cleanTitleMd(raw: unknown, page: PageRow): { title: string; titleMd: string | null } {
  if (typeof raw !== "string") throw new Error("title must be text");
  const parts = parseRichTitle(raw.slice(0, 2000));
  return { title: plainTitle(parts, (m) => mentionLabel(m, page)).slice(0, 500), titleMd: hasMention(parts) ? raw.slice(0, 2000) : null };
}

function iconOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const icon = cleanIcon(raw);
  if (!icon) throw new Error("invalid icon");
  return icon;
}

export async function createTemplate(
  databaseId: string,
  user: User,
  input: { title?: unknown; titleMd?: unknown; icon?: unknown; values?: unknown; markdown?: string; isDefault?: boolean; repeat?: unknown },
): Promise<Template> {
  const page = requireDatabase(databaseId, user.id);
  const count = (db.prepare("SELECT COUNT(*) AS n FROM db_templates WHERE database_id = ? AND deleted_at IS NULL").get(databaseId) as { n: number }).n;
  if (count >= MAX_TEMPLATES) throw new Error(`a database holds at most ${MAX_TEMPLATES} templates`);
  const id = randomUUID();
  const values = cleanValues(databaseId, input.values, user.id);
  const { title, titleMd } = typeof input.titleMd === "string" ? cleanTitleMd(input.titleMd, page) : { title: cleanTitle(input.title), titleMd: null };
  const repeat = repeatFrom(input.repeat, user.id);
  const max = (db.prepare("SELECT MAX(position) AS m FROM db_templates WHERE database_id = ?").get(databaseId) as { m: number | null }).m;
  db.prepare(
    "INSERT INTO db_templates (id, database_id, title, title_md, icon, props, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(id, databaseId, title, titleMd, iconOf(input.icon), JSON.stringify(values), (max ?? 0) + 1, user.id, Date.now());
  setRepeat(id, repeat, user.id);
  if (input.isDefault) setDefaultTemplate(databaseId, user.id, id);
  if (input.markdown?.trim()) await setTemplateBody(databaseId, id, user, input.markdown);
  return toTemplate(requireTemplate(databaseId, id));
}

export function updateTemplate(
  databaseId: string,
  templateId: string,
  userId: string,
  patch: { title?: unknown; titleMd?: unknown; icon?: unknown; values?: unknown; position?: unknown; restore?: boolean; repeat?: unknown },
): Template {
  const page = requireDatabase(databaseId, userId);
  const row = requireTemplate(databaseId, templateId, { deleted: patch.restore === true });
  const repeat = patch.repeat === undefined ? undefined : repeatFrom(patch.repeat, userId);
  if (patch.restore) {
    db.prepare("UPDATE db_templates SET deleted_at = NULL WHERE id = ?").run(row.id);
    // Back in the menu, it goes on from now: what was due while it was gone isn't added.
    if (row.repeat) moveOn(row, Date.now(), row.repeat_made);
  }
  if (typeof patch.titleMd === "string") {
    const { title, titleMd } = cleanTitleMd(patch.titleMd, page);
    db.prepare("UPDATE db_templates SET title = ?, title_md = ? WHERE id = ?").run(title, titleMd, row.id);
  } else if (patch.title !== undefined) db.prepare("UPDATE db_templates SET title = ?, title_md = NULL WHERE id = ?").run(cleanTitle(patch.title), row.id);
  if (repeat !== undefined) setRepeat(row.id, repeat, userId);
  if (patch.icon !== undefined) db.prepare("UPDATE db_templates SET icon = ? WHERE id = ?").run(iconOf(patch.icon), row.id);
  if (patch.values !== undefined) {
    // Merged into the values it has; null clears one.
    if (typeof patch.values !== "object" || patch.values === null || Array.isArray(patch.values))
      throw new Error("values must be an object of property ids");
    const next = JSON.parse(row.props) as Record<string, PropertyValue>;
    for (const [pid, v] of Object.entries(patch.values as Record<string, unknown>)) {
      const cleaned = cleanValues(databaseId, { [pid]: v }, userId)[pid];
      if (cleaned === undefined) delete next[pid];
      else next[pid] = cleaned;
    }
    db.prepare("UPDATE db_templates SET props = ? WHERE id = ?").run(JSON.stringify(next), row.id);
  }
  if (typeof patch.position === "number" && Number.isFinite(patch.position))
    db.prepare("UPDATE db_templates SET position = ? WHERE id = ?").run(patch.position, row.id);
  return toTemplate(requireTemplate(databaseId, row.id));
}

/** Take a template out of the New menu. It's kept (and its body), so `restore` brings it back. */
export function deleteTemplate(databaseId: string, templateId: string, userId: string): void {
  requireDatabase(databaseId, userId);
  const row = requireTemplate(databaseId, templateId);
  db.prepare("UPDATE db_templates SET deleted_at = ? WHERE id = ?").run(Date.now(), row.id);
  db.prepare("UPDATE databases SET default_template = NULL WHERE page_id = ? AND default_template = ?").run(databaseId, row.id);
}

/** A copy of a template, right after it, with its body. It doesn't repeat: one of them adding rows is enough. */
export function duplicateTemplate(databaseId: string, templateId: string, userId: string): Template {
  requireDatabase(databaseId, userId);
  const row = requireTemplate(databaseId, templateId);
  const all = listTemplates(databaseId);
  if (all.length >= MAX_TEMPLATES) throw new Error(`a database holds at most ${MAX_TEMPLATES} templates`);
  const after = all[all.findIndex((t) => t.id === row.id) + 1];
  const id = randomUUID();
  db.prepare(
    "INSERT INTO db_templates (id, database_id, title, title_md, icon, props, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    id,
    databaseId,
    `${row.title || "Untitled"} (copy)`.slice(0, 500),
    row.title_md && `${row.title_md} (copy)`,
    row.icon,
    row.props,
    after ? (row.position + after.position) / 2 : row.position + 1,
    userId,
    Date.now(),
  );
  const body = templateBody(row.id);
  if (body) db.prepare("INSERT INTO docs (name, data) VALUES (?, ?)").run(templateDocName(id), body);
  return toTemplate(requireTemplate(databaseId, id));
}

/** Make a template the one the New button uses; null goes back to an empty page. */
export function setDefaultTemplate(databaseId: string, userId: string, templateId: string | null): string | null {
  requireDatabase(databaseId, userId);
  if (templateId !== null) requireTemplate(databaseId, templateId);
  db.prepare("UPDATE databases SET default_template = ? WHERE page_id = ?").run(templateId, databaseId);
  return templateId;
}

/** A template's body as Markdown, for agents. */
export function templateMarkdown(templateId: string): string {
  const state = docs.read(templateDocName(templateId));
  if (!state) return "";
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return docToMarkdown(doc);
  } finally {
    doc.destroy();
  }
}

/** Replace a template's body with Markdown (an editor open on it sees the change at once). */
export async function setTemplateBody(databaseId: string, templateId: string, user: User, markdown: string): Promise<void> {
  requireDatabase(databaseId, user.id);
  requireTemplate(databaseId, templateId);
  await docs.edit(templateDocName(templateId), user, (fragment) => void replaceWithMarkdown(fragment, markdown));
}

/** Give a copied database (duplicate.ts) the original's templates, not repeating; `swap` puts in the copy's ids. Returns [template, its copy]. */
export function copyTemplates(fromId: string, toId: string, swap: (text: string) => string): [string, string][] {
  const chosen = defaultTemplateId(fromId);
  const rows = db.prepare("SELECT * FROM db_templates WHERE database_id = ? AND deleted_at IS NULL").all(fromId) as unknown as TemplateRow[];
  return rows.map((r) => {
    const id = randomUUID();
    db.prepare(
      "INSERT INTO db_templates (id, database_id, title, title_md, icon, props, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, toId, r.title, r.title_md && swap(r.title_md), r.icon, swap(r.props), r.position, r.created_by, Date.now());
    if (r.id === chosen) db.prepare("UPDATE databases SET default_template = ? WHERE page_id = ?").run(id, toId);
    return [r.id, id];
  });
}

/** Whether this user may open a template body's document (they can open its database). */
export function canOpenTemplateDoc(name: string, userId: string): boolean {
  const id = templateIdFromDoc(name);
  const row = id ? (db.prepare("SELECT database_id FROM db_templates WHERE id = ?").get(id) as { database_id: string } | undefined) : undefined;
  return !!row && canAccess(getPage(row.database_id), userId);
}

/**
 * Add a row made from a template: its title (unless one is given), icon and
 * values (under any given), and its body with `markdown` after it.
 * A value the template holds that this user can't set (a link to a row they
 * can't open, a person since removed) is left out rather than failing the row.
 * `now` is the clock of whoever makes it, for what's "today" in it.
 */
export function createRowFromTemplate(
  databaseId: string,
  userId: string,
  templateId: string,
  input: { id?: string; title?: string; values?: Record<string, unknown>; markdown?: string; at?: unknown; now?: unknown },
): PageRow {
  requireDatabase(databaseId, userId);
  const now = isClock(input.now) ? input.now : clockOf(userId);
  const template = toTemplate(requireTemplate(databaseId, templateId));
  const props = new Map(listProperties(databaseId).map((p) => [p.id, p]));
  const values: Record<string, unknown> = {};
  for (const [pid, held] of Object.entries(template.values)) {
    const v = held === "today" && props.get(pid)?.type === "date" ? now.slice(0, 10) : held === "now" && props.get(pid)?.type === "date" ? now : Array.isArray(held) && props.get(pid)?.type === "person" ? [...new Set(held.map((id) => (id === "me" ? userId : id)))] : held;
    try {
      if (normalizeValue(props.get(pid)!, v, userId) !== null) values[pid] = v;
    } catch {
      /* left out */
    }
  }
  Object.assign(values, input.values ?? {});
  const body = templateBody(template.id);
  const page = createRow(databaseId, userId, {
    id: input.id,
    title: input.title?.trim() ? input.title : template.title,
    icon: template.icon,
    values,
    at: input.at,
    // An empty template body leaves the row's own Markdown to the usual first-open import.
    markdown: body ? undefined : input.markdown,
  });
  const run: RunContext = { now, me: userId, page: page.id, creator: userId, added: null, vars: {} };
  if (template.titleMd && !input.title?.trim()) updatePage(page.id, userId, { titleMd: fillText(template.titleMd, run) });
  if (body) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, body);
      const fragment = doc.getXmlFragment(FRAGMENT);
      settleMentions(fragment, run);
      if (input.markdown?.trim()) appendMarkdown(fragment, input.markdown);
      storeDoc(docName(page.id), Y.encodeStateAsUpdate(doc), doc, userId);
    } finally {
      doc.destroy();
    }
  }
  return getPage(page.id)!;
}

const isClock = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(v);

/** "Today", "Now" and "Me" in a template's blocks, as they are for the row it makes. A button's steps keep theirs: they wait for its click. */
function settleMentions(node: Y.XmlFragment | Y.XmlElement, run: RunContext): void {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName !== "mention") {
      settleMentions(child, run);
      continue;
    }
    const m = mentionOf(child);
    const is = m && m.kind !== "var" ? settleMention(m, run) : null;
    if (!is || typeof is === "string") continue;
    if (is.id !== m!.id) child.setAttribute("id", is.id);
    if (is.date !== m!.date) child.setAttribute("date", is.date);
  }
}

// ── Repeating ────────────────────────────────────────────────────────────────

/** null: it doesn't repeat. What's left out comes from whose it is: their time zone, starting tomorrow. */
function repeatFrom(raw: unknown, userId: string): Repeat | null {
  if (raw === undefined || raw === null) return null;
  const repeat = cleanRepeat(raw, { zone: timeZoneOf(userId), tomorrow: addDays(clockOf(userId), 1) });
  if (nextRepeat(repeat, Date.now()) === null) throw new Error("That would never come: its last day has passed.");
  return repeat;
}

/** Set, change or (null) stop a template's repeating. The rows it adds are this person's. Counting starts again. */
function setRepeat(templateId: string, repeat: Repeat | null, userId: string): void {
  db.prepare("UPDATE db_templates SET repeat = ?, repeat_by = ?, repeat_next = ?, repeat_made = 0 WHERE id = ?").run(
    repeat && JSON.stringify(repeat),
    repeat && userId,
    repeat && nextRepeat(repeat, Date.now()),
    templateId,
  );
}

/** On to its next time after `now`; one that has done its last is off. */
function moveOn(row: TemplateRow, now: number, made: number): void {
  const next = nextRepeat(JSON.parse(row.repeat!) as Repeat, now, made);
  db.prepare("UPDATE db_templates SET repeat = ?, repeat_next = ?, repeat_made = ? WHERE id = ?").run(next === null ? null : row.repeat, next, made, row.id);
}

/** Whose rows a repeating template adds: whoever set it, or the database's owner if they can't open it any more. */
function repeaterOf(row: TemplateRow, page: PageRow): string | undefined {
  const isUser = db.prepare("SELECT 1 FROM users WHERE id = ?");
  return [row.repeat_by, page.private_owner, page.created_by].find((id): id is string => !!id && !!isUser.get(id) && canAccess(page, id));
}

const repeatListeners: ((databaseId: string) => void)[] = [];
/** Called when a template has added a row by itself. */
export const onRepeat = (fn: (databaseId: string) => void): void => void repeatListeners.push(fn);

/**
 * Add the rows of the templates whose time has come. After the server was off,
 * only the last one missed is added, dated when it was due. A database in the
 * Trash or the Archive is passed over.
 */
export function fireRepeats(now = Date.now()): void {
  const due = db.prepare("SELECT * FROM db_templates WHERE repeat_next IS NOT NULL AND repeat_next <= ? AND deleted_at IS NULL ORDER BY repeat_next").all(now) as unknown as TemplateRow[];
  for (const row of due) {
    const repeat = JSON.parse(row.repeat!) as Repeat;
    const page = getPage(row.database_id);
    const userId = page && page.deleted_at === null && page.archived_at === null ? repeaterOf(row, page) : undefined;
    // Moved on first: a row that can't be made isn't tried again every few seconds.
    moveOn(row, now, row.repeat_made + (userId ? 1 : 0));
    if (!userId) continue;
    try {
      // Like an automation's, its rows start no automations.
      quietly(() => createRowFromTemplate(row.database_id, userId, row.id, { at: "top", now: clockIn(repeat.zone, lastDue(repeat, row.repeat_next!, now)) }));
    } catch (err) {
      console.error(`Couldn't add the row of the repeating template "${row.title}":`, err);
      continue;
    }
    for (const fn of repeatListeners) fn(row.database_id);
  }
}

export function startRepeats(): () => void {
  const tick = () => {
    try {
      fireRepeats();
    } catch (err) {
      console.error("Couldn't add the rows of repeating templates:", err);
    }
  };
  const timer = setInterval(tick, 10_000);
  timer.unref();
  return () => clearInterval(timer);
}

/** A template's blocks, without their edit history; undefined when its body is empty. */
function templateBody(templateId: string): Uint8Array | undefined {
  const state = docs.read(templateDocName(templateId));
  const body = state ? compactDoc(state) : undefined;
  if (!body) return undefined;
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, body);
    return docToMarkdown(doc).trim() ? body : undefined;
  } finally {
    doc.destroy();
  }
}

/** A template named by id or (case-insensitive) title, for agents; "default" is the database's default. */
export function findTemplate(databaseId: string, key: string, opts: { deleted?: boolean } = {}): Template {
  const all = listTemplates(databaseId, opts);
  const k = key.trim().toLowerCase();
  if (!opts.deleted && k === "default") {
    const id = defaultTemplateId(databaseId);
    const t = all.find((x) => x.id === id);
    if (!t) throw new Error("this database has no default template");
    return t;
  }
  const hits = all.filter((t) => t.id === key || t.title.trim().toLowerCase() === k);
  if (hits.length > 1) throw new Error(`several templates are named "${key}"; use an id: ${hits.map((t) => t.id).join(", ")}`);
  if (!hits[0])
    throw new Error(
      all.length
        ? `no template "${key}". Templates: ${all.map((t) => `"${t.title || "Untitled"}"`).join(", ")}`
        : opts.deleted
          ? `no removed template "${key}"`
          : "this database has no templates yet; add one with create_database_template",
    );
  return hits[0];
}

// A purged database takes its templates with it (the rows cascade); their bodies go too.
onPageChange((change, ids) => {
  if (change !== "purge") return;
  const del = db.prepare("DELETE FROM docs WHERE name = ?");
  for (const id of ids)
    for (const t of db.prepare("SELECT id FROM db_templates WHERE database_id = ?").all(id) as { id: string }[]) del.run(templateDocName(t.id));
});
