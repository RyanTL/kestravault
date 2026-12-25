import { filesInText } from "../shared/dbfiles.ts";
import { isChoice, relationConfig, type PropertyType } from "../shared/dbschema.ts";
import { CSV_TYPES, MAX_CSV_ROWS, TITLE_TARGET, guessTargets, isFillable, readCell, readCsv, type CsvGrid, type CsvTarget, type CsvType } from "../shared/csv.ts";
import { formatOf, isDayFirst } from "../shared/tableToDatabase.ts";
import { recordCreated } from "./activity.ts";
import { db } from "./db.ts";
import { addProperty, createBareDatabase, deleteProperty, getDatabase, insertProperty, insertView, isDatabase, listProperties, setRowValues, setTitleName, titleName, transaction, updateProperty, assignIds, type Property } from "./databases.ts";
import { canAccess, createPage, getPage, trashPage, type PageRow } from "./pages.ts";

// ── CSV import ───────────────────────────────────────────────────────────────
// "Import CSV" and "Merge with CSV": a file becomes a database, or its
// rows are added to one that's there. Rows are only ever added: none that's
// there is changed. Which column goes where is the caller's (`targets`), or
// what shared/csv.ts would suggest.

export interface CsvImport {
  text: string;
  /** The first row names the columns; true unless it's false. */
  headers?: boolean;
  /** Where each column goes, in the file's order. */
  targets?: unknown;
  /** Add the rows to this database. */
  databaseId?: string | null;
  /** Otherwise make one: its name, the page it's in, or whether it's private. */
  title?: string;
  parentId?: string | null;
  private?: boolean;
}

export interface CsvResult {
  database: PageRow;
  rows: string[];
  /** The properties this added. */
  added: { id: string; name: string; type: PropertyType }[];
  /** Cells left empty since they didn't read as what the property holds, by column. */
  missed: { column: string; count: number; example: string }[];
}

/** The caller's targets, checked against the file and the database. */
function cleanTargets(raw: unknown, grid: CsvGrid, props: Property[]): CsvTarget[] {
  if (!Array.isArray(raw)) throw new Error("say where each column goes");
  const taken = new Set<string>();
  return grid.names.map((name, i) => {
    const t = raw[i] as { to?: unknown; type?: unknown } | null | undefined;
    if (!t) return null;
    if (typeof t.to === "string") {
      const prop = props.find((p) => p.id === t.to);
      if (t.to !== TITLE_TARGET && !prop) throw new Error(`"${name}" goes to a property that isn't there any more`);
      if (prop && !isFillable(prop)) throw new Error(`"${prop.name}" is filled in automatically`);
      if (taken.has(t.to)) throw new Error(`two columns go to ${prop ? `"${prop.name}"` : "the title"}`);
      taken.add(t.to);
      return { to: t.to };
    }
    if (!CSV_TYPES.includes(t.type as CsvType)) throw new Error(`"${name}" can't be a property of type ${String(t.type)}`);
    return { type: t.type as CsvType };
  });
}

/** People by name and email, for a column of them. */
function peopleByName(): Map<string, string> {
  const out = new Map<string, string>();
  for (const u of db.prepare("SELECT id, name, email FROM users").all() as { id: string; name: string; email: string }[]) {
    for (const key of [u.email, u.name]) if (key && !out.has(key.toLowerCase())) out.set(key.toLowerCase(), u.id);
  }
  return out;
}

/** The rows of a relation's database this person can open, by title. Of two with one title, the first. */
function rowsByTitle(databaseId: string, userId: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!canAccess(getPage(databaseId), userId)) return out;
  const rows = db.prepare("SELECT id, title FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL AND title <> '' ORDER BY position, created_at").all(databaseId) as { id: string; title: string }[];
  for (const r of rows) {
    const key = r.title.trim().toLowerCase();
    if (!out.has(key) && canAccess(getPage(r.id), userId)) out.set(key, r.id);
  }
  return out;
}

export function importCsv(userId: string, input: CsvImport): CsvResult {
  const grid = readCsv(input.text, input.headers !== false);
  const into = input.databaseId ? getDatabase(input.databaseId, userId) : null;
  const targets = input.targets === undefined ? guessTargets(grid, into) : cleanTargets(input.targets, grid, into?.properties ?? []);
  if (!targets.some(Boolean)) throw new Error("choose at least one column to import");
  const cells = grid.names.map((_, i) => grid.rows.map((r) => r[i]!));

  return transaction(() => {
    const databaseId = input.databaseId ?? newDatabase(userId, input).id;
    const titleAt = targets.findIndex((t) => t && "to" in t && t.to === TITLE_TARGET);
    if (!into && titleAt >= 0 && input.headers !== false) setTitleName(databaseId, grid.names[titleAt]);

    // The columns, as properties. A choice gets the options it doesn't have yet.
    const taken = new Set([titleName(databaseId), ...listProperties(databaseId).map((p) => p.name)].map((x) => x.toLowerCase()));
    const missed = new Map<string, { column: string; count: number; example: string }>();
    const added: CsvResult["added"] = [];
    const columns = targets.flatMap((target, i) => {
      if (!target || i === titleAt) return [];
      const filled = cells[i]!.filter(Boolean);
      let prop: Property;
      if ("to" in target) prop = listProperties(databaseId).find((p) => p.id === target.to)!;
      else {
        let name = grid.names[i]!;
        for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${grid.names[i]!} ${n}`;
        taken.add(name.toLowerCase());
        const format = target.type === "number" ? formatOf(filled) : undefined;
        const spec = { name, type: target.type, ...(isChoice(target.type) ? { options: choicesIn(target.type, filled, []) } : {}), ...(format ? { config: { format } } : {}) };
        prop = into ? addProperty(databaseId, userId, spec) : insertProperty(databaseId, spec, userId);
        added.push({ id: prop.id, name: prop.name, type: prop.type });
      }
      if ("to" in target && isChoice(prop.type)) {
        const names = choicesIn(prop.type, filled, prop.options).filter((n) => !prop.options.some((o) => o.name.toLowerCase() === n.toLowerCase()));
        if (names.length) prop = updateProperty(databaseId, prop.id, userId, { options: [...prop.options, ...names.map((name) => ({ name }))] });
      }
      const relation = relationConfig(prop);
      const ids = isChoice(prop.type)
        ? new Map(prop.options.map((o) => [o.name.toLowerCase(), o.id]))
        : prop.type === "person"
          ? peopleByName()
          : relation
            ? rowsByTitle(relation.databaseId, userId)
            : new Map<string, string>();
      return [{ i, prop, ids, known: new Set(ids.keys()), dayFirst: prop.type === "date" && isDayFirst(filled) }];
    });

    const rows: string[] = [];
    for (const row of grid.rows) {
      const values: Record<string, unknown> = {};
      for (const { i, prop, ids, known, dayFirst } of columns) {
        const cell = row[i]!;
        if (!cell) continue;
        const { value, bad } = storedCell(prop, cell, ids, known, dayFirst);
        if (bad) {
          const name = grid.names[i]!;
          const m = missed.get(name) ?? { column: name, count: 0, example: bad.slice(0, 80) };
          m.count++;
          missed.set(name, m);
        }
        if (value !== undefined) values[prop.id] = value;
      }
      const page = createPage({
        userId,
        parentId: databaseId,
        title: titleAt >= 0 ? row[titleAt]!.replace(/\s+/g, " ").slice(0, 500) : "",
        activity: false,
      });
      if (Object.keys(values).length) setRowValues(page.id, userId, values, { activity: false });
      rows.push(page.id);
    }
    assignIds(databaseId);
    const database = getPage(databaseId)!;
    if (!into) recordCreated(databaseId, userId, database.title, "");
    return { database, rows, added, missed: [...missed.values()] };
  });
}

/**
 * Take an import back: its rows and the columns it added. A row nobody has
 * touched since goes for good, as if it never came; one with changes goes to
 * Trash. A database the import made goes to Trash whole.
 */
export function undoCsv(userId: string, input: { databaseId?: unknown; made?: unknown; rows?: unknown; added?: unknown }): void {
  const databaseId = String(input.databaseId ?? "");
  if (!canAccess(getPage(databaseId), userId) || !isDatabase(databaseId)) throw new Error("database not found");
  if (input.made === true) return trashPage(databaseId, userId);
  const list = (raw: unknown) => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : []);
  transaction(() => {
    const relations = listProperties(databaseId).filter((p) => p.type === "relation");
    const touched = db.prepare(
      `SELECT 1 FROM page_activity WHERE page_id = ?1 UNION ALL SELECT 1 FROM pages WHERE parent_id = ?1
       UNION ALL SELECT 1 FROM comments WHERE page_id = ?1 LIMIT 1`,
    );
    const remove = db.prepare("DELETE FROM pages WHERE id = ?");
    for (const id of list(input.rows).slice(0, MAX_CSV_ROWS)) {
      const row = getPage(id);
      if (!canAccess(row, userId) || row.parent_id !== databaseId || row.created_by !== userId || row.deleted_at !== null) continue;
      if (touched.get(id)) {
        trashPage(id, userId);
        continue;
      }
      // Two-way links leave the other side too.
      if (relations.length) setRowValues(id, userId, Object.fromEntries(relations.map((p) => [p.id, null])), { activity: false });
      remove.run(id);
    }
    const props = new Set(listProperties(databaseId).map((p) => p.id));
    for (const id of list(input.added)) if (props.has(id)) deleteProperty(databaseId, id, userId);
  });
}

function newDatabase(userId: string, input: CsvImport): PageRow {
  if (input.parentId && isDatabase(input.parentId)) throw new Error("choose a page, or import into the database itself");
  const page = createBareDatabase({
    userId,
    parentId: input.parentId ?? null,
    private: input.parentId ? undefined : input.private === true,
    title: (input.title ?? "").replace(/\s+/g, " ").trim().slice(0, 500),
    activity: false,
  });
  insertView(page.id, { name: "Table", type: "table" });
  return page;
}

const MAX_OPTIONS = 200;

/** The choices a column names, in the order they come up. */
function choicesIn(type: PropertyType, cells: string[], options: { name: string }[]): string[] {
  const known = new Set(options.map((o) => o.name.toLowerCase()));
  const seen = new Map<string, string>();
  for (const c of cells) for (const name of [readCell(type, c, { known }) as string | string[]].flat()) if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  const all = new Set([...known, ...seen.keys()]);
  if (all.size > MAX_OPTIONS) throw new Error(`a column with ${all.size} different values is too many options (up to ${MAX_OPTIONS}). Bring it in as text`);
  return [...seen.values()];
}

/** A cell as the property stores it, and what of it didn't fit. */
function storedCell(prop: Property, cell: string, ids: Map<string, string>, known: ReadonlySet<string>, dayFirst: boolean): { value?: unknown; bad?: string } {
  if (prop.type === "files") {
    // This workspace's own files are written with its address in front.
    const files = filesInText(cell.replace(/https?:\/\/[^/\s,]+(\/api\/files\/[0-9a-f-]{36})/gi, "$1"));
    return files.length ? { value: files } : { bad: cell };
  }
  const value = readCell(prop.type, cell, { dayFirst, known });
  if (value === undefined) return { bad: cell };
  if (Array.isArray(value)) {
    const found = value.map((n) => ids.get(n.toLowerCase()));
    const lost = value.filter((_, i) => !found[i]);
    return { value: [...new Set(found.filter((x): x is string => !!x))], ...(lost.length ? { bad: lost.join(", ") } : {}) };
  }
  if (prop.type === "select" || prop.type === "status") return { value: ids.get(String(value).trim().toLowerCase()) };
  return { value };
}
