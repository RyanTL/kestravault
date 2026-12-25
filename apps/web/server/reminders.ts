import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { canAccess, getPage } from "./pages.ts";
import { timeZoneOf } from "./routines.ts";
import { fullDate } from "../shared/mention.ts";
import { dateStart } from "../shared/dbdate.ts";
import { fitRemind, isRemind, remindAt, type Remind } from "../shared/reminder.ts";

// ── Reminders ────────────────────────────────────────────────────────────────
// A date mention or a row's Date property with a reminder (shared/reminder.ts)
// tells its person when the time comes: a line in their Inbox, which the open
// apps show at once, and which the phone app plans ahead for itself from
// upcomingReminders. the person is whoever set it, or the people
// @-mentioned in the same block.
//
// A page's reminders are kept in step with its body on every save. A row's
// live here only: its date value stays a plain date.

interface Row {
  id: string;
  page_id: string;
  block_id: string | null;
  property_id: string | null;
  value: string;
  remind: Remind;
  user_id: string;
  people: string;
  line: string;
  fire_at: number;
  fired_at: number | null;
}

/** A reminder in a page's body. */
export interface PageReminder {
  /** '' in Markdown that isn't a document yet. */
  blockId: string;
  value: string;
  remind: Remind;
  /** The text of its block. */
  line: string;
  /** The people mentioned in its block. */
  people: string[];
}

/** One set this long after its time still goes off; later than that, it's a date in the past. */
const GRACE_MS = 60_000;

const when = (value: string, remind: Remind, userId: string) => remindAt(value, remind, timeZoneOf(userId));
/** Already past when it's set: nothing to wait for. */
const spent = (at: number, now: number) => (at < now - GRACE_MS ? now : null);

const insertRow = (r: Omit<Row, "id" | "fire_at" | "fired_at">, now = Date.now()) => {
  const at = when(r.value, r.remind, r.user_id);
  db.prepare(
    `INSERT INTO reminders (id, page_id, block_id, property_id, value, remind, user_id, people, line, fire_at, fired_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), r.page_id, r.block_id, r.property_id, r.value, r.remind, r.user_id, r.people, r.line, at, spent(at, now));
};

/** A reminder that's there already, changed: a new time makes it wait again. */
const updateRow = (row: Row, next: Pick<Row, "block_id" | "value" | "remind" | "people" | "line">, now = Date.now()) => {
  const at = when(next.value, next.remind, row.user_id);
  const same = next.value === row.value && next.remind === row.remind;
  db.prepare("UPDATE reminders SET block_id = ?, value = ?, remind = ?, people = ?, line = ?, fire_at = ?, fired_at = ? WHERE id = ?").run(
    next.block_id,
    next.value,
    next.remind,
    next.people,
    next.line,
    at,
    same ? row.fired_at : spent(at, now),
    row.id,
  );
};

/**
 * The reminders in a page's body are these now (`add`: these as well).
 * One that's still there, by its date or its block, keeps whose it is.
 */
export function syncReminders(pageId: string, found: PageReminder[], userId: string | undefined, add = false): void {
  const had = db.prepare("SELECT * FROM reminders WHERE page_id = ? AND property_id IS NULL").all(pageId) as unknown as Row[];
  if (!found.length && (add || !had.length)) return;
  const left = new Set(had);
  const take = (fits: (r: Row) => boolean) => {
    for (const r of left)
      if (fits(r)) {
        left.delete(r);
        return r;
      }
    return undefined;
  };
  const sameDate = (f: PageReminder) => (r: Row) => r.value === f.value && r.remind === f.remind;
  // Best match first over all of them, so moving one date onto another's place doesn't swap them.
  const kept = new Map<PageReminder, Row>();
  const passes: ((f: PageReminder) => (r: Row) => boolean)[] = [
    (f) => (r) => r.block_id === f.blockId && sameDate(f)(r),
    ...(add ? [] : [sameDate, (f: PageReminder) => (r: Row) => r.block_id === f.blockId]),
  ];
  for (const pass of passes)
    for (const f of found) {
      const row = kept.has(f) ? undefined : take(pass(f));
      if (row) kept.set(f, row);
    }
  const by = userId ?? getPage(pageId)?.updated_by ?? null;
  for (const f of found) {
    const row = kept.get(f);
    const next = { block_id: f.blockId, value: f.value, remind: f.remind, people: JSON.stringify(f.people), line: f.line };
    if (!row) {
      if (by) insertRow({ page_id: pageId, property_id: null, user_id: by, ...next });
    } else if ((Object.keys(next) as (keyof typeof next)[]).some((k) => row[k] !== next[k])) updateRow(row, next);
  }
  if (!add) for (const r of left) db.prepare("DELETE FROM reminders WHERE id = ?").run(r.id);
}

// ── A row's Date property ────────────────────────────────────────────────────

const rowReminder = (rowId: string, propertyId: string) =>
  db.prepare("SELECT * FROM reminders WHERE page_id = ? AND property_id = ?").get(rowId, propertyId) as unknown as Row | undefined;

/** Set, change or (null) take off the reminder on a row's date. `value` is the date it has now. The person who set it last is reminded. */
export function setDateReminder(rowId: string, propertyId: string, value: string | null, remind: unknown, userId: string): void {
  if (remind !== null && remind !== undefined && remind !== "" && !isRemind(remind))
    throw new Error("A reminder is one of 0m, 5m, 10m, 15m, 30m, 1h, 2h (before a time), 0d, 1d, 2d or 1w (that morning, or days before, at 9:00).");
  const next = value ? fitRemind(remind, value) : null;
  const row = rowReminder(rowId, propertyId);
  if (row && next === row.remind && value === row.value) return;
  db.prepare("DELETE FROM reminders WHERE page_id = ? AND property_id = ?").run(rowId, propertyId);
  if (next && value)
    insertRow({ page_id: rowId, block_id: null, property_id: propertyId, value, remind: next, user_id: userId, people: "[]", line: "" });
}

/** A row's date changed (or, null, was cleared): its reminder goes with it. */
export function moveDateReminder(rowId: string, propertyId: string, value: string | null): void {
  const row = rowReminder(rowId, propertyId);
  if (!row || row.value === value) return;
  const remind = value ? fitRemind(row.remind, value) : null;
  if (!value || !remind) db.prepare("DELETE FROM reminders WHERE id = ?").run(row.id);
  else updateRow(row, { ...row, value, remind });
}

/** The reminders on the dates of a database's rows (or of one row): row id → property id → reminder. */
export function dateReminders(databaseId: string, rowId?: string): Record<string, Record<string, Remind>> {
  const rows = db
    .prepare(
      `SELECT r.page_id, r.property_id, r.remind FROM reminders r JOIN pages p ON p.id = r.page_id
       JOIN db_properties prop ON prop.id = r.property_id
       WHERE p.parent_id = ? AND prop.type = 'date' AND (? IS NULL OR r.page_id = ?)`,
    )
    .all(databaseId, rowId ?? null, rowId ?? null) as { page_id: string; property_id: string; remind: Remind }[];
  const out: Record<string, Record<string, Remind>> = {};
  for (const r of rows) (out[r.page_id] ??= {})[r.property_id] = r.remind;
  return out;
}

/** A copied row's reminders, for whoever copied it. `copied` maps old ids to new ones, properties' too. */
export function copyDateReminders(fromRow: string, toRow: string, copied: Map<string, string>, userId: string): void {
  const rows = db.prepare("SELECT * FROM reminders WHERE page_id = ? AND property_id IS NOT NULL").all(fromRow) as unknown as Row[];
  for (const r of rows) setDateReminder(toRow, copied.get(r.property_id!) ?? r.property_id!, r.value, r.remind, userId);
}

// ── Going off ────────────────────────────────────────────────────────────────

const listeners: ((pageId: string) => void)[] = [];
/** Called when a reminder on a page has gone off (for the live Inbox nudge). */
export const onReminder = (fn: (pageId: string) => void): void => {
  listeners.push(fn);
};

/** Who it's for: the people named beside it, or whoever set it. */
const peopleOf = (r: Row): string[] => {
  const named = JSON.parse(r.people) as string[];
  return named.length ? named : [r.user_id];
};

/** What it's about, in a line: its block's text, or the property and its date. */
function lineOf(r: Row): string {
  if (!r.property_id) return r.line;
  const prop = db.prepare("SELECT name FROM db_properties WHERE id = ?").get(r.property_id) as { name: string } | undefined;
  return `${prop?.name ?? "Date"}: ${fullDate(dateStart(r.value))}`;
}

const isLive = (r: Row) => {
  const page = getPage(r.page_id);
  if (!page || page.deleted_at !== null || page.archived_at !== null) return false;
  return !r.property_id || !!db.prepare("SELECT 1 FROM db_properties WHERE id = ? AND type = 'date'").get(r.property_id);
};

/** Tell people about the reminders whose time has come. One whose page is in Trash or the Archive passes quietly. */
export function fireDue(now = Date.now()): void {
  const due = db.prepare("SELECT * FROM reminders WHERE fired_at IS NULL AND fire_at <= ? ORDER BY fire_at").all(now) as unknown as Row[];
  for (const r of due) {
    const told = isLive(r) ? peopleOf(r).filter((id) => canAccess(getPage(r.page_id), id)) : [];
    db.prepare("UPDATE reminders SET fired_at = ? WHERE id = ?").run(now, r.id);
    for (const userId of told)
      db.prepare("INSERT INTO reminder_notices (id, page_id, block_id, user_id, value, line, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        randomUUID(),
        r.page_id,
        r.block_id || null,
        userId,
        r.value,
        lineOf(r),
        now,
      );
    if (told.length) for (const fn of listeners) fn(r.page_id);
  }
}

/** Reminders that went off, for a person's Inbox. An app from before reminders shows one as a comment with this line. */
export function inboxReminders(userId: string, limit = 50) {
  const rows = db
    .prepare(
      `SELECT n.*, p.title, p.icon FROM reminder_notices n JOIN pages p ON p.id = n.page_id
       WHERE n.user_id = ? AND p.deleted_at IS NULL AND p.archived_at IS NULL ORDER BY n.created_at DESC LIMIT ?`,
    )
    .all(userId, limit) as { id: string; page_id: string; block_id: string | null; value: string; line: string; created_at: number; title: string; icon: string | null }[];
  return rows
    .filter((n) => canAccess(getPage(n.page_id), userId))
    .map((n) => ({
      kind: "reminder" as const,
      id: n.id,
      pageId: n.page_id,
      pageTitle: n.title,
      pageIcon: n.icon,
      blockId: n.block_id,
      quote: n.line || null,
      userId,
      body: "",
      date: n.value,
      createdAt: n.created_at,
      resolvedAt: null,
    }));
}

/** A person's next reminders: the phone app hands these to the phone, which shows them with the app closed. */
export function upcomingReminders(userId: string, limit = 60) {
  const rows = db
    .prepare(
      `SELECT * FROM reminders r WHERE fired_at IS NULL
       AND (EXISTS (SELECT 1 FROM json_each(r.people) WHERE value = ?) OR (r.people = '[]' AND r.user_id = ?))
       ORDER BY fire_at LIMIT ?`,
    )
    .all(userId, userId, limit) as unknown as Row[];
  return rows
    .filter((r) => isLive(r) && canAccess(getPage(r.page_id), userId))
    .map((r) => ({ id: r.id, at: r.fire_at, pageId: r.page_id, title: getPage(r.page_id)!.title || "New page", line: lineOf(r) }));
}

/** This person is in another time zone now: "9:00" is theirs there. */
export function rezoneReminders(userId: string): void {
  const rows = db.prepare("SELECT * FROM reminders WHERE user_id = ? AND fired_at IS NULL").all(userId) as unknown as Row[];
  for (const r of rows) db.prepare("UPDATE reminders SET fire_at = ? WHERE id = ?").run(when(r.value, r.remind, userId), r.id);
}

export function startReminders(): () => void {
  const timer = setInterval(() => {
    try {
      fireDue();
    } catch (err) {
      console.error("Couldn't send the reminders that are due:", err);
    }
  }, 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
