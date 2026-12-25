import { useMemo, useState } from "react";
import { CalendarDays, Check, Clock, FileText, FilePlus, MousePointerClick, Sigma, UserPen, X } from "lucide-react";
import type { Database, Property, PropertyValue } from "../api";
import { useDirectory } from "../directory";
import { DatePicker, Person, Popover, PropertyCell, RowChip, anchorOf, formatDateValue, type Anchor } from "../database/cells";
import { FormulaEditor } from "../database/PropertyConfig";
import { makeLinkContext, type LinkContext } from "../database/relation";
import type { Row } from "../database/query";
import { PageIcon } from "../components/PageIcon";
import type { ActionValue, StepOf } from "../../shared/actions.ts";
import { isReadOnly, isTextLike, relationConfig } from "../../shared/dbschema.ts";
import type { FormulaContext } from "../../shared/dbformula.ts";
import { WHO } from "../editor/mentionMenu";
import { PickList, type PickRow } from "./Pick";
import { addOption, titleProperty } from "./schemas";
import { TokenField, type Scope } from "./TokenField";

/** What a formula in a step can read, with a row to try it on. */
export interface FormulaScope {
  properties: Property[];
  sample: Row | undefined;
  context: FormulaContext;
}

/** The properties a step's formulas read: a database's, and the button's variables as if they were properties too. */
export function useFormulaScope(db: Database | null | undefined, rowId: string | undefined, vars: string[]): FormulaScope {
  const { ws, pages } = useDirectory();
  return useMemo(() => {
    const variables = vars.map((name): Property => ({ id: `var:${name}`, name, type: "text", options: [], position: 0 }) as unknown as Property);
    const page = rowId ? pages.get(rowId) : db ? [...pages.values()].find((p) => p.parentId === db.id && !p.deletedAt) : undefined;
    const sample = page && ({ id: page.id, title: page.title, icon: page.icon, page, position: page.position, createdAt: page.createdAt, values: { ...(db?.values[page.id] ?? {}) } } as unknown as Row);
    return {
      properties: [...(db?.properties ?? []).filter((p) => !vars.includes(p.name)), ...variables],
      sample,
      context: { ...(db ? { titleName: db.titleName } : {}), names: (id: string) => ws?.members.find((m) => m.id === id)?.name ?? (pages.get(id)?.title || "Untitled") },
    };
  }, [db, rowId, vars, ws, pages]);
}

type EditMode = "set" | "add" | "remove" | "toggle";
const listType = (p: Property) => p.type === "multi_select" || p.type === "person" || p.type === "relation";
const modeOf = (v: ActionValue): EditMode => (v && typeof v === "object" && !Array.isArray(v) ? ("add" in v ? "add" : "remove" in v ? "remove" : "toggle" in v ? "toggle" : "set") : "set");
const innerOf = (v: ActionValue): PropertyValue | null => (v && typeof v === "object" && !Array.isArray(v) ? ("add" in v ? v.add : "remove" in v ? v.remove : null) : v);
const isFormula = (v: ActionValue): v is { formula: string } => !!v && typeof v === "object" && !Array.isArray(v) && "formula" in v;

/** What a property is given to start with, when it's added to a step. */
export const startValue = (p: Property): ActionValue => (p.id === "title" || isTextLike(p.type) ? "" : p.type === "checkbox" ? true : listType(p) ? [] : null);

interface Shared {
  prop: Property;
  databaseId: string;
  value: ActionValue;
  onChange: (value: ActionValue) => void;
  scope: Scope;
  formulas: FormulaScope;
}

/** A property's value in a step: chosen, written with @, or worked out with Σ. `edit`: it changes a page that has one already. */
export function ValueField(props: Shared & { edit?: boolean }) {
  const { prop, value, onChange, edit } = props;
  const [formula, setFormula] = useState<Anchor | null>(null);
  const mode = modeOf(value);
  const setMode = (next: EditMode) => {
    const inner = innerOf(value);
    const list = Array.isArray(inner) ? inner : [];
    onChange(next === "toggle" ? { toggle: true } : next === "add" ? { add: list } : next === "remove" ? { remove: list } : prop.type === "checkbox" ? true : list);
  };
  const text = prop.id === "title" || isTextLike(prop.type);
  return (
    <>
      {edit && listType(prop) && !isFormula(value) && (
        <select className="db-select kv-step-mode" aria-label={`Change ${prop.name}`} value={mode} onChange={(e) => setMode(e.target.value as EditMode)}>
          <option value="set">Set to</option>
          <option value="add">Add</option>
          <option value="remove">Remove</option>
        </select>
      )}
      <div className="kv-step-value">
        {isFormula(value) ? (
          <button type="button" className={`kv-step-formula${value.formula.trim() ? "" : " is-empty"}`} title="Edit formula" onClick={(e) => setFormula(anchorOf(e.currentTarget))}>
            <code>{value.formula.trim() || "Write a formula"}</code>
          </button>
        ) : text ? (
          <TokenField
            value={typeof value === "string" ? value : value === null ? "" : String(value)}
            onChange={onChange}
            scope={props.scope}
            label={prop.name}
            placeholder={prop.id === "title" ? "Untitled" : "Empty"}
          />
        ) : (
          <TypedValue {...props} mode={mode} value={innerOf(value)} toggles={edit} onToggle={() => setMode("toggle")} onChange={(v) => onChange(mode === "add" ? { add: (v as string[] | null) ?? [] } : mode === "remove" ? { remove: (v as string[] | null) ?? [] } : v)} />
        )}
      </div>
      {isFormula(value) ? (
        <button type="button" className="kv-step-sigma is-on" title="Stop using a formula" aria-label={`Stop using a formula for ${prop.name}`} onClick={() => onChange(startValue(prop))}>
          <X size={14} />
        </button>
      ) : (
        prop.type !== "relation" && (
          <button
            type="button"
            className="kv-step-sigma"
            title="Use a formula"
            aria-label={`Use a formula for ${prop.name}`}
            onClick={(e) => {
              setFormula(anchorOf(e.currentTarget));
              onChange({ formula: "" });
            }}
          >
            <Sigma size={14} strokeWidth={1.8} />
          </button>
        )
      )}
      {formula && (
        <Popover anchor={{ ...formula, width: undefined }} onClose={() => setFormula(null)} width={340}>
          <FormulaEditor
            sample={props.formulas.sample}
            context={props.formulas.context}
            properties={props.formulas.properties}
            initial={isFormula(value) ? value.formula : ""}
            submitLabel="Done"
            onSubmit={(expression) => {
              onChange({ formula: expression });
              setFormula(null);
            }}
          />
        </Popover>
      )}
    </>
  );
}

const DAYS: PickRow[] = [
  { id: "today", label: "Today", hint: "Date triggered", icon: <CalendarDays size={15} strokeWidth={1.7} /> },
  { id: "now", label: "Now", hint: "Time triggered", icon: <Clock size={15} strokeWidth={1.7} /> },
  { id: "tomorrow", label: "Tomorrow", icon: <CalendarDays size={15} strokeWidth={1.7} /> },
  { id: "one_week_from_now", label: "One week from now", icon: <CalendarDays size={15} strokeWidth={1.7} /> },
];

function TypedValue(props: Omit<Shared, "value" | "onChange"> & { value: PropertyValue | null; onChange: (v: PropertyValue | null) => void; mode: EditMode; toggles?: boolean; onToggle: () => void }) {
  const { prop, value, onChange, scope } = props;
  const { ws, pages, navigate } = useDirectory();
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [exact, setExact] = useState(false);
  const links = useMemo(() => makeLinkContext([...pages.values()], (id) => navigate(`/p/${id}`)), [pages, navigate]);
  const members = ws?.members ?? [];
  const open = (e: React.MouseEvent) => {
    setExact(false);
    setAnchor(anchorOf(e.currentTarget));
  };
  const close = () => setAnchor(null);

  if (prop.type === "checkbox")
    return (
      <select
        className="db-select kv-step-select"
        aria-label={prop.name}
        value={props.mode === "toggle" ? "toggle" : value ? "on" : "off"}
        onChange={(e) => (e.target.value === "toggle" ? props.onToggle() : onChange(e.target.value === "on"))}
      >
        <option value="on">Checked</option>
        <option value="off">Unchecked</option>
        {props.toggles && <option value="toggle">Switch it</option>}
      </select>
    );

  if (prop.type === "number")
    return (
      <input
        className="kv-step-input"
        type="number"
        aria-label={prop.name}
        placeholder="Empty"
        value={value === null ? "" : String(value)}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
      />
    );

  if (prop.type === "date") {
    const set = typeof value === "string" ? value : "";
    const day = DAYS.find((d) => d.id === set);
    return (
      <>
        <button type="button" className={`kv-step-choice${set ? "" : " is-empty"}`} aria-label={prop.name} onClick={open}>
          {day ? day.label : set ? formatDateValue(set) : "Empty"}
        </button>
        {anchor && (
          <Popover anchor={anchor} onClose={close} width={260}>
            {exact || (set && !day) ? (
              <DatePicker value={day ? "" : set} onChange={(v) => onChange(v)} />
            ) : (
              <PickList
                rows={[...DAYS.map((d) => ({ ...d, checked: d.id === set || undefined })), { id: "exact", label: "Choose a date…", icon: <CalendarDays size={15} strokeWidth={1.7} /> }, ...(set ? [{ id: "", label: "Clear", icon: <X size={15} /> }] : [])]}
                onPick={(id) => {
                  if (id === "exact") return setExact(true);
                  onChange(id || null);
                  close();
                }}
              />
            )}
          </Popover>
        )}
      </>
    );
  }

  if (prop.type === "person") {
    const ids = Array.isArray(value) ? value : [];
    return (
      <>
        <button type="button" className={`kv-step-choice${ids.length ? "" : " is-empty"}`} aria-label={prop.name} onClick={open}>
          <People ids={ids} who={scope.who} />
        </button>
        {anchor && (
          <Popover anchor={anchor} onClose={close} width={260}>
            <PeopleList ids={ids} who={scope.who} onChange={(next) => onChange(next)} />
          </Popover>
        )}
      </>
    );
  }

  if (prop.type === "relation") {
    const ids = Array.isArray(value) ? value : [];
    const target = relationConfig(prop)?.databaseId;
    return (
      <>
        <button type="button" className={`kv-step-choice${ids.length ? "" : " is-empty"}`} aria-label={prop.name} onClick={open}>
          {ids.length ? ids.map((id) => <Linked key={id} id={id} links={links} />) : "Empty"}
        </button>
        {anchor && target && (
          <Popover anchor={anchor} onClose={close} width={300}>
            <PickList
              search={`Search ${links.database(target)?.title || "Untitled"}`}
              empty="No matching pages"
              rows={[
                ...(scope.database === target && scope.who !== "none" ? [{ id: "this", label: "This page", icon: <FileText size={15} strokeWidth={1.7} />, checked: ids.includes("this") }] : []),
                ...(scope.added ? [{ id: "new", label: "Page added", hint: "By the step before", icon: <FilePlus size={15} strokeWidth={1.7} />, checked: ids.includes("new") }] : []),
                ...links.candidates(target, "").map((r) => ({ id: r.id, label: r.title || "Untitled", icon: <PageIcon icon={r.icon} size={15} fallback={<FileText size={15} strokeWidth={1.7} />} />, checked: ids.includes(r.id) })),
              ]}
              onPick={(id) => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])}
            />
          </Popover>
        )}
      </>
    );
  }

  // Selects and statuses, as a cell of the database has them.
  return <PropertyCell className="kv-step-cell" prop={prop} value={value ?? undefined} members={members} links={links} onChange={onChange} onCreateOption={(name) => addOption(props.databaseId, prop, name)} />;
}

function Linked({ id, links }: { id: string; links: LinkContext }) {
  if (id === "this" || id === "new") return <span className="kv-step-tag">{id === "this" ? "This page" : "Page added"}</span>;
  const row = links.row(id);
  return row ? <RowChip row={row} links={{ ...links, open: () => {} }} /> : null;
}

/** People by name; "Whoever clicked" and "Page creator" among them. */
export function People({ ids, placeholder = "Empty", who = "click" }: { ids: string[]; placeholder?: string; who?: Scope["who"] }) {
  const { ws } = useDirectory();
  if (!ids.length) return <>{placeholder}</>;
  return (
    <>
      {ids.map((id) =>
        id === "me" || id === "creator" ? (
          <span key={id} className="kv-step-tag">
            {id === "me" ? <MousePointerClick size={13} strokeWidth={1.8} /> : <UserPen size={13} strokeWidth={1.8} />}
            {id === "me" ? WHO[who] || WHO.click : "Page creator"}
          </span>
        ) : (
          <Person key={id} user={ws?.members.find((m) => m.id === id)} />
        ),
      )}
    </>
  );
}

export function PeopleList({ ids, onChange, who = "click" }: { ids: string[]; onChange: (ids: string[]) => void; who?: Scope["who"] }) {
  const { ws } = useDirectory();
  const row = (id: string, face: React.ReactNode) => (
    <button key={id} type="button" className="menu-item" role="menuitemcheckbox" aria-checked={ids.includes(id)} onClick={() => onChange(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])}>
      {face}
      <span className="grow" />
      {ids.includes(id) && <Check size={14} />}
    </button>
  );
  return (
    <div className="kv-pick-list" role="menu">
      {who !== "none" &&
        row(
          "me",
          <>
            <MousePointerClick size={16} strokeWidth={1.7} /> {WHO[who]}
          </>,
        )}
      {who !== "none" &&
        row(
          "creator",
          <>
            <UserPen size={16} strokeWidth={1.7} /> Page creator
          </>,
        )}
      <div className="db-picker-hint">People</div>
      {ws?.members.map((m) => row(m.id, <Person user={m} />))}
    </div>
  );
}

/** Every property a step can set: not the ones filled in automatically, or files. */
export const settable = (db: Database): Property[] => [titleProperty(db), ...db.properties.filter((p) => !isReadOnly(p.type) && p.type !== "files")];

export type ValuesStep = StepOf<"add_page" | "edit_pages">;
