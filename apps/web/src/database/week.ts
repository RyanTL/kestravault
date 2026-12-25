import { addDays, joinDate, moveDate, parseDay, splitDate } from "../../shared/dbdate.ts";

// ── The calendar's week ──────────────────────────────────────────────────────
// Where a week's rows go: a date with a time (and less than a day long) is a
// block among the hours, everything else a bar in the all-day strip on top.
// Times are the wall-clock ones dates are stored with, counted in minutes.

export const DAY_MINUTES = 24 * 60;
/** Dragging moves by a quarter of an hour. */
export const SNAP = 15;
/** How long a time without an end shows. */
const NO_END = 60;
/** The least a block takes, so a short one stays readable. */
const MIN_SHOWN = 25;

const pad = (n: number) => String(n).padStart(2, "0");
/** A stored day or time in minutes, the same everywhere: no time zone, no clock changes. */
export const minutesOf = (v: string): number => Date.parse(`${v.length > 10 ? v : `${v}T00:00`}Z`) / 60_000;
/** Minutes as a stored day and time. */
export function timeAt(minutes: number): string {
  const d = new Date(minutes * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** The days shown: the anchor's week from Sunday, or with fewer columns, that many days from the anchor. */
export function weekDays(anchor: string, weekends: boolean, count = 7): string[] {
  const shown = (day: string) => weekends || ![0, 6].includes(parseDay(day).getDay());
  if (count >= 7) {
    const sunday = addDays(anchor, -parseDay(anchor).getDay());
    return Array.from({ length: 7 }, (_, i) => addDays(sunday, i)).filter(shown);
  }
  const days: string[] = [];
  for (let day = anchor; days.length < count; day = addDays(day, 1)) if (shown(day)) days.push(day);
  return days;
}

/** The anchor for the days before or after the ones shown. */
export function stepWeek(anchor: string, by: 1 | -1, weekends: boolean, count = 7): string {
  if (count >= 7) return addDays(anchor, 7 * by);
  if (by > 0) return addDays(weekDays(anchor, weekends, count).at(-1)!, 1);
  let day = anchor;
  for (let left = count; left > 0; ) {
    day = addDays(day, -1);
    if (weekends || ![0, 6].includes(parseDay(day).getDay())) left--;
  }
  return day;
}

/** When a date sits among the hours: from and to, in minutes. Null for the all-day strip. */
export function hoursOf(value: string): { from: number; to: number } | null {
  const { start, end } = splitDate(value);
  if (start.length <= 10 || (end && end.length <= 10)) return null;
  const from = minutesOf(start);
  const to = end ? minutesOf(end) : from + NO_END;
  return to > from && to - from < DAY_MINUTES ? { from, to } : null;
}

export interface Block<T> {
  item: T;
  /** The day's column, and minutes from its midnight. */
  col: number;
  from: number;
  to: number;
  /** Blocks at the same time sit side by side: which one of how many this is. */
  lane: number;
  lanes: number;
  /** Whether its start and its end are on this day (one past midnight shows on both). */
  starts: boolean;
  ends: boolean;
}
export interface Bar<T> {
  item: T;
  /** Its first and last columns. */
  from: number;
  to: number;
  lane: number;
  starts: boolean;
  ends: boolean;
}

/** Give each of a day's blocks a lane, so none covers another. */
function sideBySide<T>(blocks: Block<T>[]): Block<T>[] {
  const sorted = [...blocks].sort((a, b) => a.from - b.from || b.to - a.to);
  const until = (b: Block<T>) => Math.max(b.to, b.from + MIN_SHOWN);
  let cluster: Block<T>[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const b of cluster) b.lanes = ends.length;
    cluster = [];
    ends = [];
  };
  for (const b of sorted) {
    if (cluster.length && ends.every((e) => e <= b.from)) close();
    const free = ends.findIndex((e) => e <= b.from);
    b.lane = free < 0 ? ends.length : free;
    ends[b.lane] = until(b);
    cluster.push(b);
  }
  close();
  return sorted;
}

/** Where each row goes on the days shown. */
export function layWeek<T>(items: { item: T; value: string }[], days: string[]): { blocks: Block<T>[]; bars: Bar<T>[]; lanes: number } {
  const blocks: Block<T>[] = [];
  const bars: Bar<T>[] = [];
  for (const { item, value } of items) {
    const hours = hoursOf(value);
    if (hours) {
      days.forEach((day, col) => {
        const midnight = minutesOf(day);
        const from = Math.max(0, hours.from - midnight);
        const to = Math.min(DAY_MINUTES, hours.to - midnight);
        if (to > from && from < DAY_MINUTES)
          blocks.push({ item, col, from, to, lane: 0, lanes: 1, starts: hours.from >= midnight, ends: hours.to <= midnight + DAY_MINUTES });
      });
      continue;
    }
    const { start, end } = splitDate(value);
    const [first, last] = [start.slice(0, 10), (end ?? start).slice(0, 10)];
    const from = days.findIndex((d) => d >= first);
    const to = days.findLastIndex((d) => d <= last);
    if (from >= 0 && to >= from) bars.push({ item, from, to, lane: 0, starts: days[from] === first, ends: days[to] === last });
  }
  bars.sort((a, b) => a.from - b.from || b.to - a.to);
  const taken: number[] = [];
  for (const bar of bars) {
    const free = taken.findIndex((to) => to < bar.from);
    bar.lane = free < 0 ? taken.length : free;
    taken[bar.lane] = bar.to;
  }
  return { blocks: days.flatMap((_, col) => sideBySide(blocks.filter((b) => b.col === col))), bars, lanes: taken.length };
}

/** A date moved to start at a time: a timed one keeps its length, an all-day one takes the time. */
export function moveToTime(value: string | null, start: number): string {
  const hours = value ? hoursOf(value) : null;
  return joinDate(timeAt(start), hours && splitDate(value!).end ? timeAt(start + hours.to - hours.from) : null);
}

/** A date moved to a day of the all-day strip: one from among the hours leaves its time behind. */
export function moveToDay(value: string | null, day: string): string {
  return value && !hoursOf(value) ? moveDate(value, day) : day;
}

/** A timed date with its start or end dragged to a time, at least a quarter of an hour long. */
export function resizeTime(value: string, edge: "start" | "end", to: number): string {
  const hours = hoursOf(value);
  if (!hours) return value;
  if (edge === "start") return joinDate(timeAt(Math.min(to, hours.to - SNAP)), timeAt(hours.to));
  return joinDate(timeAt(hours.from), timeAt(Math.max(to, hours.from + SNAP)));
}
