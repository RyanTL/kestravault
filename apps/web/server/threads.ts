import { randomUUID } from "node:crypto";
import { db, getSetting, setSetting } from "./db.ts";
import { generate as aiGenerate, type AiEffort, type ChatMessage, type GenerateRequest } from "./ai.ts";
import type { ToolActivity } from "./ai-tools.ts";
import { ChangeTracker, keepEarlierReplies, replyChanges, type ReplyChanges } from "./ai-changes.ts";
import { type AttachmentData, type AttachmentMeta, deleteAttachments, readAttachment } from "./attachments.ts";
import { actionLogs } from "./ai-memory.ts";
import type { McpContext } from "./mcp.ts";
import { aiLockedIds, canAccess, getPage } from "./pages.ts";
import { noteUse, skillFor } from "./skills.ts";

// ── Kestra AI chat threads ───────────────────────────────────────────────────
// A thread belongs to one person and only they can list, read, stream, stop or
// delete it. Sending a message stores it and starts the reply on the server:
// the reply is an assistant row with status "streaming" whose content grows as
// the model writes. The HTTP request that started it doesn't own it, so a
// closed tab or a dropped connection never cancels a reply; only stopReply()
// (or deleting the thread) does. Readers stream a message from a character
// offset, so a client that reconnects asks for "everything after N" and gets
// exactly what it missed.
//
// While a reply streams, its text lives in memory (and is flushed to the row
// every FLUSH_MS); readers see the in-memory copy, so they never lag behind
// the flush. If the server restarts mid-reply, markInterrupted() turns the
// leftover "streaming" rows into "interrupted", keeping the partial text.

export type MessageStatus = "streaming" | "done" | "error" | "stopped" | "interrupted";
export type Generate = (req: GenerateRequest) => Promise<string>;
export type { ToolActivity };

export interface ThreadDto {
  id: string;
  pageId: string | null;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** A reply is being written right now. */
  streaming: boolean;
}

export interface MessageDto {
  id: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  error: string | null;
  model: string | null;
  createdAt: number;
  /** When the reply stopped being written (its last write while streaming). */
  updatedAt: number;
  /** Workspace tools the reply used, in order. */
  steps: ToolActivity[];
  /** While streaming: the tool call running right now ("Reading Roadmap"), if any. */
  current: string | null;
  /** Pages the reply changed and whether they were kept or undone; null if it changed none. */
  changes: ReplyChanges | null;
  /** Files the user added to this message. */
  attachments: AttachmentMeta[];
  /** The page text the user had selected when they sent this message. */
  quote: Quote | null;
  /** The skill it runs (skills.ts). */
  skill: MessageSkill | null;
}

/** The most selected text kept with a message. */
export const MAX_QUOTE = 20_000;

export interface Quote {
  pageId: string;
  blockId: string | null;
  text: string;
}

export interface MessageSkill {
  id: string;
  title: string;
}

interface ThreadRow {
  id: string;
  user_id: string;
  page_id: string | null;
  title: string;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  id: string;
  thread_id: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  error: string | null;
  model: string | null;
  created_at: number;
  updated_at: number;
  steps: string | null;
  attachments: string | null;
  quote: string | null;
  skill: string | null;
  review: string | null;
}

const FLUSH_MS = 250;
const HISTORY_LIMIT = 30;
/** Only this many of a thread's newest attachments are sent with a reply; older ones are named, not shown. */
const HISTORY_ATTACHMENTS = 12;
const TITLE_MAX = 80;

interface Live {
  threadId: string;
  content: string;
  steps: ToolActivity[];
  /** The tool call running right now, shown as the reply's live step. */
  current: string | null;
  controller: AbortController;
  listeners: Set<() => void>;
  flushTimer?: ReturnType<typeof setTimeout>;
  /** Settles once the reply's final row is written (tests await it). */
  finished: Promise<void>;
}
const live = new Map<string, Live>();

const notify = (l: Live) => {
  for (const fn of [...l.listeners]) fn();
};

// ── Threads ──────────────────────────────────────────────────────────────────

function threadRow(userId: string, id: string): ThreadRow | undefined {
  return db.prepare("SELECT * FROM ai_threads WHERE id = ? AND user_id = ?").get(id, userId) as ThreadRow | undefined;
}

function isStreaming(threadId: string): boolean {
  for (const l of live.values()) if (l.threadId === threadId) return true;
  return false;
}

const toThread = (r: ThreadRow): ThreadDto => ({
  id: r.id,
  pageId: r.page_id,
  title: r.title,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  streaming: isStreaming(r.id),
});

export function listThreads(userId: string, limit = 100): ThreadDto[] {
  const rows = db
    .prepare("SELECT * FROM ai_threads WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?")
    .all(userId, limit) as unknown as ThreadRow[];
  return rows.map(toThread);
}

/** `pageId` must already be checked as readable by the caller (or omitted). */
export function createThread(userId: string, opts: { pageId?: string | null; title?: string } = {}): ThreadDto {
  const now = Date.now();
  const id = randomUUID();
  db.prepare(
    "INSERT INTO ai_threads (id, user_id, page_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, userId, opts.pageId ?? null, (opts.title ?? "").slice(0, TITLE_MAX), now, now);
  return toThread(threadRow(userId, id)!);
}

export function getThread(userId: string, id: string): { thread: ThreadDto; messages: MessageDto[] } | undefined {
  const row = threadRow(userId, id);
  if (!row) return undefined;
  const rows = db
    .prepare("SELECT * FROM ai_messages WHERE thread_id = ? ORDER BY seq")
    .all(id) as unknown as MessageRow[];
  return { thread: toThread(row), messages: rows.map((r) => toMessage(r, userId)) };
}

export function renameThread(userId: string, id: string, title: string): boolean {
  return (
    db
      .prepare("UPDATE ai_threads SET title = ? WHERE id = ? AND user_id = ?")
      .run(title.trim().slice(0, TITLE_MAX), id, userId).changes > 0
  );
}

export function deleteThread(userId: string, id: string): boolean {
  if (!threadRow(userId, id)) return false;
  stopReply(userId, id);
  for (const [mid, l] of live) if (l.threadId === id) finishLive(mid, l, "stopped");
  const rows = db.prepare("SELECT attachments FROM ai_messages WHERE thread_id = ? AND attachments IS NOT NULL").all(id) as {
    attachments: string;
  }[];
  deleteAttachments(
    userId,
    rows.flatMap((r) => parseList<AttachmentMeta>(r.attachments).map((a) => a.id)),
  );
  db.prepare("DELETE FROM ai_threads WHERE id = ? AND user_id = ?").run(id, userId);
  return true;
}

// ── Messages ─────────────────────────────────────────────────────────────────

function toMessage(r: MessageRow, userId: string): MessageDto {
  const l = live.get(r.id);
  // A "streaming" row with no live reply behind it is left over from before a
  // restart that markInterrupted() hasn't seen yet; report it as interrupted.
  const status: MessageStatus = r.status === "streaming" && !l ? "interrupted" : r.status;
  return {
    id: r.id,
    seq: r.seq,
    role: r.role,
    content: l ? l.content : r.content,
    status,
    error: r.error,
    model: r.model,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    steps: l ? l.steps : parseList<ToolActivity>(r.steps),
    current: l ? l.current : null,
    changes: r.role === "assistant" && !l && r.steps ? replyChanges(r.id, userId, r.review) : null,
    attachments: parseList<AttachmentMeta>(r.attachments),
    quote: parseJson<Quote>(r.quote),
    skill: parseJson<MessageSkill>(r.skill),
  };
}

function parseJson<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/**
 * The selected text as the model reads it, ahead of the question. A page that
 * was archived, locked from AI or taken away since keeps its text to itself.
 */
function quoteBlock(q: Quote | null, userId: string, locked: Set<string>): string {
  if (!q) return "";
  const page = getPage(q.pageId);
  if (!canAccess(page, userId) || page.archived_at !== null || locked.has(page.id))
    return "(The user selected text on a page you can no longer read.)\n\n";
  const title = (page.title || "Untitled").replace(/"/g, "'");
  return `<selection page="${page.id}" title="${title}">\n${q.text}\n</selection>\n\n`;
}

/** A skill's instructions ahead of the message that runs it, as its page reads now. */
function skillText(s: MessageSkill | null, userId: string, locked: Set<string>): string {
  if (!s) return "";
  const found = skillFor(userId, s.id, locked);
  return `${found?.block ?? "(The user ran a skill whose page you can no longer read.)"}\n\n`;
}

function parseList<T>(json: string | null): T[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function messageRow(id: string): MessageRow | undefined {
  return db.prepare("SELECT * FROM ai_messages WHERE id = ?").get(id) as MessageRow | undefined;
}

/**
 * The conversation so far, as the model sees it: finished turns with text or
 * files. The newest HISTORY_ATTACHMENTS files come with their bytes; older
 * ones are only named, so a long chat with many screenshots stays sendable.
 * `withActions` adds what each earlier reply did in the workspace (which pages
 * it changed, from what to what), so a follow-up like "put those back" works.
 */
export function threadHistory(threadId: string, userId: string, withActions = false, limit = HISTORY_LIMIT): ChatMessage[] {
  const rows = db
    .prepare(
      "SELECT id, role, content, attachments, quote, skill, status, steps, review FROM ai_messages WHERE thread_id = ? AND (content != '' OR attachments IS NOT NULL OR skill IS NOT NULL OR (steps IS NOT NULL AND steps != '[]')) AND (role = 'user' OR status != 'streaming') ORDER BY seq DESC LIMIT ?",
    )
    .all(threadId, limit) as unknown as MessageRow[];
  const actions = withActions
    ? actionLogs(
        rows.filter((r) => r.role === "assistant").map((r) => ({ ...r, steps: parseList<ToolActivity>(r.steps) })),
        userId,
      )
    : new Map<string, string>();
  let budget = HISTORY_ATTACHMENTS;
  const locked = rows.some((r) => r.quote || r.skill) ? aiLockedIds() : new Set<string>();
  const out = rows.map((r): ChatMessage => {
    const metas = parseList<AttachmentMeta>(r.attachments);
    const log = actions.get(r.id);
    const skill = parseJson<MessageSkill>(r.skill);
    const words = r.content || (skill ? "Run this skill." : "");
    const content = skillText(skill, userId, locked) + quoteBlock(parseJson<Quote>(r.quote), userId, locked) + words;
    if (!metas.length) return { role: r.role, content, ...(log ? { actions: log } : {}) };
    const files: AttachmentData[] = [];
    const dropped: string[] = [];
    for (const m of [...metas].reverse()) {
      const a = budget > 0 ? readAttachment(m.id, userId) : null;
      if (a) {
        files.unshift(a);
        budget--;
      } else dropped.unshift(m.name);
    }
    const note = dropped.length ? `\n\n(Earlier attachments no longer shown: ${dropped.join(", ")})` : "";
    return { role: r.role, content: content + note, attachments: files };
  });
  return out.reverse();
}

/** The message a stream request means: the given one in this thread, else the thread's latest reply. */
export function streamTarget(userId: string, threadId: string, messageId?: string): string | undefined {
  if (!threadRow(userId, threadId)) return undefined;
  const row = (
    messageId
      ? db.prepare("SELECT id FROM ai_messages WHERE id = ? AND thread_id = ?").get(messageId, threadId)
      : db
          .prepare("SELECT id FROM ai_messages WHERE thread_id = ? AND role = 'assistant' ORDER BY seq DESC LIMIT 1")
          .get(threadId)
  ) as { id: string } | undefined;
  return row?.id;
}

export class ThreadError extends Error {
  readonly status: 400 | 404 | 409;
  constructor(message: string, status: 400 | 404 | 409) {
    super(message);
    this.status = status;
  }
}

/**
 * Store the user's message and start the reply in the background. `system` is
 * built by the caller (it depends on page permissions); the history comes from
 * the thread itself, so the client can't rewrite earlier turns.
 */
export function startReply(opts: {
  userId: string;
  threadId: string;
  content: string;
  /** Files already checked as this user's (attachmentsMeta). */
  attachments?: AttachmentMeta[];
  /** Page text the caller has checked this user may show the AI. */
  quote?: Quote | null;
  /** A skill the caller has checked this user can run (skillFor). */
  skill?: MessageSkill | null;
  system: string;
  model?: string;
  effort?: AiEffort;
  generate?: Generate;
  /** Let the reply use the workspace tools, acting as this user (Claude only). */
  tools?: McpContext;
  /** How many of the chat's newest messages the reply sees. */
  history?: number;
}): { userMessage: MessageDto; reply: MessageDto; thread: ThreadDto } {
  const content = opts.content.trim();
  const attachments = opts.attachments ?? [];
  if (!content && !attachments.length && !opts.skill) throw new ThreadError("Ask something first.", 400);
  const thread = threadRow(opts.userId, opts.threadId);
  if (!thread) throw new ThreadError("Chat not found.", 404);
  if (isStreaming(thread.id)) throw new ThreadError("Kestra AI is still answering. Stop it or wait.", 409);

  const now = Date.now();
  const userId = randomUUID();
  const replyId = randomUUID();
  db.exec("BEGIN IMMEDIATE");
  try {
    const { next } = db
      .prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM ai_messages WHERE thread_id = ?")
      .get(thread.id) as { next: number };
    const insert = db.prepare(
      "INSERT INTO ai_messages (id, thread_id, seq, role, content, status, model, created_at, updated_at, attachments, quote, skill) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    // Asking again keeps what earlier replies here changed (they can still be undone).
    keepEarlierReplies(thread.id);
    const files = attachments.length ? JSON.stringify(attachments) : null;
    insert.run(userId, thread.id, next, "user", content, "done", null, now, now, files, opts.quote ? JSON.stringify(opts.quote) : null, opts.skill ? JSON.stringify(opts.skill) : null);
    insert.run(replyId, thread.id, next + 1, "assistant", "", "streaming", opts.model ?? null, now, now, null, null, null);
    const title = content || opts.skill?.title || attachments.map((a) => a.name).join(", ");
    db.prepare(
      "UPDATE ai_threads SET updated_at = ?, title = CASE WHEN title = '' THEN ? ELSE title END WHERE id = ?",
    ).run(now, title.replace(/\s+/g, " ").slice(0, TITLE_MAX), thread.id);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  if (opts.skill) noteUse(opts.userId, opts.skill.id, null);
  const controller = new AbortController();
  let settle!: () => void;
  const l: Live = {
    threadId: thread.id,
    content: "",
    steps: [],
    current: null,
    controller,
    listeners: new Set(),
    finished: new Promise<void>((r) => (settle = r)),
  };
  live.set(replyId, l);

  const messages = threadHistory(thread.id, opts.userId, !!opts.tools, opts.history);
  const tracker = opts.tools ? new ChangeTracker(replyId, opts.tools) : undefined;
  void (async () => {
    try {
      const text = await (opts.generate ?? aiGenerate)({
        system: opts.system,
        messages,
        model: opts.model,
        effort: opts.effort,
        signal: controller.signal,
        onDelta: (t) => appendLive(replyId, l, t),
        workspace: opts.tools
          ? {
              ctx: opts.tools,
              onTool: (a) => addStep(replyId, l, a),
              onToolStart: (label) => setCurrent(l, label),
              changes: tracker,
            }
          : undefined,
      });
      // Some providers return the full text without streaming every piece.
      if (!controller.signal.aborted && text && text.length > l.content.length && text.startsWith(l.content))
        appendLive(replyId, l, text.slice(l.content.length));
      await tracker?.finish().catch(() => {});
      finishLive(replyId, l, controller.signal.aborted ? "stopped" : "done");
    } catch (err) {
      await tracker?.finish().catch(() => {});
      if (controller.signal.aborted) finishLive(replyId, l, "stopped");
      else finishLive(replyId, l, "error", (err as Error).message || "The AI request failed.");
    } finally {
      settle();
    }
  })();

  const got = getThread(opts.userId, thread.id)!;
  return {
    thread: got.thread,
    userMessage: got.messages.find((m) => m.id === userId)!,
    reply: got.messages.find((m) => m.id === replyId)!,
  };
}

function appendLive(id: string, l: Live, text: string): void {
  if (!text || live.get(id) !== l) return;
  l.content += text;
  l.flushTimer ??= setTimeout(() => {
    l.flushTimer = undefined;
    if (live.get(id) === l)
      db.prepare("UPDATE ai_messages SET content = ?, updated_at = ? WHERE id = ?").run(l.content, Date.now(), id);
  }, FLUSH_MS);
  notify(l);
}

function setCurrent(l: Live, label: string | null): void {
  l.current = label;
  notify(l);
}

function addStep(id: string, l: Live, step: ToolActivity): void {
  if (live.get(id) !== l) return;
  l.current = null;
  l.steps.push(step);
  db.prepare("UPDATE ai_messages SET steps = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(l.steps), Date.now(), id);
  notify(l);
}

function finishLive(id: string, l: Live, status: MessageStatus, error?: string): void {
  if (live.get(id) !== l) return;
  if (l.flushTimer) clearTimeout(l.flushTimer);
  const now = Date.now();
  db.prepare("UPDATE ai_messages SET content = ?, status = ?, error = ?, updated_at = ? WHERE id = ?").run(
    l.content,
    status,
    error ?? null,
    now,
    id,
  );
  db.prepare("UPDATE ai_threads SET updated_at = ? WHERE id = ?").run(now, l.threadId);
  live.delete(id);
  notify(l);
}

// ── Edits from the editor's Ask AI card ──────────────────────────────────────
// Accepting the card's result is kept as a chat of its own: what you asked,
// what the AI wrote, and the page as it was just before, so the chat's Undo
// card can put it back. The client applies the edit itself (it knows the
// selection), so recording is two calls: recordInlineEdit() before it touches
// the page, finishInlineEdit() once the edit has reached the server.

/** `pageId` must already be checked as readable by the caller. */
export async function recordInlineEdit(opts: {
  userId: string;
  pageId: string;
  request: string;
  result: string;
  model?: string;
  ctx: McpContext;
}): Promise<{ threadId: string; messageId: string }> {
  const request = opts.request.trim();
  if (!request || !opts.result.trim()) throw new ThreadError("Nothing to save.", 400);
  const thread = createThread(opts.userId, { pageId: opts.pageId, title: request.split("\n")[0]!.trim() });
  const now = Date.now();
  const messageId = randomUUID();
  const insert = db.prepare(
    "INSERT INTO ai_messages (id, thread_id, seq, role, content, status, model, created_at, updated_at, steps, review) VALUES (?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?)",
  );
  insert.run(randomUUID(), thread.id, 1, "user", request, null, now, now, null, null);
  // Already accepted, so no "review this page" banner: the chat's card offers Undo.
  insert.run(messageId, thread.id, 2, "assistant", opts.result, opts.model ?? null, now, now, "[]", "kept");
  await new ChangeTracker(messageId, opts.ctx).before("replace_page_content", { page_id: opts.pageId });
  return { threadId: thread.id, messageId };
}

/** Save how the edit left the page, so a later Undo can tell if it was edited since. */
export async function finishInlineEdit(userId: string, messageId: string, ctx: McpContext): Promise<boolean> {
  const owned = db
    .prepare("SELECT 1 FROM ai_messages m JOIN ai_threads t ON t.id = m.thread_id WHERE m.id = ? AND t.user_id = ?")
    .get(messageId, userId);
  if (!owned) return false;
  await new ChangeTracker(messageId, ctx).finish();
  return true;
}

/** Stop the reply being written in a thread. False if the thread isn't the user's. */
export function stopReply(userId: string, threadId: string): boolean {
  if (!threadRow(userId, threadId)) return false;
  for (const l of live.values()) if (l.threadId === threadId) l.controller.abort();
  return true;
}

/** Resolves once every reply in the thread has finished (tests and shutdown). */
export async function settled(threadId: string): Promise<void> {
  await Promise.all([...live.values()].filter((l) => l.threadId === threadId).map((l) => l.finished));
}

/** How a reply is going, for showing it outside its chat (comments.ts). */
export function replyState(id: string) {
  const row = db
    .prepare("SELECT m.thread_id, m.review, t.user_id FROM ai_messages m JOIN ai_threads t ON t.id = m.thread_id WHERE m.id = ?")
    .get(id) as { thread_id: string; review: string | null; user_id: string } | undefined;
  const s = row && snapshot(id);
  return s && { threadId: row.thread_id, userId: row.user_id, review: row.review, status: s.status, current: s.current, error: s.error };
}

function snapshot(
  id: string,
): { content: string; status: MessageStatus; error: string | null; steps: ToolActivity[]; current: string | null } | undefined {
  const row = messageRow(id);
  if (!row) return undefined;
  const l = live.get(id);
  const status: MessageStatus = row.status === "streaming" && !l ? "interrupted" : row.status;
  return {
    content: l ? l.content : row.content,
    status,
    error: row.error,
    steps: l ? l.steps : parseList<ToolActivity>(row.steps),
    current: l ? l.current : null,
  };
}

export type StreamEvent =
  | { type: "delta"; text: string; offset: number }
  /** Every tool step so far and the one running now, sent whenever either changes (and first thing on a resume). */
  | { type: "steps"; steps: ToolActivity[]; current: string | null }
  | { type: "end"; status: MessageStatus; error: string | null; offset: number }
  | { type: "ping" };

/**
 * A message's text from character `after` on, as it's written, then its final
 * status. Delta offsets are where the text ends, so a reader that reconnects
 * passes the last offset it saw and resumes without gaps or repeats.
 */
export async function* streamMessage(
  id: string,
  after: number,
  signal?: AbortSignal,
  heartbeatMs = 25_000,
): AsyncGenerator<StreamEvent> {
  let cursor = Math.max(0, Math.floor(after) || 0);
  let stepsSent = 0;
  let currentSent: string | null = null;
  for (;;) {
    if (signal?.aborted) return;
    const snap = snapshot(id);
    if (!snap) return;
    if (snap.steps.length > stepsSent || snap.current !== currentSent) {
      stepsSent = snap.steps.length;
      currentSent = snap.current;
      yield { type: "steps", steps: snap.steps, current: snap.current };
      continue;
    }
    if (snap.content.length > cursor) {
      const text = snap.content.slice(cursor);
      cursor = snap.content.length;
      yield { type: "delta", text, offset: cursor };
      continue; // re-read: more may have arrived while the consumer was busy
    }
    if (snap.status !== "streaming") {
      yield { type: "end", status: snap.status, error: snap.error, offset: cursor };
      return;
    }
    // Subscribe in the same tick as the snapshot above, so no change is missed.
    const l = live.get(id);
    if (!l) continue;
    const changed = await new Promise<boolean>((resolve) => {
      const done = (v: boolean) => {
        l.listeners.delete(onChange);
        signal?.removeEventListener("abort", onAbort);
        clearTimeout(timer);
        resolve(v);
      };
      const onChange = () => done(true);
      const onAbort = () => done(true);
      const timer = setTimeout(() => done(false), heartbeatMs);
      l.listeners.add(onChange);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    if (!changed) yield { type: "ping" };
  }
}

// ── Startup ──────────────────────────────────────────────────────────────────

/** After a restart, replies that were mid-stream can't continue: mark them interrupted. */
export function markInterrupted(): number {
  const rows = db.prepare("SELECT id FROM ai_messages WHERE status = 'streaming'").all() as { id: string }[];
  const stmt = db.prepare("UPDATE ai_messages SET status = 'interrupted', updated_at = ? WHERE id = ?");
  let n = 0;
  for (const r of rows) if (!live.has(r.id)) n += Number(stmt.run(Date.now(), r.id).changes);
  return n;
}

/** Copy chats saved by older builds (one JSON blob per chat) into threads, once. */
export function importLegacyChats(): number {
  if (getSetting("ai_threads_imported")) return 0;
  const chats = db.prepare("SELECT id, user_id, title, messages, updated_at FROM chats").all() as {
    id: string;
    user_id: string;
    title: string;
    messages: string;
    updated_at: number;
  }[];
  let n = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    const insertThread = db.prepare(
      "INSERT OR IGNORE INTO ai_threads (id, user_id, page_id, title, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)",
    );
    const insertMessage = db.prepare(
      "INSERT INTO ai_messages (id, thread_id, seq, role, content, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'done', ?, ?)",
    );
    for (const c of chats) {
      let messages: ChatMessage[] = [];
      try {
        messages = JSON.parse(c.messages) as ChatMessage[];
      } catch {
        continue;
      }
      if (!insertThread.run(c.id, c.user_id, c.title.slice(0, TITLE_MAX), c.updated_at, c.updated_at).changes) continue;
      messages
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .forEach((m, i) => insertMessage.run(randomUUID(), c.id, i + 1, m.role, m.content, c.updated_at, c.updated_at));
      n++;
    }
    setSetting("ai_threads_imported", String(Date.now()));
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return n;
}
