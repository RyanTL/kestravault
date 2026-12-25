import { AUTO_COLORS, guessStatusGroup, parseNumberText, type NumberFormat, type OptionColor, type StatusGroup } from "./dbschema.ts";

// ── Simple table → database ──────────────────────────────────────────────────
// "Turn into database" on a simple table: the header row names the
// columns and every other row becomes a row page. A table pasted or written by
// an agent is only text, so each column's type is read from its cells: dates,
// numbers, checkboxes, links, emails, and short values that repeat (a status or
// a select). Used by the editor's block menu and the convert_table_to_database
// MCP tool, through the same server code.

export type TableColumnType = "text" | "number" | "select" | "multi_select" | "status" | "date" | "checkbox" | "url" | "email" | "phone";

export interface TableDatabase {
  /** The title column's name (the row's name), from its header. */
  titleName: string;
  properties: {
    name: string;
    type: TableColumnType;
    /** Status options carry a group and take its color. */
    options?: { name: string; color?: OptionColor; group?: StatusGroup }[];
    numberFormat?: NumberFormat;
  }[];
  /** Values by property name: option names, "YYYY-MM-DD" dates, numbers, booleans or text. */
  rows: { title: string; values: Record<string, string | number | boolean | string[]> }[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

const DAY = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const NAMED = new RegExp(`^(?:[A-Za-z]{3,9},? )?([A-Za-z]{3,9})\\.? (${DAY}),? (\\d{4})$`);
const NAMED_DAY_FIRST = new RegExp(`^(?:[A-Za-z]{3,9},? )?(${DAY}) (?:de )?([A-Za-z]{3,9})\\.?,? (?:de )?(\\d{4})$`);
const NUMBERS = /^(\d{1,2})(?:\/(\d{1,2})\/(\d{4}|\d{2})|\.(\d{1,2})\.(\d{4})|-(\d{1,2})-(\d{4}))$/;
// "enero", "abril", "agosto" and "diciembre" differ from English in their first three letters.
const MONTHS_ES: Record<string, number> = { ene: 0, abr: 3, ago: 7, dic: 11 };

/** A time at the end of a date: "3:00 PM", "15:00", "15:00:30". */
const TIME = /[ ,T]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:\s*([AaPp])\.?[Mm]\.?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** Whether a column's "24/12/2026"s start with the day. "01/02/2026" alone doesn't say, and is January 2. */
export function isDayFirst(values: string[]): boolean {
  let day = false;
  for (const v of values)
    for (const part of v.split("→")) {
      const n = NUMBERS.exec(part.trim().replace(TIME, ""));
      if (!n) continue;
      const second = Number(n[2] ?? n[4] ?? n[6]);
      if (second > 12) return false;
      if (Number(n[1]) > 12) day = true;
    }
  return day;
}

/**
 * A date as people and other apps write it, as "YYYY-MM-DD[THH:MM]"; null when
 * it isn't one: "2027-09-20 14:30", "September 20, 2027 3:00 PM", "20 Sep 2027",
 * "9/20/2027" (or "20/9/2027" with `dayFirst`), and two of them with → between
 * for a range.
 */
export function parseDateText(raw: string, dayFirst = false): string | null {
  // ends a time with its zone: "3:00 PM (AST)".
  const s = raw.trim().replace(/^@/, "").replace(/\s*\([A-Za-z0-9:+-]{1,9}\)$/, "");
  if (s.includes("→")) {
    const [a, b, ...more] = s.split(/\s*→\s*/);
    const start = parseDateText(a!, dayFirst);
    const end = b && !more.length ? parseDateText(b, dayFirst) : null;
    return start && end && end.slice(0, 10) >= start.slice(0, 10) ? `${start}/${end}` : null;
  }
  const t = TIME.exec(s);
  const text = t ? s.slice(0, t.index) : s;
  let y: number, m: number, d: number;
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  const named = iso ? null : NAMED.exec(text);
  const other = iso || named ? null : NAMED_DAY_FIRST.exec(text);
  const numbers = iso || named || other ? null : NUMBERS.exec(text);
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (named || other) {
    const word = (named ? named[1]! : other![2]!).slice(0, 3).toLowerCase();
    m = (MONTHS_ES[word] ?? MONTHS.indexOf(word)) + 1;
    d = parseInt(named ? named[2]! : other![1]!, 10);
    y = Number((named ?? other)![3]);
  } else if (numbers) {
    const [a, b] = [Number(numbers[1]), Number(numbers[2] ?? numbers[4] ?? numbers[6])];
    [m, d] = dayFirst ? [b, a] : [a, b];
    y = Number(numbers[3] ?? numbers[5] ?? numbers[7]);
    if (y < 100) y += 2000;
  } else return null;
  if (m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  const day = `${y}-${pad(m)}-${pad(d)}`;
  if (!t) return day;
  let hour = Number(t[1]);
  if (t[3]) hour = (hour % 12) + (/p/i.test(t[3]) ? 12 : 0);
  if (hour > 23 || Number(t[2]) > 59) return null;
  // Midnight with no AM or PM is how other apps write a day without a time.
  return hour === 0 && t[2] === "00" && !t[3] ? day : `${day}T${pad(hour)}:${t[2]}`;
}

export const TRUE = /^(yes|true|✅|☑️|✔️?|\[x\]|done|sí|si)$/i;
export const FALSE = /^(no|false|❌|⬜|☐|\[ \]|)$/i;
const URL_RE = /^https?:\/\/\S+$/i;
const PHONE_HEADER = /phone|\btel\b|mobile|\bcell\b|tel[eé]fono|celular/i;
const PHONE_RE = /^[+(\d][\d\s().+-]{5,}(?:\s*(?:x|ext\.?)\s*\d+)?$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INDEX_HEADER = /^(#|no\.?|n[º°o]|num(ber)?|index|id)?$/i;

/** Distinct values in first-seen order, compared without case. */
function distinct(values: string[]): string[] {
  const seen = new Map<string, string>();
  for (const v of values) if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  return [...seen.values()];
}

/** Short values that repeat, few enough to be choices rather than free text. */
function looksLikeChoices(values: string[], rowCount: number): boolean {
  if (!values.length || values.some((v) => v.length > 40)) return false;
  const kinds = distinct(values).length;
  if (kinds > 20) return false;
  // One value in every filled cell is a choice once there are a few rows;
  // otherwise some value must repeat and the kinds stay well under the rows.
  return rowCount >= 3 && kinds < values.length && kinds <= Math.max(1, Math.ceil(values.length * 0.6));
}

/** What a column holds, from its name and its cells ("" for an empty one). */
export function columnType(header: string, values: string[], rowCount: number): TableColumnType {
  const filled = values.filter((v) => v !== "");
  if (!filled.length) {
    if (/date|fecha|due|deadline|when|day|cuando/i.test(header)) return "date";
    if (/url|link|enlace|website|web/i.test(header)) return "url";
    if (/e-?mail|correo/i.test(header)) return "email";
    return "text";
  }
  if (PHONE_HEADER.test(header) && filled.every((v) => PHONE_RE.test(v))) return "phone";
  const dayFirst = isDayFirst(filled);
  if (filled.every((v) => parseDateText(v, dayFirst))) return "date";
  if (filled.every((v) => TRUE.test(v) || FALSE.test(v)) && filled.some((v) => TRUE.test(v)) && !filled.every((v) => /^(done|sí|si)$/i.test(v)))
    return "checkbox";
  // A zip code or an account number isn't an amount: as a number it would lose its zeros or its last digits.
  if (filled.every((v) => parseNumberText(v)) && !filled.some((v) => /^0\d/.test(v) || /\d{16}/.test(v))) return "number";
  if (filled.every((v) => URL_RE.test(v))) return "url";
  if (filled.every((v) => EMAIL_RE.test(v))) return "email";
  if (/^(status|estado|stage|etapa|state)$/i.test(header.trim()) && distinct(filled).length <= 20 && filled.every((v) => v.length <= 40))
    return "status";
  // "A, B" lists whose items repeat across cells are tags; the same list over and over is one choice.
  if (filled.some((v) => v.includes(","))) {
    const cells = distinct(filled).map((v) => distinct(v.split(/\s*,\s*/).filter(Boolean)));
    const items = filled.flatMap((v) => v.split(/\s*,\s*/)).filter(Boolean);
    const shared = distinct(cells.flat()).length < cells.flat().length;
    if (shared && looksLikeChoices(items, rowCount)) return "multi_select";
  }
  if (looksLikeChoices(filled, rowCount)) return "select";
  return "text";
}

/** A column of 1, 2, 3… (a "#" column): the row's place, which a database keeps on its own. */
function isIndexColumn(header: string, values: string[]): boolean {
  if (!INDEX_HEADER.test(header.trim())) return false;
  const filled = values.filter((v) => v !== "");
  return filled.length > 0 && filled.every((v, i) => v.replace(/\.$/, "") === String(i + 1)) && filled.length === values.length;
}

/** The format a column of numbers is written in: its currency or percent, else commas if any has them. */
export function formatOf(values: string[]): NumberFormat | undefined {
  const formats = values.map((v) => parseNumberText(v)?.format).filter((f): f is NumberFormat => !!f);
  return formats.find((f) => f !== "number" && f !== "number_with_commas") ?? formats.find((f) => f === "number_with_commas");
}

/**
 * Read a table (rows of cell text, the first row as the header) as a database:
 * column names, types and options, and each row's title and values.
 */
export function tableToDatabase(cells: string[][]): TableDatabase {
  const width = Math.max(0, ...cells.map((r) => r.length));
  const grid = cells.map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").replace(/\s+/g, " ").trim()));
  const [head = [], ...body] = grid;
  const rows = body.filter((r) => r.some((c) => c !== ""));

  // Names: the header's, "Column 2" for a blank one, and unique.
  const used = new Set<string>();
  const names = Array.from({ length: width }, (_, i) => {
    const base = head[i] || `Column ${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
  const column = (i: number) => rows.map((r) => r[i]!);

  let columns = names.map((_, i) => i);
  if (columns.length > 1) columns = columns.filter((i) => !isIndexColumn(head[i] ?? "", column(i)));
  const types = new Map(columns.map((i) => [i, columnType(names[i]!, column(i), rows.length)]));
  const dayFirst = columns.filter((i) => isDayFirst(column(i)));
  // The title is the first column of words: not numbers, dates or choices.
  const titleCol = columns.find((i) => types.get(i) === "text") ?? columns[0] ?? 0;
  const others = columns.filter((i) => i !== titleCol);

  const properties: TableDatabase["properties"] = others.map((i) => {
    const type = types.get(i)!;
    const name = names[i]!;
    const values = column(i).filter((v) => v !== "");
    if (type === "select" || type === "status" || type === "multi_select") {
      const all = type === "multi_select" ? values.flatMap((v) => v.split(/\s*,\s*/)).filter(Boolean) : values;
      const options = distinct(all).map((o, n) =>
        type === "status" ? { name: o, group: guessStatusGroup(o) } : { name: o, color: AUTO_COLORS[n % AUTO_COLORS.length]! },
      );
      return { name, type, options };
    }
    if (type === "number") {
      const numberFormat = formatOf(values);
      return numberFormat ? { name, type, numberFormat } : { name, type };
    }
    return { name, type };
  });

  return {
    titleName: head[titleCol] || "Name",
    properties,
    rows: rows.map((r) => {
      const values: TableDatabase["rows"][number]["values"] = {};
      others.forEach((i, n) => {
        const raw = r[i]!;
        const prop = properties[n]!;
        if (raw === "") return;
        if (prop.type === "date") values[prop.name] = parseDateText(raw, dayFirst.includes(i))!;
        else if (prop.type === "number") values[prop.name] = parseNumberText(raw)!.value;
        else if (prop.type === "checkbox") values[prop.name] = TRUE.test(raw);
        else if (prop.type === "multi_select") values[prop.name] = raw.split(/\s*,\s*/).filter(Boolean);
        else values[prop.name] = raw;
      });
      return { title: r[titleCol] ?? "", values };
    }),
  };
}
