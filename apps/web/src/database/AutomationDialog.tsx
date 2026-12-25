import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarClock, Check, Copy, FilePlus2, Pencil, Plus, Webhook, X, Zap } from "lucide-react";
import { api, type Automation, type Database, type Property } from "../api";
import type { Workspace } from "../store";
import { copyText } from "../copyText";
import { useDirectory } from "../directory";
import { Confirm } from "../actions/Confirm";
import { Pick, PickList, type PickRow } from "../actions/Pick";
import { StepsEditor } from "../actions/StepsEditor";
import { titleProperty, useSchema } from "../actions/schemas";
import { MAX_STEPS, type Step } from "../../shared/actions.ts";
import { ANY, MAX_TRIGGERS, canWatch, conditionLabel, isPageless, needsPage, repeatWords, stepsProblem, whenProblem, type Trigger, type When } from "../../shared/automation.ts";
import { ymd } from "../../shared/dbdate.ts";
import { filterOps } from "../../shared/dbquery.ts";
import type { Repeat } from "../../shared/repeat.ts";
import { AUTOMATION_SETUP, openAutomationSetup, type AutomationToSetUp } from "./automationSetup";
import { PropertyIcon, anchorOf, type Anchor } from "./cells";
import { makeLinkContext } from "./relation";
import { RepeatMenu } from "./RepeatMenu";
import { ViewIcon } from "./ViewIcon";
import { FilterValue, valueWords } from "./ViewRules";

// ── An automation's setup ────────────────────────────────────────────────────
// editor for one: its name, When (the triggers, any or all of them),
// which pages it's for, and Do (the same steps as a button's). Nothing changes
// until it's saved.

export default function AutomationSetupHost({ theme }: { theme: "light" | "dark" }) {
  const [open, setOpen] = useState<AutomationToSetUp | null>(null);
  const { ws } = useDirectory();
  const data = useSchema(open?.databaseId);
  useEffect(() => {
    const onOpen = (e: Event) => setOpen((e as CustomEvent<AutomationToSetUp>).detail);
    addEventListener(AUTOMATION_SETUP, onOpen);
    return () => removeEventListener(AUTOMATION_SETUP, onOpen);
  }, []);
  return open && ws && data && <AutomationSetup key={open.automation?.id ?? "new"} databaseId={open.databaseId} automation={open.automation} data={data} ws={ws} theme={theme} onClose={() => setOpen(null)} />;
}

const START: When = { match: "any", triggers: [] };
const daily = (): Repeat => ({ every: 1, unit: "day", time: "09:00", start: ymd(new Date()), zone: Intl.DateTimeFormat().resolvedOptions().timeZone });

function AutomationSetup(props: { databaseId: string; automation: Automation | null; data: Database; ws: Workspace; theme: "light" | "dark"; onClose: () => void }) {
  const { databaseId, automation, data, ws, theme, onClose } = props;
  const { pages, user } = useDirectory();
  const [name, setName] = useState(automation?.name ?? "");
  const [when, setWhen] = useState<When>(automation?.when ?? START);
  const [viewId, setViewId] = useState<string | null>(automation?.viewId ?? null);
  const [steps, setSteps] = useState<Step[]>(automation?.steps ?? []);
  const [fresh, setFresh] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const links = useMemo(() => makeLinkContext(ws.pages, () => {}), [ws.pages]);

  const all = [titleProperty(data), ...data.properties];
  const scheduled = isPageless(when);
  const changed =
    JSON.stringify([name.trim(), when, viewId, steps]) !== JSON.stringify([automation?.name ?? "", automation?.when ?? START, automation?.viewId ?? null, automation?.steps ?? []]);
  const problem = whenProblem(when, all) ?? stepsProblem(steps) ?? (scheduled && needsPage(steps) ? "There’s no page to edit here: choose “Edit pages in…”" : null);
  const page = [...pages.values()].find((p) => p.parentId === databaseId)?.id ?? "";
  const views = data.views.filter((v) => v.type !== "dashboard" && v.type !== "form");
  const view = views.find((v) => v.id === viewId);
  const owner = automation && automation.userId !== user?.id ? ws.members.find((m) => m.id === automation.userId) : null;

  const setTrigger = (i: number, t: Trigger | null) => setWhen((w) => ({ ...w, triggers: t ? w.triggers.map((x, at) => (at === i ? t : x)) : w.triggers.filter((_, at) => at !== i) }));
  const add = (id: string) => {
    const t: Trigger = id === "added" ? { on: "added" } : id === "schedule" ? { on: "schedule", repeat: daily() } : id === "webhook" ? { on: "webhook", fields: [] } : { on: "edited", property: id };
    setFresh(when.triggers.length);
    setWhen((w) => ({ ...w, triggers: [...w.triggers, t] }));
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), when, steps, viewId: scheduled ? null : (view?.id ?? null) };
    try {
      if (automation) await api.patch(`/api/automations/${automation.id}`, body);
      else {
        const made = await api.post<{ automation: Automation }>(`/api/databases/${databaseId}/automations`, body);
        // Its address is there once it's made: stay, to copy it.
        if (made.automation.hookPath) return openAutomationSetup({ databaseId, automation: made.automation });
      }
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const leave = () => (changed ? setLeaving(true) : onClose());
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A menu that's open over it takes Escape first.
      if (e.key !== "Escape" || document.querySelector(".db-popover, .page-menu, .bn-suggestion-menu, .kv-confirm")) return;
      e.preventDefault();
      e.stopPropagation();
      latest.current();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, []);

  return createPortal(
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && leave()}>
      <div className="modal db-button-setup" role="dialog" aria-modal="true" aria-label={automation ? "Edit automation" : "New automation"}>
        <div className="db-button-head">
          <Zap size={17} strokeWidth={1.8} className="db-automation-zap" />
          <input autoFocus={!automation && matchMedia("(pointer: fine)").matches} value={name} maxLength={100} placeholder={automation ? "Untitled automation" : "New automation"} aria-label="Automation name" onChange={(e) => setName(e.target.value)} />
          <button type="button" className="icon-btn" title="Close" aria-label="Close" onClick={leave}>
            <X size={17} />
          </button>
        </div>
        <div className="db-button-body kv-btn-setup">
          {!scheduled && (
            <div className="db-automation-scope">
              For
              <Pick label={view ? view.name : viewId ? "a deleted view" : "all pages"} empty={!!viewId && !view} title="Which pages" width={240}>
                {(close) => (
                  <PickList
                    rows={[
                      { id: "", label: "All pages", checked: !viewId || undefined },
                      ...views.map((v): PickRow => ({ id: v.id, label: v.name, icon: <ViewIcon type={v.type} size={16} />, group: "Pages a view shows", checked: v.id === viewId || undefined })),
                    ]}
                    onPick={(id) => {
                      setViewId(id || null);
                      close();
                    }}
                  />
                )}
              </Pick>
            </div>
          )}
          <div className="kv-btn-part db-automation-when">
            When
            {when.triggers.length > 1 && (
              <Pick label={when.match === "all" ? "all of these happen" : "any of these happens"} title="Any or all" width={220}>
                {(close) => (
                  <PickList
                    rows={[
                      { id: "any", label: "Any of these happens", checked: when.match === "any" || undefined },
                      { id: "all", label: "All of these happen", checked: when.match === "all" || undefined },
                    ]}
                    onPick={(match) => {
                      setWhen({ ...when, match: match as When["match"] });
                      close();
                    }}
                  />
                )}
              </Pick>
            )}
          </div>
          <div className="db-triggers">
            {when.triggers.map((t, i) => (
              <TriggerCard key={i} trigger={t} fresh={fresh === i} hookPath={automation?.hookPath} next={JSON.stringify(t) === JSON.stringify(automation?.when.triggers[i]) ? automation?.nextRunAt : null} all={all} data={data} members={ws.members} links={links} onChange={(next) => setTrigger(i, next)} />
            ))}
          </div>
          {!scheduled && when.triggers.length < MAX_TRIGGERS && (
            <Pick
              className="kv-step-add"
              width={280}
              title={when.triggers.length ? "Add trigger" : "New trigger"}
              label={
                <>
                  <Plus size={16} strokeWidth={1.8} /> {when.triggers.length ? "Add trigger" : "New trigger"}
                </>
              }
            >
              {(close) => (
                <PickList
                  search="Search triggers…"
                  empty="No triggers match."
                  rows={triggerRows(all, !when.triggers.length)}
                  onPick={(id) => {
                    close();
                    add(id);
                  }}
                />
              )}
            </Pick>
          )}
          <div className="kv-btn-line db-automation-gap" aria-hidden />
          <div className="kv-btn-part">
            Do {steps.length >= MAX_STEPS && <span className="dim">{MAX_STEPS} actions at most</span>}
          </div>
          <StepsEditor steps={steps} onChange={setSteps} pageId={page} database={databaseId} theme={theme} starts={scheduled ? "time" : "page"} given={when.triggers.flatMap((t) => (t.on === "webhook" ? t.fields : []))} />
          {owner && <p className="db-automation-owner">It works as {owner.name}. Once you change what it does, it works as you.</p>}
        </div>
        <div className="db-button-foot">
          {error && (
            <span className="db-file-error" role="alert">
              {error}
            </span>
          )}
          {!error && changed && problem && <span className="db-automation-todo">{problem}</span>}
          <button type="button" className="btn btn-outline" onClick={leave}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!changed || !!problem || busy} onClick={() => void save()}>
            {automation ? "Save" : "Create"}
          </button>
        </div>
      </div>
      {leaving && (
        <Confirm
          message={problem ? "Leave without saving? It isn’t finished yet." : automation ? "Save the changes to this automation?" : "Create this automation?"}
          yes={problem ? "Keep editing" : automation ? "Save" : "Create"}
          no="Discard"
          answer={(yes) => {
            setLeaving(false);
            if (!yes) onClose();
            else if (!problem) void save();
          }}
          dismiss={() => setLeaving(false)}
        />
      )}
    </div>,
    document.querySelector(".app") ?? document.body,
  );
}

const ico = { size: 16, strokeWidth: 1.7 };

/** What can start one. A schedule goes by itself, so it's there only while there's nothing else. */
const triggerRows = (all: Property[], first: boolean): PickRow[] => [
  { id: "added", label: "Page added", icon: <FilePlus2 {...ico} /> },
  { id: ANY, label: "Any property edited", icon: <Pencil {...ico} /> },
  ...(first ? [{ id: "schedule", label: "Every…", hint: "At a time", icon: <CalendarClock {...ico} /> }, { id: "webhook", label: "Webhook received", hint: "From outside", icon: <Webhook {...ico} /> }] : []),
  ...all.filter(canWatch).map((p) => ({ id: p.id, label: p.name, icon: <PropertyIcon type={p.type} size={16} />, group: "When a property is edited" })),
];

function TriggerCard(props: {
  trigger: Trigger;
  fresh: boolean;
  hookPath: string | undefined;
  next: number | null | undefined;
  all: Property[];
  data: Database;
  members: Workspace["members"];
  links: ReturnType<typeof makeLinkContext>;
  onChange: (t: Trigger | null) => void;
}) {
  const { trigger: t, all, onChange } = props;
  const [copied, setCopied] = useState(false);
  const [repeating, setRepeating] = useState<Anchor | null>(null);
  const cadence = useRef<HTMLButtonElement>(null);
  // A schedule that was just added opens where its time is set.
  useEffect(() => {
    if (props.fresh && cadence.current) setRepeating(anchorOf(cadence.current));
  }, [props.fresh]);

  const card = (icon: React.ReactNode, words: React.ReactNode) => (
    <div className="kv-btn-when db-trigger">
      {icon}
      <div className="db-trigger-words">{words}</div>
      <button type="button" className="icon-btn" title="Remove" aria-label="Remove trigger" onClick={() => onChange(null)}>
        <X size={15} />
      </button>
    </div>
  );

  if (t.on === "added") return card(<FilePlus2 {...ico} />, <span>Page added</span>);
  if (t.on === "schedule")
    return (
      <>
        {card(
          <CalendarClock {...ico} />,
          <button ref={cadence} type="button" className="kv-pick" aria-haspopup="dialog" onClick={(e) => setRepeating(anchorOf(e.currentTarget))}>
            <span className="kv-pick-label">{repeatWords(t.repeat)}</span>
          </button>,
        )}
        {repeating && <RepeatMenu saved={t.repeat} next={props.next} anchor={repeating} onChange={(repeat) => onChange(repeat && { on: "schedule", repeat })} onClose={() => setRepeating(null)} />}
      </>
    );
  if (t.on === "webhook")
    return (
      <>
        {card(<Webhook {...ico} />, <span>Webhook received</span>)}
        <div className="db-hook">
          <label>
            What it sends
            <input className="db-menu-input" defaultValue={t.fields.join(", ")} placeholder="title, amount, note" autoCapitalize="off" spellCheck={false} onChange={(e) => onChange({ on: "webhook", fields: [...new Set(e.target.value.split(",").map((f) => f.trim()).filter(Boolean))] })} />
          </label>
          <small>The names in the JSON it posts, separated by commas. Use them in the actions with @.</small>
          {props.hookPath ? (
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => {
                copyText(`${location.origin}${props.hookPath}`);
                setCopied(true);
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy address"}
            </button>
          ) : (
            <small>Create it to get its address.</small>
          )}
          {props.hookPath && <small>Anything that can reach your server can POST to it, like an iPhone Shortcut. Keep it private: whoever has it can start this.</small>}
        </div>
      </>
    );
  if (t.property === ANY) return card(<Pencil {...ico} />, <span>Any property edited</span>);

  const prop = all.find((p) => p.id === t.property);
  if (!prop) return card(<Pencil {...ico} />, <span className="is-wrong">A deleted property</span>);
  const ops = filterOps(prop.type, prop.config);
  const op = ops.find((o) => o.op === t.op);
  return card(
    <PropertyIcon type={prop.type} size={16} />,
    <>
      <span>{prop.name}</span>
      <Pick label={op ? conditionLabel(prop, op.op) : "is edited"} title="Condition" width={220}>
        {(close) => (
          <PickList
            rows={[{ id: "", label: "is edited", hint: "Any change", checked: !op || undefined }, ...ops.map((o) => ({ id: o.op, label: conditionLabel(prop, o.op), checked: o.op === t.op || undefined }))]}
            onPick={(id) => {
              onChange(id ? { on: "edited", property: prop.id, op: id, value: op?.needsValue && (id === "within") === (op.op === "within") ? (t.value ?? null) : null } : { on: "edited", property: prop.id });
              close();
            }}
          />
        )}
      </Pick>
      {op?.needsValue && (
        <Pick label={valueWords({ value: t.value ?? null }, prop, props) || "choose what"} empty={!valueWords({ value: t.value ?? null }, prop, props)} title="Value" width={260}>
          {() => <FilterValue prop={prop} op={op.op} value={t.value ?? null} members={props.members} links={props.links} onChange={(value) => onChange({ ...t, value })} />}
        </Pick>
      )}
    </>,
  );
}
