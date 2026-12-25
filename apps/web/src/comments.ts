import { useSyncExternalStore } from "react";
import { AI_REVIEW_CHANGED, api, type AiModel, type Comment } from "./api";
import type { Suggestion } from "../shared/suggestions.ts";
import { AI_USER_ID, hasMention, parseRichTitle, plainTitle, richTitle, type MentionAttrs, type TitlePart } from "../shared/mention.ts";

// ── Comments on the open pages ───────────────────────────────────────────────
// One copy per page, shared by everything that shows them: the highlights in
// the text (editor/commentMarks.ts), the cards beside it (CommentsLayer), the
// discussion under the title and the Discussions panel. Changes show at once
// and are read back from the server, which also tells of everyone else's
// (ws.commentsVersion).

/** A comment being started: on some text, on a block without any, or on the page. */
export interface CommentDraft {
  blockId: string | null;
  quote: string | null;
  anchor: string | null;
}

/** A first comment and the ones under it. */
export interface Thread {
  id: string;
  root: Comment;
  replies: Comment[];
}

interface PageComments {
  /** What to show: the server's, with the suggested edits as the open page has them. */
  comments: Comment[];
  /** As the server said, and what's been changed here since. */
  stored: Comment[];
  /** The suggested edits in the open page's text; null until it's here. */
  live: Suggestion[] | null;
  loaded: boolean;
  draft: CommentDraft | null;
  /** The threads that are open (DRAFT for the one being started); a block's bubble opens several. */
  open: string[];
  /** A comment to go to, from the Inbox or a link, until the page has shown it. */
  goTo: string | null;
  /** Who else is writing, by the thread they're in. */
  typing: Record<string, string[]>;
  /** Why Kestra AI didn't answer in a thread that asked it. */
  notice: { thread: string; text: string } | null;
}

export const DRAFT = "draft";
const NONE: PageComments = { comments: [], stored: [], live: null, loaded: false, draft: null, open: [], goTo: null, typing: {}, notice: null };

const pages = new Map<string, PageComments>();
const subs = new Set<() => void>();

function set(pageId: string, patch: Partial<Omit<PageComments, "comments">>): void {
  const next = { ...stateOf(pageId), ...patch };
  if (patch.stored || "live" in patch) {
    for (const c of patch.stored ?? []) if (c.suggestion) known.set(c.id, c);
    next.comments = withLive(next.stored, next.live, known);
  }
  pages.set(pageId, next);
  subs.forEach((s) => s());
}
export const stateOf = (pageId: string): PageComments => pages.get(pageId) ?? NONE;

const subscribe = (cb: () => void) => {
  subs.add(cb);
  return () => void subs.delete(cb);
};
export const useComments = (pageId: string): PageComments => useSyncExternalStore(subscribe, () => stateOf(pageId));

/** Threads, oldest first. */
export function threadsOf(comments: Comment[]): Thread[] {
  const threads = new Map<string, Thread>();
  for (const c of comments) if (!c.parentId) threads.set(c.id, { id: c.id, root: c, replies: [] });
  for (const c of comments) if (c.parentId) threads.get(c.parentId)?.replies.push(c);
  return [...threads.values()];
}
/** On the page as a whole, not on something in it. */
export const isPageThread = (t: Thread) => !t.root.blockId && !t.root.quote && !t.root.suggestion;

/** Suggested edits seen here, so undoing and redoing one brings its card back at once. */
const known = new Map<string, Comment>();

/**
 * The page's text leads: a suggested edit is open while it's in there, and says
 * what the text says. One that isn't, and wasn't settled, isn't shown.
 */
export function withLive(stored: Comment[], live: Suggestion[] | null, seen: ReadonlyMap<string, Comment>): Comment[] {
  if (!live) return stored;
  const now = new Map(live.map((s) => [s.id, s]));
  const open = (c: Comment, s: Suggestion): Comment => ({ ...c, blockId: s.blockId, resolvedAt: null, suggestion: { changes: s.changes, outcome: null } });
  const out = stored.flatMap((c) => {
    if (!c.suggestion) return [c];
    const s = now.get(c.id);
    return s ? [open(c, s)] : c.suggestion.outcome ? [c] : [];
  });
  const there = new Set(stored.map((c) => c.id));
  for (const s of live) {
    const c = there.has(s.id) ? undefined : seen.get(s.id);
    if (c) out.push(open(c, s));
  }
  return out;
}

export async function loadComments(pageId: string): Promise<void> {
  const { comments } = await api.get<{ comments: Comment[] }>(`/api/pages/${pageId}/comments`);
  const before = stateOf(pageId);
  // One started here a moment ago may not have reached the server yet.
  set(pageId, { stored: comments, loaded: true });
  // Kestra AI just finished here with something to keep or undo: the page's bar asks.
  const working = new Set(before.comments.filter((c) => c.ai?.status === "streaming").map((c) => c.id));
  if (comments.some((c) => working.has(c.id) && c.ai?.status !== "streaming" && c.ai?.changes)) dispatchEvent(new Event(AI_REVIEW_CHANGED));
}

// ── What's open ──

export const openThreads = (pageId: string, open: string[]): void => {
  const now = stateOf(pageId);
  if (open.join() !== now.open.join()) set(pageId, { open });
};
export const startComment = (pageId: string, draft: CommentDraft): void => {
  if (JSON.stringify(stateOf(pageId).draft) !== JSON.stringify(draft)) unsent.delete(draftKey(pageId, DRAFT));
  set(pageId, { draft, open: [DRAFT] });
};
export const dropDraft = (pageId: string): void => {
  unsent.delete(draftKey(pageId, DRAFT));
  const { draft, open } = stateOf(pageId);
  if (draft) set(pageId, { draft: null, open: open.filter((id) => id !== DRAFT) });
};
/** Open the page at this comment, once it's there (a page's own `goTo` is taken by CommentsLayer). */
export const goToComment = (pageId: string, id: string | null): void => set(pageId, { goTo: id });

/** What's written in a field but not sent, kept while its card is folded. */
const unsent = new Map<string, TitlePart[]>();
export const draftKey = (pageId: string, field: string) => `${pageId}:${field}`;
export const unsentIn = (key: string): TitlePart[] => unsent.get(key) ?? [];
export const keepUnsent = (key: string, parts: TitlePart[]): void => void (parts.length ? unsent.set(key, parts) : unsent.delete(key));

// ── Changing them ──

const replaceComment = (pageId: string, id: string, change: (c: Comment) => Comment | null): void =>
  set(pageId, { stored: stateOf(pageId).stored.flatMap((c) => (c.id === id ? (change(c) ?? []) : [c])) });

/** Shown at once; read back whatever comes of it. */
async function change(pageId: string, now: () => void, send: () => Promise<unknown>): Promise<void> {
  now();
  try {
    await send();
  } finally {
    await loadComments(pageId).catch(() => {});
  }
}

export type LabelOf = (m: MentionAttrs) => string;
const textOf = (parts: TitlePart[], label: LabelOf) => {
  const body = plainTitle(parts, label).trim();
  return hasMention(parts) ? { body, bodyMd: richTitle(parts, label).trim() } : { body };
};
export const partsOf = (c: Pick<Comment, "body" | "bodyMd">): TitlePart[] => (c.bodyMd ? parseRichTitle(c.bodyMd) : [c.body]);
export const isBlank = (parts: TitlePart[]) => !parts.some((p) => typeof p !== "string" || p.trim());
export const mentionsAi = (parts: TitlePart[]) => parts.some((p) => typeof p !== "string" && p.kind === "user" && p.id === AI_USER_ID);

/** Post one: where the draft is, or under a thread. */
export async function postComment(
  pageId: string,
  parts: TitlePart[],
  opts: { label: LabelOf; model: AiModel; draft?: CommentDraft; replyTo?: string },
): Promise<{ id: string }> {
  const sent = await api.post<{ id: string; aiError?: string }>(`/api/pages/${pageId}/comments`, {
    ...textOf(parts, opts.label),
    ...opts.draft,
    replyTo: opts.replyTo,
    model: opts.model,
  });
  set(pageId, { notice: sent.aiError ? { thread: opts.replyTo ?? sent.id, text: `Kestra AI can't answer. ${sent.aiError}` } : null });
  await loadComments(pageId).catch(() => {});
  return sent;
}

export const editComment = (pageId: string, id: string, parts: TitlePart[], label: LabelOf) => {
  const text = textOf(parts, label);
  return change(
    pageId,
    () => replaceComment(pageId, id, (c) => ({ ...c, bodyMd: null, ...text, editedAt: Date.now() })),
    () => api.patch(`/api/comments/${id}`, text),
  );
};

export const resolveThread = (pageId: string, id: string, resolved: boolean) =>
  change(
    pageId,
    () => {
      replaceComment(pageId, id, (c) => ({ ...c, resolvedAt: resolved ? Date.now() : null }));
      if (resolved) openThreads(pageId, stateOf(pageId).open.filter((x) => x !== id));
    },
    () => api.patch(`/api/comments/${id}`, { resolved }),
  );

export const deleteComment = (pageId: string, id: string) =>
  change(
    pageId,
    () => set(pageId, { stored: withoutComment(stateOf(pageId).stored, id) }),
    () => api.del(`/api/comments/${id}`),
  );

/** Without one comment; under a first comment, the oldest reply takes its place, as the server does it. */
export function withoutComment(comments: Comment[], id: string): Comment[] {
  const gone = comments.find((c) => c.id === id);
  const next = gone && !gone.parentId ? comments.find((c) => c.parentId === id) : undefined;
  return comments
    .filter((c) => c.id !== id)
    .map((c) => {
      if (!next || c.parentId !== id) return c;
      if (c !== next) return { ...c, parentId: next.id };
      const { blockId, quote, anchor, resolvedAt } = gone!;
      return { ...c, parentId: null, blockId, quote, anchor, resolvedAt };
    });
}

export const reactTo = (pageId: string, id: string, emoji: string, userId: string, on: boolean) =>
  change(
    pageId,
    () => replaceComment(pageId, id, (c) => ({ ...c, reactions: withReaction(c.reactions, emoji, userId, on) })),
    () => api.post(`/api/comments/${id}/reactions`, { emoji, on }),
  );

export function withReaction(reactions: Comment["reactions"], emoji: string, userId: string, on: boolean): Comment["reactions"] {
  const has = reactions.some((r) => r.emoji === emoji);
  const next = reactions.map((r) =>
    r.emoji !== emoji ? r : { emoji, userIds: [...r.userIds.filter((u) => u !== userId), ...(on ? [userId] : [])] },
  );
  return (on && !has ? [...next, { emoji, userIds: [userId] }] : next).filter((r) => r.userIds.length);
}

// ── Suggested edits ──
// Kept in the page's text (shared/suggestions.ts); its open editor passes on
// which there are, and takes them in or out. The server only has to be told
// what became of one, so its thread is kept with the settled ones.

export interface SuggestionTools {
  /** Accept or reject these (null: all of them); returns the ones it found. */
  resolve: (ids: ReadonlySet<string> | null, accept: boolean) => string[];
}
const tools = new Map<string, SuggestionTools>();
type Outcome = "accepted" | "rejected";
/** Settled in this tab, so undo opens it again and redo settles it again. */
const settledHere = new Map<string, Outcome>();

export function setSuggestionTools(pageId: string, now: SuggestionTools | null): void {
  if (now) tools.set(pageId, now);
  else {
    tools.delete(pageId);
    if (stateOf(pageId).live) set(pageId, { live: null });
  }
}

const same = (a: Suggestion[] | null, b: Suggestion[] | null) => JSON.stringify(a) === JSON.stringify(b);

/** What the page's text has now. `by`: this person's undo or redo brought it there. */
export function setLiveSuggestions(pageId: string, live: Suggestion[] | null, by?: "undo" | "redo"): void {
  const before = stateOf(pageId).live;
  if (same(before, live)) return;
  set(pageId, { live });
  if (!by || !live || !before) return;
  const [was, is] = [new Set(before.map((s) => s.id)), new Set(live.map((s) => s.id))];
  const back = [...is].filter((id) => !was.has(id) && (settledHere.has(id) || known.get(id)?.suggestion?.outcome));
  const again = by === "redo" ? [...was].filter((id) => !is.has(id) && settledHere.has(id)) : [];
  if (back.length) void settled(pageId, back, null);
  for (const outcome of ["accepted", "rejected"] as const) {
    const ids = again.filter((id) => settledHere.get(id) === outcome);
    if (ids.length) void settled(pageId, ids, outcome);
  }
}

/** Shown at once. Offline, the page's text says it when it's back. */
async function settled(pageId: string, ids: string[], outcome: Outcome | null): Promise<void> {
  for (const id of ids) {
    if (outcome) settledHere.set(id, outcome);
    const c = stateOf(pageId).stored.find((x) => x.id === id) ?? known.get(id);
    if (!c?.suggestion) continue;
    const next = { ...c, resolvedAt: outcome ? Date.now() : null, suggestion: { ...c.suggestion, outcome } };
    set(pageId, { stored: [...stateOf(pageId).stored.filter((x) => x.id !== id), next].sort((a, b) => a.createdAt - b.createdAt) });
  }
  await Promise.all(ids.map((id) => api.patch(`/api/comments/${id}`, { outcome }).catch(() => {})));
  await loadComments(pageId).catch(() => {});
}

/** Accept or reject suggested edits on the open page; null is every one of them. ⌘Z brings them back. */
export function settleSuggestions(pageId: string, ids: string[] | null, accept: boolean): void {
  const found = tools.get(pageId)?.resolve(ids && new Set(ids), accept) ?? [];
  openThreads(pageId, stateOf(pageId).open.filter((id) => !found.includes(id)));
  void settled(pageId, found, accept ? "accepted" : "rejected");
}

/** One you just began: its card is there while the server hears of it. */
export function suggestionStarted(pageId: string, id: string, blockId: string | null, userId: string): void {
  const c: Comment = {
    id, parentId: null, blockId, quote: null, anchor: null, userId, via: null, body: "", bodyMd: null, createdAt: Date.now(), editedAt: null, resolvedAt: null, reactions: [],
    suggestion: { changes: [], outcome: null },
  };
  set(pageId, { stored: [...stateOf(pageId).stored, c] });
  // Not one that's gone again at once (a "/" typed for the menu). Offline, it's made when the page is saved.
  setTimeout(() => {
    const { live } = stateOf(pageId);
    if (!live || live.some((s) => s.id === id)) void api.post(`/api/pages/${pageId}/suggestions`, { id, blockId }).catch(() => {});
  }, 1500);
}

/** This person's own, not one an agent made as them: typing next to it is more of it. */
export function ownSuggestion(id: string, userId: string): boolean {
  const c = known.get(id);
  return !!c && c.userId === userId && !c.via;
}

// ── Where they are in the text ──
// The editors tell when the highlights moved (typing above them, a block
// dragged), so the cards beside the text move with them.

const moved = new Map<string, Set<() => void>>();
export const marksMoved = (pageId: string): void => moved.get(pageId)?.forEach((f) => f());
export function onMarksMoved(pageId: string, f: () => void): () => void {
  const fs = moved.get(pageId) ?? new Set();
  moved.set(pageId, fs.add(f));
  return () => void fs.delete(f);
}

// ── "Max is typing…" ──
// Said over the page's own connection (awareness, PageEditor), not stored.

const says = new Map<string, (threadId: string | null) => void>();
/** The page's editor passes on what's said; `null` when it closes. */
export const setTypingChannel = (pageId: string, say: ((threadId: string | null) => void) | null): void =>
  void (say ? says.set(pageId, say) : says.delete(pageId));
export const setTyping = (pageId: string, typing: Record<string, string[]>): void => {
  if (JSON.stringify(typing) !== JSON.stringify(stateOf(pageId).typing)) set(pageId, { typing });
};
let quiet: ReturnType<typeof setTimeout> | undefined;
export function sayTyping(pageId: string, threadId: string | null): void {
  clearTimeout(quiet);
  says.get(pageId)?.(threadId);
  if (threadId) quiet = setTimeout(() => says.get(pageId)?.(null), 4000);
}
