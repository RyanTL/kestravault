import { useCallback, useEffect, useState } from "react";
import { Copy, MoreHorizontal, Pencil, Play, Plus, Trash2, Zap } from "lucide-react";
import { api, type Automation, type Database, type User } from "../api";
import { doneText } from "../actions/run";
import { ACTIONS } from "../actions/StepsEditor";
import { titleProperty } from "../actions/schemas";
import { editedAgo } from "../components/EditedButton";
import { whenText as dayText } from "../routines";
import { isScheduled, whenText } from "../../shared/automation.ts";
import { openAutomationSetup } from "./automationSetup";
import { Popover, anchorOf, type Anchor } from "./cells";
import type { LinkContext } from "./relation";
import { valueWords } from "./ViewRules";

// ── ⚡ ───────────────────────────────────────────────────────────────────────
// What a database does by itself (server/automations.ts): each automation with
// what starts it, how its last run went and a switch (menu).

const LABELS = new Map(ACTIONS.map((a) => [a.kind, a.label.replace(/( to)?…$/, "")]));

export function AutomationsMenu(props: { databaseId: string; data: Database; members: User[]; links: LinkContext; anchor: Anchor; onClose: () => void }) {
  const { databaseId, data, onClose } = props;
  const [list, setList] = useState<Automation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState<{ id: string; anchor: Anchor; deleting?: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setList((await api.get<{ automations: Automation[] }>(`/api/databases/${databaseId}/automations`)).automations);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [databaseId]);
  // Read again whenever the database changes: that's also when one has just run.
  useEffect(() => void load(), [load, data]);

  const act = async (fn: () => Promise<unknown>) => {
    setMore(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const open = (automation: Automation | null) => {
    onClose();
    openAutomationSetup({ databaseId, automation });
  };
  const turn = (a: Automation) => {
    setList((now) => now?.map((x) => (x.id === a.id ? { ...x, paused: !a.paused } : x)) ?? null);
    void act(() => api.patch(`/api/automations/${a.id}`, { paused: !a.paused })).then(() => load());
  };

  const all = [titleProperty(data), ...data.properties];
  const starts = (a: Automation) => whenText(a.when, all, (prop, value) => valueWords({ value }, all.find((p) => p.id === prop.id)!, props) || "…");
  const does = (a: Automation) => a.steps.map((s) => (s.do === "edit_pages" && s.which === "this" ? "Edit property" : LABELS.get(s.do))).join(", ");
  const chosen = list?.find((a) => a.id === more?.id);

  return (
    <Popover anchor={{ ...props.anchor, width: undefined }} onClose={onClose} width={340} className="db-automations" sheet>
      {error && (
        <div className="db-automations-error" role="alert">
          {error}
        </div>
      )}
      {list?.length === 0 && (
        <div className="db-automations-empty">
          <Zap size={22} strokeWidth={1.6} />
          <strong>Automations</strong>
          <span>Edit properties, add pages, notify people and more, whenever something changes here or at a time you choose.</span>
        </div>
      )}
      {!!list?.length && <div className="menu-label">Automations</div>}
      {list?.map((a) => {
        const last = a.runs[0];
        const wrong = a.pauseReason ?? a.problem ?? (last?.status === "error" ? last.error : null);
        return (
          <div key={a.id} className={`db-automation${a.paused ? " is-off" : ""}`}>
            <button className="db-automation-main" onClick={() => open(a)}>
              <span className="db-automation-name">{a.name || starts(a)}</span>
              <span className="db-automation-line">{a.name ? `${starts(a)} → ${does(a)}` : does(a)}</span>
              {wrong ? (
                <span className="db-automation-line is-wrong">{wrong}</span>
              ) : (
                (last || (a.nextRunAt && !a.paused)) && (
                  <span className="db-automation-line is-last">
                    {[a.nextRunAt && !a.paused ? `Next: ${dayText(a.nextRunAt)}` : "", last ? `${doneText(last.did)} ${editedAgo(last.at)}` : ""].filter(Boolean).join(" · ")}
                  </span>
                )
              )}
            </button>
            <button className="icon-btn" title="More" aria-label={`More for ${a.name || starts(a)}`} aria-haspopup="menu" onClick={(e) => setMore({ id: a.id, anchor: { ...anchorOf(e.currentTarget), width: undefined } })}>
              <MoreHorizontal size={15} />
            </button>
            <button className="db-automation-switch" role="switch" aria-checked={!a.paused} aria-label="Active" title={a.paused ? "Turn on" : "Turn off"} onClick={() => turn(a)}>
              <span className={`kv-switch${a.paused ? "" : " is-on"}`} aria-hidden />
            </button>
          </div>
        );
      })}
      {list && (
        <>
          {list.length > 0 && <div className="menu-sep" />}
          <button className="menu-item db-automation-new" onClick={() => open(null)}>
            <Plus size={15} /> New automation
          </button>
        </>
      )}
      {!list && !error && <div className="db-picker-hint">Loading…</div>}
      {more && chosen && (
        <Popover anchor={more.anchor} onClose={() => setMore(null)} width={200}>
          {more.deleting ? (
            <>
              <div className="db-repeat-ask">Delete this automation?</div>
              <button className="menu-item danger" onClick={() => void act(() => api.del(`/api/automations/${chosen.id}`))}>
                Delete
              </button>
              <button className="menu-item" onClick={() => setMore(null)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button className="menu-item" onClick={() => open(chosen)}>
                <Pencil size={15} /> Edit
              </button>
              <button
                className="menu-item"
                onClick={() =>
                  void act(() => api.post(`/api/databases/${databaseId}/automations`, { name: `${chosen.name || starts(chosen)} (copy)`.slice(0, 100), viewId: chosen.viewId, when: chosen.when, steps: chosen.steps, paused: true }))
                }
              >
                <Copy size={15} /> Duplicate
              </button>
              {isScheduled(chosen.when) && (
                <button className="menu-item" onClick={() => void act(() => api.post(`/api/automations/${chosen.id}/run`))}>
                  <Play size={15} /> Run now
                </button>
              )}
              <button className="menu-item danger" onClick={() => setMore({ ...more, deleting: true })}>
                <Trash2 size={15} /> Delete
              </button>
            </>
          )}
        </Popover>
      )}
    </Popover>
  );
}
