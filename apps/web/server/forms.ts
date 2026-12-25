import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { listUsers, type User } from "./auth.ts";
import { createRow, isDatabase, listProperties, setRowValues, type Property } from "./databases.ts";
import { fileIdFrom, readFile, saveFile } from "./files.ts";
import { canAccess, getPage, type PageRow } from "./pages.ts";
import { sendNotice } from "./actions.ts";
import { fileText } from "../shared/dbfiles.ts";
import { relationConfig } from "../shared/dbschema.ts";
import {
  DONE_BODY,
  DONE_TITLE,
  MAX_ANSWER_FILE_BYTES,
  MAX_RESPONSE_BYTES,
  SUBMIT_TEXT,
  TITLE_QUESTION,
  answerProblem,
  cleanForm,
  fullAddress,
  isAskable,
  isEmptyAnswer,
  isInsideOnly,
  shownQuestions,
  type Answer,
  type Answers,
  type AskedForm,
  type AskedQuestion,
  type FormSettings,
} from "../shared/dbform.ts";

// ── Forms ────────────────────────────────────────────────────────────────────
// What someone filling out a form view gets, and the row their response makes.
// A form lives at /form/<view id>. A respondent needs no access to the database
// (rule): they see the questions and nothing else in it. "Anyone on
// the web" also answers without signing in, through the one public path that
// deploy/kv publishes, so everything here treats what arrives as a stranger's.

interface FormContext {
  id: string;
  form: FormSettings;
  database: PageRow;
  properties: Property[];
}

/** A form that's there to be answered: its view, on a database that isn't in Trash or the Archive. */
function formContext(viewId: string): FormContext | null {
  const row = db.prepare("SELECT id, database_id, config FROM db_views WHERE id = ? AND type = 'form'").get(viewId) as { id: string; database_id: string; config: string } | undefined;
  const database = row && getPage(row.database_id);
  if (!row || !database || database.deleted_at !== null || database.archived_at !== null || !isDatabase(database.id)) return null;
  return { id: row.id, form: cleanForm((JSON.parse(row.config) as { form?: unknown }).form), database, properties: listProperties(database.id) };
}

export type FormAnswerState = { state: "missing" } | { state: "closed" } | { state: "signin" } | { state: "open"; form: AskedForm };

/** The form as this person gets it. `user` is null for someone who isn't signed in. `preview`: also when it's closed, for someone who has its database. */
export function openForm(viewId: string, user: User | null, preview = false): FormAnswerState {
  const ctx = formContext(viewId);
  if (!ctx) return { state: "missing" };
  if (preview && user && canAccess(ctx.database, user.id)) return { state: "open", form: askedForm(ctx, user) };
  if (ctx.form.access === "closed") return { state: "closed" };
  if (ctx.form.access === "workspace" && !user) return { state: "signin" };
  return { state: "open", form: askedForm(ctx, user) };
}

/** Nobody is named on a form that's anonymous, or on the web. */
const respondent = (form: FormSettings, user: User | null): User | null => (form.access === "web" || form.anonymous ? null : user);

function askedForm(ctx: FormContext, user: User | null): AskedForm {
  const { form } = ctx;
  const titleName = (db.prepare("SELECT title_name FROM databases WHERE page_id = ?").get(ctx.database.id) as { title_name: string | null }).title_name ?? "Name";
  const questions = form.questions.flatMap((q): AskedQuestion[] => {
    const prop = q.id === TITLE_QUESTION ? undefined : ctx.properties.find((p) => p.id === q.id);
    if (q.id !== TITLE_QUESTION && (!prop || !isAskable(prop.type))) return [];
    const type = prop?.type ?? "title";
    if (isInsideOnly(type) && (form.access === "web" || !user)) return [];
    return [
      {
        id: q.id,
        type,
        label: q.label?.trim() || (prop ? prop.name : titleName),
        required: q.required,
        description: q.description ?? "",
        long: q.long,
        dropdown: q.dropdown,
        max: q.max,
        rules: q.rules,
        choices: prop ? choicesOf(prop, user) : [],
      },
    ];
  });
  // Its pictures belong to the database, which a respondent may not be able to open.
  const image = (v: string | null) => (v && /^\/api\/files\//.test(v) ? `/form/${ctx.id}/image/${fileIdFrom(v) ?? ""}` : v);
  const as = respondent(form, user);
  return {
    id: ctx.id,
    title: form.title.trim() || ctx.database.title || "Untitled form",
    description: form.description,
    icon: image(form.icon),
    cover: image(form.cover),
    questions,
    submitText: form.submitText.trim() || SUBMIT_TEXT,
    submitColor: form.submitColor,
    doneTitle: form.doneTitle.trim() || DONE_TITLE,
    doneBody: form.doneBody.trim() || DONE_BODY,
    as: as && { id: as.id, name: as.name },
  };
}

const MAX_CHOICES = 1000;
function choicesOf(prop: Property, user: User | null): AskedQuestion["choices"] {
  if (prop.type === "person") return listUsers().map((u) => ({ id: u.id, name: u.name }));
  if (prop.type === "relation") {
    const target = relationConfig(prop)?.databaseId;
    if (!target || !user) return [];
    // Only rows this person can open anyway.
    const rows = db
      .prepare(
        `SELECT id, title, icon FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL
         AND (private_owner IS NULL OR private_owner = ?) ORDER BY position, created_at LIMIT ?`,
      )
      .all(target, user.id, MAX_CHOICES) as { id: string; title: string; icon: string | null }[];
    return rows.map((r) => ({ id: r.id, name: r.title || "Untitled", icon: r.icon }));
  }
  return prop.options.map((o) => ({ id: o.id, name: o.name, ...(o.color ? { color: o.color } : {}) }));
}

/** A picture a form shows (its icon or cover), for whoever can answer it. */
export function formImage(viewId: string, fileId: string, user: User | null): { name: string; mime: string; data: Uint8Array } | null {
  const ctx = formContext(viewId);
  if (!ctx || ctx.form.access === "closed" || (ctx.form.access === "workspace" && !user)) return null;
  const id = fileId.toLowerCase();
  if (![ctx.form.icon, ctx.form.cover].some((v) => v && fileIdFrom(v) === id)) return null;
  const file = readFile(id, keeper(ctx.database));
  return file && file.mime.startsWith("image/") ? file : null;
}

/** Whoever the row is made as before it gets its respondent: someone who can open the database. */
function keeper(database: PageRow): string {
  const users = listUsers();
  return database.private_owner ?? (users.find((u) => u.id === database.created_by) ?? users[0])?.id ?? "";
}

export class FormError extends Error {
  /** What's wrong with each answer, by question. */
  problems: Record<string, string>;
  status: 400 | 404 | 429;
  constructor(message: string, status: 400 | 404 | 429 = 400, problems: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.problems = problems;
  }
}

export interface AnswerFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

/** Turn a response into a row. Says which page it made when this person can open it. */
export function submitForm(viewId: string, user: User | null, answers: Answers, files: Record<string, AnswerFile[]>): { databaseId: string; pageId: string; mine: boolean } {
  const ctx = formContext(viewId);
  const opened = openForm(viewId, user);
  if (!ctx || opened.state !== "open") throw new FormError(opened.state === "closed" ? "This form is closed." : opened.state === "signin" ? "Sign in to answer this form." : "This form isn't available.", 404);
  // What an unseen question got (a stale page, a made-up request) is left out, never refused.
  const questions = shownQuestions(opened.form.questions, answers);
  const problems: Record<string, string> = {};
  let size = 0;
  for (const q of questions) {
    const sent = q.type === "files" ? (files[q.id] ?? []) : [];
    const problem = answerProblem(q, answers[q.id], sent.length) ?? (sent.some((f) => f.data.byteLength > MAX_ANSWER_FILE_BYTES) ? `Each file can be up to ${MAX_ANSWER_FILE_BYTES / 1024 / 1024} MB` : null);
    if (problem) problems[q.id] = problem;
    for (const f of sent) size += f.data.byteLength;
  }
  if (Object.keys(problems).length) throw new FormError("Some answers need another look.", 400, problems);
  if (size > MAX_RESPONSE_BYTES) throw new FormError(`The files are too big together: up to ${MAX_RESPONSE_BYTES / 1024 / 1024} MB.`);
  if (questions.every((q) => (q.type === "files" ? !files[q.id]?.length : isEmptyAnswer(answers[q.id])))) throw new FormError("Answer at least one question.");

  const actor = keeper(ctx.database);
  const values: Record<string, unknown> = {};
  for (const q of questions) if (q.type !== "title" && q.type !== "files" && !isEmptyAnswer(answers[q.id])) values[q.id] = stored(q, answers[q.id]);
  const title = questions.some((q) => q.type === "title") ? String(answers[TITLE_QUESTION] ?? "").replace(/\s+/g, " ").trim().slice(0, 500) : "";
  // Someone else's private row can't be linked by the database's owner: it was offered to the respondent alone.
  const row = createRow(ctx.database.id, actor, { title, values: withoutUnlinkable(ctx, values, actor) });
  try {
    for (const q of questions) {
      if (q.type !== "files" || !files[q.id]?.length) continue;
      const list = files[q.id]!.map((f) => fileText({ url: saveFile({ id: randomUUID(), pageId: row.id, userId: actor, name: f.name, mime: f.mime, data: f.data }).url, name: f.name }));
      setRowValues(row.id, actor, { [q.id]: list }, { activity: false });
    }
  } catch (err) {
    db.prepare("DELETE FROM pages WHERE id = ?").run(row.id);
    throw err;
  }
  // The row is the respondent's, or nobody's.
  const by = respondent(ctx.form, user);
  db.prepare("UPDATE pages SET created_by = ?, updated_by = ? WHERE id = ?").run(by?.id ?? null, by?.id ?? null, row.id);
  db.prepare("UPDATE page_activity SET user_id = ? WHERE page_id = ?").run(by?.id ?? null, row.id);
  db.prepare("UPDATE files SET created_by = ? WHERE page_id = ?").run(by?.id ?? null, row.id);
  sendNotice(getPage(row.id)!, ctx.form.notify.filter((id) => id !== by?.id), by?.id ?? null, `New response to “${opened.form.title}”`);
  return { databaseId: ctx.database.id, pageId: row.id, mine: !!user && canAccess(getPage(row.id), user.id) };
}

/** An answer as its property keeps it. */
function stored(q: AskedQuestion, a: Answer): unknown {
  if (q.type === "number") return typeof a === "number" ? a : Number(String(a).replace(/,/g, ""));
  if (q.type === "url") return fullAddress(String(a).trim());
  if (q.type === "select" || q.type === "status") return Array.isArray(a) ? a[0] : a;
  if (q.type === "multi_select" || q.type === "person" || q.type === "relation") return Array.isArray(a) ? a : [a];
  return a;
}

function withoutUnlinkable(ctx: FormContext, values: Record<string, unknown>, actor: string): Record<string, unknown> {
  const out = { ...values };
  for (const p of ctx.properties) {
    if (p.type !== "relation" || !Array.isArray(out[p.id])) continue;
    out[p.id] = (out[p.id] as string[]).filter((id) => canAccess(getPage(id), actor));
  }
  return out;
}

// ── Limits for forms on the web ──────────────────────────────────────────────
// Kept in memory: enough to stop a script from filling the disk, without an
// account to hold it against.

const WINDOW = 10 * 60_000;
const PER_PERSON = 10;
const PER_FORM = 200;
const DAY = 24 * 60 * 60_000;
const BYTES_PER_DAY = 500 * 1024 * 1024;
const seen = new Map<string, number[]>();
let sent = { since: 0, bytes: 0 };

/** Count a response from the web, or refuse it (429) when there have been too many. */
export function limitWeb(viewId: string, from: string, bytes: number, now = Date.now()): void {
  if (now - sent.since > DAY) sent = { since: now, bytes: 0 };
  if (seen.size > 5000) for (const [k, times] of seen) if (times.every((t) => now - t > WINDOW)) seen.delete(k);
  const recent = (key: string) => (seen.get(key) ?? []).filter((t) => now - t <= WINDOW);
  const [mine, all] = [recent(`${viewId} ${from}`), recent(viewId)];
  if (mine.length >= PER_PERSON || all.length >= PER_FORM || sent.bytes + bytes > BYTES_PER_DAY)
    throw new FormError("There have been a lot of responses just now. Try again in a few minutes.", 429);
  seen.set(`${viewId} ${from}`, [...mine, now]);
  seen.set(viewId, [...all, now]);
  sent.bytes += bytes;
}
export const forgetLimits = (): void => {
  seen.clear();
  sent = { since: 0, bytes: 0 };
};
