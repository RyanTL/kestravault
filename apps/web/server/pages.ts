import { closeTags, isLayout } from "../shared/markdown.ts";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { db, ftsReady } from "./db.ts";
import { AI_USER_ID, dateText, hasMention, laterWords, parseMentionTarget, parseRichTitle, plainTitle, richTitle, type MentionAttrs } from "../shared/mention.ts";
import { settled } from "../shared/suggestions.ts";
import { readSteps, type Step } from "../shared/actions.ts";
import { fragmentToMarkdown, mentionOf, type PageWords } from "../shared/docmarkdown.ts";
import { linkTitle } from "./linkPreviews.ts";
import type { User } from "./auth.ts";
import {
  bodyHasPage,
  expandSynced,
  linkSynced,
  releaseSynced,
  snapshot,
  storeSynced,
  syncRefs,
  syncedAsMarkdown,
  syncedIdFromDoc,
  unplaceSynced,
  withBodies,
} from "./synced.ts";
import { syncReminders, type PageReminder } from "./reminders.ts";
import type { Remind } from "../shared/reminder.ts";
import { recordCreated, recordEdit, recordEvent } from "./activity.ts";
import { rowEvent } from "./rowEvents.ts";
import {
  appendMarkdown,
  appendPageBlock,
  removePageBlocks,
  hasContainers,
  mapButtons,
  withoutTags,
} from "./markdown.ts";

// ── Pages ────────────────────────────────────────────────────────────────────
// Hierarchical page-tree model for a self-hosted workspace:
//   • A page is a record { id, parent_id, title, icon, position }.
//   • The sidebar tree is rebuilt from parent pointers; siblings are ordered by
//     a fractional `position`, so a move only ever rewrites one row.
//   • Permissions are inherited by walking parent pointers up to the root:
//     a root page is either shared with the workspace or private to one user,
//     and every descendant takes that from its root.
//   • Deleting moves a whole subtree to Trash (soft delete) — restorable.
//   • Archiving hides a whole subtree from the sidebar and from AI, without
//     deleting it; the Archive lists it and unarchives it.

export const FRAGMENT = "document-store"; // BlockNote's Yjs XmlFragment name

export interface PageRow {
  id: string;
  parent_id: string | null;
  title: string;
  icon: string | null;
  position: number;
  private_owner: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  updated_by: string | null;
  deleted_at: number | null;
  archived_at: number | null;
  is_database: number | null;
  /** 1 when this page itself is locked from AI (descendants inherit it; see aiLockedIds). */
  ai_locked: number;
  /** 1 when nothing on it can be edited ("Lock page"). */
  edit_locked: number;
  cover: string | null;
  description: string | null;
  /** The title with its @-mentions (`@[label](target)`), or null when it has none. */
  title_md: string | null;
  /** 1 when it's a skill, or a database whose rows are (skills.ts). */
  is_skill: number;
  /** How it looks (db.ts); null when nobody chose. */
  font: string | null;
  small_text: number | null;
  full_width: number | null;
}

export interface PageDto {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  position: number;
  private: boolean;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  updatedBy: string | null;
  deletedAt: number | null;
  /** When it was archived: hidden from the sidebar and from AI (see archivePage). */
  archivedAt: number | null;
  /** The page is a database: its child pages are rows (see databases.ts). */
  isDatabase: boolean;
  /** Locked from AI by this page itself; sub-pages inherit it (the client walks the tree). */
  aiLocked: boolean;
  locked: boolean;
  /** Cover image URL across the top of the page, or null. */
  cover: string | null;
  /** A line under the title (a database's description), or null. */
  description: string | null;
  /** The title with its @-mentions as `@[label](target)` (shared/mention.ts), or null when it has none. */
  titleMd: string | null;
  /** A skill: instructions an AI follows. On a database, every row is one (skills.ts). */
  skill: boolean;
  /** How it looks to everyone (Appearance & layout); null when nobody chose. */
  font: PageFont | null;
  smallText: boolean | null;
  fullWidth: boolean | null;
}
export type PageFont = "default" | "serif" | "mono";
export const PAGE_FONTS: readonly PageFont[] = ["default", "serif", "mono"];

const COLS =
  "id, parent_id, title, icon, position, private_owner, created_by, created_at, updated_at, updated_by, deleted_at, archived_at, ai_locked, edit_locked, cover, description, title_md, is_skill, font, small_text, full_width, " +
  "(SELECT 1 FROM databases d WHERE d.page_id = pages.id) AS is_database";

export function toDto(p: PageRow): PageDto {
  return {
    id: p.id,
    parentId: p.parent_id,
    title: p.title,
    icon: p.icon,
    position: p.position,
    private: p.private_owner !== null,
    createdBy: p.created_by,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    updatedBy: p.updated_by,
    deletedAt: p.deleted_at,
    archivedAt: p.archived_at,
    isDatabase: !!p.is_database,
    aiLocked: !!p.ai_locked,
    locked: !!p.edit_locked,
    cover: p.cover,
    description: p.description,
    titleMd: p.title_md,
    skill: !!p.is_skill,
    font: PAGE_FONTS.find((f) => f === p.font) ?? null,
    smallText: p.small_text === null ? null : !!p.small_text,
    fullWidth: p.full_width === null ? null : !!p.full_width,
  };
}

// Database relations keep links and a text snapshot that name other pages, so
// databases.ts is told when pages are renamed, moved, trashed, restored or
// purged (it can't be imported here without a cycle).
export type PageChange = "title" | "move" | "trash" | "restore" | "purge" | "archive" | "unarchive";
const pageListeners: ((change: PageChange, ids: string[]) => void)[] = [];
export const onPageChange = (fn: (change: PageChange, ids: string[]) => void): void => {
  pageListeners.push(fn);
};
const emitPageChange = (change: PageChange, ids: string[]): void => {
  for (const fn of pageListeners) fn(change, ids);
};

// Read many times by every request, so it's prepared once.
const pageById = db.prepare(`SELECT ${COLS} FROM pages WHERE id = ?`);
export function getPage(id: string): PageRow | undefined {
  return pageById.get(id) as PageRow | undefined;
}

/** Can this user see/edit the page? Private pages belong to one user only. */
export function canAccess(page: PageRow | undefined, userId: string): page is PageRow {
  return !!page && (page.private_owner === null || page.private_owner === userId);
}

/**
 * The pages this user can see, minus Trash. Archived pages are left out unless
 * asked for (`archived: "include"` or `"only"`): everything that feeds AI uses
 * the default, which is what keeps the Archive away from it.
 */
export function listVisible(
  userId: string,
  opts: { trash?: boolean; archived?: "exclude" | "include" | "only" } = {},
): PageRow[] {
  const deleted = opts.trash ? "deleted_at IS NOT NULL" : "deleted_at IS NULL";
  const archived = opts.trash
    ? ""
    : { exclude: " AND archived_at IS NULL", include: "", only: " AND archived_at IS NOT NULL" }[opts.archived ?? "exclude"];
  return db
    .prepare(
      `SELECT ${COLS} FROM pages WHERE ${deleted}${archived} AND (private_owner IS NULL OR private_owner = ?)
       ORDER BY position, created_at`,
    )
    .all(userId) as unknown as PageRow[];
}

// ── Locked from AI ───────────────────────────────────────────────────────────
// A page locked from AI, and every page under it, shows the built-in assistant
// and /mcp agents only its title: no body, no property values, no edits. The
// lock is on the page, not the person, so it holds for every member's AI.
// Checked on the server wherever page content reaches a model (mcp.ts tools,
// the chat's page and workspace context, inline and write prompts).

/** Every page locked from AI: those locked themselves and all their descendants. */
/** For anything about to change what a page says: throws when someone locked it. */
export function assertUnlocked(page: Pick<PageRow, "title" | "edit_locked">): void {
  if (page.edit_locked) throw new Error(`"${page.title || "Untitled"}" is locked. Someone has to unlock it from its ••• menu before it can be edited.`);
}

export function aiLockedIds(): Set<string> {
  const rows = db
    .prepare(
      `WITH RECURSIVE locked(id) AS (
         SELECT id FROM pages WHERE ai_locked = 1
         UNION SELECT p.id FROM pages p JOIN locked l ON p.parent_id = l.id
       ) SELECT id FROM locked`,
    )
    .all() as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

/** Is this page locked from AI, by itself or by a page above it? */
export function isAiLocked(id: string): boolean {
  return !!db
    .prepare(
      `WITH RECURSIVE up(id, parent_id, ai_locked) AS (
         SELECT id, parent_id, ai_locked FROM pages WHERE id = ?
         UNION ALL SELECT p.id, p.parent_id, p.ai_locked FROM pages p JOIN up ON p.id = up.parent_id
       ) SELECT 1 FROM up WHERE ai_locked = 1 LIMIT 1`,
    )
    .get(id);
}

/** Does a search query match this title alone? Locked pages are only findable by title. */
export function titleMatches(title: string, q: string): boolean {
  const t = title.toLowerCase();
  const terms = searchTerms(q).map((w) => w.toLowerCase());
  return terms.length ? terms.every((w) => t.includes(w)) : !!q.trim() && t.includes(q.trim().toLowerCase());
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A cover is an http(s) image URL or one of the workspace's files; anything else is refused. */
export function cleanCover(cover: string | null): string | null {
  if (cover === null || cover === "") return null;
  if (typeof cover !== "string" || cover.length > 2000) throw new Error("invalid cover");
  if (/^\/api\/files\/[0-9a-f-]{36}$/.test(cover) || /^https?:\/\/[^\s"'<>]+$/i.test(cover)) return cover;
  throw new Error("invalid cover");
}

export const cleanDescription = (d: string | null): string | null =>
  typeof d === "string" && d.trim() ? d.trim().slice(0, 2000) : null;

/**
 * A page icon: an emoji (or a few characters), a Lucide icon ("lucide:Name:color"),
 * or an image: an http(s) URL or one of the workspace's files. Null for anything else.
 */
export function cleanIcon(icon: unknown): string | null {
  if (typeof icon !== "string" || !icon.trim()) return null;
  if (/^lucide:[A-Za-z0-9]+(:[a-z]+)?$/.test(icon)) return icon;
  if (/^\/api\/files\/[0-9a-f-]{36}$/.test(icon) || (/^https?:\/\/[^\s"'<>]+$/i.test(icon) && icon.length <= 2000)) return icon;
  return [...icon].length <= 16 && !/[<>]/.test(icon) ? icon : null;
}

function nextPosition(parentId: string | null): number {
  const row = db
    .prepare(
      "SELECT position AS m FROM pages WHERE deleted_at IS NULL AND parent_id IS ? ORDER BY position DESC LIMIT 1",
    )
    .get(parentId) as { m: number } | undefined;
  return (row?.m ?? 0) + 1;
}

/** A position before every other child of `parentId`: the top of a database, where new rows go. */
function firstPosition(parentId: string | null): number {
  const row = db
    .prepare("SELECT MIN(position) AS m FROM pages WHERE deleted_at IS NULL AND parent_id IS ?")
    .get(parentId) as { m: number | null };
  return row.m === null ? 1 : row.m - 1;
}

export const isDatabasePage = (id: string | null) => !!id && !!db.prepare("SELECT 1 FROM databases WHERE page_id = ?").get(id);

export function createPage(input: {
  userId: string;
  parentId?: string | null;
  title?: string;
  icon?: string | null;
  private?: boolean;
  markdown?: string;
  /** A new page id chosen by the caller (an import that links pages to each other before they exist). */
  id?: string;
  cover?: string | null;
  description?: string | null;
  /** false keeps it out of the Inbox's page history (an import, the starter pages). */
  activity?: boolean;
  /** First among its siblings instead of last (a database's New button). */
  atTop?: boolean;
}): PageRow {
  const parent = input.parentId ? getPage(input.parentId) : undefined;
  if (input.parentId && !canAccess(parent, input.userId)) throw new Error("parent not found");
  if (input.id !== undefined && (!UUID_RE.test(input.id) || db.prepare("SELECT 1 FROM pages WHERE id = ?").get(input.id)))
    throw new Error("invalid page id");
  const id = input.id ?? randomUUID();
  const now = Date.now();
  // Children inherit visibility from their parent (permission inheritance).
  const privateOwner = parent ? parent.private_owner : input.private ? input.userId : null;
  db.prepare(
    `INSERT INTO pages (id, parent_id, title, icon, position, private_owner, created_by, created_at, updated_at, updated_by, pending_md, text, archived_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    parent?.id ?? null,
    input.title ?? "",
    input.icon ?? null,
    input.atTop ? firstPosition(parent?.id ?? null) : nextPosition(parent?.id ?? null),
    privateOwner,
    input.userId,
    now,
    now,
    input.userId,
    input.markdown ?? null,
    pendingText(input.markdown ?? "", privateOwner),
    parent?.archived_at ?? null, // a sub-page of an archived page is archived with it
  );
  if (input.cover) db.prepare("UPDATE pages SET cover = ? WHERE id = ?").run(cleanCover(input.cover), id);
  if (input.description) db.prepare("UPDATE pages SET description = ? WHERE id = ?").run(cleanDescription(input.description), id);
  if (input.activity !== false) {
    recordCreated(id, input.userId, input.title ?? "", input.markdown ?? "");
    if (parent && isDatabasePage(parent.id)) rowEvent({ databaseId: parent.id, rowId: id, userId: input.userId, added: true });
  }
  if (input.markdown) notePendingMentions(id, input.markdown, input.userId);
  return getPage(id)!;
}

export function descendants(id: string): string[] {
  const rows = db
    .prepare(
      `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id)
       SELECT id FROM sub`,
    )
    .all(id) as { id: string }[];
  return rows.map((r) => r.id);
}

export function updatePage(
  id: string,
  userId: string,
  patch: {
    title?: string;
    /** The title with @-mentions (shared/mention.ts). Its words become `title`; a `title` alone drops the mentions. */
    titleMd?: string | null;
    icon?: string | null;
    parentId?: string | null;
    position?: number;
    private?: boolean;
    aiLocked?: boolean;
    locked?: boolean;
    cover?: string | null;
    description?: string | null;
    skill?: boolean;
    font?: PageFont;
    smallText?: boolean;
    fullWidth?: boolean;
  },
): PageRow {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  if (patch.locked && page.is_database) throw new Error("only a page can be locked, not a database");
  if (patch.locked !== undefined) db.prepare("UPDATE pages SET edit_locked = ? WHERE id = ?").run(patch.locked ? 1 : 0, id);
  else if ([patch.title, patch.titleMd, patch.icon, patch.cover, patch.description].some((v) => v !== undefined)) assertUnlocked(page);
  const now = Date.now();
  if (typeof patch.titleMd === "string") {
    // A title with mentions: its words are worked out here, as everyone else will read them.
    const titled = richTitleOf(patch.titleMd.slice(0, 4000), page);
    patch.title = titled.title;
    db.prepare("UPDATE pages SET title_md = ? WHERE id = ?").run(titled.titleMd, id);
    syncTitleMentions(id, titled.titleMd, userId, titled.title);
  } else if (patch.title !== undefined && page.title_md !== null) {
    db.prepare("UPDATE pages SET title_md = NULL WHERE id = ?").run(id);
    syncTitleMentions(id, null, userId, patch.title);
  }
  if (patch.title !== undefined)
    db.prepare("UPDATE pages SET title = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
      patch.title.slice(0, 500),
      now,
      userId,
      id,
    );
  if (patch.title !== undefined && patch.title.slice(0, 500) !== page.title) {
    emitPageChange("title", [id]);
    recordEdit(id, userId, { beforeTitle: page.title, afterTitle: patch.title.slice(0, 500) });
    if (page.parent_id && isDatabasePage(page.parent_id)) rowEvent({ databaseId: page.parent_id, rowId: id, userId, before: { title: page.title } });
  }
  if (patch.icon !== undefined && patch.icon !== null && !cleanIcon(patch.icon)) throw new Error("invalid icon");
  if (patch.icon !== undefined) db.prepare("UPDATE pages SET icon = ? WHERE id = ?").run(patch.icon, id);
  if (patch.cover !== undefined) db.prepare("UPDATE pages SET cover = ? WHERE id = ?").run(cleanCover(patch.cover), id);
  if (patch.description !== undefined)
    db.prepare("UPDATE pages SET description = ? WHERE id = ?").run(cleanDescription(patch.description), id);
  if (patch.aiLocked !== undefined)
    db.prepare("UPDATE pages SET ai_locked = ? WHERE id = ?").run(patch.aiLocked ? 1 : 0, id);
  for (const [col, value] of [["font", patch.font], ["small_text", patch.smallText], ["full_width", patch.fullWidth]] as const)
    if (value !== undefined) db.prepare(`UPDATE pages SET ${col} = ? WHERE id = ?`).run(typeof value === "string" ? value : value ? 1 : 0, id);
  if (patch.skill !== undefined) db.prepare("UPDATE pages SET is_skill = ? WHERE id = ?").run(patch.skill ? 1 : 0, id);

  if (patch.parentId !== undefined || patch.position !== undefined || patch.private !== undefined) {
    let parentId = patch.parentId !== undefined ? patch.parentId : page.parent_id;
    if (parentId) {
      const parent = getPage(parentId);
      if (!canAccess(parent, userId)) throw new Error("parent not found");
      // Refuse cycles: a page can't move under its own descendant.
      if (descendants(id).includes(parentId)) throw new Error("cannot move a page inside itself");
    }
    if (patch.private !== undefined) parentId = null; // moving between sections → root
    // A page moved into a database goes to its top; elsewhere to the end.
    const moved = parentId !== page.parent_id;
    const position =
      patch.position ?? (!moved ? page.position : isDatabasePage(parentId) ? firstPosition(parentId) : nextPosition(parentId));
    db.prepare("UPDATE pages SET parent_id = ?, position = ? WHERE id = ?").run(parentId, position, id);
    // A row moved out of its database no longer has those properties.
    if (parentId !== page.parent_id) db.prepare("UPDATE pages SET props_text = '' WHERE id = ?").run(id);

    // Re-derive inherited visibility for the moved subtree.
    const owner = parentId
      ? getPage(parentId)!.private_owner
      : patch.private !== undefined
        ? patch.private
          ? userId
          : null
        : page.private_owner;
    const ids = descendants(id);
    const stmt = db.prepare("UPDATE pages SET private_owner = ? WHERE id = ?");
    for (const sub of ids) stmt.run(owner, sub);
    emitPageChange("move", ids);
    if (moved && parentId && isDatabasePage(parentId)) rowEvent({ databaseId: parentId, rowId: id, userId, added: true });
  }
  return getPage(id)!;
}

/**
 * After a page moves to another parent, show it in the new parent's body, as
 * does: a page block at the end of the new parent, and none left in the
 * old one. Database parents list their rows themselves and aren't touched.
 * A page just made inside another is placed the same way, with `fromParentId`
 * null; a duplicate goes right below its original's block (`after`).
 */
export async function placeMovedPage(
  id: string,
  fromParentId: string | null,
  userId: string,
  editDoc: (pageId: string, edit: (fragment: Y.XmlFragment) => void) => Promise<void>,
  opts: { after?: string } = {},
): Promise<void> {
  const page = getPage(id);
  if (!page || page.parent_id === fromParentId) return;
  const to = page.parent_id;
  if (to && !isDatabasePage(to)) {
    await materializePending(userId, [to], editDoc);
    await editDoc(to, (fragment) => {
      const shown = bodyHasPage(to, fragment.doc!, id) || (fromParentId === null && bodyMentions(to, fragment.doc!, id));
      if (!shown) appendPageBlock(fragment, id, opts.after);
    });
  }
  if (fromParentId) await unplacePage(id, fromParentId, userId, editDoc);
}

/** The body names a page in a line of text: a sub-page made from the @ menu shows only there. */
const bodyMentions = (pageId: string, doc: Y.Doc, childId: string): boolean =>
  withBodies(pageId, doc, (bodies) => bodies.some((b) => collectMentions(b, []).some((m) => m.kind === "page" && m.id === childId)));

/**
 * Take a page's blocks out of `parentId`'s body: the page moved away from it, or
 * went to Trash (a trashed page leaves its parent's body and
 * comes back at the end of it when restored, through `placeMovedPage`).
 */
export async function unplacePage(
  id: string,
  parentId: string,
  userId: string,
  editDoc: (pageId: string, edit: (fragment: Y.XmlFragment) => void) => Promise<void>,
): Promise<void> {
  const from = getPage(parentId);
  if (!from || from.deleted_at !== null || !canAccess(from, userId) || isDatabasePage(from.id)) return;
  await materializePending(userId, [from.id], editDoc);
  await editDoc(from.id, (fragment) => void removePageBlocks(fragment, id, ["pageLink", "database"]));
  await unplaceSynced(from.id, id, userId);
}

/**
 * Sub-pages made before they were placed in their parent's body (or by a path
 * that didn't place them) show only in the sidebar. Give each a page block at
 * the end of its parent, in sidebar order, as always shows a sub-page in
 * its parent. Runs once at startup, before anyone is connected, straight on
 * the stored documents; the parents keep their "edited" time and history.
 * Returns how many blocks it added.
 */
export function placeUnplacedSubpages(): number {
  const parents = db
    .prepare(
      `SELECT DISTINCT p.parent_id AS id FROM pages p JOIN pages parent ON parent.id = p.parent_id
       WHERE p.deleted_at IS NULL AND p.archived_at IS NULL AND parent.deleted_at IS NULL
         AND parent.id NOT IN (SELECT page_id FROM databases)`,
    )
    .all() as { id: string }[];
  const children = db.prepare(
    "SELECT id FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL ORDER BY position, created_at",
  );
  let added = 0;
  for (const { id: parentId } of parents) {
    const parent = getPage(parentId)!;
    const doc = new Y.Doc();
    try {
      const stored = loadDoc(docName(parentId));
      if (stored) Y.applyUpdate(doc, stored);
      const fragment = doc.getXmlFragment(FRAGMENT);
      // A body still waiting as Markdown (never opened) becomes its document first.
      const pending = stored ? null : pendingImport(parentId);
      const missing = (children.all(parentId) as { id: string }[])
        .map((c) => c.id)
        .filter((id) => !bodyHasPage(parentId, doc, id) && !bodyMentions(parentId, doc, id));
      if (!missing.length) continue;
      doc.transact(() => {
        if (pending?.trim()) appendMarkdown(fragment, pending);
        for (const id of missing) appendPageBlock(fragment, id);
      });
      storeDoc(docName(parentId), Y.encodeStateAsUpdate(doc), doc);
      if (pending !== null) db.prepare("UPDATE pages SET pending_md = NULL WHERE id = ?").run(parentId);
      db.prepare("UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?").run(parent.updated_at, parent.updated_by, parentId);
      added += missing.length;
    } catch (err) {
      console.warn(`placing the sub-pages of ${parentId} failed`, err);
    } finally {
      doc.destroy();
    }
  }
  return added;
}

/** The rows nested under a database row as its sub-items (shared/dbtree.ts), all the way down, that this user can open. */
function subItemsUnder(id: string, userId: string): PageRow[] {
  const row = getPage(id);
  const source = row?.parent_id
    ? (db.prepare("SELECT sub_items FROM databases WHERE page_id = ?").get(row.parent_id) as { sub_items: string | null } | undefined)
    : undefined;
  if (!row || !source?.sub_items) return [];
  const under = db.prepare(
    "SELECT v.page_id AS id FROM db_values v JOIN pages p ON p.id = v.page_id WHERE v.property_id = ? AND p.parent_id = ? AND EXISTS (SELECT 1 FROM json_each(v.value) WHERE value = ?)",
  );
  const out = new Map<string, PageRow>();
  const queue = [id];
  for (let next = queue.pop(); next; next = queue.pop())
    for (const child of under.all(source.sub_items, row.parent_id, next) as { id: string }[]) {
      const page = getPage(child.id);
      if (child.id === id || out.has(child.id) || !canAccess(page, userId)) continue;
      out.set(child.id, page);
      queue.push(child.id);
    }
  return [...out.values()];
}

/** Move a page to Trash with its sub-pages, and a database row's sub-items with it. */
export function trashPage(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  const now = Date.now();
  const stmt = db.prepare("UPDATE pages SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL");
  const subItems = subItemsUnder(id, userId).filter((p) => p.deleted_at === null);
  const ids = [id, ...subItems.map((p) => p.id)].flatMap(descendants);
  for (const sub of ids) stmt.run(now, sub);
  emitPageChange("trash", ids);
  if (page.deleted_at === null) recordEvent(id, userId, "trashed");
}

export function restorePage(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  // If the parent is still trashed (or gone), restore to the root.
  const parent = page.parent_id ? getPage(page.parent_id) : undefined;
  if (parent && parent.deleted_at !== null) db.prepare("UPDATE pages SET parent_id = NULL WHERE id = ?").run(id);
  const stmt = db.prepare("UPDATE pages SET deleted_at = NULL WHERE id = ?");
  // The sub-items that went to Trash with it come back with it.
  const subItems = page.deleted_at === null ? [] : subItemsUnder(id, userId).filter((p) => p.deleted_at === page.deleted_at);
  const ids = [id, ...subItems.map((p) => p.id)].flatMap(descendants);
  for (const sub of ids) stmt.run(sub);
  emitPageChange("restore", ids);
  if (page.deleted_at !== null) recordEvent(id, userId, "restored");
}

/** Archive a page and its sub-pages: out of the sidebar and out of AI's reach, not deleted. */
export function archivePage(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  const stmt = db.prepare("UPDATE pages SET archived_at = ? WHERE id = ? AND archived_at IS NULL");
  const ids = descendants(id);
  const now = Date.now();
  for (const sub of ids) stmt.run(now, sub);
  emitPageChange("archive", ids);
}

export function unarchivePage(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  // If the parent is still archived (or trashed), bring it back at the root.
  const parent = page.parent_id ? getPage(page.parent_id) : undefined;
  if (parent && (parent.archived_at !== null || parent.deleted_at !== null))
    db.prepare("UPDATE pages SET parent_id = NULL, position = ? WHERE id = ?").run(nextPosition(null), id);
  const stmt = db.prepare("UPDATE pages SET archived_at = NULL WHERE id = ?");
  const ids = descendants(id);
  for (const sub of ids) stmt.run(sub);
  emitPageChange("unarchive", ids);
}

export function purgePage(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  const ids = descendants(id);
  const delDoc = db.prepare("DELETE FROM docs WHERE name = ?");
  for (const sub of ids) delDoc.run(docName(sub));
  releaseSynced(ids);
  emitPageChange("purge", ids); // before the rows go, so links to them can be removed
  db.prepare("DELETE FROM pages WHERE id = ?").run(id); // cascades to children
}

export function breadcrumbs(id: string): PageRow[] {
  const out: PageRow[] = [];
  let cur = getPage(id);
  while (cur && out.length < 50) {
    out.unshift(cur);
    cur = cur.parent_id ? getPage(cur.parent_id) : undefined;
  }
  return out;
}

// ── Collaboration documents ──────────────────────────────────────────────────

export const docName = (pageId: string): string => `page:${pageId}`;
export const pageIdFromDoc = (name: string): string | undefined =>
  name.startsWith("page:") ? name.slice(5) : undefined;

export function loadDoc(name: string): Uint8Array | null {
  const row = db.prepare("SELECT data FROM docs WHERE name = ?").get(name) as { data: Uint8Array } | undefined;
  return row ? new Uint8Array(row.data) : null;
}

/** At most this many pages per sync request (`docsForSync`). */
export const SYNC_BATCH = 100;

/**
 * The stored Yjs state and text snapshot of each page in `ids` this user can
 * open (and that isn't in Trash), for a device keeping a full offline copy.
 * Pages it can't open are simply left out. A page with no stored body yet
 * (never edited) comes back with an empty state; run `materializePending`
 * first so pages made from Markdown and never opened have one.
 */
export function docsForSync(userId: string, ids: string[]): { id: string; state: Uint8Array; text: string; updatedAt: number }[] {
  const out: { id: string; state: Uint8Array; text: string; updatedAt: number }[] = [];
  for (const id of new Set(ids.slice(0, SYNC_BATCH))) {
    if (typeof id !== "string") continue;
    const page = getPage(id);
    if (!canAccess(page, userId) || page.deleted_at !== null) continue;
    const row = db.prepare("SELECT text FROM pages WHERE id = ?").get(id) as { text: string };
    out.push({ id, state: loadDoc(docName(id)) ?? new Uint8Array(), text: row.text, updatedAt: page.updated_at });
  }
  return out;
}

/**
 * Turn the waiting Markdown of the pages in `ids` (made from Markdown and never
 * opened) into their documents, so a device's offline copy gets real bodies
 * for them. The import is claimed the way the first editor claims it
 * (claim-import) before anything awaits, so it lands exactly once. It's added
 * after anything already there (offline edits that reached the server first),
 * and it isn't an edit, so the page keeps its date and last editor.
 */
export async function materializePending(
  userId: string,
  ids: string[],
  editDoc: (pageId: string, edit: (fragment: Y.XmlFragment) => void) => Promise<void>,
): Promise<void> {
  for (const id of new Set(ids.slice(0, SYNC_BATCH))) {
    if (typeof id !== "string") continue;
    const page = getPage(id);
    if (!canAccess(page, userId) || page.deleted_at !== null) continue;
    const markdown = pendingImport(id);
    if (markdown === null) continue;
    clearPendingImport(id, userId);
    if (!markdown.trim()) continue;
    try {
      const body = await linkSynced(markdown, id, { id: userId } as User);
      await editDoc(id, (fragment) => appendMarkdown(fragment, body));
    } catch (err) {
      db.prepare("UPDATE pages SET pending_md = ? WHERE id = ? AND pending_md IS NULL").run(markdown, id);
      throw err;
    }
    db.prepare("UPDATE pages SET updated_at = ?, updated_by = ? WHERE id = ?").run(page.updated_at, page.updated_by, id);
  }
}

/**
 * Save a document and its text snapshot. `userId` is who changed it; `via`
 * the agent they did it through and `restore` the restore it's part of, for
 * the page history (activity.ts).
 */
export function storeDoc(
  name: string,
  state: Uint8Array,
  doc: Y.Doc,
  userId?: string,
  from: { via?: string; restore?: Set<string> } = {},
): void {
  const previous = db.prepare("SELECT data FROM docs WHERE name = ?").get(name) as { data: Uint8Array } | undefined;
  const first = !previous;
  db.prepare(
    "INSERT INTO docs (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data",
  ).run(name, state);
  const syncedId = syncedIdFromDoc(name);
  if (syncedId) return storeSyncedEdit(syncedId, doc, previous?.data, userId, from);
  const pageId = pageIdFromDoc(name);
  if (!pageId) return;
  syncRefs(pageId, doc);
  const before = (db.prepare("SELECT text FROM pages WHERE id = ?").get(pageId) as { text: string } | undefined)?.text;
  const text = docToMarkdown(doc, pageId);
  syncMentions(pageId, doc, userId);
  bodyStored(pageId, doc.getXmlFragment(FRAGMENT), userId, from.via);
  db.prepare("UPDATE pages SET text = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?").run(
    text,
    Date.now(),
    userId ?? null,
    pageId,
  );
  // A page's first save is usually its Markdown turning into a document when
  // someone opens it: not an edit, unless it's its maker carrying on.
  if (userId && before !== undefined && text !== before) textChanged(pageId);
  if (userId && before !== undefined)
    recordEdit(
      pageId,
      userId,
      { beforeText: before, afterText: text },
      {
        onlyIntoRun: first,
        via: from.via,
        restore: from.restore,
        beforeDoc: () => (previous ? snapshot(pageId, previous.data) : undefined),
      },
    );
}

let textChanged: (pageId: string) => void = () => {};
/** Someone edited a page's text (autofill.ts). */
export const onPageText = (fn: typeof textChanged): void => void (textChanged = fn);

let bodyStored: (pageId: string, body: Y.XmlFragment, userId: string | undefined, via: string | undefined) => void = () => {};
/** suggestions.ts keeps its threads with what's in the body. */
export const onBodyStored = (fn: typeof bodyStored): void => void (bodyStored = fn);

/** What's in a synced block changed: that's an edit to the page its original is on. */
function storeSyncedEdit(id: string, doc: Y.Doc, previous: Uint8Array | undefined, userId: string | undefined, from: { via?: string; restore?: Set<string> }): void {
  const pageId = storeSynced(id, doc);
  const state = pageId && loadDoc(docName(pageId));
  if (!pageId || !state) return;
  const page = new Y.Doc();
  try {
    Y.applyUpdate(page, state);
    const before = (db.prepare("SELECT text FROM pages WHERE id = ?").get(pageId) as { text: string }).text;
    const text = docToMarkdown(page, pageId);
    if (text === before) return;
    syncMentions(pageId, page, userId);
    db.prepare("UPDATE pages SET text = ?, updated_at = ?, updated_by = COALESCE(?, updated_by) WHERE id = ?").run(text, Date.now(), userId ?? null, pageId);
    if (userId)
      recordEdit(
        pageId,
        userId,
        { beforeText: before, afterText: text },
        { via: from.via, restore: from.restore, beforeDoc: () => snapshot(pageId, state, { [id]: previous && new Uint8Array(previous) }) },
      );
  } finally {
    page.destroy();
  }
}

/** A stored document's blocks alone, without its edit history: small enough to keep in the page history. */
export function compactDoc(data: Uint8Array): Uint8Array | undefined {
  const source = new Y.Doc();
  const copy = new Y.Doc();
  try {
    Y.applyUpdate(source, new Uint8Array(data));
    const blocks = source
      .getXmlFragment(FRAGMENT)
      .toArray()
      .map((n) => (n as Y.XmlElement | Y.XmlText).clone()) as (Y.XmlElement | Y.XmlText)[];
    copy.getXmlFragment(FRAGMENT).insert(0, blocks);
    return Y.encodeStateAsUpdate(copy);
  } catch {
    return undefined; // a document that won't load just can't be restored
  } finally {
    source.destroy();
    copy.destroy();
  }
}

/**
 * Recompute every page's text snapshot from its stored document, for when
 * docToMarkdown learns to write more (links, tables, inline marks). Leaves dates alone.
 * Returns how many pages it rewrote.
 */
export function refreshPageTexts(): number {
  const update = db.prepare("UPDATE pages SET text = ? WHERE id = ? AND text != ?");
  let changed = 0;
  for (const { name, data } of db.prepare("SELECT name, data FROM docs WHERE name LIKE 'page:%'").all() as {
    name: string;
    data: Uint8Array;
  }[]) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(data));
      const text = docToMarkdown(doc, pageIdFromDoc(name)!);
      changed += Number(update.run(text, pageIdFromDoc(name)!, text).changes);
      syncMentions(pageIdFromDoc(name)!, doc, undefined);
    } catch {
      // A document that won't load keeps the text it has.
    } finally {
      doc.destroy();
    }
  }
  return changed;
}

export function clearPendingImport(id: string, userId: string): void {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  db.prepare("UPDATE pages SET pending_md = NULL WHERE id = ?").run(id);
}

export function pendingImport(id: string): string | null {
  const row = db.prepare("SELECT pending_md FROM pages WHERE id = ?").get(id) as
    | { pending_md: string | null }
    | undefined;
  return row?.pending_md ?? null;
}

/**
 * Write Markdown into a page that hasn't been opened yet (its Markdown still
 * waits to be imported by the first editor). Returns false when the page has
 * no pending import, so the caller edits its live document instead.
 */
export function editPendingImport(id: string, userId: string, markdown: string, mode: "append" | "replace"): boolean {
  const pending = pendingImport(id);
  if (pending === null) return false;
  notePendingMentions(id, markdown, userId, mode === "append");
  const next = mode === "append" && pending.trim() ? `${pending.trimEnd()}\n\n${markdown}` : markdown;
  db.prepare("UPDATE pages SET pending_md = ?, text = ?, updated_at = ?, updated_by = ? WHERE id = ?").run(
    next,
    pendingText(next, getPage(id)?.private_owner ?? null),
    Date.now(),
    userId,
    id,
  );
  return true;
}

const ROWS_IN_CONTEXT = 200;

/**
 * A page's text as AI context and Markdown export read it: a database row's
 * property values above its body, and for a database page a compact table of
 * its rows (title + values) below its own body.
 */
export function pageText(id: string, opts: { aiLocked?: Set<string>; userId?: string; /** Without a row's property values. */ body?: boolean; /** The body alone, and a database's first rows as mentions. */ preview?: boolean } = {}): string {
  const row = db.prepare("SELECT text, props_text FROM pages WHERE id = ?").get(id) as
    | { text: string; props_text: string }
    | undefined;
  if (!row) return "";
  // Synced blocks whose original is elsewhere: their content, if this person can open that page.
  const parts = [opts.body || opts.preview ? "" : row.props_text, opts.userId ? expandSynced(row.text, opts.userId, opts.aiLocked) : row.text];
  if (db.prepare("SELECT 1 FROM databases WHERE page_id = ?").get(id)) {
    if (opts.preview) {
      const first = db
        .prepare(
          `SELECT id, title FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL
           ORDER BY position, created_at LIMIT ?`,
        )
        .all(id, PREVIEW_ROWS) as { id: string; title: string }[];
      const rows = first.map((r) => `@[${r.title.replace(/[[\]\\\n]/g, " ")}](/p/${r.id})`);
      return [...parts, ...rows].filter(Boolean).join("\n\n");
    }
    const rows = db
      .prepare(
        `SELECT id, title, props_text FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL
         ORDER BY position, created_at LIMIT ?`,
      )
      .all(id, ROWS_IN_CONTEXT + 1) as { id: string; title: string; props_text: string }[];
    // For AI: a row locked from AI shows its title only.
    for (const r of rows) if (opts.aiLocked?.has(r.id)) r.props_text = "(locked from AI)";
    const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
    const table = rows
      .slice(0, ROWS_IN_CONTEXT)
      .map((r) => `| ${cell(r.title || "Untitled")} | ${cell(r.props_text)} |`);
    if (rows.length > ROWS_IN_CONTEXT) table.push(`| … | (more rows not shown) |`);
    parts.push(rows.length ? ["| Name | Properties |", "| --- | --- |", ...table].join("\n") : "(This database has no rows.)");
  }
  return parts.filter(Boolean).join("\n\n");
}

// A page's document as Markdown (shared/docmarkdown.ts).
// `sourceId` is the page the document belongs to: a mention of a private page
// is spelled out only when that page is no more private than this one.
export const docToMarkdown = (doc: Y.Doc, sourceId?: string): string => fragmentToMarkdown(doc.getXmlFragment(FRAGMENT), wordsFor(sourceId));

let stepWords: (steps: Step[], source: PageRow | undefined) => unknown[] = (steps) => steps;
/** What says a button's steps by name (server/actions.ts, which needs this module first). */
export const useStepWords = (fn: typeof stepWords): void => void (stepWords = fn);

/** A page not opened yet, as it reads: the Markdown it was given, with its buttons' steps by name. */
export const pendingText = (markdown: string, privateOwner: string | null): string =>
  mapButtons(markdown, (json) => stepWords(readSteps(json), { private_owner: privateOwner } as PageRow));

/** What the ids in a page's body are called. */
export function wordsFor(sourceId?: string): PageWords {
  const source = sourceId ? getPage(sourceId) : undefined;
  return {
    mention: (m) => mentionLabel(m, source),
    page: (id) => getPage(id)?.title || "Untitled",
    synced: (id) => syncedAsMarkdown(id, sourceId),
    link: linkTitle,
    steps: (steps) => stepWords(steps, source),
  };
}

type SearchRow = PageRow & { text: string; props_text: string };

/** The user's words, each made a quoted prefix term (`"word"*`), ANDed together; null when none. */
export function ftsQuery(q: string): string | null {
  const terms = searchTerms(q).map((t) => `"${t.replace(/"/g, '""')}"*`);
  return terms.length ? terms.join(" ") : null;
}

// Words worth matching: whitespace-separated, keeping only those with a
// letter or digit (a bare `*` or `"` can't be a full-text term).
const searchTerms = (q: string): string[] => q.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t));

// Archived pages match only when the caller asks (the app's search does; AI never).
const archivedSql = (withArchived: boolean, col: string) => (withArchived ? "" : ` AND ${col}archived_at IS NULL`);

function ftsSearch(userId: string, match: string, limit: number, withArchived: boolean): SearchRow[] {
  // bm25 weights follow the column order: page_id (unindexed), title, text, props_text.
  return db
    .prepare(
      `SELECT ${COLS}, text, props_text FROM (
         SELECT p.*, bm25(pages_fts, 0, 10, 1, 1) AS rank
         FROM pages_fts f JOIN pages p ON p.rowid = f.rowid AND p.id = f.page_id
         WHERE pages_fts MATCH ? AND p.deleted_at IS NULL${archivedSql(withArchived, "p.")} AND (p.private_owner IS NULL OR p.private_owner = ?)
       ) AS pages ORDER BY rank, updated_at DESC LIMIT ?`,
    )
    .all(match, userId, limit) as unknown as SearchRow[];
}

function likeSearch(userId: string, q: string, limit: number, withArchived: boolean): SearchRow[] {
  const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
  return db
    .prepare(
      `SELECT ${COLS}, text, props_text FROM pages WHERE deleted_at IS NULL${archivedSql(withArchived, "")}
       AND (private_owner IS NULL OR private_owner = ?)
       AND (title LIKE ? ESCAPE '\\' OR text LIKE ? ESCAPE '\\' OR props_text LIKE ? ESCAPE '\\')
       ORDER BY (title LIKE ? ESCAPE '\\') DESC, updated_at DESC LIMIT ?`,
    )
    .all(userId, like, like, like, like, limit) as unknown as SearchRow[];
}

export function searchPages(
  userId: string,
  q: string,
  limit = 20,
  opts: { withArchived?: boolean } = {},
): (PageRow & { snippet: string })[] {
  const withArchived = !!opts.withArchived;
  // Full-text search ranked by bm25 (title first); plain LIKE matching when
  // FTS5 is missing, the query has no searchable words, or FTS errors.
  const match = ftsReady ? ftsQuery(q) : null;
  let rows: SearchRow[] | undefined;
  if (match) {
    try {
      rows = ftsSearch(userId, match, limit, withArchived);
    } catch (err) {
      console.warn("Full-text search failed, using plain matching:", (err as Error).message);
    }
  }
  rows ??= likeSearch(userId, q, limit, withArchived);
  // The index has the tags of toggles and the like too: a page isn't about "toggle" for having one.
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const terms = searchTerms(q).flatMap((t) => fold(t).split(/[^\p{L}\p{N}]+/u)).filter(Boolean);
  rows = rows.filter((r) => {
    if (!hasContainers(r.text)) return true;
    const words = fold(`${r.title} ${r.props_text} ${withoutTags(r.text)}`);
    return terms.every((t) => words.includes(t));
  });
  const needles = [q, ...searchTerms(q)].map((t) => t.toLowerCase()).filter(Boolean);
  return rows.map(({ text: body, props_text, ...row }) => {
    // Property values read first, like they sit above a row's body.
    const plain = withoutTags(body);
    const text = props_text && plain ? `${props_text} — ${plain}` : props_text || plain;
    const lower = text.toLowerCase();
    const i = needles.map((n) => lower.indexOf(n)).find((at) => at >= 0) ?? -1;
    const snippet = i < 0 ? text.slice(0, 120) : text.slice(Math.max(0, i - 50), i + 90);
    return { ...row, snippet: snippet.replace(/\s+/g, " ").trim() };
  });
}

// ── Inline @-mentions ────────────────────────────────────────────────────────
// A mention (shared/mention.ts) stores only ids, so its words are worked out
// whenever the text snapshot is written: the page's title as it is now, the
// person's name, the date in full. page_mentions remembers which pages and
// people each page mentions, so renaming (or trashing, archiving, moving) a
// page rewrites the snapshots that name it, and a person mentioned by someone
// else gets a line in their Inbox.

/**
 * The words a mention stands for in text that outlives the page (search, AI,
 * Markdown). A page's title only when the reader of `source` could see it: a
 * private page named in a shared one is "Private page", and pages in the
 * Archive or Trash are hidden from AI, so they don't give their titles either.
 */
export function mentionLabel(m: MentionAttrs, source: PageRow | undefined): string {
  const later = laterWords(m);
  if (later !== undefined) return later;
  if (m.kind === "date") return dateText(m.date);
  if (m.kind === "user") {
    if (m.id === AI_USER_ID) return "Kestra AI";
    const u = db.prepare("SELECT name FROM users WHERE id = ?").get(m.id) as { name: string } | undefined;
    return u?.name ?? "Unknown person";
  }
  const target = getPage(m.id);
  if (!target || target.deleted_at !== null) return "Page not found";
  if (target.archived_at !== null) return "Archived page";
  if (target.private_owner !== null && target.private_owner !== (source?.private_owner ?? null)) return "Private page";
  return target.title || "New page";
}

/** The page an address points at: "/p/<id>", also with the server's address in front or a block after it. */
function pageFromHref(href: unknown): string | null {
  return (typeof href === "string" && /(?:^|\/)p\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?=$|[/?#])/i.exec(href)?.[1]?.toLowerCase()) || null;
}

type Mentioned = { kind: "page" | "user" | "link"; id: string; blockId: string; line: string };

/** Every page and person mentioned in a document (and every page linked to), with the block each sits in, and that block's text. Dates with a reminder go in `reminders`. */
function collectMentions(given: Y.XmlFragment, reminders: PageReminder[]): Mentioned[] {
  const body = settled(given); // someone suggested in an edit is told when it's accepted
  const out: Mentioned[] = [];
  const textOf = (n: Y.XmlElement | Y.XmlText): string =>
    n instanceof Y.XmlText
      ? n.toString().replace(/<[^>]*>/g, "")
      : n.nodeName === "mention"
        ? (() => {
            const m = mentionOf(n);
            return m ? `${m.kind === "page" ? "" : "@"}${mentionLabel(m, undefined)}` : "";
          })()
        : n.nodeName === "linkMention"
          ? linkTitle(String(n.getAttribute("url") ?? ""))
        : n.toArray().map((c) => textOf(c as Y.XmlElement)).join("");
  const walk = (node: Y.XmlElement | Y.XmlFragment, blockId: string) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "blockContainer") {
        walk(child, String(child.getAttribute("id") ?? ""));
        continue;
      }
      if (child.nodeName === "pageLink") {
        const id = child.getAttribute("pageId");
        if (id) out.push({ kind: "link", id: String(id), blockId, line: "" });
      }
      // Columns and tabs only hold blocks, each walked on its own.
      if (child.nodeName !== "blockGroup" && !isLayout(child.nodeName)) {
        const inner: Y.XmlElement[] = [];
        const find = (el: Y.XmlElement) => {
          for (const c of el.toArray()) {
            if (c instanceof Y.XmlText)
              for (const op of c.toDelta() as { attributes?: Record<string, { href?: unknown } | null> }[])
                for (const [mark, attrs] of Object.entries(op.attributes ?? {})) {
                  const id = mark.startsWith("link") ? pageFromHref(attrs?.href) : null;
                  if (id) out.push({ kind: "link", id, blockId, line: "" });
                }
            if (!(c instanceof Y.XmlElement)) continue;
            if (c.nodeName === "mention") inner.push(c);
            else if (c.nodeName !== "blockGroup") find(c);
          }
        };
        find(child);
        if (inner.length) {
          const line = textOf(child).replace(/\s+/g, " ").trim().slice(0, 200);
          const all = inner.map(mentionOf);
          const people = [...new Set(all.flatMap((m) => (m?.kind === "user" && m.id !== AI_USER_ID ? [m.id] : [])))];
          for (const m of all) {
            if (m?.remind) reminders.push({ blockId, value: m.date, remind: m.remind as Remind, line, people });
            if (m && m.kind !== "date" && m.kind !== "var" && laterWords(m) === undefined) out.push({ kind: m.kind, id: m.id, blockId, line });
          }
        }
      }
      walk(child, blockId);
    }
  };
  walk(body, "");
  return out;
}

/**
 * Remember what a page mentions, and tell each person newly mentioned in a
 * block (by someone else, on a page they can open). A person already noted
 * from the page's pending Markdown isn't told again when it becomes a document.
 */
function syncMentions(pageId: string, doc: Y.Doc, userId: string | undefined): void {
  const reminders: PageReminder[] = [];
  const now = withBodies(pageId, doc, (bodies) => bodies.flatMap((b) => collectMentions(b, reminders)));
  syncReminders(pageId, reminders, userId);
  const prev = db
    .prepare("SELECT kind, target_id, block_id FROM page_mentions WHERE source_id = ? AND block_id != 'title'")
    .all(pageId) as { kind: string; target_id: string; block_id: string }[];
  const had = new Set(prev.map((r) => `${r.kind}|${r.target_id}|${r.block_id}`));
  const pendingUsers = new Set(prev.filter((r) => r.kind === "user" && r.block_id === "").map((r) => r.target_id));
  const keys = new Set(now.map((m) => `${m.kind}|${m.id}|${m.blockId}`));
  if (keys.size === had.size && [...keys].every((k) => had.has(k))) return;
  const linked = targetsOf(pageId);
  db.prepare("DELETE FROM page_mentions WHERE source_id = ? AND block_id != 'title'").run(pageId);
  const insert = db.prepare("INSERT OR IGNORE INTO page_mentions (source_id, kind, target_id, block_id) VALUES (?, ?, ?, ?)");
  for (const m of now) insert.run(pageId, m.kind, m.id, m.blockId);
  linksChanged(linked, targetsOf(pageId));
  if (!userId) return;
  const told = new Set<string>();
  for (const m of now) {
    const key = `${m.kind}|${m.id}|${m.blockId}`;
    if (m.kind !== "user" || had.has(key) || pendingUsers.has(m.id) || told.has(key)) continue;
    told.add(key);
    noticeMention(pageId, m.id, userId, m.blockId || null, m.line);
  }
}

/** The pages this one mentions or links to. */
const targetsOf = (pageId: string) =>
  new Set(
    (db.prepare("SELECT DISTINCT target_id FROM page_mentions WHERE source_id = ? AND kind != 'user'").all(pageId) as { target_id: string }[]).map(
      (r) => r.target_id,
    ),
  );

const linkListeners: ((pageId: string) => void)[] = [];
/** Called when a page gains or loses a backlink. */
export const onBacklinks = (fn: (pageId: string) => void): void => {
  linkListeners.push(fn);
};
function linksChanged(before: Set<string>, after: Set<string>): void {
  for (const id of new Set([...before, ...after])) if (before.has(id) !== after.has(id)) for (const fn of linkListeners) fn(id);
}

/** A line in `userId`'s Inbox: `by` mentioned them on this page. Not for mentioning yourself, or on a page they can't open. */
function noticeMention(pageId: string, userId: string, by: string, blockId: string | null, quote: string): void {
  if (userId === by) return;
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) return;
  if (!canAccess(getPage(pageId), userId)) return;
  db.prepare(
    "INSERT INTO mention_notices (id, page_id, block_id, user_id, by_user, quote, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(randomUUID(), pageId, blockId, userId, by, quote || null, Date.now());
  for (const fn of mentionListeners) fn(pageId);
}

const mentionListeners: ((pageId: string) => void)[] = [];
/** Someone was told they were mentioned on a page (for the live Inbox nudge). */
export const onMentionNotice = (fn: (pageId: string) => void): void => {
  mentionListeners.push(fn);
};

/** Mentions and page links in Markdown that waits to become a page's document (written by an agent before anyone opened the page). `add`: it goes after what's there. */
function notePendingMentions(pageId: string, given: string, userId: string, add = false): void {
  // What a button would do hasn't happened: nobody is mentioned by it.
  const markdown = mapButtons(given, () => null);
  const linked = targetsOf(pageId);
  if (!add) db.prepare("DELETE FROM page_mentions WHERE source_id = ? AND kind != 'user' AND block_id = ''").run(pageId);
  const link = db.prepare("INSERT OR IGNORE INTO page_mentions (source_id, kind, target_id, block_id) VALUES (?, ?, ?, '')");
  for (const m of markdown.matchAll(/(@?)\[(?:\\.|[^\]])*\]\(([^)\s]+)\)/g)) {
    const id = pageFromHref(m[2]);
    if (id) link.run(pageId, m[1] ? "page" : "link", id);
  }
  linksChanged(linked, targetsOf(pageId));
  const re = /@\[((?:\\.|[^\]])*)\]\(user:([^)\s]+)\)/g;
  const known = new Set(
    (db.prepare("SELECT target_id FROM page_mentions WHERE source_id = ? AND kind = 'user'").all(pageId) as { target_id: string }[]).map(
      (r) => r.target_id,
    ),
  );
  const reminders: PageReminder[] = [];
  for (const line of markdown.split("\n")) {
    const said = () => readableLine(line, pageId).slice(0, 200);
    const people = [...new Set([...line.matchAll(re)].map((m) => decodeURIComponent(m[2]!)))].filter((id) => id !== AI_USER_ID);
    for (const m of line.matchAll(/@\[(?:\\.|[^\]])*\]\((date:[^)\s]+)\)/g)) {
      const date = parseMentionTarget(m[1]!);
      if (date?.remind) reminders.push({ blockId: "", value: date.date, remind: date.remind as Remind, line: said(), people });
    }
    for (const m of line.matchAll(re)) {
      const id = decodeURIComponent(m[2]!);
      if (known.has(id)) continue;
      known.add(id);
      db.prepare("INSERT OR IGNORE INTO page_mentions (source_id, kind, target_id, block_id) VALUES (?, 'user', ?, '')").run(pageId, id);
      noticeMention(pageId, id, userId, null, said());
    }
  }
  syncReminders(pageId, reminders, userId, add);
}

/** A Markdown line as a person reads it in the Inbox: mentions as their words ("@Max", "Roadmap"), no marks. */
function readableLine(line: string, pageId: string): string {
  const source = getPage(pageId);
  return line
    .replace(/@\[((?:\\.|[^\]])*)\]\(([^)\s]+)\)/g, (_all, label: string, target: string) => {
      const m = parseMentionTarget(target);
      if (!m) return label;
      return `${m.kind === "page" ? "" : "@"}${mentionLabel(m, source)}`;
    })
    .replace(/^\s*(?:[-*+]|\d+[.)]|#{1,6}|>)\s+(\[[ xX]\]\s+)?/, "")
    .replace(/\*\*|__|~~|`/g, "")
    .trim();
}

/**
 * Agents name people however they know them. In `@[label](user:…)` the part
 * after `user:` may be an id, an email or a name (when only one person has
 * it); this rewrites the last two to ids. One that matches nobody is left
 * alone and reads as "Unknown person".
 */
export function resolveMentionUsers(markdown: string): string {
  if (!markdown.includes("](user:")) return markdown;
  const users = db.prepare("SELECT id, email, name FROM users").all() as { id: string; email: string; name: string }[];
  return markdown.replace(/(@\[(?:\\.|[^\]])*\]\(user:)([^)]+)\)/g, (all, head: string, raw: string) => {
    const key = decodeURIComponent(raw).trim().toLowerCase();
    if (users.some((u) => u.id === raw) || raw === AI_USER_ID) return all;
    const byEmail = users.find((u) => u.email.toLowerCase() === key);
    const byName = users.filter((u) => u.name.trim().toLowerCase() === key);
    const user = byEmail ?? (byName.length === 1 ? byName[0] : undefined);
    return user ? `${head}${user.id})` : all;
  });
}

/** Pages whose snapshots name any of these pages, rewritten now that a title or who can see them changed. */
function refreshMentioning(ids: string[]): void {
  if (!ids.length) return;
  const sources = new Set<string>();
  const q = db.prepare("SELECT DISTINCT source_id FROM page_mentions WHERE kind = 'page' AND target_id = ? AND block_id != 'title'");
  for (const id of ids) for (const r of q.all(id) as { source_id: string }[]) sources.add(r.source_id);
  // Titles that mention them: their words follow (one step; a title naming a title naming this one waits for its own rename).
  for (const id of ids) {
    for (const r of db
      .prepare("SELECT DISTINCT source_id FROM page_mentions WHERE kind = 'page' AND target_id = ? AND block_id = 'title'")
      .all(id) as { source_id: string }[]) {
      const page = getPage(r.source_id);
      if (!page?.title_md) continue;
      const { title, titleMd } = richTitleOf(page.title_md, page);
      db.prepare("UPDATE pages SET title = ?, title_md = ? WHERE id = ?").run(title.slice(0, 500), titleMd, page.id);
    }
  }
  const update = db.prepare("UPDATE pages SET text = ? WHERE id = ? AND text != ?");
  for (const source of sources) {
    const row = db.prepare("SELECT data FROM docs WHERE name = ?").get(docName(source)) as { data: Uint8Array } | undefined;
    if (!row) continue;
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, new Uint8Array(row.data));
      const text = docToMarkdown(doc, source);
      update.run(text, source, text);
    } catch {
      // A document that won't load keeps the text it has.
    } finally {
      doc.destroy();
    }
  }
}
onPageChange((change, ids) => {
  if (change === "purge") return;
  refreshMentioning(ids);
  // In or out of Trash, the Archive or someone's Private section, they count or stop counting as backlinks.
  for (const target of new Set(ids.flatMap((id) => [...targetsOf(id)]))) for (const fn of linkListeners) fn(target);
});

/**
 * The pages that mention or link to this one, the last edited first: only ones
 * this user can open, outside Trash and the Archive. The page it's in isn't one
 * for having it as a sub-page, only for mentioning it.
 */
export function mentionedBy(pageId: string, userId: string): PageRow[] {
  const parent = getPage(pageId)?.parent_id ?? "";
  const rows = db
    .prepare(
      `SELECT DISTINCT source_id FROM page_mentions
       WHERE target_id = ? AND source_id != ? AND (kind = 'page' OR (kind = 'link' AND source_id != ?))`,
    )
    .all(pageId, pageId, parent) as { source_id: string }[];
  return rows
    .map((r) => getPage(r.source_id))
    .filter((p): p is PageRow => canAccess(p, userId) && p.deleted_at === null && p.archived_at === null)
    .sort((a, b) => b.updated_at - a.updated_at);
}

const PREVIEW_LINES = 24;
const PREVIEW_CHARS = 1500;
const PREVIEW_ROWS = 8;

/** A page's first lines as Markdown (a database's first rows), for the card that shows when hovering a link to it. */
export function pagePreview(id: string, userId: string): string {
  let text = pageText(id, { userId, preview: true });
  if (text.length > PREVIEW_CHARS) text = text.slice(0, PREVIEW_CHARS).replace(/\n[^\n]*$/, "");
  return closeTags(text.split("\n").slice(0, PREVIEW_LINES));
}

const POST_CHARS = 16_000;

/** A page's text for a feed (its first screens, when it's very long). */
export function pagePost(id: string, userId: string): { markdown: string; more: boolean } {
  const text = pageText(id, { userId, preview: true });
  if (text.length <= POST_CHARS) return { markdown: text, more: false };
  return { markdown: closeTags(text.slice(0, POST_CHARS).replace(/\n[^\n]*$/, "").split("\n")), more: true };
}

/** The lines of a page that mention or link to another, as a person reads them. */
export function linesLinking(sourceId: string, targetId: string, max = 3): string[] {
  const { text } = db.prepare("SELECT text FROM pages WHERE id = ?").get(sourceId) as { text: string };
  return text
    .split("\n")
    .filter((l) => l.includes(`/p/${targetId}`))
    .slice(0, max)
    .map((l) =>
      readableLine(l.replace(/<[^>]*>/g, " ").replace(/\\$/, ""), sourceId)
        .replace(/!?\[((?:\\.|[^\]])*)\]\([^)]*\)/g, "$1")
        .replace(/^\||\|$/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .map((l) => (l.length > 240 ? `${l.slice(0, 239)}…` : l))
    .filter(Boolean);
}

/** The people who mentioned this user, newest first, for the Inbox. Only on pages they can still open. */
export function mentionNotices(userId: string, limit = 50) {
  return db
    .prepare(
      `SELECT n.id, n.page_id, n.block_id, n.by_user, n.quote, n.created_at, p.title AS page_title, p.icon AS page_icon
       FROM mention_notices n JOIN pages p ON p.id = n.page_id
       WHERE n.user_id = ? AND p.deleted_at IS NULL AND (p.private_owner IS NULL OR p.private_owner = ?)
       ORDER BY n.created_at DESC LIMIT ?`,
    )
    .all(userId, userId, limit) as {
    id: string;
    page_id: string;
    block_id: string | null;
    by_user: string | null;
    quote: string | null;
    created_at: number;
    page_title: string;
    page_icon: string | null;
  }[];
}

// ── Mentions in titles ──

/** A title with mentions as stored: its words (`title`) and its tokens with current labels (`titleMd`, null when none are left). */
function richTitleOf(rich: string, page: PageRow): { title: string; titleMd: string | null } {
  const parts = parseRichTitle(rich);
  const label = (m: MentionAttrs) => mentionLabel(m, page);
  return { title: plainTitle(parts, label).slice(0, 500), titleMd: hasMention(parts) ? richTitle(parts, label) : null };
}

/** Remember the pages and people a title mentions, and tell people newly mentioned in it. */
function syncTitleMentions(pageId: string, titleMd: string | null, userId: string, title: string): void {
  const parts = titleMd ? parseRichTitle(titleMd) : [];
  const before = new Set(
    (db.prepare("SELECT kind, target_id FROM page_mentions WHERE source_id = ? AND block_id = 'title'").all(pageId) as {
      kind: string;
      target_id: string;
    }[]).map((r) => `${r.kind}|${r.target_id}`),
  );
  const linked = targetsOf(pageId);
  db.prepare("DELETE FROM page_mentions WHERE source_id = ? AND block_id = 'title'").run(pageId);
  const insert = db.prepare("INSERT OR IGNORE INTO page_mentions (source_id, kind, target_id, block_id) VALUES (?, ?, ?, 'title')");
  for (const p of parts) {
    if (typeof p === "string" || p.kind === "date" || p.kind === "var") continue;
    insert.run(pageId, p.kind, p.id);
    if (p.kind === "user" && !before.has(`user|${p.id}`)) noticeMention(pageId, p.id, userId, null, title);
  }
  linksChanged(linked, targetsOf(pageId));
}
