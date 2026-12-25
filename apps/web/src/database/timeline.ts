import type { TimelineZoom } from "../../shared/dbschema.ts";
import { addDays, daysBetween, parseDay, splitDate, ymd } from "../../shared/dbdate.ts";

// ── Timeline geometry ────────────────────────────────────────────────────────
// The arithmetic behind TimelineView, kept apart so it can be tested: how wide
// a day is at each zoom, which days the axis spans, its labels, and where a
// row's bar sits. Positions are pixels from the axis's first day.

/** Pixels per day: a wide column per day, days packed into weeks, or narrow days under month labels. */
export const DAY_WIDTH: Record<TimelineZoom, number> = { day: 56, week: 22, month: 6 };
/** Days the axis shows before and after the day it's anchored on (today, until the arrows move it). */
const SPAN: Record<TimelineZoom, [number, number]> = { day: [21, 90], week: [56, 240], month: [180, 730] };
/** How far the arrows move the axis, in days. */
export const STEP: Record<TimelineZoom, number> = { day: 7, week: 28, month: 91 };

export const ZOOM_LABEL: Record<TimelineZoom, string> = { day: "Day", week: "Week", month: "Month" };

/** The first day the axis shows and how many days it spans, around `anchor` (YYYY-MM-DD). */
export function timelineWindow(anchor: string, zoom: TimelineZoom): { start: string; days: number } {
  const [before, after] = SPAN[zoom];
  let start = addDays(anchor, -before);
  // Start on a week's Sunday or a month's first day, so the labels line up.
  if (zoom === "week") start = addDays(start, -parseDay(start).getDay());
  if (zoom === "month") start = `${start.slice(0, 8)}01`;
  return { start, days: daysBetween(start, addDays(anchor, after)) + 1 };
}

export interface Tick {
  /** Pixels from the axis's first day. */
  left: number;
  width: number;
  label: string;
  /** A Saturday or Sunday (day zoom shades them). */
  weekend?: boolean;
}

/**
 * The axis's two label rows: months (years at month zoom) above, and below
 * them each day, each week's Sunday, or each month.
 */
export function timelineTicks(start: string, days: number, zoom: TimelineZoom): { top: Tick[]; bottom: Tick[] } {
  const w = DAY_WIDTH[zoom];
  const top: Tick[] = [];
  const bottom: Tick[] = [];
  const end = addDays(start, days);
  const span = (from: string, to: string) => {
    const a = Math.max(0, daysBetween(start, from));
    const b = Math.min(days, daysBetween(start, to));
    return { left: a * w, width: (b - a) * w };
  };
  const nextMonth = (d: string) => {
    const x = parseDay(d);
    return ymd(new Date(x.getFullYear(), x.getMonth() + 1, 1));
  };
  // Months (or years) along the top.
  for (let d = start; d < end; ) {
    const x = parseDay(d);
    const next = zoom === "month" ? `${x.getFullYear() + 1}-01-01` : nextMonth(d);
    top.push({ ...span(d, next), label: zoom === "month" ? String(x.getFullYear()) : x.toLocaleDateString(undefined, { month: "long", year: "numeric" }) });
    d = next;
  }
  // Days, weeks or months along the bottom.
  for (let d = start; d < end; ) {
    const x = parseDay(d);
    const next = zoom === "day" ? addDays(d, 1) : zoom === "week" ? addDays(d, 7 - x.getDay()) : nextMonth(d);
    const label =
      zoom === "day" ? String(x.getDate()) : zoom === "week" ? x.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : x.toLocaleDateString(undefined, { month: "short" });
    bottom.push({ ...span(d, next), label, ...(zoom === "day" && (x.getDay() === 0 || x.getDay() === 6) ? { weekend: true } : {}) });
    d = next;
  }
  return { top, bottom };
}

/** Where a date value's bar sits: from its start day through its end day (a single date is one day wide). */
export function barGeometry(value: string, start: string, zoom: TimelineZoom): { left: number; width: number } {
  const w = DAY_WIDTH[zoom];
  const { start: from, end } = splitDate(value);
  const first = daysBetween(start, from.slice(0, 10));
  const length = end ? daysBetween(from.slice(0, 10), end.slice(0, 10)) + 1 : 1;
  return { left: first * w, width: Math.max(length * w, 4) };
}

/** The day under a pixel offset on the axis. */
export const dayAt = (x: number, start: string, zoom: TimelineZoom): string => addDays(start, Math.floor(x / DAY_WIDTH[zoom]));

/**
 * An arrow from one bar's end to another's start, as an SVG path with rounded
 * corners. With no room between them it goes around: out to the right, along
 * the edge of the blocked bar's row, and in from its left.
 */
export function arrowPath(x1: number, y1: number, x2: number, y2: number, rowHeight: number): string {
  const out = 10;
  const down = Math.sign(y2 - y1) || 1;
  const between = y2 - (down * rowHeight) / 2;
  const points: [number, number][] =
    x2 - x1 >= out * 2
      ? [[x1, y1], [x1 + out, y1], [x1 + out, y2], [x2, y2]]
      : [[x1, y1], [x1 + out, y1], [x1 + out, between], [x2 - out, between], [x2 - out, y2], [x2, y2]];
  let d = `M${x1} ${y1}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [[ax, ay], [bx, by], [cx, cy]] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const before = Math.abs(bx - ax) + Math.abs(by - ay);
    const after = Math.abs(cx - bx) + Math.abs(cy - by);
    const r = Math.min(5, before / 2, after / 2);
    d += ` L${bx - Math.sign(bx - ax) * r} ${by - Math.sign(by - ay) * r} Q${bx} ${by} ${bx + Math.sign(cx - bx) * r} ${by + Math.sign(cy - by) * r}`;
  }
  return `${d} L${x2} ${y2}`;
}
