import { getDirectory } from "../directory";
import { shownElsewhere, syncedInfo } from "../synced";
import type { Editor } from "./schema";

// In a sub-page *is* its block: delete the block and the page goes to
// Trash; undo (or paste the block back) and it returns. Here the page record
// lives in the sidebar tree and its block is a handle on it, so the editor
// keeps the two together:
//
//   • A sub-page's block (a page block, or an inline database) that you remove
//     from its parent and that is still gone a moment later moves the page to
//     Trash ("Moved to Trash · Undo"). The moment lets a drag or a cut and
//     paste inside the page put it back first.
//   • A block for a page this tab trashed that way coming back (⌘Z, or a
//     paste) restores the page, and a paste into another page moves it there.
//
// Only your own edits count: a collaborator's arrive with their own editor's
// decision already made, and the server's (a page moved or trashed from the
// sidebar) take the block out themselves.

const GRACE_MS = 800;

let ownEdit = false;
/** Accepting a suggested edit changes the shared document itself, which looks like someone else's edit. It's yours. */
export function asOwnEdit<T>(run: () => T): T {
  ownEdit = true;
  try {
    return run();
  } finally {
    ownEdit = false;
  }
}

/**
 * Pages trashed because their block was removed: id → the page whose body held
 * it. Kept in localStorage, not memory: on iOS each page is its own web view,
 * so a block cut in one page is pasted in another. Entries last an hour.
 */
const trashedByBlock = {
  KEY: "kv-trashed-by-block",
  TTL: 60 * 60 * 1000,
  read(): Record<string, { from: string; at: number }> {
    try {
      const all = JSON.parse(localStorage.getItem(this.KEY) ?? "{}") as Record<string, { from: string; at: number }>;
      return Object.fromEntries(Object.entries(all).filter(([, v]) => Date.now() - v.at < this.TTL));
    } catch {
      return {};
    }
  },
  write(all: Record<string, { from: string; at: number }>) {
    try {
      localStorage.setItem(this.KEY, JSON.stringify(all));
    } catch {
      storageWorks = false; // no storage: this web view's own undo still works, through memory
    }
  },
  get(id: string): string | undefined {
    return storageWorks ? this.read()[id]?.from : memory.get(id);
  },
  set(id: string, from: string) {
    memory.set(id, from);
    this.write({ ...this.read(), [id]: { from, at: Date.now() } });
  },
  delete(id: string) {
    memory.delete(id);
    const all = this.read();
    delete all[id];
    this.write(all);
  },
};
const memory = new Map<string, string>();
let storageWorks = true;
/** The Trash request still on its way for a page, so a quick undo restores after it. */
const trashing = new Map<string, Promise<unknown>>();

/** The page bodies (and synced blocks) open in this tab, each with the pages it has a block for. */
const open = new Set<{ pageId: string; pages: () => Set<string> }>();

type AnyBlock = { type: string; props: Record<string, unknown>; children: AnyBlock[] };

/**
 * Pages with a block of their own in the document (a linked view of a database
 * isn't one), or in a synced block on it whose original is here.
 */
function blockPages(blocks: AnyBlock[], pageId: string, out = new Set<string>()): Set<string> {
  for (const b of blocks) {
    const id = b.props.pageId;
    if ((b.type === "pageLink" || (b.type === "database" && !b.props.linkId)) && typeof id === "string" && id) out.add(id);
    const synced = b.type === "syncedBlock" ? syncedInfo(String(b.props.syncedId)) : undefined;
    if (synced?.homeId === pageId) for (const inside of synced.subpages ?? []) out.add(inside);
    blockPages(b.children, pageId, out);
  }
  return out;
}

const syncedIds = (blocks: AnyBlock[]): string[] =>
  blocks.flatMap((b) => [...(b.type === "syncedBlock" ? [String(b.props.syncedId)] : []), ...syncedIds(b.children)]);

export function watchSubpageBlocks(editor: Editor, pageId: string): () => void {
  let present = blockPages(editor.document as AnyBlock[], pageId);
  const leaving = new Map<string, string[]>(); // page id → the synced blocks that went with it
  const me = { pageId, pages: () => present };
  open.add(me);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const trashLeft = () => {
    timer = undefined;
    const { ws } = getDirectory();
    const ids = [...leaving].flatMap(([id, synced]) => {
      if (present.has(id)) return [];
      // Dragged between a synced block and the page around it, or to another page open here.
      const now = [...open].find((o) => o !== me && o.pages().has(id));
      if (now && now.pageId !== pageId)
        void ws?.updatePage(id, { parentId: now.pageId }, { placed: true }).catch((err) => console.warn("moving a sub-page failed", err));
      // The synced block it's in still shows on another page, which takes it on.
      return now || synced.some((s) => shownElsewhere(syncedInfo(s), pageId)) ? [] : [id];
    });
    leaving.clear();
    if (!ids.length || !ws) return;
    for (const id of ids) trashedByBlock.set(id, pageId);
    const done = ws.trashPages(ids).catch((err) => {
      for (const id of ids) trashedByBlock.delete(id);
      console.warn("moving a removed sub-page to Trash failed", err);
    });
    for (const id of ids) trashing.set(id, done);
    void done.finally(() => ids.forEach((id) => trashing.get(id) === done && trashing.delete(id)));
  };

  const cameBack = async (id: string) => {
    const from = trashedByBlock.get(id);
    const { ws } = getDirectory();
    if (from === undefined || !ws) return;
    trashedByBlock.delete(id);
    await trashing.get(id);
    await ws.restorePages([id], { placed: true });
    if (from !== pageId) await ws.updatePage(id, { parentId: pageId }, { placed: true });
  };

  let around = syncedIds(editor.document as AnyBlock[]);
  const unsubscribe = editor.onChange((_editor, { getChanges }) => {
    const before = present;
    const syncedBefore = around;
    around = syncedIds(editor.document as AnyBlock[]);
    present = blockPages(editor.document as AnyBlock[], pageId);
    if (!ownEdit && !getChanges().some((c) => c.source.type !== "yjs-remote")) return;
    const { pages } = getDirectory();
    for (const id of before) {
      if (present.has(id)) continue;
      const page = pages.get(id);
      // A link to a page that lives elsewhere ("Link to page") is just a link.
      if (!page || page.parentId !== pageId || page.deletedAt) continue;
      leaving.set(id, syncedBefore.filter((s) => syncedInfo(s)?.subpages?.includes(id)));
      clearTimeout(timer);
      timer = setTimeout(trashLeft, GRACE_MS);
    }
    for (const id of present) {
      if (before.has(id)) continue;
      if (leaving.delete(id)) continue; // moved inside the page
      void cameBack(id).catch((err) => console.warn("bringing back a sub-page failed", err));
    }
  });
  // A removal still waiting when the page closes goes to Trash all the same.
  return () => {
    open.delete(me);
    unsubscribe();
  };
}
