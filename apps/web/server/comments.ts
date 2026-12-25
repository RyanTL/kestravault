import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { currentAgent, recordData, type DataChanges } from "./activity.ts";
import type { ReplyChanges } from "./ai-changes.ts";
import type { User } from "./auth.ts";
import { db } from "./db.ts";
import { isBlock } from "./markdown.ts";
import { canAccess, docName, getPage, loadDoc, mentionLabel, resolveMentionUsers, type PageRow } from "./pages.ts";
import { withBodies } from "./synced.ts";
import type { MessageStatus } from "./threads.ts";
import type { SuggestedChange } from "../shared/suggestions.ts";
import { AI_USER_ID, hasMention, parseMentionTarget, parseRichTitle, plainTitle, richTitle, type MentionAttrs, type TitlePart } from "../shared/mention.ts";

// ── Comments ─────────────────────────────────────────────────────────────────
// discussions: a comment on some text (block_id + quote), or on the
// page as a whole, with replies under it. A thread is its first comment (no
// parent_id) and the comments naming it as their parent; where it's anchored
// and whether it's resolved are kept on that first one. When it's deleted, its
// oldest reply takes its place.
//
// A comment can hold @-mentions, stored like a title's: `body` is its words,
// what the Inbox, the history and older clients read, and `body_md` the same
// with each mention as a token (null without any).
//
// Mentioning Kestra AI (user:kestra-ai) makes it answer in the thread:
// comment-ai.ts, which imports this file and not the other way round.

export interface CommentRow {
  id: string;
  page_id: string;
  block_id: string | null;
  quote: string | null;
  user_id: string | null;
  body: string;
  created_at: number;
  resolved_at: number | null;
  via: string | null;
  parent_id: string | null;
  edited_at: number | null;
  /** Where the text is, as the editor finds it again after edits (src/editor/commentMarks.ts). */
  anchor: string | null;
  body_md: string | null;
  ai_message_id: string | null;
  /** A suggested edit: its changes as JSON (suggestions.ts), what became of it, and whether it's still in the page. */
  suggestion: string | null;
  outcome: "accepted" | "rejected" | null;
  gone: number;
}

export interface CommentDto {
  id: string;
  parentId: string | null;
  blockId: string | null;
  quote: string | null;
  anchor: string | null;
  userId: string | null;
  /** The agent it was written through; "Kestra AI" for its answers. */
  via: string | null;
  body: string;
  bodyMd: string | null;
  createdAt: number;
  editedAt: number | null;
  resolvedAt: number | null;
  /** Each emoji, in the order they were first added, and who added it. */
  reactions: { emoji: string; userIds: string[] }[];
  /** A suggested edit, and what it changes. */
  suggestion?: { changes: SuggestedChange[]; outcome: "accepted" | "rejected" | null };
  /** Kestra AI's answer: how it's going, and (for the person who asked) the chat it's in and what it changed. */
  ai?: AiState;
}

export interface AiState {
  status: MessageStatus;
  current: string | null;
  error: string | null;
  threadId?: string;
  messageId?: string;
  changes?: ReplyChanges | null;
}

export const MAX_COMMENT = 10_000;
const MAX_QUOTE = 500;
const MAX_ANCHOR = 2_000;
const MAX_REACTIONS = 20;

let listener: (pageId: string) => void = () => {};
/** Called with the page whenever its comments change. */
export const onCommentsChanged = (fn: (pageId: string) => void): void => void (listener = fn);
export const changed = (pageId: string): void => listener(pageId);

export class CommentError extends Error {
  readonly status: 400 | 403 | 404;
  constructor(message: string, status: 400 | 403 | 404 = 400) {
    super(message);
    this.status = status;
  }
}

export const getComment = (id: string) => db.prepare("SELECT * FROM comments WHERE id = ?").get(id) as CommentRow | undefined;

/** A comment on a page this user can open, or a 404. */
export function requireComment(id: string, userId: string): { row: CommentRow; page: PageRow } {
  const row = getComment(id);
  const page = row && getPage(row.page_id);
  if (!row || !page || !canAccess(page, userId)) throw new CommentError("Comment not found.", 404);
  return { row, page };
}

// ── Reading ──

export function listComments(pageId: string, userId: string): CommentDto[] {
  // One that was undone before anyone answered it isn't there at all; with replies, or settled, it stays readable.
  const rows = db.prepare("SELECT * FROM comments WHERE page_id = ? AND NOT (gone = 1 AND resolved_at IS NULL) ORDER BY created_at, rowid").all(pageId) as unknown as CommentRow[];
  const reactions = new Map<string, CommentDto["reactions"]>();
  for (const r of db
    .prepare(
      `SELECT r.comment_id, r.emoji, r.user_id FROM comment_reactions r JOIN comments c ON c.id = r.comment_id
       WHERE c.page_id = ? ORDER BY r.created_at, r.rowid`,
    )
    .all(pageId) as { comment_id: string; emoji: string; user_id: string }[]) {
    const list = reactions.get(r.comment_id) ?? [];
    const same = list.find((x) => x.emoji === r.emoji);
    if (same) same.userIds.push(r.user_id);
    else list.push({ emoji: r.emoji, userIds: [r.user_id] });
    reactions.set(r.comment_id, list);
  }
  return rows.map((r) => ({
    id: r.id,
    parentId: r.parent_id,
    blockId: r.block_id,
    quote: r.quote,
    anchor: r.anchor,
    userId: r.user_id,
    via: r.via,
    body: r.body,
    bodyMd: r.body_md,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    resolvedAt: r.resolved_at,
    reactions: reactions.get(r.id) ?? [],
    ...(r.suggestion ? { suggestion: { changes: JSON.parse(r.suggestion) as SuggestedChange[], outcome: r.outcome } } : {}),
    ...(r.ai_message_id ? { ai: aiState(r.ai_message_id, userId) } : {}),
  }));
}

let aiState: (messageId: string, userId: string) => AiState = () => ({ status: "done", current: null, error: null });
/** comment-ai.ts says how its answers are going. */
export const useAiStates = (fn: typeof aiState): void => void (aiState = fn);

/** Other people's comments on pages this user can see, and Kestra AI's answers to them, for the Inbox. */
export function inboxComments(userId: string, limit = 50) {
  const rows = db
    .prepare(
      `SELECT c.*, p.title AS page_title, p.icon AS page_icon, r.quote AS root_quote, r.block_id AS root_block, r.resolved_at AS root_resolved
       FROM comments c JOIN pages p ON p.id = c.page_id LEFT JOIN comments r ON r.id = c.parent_id
       WHERE p.deleted_at IS NULL AND (p.private_owner IS NULL OR p.private_owner = ?) AND c.body != '' AND c.gone = 0 AND c.suggestion IS NOT '[]'
         AND (c.user_id IS NULL OR c.user_id != ? OR c.ai_message_id IS NOT NULL)
       ORDER BY c.created_at DESC LIMIT ?`,
    )
    .all(userId, userId, limit) as unknown as (CommentRow & {
    page_title: string;
    page_icon: string | null;
    root_quote: string | null;
    root_block: string | null;
    root_resolved: number | null;
  })[];
  return rows.map((r) => ({
    kind: "comment" as const,
    id: r.id,
    pageId: r.page_id,
    pageTitle: r.page_title,
    pageIcon: r.page_icon,
    blockId: r.parent_id ? r.root_block : r.block_id,
    quote: r.parent_id ? r.root_quote : r.quote,
    userId: r.user_id,
    via: r.via,
    body: r.body,
    reply: r.parent_id !== null,
    suggestion: r.suggestion !== null,
    /** It @-mentions this user. */
    mentionsYou: !r.ai_message_id && partsOf(r).some((p) => typeof p !== "string" && p.kind === "user" && p.id === userId),
    createdAt: r.created_at,
    resolvedAt: r.parent_id ? r.root_resolved : r.resolved_at,
  }));
}

const partsOf = (r: Pick<CommentRow, "body" | "body_md">): TitlePart[] => (r.body_md ? parseRichTitle(r.body_md) : [r.body]);

// ── Writing ──

/** What an agent wrote: its words, with `@[label](target)` as a mention. Backslashes and @ are just themselves. */
function partsFromMarkdown(text: string): TitlePart[] {
  const parts: TitlePart[] = [];
  let at = 0;
  const markdown = resolveMentionUsers(text);
  for (const m of markdown.matchAll(/@\[(?:\\.|[^\]])*\]\(([^)\s]+)\)/g)) {
    const mention = parseMentionTarget(m[1]!);
    if (!mention) continue;
    if (m.index > at) parts.push(markdown.slice(at, m.index));
    parts.push(mention);
    at = m.index + m[0].length;
  }
  if (at < markdown.length) parts.push(markdown.slice(at));
  return parts;
}

function stored(text: { body?: string; bodyMd?: string | null; markdown?: string }, page: PageRow): { body: string; bodyMd: string | null; parts: TitlePart[] } {
  const label = (m: MentionAttrs) => mentionLabel(m, page);
  const parts = text.markdown !== undefined ? partsFromMarkdown(text.markdown) : text.bodyMd ? parseRichTitle(text.bodyMd) : [text.body ?? ""];
  const body = plainTitle(parts, label).trim();
  if (!body) throw new CommentError("Write something first.");
  if (body.length > MAX_COMMENT) throw new CommentError("That comment is too long.");
  return { body, bodyMd: hasMention(parts) ? richTitle(parts, label).trim() : null, parts };
}

export interface NewComment {
  body?: string;
  /** With mentions, as the comment field writes it (`richTitle`). */
  bodyMd?: string | null;
  /** From an agent instead: `@[label](target)` is a mention, everything else is text. */
  markdown?: string;
  blockId?: string | null;
  quote?: string | null;
  anchor?: string | null;
  /** Any comment of the thread this one answers. */
  replyTo?: string | null;
}

export function addComment(page: PageRow, user: Pick<User, "id">, input: NewComment): { row: CommentRow; mentionsAi: boolean } {
  const { body, bodyMd, parts } = stored(input, page);
  let parent: string | null = null;
  if (input.replyTo) {
    const to = getComment(input.replyTo);
    if (!to || to.page_id !== page.id) throw new CommentError("That comment was deleted.", 404);
    parent = to.parent_id ?? to.id;
  }
  const id = randomUUID();
  const own = <T>(v: T | null | undefined) => (parent ? null : (v ?? null)); // a reply is where its thread is
  insertComment({
    id,
    page_id: page.id,
    block_id: own(input.blockId?.slice(0, 100)),
    quote: own(input.quote?.trim().slice(0, MAX_QUOTE) || null),
    user_id: user.id,
    body,
    created_at: Date.now(),
    resolved_at: null,
    via: currentAgent() ?? null,
    parent_id: parent,
    edited_at: null,
    anchor: own(input.anchor && input.anchor.length <= MAX_ANCHOR ? input.anchor : null),
    body_md: bodyMd,
    ai_message_id: null,
    suggestion: null,
    outcome: null,
    gone: 0,
  });
  // Answering a resolved thread opens it again: someone has more to say.
  if (parent) db.prepare("UPDATE comments SET resolved_at = NULL WHERE id = ? AND outcome IS NULL").run(parent);
  changed(page.id);
  return { row: getComment(id)!, mentionsAi: parts.some((p) => typeof p !== "string" && p.kind === "user" && p.id === AI_USER_ID) };
}

const COLUMNS = [
  "id", "page_id", "block_id", "quote", "user_id", "body", "created_at", "resolved_at", "via", "parent_id", "edited_at", "anchor", "body_md", "ai_message_id", "suggestion", "outcome", "gone",
] as const satisfies (keyof CommentRow)[];
export const insertComment = (r: CommentRow) =>
  void db.prepare(`INSERT INTO comments (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map(() => "?").join(", ")})`).run(...COLUMNS.map((c) => r[c]));

export function resolveComment(id: string, user: Pick<User, "id">, resolved: boolean): void {
  const { row } = requireComment(id, user.id);
  const root = row.parent_id ? getComment(row.parent_id)! : row;
  if (root.suggestion) throw new CommentError(root.outcome ? "That suggestion is settled." : "Accept or reject a suggestion.");
  if (!!root.resolved_at === resolved) return;
  db.prepare("UPDATE comments SET resolved_at = ? WHERE id = ?").run(resolved ? Date.now() : null, root.id);
  recordChange(root, user.id, getComment(root.id)!);
  changed(root.page_id);
}

/** Its writer rewords it. */
export function editComment(id: string, user: Pick<User, "id">, input: Pick<NewComment, "body" | "bodyMd" | "markdown">): void {
  const { row, page } = requireComment(id, user.id);
  if (row.user_id !== user.id || row.ai_message_id || row.suggestion) throw new CommentError("Only its writer can edit a comment.", 403);
  const { body, bodyMd } = stored(input, page);
  if (body === row.body && bodyMd === row.body_md) return;
  db.prepare("UPDATE comments SET body = ?, body_md = ?, edited_at = ? WHERE id = ?").run(body, bodyMd, Date.now(), id);
  recordChange(row, user.id, getComment(id)!);
  changed(row.page_id);
}

/** Its writer deletes it. Under a first comment, the oldest reply takes its place. */
export function deleteComment(id: string, user: Pick<User, "id">): void {
  const { row } = requireComment(id, user.id);
  if (row.suggestion && !row.outcome) throw new CommentError("Reject the suggestion to take it out.");
  if (row.user_id !== user.id) throw new CommentError("Only its writer can delete a comment.", 403);
  recordChange(row, user.id, null);
  if (!row.parent_id) {
    const next = db.prepare("SELECT id FROM comments WHERE parent_id = ? ORDER BY created_at, rowid LIMIT 1").get(id) as { id: string } | undefined;
    if (next) {
      db.prepare("UPDATE comments SET parent_id = NULL, block_id = ?, quote = ?, anchor = ?, resolved_at = ? WHERE id = ?").run(
        row.block_id, row.quote, row.anchor, row.resolved_at, next.id,
      );
      db.prepare("UPDATE comments SET parent_id = ? WHERE parent_id = ?").run(next.id, id);
    }
  }
  db.prepare("DELETE FROM comments WHERE id = ?").run(id);
  changed(row.page_id);
}

/** One emoji, however many code points it's made of; not text. */
function oneEmoji(emoji: string): string {
  const value = emoji.trim();
  if (!value || value.length > 32 || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\uFE0F?\u20E3/u.test(value) || /[\s\p{L}]/u.test(value))
    throw new CommentError("React with one emoji.");
  return value;
}

/** The reactions to a page itself, in the order they were first added. */
export function pageReactions(pageId: string): CommentDto["reactions"] {
  const byEmoji = new Map<string, string[]>();
  for (const r of db.prepare("SELECT emoji, user_id FROM page_reactions WHERE page_id = ? ORDER BY created_at, rowid").all(pageId) as { emoji: string; user_id: string }[])
    byEmoji.set(r.emoji, [...(byEmoji.get(r.emoji) ?? []), r.user_id]);
  return [...byEmoji].map(([emoji, userIds]) => ({ emoji, userIds }));
}

/** React to a page this user can open, or take it back. */
export function reactToPage(page: PageRow, user: Pick<User, "id">, emoji: string, on: boolean): void {
  const value = oneEmoji(emoji);
  if (on) {
    if (pageReactions(page.id).filter((r) => r.emoji !== value).length >= MAX_REACTIONS) throw new CommentError("That page has enough reactions.");
    db.prepare("INSERT OR IGNORE INTO page_reactions (page_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)").run(page.id, user.id, value, Date.now());
  } else db.prepare("DELETE FROM page_reactions WHERE page_id = ? AND user_id = ? AND emoji = ?").run(page.id, user.id, value);
  changed(page.id);
}

export function react(id: string, user: Pick<User, "id">, emoji: string, on: boolean): void {
  const { row } = requireComment(id, user.id);
  const value = oneEmoji(emoji);
  if (on) {
    const { n } = db.prepare("SELECT COUNT(DISTINCT emoji) AS n FROM comment_reactions WHERE comment_id = ? AND emoji != ?").get(id, value) as { n: number };
    if (n >= MAX_REACTIONS) throw new CommentError("That comment has enough reactions.");
    db.prepare("INSERT OR IGNORE INTO comment_reactions (comment_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)").run(id, user.id, value, Date.now());
  } else db.prepare("DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?").run(id, user.id, value);
  changed(row.page_id);
}

/** Threads on blocks that moved to another page go with them. */
export function moveComments(from: string, to: string, blockIds: Iterable<string>): void {
  const root = db.prepare("UPDATE comments SET page_id = ? WHERE page_id = ? AND block_id = ?");
  for (const id of blockIds) root.run(to, from, id);
  db.prepare("UPDATE comments SET page_id = ? WHERE page_id = ? AND parent_id IN (SELECT id FROM comments WHERE page_id = ?)").run(to, from, to);
}

// ── In the page's history ──
// Resolving, reopening, editing and deleting one is an entry that keeps the
// whole comment, so Restore can bring it back as it was.

type CommentSnap = Omit<CommentRow, "id" | "page_id">;
const snap = ({ id: _i, page_id: _p, ...rest }: CommentRow): CommentSnap => rest;

const recordChange = (row: CommentRow, userId: string, after: CommentRow | null): void =>
  recordData(row.page_id, userId, "comment", { [row.id]: { label: row.body, before: snap(row), after: after && snap(after) } });

/** Put comments back as they were before a history entry. */
export function restoreComments(pageId: string, changes: DataChanges, userId: string): void {
  for (const [id, change] of Object.entries(changes)) {
    const before = change.before as CommentSnap | null;
    if (!before || JSON.stringify(before) === JSON.stringify(change.after)) continue;
    const now = getComment(id);
    if (now)
      db.prepare("UPDATE comments SET resolved_at = ?, body = ?, body_md = ?, edited_at = ? WHERE id = ?").run(
        now.parent_id ? null : before.resolved_at, before.body, before.body_md ?? null, before.edited_at ?? null, id,
      );
    else {
      const parent = before.parent_id && getComment(before.parent_id)?.page_id === pageId ? before.parent_id : null;
      const old = { parent_id: null, edited_at: null, anchor: null, body_md: null, ai_message_id: null, suggestion: null, outcome: null, gone: 0 }; // entries from before these
      insertComment({ ...old, ...before, parent_id: parent, id, page_id: pageId });
    }
    recordData(pageId, userId, "comment", { [id]: { label: before.body, before: now ? snap(now) : null, after: snap(getComment(id)!) } });
  }
  changed(pageId);
}

// ── Finding text to comment on ──

/** The block holding `quote` on a page, synced content included; agents name the text, not the block. */
export function blockWith(pageId: string, quote: string): string | null {
  const squash = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  const want = squash(quote);
  if (!want) return null;
  const doc = new Y.Doc();
  try {
    const state = loadDoc(docName(pageId));
    if (!state) return null;
    Y.applyUpdate(doc, state);
    const textOf = (n: Y.XmlElement | Y.XmlText): string =>
      n instanceof Y.XmlText ? n.toString().replace(/<[^>]*>/g, "") : (n.toArray() as (Y.XmlElement | Y.XmlText)[]).map(textOf).join(n.nodeName.startsWith("table") ? " " : "");
    const find = (node: Y.XmlFragment | Y.XmlElement): string | null => {
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        const own = isBlock(child) ? child.get(0) : undefined;
        if (own instanceof Y.XmlElement && squash(textOf(own)).includes(want)) return String(child.getAttribute("id"));
        const inside = find(child);
        if (inside) return inside;
      }
      return null;
    };
    return withBodies(pageId, doc, (bodies) => bodies.map(find).find((id) => id) ?? null);
  } finally {
    doc.destroy();
  }
}
