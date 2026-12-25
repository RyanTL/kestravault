import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { addDays, joinDate, splitDate, ymd } from "../../shared/dbdate.ts";
import { dateSuggestions, fullDate, parseTime, timeOf } from "../../shared/mention.ts";
import { fitRemind, remindLabel, remindersFor, type Remind } from "../../shared/reminder.ts";

// ── The date picker ──────────────────────────────────────────────────────────
// date picker, used by date mentions (Mention.tsx) and date
// properties (database/cells.tsx): the date written out in a field you can
// type in ("dec 1", "tomorrow"), a month calendar to click, then "End date"
// and "Include time" switches, Remind, and Clear. With End date on, the Start and End
// fields each take the next click on the calendar (whichever is highlighted).

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Edge = "start" | "end";

/** The 42 days (six weeks, Sunday first) the calendar shows for a month. */
function monthGrid(year: number, month: number): string[] {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  return Array.from({ length: 42 }, (_, i) => ymd(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
}

function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="kv-cal-row" onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className={`kv-switch${on ? " is-on" : ""}`} aria-hidden />
    </button>
  );
}

/** A field showing one end of the date: the day written out, and the time when it has one. Typing replaces it on Enter or when you leave it. */
function DateField({
  value,
  active,
  onFocus,
  onDay,
  onTime,
}: {
  value: string;
  active: boolean;
  onFocus: () => void;
  onDay: (day: string) => void;
  onTime: (time: string) => void;
}) {
  const shown = value ? fullDate(value.slice(0, 10)) : "";
  const time = timeOf(value);
  const [dayText, setDayText] = useState(shown);
  const [timeText, setTimeText] = useState(time);
  useEffect(() => setDayText(shown), [shown]);
  useEffect(() => setTimeText(time), [time]);
  const commitDay = () => {
    const parsed = dateSuggestions(dayText)[0];
    if (parsed) onDay(parsed.slice(0, 10));
    else setDayText(shown);
  };
  const commitTime = () => {
    const parsed = parseTime(timeText);
    if (parsed) onTime(parsed);
    else setTimeText(time);
  };
  const keys = (commit: () => void) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    }
  };
  return (
    <div className={`kv-cal-field${active ? " is-active" : ""}`} onMouseDown={onFocus}>
      <input
        className="kv-cal-input"
        value={dayText}
        placeholder="Pick a date"
        onFocus={onFocus}
        onChange={(e) => setDayText(e.target.value)}
        onBlur={commitDay}
        onKeyDown={keys(commitDay)}
        aria-label="Date"
      />
      {time && (
        <input
          className="kv-cal-input kv-cal-time"
          value={timeText}
          onFocus={onFocus}
          onChange={(e) => setTimeText(e.target.value)}
          onBlur={commitTime}
          onKeyDown={keys(commitTime)}
          aria-label="Time"
        />
      )}
    </div>
  );
}

/** "Remind · 1 hour before ›", and the menu of when beside it. */
function RemindRow({ value, remind, onRemind }: { value: string; remind: Remind | null; onRemind: (remind: Remind | null) => void }) {
  const [row, setRow] = useState<DOMRect | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = menu.current;
    if (!row || !el) return;
    // Beside the picker, on the side with room for it; over it on a phone.
    const right = row.right + 10;
    const left = right + el.offsetWidth <= innerWidth - 8 ? right : row.left - 10 - el.offsetWidth;
    setPos({
      left: left >= 8 ? left : Math.max(8, innerWidth - el.offsetWidth - 16),
      top: Math.max(8, Math.min(row.top - 6, innerHeight - el.offsetHeight - 8)),
    });
  }, [row]);
  const pick = (next: Remind | null) => {
    setRow(null);
    onRemind(next);
  };
  return (
    <>
      <button
        type="button"
        className={`kv-cal-row${row ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!row}
        onClick={(e) => setRow(row ? null : e.currentTarget.getBoundingClientRect())}
      >
        <span>Remind</span>
        <span className="kv-cal-value">
          {remind ? remindLabel(remind) : "None"} <ChevronRight size={14} />
        </span>
      </button>
      {row && (
        // Inside the picker, so a click in it isn't a click outside.
        <div ref={menu} className="kv-remind-menu" role="menu" style={{ ...pos, visibility: pos ? "visible" : "hidden" }}>
          {[null, ...remindersFor(value)].map((r) => (
            <button key={r ?? "none"} type="button" role="menuitemradio" aria-checked={r === remind} className="kv-cal-row" onClick={() => pick(r)}>
              <span>{r ? remindLabel(r) : "None"}</span>
              {r === remind && <Check size={15} />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function DateCalendar({
  value,
  onChange,
  onClear,
  remind,
  onRemind,
  dayOnly,
}: {
  /** A date value (shared/dbdate.ts): "2026-12-01", "2026-12-01T15:00", or "start/end". Empty for none yet. */
  value: string;
  onChange: (value: string) => void;
  /** Shows Clear, which calls this. */
  onClear?: () => void;
  /** The date's reminder, if it has one. */
  remind?: string | null;
  /** Shows Remind, which calls this. */
  onRemind?: (remind: Remind | null) => void;
  /** Just a day: no End date or Include time. */
  dayOnly?: boolean;
}) {
  const today = ymd(new Date());
  const { start, end } = splitDate(value);
  const hasTime = start.length > 10;
  const [edge, setEdge] = useState<Edge>("start");
  const shownDay = (edge === "end" && end ? end : start || today).slice(0, 10);
  const [view, setView] = useState({ y: Number(shownDay.slice(0, 4)), m: Number(shownDay.slice(5, 7)) - 1 });
  const timeOfDay = (v: string) => (v.length > 10 ? v.slice(10) : "");

  /** A day (and time) put on one end; an end before its start swaps the two, so a range always runs forward. */
  const place = (which: Edge, v: string) => {
    if (!end) return onChange(v);
    if (which === "start") return onChange(v < end ? joinDate(v, end) : joinDate(end, v));
    onChange(v > start ? joinDate(start, v) : joinDate(v, start));
  };
  const pickDay = (day: string) => {
    const base = edge === "end" && end ? end : start;
    place(edge, day + (hasTime ? timeOfDay(base) || "T09:00" : ""));
    // With a range, picking the start moves on to the end.
    if (end && edge === "start") setEdge("end");
  };
  const move = (n: number) => setView(({ y, m }) => ({ y: m + n < 0 ? y - 1 : m + n > 11 ? y + 1 : y, m: (m + n + 12) % 12 }));

  const inRange = (d: string) => !!end && d > start.slice(0, 10) && d < end.slice(0, 10);
  return (
    <div className="kv-cal" onMouseDown={(e) => e.target instanceof HTMLInputElement || e.preventDefault()}>
      <div className="kv-cal-fields">
        <DateField
          value={start}
          active={!!end && edge === "start"}
          onFocus={() => setEdge("start")}
          onDay={(d) => place("start", d + timeOfDay(start))}
          onTime={(t) => place("start", `${start.slice(0, 10) || today}T${t}`)}
        />
        {end && (
          <DateField
            value={end}
            active={edge === "end"}
            onFocus={() => setEdge("end")}
            onDay={(d) => place("end", d + timeOfDay(end))}
            onTime={(t) => place("end", `${end.slice(0, 10)}T${t}`)}
          />
        )}
      </div>
      <div className="kv-cal-head">
        <span className="kv-cal-month">
          {MONTHS[view.m]} {view.y}
        </span>
        <button
          type="button"
          className="kv-cal-today"
          onClick={() => setView({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 })}
        >
          Today
        </button>
        <button type="button" className="kv-cal-nav" aria-label="Previous month" onClick={() => move(-1)}>
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="kv-cal-nav" aria-label="Next month" onClick={() => move(1)}>
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="kv-cal-grid" role="grid">
        {WEEKDAYS.map((w) => (
          <span key={w} className="kv-cal-weekday">
            {w}
          </span>
        ))}
        {monthGrid(view.y, view.m).map((d) => {
          const selected = d === start.slice(0, 10) || (!!end && d === end.slice(0, 10));
          const cls = [
            "kv-cal-day",
            Number(d.slice(5, 7)) - 1 !== view.m && "is-other",
            d === today && "is-today",
            selected && "is-selected",
            inRange(d) && "is-in-range",
            end && d === start.slice(0, 10) && "is-range-start",
            end && d === end.slice(0, 10) && "is-range-end",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button key={d} type="button" className={cls} aria-pressed={selected} onClick={() => pickDay(d)}>
              {Number(d.slice(8, 10))}
            </button>
          );
        })}
      </div>
      {!dayOnly && (
      <>
      <div className="kv-cal-sep" />
      <Switch
        label="End date"
        on={!!end}
        onChange={(on) => {
          const s = start || today;
          // A new end falls a day after the start, so the range shows at once.
          onChange(on ? joinDate(s, addDays(s.slice(0, 10), 1) + timeOfDay(s)) : s);
          setEdge(on ? "end" : "start");
        }}
      />
      <Switch
        label="Include time"
        on={hasTime}
        onChange={(on) => {
          const s = start || today;
          const f = (v: string) => (on ? (v.length > 10 ? v : `${v}T09:00`) : v.slice(0, 10));
          onChange(joinDate(f(s), end ? f(end) : null));
        }}
      />
      </>
      )}
      {onRemind && start && <RemindRow value={value} remind={fitRemind(remind, value)} onRemind={onRemind} />}
      {onClear && (
        <>
          <div className="kv-cal-sep" />
          <button type="button" className="kv-cal-row kv-cal-clear" onClick={onClear}>
            Clear
          </button>
        </>
      )}
    </div>
  );
}
