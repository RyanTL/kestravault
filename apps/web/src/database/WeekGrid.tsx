import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from "react";
import { Plus } from "lucide-react";
import { pageTitle } from "../store";
import { PageIcon } from "../components/PageIcon";
import type { Row } from "./query";
import type { RowTint } from "./rowTint";
import { addDays, clock, dateStart, daysBetween, joinDate, parseDay, resizeDate, splitDate } from "../../shared/dbdate.ts";
import { DAY_MINUTES, SNAP, hoursOf, layWeek, minutesOf, moveToDay, moveToTime, resizeTime, timeAt, type Bar, type Block } from "./week";

// ── The calendar's week ──────────────────────────────────────────────────────
// Seven days with their hours (three on a narrow screen), for time-boxing:
// a row with a time sits at it, a row with only a day in the strip on top.
// Drag a row anywhere (from the strip or the "No date" list, too) to give it
// that time, or its edge to change how long it takes; drag over empty hours,
// or click them, for a new row there. A finger holds first, so swipes scroll.

const HOUR_PX = 48;
const LONG_PRESS_MS = 350;
/** Pointer travel before a press becomes a drag. */
const THRESHOLD = 4;
/** Within this many pixels of the top or bottom, a drag scrolls. */
const EDGE = 32;
/** A row being made by dragging over empty hours. */
const NEW = "new";

type Mode = "move" | "start" | "end" | "new";

interface Drag {
  id: string;
  value: string;
}

const time = (minutes: number): string => {
  const d = new Date(2000, 0, 1, 0, minutes);
  return d.toLocaleTimeString(undefined, { hour: "numeric", ...(d.getMinutes() ? { minute: "2-digit" } : {}) });
};

/** Now, a minute at a time, for the line across today. */
function useNow(): string {
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const t = setInterval(() => setNow(clock()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export function WeekGrid(props: {
  days: string[];
  rows: Row[];
  /** Rows without a date, listed below, to drag onto a day or an hour. */
  undated: Row[];
  dateProperty: { id: string; name: string };
  tint: RowTint;
  /** The most the hours may take, in pixels (a dashboard's widget). */
  height?: number;
  onOpen: (id: string) => void;
  onNew: (value: string) => void;
  onChange: (rowId: string, value: string) => void;
}) {
  const { days, rows, dateProperty, tint } = props;
  const now = useNow();
  const today = now.slice(0, 10);
  const scroller = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** Ends the drag under way without changing anything. */
  const stop = useRef<(() => void) | null>(null);
  /** A drag just ended: the click that follows it isn't one. */
  const dragged = useRef(false);

  const valueOf = (row: Row): string | null => {
    const v = drag?.id === row.id ? drag.value : row.values[dateProperty.id];
    return typeof v === "string" ? v : null;
  };
  const items: { item: Row | null; value: string }[] = [...rows, ...props.undated].flatMap((row) => {
    const value = valueOf(row);
    return value ? [{ item: row, value }] : [];
  });
  if (drag?.id === NEW) items.push({ item: null, value: drag.value });
  const { blocks, bars, lanes } = layWeek(items, days);

  // Open at the working day, or at the first row if that's earlier.
  const first = Math.min(8 * 60, ...blocks.filter((b) => b.starts).map((b) => b.from));
  const opensAt = useRef(first);
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = Math.max(0, ((opensAt.current - 30) / 60) * HOUR_PX);
  }, []);
  useEffect(() => () => stop.current?.(), []);
  // Browsers decide as a finger lands whether its moves can be kept from scrolling, so this is always there.
  const root = useRef<HTMLDivElement>(null);
  const holding = useRef(false);
  useEffect(() => {
    const el = root.current!;
    const hold = (e: TouchEvent) => {
      if (holding.current) e.preventDefault();
    };
    el.addEventListener("touchmove", hold, { passive: false });
    return () => el.removeEventListener("touchmove", hold);
  }, []);

  /** What's under the pointer: a day in the strip, or a time (in minutes) on one. */
  const spotAt = (x: number, y: number): { day: string; minutes: number | null } => {
    const box = grid.current!.getBoundingClientRect();
    const col = Math.min(days.length - 1, Math.max(0, Math.floor(((x - box.left) / box.width) * days.length)));
    const day = days[col]!;
    if (y < head.current!.getBoundingClientRect().bottom) return { day, minutes: null };
    const minutes = Math.min(DAY_MINUTES - SNAP, Math.max(0, ((y - box.top) / HOUR_PX) * 60));
    return { day, minutes: minutesOf(day) + minutes };
  };
  const snap = (minutes: number, by = SNAP) => Math.round(minutes / by) * by;

  /** The value a drag gives at a point, from what it was and where it was picked up. */
  const valueAt = (was: string | null, mode: Mode, from: ReturnType<typeof spotAt>, x: number, y: number): string | null => {
    const at = spotAt(x, y);
    if (mode === "new") {
      if (from.minutes === null) return null;
      const a = Math.floor(from.minutes / 30) * 30;
      const b = snap(at.minutes ?? minutesOf(from.day));
      // Stays on the day it started on.
      const day = minutesOf(from.day);
      const other = Math.min(day + DAY_MINUTES, Math.max(day, b));
      return other < a ? joinDate(timeAt(other), timeAt(a)) : joinDate(timeAt(a), timeAt(Math.max(other, a + SNAP)));
    }
    const hours = was ? hoursOf(was) : null;
    if (mode === "start" || mode === "end") {
      if (!was) return null;
      if (hours) return at.minutes === null ? null : resizeTime(was, mode, snap(at.minutes));
      return resizeDate(was, mode, at.day);
    }
    const range = !!was && !hours && !!splitDate(was).end;
    // A range of days has no hour to go to: over the hours it still moves by days.
    if (at.minutes === null || range) {
      const grabbed = range ? daysBetween(dateStart(was), from.day) : 0;
      return moveToDay(was, addDays(at.day, -grabbed));
    }
    // The point it was picked up by stays under the pointer.
    const held = hours && from.minutes !== null ? from.minutes - hours.from : 0;
    return moveToTime(was, snap(at.minutes - held));
  };

  const begin = (id: string, was: string | null, mode: Mode, x: number, y: number, touch: EventTarget | null) => {
    stop.current?.();
    const from = spotAt(x, y);
    let point = { x, y };
    let live = false;
    let value: string | null = null;
    const update = () => {
      value = valueAt(was, mode, from, point.x, point.y) ?? value;
      if (value) setDrag({ id, value });
    };
    const go = () => {
      live = true;
      holding.current = !!touch;
      update();
    };
    // Near the top or bottom, the hours scroll along.
    const scroll = setInterval(() => {
      const el = scroller.current;
      if (!live || !el) return;
      const top = head.current!.getBoundingClientRect().bottom;
      const bottom = el.getBoundingClientRect().bottom;
      const by = point.y > bottom - EDGE ? 8 : point.y > top && point.y < top + EDGE ? -8 : 0;
      if (!by) return;
      const before = el.scrollTop;
      el.scrollTop += by;
      if (el.scrollTop !== before) update();
    }, 16);
    const press = touch ? setTimeout(go, LONG_PRESS_MS) : undefined;
    const move = (nx: number, ny: number) => {
      point = { x: nx, y: ny };
      if (live) return update();
      if (Math.hypot(nx - x, ny - y) < THRESHOLD) return;
      if (touch) end(false);
      else go();
    };
    const end = (keep: boolean) => {
      stop.current = null;
      holding.current = false;
      clearInterval(scroll);
      clearTimeout(press);
      off.forEach((f) => f());
      setDrag(null);
      if (!live) return;
      dragged.current = true;
      setTimeout(() => {
        dragged.current = false;
      });
      if (!keep || !value) return;
      if (id === NEW) props.onNew(value);
      else if (value !== was) props.onChange(id, value);
    };
    const off: (() => void)[] = [];
    // A finger's events go to what it touched, even once that's been drawn again on another day.
    const target = (touch ?? document) as Document;
    const on = <K extends keyof DocumentEventMap>(type: K, fn: (e: DocumentEventMap[K]) => void, options?: AddEventListenerOptions, to = target) => {
      to.addEventListener(type, fn, options);
      off.push(() => to.removeEventListener(type, fn, options));
    };
    if (touch) {
      // Not passive: once it's held, the finger moves the row, not the page.
      on(
        "touchmove",
        (e) => {
          if (live) e.preventDefault();
          const t = e.touches[0];
          if (t) move(t.clientX, t.clientY);
        },
        { passive: false },
      );
      on("touchend", (e) => {
        if (live) e.preventDefault(); // no click after it
        end(true);
      }, { passive: false });
      on("touchcancel", () => end(false));
      on("contextmenu", (e) => e.preventDefault());
    } else {
      on("pointermove", (e) => move(e.clientX, e.clientY));
      on("pointerup", () => end(true));
      on("pointercancel", () => end(false));
    }
    on("keydown", (e) => {
      if (e.key !== "Escape" || !live) return;
      e.stopPropagation();
      end(false);
    }, { capture: true }, document);
    stop.current = () => end(false);
  };

  const grab = (id: string, was: string | null, mode: Mode) => ({
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.button !== 0 || e.pointerType === "touch") return;
      e.preventDefault(); // no text selection
      e.stopPropagation();
      begin(id, was, mode, e.clientX, e.clientY, null);
    },
    onTouchStart: (e: ReactTouchEvent) => {
      e.stopPropagation();
      const t = e.touches[0];
      if (t && e.touches.length === 1) begin(id, was, mode, t.clientX, t.clientY, e.target);
    },
  });

  /** What every way a row shows has in common: it opens, drags and takes the view's colors. */
  const rowProps = (row: Row, className: string) => ({
    role: "link",
    tabIndex: 0,
    className: `${className}${tint(row)}${drag?.id === row.id ? " is-dragging" : ""}`,
    onClick: (e: { stopPropagation: () => void }) => {
      e.stopPropagation();
      if (!dragged.current) props.onOpen(row.id);
    },
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === "Enter" && e.target === e.currentTarget) props.onOpen(row.id);
    },
    ...grab(row.id, typeof row.values[dateProperty.id] === "string" ? (row.values[dateProperty.id] as string) : null, "move"),
  });
  const label = (row: Row | null) => (
    <>
      {row?.icon && <PageIcon icon={row.icon} size={12} />}
      <span className="db-cal-card-title">{row ? pageTitle(row) : "New"}</span>
    </>
  );
  const edge = (row: Row, side: "start" | "end") => <span className={`db-week-edge is-${side}`} {...grab(row.id, row.values[dateProperty.id] as string, side)} />;

  const block = (b: Block<Row | null>) => {
    const row = b.item;
    const shown = Math.max(b.to - b.from, 25);
    const style: CSSProperties = {
      top: (b.from / 60) * HOUR_PX,
      height: (shown / 60) * HOUR_PX - 2,
      left: `${(b.lane / b.lanes) * 100}%`,
      width: `calc(${100 / b.lanes}% - 3px)`,
    };
    const when = row && hoursOf(valueOf(row) ?? "");
    const ends = row ? !!splitDate(valueOf(row) ?? "").end : true;
    const at = when ? when.from % DAY_MINUTES : b.from;
    const text = ends ? `${time(at)} – ${time(when ? when.to % DAY_MINUTES : b.to)}` : time(at);
    const inside = (
      <>
        <span className="db-week-block-name">{label(row)}</span>
        {shown >= 45 && <span className="db-week-time">{text}</span>}
      </>
    );
    const className = `db-week-block${b.starts ? "" : " is-from-before"}${b.ends ? "" : " is-to-after"}`;
    if (!row)
      return (
        <div key={NEW} className={`${className} is-dragging`} style={style}>
          {inside}
        </div>
      );
    return (
      <div key={row.id} {...rowProps(row, className)} style={style} title={`${pageTitle(row)} · ${text}`}>
        {b.starts && edge(row, "start")}
        {inside}
        {b.ends && edge(row, "end")}
      </div>
    );
  };
  const bar = (b: Bar<Row | null>) =>
    b.item && (
      <div
        key={b.item.id}
        {...rowProps(b.item, `db-cal-card db-week-bar${b.starts ? "" : " is-from-before"}${b.ends ? "" : " is-to-after"}`)}
        style={{ gridColumn: `${b.from + 2} / ${b.to + 3}`, gridRow: b.lane + 1 }}
        title={pageTitle(b.item)}
      >
        {label(b.item)}
        {b.ends && edge(b.item, "end")}
      </div>
    );

  const columns = { "--days": days.length } as CSSProperties;
  return (
    <div ref={root}>
      <div className="db-week" ref={scroller} style={{ ...columns, maxHeight: props.height ?? undefined }}>
        <div className="db-week-head" ref={head}>
          <div className="db-week-days">
            <span />
            {days.map((day) => (
              <div key={day} className={`db-week-day${day === today ? " is-today" : ""}`} role="columnheader">
                <span>
                  {parseDay(day).toLocaleDateString(undefined, { weekday: "short" })} <b>{Number(day.slice(8))}</b>
                </span>
                <button className="icon-btn db-cal-add" title="New row on this day" aria-label={`New row on ${day}`} onClick={() => props.onNew(day)}>
                  <Plus size={13} />
                </button>
              </div>
            ))}
          </div>
          <div className="db-week-strip" style={{ gridTemplateRows: `repeat(${Math.max(1, lanes)}, 24px)` }}>
            <span className="db-week-hour">All day</span>
            {days.map((day, i) => (
              <span key={day} className="db-week-strip-day" style={{ gridColumn: i + 2 }} />
            ))}
            {bars.map(bar)}
          </div>
        </div>
        <div className="db-week-body" style={{ height: 24 * HOUR_PX }}>
          <div className="db-week-hours" aria-hidden>
            {Array.from({ length: 23 }, (_, i) => (
              <span key={i} className="db-week-hour" style={{ top: (i + 1) * HOUR_PX }}>
                {time((i + 1) * 60)}
              </span>
            ))}
          </div>
          <div className="db-week-cols" ref={grid}>
            {days.map((day, col) => (
              <div
                key={day}
                className={`db-week-col${[0, 6].includes(parseDay(day).getDay()) ? " is-weekend" : ""}`}
                data-day={day}
                onPointerDown={grab(NEW, null, "new").onPointerDown}
                onClick={(e) => {
                  if (dragged.current) return;
                  const at = spotAt(e.clientX, e.clientY);
                  if (at.minutes !== null) props.onNew(timeAt(Math.floor(at.minutes / 30) * 30));
                }}
              >
                {blocks.filter((b) => b.col === col).map(block)}
                {day === today && <span className="db-week-now" style={{ top: ((minutesOf(now) - minutesOf(day)) / 60) * HOUR_PX }} />}
              </div>
            ))}
          </div>
        </div>
      </div>
      {props.undated.some((r) => !valueOf(r)) && (
        <div className="db-cal-undated">
          <span className="dim">
            No {dateProperty.name} ({props.undated.length})
          </span>
          {props.undated.map((row) => (
            <div key={row.id} {...rowProps(row, "db-cal-card")} title={pageTitle(row)}>
              {label(row)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
