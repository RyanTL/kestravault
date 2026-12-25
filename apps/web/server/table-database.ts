import * as Y from "yjs";
import type { User } from "./auth.ts";
import { createTableDatabase } from "./import.ts";
import { linkTitle } from "./linkPreviews.ts";
import { materializePending, type PageRow } from "./pages.ts";
import { stylesFromAttributes } from "./markdown.ts";
import { tableToDatabase } from "../shared/tableToDatabase.ts";

// ── Turn a simple table into a database ──────────────────────────────────────
// "Turn into database": a table block in a page body becomes an
// inline database in the same place, its header row the columns (typed from
// their cells, shared/tableToDatabase.ts) and each other row a row page. The
// editor's block menu (by block id) and the convert_table_to_database MCP tool
// (by position) both come here, and the edit goes through the live document so
// open editors see the table turn into the database at once.

type EditDoc = (pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) => Promise<void>;

/** Every table in a body, in reading order, with the block that holds it. */
function tables(node: Y.XmlFragment | Y.XmlElement): { container: Y.XmlElement; table: Y.XmlElement }[] {
  const out: { container: Y.XmlElement; table: Y.XmlElement }[] = [];
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    const content = child.nodeName === "blockContainer" ? child.get(0) : null;
    if (content instanceof Y.XmlElement && content.nodeName === "table") out.push({ container: child, table: content });
    out.push(...tables(child));
  }
  return out;
}

const text = (el: Y.XmlElement | Y.XmlText): string =>
  el instanceof Y.XmlText
    ? (el.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("")
    : el
        .toArray()
        .map((c) => (c instanceof Y.XmlElement || c instanceof Y.XmlText ? text(c) : ""))
        .join("");

/** A cell's text runs, each with the link it sits under (if any). */
const runs = (el: Y.XmlElement | Y.XmlText): { text: string; href?: string }[] =>
  el instanceof Y.XmlText
    ? (el.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]).flatMap((d) =>
        typeof d.insert === "string" ? [{ text: d.insert, href: stylesFromAttributes(d.attributes).link?.href }] : [],
      )
    : el.nodeName === "inlineEquation"
      ? [{ text: String(el.getAttribute("expression") ?? "") }]
      : el.nodeName === "linkMention"
        ? [{ text: linkTitle(String(el.getAttribute("url") ?? "")), href: String(el.getAttribute("url") ?? "") }]
      : el.toArray().flatMap((c) => (c instanceof Y.XmlElement || c instanceof Y.XmlText ? runs(c) : []));

/**
 * A cell as the database reads it: its text, or the link's address when the
 * whole cell is one link ("abrir" pointing at an external page keeps the URL, so
 * the column becomes a URL column instead of a choice named "abrir").
 */
function cellValue(cell: Y.XmlElement): string {
  const all = runs(cell);
  const filled = all.filter((r) => r.text.trim());
  const href = filled[0]?.href;
  if (href && /^https?:\/\//i.test(href) && filled.every((r) => r.href === href)) return href;
  return all.map((r) => r.text).join("");
}

/** The table's cell text, row by row. */
function cells(table: Y.XmlElement): string[][] {
  const elements = (el: Y.XmlElement) => el.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
  // BlockNote keeps rows directly under the table; older documents wrap them in tableContent.
  const rows = elements(table).flatMap((r) => (r.nodeName === "tableRow" ? [r] : elements(r).filter((x) => x.nodeName === "tableRow")));
  const out: string[][] = rows.map(() => []);
  rows.forEach((r, row) => {
    let col = 0;
    for (const c of elements(r)) {
      while (out[row]![col] !== undefined) col++;
      const [down, across] = [Number(c.getAttribute("rowspan")) || 1, Number(c.getAttribute("colspan")) || 1];
      const value = cellValue(c);
      // A cell merged over several rows says it for each of them.
      for (let i = 0; i < down && out[row + i]; i++) for (let k = 0; k < across; k++) out[row + i]![col + k] = k ? "" : value;
      col += across;
    }
  });
  return out.map((r) => Array.from(r, (v) => v ?? ""));
}

/** A heading right above the block (with nothing nested under it), which the database's own title replaces. */
function headingAbove(container: Y.XmlElement): { el: Y.XmlElement; title: string } | null {
  const prev = container.prevSibling;
  if (!(prev instanceof Y.XmlElement) || prev.nodeName !== "blockContainer" || prev.length !== 1) return null;
  const content = prev.get(0);
  if (!(content instanceof Y.XmlElement) || content.nodeName !== "heading") return null;
  // "Pipeline (18 videos)": the count was the table's; the database shows its own rows.
  const title = text(content).replace(/\s*\(\d+[^)]*\)\s*$/, "").trim();
  return title ? { el: prev, title } : null;
}

export interface TableTarget {
  /** The table block's id (the editor's block menu). */
  blockId?: string;
  /** Or its place among the page's tables, from 1. */
  index?: number;
  /** The database's title; by default the heading right above the table (which it then replaces), else "Untitled". */
  title?: string;
}

/** Replace a table in a page body with an inline database holding its rows. */
export async function convertTableToDatabase(
  page: PageRow,
  user: User,
  editDoc: EditDoc,
  target: TableTarget,
): Promise<{ database: PageRow; rows: number; titleProperty: string; properties: { name: string; type: string }[] }> {
  // A page an agent wrote but nobody opened yet keeps its body as Markdown: make it a document first.
  await materializePending(user.id, [page.id], (id, edit) => editDoc(id, user, edit));
  let result: Awaited<ReturnType<typeof convertTableToDatabase>> | undefined;
  let failure: Error | undefined;
  await editDoc(page.id, user, (fragment) => {
    try {
      const all = tables(fragment);
      if (!all.length) throw new Error(`"${page.title || "Untitled"}" has no table`);
      const found = target.blockId
        ? all.find((t) => t.container.getAttribute("id") === target.blockId)
        : all[(target.index ?? 1) - 1];
      if (!found) throw new Error(target.blockId ? "that table is no longer on the page" : `the page has ${all.length} table${all.length === 1 ? "" : "s"}; table must be 1 to ${all.length}`);
      const table = tableToDatabase(cells(found.table));
      const heading = target.title ? null : headingAbove(found.container);
      const database = createTableDatabase(user.id, page.id, target.title?.trim() || heading?.title || "", table);
      const block = new Y.XmlElement("database");
      block.setAttribute("pageId", database.id);
      found.container.delete(0, 1);
      found.container.insert(0, [block]);
      if (heading) {
        const group = heading.el.parent as Y.XmlElement;
        group.delete(group.toArray().indexOf(heading.el), 1);
      }
      result = {
        database,
        rows: table.rows.length,
        titleProperty: table.titleName,
        properties: table.properties.map((p) => ({ name: p.name, type: p.type })),
      };
    } catch (err) {
      failure = err as Error;
    }
  });
  if (failure || !result) throw failure ?? new Error("the table couldn't be converted");
  return result;
}
