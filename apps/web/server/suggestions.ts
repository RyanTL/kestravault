import * as Y from "yjs";
import type { User } from "./auth.ts";
import { currentAgent } from "./activity.ts";
import { CommentError, changed, getComment, insertComment, requireComment, type CommentRow } from "./comments.ts";
import { db } from "./db.ts";
import { FRAGMENT, UUID_RE, mentionLabel, onBodyStored, type PageRow } from "./pages.ts";
import { mentionOf } from "../shared/docmarkdown.ts";
import { hasSuggestions, resolveSuggestions, suggestionWords, suggestionsIn, type Suggestion } from "../shared/suggestions.ts";

// ── Suggested edits, as threads ──────────────────────────────────────────────
// The edit itself is in the page's document (shared/suggestions.ts). Who made
// it, the replies and the reactions are a comment thread with the same id. The
// document leads: whenever a body is stored, its suggestions get the threads
// they're missing, what they say is kept current, and one that isn't in the
// page any more (undone while it was typed) goes out of sight until it's back.

type EditDoc = (pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) => Promise<void>;

const MAX_BODY = 2_000;
const spelled = (el: Y.XmlElement): string => {
  const m = el.nodeName === "mention" ? mentionOf(el) : null;
  return m ? `${m.kind === "page" ? "" : "@"}${mentionLabel(m, undefined)}` : "";
};
const bodyOf = (s: Suggestion) => suggestionWords(s.changes).slice(0, MAX_BODY) || "Suggested an edit";

function insert(pageId: string, s: Suggestion, userId: string | null, via: string | null): void {
  insertComment({
    id: s.id, page_id: pageId, block_id: s.blockId, quote: null, user_id: userId, body: bodyOf(s), created_at: Date.now(), resolved_at: null, via,
    parent_id: null, edited_at: null, anchor: null, body_md: null, ai_message_id: null, suggestion: JSON.stringify(s.changes), outcome: null, gone: 0,
  });
}

/** A suggestion someone just started typing. The page's document says the rest when it's saved. */
export function startSuggestion(page: PageRow, user: Pick<User, "id">, id: string, blockId: string | null): void {
  if (!UUID_RE.test(id)) throw new CommentError("Not a suggestion.");
  const row = getComment(id);
  if (row) {
    if (row.page_id !== page.id) throw new CommentError("That suggestion is on another page.", 404);
    return;
  }
  insert(page.id, { id, blockId: blockId?.slice(0, 100) ?? null, changes: [] }, user.id, currentAgent() ?? null);
  changed(page.id);
}

/** Just settled: the document that says so may still be on its way. */
const SETTLING = 15_000;

export function syncSuggestions(pageId: string, body: Y.XmlFragment, userId: string | undefined, via: string | undefined): void {
  const open = db.prepare("SELECT id FROM comments WHERE page_id = ? AND suggestion IS NOT NULL AND resolved_at IS NULL AND gone = 0").all(pageId) as { id: string }[];
  const now = hasSuggestions(body) ? suggestionsIn(body, spelled) : [];
  if (!open.length && !now.length) return;
  let news = false;
  for (const s of now) {
    const row = getComment(s.id);
    if (!row) {
      if (!UUID_RE.test(s.id)) continue;
      insert(pageId, s, userId ?? null, via ?? null);
      news = true;
      continue;
    }
    const settled = row.resolved_at !== null;
    if (settled && Date.now() - row.resolved_at! < SETTLING) continue;
    const changes = JSON.stringify(s.changes);
    if (!settled && !row.gone && row.suggestion === changes && row.block_id === s.blockId && row.page_id === pageId) continue;
    // Back in the page (undo, an older version restored), or moved here with its block.
    db.prepare("UPDATE comments SET page_id = ?, block_id = ?, body = ?, suggestion = ?, outcome = NULL, resolved_at = NULL, gone = 0 WHERE id = ?").run(
      pageId, s.blockId, bodyOf(s), changes, s.id,
    );
    if (row.page_id !== pageId) {
      db.prepare("UPDATE comments SET page_id = ? WHERE parent_id = ?").run(pageId, s.id);
      changed(row.page_id);
    }
    news = true;
  }
  const there = new Set(now.map((s) => s.id));
  for (const { id } of open) {
    if (there.has(id)) continue;
    // Started a moment ago: its text may not have been saved yet.
    db.prepare("UPDATE comments SET gone = 1 WHERE id = ? AND page_id = ? AND NOT (suggestion = '[]' AND created_at > ?)").run(id, pageId, Date.now() - SETTLING);
    news = true;
  }
  if (news) changed(pageId);
}
onBodyStored(syncSuggestions);

/** What became of it; null opens it again (its text is back in the page). The page's text is changed by whoever says so. */
export function settleSuggestion(id: string, user: Pick<User, "id">, outcome: "accepted" | "rejected" | null): CommentRow {
  const { row } = requireComment(id, user.id);
  if (!row.suggestion) throw new CommentError("That comment isn't a suggestion.");
  db.prepare("UPDATE comments SET outcome = ?, resolved_at = ?, gone = 0 WHERE id = ?").run(outcome, outcome ? Date.now() : null, id);
  changed(row.page_id);
  return row;
}

/** Accept or reject suggestions on a page, here on the server (for an agent). Returns the ids it settled. */
export async function resolveOnPage(page: PageRow, user: User, ids: string[], accept: boolean, editDoc: EditDoc): Promise<string[]> {
  for (const id of ids) {
    const { row } = requireComment(id, user.id);
    if (row.page_id !== page.id || !row.suggestion) throw new CommentError(`Not a suggestion on that page: ${id}`, 404);
    if (row.outcome) throw new CommentError(`That suggestion was already ${row.outcome}.`);
  }
  let found = new Set<string>();
  for (const id of ids) settleSuggestion(id, user, accept ? "accepted" : "rejected");
  await editDoc(page.id, user, (fragment) => {
    found = resolveSuggestions(fragment, new Set(ids), accept);
  });
  for (const id of ids) if (!found.has(id)) db.prepare("UPDATE comments SET outcome = NULL, resolved_at = NULL, gone = 1 WHERE id = ?").run(id);
  if (!found.size) throw new CommentError("That suggestion isn't on the page any more.", 404);
  return [...found];
}

/** Try an edit on a copy of the body first: one that can't be done changes nothing. */
export function onCopy(fragment: Y.XmlFragment, edit: (fragment: Y.XmlFragment) => void): void {
  const copy = new Y.Doc();
  try {
    copy.getXmlFragment(FRAGMENT).insert(0, (fragment.toArray() as (Y.XmlElement | Y.XmlText)[]).map((n) => n.clone() as Y.XmlElement));
    edit(copy.getXmlFragment(FRAGMENT));
  } finally {
    copy.destroy();
  }
}
