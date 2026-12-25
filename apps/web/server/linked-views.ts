import * as Y from "yjs";
import { FRAGMENT, docName, loadDoc } from "./pages.ts";
import { appendBlock } from "./markdown.ts";

// ── Linked views of databases ────────────────────────────────────────────────
// "Linked view of database": a `database` block in any page whose
// pageId is a database that lives elsewhere and whose linkId names views of
// its own (db_views.link_id). The rows, properties and permissions are the
// source database's; only the views (filters, sorts, layout) belong to the
// block. One that has no views yet starts from the database's first one.

export interface LinkedBlock {
  databaseId: string;
  linkId: string;
}

/** The linked views in a page body, in reading order. */
export function linkedBlocks(fragment: Y.XmlFragment): LinkedBlock[] {
  const out: LinkedBlock[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "database") {
        const databaseId = String(child.getAttribute("pageId") ?? "");
        const linkId = String(child.getAttribute("linkId") ?? "");
        if (databaseId && linkId) out.push({ databaseId, linkId });
      } else walk(child);
    }
  };
  walk(fragment);
  return out;
}

/** The linked views on a page, read from its stored document. */
export function pageLinkedBlocks(pageId: string): LinkedBlock[] {
  const state = loadDoc(docName(pageId));
  if (!state) return [];
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return linkedBlocks(doc.getXmlFragment(FRAGMENT));
  } finally {
    doc.destroy();
  }
}

/** Add a linked view block for `linkId` at the end of a page body. */
export function appendLinkedView(fragment: Y.XmlFragment, databaseId: string, linkId: string): void {
  appendBlock(fragment, "database", { pageId: databaseId, linkId });
}
