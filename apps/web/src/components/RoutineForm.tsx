import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, ChevronDown, CircleAlert, Clock, Loader2, MinusCircle, Trash2, X } from "lucide-react";
import { DAY_NAMES, nextRun, type Every, type Schedule } from "../../shared/routine.ts";
import type { AiModelInfo, Routine, RoutineRun } from "../api";
import { openChat } from "../aiWatch";
import { deleteRoutine, saveRoutine, useRoutines, whenText } from "../routines";

const WEEK = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAYS = "1,2,3,4,5";
type Often = Every | "weekday";

const pad = (n: number) => String(n).padStart(2, "0");
const dayFrom = (at: Date) => `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;

/** A routine's form: what to do, when, and how its last runs went. */
export function RoutineForm(props: { id: string | null; models: AiModelInfo[]; onClose: () => void }) {
  const routines = useRoutines();
  const routine = props.id ? routines?.find((r) => r.id === props.id) : undefined;
  if (props.id && !routine) return null; // still loading, or deleted
  return <Form key={props.id ?? "new"} {...props} routine={routine} />;
}

function Form(props: { routine?: Routine; models: AiModelInfo[]; onClose: () => void }) {
  const { routine, onClose } = props;
  const had = routine?.schedule;
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(routine?.name ?? "");
  const [prompt, setPrompt] = useState(routine?.prompt ?? "");
  const [often, setOften] = useState<Often>(had ? (had.every === "week" && had.days!.join() === WEEKDAYS ? "weekday" : had.every) : "weekday");
  const [time, setTime] = useState(had?.time ?? "08:00");
  const [days, setDays] = useState<number[]>(had?.days ?? [new Date().getDay()]);
  const [day, setDay] = useState(had?.day ?? 1);
  const [date, setDate] = useState(() => had?.date ?? dayFrom(new Date(Date.now() + 86_400_000)));
  const [zone, setZone] = useState(routine?.timeZone ?? here);
  const [model, setModel] = useState(routine?.model ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!routine && !matchMedia("(pointer: coarse)").matches) nameRef.current?.focus();
  }, [routine]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);

  const schedule: Schedule =
    often === "weekday"
      ? { every: "week", time, days: [1, 2, 3, 4, 5] }
      : often === "week"
        ? { every: "week", time, days: [...days].sort((a, b) => a - b) }
        : often === "month"
          ? { every: "month", time, day }
          : often === "once"
            ? { every: "once", time, date }
            : { every: "day", time };
  const complete = /^\d\d:\d\d$/.test(time) && (often !== "week" || days.length > 0) && (often !== "once" || /^\d{4}-\d\d-\d\d$/.test(date));
  const next = complete ? nextRun(schedule, zone, Date.now()) : null;

  const attempt = async (run: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await run();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    void attempt(() =>
      saveRoutine(routine?.id ?? null, {
        name,
        prompt,
        model: model || null,
        // Left out when it's the same: a one-time routine that ran can still be renamed.
        ...(routine && JSON.stringify(schedule) === JSON.stringify(had) && zone === routine.timeZone ? {} : { schedule, timeZone: zone }),
      }),
    );
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form className="modal routine-form" role="dialog" aria-label={routine ? "Edit routine" : "New routine"} onMouseDown={(e) => e.stopPropagation()} onSubmit={save}>
        <header className="routine-head">
          <strong>{routine ? "Edit routine" : "New routine"}</strong>
          <button type="button" className="icon-btn" title="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>
        <div className="routine-body">
          <label className="routine-field">
            <span>Name</span>
            <input ref={nameRef} value={name} maxLength={100} placeholder="What's due today" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="routine-field">
            <span>What Kestra AI does each time</span>
            <textarea
              value={prompt}
              rows={5}
              placeholder="Look at my Tasks database and tell me what's due today and what's late, the most urgent first."
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <div className="routine-field">
            <span>When</span>
            <div className="routine-when">
              <span className="select-wrap">
                <select aria-label="How often" value={often} onChange={(e) => setOften(e.target.value as Often)}>
                  <option value="day">Every day</option>
                  <option value="weekday">Every weekday</option>
                  <option value="week">Every week</option>
                  <option value="month">Every month</option>
                  <option value="once">Once</option>
                </select>
                <ChevronDown size={14} className="select-chevron" />
              </span>
              {often === "month" && (
                <span className="select-wrap">
                  <select aria-label="Day of the month" value={day} onChange={(e) => setDay(Number(e.target.value))}>
                    {Array.from({ length: 31 }, (_, i) => (
                      <option key={i + 1} value={i + 1}>
                        {i === 30 ? "Last day" : `Day ${i + 1}`}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} className="select-chevron" />
                </span>
              )}
              {often === "once" && <input type="date" aria-label="Date" value={date} min={dayFrom(new Date())} onChange={(e) => setDate(e.target.value)} />}
              <span className="dim">at</span>
              <input type="time" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value.slice(0, 5))} />
            </div>
            {often === "week" && (
              <div className="routine-days" role="group" aria-label="Days of the week">
                {WEEK.map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={days.includes(d)}
                    aria-label={DAY_NAMES[d]}
                    className={days.includes(d) ? "is-on" : ""}
                    onClick={() => setDays((ds) => (ds.includes(d) ? ds.filter((x) => x !== d) : [...ds, d]))}
                  >
                    {DAY_NAMES[d]!.slice(0, 2)}
                  </button>
                ))}
              </div>
            )}
            <small className="dim">
              {next ? `${routine?.paused ? "Would run next" : "Next"}: ${whenText(next)}.` : complete ? "That time has passed." : "Pick when it runs."}
              {zone !== here && (
                <>
                  {" "}
                  The time is {zone.replace(/_/g, " ")}&apos;s.{" "}
                  <button type="button" className="link-btn" onClick={() => setZone(here)}>
                    Use {here.replace(/_/g, " ")}
                  </button>
                </>
              )}
            </small>
          </div>
          <label className="routine-field">
            <span>Model</span>
            <span className="select-wrap">
              <select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">Default</option>
                {props.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
                {model && !props.models.some((m) => m.id === model) && <option value={model}>{model}</option>}
              </select>
              <ChevronDown size={14} className="select-chevron" />
            </span>
            {props.models.find((m) => m.id === model) && props.models.find((m) => m.id === model)!.provider !== "claude" && (
              <small className="dim">Only Claude models can look things up and change pages. This one just writes.</small>
            )}
          </label>
          {!!routine?.runs.length && (
            <div className="routine-field">
              <span>Last runs</span>
              <ul className="routine-runs">
                {routine.runs.slice(0, 5).map((r) => (
                  <Run key={r.id} run={r} onOpen={onClose} />
                ))}
              </ul>
            </div>
          )}
          {error && <div className="chat-error">{error}</div>}
        </div>
        <footer className="routine-foot">
          {routine && (
            <button
              type="button"
              className="btn btn-ghost danger"
              disabled={busy}
              onClick={() => confirm(`Delete “${routine.name}”? The chat with its answers stays.`) && void attempt(() => deleteRoutine(routine.id))}
            >
              <Trash2 size={14} /> Delete
            </button>
          )}
          <span className="grow" />
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button className="btn tasks-new-btn" disabled={busy || !name.trim() || !prompt.trim() || !complete}>
            {routine ? "Save" : "Create"}
          </button>
        </footer>
      </form>
    </div>
  );
}

const tokens = (n: number) => (n < 1000 ? `${n}` : n < 1_000_000 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1)}M`);

/** "Today at 8:00 AM · 24k tokens", opening its chat. */
function Run({ run, onOpen }: { run: RoutineRun; onOpen: () => void }) {
  const icon =
    run.status === "running" ? (
      <Loader2 size={13} className="spin" />
    ) : run.status === "done" ? (
      <Check size={13} />
    ) : run.status === "error" ? (
      <CircleAlert size={13} />
    ) : run.status === "missed" ? (
      <Clock size={13} />
    ) : (
      <MinusCircle size={13} />
    );
  const note = run.status === "running" ? "Running" : run.status === "stopped" ? "Stopped" : run.error;
  return (
    <li className={run.status === "error" ? "failed" : ""}>
      {icon}
      <button
        type="button"
        disabled={!run.threadId}
        onClick={() => {
          onOpen();
          openChat(run.threadId!);
        }}
      >
        {whenText(run.at)}
      </button>
      {note && <span className="routine-run-note">{note}</span>}
      {run.tokens !== null && (
        <span className="routine-run-use" title={run.cost ? `About $${run.cost.toFixed(2)} at API prices. On a Claude plan it counts against the plan's limits instead.` : undefined}>
          {tokens(run.tokens)} tokens
        </span>
      )}
    </li>
  );
}
