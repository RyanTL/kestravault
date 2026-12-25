// ── Routines: when they run ──────────────────────────────────────────────────
// A schedule is a wall-clock time in a time zone: 8:00 stays 8:00 when the
// clocks change. Shared by the server's scheduler and the app's form.

export type Every = "day" | "week" | "month" | "once";

export interface Schedule {
  every: Every;
  /** "08:00" */
  time: string;
  /** week: 0 (Sunday) to 6, at least one. */
  days?: number[];
  /** month: 1 to 31; a shorter month runs it on its last day. */
  day?: number;
  /** once: "2027-01-05" */
  date?: string;
}

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEKDAYS = [1, 2, 3, 4, 5];

/** The zone's name if this computer knows it. */
export function validZone(zone: unknown): string | null {
  if (typeof zone !== "string" || !zone || zone.length > 64) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

const isDate = (s: string) => {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s);
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** "8:00", "08:00", "8am", "8:30 PM" as "HH:MM". */
export function readTime(raw: unknown): string | null {
  const m = typeof raw === "string" ? /^\s*(\d{1,2})(?::(\d\d))?\s*([ap])?\.?(?:m\.?)?\s*$/i.exec(raw) : null;
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toLowerCase() === "p" ? 12 : 0);
  }
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}

/** A schedule from what a client or agent sent: `every` may be "weekday", and days their names. Throws what's wrong. */
export function cleanSchedule(raw: unknown): Schedule {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const time = readTime(s.time);
  if (!time) throw new Error('Say at what time, as "08:00".');
  switch (s.every) {
    case "day":
      return { every: "day", time };
    case "weekday":
      return { every: "week", time, days: WEEKDAYS };
    case "week": {
      const list = Array.isArray(s.days) ? (s.days as unknown[]) : [];
      const days = list.map((d) =>
        typeof d === "number" ? d : DAY_NAMES.findIndex((n) => typeof d === "string" && d.trim().length > 1 && n.toLowerCase().startsWith(d.trim().toLowerCase().replace(/s$/, "").slice(0, 3))),
      );
      if (!days.length || days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw new Error("Pick at least one day of the week.");
      return { every: "week", time, days: [...new Set(days)].sort((a, b) => a - b) };
    }
    case "month": {
      const day = Number(s.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) throw new Error("Pick a day of the month, 1 to 31.");
      return { every: "month", time, day };
    }
    case "once":
      if (typeof s.date !== "string" || !isDate(s.date)) throw new Error('Pick a date, as "2027-01-05".');
      return { every: "once", time, date: s.date };
    default:
      throw new Error("Say how often: every day, week or month, or once.");
  }
}

interface Wall {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
}

/** What a clock in `zone` shows at `at`. */
export function wallClock(at: number, zone: string): Wall {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { y: n("year"), m: n("month"), d: n("day"), h: n("hour"), min: n("minute") };
}

const offset = (at: number, zone: string) => {
  const w = wallClock(at, zone);
  return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min) - Math.floor(at / 60_000) * 60_000;
};

/** When a clock in `zone` shows that date and time. A time the clocks skip comes right after the jump; one they repeat, the first time. */
export function zonedTime(y: number, m: number, d: number, time: string, zone: string): number {
  const [h, min] = time.split(":").map(Number) as [number, number];
  const wall = Date.UTC(y, m - 1, d, h, min);
  const day = 86_400_000;
  const before = wall - offset(wall - day, zone);
  const after = wall - offset(wall + day, zone);
  if (wall === before + offset(before, zone)) return before;
  if (wall === after + offset(after, zone)) return after;
  return Math.max(before, after);
}

/** The next time it runs after `after`, or null when it won't any more. */
export function nextRun(s: Schedule, zone: string, after: number): number | null {
  if (s.every === "once") {
    const [y, m, d] = s.date!.split("-").map(Number) as [number, number, number];
    const at = zonedTime(y, m, d, s.time, zone);
    return at > after ? at : null;
  }
  const now = wallClock(after, zone);
  // Two months of days always hold the next one.
  for (let i = 0; i < 63; i++) {
    const day = new Date(Date.UTC(now.y, now.m - 1, now.d + i));
    const [y, m, d] = [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()];
    if (s.every === "week" && !s.days!.includes(day.getUTCDay())) continue;
    if (s.every === "month" && d !== Math.min(s.day!, new Date(Date.UTC(y, m, 0)).getUTCDate())) continue;
    const at = zonedTime(y, m, d, s.time, zone);
    if (at > after) return at;
  }
  return null;
}

/** "8:00 AM" */
export function timeText(time: string): string {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const nth = (n: number) => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;

/** "Every weekday at 8:00 AM", "Every Monday and Thursday at 9:00 AM", "On January 5, 2027 at 3:00 PM" */
export function scheduleText(s: Schedule): string {
  const at = ` at ${timeText(s.time)}`;
  if (s.every === "day") return `Every day${at}`;
  if (s.every === "month") return `Every month on the ${s.day === 31 ? "last day" : nth(s.day!)}${at}`;
  if (s.every === "once") {
    const text = new Date(`${s.date}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", year: "numeric" });
    return `On ${text}${at}`;
  }
  const days = s.days!;
  if (days.length === 7) return `Every day${at}`;
  if (days.join() === WEEKDAYS.join()) return `Every weekday${at}`;
  if (days.join() === "0,6") return `Every weekend day${at}`;
  const names = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAY_NAMES[d]!);
  return `Every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}${at}`;
}
