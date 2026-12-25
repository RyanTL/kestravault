import { randomUUID } from "node:crypto";
import { resolveSuggestions } from "../shared/suggestions.ts";
import * as Y from "yjs";
import { copyDashboards, copyDatabaseSchema, copyRowData, copyRowValues, insertView, isDatabase, listViews, transaction } from "./databases.ts";
import { db } from "./db.ts";
import { copyFile } from "./files.ts";
import { FRAGMENT, canAccess, createPage, docName, getPage, loadDoc, type PageRow } from "./pages.ts";
import { mapSynced } from "./markdown.ts";
import { syncedAsMarkdown } from "./synced.ts";
import { copyAutomations } from "./automations.ts";
import { copyTemplates, templateDocName } from "./templates.ts";

// ── Duplicate ────────────────────────────────────────────────────────────────
// a copy is complete: a page brings its sub-pages, a database its
// rows (with their values, bodies and sub-items) and templates. Whatever points
// at something that was copied points at the copy; everything else (a relation
// to another database, a link to another page) stays as it was. What's in Trash
// or archived isn't copied.

type ReadDoc = (name: string) => Uint8Array | null;

/** Old id → new id, for pages, properties and files alike. */
type Ids = Map<string, string>;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const FILE = /\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g;

const swap = (text: string, ids: Ids): string => text.replace(UUID, (id) => ids.get(id) ?? id);

/**
 * Copy a page with everything in it, next to the original. `read` gives a page's
 * document as it's open now; `empty` leaves out a database's rows.
 */
export function duplicateWithContents(id: string, userId: string, read: ReadDoc = loadDoc, opts: { empty?: boolean } = {}): PageRow {
  const page = getPage(id);
  if (!canAccess(page, userId)) throw new Error("not found");
  return transaction(() => {
    const copy = copyTree(page, userId, read, { title: page.title ? `${page.title} (copy)` : "Untitled (copy)", empty: opts.empty && isDatabase(id) });
    // A copied row keeps its values, and its sub-items are copied with it.
    copyRowData(id, copy.id, userId, (child) => copyTree(child, userId, read));
    return getPage(copy.id)!;
  });
}

function copyTree(root: PageRow, userId: string, read: ReadDoc, opts: { title?: string; empty?: boolean } = {}): PageRow {
  const pages = [root];
  const children = db.prepare(
    `SELECT id FROM pages WHERE parent_id = ? AND deleted_at IS NULL ${root.archived_at === null ? "AND archived_at IS NULL " : ""}ORDER BY position, rowid`,
  );
  for (let i = 0; i < pages.length && !opts.empty; i++)
    for (const { id } of children.all(pages[i]!.id) as { id: string }[]) pages.push(getPage(id)!);

  const ids: Ids = new Map(pages.map((p) => [p.id, randomUUID() as string]));
  for (const p of pages) {
    const id = ids.get(p.id)!;
    const isRoot = p === root;
    createPage({
      id,
      userId,
      parentId: isRoot ? p.parent_id : ids.get(p.parent_id!)!,
      title: isRoot ? (opts.title ?? p.title) : p.title,
      icon: p.icon,
      private: p.private_owner !== null,
      activity: isRoot && opts.title !== undefined ? undefined : false,
    });
    db.prepare("UPDATE pages SET position = ?, ai_locked = ?, is_skill = ?, font = ?, small_text = ?, full_width = ? WHERE id = ?").run(p.position + (isRoot ? 0.5 : 0), p.ai_locked, p.is_skill, p.font, p.small_text, p.full_width, id);
  }

  const databases = pages.filter((p) => isDatabase(p.id));
  // Every column gets its new id first: a rollup can read a column of another database copied along.
  for (const p of databases)
    for (const prop of db.prepare("SELECT id FROM db_properties WHERE database_id = ?").all(p.id) as { id: string }[])
      ids.set(prop.id, randomUUID());
  for (const p of databases) copyDatabaseSchema(p.id, ids.get(p.id)!, ids);
  for (const p of databases) copyDashboards(ids.get(p.id)!, ids);
  for (const p of databases) copyRowValues(p.id, ids, userId);
  for (const p of databases) copyAutomations(p.id, ids.get(p.id)!, userId, ids, (text) => swap(text, ids));

  // Pictures and files belong to a page and go when it does, so the copy gets its own.
  const files = (text: string) => {
    for (const [, file] of text.matchAll(FILE)) {
      if (ids.has(file!)) continue;
      const owner = (db.prepare("SELECT page_id FROM files WHERE id = ?").get(file!) as { page_id: string } | undefined)?.page_id;
      const to = owner && ids.get(owner);
      if (!to) continue;
      const next = randomUUID();
      if (copyFile(file!, next, owner, to)) ids.set(file!, next);
    }
  };
  const copyBody = (from: string, to: string) => {
    const state = read(from);
    if (!state) return;
    files(Buffer.from(state).toString("latin1"));
    db.prepare("INSERT INTO docs (name, data) VALUES (?, ?)").run(to, swapDoc(state, ids));
  };
  const parts = db.prepare("SELECT text, pending_md, cover, description, title_md FROM pages WHERE id = ?");
  const write = db.prepare("UPDATE pages SET text = ?, pending_md = ?, cover = ?, description = ?, title_md = ? WHERE id = ?");
  const mentions = db.prepare("SELECT kind, target_id, block_id FROM page_mentions WHERE source_id = ?");
  const mention = db.prepare("INSERT OR IGNORE INTO page_mentions (source_id, kind, target_id, block_id) VALUES (?, ?, ?, ?)");
  for (const p of pages) {
    const id = ids.get(p.id)!;
    copyBody(docName(p.id), docName(id));
    const row = parts.get(p.id) as Record<"text" | "pending_md" | "cover" | "description" | "title_md", string | null>;
    files(`${row.pending_md ?? ""} ${row.cover ?? ""}`);
    const next = (text: string | null) => (text === null ? null : swap(text, ids));
    // The root's own title changed, so a title with mentions in it would no longer match.
    const titleMd = p === root && opts.title !== undefined ? null : next(row.title_md);
    // A synced block's original stays where it is: here it's one more copy.
    const synced = db.prepare("SELECT synced_id FROM synced_refs WHERE page_id = ?").all(p.id) as { synced_id: string }[];
    for (const { synced_id } of synced) db.prepare("INSERT OR IGNORE INTO synced_refs (page_id, synced_id) VALUES (?, ?)").run(id, synced_id);
    const text = mapSynced(next(row.text) ?? "", (sid) => syncedAsMarkdown(sid, id));
    write.run(text, next(row.pending_md), next(row.cover), next(row.description), titleMd, id);
    // Backlinks, but nobody is told again that they were mentioned.
    for (const m of mentions.all(p.id) as { kind: string; target_id: string; block_id: string }[])
      if (m.block_id !== "title" || titleMd !== null) mention.run(id, m.kind, ids.get(m.target_id) ?? m.target_id, m.block_id);
  }
  for (const p of databases)
    for (const [from, to] of copyTemplates(p.id, ids.get(p.id)!, (text) => swap(text, ids))) copyBody(templateDocName(from), templateDocName(to));
  return getPage(ids.get(root.id)!)!;
}

/**
 * A page body where every id that was copied is the copy's. Its linked views
 * get views of their own, so changing one page's filters leaves the other's.
 */
export function swapDoc(state: Uint8Array, ids: Ids): Uint8Array {
  const raw = Buffer.from(state).toString("latin1");
  if (!raw.includes("linkId") && !raw.includes("suggest") && ![...raw.matchAll(UUID)].some(([id]) => ids.has(id))) return state;
  const doc = new Y.Doc();
  const links: Ids = new Map();
  const visit = (el: Y.XmlElement) => {
    const linkId = el.nodeName === "database" ? String(el.getAttribute("linkId") ?? "") : "";
    const source = String(el.getAttribute("pageId") ?? "");
    for (const [key, value] of Object.entries(el.getAttributes() as Record<string, unknown>)) {
      // Block ids stay: comments and links to a block name them.
      if (typeof value !== "string" || (key === "id" && el.nodeName !== "mention")) continue;
      const next = swap(value, ids);
      if (next !== value) el.setAttribute(key, next);
    }
    if (!linkId || !isDatabase(source)) return;
    let next = links.get(linkId);
    if (!next) {
      links.set(linkId, (next = randomUUID()));
      const target = ids.get(source) ?? source;
      for (const v of listViews(source, linkId))
        insertView(target, { name: v.name, type: v.type, config: JSON.parse(swap(JSON.stringify(v.config), ids)), linkId: next }, ids);
    }
    el.setAttribute("linkId", next);
  };
  const words = (text: Y.XmlText) => {
    let at = 0;
    for (const op of text.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
      const length = typeof op.insert === "string" ? op.insert.length : 1;
      for (const [mark, value] of Object.entries(op.attributes ?? {})) {
        const json = JSON.stringify(value);
        const next = json && swap(json, ids);
        if (next !== json) text.format(at, length, { [mark]: JSON.parse(next!) });
      }
      at += length;
    }
  };
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) words(child);
      else if (child instanceof Y.XmlElement) {
        visit(child);
        walk(child);
      }
    }
  };
  try {
    Y.applyUpdate(doc, state);
    doc.transact(() => {
      resolveSuggestions(doc.getXmlFragment(FRAGMENT), null, false); // they're about the original
      walk(doc.getXmlFragment(FRAGMENT));
    });
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}
