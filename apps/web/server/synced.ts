import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import type { User } from "./auth.ts";
import { db } from "./db.ts";
import { copyFile } from "./files.ts";
import { encodeHref } from "../shared/markdown.ts";
import { resolveSuggestions } from "../shared/suggestions.ts";
import { hasPageBlock, isBlock, mapSynced, removePageBlocks, replaceWithMarkdown, syncedMarkdown } from "./markdown.ts";
import { FRAGMENT, canAccess, compactDoc, docName, docToMarkdown, getPage, loadDoc, storeDoc, updatePage, type PageRow } from "./pages.ts";

// ── Synced blocks ────────────────────────────────────────────────────────────
// the same content on several pages, edited in any of them. The
// content is a document of its own ("synced:<id>"); a page holds a syncedBlock
// that only names it. The page with the original is its home:
//
//   • whoever can open the home can read and edit the content, wherever it's shown;
//   • images uploaded in it and sub-pages made in it belong to the home;
//   • its text counts as the home's: in search, page history and @-mentions.
//
// When the original's block goes (moved, deleted) and another page still shows
// the content, that page becomes the home, if it's as private as the last one.

export const syncedDocName = (id: string): string => `synced:${id}`;
export const syncedIdFromDoc = (name: string): string | undefined => (name.startsWith("synced:") ? name.slice(7) : undefined);

interface SyncedRow {
  id: string;
  page_id: string | null;
  private_owner: string | null;
  text: string;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const rowOf = (id: string): SyncedRow | undefined =>
  UUID.test(id) ? (db.prepare("SELECT id, page_id, private_owner, text FROM synced_blocks WHERE id = ?").get(id) as SyncedRow | undefined) : undefined;

const canOpen = (row: SyncedRow, userId: string): boolean => {
  const home = row.page_id ? getPage(row.page_id) : undefined;
  return home ? canAccess(home, userId) : row.private_owner === null || row.private_owner === userId;
};
export const canOpenSynced = (id: string, userId: string): boolean => {
  const row = rowOf(id);
  return !!row && canOpen(row, userId);
};
const refsOf = (id: string): string[] =>
  (db.prepare("SELECT page_id FROM synced_refs WHERE synced_id = ?").all(id) as { page_id: string }[]).map((r) => r.page_id);
/** The synced blocks whose original is on this page. */
export const syncedOn = (pageId: string): string[] =>
  (db.prepare("SELECT id FROM synced_blocks WHERE page_id = ?").all(pageId) as { id: string }[]).map((r) => r.id);

/** Reads and edits a document; the server uses the live one, so open editors see it at once. */
interface Docs {
  edit: (name: string, user: User, edit: (fragment: Y.XmlFragment) => void) => Promise<void>;
  read: (name: string) => Uint8Array | null;
}
let docs: Docs = {
  edit: async (name, user, edit) => {
    withDoc(loadDoc(name), (doc) => {
      edit(doc.getXmlFragment(FRAGMENT));
      storeDoc(name, Y.encodeStateAsUpdate(doc), doc, user.id);
    });
  },
  read: (name) => loadDoc(name),
};
export const useSyncedDocs = (impl: Docs): void => void (docs = impl);

const listeners: ((pages: boolean) => void)[] = [];
/** Where synced blocks show changed; `pages`: sub-pages changed parent with one. */
export const onSyncedChange = (fn: (pages: boolean) => void): void => void listeners.push(fn);
const emit = (pages = false) => listeners.forEach((fn) => fn(pages));

function withDoc<T>(state: Uint8Array | null, run: (doc: Y.Doc) => T): T {
  const doc = new Y.Doc();
  try {
    if (state) Y.applyUpdate(doc, state);
    return run(doc);
  } finally {
    doc.destroy();
  }
}

/** Every element in a body, outermost first. */
function each(node: Y.XmlFragment | Y.XmlElement, visit: (el: Y.XmlElement) => void): void {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    visit(child);
    each(child, visit);
  }
}

/** The synced blocks a body shows, in reading order. */
export function syncedIn(fragment: Y.XmlFragment): string[] {
  const ids = new Set<string>();
  each(fragment, (el) => {
    const id = el.nodeName === "syncedBlock" ? String(el.getAttribute("syncedId") ?? "") : "";
    if (id) ids.add(id);
  });
  return [...ids];
}

/** What a page's Markdown says of a synced block: the content where the original is, its tag alone elsewhere (`expandSynced`). */
export function syncedAsMarkdown(id: string, pageId: string | undefined): string {
  const row = rowOf(id);
  const original = !!row && row.page_id === pageId;
  return syncedMarkdown(id, original ? row.text : "", original);
}

/** A page's Markdown with the content of the copies on it, for someone who may read it. */
export function expandSynced(markdown: string, userId: string, aiLocked?: Set<string>): string {
  return mapSynced(markdown, (id, inside, copy) => {
    if (!copy) return syncedMarkdown(id, inside, true);
    const row = rowOf(id);
    const open = !!row && canOpen(row, userId) && !(row.page_id && aiLocked?.has(row.page_id));
    return syncedMarkdown(id, open ? row.text : "", false);
  });
}

function insert(id: string, pageId: string, userId: string): void {
  db.prepare("INSERT INTO synced_blocks (id, page_id, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, pageId, userId, Date.now());
}

/** Make a synced block on a page, holding copies of `blockIds` from its body (their ids stay, so comments and links follow). */
export function createSynced(input: { id: string; page: PageRow; user: User; blockIds?: string[] }): SyncedInfo {
  const { id, page, user } = input;
  if (!UUID.test(id) || rowOf(id)) throw new Error("invalid synced block id");
  if (!canAccess(page, user.id)) throw new Error("page not found");
  const wanted = new Set(input.blockIds ?? []);
  const blocks = withDoc(docs.read(`page:${page.id}`), (doc) => {
    const found: Y.XmlElement[] = [];
    const walk = (node: Y.XmlFragment | Y.XmlElement) => {
      for (const child of node.toArray())
        if (child instanceof Y.XmlElement) {
          if (isBlock(child) && wanted.has(String(child.getAttribute("id")))) found.push(child.clone() as Y.XmlElement);
          else walk(child);
        }
    };
    if (wanted.size) walk(doc.getXmlFragment(FRAGMENT));
    return found;
  });
  if (wanted.size && blocks.length < wanted.size) throw new Error("those blocks are no longer on the page");
  insert(id, page.id, user.id);
  withDoc(null, (doc) => {
    if (!blocks.length) return;
    const group = new Y.XmlElement("blockGroup");
    doc.getXmlFragment(FRAGMENT).insert(0, [group]);
    group.insert(0, blocks);
    resolveSuggestions(doc.getXmlFragment(FRAGMENT), null, false); // they belong to a page, and this is on several
    saveContent(id, doc);
  });
  return syncedInfo(id, user.id);
}

function saveContent(id: string, doc: Y.Doc): void {
  const home = rowOf(id)?.page_id ?? undefined;
  db.prepare("INSERT INTO docs (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = excluded.data").run(
    syncedDocName(id),
    Y.encodeStateAsUpdate(doc),
  );
  db.prepare("UPDATE synced_blocks SET text = ? WHERE id = ?").run(docToMarkdown(doc, home), id);
}

export interface SyncedInfo {
  id: string;
  /** false: this person can't open the page the original is on. */
  access: boolean;
  /** It was deleted for good, everywhere. */
  missing?: boolean;
  homeId?: string | null;
  /** The pages showing it that this person can open, the original's first. */
  pages?: string[];
  /** How many more show it. */
  hidden?: number;
  /** Pages with a block in it: they aren't gone when one leaves the page's own body. */
  subpages?: string[];
  text?: string;
}

export function syncedInfo(id: string, userId: string): SyncedInfo {
  const row = rowOf(id);
  if (!row) return { id, access: false, missing: true };
  if (!canOpen(row, userId)) return { id, access: false };
  const all = refsOf(id).filter((p) => getPage(p)?.deleted_at === null);
  const pages = all.filter((p) => canAccess(getPage(p), userId)).sort((a, b) => Number(b === row.page_id) - Number(a === row.page_id));
  const subpages = new Set<string>();
  withDoc(docs.read(syncedDocName(id)), (doc) =>
    each(doc.getXmlFragment(FRAGMENT), (el) => {
      if (["pageLink", "database"].includes(el.nodeName) && !el.getAttribute("linkId")) subpages.add(String(el.getAttribute("pageId")));
    }),
  );
  return { id, access: true, homeId: row.page_id, pages, hidden: all.length - pages.length, subpages: [...subpages], text: row.text };
}

/** Everything a page's body holds, synced content it's home to included. */
export function withBodies<T>(pageId: string, doc: Y.Doc, run: (bodies: Y.XmlFragment[]) => T): T {
  const own = syncedOn(pageId);
  if (!own.length) return run([doc.getXmlFragment(FRAGMENT)]);
  const shown = new Set(syncedIn(doc.getXmlFragment(FRAGMENT)));
  const open = own.filter((id) => shown.has(id)).map((id) => {
    const synced = new Y.Doc();
    const state = loadDoc(syncedDocName(id));
    if (state) Y.applyUpdate(synced, state);
    return synced;
  });
  try {
    return run([doc.getXmlFragment(FRAGMENT), ...open.map((d) => d.getXmlFragment(FRAGMENT))]);
  } finally {
    open.forEach((d) => d.destroy());
  }
}

/** A page was saved: note which synced blocks it shows now. */
export function syncRefs(pageId: string, doc: Y.Doc): void {
  const now = new Set(syncedIn(doc.getXmlFragment(FRAGMENT)));
  const before = (db.prepare("SELECT synced_id FROM synced_refs WHERE page_id = ?").all(pageId) as { synced_id: string }[]).map((r) => r.synced_id);
  const added = [...now].filter((id) => !before.includes(id));
  const gone = before.filter((id) => !now.has(id));
  if (!added.length && !gone.length) return;
  for (const id of added) db.prepare("INSERT OR IGNORE INTO synced_refs (page_id, synced_id) VALUES (?, ?)").run(pageId, id);
  for (const id of gone) db.prepare("DELETE FROM synced_refs WHERE page_id = ? AND synced_id = ?").run(pageId, id);
  let moved = false;
  for (const id of [...added, ...gone]) moved = settleHome(id) || moved;
  emit(moved);
}

/** The original's block is gone from its page but others show it: one of them, as private as that page, takes it on. */
function settleHome(id: string, leaving: Set<string> = new Set()): boolean {
  const row = rowOf(id);
  const home = row?.page_id ? getPage(row.page_id) : undefined;
  if (!row || !home) return false;
  const refs = refsOf(id).filter((p) => !leaving.has(p));
  if (refs.includes(home.id)) return false;
  const next = refs
    .map((p) => getPage(p))
    .filter((p): p is PageRow => !!p && p.private_owner === home.private_owner)
    .sort((a, b) => Number(a.deleted_at !== null) - Number(b.deleted_at !== null))[0];
  if (!next) return false;
  db.prepare("UPDATE synced_blocks SET page_id = ? WHERE id = ?").run(next.id, id);
  let moved = false;
  withDoc(docs.read(syncedDocName(id)), (doc) =>
    each(doc.getXmlFragment(FRAGMENT), (el) => {
      const file = /\/api\/files\/([0-9a-f-]{36})/.exec(String(el.getAttribute("url") ?? ""))?.[1];
      if (file) db.prepare("UPDATE files SET page_id = ? WHERE id = ? AND page_id = ?").run(next.id, file, home.id);
      const child = ["pageLink", "database"].includes(el.nodeName) && !el.getAttribute("linkId") ? getPage(String(el.getAttribute("pageId") ?? "")) : undefined;
      if (child?.parent_id !== home.id || child.id === next.id) return;
      const owner = home.private_owner ?? next.created_by;
      try {
        if (owner) updatePage(child.id, owner, { parentId: next.id });
        moved = true;
      } catch {
        /* the new home sits inside that sub-page: it stays where it is */
      }
    }),
  );
  // The text counts as the new home's now.
  for (const p of [home.id, next.id]) refreshText(p);
  return moved;
}

function refreshText(pageId: string): void {
  const state = loadDoc(`page:${pageId}`);
  if (!state) return;
  withDoc(state, (doc) => db.prepare("UPDATE pages SET text = ? WHERE id = ?").run(docToMarkdown(doc, pageId), pageId));
}

/** An address got its title (linkPreviews.ts): say that wherever it's shown. */
export function refreshLinkText(url: string): void {
  const having = (table: string) => (db.prepare(`SELECT id FROM ${table} WHERE instr(text, ?) OR instr(text, ?)`).all(url, encodeHref(url)) as { id: string }[]).map((r) => r.id);
  for (const id of having("synced_blocks")) {
    const state = loadDoc(syncedDocName(id));
    if (state) withDoc(state, (doc) => void storeSynced(id, doc));
  }
  for (const id of having("pages")) refreshText(id);
}

/** A synced document was saved. Returns its home, whose text it's part of, or null when it has none. */
export function storeSynced(id: string, doc: Y.Doc): string | null {
  const row = rowOf(id);
  if (!row) return null;
  db.prepare("UPDATE synced_blocks SET text = ? WHERE id = ?").run(docToMarkdown(doc, row.page_id ?? undefined), id);
  return row.page_id;
}

// ── The page history and AI undo: a body with the synced content it shows ────
// A saved copy of a page keeps each synced block's content beside it, in a
// fragment named after its document, so putting the page back puts that back.

/** A document's blocks with the content of the synced blocks whose original is on `pageId`. `previous` stands in for what's stored. */
export function snapshot(pageId: string, state: Uint8Array, previous: Record<string, Uint8Array | undefined> = {}): Uint8Array | undefined {
  const own = syncedOn(pageId);
  const compact = compactDoc(state);
  if (!compact || !own.length) return compact;
  return withDoc(compact, (doc) => {
    addSynced(doc, (id) => (own.includes(id) ? (previous[id] ?? loadDoc(syncedDocName(id))) : null));
    return Y.encodeStateAsUpdate(doc);
  });
}

function addSynced(doc: Y.Doc, read: (id: string) => Uint8Array | null | undefined): void {
  for (const id of syncedIn(doc.getXmlFragment(FRAGMENT))) {
    const state = read(id);
    if (state) withDoc(state, (synced) => doc.getXmlFragment(syncedDocName(id)).insert(0, clones(synced.getXmlFragment(FRAGMENT))));
  }
}
const clones = (fragment: Y.XmlFragment) => fragment.toArray().map((n) => (n as Y.XmlElement | Y.XmlText).clone()) as (Y.XmlElement | Y.XmlText)[];

/** Add the content this person can open to a copy of a page's body (AI undo). */
export const captureSynced = (doc: Y.Doc, userId: string): void =>
  addSynced(doc, (id) => (canOpenSynced(id, userId) ? docs.read(syncedDocName(id)) : null));

/** The synced content kept in a saved copy, as text to compare. */
export const syncedPrint = (doc: Y.Doc): string =>
  syncedIn(doc.getXmlFragment(FRAGMENT))
    .map((id) => doc.getXmlFragment(syncedDocName(id)).toJSON())
    .join("");

/** Put the synced content of a saved copy back. */
export async function restoreSynced(saved: Y.Doc, user: User): Promise<void> {
  for (const id of syncedIn(saved.getXmlFragment(FRAGMENT))) {
    const was = saved.getXmlFragment(syncedDocName(id));
    if (!was.length || !canOpenSynced(id, user.id)) continue;
    const now = withDoc(docs.read(syncedDocName(id)), (doc) => doc.getXmlFragment(FRAGMENT).toJSON());
    if (now === was.toJSON()) continue;
    await docs.edit(syncedDocName(id), user, (fragment) => {
      fragment.delete(0, fragment.length);
      fragment.insert(0, clones(was));
    });
  }
}

// ── Markdown from agents ─────────────────────────────────────────────────────

/**
 * Markdown about to become a page's body: a new <synced-block> gets its
 * document, and what changed inside one that's there already is written to it.
 * What comes back holds only each one's id.
 */
export async function linkSynced(markdown: string, pageId: string, user: User, aiLocked?: Set<string>): Promise<string> {
  const edits: { id: string; inside: string }[] = [];
  const out = mapSynced(markdown, (given, inside, copy) => {
    // One inside another would be a loop waiting to happen: it's just its content.
    const content = mapSynced(inside, (_id, nested) => nested);
    const row = given ? rowOf(given) : undefined;
    if (!row) {
      if (!content) return "";
      const id = randomUUID();
      insert(id, pageId, user.id);
      withDoc(null, (doc) => {
        replaceWithMarkdown(doc.getXmlFragment(FRAGMENT), content);
        saveContent(id, doc);
      });
      return syncedMarkdown(id, "", true);
    }
    const open = canOpen(row, user.id) && !(row.page_id && aiLocked?.has(row.page_id));
    // An empty tag means "this one goes here", not "empty it".
    if (open && content && content !== row.text.trim()) edits.push({ id: row.id, inside: content });
    return syncedMarkdown(row.id, "", !copy);
  });
  for (const { id, inside } of edits)
    await docs.edit(syncedDocName(id), user, (fragment) => void replaceWithMarkdown(fragment, inside));
  return out;
}

// ── Unsync ───────────────────────────────────────────────────────────────────

/** Copies of the files in a synced block for a page that's getting its content as its own: old id → new. */
export function copySyncedFiles(id: string, pageId: string, userId: string): Record<string, string> {
  const row = rowOf(id);
  if (!row?.page_id || !canOpen(row, userId) || !canAccess(getPage(pageId), userId)) throw new Error("synced block not found");
  const out: Record<string, string> = {};
  if (row.page_id === pageId) return out;
  withDoc(docs.read(syncedDocName(id)), (doc) =>
    each(doc.getXmlFragment(FRAGMENT), (el) => {
      const file = /\/api\/files\/([0-9a-f-]{36})/.exec(String(el.getAttribute("url") ?? ""))?.[1];
      if (!file || out[file]) return;
      const next = randomUUID();
      if (copyFile(file, next, row.page_id!, pageId)) out[file] = next;
    }),
  );
  return out;
}

/** "Unsync all": every page showing it gets the content as blocks of its own. Returns those pages. */
export async function unsyncAll(id: string, user: User): Promise<string[]> {
  const row = rowOf(id);
  if (!row || !canOpen(row, user.id)) throw new Error("synced block not found");
  const pages = refsOf(id);
  await withDocAsync(docs.read(syncedDocName(id)), async (doc) => {
    // The original last: its page keeps the blocks' ids, and what the others copy from stays until they have it.
    for (const pageId of pages.sort((a, b) => Number(a === row.page_id) - Number(b === row.page_id))) {
      const files = pageId === row.page_id ? {} : copySyncedFiles(id, pageId, row.private_owner ?? user.id);
      let keepIds = pageId === row.page_id;
      await docs.edit(`page:${pageId}`, user, (fragment) => {
        const found: Y.XmlElement[] = [];
        each(fragment, (el) => {
          const own = el.nodeName === "blockContainer" ? el.get(0) : undefined;
          if (own instanceof Y.XmlElement && own.nodeName === "syncedBlock" && own.getAttribute("syncedId") === id) found.push(el);
        });
        for (const container of found) {
          const group = doc.getXmlFragment(FRAGMENT).toArray()[0];
          const blocks = group instanceof Y.XmlElement ? group.toArray().map((b) => (b as Y.XmlElement).clone() as Y.XmlElement) : [];
          const parent = container.parent as Y.XmlElement;
          const at = parent.toArray().indexOf(container);
          parent.insert(at + 1, blocks);
          for (const b of blocks)
            for (const el of [b, ...inner(b)]) {
              if (!keepIds && isBlock(el)) el.setAttribute("id", randomUUID());
              const file = /^\/api\/files\/([0-9a-f-]{36})/.exec(String(el.getAttribute("url") ?? ""))?.[1];
              if (file && files[file]) el.setAttribute("url", `/api/files/${files[file]}`);
            }
          if (blocks.length) parent.delete(at, 1);
          keepIds = false;
        }
      });
    }
  });
  return pages;
}
function inner(el: Y.XmlElement): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  each(el, (c) => out.push(c));
  return out;
}
async function withDocAsync(state: Uint8Array | null, run: (doc: Y.Doc) => Promise<void>): Promise<void> {
  const doc = new Y.Doc();
  try {
    if (state) Y.applyUpdate(doc, state);
    await run(doc);
  } finally {
    doc.destroy();
  }
}

/** Pages are about to go for good: they take the content only when no other page shows it. */
export function releaseSynced(ids: string[]): void {
  const leaving = new Set(ids);
  for (const pageId of ids)
    for (const id of syncedOn(pageId)) {
      settleHome(id, leaving);
      if (rowOf(id)?.page_id !== pageId) continue;
      if (refsOf(id).some((p) => !leaving.has(p)))
        db.prepare("UPDATE synced_blocks SET page_id = NULL, private_owner = ? WHERE id = ?").run(getPage(pageId)?.private_owner ?? null, id);
      else {
        db.prepare("DELETE FROM synced_blocks WHERE id = ?").run(id);
        db.prepare("DELETE FROM docs WHERE name = ?").run(syncedDocName(id));
      }
    }
}

// ── Sub-pages placed in synced content ───────────────────────────────────────

const PAGE_BLOCKS = ["pageLink", "database"];

/** Whether a page's body has a block for `childId`, synced content of its own included. */
export const bodyHasPage = (pageId: string, doc: Y.Doc, childId: string): boolean =>
  withBodies(pageId, doc, (bodies) => bodies.some((b) => hasPageBlock(b, childId, PAGE_BLOCKS)));

/** Take a page's blocks out of the synced content whose original is on `pageId`. */
export async function unplaceSynced(pageId: string, childId: string, userId: string): Promise<void> {
  const here = withDoc(docs.read(docName(pageId)), (doc) => syncedIn(doc.getXmlFragment(FRAGMENT)));
  for (const id of syncedOn(pageId)) {
    // Its own block was just removed, and its sub-pages with it: left as it is, ⌘Z brings back all of it.
    if (!here.includes(id) && refsOf(id).every((p) => p === pageId)) continue;
    const has = withDoc(docs.read(syncedDocName(id)), (doc) => hasPageBlock(doc.getXmlFragment(FRAGMENT), childId, PAGE_BLOCKS));
    if (has) await docs.edit(syncedDocName(id), { id: userId } as User, (fragment) => void removePageBlocks(fragment, childId, PAGE_BLOCKS));
  }
}
