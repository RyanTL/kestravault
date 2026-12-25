import { addDays, dateStart, ymd } from "./dbdate.ts";
import { zonedTime } from "./routine.ts";

// ── Reminders ────────────────────────────────────────────────────────────────
// A date can carry a reminder: a date mention (in Markdown,
// `@[…](date:2026-12-01T15:00?remind=30m)`) or a row's Date property. It's one
// of these, counted back from the date's start. One counted in days comes at
// 9:00 AM. A date has no time zone here, so a reminder follows the clock of
// the person it's set by (server/reminders.ts).

export const REMINDERS = ["0m", "5m", "10m", "15m", "30m", "1h", "2h", "0d", "1d", "2d", "1w"] as const;
export type Remind = (typeof REMINDERS)[number];

const TIMED: Remind[] = ["0m", "5m", "10m", "15m", "30m", "1h", "2h", "1d", "2d"];
const ALL_DAY: Remind[] = ["0d", "1d", "2d", "1w"];
const hasTime = (value: string) => dateStart(value).length > 10;

export const isRemind = (v: unknown): v is Remind => (REMINDERS as readonly unknown[]).includes(v);

/** What Remind offers for a date: minutes and hours only make sense when it has a time. */
export const remindersFor = (value: string): Remind[] => (hasTime(value) ? TIMED : ALL_DAY);

/** The reminder a new one starts with: when it happens, or that morning. */
export const defaultRemind = (value: string): Remind => (hasTime(value) ? "0m" : "0d");

/** A reminder kept through its date gaining or losing a time: the nearest that date can have. Null when it isn't one. */
export function fitRemind(remind: unknown, value: string): Remind | null {
  if (!isRemind(remind)) return null;
  if (remindersFor(value).includes(remind)) return remind;
  return remind === "1w" ? "2d" : defaultRemind(value);
}

const UNITS: Record<string, string> = { m: "minute", h: "hour", d: "day", w: "week" };

/** "30 minutes before", "1 day before (9:00 AM)" (menu says it). */
export function remindLabel(remind: Remind): string {
  if (remind === "0m") return "At time of event";
  if (remind === "0d") return "On day of event (9:00 AM)";
  const n = parseInt(remind);
  const unit = remind.slice(-1);
  return `${n} ${UNITS[unit]}${n === 1 ? "" : "s"} before${unit === "d" || unit === "w" ? " (9:00 AM)" : ""}`;
}

/** When it goes off, on a clock in `zone`. */
export function remindAt(value: string, remind: Remind, zone: string): number {
  const start = dateStart(value);
  const n = parseInt(remind);
  const unit = remind.slice(-1);
  const at = (day: string, time: string) => {
    const [y, m, d] = day.split("-").map(Number) as [number, number, number];
    return zonedTime(y, m, d, time, zone);
  };
  if (unit === "d" || unit === "w") return at(addDays(start.slice(0, 10), -n * (unit === "w" ? 7 : 1)), "09:00");
  return at(start.slice(0, 10), start.slice(11) || "09:00") - n * (unit === "h" ? 3_600_000 : 60_000);
}

/** Whether a date with a reminder shows in red: it's today or past. */
export const isDue = (value: string, now = new Date()): boolean => dateStart(value).slice(0, 10) <= ymd(now);

/** Reminders on rows' dates (row → property → reminder) with one of them set, or (null) taken off. */
export function withReminder(
  all: Record<string, Record<string, string>> | undefined,
  rowId: string,
  propertyId: string,
  remind: string | null,
): Record<string, Record<string, string>> {
  const row = { ...all?.[rowId] };
  if (remind) row[propertyId] = remind;
  else delete row[propertyId];
  return { ...all, [rowId]: row };
}
