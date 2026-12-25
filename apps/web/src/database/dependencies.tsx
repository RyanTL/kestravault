import { useState } from "react";
import { DATE_SHIFTS, DEFAULT_DEPENDENCIES, type Dependencies, type DateShift, type DependencySettings } from "../../shared/dbdeps.ts";

const SHIFT_LABEL: Record<DateShift, string> = {
  overlap: "Only when dates overlap",
  keep: "Always, keeping the time between",
  none: "Never",
};

/** The Dependencies panel: how dates shift, turning them on, and off again. */
export function DependenciesMenu(props: { dependencies: Dependencies | null; onChange: (settings: DependencySettings) => void; onOff: () => void }) {
  const on = props.dependencies;
  const [draft, setDraft] = useState<DependencySettings>(DEFAULT_DEPENDENCIES);
  const { shift, avoidWeekends } = on ?? draft;
  const set = (patch: Partial<DependencySettings>) => (on ? props.onChange : setDraft)({ shift, avoidWeekends, ...patch });
  return (
    <div className="db-config">
      <div className="db-config-note">Show which rows wait for others, with arrows between them in a timeline.</div>
      <label className="db-config-field">
        <span>When a row's date moves, move the rows it blocks</span>
        <select className="db-select" value={shift} onChange={(e) => set({ shift: e.target.value as DateShift })}>
          {DATE_SHIFTS.map((s) => (
            <option key={s} value={s}>
              {SHIFT_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      {shift !== "none" && (
        <button className="menu-item db-config-switch" role="switch" aria-checked={avoidWeekends} onClick={() => set({ avoidWeekends: !avoidWeekends })}>
          <span>
            Avoid weekends
            <small>Moved rows don't start or end on one</small>
          </span>
          <span className={`kv-switch${avoidWeekends ? " is-on" : ""}`} aria-hidden />
        </button>
      )}
      {on ? (
        <>
          <div className="menu-sep" />
          <button className="menu-item" onClick={props.onOff}>
            Turn off dependencies
          </button>
          <div className="db-config-note">Turning them off keeps the Blocked by and Blocking properties and their links.</div>
        </>
      ) : (
        <button className="btn btn-primary" onClick={() => props.onChange(draft)}>
          Turn on dependencies
        </button>
      )}
    </div>
  );
}
