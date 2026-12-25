import * as Y from "yjs";
import type { User } from "./auth.ts";
import { asRestore, isDataKind, laterActivity, parseData, restoreAction, type getActivity } from "./activity.ts";
import { restoreComments } from "./comments.ts";
import { restoreDataChange } from "./databases.ts";
import type { McpContext } from "./mcp.ts";
import { FRAGMENT, getPage, placeMovedPage, restorePage, trashPage, updatePage } from "./pages.ts";
import { restoreSynced } from "./synced.ts";

// ── Restore ──────────────────────────────────────────────────────────────────
// Putting things back: an entry of a page's history (the app's All updates,
// and restore_page_version for agents), and a page from Trash.

type Deps = Pick<McpContext, "broadcast" | "editDoc">;

/**
 * Take back one history entry: an edit puts the page's text (and title) back
 * as they were before it; a new page goes to Trash, a trashed one comes back.
 * Undoing an edit also takes back what came after it on that page, so that
 * answers with how many changes that is until `force`. The restore is itself
 * an edit in the history, so it can be taken back the same way.
 */
export function restoreEntry(
  row: NonNullable<ReturnType<typeof getActivity>>,
  user: User,
  deps: Deps,
  force = false,
): Promise<{ later: number } | { ok: true }> {
  return asRestore(async (): Promise<{ later: number } | { ok: true }> => {
    const page = getPage(row.page_id)!;
    const action = restoreAction(row, page.deleted_at !== null);
    if (!action) throw new Error("This change can't be restored.");
    if (action === "trash") trashPage(page.id, user.id);
    else if (action === "untrash") await restoreFromTrash(page.id, user, deps);
    else {
      const later = laterActivity(row);
      if (later && !force) return { later };
      if (isDataKind(row.kind)) {
        const changes = parseData(row.data);
        try {
          if (row.kind === "comment") restoreComments(page.id, changes, user.id);
          else restoreDataChange(row.kind, page.id, changes, user.id);
        } catch (err) {
          throw new Error(`Couldn't restore it: ${(err as Error).message}.`, { cause: err });
        }
        const databaseId = row.kind === "values" ? page.parent_id : page.id;
        if (databaseId) deps.broadcast({ type: "database", pageId: databaseId });
      } else {
        if (row.before_doc) {
          const source = new Y.Doc();
          Y.applyUpdate(source, new Uint8Array(row.before_doc));
          const blocks = source
            .getXmlFragment(FRAGMENT)
            .toArray()
            .map((n) => (n as Y.XmlElement | Y.XmlText).clone()) as (Y.XmlElement | Y.XmlText)[];
          await deps.editDoc(page.id, user, (fragment) => {
            fragment.delete(0, fragment.length);
            fragment.insert(0, blocks);
          });
          await restoreSynced(source, user);
          source.destroy();
        }
        if (row.before_title !== null && row.before_title !== row.after_title)
          updatePage(page.id, user.id, { title: row.before_title });
      }
    }
    deps.broadcast({ type: "pages" });
    return { ok: true };
  });
}

/** Bring a page back from Trash, with its sub-pages and its block at the end of the page it's in (unless `placed`: the client put that back itself). */
export async function restoreFromTrash(id: string, user: User, deps: Deps, placed = false): Promise<void> {
  restorePage(id, user.id);
  deps.broadcast({ type: "pages" });
  const parent = getPage(id)?.parent_id;
  if (parent) deps.broadcast({ type: "database", pageId: parent });
  if (!placed)
    await placeMovedPage(id, null, user.id, (pageId, edit) => deps.editDoc(pageId, user, edit)).catch((err) =>
      console.warn("placing a restored page failed", err),
    );
}
