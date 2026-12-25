import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { withoutTags } from "./markdown.ts";

// ── Page history (the Inbox's "All updates") ─────────────────────────────────
// Inbox can show "All workspace updates": everyone's edits, new pages
// and comments, newest first, each edit with what it added and removed. Like
//, edits are batched: one person's run of saves to a page is one entry,
// as long as they keep at it (a gap of RUN_GAP starts a new one) and nobody
// else's activity lands on that page in between. The row keeps the text and
// title from before the run and the latest ones, and the diff between them is
// worked out when the Inbox reads it, so a run that ends where it started
// (typed, then undone) shows nothing.
//
// Agents act as a person (an MCP token, a connected app, Kestra AI), so each
// row also says which agent did it (`via`), and an agent's run is never mixed
// with the person's own. An edit run keeps the document from before it
// (before_doc), which is what Restore puts back (POST /api/activity/:id/restore).

/** A pause this long ends one person's run of edits to a page. */
export const RUN_GAP = 10 * 60_000;
/** Texts are kept up to this many characters (a diff only needs the gist). */
const MAX_TEXT = 200_000;

/** Entries that change data rather than a page's text: a row's property values, a database's columns or views, comments. */
export type DataKind = "values" | "column" | "view" | "comment";
export type ActivityKind = "created" | "edited" | "trashed" | "restored" | DataKind;
const DATA_KINDS: readonly string[] = ["values", "column", "view", "comment"];
export const isDataKind = (kind: string): kind is DataKind => DATA_KINDS.includes(kind);

/** One thing a data entry changed: a row's property value, a column, a view or a comment. */
export interface DataChange {
  /** The property, column or view name, or the comment's text. */
  label: string;
  /** As it was before the run and after it: null when it didn't exist (or, for a value, was empty). */
  before: unknown;
  after: unknown;
  /** A value as people read it ("Done", "Alice, Bob"). */
  beforeText?: string;
  afterText?: string;
  /** What putting it back needs besides `before` (a deleted column's values and the views that used it). */
  saved?: unknown;
}
/** A data entry's changes, by property, column, view or comment id. */
export type DataChanges = Record<string, DataChange>;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export interface ActivityRow {
  id: string;
  page_id: string;
  user_id: string | null;
  kind: ActivityKind;
  started_at: number;
  updated_at: number;
  before_title: string | null;
  after_title: string | null;
  before_text: string | null;
  after_text: string | null;
  via: string | null;
  /** Whether before_doc is kept (the document itself is only read to restore). */
  has_doc: number;
  /** A data entry's DataChanges, as JSON. */
  data: string | null;
}
const ROW = `a.id, a.page_id, a.user_id, a.kind, a.started_at, a.updated_at, a.before_title, a.after_title,
  a.before_text, a.after_text, a.via, a.before_doc IS NOT NULL AS has_doc, a.data`;
export const parseData = (data: string | null): DataChanges => (data ? (JSON.parse(data) as DataChanges) : {});

// The agent the current call acts through. Set around an agent's tool calls
// (runTool in mcp.ts), so whatever they change is put down to it.
const agent = new AsyncLocalStorage<string>();
/** Run `fn` with the changes it makes put down to the agent `via` (to no agent when it's undefined). */
export const asAgent = <T>(via: string | undefined, fn: () => T): T => (via ? agent.run(via.slice(0, 80), fn) : fn());
/** The agent the current call acts through, if any. */
export const currentAgent = (): string | undefined => agent.getStore();

// A restore starts entries of its own rather than joining the person's open
// run (which would then end where it began and vanish): it may only add to the
// entries it made itself, collected here.
const restoring = new AsyncLocalStorage<Set<string>>();
/** Run a restore: what it changes goes down as new entries, so it can be restored in turn. */
export const asRestore = <T>(fn: () => T): T => restoring.run(new Set(), fn);
/** The entries the current restore made, if a restore is running. */
export const currentRestore = (): Set<string> | undefined => restoring.getStore();
/** Whether a write may add to entry `id` (always, outside a restore). */
const mayJoin = (id: string, restore = currentRestore()) => !restore || restore.has(id);

const listeners: ((pageId: string) => void)[] = [];
/** Called after a page's history changes (the server nudges clients over SSE). */
export const onActivity = (fn: (pageId: string) => void): void => {
  listeners.push(fn);
};
const emit = (pageId: string) => {
  for (const fn of listeners) fn(pageId);
};

const clip = (s: string) => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s);

/** The open run this user, through this agent, can keep adding to: the page's latest entry, theirs, recent, and a new page or an edit. */
function openRun(
  pageId: string,
  userId: string,
  via: string | null,
  now: number,
  restore?: Set<string>,
): ActivityRow | undefined {
  const last = db
    .prepare(`SELECT ${ROW} FROM page_activity a WHERE a.page_id = ? ORDER BY a.updated_at DESC, a.rowid DESC LIMIT 1`)
    .get(pageId) as ActivityRow | undefined;
  if (!last || last.user_id !== userId || last.via !== via || now - last.updated_at > RUN_GAP) return undefined;
  if (!mayJoin(last.id, restore)) return undefined;
  return last.kind === "edited" || last.kind === "created" ? last : undefined;
}

/** Someone made a page. Edits they make to it right after fold into this entry. */
export function recordCreated(pageId: string, userId: string, title: string, text: string): void {
  const now = Date.now();
  db.prepare(
    `INSERT INTO page_activity (id, page_id, user_id, kind, started_at, updated_at, before_title, after_title, before_text, after_text, via)
     VALUES (?, ?, ?, 'created', ?, ?, '', ?, '', ?, ?)`,
  ).run(randomUUID(), pageId, userId, now, now, title, clip(text), currentAgent() ?? null);
  emit(pageId);
}

/**
 * Someone changed a page's body or title. `before` is what the page had just
 * before this save; it's only kept when this starts a new run. `beforeDoc`
 * gives the document as it was, for Restore (called only when it's needed).
 * `onlyIntoRun` records it only if it carries on the user's open run. `via`
 * and `restore` name the agent and the running restore when the caller knows
 * them better than the current context (a save from the collaboration server).
 */
export function recordEdit(
  pageId: string,
  userId: string,
  change: { beforeText?: string; afterText?: string; beforeTitle?: string; afterTitle?: string },
  opts: { onlyIntoRun?: boolean; via?: string; restore?: Set<string>; beforeDoc?: () => Uint8Array | undefined } = {},
): void {
  const textChanged = change.afterText !== undefined && change.afterText !== change.beforeText;
  const titleChanged = change.afterTitle !== undefined && change.afterTitle !== change.beforeTitle;
  const via = opts.via ?? currentAgent() ?? null;
  const restore = opts.restore ?? currentRestore();
  const now = Date.now();
  const run = openRun(pageId, userId, via, now, restore);
  if (run) {
    // Fold into the run, even a save that changes nothing, so its end stays current.
    // A new page's run needs no document to go back to: undoing it is Trash.
    const doc = textChanged && run.kind === "edited" && !run.has_doc ? (opts.beforeDoc?.() ?? null) : null;
    db.prepare(
      `UPDATE page_activity SET updated_at = ?,
         after_text = CASE WHEN ? THEN ? ELSE after_text END,
         before_text = CASE WHEN ? AND before_text IS NULL THEN ? ELSE before_text END,
         after_title = CASE WHEN ? THEN ? ELSE after_title END,
         before_title = CASE WHEN ? AND before_title IS NULL THEN ? ELSE before_title END,
         before_doc = COALESCE(before_doc, ?)
       WHERE id = ?`,
    ).run(
      now,
      textChanged ? 1 : 0,
      clip(change.afterText ?? ""),
      textChanged ? 1 : 0,
      clip(change.beforeText ?? ""),
      titleChanged ? 1 : 0,
      change.afterTitle ?? "",
      titleChanged ? 1 : 0,
      change.beforeTitle ?? "",
      doc,
      run.id,
    );
    if (textChanged || titleChanged) emit(pageId);
    return;
  }
  if ((!textChanged && !titleChanged) || opts.onlyIntoRun) return;
  const id = randomUUID();
  restore?.add(id);
  db.prepare(
    `INSERT INTO page_activity (id, page_id, user_id, kind, started_at, updated_at, before_title, after_title, before_text, after_text, via, before_doc)
     VALUES (?, ?, ?, 'edited', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    pageId,
    userId,
    now,
    now,
    titleChanged ? change.beforeTitle! : null,
    titleChanged ? change.afterTitle! : null,
    textChanged ? clip(change.beforeText ?? "") : null,
    textChanged ? clip(change.afterText!) : null,
    via,
    textChanged ? (opts.beforeDoc?.() ?? null) : null,
  );
  emit(pageId);
}

/** Someone moved a page to Trash or brought it back (only the page they picked, not its sub-pages). */
export function recordEvent(pageId: string, userId: string, kind: "trashed" | "restored"): void {
  const now = Date.now();
  db.prepare(
    "INSERT INTO page_activity (id, page_id, user_id, kind, started_at, updated_at, via) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(randomUUID(), pageId, userId, kind, now, now, currentAgent() ?? null);
  emit(pageId);
}

/** Who last put a page in Trash. */
export const trashedBy = (pageId: string): string | null =>
  (
    db.prepare("SELECT user_id FROM page_activity WHERE page_id = ? AND kind = 'trashed' ORDER BY updated_at DESC LIMIT 1").get(pageId) as
      | { user_id: string | null }
      | undefined
  )?.user_id ?? null;

/**
 * Someone changed data on a page: a row's values, a database's columns or
 * views, comments. Like text edits, one person's run of these on a page is
 * one entry: each thing keeps how it was when the run began and how it is now.
 */
export function recordData(pageId: string, userId: string, kind: DataKind, changes: DataChanges): void {
  if (!Object.keys(changes).length) return;
  const via = currentAgent() ?? null;
  const now = Date.now();
  const last = db
    .prepare(`SELECT ${ROW} FROM page_activity a WHERE a.page_id = ? ORDER BY a.updated_at DESC, a.rowid DESC LIMIT 1`)
    .get(pageId) as ActivityRow | undefined;
  const restore = currentRestore();
  if (
    last &&
    last.kind === kind &&
    last.user_id === userId &&
    last.via === via &&
    now - last.updated_at <= RUN_GAP &&
    mayJoin(last.id, restore)
  ) {
    const data = parseData(last.data);
    for (const [key, change] of Object.entries(changes)) {
      const first = data[key];
      data[key] = first
        ? { ...change, before: first.before, beforeText: first.beforeText, saved: first.saved ?? change.saved }
        : change;
    }
    db.prepare("UPDATE page_activity SET updated_at = ?, data = ? WHERE id = ?").run(now, JSON.stringify(data), last.id);
  } else {
    const id = randomUUID();
    restore?.add(id);
    db.prepare(
      "INSERT INTO page_activity (id, page_id, user_id, kind, started_at, updated_at, via, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, pageId, userId, kind, now, now, via, JSON.stringify(changes));
  }
  emit(pageId);
}

/** A data entry as lines people read ("Status: To-do → Done", "Deleted column “Due”"). Things that ended as they began are left out. */
export function describeData(kind: DataKind, changes: DataChanges): string[] {
  const lines: string[] = [];
  const typeName = (t: unknown) => String(t ?? "").replace(/_/g, "-");
  for (const c of Object.values(changes)) {
    if (same(c.before, c.after)) continue;
    if (kind === "values") lines.push(`${c.label}: ${c.beforeText || "empty"} → ${c.afterText || "empty"}`);
    else if (kind === "comment") {
      // The comment as stored (comments table columns, see commentSnap in index.ts).
      const b = c.before as { resolved_at?: number | null } | null;
      const a = c.after as { resolved_at?: number | null } | null;
      const quote = c.label.length > 80 ? `${c.label.slice(0, 79)}…` : c.label;
      if (!a) lines.push(`Deleted a comment: “${quote}”`);
      else if (!b) lines.push(`Added a comment: “${quote}”`);
      else if (!a.resolved_at === !b.resolved_at) lines.push(`Edited a comment: “${quote}”`);
      else lines.push(`${a.resolved_at ? "Resolved" : "Reopened"} a comment: “${quote}”`);
    } else {
      const noun = kind === "column" ? "column" : "view";
      const b = c.before as { name: string; type: string } | null;
      const a = c.after as { name: string; type: string } | null;
      if (!b) lines.push(`Added ${noun} “${a!.name}” (${typeName(a!.type)})`);
      else if (!a) lines.push(`Deleted ${noun} “${b.name}”`);
      else if (b.name !== a.name) lines.push(`Renamed ${noun} “${b.name}” to “${a.name}”`);
      else if (b.type !== a.type) lines.push(`Changed ${noun} “${a.name}” from ${typeName(b.type)} to ${typeName(a.type)}`);
      else lines.push(`Changed ${noun} “${a.name}”`);
    }
  }
  return lines;
}

// ── Restore ──────────────────────────────────────────────────────────────────

/** One entry, with the document from before it (for Restore). */
export function getActivity(id: string): (ActivityRow & { before_doc: Uint8Array | null }) | undefined {
  return db.prepare(`SELECT ${ROW}, a.before_doc FROM page_activity a WHERE a.id = ?`).get(id) as
    | (ActivityRow & { before_doc: Uint8Array | null })
    | undefined;
}

/** What Restore does for an entry, or null when it can't undo it. */
export function restoreAction(
  row: Pick<ActivityRow, "kind" | "has_doc" | "before_title" | "after_title"> & { data?: string | null },
  inTrash: boolean,
): "revert" | "trash" | "untrash" | null {
  if (isDataKind(row.kind)) return !inTrash && describeData(row.kind, parseData(row.data ?? null)).length ? "revert" : null;
  if (row.kind === "edited")
    return row.has_doc || (row.before_title !== null && row.before_title !== row.after_title) ? "revert" : null;
  if (row.kind === "created" || row.kind === "restored") return inTrash ? null : "trash";
  if (row.kind === "trashed") return inTrash ? "untrash" : null;
  return null;
}

/** The page's entries after this one: what putting it back as it was would also undo. */
export function laterActivity(row: Pick<ActivityRow, "id" | "page_id" | "updated_at">): number {
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM page_activity WHERE page_id = ? AND updated_at > ? AND id != ?")
      .get(row.page_id, row.updated_at, row.id) as { n: number }
  ).n;
}

// ── Diffs ────────────────────────────────────────────────────────────────────

export interface TextDiff {
  /** Lines that are new, in order (the first few, or up to FULL). */
  added: string[];
  removed: string[];
  /** How many lines in all, beyond what's listed. */
  addedCount: number;
  removedCount: number;
}

/** Above this many changed lines on each side, skip the line-by-line match and call the middle all changed. */
const MAX_LCS = 1500;
const SHOWN = 3;
/** Lines listed when someone asks to see everything an entry changed. */
const FULL = 500;

/** One line of a diff: unchanged, added or removed. */
export interface LineOp {
  op: "same" | "add" | "del";
  text: string;
}

/** Two page texts as a line-by-line diff, in order. */
export function diffLines(before: string, after: string): LineOp[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops: LineOp[] = a.slice(0, start).map((text) => ({ op: "same", text }));
  const del = (text: string) => ops.push({ op: "del", text });
  const add = (text: string) => ops.push({ op: "add", text });
  if (midA.length && midB.length && midA.length <= MAX_LCS && midB.length <= MAX_LCS) {
    // Longest common subsequence on the changed middle.
    const n = midA.length;
    const m = midB.length;
    const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        lcs[i]![j] = midA[i] === midB[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ op: "same", text: midA[i]! });
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) del(midA[i++]!);
      else add(midB[j++]!);
    }
    midA.slice(i).forEach(del);
    midB.slice(j).forEach(add);
  } else {
    midA.forEach(del);
    midB.forEach(add);
  }
  for (const text of a.slice(endA)) ops.push({ op: "same", text });
  return ops;
}

/** A line-level diff of two page texts, for the Inbox. Blank lines don't count. */
export function diffText(before: string, after: string, shown = SHOWN): TextDiff {
  const ops = diffLines(withoutTags(before), withoutTags(after));
  const keep = (op: LineOp["op"]) => ops.filter((o) => o.op === op).map((o) => o.text.trim()).filter(Boolean);
  const plus = keep("add");
  const minus = keep("del");
  return {
    added: plus.slice(0, shown).map(previewLine),
    removed: minus.slice(0, shown).map(previewLine),
    addedCount: plus.length,
    removedCount: minus.length,
  };
}

/** A Markdown line as plain-ish text, short enough for a preview. */
function previewLine(line: string): string {
  const plain = line
    .replace(/^(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s+)/, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "");
  return plain.length > 300 ? `${plain.slice(0, 299)}…` : plain;
}

// ── Reading it ───────────────────────────────────────────────────────────────

export interface ActivityItem {
  id: string;
  kind: ActivityKind | "commented";
  pageId: string;
  pageTitle: string;
  pageIcon: string | null;
  /** The page is in Trash now. */
  inTrash: boolean;
  userId: string | null;
  /** The agent that did it as that person (an MCP token or app, "Kestra AI"), or null when they did it themselves. */
  via: string | null;
  /** When the entry starts and when it was last added to (a run of edits spans both). */
  startedAt: number;
  at: number;
  /** A rename: the title before and after. */
  title?: { from: string; to: string };
  diff?: TextDiff;
  /** What Restore would do: put the page back as it was before this, move it to Trash, or out of it. */
  restore?: "revert" | "trash" | "untrash" | "uncomment";
  /** A data entry's changes as lines ("Status: To-do → Done"), the first few unless all were asked for. */
  lines?: string[];
  /** How many more lines there are. */
  more?: number;
  /** A comment: its text and the passage it's on. */
  body?: string;
  quote?: string | null;
}

type JoinedRow = ActivityRow & { page_title: string; page_icon: string | null; page_deleted: number | null };
const VISIBLE = "(p.private_owner IS NULL OR p.private_owner = ?)";

function toItem(r: JoinedRow, shown?: number): ActivityItem | null {
  const item: ActivityItem = {
    id: r.id,
    kind: r.kind,
    pageId: r.page_id,
    pageTitle: r.page_title,
    pageIcon: r.page_icon,
    inTrash: r.page_deleted !== null,
    userId: r.user_id,
    via: r.via,
    startedAt: r.started_at,
    at: r.updated_at,
  };
  if (isDataKind(r.kind)) {
    const lines = describeData(r.kind, parseData(r.data));
    if (!lines.length) return null; // everything ended as it began
    item.lines = shown === undefined ? lines.slice(0, SHOWN) : lines.slice(0, shown);
    item.more = lines.length - item.lines.length;
  }
  if (r.kind === "edited" || r.kind === "created") {
    if (r.kind === "edited" && r.before_title !== null && r.after_title !== null && r.before_title !== r.after_title)
      item.title = { from: r.before_title, to: r.after_title };
    if (r.before_text !== null && r.after_text !== null) {
      const diff = diffText(r.before_text, r.after_text, shown);
      if (diff.addedCount || diff.removedCount) item.diff = diff;
    }
    // A run of edits that ended where it began isn't news.
    if (r.kind === "edited" && !item.title && !item.diff) return null;
  }
  const restore = restoreAction(r, item.inTrash);
  if (restore) item.restore = restore;
  return item;
}

/** One entry with every line it changed (up to FULL), if this user can see its page. */
export function activityDetail(userId: string, id: string): ActivityItem | null {
  const row = db
    .prepare(
      `SELECT ${ROW}, p.title AS page_title, p.icon AS page_icon, p.deleted_at AS page_deleted
       FROM page_activity a JOIN pages p ON p.id = a.page_id WHERE a.id = ? AND ${VISIBLE}`,
    )
    .get(id, userId) as JoinedRow | undefined;
  return row ? toItem(row, FULL) : null;
}

/**
 * Everyone's history on the pages this user can see, newest first: page
 * activity and comments together, `limit` at a time, older than `before`.
 * `pageId` narrows it to one page.
 */
export function listActivity(
  userId: string,
  opts: { before?: number; limit?: number; pageId?: string; /** Changed lines listed per entry (a few unless said). */ lines?: number; /** Without what people commented when false. */ comments?: boolean } = {},
): { items: ActivityItem[]; next: number | null } {
  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  const before = opts.before ?? Number.MAX_SAFE_INTEGER;
  const onPage = opts.pageId ? " AND p.id = ?" : "";
  const pageArg = opts.pageId ? [opts.pageId] : [];
  // Twice the limit: entries that turn out to change nothing are dropped below.
  const rows = db
    .prepare(
      `SELECT ${ROW}, p.title AS page_title, p.icon AS page_icon, p.deleted_at AS page_deleted
       FROM page_activity a JOIN pages p ON p.id = a.page_id
       WHERE a.updated_at < ? AND ${VISIBLE}${onPage}
       ORDER BY a.updated_at DESC LIMIT ?`,
    )
    .all(before, userId, ...pageArg, limit * 2) as unknown as JoinedRow[];
  const comments = opts.comments === false ? [] : db
    .prepare(
      `SELECT c.id, c.page_id, c.user_id, c.via, c.body, c.quote, c.created_at, p.title AS page_title, p.icon AS page_icon,
         p.deleted_at AS page_deleted
       FROM comments c JOIN pages p ON p.id = c.page_id
       WHERE c.created_at < ? AND c.body != '' AND ${VISIBLE}${onPage}
       ORDER BY c.created_at DESC LIMIT ?`,
    )
    .all(before, userId, ...pageArg, limit) as {
    id: string;
    page_id: string;
    user_id: string | null;
    via: string | null;
    body: string;
    quote: string | null;
    created_at: number;
    page_title: string;
    page_icon: string | null;
    page_deleted: number | null;
  }[];

  const items: ActivityItem[] = [];
  for (const r of rows) {
    const item = toItem(r, opts.lines);
    if (item) items.push(item);
  }
  for (const c of comments)
    items.push({
      id: c.id,
      kind: "commented",
      pageId: c.page_id,
      pageTitle: c.page_title,
      pageIcon: c.page_icon,
      inTrash: c.page_deleted !== null,
      userId: c.user_id,
      via: c.via,
      startedAt: c.created_at,
      at: c.created_at,
      body: c.body,
      quote: c.quote,
      // Taking back a comment deletes it, which only its writer may do.
      ...(c.user_id === userId ? { restore: "uncomment" as const } : {}),
    });
  // Past the oldest row either list reached, the other could be missing some: stop there.
  let floor = 0;
  if (rows.length === limit * 2) floor = Math.max(floor, rows[rows.length - 1]!.updated_at);
  if (comments.length === limit) floor = Math.max(floor, comments[comments.length - 1]!.created_at);
  const page = items
    .filter((i) => i.at >= floor)
    .sort((x, y) => y.at - x.at)
    .slice(0, limit);
  // Where the next page starts, or null at the start of the history.
  const next = page.length === limit ? page[page.length - 1]!.at : floor || null;
  return { items: page, next };
}

// ── Who changed a page (the "Edited 7m ago" button) ──────────────────────────
// page header says when the page was last edited, with an AI mark
// when an agent did it, and opens the page's activity: who edited it, through
// which agent, MCP client or app, down to who created it. That's this page's
// history without the diffs: consecutive runs by the same person through the
// same agent are one line, and comments (which don't edit the page) are left out.

export interface PageEdit {
  id: string;
  /** The history entries this line stands for (one person's runs in a row), for its details. */
  ids: string[];
  kind: "created" | "edited" | "trashed" | "restored";
  userId: string | null;
  /** The agent the person did it through (an MCP token or app, "Kestra AI"), or null. */
  via: string | null;
  at: number;
}

/** Lines in a page's activity, besides the line for who created it. */
const EDIT_LINES = 8;

export function pageEdits(pageId: string): PageEdit[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.kind, a.user_id, a.via, a.started_at, a.updated_at, a.data,
         (a.before_text IS NOT a.after_text OR a.before_title IS NOT a.after_title) AS changed
       FROM page_activity a WHERE a.page_id = ? AND a.kind != 'comment'
       ORDER BY a.updated_at DESC, a.rowid DESC LIMIT 200`,
    )
    .all(pageId) as {
    id: string;
    kind: ActivityKind;
    user_id: string | null;
    via: string | null;
    started_at: number;
    updated_at: number;
    data: string | null;
    changed: number;
  }[];
  const edits: PageEdit[] = [];
  let created: PageEdit | undefined;
  let full = false;
  for (const r of rows) {
    // Runs that ended where they began changed nothing.
    if (isDataKind(r.kind) ? !describeData(r.kind, parseData(r.data)).length : r.kind === "edited" && !r.changed) continue;
    const edit: PageEdit = {
      id: r.id,
      ids: [r.id],
      kind: isDataKind(r.kind) ? "edited" : (r.kind as PageEdit["kind"]),
      userId: r.user_id,
      via: r.via,
      at: r.updated_at,
    };
    if (edit.kind === "created") {
      created = { ...edit, at: r.started_at };
      // Its maker's first edits fold into the entry that made the page (recordCreated).
      if (r.updated_at - r.started_at < 2000) continue;
      edit.kind = "edited";
    }
    if (full) continue; // only looking for who made the page now
    const last = edits[edits.length - 1];
    if (last && last.kind === edit.kind && last.userId === edit.userId && last.via === edit.via) {
      last.ids.push(r.id);
      continue;
    }
    if (edits.length < EDIT_LINES) edits.push(edit);
    else full = true;
  }
  // Pages made before the history was kept still have their maker.
  created ??= (() => {
    const page = db.prepare("SELECT created_by, created_at FROM pages WHERE id = ?").get(pageId) as
      | { created_by: string | null; created_at: number }
      | undefined;
    return page ? { id: `created:${pageId}`, ids: [], kind: "created" as const, userId: page.created_by, via: null, at: page.created_at } : undefined;
  })();
  return created ? [...edits, created] : edits;
}

// ── What an edit changed, and where (a line of the page's Activity, opened) ──
// opens an entry in a page's history on the page as it was, with what
// changed marked. Here an entry opens on its changed lines with a little of
// the text around them, each stretch under the heading it sits in, so you can
// see where it happened and jump there.

export type LineStyle = "h1" | "h2" | "h3" | "bullet" | "number" | "todo" | "done" | "quote" | "image" | "p";
export interface DiffLine {
  op: LineOp["op"];
  text: string;
  style: LineStyle;
}
export interface DiffHunk {
  /** The heading the change sits under, or null above the page's first heading. */
  where: string | null;
  lines: DiffLine[];
  /** Text of a block near the change that's on the page now, to find it there. */
  anchor: string | null;
}

/** Unchanged lines shown around a change. */
const CONTEXT = 2;
/** Lines shown in all; the rest of a big edit is counted. */
const DETAIL_LINES = 300;

function lineStyle(line: string): { style: LineStyle; text: string } {
  const image = /^!\[([^\]]*)\]\([^)]*\)/.exec(line);
  if (image) return { style: "image", text: image[1] || "Image" };
  const heading = /^(#{1,6})\s/.exec(line);
  const style: LineStyle = heading
    ? (`h${Math.min(heading[1]!.length, 3)}` as LineStyle)
    : /^[-*+]\s+\[[xX]\]\s/.test(line)
      ? "done"
      : /^[-*+]\s+\[ \]\s/.test(line)
        ? "todo"
        : /^[-*+]\s/.test(line)
          ? "bullet"
          : /^\d+[.)]\s/.test(line)
            ? "number"
            : /^>\s/.test(line)
              ? "quote"
              : "p";
  return { style, text: previewLine(line) };
}

/** The changed stretches of a page's text, with context and the heading each is under. */
export function diffHunks(before: string, after: string): { hunks: DiffHunk[]; more: number } {
  const ops = diffLines(withoutTags(before), withoutTags(after)).filter((o) => o.text.trim());
  // The heading each line sits under, in the text as it is after the edit.
  const under: (string | null)[] = [];
  let heading: string | null = null;
  for (const o of ops) {
    under.push(heading);
    if (o.op !== "del" && /^#{1,6}\s/.test(o.text)) heading = previewLine(o.text);
  }
  const ranges: [number, number][] = [];
  ops.forEach((o, i) => {
    if (o.op === "same") return;
    const from = Math.max(0, i - CONTEXT);
    const to = Math.min(ops.length - 1, i + CONTEXT);
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  });
  const hunks: DiffHunk[] = [];
  let shown = 0;
  let more = 0;
  for (const [from, to] of ranges) {
    const slice = ops.slice(from, to + 1);
    if (shown >= DETAIL_LINES) {
      more += slice.filter((o) => o.op !== "same").length;
      continue;
    }
    const lines = slice.map((o) => ({ op: o.op, ...lineStyle(o.text) }));
    shown += lines.length;
    const first = from + slice.findIndex((o) => o.op !== "same");
    // Find it by a line that's on the page now: the first added one, else the text around the change.
    const near = slice.find((o) => o.op === "add") ?? ops.slice(first).find((o) => o.op === "same") ?? slice.find((o) => o.op === "same");
    hunks.push({ where: under[first] ?? null, lines, anchor: near ? lineStyle(near.text).text : null });
  }
  return { hunks, more };
}

export interface PageEditDetail {
  /** A rename: the title before and after. */
  title?: { from: string; to: string };
  hunks: DiffHunk[];
  /** Changed lines not shown. */
  more: number;
  /** A row's property values, a database's columns or views, as lines ("Status: To-do → Done"). */
  lines: string[];
}

/** What a line of a page's Activity (its entries `ids`) changed on page `pageId`. */
export function pageEditDetail(pageId: string, ids: string[]): PageEditDetail {
  const wanted = ids.slice(0, 200);
  const rows = (
    wanted.length
      ? db
          .prepare(
            `SELECT ${ROW} FROM page_activity a WHERE a.page_id = ? AND a.id IN (${wanted.map(() => "?").join(", ")})
             ORDER BY a.started_at, a.rowid`,
          )
          .all(pageId, ...wanted)
      : []
  ) as unknown as ActivityRow[];
  const detail: PageEditDetail = { hunks: [], more: 0, lines: [] };
  const titled = rows.filter((r) => r.before_title !== null && r.after_title !== null);
  if (titled.length) {
    const from = titled[0]!.before_title!;
    const to = titled[titled.length - 1]!.after_title!;
    if (from !== to) detail.title = { from, to };
  }
  const texts = rows.filter((r) => r.before_text !== null && r.after_text !== null);
  if (texts.length) Object.assign(detail, diffHunks(texts[0]!.before_text!, texts[texts.length - 1]!.after_text!));
  for (const r of rows) if (isDataKind(r.kind)) detail.lines.push(...describeData(r.kind, parseData(r.data)));
  detail.lines = detail.lines.slice(0, 100);
  return detail;
}
