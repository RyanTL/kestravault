import { dateEnd, dateStart, joinDate, splitDate } from "./dbdate.ts";

// ── Dependencies ─────────────────────────────────────────────────────────────
// dependencies: a row can be blocked by other rows of its database, by
// a two-way relation to itself ("Blocked by" and its mirror, "Blocking"). When
// a row's date moves, the rows it blocks can move after it. Pure: the server
// shifts dates through here, and the app does the same at once, before it answers.

/** overlap = move a blocked row only when it would start before its blocker ends; keep = move it by as much as its blocker's end moved. */
export const DATE_SHIFTS = ["overlap", "keep", "none"] as const;
export type DateShift = (typeof DATE_SHIFTS)[number];

export interface DependencySettings {
  shift: DateShift;
  /** Shifted rows don't start or end on a Saturday or Sunday. */
  avoidWeekends: boolean;
}
export const DEFAULT_DEPENDENCIES: DependencySettings = { shift: "overlap", avoidWeekends: true };

/** The settings, and the two properties dependencies run on, by id: what a row waits for, and what waits for it. */
export interface Dependencies extends DependencySettings {
  blockedBy: string;
  blocking: string;
}

const DAY = 86_400_000;
/** A stored day or day-and-time as a number. Read as UTC, so no clock change gets in the way of the arithmetic. */
const at = (v: string): number => Date.parse(v.length > 10 ? `${v}:00Z` : `${v}T00:00:00Z`);
/** A stored date moved by some time; one without a time moves by whole days. */
const shiftOne = (v: string, ms: number): string => new Date(at(v) + (v.length > 10 ? ms : Math.round(ms / DAY) * DAY)).toISOString().slice(0, v.length);
const timed = (v: string) => v.length > 10;
const day = (v: string) => v.slice(0, 10);
const isWeekend = (v: string) => [0, 6].includes(new Date(at(day(v))).getUTCDay());

/** The first day from `v` on that isn't a weekend, at the same time of day. */
const toWeekday = (v: string): string => {
  while (isWeekend(v)) v = shiftOne(v, DAY);
  return v;
};

/** A date value moved by some time. Avoiding weekends, it starts and ends on weekdays and takes as many of them as before. */
function shiftDate(value: string, ms: number, avoidWeekends: boolean): string {
  const { start, end } = splitDate(value);
  let from = shiftOne(start, ms);
  if (!avoidWeekends) return joinDate(from, end && shiftOne(end, ms));
  from = toWeekday(from);
  if (!end) return from;
  if (day(start) === day(end)) return joinDate(from, day(from) + end.slice(10));
  let days = 0;
  for (let d = day(start); d <= day(end); d = shiftOne(d, DAY)) if (!isWeekend(d)) days++;
  let last = day(from);
  for (let left = Math.max(1, days) - 1; left > 0; left--) last = toWeekday(shiftOne(last, DAY));
  return joinDate(from, last + end.slice(10));
}

/** How far a row must move to start after its blocker ends (0 when it already does). A blocker's last day is taken; with times on both, only its hours are. */
function overlap(blocker: string, blocked: string): number {
  const [end, start] = [dateEnd(blocker), dateStart(blocked)];
  const next = timed(end) && timed(start) ? at(end) : at(day(end)) + DAY + (at(start) - at(day(start)));
  return Math.max(0, next - at(start));
}

/**
 * The rows that move because `rowId`'s date went from `before` to `after`, with
 * their new dates. `dateOf` and `blocking` read a row's date and the rows it
 * blocks. Rows with no date stay out, and so does everything after them.
 */
export function shiftDependents(
  rowId: string,
  before: string | undefined,
  after: string | undefined,
  settings: DependencySettings,
  dateOf: (id: string) => string | undefined,
  blocking: (id: string) => string[],
): Map<string, string> {
  const moved = new Map<string, string>();
  if (settings.shift === "none" || !after || before === after) return moved;
  const by = before ? at(dateEnd(after)) - at(dateEnd(before)) : 0;
  if (settings.shift === "keep") {
    if (!by) return moved;
    const seen = new Set([rowId]);
    for (const id of seen)
      for (const next of blocking(id)) {
        const date = dateOf(next);
        if (!date || seen.has(next)) continue;
        seen.add(next);
        moved.set(next, shiftDate(date, by, settings.avoidWeekends));
      }
    return moved;
  }
  // Made shorter, or moved earlier: nothing new overlaps.
  if (before && by <= 0) return moved;
  const queue = [rowId];
  // A row can move twice (two blockers), never back; the limit only matters for a loop.
  for (let i = 0; i < queue.length && i < 5000; i++) {
    const id = queue[i]!;
    const date = id === rowId ? after : moved.get(id)!;
    for (const next of blocking(id)) {
      const theirs = moved.get(next) ?? dateOf(next);
      if (!theirs || next === rowId) continue;
      const ms = overlap(date, theirs);
      if (!ms) continue;
      moved.set(next, shiftDate(theirs, ms, settings.avoidWeekends));
      queue.push(next);
    }
  }
  return moved;
}
