// ── Date values and ranges ───────────────────────────────────────────────────
// A date property holds one day ("2026-10-01"), a day and time
// ("2026-10-01T09:00"), or a range with "End date" on. In memory and
// over the API a range is ISO 8601's interval form, "start/end"
// ("2026-10-01/2026-10-05"), so it stays a string like every other date and
// sorts, filters and groups by its start. The database keeps the end in its own
// column (db_values.end_value, server/databases.ts) so older builds still read
// the start. No imports: both server and client load this file.

const DAY_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;

/** A single day or day-and-time, as stored. */
export const isDateText = (v: string): boolean => DAY_RE.test(v) && !Number.isNaN(Date.parse(v));

/** A date value's start and end (null for a single date). An end that isn't after the start is ignored. */
export function splitDate(v: string): { start: string; end: string | null } {
  const i = v.indexOf("/");
  if (i < 0) return { start: v, end: null };
  const start = v.slice(0, i);
  const end = v.slice(i + 1);
  return { start, end: end && isDateText(end) && dayOf(end) >= dayOf(start) && end !== start ? end : null };
}

/** A date value from its parts: the start alone, or "start/end". */
export const joinDate = (start: string, end?: string | null): string => (end && end !== start ? `${start}/${end}` : start);

/** Where a date value starts: what filters, sorts and groups go by. */
export const dateStart = (v: string): string => splitDate(v).start;
/** Where a date value ends: its end, or its start when it's a single date. */
export const dateEnd = (v: string): string => splitDate(v).end ?? splitDate(v).start;

/** The calendar day (YYYY-MM-DD) a stored date or time falls on. */
const dayOf = (v: string): string => v.slice(0, 10);

const pad = (n: number) => String(n).padStart(2, "0");
/** YYYY-MM-DD in local time. */
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** A YYYY-MM-DD day as a local midnight. */
/** Now, on this device's clock: YYYY-MM-DDTHH:MM. */
export const clock = (d = new Date()): string => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const parseDay = (day: string): Date => new Date(`${day.slice(0, 10)}T00:00:00`);
/** Whole days from one YYYY-MM-DD to another (negative when `b` is earlier). */
export const daysBetween = (a: string, b: string): number => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
/** A YYYY-MM-DD day moved by `n` days. */
export const addDays = (day: string, n: number): string => {
  const d = parseDay(day);
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
};

/** A stored date (or time) moved by whole days, keeping its time of day. */
const shiftOne = (v: string, n: number): string => addDays(v, n) + v.slice(10);

/**
 * A date value moved so it starts on `day` (YYYY-MM-DD): a range keeps its
 * length and a time keeps its time of day, as when dragging a card or a bar.
 */
export function moveDate(v: string, day: string): string {
  const { start, end } = splitDate(v);
  const n = daysBetween(start, day);
  return joinDate(shiftOne(start, n), end ? shiftOne(end, n) : null);
}

/**
 * A date value with one edge dragged to `day`: the start or the end of a range
 * (a single date grows into one). An edge dragged past the other one stops on
 * the same day, which makes it a single date again.
 */
export function resizeDate(v: string, edge: "start" | "end", day: string): string {
  const { start, end } = splitDate(v);
  const last = end ?? start;
  if (edge === "start") {
    const next = dayOf(day) > dayOf(last) ? dayOf(last) : day;
    return joinDate(shiftOne(start, daysBetween(start, next)), end);
  }
  const next = dayOf(day) < dayOf(start) ? dayOf(start) : day;
  return joinDate(start, shiftOne(last, daysBetween(last, next)));
}
