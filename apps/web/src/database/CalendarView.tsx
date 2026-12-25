import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { DbView, Page, Property, PropertyValue, ViewConfig } from "../api";
import { pageTitle } from "../store";
import { PageIcon } from "../components/PageIcon";
import { PropertyIcon } from "./cells";
import type { Row } from "./query";
import type { RowTint } from "./rowTint";
import type { DatabaseHandle } from "./useDatabase";
import { WeekGrid } from "./WeekGrid";
import { stepWeek, weekDays } from "./week";
import { CALENDAR_SHOWS, type CalendarShow } from "../../shared/dbschema.ts";
import { addDays, dateStart, daysBetween, moveDate, parseDay, splitDate } from "../../shared/dbdate.ts";

// ── Calendar ─────────────────────────────────────────────────────────────────
// A month grid: each row sits on the day of its date property's
// calendar view; a date range shows on every day it covers. Drag a card to
// another day to change its date (a range keeps its length); "+" on a day adds
// a row dated that day. Rows without a date wait in a strip below. Shown as a
// week, it has hours too (WeekGrid.tsx). Weekends can be left out of either.

const SHOW_LABEL: Record<CalendarShow, string> = { month: "Month", week: "Week" };
/** Narrower than this, a week shows three days at a time. */
const NARROW = 560;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** YYYY-MM-DD in local time, the format date values are stored in. */
export const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The weeks shown for a month: whole Sunday-to-Saturday rows covering it. */
export function monthGrid(month: Date): Date[][] {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first.getFullYear(), first.getMonth(), 1 - first.getDay());
  const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
  const weeks = Math.ceil((first.getDay() + last.getDate()) / 7);
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7 + d)),
  );
}

export function CalendarView(props: {
  view: DbView;
  handle: DatabaseHandle;
  rows: Row[];
  properties: Property[];
  onOpen: (id: string) => void;
  onNew: (values?: Record<string, PropertyValue>) => Promise<Page | undefined>;
  onConfig: (patch: Partial<ViewConfig>) => void;
  tint: RowTint;
  /** The most it may take, in pixels (a dashboard's widget). */
  height?: number;
}) {
  const { rows, properties, view, handle } = props;
  const show = view.config.calendarShow ?? "month";
  const weekends = view.config.showWeekends !== false;
  /** Any day of the month or week shown. */
  const [anchor, setAnchor] = useState(() => dayKey(new Date()));
  const box = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  /** The day a card was picked up from: a range dragged by its third day lands with that day on the drop. */
  const grabbedDay = useRef<string | null>(null);
  const dateProp = properties.find((p) => p.id === view.config.dateProperty && p.type === "date");
  const placed = !!dateProp;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setNarrow(el.clientWidth < NARROW);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [placed]);

  const byDay = useMemo(() => {
    const map = new Map<string, Row[]>();
    if (!dateProp) return map;
    for (const row of rows) {
      const v = row.values[dateProp.id];
      if (typeof v !== "string") continue;
      const { start, end } = splitDate(v);
      const first = start.slice(0, 10);
      // A range sits on each day it covers (up to a year of them).
      const days = end ? Math.min(366, daysBetween(first, end.slice(0, 10))) : 0;
      for (let i = 0; i <= days; i++) {
        const key = addDays(first, i);
        map.set(key, [...(map.get(key) ?? []), row]);
      }
    }
    return map;
  }, [rows, dateProp]);

  if (!dateProp) {
    const dates = properties.filter((p) => p.type === "date");
    return (
      <div className="db-board-empty">
        <p className="dim">Place this calendar's rows by a date property.</p>
        {dates.map((p) => (
          <button key={p.id} className="ghost-btn" onClick={() => props.onConfig({ dateProperty: p.id })}>
            <PropertyIcon type="date" /> {p.name}
          </button>
        ))}
        {!dates.length && (
          <button
            className="ghost-btn"
            onClick={async () => {
              const p = await handle.addProperty("date", "Date");
              if (p) props.onConfig({ dateProperty: p.id });
            }}
          >
            <Plus size={14} /> Add a Date property
          </button>
        )}
      </div>
    );
  }

  const undated = rows.filter((r) => typeof r.values[dateProp.id] !== "string");
  const today = dayKey(new Date());
  const month = parseDay(anchor);
  const shownDay = (day: Date) => weekends || ![0, 6].includes(day.getDay());
  const count = narrow ? 3 : 7;
  const days = show === "week" ? weekDays(anchor, weekends, count) : [];
  const step = (n: 1 | -1) =>
    setAnchor(show === "week" ? stepWeek(anchor, n, weekends, count) : dayKey(new Date(month.getFullYear(), month.getMonth() + n, 1)));
  const label = (show === "week" ? parseDay(days[0]!) : month).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  // A new row opens, to give it a name.
  const add = async (value: string) => {
    const page = await props.onNew({ [dateProp.id]: value });
    if (page) props.onOpen(page.id);
  };

  const move = (rowId: string, drop: string) => {
    const row = rows.find((r) => r.id === rowId);
    const old = row?.values[dateProp.id];
    const from = grabbedDay.current;
    const key = typeof old === "string" && from ? addDays(dateStart(old), daysBetween(from, drop)) : drop;
    if (typeof old === "string" && dateStart(old).slice(0, 10) === key) return;
    // Keep the time of day when the row has one, and a range's length.
    handle.setValue(rowId, dateProp.id, typeof old === "string" ? moveDate(old, key) : key);
  };

  const card = (row: Row, day?: string) => (
    <div
      key={row.id}
      className={`db-cal-card${props.tint(row)}${dragging === row.id ? " is-dragging" : ""}`}
      role="link"
      tabIndex={0}
      onKeyDown={(e) => e.key === "Enter" && props.onOpen(row.id)}
      draggable
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", row.id);
        grabbedDay.current = day ?? null;
        setDragging(row.id);
      }}
      onDragEnd={() => {
        setDragging(null);
        setOver(null);
      }}
      onClick={() => props.onOpen(row.id)}
      title={pageTitle(row)}
    >
      {row.icon && <PageIcon icon={row.icon} size={12} />}
      <span className="db-cal-card-title">{pageTitle(row)}</span>
    </div>
  );

  return (
    <div className="db-cal" ref={box}>
      <div className="db-cal-head">
        <span className="db-cal-title">{label}</span>
        <select className="db-select db-tl-zoom" aria-label="Show calendar as" value={show} onChange={(e) => props.onConfig({ calendarShow: e.target.value as CalendarShow })}>
          {CALENDAR_SHOWS.map((s) => (
            <option key={s} value={s}>
              {SHOW_LABEL[s]}
            </option>
          ))}
        </select>
        <button className="icon-btn" title={show === "week" ? "Earlier" : "Previous month"} onClick={() => step(-1)}>
          <ChevronLeft size={16} />
        </button>
        <button className="ghost-btn" onClick={() => setAnchor(today)}>
          Today
        </button>
        <button className="icon-btn" title={show === "week" ? "Later" : "Next month"} onClick={() => step(1)}>
          <ChevronRight size={16} />
        </button>
      </div>
      {show === "week" ? (
        <WeekGrid
          // Going to other days keeps the hours where they are.
          days={days}
          rows={rows}
          undated={undated}
          dateProperty={dateProp}
          tint={props.tint}
          height={props.height && Math.max(160, props.height - 52)}
          onOpen={props.onOpen}
          onNew={(value) => void add(value)}
          onChange={(id, value) => handle.setValue(id, dateProp.id, value)}
        />
      ) : (
      <>
      <div className="db-cal-grid" style={{ "--days": weekends ? 7 : 5 } as CSSProperties} role="grid" aria-label={label}>
        {WEEKDAYS.filter((_, i) => weekends || (i > 0 && i < 6)).map((d) => (
          <div key={d} className="db-cal-dow" role="columnheader">
            {d}
          </div>
        ))}
        {monthGrid(month).flat().filter(shownDay).map((day) => {
          const key = dayKey(day);
          const inMonth = day.getMonth() === month.getMonth();
          return (
            <div
              key={key}
              role="gridcell"
              className={`db-cal-day${inMonth ? "" : " is-other"}${key === today ? " is-today" : ""}${over === key && dragging ? " is-over" : ""}`}
              onDragOver={(e) => {
                if (!dragging) return;
                e.preventDefault();
                setOver(key);
              }}
              onDragLeave={() => setOver((o) => (o === key ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging) move(dragging, key);
                setDragging(null);
                setOver(null);
              }}
            >
              <div className="db-cal-daynum">
                <span>{day.getDate() === 1 ? day.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : day.getDate()}</span>
                <button
                  className="icon-btn db-cal-add"
                  title="New row on this day"
                  aria-label={`New row on ${key}`}
                  onClick={() => void add(key)}
                >
                  <Plus size={13} />
                </button>
              </div>
              {(byDay.get(key) ?? []).map((row) => card(row, key))}
            </div>
          );
        })}
      </div>
      {undated.length > 0 && (
        <div className="db-cal-undated">
          <span className="dim">No {dateProp.name} ({undated.length})</span>
          {undated.map((row) => card(row))}
        </div>
      )}
      </>
      )}
    </div>
  );
}
