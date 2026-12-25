import {
  formatId,
  formulaConfig,
  idPrefix,
  rollupConfig,
  rollupKind,
  type FormulaType,
  type PropertyConfig,
  type PropertyType,
  type SelectOption,
} from "./dbschema.ts";
import { filesOf } from "./dbfiles.ts";
import { placeLabel } from "./place.ts";

// ── Formulas ─────────────────────────────────────────────────────────────────
// A formula property computes a value per row from the row's other properties,
// in formula 2.0 language: prop("Points") * 2, if(prop("Done"), "✅", ""),
// dateBetween(prop("Due"), now(), "days"), prop("Tags").length() and so on.
// The expression is tokenized, parsed and type-checked here (no eval, nothing
// from the expression ever runs as code), then evaluated row by row. The server
// runs it on read like a rollup, so agents get the values; the app runs the same
// code as values change, so a formula updates the moment a cell does.
//
// Dates have no time zone in the language: a stored day or day-and-time is read
// as wall-clock time, and instants (created time, now()) are turned into this
// machine's wall-clock time first, so day arithmetic never trips over DST.

const MAX_EXPRESSION = 5000;
const MAX_DEPTH = 100;
const MAX_STEPS = 50_000;
const MAX_TEXT = 10_000;

export class FormulaError extends Error {
  /** Where in the expression the problem is (a character offset), when known. */
  at?: number;
  constructor(message: string, at?: number) {
    super(message);
    this.at = at;
  }
}

// ── Tokens ───────────────────────────────────────────────────────────────────

type Token =
  | { k: "num"; v: number; at: number }
  | { k: "str"; v: string; at: number }
  | { k: "id"; v: string; at: number }
  | { k: "op"; v: string; at: number }
  | { k: "end"; at: number };

const OPS = ["==", "!=", ">=", "<=", "&&", "||", "+", "-", "*", "/", "%", "^", ">", "<", "!", "?", ":", ",", "(", ")", ".", "[", "]", "="];

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i))!;
      out.push({ k: "num", v: Number(m[0]), at: i });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'" || c === "“" || c === "”") {
      const close = c === "“" ? "”" : c;
      let s = "";
      let j = i + 1;
      for (; j < src.length && src[j] !== close && !(close === "”" && src[j] === '"'); j++) {
        if (src[j] === "\\" && j + 1 < src.length) {
          const e = src[++j]!;
          s += e === "n" ? "\n" : e === "t" ? "\t" : e;
        } else s += src[j];
      }
      if (j >= src.length) throw new FormulaError("This text is missing its closing quote", i);
      out.push({ k: "str", v: s, at: i });
      i = j + 1;
      continue;
    }
    const id = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(src.slice(i));
    if (id) {
      out.push({ k: "id", v: id[0], at: i });
      i += id[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new FormulaError(`Unexpected "${c}"`, i);
    if (op === "=") throw new FormulaError('Use == to compare (a single = isn\'t an operator)', i);
    out.push({ k: "op", v: op, at: i });
    i += op.length;
  }
  out.push({ k: "end", at: src.length });
  return out;
}

// ── Syntax tree ──────────────────────────────────────────────────────────────

type Node =
  | { k: "num"; v: number; at: number }
  | { k: "str"; v: string; at: number }
  | { k: "bool"; v: boolean; at: number }
  | { k: "prop"; name: string; at: number }
  | { k: "var"; name: string; at: number }
  | { k: "list"; items: Node[]; at: number }
  | { k: "call"; name: string; args: Node[]; at: number }
  | { k: "un"; op: string; x: Node; at: number }
  | { k: "bin"; op: string; a: Node; b: Node; at: number }
  | { k: "tern"; c: Node; a: Node; b: Node; at: number };

const BINARY: Record<string, number> = {
  "||": 2,
  or: 2,
  "&&": 3,
  and: 3,
  "==": 4,
  "!=": 4,
  ">": 5,
  "<": 5,
  ">=": 5,
  "<=": 5,
  "+": 6,
  "-": 6,
  "*": 7,
  "/": 7,
  "%": 7,
  "^": 8,
};

function parse(src: string): Node {
  if (src.length > MAX_EXPRESSION) throw new FormulaError(`A formula can be at most ${MAX_EXPRESSION} characters`);
  const toks = tokenize(src);
  let p = 0;
  let depth = 0;
  const peek = () => toks[p]!;
  const isOp = (v: string) => {
    const t = peek();
    return (t.k === "op" || t.k === "id") && t.v === v;
  };
  const expect = (v: string, what: string) => {
    if (!isOp(v)) {
      const t = peek();
      throw new FormulaError(t.k === "end" ? `Missing ${what}` : `Expected ${what} here`, t.at);
    }
    p++;
  };
  const describe = (t: Token) => (t.k === "end" ? "the end" : t.k === "str" ? `"${t.v}"` : `"${String(t.v)}"`);

  const args = (): Node[] => {
    const list: Node[] = [];
    if (isOp(")")) {
      p++;
      return list;
    }
    for (;;) {
      list.push(expr(0));
      if (isOp(",")) {
        p++;
        continue;
      }
      expect(")", "a closing )");
      return list;
    }
  };

  const primary = (): Node => {
    const t = peek();
    p++;
    if (t.k === "num") return { k: "num", v: t.v, at: t.at };
    if (t.k === "str") return { k: "str", v: t.v, at: t.at };
    if (t.k === "op" && t.v === "(") {
      const inner = expr(0);
      expect(")", "a closing )");
      return inner;
    }
    if (t.k === "op" && t.v === "[") {
      const items: Node[] = [];
      if (!isOp("]"))
        for (;;) {
          items.push(expr(0));
          if (isOp(",")) {
            p++;
            continue;
          }
          break;
        }
      expect("]", "a closing ]");
      return { k: "list", items, at: t.at };
    }
    if (t.k === "id") {
      if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v === "true", at: t.at };
      if (isOp("(")) {
        p++;
        const a = args();
        if (t.v === "prop") {
          if (a.length !== 1 || a[0]!.k !== "str") throw new FormulaError('prop() takes a property name in quotes, like prop("Points")', t.at);
          return { k: "prop", name: a[0].v, at: t.at };
        }
        return { k: "call", name: t.v, args: a, at: t.at };
      }
      return { k: "var", name: t.v, at: t.at };
    }
    throw new FormulaError(t.k === "end" ? "The formula ends too soon" : `Unexpected ${describe(t)}`, t.at);
  };

  const postfix = (): Node => {
    let node = primary();
    while (isOp(".")) {
      p++;
      const t = peek();
      if (t.k !== "id") throw new FormulaError("Expected a function name after the dot", t.at);
      p++;
      let rest: Node[] = [];
      if (isOp("(")) {
        p++;
        rest = args();
      }
      node = { k: "call", name: t.v, args: [node, ...rest], at: t.at };
    }
    return node;
  };

  const unary = (): Node => {
    const t = peek();
    if ((t.k === "op" && (t.v === "-" || t.v === "!" || t.v === "+")) || (t.k === "id" && t.v === "not" && !(toks[p + 1]?.k === "op" && (toks[p + 1] as { v: string }).v === "("))) {
      p++;
      const x = expr(8);
      return t.v === "+" ? x : { k: "un", op: t.v === "not" ? "!" : t.v, x, at: t.at };
    }
    return postfix();
  };

  function expr(min: number): Node {
    if (++depth > MAX_DEPTH) throw new FormulaError("This formula is nested too deeply", peek().at);
    let left = unary();
    for (;;) {
      const t = peek();
      if (t.k === "op" && t.v === "?" && min <= 1) {
        p++;
        const a = expr(0);
        expect(":", "the : of a ? : choice");
        const b = expr(1);
        left = { k: "tern", c: left, a, b, at: t.at };
        continue;
      }
      const word = t.k === "op" || t.k === "id" ? t.v : "";
      const prec = Object.hasOwn(BINARY, word) ? BINARY[word]! : -1;
      if (prec < 0 || prec < min) break;
      p++;
      // ^ groups to the right (2^3^2 is 2^9); everything else to the left.
      const right = expr(word === "^" ? prec : prec + 1);
      const op = word === "or" ? "||" : word === "and" ? "&&" : word;
      left = { k: "bin", op, a: left, b: right, at: t.at };
    }
    depth--;
    return left;
  }

  const root = expr(0);
  const rest = peek();
  if (rest.k !== "end") throw new FormulaError(`Unexpected ${describe(rest)}`, rest.at);
  return root;
}

// ── Types ────────────────────────────────────────────────────────────────────

type Kind = "number" | "text" | "boolean" | "date" | "list" | "any";
interface T {
  t: Kind;
  /** A list's item type. */
  of?: T;
  /** The "" literal, which an if() may use for "nothing" next to any other type. */
  blank?: boolean;
}
const NUM: T = { t: "number" };
const TEXT: T = { t: "text" };
const BOOL: T = { t: "boolean" };
const DATE: T = { t: "date" };
const ANY: T = { t: "any" };
const listOf = (of: T = ANY): T => ({ t: "list", of });

const NAMES: Record<Kind, string> = { number: "a number", text: "text", boolean: "a checkbox (true / false)", date: "a date", list: "a list", any: "a value" };
const typeName = (t: T) => NAMES[t.t];

// ── Values ───────────────────────────────────────────────────────────────────

/** A date: wall-clock milliseconds (read as UTC fields), and whether it has a time of day. */
export class FDate {
  readonly ms: number;
  readonly time: boolean;
  /** A date range's end (a date property with End date on); the date itself is the start. */
  readonly end: FDate | null;
  constructor(ms: number, time: boolean, end: FDate | null = null) {
    this.ms = ms;
    this.time = time;
    this.end = end;
  }
}
type Val = number | string | boolean | FDate | Val[] | null;

const DAY = 86_400_000;
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** An instant as this machine's wall-clock time. */
const wallClock = (d: Date) => d.getTime() - d.getTimezoneOffset() * 60_000;

/** A stored date ("2026-10-18", "2026-10-18T09:30", a range "start/end") or an instant ("…Z") as a formula date. */
export function readDate(v: unknown): FDate | null {
  if (typeof v !== "string") return null;
  // A range reads as its start, carrying its end for dateEnd().
  const slash = v.indexOf("/");
  if (slash > 0) {
    const start = readDate(v.slice(0, slash));
    const end = readDate(v.slice(slash + 1));
    return start && end ? new FDate(start.ms, start.time, end) : start;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(v);
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    return new FDate(Date.UTC(+y!, +mo! - 1, +d!, +(h ?? 0), +(mi ?? 0), +(s ?? 0)), h !== undefined);
  }
  const t = new Date(v);
  return Number.isNaN(t.getTime()) ? null : new FDate(wallClock(t), true);
}

/** A formula date as a date property stores it: a day, or a day and a time. */
function writeDate(d: FDate): string {
  const x = new Date(d.ms);
  const day = `${pad(x.getUTCFullYear(), 4)}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`;
  return d.time ? `${day}T${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}` : day;
}

const clean = (n: number) => (Number.isInteger(n) ? n : Number(n.toPrecision(15)));

/** Any value as text, the way format() and "Total: " + x write it. */
function toText(v: Val): string {
  if (v === null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(clean(v)) : "";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (v instanceof FDate) return formatDate(v, v.time ? "MMMM D, YYYY h:mm A" : "MMMM D, YYYY");
  if (Array.isArray(v)) return v.map(toText).join(", ");
  return v;
}

const isEmptyVal = (v: Val) => v === null || v === "" || v === 0 || v === false || (Array.isArray(v) && !v.length);
const truthy = (v: Val) => (typeof v === "boolean" ? v : !isEmptyVal(v));

function equal(a: Val, b: Val): boolean {
  if (a instanceof FDate && b instanceof FDate) return a.ms === b.ms;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]!));
  return a === b;
}

function compare(a: Val, b: Val): number | null {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (a instanceof FDate && b instanceof FDate) return a.ms - b.ms;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return null;
}

// ── Dates ────────────────────────────────────────────────────────────────────

const UNITS: Record<string, string> = {
  year: "years",
  years: "years",
  quarter: "quarters",
  quarters: "quarters",
  month: "months",
  months: "months",
  week: "weeks",
  weeks: "weeks",
  day: "days",
  days: "days",
  hour: "hours",
  hours: "hours",
  minute: "minutes",
  minutes: "minutes",
  second: "seconds",
  seconds: "seconds",
  millisecond: "milliseconds",
  milliseconds: "milliseconds",
};
const UNIT_MS: Record<string, number> = { weeks: 7 * DAY, days: DAY, hours: 3_600_000, minutes: 60_000, seconds: 1000, milliseconds: 1 };

function unitOf(raw: Val, at: number): string {
  const u = UNITS[String(raw).toLowerCase()];
  if (!u) throw new FormulaError(`"${toText(raw)}" isn't a date unit. Use years, quarters, months, weeks, days, hours, minutes, seconds or milliseconds`, at);
  return u;
}

/** Add whole months, keeping the day of the month or the month's last day (Jan 31 + 1 month = Feb 28). */
function addMonths(d: FDate, n: number): FDate {
  const x = new Date(d.ms);
  const target = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + n, 1, x.getUTCHours(), x.getUTCMinutes(), x.getUTCSeconds(), x.getUTCMilliseconds()));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(x.getUTCDate(), last));
  return new FDate(target.getTime(), d.time);
}

function dateAdd(d: FDate, n: number, unit: string): FDate {
  const whole = Math.trunc(n);
  if (unit === "years") return addMonths(d, whole * 12);
  if (unit === "quarters") return addMonths(d, whole * 3);
  if (unit === "months") return addMonths(d, whole);
  const ms = n * UNIT_MS[unit]!;
  return new FDate(d.ms + ms, d.time || unit === "hours" || unit === "minutes" || unit === "seconds" || unit === "milliseconds");
}

/** a − b in whole units, rounded toward zero (dateBetween counts). */
function dateBetween(a: FDate, b: FDate, unit: string): number {
  const months = unit === "years" ? 12 : unit === "quarters" ? 3 : unit === "months" ? 1 : 0;
  if (!months) return Math.trunc((a.ms - b.ms) / UNIT_MS[unit]!) || 0;
  const xa = new Date(a.ms);
  const xb = new Date(b.ms);
  let whole = (xa.getUTCFullYear() - xb.getUTCFullYear()) * 12 + (xa.getUTCMonth() - xb.getUTCMonth());
  const anchor = addMonths(b, whole).ms;
  if (whole > 0 && anchor > a.ms) whole--;
  else if (whole < 0 && anchor < a.ms) whole++;
  return Math.trunc(whole / months) || 0;
}

/** ISO week number (weeks start on Monday; week 1 holds the year's first Thursday). */
function isoWeek(d: FDate): number {
  const x = new Date(d.ms);
  const day = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
  const dow = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - dow);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return Math.ceil(((day.getTime() - yearStart) / DAY + 1) / 7);
}

const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
};

/** formatDate tokens (Moment's): YYYY, MMMM, MMM, MM, M, DD, D, Do, dddd, ddd, HH, H, hh, h, mm, ss, A, a, Q, W, X, x; [text] stays as is. */
function formatDate(d: FDate, fmt: string): string {
  const x = new Date(d.ms);
  const y = x.getUTCFullYear();
  const mo = x.getUTCMonth();
  const day = x.getUTCDate();
  const h = x.getUTCHours();
  const mi = x.getUTCMinutes();
  const s = x.getUTCSeconds();
  const dow = x.getUTCDay();
  const h12 = h % 12 || 12;
  const tokens: Record<string, () => string> = {
    YYYY: () => pad(y, 4),
    YY: () => pad(y % 100),
    MMMM: () => MONTHS[mo]!,
    MMM: () => MONTHS[mo]!.slice(0, 3),
    MM: () => pad(mo + 1),
    M: () => String(mo + 1),
    Do: () => ordinal(day),
    DD: () => pad(day),
    D: () => String(day),
    dddd: () => WEEKDAYS[dow]!,
    ddd: () => WEEKDAYS[dow]!.slice(0, 3),
    dd: () => WEEKDAYS[dow]!.slice(0, 2),
    d: () => String(dow),
    HH: () => pad(h),
    H: () => String(h),
    hh: () => pad(h12),
    h: () => String(h12),
    mm: () => pad(mi),
    m: () => String(mi),
    ss: () => pad(s),
    s: () => String(s),
    A: () => (h < 12 ? "AM" : "PM"),
    a: () => (h < 12 ? "am" : "pm"),
    Q: () => String(Math.floor(mo / 3) + 1),
    WW: () => pad(isoWeek(d)),
    W: () => String(isoWeek(d)),
    X: () => String(Math.floor(toInstant(d) / 1000)),
    x: () => String(toInstant(d)),
  };
  return fmt.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|A|a|Q|WW|W|X|x/g, (tok, literal: string | undefined) =>
    literal !== undefined ? literal : tokens[tok]!(),
  );
}

/** A wall-clock date back to a real instant on this machine (for timestamp()). */
function toInstant(d: FDate): number {
  const guess = new Date(d.ms);
  return d.ms + guess.getTimezoneOffset() * 60_000;
}

// ── Regular expressions ──────────────────────────────────────────────────────
// test, match and replace take a pattern. Patterns come from
// people and agents, so the dangerous shapes (a repeated group that itself
// repeats, back-references) are refused rather than risk a pattern that never
// finishes, and the text searched is capped.

function regex(pattern: Val, flags: string, at: number): RegExp {
  const src = toText(pattern);
  if (src.length > 200) throw new FormulaError("That pattern is too long (200 characters at most)", at);
  if (/\\[1-9]|\\k</.test(src) || /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*[+*{]/.test(src))
    throw new FormulaError("That pattern repeats a repeated group, which can take forever; simplify it", at);
  try {
    return new RegExp(src, flags);
  } catch {
    throw new FormulaError(`"${src}" isn't a valid pattern`, at);
  }
}

// ── Functions ────────────────────────────────────────────────────────────────

interface RunCtx {
  steps: number;
  now: Date;
  rowId: string;
}

interface Fn {
  /** Argument kinds; "?" marks optional, "..." a repeating last argument. */
  args: string[];
  ret: T | ((args: T[]) => T);
  run: (a: Val[], cx: RunCtx, at: number) => Val;
  /** Return empty when a required argument is empty (most number and date functions). */
  emptyIn?: boolean;
  hint: string;
}

const num1 = (f: (n: number) => number, hint: string): Fn => ({ args: ["number"], ret: NUM, run: (a) => f(a[0] as number), emptyIn: true, hint });
const text1 = (f: (s: string) => Val, ret: T, hint: string): Fn => ({ args: ["text"], ret, run: (a) => f(toText(a[0]!)), hint });
const datePart = (f: (x: Date, d: FDate) => number, hint: string): Fn => ({
  args: ["date"],
  ret: NUM,
  run: (a) => f(new Date((a[0] as FDate).ms), a[0] as FDate),
  emptyIn: true,
  hint,
});
const flatNums = (a: Val[]) => a.flat(Infinity as 1).filter((v): v is number => typeof v === "number");
const itemOf = (t: T): T => (t.t === "list" ? (t.of ?? ANY) : t);
const sameAsFirst = (ts: T[]) => ts[0] ?? ANY;
const capText = (s: string) => {
  if (s.length > MAX_TEXT) throw new FormulaError(`The text grew past ${MAX_TEXT} characters`);
  return s;
};

const FUNCTIONS: Record<string, Fn> = {
  // Logic
  not: { args: ["any"], ret: BOOL, run: (a) => !truthy(a[0]!), hint: "not(value): true when the value is false or empty" },
  empty: { args: ["any?"], ret: BOOL, run: (a) => a.length === 0 || isEmptyVal(a[0]!), hint: "empty(value): true for an empty value, 0, \"\", false or []" },
  equal: { args: ["any", "any"], ret: BOOL, run: (a) => equal(a[0]!, a[1]!), hint: "equal(a, b): same as a == b" },
  unequal: { args: ["any", "any"], ret: BOOL, run: (a) => !equal(a[0]!, a[1]!), hint: "unequal(a, b): same as a != b" },
  // Numbers
  add: { args: ["number|text", "number|text"], ret: (ts) => (ts.some((t) => t.t === "text") ? TEXT : NUM), run: (a) => plus(a[0]!, a[1]!), hint: "add(a, b): same as a + b" },
  subtract: { args: ["number", "number"], ret: NUM, run: (a) => minus(a[0]!, a[1]!), hint: "subtract(a, b): same as a - b" },
  multiply: { args: ["number", "number"], ret: NUM, run: (a) => (a[0] as number) * (a[1] as number), emptyIn: true, hint: "multiply(a, b): same as a * b" },
  divide: { args: ["number", "number"], ret: NUM, run: (a) => (a[0] as number) / (a[1] as number), emptyIn: true, hint: "divide(a, b): same as a / b" },
  mod: { args: ["number", "number"], ret: NUM, run: (a) => (a[0] as number) % (a[1] as number), emptyIn: true, hint: "mod(a, b): the remainder of a / b" },
  pow: { args: ["number", "number"], ret: NUM, run: (a) => (a[0] as number) ** (a[1] as number), emptyIn: true, hint: "pow(a, b): a to the power b" },
  abs: num1(Math.abs, "abs(n): n without its sign"),
  ceil: num1(Math.ceil, "ceil(n): n rounded up"),
  floor: num1(Math.floor, "floor(n): n rounded down"),
  sqrt: num1(Math.sqrt, "sqrt(n): square root"),
  cbrt: num1(Math.cbrt, "cbrt(n): cube root"),
  exp: num1(Math.exp, "exp(n): e to the power n"),
  ln: num1(Math.log, "ln(n): natural logarithm"),
  log10: num1(Math.log10, "log10(n): base-10 logarithm"),
  log2: num1(Math.log2, "log2(n): base-2 logarithm"),
  sign: num1(Math.sign, "sign(n): 1, -1 or 0"),
  round: {
    args: ["number", "number?"],
    ret: NUM,
    run: (a) => {
      const f = 10 ** Math.max(0, Math.min(10, Math.trunc((a[1] as number | undefined) ?? 0)));
      return Math.round((a[0] as number) * f) / f;
    },
    emptyIn: true,
    hint: "round(n, places?): n rounded to whole numbers, or to that many decimal places",
  },
  min: { args: ["number|list..."], ret: NUM, run: (a) => (flatNums(a).length ? Math.min(...flatNums(a)) : null), hint: "min(a, b, …): the smallest number" },
  max: { args: ["number|list..."], ret: NUM, run: (a) => (flatNums(a).length ? Math.max(...flatNums(a)) : null), hint: "max(a, b, …): the largest number" },
  sum: { args: ["number|list..."], ret: NUM, run: (a) => flatNums(a).reduce((x, y) => x + y, 0), hint: "sum(a, b, …): the numbers added up" },
  mean: {
    args: ["number|list..."],
    ret: NUM,
    run: (a) => {
      const n = flatNums(a);
      return n.length ? n.reduce((x, y) => x + y, 0) / n.length : null;
    },
    hint: "mean(a, b, …): the average",
  },
  median: {
    args: ["number|list..."],
    ret: NUM,
    run: (a) => {
      const n = flatNums(a).sort((x, y) => x - y);
      if (!n.length) return null;
      const mid = Math.floor(n.length / 2);
      return n.length % 2 ? n[mid]! : (n[mid - 1]! + n[mid]!) / 2;
    },
    hint: "median(a, b, …): the middle number",
  },
  pi: { args: [], ret: NUM, run: () => Math.PI, hint: "pi(): 3.14159…" },
  e: { args: [], ret: NUM, run: () => Math.E, hint: "e(): 2.71828…" },
  toNumber: {
    args: ["any"],
    ret: NUM,
    run: (a) => {
      const v = a[0]!;
      if (typeof v === "number") return v;
      if (typeof v === "boolean") return v ? 1 : 0;
      if (v instanceof FDate) return toInstant(v);
      const s = toText(v).trim().replace(/,/g, "");
      const n = s === "" ? NaN : Number(s);
      return Number.isFinite(n) ? n : Number.isFinite(parseFloat(s)) ? parseFloat(s) : null;
    },
    hint: "toNumber(value): text as a number (\"42\" → 42), true as 1, a date as its timestamp",
  },
  // Text
  format: { args: ["any"], ret: TEXT, run: (a) => toText(a[0]!), hint: "format(value): any value as text" },
  length: {
    args: ["text|list"],
    ret: NUM,
    run: (a) => (Array.isArray(a[0]) ? a[0].length : toText(a[0]!).length),
    hint: "length(text or list): how many characters, or how many items",
  },
  lower: text1((s) => s.toLowerCase(), TEXT, "lower(text): lowercase"),
  upper: text1((s) => s.toUpperCase(), TEXT, "upper(text): uppercase"),
  trim: text1((s) => s.trim(), TEXT, "trim(text): without spaces at either end"),
  substring: {
    args: ["text", "number", "number?"],
    ret: TEXT,
    run: (a) => toText(a[0]!).substring(Number(a[1] ?? 0), a[2] === undefined || a[2] === null ? undefined : Number(a[2])),
    hint: "substring(text, start, end?): the characters from start up to (not including) end",
  },
  contains: {
    args: ["text|list", "any"],
    ret: BOOL,
    run: (a) => (Array.isArray(a[0]) ? a[0].some((x) => equal(x, a[1]!) || toText(x) === toText(a[1]!)) : toText(a[0]!).includes(toText(a[1]!))),
    hint: "contains(text, search): whether the text includes it (or a list has it)",
  },
  test: {
    args: ["text", "text"],
    ret: BOOL,
    run: (a, _cx, at) => regex(a[1]!, "", at).test(toText(a[0]!).slice(0, MAX_TEXT)),
    hint: "test(text, pattern): whether the text matches a regular expression",
  },
  match: {
    args: ["text", "text"],
    ret: listOf(TEXT),
    run: (a, _cx, at) => toText(a[0]!).slice(0, MAX_TEXT).match(regex(a[1]!, "g", at)) ?? [],
    hint: "match(text, pattern): every match of a regular expression, as a list",
  },
  replace: {
    args: ["text", "text", "text?"],
    ret: TEXT,
    run: (a, _cx, at) => toText(a[0]!).slice(0, MAX_TEXT).replace(regex(a[1]!, "", at), toText(a[2] ?? "")),
    hint: "replace(text, pattern, replacement): replace the first match",
  },
  replaceAll: {
    args: ["text", "text", "text?"],
    ret: TEXT,
    run: (a, _cx, at) => toText(a[0]!).slice(0, MAX_TEXT).replace(regex(a[1]!, "g", at), toText(a[2] ?? "")),
    hint: "replaceAll(text, pattern, replacement): replace every match",
  },
  repeat: {
    args: ["text", "number"],
    ret: TEXT,
    run: (a) => capText(toText(a[0]!).repeat(Math.max(0, Math.min(MAX_TEXT, Math.trunc(Number(a[1]) || 0))))),
    hint: "repeat(text, times): the text repeated",
  },
  padStart: {
    args: ["text", "number", "text?"],
    ret: TEXT,
    run: (a) => toText(a[0]!).padStart(Math.min(MAX_TEXT, Number(a[1]) || 0), a[2] === undefined ? " " : toText(a[2])),
    hint: 'padStart(text, length, pad): pad the start up to a length, padStart("7", 3, "0") is "007"',
  },
  padEnd: {
    args: ["text", "number", "text?"],
    ret: TEXT,
    run: (a) => toText(a[0]!).padEnd(Math.min(MAX_TEXT, Number(a[1]) || 0), a[2] === undefined ? " " : toText(a[2])),
    hint: "padEnd(text, length, pad): pad the end up to a length",
  },
  split: {
    args: ["text", "text?"],
    ret: listOf(TEXT),
    run: (a) => toText(a[0]!).split(a[1] === undefined ? "" : toText(a[1])).slice(0, MAX_TEXT),
    hint: 'split(text, separator): the pieces between separators, as a list',
  },
  join: {
    args: ["list", "text?"],
    ret: TEXT,
    run: (a) => capText((a[0] as Val[]).map(toText).join(a[1] === undefined ? "" : toText(a[1]))),
    hint: 'join(list, separator): the items as text, join(prop("Tags"), ", ")',
  },
  concat: {
    args: ["any..."],
    ret: (ts) => (ts.length && ts.every((t) => t.t === "list") ? listOf(ts[0]!.of) : TEXT),
    run: (a) => (a.length && a.every(Array.isArray) ? (a as Val[][]).flat(1) : capText(a.map(toText).join(""))),
    hint: "concat(a, b, …): text joined together, or lists joined into one",
  },
  link: { args: ["text", "text"], ret: TEXT, run: (a) => toText(a[0]!), hint: "link(label, url): the label (links show as text here)" },
  style: { args: ["any", "text..."], ret: TEXT, run: (a) => toText(a[0]!), hint: "style(text, …): the text (styles aren't shown here)" },
  unstyle: { args: ["any", "text?"], ret: TEXT, run: (a) => toText(a[0]!), hint: "unstyle(text): the text" },
  // Dates
  now: { args: [], ret: DATE, run: (_a, cx) => new FDate(wallClock(cx.now), true), hint: "now(): the current date and time" },
  today: {
    args: [],
    ret: DATE,
    run: (_a, cx) => {
      const w = new Date(wallClock(cx.now));
      return new FDate(Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate()), false);
    },
    hint: "today(): the current date",
  },
  dateAdd: {
    args: ["date", "number", "text"],
    ret: DATE,
    run: (a, _cx, at) => dateAdd(a[0] as FDate, a[1] as number, unitOf(a[2]!, at)),
    emptyIn: true,
    hint: 'dateAdd(date, amount, unit): a later date, dateAdd(prop("Due"), 2, "weeks")',
  },
  dateSubtract: {
    args: ["date", "number", "text"],
    ret: DATE,
    run: (a, _cx, at) => dateAdd(a[0] as FDate, -(a[1] as number), unitOf(a[2]!, at)),
    emptyIn: true,
    hint: "dateSubtract(date, amount, unit): an earlier date",
  },
  dateBetween: {
    args: ["date", "date", "text"],
    ret: NUM,
    run: (a, _cx, at) => dateBetween(a[0] as FDate, a[1] as FDate, unitOf(a[2]!, at)),
    emptyIn: true,
    hint: 'dateBetween(a, b, unit): a minus b in whole units, dateBetween(prop("Due"), now(), "days")',
  },
  dateStart: {
    args: ["date"],
    ret: DATE,
    run: (a) => new FDate((a[0] as FDate).ms, (a[0] as FDate).time),
    emptyIn: true,
    hint: "dateStart(date): where a date range starts (a single date is itself)",
  },
  dateEnd: {
    args: ["date"],
    ret: DATE,
    run: (a) => (a[0] as FDate).end ?? a[0]!,
    emptyIn: true,
    hint: "dateEnd(date): where a date range ends (a single date is itself)",
  },
  formatDate: {
    args: ["date", "text?"],
    ret: TEXT,
    run: (a) => formatDate(a[0] as FDate, a[1] === undefined ? "MMMM D, YYYY" : toText(a[1])),
    emptyIn: true,
    hint: 'formatDate(date, format): the date as text, formatDate(now(), "YYYY-MM-DD") or "MMM D"',
  },
  parseDate: {
    args: ["text"],
    ret: DATE,
    run: (a) => readDate(toText(a[0]!).trim()),
    hint: 'parseDate(text): an ISO date ("2026-10-26" or "2026-10-26T09:30") as a date',
  },
  timestamp: { args: ["date"], ret: NUM, run: (a) => toInstant(a[0] as FDate), emptyIn: true, hint: "timestamp(date): milliseconds since 1970" },
  fromTimestamp: {
    args: ["number"],
    ret: DATE,
    run: (a) => new FDate(wallClock(new Date(a[0] as number)), true),
    emptyIn: true,
    hint: "fromTimestamp(ms): the date at that many milliseconds since 1970",
  },
  minute: datePart((x) => x.getUTCMinutes(), "minute(date): 0 to 59"),
  hour: datePart((x) => x.getUTCHours(), "hour(date): 0 to 23"),
  day: datePart((x) => x.getUTCDay() || 7, "day(date): day of the week, 1 (Monday) to 7 (Sunday)"),
  date: datePart((x) => x.getUTCDate(), "date(date): day of the month, 1 to 31"),
  week: datePart((_x, d) => isoWeek(d), "week(date): ISO week of the year, 1 to 53"),
  month: datePart((x) => x.getUTCMonth() + 1, "month(date): 1 (January) to 12 (December)"),
  year: datePart((x) => x.getUTCFullYear(), "year(date): the year"),
  // Lists
  at: {
    args: ["list", "number"],
    ret: (ts) => itemOf(ts[0]!),
    run: (a) => {
      const l = a[0] as Val[];
      const i = Math.trunc(Number(a[1]));
      return l[i < 0 ? l.length + i : i] ?? null;
    },
    hint: "at(list, index): the item at that position (0 is the first, -1 the last)",
  },
  first: { args: ["list"], ret: (ts) => itemOf(ts[0]!), run: (a) => (a[0] as Val[])[0] ?? null, hint: "first(list): the first item" },
  last: { args: ["list"], ret: (ts) => itemOf(ts[0]!), run: (a) => (a[0] as Val[]).at(-1) ?? null, hint: "last(list): the last item" },
  slice: {
    args: ["list|text", "number", "number?"],
    ret: sameAsFirst,
    run: (a) => (a[0] as Val[] | string).slice(Number(a[1]), a[2] === undefined || a[2] === null ? undefined : Number(a[2])),
    hint: "slice(list, start, end?): the items from start up to end",
  },
  sort: {
    args: ["list"],
    ret: sameAsFirst,
    run: (a) => [...(a[0] as Val[])].sort((x, y) => compare(x, y) ?? toText(x).localeCompare(toText(y))),
    hint: "sort(list): smallest or A first",
  },
  reverse: { args: ["list"], ret: sameAsFirst, run: (a) => [...(a[0] as Val[])].reverse(), hint: "reverse(list): last item first" },
  unique: {
    args: ["list"],
    ret: sameAsFirst,
    run: (a) => (a[0] as Val[]).filter((x, i, l) => l.findIndex((y) => equal(x, y)) === i),
    hint: "unique(list): without repeats",
  },
  includes: {
    args: ["list", "any"],
    ret: BOOL,
    run: (a) => (a[0] as Val[]).some((x) => equal(x, a[1]!)),
    hint: "includes(list, value): whether the list has it",
  },
  flat: { args: ["list"], ret: (ts) => listOf(itemOf(itemOf(ts[0]!))), run: (a) => (a[0] as Val[]).flat(1), hint: "flat(list): a list of lists as one list" },
  id: { args: [], ret: TEXT, run: (_a, cx) => cx.rowId, hint: "id(): this row's id" },
};

/** Functions that take an expression to run per item, with `current` (and `index`) set. */
const ITEM_FUNCTIONS: Record<string, string> = {
  map: "map(list, expression): each item turned into the expression's value; current is the item",
  filter: "filter(list, condition): the items where the condition is true; current is the item",
  find: "find(list, condition): the first item where the condition is true",
  findIndex: "findIndex(list, condition): the position of the first item where the condition is true",
  some: "some(list, condition): whether any item meets the condition",
  every: "every(list, condition): whether every item meets the condition",
  count: "count(list, condition?): how many items (that meet the condition)",
};

const SPECIAL: Record<string, string> = {
  if: 'if(condition, then, else): if(prop("Done"), "✅", "")',
  ifs: "ifs(condition1, value1, condition2, value2, …, else): the value of the first true condition",
  and: "and(a, b, …): true when every one is true (same as a and b)",
  or: "or(a, b, …): true when any one is true (same as a or b)",
  let: 'let(name, value, expression): name a value once and use it, let(x, prop("Points") * 2, x + 1)',
  lets: "lets(name1, value1, name2, value2, …, expression): several names at once",
  ...ITEM_FUNCTIONS,
};

/** Every function's one-line help, for the editor's reference list and the MCP tool descriptions. */
export const FORMULA_FUNCTIONS: { name: string; hint: string }[] = [
  ...Object.entries(SPECIAL).map(([name, hint]) => ({ name, hint })),
  ...Object.entries(FUNCTIONS).map(([name, f]) => ({ name, hint: f.hint })),
];

// ── Arithmetic ───────────────────────────────────────────────────────────────
// + and - treat an empty number as 0 next to a real one (prop("A") + prop("B")
// adds what's there); * / % ^ give empty when either side is empty, so a price
// times an empty quantity shows nothing rather than a misleading 0.

function plus(a: Val, b: Val): Val {
  if (typeof a === "string" || typeof b === "string") return capText(toText(a) + toText(b));
  if (a === null && b === null) return null;
  return ((a as number | null) ?? 0) + ((b as number | null) ?? 0);
}
function minus(a: Val, b: Val): Val {
  if (a === null && b === null) return null;
  return ((a as number | null) ?? 0) - ((b as number | null) ?? 0);
}

// ── Properties as the language sees them ─────────────────────────────────────

export interface FormulaProperty {
  id: string;
  name: string;
  type: PropertyType;
  options: SelectOption[];
  config?: PropertyConfig | null;
}

export interface FormulaRow {
  id: string;
  title: string;
  values: Record<string, unknown>;
}

export interface FormulaContext {
  /** What the title column is called ("Name" unless renamed). */
  titleName?: string;
  /** A member's name or a linked row's title, by id (people and relations read as names). */
  names?: (id: string) => string;
  now?: Date;
}

interface PropRef {
  t: T;
  read: (row: FormulaRow) => Val;
}

interface Compiled {
  node: Node;
  type: T;
}

/** The type a property reads as: options and people as names, relations as titles. */
function propType(p: FormulaProperty, formulaType: (p: FormulaProperty) => T): T {
  switch (p.type) {
    case "number":
      return NUM;
    case "checkbox":
      return BOOL;
    case "date":
    case "created_time":
    case "last_edited_time":
      return DATE;
    case "multi_select":
    case "person":
    case "files":
    case "relation":
      return listOf(TEXT);
    case "rollup": {
      const kind = rollupKind(rollupConfig(p)?.function ?? "show_original");
      return kind === "number" ? NUM : kind === "date" ? DATE : listOf(TEXT);
    }
    case "formula":
      return formulaType(p);
    default:
      return TEXT;
  }
}

function readProp(p: FormulaProperty, v: unknown, names: (id: string) => string): Val {
  const option = (id: unknown) => p.options.find((o) => o.id === id)?.name ?? "";
  switch (p.type) {
    case "number":
      return typeof v === "number" ? v : null;
    case "checkbox":
      return v === true;
    case "date":
    case "created_time":
    case "last_edited_time":
      return readDate(v);
    case "select":
    case "status":
      return option(v);
    case "multi_select":
      return Array.isArray(v) ? v.map(option).filter(Boolean) : [];
    case "person":
    case "relation":
      return Array.isArray(v) ? v.map((id) => names(String(id))).filter(Boolean) : [];
    case "created_by":
    case "last_edited_by":
      return Array.isArray(v) && v.length ? names(String(v[0])) : "";
    case "files":
      return filesOf(v).map((f) => f.name);
    case "place":
      return placeLabel(v);
    case "unique_id":
      return typeof v === "number" ? formatId(v, idPrefix(p)) : "";
    case "rollup": {
      const kind = rollupKind(rollupConfig(p)?.function ?? "show_original");
      if (kind === "number") return typeof v === "number" ? v : null;
      if (kind === "date") return readDate(v);
      return Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)];
    }
    default:
      return typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
  }
}

/**
 * A database's formulas, compiled together (a formula may read another), with
 * each one's result type or error. Build once per read, then evaluate rows.
 */
class FormulaSet {
  private readonly compiled = new Map<string, Compiled | FormulaError>();
  private readonly visiting = new Set<string>();
  private readonly refs: Map<string, PropRef>;
  private readonly byName: Map<string, FormulaProperty>;
  private readonly lower: Map<string, FormulaProperty[]>;
  private readonly names: (id: string) => string;
  private readonly titleName: string;
  private readonly props: FormulaProperty[];

  constructor(props: FormulaProperty[], ctx: FormulaContext) {
    this.props = props;
    this.names = ctx.names ?? (() => "");
    this.titleName = ctx.titleName || "Name";
    this.refs = new Map();
    this.byName = new Map(props.map((p) => [p.name, p]));
    this.lower = new Map();
    for (const p of props) this.lower.set(p.name.toLowerCase(), [...(this.lower.get(p.name.toLowerCase()) ?? []), p]);
  }

  /** The property a prop("…") names: exact name first, then a unique case-insensitive match; the title by its name. */
  resolve(name: string, at: number): FormulaProperty | "title" {
    const exact = this.byName.get(name);
    if (exact) return exact;
    if (name === this.titleName) return "title";
    const loose = this.lower.get(name.toLowerCase());
    if (loose?.length === 1) return loose[0]!;
    if (name.toLowerCase() === this.titleName.toLowerCase() || name === "Name" || name === "title") return "title";
    throw new FormulaError(`There's no property named "${name}"`, at);
  }

  compile(p: FormulaProperty, expression?: string): Compiled | FormulaError {
    const cached = expression === undefined ? this.compiled.get(p.id) : undefined;
    if (cached) return cached;
    if (this.visiting.has(p.id)) return new FormulaError(`"${p.name}" ends up reading itself`);
    this.visiting.add(p.id);
    let result: Compiled | FormulaError;
    try {
      const src = expression ?? formulaConfig(p)?.expression ?? "";
      const node: Node = src.trim() ? parse(src) : { k: "str", v: "", at: 0 };
      result = { node, type: this.infer(node, new Map()) };
    } catch (err) {
      result = err instanceof FormulaError ? err : new FormulaError((err as Error).message);
    }
    this.visiting.delete(p.id);
    if (expression === undefined) this.compiled.set(p.id, result);
    return result;
  }

  private formulaType = (p: FormulaProperty): T => {
    const c = this.compile(p);
    if (c instanceof FormulaError) throw new FormulaError(c.message.startsWith(`"${p.name}"`) ? c.message : `"${p.name}" has an error: ${c.message}`);
    return c.type;
  };

  private ref(name: string, at: number): PropRef {
    const p = this.resolve(name, at);
    const key = p === "title" ? "title" : p.id;
    const known = this.refs.get(key);
    if (known) return known;
    const ref: PropRef =
      p === "title"
        ? { t: TEXT, read: (row) => row.title }
        : { t: propType(p, this.formulaType), read: (row) => (p.type === "formula" ? this.value(p, row) : readProp(p, row.values[p.id], this.names)) };
    this.refs.set(key, ref);
    return ref;
  }

  // ── Type checking ──

  private infer(n: Node, vars: Map<string, T>): T {
    switch (n.k) {
      case "num":
        return NUM;
      case "str":
        return n.v === "" ? { t: "text", blank: true } : TEXT;
      case "bool":
        return BOOL;
      case "prop":
        return this.ref(n.name, n.at).t;
      case "list": {
        const items = n.items.map((x) => this.infer(x, vars));
        return listOf(items.length && items.every((t) => t.t === items[0]!.t) ? { t: items[0]!.t } : ANY);
      }
      case "var": {
        const v = vars.get(n.name);
        if (v) return v;
        if (n.name === "pi" || n.name === "e") return NUM;
        if (n.name === "current" || n.name === "index")
          throw new FormulaError(`"${n.name}" only exists inside map(), filter() and the other list functions`, n.at);
        if (Object.hasOwn(FUNCTIONS, n.name) || Object.hasOwn(SPECIAL, n.name)) throw new FormulaError(`${n.name} is a function: write ${n.name}(…)`, n.at);
        throw new FormulaError(`Unknown name "${n.name}". Properties are written prop("${n.name}")`, n.at);
      }
      case "un": {
        const x = this.infer(n.x, vars);
        if (n.op === "-") {
          expectKind(x, ["number"], "-", n.at);
          return NUM;
        }
        return BOOL;
      }
      case "tern":
        this.infer(n.c, vars);
        return unify(this.infer(n.a, vars), this.infer(n.b, vars), n.at);
      case "bin":
        return this.inferBinary(n, vars);
      case "call":
        return this.inferCall(n, vars);
    }
  }

  private inferBinary(n: Extract<Node, { k: "bin" }>, vars: Map<string, T>): T {
    const a = this.infer(n.a, vars);
    const b = this.infer(n.b, vars);
    switch (n.op) {
      case "&&":
      case "||":
        return BOOL;
      case "==":
      case "!=":
        if (a.t !== b.t && a.t !== "any" && b.t !== "any" && !a.blank && !b.blank)
          throw new FormulaError(`Can't compare ${typeName(a)} with ${typeName(b)} using ${n.op}`, n.at);
        return BOOL;
      case ">":
      case "<":
      case ">=":
      case "<=":
        expectKind(a, ["number", "text", "date", "boolean"], n.op, n.at);
        if (a.t !== b.t && a.t !== "any" && b.t !== "any") throw new FormulaError(`Can't compare ${typeName(a)} with ${typeName(b)} using ${n.op}`, n.at);
        return BOOL;
      case "+":
        if (a.t === "text" || b.t === "text") {
          expectKind(a, ["number", "text", "boolean", "date", "list"], "+", n.at);
          return TEXT;
        }
        if (a.t === "date" || b.t === "date") throw new FormulaError('Dates can\'t be added with +. Use dateAdd(date, amount, "days")', n.at);
        expectKind(a, ["number"], "+", n.at);
        expectKind(b, ["number"], "+", n.at);
        return a.t === "any" && b.t === "any" ? ANY : NUM;
      default:
        if (n.op === "-" && a.t === "date" && b.t === "date") throw new FormulaError('Dates can\'t be subtracted with -. Use dateBetween(a, b, "days")', n.at);
        expectKind(a, ["number"], n.op, n.at);
        expectKind(b, ["number"], n.op, n.at);
        return NUM;
    }
  }

  private inferCall(n: Extract<Node, { k: "call" }>, vars: Map<string, T>): T {
    const { name, args, at } = n;
    const arity = (min: number, max = min) => {
      if (args.length < min || args.length > max)
        throw new FormulaError(
          `${name}() takes ${min === max ? min : max === Infinity ? `at least ${min}` : `${min} to ${max}`} argument${max === 1 ? "" : "s"}: ${SPECIAL[name] ?? FUNCTIONS[name]?.hint ?? ""}`,
          at,
        );
    };
    if (name === "if") {
      arity(3);
      this.infer(args[0]!, vars);
      return unify(this.infer(args[1]!, vars), this.infer(args[2]!, vars), at);
    }
    if (name === "ifs") {
      if (args.length < 3 || args.length % 2 === 0) throw new FormulaError(`ifs() takes pairs of condition and value, then a last value: ${SPECIAL.ifs}`, at);
      let t = this.infer(args.at(-1)!, vars);
      for (let i = 0; i < args.length - 1; i += 2) {
        this.infer(args[i]!, vars);
        t = unify(this.infer(args[i + 1]!, vars), t, at);
      }
      return t;
    }
    if (name === "and" || name === "or") {
      arity(1, Infinity);
      for (const a of args) this.infer(a, vars);
      return BOOL;
    }
    if (name === "let" || name === "lets") {
      if (args.length < 3 || args.length % 2 === 0) throw new FormulaError(`${name}() takes a name, a value and an expression: ${SPECIAL.let}`, at);
      if (name === "let") arity(3);
      const scope = new Map(vars);
      for (let i = 0; i < args.length - 1; i += 2) {
        const v = args[i]!;
        if (v.k !== "var") throw new FormulaError(`${name}() needs a plain name (like x) where "${name}(" expects one`, v.at);
        scope.set(v.name, this.infer(args[i + 1]!, scope));
      }
      return this.infer(args.at(-1)!, scope);
    }
    if (Object.hasOwn(ITEM_FUNCTIONS, name)) {
      arity(name === "count" ? 1 : 2, 2);
      const list = this.infer(args[0]!, vars);
      expectKind(list, ["list"], name, at);
      const item = itemOf(list);
      if (args.length < 2) return NUM;
      const body = this.infer(args[1]!, new Map([...vars, ["current", item], ["index", NUM]]));
      if (name === "map") return listOf(body.blank ? TEXT : body);
      if (name === "filter") return list;
      if (name === "find") return item;
      if (name === "findIndex" || name === "count") return NUM;
      return BOOL;
    }
    const fn = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name]! : undefined;
    if (!fn) throw new FormulaError(`There's no function called ${name}()`, at);
    const required = fn.args.filter((a) => !a.endsWith("?") && !a.endsWith("...")).length;
    const variadic = fn.args.some((a) => a.endsWith("..."));
    arity(variadic ? Math.max(required, 1) : required, variadic ? Infinity : fn.args.length);
    const types = args.map((a) => this.infer(a, vars));
    types.forEach((t, i) => {
      const spec = (fn.args[Math.min(i, fn.args.length - 1)] ?? "any").replace(/\?|\.\.\./g, "");
      if (spec !== "any") expectKind(t, spec.split("|") as Kind[], `${name}()`, args[i]!.at);
    });
    return typeof fn.ret === "function" ? fn.ret(types) : fn.ret;
  }

  // ── Evaluation ──

  private readonly memo = new Map<string, Map<string, Val>>();
  private readonly running = new Set<string>();
  private cx: RunCtx = { steps: 0, now: new Date(), rowId: "" };

  setNow(now: Date) {
    this.cx.now = now;
  }

  /** A formula's value for a row (computing formulas it reads along the way). */
  value(p: FormulaProperty, row: FormulaRow): Val {
    const c = this.compile(p);
    if (c instanceof FormulaError) return null;
    const rowMemo = this.memo.get(row.id) ?? new Map<string, Val>();
    this.memo.set(row.id, rowMemo);
    if (rowMemo.has(p.id)) return rowMemo.get(p.id)!;
    if (this.running.has(p.id)) return null;
    this.running.add(p.id);
    const outer = this.cx.rowId;
    this.cx.rowId = row.id;
    let v: Val;
    try {
      v = this.eval(c.node, row, new Map());
    } catch {
      v = null;
    } finally {
      this.running.delete(p.id);
      this.cx.rowId = outer;
    }
    rowMemo.set(p.id, v);
    return v;
  }

  /** Evaluate a draft expression for one row (the editor's live preview); throws its error. */
  preview(p: FormulaProperty, expression: string, row: FormulaRow): { value: Val; type: T } {
    const c = this.compile(p, expression);
    if (c instanceof FormulaError) throw c;
    this.cx.steps = 0;
    this.cx.rowId = row.id;
    return { value: this.eval(c.node, row, new Map()), type: c.type };
  }

  resetSteps() {
    this.cx.steps = 0;
  }

  private eval(n: Node, row: FormulaRow, vars: Map<string, Val>): Val {
    if (++this.cx.steps > MAX_STEPS) throw new FormulaError("This formula does too much work per row");
    switch (n.k) {
      case "num":
      case "str":
      case "bool":
        return n.v;
      case "prop":
        return this.ref(n.name, n.at).read(row);
      case "list":
        return n.items.map((x) => this.eval(x, row, vars));
      case "var":
        if (vars.has(n.name)) return vars.get(n.name)!;
        return n.name === "pi" ? Math.PI : n.name === "e" ? Math.E : null;
      case "un": {
        const x = this.eval(n.x, row, vars);
        if (n.op === "-") return x === null ? null : -(x as number);
        return !truthy(x);
      }
      case "tern":
        return truthy(this.eval(n.c, row, vars)) ? this.eval(n.a, row, vars) : this.eval(n.b, row, vars);
      case "bin": {
        if (n.op === "&&") return truthy(this.eval(n.a, row, vars)) && truthy(this.eval(n.b, row, vars));
        if (n.op === "||") return truthy(this.eval(n.a, row, vars)) || truthy(this.eval(n.b, row, vars));
        const a = this.eval(n.a, row, vars);
        const b = this.eval(n.b, row, vars);
        switch (n.op) {
          case "==":
            return equal(a, b);
          case "!=":
            return !equal(a, b);
          case ">":
          case "<":
          case ">=":
          case "<=": {
            const c = compare(a, b);
            if (c === null) return false;
            return n.op === ">" ? c > 0 : n.op === "<" ? c < 0 : n.op === ">=" ? c >= 0 : c <= 0;
          }
          case "+":
            return plus(a, b);
          case "-":
            return minus(a, b);
        }
        if (a === null || b === null) return null;
        const x = a as number;
        const y = b as number;
        return n.op === "*" ? x * y : n.op === "/" ? x / y : n.op === "%" ? x % y : x ** y;
      }
      case "call":
        return this.evalCall(n, row, vars);
    }
  }

  private evalCall(n: Extract<Node, { k: "call" }>, row: FormulaRow, vars: Map<string, Val>): Val {
    const { name, args, at } = n;
    const ev = (x: Node, scope = vars) => this.eval(x, row, scope);
    switch (name) {
      case "if":
        return truthy(ev(args[0]!)) ? ev(args[1]!) : ev(args[2]!);
      case "ifs":
        for (let i = 0; i < args.length - 1; i += 2) if (truthy(ev(args[i]!))) return ev(args[i + 1]!);
        return ev(args.at(-1)!);
      case "and":
        return args.every((a) => truthy(ev(a)));
      case "or":
        return args.some((a) => truthy(ev(a)));
      case "let":
      case "lets": {
        const scope = new Map(vars);
        for (let i = 0; i < args.length - 1; i += 2) scope.set((args[i] as { name: string }).name, ev(args[i + 1]!, scope));
        return ev(args.at(-1)!, scope);
      }
    }
    if (Object.hasOwn(ITEM_FUNCTIONS, name)) {
      const list = ev(args[0]!);
      const items = Array.isArray(list) ? list : [];
      if (args.length < 2) return items.length;
      const each = (x: Val, i: number) => ev(args[1]!, new Map([...vars, ["current", x], ["index", i]]));
      switch (name) {
        case "map":
          return items.map(each);
        case "filter":
          return items.filter((x, i) => truthy(each(x, i)));
        case "find":
          return items.find((x, i) => truthy(each(x, i))) ?? null;
        case "findIndex":
          return items.findIndex((x, i) => truthy(each(x, i)));
        case "some":
          return items.some((x, i) => truthy(each(x, i)));
        case "every":
          return items.every((x, i) => truthy(each(x, i)));
        default:
          return items.filter((x, i) => truthy(each(x, i))).length;
      }
    }
    const fn = FUNCTIONS[name]!;
    const values = args.map((a) => ev(a));
    if (fn.emptyIn) {
      const required = fn.args.filter((a) => !a.endsWith("?")).length;
      if (values.slice(0, required).some((v) => v === null)) return null;
    }
    return fn.run(values, this.cx, at);
  }

  /** Every formula of the set, for a summary of result types and errors. */
  formulas(): FormulaProperty[] {
    return this.props.filter((p) => p.type === "formula");
  }
}

function expectKind(t: T, kinds: Kind[], what: string, at: number): void {
  if (t.t === "any" || kinds.includes(t.t)) return;
  const want = kinds.map((k) => NAMES[k]).join(" or ");
  throw new FormulaError(`${what} needs ${want}, not ${typeName(t)}`, at);
}

/** The type of an if()'s two results: they must agree, but "" stands for "nothing" next to any type. */
function unify(a: T, b: T, at: number): T {
  if (a.blank && !b.blank) return { ...b, blank: undefined };
  if (b.blank && !a.blank) return { ...a, blank: undefined };
  if (a.t === "any") return b;
  if (b.t === "any" || a.t === b.t) return a.t === "list" && b.t === "list" && a.of?.t !== b.of?.t ? listOf(ANY) : { ...a, blank: a.blank && b.blank };
  throw new FormulaError(`Both results must be the same type, but one is ${typeName(a)} and the other ${typeName(b)}`, at);
}

/** What a property column shows for a language type: lists and anything unknown read as text. */
const resultType = (t: T): FormulaType => (t.t === "number" ? "number" : t.t === "boolean" ? "checkbox" : t.t === "date" ? "date" : "text");

/** A value as a property stores it; undefined for empty (an unchecked box, "", no date). */
function toStored(v: Val, type: FormulaType): string | number | boolean | undefined {
  if (v === null) return undefined;
  switch (type) {
    case "number":
      return typeof v === "number" && Number.isFinite(v) ? clean(v) : undefined;
    case "checkbox":
      return v === true ? true : undefined;
    case "date":
      return v instanceof FDate ? writeDate(v) : undefined;
    default: {
      const s = toText(v);
      return s === "" ? undefined : s;
    }
  }
}

// ── Public API ───────────────────────────────────────────────────────────────

/** The properties with the formula being edited in its place (as a formula, even while it's being converted to one). */
const withSelf = (properties: FormulaProperty[], me: FormulaProperty) =>
  properties.some((p) => p.id === me.id) ? properties.map((p) => (p.id === me.id ? me : p)) : [...properties, me];

export interface FormulaCheck {
  /** What the formula produces, as a column type. */
  resultType: FormulaType;
  /** Why the formula can't run (a syntax or type error), with where it is. */
  error?: string;
  at?: number;
}

/** Parse and type-check a formula against a database's properties (`self` is the formula's own property, if it exists). */
export function checkFormula(expression: string, properties: FormulaProperty[], ctx: FormulaContext = {}, self?: FormulaProperty): FormulaCheck {
  const me: FormulaProperty = self ?? { id: "\u0000draft", name: "This formula", type: "formula", options: [], config: { expression } };
  const set = new FormulaSet(withSelf(properties, me), ctx);
  const c = set.compile(me, expression);
  if (c instanceof FormulaError) return { resultType: "text", error: c.message, ...(c.at !== undefined ? { at: c.at } : {}) };
  return { resultType: resultType(c.type) };
}

/**
 * Each formula property's result type, or its error, given the database's other
 * properties as they are now (a formula's type follows the properties it reads).
 */
export function formulaTypes(properties: FormulaProperty[], ctx: FormulaContext = {}): Map<string, FormulaCheck> {
  const set = new FormulaSet(properties, ctx);
  const out = new Map<string, FormulaCheck>();
  for (const p of set.formulas()) {
    const c = set.compile(p);
    out.set(p.id, c instanceof FormulaError ? { resultType: "text", error: c.message } : { resultType: resultType(c.type) });
  }
  return out;
}

/**
 * Fill every formula's value into each row's `values` (mutating them), the way
 * a rollup's result rides along with stored values. Run it after relations and
 * rollups are filled in, since a formula may read them. Empty results are left out.
 */
export function computeFormulas(properties: FormulaProperty[], rows: FormulaRow[], ctx: FormulaContext = {}): void {
  const formulas = properties.filter((p) => p.type === "formula");
  if (!formulas.length) return;
  const set = new FormulaSet(properties, ctx);
  set.setNow(ctx.now ?? new Date());
  const types = new Map(formulas.map((p) => [p.id, set.compile(p)]));
  for (const row of rows) {
    for (const p of formulas) {
      const c = types.get(p.id)!;
      set.resetSteps();
      const stored = c instanceof FormulaError ? undefined : toStored(set.value(p, row), resultType(c.type));
      if (stored === undefined) delete row.values[p.id];
      else row.values[p.id] = stored;
    }
  }
}

/**
 * Run a draft expression on one row, for the formula editor's live preview:
 * the value as the column would show it, or the error to show instead.
 */
export function previewFormula(
  expression: string,
  properties: FormulaProperty[],
  row: FormulaRow | undefined,
  ctx: FormulaContext = {},
  self?: FormulaProperty,
): FormulaCheck & { value?: string | number | boolean } {
  const check = checkFormula(expression, properties, ctx, self);
  if (check.error || !row) return check;
  const me: FormulaProperty = self ?? { id: "\u0000draft", name: "This formula", type: "formula", options: [], config: { expression } };
  const set = new FormulaSet(withSelf(properties, me), ctx);
  set.setNow(ctx.now ?? new Date());
  try {
    const { value } = set.preview(me, expression, row);
    return { ...check, value: toStored(value, check.resultType) };
  } catch (err) {
    return { ...check, error: (err as Error).message };
  }
}

/** Rewrite prop("Old") as prop("New") in an expression, for when a property is renamed. */
export function renameInFormula(expression: string, from: string, to: string): string {
  let toks: Token[];
  try {
    toks = tokenize(expression);
  } catch {
    return expression;
  }
  let out = "";
  let last = 0;
  for (let i = 0; i + 2 < toks.length; i++) {
    const [a, b, c] = [toks[i]!, toks[i + 1]!, toks[i + 2]!];
    if (a.k === "id" && a.v === "prop" && b.k === "op" && b.v === "(" && c.k === "str" && c.v === from) {
      const end = toks[i + 3]!.at;
      // The string token runs from its quote to just before ")" (or whatever follows); rewrite only the literal.
      const literal = expression.slice(c.at, end).trimEnd();
      out += expression.slice(last, c.at) + JSON.stringify(to);
      last = c.at + literal.length;
    }
  }
  return out + expression.slice(last);
}

