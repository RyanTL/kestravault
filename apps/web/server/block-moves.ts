import { isPane } from "../shared/markdown.ts";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import type { User } from "./auth.ts";
import { moveComments } from "./comments.ts";
import { db } from "./db.ts";
import { copyFile, fileIdFrom } from "./files.ts";
import { appendContainers, containerIn, isBlock, removeContainers, withoutTags } from "./markdown.ts";
import { FRAGMENT, assertUnlocked, canAccess, descendants, docToMarkdown, getPage, isDatabasePage, materializePending, updatePage, type PageRow } from "./pages.ts";

// ── Moving blocks to another page (the block menu's "Move to") ───────────────
// The blocks keep their ids, so comments and links to them can follow. What
// they hold moves too: a sub-page's block takes the page along, and images and
// files get a copy on the new page, since a file is readable by whoever can
// open the page it belongs to and goes when that page is deleted for good.
// (The old page keeps its files: its history can still bring the blocks back.)

/** Edits a page's body, or a synced block's when given "synced:<id>". */
type EditDoc = (body: string, user: User, edit: (fragment: Y.XmlFragment) => void) => Promise<void>;

/** Where blocks sat, or should go: below a block, above one, or nested in one. */
export interface BlockPlace {
  after?: string;
  before?: string;
  under?: string;
}

export interface MovedBlocks {
  /** Where the blocks were, to move them back. */
  from: BlockPlace;
  /** Sub-pages that moved with them. */
  pages: string[];
}

export const MAX_MOVED_BLOCKS = 500;

/**
 * Move blocks (with everything nested in them) from one page's body to another:
 * to the end, or to `place`. With `copy` they stay in the first page as well,
 * for a caller about to take them out itself ("Turn into page"). `from` and `to`
 * name a synced block's body instead of the page's, when that's where they are or go.
 */
export async function moveBlocks(
  source: PageRow,
  target: PageRow,
  blockIds: string[],
  user: User,
  editDoc: EditDoc,
  opts: { place?: BlockPlace; copy?: boolean; from?: string; to?: string } = {},
): Promise<MovedBlocks> {
  const [sourceBody, targetBody] = [opts.from ?? source.id, opts.to ?? target.id];
  if (sourceBody === targetBody) throw new Error("the blocks are already on that page");
  if (!canAccess(source, user.id) || !canAccess(target, user.id)) throw new Error("page not found");
  if (source.deleted_at !== null || target.deleted_at !== null) throw new Error("that page is in Trash");
  if (isDatabasePage(source.id) || isDatabasePage(target.id)) throw new Error("blocks can't be moved into a database");
  if (!opts.copy) assertUnlocked(source);
  assertUnlocked(target);
  const wanted = new Set(blockIds);
  await materializePending(user.id, [source.id, target.id], (id, edit) => editDoc(id, user, edit));

  // Read them first: they're added to the new page before they leave the old one.
  let copies: Y.XmlElement[] = [];
  let from: BlockPlace = {};
  const ids = new Set<string>();
  const subpages = new Set<string>();
  const files = new Map<string, string>();
  await editDoc(sourceBody, user, (fragment) => {
    const found = topContainers(fragment, wanted);
    if (!found.length) return;
    from = placeOf(found);
    for (const container of found)
      eachContainer(container, (id, content) => {
        ids.add(id);
        const pageId = String(content?.getAttribute("pageId") ?? "");
        const ownsPage = content?.nodeName === "pageLink" || (content?.nodeName === "database" && !content.getAttribute("linkId"));
        if (ownsPage && getPage(pageId)?.parent_id === source.id) subpages.add(pageId);
        const file = fileIdFrom(String(content?.getAttribute("url") ?? ""));
        if (file) files.set(file, files.get(file) ?? randomUUID());
      });
    copies = found.map((c) => c.clone() as Y.XmlElement);
  });
  if (!copies.length) throw new Error("those blocks are no longer on the page");
  for (const id of subpages) if (descendants(id).includes(target.id)) throw new Error("a page can't be moved inside itself");

  const samePage = source.id === target.id;
  if (samePage) subpages.clear();
  for (const [old, id] of files) if (samePage || !copyFile(old, id, source.id, target.id)) files.delete(old);
  // `place` may name a block that's gone by now: then they go to the end.
  await editDoc(targetBody, user, (fragment) => {
    appendContainers(fragment, copies, opts.place);
    if (!files.size) return;
    for (const container of topContainers(fragment, wanted))
      eachContainer(container, (_id, content) => {
        const url = String(content?.getAttribute("url") ?? "");
        const next = files.get(fileIdFrom(url) ?? "");
        if (next) content!.setAttribute("url", `/api/files/${next}`);
      });
  });
  for (const id of subpages) updatePage(id, user.id, { parentId: target.id });
  moveComments(source.id, target.id, ids);
  if (!opts.copy) await editDoc(sourceBody, user, (fragment) => removeContainers(fragment, topContainers(fragment, wanted)));
  return { from, pages: [...subpages] };
}

/** The wanted blocks in page order, leaving out those nested in another wanted one. */
function topContainers(node: Y.XmlFragment | Y.XmlElement, wanted: Set<string>, out: Y.XmlElement[] = []): Y.XmlElement[] {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (isBlock(child) && wanted.has(String(child.getAttribute("id")))) out.push(child);
    else topContainers(child, wanted, out);
  }
  return out;
}

/** Each block in here, itself included: its id and its content element. */
function eachContainer(el: Y.XmlElement, visit: (id: string, content: Y.XmlElement | undefined) => void): void {
  if (el.nodeName === "blockContainer") {
    const content = el.toArray().find((c): c is Y.XmlElement => c instanceof Y.XmlElement && c.nodeName !== "blockGroup");
    visit(String(el.getAttribute("id")), content);
  }
  for (const child of el.toArray()) if (child instanceof Y.XmlElement) eachContainer(child, visit);
}

function placeOf(found: Y.XmlElement[]): BlockPlace {
  const group = found[0]!.parent as Y.XmlElement;
  const siblings = group.toArray() as Y.XmlElement[];
  const id = (el: Y.XmlElement | undefined) => (el ? String(el.getAttribute("id")) : undefined);
  const after = id(siblings[siblings.indexOf(found[0]!) - 1]);
  if (after) return { after };
  const last = found.filter((f) => f.parent === group).at(-1)!;
  const before = id(siblings[siblings.indexOf(last) + 1]);
  if (before) return { before };
  if (isPane(group.nodeName)) return { under: id(group) };
  const parent = group.parent;
  return parent instanceof Y.XmlElement && parent.nodeName === "blockContainer" ? { under: id(parent) } : {};
}

// ── When a block was last edited (the block menu's footer) ───────────────────
// Kestra keeps a history per page, not per block. The page's history does say
// which run of edits brought in a line, though, so the newest run that added
// the block's text as it reads now is the one that last edited it. When that
// can't be told (the text isn't saved yet, appears twice on the page, or is
// older than the history), there's no answer rather than a guess.

export interface BlockEdit {
  userId: string | null;
  via: string | null;
  at: number;
}

export function blockLastEdit(pageId: string, doc: Y.Doc, blockId: string): BlockEdit | null {
  const container = containerIn(doc.getXmlFragment(FRAGMENT), blockId);
  if (!container) return null;
  const alone = new Y.Doc();
  let lines: string[];
  try {
    const block = container.clone() as Y.XmlElement;
    const group = new Y.XmlElement("blockGroup");
    alone.getXmlFragment(FRAGMENT).insert(0, [group]);
    group.insert(0, [block]);
    // Nested blocks have their own answer.
    block.toArray().forEach((c, i) => c instanceof Y.XmlElement && c.nodeName === "blockGroup" && block.delete(i, 1));
    lines = linesOf(docToMarkdown(alone, pageId)).filter((l) => /[\p{L}\p{N}]/u.test(l));
  } finally {
    alone.destroy();
  }
  if (!lines.length) return null;
  const now = linesOf((db.prepare("SELECT text FROM pages WHERE id = ?").get(pageId) as { text: string } | undefined)?.text ?? "");
  if (lines.some((l) => now.filter((n) => n === l).length !== 1)) return null;
  const runs = db
    .prepare(
      `SELECT user_id, via, updated_at, before_text, after_text FROM page_activity
       WHERE page_id = ? AND kind IN ('created', 'edited') AND after_text IS NOT NULL
       ORDER BY updated_at DESC, rowid DESC LIMIT 200`,
    )
    .iterate(pageId) as Iterable<{ user_id: string | null; via: string | null; updated_at: number; before_text: string | null; after_text: string }>;
  for (const r of runs) {
    const before = new Set(linesOf(r.before_text ?? ""));
    const after = new Set(linesOf(r.after_text));
    if (lines.some((l) => after.has(l) && !before.has(l))) return { userId: r.user_id, via: r.via, at: r.updated_at };
  }
  return null;
}

/** A page text's lines, where indentation and a list's numbering don't count. */
const linesOf = (text: string): string[] =>
  withoutTags(text)
    .split("\n")
    .map((l) => l.trim().replace(/^\d+\. /, "1. ").replace(/\\$/, ""))
    .filter(Boolean);
