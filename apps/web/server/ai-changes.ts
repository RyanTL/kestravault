import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { db } from "./db.ts";
import { VALUE, isDatabase, listProperties, setRowValues } from "./databases.ts";
import { replaceWithMarkdown } from "./markdown.ts";
import { captureSynced, linkSynced, restoreSynced, syncedPrint } from "./synced.ts";
import type { McpContext, ToolOutcome } from "./mcp.ts";
import {
  FRAGMENT,
  canAccess,
  getPage,
  isAiLocked,
  pendingImport,
  pendingText,
  placeMovedPage,
  restorePage,
  trashPage,
  updatePage,
} from "./pages.ts";

// ── Undo for what Kestra AI changed ──────────────────────────────────────────
// Kestra AI lets you review an agent's edits when it finishes: keep them, or
// undo them all in one go. Here every chat reply that edits the workspace gets
// a ChangeTracker. Just before the reply's first edit to a page it saves the
// page as it was (its document, or its title, icon, place and row values);
// pages the reply creates are only noted. When the reply ends it saves how
// each page was left, so undo can tell whether someone changed it since.
//
// Undo writes the saved state back through the live document (open editors
// see it at once) and moves created pages to Trash; redo puts the reply's
// version back. Database columns, views and comments the AI changed are not
// tracked: they stay as they are.

/** A page body: its document (compacted Yjs update, base64) or, never opened yet, its pending Markdown. */
export type BodyState = { yjs: string } | { markdown: string };
/** A page's own fields, and a database row's raw property values by property id. */
export interface MetaState {
  title: string;
  icon: string | null;
  parentId: string | null;
  position: number;
  /** In its owner's Private section. Missing on changes saved by older builds. */
  private?: boolean;
  /** Missing on changes saved by older builds, like the next. */
  description?: string | null;
  skill?: boolean;
  values?: Record<string, unknown>;
}
/** "restored": a page a reply brought back from Trash. "trashed": one it moved there: a memory to forget, or while taking back an earlier reply (ai-memory.ts). */
export type Kind = "body" | "meta" | "created" | "trashed" | "restored";

export type Review = "pending" | "kept" | "undone";

/** What a reply changed, as the chat shows it under the answer. */
export interface ReplyChanges {
  pages: { id: string; title: string; created: boolean }[];
  review: Review;
}

const BODY_TOOLS: Record<string, string> = {
  append_to_page: "page_id",
  replace_page_content: "page_id",
  convert_table_to_database: "page_id",
  // An inline database adds its block to the parent page's body; so does a linked view.
  create_database: "parent_id",
  create_linked_database_view: "page_id",
  save_skill: "page_id",
  save_memory: "memory_id",
  restore_page_version: "page_id",
};
const META_TOOLS: Record<string, string> = { update_page: "page_id", update_database_row: "row_id", save_skill: "page_id", save_memory: "memory_id", restore_page_version: "page_id" };

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

/** The fragment's blocks in a fresh document (no edit history, so it stays small), with what's in its synced blocks. */
function captureFragment(fragment: Y.XmlFragment, userId: string): BodyState {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, cloneChildren(fragment));
  captureSynced(doc, userId);
  return { yjs: b64(Y.encodeStateAsUpdate(doc)) };
}

const cloneChildren = (fragment: Y.XmlFragment) =>
  fragment.toArray().map((n) => (n as Y.XmlElement | Y.XmlText).clone()) as (Y.XmlElement | Y.XmlText)[];

export function fragmentOf(state: { yjs: string }): Y.XmlFragment {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(state.yjs, "base64"));
  return doc.getXmlFragment(FRAGMENT);
}

export async function readBody(pageId: string, ctx: McpContext): Promise<BodyState> {
  const pending = pendingImport(pageId);
  if (pending !== null) return { markdown: pending };
  let state: BodyState = { markdown: "" };
  await ctx.editDoc(pageId, ctx.user, (fragment) => {
    state = captureFragment(fragment, ctx.user.id);
  });
  return state;
}

/** Comparable text for a body state, so "has this page changed since?" is a string compare. */
export function bodyPrint(state: BodyState): string {
  return "markdown" in state ? `md:${state.markdown}` : `y:${fragmentOf(state).toJSON()}${syncedPrint(fragmentOf(state).doc!)}`;
}

export async function writeBody(pageId: string, state: BodyState, ctx: McpContext): Promise<void> {
  if ("markdown" in state) {
    if (pendingImport(pageId) !== null) {
      db.prepare("UPDATE pages SET pending_md = ?, text = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
        state.markdown,
        pendingText(state.markdown, getPage(pageId)?.private_owner ?? null),
        Date.now(),
        ctx.user.id,
        pageId,
      );
    } else {
      const body = await linkSynced(state.markdown, pageId, ctx.user);
      await ctx.editDoc(pageId, ctx.user, (fragment) => replaceWithMarkdown(fragment, body));
    }
    return;
  }
  const source = fragmentOf(state);
  await ctx.editDoc(pageId, ctx.user, (fragment) => {
    fragment.delete(0, fragment.length);
    fragment.insert(0, cloneChildren(source));
  });
  await restoreSynced(source.doc!, ctx.user);
}

export function readMeta(pageId: string): MetaState | null {
  const page = getPage(pageId);
  if (!page) return null;
  const meta: MetaState = {
    title: page.title,
    icon: page.icon,
    parentId: page.parent_id,
    position: page.position,
    private: page.private_owner !== null,
    description: page.description,
    skill: !!page.is_skill,
  };
  if (page.parent_id && isDatabase(page.parent_id)) {
    const rows = db.prepare(`SELECT property_id, ${VALUE()} FROM db_values WHERE page_id = ?`).all(pageId) as {
      property_id: string;
      value: string;
    }[];
    meta.values = Object.fromEntries(rows.map((r) => [r.property_id, JSON.parse(r.value) as unknown]));
  }
  return meta;
}

export async function writeMeta(pageId: string, state: MetaState, ctx: McpContext): Promise<void> {
  const page = getPage(pageId);
  if (!page) return;
  const patch: Parameters<typeof updatePage>[2] = {};
  if (page.title !== state.title) patch.title = state.title;
  if (page.icon !== state.icon) patch.icon = state.icon;
  if (state.description !== undefined && page.description !== state.description) patch.description = state.description;
  if (state.skill !== undefined && !!page.is_skill !== state.skill) patch.skill = state.skill;
  if (page.parent_id !== state.parentId || page.position !== state.position) {
    // Its old parent may be gone (or in Trash) by now: then leave it where it is.
    const parent = state.parentId ? getPage(state.parentId) : null;
    if (!state.parentId || (parent && parent.deleted_at === null && canAccess(parent, ctx.user.id))) {
      patch.parentId = state.parentId;
      patch.position = state.position;
    }
  }
  // Back at the top level, a page also goes back to its section: a private page
  // that was moved into a shared one must not come back shared.
  if (state.parentId === null && state.private !== undefined && state.private !== (page.private_owner !== null)) {
    patch.private = state.private;
    patch.position = state.position;
  }
  if (Object.keys(patch).length) {
    updatePage(pageId, ctx.user.id, patch);
    // Its block follows it between its parents' bodies, as when it moved.
    await placeMovedPage(pageId, page.parent_id, ctx.user.id, async (id, edit) => {
      if (!isAiLocked(id)) await ctx.editDoc(id, ctx.user, edit);
    });
  }
  if (state.values && page.parent_id && isDatabase(page.parent_id)) {
    const now = readMeta(pageId)?.values ?? {};
    for (const prop of listProperties(page.parent_id)) {
      const want = state.values[prop.id] ?? null;
      if (JSON.stringify(now[prop.id] ?? null) === JSON.stringify(want)) continue;
      try {
        setRowValues(pageId, ctx.user.id, { [prop.id]: want }, { shift: false });
      } catch {
        // A computed or since-changed column: leave that one value as it is.
      }
    }
  }
  ctx.broadcast({ type: "pages" });
  if (page.parent_id && isDatabase(page.parent_id)) ctx.broadcast({ type: "database", pageId: page.parent_id });
}

/** Comparable text for a page's fields. What a change saved by an older build doesn't have, `like` leaves out. */
const metaPrint = (m: MetaState | null, like: MetaState | null) =>
  JSON.stringify(
    m && {
      ...m,
      private: like?.private === undefined ? undefined : m.private,
      description: like?.description === undefined ? undefined : m.description,
      skill: like?.skill === undefined ? undefined : m.skill,
    },
  );

/** Notes, for one reply, what each page looked like before the reply first changed it. */
export class ChangeTracker {
  readonly messageId: string;
  private readonly ctx: McpContext;
  private readonly saved = new Map<string, Promise<void>>();
  private readonly created = new Set<string>();

  constructor(messageId: string, ctx: McpContext) {
    this.messageId = messageId;
    this.ctx = ctx;
  }

  /** Before a tool runs: save the page it's about to change, once per page and kind. */
  async before(name: string, args: Record<string, unknown>): Promise<void> {
    if (args.suggest === true) return; // each suggestion is accepted or rejected on the page
    for (const [kind, tools] of [["body", BODY_TOOLS], ["meta", META_TOOLS]] as const) {
      const id = tools[name] && args[tools[name]];
      if (kind === "body" && ((name === "save_skill" && args.instructions === undefined) || (name === "save_memory" && args.content === undefined))) continue;
      if (typeof id === "string") await this.save(id, kind);
    }
    if (name === "update_database_rows" && Array.isArray(args.row_ids)) await Promise.all(args.row_ids.map((id) => this.save(String(id), "meta")));
  }

  /** Save a page as it is now, unless this reply already did (or made the page itself). */
  async save(id: string, kind: "body" | "meta"): Promise<void> {
    if (this.created.has(id)) return;
    const page = getPage(id);
    if (!canAccess(page, this.ctx.user.id)) return; // the tool will fail; nothing to save
    const key = `${kind}:${id}`;
    if (!this.saved.has(key))
      this.saved.set(
        key,
        (async () => {
          const before = kind === "body" ? await readBody(id, this.ctx) : readMeta(id);
          this.insert(id, kind, before);
        })().catch(() => {}),
      );
    await this.saved.get(key);
  }

  /** After a tool ran: note the pages it created (undo moves them to Trash). */
  after(name: string, outcome: ToolOutcome): void {
    if (!outcome.ok) return;
    const r = outcome.result as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    if (name === "forget_memory") return this.trashed(r.memory.id);
    if (name === "restore_page") return this.insert(r.page.id, "restored", null);
    const ids: unknown[] =
      name === "create_page" || (name === "save_skill" && r.created)
        ? [r.page?.id]
        : name === "save_memory" && r.created
          ? [r.memory?.id]
        : name === "create_database" || name === "convert_table_to_database"
          ? [r.database?.id]
          : name === "add_database_rows"
            ? ((r.rows as { id: string }[] | undefined) ?? []).map((x) => x.id)
            : [];
    for (const id of ids)
      if (typeof id === "string" && !this.created.has(id)) {
        this.created.add(id);
        this.insert(id, "created", null);
      }
  }

  /** Note a page this reply moved to Trash (undo restores it). */
  trashed(id: string): void {
    this.insert(id, "trashed", null);
  }

  /** When the reply ends: save how it left each page it edited. */
  async finish(): Promise<void> {
    await Promise.all(this.saved.values());
    const rows = db
      .prepare("SELECT id, page_id, kind FROM ai_changes WHERE message_id = ? AND kind IN ('body', 'meta')")
      .all(this.messageId) as { id: string; page_id: string; kind: Kind }[];
    for (const r of rows) {
      try {
        if (!getPage(r.page_id)) continue;
        const after = r.kind === "body" ? await readBody(r.page_id, this.ctx) : readMeta(r.page_id);
        db.prepare("UPDATE ai_changes SET after = ? WHERE id = ?").run(JSON.stringify(after), r.id);
      } catch {
        /* the page went away mid-reply */
      }
    }
  }

  private insert(pageId: string, kind: Kind, before: unknown): void {
    db.prepare(
      "INSERT INTO ai_changes (id, message_id, page_id, kind, before, after, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)",
    ).run(randomUUID(), this.messageId, pageId, kind, before === null ? null : JSON.stringify(before), Date.now());
  }
}

export interface ChangeRow {
  id: string;
  page_id: string;
  kind: Kind;
  before: string | null;
  after: string | null;
}

export const changeRows = (messageId: string) =>
  db
    .prepare("SELECT id, page_id, kind, before, after FROM ai_changes WHERE message_id = ? ORDER BY created_at, rowid")
    .all(messageId) as unknown as ChangeRow[];

/** What a reply changed (pages this user can still open), or null when it changed nothing. */
export function replyChanges(messageId: string, userId: string, review: string | null): ReplyChanges | null {
  const seen = new Map<string, { id: string; title: string; created: boolean }>();
  for (const r of changeRows(messageId)) {
    const page = getPage(r.page_id);
    if (!canAccess(page, userId)) continue;
    const had = seen.get(r.page_id);
    seen.set(r.page_id, { id: page.id, title: page.title || "Untitled", created: (had?.created ?? false) || r.kind === "created" });
  }
  if (!seen.size) return null;
  return { pages: [...seen.values()], review: review === "kept" || review === "undone" ? review : "pending" };
}

/** The message's owner, its review state, and whether it's still being written. */
function ownedMessage(userId: string, messageId: string) {
  return db
    .prepare(
      "SELECT m.id, m.review, m.status FROM ai_messages m JOIN ai_threads t ON t.id = m.thread_id WHERE m.id = ? AND t.user_id = ? AND m.role = 'assistant'",
    )
    .get(messageId, userId) as { id: string; review: string | null; status: string } | undefined;
}

export class ChangesError extends Error {
  readonly status: 404 | 409;
  /** Pages edited since the reply (undo) or since the undo (redo). */
  readonly changedSince: string[];
  constructor(message: string, status: 404 | 409, changedSince: string[] = []) {
    super(message);
    this.status = status;
    this.changedSince = changedSince;
  }
}

/**
 * Put every page a reply changed back as it was before (`to: "before"`, undo)
 * or as the reply left it (`to: "after"`, redo). If a page was edited since,
 * nothing is written and a 409 names those pages, unless `force`.
 */
export async function revertReply(
  userId: string,
  messageId: string,
  to: "before" | "after",
  ctx: McpContext,
  force = false,
): Promise<ReplyChanges | null> {
  const msg = ownedMessage(userId, messageId);
  if (!msg) throw new ChangesError("Reply not found.", 404);
  if (msg.status === "streaming") throw new ChangesError("Kestra AI is still working. Stop it or wait.", 409);
  const rows = changeRows(messageId).filter((r) => canAccess(getPage(r.page_id), userId));

  if (!force) {
    // Each page should still look the way the other side left it.
    const expect = to === "before" ? "after" : "before";
    const changed: string[] = [];
    for (const r of rows) {
      const want = r[expect];
      if (!(r.kind === "body" || r.kind === "meta") || want === null) continue;
      const was = JSON.parse(want) as unknown;
      const same =
        r.kind === "body"
          ? bodyPrint(await readBody(r.page_id, ctx)) === bodyPrint(was as BodyState)
          : metaPrint(readMeta(r.page_id), was as MetaState) === metaPrint(was as MetaState, was as MetaState);
      if (!same) changed.push(getPage(r.page_id)?.title || "Untitled");
    }
    if (changed.length)
      throw new ChangesError(
        `${changed.length === 1 ? `“${changed[0]}” was` : `${changed.length} pages were`} edited after this reply. ${
          to === "before" ? "Undoing" : "Redoing"
        } will replace those edits too.`,
        409,
        changed,
      );
  }

  // Pages it trashed come back first on undo, and pages it created go last (so
  // edits inside them don't matter); the other way round on redo.
  const rank = (r: ChangeRow) => (r.kind === "trashed" ? 0 : r.kind === "created" || r.kind === "restored" ? 2 : 1);
  const ordered = [...rows].sort((a, b) => rank(a) - rank(b));
  if (to === "after") ordered.reverse();
  for (const r of ordered) {
    const state = r[to];
    if (r.kind !== "body" && r.kind !== "meta") {
      const trash = (r.kind !== "trashed") === (to === "before");
      const page = getPage(r.page_id);
      if (!page) continue;
      if (trash && page.deleted_at === null) trashPage(page.id, userId);
      else if (!trash && page.deleted_at !== null) restorePage(page.id, userId);
      ctx.broadcast({ type: "pages" });
      if (page.parent_id && isDatabase(page.parent_id)) ctx.broadcast({ type: "database", pageId: page.parent_id });
    } else if (state !== null) {
      if (r.kind === "body") await writeBody(r.page_id, JSON.parse(state) as BodyState, ctx);
      else await writeMeta(r.page_id, JSON.parse(state) as MetaState, ctx);
    }
  }
  const review = to === "before" ? "undone" : "kept";
  db.prepare("UPDATE ai_messages SET review = ? WHERE id = ?").run(review, messageId);
  return replyChanges(messageId, userId, review);
}

/** Accept a reply's changes: nothing on the pages moves, the review just closes. */
export function keepReply(userId: string, messageId: string): ReplyChanges | null {
  const msg = ownedMessage(userId, messageId);
  if (!msg) throw new ChangesError("Reply not found.", 404);
  db.prepare("UPDATE ai_messages SET review = 'kept' WHERE id = ?").run(messageId);
  return replyChanges(messageId, userId, "kept");
}

// agent never stacks up reviews: carrying on the conversation builds
// on what it just did. So asking again in a chat keeps the replies before it
// that were still waiting (each keeps its Undo), and Keep on a page's banner
// keeps every reply of yours waiting on that page, not just the newest.

/** Keep the finished replies in this chat that changed pages and still wait for review. */
export function keepEarlierReplies(threadId: string): void {
  db.prepare(
    `UPDATE ai_messages SET review = 'kept'
     WHERE thread_id = ? AND role = 'assistant' AND review IS NULL AND status != 'streaming'
       AND EXISTS (SELECT 1 FROM ai_changes c WHERE c.message_id = ai_messages.id)`,
  ).run(threadId);
}

/** Keep every finished reply of this user's that changed the page and still waits for review. */
export function keepPage(userId: string, pageId: string): void {
  db.prepare(
    `UPDATE ai_messages SET review = 'kept'
     WHERE review IS NULL AND status != 'streaming' AND role = 'assistant'
       AND id IN (SELECT c.message_id FROM ai_changes c WHERE c.page_id = ?)
       AND thread_id IN (SELECT id FROM ai_threads WHERE user_id = ?)`,
  ).run(pageId, userId);
}

/** The newest finished reply of this user's that changed the page and still waits for review. */
export function pendingForPage(
  userId: string,
  pageId: string,
): { threadId: string; messageId: string; changes: ReplyChanges } | null {
  const row = db
    .prepare(
      `SELECT m.id, m.thread_id FROM ai_changes c
       JOIN ai_messages m ON m.id = c.message_id
       JOIN ai_threads t ON t.id = m.thread_id
       WHERE c.page_id = ? AND t.user_id = ? AND m.review IS NULL AND m.status != 'streaming'
       ORDER BY c.created_at DESC LIMIT 1`,
    )
    .get(pageId, userId) as { id: string; thread_id: string } | undefined;
  if (!row) return null;
  const changes = replyChanges(row.id, userId, null);
  return changes ? { threadId: row.thread_id, messageId: row.id, changes } : null;
}
