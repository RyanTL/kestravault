import { useEffect, useRef, useState } from "react";
import { CalendarClock, ChevronDown, ChevronLeft, Loader2, MessageSquare, MoreHorizontal, Pencil, Play, Plus, Sparkles, Trash2 } from "lucide-react";
import type { Routine } from "../api";
import { openChat } from "../aiWatch";
import { askForRoutine, deleteRoutine, editRoutine, runRoutine, saveRoutine, useRoutines, whenText } from "../routines";
import { PopMenu } from "./PopMenu";

// ── Routines ─────────────────────────────────────────────────────────────────
// Library → Routines: what Kestra AI does for you on a schedule.
// New routine starts a chat that sets it up, as there; the arrow beside it has
// a form for doing it yourself.

export function RoutinesView(props: { onBack?: () => void }) {
  const routines = useRoutines();
  const [adding, setAdding] = useState<DOMRect | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const [error, setError] = useState("");
  const newRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    document.title = "Routines · KestraVault";
  }, []);
  const attempt = (run: Promise<unknown>) => {
    setError("");
    run.catch((err: Error) => setError(err.message));
  };
  const chosen = menu && routines?.find((r) => r.id === menu.id);

  return (
    <div className="page-shell">
      <header className="topbar">
        {props.onBack && (
          <button className="icon-btn m-back" title="Back" onClick={props.onBack}>
            <ChevronLeft size={24} strokeWidth={1.8} />
          </button>
        )}
        <nav className="crumbs">
          <span className="crumb-wrap">
            <span className="crumb">
              <span className="crumb-icon">
                <CalendarClock size={14} strokeWidth={1.8} />
              </span>
              <span className="crumb-title">Routines</span>
            </span>
          </span>
        </nav>
      </header>
      <div className="page-scroll">
        <article className="page is-wide tasks-page">
          <div className="routines-top">
            <h1 className="tasks-title">Routines</h1>
            <span className="tasks-new" ref={newRef}>
              <button className="btn tasks-new-btn" onClick={askForRoutine}>
                New routine
              </button>
              <button className="btn tasks-new-more" title="More ways to add a routine" onClick={() => setAdding(newRef.current!.getBoundingClientRect())}>
                <ChevronDown size={14} />
              </button>
            </span>
          </div>
          {error && <div className="chat-error">{error}</div>}
          {routines && (
            <div className="skills-list">
              {routines.map((r) => (
                <div key={r.id} className={`skill-row routine-row${r.paused || !r.nextRunAt ? " is-off" : ""}`}>
                  <button className="skill-open" onClick={() => editRoutine(r.id)}>
                    <span className="skill-row-icon">
                      {r.runs[0]?.status === "running" ? <Loader2 size={17} className="spin" /> : <CalendarClock size={17} strokeWidth={1.7} />}
                    </span>
                    <span className="skill-row-text">
                      <span className="skill-row-title">{r.name}</span>
                      <span className="skill-row-desc">{r.when}</span>
                      <Meta routine={r} />
                    </span>
                  </button>
                  <button
                    className="skill-row-switch"
                    role="switch"
                    aria-checked={!r.paused && !!r.nextRunAt}
                    aria-label={`Run ${r.name} on its schedule`}
                    onClick={() => (r.paused || r.nextRunAt ? attempt(saveRoutine(r.id, { paused: !r.paused })) : editRoutine(r.id))}
                  >
                    <span className={`kv-switch${!r.paused && r.nextRunAt ? " is-on" : ""}`} aria-hidden />
                  </button>
                  <button className="icon-btn" title={`More for ${r.name}`} onClick={(e) => setMenu({ id: r.id, anchor: e.currentTarget.getBoundingClientRect() })}>
                    <MoreHorizontal size={16} />
                  </button>
                </div>
              ))}
              {!routines.length && (
                <div className="skills-empty">
                  <CalendarClock size={28} strokeWidth={1.4} />
                  <p>
                    <strong>Your routines will show up here</strong>
                  </p>
                  <p>Have Kestra AI do something every morning, every Monday or once on a day you pick. It works with every app closed, and the answer waits in your Inbox.</p>
                  <button className="btn" onClick={askForRoutine}>
                    <Plus size={14} /> New routine
                  </button>
                </div>
              )}
            </div>
          )}
        </article>
      </div>
      {adding && (
        <PopMenu anchor={adding} onClose={() => setAdding(null)}>
          <button className="menu-item" onClick={() => (setAdding(null), askForRoutine())}>
            <Sparkles size={15} /> Ask Kestra AI
          </button>
          <button className="menu-item" onClick={() => (setAdding(null), editRoutine(null))}>
            <Pencil size={15} /> Fill it in yourself
          </button>
        </PopMenu>
      )}
      {menu && chosen && (
        <PopMenu anchor={menu.anchor} onClose={() => setMenu(null)}>
          <button className="menu-item" disabled={chosen.runs[0]?.status === "running"} onClick={() => (setMenu(null), attempt(runRoutine(chosen.id)))}>
            <Play size={15} /> Run now
          </button>
          <button className="menu-item" onClick={() => (setMenu(null), editRoutine(chosen.id))}>
            <Pencil size={15} /> Edit
          </button>
          <button className="menu-item" disabled={!chosen.threadId} onClick={() => (setMenu(null), openChat(chosen.threadId!))}>
            <MessageSquare size={15} /> Open its chat
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item danger"
            onClick={() => {
              setMenu(null);
              if (confirm(`Delete “${chosen.name}”? The chat with its answers stays.`)) attempt(deleteRoutine(chosen.id));
            }}
          >
            <Trash2 size={15} /> Delete
          </button>
        </PopMenu>
      )}
    </div>
  );
}

/** What there is to know at a glance: running, paused, failed, or when it runs next. */
function Meta({ routine: r }: { routine: Routine }) {
  const last = r.runs[0];
  const text =
    last?.status === "running"
      ? "Running"
      : r.pauseReason
        ? "Paused after failing"
        : r.paused
          ? "Paused"
          : !r.nextRunAt
            ? last
              ? `Ran ${whenText(last.at).replace(/^[TY]/, (c) => c.toLowerCase())}`
              : "Done"
            : last?.status === "error"
              ? "Last run failed"
              : `Next ${whenText(r.nextRunAt).replace(/^T/, "t")}`;
  return (
    <span className={`skill-row-meta routine-meta${r.pauseReason || (last?.status === "error" && !r.paused) ? " is-bad" : ""}`} title={r.pauseReason ?? last?.error ?? undefined}>
      {text}
    </span>
  );
}

/** Under a reply that set up or changed a routine: what it is now, to change or pause. */
export function RoutineCard({ id }: { id: string }) {
  const r = useRoutines()?.find((x) => x.id === id);
  if (!r) return null; // deleted since
  const on = !r.paused && !!r.nextRunAt;
  return (
    <div className="routine-card">
      <span className="skill-row-icon">
        <CalendarClock size={17} strokeWidth={1.7} />
      </span>
      <button className="routine-card-text" onClick={() => editRoutine(r.id)}>
        <strong>{r.name}</strong>
        <span>{r.when}</span>
        <span className="routine-card-next">{on ? `Next ${whenText(r.nextRunAt!).replace(/^T/, "t")}` : r.paused ? "Paused" : "Won't run again"}</span>
      </button>
      <button
        className="skill-row-switch"
        role="switch"
        aria-checked={on}
        aria-label={`Run ${r.name} on its schedule`}
        onClick={() => (r.paused || r.nextRunAt ? void saveRoutine(r.id, { paused: !r.paused }).catch((err: Error) => alert(err.message)) : editRoutine(r.id))}
      >
        <span className={`kv-switch${on ? " is-on" : ""}`} aria-hidden />
      </button>
    </div>
  );
}
