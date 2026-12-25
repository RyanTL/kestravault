import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { PROPERTY_TYPES, cleanPrefix, isChoice, isNumberFormat, isReadOnly, type PropertyType } from "../shared/dbschema.ts";
import type { TableDatabase } from "../shared/tableToDatabase.ts";
import { db } from "./db.ts";
import { adoptSelfRelations, createBareDatabase, freePrefix, insertProperty, insertView, keepIds, setRowValues, setTitleName, transaction, type Property } from "./databases.ts";
import { recordCreated } from "./activity.ts";
import { cleanCover, cleanDescription, cleanIcon, createPage, docName, getPage, storeDoc, type PageRow } from "./pages.ts";

// ── Import ───────────────────────────────────────────────────────────────────
// Brings a tree of pages in at once: what the browser builds from an archive
// export or device backup (src/importer). The client converts each page body to BlockNote's
// Yjs document itself (it has the editor schema; the server doesn't), and
// picks every new page's id up front so bodies can link to sibling pages,
// sub-pages and inline databases before they exist. The server checks the
// shape, creates everything in one transaction as the importing user, and
// stores each body like an editor save would (text snapshot included).

export interface ImportPage {
  id: string;
  title?: string;
  /** An emoji, "lucide:Name:color", or an image URL (http(s) or /api/files/…). */
  icon?: string | null;
  cover?: string | null;
  /** Optional description line shown under the database title. */
  description?: string | null;
  /** Base64 of a Yjs update holding the "document-store" fragment. */
  body?: string;
  children?: ImportPage[];
  /** The page is a database: these columns, and these rows as its child pages. */
  database?: ImportDatabase;
}

export interface ImportDatabase {
  /** What the title column is called, when it isn't "Name". */
  titleName?: string;
  /** The view's sorts by property name; "" (or the title column's name) sorts by the row title. */
  sorts?: { property: string; direction: string }[];
  properties: {
    name: string;
    type: string;
    options?: { name: string; color?: string; group?: string }[];
    hidden?: boolean;
    /** A number's display format (euro, percent…; see NUMBER_FORMATS). */
    numberFormat?: string;
    /** type "unique_id": what goes before the numbers. The rows' values are the numbers. */
    prefix?: string;
    /** type "relation": the id of the database it links to (one in this import, or one the user can open). */
    relationTo?: string;
  }[];
  /** Values by property name: option names for selects, "YYYY-MM-DD" dates, numbers, booleans, strings, row ids for relations. */
  rows: (ImportPage & { values?: Record<string, unknown> })[];
}

export const MAX_IMPORT_PAGES = 5000;
const MAX_BODY_BASE64 = 8 * 1024 * 1024;

export function importPages(
  userId: string,
  input: { parentId?: string | null; private?: boolean; pages?: unknown },
): { pages: PageRow[]; count: number } {
  const pages = input.pages;
  if (!Array.isArray(pages) || !pages.length) throw new Error("nothing to import");
  let count = 0;
  const visit = (list: unknown[], depth: number) => {
    if (depth > 64) throw new Error("pages are nested too deeply");
    for (const p of list as ImportPage[]) {
      if (!p || typeof p !== "object" || typeof p.id !== "string") throw new Error("each page needs an id");
      if (++count > MAX_IMPORT_PAGES) throw new Error(`an import can bring at most ${MAX_IMPORT_PAGES} pages`);
      if (p.body !== undefined && (typeof p.body !== "string" || p.body.length > MAX_BODY_BASE64)) throw new Error("a page body is too large");
      visit(Array.isArray(p.children) ? p.children : [], depth + 1);
      if (p.database) visit(Array.isArray(p.database.rows) ? p.database.rows : [], depth + 1);
    }
  };
  visit(pages, 0);

  const bodies: Body[] = [];
  const created = transaction(() => {
    const later: (() => void)[] = [];
    const made = (pages as ImportPage[]).map((p) => makePage(p, input.parentId ?? null, { userId, bodies, later }, !!input.private));
    // Relations can point at a database made later in the tree, so they, and
    // the views that name them, are made once every page exists.
    for (const finish of later) finish();
    return made;
  });

  // Bodies go in after the pages commit: storeDoc derives the text snapshot
  // from the document, the same path an editor save takes (with no editor, so
  // it isn't an edit in the page history).
  for (const { id, body } of bodies) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, Buffer.from(body, "base64"));
    } catch {
      continue; // an unreadable body leaves an empty page rather than failing the import
    }
    storeDoc(docName(id), Y.encodeStateAsUpdate(doc), doc);
    doc.destroy();
  }
  for (const page of created) recordCreated(page.id, userId, page.title, "");
  return { pages: created, count };
}

/** A database inside `parentId` from a table read by tableToDatabase: typed columns, one row page per row. */
export function createTableDatabase(userId: string, parentId: string, title: string, table: TableDatabase): PageRow {
  return transaction(() => {
    const later: (() => void)[] = [];
    const page = makePage(
      {
        id: randomUUID(),
        title,
        database: {
          titleName: table.titleName,
          properties: table.properties,
          rows: table.rows.map((r) => ({ id: randomUUID(), title: r.title, values: r.values })),
        },
      },
      parentId,
      { userId, bodies: [], later },
    );
    for (const finish of later) finish();
    return getPage(page.id)!;
  });
}

type Body = { id: string; body: string };
interface Run {
  userId: string;
  bodies: Body[];
  /** Work that needs every page made first (relations, views). */
  later: (() => void)[];
}

const pageFields = (p: ImportPage) => ({
  id: p.id,
  title: typeof p.title === "string" ? p.title.slice(0, 500) : "",
  icon: cleanIcon(p.icon),
  cover: safeCover(p.cover),
  description: typeof p.description === "string" ? cleanDescription(p.description) : null,
});

function safeCover(cover: unknown): string | null {
  try {
    return typeof cover === "string" ? cleanCover(cover) : null;
  } catch {
    return null; // a cover we won't show is dropped, not a reason to fail the import
  }
}

/** Create a page (or database) and everything under it. `rootPrivate` applies only at the top. */
function makePage(p: ImportPage, parentId: string | null, run: Run, rootPrivate = false): PageRow {
  // The Inbox's history gets one entry per page brought in at the top, not every page under it.
  const input = { ...pageFields(p), userId: run.userId, parentId, private: parentId ? undefined : rootPrivate, activity: false };
  const page = p.database ? createBareDatabase(input) : createPage(input);
  if (p.body) run.bodies.push({ id: page.id, body: p.body });
  if (p.database) makeDatabase(page.id, p.database, run);
  for (const child of Array.isArray(p.children) ? p.children : []) makePage(child, page.id, run);
  return page;
}

const STORABLE = (t: string): t is PropertyType => PROPERTY_TYPES.includes(t as PropertyType) && !isReadOnly(t as PropertyType) && t !== "person";

function makeDatabase(databaseId: string, input: ImportDatabase, run: Run): void {
  const { userId } = run;
  if (typeof input.titleName === "string") setTitleName(databaseId, input.titleName);
  const raws = (Array.isArray(input.properties) ? input.properties : []).slice(0, 200);
  let ids: { name: string; numbers: Map<string, number> } | undefined;
  // Relations wait for their target database; everything else is made now, in order.
  const props = raws.map((raw, position) => {
    const name = String(raw.name ?? "");
    if (raw.type === "relation" && typeof raw.relationTo === "string") return { name, position, hidden: !!raw.hidden, relationTo: raw.relationTo, prop: null as Property | null };
    if (raw.type === "unique_id" && !ids) {
      const prefix = freePrefix(cleanPrefix(String(raw.prefix ?? "")) ?? "");
      ids = { name, numbers: new Map() };
      return { name, position, hidden: !!raw.hidden, relationTo: undefined, prop: insertProperty(databaseId, { name, type: "unique_id", config: { prefix } }) as Property | null };
    }
    const type: PropertyType = STORABLE(raw.type) && raw.type !== "relation" ? raw.type : "text";
    const options = isChoice(type) && Array.isArray(raw.options) ? raw.options : undefined;
    // An unknown format is dropped rather than failing the import.
    const config = type === "number" && isNumberFormat(raw.numberFormat) ? { format: raw.numberFormat } : undefined;
    return { name, position, hidden: !!raw.hidden, relationTo: undefined, prop: insertProperty(databaseId, { name, type, options, config }) as Property | null };
  });

  const byName = new Map(props.map((p) => [p.name, p]));
  const links: { rowId: string; name: string; ids: string[] }[] = [];
  for (const row of Array.isArray(input.rows) ? input.rows : []) {
    const page = createPage({ ...pageFields(row), userId, parentId: databaseId, activity: false });
    if (row.body) run.bodies.push({ id: page.id, body: row.body });
    const values: Record<string, unknown> = {};
    for (const [name, raw] of Object.entries(row.values ?? {})) {
      const entry = byName.get(name);
      if (!entry || raw === null || raw === undefined || raw === "") continue;
      if (entry.prop?.type === "unique_id") {
        if (typeof raw === "number") ids?.numbers.set(page.id, raw);
        continue;
      }
      if (entry.relationTo) {
        const ids = (Array.isArray(raw) ? raw : [raw]).filter((x): x is string => typeof x === "string");
        if (ids.length) links.push({ rowId: page.id, name, ids });
        continue;
      }
      const prop = entry.prop!;
      const value = importValue(prop, raw);
      if (value !== undefined) values[prop.id] = value;
    }
    setValuesLeniently(page.id, userId, values);
    for (const child of Array.isArray(row.children) ? row.children : []) makePage(child, page.id, run);
  }

  const idProp = ids && byName.get(ids.name)?.prop;
  if (ids && idProp?.type === "unique_id") keepIds(databaseId, idProp.id, ids.numbers);

  run.later.push(() => {
    for (const entry of props) {
      if (!entry.relationTo) continue;
      const mine = links.filter((l) => l.name === entry.name);
      try {
        entry.prop = insertProperty(databaseId, { name: entry.name, type: "relation", config: { databaseId: entry.relationTo } }, userId);
        for (const l of mine) setValuesLeniently(l.rowId, userId, { [entry.prop.id]: l.ids });
      } catch {
        // The target isn't a database this user can open: keep the linked titles as text.
        entry.prop = insertProperty(databaseId, { name: entry.name, type: "text" });
        for (const l of mine) {
          const titles = l.ids.map((id) => getPage(id)?.title).filter(Boolean);
          if (titles.length) setValuesLeniently(l.rowId, userId, { [entry.prop.id]: titles.join(", ") });
        }
      }
    }
    // Sub-items and dependencies each come as two self-relations on the database.
    adoptSelfRelations(databaseId, userId);
    // Restore original column order (relations were added last).
    const place = db.prepare("UPDATE db_properties SET position = ? WHERE id = ?");
    for (const entry of props) if (entry.prop) place.run(entry.position + 1, entry.prop.id);

    const sorts = (Array.isArray(input.sorts) ? input.sorts : [])
      .map((s) => {
        const named = byName.get(s?.property)?.prop?.id;
        const id = named ?? (!s?.property || s.property === input.titleName ? "title" : undefined);
        return id ? { propertyId: id, direction: s.direction === "desc" ? "desc" : "asc" } : null;
      })
      .filter((s) => s !== null);
    insertView(databaseId, {
      name: "Table",
      type: "table",
      config: { hidden: props.filter((p) => p.hidden && p.prop).map((p) => p.prop!.id), sorts },
    });
  });
}

/** An imported value in the form this property stores (option names become option ids). */
function importValue(prop: Property, raw: unknown): unknown {
  const optionId = (n: unknown) => prop.options.find((o) => o.name.toLowerCase() === String(n).trim().toLowerCase())?.id;
  if (prop.type === "select" || prop.type === "status") return optionId(Array.isArray(raw) ? raw[0] : raw);
  if (prop.type === "multi_select") return (Array.isArray(raw) ? raw : [raw]).map(optionId).filter(Boolean);
  if (prop.type === "text" || prop.type === "url" || prop.type === "email" || prop.type === "phone")
    return Array.isArray(raw) ? raw.join(", ") : String(raw);
  return raw;
}

/** One malformed cell (such as an unusual date format) shouldn't sink the row: retry cell by cell. */
function setValuesLeniently(rowId: string, userId: string, values: Record<string, unknown>): void {
  if (!Object.keys(values).length) return;
  try {
    setRowValues(rowId, userId, values, { activity: false });
  } catch {
    for (const [id, v] of Object.entries(values)) {
      try {
        setRowValues(rowId, userId, { [id]: v }, { activity: false });
      } catch {
        /* skip the cell */
      }
    }
  }
}
