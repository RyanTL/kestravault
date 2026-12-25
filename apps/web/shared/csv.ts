import { filesOf } from "./dbfiles.ts";
import { placeWithPoint } from "./place.ts";
import { parseNumberText, type PropertyType } from "./dbschema.ts";
import { FALSE, TRUE, columnType, isDayFirst, parseDateText, type TableColumnType } from "./tableToDatabase.ts";

// ── CSV ──────────────────────────────────────────────────────────────────────
// Reading and writing CSV files, and how a file's columns meet a database's
// properties: what the import dialog suggests, what the server does, and what
// import_csv does for an agent are the same rules.

export const MAX_CSV_ROWS = 10_000;
export const MAX_CSV_COLUMNS = 200;
export const MAX_CSV_CHARS = 20 * 1024 * 1024;

/** A file's text: UTF-8, or what Excel writes when it isn't asked for that. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** What sits between a file's cells: a comma, or the semicolon or tab some spreadsheets write. */
function delimiterOf(text: string): string {
  const count: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const c of text.slice(0, 20_000)) {
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "\n" && (count[","] || count[";"] || count["\t"])) break;
    else if (c in count) count[c]!++;
  }
  return count["\t"]! && count["\t"]! >= count[","]! && count["\t"]! >= count[";"]! ? "\t" : count[";"]! > count[","]! ? ";" : ",";
}

/** RFC 4180 CSV (quotes, doubled quotes, newlines inside quotes), without the BOM and the empty lines. */
export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  if (cell || row.length) endRow();
  return rows.filter((r) => r.some((c) => c.trim()));
}

const quote = (s: string) => (/[",\n\r]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s);

/** The rows as a file. The mark at the start tells Excel it's UTF-8. */
export const writeCsv = (rows: string[][]): string => `\uFEFF${rows.map((r) => r.map(quote).join(",")).join("\n")}\n`;

export interface CsvGrid {
  /** Each column's name: the first row's, or "Column 1"… */
  names: string[];
  /** The rows under them, all as wide as the widest. */
  rows: string[][];
}

/** A CSV file as named columns and rows. Throws when it holds nothing, or too much. */
export function readCsv(text: string, headers = true): CsvGrid {
  if (text.length > MAX_CSV_CHARS) throw new Error("this file is too large (over 20 MB)");
  if (text.includes("\0")) throw new Error("this isn't a CSV file. Export it as CSV (UTF-8) and try again");
  const delimiter = delimiterOf(text.replace(/^\uFEFF/, ""));
  const lines = parseCsv(text, delimiter);
  // Semicolons are there where a comma is the decimal point: "1.234,50".
  if (delimiter === ";") for (const r of lines) r.forEach((c, i) => /^\s*-?(\d{1,3}(\.\d{3})+|\d+),\d+\s*$/.test(c) && (r[i] = c.replace(/\./g, "").replace(",", ".")));
  const [head = [], ...rest] = headers ? lines : [[], ...lines];
  if (!rest.length) throw new Error(lines.length ? "this file has only a header row" : "this file is empty");
  if (rest.length > MAX_CSV_ROWS) throw new Error(`this file has ${rest.length.toLocaleString("en-US")} rows; up to ${MAX_CSV_ROWS.toLocaleString("en-US")} can come in at once. Split it into smaller files`);
  // Columns past the last one with anything in it are the spreadsheet's empty ones.
  let width = 0;
  for (const r of [head, ...rest]) for (let i = r.length; i > width; i--) if (r[i - 1]!.trim()) width = i;
  if (width > MAX_CSV_COLUMNS) throw new Error(`this file has ${width} columns; up to ${MAX_CSV_COLUMNS} can come in`);
  const used = new Set<string>();
  const names = Array.from({ length: width }, (_, i) => {
    const base = (head[i] ?? "").replace(/\s+/g, " ").trim().slice(0, 90) || `Column ${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
  return { names, rows: rest.map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").trim())) };
}

// ── Columns and properties ──

export type CsvType = TableColumnType | "person";
/** What a column can become, in the menu's order. */
export const CSV_TYPES: CsvType[] = ["text", "number", "select", "multi_select", "status", "date", "checkbox", "url", "email", "phone", "person"];

/** Where a column goes: a property that's there (its id, or "title"), a new one of a type, or nowhere. */
export type CsvTarget = { to: string } | { type: CsvType } | null;

export const TITLE_TARGET = "title";

interface Prop {
  id: string;
  name: string;
  type: PropertyType;
  options: { id: string; name: string }[];
}
const FILLABLE = new Set<PropertyType>([...CSV_TYPES, "relation", "files", "place"]);
/** Whether a column can fill this property (a formula or a created time fills itself in). */
export const isFillable = (p: { type: PropertyType }): boolean => FILLABLE.has(p.type);

const cellsOf = (grid: CsvGrid, i: number) => grid.rows.map((r) => r[i]!);

/** The type a column would be as a new property. */
export const typeOfColumn = (grid: CsvGrid, i: number): CsvType => columnType(grid.names[i]!, cellsOf(grid, i), grid.rows.length);

/**
 * Where each column goes unless told otherwise: the property with its name,
 * else a new one of the type its cells look like. With no column named as the
 * title, the first one of words is it.
 */
export function guessTargets(grid: CsvGrid, into: { titleName: string; properties: Prop[] } | null): CsvTarget[] {
  const taken = new Set<string>();
  const take = (id: string): CsvTarget => {
    if (taken.has(id)) return null;
    taken.add(id);
    return { to: id };
  };
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const out: (CsvTarget | undefined)[] = grid.names.map((name) => {
    if (!into) return undefined;
    if (same(name, into.titleName)) return take(TITLE_TARGET);
    const prop = into.properties.find((p) => same(p.name, name));
    // A column of a property that fills itself in (an ID, a formula) has nowhere to go.
    return prop ? (isFillable(prop) ? take(prop.id) : null) : undefined;
  });
  if (!taken.has(TITLE_TARGET)) {
    const free = grid.names.map((_, i) => i).filter((i) => out[i] === undefined);
    const first = free.find((i) => /^(name|title|nombre|t[ií]tulo)$/i.test(grid.names[i]!)) ?? free.find((i) => typeOfColumn(grid, i) === "text") ?? free[0];
    if (first !== undefined) out[first] = take(TITLE_TARGET);
  }
  return out.map((t, i) => (t === undefined ? { type: typeOfColumn(grid, i) } : t));
}

/**
 * The names in a cell that holds several: "home, food". One that has a comma
 * itself is kept whole when it's known, and the links writes after a
 * relation's titles ("Launch (https://…)") are dropped.
 */
export function splitNames(text: string, known: ReadonlySet<string>): string[] {
  const parts = text
    .replace(/\s*\((?:https?:\/\/|[^()]*\.(?:md|csv|html)\b)[^()]*\)/gi, "")
    .split(",")
    .map((s) => s.trim());
  const out: string[] = [];
  for (let i = 0; i < parts.length; ) {
    let n = parts.length - i;
    while (n > 1 && !known.has(parts.slice(i, i + n).join(", ").toLowerCase())) n--;
    const name = parts.slice(i, i + n).join(", ");
    if (name && !out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
    i += n;
  }
  return out;
}

/** A cell as a value of a type, with names still to be looked up; undefined when it doesn't read as one. */
export function readCell(type: PropertyType, text: string, opts: { dayFirst?: boolean; known?: ReadonlySet<string> } = {}): string | number | boolean | string[] | undefined {
  switch (type) {
    case "number":
      return parseNumberText(text)?.value;
    case "date":
      return parseDateText(text, opts.dayFirst) ?? undefined;
    case "checkbox":
      return TRUE.test(text) || text === "1" ? true : FALSE.test(text) || text === "0" ? false : undefined;
    case "select":
    case "status":
      return text.slice(0, 100);
    case "multi_select":
      return splitNames(text, opts.known ?? new Set()).map((s) => s.slice(0, 100));
    case "person":
    case "relation":
      return splitNames(text, opts.known ?? new Set());
    default:
      return text;
  }
}

/** The cells of a column that won't come in as `type`, for a warning before the import. */
export function unreadable(grid: CsvGrid, i: number, type: PropertyType): string[] {
  if (type !== "number" && type !== "date" && type !== "checkbox") return [];
  const cells = cellsOf(grid, i).filter(Boolean);
  const dayFirst = type === "date" && isDayFirst(cells);
  return cells.filter((c) => readCell(type, c, { dayFirst }) === undefined);
}

// ── Writing values ──

/**
 * A value as a CSV cell: words for options, people and linked rows, days as
 * 2026-12-24, numbers without their currency. Spreadsheets read these, and so
 * does importing the file again.
 */
export function csvValue(
  prop: Pick<Prop, "type" | "options"> & { idText?: (n: string) => string },
  value: unknown,
  names: { person: (id: string) => string; page: (id: string) => string; file?: (url: string, name: string) => string },
): string {
  if (value === undefined || value === null) return prop.type === "checkbox" ? "No" : "";
  const list = Array.isArray(value) ? value : [value];
  switch (prop.type) {
    case "select":
    case "status":
    case "multi_select":
      return list.map((x) => prop.options.find((o) => o.id === x)?.name ?? "").filter(Boolean).join(", ");
    case "relation":
      return list.map((x) => names.page(String(x))).filter(Boolean).join(", ");
    case "person":
    case "created_by":
    case "last_edited_by":
      return list.map((x) => names.person(String(x))).filter(Boolean).join(", ");
    case "files":
      return filesOf(value as string[])
        .map((f) => names.file?.(f.url, f.name) ?? f.name)
        .join(", ");
    case "place":
      return placeWithPoint(value);
    case "unique_id":
      return prop.idText ? prop.idText(String(value)) : String(value);
    case "checkbox":
      return value === true ? "Yes" : "No";
    case "date":
      return String(value).replace("/", " → ").replace(/T(?=\d)/g, " ");
    case "button":
      return "";
    default:
      return list.map((x) => (x === true ? "Yes" : x === false ? "No" : String(x))).join(", ");
  }
}
