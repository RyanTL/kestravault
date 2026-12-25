import { DAY_NAMES, readTime, timeText, validZone, wallClock, zonedTime } from "./routine.ts";

// ── Repeating templates: when a template adds a row by itself ────────────────
// "Duplicate every…" on a database template: every so many days,
// weeks, months or years, at a time of day in a time zone, from a day on, and
// until a day or for a number of times. Shared by the server, which adds the
// rows (server/repeats.ts), and the app's "Edit cadence" (RepeatMenu.tsx).

export type RepeatUnit = "day" | "week" | "month" | "year";

export interface Repeat {
  /** 1 to 99: every 2 weeks. */
  every: number;
  unit: RepeatUnit;
  /** week: 0 (Sunday) to 6, at least one. */
  days?: number[];
  /** month: the day, 1 to 31 (a shorter month uses its last day); with `weekday`, which one of the month, 1 to 4, or 5 for the last. */
  on?: number;
  /** month: "the first Monday", 0 (Sunday) to 6. */
  weekday?: number;
  /** "09:00" */
  time: string;
  /** The first day it can be, "2026-12-24". A year repeats on this day. */
  start: string;
  /** Stop after this many, or after this day. Never, when neither. */
  runs?: number;
  until?: string;
  zone: string;
}

export const MAX_EVERY = 99;
const DAY = 86_400_000;
const WEEKDAYS = [1, 2, 3, 4, 5];

const dayNumber = (day: string): number => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
/** Monday 0 to Sunday 6: a week starts on Monday (row of days does). */
const fromMonday = (weekday: number): number => (weekday + 6) % 7;
const daysIn = (year: number, month: number): number => new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
const numberOf = (year: number, month: number, day: number): number => Date.UTC(year, month, day) / DAY;

const weekdayNamed = (v: unknown): number =>
  typeof v === "number" ? v : typeof v === "string" && v.trim().length > 1 ? DAY_NAMES.findIndex((d) => d.toLowerCase().startsWith(v.trim().toLowerCase().slice(0, 3))) : -1;
const isWeekday = (v: number): boolean => Number.isInteger(v) && v >= 0 && v <= 6;

/** A repeat from what the app or an agent sent; what's left out is filled in from `start`. Throws what's wrong. */
export function cleanRepeat(raw: unknown, or: { zone: string; tomorrow: string }): Repeat {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error('Say how often, as {"every": 1, "unit": "week", "days": ["Monday"], "time": "09:00"}.');
  const r = raw as Record<string, unknown>;
  const unit = r.unit === "weekday" ? "week" : (r.unit as RepeatUnit);
  if (!["day", "week", "month", "year"].includes(unit)) throw new Error("A template repeats every so many days, weeks, months or years.");
  const every = r.every === undefined ? 1 : Number(r.every);
  if (!Number.isInteger(every) || every < 1 || every > MAX_EVERY) throw new Error(`"every" is a whole number from 1 to ${MAX_EVERY}.`);
  const time = r.time === undefined ? "00:00" : readTime(r.time);
  if (!time) throw new Error('Say at what time, as "09:00".');
  const start = r.start ?? or.tomorrow;
  if (!isDay(start)) throw new Error('"start" is a day, as "2027-01-05".');
  const zone = r.zone === undefined || r.zone === null ? or.zone : validZone(r.zone);
  if (!zone) throw new Error(`Unknown time zone "${String(r.zone).slice(0, 60)}": use a name like "America/New_York".`);
  const first = new Date(`${start}T00:00:00Z`);
  const out: Repeat = { every, unit, time, start, zone };
  if (unit === "week") {
    const days = r.unit === "weekday" ? WEEKDAYS : r.days === undefined ? [first.getUTCDay()] : Array.isArray(r.days) ? r.days.map(weekdayNamed) : [];
    if (!days.length || !days.every(isWeekday)) throw new Error("Pick at least one day of the week.");
    out.days = [...new Set(days)].sort((a, b) => fromMonday(a) - fromMonday(b));
  }
  if (unit === "month") {
    if (r.weekday !== undefined && r.weekday !== null) {
      const weekday = weekdayNamed(r.weekday);
      if (!isWeekday(weekday)) throw new Error("Pick a day of the week.");
      out.weekday = weekday;
    }
    const last = r.on === "last" || r.on === -1;
    const on = last ? (out.weekday === undefined ? 31 : 5) : r.on === undefined ? (out.weekday === undefined ? first.getUTCDate() : 1) : Number(r.on);
    const most = out.weekday === undefined ? 31 : 5;
    if (!Number.isInteger(on) || on < 1 || on > most) throw new Error(out.weekday === undefined ? "Pick a day of the month, 1 to 31." : "Pick which one of the month: 1 to 4, or 5 for the last.");
    out.on = on;
  }
  if (r.runs !== undefined && r.runs !== null) {
    const runs = Number(r.runs);
    if (!Number.isInteger(runs) || runs < 1 || runs > 9999) throw new Error("The number of times is a whole number, 1 or more.");
    out.runs = runs;
  } else if (r.until !== undefined && r.until !== null) {
    if (!isDay(r.until)) throw new Error('The last day is written as "2027-01-05".');
    if (r.until < start) throw new Error("It can't end before it starts.");
    out.until = r.until;
  }
  return out;
}

/** The day of a month it falls on. */
function dayOfMonth(r: Repeat, year: number, month: number): number {
  const last = daysIn(year, month);
  if (r.weekday === undefined) return Math.min(r.on!, last);
  const first = 1 + ((r.weekday - new Date(Date.UTC(year, month, 1)).getUTCDay() + 7) % 7);
  const day = first + (r.on! - 1) * 7;
  return day > last ? day - 7 : day;
}

/** The days it falls on, in order, from day number `from` on. */
function* daysFrom(r: Repeat, from: number): Generator<number> {
  const start = dayNumber(r.start);
  const begin = Math.max(start, from);
  if (r.unit === "day") for (let k = Math.ceil((begin - start) / r.every); ; k++) yield start + k * r.every;
  const first = new Date(start * DAY);
  if (r.unit === "week") {
    const monday = start - fromMonday(first.getUTCDay());
    for (let k = Math.floor((begin - monday) / 7 / r.every); ; k++)
      for (const d of r.days!) {
        const day = monday + k * r.every * 7 + fromMonday(d);
        if (day >= begin) yield day;
      }
  }
  const [y, m] = [first.getUTCFullYear(), first.getUTCMonth()];
  const step = r.unit === "year" ? r.every * 12 : r.every;
  const at = new Date(begin * DAY);
  for (let k = Math.floor(((at.getUTCFullYear() - y) * 12 + at.getUTCMonth() - m) / step); ; k++) {
    const month = m + k * step;
    const year = y + Math.floor(month / 12);
    const day = numberOf(year, month % 12, r.unit === "year" ? Math.min(first.getUTCDate(), daysIn(year, month % 12)) : dayOfMonth(r, year, month % 12));
    if (day >= begin) yield day;
  }
}

/** The next time it adds a row after `after`, having added `made` already; null when it's over. */
export function nextRepeat(r: Repeat, after: number, made = 0): number | null {
  if (r.runs !== undefined && made >= r.runs) return null;
  const now = wallClock(after, r.zone);
  const last = r.until ? dayNumber(r.until) : Infinity;
  for (const day of daysFrom(r, numberOf(now.y, now.m - 1, now.d))) {
    if (day > last) return null;
    const d = new Date(day * DAY);
    const at = zonedTime(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), r.time, r.zone);
    if (at > after) return at;
  }
  return null;
}

/** The last time it was due at or before `now`, no earlier than `from` (which was one): what a server that was off comes back to. */
export function lastDue(r: Repeat, from: number, now: number): number {
  let due = from;
  for (let next = nextRepeat(r, due); next !== null && next <= now; next = nextRepeat(r, due)) due = next;
  return due;
}

/** "Off", "Day", "Weekday", "Week", "2 weeks": after "Duplicate every…". */
export function everyText(r: Repeat | null | undefined): string {
  if (!r) return "Off";
  if (r.unit === "week" && r.every === 1 && [...r.days!].sort().join() === WEEKDAYS.join()) return "Weekday";
  return r.every === 1 ? r.unit[0]!.toUpperCase() + r.unit.slice(1) : `${r.every} ${r.unit}s`;
}

export const nth = (n: number): string => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
export const WHICH = ["1st", "2nd", "3rd", "4th", "Last"];

/** In full, for agents: "every 2 weeks on Monday and Thursday at 9:00 AM (America/New_York), from 2026-12-24, 10 times". */
export function repeatText(r: Repeat): string {
  const names = (r.days ?? []).map((d) => DAY_NAMES[d]!);
  const on =
    r.unit === "week"
      ? ` on ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`
      : r.unit === "month"
        ? ` on the ${r.weekday === undefined ? (r.on === 31 ? "last day" : nth(r.on!)) : `${WHICH[r.on! - 1]!.toLowerCase()} ${DAY_NAMES[r.weekday]}`}`
        : "";
  return `every ${r.every === 1 ? r.unit : `${r.every} ${r.unit}s`}${on} at ${timeText(r.time)} (${r.zone}), from ${r.start}${r.runs ? `, ${r.runs} time${r.runs === 1 ? "" : "s"}` : r.until ? `, until ${r.until}` : ""}`;
}
