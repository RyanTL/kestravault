import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Pick, PickList, type PickRow } from "../actions/Pick";
import { DateCalendar } from "../components/DateCalendar";
import { whenText } from "../routines";
import { addDays, ymd } from "../../shared/dbdate.ts";
import { fullDate } from "../../shared/mention.ts";
import { DAY_NAMES, readTime, timeText } from "../../shared/routine.ts";
import { MAX_EVERY, WHICH, nextRepeat, nth, type Repeat, type RepeatUnit } from "../../shared/repeat.ts";
import { Popover, anchorOf, type Anchor } from "./cells";

// ── "Duplicate every…" ───────────────────────────────────────────────────────
// repeating templates, and its "Every…" for automations. First a list (Day, Weekday, Week…), then "Edit
// cadence": how often, on which days, at what time, from when, until when. It
// counts once it's saved, and closing it before asks.

const here = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
const today = (): string => ymd(new Date());

const PRESETS: { label: string; every: number; unit: RepeatUnit; weekdays?: true }[] = [
  { label: "Day", every: 1, unit: "day" },
  { label: "Weekday", every: 1, unit: "week", weekdays: true },
  { label: "Week", every: 1, unit: "week" },
  { label: "2 Weeks", every: 2, unit: "week" },
  { label: "Month", every: 1, unit: "month" },
  { label: "3 Months", every: 3, unit: "month" },
  { label: "6 Months", every: 6, unit: "month" },
  { label: "Year", every: 1, unit: "year" },
];
const UNITS: RepeatUnit[] = ["day", "week", "month", "year"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** What a unit needs beyond the number, from the day it starts. */
function withUnit(r: Repeat, unit: RepeatUnit): Repeat {
  const { days: _days, on: _on, weekday: _weekday, ...rest } = r;
  if (unit === "week") return { ...rest, unit, days: r.days ?? [1] };
  if (unit === "month") return { ...rest, unit, on: Number(r.start.slice(8, 10)) };
  return { ...rest, unit };
}

export function RepeatMenu(props: { saved: Repeat | null; /** When the saved one is due. */ next?: number | null; anchor: Anchor; onChange: (repeat: Repeat | null) => void; onClose: () => void }) {
  const { saved, onChange, onClose } = props;
  const [draft, setDraft] = useState<Repeat | null>(saved);
  const [leaving, setLeaving] = useState(false);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);

  if (!draft)
    return (
      <Popover anchor={{ ...props.anchor, width: undefined }} onClose={onClose} width={200} sheet>
        {PRESETS.map((p) => (
          <button
            key={p.label}
            className="menu-item"
            onClick={() => {
              const start = addDays(today(), 1);
              const next = withUnit({ every: p.every, unit: p.unit, time: "00:00", start, zone: here() }, p.unit);
              setDraft(p.weekdays ? { ...next, days: [1, 2, 3, 4, 5] } : next);
            }}
          >
            {p.label}
          </button>
        ))}
      </Popover>
    );

  if (leaving)
    return (
      <Popover anchor={{ ...props.anchor, width: undefined }} onClose={onClose} width={264} className="db-repeat" sheet>
        <div className="db-repeat-ask">Discard unsaved changes?</div>
        <button className="menu-item danger" onClick={onClose}>
          Discard
        </button>
        <button className="menu-item" onClick={() => setLeaving(false)}>
          Cancel
        </button>
      </Popover>
    );

  return (
    <Popover anchor={{ ...props.anchor, width: undefined }} onClose={() => (dirty ? setLeaving(true) : onClose())} width={264} className="db-repeat" sheet>
      <Cadence
        draft={draft}
        made={dirty ? null : props.next}
        onDraft={setDraft}
        onSave={() => {
          onChange(draft);
          onClose();
        }}
        onStop={() => {
          if (saved) onChange(null);
          onClose();
        }}
      />
    </Popover>
  );
}

function Cadence(props: { draft: Repeat; /** When it's due, for one that's saved. */ made: number | null | undefined; onDraft: (r: Repeat) => void; onSave: () => void; onStop: () => void }) {
  const { draft, onDraft } = props;
  const [every, setEvery] = useState(String(draft.every));
  const set = (patch: Partial<Repeat>) => onDraft({ ...draft, ...patch });
  const next = props.made ?? nextRepeat(draft, Date.now());
  const zones = () => {
    const all = Intl.supportedValuesOf("timeZone");
    return [...new Set([here(), draft.zone, ...all])].map((id): PickRow => ({ id, label: zoneName(id), hint: id === here() ? "Current time zone" : offsetOf(id), checked: id === draft.zone || undefined }));
  };
  return (
    <div>
      <div className="db-repeat-head">
        <span>Edit cadence</span>
        <button className="db-repeat-save" onClick={props.onSave} disabled={next === null}>
          Save
        </button>
      </div>
      <div className="db-repeat-row">
        <span>Every</span>
        <input
          className="db-menu-input db-repeat-every"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_EVERY}
          aria-label="Every how many"
          value={every}
          onChange={(e) => {
            setEvery(e.target.value);
            const n = Math.round(Number(e.target.value));
            if (n >= 1 && n <= MAX_EVERY) set({ every: n });
          }}
          onBlur={() => setEvery(String(draft.every))}
        />
        <Pick className="db-repeat-pick" label={unitName(draft.unit)} title="Unit" width={140}>
          {(close) => (
            <PickList
              rows={UNITS.map((u) => ({ id: u, label: unitName(u), checked: u === draft.unit || undefined }))}
              onPick={(u) => {
                if (u !== draft.unit) onDraft(withUnit(draft, u as RepeatUnit));
                close();
              }}
            />
          )}
        </Pick>
      </div>
      {draft.unit === "week" && (
        <div className="db-repeat-days" role="group" aria-label="Days of the week">
          {WEEK.map((d) => {
            const on = draft.days!.includes(d);
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                aria-label={DAY_NAMES[d]}
                className={on ? "is-on" : ""}
                // One day at least stays.
                onClick={() => (on && draft.days!.length === 1 ? undefined : set({ days: WEEK.filter((x) => (x === d ? !on : draft.days!.includes(x))) }))}
              >
                {DAY_NAMES[d]!.slice(0, 2)}
              </button>
            );
          })}
        </div>
      )}
      {draft.unit === "month" && (
        <div className="db-repeat-row">
          <span>On the</span>
          <Pick className="db-repeat-pick" label={draft.weekday === undefined ? nth(draft.on!) : WHICH[draft.on! - 1]} title="Which one" width={120}>
            {(close) => (
              <PickList
                rows={(draft.weekday === undefined ? Array.from({ length: 31 }, (_, i) => nth(i + 1)) : WHICH).map((label, i) => ({ id: String(i + 1), label, checked: draft.on === i + 1 || undefined }))}
                onPick={(id) => {
                  set({ on: Number(id) });
                  close();
                }}
              />
            )}
          </Pick>
          <Pick className="db-repeat-pick" label={draft.weekday === undefined ? "Day" : DAY_NAMES[draft.weekday]} title="Day" width={150}>
            {(close) => (
              <PickList
                rows={["Day", ...DAY_NAMES].map((label, i) => ({ id: String(i - 1), label, checked: (draft.weekday ?? -1) === i - 1 || undefined }))}
                onPick={(id) => {
                  const { weekday, ...rest } = draft;
                  const picked = Number(id);
                  if (picked < 0) onDraft({ ...rest, on: weekday === undefined ? draft.on : Number(draft.start.slice(8, 10)) });
                  else onDraft({ ...rest, weekday: picked, on: weekday === undefined ? Math.min(5, Math.ceil(draft.on! / 7)) : draft.on });
                  close();
                }}
              />
            )}
          </Pick>
        </div>
      )}
      <Line label="At" value={timeText(draft.time)} width={170}>
        {(close) => (
          <PickList
            search="Type a time"
            max={100}
            rows={TIMES.map((t) => ({ id: t, label: timeText(t), checked: t === draft.time || undefined }))}
            extra={(q) => {
              const t = readTime(q);
              return t && !TIMES.some((x) => x === t && timeText(x).toLowerCase().includes(q.toLowerCase())) ? [{ id: t, label: timeText(t) }] : [];
            }}
            onPick={(time) => {
              set({ time });
              close();
            }}
          />
        )}
      </Line>
      <div className="menu-sep" />
      <Line label="Starting" value={dayName(draft.start)} width={260}>
        {(close) => (
          <DateCalendar
            dayOnly
            value={draft.start}
            onChange={(start) => {
              onDraft({ ...draft, start, ...(draft.until && draft.until < start ? { until: start } : {}) });
              close();
            }}
          />
        )}
      </Line>
      <Ending draft={draft} onDraft={onDraft} />
      <Line label="Time zone" value={zoneName(draft.zone)} width={280}>
        {(close) => (
          <PickList
            search="Search time zones"
            rows={zones()}
            max={80}
            onPick={(zone) => {
              set({ zone });
              close();
            }}
          />
        )}
      </Line>
      <div className="menu-sep" />
      <button className="menu-item" onClick={props.onStop}>
        Cancel recurrence
      </button>
      <div className="menu-sep" />
      <div className="db-repeat-next">
        Next occurrence:
        <br />
        {next === null ? "None. It ends before it comes round." : whenText(next)}
      </div>
    </div>
  );
}

/** Never, after a number of times, or on a day. */
function Ending({ draft, onDraft }: { draft: Repeat; onDraft: (r: Repeat) => void }) {
  const [runs, setRuns] = useState(String(draft.runs ?? 10));
  const { runs: _runs, until: _until, ...forever } = draft;
  return (
    <>
      <Line label="Ending" value={draft.runs ? "After a number of times" : draft.until ? "On a date" : "Never"} width={200}>
        {(close) => (
          <PickList
            rows={[
              { id: "never", label: "Never", checked: (!draft.runs && !draft.until) || undefined },
              { id: "runs", label: "Number of times", checked: !!draft.runs || undefined },
              { id: "until", label: "Specific date", checked: !!draft.until || undefined },
            ]}
            onPick={(id) => {
              if (id === "never") onDraft(forever);
              else if (id === "runs") onDraft({ ...forever, runs: Number(runs) || 10 });
              else onDraft({ ...forever, until: draft.until ?? addDays(draft.start, 30) });
              close();
            }}
          />
        )}
      </Line>
      {draft.runs !== undefined && (
        <label className="db-repeat-row">
          <span>Times</span>
          <input
            className="db-menu-input db-repeat-every"
            type="number"
            inputMode="numeric"
            min={1}
            max={9999}
            aria-label="Number of times"
            value={runs}
            onChange={(e) => {
              setRuns(e.target.value);
              const n = Math.round(Number(e.target.value));
              if (n >= 1 && n <= 9999) onDraft({ ...forever, runs: n });
            }}
            onBlur={() => setRuns(String(draft.runs))}
          />
        </label>
      )}
      {draft.until && (
        <Line label="Last day" value={dayName(draft.until)} width={260}>
          {(close) => (
            <DateCalendar
              dayOnly
              value={draft.until!}
              onChange={(until) => {
                onDraft({ ...forever, until: until < draft.start ? draft.start : until });
                close();
              }}
            />
          )}
        </Line>
      )}
    </>
  );
}

/** "At    12:00 AM ›": a row that opens what sets it. */
function Line(props: { label: string; value: string; width: number; children: (close: () => void) => React.ReactNode }) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <button className="menu-item db-repeat-line" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={(e) => setAnchor(anchor ? null : { ...anchorOf(e.currentTarget), width: undefined })}>
        <span>{props.label}</span>
        <span className="db-repeat-value">{props.value}</span>
        <ChevronRight size={14} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={close} width={props.width} className="kv-pick-menu">
          {props.children(close)}
        </Popover>
      )}
    </>
  );
}

/** Every 15 minutes of a day. */
const TIMES = Array.from({ length: 96 }, (_, i) => `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);
const unitName = (u: RepeatUnit): string => u[0]!.toUpperCase() + u.slice(1);
const dayName = (day: string): string => (day === today() ? "Today" : day === addDays(today(), 1) ? "Tomorrow" : fullDate(day));
/** "America/Puerto_Rico" as "Puerto Rico". */
const zoneName = (zone: string): string => zone.split("/").at(-1)!.replace(/_/g, " ");
const offsetOf = (zone: string): string => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts().find((p) => p.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
};
